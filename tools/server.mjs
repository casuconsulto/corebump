// optional corebump server: serves the offline bundle plus, only
// when the operator configures a library directory, a hash-keyed
// catalog of roms/zips the operator deposited there.
//
// corebump ships no server roms and this is off by default:
// without COREBUMP_LIBRARY_DIR (or --library-dir) the catalog
// endpoint answers configured:false and no rom bytes are served.
// deposited files are the operator's own; rights in them are the
// operator's responsibility. the frontend fully functions without
// this server (bare html file, drag roms in, offline).
//
// catalog maintenance (oz 2027-01-01): deposits appear
// automatically, no manual refresh, no restart. an fs.watch on
// the shelf (debounced) triggers an incremental rescan: files
// whose size+mtime are unchanged reuse their cached index entry
// unread, only new/changed files are read+hashed, deleted files
// drop out, .git (and other vcs dirs) are never walked. scans
// run in the background; the catalog endpoint always answers
// immediately from the last-known-good scan with its timestamp
// (scannedAt) and scanning/refreshError state named, never
// blocking on a multi-minute first scan. rom bytes are read
// from disk on demand, never held in memory by the catalog.
// a periodic fallback rescan (COREBUMP_LIBRARY_REFRESH_MS,
// default 60s) covers watch events the os drops.
//
// the index lives in sqlite (tools/library-db.mjs): scanner
// writes id/hash/paths/system/core/refused/metadata, catalog and
// rom lookup read the db, restart serves last-known-good from db
// and reuses the persisted incremental cache. db defaults to
// <library-dir>/.corebump-library.db; COREBUMP_LIBRARY_DB /
// --library-db relocates it.
//
// run: COREBUMP_LIBRARY_DIR=/path/to/roms node tools/server.mjs
//      node tools/server.mjs --library-dir /path/to/roms --port 8787

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, watch } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_REGISTRY, routeCoreForMedia } from '../src/cores.js';
import { descriptorForLibraryName } from '../src/dir-library.js';
import { ingestZip, looksLikeZip } from '../src/zip-ingest.js';
import { AuthSessions, authConfig, handleAuthRoute } from './auth-session.mjs';
import { ReactiveOperator, handleOperatorRoute } from './reactive-operator.mjs';
import {
  LIBRARY_DB_FILENAME, applyScanToDb, cacheFromDb, entryFromDb,
  locationFromDb, openLibraryDb, readCatalogFromDb,
} from './library-db.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const SKIPPED_LIBRARY_DIRS = new Set(['.git', '.hg', '.svn']);
export const DEFAULT_REFRESH_MS = 60_000;
export const DEFAULT_WATCH_DEBOUNCE_MS = 300;

