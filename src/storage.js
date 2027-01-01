// storage adapter (slice 5): local default, namespaced by media
// hash, host-substitutable. the component/runtime never name a
// backend; they talk to this adapter shape:
//   get(key) -> string|null, set(key, string), remove(key), keys()
// all may be sync or async; callers await. keys handed to an adapter
// are already namespaced by media hash via storageKeyForMedia, so two
// roms never share a save slot and a host backend cannot collide
// corebump records with its own by accident (prefix is part of key).
//
// iframe: default is the iframe's own origin storage (the local
// adapter over its localStorage). a host may instead bridge storage
// over postMessage: createStorageBridgeClient(port) on the iframe
// side, serveStorageBridge(port, adapter) on the host side. the
// bridge carries only namespaced keys and string values.

export const STORAGE_API_VERSION = 1;
export const STORAGE_KEY_PREFIX = 'corebump.v1';

function storageError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function storageKeyForMedia(mediaHash, slot) {
  if (typeof mediaHash !== 'string' || !/^[0-9a-f]{64}$/.test(mediaHash)) {
    throw storageError('bad-media-hash', `storage namespace needs a sha-256 media hash, got: ${mediaHash}`);
  }
  if (typeof slot !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(slot)) {
    throw storageError('bad-storage-slot', `bad storage slot name: ${slot}`);
  }
  return `${STORAGE_KEY_PREFIX}.${mediaHash}.${slot}`;
}

export function isNamespacedStorageKey(key) {
  return typeof key === 'string'
    && new RegExp(`^${STORAGE_KEY_PREFIX.replace('.', '\\.')}\\.[0-9a-f]{64}\\.[a-z0-9][a-z0-9._-]*$`).test(key);
}

// in-memory adapter: tests, headless hosts, and the honest fallback
// when no web storage exists (labeled, never silently persistent).
export function createMemoryStorageAdapter(seed = {}) {
  const map = new Map(Object.entries(seed));
  return Object.freeze({
    kind: 'memory',
    persistent: false,
    get: (key) => (map.has(key) ? map.get(key) : null),
    set: (key, value) => { map.set(key, String(value)); },
    remove: (key) => { map.delete(key); },
    keys: () => [...map.keys()],
  });
}

// local adapter over a web-storage-like object (localStorage by
// default where present). this is the default everywhere, including
// inside an iframe, where it is that origin's own storage.
export function createLocalStorageAdapter(webStorage) {
  const backing = webStorage
    ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (backing === null) {
    throw storageError(
      'storage-unavailable',
      'no web storage in this context; pass a storage adapter explicitly (memory adapter is the labeled non-persistent fallback)',
    );
  }
  return Object.freeze({
    kind: 'local',
    persistent: true,
    get: (key) => backing.getItem(key),
    set: (key, value) => { backing.setItem(key, String(value)); },
    remove: (key) => { backing.removeItem(key); },
    keys: () => {
      const out = [];
      for (let index = 0; index < backing.length; index += 1) {
        const key = backing.key(index);
        if (key !== null) out.push(key);
      }
      return out;
    },
  });
}

export function defaultStorageAdapter() {
  return typeof localStorage !== 'undefined'
    ? createLocalStorageAdapter()
    : createMemoryStorageAdapter();
}

// validate a host-substituted adapter at the seam, by name.
export function assertStorageAdapter(adapter) {
  for (const method of ['get', 'set', 'remove', 'keys']) {
    if (!adapter || typeof adapter[method] !== 'function') {
      throw storageError('bad-storage-adapter', `storage adapter needs a ${method}() method`);
    }
  }
  return adapter;
}

// ---- postMessage storage bridge ------------------------------------
// port shape: { postMessage(message), addEventListener('message', fn) }
// or an onmessage setter target. messages are plain objects with a
// corebumpStorage field so they cannot be confused with host traffic.

let nextStorageBridgeId = 1;

function listenOnPort(port, handler) {
  if (typeof port.addEventListener === 'function') {
    port.addEventListener('message', handler);
    return () => port.removeEventListener?.('message', handler);
  }
  const previous = port.onmessage;
  port.onmessage = (event) => { previous?.(event); handler(event); };
  return () => { port.onmessage = previous; };
}

export function createStorageBridgeClient(port, { timeoutMs = 5000 } = {}) {
  const pending = new Map();
  listenOnPort(port, (event) => {
    const message = event.data ?? event;
    if (!message || message.corebumpStorage !== 'response') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(storageError(message.error.code ?? 'storage-bridge', message.error.message));
    else entry.resolve(message.value ?? null);
  });
  function request(op, key, value) {
    const id = nextStorageBridgeId;
    nextStorageBridgeId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(storageError('storage-bridge-timeout', `storage bridge ${op} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      port.postMessage({ corebumpStorage: 'request', id, op, key, value });
    });
  }
  return Object.freeze({
    kind: 'postmessage-bridge',
    persistent: true,
    get: (key) => request('get', key),
    set: (key, value) => request('set', key, String(value)),
    remove: (key) => request('remove', key),
    keys: () => request('keys'),
  });
}

// host side: serve only namespaced corebump keys from the host's own
// adapter. a bridge request for any other key is refused by name —
// the iframe never gets a general read/write into host storage.
export function serveStorageBridge(port, adapter) {
  assertStorageAdapter(adapter);
  return listenOnPort(port, async (event) => {
    const message = event.data ?? event;
    if (!message || message.corebumpStorage !== 'request') return;
    const reply = (fields) => port.postMessage({ corebumpStorage: 'response', id: message.id, ...fields });
    try {
      if (message.op !== 'keys' && !isNamespacedStorageKey(message.key)) {
        throw storageError('storage-key-refused', `storage bridge serves only namespaced corebump keys, refused: ${message.key}`);
      }
      if (message.op === 'get') reply({ value: await adapter.get(message.key) });
      else if (message.op === 'set') { await adapter.set(message.key, message.value); reply({ value: null }); }
      else if (message.op === 'remove') { await adapter.remove(message.key); reply({ value: null }); }
      else if (message.op === 'keys') {
        reply({ value: (await adapter.keys()).filter(isNamespacedStorageKey) });
      } else {
        throw storageError('bad-storage-op', `unknown storage bridge op: ${message.op}`);
      }
    } catch (error) {
      reply({ error: { code: error.code ?? 'storage-bridge', message: error.message } });
    }
  });
}
