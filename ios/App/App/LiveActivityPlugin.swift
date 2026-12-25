import ActivityKit
import Capacitor
import Foundation

/// Shows the next set and the rest countdown on the Lock Screen, in the Dynamic Island and on a
/// paired Apple Watch. Called from js/native.js as `LiveActivity`. Needs iOS 18, the first version
/// that puts Live Activities on the watch; on older versions the calls do nothing.
@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise)
    ]

    private typealias WorkoutActivity = Activity<WorkoutActivityAttributes>

    /// Expects exercise, setLabel and target, plus restStart and restEnd in seconds since 1970 while resting.
    /// Updates the activity that's showing, or starts one.
    @objc func show(_ call: CAPPluginCall) {
        guard #available(iOS 18.0, *), ActivityAuthorizationInfo().areActivitiesEnabled else {
            call.resolve()
            return
        }
        let state = WorkoutActivityAttributes.ContentState(
            exercise: call.getString("exercise") ?? "",
            setLabel: call.getString("setLabel") ?? "",
            target: call.getString("target") ?? "",
            restStart: call.getDouble("restStart").map { Date(timeIntervalSince1970: $0) },
            restEnd: call.getDouble("restEnd").map { Date(timeIntervalSince1970: $0) }
        )
        // iOS redraws the activity at the stale date, which is how the countdown turns into "Go"
        // while the app is paused.
        let content = ActivityContent(state: state, staleDate: state.restEnd)
        Task {
            let running = WorkoutActivity.activities.filter { $0.activityState == .active || $0.activityState == .stale }
            if let current = running.first {
                await current.update(content)
                for extra in running.dropFirst() {
                    await extra.end(nil, dismissalPolicy: .immediate)
                }
                call.resolve()
                return
            }
            do {
                _ = try WorkoutActivity.request(attributes: WorkoutActivityAttributes(), content: content, pushType: nil)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription, nil, error)
            }
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        Task {
            for activity in WorkoutActivity.activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            call.resolve()
        }
    }
}
