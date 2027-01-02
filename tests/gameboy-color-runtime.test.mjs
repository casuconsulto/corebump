// game boy color platform tests: descriptor routing with zero
// per-system shell paths, input subset, determinism, schema v3
// snapshot/restore (both modes, gdma and speed-stall straddles),
// tamper rejection, replay with mutator and persistent pickup, link
// cable at fast clock with mismatched speeds, offline bundle
// save/reopen/resume, and the generated manifest.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { GAMEBOY_COLOR_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-color-fixture-rom.js';
import { GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT } from '../fixtures/gameboy-color-input-script.js';
import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { CORE_REGISTRY, coreDescriptorForMediaName } from '../src/cores.js';
import { GameboyCore } from '../src/gameboy-core.js';
import { base64ToBytes, bytesToBase64 } from '../src/hash.js';
import { GAMEBOY_INPUT_MANIFEST, gameboyMaskToValues } from '../src/input.js';
import { LinkSession } from '../src/link.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';
import {
  BUNDLED_FIXTURES,
  loadSessionFromStorage,
  saveSessionToStorage,
} from '../src/shell.js';
import { assembleGameboy, makeGameboyImage } from '../tools/make-gameboy-fixture.mjs';
import { buildBundleText } from '../tools/bundle.mjs';
import { generateGameboyColorManifest } from '../tools/manifest.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const PARK = [0x18, 0xfe];

function gbcRuntime(rom = GAMEBOY_COLOR_FIXTURE_ROM_BYTES, options = {}) {
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.gameboy-color'));
  runtime.loadMedia(rom, options);
  return runtime;
}

function runScript(runtime, masks, { pickup = false } = {}) {
  const hashes = [];
  for (const mask of masks) {
    runtime.step(gameboyMaskToValues(mask));
    if (pickup) runtime.pickupPersistentStorage();
    hashes.push(runtime.stateHash());
  }
  return hashes;
}

