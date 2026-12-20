// Tiny IndexedDB wrapper. Stores:
//   codes:     price cache, one record per code (persists across sessions)
//   sightings: codes seen per session  (key [session, code])
const DB_NAME = 'binscan', VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('codes')) db.createObjectStore('codes', { keyPath: 'code' });
      if (!db.objectStoreNames.contains('sightings')) {
        const s = db.createObjectStore('sightings', { keyPath: ['session', 'code'] });
        s.createIndex('session', 'session');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  async allCodes() { return tx('codes', 'readonly', s => reqP(s.getAll())); },
  async putCode(rec) { return tx('codes', 'readwrite', s => { s.put(rec); }); },
  async sessionSightings(session) {
    return tx('sightings', 'readonly', s => reqP(s.index('session').getAll(session)));
  },
  async putSighting(rec) { return tx('sightings', 'readwrite', s => { s.put(rec); }); },
  async clearCodes() { return tx('codes', 'readwrite', s => { s.clear(); }); },
  async clearSightings() { return tx('sightings', 'readwrite', s => { s.clear(); }); }
};
