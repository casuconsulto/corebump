// slice 0.5 blocker 1, automated portion: save -> close -> reopen ->
// resume, simulated at the storage boundary. the vm has no headless
// browser, so this proves the exact bytes a browser would persist in
// localstorage survive a full serialize/rehydrate cycle and resume
// bit-exact. it does not prove a real browser's localstorage, drag
// events, or rendering; oz played the fixture in a real browser
// 2027-01-01 (arrow/wasd surface, works), and save/reopen/resume in a
// real browser remains named device-bound residue.

import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { keypadMaskToValues } from '../src/input.js';
import { Runtime } from '../src/runtime.js';
import { BUNDLED_FIXTURES, loadSessionFromStorage, saveSessionToStorage } from '../src/shell.js';

function storageFromMap(map) {
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test('save, close, reopen, resume: persisted bytes alone resume bit-exact', () => {
  const runtime = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  for (const mask of FIXTURE_INPUT_SCRIPT.slice(0, 60)) {
    runtime.step(keypadMaskToValues(mask));
  }
  const hashAtSave = runtime.stateHash();

  const beforeClose = new Map();
  saveSessionToStorage(storageFromMap(beforeClose), {
    romBytes: FIXTURE_ROM_BYTES,
    romName: 'fixture.ch8',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
  });

  // close: only the serialized storage contents survive, as strings,
  // exactly what localstorage would hold across a browser restart.
  const persisted = JSON.stringify([...beforeClose.entries()]);
  for (const [, value] of JSON.parse(persisted)) {
    assert.equal(typeof value, 'string');
  }

  // reopen: a brand new storage and runtime, nothing shared in memory.
  const afterReopen = new Map(JSON.parse(persisted));
  const record = loadSessionFromStorage(storageFromMap(afterReopen));
  assert.ok(record);
  const resumed = new Runtime(
    runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, record.session.header.seed),
  );
  resumed.loadMedia(record.romBytes);
  resumed.restore(record.snapshot);
  resumed.importEventLog(record.session.events);
  assert.equal(resumed.stateHash(), hashAtSave);

  // and continuing after resume matches never having closed.
  for (const mask of FIXTURE_INPUT_SCRIPT.slice(60)) {
    runtime.step(keypadMaskToValues(mask));
    resumed.step(keypadMaskToValues(mask));
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }
});

test('bundled fixture picker offers the hand-authored fixtures', () => {
  assert.equal(BUNDLED_FIXTURES.length, 5);
  for (const fixture of BUNDLED_FIXTURES) {
    assert.ok(fixture.id && fixture.coreId && fixture.label);
    assert.ok(fixture.bytes.length > 0);
  }
  assert.equal(BUNDLED_FIXTURES[0].name, 'fixture.ch8');
  assert.deepEqual([...BUNDLED_FIXTURES[0].bytes], [...FIXTURE_ROM_BYTES]);
  assert.equal(BUNDLED_FIXTURES[1].name, 'fixture.gb');
  assert.equal(BUNDLED_FIXTURES[2].name, 'fixture.gbc');
  assert.equal(BUNDLED_FIXTURES[3].name, 'fixture.nes');
});
