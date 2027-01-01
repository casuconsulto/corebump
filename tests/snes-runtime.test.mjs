// snes platform tests: declared two-port input subset, determinism,
// snapshot/restore with tamper rejection, replay with mutator and
// reset events, shell-owned persistent storage, registry/assembly
// genericity, manifest, accuracy derivation, and the offline bundle
// running all four cores headless.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { SNES_FIXTURE_ROM_BYTES } from '../fixtures/snes-fixture-rom.js';
import { SNES_FIXTURE_INPUT_SCRIPT } from '../fixtures/snes-input-script.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import {
  SNES_CONTROLLER_FIELDS,
  SNES_FIELDS,
  SNES_INPUT_MANIFEST,
  SNES_PORT_MANIFESTS,
  decodeInputFrame,
  encodeInputFrame,
  snesMasksToFrameValues,
  translateBasePadToSnesValues,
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
const SCRIPT = SNES_FIXTURE_INPUT_SCRIPT.slice(0, 28);

function snesRuntime(options = {}) {
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.snes'));
  runtime.loadMedia(SNES_FIXTURE_ROM_BYTES, options);
  return runtime;
}

function runScript(runtime, script, { pickup = false } = {}) {
  const hashes = [];
  for (const masks of script) {
    runtime.step(snesMasksToFrameValues(masks));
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

test('input subset: two ports, twelve declared fields each, three packed bytes', () => {
  assert.deepEqual(SNES_INPUT_MANIFEST.fields, SNES_FIELDS);
  assert.equal(SNES_INPUT_MANIFEST.frameByteLength, 3);
  assert.equal(SNES_PORT_MANIFESTS.length, 2);
  for (const portManifest of SNES_PORT_MANIFESTS) {
    assert.deepEqual(portManifest.fields, SNES_CONTROLLER_FIELDS);
    assert.equal(portManifest.fields.length, 12);
  }
  const frame = encodeInputFrame(SNES_INPUT_MANIFEST, snesMasksToFrameValues([0x181, 0x002]));
  assert.equal(frame.length, 3);
  const decoded = decodeInputFrame(SNES_INPUT_MANIFEST, frame);
  assert.deepEqual(Object.keys(decoded), SNES_FIELDS);
  assert.throws(
    () => encodeInputFrame(SNES_INPUT_MANIFEST, { 'port1.button.a': 1, 'port1.face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(
    () => decodeInputFrame(SNES_INPUT_MANIFEST, new Uint8Array(2)),
    /must be 3 bytes/,
  );
  const runtime = snesRuntime();
  assert.throws(() => runtime.step({ 'port3.button.a': 1 }), /undeclared input field/);
  runtime.step(translateBasePadToSnesValues({
    'dpad.right': 1, 'face.1': 1, 'face.3': 1, 'face.5': 1,
    'stick.left.x': 1, 'bumper.left': 1, home: 1, start: 1,
  }, 1));
  const session = runtime.exportSession();
  assert.equal(session.events[0].frame.length, 6); // three bytes as hex
  assert.equal(session.header.inputManifestHash, SNES_INPUT_MANIFEST.hash);
  assert.equal(session.header.coreId, 'corebump.snes');
});

test('determinism: two independent runs hash-identical at every quantum', () => {
  const first = runScript(snesRuntime(), SCRIPT);
  const second = runScript(snesRuntime(), SCRIPT);
  assert.equal(first.length, SCRIPT.length);
  assert.deepEqual(first, second);
});

test('snapshot/restore round-trip; restore-continue equals never-stopped', () => {
  const splitAt = 16;
  const neverStopped = snesRuntime();
  const hashes = runScript(neverStopped, SCRIPT);

  const interrupted = snesRuntime();
  runScript(interrupted, SCRIPT.slice(0, splitAt));
  const snapshot = interrupted.snapshot();
  assert.equal(snapshot.header.quantumIndex, splitAt);
  assert.equal(snapshot.header.mapping, 'lorom');
  assert.equal(snapshot.header.sramSize, 8192);
  assert.equal(snapshot.header.battery, true);
  assert.equal(snapshot.header.completeness, 'complete');
  assert.equal(snapshot.header.privateExtension, null);
  assert.equal(snapshot.header.audioSampleRate, 32000);
  const continued = runScript(interrupted, SCRIPT.slice(splitAt));
  assert.deepEqual(continued, hashes.slice(splitAt));

  const restored = snesRuntime();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(restored.stateHash(), hashes[splitAt - 1]);
  const restoredHashes = runScript(restored, SCRIPT.slice(splitAt));
  assert.deepEqual(restoredHashes, hashes.slice(splitAt));

  const restoredAgain = snesRuntime();
  restoredAgain.restore(snapshot);
  assert.deepEqual(restoredAgain.snapshot().state, snapshot.state);
});

test('tampered snapshots rejected without mutation, no unlabeled extension', () => {
  const runtime = snesRuntime();
  runScript(runtime, SCRIPT.slice(0, 10));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();
  const cases = [
    [(s) => { s.header.romHash = '0'.repeat(64); }, /romHash/],
    [(s) => { s.state.privateExtension = { anything: true }; }, /unknown|private/],
    [(s) => { delete s.state.audio; }, /audio|missing/],
    [(s) => { s.state.framePhase = 999999999; }, /framePhase|range/],
    [(s) => { s.state.cpu.e = true; s.state.cpu.p &= ~0x30; }, /emulation|canonical/],
    [(s) => { s.state.wram = `${s.state.wram.slice(0, -2)}!!`; }, /base64|canonical/],
    [(s) => { s.state.ppu.frameLinesRendered = 0; }, /frame|canonical/],
    [(s) => { s.state.audio.voices[0].ended = true; s.state.audio.voices[0].envLevel = 100; },
      /ended|canonical|envelope/],
  ];
  for (const [tamper, pattern] of cases) {
    const candidate = JSON.parse(JSON.stringify(snapshot));
    tamper(candidate);
    assert.throws(() => runtime.restore(candidate), pattern);
    assert.equal(runtime.stateHash(), before);
  }
});

test('replay: inputs + poke mutator + reset mutator + pickups bit-exact; wrong rom rejected', () => {
  const runtime = snesRuntime();
  const recordedHashes = [];
  SCRIPT.forEach((masks, index) => {
    if (index === 12) {
      runtime.applyMutator({
        type: 'poke-memory', address: (0x7e << 16) | 0x0200, value: 0x7e,
      });
    }
    if (index === 20) {
      runtime.applyMutator({ type: 'reset' });
    }
    runtime.step(snesMasksToFrameValues(masks));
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
    rom: SNES_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recordedHashes);
  assert.equal(replay.finalStateHash, session.finalStateHash);

  // copier-header image replays against the stripped-image hash
  const withHeader = new Uint8Array(SNES_FIXTURE_ROM_BYTES.length + 512);
  withHeader.set(SNES_FIXTURE_ROM_BYTES, 512);
  const headerReplay = Runtime.replay({
    rom: withHeader, header: session.header, events: session.events,
  });
  assert.equal(headerReplay.finalStateHash, session.finalStateHash);

  const wrongRom = Uint8Array.from(SNES_FIXTURE_ROM_BYTES);
  wrongRom[100] ^= 0xff;
  assert.throws(
    () => Runtime.replay({ rom: wrongRom, header: session.header, events: session.events }),
    /rom hash does not match/,
  );
});

test('persistent handshake: shell-owned storage save, reopen, resume', () => {
  const runtime = snesRuntime();
  runScript(runtime, SCRIPT.slice(0, 20), { pickup: true });
  const hashAtSave = runtime.stateHash();
  const handshake = runtime.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.battery, true);
  assert.equal(handshake.bytes[0], 1, 'sram boot counter');

  const beforeClose = new Map();
  saveSessionToStorage(storageFromMap(beforeClose), {
    romBytes: SNES_FIXTURE_ROM_BYTES,
    romName: 'fixture.sfc',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
    coreId: 'corebump.snes',
    persistent: handshake,
  });
  assert.ok([...beforeClose.keys()].some((key) => key.startsWith('corebump.persistent.')));
  const persisted = JSON.stringify([...beforeClose.entries()]);

  const storage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = loadSessionFromStorage(storage);
  assert.equal(record.coreId, 'corebump.snes');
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

  for (const masks of SCRIPT.slice(20)) {
    runtime.step(snesMasksToFrameValues(masks));
    runtime.pickupPersistentStorage();
    resumed.step(snesMasksToFrameValues(masks));
    resumed.pickupPersistentStorage();
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }

  savePersistentBytes(storage, inspected.romHash, handshake.bytes);
  const fresh = new Runtime(runtimeAssemblyForCore('corebump.snes'));
  const freshInspected = fresh.inspectMedia(SNES_FIXTURE_ROM_BYTES);
  fresh.loadMedia(SNES_FIXTURE_ROM_BYTES, {
    persistentBytes: loadPersistentBytes(
      storage, freshInspected.romHash, freshInspected.persistentBytesLength,
    ),
  });
  assert.equal(fresh.persistentStorageHandshake().bytes[0], 1);
  assert.equal(fresh.persistentStorageHandshake().dirty, false);
});

test('registry, assembly, and fixture picker carry snes as descriptor data', () => {
  assert.equal(DEFAULT_ASSEMBLY_PROFILE.version, 7);
  const coreIds = DEFAULT_ASSEMBLY_PROFILE.cores.map((core) => core.id);
  assert.deepEqual(coreIds, [
    'corebump.chip8', 'corebump.gameboy', 'corebump.gameboy-color', 'corebump.nes', 'corebump.snes', 'corebump.gba',
  ]);
  const componentIds = DEFAULT_ASSEMBLY_PROFILE.components.map((component) => component.id);
  assert.ok(componentIds.includes('corebump.snes'));
  assert.ok(componentIds.includes('corebump.fixture.snes'));
  const assembly = runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: 'corebump.snes',
  });
  assert.equal(assembly.coreId, 'corebump.snes');
  assert.equal(BUNDLED_FIXTURES.length, 6);
  const byCore = Object.fromEntries(BUNDLED_FIXTURES.map((fixture) => [fixture.coreId, fixture]));
  assert.equal(byCore['corebump.snes'].name, 'fixture.sfc');
  assert.deepEqual([...byCore['corebump.snes'].bytes], [...SNES_FIXTURE_ROM_BYTES]);
});

test('snes manifest: fields, two ports, mappings, accuracy caps, permissions, provenance', () => {
  const generated = generateManifests(rootDir);
  assert.equal(generated.length, 6);
  const { manifest } = generated.find((entry) => entry.path === 'manifest.snes.json');
  const committed = JSON.parse(readFileSync(join(rootDir, 'manifest.snes.json'), 'utf8'));
  assert.deepEqual(committed, manifest);
  assert.equal(manifest.identity.id, 'corebump.snes');
  assert.equal(manifest.version, '0.1.0');
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  assert.equal(manifest.inputSubset.ports.length, 2);
  assert.equal(manifest.inputSubset.frame.fields.length, 24);
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.equal(manifest.accuracy.areas.length, 27);
  const effective = Object.fromEntries(
    manifest.accuracy.areas.map((area) => [area.id, area.effectiveLabel ?? area.label]),
  );
  for (const area of [
    'memory-map', 'spc-cpu-semantics', 'sram-persistence',
    'snapshot-state', 'determinism-replay',
  ]) {
    assert.equal(effective[area], 'test-verified', area);
  }
  assert.equal(effective['cpu-semantics'], 'self-reported');
  assert.equal(manifest.provenance.regime, 'formal two-team clean-room');
  assert.equal(manifest.provenance.behavioralSpec.commit, 'eb2d45d');
  assert.match(manifest.provenance.modelInvolvement, /Muse Spark/);
  assert.match(manifest.signature.mechanism, /content-hash/);
  const capabilities = JSON.stringify(manifest.capabilities);
  for (const name of ['mapping-lorom', 'mapping-hirom', 'mapping-exhirom']) {
    assert.ok(capabilities.includes(name), `capability ${name}`);
  }
  const whole = JSON.stringify(manifest);
  for (const name of ['super-fx', 'sa-1', 'cx4', 's-dd1', 'spc7110', 'obc1']) {
    assert.ok(whole.includes(name), `declared absent ${name}`);
  }
});

test('offline bundle includes all four cores, snes headless hash-equal, save/reopen/resume', () => {
  const html = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
  assert.ok(!/https?:\/\//.test(html), 'no external references');
  for (const marker of [
    'corebump.chip8',
    'corebump.gameboy',
    'corebump.nes',
    'corebump.snes',
    'class Chip8Core',
    'class GameboyCore',
    'class NesCore',
    'class SnesCore',
    'SNES_FIXTURE_ROM_BYTES',
    'bundled snes fixture',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }

  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(typeof sandbox.corebump.SnesCore, 'function');
  assert.equal(sandbox.corebump.CORE_REGISTRY.length, 6);
  assert.equal(sandbox.corebump.BUNDLED_FIXTURES.length, 6);
  assert.deepEqual(
    [...sandbox.corebump.SNES_FIXTURE_ROM_BYTES],
    [...SNES_FIXTURE_ROM_BYTES],
  );

  const bundleDescriptor = sandbox.corebump.CORE_REGISTRY
    .find((descriptor) => descriptor.id === 'corebump.snes');
  const bundleRuntime = new sandbox.corebump.Runtime({
    coreId: 'corebump.snes',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  bundleRuntime.loadMedia(sandbox.corebump.SNES_FIXTURE_ROM_BYTES);
  const sourceRuntime = snesRuntime();
  for (const masks of SCRIPT.slice(0, 16)) {
    bundleRuntime.step(snesMasksToFrameValues(masks));
    sourceRuntime.step(snesMasksToFrameValues(masks));
    assert.equal(bundleRuntime.stateHash(), sourceRuntime.stateHash());
  }

  const map = new Map();
  const storage = storageFromMap(map);
  sandbox.corebump.saveSessionToStorage(storage, {
    romBytes: sandbox.corebump.SNES_FIXTURE_ROM_BYTES,
    romName: 'fixture.sfc',
    snapshot: bundleRuntime.snapshot(),
    session: bundleRuntime.exportSession(),
    coreId: 'corebump.snes',
    persistent: bundleRuntime.persistentStorageHandshake(),
  });
  const persisted = JSON.stringify([...map.entries()]);
  const reopenedStorage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = sandbox.corebump.loadSessionFromStorage(reopenedStorage);
  assert.equal(record.coreId, 'corebump.snes');
  const resumed = new sandbox.corebump.Runtime({
    coreId: 'corebump.snes',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  resumed.loadMedia(record.romBytes, { persistentBytes: record.persistentBytes });
  resumed.restore(record.snapshot);
  assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
});
