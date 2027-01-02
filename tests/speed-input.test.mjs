import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SPEED_RATES,
  assignBinding,
  audioAtSpeedPlan,
  createSpeedSession,
  effectiveKeyboard,
  effectiveRate,
  loadSpeedInputPrefs,
  quantaForWallInterval,
  resetBindings,
  saveSpeedInputPrefs,
  speedChangePlan,
} from '../src/speed-input.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';

const GB_KEYBOARD = {
  ArrowUp: 'dpad.up', KeyW: 'dpad.up',
  ArrowDown: 'dpad.down', KeyS: 'dpad.down',
  KeyX: 'button.a', KeyZ: 'button.b',
  Enter: 'start', ShiftLeft: 'select',
};
const NES_KEYBOARD = {
  ArrowUp: 'port1.dpad.up', KeyW: 'port1.dpad.up',
  KeyX: 'port1.button.a', Enter: 'port1.start',
};

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    dump: () => [...map.values()].join(''),
  };
}

test('each rate runs expected quanta per wall interval', () => {
  const quantumMs = 1000 / 60;
  for (const rate of SPEED_RATES) {
    assert.equal(
      quantaForWallInterval({ wallMs: 1000, quantumMs, rate }),
      Math.floor(60 * rate),
      `rate ${rate}`,
    );
  }
});

test('replay hash is rate-independent: grouping only', () => {
  const hashes = [];
  for (const rate of SPEED_RATES) {
    const runtime = new Runtime(defaultRuntimeAssembly());
    runtime.loadMedia(FIXTURE_ROM_BYTES);
    // run 240 quanta grouped as the rate would group them per
    // 100ms wall slices; total quanta identical.
    let remaining = 240;
    while (remaining > 0) {
      const group = Math.min(
        remaining,
        Math.max(1, quantaForWallInterval({ wallMs: 100, quantumMs: 1000 / 60, rate })),
      );
      for (let index = 0; index < group; index += 1) runtime.step({});
      remaining -= group;
    }
    hashes.push(runtime.stateHash());
  }
  assert.equal(new Set(hashes).size, 1, hashes.join(','));
});

test('speed rate is session-only: resets to 1 on load, audio mode persists', () => {
  const storage = fakeStorage();
  const prefs = { global: {}, systems: {}, audioMode: 'mute' };
  saveSpeedInputPrefs(storage, prefs);
  assert.ok(!storage.dump().includes('rate'), 'rate never persisted');
  const loaded = loadSpeedInputPrefs(storage);
  assert.equal(loaded.audioMode, 'mute');
  const session = createSpeedSession({ audioMode: loaded.audioMode });
  assert.equal(session.rate, 1);
  assert.equal(effectiveRate(session), 1);
  session.rate = 8;
  const reopened = createSpeedSession({ audioMode: loadSpeedInputPrefs(storage).audioMode });
  assert.equal(reopened.rate, 1, 'reopening never inherits fast-forward');
  assert.equal(reopened.audioMode, 'mute');
});

test('hold and toggle fast-forward both reach 4x, release restores', () => {
  const session = createSpeedSession();
  session.rate = 0.5;
  session.holdFastForward = true;
  assert.equal(effectiveRate(session), 4);
  session.holdFastForward = false;
  assert.equal(effectiveRate(session), 0.5);
  session.toggleFastForward = true;
  assert.equal(effectiveRate(session), 4);
});

test('netplay local rate change refused named without agreement', () => {
  const refused = speedChangePlan({ requestedRate: 4, netplayActive: true });
  assert.equal(refused.allowed, false);
  assert.match(refused.reason, /session agreement/);
  assert.equal(refused.rate, 1);
  const agreed = speedChangePlan({ requestedRate: 2, netplayActive: true, agreedRate: 2 });
  assert.equal(agreed.allowed, true);
  assert.equal(speedChangePlan({ requestedRate: 8 }).allowed, true);
});

test('audio at speed: pitch/drop/mute named, slow-motion explicit', () => {
  assert.deepEqual(audioAtSpeedPlan({ mode: 'pitch', rate: 0.25 }).playbackRate, 0.25);
  assert.equal(audioAtSpeedPlan({ mode: 'pitch', rate: 4 }).advanceFactor, 0.25);
  assert.equal(audioAtSpeedPlan({ mode: 'mute', rate: 4 }).play, false);
  assert.equal(audioAtSpeedPlan({ mode: 'mute', rate: 1 }).play, true);
  const drop = [0, 1, 2, 3].map((quantumIndex) =>
    audioAtSpeedPlan({ mode: 'drop', rate: 4, quantumIndex }).play);
  assert.deepEqual(drop, [true, false, false, false]);
  assert.match(audioAtSpeedPlan({ mode: 'drop', rate: 0.5 }).fallback, /pitch/);
});

