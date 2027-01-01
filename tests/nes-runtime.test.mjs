// nes platform tests: declared two-port input subset, determinism,
// snapshot/restore with tamper rejection, replay with mutator and
// reset events, shell-owned persistent storage, registry/assembly
// genericity, manifest, accuracy derivation, and the offline bundle
// running all cores headless.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { GAMEBOY_FIXTURE_INPUT_SCRIPT } from '../fixtures/gameboy-input-script.js';
import { NES_FIXTURE_ROM_BYTES } from '../fixtures/nes-fixture-rom.js';
import { NES_FIXTURE_INPUT_SCRIPT } from '../fixtures/nes-input-script.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import {
  NES_CONTROLLER_FIELDS,
  NES_FIELDS,
  NES_INPUT_MANIFEST,
  NES_PORT_MANIFESTS,
  decodeInputFrame,
  encodeInputFrame,
  gameboyMaskToValues,
  nesMasksToFrameValues,
  translateBasePadToNesValues,
} from '../src/input.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';
import { decodeNesState, encodeNesCanonicalBytes } from '../src/nes-state-schema.js';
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

function nesRuntime(options = {}) {
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.nes'));
  runtime.loadMedia(NES_FIXTURE_ROM_BYTES, options);
  return runtime;
}

function runScript(runtime, script, { pickup = false } = {}) {
  const hashes = [];
  for (const masks of script) {
    runtime.step(nesMasksToFrameValues(masks));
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

test('input subset: two ports, eight declared fields each, two packed bytes', () => {
  assert.deepEqual(NES_INPUT_MANIFEST.fields, NES_FIELDS);
  assert.equal(NES_INPUT_MANIFEST.frameByteLength, 2);
  assert.equal(NES_PORT_MANIFESTS.length, 2);
  for (const portManifest of NES_PORT_MANIFESTS) {
    assert.deepEqual(portManifest.fields, NES_CONTROLLER_FIELDS);
    assert.equal(portManifest.frameByteLength, 1);
  }
  const frame = encodeInputFrame(NES_INPUT_MANIFEST, nesMasksToFrameValues([0x81, 0x02]));
  assert.equal(frame.length, 2);
  const decoded = decodeInputFrame(NES_INPUT_MANIFEST, frame);
  assert.deepEqual(Object.keys(decoded), NES_FIELDS);
  assert.throws(
    () => encodeInputFrame(NES_INPUT_MANIFEST, { 'port1.button.a': 1, 'port1.face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(
    () => decodeInputFrame(NES_INPUT_MANIFEST, new Uint8Array(1)),
    /must be 2 bytes/,
  );
  const runtime = nesRuntime();
  assert.throws(() => runtime.step({ 'port3.button.a': 1 }), /undeclared input field/);
  runtime.step(translateBasePadToNesValues({
    'dpad.right': 1, 'face.1': 1, 'face.3': 1, 'stick.left.x': 1,
    'bumper.left': 1, home: 1, start: 1,
  }, 1));
  const session = runtime.exportSession();
  assert.equal(session.events[0].frame.length, 4); // two bytes as hex
  assert.equal(session.header.inputManifestHash, NES_INPUT_MANIFEST.hash);
  assert.equal(session.header.coreId, 'corebump.nes');
});

test('determinism: two independent runs hash-identical at every quantum', () => {
  const first = runScript(nesRuntime(), NES_FIXTURE_INPUT_SCRIPT);
  const second = runScript(nesRuntime(), NES_FIXTURE_INPUT_SCRIPT);
  assert.equal(first.length, NES_FIXTURE_INPUT_SCRIPT.length);
  assert.deepEqual(first, second);
});

test('snapshot/restore round-trip; restore-continue equals never-stopped', () => {
  const splitAt = 18;
  const neverStopped = nesRuntime();
  const hashes = runScript(neverStopped, NES_FIXTURE_INPUT_SCRIPT);

  const interrupted = nesRuntime();
  runScript(interrupted, NES_FIXTURE_INPUT_SCRIPT.slice(0, splitAt));
  const snapshot = interrupted.snapshot();
  assert.equal(snapshot.header.quantumIndex, splitAt);
  assert.equal(snapshot.header.mapper, 0);
  assert.equal(snapshot.header.battery, true);
  assert.equal(snapshot.header.completeness, 'complete');
  assert.equal(snapshot.header.privateExtension, null);
  assert.equal(snapshot.header.audioSampleRate, 48000);
  const continued = runScript(interrupted, NES_FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(continued, hashes.slice(splitAt));

  const restored = nesRuntime();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(restored.stateHash(), hashes[splitAt - 1]);
  const restoredHashes = runScript(restored, NES_FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(restoredHashes, hashes.slice(splitAt));

  const restoredAgain = nesRuntime();
  restoredAgain.restore(snapshot);
  assert.deepEqual(restoredAgain.snapshot().state, snapshot.state);
  // canonical byte equality (header timestamp excluded by design).
  assert.deepEqual(
    [...encodeNesCanonicalBytes(
      decodeNesState(restoredAgain.snapshot().state, restoredAgain.core.cartridge),
      restoredAgain.core.cartridge,
    )],
    [...encodeNesCanonicalBytes(
      decodeNesState(snapshot.state, interrupted.core.cartridge),
      interrupted.core.cartridge,
    )],
  );
});

test('tampered snapshots rejected without mutation, no unlabeled extension', () => {
  const runtime = nesRuntime();
  runScript(runtime, NES_FIXTURE_INPUT_SCRIPT.slice(0, 10));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();
  const cases = [
    [(s) => { s.header.romHash = '0'.repeat(64); }, /romHash/],
    [(s) => { s.state.privateExtension = { anything: true }; }, /unknown|private/],
    [(s) => { s.state.cpu.p |= 0x10; }, /normalized|canonical/],
    [(s) => { s.state.mapper.bank = 1; }, /mapper|unknown/],
    [(s) => { delete s.state.mapper; }, /mapper|missing/],
    [(s) => { s.state.scanline = 999; }, /scanline|range/],
    [(s) => {
      const palette = Buffer.from(s.state.palette, 'base64');
      palette[0x10] ^= 0x01;
      s.state.palette = palette.toString('base64');
    }, /palette mirror/],
    [(s) => {
      const oam = Buffer.from(s.state.oam, 'base64');
      oam[2] |= 0x04;
      s.state.oam = oam.toString('base64');
    }, /oam attribute/],
    [(s) => { s.state.ram = `${s.state.ram.slice(0, -2)}!!`; }, /base64|canonical/],
  ];
  for (const [tamper, pattern] of cases) {
    const candidate = JSON.parse(JSON.stringify(snapshot));
    tamper(candidate);
    assert.throws(() => runtime.restore(candidate), pattern);
    assert.equal(runtime.stateHash(), before);
  }
});

test('replay: inputs + poke mutator + reset mutator + pickups bit-exact; wrong rom rejected', () => {
  const runtime = nesRuntime();
  const recordedHashes = [];
  NES_FIXTURE_INPUT_SCRIPT.forEach((masks, index) => {
    if (index === 12) {
      runtime.applyMutator({ type: 'poke-memory', address: 0x0200, value: 0x7e });
    }
    if (index === 20) {
      runtime.applyMutator({ type: 'reset' });
    }
    runtime.step(nesMasksToFrameValues(masks));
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
    rom: NES_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recordedHashes);
  assert.equal(replay.finalStateHash, session.finalStateHash);

  const wrongRom = Uint8Array.from(NES_FIXTURE_ROM_BYTES);
  wrongRom[100] ^= 0xff;
  assert.throws(
    () => Runtime.replay({ rom: wrongRom, header: session.header, events: session.events }),
    /rom hash does not match/,
  );
  const badManifest = JSON.parse(JSON.stringify(session.header));
  badManifest.inputManifestHash = '0'.repeat(64);
  assert.throws(
    () => Runtime.replay({
      rom: NES_FIXTURE_ROM_BYTES, header: badManifest, events: session.events,
    }),
    /input manifest hash/,
  );
});

test('persistent handshake: shell-owned storage save, reopen, resume', () => {
  const runtime = nesRuntime();
  runScript(runtime, NES_FIXTURE_INPUT_SCRIPT.slice(0, 25), { pickup: true });
  const hashAtSave = runtime.stateHash();
  const handshake = runtime.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.battery, true);
  assert.equal(handshake.bytes[5], 0xa5);

  const beforeClose = new Map();
  saveSessionToStorage(storageFromMap(beforeClose), {
    romBytes: NES_FIXTURE_ROM_BYTES,
    romName: 'fixture.nes',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
    coreId: 'corebump.nes',
    persistent: handshake,
  });
  assert.ok([...beforeClose.keys()].some((key) => key.startsWith('corebump.persistent.')));
  const persisted = JSON.stringify([...beforeClose.entries()]);

  const storage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = loadSessionFromStorage(storage);
  assert.equal(record.coreId, 'corebump.nes');
  assert.equal(record.persistentBytes[5], 0xa5);

  const resumed = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: record.coreId,
  }));
  const inspected = resumed.inspectMedia(record.romBytes);
  const persistentBytes = loadPersistentBytes(
    storage, inspected.romHash, inspected.persistentBytesLength,
  );
  assert.equal(persistentBytes[5], 0xa5);
  resumed.loadMedia(record.romBytes, { persistentBytes });
  resumed.restore(record.snapshot);
  resumed.importEventLog(record.session.events);
  assert.equal(resumed.stateHash(), hashAtSave);

  for (const masks of NES_FIXTURE_INPUT_SCRIPT.slice(25)) {
    runtime.step(nesMasksToFrameValues(masks));
    runtime.pickupPersistentStorage();
    resumed.step(nesMasksToFrameValues(masks));
    resumed.pickupPersistentStorage();
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }

  savePersistentBytes(storage, inspected.romHash, handshake.bytes);
  const fresh = new Runtime(runtimeAssemblyForCore('corebump.nes'));
  const freshInspected = fresh.inspectMedia(NES_FIXTURE_ROM_BYTES);
  fresh.loadMedia(NES_FIXTURE_ROM_BYTES, {
    persistentBytes: loadPersistentBytes(
      storage, freshInspected.romHash, freshInspected.persistentBytesLength,
    ),
  });
  assert.equal(fresh.persistentStorageHandshake().bytes[5], 0xa5);
  assert.equal(fresh.persistentStorageHandshake().dirty, false);
});

test('registry, assembly, and fixture picker carry nes as descriptor data', () => {
  assert.equal(DEFAULT_ASSEMBLY_PROFILE.version, 7);
  const coreIds = DEFAULT_ASSEMBLY_PROFILE.cores.map((core) => core.id);
  assert.deepEqual(coreIds, ['corebump.chip8', 'corebump.gameboy', 'corebump.gameboy-color', 'corebump.nes', 'corebump.snes', 'corebump.gba']);
  const componentIds = DEFAULT_ASSEMBLY_PROFILE.components.map((component) => component.id);
  assert.ok(componentIds.includes('corebump.nes'));
  assert.ok(componentIds.includes('corebump.fixture.nes'));
  const assembly = runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: 'corebump.nes',
  });
  assert.equal(assembly.coreId, 'corebump.nes');
  assert.equal(BUNDLED_FIXTURES.length, 6);
  const byCore = Object.fromEntries(BUNDLED_FIXTURES.map((fixture) => [fixture.coreId, fixture]));
  assert.equal(byCore['corebump.nes'].name, 'fixture.nes');
  assert.deepEqual([...byCore['corebump.nes'].bytes], [...NES_FIXTURE_ROM_BYTES]);
});

test('nes manifest: fields, two ports, mappers, accuracy caps, permissions, provenance', () => {
  const generated = generateManifests(rootDir);
  assert.equal(generated.length, 6);
  const { manifest } = generated.find((entry) => entry.path === 'manifest.nes.json');
  const committed = JSON.parse(readFileSync(join(rootDir, 'manifest.nes.json'), 'utf8'));
  assert.deepEqual(committed, manifest);
  assert.equal(manifest.identity.id, 'corebump.nes');
  assert.equal(manifest.version, '0.1.0');
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  assert.equal(manifest.inputSubset.ports.length, 2);
  assert.equal(manifest.inputSubset.frame.fields.length, 16);
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.equal(manifest.accuracy.areas.length, 21);
  const effective = Object.fromEntries(
    manifest.accuracy.areas.map((area) => [area.id, area.effectiveLabel ?? area.label]),
  );
  for (const area of [
    'apu-channels', 'mapper-0-nrom', 'cartridge-format', 'input',
    'snapshot-state', 'determinism-replay',
  ]) {
    assert.equal(effective[area], 'test-verified', area);
  }
  assert.equal(effective['cpu-semantics'], 'self-reported');
  assert.equal(manifest.provenance.regime, 'formal two-team clean-room');
  assert.equal(manifest.provenance.behavioralSpec.commit, 'b4e1c75');
  assert.match(manifest.provenance.modelInvolvement, /Muse Spark/);
  assert.match(manifest.signature.mechanism, /content-hash/);
  const mapperCapabilities = JSON.stringify(manifest.capabilities);
  for (const name of ['mapper-0-nrom', 'mapper-1-mmc1', 'mapper-2-uxrom', 'mapper-3-cnrom', 'mapper-4-mmc3', 'mapper-7-aorom']) {
    assert.ok(mapperCapabilities.includes(name), `capability ${name}`);
  }
});

test('offline bundle includes all four cores and fixtures, headless, no regression', () => {
  const html = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
  assert.ok(!/https?:\/\//.test(html), 'no external references');
  for (const marker of [
    'corebump.chip8',
    'corebump.gameboy',
    'corebump.nes',
    'class Chip8Core',
    'class GameboyCore',
    'class NesCore',
    'NES_FIXTURE_ROM_BYTES',
    'NES_MAPPER_FIXTURE_BYTES',
    'bundled nes fixture',
    'bundled game boy fixture',
    'bundled chip-8 fixture',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }

  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(typeof sandbox.corebump.NesCore, 'function');
  assert.equal(sandbox.corebump.CORE_REGISTRY.length, 6);
  assert.equal(sandbox.corebump.BUNDLED_FIXTURES.length, 6);
  assert.deepEqual(
    [...sandbox.corebump.NES_FIXTURE_ROM_BYTES],
    [...NES_FIXTURE_ROM_BYTES],
  );
  assert.deepEqual([...sandbox.corebump.FIXTURE_ROM_BYTES], [...FIXTURE_ROM_BYTES]);
  assert.deepEqual(
    [...sandbox.corebump.GAMEBOY_FIXTURE_ROM_BYTES],
    [...GAMEBOY_FIXTURE_ROM_BYTES],
  );

  const bundleDescriptor = sandbox.corebump.CORE_REGISTRY
    .find((descriptor) => descriptor.id === 'corebump.nes');
  const bundleRuntime = new sandbox.corebump.Runtime({
    coreId: 'corebump.nes',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  bundleRuntime.loadMedia(sandbox.corebump.NES_FIXTURE_ROM_BYTES);
  const sourceRuntime = nesRuntime();
  for (const masks of NES_FIXTURE_INPUT_SCRIPT.slice(0, 20)) {
    bundleRuntime.step(nesMasksToFrameValues(masks));
    sourceRuntime.step(nesMasksToFrameValues(masks));
    assert.equal(bundleRuntime.stateHash(), sourceRuntime.stateHash());
  }

  const map = new Map();
  const storage = storageFromMap(map);
  sandbox.corebump.saveSessionToStorage(storage, {
    romBytes: sandbox.corebump.NES_FIXTURE_ROM_BYTES,
    romName: 'fixture.nes',
    snapshot: bundleRuntime.snapshot(),
    session: bundleRuntime.exportSession(),
    coreId: 'corebump.nes',
    persistent: bundleRuntime.persistentStorageHandshake(),
  });
  const persisted = JSON.stringify([...map.entries()]);
  const reopenedStorage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = sandbox.corebump.loadSessionFromStorage(reopenedStorage);
  assert.equal(record.coreId, 'corebump.nes');
  const resumed = new sandbox.corebump.Runtime({
    coreId: 'corebump.nes',
    coreVersion: bundleDescriptor.version,
    config: {},
    inputManifest: bundleDescriptor.inputManifest,
  });
  resumed.loadMedia(record.romBytes, { persistentBytes: record.persistentBytes });
  resumed.restore(record.snapshot);
  assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  for (const masks of NES_FIXTURE_INPUT_SCRIPT.slice(20)) {
    bundleRuntime.step(nesMasksToFrameValues(masks));
    resumed.step(nesMasksToFrameValues(masks));
    assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  }

  // chip8 + gameboy bundle acceptance does not regress.
  const gbDescriptor = sandbox.corebump.CORE_REGISTRY
    .find((descriptor) => descriptor.id === 'corebump.gameboy');
  const bundleGb = new sandbox.corebump.Runtime({
    coreId: 'corebump.gameboy',
    coreVersion: gbDescriptor.version,
    config: {},
    inputManifest: gbDescriptor.inputManifest,
  });
  bundleGb.loadMedia(sandbox.corebump.GAMEBOY_FIXTURE_ROM_BYTES);
  const sourceGb = new Runtime(runtimeAssemblyForCore('corebump.gameboy'));
  sourceGb.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  for (const mask of GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(0, 10)) {
    bundleGb.step(gameboyMaskToValues(mask));
    sourceGb.step(gameboyMaskToValues(mask));
    assert.equal(bundleGb.stateHash(), sourceGb.stateHash());
  }
});
