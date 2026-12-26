import Foundation
import HealthKit
import WatchConnectivity

/// Runs the workout on the watch: heart rate and calories come from HealthKit, the next set and the
/// rest timer come from the iPhone. The iPhone decides when a workout starts and ends; the watch
/// records it, saves it to Health and sends back a summary.
///
/// Everything here runs on the main queue. HealthKit and WatchConnectivity call back on others.
final class WorkoutManager: NSObject, ObservableObject {
    static let shared = WorkoutManager()

    /// The latest word from the iPhone.
    struct Plan: Equatable {
        var id = ""
        var name = ""
        var exercise = ""
        var setLabel = ""
        var target = ""
        var restStart: Date?
        var restEnd: Date?

        var restRange: ClosedRange<Date>? {
            guard let restStart, let restEnd, restStart < restEnd else { return nil }
            return restStart...restEnd
        }
    }

    enum Phase: Equatable { case idle, starting, running, saving, failed(String) }

    @Published private(set) var phase = Phase.idle
    @Published private(set) var plan = Plan()
    @Published private(set) var heartRate = 0
    @Published private(set) var calories = 0
    @Published private(set) var startedAt: Date?

    private let store = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var discard = false
    private var phoneIsWatching = false // LiftLog is on screen, so live numbers are worth sending
    private var lastLiveSent = Date.distantPast

    private let defaults = UserDefaults.standard
    /// The workout being recorded, kept across a crash.
    private var recordingId: String? {
        get { defaults.string(forKey: "recordingId") }
        set { defaults.set(newValue, forKey: "recordingId") }
    }
    /// The last workout that was ended here, so a late message about it doesn't start it again.
    private var endedId: String? {
        get { defaults.string(forKey: "endedId") }
        set { defaults.set(newValue, forKey: "endedId") }
    }

    private static let bpm = HKUnit.count().unitDivided(by: .minute())
    private static let heart = HKQuantityType(.heartRate)
    private static let energy = HKQuantityType(.activeEnergyBurned)

    // MARK: - iPhone

