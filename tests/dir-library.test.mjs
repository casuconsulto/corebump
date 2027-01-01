import assert from 'node:assert/strict';
import test from 'node:test';

import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { NES_FIXTURE_ROM_BYTES } from '../fixtures/nes-fixture-rom.js';
import { CORE_REGISTRY } from '../src/cores.js';
import {
  collectDirectoryHandleFiles,
  directoryPickerAvailable,
  filesFromWebkitDirectory,
  groupLibraryBySystem,
  loadLibraryFromStorage,
  mergeLibraryEntries,
  saveLibraryToStorage,
  scanDirectoryFiles,
} from '../src/dir-library.js';

function fileLike(name, path, bytes) {
  return { name, path, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
}

// minimal stored-entry zip writer (fixture only)
function makeZip(entries) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(18, entry.bytes.length, true);
    local.setUint32(22, entry.bytes.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, entry.bytes);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint32(20, entry.bytes.length, true);
    record.setUint32(24, entry.bytes.length, true);
    record.setUint16(28, name.length, true);
    record.setUint32(42, offset, true);
    central.push(new Uint8Array(record.buffer), name);
    offset += 30 + name.length + entry.bytes.length;
  }
  const directorySize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, directorySize, true);
  eocd.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((sum, chunk) => sum + chunk.length, 0));
  let position = 0;
  for (const chunk of all) { out.set(chunk, position); position += chunk.length; }
  return out;
}

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

test('scan fills library, collapses duplicates by hash, skips non-roms', async () => {
  const result = await scanDirectoryFiles([
    fileLike('a.gb', 'roms/a.gb', GAMEBOY_FIXTURE_ROM_BYTES),
    fileLike('copy.gb', 'roms/sub/copy.gb', GAMEBOY_FIXTURE_ROM_BYTES),
    fileLike('b.nes', 'roms/b.nes', NES_FIXTURE_ROM_BYTES),
    fileLike('readme.txt', 'roms/readme.txt', new TextEncoder().encode('hi')),
  ], { descriptors: CORE_REGISTRY });
  assert.equal(result.entries.length, 2);
  const gb = result.entries.find((entry) => entry.coreId === 'corebump.gameboy');
  assert.deepEqual(gb.paths, ['roms/a.gb', 'roms/sub/copy.gb']);
  assert.equal(gb.custody, 'reference');
  assert.equal(result.skipped, 1);
  assert.equal(result.bytesByHash.get(gb.hash).length, GAMEBOY_FIXTURE_ROM_BYTES.length);
});

test('zip inside directory enumerated, rom path names archive', async () => {
  const zip = makeZip([
    { name: 'inner/game.gb', bytes: GAMEBOY_FIXTURE_ROM_BYTES },
    { name: 'notes.txt', bytes: new TextEncoder().encode('x') },
  ]);
  const empty = makeZip([{ name: 'only.txt', bytes: new TextEncoder().encode('x') }]);
  const result = await scanDirectoryFiles([
    fileLike('pack.zip', 'roms/pack.zip', zip),
    fileLike('empty.zip', 'roms/empty.zip', empty),
  ], { descriptors: CORE_REGISTRY });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].paths[0], 'roms/pack.zip!/inner/game.gb');
  assert.equal(result.refused.length, 1);
  assert.match(result.refused[0].reason, /no rom in zip/);
});

test('core-refused roms stay as refused entries with reason named', async () => {
  const result = await scanDirectoryFiles([
    fileLike('bad.gb', 'bad.gb', new Uint8Array(64)),
  ], {
    descriptors: CORE_REGISTRY,
    inspect: () => { throw new Error('unsupported cartridge controller MBC5 (type 0x1b)'); },
  });
  assert.equal(result.entries[0].status, 'refused');
  assert.match(result.entries[0].reason, /MBC5/);
  assert.equal(result.refused.length, 1);
});

