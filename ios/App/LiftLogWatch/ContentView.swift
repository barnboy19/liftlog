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
            RunningView()
        }
    }
}

/// Swipe left for the exercises, right for undo and End. The crown belongs to the weight and reps.
struct RunningView: View {
    private enum Page { case options, set, exercises }
    @State private var page = Page.set

    var body: some View {
        TabView(selection: $page) {
            OptionsView().tag(Page.options)
            SetView().tag(Page.set)
            ExercisesView { page = .set }.tag(Page.exercises)
        }
        .tabViewStyle(.page)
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

/// The next set, ready to log, with the rest countdown, heart rate and calories.
struct SetView: View {
    @EnvironmentObject private var workout: WorkoutManager
    @State private var field = Exercise.Field.weight
    @State private var crown = 0.0

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let exercise = workout.current {
                logger(exercise)
            } else {
                Text("Add an exercise in Strenlo on your iPhone.")
                    .font(.headline)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                RestClock()
            }
            HeartRow()
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .padding(.horizontal, 4)
    }

    @ViewBuilder
    private func logger(_ exercise: Exercise) -> some View {
        let selected = exercise.fields.contains(field) ? field : exercise.fields[0]
        Text(exercise.name).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        HStack {
            Text(exercise.setLabel).font(.headline).foregroundStyle(Color.coral)
            Spacer()
            RestClock()
        }
        HStack(spacing: 6) {
            ForEach(exercise.fields, id: \.self) { item in
                ValueBox(exercise: exercise, field: item, selected: item == selected) { field = item }
            }
        }
        .focusable()
        .digitalCrownRotation($crown, from: -100_000, through: 100_000, by: 1, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
        .onChange(of: crown) { old, new in
            let steps = Int(new.rounded()) - Int(old.rounded())
            if steps != 0 { workout.adjust(selected, by: steps) }
        }
        Button { workout.logSet() } label: {
            Text(exercise.warmUp ? "Log warm-up" : "Log set \(exercise.number)")
                .font(.headline)
                .foregroundStyle(.black)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(Color.coral, in: Capsule())
        }
        .buttonStyle(.plain) // the standard one is so tall that it squeezes the weight and reps
        .opacity(exercise.canLog ? 1 : 0.4)
        .disabled(!exercise.canLog)
    }
}

/// Weight, reps, time or distance. Tap it, then turn the crown.
struct ValueBox: View {
    @EnvironmentObject private var workout: WorkoutManager
    let exercise: Exercise
    let field: Exercise.Field
    let selected: Bool
    let select: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value).font(.system(size: 28, weight: .bold)).monospacedDigit()
            if field != .seconds { Text(label).font(.caption2).foregroundStyle(.secondary) } // 0:45 speaks for itself
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.coral, lineWidth: selected ? 2 : 0))
        .contentShape(Rectangle())
        .onTapGesture(perform: select)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(value)
        .accessibilityAdjustableAction { workout.adjust(field, by: $0 == .increment ? 1 : -1) }
    }

    private var value: String {
        let values = exercise.values
        switch field {
        case .weight: return values.weight == 0 && exercise.kind == "weight" ? "BW" : values.weight.formatted(.number.precision(.fractionLength(0...2)))
        case .reps: return "\(values.reps)"
        case .seconds: return Duration.seconds(values.seconds).formatted(.time(pattern: values.seconds < 3600 ? .minuteSecond : .hourMinuteSecond))
        case .distance: return values.distance == 0 ? "–" : values.distance.formatted(.number.precision(.fractionLength(0...2)))
        }
    }
    private var label: String {
        switch field {
        case .weight: workout.plan.unit
        case .reps: "reps"
        case .seconds: "time"
        case .distance: workout.plan.distanceUnit
        }
    }
}

/// The rest countdown, then "Go". The workout's time when there's no rest to count.
struct RestClock: View {
    @EnvironmentObject private var workout: WorkoutManager

    var body: some View {
        // Redraws at the end of the rest, so the countdown turns into "Go" by itself.
        TimelineView(.explicit([.now, workout.plan.restEnd ?? .now].filter { $0 >= .now })) { _ in
            if let rest = workout.plan.restRange {
                if rest.upperBound > .now {
                    Text(timerInterval: rest, countsDown: true).foregroundStyle(Color.coral)
                } else {
                    Text("Go").foregroundStyle(Color.lime)
                }
            } else if let started = workout.startedAt {
                Text(started, style: .timer)
            }
        }
        .font(.system(size: 28, weight: .bold))
        .monospacedDigit()
        .multilineTextAlignment(.trailing)
    }
}

struct HeartRow: View {
    @EnvironmentObject private var workout: WorkoutManager

    var body: some View {
        HStack(spacing: 12) {
            Label(workout.heartRate > 0 ? "\(workout.heartRate)" : "--", systemImage: "heart.fill")
                .foregroundStyle(Color.coral)
                .accessibilityLabel("Heart rate \(workout.heartRate)")
            Label("\(workout.calories)", systemImage: "flame.fill")
                .foregroundStyle(Color.gold)
                .accessibilityLabel("\(workout.calories) active calories")
        }
        .font(.subheadline.weight(.semibold))
        .monospacedDigit()
    }
}

/// Every exercise of the workout. New ones are added on the iPhone.
struct ExercisesView: View {
    @EnvironmentObject private var workout: WorkoutManager
    let done: () -> Void

    var body: some View {
        List {
            if let current = workout.current {
                Toggle("Warm-up", isOn: Binding(get: { current.warmUp }, set: workout.setWarmUp))
            }
            ForEach(workout.plan.exercises) { exercise in
                Button {
                    workout.choose(exercise.id)
                    done()
                } label: {
                    VStack(alignment: .leading) {
                        Text(exercise.name).font(.headline).foregroundStyle(exercise.id == workout.current?.id ? Color.coral : .primary)
                        Text(exercise.number == 2 ? "1 set" : "\(exercise.number - 1) sets").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

/// Undo a slip, or end the recording when the iPhone isn't around. Normally Finish on the iPhone ends the
/// workout here too.
struct OptionsView: View {
    @EnvironmentObject private var workout: WorkoutManager
    @State private var asking = false

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                if workout.undoable != nil {
                    Button("Undo last set") { workout.undo() }
                }
                Text("Finish in Strenlo on your iPhone to see your recap.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Button("End on watch", role: .destructive) { asking = true }
            }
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
