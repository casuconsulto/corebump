// gba platform tests: declared ten-field input subset, determinism,
// snapshot/restore with tamper rejection, replay with mutator and
// reset events, shell-owned persistent storage, registry/assembly
// genericity, manifest, accuracy derivation, and the offline bundle
// running all six cores headless.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { GBA_FIXTURE_ROM_BYTES } from '../fixtures/gba-fixture-rom.js';
import { GBA_FIXTURE_INPUT_SCRIPT } from '../fixtures/gba-input-script.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { GbaCore } from '../src/gba-core.js';
import {
  GBA_FIELDS,
  GBA_INPUT_MANIFEST,
  decodeInputFrame,
  encodeInputFrame,
  gbaMaskToValues,
  gbaValuesToMask,
  translateBasePadToGbaValues,
} from '../src/input.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';
import {
  BUNDLED_FIXTURES,
  loadPersistentBytes,
  loadSessionFromStorage,
  savePersistentBytes,
  saveSessionToStorage,
} from '../src/shell.js';
import { buildBundleText } from '../tools/bundle.mjs';
import { generateManifests } from '../tools/manifest.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = GBA_FIXTURE_INPUT_SCRIPT;

function gbaRuntime(options = {}) {
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.gba'));
  runtime.loadMedia(GBA_FIXTURE_ROM_BYTES, options);
  return runtime;
}

