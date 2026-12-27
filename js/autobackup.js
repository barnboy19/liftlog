// iPhone app only: keeps a copy of all data in a file next to the database.
// iOS may clear a web view's IndexedDB when the phone runs low on space; files in the app's
// Library folder aren't cleared, and they're included in the phone's own iCloud/Finder backups.
// Two files are written in turn, so an interrupted write never damages the only good copy.
import { db, onWrite } from './db.js';
import { exportJson, importJson, isBackup } from './data.js';
import { isNative, libraryFile } from './native.js';

const FILES = ['autobackup-a.json', 'autobackup-b.json'];
const DELAY = 3000;
const RETRY = 30000; // after a failed write
let next = 0;      // which file to write next
let dirty = false;
let hadData = false; // there was something to lose this session, so an empty database now means it was deleted
let timer = null;
let writing = Promise.resolve();

const KINDS = ['workouts', 'sets', 'body', 'prs'];
const hasData = (data) => KINDS.some((k) => data[k]?.length);

async function readAll() {
  // Look before reading, so a first launch doesn't log errors. If the listing fails, try both files anyway.
  const names = await libraryFile.names().catch(() => FILES);
  const found = await Promise.all(FILES.map(async (f, i) => {
    if (!names.includes(f)) return null;
    try {
      const data = JSON.parse(await libraryFile.read(f));
      return isBackup(data) ? { i, data } : null;
    } catch { return null; } // half-written
  }));
  return found.filter(Boolean).sort((a, b) => String(b.data.exportedAt).localeCompare(String(a.data.exportedAt)));
}

// Call before seeding. A database that was never seeded but has a backup file was cleared by iOS
// (or the phone was restored), so load the newest copy. Returns the import counts, or null.
export async function restoreIfCleared() {
  if (!isNative) return null;
  const [newest] = await readAll();
  if (newest) next = 1 - newest.i; // keep the newest copy until the other file is written
  if (!newest || await db.get('meta', 'seeded')) return null;
  const counts = await importJson(newest.data);
  return hasData(newest.data) ? counts : null;
}

async function save() {
  dirty = false;
  clearTimeout(timer); timer = null;
  const data = await exportJson();
  // Deleting your last workout has to reach the copy too, or a restore would bring it back. But a
  // database that was already empty at launch may be a failed restore: leave the copy alone then.
  if (hasData(data)) hadData = true;
  else if (!hadData || !await db.get('meta', 'seeded')) return;
  await libraryFile.write(FILES[next], JSON.stringify(data));
  next = 1 - next;
}
function flush() {
  clearTimeout(timer); timer = null;
  if (!dirty) return;
  writing = writing.then(save).catch((err) => {
    console.warn('auto-backup', err);
    dirty = true;
    timer ??= setTimeout(flush, RETRY);
  });
}

export async function startAutoBackup() {
  if (!isNative) return;
  hadData = (await Promise.all(KINDS.map((k) => db.all(k)))).some((rows) => rows.length);
  onWrite(() => { dirty = true; timer ??= setTimeout(flush, DELAY); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); }); // iOS is about to pause us
}

// "Erase all data" has to erase the copies too. Throws if one is left behind.
export async function eraseAutoBackup() {
  if (!isNative) return;
  await writing;
  clearTimeout(timer); timer = null; dirty = false; hadData = false;
  const names = await libraryFile.names();
  await Promise.all(FILES.filter((f) => names.includes(f)).map((f) => libraryFile.remove(f)));
}
