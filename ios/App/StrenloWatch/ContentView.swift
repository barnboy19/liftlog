import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var workout: WorkoutManager

    var body: some View {
        switch workout.phase {
        case .idle:
            Message(text: "Start a workout in Strenlo on your iPhone.")
        case .starting:
            Message(icon: "heart.fill", text: "Starting…")
        case .saving:
            Message(icon: "checkmark.circle.fill", text: "Saving…")
        case .failed(let reason):
            Message(icon: "exclamationmark.triangle.fill", text: reason)
        case .running:
            TabView {
                WorkoutView()
                EndView()
            }
            .tabViewStyle(.verticalPage)
        }
    }
}

struct Message: View {
    var icon: String? = nil // an SF Symbol; without one, the Strenlo logo
    let text: String

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                if let icon {
                    Image(systemName: icon).font(.title).foregroundStyle(Color.coral)
                } else {
                    Image("Logo").accessibilityHidden(true)
                }
                Text(text).font(.headline).multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 20)
        }
    }
}

/// Next set, rest countdown, heart rate and calories.
struct WorkoutView: View {
    @EnvironmentObject private var workout: WorkoutManager

    var body: some View {
        let plan = workout.plan
        // Redraws at the end of the rest, so the countdown turns into "Go" by itself.
        TimelineView(.explicit([.now, plan.restEnd ?? .now].filter { $0 >= .now })) { _ in
            VStack(alignment: .leading, spacing: 2) {
                Text(plan.exercise.isEmpty ? "Pick an exercise" : plan.exercise)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(plan.target.isEmpty ? plan.setLabel : plan.target)
                    .font(.title2.bold())
                if !plan.target.isEmpty {
                    Text(plan.setLabel).font(.caption.weight(.semibold)).foregroundStyle(Color.coral)
                }
                Spacer(minLength: 2)
                if let rest = plan.restRange {
                    if rest.upperBound > .now {
                        Text(timerInterval: rest, countsDown: true)
                            .font(.system(size: 40, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(Color.coral)
                    } else {
                        Text("Go").font(.system(size: 40, weight: .bold)).foregroundStyle(Color.lime)
                    }
                } else if let started = workout.startedAt {
                    Text(started, style: .timer).font(.system(size: 34, weight: .bold)).monospacedDigit()
                }
                Spacer(minLength: 2)
                HStack(spacing: 12) {
                    Label(workout.heartRate > 0 ? "\(workout.heartRate)" : "--", systemImage: "heart.fill")
                        .foregroundStyle(Color.coral)
                        .accessibilityLabel("Heart rate \(workout.heartRate)")
                    Label("\(workout.calories)", systemImage: "flame.fill")
                        .foregroundStyle(Color.gold)
                        .accessibilityLabel("\(workout.calories) active calories")
                }
                .font(.headline)
                .monospacedDigit()
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
        }
    }
}

/// For when the iPhone isn't around. Normally Finish on the iPhone ends the workout here too.
struct EndView: View {
    @EnvironmentObject private var workout: WorkoutManager
    @State private var asking = false

    var body: some View {
        VStack(spacing: 10) {
            Text("Finish in Strenlo on your iPhone to see your recap.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button("End on watch", role: .destructive) { asking = true }
        }
        .confirmationDialog("Stop heart rate and save?", isPresented: $asking) {
            Button("End and save", role: .destructive) { workout.end() }
        }
    }
}

// The app's Fitness colors (css/app.css).
extension Color {
    static let coral = Color(red: 1, green: 122 / 255, blue: 92 / 255)
    static let lime = Color(red: 182 / 255, green: 242 / 255, blue: 74 / 255)
    static let gold = Color(red: 1, green: 210 / 255, blue: 63 / 255)
}