function runScript(runtime, script, { pickup = false } = {}) {
  const hashes = [];
  for (const mask of script) {
    runtime.step(gbaMaskToValues(mask));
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

test('input subset: ten declared fields, two packed bytes, extra controls unserved', () => {
  assert.deepEqual(GBA_INPUT_MANIFEST.fields, GBA_FIELDS);
  assert.equal(GBA_FIELDS.length, 10);
  assert.equal(GBA_INPUT_MANIFEST.frameByteLength, 2);
  const frame = encodeInputFrame(GBA_INPUT_MANIFEST, gbaMaskToValues(0x2a5));
  assert.equal(frame.length, 2);
  const decoded = decodeInputFrame(GBA_INPUT_MANIFEST, frame);
  assert.deepEqual(Object.keys(decoded), GBA_FIELDS);
  assert.equal(gbaValuesToMask(decoded), 0x2a5);
  assert.throws(
    () => encodeInputFrame(GBA_INPUT_MANIFEST, { 'button.a': 1, 'face.3': 1 }),
    /undeclared input field/,
  );
  const translated = translateBasePadToGbaValues({
    'dpad.right': 1, 'face.1': 1, 'face.2': 1, 'face.3': 1, 'face.8': 1,
    'stick.left.x': 1, 'trigger.left': 1, 'bumper.left': 1, 'bumper.right': 1,
    home: 1, start: 1, select: 1,
  });
  assert.deepEqual(Object.keys(translated).sort(), [...GBA_FIELDS].sort());
  assert.equal(translated['button.a'], 1);
  assert.equal(translated['button.b'], 1);
  assert.equal(translated['bumper.l'], 1);
  assert.equal(translated['bumper.r'], 1);
  const runtime = gbaRuntime();
  assert.throws(() => runtime.step({ 'face.3': 1 }), /undeclared input field/);
  const session = runtime.exportSession();
  assert.equal(session.header.inputManifestHash, GBA_INPUT_MANIFEST.hash);
  assert.equal(session.header.coreId, 'corebump.gba');

  // keyinput active-low for all ten buttons
  const core = new GbaCore();
  core.loadMedia(GBA_FIXTURE_ROM_BYTES);
  core.setInputs('joypad', gbaMaskToValues(0x3ff));
  core.runQuantum();
  assert.equal(core.readMemory(0x04000130) | (core.readMemory(0x04000131) << 8), 0x0000);
  core.setInputs('joypad', gbaMaskToValues(0));
  core.runQuantum();
  assert.equal(core.readMemory(0x04000130) | (core.readMemory(0x04000131) << 8), 0x03ff);
});

test('determinism: two independent runs hash-identical at every quantum', () => {
  const first = runScript(gbaRuntime(), SCRIPT);
  const second = runScript(gbaRuntime(), SCRIPT);
  assert.deepEqual(first, second);
});

test('determinism: 600 quanta across snapshot/restore hash-identical', () => {
  const script = Array.from({ length: 600 }, (_, index) => SCRIPT[index % SCRIPT.length]);
  const runtime = gbaRuntime();
  runScript(runtime, script.slice(0, 300));
  const snapshot = runtime.snapshot();
  const checkpointHashes = (rt, masks) => {
    const hashes = [];
    masks.forEach((mask, index) => {
      rt.step(gbaMaskToValues(mask));
      if (index % 25 === 24 || index === masks.length - 1) hashes.push(rt.stateHash());
    });
    return hashes;
  };
  const continued = checkpointHashes(runtime, script.slice(300));
  const restored = gbaRuntime();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  const restoredHashes = checkpointHashes(restored, script.slice(300));
  assert.deepEqual(restoredHashes, continued);
});

test('snapshot/restore round-trip; restore-continue equals never-stopped', () => {
  const splitAt = 16;
  const neverStopped = gbaRuntime();
  const hashes = runScript(neverStopped, SCRIPT);

  const interrupted = gbaRuntime();
  runScript(interrupted, SCRIPT.slice(0, splitAt));
  const snapshot = interrupted.snapshot();
  assert.equal(snapshot.header.quantumIndex, splitAt);
  assert.equal(snapshot.header.backupType, 'sram');
  assert.equal(snapshot.header.backupSize, 32768);
  assert.equal(snapshot.header.completeness, 'complete');
  assert.equal(snapshot.header.privateExtension, null);
  assert.equal(snapshot.header.audioSampleRate, 48000);
  const continued = runScript(interrupted, SCRIPT.slice(splitAt));
  assert.deepEqual(continued, hashes.slice(splitAt));

  const restored = gbaRuntime();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(restored.stateHash(), hashes[splitAt - 1]);
  assert.deepEqual(runScript(restored, SCRIPT.slice(splitAt)), hashes.slice(splitAt));

  const restoredAgain = gbaRuntime();
  restoredAgain.restore(snapshot);
  assert.deepEqual(restoredAgain.snapshot().state, snapshot.state);
});

test('tampered snapshots rejected without mutation, no unlabeled extension', () => {
  const runtime = gbaRuntime();
  runScript(runtime, SCRIPT.slice(0, 10));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();
  const cases = [
    [(s) => { s.header.romHash = '0'.repeat(64); }, /romHash/],
    [(s) => { s.state.privateExtension = { anything: true }; }, /unknown|private/],
    [(s) => { delete s.state.sound; }, /sound|missing/],
    [(s) => { s.state.ppu.line = 3; }, /line|canonical/],
    [(s) => { s.state.cpu.cpsr = 0x14; }, /cpsr|canonical|mode/],
    [(s) => { s.state.mem.ewram = `${s.state.mem.ewram.slice(0, -2)}!!`; },
      /base64|canonical/],
    [(s) => { s.state.cycleDebt = 999999999; }, /cycleDebt|range/],
  ];
  for (const [tamper, pattern] of cases) {
    const candidate = JSON.parse(JSON.stringify(snapshot));
    tamper(candidate);
    assert.throws(() => runtime.restore(candidate), pattern);
    assert.equal(runtime.stateHash(), before);
  }
});

test('replay: inputs + poke mutator + reset mutator + pickups bit-exact; wrong rom rejected', () => {
  const runtime = gbaRuntime();
  const recordedHashes = [];
  SCRIPT.forEach((mask, index) => {
    if (index === 12) {
      runtime.applyMutator({ type: 'poke-memory', address: 0x03000040, value: 0x7e });
    }
    if (index === 20) {
      runtime.applyMutator({ type: 'reset' });
    }
    runtime.step(gbaMaskToValues(mask));
    runtime.pickupPersistentStorage();
    recordedHashes.push(runtime.stateHash());
  });
  const session = runtime.exportSession();
  assert.ok(session.events.some(
    (event) => event.type === 'mutator' && event.action.type === 'poke-memory',
  ));
  assert.ok(session.events.some(
    (event) => event.type === 'mutator' && event.action.type === 'reset',
  ));
  assert.ok(session.events.some((event) => event.type === 'persistent-pickup'));

  const replay = Runtime.replay({
    rom: GBA_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recordedHashes);
  assert.equal(replay.finalStateHash, session.finalStateHash);

  const wrongRom = Uint8Array.from(GBA_FIXTURE_ROM_BYTES);
  wrongRom[100] ^= 0xff;
  assert.throws(
    () => Runtime.replay({ rom: wrongRom, header: session.header, events: session.events }),
    /rom hash does not match/,
  );
});

test('persistent handshake: shell-owned storage save, reopen, resume', () => {
  const runtime = gbaRuntime();
  runScript(runtime, SCRIPT.slice(0, 20), { pickup: true });
  const hashAtSave = runtime.stateHash();
  const handshake = runtime.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.battery, true);
  assert.equal(handshake.bytes[0], 1, 'sram boot counter');

  const beforeClose = new Map();
  saveSessionToStorage(storageFromMap(beforeClose), {
    romBytes: GBA_FIXTURE_ROM_BYTES,
    romName: 'fixture.gba',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
    coreId: 'corebump.gba',
    persistent: handshake,
  });
  assert.ok([...beforeClose.keys()].some((key) => key.startsWith('corebump.persistent.')));
  const persisted = JSON.stringify([...beforeClose.entries()]);

  const storage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = loadSessionFromStorage(storage);
  assert.equal(record.coreId, 'corebump.gba');
  assert.equal(record.persistentBytes[0], 1);

  const resumed = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: record.coreId,
  }));
  const inspected = resumed.inspectMedia(record.romBytes);
  const persistentBytes = loadPersistentBytes(
    storage, inspected.romHash, inspected.persistentBytesLength,
  );
  assert.equal(persistentBytes[0], 1);
  resumed.loadMedia(record.romBytes, { persistentBytes });
  resumed.restore(record.snapshot);
  resumed.importEventLog(record.session.events);
  assert.equal(resumed.stateHash(), hashAtSave);

  for (const mask of SCRIPT.slice(20)) {
    runtime.step(gbaMaskToValues(mask));
    runtime.pickupPersistentStorage();
    resumed.step(gbaMaskToValues(mask));
    resumed.pickupPersistentStorage();
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }

  savePersistentBytes(storage, inspected.romHash, handshake.bytes);
  const fresh = new Runtime(runtimeAssemblyForCore('corebump.gba'));
  const freshInspected = fresh.inspectMedia(GBA_FIXTURE_ROM_BYTES);
  fresh.loadMedia(GBA_FIXTURE_ROM_BYTES, {
    persistentBytes: loadPersistentBytes(
      storage, freshInspected.romHash, freshInspected.persistentBytesLength,
    ),
  });
  assert.equal(fresh.persistentStorageHandshake().bytes[0], 1);
  assert.equal(fresh.persistentStorageHandshake().dirty, false);
});

