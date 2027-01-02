// server library layer (oz 2027-01-01): trackist philosophy —
// bundled public-domain/homebrew library is the base layer, users
// layer their own libraries on top. server and local-directory
// libraries are layers over bundled, provenance per layer visible,
// local wins on hash collision, same layering shape as the atlas
// (bundled -> server -> yours).
//
// corebump ships no server roms. an operator may deposit their own
// files in a server-side directory (tools/server.mjs, off by
// default); the catalog endpoint enumerates them hash-keyed and
// the shell loads bytes on click into the client core. rights in
// deposited files are the operator's responsibility. frontend
// fully functions without a server: when no catalog answers, the
// server layer is simply absent and labeled as such.

export const SERVER_LIBRARY_CATALOG_PATH = '/api/library/catalog';
export const SERVER_LIBRARY_ROM_PATH = '/api/library/rom/';
export const LIBRARY_LAYER_ORDER = ['bundled', 'server', 'directory'];

// validate + normalize a catalog payload from the endpoint.
// returns { configured, entries, refused } or throws named error.
export function normalizeServerCatalog(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('server-library-catalog-malformed: not an object');
  }
  if (payload.kind !== 'corebump.server-library-catalog') {
    throw new Error(`server-library-catalog-malformed: kind ${payload.kind ?? 'missing'}`);
  }
  const entries = (payload.entries ?? []).map((entry) => {
    if (!/^[0-9a-f]{64}$/.test(entry.hash ?? '')) {
      throw new Error(`server-library-catalog-malformed: bad hash for ${entry.name ?? '?'}`);
    }
    return {
      id: entry.id ?? entry.hash.slice(0, 12),
      hash: entry.hash,
      name: String(entry.name),
      paths: [...(entry.paths ?? [entry.name])],
      coreId: entry.coreId,
      system: entry.system,
      size: entry.size,
      status: entry.status === 'refused' ? 'refused' : 'ready',
      reason: entry.reason ?? null,
      source: 'server',
      layer: 'server',
      custody: 'server',
    };
  });
  return {
    configured: payload.configured !== false,
    entries,
    refused: payload.refused ?? [],
    scannedAt: payload.scannedAt ?? null,
    scanning: payload.scanning === true,
    refreshError: payload.refreshError ?? null,
  };
}

// layer stack: bundled base, server over it, local directory on
// top. hash collision: highest layer wins, shadowed layers named
// in provenance so the win is visible, never silent.
export function layerLibraryEntries({ bundled = [], server = [], directory = [] } = {}) {
  const byHash = new Map();
  const layers = { bundled, server, directory };
  for (const layer of LIBRARY_LAYER_ORDER) {
    for (const entry of layers[layer]) {
      const tagged = { ...entry, layer: entry.layer ?? layer, source: entry.source ?? layer };
      const current = byHash.get(entry.hash);
      if (!current) {
        byHash.set(entry.hash, { ...tagged, shadowedLayers: [] });
        continue;
      }
      // later (higher) layer wins; record what it shadowed
      byHash.set(entry.hash, {
        ...tagged,
        shadowedLayers: [...(current.shadowedLayers ?? []), current.layer],
      });
    }
  }
  return [...byHash.values()];
}

export function libraryLayerMark(entry) {
  if (entry.status === 'refused') return '✕ refused';
  if (entry.layer === 'bundled' || entry.source === 'bundled') return '◆ bundled';
  if (entry.layer === 'server' || entry.source === 'server') return '▣ server';
  return '● yours';
}

// fetch catalog; absent/unconfigured server is a labeled empty
// layer, never an error that blocks the frontend.
export async function fetchServerCatalog(fetchImpl, baseUrl = '') {
  let response;
  try {
    response = await fetchImpl(`${baseUrl}${SERVER_LIBRARY_CATALOG_PATH}`);
  } catch {
    return { configured: false, entries: [], refused: [], absentReason: 'no server catalog answered' };
  }
  if (!response.ok) {
    return {
      configured: false, entries: [], refused: [],
      absentReason: `server catalog answered ${response.status}`,
    };
  }
  const catalog = normalizeServerCatalog(await response.json());
  if (!catalog.configured) {
    return { ...catalog, absentReason: 'server library not configured on this host' };
  }
  return catalog;
}

export async function fetchServerRom(fetchImpl, hash, baseUrl = '') {
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) {
    throw new Error(`server-library-bad-hash: ${hash}`);
  }
  const response = await fetchImpl(`${baseUrl}${SERVER_LIBRARY_ROM_PATH}${hash}`);
  if (!response.ok) {
    throw new Error(`server-library-rom-unavailable: ${hash} answered ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
