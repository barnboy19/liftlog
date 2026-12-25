import ActivityKit
import Foundation

/// What the Live Activity shows: the next set and, while you rest, the countdown to it.
/// Compiled into both the app (which fills it in) and the widget extension (which draws it).
struct WorkoutActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var exercise: String
        var setLabel: String // "Set 3" or "Warm-up"
        var target: String   // "185 × 8", or empty when nothing is filled in yet
        var restStart: Date?
        var restEnd: Date?

        /// The countdown's range, or nil when no rest is running.
        var restRange: ClosedRange<Date>? {
            guard let restStart, let restEnd, restEnd > Date.now, restStart < restEnd else { return nil }
            return restStart...restEnd
        }
    }
}
