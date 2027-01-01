// game boy platform tests: declared input subset, determinism,
// snapshot/restore, replay with mutators and persistent pickups,
// shell-owned persistent storage save/resume, and the offline bundle
// running the cores headless.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { GAMEBOY_FIXTURE_INPUT_SCRIPT } from '../fixtures/gameboy-input-script.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import {
  BASE_PAD_FIELDS,
  GAMEBOY_FIELDS,
  GAMEBOY_INPUT_MANIFEST,
  decodeInputFrame,
  encodeInputFrame,
  gameboyMaskToValues,
  translateBasePadToGameboyValues,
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

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function gameboyRuntime(options = {}) {
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.gameboy'));
  runtime.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES, options);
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

test('input subset is exactly dpad/a/b/start/select in one byte', () => {
  assert.deepEqual(GAMEBOY_INPUT_MANIFEST.fields, GAMEBOY_FIELDS);
  assert.equal(GAMEBOY_INPUT_MANIFEST.frameByteLength, 1);
  for (const field of ['dpad.up', 'dpad.down', 'dpad.left', 'dpad.right', 'start', 'select']) {
    assert.ok(BASE_PAD_FIELDS.includes(field), `${field} is a base pad field`);
  }
  const frame = encodeInputFrame(
    GAMEBOY_INPUT_MANIFEST,
    gameboyMaskToValues(0x08 | 0x10 | 0x40),
  );
  assert.deepEqual([...frame], [0x58]);
  const decoded = decodeInputFrame(GAMEBOY_INPUT_MANIFEST, frame);
  assert.deepEqual(Object.keys(decoded), GAMEBOY_FIELDS);
  assert.throws(
    () => encodeInputFrame(GAMEBOY_INPUT_MANIFEST, { 'button.a': 1, 'face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(
    () => decodeInputFrame(GAMEBOY_INPUT_MANIFEST, new Uint8Array(2)),
    /must be 1 bytes/,
  );
  // base pad translation: face.1/face.2 serve a/b, the other six
  // face buttons and sticks/bumpers/triggers/home are unserved.
  const values = translateBasePadToGameboyValues({
    'dpad.right': 1, 'face.1': 1, 'face.3': 1, 'stick.left.x': 1,
    'bumper.left': 1, home: 1, start: 1,
  });
  assert.deepEqual(values, {
    'dpad.up': 0, 'dpad.down': 0, 'dpad.left': 0, 'dpad.right': 1,
    'button.a': 1, 'button.b': 0, start: 1, select: 0,
  });
  const runtime = gameboyRuntime();
  runtime.step(values);
  const session = runtime.exportSession();
  assert.equal(session.events[0].frame.length, 2); // one byte as hex
  assert.equal(session.header.inputManifestHash, GAMEBOY_INPUT_MANIFEST.hash);
  assert.equal(session.header.coreId, 'corebump.gameboy');
});

test('determinism: two independent runs hash-identical at every quantum', () => {
  const first = runScript(gameboyRuntime(), GAMEBOY_FIXTURE_INPUT_SCRIPT);
  const second = runScript(gameboyRuntime(), GAMEBOY_FIXTURE_INPUT_SCRIPT);
  assert.equal(first.length, GAMEBOY_FIXTURE_INPUT_SCRIPT.length);
  assert.deepEqual(first, second);
});

test('snapshot/restore round-trip; restore-continue equals never-stopped', () => {
  const splitAt = 18;
  const neverStopped = gameboyRuntime();
  const hashes = runScript(neverStopped, GAMEBOY_FIXTURE_INPUT_SCRIPT);

  const interrupted = gameboyRuntime();
  runScript(interrupted, GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(0, splitAt));
  const snapshot = interrupted.snapshot();
  assert.equal(snapshot.header.quantumIndex, splitAt);
  assert.equal(snapshot.header.cartridgeType, 0x03);
  assert.equal(snapshot.header.cartridgeRamSize, 32768);
  assert.equal(snapshot.header.battery, true);
  assert.equal(snapshot.header.completeness, 'complete');
  assert.equal(snapshot.header.privateExtension, null);
  assert.equal(snapshot.header.audioSampleRate, 48000);
  const continued = runScript(interrupted, GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(continued, hashes.slice(splitAt));

  const restored = gameboyRuntime();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(restored.stateHash(), hashes[splitAt - 1]);
  const restoredHashes = runScript(restored, GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(restoredHashes, hashes.slice(splitAt));

  const restoredAgain = gameboyRuntime();
  restoredAgain.restore(snapshot);
  assert.deepEqual(restoredAgain.snapshot().state, snapshot.state);
});

test('restore rejection does not mutate the machine', () => {
  const runtime = gameboyRuntime();
  runScript(runtime, GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(0, 10));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();

  const tamperedHash = JSON.parse(JSON.stringify(snapshot));
  tamperedHash.header.romHash = '0'.repeat(64);
  assert.throws(() => runtime.restore(tamperedHash), /romHash/);

  const tamperedMode = JSON.parse(JSON.stringify(snapshot));
  tamperedMode.state.mode = 3;
  assert.throws(() => runtime.restore(tamperedMode), /mode disagrees/);

  const tamperedBank = JSON.parse(JSON.stringify(snapshot));
  tamperedBank.state.mbc.lowBankBits = 0;
  assert.throws(() => runtime.restore(tamperedBank), /mbc\.lowBankBits/);

  const tamperedDac = JSON.parse(JSON.stringify(snapshot));
  tamperedDac.state.audio.channels[0].dacOn = !tamperedDac.state.audio.channels[0].dacOn;
  assert.throws(() => runtime.restore(tamperedDac), /dacOn disagrees/);

  const tamperedPhase = JSON.parse(JSON.stringify(snapshot));
  tamperedPhase.state.executionPhase = 'mid-quantum';
  assert.throws(() => runtime.restore(tamperedPhase), /quantum boundary/);

  assert.equal(runtime.stateHash(), before);
});

test('replay: rom + initial persistent bytes + inputs + mutator + pickups bit-exact', () => {
  const initialPersistent = new Uint8Array(32768);
  initialPersistent[0] = 0xa5;
  initialPersistent[100] = 0x3c;
  const runtime = gameboyRuntime({ persistentBytes: initialPersistent });
  const recordedHashes = [];
  GAMEBOY_FIXTURE_INPUT_SCRIPT.forEach((mask, index) => {
    if (index === 12) {
      runtime.applyMutator({ type: 'poke-memory', address: 0xc100, value: 0x7e });
    }
    runtime.step(gameboyMaskToValues(mask));
    runtime.pickupPersistentStorage();
    recordedHashes.push(runtime.stateHash());
  });
  const session = runtime.exportSession();
  assert.ok(session.events.some((event) => event.type === 'mutator'));
  assert.ok(session.events.some((event) => event.type === 'persistent-pickup'));
  assert.ok(session.header.initialPersistentBytes);

  const replay = Runtime.replay({
    rom: GAMEBOY_FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recordedHashes);
  assert.equal(replay.finalStateHash, session.finalStateHash);
  assert.equal(
    replay.runtime.persistentStorageHandshake().bytes[100],
    runtime.persistentStorageHandshake().bytes[100],
  );
});

test('persistent handshake: shell-owned storage save, reopen, resume', () => {
  const runtime = gameboyRuntime();
  runScript(runtime, GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(0, 25), { pickup: true });
  const hashAtSave = runtime.stateHash();
  const handshake = runtime.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.bytes[0], 0x5a);

  const beforeClose = new Map();
  saveSessionToStorage(storageFromMap(beforeClose), {
    romBytes: GAMEBOY_FIXTURE_ROM_BYTES,
    romName: 'fixture.gb',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
    coreId: 'corebump.gameboy',
    persistent: handshake,
  });
  const persisted = JSON.stringify([...beforeClose.entries()]);
  for (const [, value] of JSON.parse(persisted)) {
    assert.equal(typeof value, 'string');
  }

  const afterReopen = new Map(JSON.parse(persisted));
  const storage = storageFromMap(afterReopen);
  const record = loadSessionFromStorage(storage);
  assert.equal(record.coreId, 'corebump.gameboy');
  assert.equal(record.persistentBytes[0], 0x5a);

  const resumed = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, {
    coreId: record.coreId,
  }));
  const inspected = resumed.inspectMedia(record.romBytes);
  const persistentBytes = loadPersistentBytes(
    storage, inspected.romHash, inspected.persistentBytesLength,
  );
  assert.equal(persistentBytes[0], 0x5a);
  resumed.loadMedia(record.romBytes, { persistentBytes });
  resumed.restore(record.snapshot);
  resumed.importEventLog(record.session.events);
  assert.equal(resumed.stateHash(), hashAtSave);

  for (const mask of GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(25)) {
    runtime.step(gameboyMaskToValues(mask));
    runtime.pickupPersistentStorage();
    resumed.step(gameboyMaskToValues(mask));
    resumed.pickupPersistentStorage();
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }

  // a fresh load of the same cartridge picks up shell-stored ram
  // through the handshake alone, without any snapshot.
  savePersistentBytes(storage, inspected.romHash, handshake.bytes);
  const fresh = new Runtime(runtimeAssemblyForCore('corebump.gameboy'));
  const freshInspected = fresh.inspectMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  fresh.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES, {
    persistentBytes: loadPersistentBytes(
      storage, freshInspected.romHash, freshInspected.persistentBytesLength,
    ),
  });
  assert.equal(fresh.persistentStorageHandshake().bytes[0], 0x5a);
  assert.equal(fresh.persistentStorageHandshake().dirty, false);
});

test('offline bundle includes the cores and fixtures, headless', () => {
  const html = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
  for (const marker of [
    'corebump.chip8',
    'corebump.gameboy',
    'class Chip8Core',
    'class GameboyCore',
    'GAMEBOY_FIXTURE_ROM_BYTES',
    'rom in, or load a bundled fixture, homebrew game, or test rom',
    'bundled game boy fixture',
    'bundled chip-8 fixture',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }

  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(typeof sandbox.corebump.GameboyCore, 'function');
  assert.equal(sandbox.corebump.CORE_REGISTRY.length, 4);
  assert.equal(sandbox.corebump.BUNDLED_FIXTURES.length, 4);
  assert.deepEqual(
    [...sandbox.corebump.GAMEBOY_FIXTURE_ROM_BYTES],
    [...GAMEBOY_FIXTURE_ROM_BYTES],
  );
  assert.deepEqual([...sandbox.corebump.FIXTURE_ROM_BYTES], [...FIXTURE_ROM_BYTES]);

  // bundle game boy core hashes identically to the source runtime,
  // and a bundle save/reopen/resume cycle resumes bit-exact.
  const bundleRuntime = new sandbox.corebump.Runtime(
    sandbox.corebump.DEFAULT_ASSEMBLY_PROFILE
      ? {
        coreId: 'corebump.gameboy',
        coreVersion: '0.2.0',
        config: {},
        inputManifest: sandbox.corebump.CORE_REGISTRY[1].inputManifest,
      }
      : null,
  );
  bundleRuntime.loadMedia(sandbox.corebump.GAMEBOY_FIXTURE_ROM_BYTES);
  const sourceRuntime = gameboyRuntime();
  for (const mask of GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(0, 20)) {
    bundleRuntime.step(gameboyMaskToValues(mask));
    sourceRuntime.step(gameboyMaskToValues(mask));
    assert.equal(bundleRuntime.stateHash(), sourceRuntime.stateHash());
  }

  const map = new Map();
  const storage = storageFromMap(map);
  sandbox.corebump.saveSessionToStorage(storage, {
    romBytes: sandbox.corebump.GAMEBOY_FIXTURE_ROM_BYTES,
    romName: 'fixture.gb',
    snapshot: bundleRuntime.snapshot(),
    session: bundleRuntime.exportSession(),
    coreId: 'corebump.gameboy',
    persistent: bundleRuntime.persistentStorageHandshake(),
  });
  const persisted = JSON.stringify([...map.entries()]);
  const reopenedStorage = storageFromMap(new Map(JSON.parse(persisted)));
  const record = sandbox.corebump.loadSessionFromStorage(reopenedStorage);
  assert.equal(record.coreId, 'corebump.gameboy');
  const resumed = new sandbox.corebump.Runtime({
    coreId: 'corebump.gameboy',
    coreVersion: '0.2.0',
    config: {},
    inputManifest: sandbox.corebump.CORE_REGISTRY[1].inputManifest,
  });
  resumed.loadMedia(record.romBytes, { persistentBytes: record.persistentBytes });
  resumed.restore(record.snapshot);
  assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  for (const mask of GAMEBOY_FIXTURE_INPUT_SCRIPT.slice(20)) {
    bundleRuntime.step(gameboyMaskToValues(mask));
    resumed.step(gameboyMaskToValues(mask));
    assert.equal(resumed.stateHash(), bundleRuntime.stateHash());
  }
});

test('bundled fixture picker offers the hand-authored fixtures', () => {
  assert.equal(BUNDLED_FIXTURES.length, 4);
  const byCore = Object.fromEntries(BUNDLED_FIXTURES.map((fixture) => [fixture.coreId, fixture]));
  assert.equal(byCore['corebump.chip8'].name, 'fixture.ch8');
  assert.equal(byCore['corebump.gameboy'].name, 'fixture.gb');
  assert.equal(byCore['corebump.nes'].name, 'fixture.nes');
  for (const fixture of BUNDLED_FIXTURES) {
    assert.ok(fixture.id && fixture.label && fixture.bytes.length > 0);
  }
});
