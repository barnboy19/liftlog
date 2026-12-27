// iPhone app only: the Apple Watch app (Settings → Apple Watch). The watch logs sets, records heart rate
// and calories, and saves the workout to Health; this file takes in what it sends back.
//
// workout.watchSets = keys of the sets logged and undone on the watch that are already stored here. The watch
// is told about them (`got`), and a second copy of one is ignored, even if the set was deleted since.
//
// workout.watch says who saves it to Health:
//   { pending: <when it was finished> }  the watch is recording it; its summary hasn't arrived
//   { saved: true }                      the watch saved it, so the iPhone must not
//   missing                              the iPhone saves it, as without a watch
// workout.hr = { avg, max } and workout.kcal come from the summary.
import { db } from './db.js';
import { settings, saveSettings, nowIso } from './data.js';
import { isNative, watchStatus, askWatchAccess, watchEnd, watchDelete, watchSummaries, clearWatchSummary, watchSets, clearWatchSet } from './native.js';

const PATIENCE = 10 * 60 * 1000; // how long a summary may take before the iPhone saves the workout itself

export const watchOn = () => isNative && !!settings.watch;

// Turns it on and returns the access iOS gave for saving workouts; it stays off unless that's 'granted'.
export async function turnOnWatch() {
  const access = await askWatchAccess();
  await saveSettings({ watch: access === 'granted' });
  return access;
}

// Call before storing a finished workout: marks it when the watch is recording it.
export async function markWatched(w) {
  if (!watchOn()) return;
  // Never let a slow answer hold up Finish.
  const status = await Promise.race([watchStatus(), new Promise((r) => setTimeout(r, 1500))]).catch(() => null);
  if (status?.recording === w.id) w.watch = { pending: nowIso() };
}
export const endOnWatch = (id, { discard = false } = {}) => (watchOn() ? watchEnd({ id, discard }) : Promise.resolve());
export const deleteOnWatch = (w) => (isNative && w?.watch?.saved ? watchDelete(w.id) : Promise.resolve());

// Store the summaries that have arrived. Calls save(workout) for each one the iPhone has to save itself.
// Returns the ids of the workouts that changed.
export async function takeWatchSummaries(save) {
  if (!isNative) return [];
  const changed = [];
  for (const s of await watchSummaries()) {
    const w = await db.get('workouts', s.id);
    if (w && !s.discarded) {
      if (s.avgHr) w.hr = { avg: s.avgHr, max: s.maxHr || s.avgHr };
      if (s.kcal) w.kcal = s.kcal;
      if (s.saved) w.watch = { saved: true }; else delete w.watch;
      await db.put('workouts', w);
      if (!s.saved) save(w);
      changed.push(w.id);
    }
    await clearWatchSummary(s.id); // only after it's stored
  }
  return changed;
}

// Sets logged on the watch: { type: 'log', key, id: <workout>, ex, at, kind, w, r, d, dist, unit, distUnit, warm }
// or { type: 'undo', key, set: <key of the log>, id }. Each is handed to store(workout, op, workout.watchSets)
// once, oldest first; store saves the workout along with the set. Returns how many were new.
let setChain = Promise.resolve();
export function takeWatchSets(store) {
  const run = setChain.then(async () => { // one run at a time, so none is taken twice
    if (!isNative) return 0;
    let taken = 0;
    for (const op of (await watchSets()).sort((a, b) => a.at - b.at)) {
      const w = await db.get('workouts', op.id);
      if (w && !w.watchSets?.includes(op.key)) {
        // Undoing also settles the log itself, in case that one arrives later.
        await store(w, op, [...(w.watchSets || []), op.key, ...(op.set ? [op.set] : [])]);
        taken++;
      }
      await clearWatchSet(op.key); // only after it's stored
    }
    return taken;
  });
  setChain = run.catch(() => {});
  return run;
}

// The watch ran out of battery, or was left at the gym: stop waiting and save from the iPhone.
export async function giveUpOnWatch(save, now = Date.now()) {
  if (!isNative) return;
  for (const w of await db.all('workouts')) {
    if (!w.watch?.pending || now - new Date(w.watch.pending) < PATIENCE) continue;
    delete w.watch;
    await db.put('workouts', w);
    save(w);
  }
}