export function serverLibraryConfig(env = process.env, argv = []) {
  let libraryDir = env.COREBUMP_LIBRARY_DIR || null;
  let libraryDb = env.COREBUMP_LIBRARY_DB || null;
  let port = Number(env.COREBUMP_PORT || 8787);
  let refreshMs = Number(env.COREBUMP_LIBRARY_REFRESH_MS || DEFAULT_REFRESH_MS);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--library-dir') libraryDir = argv[++i] ?? null;
    if (argv[i] === '--library-db') libraryDb = argv[++i] ?? null;
    if (argv[i] === '--port') port = Number(argv[++i]);
    if (argv[i] === '--refresh-ms') refreshMs = Number(argv[++i]);
  }
  return {
    libraryDir: libraryDir ? resolve(libraryDir) : null,
    libraryDb: libraryDb ? resolve(libraryDb) : null,
    port, refreshMs,
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// walk candidate files only: directories traversed (vcs dirs
// skipped whole), non-rom/zip names never stat'ed or read.
async function walkCandidates(dir, descriptors, prefix = '', stats) {
  const out = [];
  let names;
  try {
    names = (await readdir(dir)).sort();
  } catch (error) {
    // unreadable deposit subdir (perms) must not sink the whole
    // catalog: named in stats, rest of the shelf still scans.
    // the shelf root itself failing still fails the scan, so
    // last-known-good is never replaced by an empty catalog.
    if (!prefix) throw error;
    stats.unreadableDirs.push(`${prefix}: ${error.code ?? error.message}`);
    return out;
  }
  for (const name of names) {
    const full = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    // cheap name check first: only dirs and candidates need stat.
    const isCandidate = descriptorForLibraryName(descriptors, name) !== null
      || name.toLowerCase().endsWith('.zip');
    let info;
    try {
      info = await stat(full);
    } catch {
      continue; // vanished mid-walk (deposit in flight); next scan sees it
    }
    if (info.isDirectory()) {
      if (SKIPPED_LIBRARY_DIRS.has(name)) { stats.dirsSkipped += 1; continue; }
      out.push(...await walkCandidates(full, descriptors, rel, stats));
    } else if (info.isFile() && isCandidate) {
      out.push({ name, path: rel, full, size: info.size, mtimeMs: info.mtimeMs });
    }
  }
  return out;
}

// index one deposited file: contributions (catalog entries with
// on-disk locations, no bytes retained) + refused records.
async function indexFile(file, descriptors, extensions) {
  const contributions = [];
  const refused = [];
  function addEntry({ name, path, bytes, zipEntryPath }) {
    if (!descriptorForLibraryName(descriptors, name)) return;
    // header-first routing (color-support / mbc5 headers to the color
    // core regardless of extension) with sibling fallback; a
    // refused entry keeps the preferred core and its named reason.
    const routed = routeCoreForMedia(name, bytes, descriptors);
    const descriptor = routed.descriptor;
    const hash = sha256(bytes);
    let status = 'ready';
    let reason = null;
    if (routed.reason) {
      status = 'refused';
      reason = routed.reason;
      refused.push({ name, path, coreId: descriptor.id, reason });
    }
    contributions.push({
      hash, name, path, coreId: descriptor.id, system: descriptor.system,
      size: bytes.length, status, reason,
      location: { full: file.full, zipEntryPath: zipEntryPath ?? null },
    });
  }
  const bytes = new Uint8Array(await readFile(file.full));
  if (file.name.toLowerCase().endsWith('.zip') || looksLikeZip(bytes)) {
    try {
      const result = await ingestZip(bytes, extensions);
      if (result.status === 'single') {
        addEntry({ name: result.name, path: `${file.path}!/${result.path}`, bytes: result.bytes, zipEntryPath: result.path });
      } else if (result.status === 'multiple') {
        for (const c of result.candidates) {
          addEntry({ name: c.name, path: `${file.path}!/${c.path}`, bytes: c.bytes, zipEntryPath: c.path });
        }
      } else {
        refused.push({
          name: file.name, path: file.path, coreId: null,
          reason: `no rom in zip (contains ${result.found.length ? result.found.join(', ') : 'nothing'})`,
        });
      }
    } catch (error) {
      refused.push({ name: file.name, path: file.path, coreId: null, reason: error.message });
    }
  } else {
    addEntry({ name: file.name, path: file.path, bytes, zipEntryPath: null });
  }
  return { contributions, refused };
}

// incremental scan: `cache` maps path -> {size, mtimeMs,
// contributions, refused} from the previous scan. unchanged
// files are reused unread; the returned cache replaces it.
export async function scanServerLibrary(libraryDir, descriptors = CORE_REGISTRY, cache = new Map()) {
  const extensions = descriptors.flatMap((d) => d.mediaExtensions);
  const stats = { filesSeen: 0, filesRead: 0, filesReused: 0, filesRemoved: 0, dirsSkipped: 0, unreadableDirs: [] };
  const files = await walkCandidates(libraryDir, descriptors, '', stats);
  const nextCache = new Map();
  const byHash = new Map();
  const locationsByHash = new Map();
  const refused = [];
  const seen = new Set();

  for (const file of files) {
    stats.filesSeen += 1;
    seen.add(file.path);
    const cached = cache.get(file.path);
    let indexed;
    if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs) {
      indexed = cached;
      stats.filesReused += 1;
    } else {
      indexed = { size: file.size, mtimeMs: file.mtimeMs, ...await indexFile(file, descriptors, extensions) };
      stats.filesRead += 1;
    }
    nextCache.set(file.path, indexed);
    refused.push(...indexed.refused);
    for (const c of indexed.contributions) {
      const existing = byHash.get(c.hash);
      if (existing) {
        if (!existing.paths.includes(c.path)) existing.paths.push(c.path);
      } else {
        byHash.set(c.hash, {
          hash: c.hash, name: c.name, paths: [c.path], coreId: c.coreId,
          system: c.system, size: c.size, status: c.status, reason: c.reason,
        });
      }
      if (c.status === 'ready' && !locationsByHash.has(c.hash)) {
        locationsByHash.set(c.hash, c.location);
      }
    }
  }
  for (const path of cache.keys()) if (!seen.has(path)) stats.filesRemoved += 1;
  return {
    entries: [...byHash.values()].sort((a, b) => a.name.localeCompare(b.name)),
    refused,
    locationsByHash,
    cache: nextCache,
    stats,
    scannedAt: new Date().toISOString(),
  };
}

