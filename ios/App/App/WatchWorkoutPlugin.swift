import Capacitor
import Foundation
import HealthKit
import UIKit
import WatchConnectivity

/// The iPhone's side of the watch app (ios/App/LiftLogWatch). Called from js/native.js as `WatchWorkout`.
/// It opens LiftLog on the watch when a workout starts, keeps it up to date, and passes heart rate back.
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
    private var pendingContext: [String: Any]?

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

    /// The workout that's open: id, name, visible, restStart, restEnd, buzz, focus, exercises, got, unit, distUnit
    /// and step (syncRest in js/app.js; Plan in ios/App/LiftLogWatch/WorkoutPlan.swift reads them).
    /// The first call for a workout opens the watch app.
    @objc func update(_ call: CAPPluginCall) {
        var context: [String: Any] = [:]
        for key in ["id", "name", "focus", "unit", "distUnit"] {
            if let value = call.getString(key) { context[key] = value }
        }
        for key in ["restStart", "restEnd", "step"] {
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
            self.push(context)
            guard self.launchedId != id, self.installed else { return call.resolve() }
            self.launchedId = id
            let configuration = HKWorkoutConfiguration()
            configuration.activityType = .traditionalStrengthTraining
            configuration.locationType = .indoor
            self.store.startWatchApp(with: configuration) { started, error in
                if started {
                    call.resolve()
                } else {
                    DispatchQueue.main.async { self.launchedId = nil } // try again on the next update
                    call.reject(error?.localizedDescription ?? "The watch didn't answer", nil, error)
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
            self.push(["id": id, "ended": call.getBool("discard") == true ? "discard" : "save"])
            if self.recordingId == id { self.recordingId = nil }
            call.resolve()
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

    /// iOS wakes LiftLog for a message from the watch, but only briefly. Ask for enough time for the page to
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

    /// Only the latest context matters; WatchConnectivity replaces older ones by itself.
    private func push(_ context: [String: Any]) {
        guard WCSession.isSupported() else { return }
        guard WCSession.default.activationState == .activated else {
            pendingContext = context
            return
        }
        do {
            try WCSession.default.updateApplicationContext(context)
        } catch {
            CAPLog.print("WatchWorkout", error.localizedDescription)
        }
    }

    private func receive(_ message: [String: Any]) {
        guard let type = message["type"] as? String, let id = message["id"] as? String else { return }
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
        DispatchQueue.main.async {
            guard activationState == .activated, let context = self.pendingContext else { return }
            self.pendingContext = nil
            self.push(context)
        }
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
