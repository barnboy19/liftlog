import HealthKit
import SwiftUI
import WatchKit

@main
struct StrenloWatchApp: App {
    @WKApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(WorkoutManager.shared)
        }
    }
}

final class AppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        WorkoutManager.shared.connect()
    }

    func applicationDidBecomeActive() {
        WorkoutManager.shared.catchUp()
    }

    /// The iPhone started a workout (HKHealthStore.startWatchApp).
    func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
        WorkoutManager.shared.phoneAskedToStart()
    }

    /// The app was closed or crashed mid-workout: pick the session up again.
    func handleActiveWorkoutRecovery() {
        WorkoutManager.shared.recover()
    }
}