function storageFromMap(map) {
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test('descriptor routing: .gbc to color core, .gb to dmg core, no shell branches', () => {
  assert.equal(coreDescriptorForMediaName('game.gbc').id, 'corebump.gameboy-color');
  assert.equal(coreDescriptorForMediaName('game.gb').id, 'corebump.gameboy');
  assert.equal(coreDescriptorForMediaName('GAME.GBC').id, 'corebump.gameboy-color');
  const descriptor = CORE_REGISTRY.find((entry) => entry.id === 'corebump.gameboy-color');
  assert.deepEqual(descriptor.mediaExtensions, ['.gbc']);
  assert.equal(descriptor.inputManifest, GAMEBOY_INPUT_MANIFEST);
  const declaration = descriptor.declaration();
  assert.equal(declaration.system, 'Game Boy Color');
  assert.equal(declaration.video.format, 'bgr555-15bit-per-pixel');
  assert.equal(declaration.accuracy.areas.length, 18);
  assert.equal(declaration.accuracy.derivedTier, 'self-reported');
  // undeclared input fields refused; frame is one byte.
  const runtime = gbcRuntime();
  assert.throws(() => runtime.step({ 'button.a': 1, 'face.3': 1 }), /undeclared/);
  runtime.step(gameboyMaskToValues(0x58));
  const session = runtime.exportSession();
  assert.equal(session.events[0].frame.length, 2);
  assert.equal(session.header.coreId, 'corebump.gameboy-color');
});

test('determinism: two runs hash-identical every quantum', () => {
  const first = runScript(gbcRuntime(), GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT);
  const second = runScript(gbcRuntime(), GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT);
  assert.deepEqual(first, second);
});

test('snapshot v3 round-trip byte equality and restore-continue 60 quanta, both modes', () => {
  for (const rom of [GAMEBOY_COLOR_FIXTURE_ROM_BYTES, GAMEBOY_FIXTURE_ROM_BYTES]) {
    const neverStopped = gbcRuntime(rom);
    const masks = Array(80).fill(0x08);
    const hashes = runScript(neverStopped, masks);
    const interrupted = gbcRuntime(rom);
    runScript(interrupted, masks.slice(0, 20));
    const snapshot = interrupted.snapshot();
    assert.equal(snapshot.header.stateSchemaVersion, 3);
    assert.equal(snapshot.header.coreId, 'corebump.gameboy-color');
    assert.ok(['cgb', 'dmg-compat'].includes(snapshot.header.machineMode));
    const restored = gbcRuntime(rom);
    restored.restore(JSON.parse(JSON.stringify(snapshot)));
    assert.equal(restored.stateHash(), hashes[19]);
    assert.deepEqual(restored.snapshot().state, snapshot.state);
    assert.equal(
      JSON.stringify(restored.snapshot().state),
      JSON.stringify(snapshot.state),
    );
    const continued = runScript(restored, masks.slice(20));
    assert.deepEqual(continued, hashes.slice(20));
  }
});

test('snapshot during gdma halt and speed-switch stall straddling the boundary', () => {
  // gdma 128 blocks armed at ly 152: halt crosses the boundary.
  // (ly 153 reads back 153 for only its first 4 dots, then 0, so a
  // 32-dot polling loop waiting on 153 is a phase lottery; 152 is a
  // full line and the 4096-dot halt still straddles the boundary.)
  const { bytes: gdmaCode } = assembleGameboy([
    { label: 'waitLy' },
    [0xf0, 0x44, 0xfe, 0x98],
    { jr: 'waitLy', opcode: 0x20 },
    [0x3e, 0xc1, 0xe0, 0x51, 0x3e, 0x00, 0xe0, 0x52],
    [0x3e, 0x00, 0xe0, 0x53, 0x3e, 0x00, 0xe0, 0x54],
    [0x3e, 0x7f, 0xe0, 0x55],
    { label: 'park' }, { jr: 'park' },
  ]);
  const gdmaRom = makeGameboyImage({ colorFlag: 0xc0, code: [...gdmaCode] });
  const gdma = gbcRuntime(gdmaRom);
  runScript(gdma, [0]);
  assert.equal(gdma.core.state.cgb.vramDma.active, true);
  assert.ok(gdma.core.state.cgb.vramDma.remaining > 0);
  const gdmaSnapshot = gdma.snapshot();
  const gdmaHashes = runScript(gdma, Array(10).fill(0));
  const gdmaRestored = gbcRuntime(gdmaRom);
  gdmaRestored.restore(JSON.parse(JSON.stringify(gdmaSnapshot)));
  assert.deepEqual(runScript(gdmaRestored, Array(10).fill(0)), gdmaHashes);

  // speed switch at ly 150: 8192-dot stall crosses the boundary.
  const { bytes: stallCode } = assembleGameboy([
    { label: 'waitLy' },
    [0xf0, 0x44, 0xfe, 0x96],
    { jr: 'waitLy', opcode: 0x20 },
    [0x3e, 0x01, 0xe0, 0x4d],
    [0x10, 0x00],
    [0x3e, 0x42, 0xea, 0x00, 0xc0],
    { label: 'park' }, { jr: 'park' },
  ]);
  const stallRom = makeGameboyImage({ colorFlag: 0xc0, code: [...stallCode] });
  const stall = gbcRuntime(stallRom);
  runScript(stall, [0]);
  assert.ok(stall.core.state.cgb.speedSwitchStallDots > 0,
    `stall in flight: ${stall.core.state.cgb.speedSwitchStallDots}`);
  const stallSnapshot = stall.snapshot();
  const stallHashes = runScript(stall, Array(10).fill(0));
  const stallRestored = gbcRuntime(stallRom);
  stallRestored.restore(JSON.parse(JSON.stringify(stallSnapshot)));
  assert.deepEqual(runScript(stallRestored, Array(10).fill(0)), stallHashes);
  assert.equal(base64ToBytes(stall.core.getState().wram)[0], 0x42);
});

test('tamper rejection without mutation; v2/v3 cross-restore refused by name', () => {
  const runtime = gbcRuntime();
  runScript(runtime, Array(10).fill(0));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();
  const tamper = (mutate, pattern) => {
    const copy = JSON.parse(JSON.stringify(snapshot));
    mutate(copy);
    assert.throws(() => runtime.restore(copy), pattern);
    assert.equal(runtime.stateHash(), before);
  };
  tamper((copy) => {
    const ram = base64ToBytes(copy.state.cgb.bgPaletteRam);
    ram[1] |= 0x80;
    copy.state.cgb.bgPaletteRam = bytesToBase64(ram);
  }, /odd byte bit 7/);
  tamper((copy) => { copy.state.cgb.vramDma.remaining = 5; }, /vram dma/);
  tamper((copy) => { copy.state.mbc5.romBank = 512; }, /mbc5\.romBank/);
  tamper((copy) => { copy.header.machineMode = 'dmg-compat'; }, /machineMode/);
  tamper((copy) => { copy.state.cgb.mode = 'dmg-compat'; }, /machine mode mismatch/);
  tamper((copy) => { copy.header.stateSchemaVersion = 2; }, /schema version 2/);

  // compat snapshot with nonzero vram bank 1.
  const compat = gbcRuntime(GAMEBOY_FIXTURE_ROM_BYTES);
  runScript(compat, Array(5).fill(0));
  const compatSnapshot = compat.snapshot();
  const compatBefore = compat.stateHash();
  const badCompat = JSON.parse(JSON.stringify(compatSnapshot));
  const vram = base64ToBytes(badCompat.state.vram);
  vram[8192] = 0x01;
  badCompat.state.vram = bytesToBase64(vram);
  assert.throws(() => compat.restore(badCompat), /vram bank 1 nonzero in compat/);
  assert.equal(compat.stateHash(), compatBefore);

  // v3 snapshot into the dmg core, v2 snapshot into the color core.
  const dmg = new GameboyCore();
  dmg.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  assert.throws(() => dmg.restore(snapshot), /schema version 3/);
  const dmgSnapshot = dmg.snapshot();
  const colorCore = new GameboyCore({ system: 'cgb' });
  colorCore.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  assert.throws(() => colorCore.restore(dmgSnapshot), /schema version 2/);
});

test('replay bit-exact with mutator and persistent pickup; wrong rom/manifest refused', () => {
  const initialPersistent = new Uint8Array(131072);
  initialPersistent[0] = 0xa5;
  const runtime = gbcRuntime(GAMEBOY_COLOR_FIXTURE_ROM_BYTES, {
    persistentBytes: initialPersistent,
  });
  const recorded = [];
  GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT.forEach((mask, index) => {
    if (index === 12) {
      runtime.applyMutator({ type: 'poke-memory', address: 0xc100, value: 0x7e });
    }
    runtime.step(gameboyMaskToValues(mask));
    runtime.pickupPersistentStorage();
    recorded.push(runtime.stateHash());
  });
  const session = runtime.exportSession();
  assert.ok(session.events.some((event) => event.type === 'mutator'));
  assert.ok(session.events.some((event) => event.type === 'persistent-pickup'));
  const replay = Runtime.replay({
    rom: GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recorded);
  assert.equal(replay.finalStateHash, session.finalStateHash);
  assert.throws(() => Runtime.replay({
    rom: GAMEBOY_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  }), /rom|hash|mismatch/i);
  const badManifest = { ...session.header, inputManifestHash: '0'.repeat(64) };
  assert.throws(() => Runtime.replay({
    rom: GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
    header: badManifest,
    events: session.events,
  }), /input|manifest|hash/i);
});

test('link cable: fast clock, mismatched speeds, pair snapshot continuation', () => {
  function endpoint(items) {
    const { bytes } = assembleGameboy(items);
    const runtime = new Runtime(runtimeAssemblyForCore('corebump.gameboy-color'));
    runtime.loadMedia(makeGameboyImage({ colorFlag: 0xc0, code: [...bytes] }));
    return runtime;
  }
  const poll = (label) => [
    { label }, [0xf0, 0x02, 0xcb, 0x7f], { jr: label, opcode: 0x20 },
  ];
  // a: double speed, fast internal clock, sends 0xa5.
  const a = endpoint([
    [0x3e, 0x01, 0xe0, 0x4d], [0x10, 0x00],
    [0x3e, 0xa5, 0xe0, 0x01], [0x3e, 0x83, 0xe0, 0x02],
    ...poll('pollA'),
    [0xf0, 0x01, 0xea, 0x00, 0xc0],
    { label: 'parkA' }, { jr: 'parkA' },
  ]);
  // b: normal speed, external clock, sends 0x3c.
  const b = endpoint([
    [0x3e, 0x3c, 0xe0, 0x01], [0x3e, 0x80, 0xe0, 0x02],
    ...poll('pollB'),
    [0xf0, 0x01, 0xea, 0x00, 0xc0],
    { label: 'parkB' }, { jr: 'parkB' },
  ]);
  const session = new LinkSession({ a, b });
  const { pulses } = session.stepQuantum({}, {});
  assert.equal(base64ToBytes(a.getState().wram)[0], 0x3c);
  assert.equal(base64ToBytes(b.getState().wram)[0], 0xa5);
  assert.equal(pulses.length, 8);

  // pair snapshot mid-transfer continues identically.
  const a2 = endpoint([
    [0x3e, 0xa5, 0xe0, 0x01], [0x3e, 0x81, 0xe0, 0x02],
    ...poll('pollA'),
    [0xf0, 0x01, 0xea, 0x00, 0xc0],
    { label: 'parkA' }, { jr: 'parkA' },
  ]);
  const b2 = endpoint([
    [0x3e, 0x3c, 0xe0, 0x01], [0x3e, 0x80, 0xe0, 0x02],
    ...poll('pollB'),
    [0xf0, 0x01, 0xea, 0x00, 0xc0],
    { label: 'parkB' }, { jr: 'parkB' },
  ]);
  const pair = new LinkSession({ a: a2, b: b2 });
  pair.stepQuantum({}, {});
  const pairSnapshot = pair.snapshotPair();
  pair.stepQuantum({}, {});
  const hashA = a2.stateHash();
  const hashB = b2.stateHash();
  pair.restorePair(JSON.parse(JSON.stringify(pairSnapshot)));
  pair.stepQuantum({}, {});
  assert.equal(a2.stateHash(), hashA);
  assert.equal(b2.stateHash(), hashB);
});

test('offline bundle: gbc fixture save/reopen/resume bit-exact headless', () => {
  const html = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
  for (const marker of [
    'corebump.gameboy-color',
    'GAMEBOY_COLOR_FIXTURE_ROM_BYTES',
    'bundled game boy color fixture',
    'bgr555-15bit-per-pixel',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }
  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(sandbox.corebump.CORE_REGISTRY.length, 6);
  assert.equal(sandbox.corebump.BUNDLED_FIXTURES.length, 6);

  const descriptor = sandbox.corebump.CORE_REGISTRY
    .find((entry) => entry.id === 'corebump.gameboy-color');
  const bundleRuntime = new sandbox.corebump.Runtime({
    coreId: descriptor.id,
    coreVersion: descriptor.version,
    config: {},
    inputManifest: descriptor.inputManifest,
  });
  bundleRuntime.loadMedia(sandbox.corebump.GAMEBOY_COLOR_FIXTURE_ROM_BYTES);
  const sourceRuntime = gbcRuntime();
  for (const mask of GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT.slice(0, 30)) {
    bundleRuntime.step(gameboyMaskToValues(mask));
    sourceRuntime.step(gameboyMaskToValues(mask));
    assert.equal(bundleRuntime.stateHash(), sourceRuntime.stateHash());
  }
  const map = new Map();
  const storage = storageFromMap(map);
  sandbox.corebump.saveSessionToStorage(storage, {
    romBytes: sandbox.corebump.GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
    romName: 'fixture.gbc',
    snapshot: bundleRuntime.snapshot(),
    session: bundleRuntime.exportSession(),
    coreId: 'corebump.gameboy-color',
    persistent: bundleRuntime.persistentStorageHandshake(),
  });
  const reopened = storageFromMap(new Map(JSON.parse(JSON.stringify([...map.entries()]))));
  const record = loadSessionFromStorage(reopened);
  assert.equal(record.coreId, 'corebump.gameboy-color');
  const resumed = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: record.coreId,
  }));
  resumed.loadMedia(record.romBytes, { persistentBytes: record.persistentBytes });
  resumed.restore(record.snapshot);
  assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  for (const mask of GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT.slice(30)) {
    bundleRuntime.step(gameboyMaskToValues(mask));
    resumed.step(gameboyMaskToValues(mask));
    assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  }
  const byCore = Object.fromEntries(BUNDLED_FIXTURES.map((fixture) => [fixture.coreId, fixture]));
  assert.equal(byCore['corebump.gameboy-color'].name, 'fixture.gbc');
});

test('generated manifest: permissions empty, provenance and absences declared', () => {
  const manifest = generateGameboyColorManifest(rootDir);
  assert.equal(manifest.identity.id, 'corebump.gameboy-color');
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  assert.equal(manifest.stateSchema.version, 3);
  assert.equal(manifest.accuracy.areas.length, 18);
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.match(manifest.provenance.behavioralSpec.commit, /afeca4e/);
  assert.match(manifest.provenance.modelInvolvement, /Muse Spark/);
  assert.match(manifest.mediaFormats[0].absentCartridgeTypes, /MBC6/);
  assert.ok(manifest.mediaFormats[0].supportedCartridgeTypes.some((t) => t.includes('MBC2')));
  assert.match(manifest.mediaFormats[0].absentCartridgeTypes, /pocket camera/);
  const committed = JSON.parse(
    readFileSync(join(rootDir, 'manifest.gameboy-color.json'), 'utf8'),
  );
  assert.deepEqual(committed, manifest);
});
