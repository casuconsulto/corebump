import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT, FIXTURE_KEYS_PRESSED } from '../fixtures/input-script.js';
import { Chip8Core } from '../src/chip8-core.js';
import {
  BASE_PAD_FIELDS,
  CHIP8_INPUT_MANIFEST,
  KEYPAD_FIELDS,
  decodeInputFrame,
  encodeInputFrame,
  keypadMaskToValues,
} from '../src/input.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import { buildFixture } from '../tools/make-fixture.mjs';
import { memoryByte, pixelAt, registers, stepMask } from './helpers.mjs';

function runtimeWithFixture() {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  return runtime;
}

function runScript(runtime, masks) {
  const hashes = [];
  for (const mask of masks) {
    runtime.step(keypadMaskToValues(mask));
    hashes.push(runtime.stateHash());
  }
  return hashes;
}

test('fixture: generator output matches the committed fixture exactly', () => {
  const fixture = buildFixture();
  assert.deepEqual([...fixture.romBytes], [...FIXTURE_ROM_BYTES]);
  assert.deepEqual(fixture.inputScript, FIXTURE_INPUT_SCRIPT);
  assert.deepEqual(fixture.keysPressed, FIXTURE_KEYS_PRESSED);
  assert.deepEqual(fixture.addresses, FIXTURE_ADDRESSES);
  assert.ok(FIXTURE_ROM_BYTES.length >= 1 && FIXTURE_ROM_BYTES.length <= 3584);
});

test('fixture rom draws, responds to keys, uses timers and rng, never faults', () => {
  const core = new Chip8Core();
  core.loadMedia(FIXTURE_ROM_BYTES);
  let sawTone = false;
  let sawPixels = false;
  for (const mask of FIXTURE_INPUT_SCRIPT) {
    const frame = stepMask(core, mask);
    if (frame.audio.toneActive) sawTone = true;
    if (frame.video.pixels.some((pixel) => pixel === 1)) sawPixels = true;
    assert.equal(frame.fault, null);
  }
  assert.equal(sawTone, true);
  assert.equal(sawPixels, true);
  // ten press-and-release cycles: counter 10, x 10->20, y back to 10
  assert.equal(registers(core)[2], 10);
  assert.equal(registers(core)[0], 20);
  assert.equal(registers(core)[1], 10);
  assert.equal(memoryByte(core, FIXTURE_ADDRESSES.xStorage), 20);
  assert.equal(memoryByte(core, FIXTURE_ADDRESSES.counterStorage), 10);
  // sprite drawn at final position (20, 10): top row 0x3c starts at x+2
  assert.equal(pixelAt(core, 22, 10), 1);
  // rng advanced from the seed
  assert.notEqual(core.getState().rngState, 0x9e3779b9);
});

test('determinism: two independent runs hash-identical at every quantum', () => {
  const first = runScript(runtimeWithFixture(), FIXTURE_INPUT_SCRIPT);
  const second = runScript(runtimeWithFixture(), FIXTURE_INPUT_SCRIPT);
  assert.equal(first.length, FIXTURE_INPUT_SCRIPT.length);
  assert.deepEqual(first, second);
});

