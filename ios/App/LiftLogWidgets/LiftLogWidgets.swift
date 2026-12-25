import ActivityKit
import SwiftUI
import WidgetKit

@main
struct LiftLogWidgets: WidgetBundle {
    var body: some Widget {
        WorkoutLiveActivity()
    }
}

struct WorkoutLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutActivityAttributes.self) { context in
            WorkoutActivityView(state: context.state, isStale: context.isStale)
                .activityBackgroundTint(.black)
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    NextSet(state: context.state, targetFont: .title2)
                        .padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RestClock(state: context.state, isStale: context.isStale)
                        .font(.title.bold())
                        .frame(maxWidth: 90, alignment: .trailing)
                        .padding(.trailing, 6)
                }
            } compactLeading: {
                Image(systemName: "dumbbell.fill").foregroundStyle(Color.coral)
            } compactTrailing: {
                RestClock(state: context.state, isStale: context.isStale)
                    .font(.caption.bold())
                    .frame(maxWidth: 48)
            } minimal: {
                Image(systemName: "dumbbell.fill").foregroundStyle(Color.coral)
            }
            .keylineTint(Color.coral)
        }
        .supplementalActivityFamilies([.small]) // our own layout on Apple Watch
    }
}

/// The Lock Screen banner, and the smaller card on Apple Watch.
struct WorkoutActivityView: View {
    @Environment(\.activityFamily) private var family
    let state: WorkoutActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        if family == .small {
            HStack(spacing: 6) {
                NextSet(state: state, targetFont: .headline)
                Spacer(minLength: 0)
                RestClock(state: state, isStale: isStale)
                    .font(.title3.bold())
                    .frame(maxWidth: 58, alignment: .trailing)
            }
            .padding(.horizontal, 4)
        } else {
            HStack(spacing: 12) {
                NextSet(state: state, targetFont: .title.bold())
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(state.restRange != nil && !isStale ? "Rest" : "Next set")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    RestClock(state: state, isStale: isStale)
                        .font(.system(size: 38, weight: .bold))
                        .frame(maxWidth: 130, alignment: .trailing)
                }
            }
            .padding(16)
            .foregroundStyle(.white)
        }
    }
}

/// "Bench Press / 185 × 8 / Set 3"
struct NextSet: View {
    let state: WorkoutActivityAttributes.ContentState
    let targetFont: Font

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(state.exercise)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(state.target.isEmpty ? state.setLabel : state.target)
                .font(targetFont)
            if !state.target.isEmpty {
                Text(state.setLabel)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.coral)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .accessibilityElement(children: .combine)
    }
}

/// Counts down by itself while you rest, then says "Go".
struct RestClock: View {
    let state: WorkoutActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        if let range = state.restRange, !isStale {
            Text(timerInterval: range, countsDown: true)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .foregroundStyle(Color.coral)
        } else {
            Text("Go").foregroundStyle(Color.lime)
        }
    }
}

// The app's Fitness colors (css/app.css).
extension Color {
    static let coral = Color(red: 1, green: 122 / 255, blue: 92 / 255)
    static let lime = Color(red: 182 / 255, green: 242 / 255, blue: 74 / 255)
}