test('scan is chunked, reports progress, and cancels', async () => {
  const files = Array.from({ length: 20 }, (_, i) => fileLike(`r${i}.txt`, `r${i}.txt`, new Uint8Array(1)));
  const progress = [];
  const signal = { aborted: false };
  const result = await scanDirectoryFiles(files, {
    descriptors: CORE_REGISTRY,
    chunkSize: 4,
    signal,
    yieldControl: async () => { signal.aborted = true; },
    onProgress: (update) => progress.push(update.scanned),
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.scanned, 4);
  assert.deepEqual(progress, [4]);
});

test('directory handle walk is recursive with relative paths', async () => {
  const fileEntry = (name, bytes) => ({
    kind: 'file', name,
    getFile: async () => ({ size: bytes.length, arrayBuffer: async () => bytes.buffer }),
  });
  const dirEntry = (name, children) => ({
    kind: 'directory', name,
    values: async function* values() { yield* children; },
  });
  const root = dirEntry('roms', [
    fileEntry('a.gb', GAMEBOY_FIXTURE_ROM_BYTES),
    dirEntry('nes', [fileEntry('b.nes', NES_FIXTURE_ROM_BYTES)]),
  ]);
  const { files, cancelled } = await collectDirectoryHandleFiles(root);
  assert.equal(cancelled, false);
  assert.deepEqual(files.map((file) => file.path), ['a.gb', 'nes/b.nes']);
  const scanned = await scanDirectoryFiles(files, { descriptors: CORE_REGISTRY });
  assert.equal(scanned.entries.length, 2);
});

test('webkitdirectory fallback maps relative paths; picker detection honest', () => {
  const files = filesFromWebkitDirectory([
    { name: 'a.gb', webkitRelativePath: 'roms/a.gb', size: 3, arrayBuffer: async () => new ArrayBuffer(3) },
  ]);
  assert.equal(files[0].path, 'roms/a.gb');
  assert.equal(directoryPickerAvailable({}), false);
  assert.equal(directoryPickerAvailable({ showDirectoryPicker: () => {} }), true);
});

test('custody: bytes stored only on explicit choice, reference by default', async () => {
  const { entries, bytesByHash } = await scanDirectoryFiles([
    fileLike('a.gb', 'a.gb', GAMEBOY_FIXTURE_ROM_BYTES),
  ], { descriptors: CORE_REGISTRY });
  const referenceStorage = fakeStorage();
  saveLibraryToStorage(referenceStorage, entries, { bytesByHash });
  const reference = loadLibraryFromStorage(referenceStorage);
  assert.equal(reference.entries[0].custody, 'reference');
  assert.equal(reference.bytesByHash.size, 0);
  assert.ok(![...referenceStorage.map.values()][0].includes('bytesBase64'));

  const storedStorage = fakeStorage();
  saveLibraryToStorage(storedStorage, entries, { storeBytes: true, bytesByHash });
  const stored = loadLibraryFromStorage(storedStorage);
  assert.equal(stored.entries[0].custody, 'stored');
  assert.deepEqual(stored.bytesByHash.get(entries[0].hash), GAMEBOY_FIXTURE_ROM_BYTES);
});

test('merge unions paths and ready beats refused; grouping segregates by system', async () => {
  const first = await scanDirectoryFiles([fileLike('a.gb', 'x/a.gb', GAMEBOY_FIXTURE_ROM_BYTES)], {
    descriptors: CORE_REGISTRY,
    inspect: () => { throw new Error('nope'); },
  });
  const second = await scanDirectoryFiles([
    fileLike('a.gb', 'y/a.gb', GAMEBOY_FIXTURE_ROM_BYTES),
    fileLike('b.nes', 'y/b.nes', NES_FIXTURE_ROM_BYTES),
  ], { descriptors: CORE_REGISTRY });
  const merged = mergeLibraryEntries(first.entries, second.entries);
  assert.equal(merged.length, 2);
  const gb = merged.find((entry) => entry.coreId === 'corebump.gameboy');
  assert.equal(gb.status, 'ready');
  assert.deepEqual(gb.paths, ['x/a.gb', 'y/a.gb']);
  const groups = groupLibraryBySystem(merged, CORE_REGISTRY);
  assert.deepEqual(groups.map((group) => group.system), ['Game Boy (DMG)', 'NES (NTSC)']);
  assert.ok(groups.every((group) => group.entries.every((entry) => entry.coreId === group.coreId)));
});