test('registry, assembly, and fixture picker carry gba as descriptor data', () => {
  assert.equal(DEFAULT_ASSEMBLY_PROFILE.version, 7);
  const coreIds = DEFAULT_ASSEMBLY_PROFILE.cores.map((core) => core.id);
  assert.deepEqual(coreIds, [
    'corebump.chip8', 'corebump.gameboy', 'corebump.gameboy-color',
    'corebump.nes', 'corebump.snes', 'corebump.gba',
  ]);
  const componentIds = DEFAULT_ASSEMBLY_PROFILE.components.map((component) => component.id);
  assert.ok(componentIds.includes('corebump.gba'));
  assert.ok(componentIds.includes('corebump.fixture.gba'));
  const assembly = runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: 'corebump.gba',
  });
  assert.equal(assembly.coreId, 'corebump.gba');
  assert.equal(BUNDLED_FIXTURES.length, 6);
  const byCore = Object.fromEntries(BUNDLED_FIXTURES.map((fixture) => [fixture.coreId, fixture]));
  assert.equal(byCore['corebump.gba'].name, 'fixture.gba');
  assert.deepEqual([...byCore['corebump.gba'].bytes], [...GBA_FIXTURE_ROM_BYTES]);
});

test('gba manifest: fields, backup capabilities, accuracy caps, permissions, provenance', () => {
  const generated = generateManifests(rootDir);
  assert.equal(generated.length, 6);
  const { manifest } = generated.find((entry) => entry.path === 'manifest.gba.json');
  const committed = JSON.parse(readFileSync(join(rootDir, 'manifest.gba.json'), 'utf8'));
  assert.deepEqual(committed, manifest);
  assert.equal(manifest.identity.id, 'corebump.gba');
  assert.equal(manifest.version, '0.1.0');
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  assert.equal(manifest.inputSubset.fields.length, 10);
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.equal(manifest.accuracy.areas.length, 23);
  const effective = Object.fromEntries(
    manifest.accuracy.areas.map((area) => [area.id, area.effectiveLabel ?? area.label]),
  );
  for (const area of ['memory-map', 'input', 'snapshot-state', 'determinism-replay']) {
    assert.equal(effective[area], 'test-verified', area);
  }
  assert.equal(effective['arm-semantics'], 'self-reported');
  assert.equal(manifest.provenance.regime, 'formal two-team clean-room');
  assert.equal(manifest.provenance.behavioralSpec.commit, 'bb7b9ce');
  assert.match(manifest.provenance.modelInvolvement, /Muse Spark/);
  assert.match(manifest.signature.mechanism, /content-hash/);
  const whole = JSON.stringify(manifest);
  for (const name of [
    'backup-sram', 'backup-flash64', 'backup-flash128', 'backup-eeprom',
    'bios rom bytes', 'link-serial-peer',
  ]) {
    assert.ok(whole.includes(name), `declared ${name}`);
  }
});

