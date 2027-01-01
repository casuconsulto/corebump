import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { CORE_REGISTRY } from '../src/cores.js';
import { Runtime } from '../src/runtime.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { keypadMaskToValues } from '../src/input.js';
import {
  ZIP_INGEST_LIMITS,
  ZipIngestError,
  ingestZip,
  listZipEntries,
  looksLikeZip,
} from '../src/zip-ingest.js';

const EXTENSIONS = CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// minimal zip writer for fixtures: stored or deflated entries,
// optional flag/method/size lies for refusal tests.
function makeZip(entries) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const method = entry.method ?? 0;
    const data = entry.bytes ?? new Uint8Array(0);
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const flags = entry.flags ?? 0;
    const declaredSize = entry.declaredSize ?? data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, method, true);
    local.setUint32(14, crc32(data), true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, declaredSize, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, compressed);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(8, flags, true);
    record.setUint16(10, method, true);
    record.setUint32(16, crc32(data), true);
    record.setUint32(20, compressed.length, true);
    record.setUint32(24, declaredSize, true);
    record.setUint16(28, name.length, true);
    record.setUint32(42, offset, true);
    central.push(new Uint8Array(record.buffer), name);
    offset += 30 + name.length + compressed.length;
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
  for (const chunk of all) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

test('stored single-rom zip extracts and loads headless identically to the bare rom', async () => {
  const zip = makeZip([
    { name: 'readme.txt', bytes: new TextEncoder().encode('hi') },
    { name: 'fixture.ch8', bytes: FIXTURE_ROM_BYTES },
  ]);
  assert.equal(looksLikeZip(zip), true);
  const result = await ingestZip(zip, EXTENSIONS);
  assert.equal(result.status, 'single');
  assert.equal(result.name, 'fixture.ch8');
  assert.deepEqual([...result.bytes], [...FIXTURE_ROM_BYTES]);

  const fromZip = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  fromZip.loadMedia(result.bytes);
  const bare = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  bare.loadMedia(FIXTURE_ROM_BYTES);
  for (let quantum = 0; quantum < 30; quantum += 1) {
    fromZip.step(keypadMaskToValues(0));
    bare.step(keypadMaskToValues(0));
    assert.equal(fromZip.stateHash(), bare.stateHash());
  }
});

test('deflated rom entry extracts byte-exact', async () => {
  const zip = makeZip([
    { name: 'games/fixture.gb', bytes: GAMEBOY_FIXTURE_ROM_BYTES, method: 8 },
  ]);
  const result = await ingestZip(zip, EXTENSIONS);
  assert.equal(result.status, 'single');
  assert.equal(result.name, 'fixture.gb');
  assert.equal(result.path, 'games/fixture.gb');
  assert.deepEqual([...result.bytes], [...GAMEBOY_FIXTURE_ROM_BYTES]);
});

test('multiple roms return candidates, never a silent guess', async () => {
  const zip = makeZip([
    { name: 'a.ch8', bytes: FIXTURE_ROM_BYTES },
    { name: '__MACOSX/._a.ch8', bytes: new Uint8Array([1, 2, 3]) },
    { name: 'b.gb', bytes: GAMEBOY_FIXTURE_ROM_BYTES, method: 8 },
  ]);
  const result = await ingestZip(zip, EXTENSIONS);
  assert.equal(result.status, 'multiple');
  assert.deepEqual(result.candidates.map((candidate) => candidate.path), ['a.ch8', 'b.gb']);
  assert.deepEqual([...result.candidates[1].bytes], [...GAMEBOY_FIXTURE_ROM_BYTES]);
});

test('no rom is a named none listing archive contents', async () => {
  const zip = makeZip([
    { name: 'notes.txt', bytes: new TextEncoder().encode('x') },
    { name: 'cover.png', bytes: new Uint8Array([9]) },
  ]);
  const result = await ingestZip(zip, EXTENSIONS);
  assert.equal(result.status, 'none');
  assert.deepEqual(result.found, ['notes.txt', 'cover.png']);
});

test('nested zip followed exactly one level, deeper refused by name', async () => {
  const inner = makeZip([{ name: 'fixture.ch8', bytes: FIXTURE_ROM_BYTES, method: 8 }]);
  const outer = makeZip([{ name: 'inner.zip', bytes: inner }]);
  const result = await ingestZip(outer, EXTENSIONS);
  assert.equal(result.status, 'single');
  assert.equal(result.path, 'inner.zip/fixture.ch8');

  const deepest = makeZip([{ name: 'middle.zip', bytes: outer }]);
  await assert.rejects(
    ingestZip(deepest, EXTENSIONS),
    (error) => error instanceof ZipIngestError && error.code === 'zip-nested-too-deep',
  );
});

test('bomb guards: entry count, entry size, and total caps are named refusals', async () => {
  const many = makeZip(Array.from({ length: 4 }, (_, i) => ({
    name: `f${i}.txt`,
    bytes: new Uint8Array([i]),
  })));
  assert.throws(
    () => listZipEntries(many, { ...ZIP_INGEST_LIMITS, maxEntries: 3 }),
    (error) => error.code === 'zip-too-many-entries',
  );
  const lying = makeZip([{ name: 'big.gb', bytes: new Uint8Array([1]), declaredSize: ZIP_INGEST_LIMITS.maxEntryBytes + 1 }]);
  assert.throws(
    () => listZipEntries(lying),
    (error) => error.code === 'zip-entry-too-large',
  );
  const total = makeZip([
    { name: 'a.gb', bytes: new Uint8Array(10) },
    { name: 'b.gb', bytes: new Uint8Array(10) },
  ]);
  assert.throws(
    () => listZipEntries(total, { ...ZIP_INGEST_LIMITS, maxTotalBytes: 15 }),
    (error) => error.code === 'zip-total-too-large',
  );
});

test('encrypted and unsupported-method entries refused by name', async () => {
  const encrypted = makeZip([{ name: 'fixture.ch8', bytes: FIXTURE_ROM_BYTES, flags: 0x1 }]);
  await assert.rejects(
    ingestZip(encrypted, EXTENSIONS),
    (error) => error.code === 'zip-encrypted',
  );
  const bzip = makeZip([{ name: 'fixture.ch8', bytes: FIXTURE_ROM_BYTES, method: 12 }]);
  await assert.rejects(
    ingestZip(bzip, EXTENSIONS),
    (error) => error.code === 'zip-method-unsupported',
  );
});

test('non-zip bytes refused by name', async () => {
  assert.equal(looksLikeZip(FIXTURE_ROM_BYTES), false);
  await assert.rejects(
    ingestZip(new Uint8Array([1, 2, 3, 4, 5]), EXTENSIONS),
    (error) => error.code === 'zip-not-a-zip',
  );
});
