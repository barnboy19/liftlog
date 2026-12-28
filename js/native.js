// Bridge to the iPhone app (Capacitor). Check isNative before calling these. haptic, statusBar,
// setRestAlert, setLiveActivity, setWatchWorkout, onWatch and healthAccess are also safe in a browser, where they do nothing. Plugins are read
// from window.Capacitor, which the native shell injects before any script runs; that keeps this
// project free of a bundler.
const cap = globalThis.Capacitor;
export const isNative = !!cap?.isNativePlatform?.();
const plugin = (name) => (isNative ? cap.Plugins?.[name] : undefined);

// ---------- haptics ----------
// Takes the same values as navigator.vibrate: a short tap in ms, or a pattern for bigger moments.
export function haptic(p) {
  const h = plugin('Haptics');
  if (!h) return false;
  const done = Array.isArray(p) ? h.notification({ type: 'SUCCESS' }) : h.impact({ style: p < 15 ? 'LIGHT' : 'MEDIUM' });
  done.catch(() => {});
  return true;
}

// ---------- status bar ----------
export function statusBar(dark) {
  plugin('SystemBars')?.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => {}); // DARK = light text
}

// ---------- share sheet ----------
export async function shareFile(filename, text) {
  const { uri } = await plugin('Filesystem').writeFile({ path: filename, data: text, directory: 'CACHE', encoding: 'utf8' });
  try {
    await plugin('Share').share({ title: filename, files: [uri] });
  } catch (err) {
    if (!/cancel/i.test(err?.message || '')) throw err; // closing the share sheet isn't an error
  }
}

// ---------- rest timer notification ----------
// iOS pauses the page when the phone locks, so the system has to announce the end of a rest.
// Pass { at, body } (at = ms timestamp) or null for "no rest running". Safe to call on every
// render: calls run one at a time, the latest wins, and nothing happens unless it changed. If
// notifications were off or scheduling failed, the next call tries again.
const REST_ID = 1;
let restWant = null;
let restHave = null; // key of what's scheduled, '' for nothing; null at launch, so a leftover alert is cleared
let restChain = Promise.resolve();
export function setRestAlert(alert) {
  if (!isNative) return;
  restWant = alert;
  restChain = restChain.then(applyRestAlert).catch((err) => console.warn('rest alert', err));
}
async function applyRestAlert() {
  const a = restWant && restWant.at > Date.now() ? restWant : null;
  const key = a ? `${a.at}|${a.body}` : '';
  if (key === restHave) return;
  const n = plugin('LocalNotifications');
  if (restHave !== '') {
    await n.cancel({ notifications: [{ id: REST_ID }] });
    restHave = '';
  }
  if (!a) return;
  await n.removeAllDeliveredNotifications(); // the last rest's alert is stale once a new one starts
  let { display } = await n.checkPermissions();
  if (display === 'prompt') ({ display } = await n.requestPermissions()); // asked on the first rest, when it makes sense
  if (display !== 'granted' || a.at <= Date.now()) return;
  await n.schedule({ notifications: [{ id: REST_ID, title: 'Rest is over', body: a.body, sound: 'default', schedule: { at: new Date(a.at) } }] });
  restHave = key;
}

// ---------- Live Activity: next set and rest countdown on the Lock Screen and Apple Watch ----------
// The app's own plugin (ios/App/App/LiveActivityPlugin.swift). Pass { exercise, setLabel, target } plus
// restStart and restEnd (seconds since 1970) while resting, or null to take it down. Like
// setRestAlert: safe to call on every render, the latest wins, and a failure is tried again. A call that
// iOS doesn't answer within PATIENCE doesn't hold up the next one.
const PATIENCE = 3000;
function latestOnly(name, send) {
  let want = null;
  let have = null; // what was sent last, '' for nothing; null at launch, so a leftover from a closed app is removed
  let chain = Promise.resolve();
  return (next) => {
    const p = plugin(name);
    if (!p) return;
    want = next;
    chain = chain.then(async () => {
      const key = want ? JSON.stringify(want) : '';
      if (key === have) return;
      await Promise.race([send(p, want), new Promise((r) => { setTimeout(r, PATIENCE); })]);
      have = key;
    }).catch((err) => console.warn(name, err));
  };
}
export const setLiveActivity = latestOnly('LiveActivity', (p, next) => (next ? p.show(next) : p.hide()));

// ---------- Apple Watch ----------
// The app's own plugin (ios/App/App/WatchWorkoutPlugin.swift) and watch app (ios/App/StrenloWatch/).
// Pass the open workout: { id, name, visible } plus what the Live Activity shows and what's needed to log
// from the watch (watchPlan in js/app.js). null sends nothing, because a workout only ends on the watch
// through watchEnd.
export const setWatchWorkout = latestOnly('WatchWorkout', (p, next) => (next ? p.update(next) : undefined));
export const watchStatus = async () => (await plugin('WatchWorkout')?.status()) ?? { installed: false, recording: '' };
export const askWatchAccess = async () => (await plugin('WatchWorkout').requestAccess()).access;
export const watchEnd = (options) => plugin('WatchWorkout').end(options);
export const watchDelete = (id) => plugin('WatchWorkout').deleteWorkout({ id });
export const watchSummaries = async () => (await plugin('WatchWorkout')?.summaries())?.summaries ?? [];
// Sets logged or undone on the watch. The iPhone keeps them until they're cleared.
export const watchSets = async () => (await plugin('WatchWorkout')?.sets())?.sets ?? [];
export const clearWatchSet = (key) => plugin('WatchWorkout').clearSet({ key });
export const clearWatchSummary = (id) => plugin('WatchWorkout').clearSummary({ id });
export const onWatch = (event, fn) => { plugin('WatchWorkout')?.addListener(event, fn); };

// ---------- files in the app's own Library folder ----------
export const libraryFile = {
  names: async () => (await plugin('Filesystem').readdir({ path: '', directory: 'LIBRARY' })).files.map((f) => f.name),
  read: async (path) => (await plugin('Filesystem').readFile({ path, directory: 'LIBRARY', encoding: 'utf8' })).data,
  write: (path, data) => plugin('Filesystem').writeFile({ path, data, directory: 'LIBRARY', encoding: 'utf8' }),
  remove: (path) => plugin('Filesystem').deleteFile({ path, directory: 'LIBRARY' }),
};

// ---------- Apple Health ----------
// The app's own plugin (ios/App/App/HealthPlugin.swift). Write-only. access is 'unavailable',
// 'prompt' (not asked yet), 'granted' or 'denied'.
export const healthAccess = async () => (await plugin('Health')?.status())?.access ?? 'unavailable';
export const askHealthAccess = async () => (await plugin('Health').requestAccess()).access;
// One at a time and in order, so an edit or delete never overtakes the save before it.
let healthChain = Promise.resolve();
function health(method, options) {
  const run = healthChain.then(() => plugin('Health')[method](options));
  healthChain = run.catch(() => {});
  return run;
}
export const healthSave = (entry) => health('saveWorkout', entry);
export const healthDelete = (id) => health('deleteWorkout', { id });
