import Foundation

/// One exercise of the open workout, with the values its next set would be logged with.
struct Exercise: Equatable, Identifiable {
    /// The numbers of a set. Weight and distance are in the units of the plan.
    struct Values: Equatable {
        var weight = 0.0
        var reps = 0
        var seconds = 0
        var distance = 0.0
    }
    enum Field { case weight, reps, seconds, distance }

    var id = ""
    var name = ""
    var kind = "weight" // weight, hold, time or cardio, as in js/data.js
    var number = 1 // of its next set, not counting warm-ups
    var warmUp = false
    var values = Values()
    var rest = 0.0 // seconds after a set; 0 = no timer
    var next: String? // the exercise a set moves on to, in a superset

    var fields: [Field] {
        switch kind {
        case "hold": [.weight, .seconds]
        case "time": [.seconds]
        case "cardio": [.seconds, .distance]
        default: [.weight, .reps]
        }
    }
    var setLabel: String { warmUp ? "Warm-up" : "Set \(number)" }
    /// The iPhone doesn't log an empty set either.
    var canLog: Bool { kind == "weight" ? values.reps > 0 : values.seconds > 0 }

    /// The same steps as − and + on the iPhone.
    mutating func adjust(_ field: Field, by steps: Int, weightStep: Double) {
        let tidy = { (value: Double) in max(0, (value * 100).rounded() / 100) }
        switch field {
        case .weight: values.weight = tidy(values.weight + Double(steps) * weightStep)
        case .reps: values.reps = max(1, values.reps + steps)
        case .distance: values.distance = tidy(values.distance + Double(steps) * 0.1)
        case .seconds:
            let step = kind == "cardio" ? 60 : kind == "hold" ? 5 : 15
            let near = Int((Double(values.seconds) / Double(step)).rounded()) * step
            values.seconds = max(step, near + steps * step)
        }
    }
}

/// A set logged or undone on the watch. It counts here right away, and is sent again and again in the
/// plan's place until the iPhone says it has it (Plan.received).
struct WatchSet: Equatable, Codable {
    var key: String
    var undoes: String? // key of the set this removes
    var workout: String
    var exercise: String
    var kind: String
    var at: Date
    var warmUp: Bool
    var weight: Double
    var reps: Int
    var seconds: Int
    var distance: Double
    var unit: String
    var distanceUnit: String

    /// What the iPhone gets; js/watch.js describes it.
    var message: [String: Any] {
        if let undoes { return ["type": "undo", "key": key, "set": undoes, "id": workout, "at": at.timeIntervalSince1970] }
        return ["type": "log", "key": key, "id": workout, "ex": exercise, "kind": kind, "at": at.timeIntervalSince1970,
                "warm": warmUp, "w": weight, "r": reps, "d": seconds, "dist": distance, "unit": unit, "distUnit": distanceUnit]
    }
    var values: Exercise.Values { .init(weight: weight, reps: reps, seconds: seconds, distance: distance) }

    func undo(at date: Date) -> WatchSet {
        var undo = self
        undo.key = key + ":undo"
        undo.undoes = key
        undo.at = date
        return undo
    }
}

/// The open workout, as the iPhone last described it (syncRest in js/app.js).
struct Plan: Equatable {
    var id = ""
    var name = ""
    var focus = "" // the exercise to log next
    var exercises: [Exercise] = []
    var received: Set<String> = [] // keys of the watch's sets that the iPhone has stored
    var unit = "lb"
    var distanceUnit = "mi"
    var weightStep = 5.0
    var restStart: Date?
    var restEnd: Date?
    var buzz = false // the watch announces the end of this rest, because it logged the set
    var lastSet = "" // the newest set, wherever it was logged
    var focusAt = Date.distantPast // when the iPhone moved to `focus`

    /// A set was logged on the iPhone since `old`, so the watch goes where the iPhone is.
    func hasNewSet(since old: Plan) -> Bool {
        !lastSet.isEmpty && lastSet != old.lastSet && !received.contains(lastSet)
    }

    var restRange: ClosedRange<Date>? {
        guard let restStart, let restEnd, restStart < restEnd else { return nil }
        return restStart...restEnd
    }

    init() {}
    init(_ message: [String: Any]) {
        let number = { (value: Any?) in (value as? NSNumber)?.doubleValue ?? 0 }
        let date = { (key: String) in (message[key] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) } }
        id = message["id"] as? String ?? ""
        name = message["name"] as? String ?? ""
        focus = message["focus"] as? String ?? ""
        exercises = (message["exercises"] as? [[String: Any]] ?? []).map { item in
            Exercise(id: item["id"] as? String ?? "", name: item["name"] as? String ?? "", kind: item["kind"] as? String ?? "weight",
                     number: Int(number(item["n"])), warmUp: item["warm"] as? Bool ?? false,
                     values: .init(weight: number(item["w"]), reps: Int(number(item["r"])), seconds: Int(number(item["d"])), distance: number(item["dist"])),
                     rest: number(item["rest"]), next: item["next"] as? String)
        }
        received = Set(message["got"] as? [String] ?? [])
        unit = message["unit"] as? String ?? unit
        distanceUnit = message["distUnit"] as? String ?? distanceUnit
        if number(message["step"]) > 0 { weightStep = number(message["step"]) }
        restStart = date("restStart")
        restEnd = date("restEnd")
        buzz = message["buzz"] as? Bool ?? false
        lastSet = message["lastSet"] as? String ?? ""
        focusAt = date("focusAt") ?? .distantPast
    }

    /// The plan once the iPhone has caught up. It may be asleep in a pocket, so the watch doesn't wait for it.
    /// Whatever happened last wins: an older set from here doesn't undo a move or a rest from the iPhone.
    /// This has to end up the same as storeWatchSet in js/app.js.
    func applying(_ sets: [WatchSet]) -> Plan {
        var plan = self
        let waiting = sets.filter { $0.workout == id && !received.contains($0.key) }
        let undone = Set(waiting.compactMap(\.undoes))
        for set in waiting {
            guard let i = plan.exercises.firstIndex(where: { $0.id == set.exercise }) else { continue }
            let movesOn = set.at >= focusAt
            let newestRest = set.at >= restStart ?? .distantPast
            if let undoes = set.undoes {
                guard received.contains(undoes) else { continue } // the iPhone never counted it
                if !set.warmUp { plan.exercises[i].number = max(1, plan.exercises[i].number - 1) }
                if movesOn { plan.focus = set.exercise }
                if newestRest { plan.clearRest() }
            } else if !undone.contains(set.key) {
                let exercise = plan.exercises[i]
                plan.exercises[i].values = set.values
                plan.exercises[i].warmUp = set.warmUp
                if !set.warmUp { plan.exercises[i].number += 1 }
                if movesOn { plan.focus = set.warmUp ? set.exercise : exercise.next ?? set.exercise }
                guard newestRest else { continue }
                plan.clearRest()
                if exercise.rest > 0 {
                    plan.restStart = set.at
                    plan.restEnd = set.at.addingTimeInterval(exercise.rest)
                    plan.buzz = true
                }
            }
        }
        return plan
    }

    private mutating func clearRest() {
        restStart = nil
        restEnd = nil
        buzz = false
    }
}
