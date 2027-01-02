import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  fetchServerCatalog,
  fetchServerRom,
  layerLibraryEntries,
  libraryLayerMark,
  normalizeServerCatalog,
} from '../src/server-library.js';
import { createCorebumpServer, scanServerLibrary, serverLibraryConfig, ServerLibraryCatalog } from '../tools/server.mjs';
import { sha256Hex } from '../src/hash.js';

function fixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), 'corebump-serverlib-'));
  const gb = readFileSync(new URL('../fixtures/fixture.gb', import.meta.url));
  writeFileSync(join(dir, 'fixture.gb'), gb);
  mkdirSync(join(dir, 'nested'));
  writeFileSync(join(dir, 'nested', 'copy.gb'), gb); // duplicate hash, paths union
  writeFileSync(join(dir, 'broken.gb'), Buffer.from([1, 2, 3])); // refused, named
  writeFileSync(join(dir, 'notes.txt'), 'not a rom');
  return { dir, gb: new Uint8Array(gb) };
}

// stored-zip builder for zip-in-library test
function storedZip(name, bytes) {
  const nameBytes = new TextEncoder().encode(name);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint32(18, bytes.length, true);
  local.setUint32(22, bytes.length, true);
  local.setUint16(26, nameBytes.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  central.setUint16(6, 20, true);
  central.setUint32(20, bytes.length, true);
  central.setUint32(24, bytes.length, true);
  central.setUint16(28, nameBytes.length, true);
  const localSize = 30 + nameBytes.length + bytes.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, 46 + nameBytes.length, true);
  end.setUint32(16, localSize, true);
  const parts = [new Uint8Array(local.buffer), nameBytes, bytes,
    new Uint8Array(central.buffer), nameBytes, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

test('config: off by default, env/argv opt in', () => {
  assert.equal(serverLibraryConfig({}, []).libraryDir, null);
  assert.match(serverLibraryConfig({ COREBUMP_LIBRARY_DIR: '/tmp/roms' }, []).libraryDir, /roms$/);
  assert.match(serverLibraryConfig({}, ['--library-dir', '/tmp/x', '--port', '9999']).libraryDir, /x$/);
  assert.equal(serverLibraryConfig({}, ['--port', '9999']).port, 9999);
});

test('scan: descriptor extensions, hash-keyed, duplicates collapse, refused named, zip enumerated', async () => {
  const { dir, gb } = fixtureDir();
  const nes = readFileSync(new URL('../fixtures/fixture.nes', import.meta.url));
  writeFileSync(join(dir, 'packed.zip'), storedZip('inner/fixture.nes', new Uint8Array(nes)));
  const result = await scanServerLibrary(dir);
  const gbEntry = result.entries.find((e) => e.hash === sha256Hex(gb));
  assert.ok(gbEntry, 'gb fixture cataloged by hash');
  assert.deepEqual(gbEntry.paths.sort(), ['fixture.gb', 'nested/copy.gb']);
  assert.equal(gbEntry.status, 'ready');
  const zipEntry = result.entries.find((e) => e.paths.some((p) => p.includes('packed.zip!/inner/fixture.nes')));
  assert.ok(zipEntry, 'zip entry enumerated');
  const refused = result.entries.find((e) => e.name === 'broken.gb');
  assert.equal(refused.status, 'refused');
  assert.ok(refused.reason.length > 0);
  assert.ok(result.refused.some((r) => r.name === 'broken.gb'));
});

test('layering: bundled base, server over, local wins, provenance visible', () => {
  const hash = 'a'.repeat(64);
  const layered = layerLibraryEntries({
    bundled: [{ hash, name: 'bundled.gb', source: 'bundled', status: 'ready', paths: ['b'] }],
    server: [{ hash, name: 'server.gb', source: 'server', status: 'ready', paths: ['s'] }],
    directory: [{ hash, name: 'mine.gb', source: 'directory', status: 'ready', paths: ['m'] }],
  });
  assert.equal(layered.length, 1);
  assert.equal(layered[0].name, 'mine.gb');
  assert.deepEqual(layered[0].shadowedLayers, ['bundled', 'server']);
  assert.equal(libraryLayerMark(layered[0]), '● yours');
  assert.equal(libraryLayerMark({ source: 'server', status: 'ready' }), '▣ server');
  assert.equal(libraryLayerMark({ source: 'bundled', status: 'ready' }), '◆ bundled');
});

test('catalog normalize + absent server is labeled empty layer', async () => {
  const catalog = normalizeServerCatalog({
    kind: 'corebump.server-library-catalog', configured: true,
    entries: [{ hash: 'b'.repeat(64), name: 'x.gb', paths: ['x.gb'], coreId: 'c', system: 'GB', size: 3, status: 'ready' }],
    refused: [],
  });
  assert.equal(catalog.entries[0].source, 'server');
  assert.throws(() => normalizeServerCatalog({ kind: 'nope' }), /malformed/);
  const absent = await fetchServerCatalog(async () => { throw new Error('down'); });
  assert.equal(absent.configured, false);
  assert.match(absent.absentReason, /no server/);
});

test('server endpoints: unconfigured serves no roms; configured catalog + rom by hash', async () => {
  const { dir, gb } = fixtureDir();
  for (const libraryDir of [null, dir]) {
    const server = createCorebumpServer({ libraryDir });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      let catalog = await fetchServerCatalog(fetch, base);
      for (let i = 0; libraryDir && !catalog.scannedAt && i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
        catalog = await fetchServerCatalog(fetch, base);
      }
      if (libraryDir === null) {
        assert.equal(catalog.configured, false);
        assert.equal(catalog.entries.length, 0);
        await assert.rejects(fetchServerRom(fetch, sha256Hex(gb), base), /unavailable/);
      } else {
        assert.equal(catalog.configured, true);
        assert.ok(catalog.entries.some((e) => e.hash === sha256Hex(gb)));
        const bytes = await fetchServerRom(fetch, sha256Hex(gb), base);
        assert.deepEqual(bytes, gb);
      }
    } finally {
      server.close();
    }
  }
});

test('incremental scan: unchanged reused unread, changed/deleted/new handled, .git skipped, no bytes held', async () => {
  const { dir, gb } = fixtureDir();
  mkdirSync(join(dir, '.git', 'objects'), { recursive: true });
  writeFileSync(join(dir, '.git', 'objects', 'hidden.gb'), gb);
  const first = await scanServerLibrary(dir);
  assert.equal(first.stats.dirsSkipped, 1);
  assert.ok(!first.entries.some((e) => e.paths.some((p) => p.includes('.git'))), '.git never cataloged');
  assert.equal(first.bytesByHash, undefined, 'catalog holds locations, not rom bytes');
  assert.ok(first.locationsByHash.get(sha256Hex(gb)).full.endsWith('.gb'));
  assert.ok(first.stats.filesRead > 0);

  const second = await scanServerLibrary(dir, undefined, first.cache);
  assert.equal(second.stats.filesRead, 0, 'unchanged files reused unread');
  assert.equal(second.stats.filesReused, second.stats.filesSeen);

  // deposit + delete + touch: only the new/changed are read
  const nes = readFileSync(new URL('../fixtures/fixture.nes', import.meta.url));
  writeFileSync(join(dir, 'new.nes'), nes);
  rmSync(join(dir, 'nested', 'copy.gb'));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, 'fixture.gb'), later, later);
  const third = await scanServerLibrary(dir, undefined, second.cache);
  assert.equal(third.stats.filesRemoved, 1);
  assert.equal(third.stats.filesRead, 2, 'new deposit + touched file only');
  assert.ok(third.entries.some((e) => e.name === 'new.nes'));
  assert.deepEqual(third.entries.find((e) => e.hash === sha256Hex(gb)).paths, ['fixture.gb']);
});