// read a cataloged rom's bytes from disk on demand (zip entries
// re-extracted); caller verifies the hash still matches.
export async function readServerRom(location, descriptors = CORE_REGISTRY) {
  const bytes = new Uint8Array(await readFile(location.full));
  if (!location.zipEntryPath) return bytes;
  const extensions = descriptors.flatMap((d) => d.mediaExtensions);
  const result = await ingestZip(bytes, extensions);
  const candidates = result.status === 'single'
    ? [{ path: result.path, bytes: result.bytes }]
    : result.status === 'multiple' ? result.candidates : [];
  const found = candidates.find((c) => c.path === location.zipEntryPath);
  if (!found) throw new Error(`server-library-zip-entry-gone: ${location.zipEntryPath}`);
  return found.bytes;
}

// background-maintained catalog: fs.watch (debounced) + periodic
// fallback trigger incremental rescans; snapshot() never blocks,
// serving last-known-good with scannedAt/scanning/refreshError.
export class ServerLibraryCatalog {
  constructor(libraryDir, {
    descriptors = CORE_REGISTRY,
    refreshMs = DEFAULT_REFRESH_MS,
    watchDebounceMs = DEFAULT_WATCH_DEBOUNCE_MS,
    watchImpl = watch,
    dbPath = null,
  } = {}) {
    this.libraryDir = libraryDir;
    this.dbPath = dbPath ?? (libraryDir ? join(libraryDir, LIBRARY_DB_FILENAME) : null);
    this.db = null;
    this.dbError = null;
    this.descriptors = descriptors;
    this.refreshMs = refreshMs;
    this.watchDebounceMs = watchDebounceMs;
    this.result = null; // last-known-good scan
    this.cache = new Map();
    this.scanning = null; // in-flight refresh promise
    this.refreshError = null;
    this.watcher = null;
    this.debounceTimer = null;
    this.fallbackTimer = null;
    this.watchImpl = watchImpl;
  }

  start() {
    if (!this.libraryDir) return;
    try {
      this.db = openLibraryDb(this.dbPath);
      // last-known-good + incremental cache survive restart via db
      this.cache = cacheFromDb(this.db);
      const fromDb = readCatalogFromDb(this.db);
      if (fromDb.scannedAt) this.result = fromDb;
    } catch (error) {
      // read-only shelf etc: in-memory db, named, catalog still works
      this.dbError = `library db unavailable at ${this.dbPath} (${error.message}); in-memory index`;
      this.db = openLibraryDb(':memory:');
    }
    this.refresh();
    try {
      this.watcher = this.watchImpl(this.libraryDir, { recursive: true }, (_event, filename) => {
        if (filename && String(filename).split(/[\\/]/).some((part) => SKIPPED_LIBRARY_DIRS.has(part))) return;
        if (filename && String(filename).includes(LIBRARY_DB_FILENAME)) return; // our own db writes
        this.scheduleRefresh();
      });
      this.watcher.on?.('error', (error) => { this.refreshError = `watch: ${error.message}`; });
    } catch (error) {
      this.refreshError = `watch unavailable (${error.message}); periodic rescan only`;
    }
    if (this.refreshMs > 0) {
      this.fallbackTimer = setInterval(() => this.refresh(), this.refreshMs);
      this.fallbackTimer.unref?.();
    }
  }

