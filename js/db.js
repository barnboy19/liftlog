// Tiny promise wrapper around IndexedDB. No dependencies.
// Every write resolves only after its transaction commits, so data is on disk
// before the UI says "logged".

const DB_NAME = 'strenlo';
const OLD_DB_NAME = 'liftlog'; // the app's name until v25
const DB_VERSION = 2;
export const STORES = ['exercises', 'workouts', 'sets', 'meta', 'body', 'prs'];

let dbPromise;
let writeHook = null;
export const onWrite = (fn) => { writeHook = fn; }; // called after every committed write

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // Upgrades run step by step from whatever version is on the phone; existing data is kept.
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (ev.oldVersion < 1) {
        const ex = db.createObjectStore('exercises', { keyPath: 'id' });
        ex.createIndex('name', 'name');
        const wo = db.createObjectStore('workouts', { keyPath: 'id' });
        wo.createIndex('startedAt', 'startedAt');
        const st = db.createObjectStore('sets', { keyPath: 'id' });
        st.createIndex('workoutId', 'workoutId');
        st.createIndex('exerciseId', 'exerciseId');
        st.createIndex('loggedAt', 'loggedAt');
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (ev.oldVersion < 2) {
        // body: weight / body-fat / measurement entries over time
        db.createObjectStore('body', { keyPath: 'id' }).createIndex('date', 'date');
        // prs: personal records entered by hand (set-shaped, plus manual: true)
        db.createObjectStore('prs', { keyPath: 'id' }).createIndex('exerciseId', 'exerciseId');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close(); // let a newer version of the app upgrade
      db.onclose = () => { dbPromise = null; }; // iOS can drop the connection in the background: reopen on next use
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// Run fn(tx) inside one transaction; resolves with fn's request result once committed.
async function run(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    const r = fn(tx);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    tx.oncomplete = () => { resolve(result); if (mode === 'readwrite') writeHook?.(); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// The database under the app's old name, or null if this device never had one.
function openOld() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OLD_DB_NAME);
    let missing = false;
    req.onupgradeneeded = () => { missing = true; req.transaction.abort(); }; // don't leave an empty one behind
    req.onsuccess = () => resolve(req.result);
    req.onerror = (ev) => { if (missing) { ev.preventDefault(); resolve(null); } else reject(req.error); };
  });
}

// Call before seeding. Copies everything over once, on the first launch under the new name.
// The old database stays as it was, until "Erase all data".
export async function copyOldData() {
  if (await db.get('meta', 'seeded')) return;
  const old = await openOld();
  if (!old) return;
  try {
    const stores = STORES.filter((n) => old.objectStoreNames.contains(n));
    if (!stores.length) return;
    const rows = await new Promise((resolve, reject) => {
      const tx = old.transaction(stores, 'readonly');
      const reqs = stores.map((n) => tx.objectStore(n).getAll());
      tx.oncomplete = () => resolve(reqs.map((r) => r.result));
      tx.onabort = () => reject(tx.error);
    });
    await db.txn(stores, (s) => stores.forEach((n, i) => rows[i].forEach((r) => s[n].put(r))));
  } finally { old.close(); }
}

export const deleteOldData = () => new Promise((resolve, reject) => {
  const req = indexedDB.deleteDatabase(OLD_DB_NAME);
  req.onsuccess = () => resolve();
  req.onerror = () => reject(req.error);
});

export const db = {
  get: (store, key) => run(store, 'readonly', (tx) => tx.objectStore(store).get(key)),
  all: (store) => run(store, 'readonly', (tx) => tx.objectStore(store).getAll()),
  byIndex: (store, index, value) =>
    run(store, 'readonly', (tx) => tx.objectStore(store).index(index).getAll(value)),
  put: (store, value) => run(store, 'readwrite', (tx) => tx.objectStore(store).put(value)),
  del: (store, key) => run(store, 'readwrite', (tx) => tx.objectStore(store).delete(key)),
  putMany: (store, values) =>
    run(store, 'readwrite', (tx) => { const s = tx.objectStore(store); values.forEach((v) => s.put(v)); }),
  // Multi-store atomic transaction: fn receives an object of object stores.
  txn: (stores, fn) =>
    run(stores, 'readwrite', (tx) => { fn(Object.fromEntries(stores.map((n) => [n, tx.objectStore(n)]))); }),
  // Walk an index newest-first; cb returns false to stop.
  iterateDesc: async (store, index, cb) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).index(index).openCursor(null, 'prev');
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        if (cb(c.value) === false) return;
        c.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};