test('watch: deposit appears automatically, catalog serves last-known-good with timestamp', async () => {
  const { dir, gb } = fixtureDir();
  const catalog = new ServerLibraryCatalog(dir, { refreshMs: 0, watchDebounceMs: 30 });
  catalog.start();
  try {
    const deadline = Date.now() + 5000;
    while (!catalog.snapshot().scannedAt && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const snap = catalog.snapshot();
    assert.ok(snap.scannedAt, 'first scan timestamped');
    assert.ok(snap.entries.some((e) => e.hash === sha256Hex(gb)));

    const nes = readFileSync(new URL('../fixtures/fixture.nes', import.meta.url));
    writeFileSync(join(dir, 'deposited.nes'), nes);
    while (!catalog.snapshot().entries.some((e) => e.name === 'deposited.nes') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(catalog.snapshot().entries.some((e) => e.name === 'deposited.nes'),
      'deposit found by watch, no manual refresh/restart');

    // scan failure keeps last-known-good, error named
    renameSync(dir, `${dir}-gone`);
    await catalog.refresh();
    const stale = catalog.snapshot();
    assert.ok(stale.entries.length > 0, 'last-known-good still served');
    assert.ok(stale.refreshError, 'refresh error named');
    assert.equal(stale.scannedAt, catalog.result.scannedAt);
    renameSync(`${dir}-gone`, dir);
  } finally {
    catalog.close();
  }
});

test('sqlite index: scanner writes db, catalog reads db, id lookup, restart LKG + cache', async () => {
  const { dir, gb } = fixtureDir();
  const hash = sha256Hex(gb);
  const id = hash.slice(0, 12);
  const catalog = new ServerLibraryCatalog(dir, { refreshMs: 0, watchDebounceMs: 30 });
  catalog.start();
  try {
    const deadline = Date.now() + 5000;
    while (!catalog.snapshot().scannedAt && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const snap = catalog.snapshot();
    const entry = snap.entries.find((e) => e.hash === hash);
    assert.equal(entry.id, id, 'unique id is hash12');
    assert.deepEqual(entry.paths.sort(), ['fixture.gb', 'nested/copy.gb']);
    assert.ok(entry.system && entry.coreId, 'system/core in db');
    assert.ok(snap.entries.some((e) => e.status === 'refused' && e.reason), 'refused in db');
    assert.equal(catalog.entryFor(id).hash, hash, 'lookup by hash12 id');
    assert.equal(catalog.entryFor(hash).id, id, 'lookup by full hash');
    assert.equal(catalog.entryFor('000000000000'), null);
    assert.ok(catalog.locationFor(hash).full.endsWith('.gb'));
  } finally {
    catalog.close();
  }
  // restart: db file persists, LKG served before rescan, cache reused
  const { existsSync } = await import('node:fs');
  assert.ok(existsSync(join(dir, '.corebump-library.db')), 'db file on disk');
  const again = new ServerLibraryCatalog(dir, { refreshMs: 0, watchDebounceMs: 30 });
  again.start();
  try {
    assert.ok(again.snapshot().entries.some((e) => e.id === id), 'LKG from db at start');
    await again.refresh();
    assert.equal(again.snapshot().stats.filesRead, 0, 'persisted cache: unchanged reused unread');
  } finally {
    again.close();
  }
});

test('entry endpoint + rom by hash12 id', async () => {
  const { dir, gb } = fixtureDir();
  const hash = sha256Hex(gb);
  const server = createCorebumpServer({ libraryDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let catalog = await fetchServerCatalog(fetch, base);
    for (let i = 0; !catalog.scannedAt && i < 100; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      catalog = await fetchServerCatalog(fetch, base);
    }
    assert.equal(catalog.entries.find((e) => e.hash === hash).id, hash.slice(0, 12));
    const entryRes = await fetch(`${base}/api/library/entry/${hash.slice(0, 12)}`);
    assert.equal(entryRes.status, 200);
    assert.equal((await entryRes.json()).entry.hash, hash);
    const missing = await fetch(`${base}/api/library/entry/000000000000`);
    assert.equal(missing.status, 404);
    const romRes = await fetch(`${base}/api/library/rom/${hash.slice(0, 12)}`);
    assert.equal(romRes.status, 200);
    assert.deepEqual(new Uint8Array(await romRes.arrayBuffer()), gb);
  } finally {
    server.close();
  }
});

test('unreadable deposit dir named in stats, rest of shelf still scans', async () => {
  const { dir, gb } = fixtureDir();
  mkdirSync(join(dir, 'locked'));
  writeFileSync(join(dir, 'locked', 'hidden.gb'), gb);
  const { chmodSync } = await import('node:fs');
  chmodSync(join(dir, 'locked'), 0o000);
  try {
    const result = await scanServerLibrary(dir);
    if (process.getuid?.() !== 0) {
      assert.ok(result.stats.unreadableDirs.some((d) => d.startsWith('locked')), 'named');
    }
    assert.ok(result.entries.some((e) => e.hash === sha256Hex(gb)), 'readable roms cataloged');
  } finally {
    chmodSync(join(dir, 'locked'), 0o755);
  }
});
