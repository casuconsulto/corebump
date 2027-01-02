import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { CHIP8_INPUT_MANIFEST, keypadMaskToValues } from '../src/input.js';
import { Runtime } from '../src/runtime.js';
import {
  KEYBOARD_CODE_TO_KEY,
  TOUCH_KEYPAD_LAYOUT,
  clearSavedSession,
  createTouchKeypadState,
  keyboardCodeToKey,
  loadSessionFromStorage,
  saveSessionToStorage,
  shouldAutoResumeOnOpen,
  translateBasePadToMask,
} from '../src/shell.js';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

test('keyboard control surface maps all sixteen keys exactly once', () => {
  const keys = Object.values(KEYBOARD_CODE_TO_KEY);
  assert.equal(keys.length, 16);
  assert.deepEqual([...keys].sort((a, b) => a - b), [...Array(16).keys()]);
  assert.equal(keyboardCodeToKey('Digit1'), 0x1);
  assert.equal(keyboardCodeToKey('KeyV'), 0xf);
  assert.equal(keyboardCodeToKey('Space'), null);
});

test('base pad translation produces keypad masks from the declared subset', () => {
  assert.equal(translateBasePadToMask({ 'dpad.right': 1 }), 1 << 6);
  assert.equal(translateBasePadToMask({ 'dpad.up': 1, start: 1 }), (1 << 2) | (1 << 0xf));
  // unmapped base pad fields never enter the mask
  assert.equal(translateBasePadToMask({ 'stick.left.x': 1, 'bumper.left': 1, home: 1 }), 0);
});

test('touch control surface translates taps into base-pad-style keypad frames', () => {
  assert.deepEqual(TOUCH_KEYPAD_LAYOUT.flat().sort((a, b) => a - b), [...Array(16).keys()]);
  const touch = createTouchKeypadState();
  touch.press(6);
  touch.press(0xa);
  assert.equal(touch.mask, (1 << 6) | (1 << 0xa));
  touch.release(6);
  assert.equal(touch.mask, 1 << 0xa);
  touch.clear();
  assert.equal(touch.mask, 0);
  assert.throws(() => touch.press(16), /bad touch key/);
});

test('default assembly profile is inspectable and resolves for the runtime', () => {
  assert.equal(DEFAULT_ASSEMBLY_PROFILE.id, 'corebump.default');
  for (const component of DEFAULT_ASSEMBLY_PROFILE.components) {
    assert.equal(component.shipped, true, component.id);
    assert.equal(component.included, true, component.id);
    assert.equal(component.enabled, true, component.id);
    assert.ok(Array.isArray(component.permissions), component.id);
  }
  const shell = DEFAULT_ASSEMBLY_PROFILE.components.find((entry) => entry.id === 'corebump.shell');
  assert.deepEqual(shell.permissions, ['storage']);
  const cores = DEFAULT_ASSEMBLY_PROFILE.components.filter((entry) => entry.kind === 'core');
  assert.deepEqual(cores.map((entry) => entry.id), ['corebump.chip8', 'corebump.gameboy', 'corebump.gameboy-color', 'corebump.nes', 'corebump.snes', 'corebump.gba']);
  for (const core of cores) assert.deepEqual(core.permissions, []);
  assert.equal(DEFAULT_ASSEMBLY_PROFILE.inputManifest.hash, CHIP8_INPUT_MANIFEST.hash);
  const assembly = runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE);
  const runtime = new Runtime(assembly);
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  runtime.step(keypadMaskToValues(0));
  assert.equal(runtime.getState().quantumIndex, 1);
});

test('localstorage save/resume round-trip restores the exact session', () => {
  const storage = fakeStorage();
  const runtime = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  for (const mask of FIXTURE_INPUT_SCRIPT.slice(0, 60)) {
    runtime.step(keypadMaskToValues(mask));
  }
  const hashAtSave = runtime.stateHash();
  saveSessionToStorage(storage, {
    romBytes: FIXTURE_ROM_BYTES,
    romName: 'fixture.ch8',
    snapshot: runtime.snapshot(),
    session: runtime.exportSession(),
  });
  // namespaced by rom hash, with a latest pointer
  const keys = [...storage.map.keys()];
  assert.ok(keys.some((key) => key.startsWith('corebump.save.') && key.length > 40));
  assert.ok(keys.includes('corebump.save.latest'));

  const record = loadSessionFromStorage(storage);
  assert.equal(record.romName, 'fixture.ch8');
  assert.deepEqual([...record.romBytes], [...FIXTURE_ROM_BYTES]);

  const resumed = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, record.session.header.seed));
  resumed.loadMedia(record.romBytes);
  resumed.restore(record.snapshot);
  resumed.importEventLog(record.session.events);
  assert.equal(resumed.stateHash(), hashAtSave);
  // continuing the resumed session matches continuing the original
  for (const mask of FIXTURE_INPUT_SCRIPT.slice(60)) {
    runtime.step(keypadMaskToValues(mask));
    resumed.step(keypadMaskToValues(mask));
    assert.equal(resumed.stateHash(), runtime.stateHash());
  }
  // and the resumed event log still replays bit-exact
  const session = resumed.exportSession();
  const replay = Runtime.replay({ rom: FIXTURE_ROM_BYTES, header: session.header, events: session.events });
  assert.equal(replay.finalStateHash, session.finalStateHash);

  clearSavedSession(storage);
  assert.equal(loadSessionFromStorage(storage), null);
});

test('explicit rom url wins over auto-resume on open', () => {
  assert.equal(shouldAutoResumeOnOpen({
    explicitRomUrl: true, hasSavedSession: 'corebump.save.x',
  }), false);
  assert.equal(shouldAutoResumeOnOpen({
    explicitRomUrl: false, hasSavedSession: 'corebump.save.x',
  }), true);
  assert.equal(shouldAutoResumeOnOpen({
    explicitRomUrl: false, hasSavedSession: null,
  }), false);
});
