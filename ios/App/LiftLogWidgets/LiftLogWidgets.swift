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
                Logo()
            } compactTrailing: {
                RestClock(state: context.state, isStale: context.isStale)
                    .font(.caption.bold())
                    .frame(maxWidth: 48)
            } minimal: {
                Logo()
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

/// The Strenlo logo, traced from icons/icon.svg. The widget has no asset catalog, so it's drawn here.
struct Logo: View {
    var body: some View {
        LogoShape()
            .fill(Color.brand, style: FillStyle(eoFill: true))
            .aspectRatio(LogoShape.size.width / LogoShape.size.height, contentMode: .fit)
            .frame(height: 20)
            .accessibilityLabel("Strenlo")
    }
}

struct LogoShape: Shape {
    static let size = CGSize(width: 48.88, height: 62)

    func path(in rect: CGRect) -> Path {
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x / Self.size.width * rect.width, y: rect.minY + y / Self.size.height * rect.height)
        }
        var path = Path()
        path.move(to: p(39.96, 21.45))
        path.addCurve(to: p(48.88, 40.32), control1: p(45.41, 25.93), control2: p(48.88, 32.72))
        path.addCurve(to: p(36.1, 61.8), control1: p(48.88, 49.59), control2: p(43.71, 57.66))
        path.addCurve(to: p(35.33, 62), control1: p(35.86, 61.93), control2: p(35.6, 62))
        path.addCurve(to: p(13.55, 62), control1: p(32.55, 62), control2: p(16.33, 62))
        path.addCurve(to: p(12.78, 61.8), control1: p(13.28, 62), control2: p(13.02, 61.93))
        path.addCurve(to: p(0, 40.32), control1: p(5.17, 57.66), control2: p(0, 49.59))
        path.addCurve(to: p(8.91, 21.45), control1: p(0, 32.72), control2: p(3.46, 25.93))
        path.addLine(to: p(5.05, 15.29))
        path.addLine(to: p(5.01, 15.21))
        path.addCurve(to: p(16.52, 0), control1: p(0.88, 8.19), control2: p(9.54, 0))
        path.addLine(to: p(32.36, 0))
        path.addCurve(to: p(43.87, 15.21), control1: p(39.34, 0), control2: p(48, 8.19))
        path.addLine(to: p(43.83, 15.29))
        path.addLine(to: p(39.96, 21.45))
        path.closeSubpath()
        path.move(to: p(14.41, 16.42))
        path.addCurve(to: p(16.42, 17.23), control1: p(14.77, 17.16), control2: p(15.64, 17.51))
        path.addCurve(to: p(24.44, 15.88), control1: p(18.93, 16.36), control2: p(21.63, 15.88))
        path.addCurve(to: p(32.46, 17.23), control1: p(27.25, 15.88), control2: p(29.95, 16.36))
        path.addCurve(to: p(34.47, 16.42), control1: p(33.24, 17.51), control2: p(34.1, 17.16))
        path.addCurve(to: p(36.51, 12.3), control1: p(35.27, 14.81), control2: p(36.51, 12.3))
        path.addCurve(to: p(32.36, 7.91), control1: p(37.38, 10.35), control2: p(35.05, 7.91))
        path.addLine(to: p(16.52, 7.91))
        path.addCurve(to: p(12.38, 12.3), control1: p(13.83, 7.91), control2: p(11.5, 10.36))
        path.addCurve(to: p(14.41, 16.42), control1: p(12.38, 12.3), control2: p(13.61, 14.81))
        path.closeSubpath()
        path.move(to: p(15.7, 52.4))
        path.addCurve(to: p(16.63, 52.69), control1: p(15.97, 52.59), control2: p(16.3, 52.69))
        path.addCurve(to: p(32.25, 52.7), control1: p(19.07, 52.7), control2: p(29.81, 52.7))
        path.addCurve(to: p(33.18, 52.41), control1: p(32.58, 52.7), control2: p(32.91, 52.6))
        path.addCurve(to: p(39.5, 40.21), control1: p(37.01, 49.69), control2: p(39.5, 45.24))
        path.addCurve(to: p(24.44, 25.25), control1: p(39.5, 31.95), control2: p(32.75, 25.25))
        path.addCurve(to: p(9.38, 40.21), control1: p(16.13, 25.25), control2: p(9.38, 31.95))
        path.addCurve(to: p(15.7, 52.4), control1: p(9.38, 45.24), control2: p(11.87, 49.69))
        path.closeSubpath()
        return path
    }
}

// The app's Fitness colors (css/app.css).
extension Color {
    static let brand = Color(red: 1, green: 112 / 255, blue: 47 / 255) // the logo
    static let coral = Color(red: 1, green: 122 / 255, blue: 92 / 255)
    static let lime = Color(red: 182 / 255, green: 242 / 255, blue: 74 / 255)
}

