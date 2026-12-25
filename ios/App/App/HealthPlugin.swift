import Foundation
import HealthKit
import Capacitor

/// Saves LiftLog workouts to Apple Health. Called from js/native.js as `Health`.
/// Write-only: LiftLog never asks to read anything from Health.
///
/// Every workout carries its LiftLog id as the sync identifier. Saving the same workout again
/// replaces the old copy, so repeats never create duplicates.
@objc(HealthPlugin)
public class HealthPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    public let identifier = "HealthPlugin"
    public let jsName = "Health"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveWorkout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteWorkout", returnType: CAPPluginReturnPromise)
    ]

    private let store = HKHealthStore()

    private static let activityTypes: [String: HKWorkoutActivityType] = [
        "strength": .traditionalStrengthTraining,
        "pickleball": .pickleball,
        "sprints": .running,
        "run": .running,
        "walk": .walking,
        "bike": .cycling,
        "swim": .swimming,
        "basketball": .basketball,
        "soccer": .soccer,
        "tennis": .tennis,
        "golf": .golf,
        "hike": .hiking,
        "yoga": .yoga
    ]

    /// "unavailable", "prompt" (not asked yet), "granted" or "denied"
    private var access: String {
        guard HKHealthStore.isHealthDataAvailable() else { return "unavailable" }
        switch store.authorizationStatus(for: HKObjectType.workoutType()) {
        case .sharingAuthorized: return "granted"
        case .sharingDenied: return "denied"
        default: return "prompt"
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["access": access])
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.resolve(["access": "unavailable"])
            return
        }
        store.requestAuthorization(toShare: [HKObjectType.workoutType()], read: nil) { [weak self] _, error in
            if let error {
                call.reject(error.localizedDescription, nil, error)
            } else {
                call.resolve(["access": self?.access ?? "prompt"])
            }
        }
    }

    /// Health keeps the copy with the highest version, so each save needs a higher one than the last.
    /// The clock alone isn't enough: it can be set back.
    private static func nextSyncVersion() -> Int64 {
        let key = "healthSyncVersion"
        let last = (UserDefaults.standard.object(forKey: key) as? NSNumber)?.int64Value ?? 0
        let next = max(Int64(Date().timeIntervalSince1970 * 1000), last + 1)
        UserDefaults.standard.set(NSNumber(value: next), forKey: key)
        return next
    }

    /// Expects id, type (a key of activityTypes), name, manual, and start and end in seconds since 1970.
    @objc func saveWorkout(_ call: CAPPluginCall) {
        guard let id = call.getString("id"),
              let startSeconds = call.getDouble("start"),
              let endSeconds = call.getDouble("end"),
              endSeconds > startSeconds else {
            call.reject("A workout needs an id, a start and a later end")
            return
        }
        let start = Date(timeIntervalSince1970: startSeconds)
        let end = Date(timeIntervalSince1970: endSeconds)

        let configuration = HKWorkoutConfiguration()
        configuration.activityType = Self.activityTypes[call.getString("type") ?? ""] ?? .other

        var metadata: [String: Any] = [
            HKMetadataKeySyncIdentifier: id,
            HKMetadataKeySyncVersion: NSNumber(value: Self.nextSyncVersion())
        ]
        if call.getBool("manual") == true { // typed in afterwards rather than timed
            metadata[HKMetadataKeyWasUserEntered] = true
        }
        if let name = call.getString("name"), !name.isEmpty {
            metadata[HKMetadataKeyWorkoutBrandName] = name
        }

        let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: .local())
        let fail: (Error?) -> Void = { error in
            builder.discardWorkout()
            call.reject(error?.localizedDescription ?? "Apple Health didn't save the workout", nil, error)
        }
        builder.beginCollection(withStart: start) { began, error in
            guard began else { return fail(error) }
            builder.addMetadata(metadata) { added, error in
                guard added else { return fail(error) }
                builder.endCollection(withEnd: end) { ended, error in
                    guard ended else { return fail(error) }
                    builder.finishWorkout { _, error in
                        if let error { return fail(error) }
                        call.resolve()
                    }
                }
            }
        }
    }

    /// Only touches workouts LiftLog saved: iOS doesn't let an app delete another app's data.
    @objc func deleteWorkout(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Missing workout id")
            return
        }
        let mine = HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeySyncIdentifier, allowedValues: [id])
        store.deleteObjects(of: HKObjectType.workoutType(), predicate: mine) { success, _, error in
            if success || (error as? HKError)?.code == .errorNoData {
                call.resolve()
            } else {
                call.reject(error?.localizedDescription ?? "Apple Health didn't delete the workout", nil, error)
            }
        }
    }
}
