import Capacitor
import Foundation
import HealthKit
import UIKit
import WatchConnectivity

/// The iPhone's side of the watch app (ios/App/StrenloWatch). Called from js/native.js as `WatchWorkout`.
/// It opens Strenlo on the watch when a workout starts, keeps it up to date, and passes heart rate back.
///
/// Events: "live" { id, hr, kcal } while the app is on screen, and "summary" or "set" when one has arrived.
/// Summaries and sets are kept until the page has stored them, because the page may be paused or closed.
@objc(WatchWorkoutPlugin)
public class WatchWorkoutPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    public let identifier = "WatchWorkoutPlugin"
    public let jsName = "WatchWorkout"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteWorkout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "summaries", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSummary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sets", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSet", returnType: CAPPluginReturnPromise)
    ]

    private let store = HKHealthStore()
    private let defaults = UserDefaults.standard
    private var latest: [String: Any]? // what the watch should know, sent again when it comes back in reach

    /// The workout the watch was last asked to open for.
    private var launchedId: String? {
        get { defaults.string(forKey: "watchLaunchedId") }
        set { defaults.set(newValue, forKey: "watchLaunchedId") }
    }
    /// The workout the watch says it's recording.
    private var recordingId: String? {
        get { defaults.string(forKey: "watchRecordingId") }
        set { defaults.set(newValue, forKey: "watchRecordingId") }
    }
    private var stored: [String: [String: Any]] {
        get { defaults.dictionary(forKey: "watchSummaries") as? [String: [String: Any]] ?? [:] }
        set { defaults.set(newValue, forKey: "watchSummaries") }
    }
    /// The last workouts finished or discarded here. The watch may have been out of reach at the time, so
    /// every message repeats them.
    private var endings: [[String: String]] {
        get { defaults.array(forKey: "watchEndings") as? [[String: String]] ?? [] }
        set { defaults.set(Array(newValue.suffix(10)), forKey: "watchEndings") }
    }
    /// Sets logged or undone on the watch, by key.
    private var storedSets: [String: [String: Any]] {
        get { defaults.dictionary(forKey: "watchSets") as? [String: [String: Any]] ?? [:] }
        set { defaults.set(newValue, forKey: "watchSets") }
    }

    override public func load() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    private var installed: Bool {
        WCSession.isSupported() && WCSession.default.activationState == .activated
            && WCSession.default.isPaired && WCSession.default.isWatchAppInstalled
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["installed": self.installed, "recording": self.recordingId ?? ""])
        }
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.resolve(["access": "unavailable"])
            return
        }
        let read: Set<HKObjectType> = [HKQuantityType(.heartRate), HKQuantityType(.activeEnergyBurned)]
        store.requestAuthorization(toShare: [HKObjectType.workoutType()], read: read) { [weak self] _, error in
            if let error {
                call.reject(error.localizedDescription, nil, error)
            } else {
                // iOS never says whether reading was allowed, only whether saving was.
                let saving = self?.store.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized
                call.resolve(["access": saving ? "granted" : "denied"])
            }
        }
    }

    /// The workout that's open: id, name, visible, restStart, restEnd, buzz, focus, focusAt, lastSet, exercises, got,
    /// unit, distUnit and step (syncRest in js/app.js; Plan in ios/App/StrenloWatch/WorkoutPlan.swift reads them).
    /// The first call for a workout opens the watch app. That can take long, or never be answered, so it isn't
    /// waited for: the page sends the next update only after this one resolves.
    @objc func update(_ call: CAPPluginCall) {
        var context: [String: Any] = [:]
        for key in ["id", "name", "focus", "lastSet", "unit", "distUnit"] {
            if let value = call.getString(key) { context[key] = value }
        }
        for key in ["restStart", "restEnd", "focusAt", "step"] {
            if let value = call.getDouble(key) { context[key] = value }
        }
        for key in ["exercises", "got"] {
            if let value = call.getArray(key) { context[key] = value }
        }
        context["visible"] = call.getBool("visible") ?? false
        context["buzz"] = call.getBool("buzz") ?? false
        guard let id = context["id"] as? String else {
            call.reject("Missing workout id")
            return
        }
        DispatchQueue.main.async {
            do {
                try self.push(context)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription, nil, error) // the page tries again on the next update
            }
            guard self.launchedId != id, self.installed else { return }
            self.launchedId = id
            let configuration = HKWorkoutConfiguration()
            configuration.activityType = .traditionalStrengthTraining
            configuration.locationType = .indoor
            self.store.startWatchApp(with: configuration) { started, error in
                guard !started else { return }
                CAPLog.print("WatchWorkout", error?.localizedDescription ?? "The watch didn't answer")
                DispatchQueue.main.async {
                    if self.launchedId == id { self.launchedId = nil } // try again on the next update
                }
            }
        }
    }

    /// Finished or discarded on the iPhone.
    @objc func end(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Missing workout id")
            return
        }
        DispatchQueue.main.async {
            let how = call.getBool("discard") == true ? "discard" : "save"
            self.endings.append(["id": id, "how": how])
            if self.recordingId == id { self.recordingId = nil }
            do {
                try self.push(["id": id, "ended": how])
                call.resolve()
            } catch {
                call.reject(error.localizedDescription, nil, error)
            }
        }
    }

    @objc func deleteWorkout(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Missing workout id")
            return
        }
        if WCSession.isSupported(), WCSession.default.activationState == .activated {
            WCSession.default.transferUserInfo(["delete": id])
        }
        call.resolve()
    }

    @objc func summaries(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let list = self.stored.values.compactMap { JSTypes.coerceDictionaryToJSObject($0) }
            call.resolve(["summaries": list])
        }
    }

    @objc func clearSummary(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id") { self.stored[id] = nil }
            call.resolve()
        }
    }

    @objc func sets(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let list = self.storedSets.values.compactMap { JSTypes.coerceDictionaryToJSObject($0) }
            call.resolve(["sets": list])
        }
    }

    @objc func clearSet(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let key = call.getString("key") { self.storedSets[key] = nil }
            call.resolve()
        }
    }

    /// iOS wakes Strenlo for a message from the watch, but only briefly. Ask for enough time for the page to
    /// store the set and answer.
    private func stayAwake() {
        var task = UIBackgroundTaskIdentifier.invalid
        let finish = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(withName: "Set from the watch", expirationHandler: finish)
        DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: finish)
    }

    private func push(_ context: [String: Any]) throws {
        var context = context
        context["sentAt"] = Date().timeIntervalSince1970
        context["endings"] = endings
        latest = context
        try deliver()
    }

    /// Sends the latest state in two ways: as a message, which arrives right away while the watch app is running,
    /// and as the application context, which waits until it can and replaces older ones. The watch keeps the newest.
    private func deliver() throws {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return } // sent once it's active
        let session = WCSession.default
        // After a restart the page may not have said anything yet; then the last one sent still holds.
        let state = latest ?? session.applicationContext
        guard !state.isEmpty else { return }
        if session.isReachable {
            session.sendMessage(state, replyHandler: nil) { CAPLog.print("WatchWorkout", $0.localizedDescription) }
        }
        if latest != nil { try session.updateApplicationContext(state) }
    }

    private func deliverAgain() {
        DispatchQueue.main.async {
            do { try self.deliver() } catch { CAPLog.print("WatchWorkout", error.localizedDescription) }
        }
    }

    private func receive(_ message: [String: Any]) {
        guard let type = message["type"] as? String, let id = message["id"] as? String else { return }
        if type == "hello" { return deliverAgain() } // the watch app came on screen
        DispatchQueue.main.async {
            switch type {
            case "started":
                self.recordingId = id
            case "live":
                self.recordingId = id
                self.notifyListeners("live", data: message)
            case "summary":
                if self.recordingId == id { self.recordingId = nil }
                self.stored[id] = message
                self.notifyListeners("summary", data: ["id": id])
            case "log", "undo":
                guard let key = message["key"] as? String else { return }
                self.storedSets[key] = message
                self.stayAwake()
                self.notifyListeners("set", data: ["key": key])
            default:
                break
            }
        }
    }
}

extension WatchWorkoutPlugin: WCSessionDelegate {
    public func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if activationState == .activated { deliverAgain() }
    }

    public func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { deliverAgain() }
    }

    public func sessionDidBecomeInactive(_ session: WCSession) {}

    public func sessionDidDeactivate(_ session: WCSession) {
        WCSession.default.activate() // switched to another watch
    }

    public func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        receive(message)
    }

    public func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        receive(userInfo)
    }
}