    func connect() {
        guard WCSession.isSupported(), WCSession.default.delegate == nil else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func phoneAskedToStart() {
        connect()
        apply(WCSession.default.receivedApplicationContext)
    }

    private func apply(_ message: [String: Any]) {
        guard let id = message["id"] as? String, !id.isEmpty else { return }
        if let ended = message["ended"] as? String {
            if id == recordingId { end(discard: ended == "discard") } else { endedId = id }
            return
        }
        guard id != endedId else { return }
        if let recordingId, recordingId != id, session != nil { return } // finish the first one first
        phoneIsWatching = message["visible"] as? Bool ?? false
        let date = { (key: String) in (message[key] as? Double).map { Date(timeIntervalSince1970: $0) } }
        plan = Plan(id: id, name: message["name"] as? String ?? "", exercise: message["exercise"] as? String ?? "",
                    setLabel: message["setLabel"] as? String ?? "", target: message["target"] as? String ?? "",
                    restStart: date("restStart"), restEnd: date("restEnd"))
        if session == nil, phase != .starting, phase != .saving { start() }
    }

    private func send(_ message: [String: Any], mustArrive: Bool) {
        let phone = WCSession.default
        guard phone.activationState == .activated else { return }
        if mustArrive {
            phone.transferUserInfo(message) // queued until the iPhone gets it
        } else if phone.isReachable {
            phone.sendMessage(message, replyHandler: nil, errorHandler: nil)
        }
    }

    // MARK: - Recording

    private func start() {
        phase = .starting
        let share: Set<HKSampleType> = [HKObjectType.workoutType()]
        store.requestAuthorization(toShare: share, read: [Self.heart, Self.energy]) { [weak self] _, error in
            DispatchQueue.main.async {
                guard let self else { return }
                if self.store.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized {
                    self.begin()
                } else {
                    self.phase = .failed(error?.localizedDescription ?? "Allow LiftLog to save workouts: Settings → Health → Apps → LiftLog.")
                }
            }
        }
    }

    private func begin() {
        guard session == nil else { return }
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        do {
            let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
            adopt(session, configuration)
            let now = Date()
            recordingId = plan.id
            startedAt = now
            session.startActivity(with: now)
            builder?.beginCollection(withStart: now) { [weak self] began, error in
                DispatchQueue.main.async {
                    guard let self else { return }
                    if began {
                        self.phase = .running
                        self.send(["type": "started", "id": self.plan.id], mustArrive: true)
                        self.apply(WCSession.default.receivedApplicationContext) // in case it was already finished
                    } else {
                        self.reset(.failed(error?.localizedDescription ?? "The workout couldn't start."))
                    }
                }
            }
        } catch {
            reset(.failed(error.localizedDescription))
        }
    }

    private func adopt(_ session: HKWorkoutSession, _ configuration: HKWorkoutConfiguration) {
        let builder = session.associatedWorkoutBuilder()
        session.delegate = self
        builder.delegate = self
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
        self.session = session
        self.builder = builder
        discard = false
    }

    func recover() {
        connect()
        store.recoverActiveWorkoutSession { [weak self] session, _ in
            DispatchQueue.main.async {
                guard let self, let session, self.session == nil else { return }
                self.adopt(session, session.workoutConfiguration)
                self.startedAt = session.startDate
                self.plan.id = self.recordingId ?? ""
                self.phase = .running
                self.apply(WCSession.default.receivedApplicationContext)
            }
        }
    }

    /// From the iPhone's Finish or Discard, or the End button here.
    func end(discard: Bool = false) {
        guard let session, phase == .running else { return }
        self.discard = discard
        phase = .saving
        session.end() // continues in workoutSession(_:didChangeTo:)
    }

    private func save(at date: Date) {
        guard let builder, let id = recordingId else { return reset(.idle) }
        if discard {
            builder.discardWorkout()
            send(["type": "summary", "id": id, "saved": false, "discarded": true], mustArrive: true)
            return reset(.idle)
        }
        let heart = builder.statistics(for: Self.heart)
        var summary: [String: Any] = ["type": "summary", "id": id]
        if let average = heart?.averageQuantity()?.doubleValue(for: Self.bpm) { summary["avgHr"] = average.rounded() }
        if let highest = heart?.maximumQuantity()?.doubleValue(for: Self.bpm) { summary["maxHr"] = highest.rounded() }
        if let burned = builder.statistics(for: Self.energy)?.sumQuantity()?.doubleValue(for: .kilocalorie()) { summary["kcal"] = burned.rounded() }

        let metadata: [String: Any] = [
            HKMetadataKeySyncIdentifier: id,
            HKMetadataKeySyncVersion: NSNumber(value: Int64(Date().timeIntervalSince1970 * 1000)),
            HKMetadataKeyWorkoutBrandName: plan.name.isEmpty ? "Workout" : plan.name
        ]
        let done: (Bool) -> Void = { [weak self] saved in
            DispatchQueue.main.async {
                summary["saved"] = saved
                self?.send(summary, mustArrive: true)
                self?.reset(.idle)
            }
        }
        builder.addMetadata(metadata) { _, _ in
            builder.endCollection(withEnd: date) { ended, _ in
                guard ended else { return done(false) }
                builder.finishWorkout { workout, error in done(workout != nil && error == nil) }
            }
        }
    }

    private func reset(_ next: Phase) {
        endedId = recordingId ?? endedId
        recordingId = nil
        session = nil
        builder = nil
        startedAt = nil
        heartRate = 0
        calories = 0
        plan = Plan()
        phase = next
    }

    /// The workout was deleted on the iPhone. Only the app that saved it can delete it from Health.
    private func deleteSaved(_ id: String) {
        let mine = HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeySyncIdentifier, allowedValues: [id])
        store.deleteObjects(of: HKObjectType.workoutType(), predicate: mine) { _, _, _ in }
    }
}

extension WorkoutManager: HKWorkoutSessionDelegate {
    func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState, from fromState: HKWorkoutSessionState, date: Date) {
        guard toState == .ended else { return }
        DispatchQueue.main.async {
            guard workoutSession === self.session else { return }
            self.phase = .saving
            self.save(at: date)
        }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
        DispatchQueue.main.async {
            guard workoutSession === self.session else { return }
            if let id = self.recordingId {
                self.send(["type": "summary", "id": id, "saved": false], mustArrive: true) // the iPhone saves it instead
            }
            self.reset(.failed(error.localizedDescription))
        }
    }
}

extension WorkoutManager: HKLiveWorkoutBuilderDelegate {
    func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf collectedTypes: Set<HKSampleType>) {
        let rate = workoutBuilder.statistics(for: Self.heart)?.mostRecentQuantity()?.doubleValue(for: Self.bpm)
        let burned = workoutBuilder.statistics(for: Self.energy)?.sumQuantity()?.doubleValue(for: .kilocalorie())
        DispatchQueue.main.async {
            guard workoutBuilder === self.builder else { return }
            if let rate { self.heartRate = Int(rate.rounded()) }
            if let burned { self.calories = Int(burned.rounded()) }
            guard self.phoneIsWatching, self.heartRate > 0, Date().timeIntervalSince(self.lastLiveSent) > 2, let id = self.recordingId else { return }
            self.lastLiveSent = Date()
            self.send(["type": "live", "id": id, "hr": self.heartRate, "kcal": self.calories], mustArrive: false)
        }
    }

    func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}
}

extension WorkoutManager: WCSessionDelegate {
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        let context = session.receivedApplicationContext
        DispatchQueue.main.async { self.apply(context) }
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        DispatchQueue.main.async { self.apply(applicationContext) }
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let id = userInfo["delete"] as? String else { return }
        DispatchQueue.main.async { self.deleteSaved(id) }
    }
}
