// sqlite library index (oz 2027-01-01): the scanner writes the
// deposited-library index into sqlite; the catalog endpoint and
// rom lookup read it back. every rom gets a unique id (hash12,
// extended only on a prefix collision) a la trackist, so
// /play/<id> is a stable lookup, not a slug decoration.
//
// tables:
//   roms(id, hash, name, core_id, system, size, status, reason,
//        metadata, first_seen_at, last_seen_at)
//   rom_paths(rom_id, path, full_path, zip_entry_path)
//   scan_files(path, size, mtime_ms, contributions, refused)
//     incremental-scan cache, persisted so a restart reuses
//     unchanged files unread and serves last-known-good from db
//     before the first rescan finishes.
//   scan_refused(path, name, core_id, reason)
//   meta(key, value)  scanned_at, stats, schema version
//
// node:sqlite (built in, no dependency). db lives beside the
// deposits by default (.corebump-library.db in the library dir);
// the scanner never catalogs it (not a rom extension) and the
// watcher ignores its writes.

import { DatabaseSync } from 'node:sqlite';

export const LIBRARY_DB_FILENAME = '.corebump-library.db';
export const LIBRARY_DB_SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roms (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  core_id TEXT,
  system TEXT,
  size INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rom_paths (
  rom_id TEXT NOT NULL REFERENCES roms(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  full_path TEXT NOT NULL,
  zip_entry_path TEXT,
  PRIMARY KEY (rom_id, path)
);
CREATE TABLE IF NOT EXISTS scan_files (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  contributions TEXT NOT NULL,
  refused TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scan_refused (
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  core_id TEXT,
  reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

// unique id for a hash: hash12, extended a nibble at a time only
// when another rom already owns that prefix.
export function assignRomId(hash, takenByHash) {
  for (let len = 12; len <= 64; len += 1) {
    const id = hash.slice(0, len);
    const owner = takenByHash.get(id);
    if (!owner || owner === hash) return id;
  }
  throw new Error(`library-db-id-exhausted: ${hash}`);
}

export function openLibraryDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)')
    .run('schema_version', String(LIBRARY_DB_SCHEMA_VERSION));
  return db;
}

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(key, value);
}
function getMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
}

