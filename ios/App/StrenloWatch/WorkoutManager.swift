import Foundation
import HealthKit
import WatchConnectivity
import WatchKit

/// Runs the workout on the watch: heart rate and calories come from HealthKit, the exercises and the
/// rest timer come from the iPhone. The iPhone decides when a workout starts and ends; the watch
/// records it, logs sets, saves the workout to Health and sends back a summary.
///
/// Everything here runs on the main queue. HealthKit and WatchConnectivity call back on others.
final class WorkoutManager: NSObject, ObservableObject {
    static let shared = WorkoutManager()

    enum Phase: Equatable { case idle, starting, running, saving, failed(String) }

    @Published private(set) var phase = Phase.idle
    /// What the iPhone last said, plus what happened here since: sets it hasn't stored yet, and changes to the next one.
    @Published private(set) var plan = Plan()
    /// The last set logged here, while it can still be undone.
    @Published private(set) var undoable: WatchSet?
    @Published private(set) var heartRate = 0
    @Published private(set) var calories = 0
    @Published private(set) var startedAt: Date?

    private let store = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var discard = false
    private var phoneIsWatching = false // Strenlo is on screen, so live numbers are worth sending
    private var lastLiveSent = Date.distantPast

    private var fromPhone = Plan()
    private var latest: [String: Any] = [:] // the newest message from the iPhone
    private var edits: [String: Exercise] = [:] // next sets changed here, by exercise
    private var lastLogged = Date.distantPast
    private var restTimer: Timer?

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

    /// Sets logged here that the iPhone hasn't confirmed, kept across a crash.
    private var waiting: [WatchSet] {
        get { defaults.data(forKey: "waitingSets").flatMap { try? JSONDecoder().decode([WatchSet].self, from: $0) } ?? [] }
        set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "waitingSets") }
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

    /// Strenlo came on screen: ask for the current state, in case something was missed.
    func catchUp() {
        apply(WCSession.default.receivedApplicationContext)
        send(["type": "hello", "id": recordingId ?? ""], mustArrive: false)
    }

    private func apply(_ message: [String: Any]) {
        guard let id = message["id"] as? String, !id.isEmpty else { return }
        // Each one is sent in two ways, so an older one can arrive after a newer one.
        let sentAt = { (message: [String: Any]) in (message["sentAt"] as? NSNumber)?.doubleValue ?? 0 }
        guard sentAt(message) >= sentAt(latest) else { return }
        latest = message
        let open = message["ended"] == nil
        if session != nil, let recordingId {
            // `endings` also has the workouts that ended while the watch was out of reach.
            let endings = message["endings"] as? [[String: String]] ?? []
            if let ending = endings.last(where: { $0["id"] == recordingId }) { return end(discard: ending["how"] == "discard") }
            // The iPhone has only one workout open. Save this one; reset() then starts the other.
            if open, recordingId != id { return end() }
        }
        guard open else {
            if id != recordingId { endedId = id }
            return
        }
        guard id != endedId else { return }
        phoneIsWatching = message["visible"] as? Bool ?? false
        let before = fromPhone
        fromPhone = Plan(message)
        if fromPhone.hasNewSet(since: before) { chosen = nil }
        waiting.removeAll { $0.workout != id || fromPhone.received.contains($0.key) }
        refresh()
        if session == nil, phase != .starting, phase != .saving { start() }
    }

    /// Works out `plan` again. A change made here holds until the set is logged or the iPhone changes that exercise.
    private func refresh() {
        var next = fromPhone.applying(waiting)
        let before = unedited
        unedited = next
        for (id, edit) in edits {
            guard let i = next.exercises.firstIndex(where: { $0.id == id }), before.exercises.contains(next.exercises[i]) else {
                edits[id] = nil
                continue
            }
            next.exercises[i] = edit
        }
        if before.focus != next.focus || !next.exercises.contains(where: { $0.id == chosen }) { chosen = nil }
        plan = next
        scheduleBuzz()
    }
    private var unedited = Plan() // `plan` without the edits, to notice what the iPhone changed
    private var chosen: String? // the exercise picked here, until the workout moves on

    // MARK: - Logging

    /// The exercise on screen.
    var current: Exercise? {
        plan.exercises.first { $0.id == chosen ?? plan.focus } ?? plan.exercises.last
    }

    func choose(_ id: String) {
        objectWillChange.send()
        chosen = id
    }

    func adjust(_ field: Exercise.Field, by steps: Int) {
        change { $0.adjust(field, by: steps, weightStep: plan.weightStep) }
    }

    func setWarmUp(_ on: Bool) {
        change { $0.warmUp = on }
    }

    private func change(_ edit: (inout Exercise) -> Void) {
        guard var exercise = current else { return }
        edit(&exercise)
        edits[exercise.id] = exercise
        refresh()
    }

    func logSet() {
        // The second of two quick taps is a slip.
        guard phase == .running, let exercise = current, exercise.canLog, Date().timeIntervalSince(lastLogged) > 1 else { return }
        lastLogged = Date()
        let values = exercise.values
        let hasWeight = exercise.fields.contains(.weight)
        let set = WatchSet(key: UUID().uuidString.lowercased(), workout: plan.id, exercise: exercise.id, kind: exercise.kind, at: lastLogged,
                           warmUp: exercise.warmUp, weight: hasWeight ? values.weight : 0, reps: values.reps, seconds: values.seconds,
                           distance: values.distance, unit: plan.unit, distanceUnit: plan.distanceUnit)
        edits[exercise.id] = nil
        chosen = nil
        record(set)
        undoable = set
        WKInterfaceDevice.current().play(.success)
    }

    func undo() {
        guard let set = undoable else { return }
        undoable = nil
        chosen = nil
        record(set.undo(at: Date()))
        WKInterfaceDevice.current().play(.click)
    }

    private func record(_ set: WatchSet) {
        waiting.append(set)
        refresh()
        // The message wakes the iPhone now; the queued copy gets there even if it's out of reach.
        // The iPhone ignores the second one.
        send(set.message, mustArrive: false)
        send(set.message, mustArrive: true)
    }

    /// The workout keeps Strenlo running with the wrist down, so a timer is enough.
    private func scheduleBuzz() {
        restTimer?.invalidate()
        restTimer = nil
        guard plan.buzz, let end = plan.restEnd, end > .now else { return }
        restTimer = .scheduledTimer(withTimeInterval: end.timeIntervalSinceNow, repeats: false) { _ in
            WKInterfaceDevice.current().play(.notification)
        }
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
                    self.phase = .failed(error?.localizedDescription ?? "Allow Strenlo to save workouts: Settings → Health → Apps → Strenlo.")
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
                        self.apply(self.latest) // in case it was already finished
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
                self.fromPhone.id = self.recordingId ?? ""
                self.refresh()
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
        fromPhone = Plan()
        edits = [:]
        waiting = []
        undoable = nil
        refresh()
        phase = next
        if next == .idle { apply(latest) } // another workout may have started meanwhile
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

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        DispatchQueue.main.async { self.apply(message) }
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let id = userInfo["delete"] as? String else { return }
        DispatchQueue.main.async { self.deleteSaved(id) }
    }
}