test('snapshot/restore round-trip; restore-continue equals never-stopped', () => {
  const splitAt = 55;
  const neverStopped = runtimeWithFixture();
  const hashes = runScript(neverStopped, FIXTURE_INPUT_SCRIPT);

  const interrupted = runtimeWithFixture();
  runScript(interrupted, FIXTURE_INPUT_SCRIPT.slice(0, splitAt));
  const snapshot = interrupted.snapshot();
  assert.equal(snapshot.header.quantumIndex, splitAt);
  const continuedHashes = runScript(interrupted, FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(continuedHashes, hashes.slice(splitAt));

  // restore into a fresh runtime that only loaded the rom
  const restored = runtimeWithFixture();
  restored.restore(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(restored.stateHash(), hashes[splitAt - 1]);
  const restoredHashes = runScript(restored, FIXTURE_INPUT_SCRIPT.slice(splitAt));
  assert.deepEqual(restoredHashes, hashes.slice(splitAt));

  // snapshot of the restored machine equals the original snapshot state
  const restoredAgain = runtimeWithFixture();
  restoredAgain.restore(snapshot);
  assert.deepEqual(restoredAgain.snapshot().state, snapshot.state);
});

test('restore rejection does not mutate the machine', () => {
  const runtime = runtimeWithFixture();
  runScript(runtime, FIXTURE_INPUT_SCRIPT.slice(0, 20));
  const snapshot = runtime.snapshot();
  const before = runtime.stateHash();

  const tamperedHash = JSON.parse(JSON.stringify(snapshot));
  tamperedHash.header.romHash = '0'.repeat(64);
  assert.throws(() => runtime.restore(tamperedHash), /romHash/);

  const tamperedQuirk = JSON.parse(JSON.stringify(snapshot));
  tamperedQuirk.header.quirks.sprite_edges = 'clip';
  assert.throws(() => runtime.restore(tamperedQuirk), /quirks\.sprite_edges/);

  const tamperedRange = JSON.parse(JSON.stringify(snapshot));
  tamperedRange.state.registers[0] = 999;
  assert.throws(() => runtime.restore(tamperedRange), /registers\[0\]/);

  const tamperedPhase = JSON.parse(JSON.stringify(snapshot));
  tamperedPhase.state.executionPhase = 'mid-quantum';
  assert.throws(() => runtime.restore(tamperedPhase), /quantum boundary/);

  const tamperedCanonical = JSON.parse(JSON.stringify(snapshot));
  tamperedCanonical.state.stack[15] = 0x200;
  assert.throws(() => runtime.restore(tamperedCanonical), /not canonical/);

  assert.equal(runtime.stateHash(), before);
});

test('replay: recorded session replays bit-exact from rom + input stream alone', () => {
  const runtime = runtimeWithFixture();
  const recordedHashes = [];
  FIXTURE_INPUT_SCRIPT.forEach((mask, index) => {
    if (index === 40) runtime.applyMutator({ type: 'poke-register', index: 3, value: 0x5a });
    runtime.step(keypadMaskToValues(mask));
    recordedHashes.push(runtime.stateHash());
  });
  const session = runtime.exportSession();
  assert.equal(session.header.romHash.length, 64);
  // input runs coalesce: far fewer events than quanta, repeats sum
  // to the full script length.
  assert.ok(session.events.length < FIXTURE_INPUT_SCRIPT.length);
  assert.equal(
    session.events.filter((e) => e.type === 'input')
      .reduce((sum, e) => sum + (e.repeat ?? 1), 0),
    FIXTURE_INPUT_SCRIPT.length,
  );

  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES,
    header: session.header,
    events: session.events,
  });
  assert.deepEqual(replay.hashes, recordedHashes);
  assert.equal(replay.finalStateHash, session.finalStateHash);

  // wrong rom is rejected before any replay
  assert.throws(
    () => Runtime.replay({ rom: Uint8Array.from([0x00, 0xe0]), header: session.header, events: session.events }),
    /rom hash/,
  );
});

test('input frames carry no unused fields, canonical order only', () => {
  assert.deepEqual(CHIP8_INPUT_MANIFEST.fields, KEYPAD_FIELDS);
  for (const field of CHIP8_INPUT_MANIFEST.fields) {
    assert.ok(!BASE_PAD_FIELDS.includes(field), `frame field ${field} is not a base pad field`);
  }
  const frame = encodeInputFrame(CHIP8_INPUT_MANIFEST, keypadMaskToValues((1 << 0) | (1 << 15)));
  assert.equal(frame.length, 2);
  assert.deepEqual([...frame], [0x01, 0x80]);
  const decoded = decodeInputFrame(CHIP8_INPUT_MANIFEST, frame);
  assert.deepEqual(Object.keys(decoded), KEYPAD_FIELDS);
  assert.equal(decoded['key.0'], 1);
  assert.equal(decoded['key.f'], 1);
  assert.equal(decoded['key.1'], 0);
  // undeclared fields are refused at encode time, never carried
  assert.throws(
    () => encodeInputFrame(CHIP8_INPUT_MANIFEST, { 'key.0': 1, 'dpad.up': 1 }),
    /undeclared input field/,
  );
  assert.throws(() => decodeInputFrame(CHIP8_INPUT_MANIFEST, new Uint8Array(3)), /must be 2 bytes/);
  // the event log records exactly the 2-byte declared frame
  const runtime = runtimeWithFixture();
  runtime.step(keypadMaskToValues(1 << 6));
  const session = runtime.exportSession();
  assert.equal(session.events[0].frame.length, 4); // 2 bytes as hex
  assert.equal(session.header.inputManifestHash, CHIP8_INPUT_MANIFEST.hash);
  assert.deepEqual(session.header.inputManifest.fields, KEYPAD_FIELDS);
});

test('runtime refuses assemblies it cannot honor', () => {
  assert.throws(() => new Runtime({ coreId: 'nope', coreVersion: '0.1.0' }), /unknown core/);
  assert.throws(
    () => new Runtime({ coreId: 'corebump.chip8', coreVersion: '9.9.9' }),
    /pins core version/,
  );
  const runtime = new Runtime(defaultRuntimeAssembly());
  assert.throws(() => runtime.step({}), /load media/);
});
