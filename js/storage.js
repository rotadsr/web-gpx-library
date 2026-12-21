/**
 * Storage — IndexedDB wrapper for the GPX Library.
 * Stores route records (metadata + full GPX XML) persistently in the browser.
 */

const Storage = (() => {

  const DB_NAME    = 'gpx-library';
  const DB_VERSION = 1;
  const STORE      = 'routes';

  let db = null;

  function init() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = e => {
        const database = e.target.result;
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        }
      };

      req.onsuccess = e => {
        db = e.target.result;
        resolve();
      };

      req.onerror = e => reject(e.target.error);
    });
  }

  function newUid() {
    return (crypto.randomUUID && crypto.randomUUID()) ||
      'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /**
   * Save (insert or update) a route. Returns the record's id.
   * Every record carries a stable `uid` (survives export/import, unlike the
   * local autoincrement id) so incremental backups can track it as one file.
   */
  // Resolves only once the transaction has committed. A request can succeed and the
  // transaction still abort afterwards (e.g. storage quota exceeded), losing the write.
  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror    = e => { e.preventDefault(); reject(tx.error || e.target.error); };
      tx.onabort    = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  }

  function saveRoute(route) {
    const tx    = db.transaction(STORE, 'readwrite');
    const done  = txDone(tx);
    const store = tx.objectStore(STORE);
    const data  = { ...route, updatedAt: new Date().toISOString() };
    delete data._parsed; // transient in-memory cache of GPXParser.parse(); never persist a stale shape
    if (!data.createdAt) data.createdAt = data.updatedAt;

    let key;
    if (typeof data.id === 'number') {
      // In-memory copies may predate uids; keep the stored one rather than dropping it.
      store.get(data.id).onsuccess = e => {
        const existing = e.target.result;
        if (!data.uid) data.uid = (existing && existing.uid) || newUid();
        store.put(data).onsuccess = ev => { key = ev.target.result; };
      };
    } else {
      const d = { ...data };
      delete d.id;
      if (!d.uid) d.uid = newUid();
      store.add(d).onsuccess = e => { key = e.target.result; };
    }
    return done.then(() => key);
  }

  /** Give records saved before uids existed one. Doesn't touch updatedAt. */
  function ensureUids() {
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const req = store.openCursor();
      req.onsuccess = e => {
        const cursor = e.target.result;
        if (!cursor) return;
        if (!cursor.value.uid) cursor.update({ ...cursor.value, uid: newUid() });
        cursor.continue();
      };
      req.onerror = e => reject(e.target.error);
      tx.oncomplete = () => resolve();
      tx.onerror    = e => reject(e.target.error);
    });
  }

  function getAllRoutes() {
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = e => resolve(e.target.result);
      req.onerror   = e => reject(e.target.error);
    });
  }

  function deleteRoute(id) {
    const tx = db.transaction(STORE, 'readwrite');
    const done = txDone(tx);
    tx.objectStore(STORE).delete(id);
    return done;
  }

  /**
   * Serialize the full library to a JSON string for download.
   * @param {object} extra  - additional top-level collections to bundle in
   *                          (e.g. { places, placeCategories }); routes always
   *                          carry their own per-route data (e.g. logbook) as-is.
   */
  async function exportLibrary(extra = {}) {
    const routes = await getAllRoutes();
    return JSON.stringify({
      version:    1,
      exportedAt: new Date().toISOString(),
      routes,
      ...extra,
    }, null, 2);
  }

  /**
   * Import routes (and any bundled extra collections) from a JSON string.
   * @param {string} jsonString  - serialized library (from exportLibrary)
   * @param {'merge'|'overwrite'} mode
   * @param {function} [onExtra] - called with the full parsed object (minus
   *                               routes handling, which Storage owns) so the
   *                               caller can apply its own collections (e.g.
   *                               places/placeCategories) — not invoked when
   *                               jsonString is a bare routes array.
   * @returns {number} count of routes imported
   */
  async function importLibrary(jsonString, mode, onExtra) {
    let data;
    try {
      data = JSON.parse(jsonString);
    } catch {
      throw new Error('Invalid JSON file');
    }

    const isBareArray = Array.isArray(data);
    const routes = isBareArray ? data : (data.routes || []);
    const hasExtra = !isBareArray && data && (data.places || data.placeCategories);
    if (!routes.length && !hasExtra) throw new Error('No routes found in file');

    // Only replace the routes when the file actually has some: overwriting with a
    // places-only file must not wipe the route library.
    const replaceRoutes = mode === 'overwrite' && routes.length > 0;
    // Merge: a route whose uid is already in the library is the same route (e.g. the
    // same backup imported twice). Update it only if the imported copy is newer,
    // otherwise skip it — never add it again as a duplicate.
    const existingByUid = new Map(replaceRoutes ? [] :
      (await getAllRoutes()).filter(r => r.uid).map(r => [r.uid, r]));
    const seenUids = new Set();
    const now = new Date().toISOString();
    const records = [];
    for (const route of routes) {
      const r = { ...route };
      delete r.id;      // local autoincrement key: never trust the file's
      delete r._parsed;
      if (r.uid && seenUids.has(r.uid)) continue; // repeated within the file itself
      const existing = r.uid ? existingByUid.get(r.uid) : null;
      if (existing) {
        const newer = r.updatedAt && (!existing.updatedAt || r.updatedAt > existing.updatedAt);
        if (!newer) { seenUids.add(r.uid); continue; }
        r.id = existing.id; // replace the existing record in place
      }
      if (!r.createdAt) r.createdAt = now;
      if (!r.updatedAt) r.updatedAt = now;
      if (!r.uid) r.uid = newUid();
      seenUids.add(r.uid);
      records.push(r);
    }

    // One transaction for the clear and every insert: if anything fails (bad record,
    // quota), it all rolls back and the existing library is left untouched.
    if (records.length) {
      const tx = db.transaction(STORE, 'readwrite');
      const done = txDone(tx);
      const store = tx.objectStore(STORE);
      try {
        if (replaceRoutes) store.clear();
        for (const r of records) store.put(r); // put: adds new records, replaces updated ones
      } catch (err) { // e.g. DataCloneError on a malformed record: undo the clear too
        tx.abort();
        await done.catch(() => {});
        throw err;
      }
      await done;
    }
    const count = records.length;

    if (typeof onExtra === 'function' && !isBareArray) onExtra(data);

    return count;
  }

  return { init, saveRoute, ensureUids, getAllRoutes, deleteRoute, exportLibrary, importLibrary };
})();