// write one completed scan into the db, transactionally: roms
// upserted (first_seen_at preserved), paths replaced, roms whose
// deposits vanished deleted, incremental cache + refused replaced.
export function applyScanToDb(db, result) {
  const now = result.scannedAt;
  db.exec('BEGIN');
  try {
    const taken = new Map(
      db.prepare('SELECT id, hash FROM roms').all().map((r) => [r.id, r.hash]),
    );
    const upsertRom = db.prepare(`
      INSERT INTO roms(id, hash, name, core_id, system, size, status, reason, metadata, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET
        name = excluded.name, core_id = excluded.core_id, system = excluded.system,
        size = excluded.size, status = excluded.status, reason = excluded.reason,
        metadata = excluded.metadata, last_seen_at = excluded.last_seen_at`);
    const idByHash = new Map();
    for (const entry of result.entries) {
      const existing = db.prepare('SELECT id FROM roms WHERE hash = ?').get(entry.hash);
      const id = existing?.id ?? assignRomId(entry.hash, taken);
      taken.set(id, entry.hash);
      idByHash.set(entry.hash, id);
      upsertRom.run(
        id, entry.hash, entry.name, entry.coreId, entry.system, entry.size,
        entry.status, entry.reason ?? null,
        JSON.stringify(entry.metadata ?? {}), now, now,
      );
    }
    db.exec('DELETE FROM rom_paths');
    const insertPath = db.prepare(
      'INSERT OR IGNORE INTO rom_paths(rom_id, path, full_path, zip_entry_path) VALUES (?, ?, ?, ?)',
    );
    for (const [path, indexed] of result.cache) {
      for (const c of indexed.contributions) {
        const id = idByHash.get(c.hash);
        if (id) insertPath.run(id, c.path, c.location.full, c.location.zipEntryPath ?? null);
      }
      void path;
    }
    // roms no longer deposited (no paths after replacement) drop out
    db.exec('DELETE FROM roms WHERE id NOT IN (SELECT rom_id FROM rom_paths)');
    db.exec('DELETE FROM scan_refused');
    const insertRefused = db.prepare(
      'INSERT INTO scan_refused(path, name, core_id, reason) VALUES (?, ?, ?, ?)',
    );
    for (const r of result.refused) insertRefused.run(r.path, r.name, r.coreId ?? null, r.reason);
    db.exec('DELETE FROM scan_files');
    const insertFile = db.prepare(
      'INSERT INTO scan_files(path, size, mtime_ms, contributions, refused) VALUES (?, ?, ?, ?, ?)',
    );
    for (const [path, indexed] of result.cache) {
      insertFile.run(path, indexed.size, indexed.mtimeMs,
        JSON.stringify(indexed.contributions), JSON.stringify(indexed.refused));
    }
    setMeta(db, 'scanned_at', now);
    setMeta(db, 'stats', JSON.stringify(result.stats));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// catalog read straight from db: entries (id-keyed, paths unioned),
// refused, scannedAt, stats. null scannedAt before any scan lands.
export function readCatalogFromDb(db) {
  const roms = db.prepare('SELECT * FROM roms ORDER BY name COLLATE NOCASE').all();
  const paths = db.prepare('SELECT rom_id, path FROM rom_paths ORDER BY path').all();
  const pathsById = new Map();
  for (const p of paths) {
    if (!pathsById.has(p.rom_id)) pathsById.set(p.rom_id, []);
    pathsById.get(p.rom_id).push(p.path);
  }
  const entries = roms.map((r) => ({
    id: r.id, hash: r.hash, name: r.name, paths: pathsById.get(r.id) ?? [],
    coreId: r.core_id, system: r.system, size: r.size,
    status: r.status, reason: r.reason,
    metadata: JSON.parse(r.metadata || '{}'),
    firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at,
  }));
  const refused = db.prepare('SELECT path, name, core_id, reason FROM scan_refused')
    .all().map((r) => ({ path: r.path, name: r.name, coreId: r.core_id, reason: r.reason }));
  const statsRaw = getMeta(db, 'stats');
  return {
    entries, refused,
    scannedAt: getMeta(db, 'scanned_at'),
    stats: statsRaw ? JSON.parse(statsRaw) : null,
  };
}

// incremental cache restored from db (restart: unchanged files
// reused unread, exactly like an in-memory cache hit).
export function cacheFromDb(db) {
  const cache = new Map();
  for (const row of db.prepare('SELECT * FROM scan_files').all()) {
    cache.set(row.path, {
      size: row.size, mtimeMs: row.mtime_ms,
      contributions: JSON.parse(row.contributions),
      refused: JSON.parse(row.refused),
    });
  }
  return cache;
}

// lookup by unique id, hash12 prefix, or full hash.
export function entryFromDb(db, idOrHash) {
  const key = String(idOrHash ?? '').toLowerCase();
  if (!/^[0-9a-f]{12,64}$/.test(key)) return null;
  const row = db.prepare(
    'SELECT * FROM roms WHERE id = ? OR hash = ? OR hash LIKE ?',
  ).all(key, key, `${key}%`);
  if (row.length !== 1) return null;
  const r = row[0];
  const paths = db.prepare('SELECT path FROM rom_paths WHERE rom_id = ? ORDER BY path')
    .all(r.id).map((p) => p.path);
  return {
    id: r.id, hash: r.hash, name: r.name, paths, coreId: r.core_id,
    system: r.system, size: r.size, status: r.status, reason: r.reason,
    metadata: JSON.parse(r.metadata || '{}'),
  };
}

export function locationFromDb(db, hash) {
  const row = db.prepare(`
    SELECT p.full_path, p.zip_entry_path FROM rom_paths p
    JOIN roms r ON r.id = p.rom_id
    WHERE r.hash = ? AND r.status = 'ready' ORDER BY p.path LIMIT 1`).get(hash);
  if (!row) return null;
  return { full: row.full_path, zipEntryPath: row.zip_entry_path ?? null };
}