test('remap global applies across systems, per-system override inherits unset', () => {
  let prefs = { global: {}, systems: {}, audioMode: 'pitch' };
  const assigned = assignBinding({
    prefs, scope: 'global', action: 'button.a', code: 'KeyM', descriptorKeyboard: GB_KEYBOARD,
  });
  assert.equal(assigned.ok, true);
  prefs = assigned.prefs;
  assert.equal(effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs, systemId: 'gb' }).KeyM, 'button.a');
  assert.equal(effectiveKeyboard({ descriptorKeyboard: NES_KEYBOARD, prefs, systemId: 'nes' }).KeyM, 'port1.button.a');
  // per-system override for gb only; nes keeps global, unset actions inherit
  prefs = assignBinding({
    prefs, scope: 'system', systemId: 'gb', action: 'button.a', code: 'KeyN', descriptorKeyboard: GB_KEYBOARD,
  }).prefs;
  const gb = effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs, systemId: 'gb' });
  assert.equal(gb.KeyN, 'button.a');
  assert.equal(gb.ArrowUp, 'dpad.up', 'unset inherits default');
  assert.equal(effectiveKeyboard({ descriptorKeyboard: NES_KEYBOARD, prefs, systemId: 'nes' }).KeyM, 'port1.button.a');
  // override removed: falls back to global
  prefs = resetBindings({ prefs, scope: 'system', systemId: 'gb' });
  assert.equal(effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs, systemId: 'gb' }).KeyM, 'button.a');
  prefs = resetBindings({ prefs, scope: 'global' });
  assert.equal(effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs, systemId: 'gb' }).KeyX, 'button.a');
});

test('conflict warns, swap is default resolution, clear is explicit', () => {
  const prefs = { global: {}, systems: {}, audioMode: 'pitch' };
  const conflict = assignBinding({
    prefs, scope: 'global', action: 'button.b', code: 'KeyX', descriptorKeyboard: GB_KEYBOARD,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, 'button.a');
  const swapped = assignBinding({
    prefs, scope: 'global', action: 'button.b', code: 'KeyX',
    descriptorKeyboard: GB_KEYBOARD, resolution: 'swap',
  });
  assert.equal(swapped.ok, true);
  const afterSwap = effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs: swapped.prefs, systemId: 'gb' });
  assert.equal(afterSwap.KeyX, 'button.b');
  assert.equal(afterSwap.KeyZ, 'button.a', 'swap gives holder the old code');
  const cleared = assignBinding({
    prefs, scope: 'global', action: 'button.b', code: 'KeyX',
    descriptorKeyboard: GB_KEYBOARD, resolution: 'clear',
  });
  const afterClear = effectiveKeyboard({ descriptorKeyboard: GB_KEYBOARD, prefs: cleared.prefs, systemId: 'gb' });
  assert.equal(afterClear.KeyX, 'button.b');
  assert.ok(!Object.values(afterClear).includes('button.a'), 'cleared holder unbound');
});

test('reserved devtools keys refuse unless devtools disabled', () => {
  const prefs = { global: {}, systems: {}, audioMode: 'pitch' };
  for (const code of ['Backquote', 'F8', 'F10', 'Escape']) {
    const refused = assignBinding({
      prefs, scope: 'global', action: 'button.a', code, descriptorKeyboard: GB_KEYBOARD,
    });
    assert.equal(refused.ok, false, code);
    assert.match(refused.reason, /reserved/);
  }
  const allowed = assignBinding({
    prefs, scope: 'global', action: 'button.a', code: 'F8',
    descriptorKeyboard: GB_KEYBOARD, devtoolsDisabled: true,
  });
  assert.equal(allowed.ok, true);
});

test('mappings persist, reserved codes never load back in', () => {
  const storage = fakeStorage();
  saveSpeedInputPrefs(storage, {
    global: { 'button.a': 'KeyM', start: 'Backquote' },
    systems: { gb: { 'button.b': 'KeyN' } },
    audioMode: 'drop',
  });
  const loaded = loadSpeedInputPrefs(storage);
  assert.equal(loaded.global['button.a'], 'KeyM');
  assert.equal(loaded.global.start, undefined);
  assert.equal(loaded.systems.gb['button.b'], 'KeyN');
  assert.equal(loaded.audioMode, 'drop');
});