  scheduleRefresh() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => { this.debounceTimer = null; this.refresh(); }, this.watchDebounceMs);
    this.debounceTimer.unref?.();
  }

  refresh() {
    if (!this.libraryDir) return Promise.resolve(null);
    if (this.scanning) {
      // a deposit landed mid-scan: queue one follow-up pass so
      // it is not missed until the fallback interval.
      this.rescanQueued = true;
      return this.scanning;
    }
    this.scanning = (async () => {
      try {
        const scanned = await scanServerLibrary(this.libraryDir, this.descriptors, this.cache);
        applyScanToDb(this.db, scanned);
        this.result = readCatalogFromDb(this.db); // catalog reads db
        this.cache = scanned.cache;
        this.refreshError = null;
      } catch (error) {
        this.refreshError = error.message; // last-known-good stays served
      } finally {
        this.scanning = null;
        if (this.rescanQueued) { this.rescanQueued = false; this.scheduleRefresh(); }
      }
      return this.result;
    })();
    return this.scanning;
  }

  snapshot() {
    if (!this.libraryDir) {
      return { configured: false, entries: [], refused: [], scannedAt: null, scanning: false, refreshError: null, dbPath: null, dbError: null };
    }
    return {
      configured: true,
      entries: this.result?.entries ?? [],
      refused: this.result?.refused ?? [],
      scannedAt: this.result?.scannedAt ?? null,
      scanning: this.scanning !== null || this.debounceTimer !== null,
      refreshError: this.refreshError,
      stats: this.result?.stats ?? null,
      dbPath: this.dbPath,
      dbError: this.dbError,
    };
  }

  locationFor(hash) {
    return this.db ? locationFromDb(this.db, hash) : null;
  }

  // lookup by unique id (hash12), hash prefix, or full hash
  entryFor(idOrHash) {
    return this.db ? entryFromDb(this.db, idOrHash) : null;
  }

  close() {
    this.db?.close?.();
    this.db = null;
    this.watcher?.close?.();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
  }
}

export function createCorebumpServer({
  libraryDir = null,
  libraryDb = null,
  bundlePath = join(ROOT, 'dist/corebump.html'),
  refreshMs = DEFAULT_REFRESH_MS,
  watchDebounceMs = DEFAULT_WATCH_DEBOUNCE_MS,
  auth = new AuthSessions({ config: authConfig() }),
  operator = new ReactiveOperator(),
} = {}) {
  const catalog = new ServerLibraryCatalog(libraryDir, { refreshMs, watchDebounceMs, dbPath: libraryDb });
  catalog.start();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/auth/') && await handleAuthRoute(auth, request, response, url)) return;
      if (await handleOperatorRoute(operator, auth, request, response, url)) return;
      if (url.pathname === '/api/library/catalog') {
        const snap = catalog.snapshot();
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          kind: 'corebump.server-library-catalog', version: 1,
          configured: snap.configured, entries: snap.entries, refused: snap.refused,
          scannedAt: snap.scannedAt, scanning: snap.scanning,
          refreshError: snap.refreshError, stats: snap.stats,
          dbError: snap.dbError,
        }));
        return;
      }
      if (url.pathname.startsWith('/api/library/entry/')) {
        const id = url.pathname.slice('/api/library/entry/'.length);
        const entry = catalog.entryFor(id);
        response.writeHead(entry ? 200 : 404, { 'content-type': 'application/json' });
        response.end(JSON.stringify(entry
          ? { kind: 'corebump.server-library-entry', version: 1, entry }
          : { error: 'server-library-entry-not-found', id, scanning: catalog.snapshot().scanning }));
        return;
      }
      if (url.pathname.startsWith('/api/library/rom/')) {
        const idOrHash = url.pathname.slice('/api/library/rom/'.length);
        const entry = catalog.entryFor(idOrHash);
        const hash = entry?.hash ?? idOrHash;
        const location = entry ? catalog.locationFor(entry.hash) : null;
        if (!entry || entry.status === 'refused' || !location) {
          response.writeHead(404, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'server-library-rom-unavailable', hash, scanning: catalog.snapshot().scanning }));
          return;
        }
        const bytes = await readServerRom(location);
        if (sha256(bytes) !== hash) {
          catalog.scheduleRefresh();
          response.writeHead(409, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'server-library-rom-changed-since-scan', hash }));
          return;
        }
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': bytes.length,
          'x-corebump-rom-hash': hash,
        });
        response.end(bytes);
        return;
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        if (existsSync(bundlePath)) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          response.end(readFileSync(bundlePath));
          return;
        }
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('corebump: bundle not built (node tools/bundle.mjs). server library catalog at /api/library/catalog\n');
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'not-found', path: url.pathname }));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  server.on('close', () => catalog.close());
  server.libraryCatalog = catalog;
  server.authSessions = auth;
  server.reactiveOperator = operator;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { libraryDir, libraryDb, port, refreshMs } = serverLibraryConfig(process.env, process.argv.slice(2));
  const server = createCorebumpServer({ libraryDir, libraryDb, refreshMs });
  server.listen(port, () => {
    console.log(`corebump server on http://localhost:${port}/ library: ${libraryDir ?? 'not configured (catalog empty, no roms served)'}`);
  });
}
