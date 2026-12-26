// iPhone app only: copies finished workouts and activities to Apple Health (Settings → Apple Health).
// LiftLog's own data stays the source of truth; nothing is read back.
import { settings, saveSettings, allWorkouts } from './data.js';
import { isNative, healthAccess, askHealthAccess, healthSave, healthDelete } from './native.js';

export const healthOn = () => isNative && !!settings.health;

// What Health should show for this workout, or null if it doesn't belong there: unfinished, or no length.
function entryFor(w, dayName) {
  if (!w.endedAt) return null;
  const activity = w.kind === 'activity';
  if (activity && !w.durationMin) return null;
  let start = new Date(w.startedAt).getTime() / 1000;
  let end = new Date(w.endedAt).getTime() / 1000;
  if (!(end > start)) return null;
  // Activities are logged by day and length, so one logged today can end later than now. Health rejects that.
  const over = end - Date.now() / 1000;
  if (over > 0) { start -= over; end -= over; }
  return { id: w.id, type: activity ? w.activity.toLowerCase() : 'strength', name: activity ? w.activity : dayName || 'Workout', manual: activity, start, end };
}

// Call after a workout or activity is finished, edited or put back. Throws if Health refuses.
export async function syncToHealth(w, dayName) {
  if (!healthOn() || w.watch) return; // the watch saves this one (js/watch.js)
  const entry = entryFor(w, dayName);
  if (!entry) return healthDelete(w.id); // e.g. the minutes were removed from an activity
  if (await healthAccess() === 'prompt') await askHealthAccess(); // a backup from another phone turned this on
  return healthSave(entry);
}
export async function removeFromHealth(id) {
  if (healthOn()) await healthDelete(id);
}

// Turns it on and returns the access iOS gave; it stays off unless that's 'granted'.
export async function turnOnHealth() {
  let access = await healthAccess();
  if (access === 'prompt') access = await askHealthAccess();
  await saveSettings({ health: access === 'granted' });
  return access;
}

export const pastForHealth = async () => (await allWorkouts()).filter((w) => !w.watch && entryFor(w));
// Safe to repeat: Health replaces a workout it already has from LiftLog. One refusal doesn't stop the rest.
export async function addPastToHealth(nameOf) {
  const past = await pastForHealth();
  let saved = 0;
  for (const w of past) {
    try { await syncToHealth(w, nameOf(w)); saved++; } catch (err) { console.warn('health', w.id, err); }
  }
  return { saved, failed: past.length - saved };
}
