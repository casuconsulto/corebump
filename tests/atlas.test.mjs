import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import {
  FIXTURE_ATLAS_PACK,
  readAtlasEntryFromSnapshot,
  readAtlasEntryLive,
  resolveStateSchemaPath,
} from '../src/atlas.js';
import { sha256Hex } from '../src/hash.js';
import { keypadMaskToValues } from '../src/input.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';

test('atlas pack: dual-pointer entry keyed by rom hash', () => {
  assert.equal(FIXTURE_ATLAS_PACK.romHash, sha256Hex(FIXTURE_ROM_BYTES));
  assert.ok(FIXTURE_ATLAS_PACK.entries.length >= 1);
  for (const entry of FIXTURE_ATLAS_PACK.entries) {
    assert.equal(typeof entry.machineAddress, 'number');
    assert.equal(typeof entry.stateSchemaPath, 'string');
    assert.ok(entry.verification.observe);
    assert.ok(entry.verification.poke);
  }
});

test('atlas verification replay: value transitions as claimed, pointers agree', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  const [xEntry, counterEntry] = FIXTURE_ATLAS_PACK.entries;
  const xTransitions = [];
  let lastX = null;
  for (const mask of FIXTURE_INPUT_SCRIPT) {
    runtime.step(keypadMaskToValues(mask));
    const live = readAtlasEntryLive(runtime, xEntry);
    if (live.stateSchemaValue !== lastX) {
      xTransitions.push(live.stateSchemaValue);
      lastX = live.stateSchemaValue;
    }
  }
  // x starts at 10 and moves by 2 per 4/6 press, ending at 20
  assert.equal(xTransitions[0], 10);
  assert.equal(xTransitions[xTransitions.length - 1], 20);
  for (let index = 1; index < xTransitions.length; index += 1) {
    assert.equal(Math.abs(xTransitions[index] - xTransitions[index - 1]), 2);
  }
  const finalX = readAtlasEntryLive(runtime, xEntry);
  assert.equal(finalX.machineValue, finalX.stateSchemaValue);
  const finalCounter = readAtlasEntryLive(runtime, counterEntry);
  assert.equal(finalCounter.stateSchemaValue, 10);
  assert.equal(finalCounter.machineValue, 10);

  // the same entry reads identically from a snapshot, offline
  const snapshot = runtime.snapshot();
  assert.deepEqual(readAtlasEntryFromSnapshot(snapshot, xEntry), finalX);
  assert.deepEqual(readAtlasEntryFromSnapshot(snapshot, counterEntry), finalCounter);
});

test('atlas poke: writing the schema path moves the sprite on redraw', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  const [xEntry] = FIXTURE_ATLAS_PACK.entries;
  // run until the fixture is waiting for its first key, then poke x
  for (const mask of FIXTURE_INPUT_SCRIPT.slice(0, 5)) {
    runtime.step(keypadMaskToValues(mask));
  }
  runtime.applyMutator({ type: 'poke-register', index: 0, value: 40 });
  assert.equal(readAtlasEntryLive(runtime, xEntry).stateSchemaValue, 40);
  // press key 5 (counts, does not move x) and let the redraw happen
  for (const mask of [1 << 5, 1 << 5, 1 << 5, 0, 0, 0, 0, 0, 0, 0, 0]) {
    runtime.step(keypadMaskToValues(mask));
  }
  const after = readAtlasEntryLive(runtime, xEntry);
  assert.equal(after.stateSchemaValue, 40);
  assert.equal(after.machineValue, 40);
  // the poke is in the event log, so replay reproduces it
  const session = runtime.exportSession();
  const replay = Runtime.replay({ rom: FIXTURE_ROM_BYTES, header: session.header, events: session.events });
  assert.equal(replay.finalStateHash, session.finalStateHash);
});

test('state-schema path resolution covers registers, memory, and timers', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  runtime.step(keypadMaskToValues(0));
  const state = runtime.getState();
  assert.equal(resolveStateSchemaPath(state, 'registers[0]'), 10);
  assert.equal(resolveStateSchemaPath(state, 'memory[0x050]'), 0xf0);
  assert.equal(typeof resolveStateSchemaPath(state, 'delayTimer'), 'number');
  assert.throws(() => resolveStateSchemaPath(state, 'nope.field'), /not present/);
});