test('offline bundle includes all six cores, gba headless hash-equal, save/reopen/resume', () => {
  const html = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
  assert.ok(!/https?:\/\//.test(html), 'no external references');
  for (const marker of [
    'corebump.chip8',
    'corebump.gameboy',
    'corebump.nes',
    'corebump.snes',
    'corebump.gba',
    'class Chip8Core',
    'class GameboyCore',
    'class NesCore',
    'class SnesCore',
    'class GbaCore',
    'GBA_FIXTURE_ROM_BYTES',
    'bundled gba fixture',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }

  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(typeof sandbox.corebump.GbaCore, 'function');
  assert.equal(sandbox.corebump.CORE_REGISTRY.length, 6);
  assert.equal(sandbox.corebump.BUNDLED_FIXTURES.length, 6);
  assert.deepEqual(
    [...sandbox.corebump.GBA_FIXTURE_ROM_BYTES],
    [...GBA_FIXTURE_ROM_BYTES],
  );

  const bundleDescriptor = sandbox.corebump.CORE_REGISTRY
    .find((descriptor) => descriptor.id === 'corebump.gba');
  const bundleRuntime = new sandbox.corebump.Runtime({
    coreId: 'corebump.gba',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  bundleRuntime.loadMedia(sandbox.corebump.GBA_FIXTURE_ROM_BYTES);
  const sourceRuntime = gbaRuntime();
  for (const mask of SCRIPT.slice(0, 16)) {
    bundleRuntime.step(gbaMaskToValues(mask));
    sourceRuntime.step(gbaMaskToValues(mask));
    assert.equal(bundleRuntime.stateHash(), sourceRuntime.stateHash());
  }

  const map = new Map();
  const storage = storageFromMap(map);
  sandbox.corebump.saveSessionToStorage(storage, {
    romBytes: sandbox.corebump.GBA_FIXTURE_ROM_BYTES,
    romName: 'fixture.gba',
    snapshot: bundleRuntime.snapshot(),
    session: bundleRuntime.exportSession(),
    coreId: 'corebump.gba',
    persistent: bundleRuntime.persistentStorageHandshake(),
  });
  const persisted = JSON.stringify([...map.entries()]);
  const reopenedStorage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = sandbox.corebump.loadSessionFromStorage(reopenedStorage);
  assert.equal(record.coreId, 'corebump.gba');
  const resumed = new sandbox.corebump.Runtime({
    coreId: 'corebump.gba',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  resumed.loadMedia(record.romBytes, { persistentBytes: record.persistentBytes });
  resumed.restore(record.snapshot);
  assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
});
