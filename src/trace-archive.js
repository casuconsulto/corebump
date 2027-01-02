// trace segment archive: old event-log segments rotated out of
// memory land here (IndexedDB in the browser, capped count+bytes,
// oldest evicted). memory fallback is labeled volatile, never
// presented as nonvolatile.

export const TRACE_ARCHIVE_CAPS = Object.freeze({
  maxSegments: 64,
  maxBytes: 32 * 1024 * 1024,
});

function segmentBytes(segment) {
  try { return JSON.stringify(segment).length; } catch { return 0; }
}

export function createMemoryTraceArchive(caps = {}) {
  const maxSegments = caps.maxSegments ?? TRACE_ARCHIVE_CAPS.maxSegments;
  const maxBytes = caps.maxBytes ?? TRACE_ARCHIVE_CAPS.maxBytes;
  const segments = [];
  return {
    kind: 'memory-volatile',
    caps: { maxSegments, maxBytes },
    segments,
    async put(segment) {
      segments.push({ ...segment, bytes: segmentBytes(segment), storedAt: Date.now() });
      let total = segments.reduce((sum, s) => sum + s.bytes, 0);
      while (segments.length > maxSegments || total > maxBytes) {
        total -= segments.shift().bytes;
      }
      return { stored: true, segments: segments.length, bytes: total };
    },
  };
}

export function createIndexedDbTraceArchive({
  indexedDB: idb = typeof indexedDB !== 'undefined' ? indexedDB : null,
  dbName = 'corebump-trace-archive',
  maxSegments = TRACE_ARCHIVE_CAPS.maxSegments,
  maxBytes = TRACE_ARCHIVE_CAPS.maxBytes,
} = {}) {
  if (!idb) return createMemoryTraceArchive({ maxSegments, maxBytes });
  let dbPromise = null;
  const open = () => {
    dbPromise ??= new Promise((resolve, reject) => {
      const request = idb.open(dbName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('segments', { keyPath: 'id', autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  };
  const tx = async (mode, run) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('segments', mode);
      const store = transaction.objectStore('segments');
      let result;
      run(store, (value) => { result = value; });
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  };
  return {
    kind: 'indexeddb',
    caps: { maxSegments, maxBytes },
    async put(segment) {
      const record = { ...segment, bytes: segmentBytes(segment), storedAt: Date.now() };
      await tx('readwrite', (store) => { store.add(record); });
      // prune oldest beyond caps, same transaction discipline
      const all = await tx('readonly', (store, done) => {
        const request = store.getAll();
        request.onsuccess = () => done(request.result);
      });
      let total = all.reduce((sum, s) => sum + (s.bytes ?? 0), 0);
      const evict = [];
      for (const old of all) {
        if (all.length - evict.length <= maxSegments && total <= maxBytes) break;
        evict.push(old.id);
        total -= old.bytes ?? 0;
      }
      if (evict.length) {
        await tx('readwrite', (store) => { for (const id of evict) store.delete(id); });
      }
      return { stored: true, segments: all.length - evict.length, bytes: total, evicted: evict.length };
    },
  };
}
