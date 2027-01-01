import assert from 'node:assert/strict';
import test from 'node:test';

import { CORE_REGISTRY, coreDescriptor } from '../src/cores.js';
import {
  cockpitRows,
  clearGameDefault,
  clearLayoutOverrides,
  loadGameDefault,
  loadLayoutOverrides,
  loadPlayPrefs,
  resolveOverlayLayout,
  resolvePlayLayout,
  resolvePlaySkin,
  resolveTouchOverlayVisible,
  saveGameDefault,
  saveLayoutOverrides,
  savePlayPrefs,
} from '../src/play-surface.js';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

test('every core descriptor carries system-styled overlay data, no shell branches', () => {
  for (const descriptor of CORE_REGISTRY) {
    const layout = resolveOverlayLayout(descriptor);
    assert.ok(layout.style, descriptor.id);
    assert.ok(layout.controls.length >= 8, descriptor.id);
    for (const control of layout.controls) {
      assert.ok(descriptor.inputManifest.fields.includes(control.field), `${descriptor.id} ${control.field}`);
      assert.ok(control.label.length > 0);
      assert.ok(control.x >= 2 && control.x <= 96 && control.y >= 2 && control.y <= 96);
      assert.ok(['round', 'pill', 'key', 'dpad'].includes(control.shape));
    }
  }
  // placement matches the hardware within reason: dpad left,
  // face buttons right, start/select bottom center, snes diamond.
  const gb = resolveOverlayLayout(coreDescriptor('corebump.gameboy'));
  const at = (layout, field) => layout.controls.find((c) => c.field === field);
  assert.ok(at(gb, 'dpad.left').x < at(gb, 'button.a').x);
  assert.ok(at(gb, 'button.a').y < at(gb, 'button.b').y, 'gb a sits above b, diagonal');
  assert.ok(at(gb, 'start').y > 85 && at(gb, 'select').y > 85);
  const snes = resolveOverlayLayout(coreDescriptor('corebump.snes'));
  assert.ok(at(snes, 'port1.button.x').y < at(snes, 'port1.button.b').y);
  assert.ok(at(snes, 'port1.button.y').x < at(snes, 'port1.button.a').x);
  assert.ok(at(snes, 'port1.bumper.l').y < 20 && at(snes, 'port1.bumper.r').y < 20);
});

test('layout overrides persist per system and clamp inside the stage', () => {
  const storage = fakeStorage();
  saveLayoutOverrides(storage, 'corebump.gameboy', {
    'button.a': { x: 140, y: -20 },
    'no.such.field': { x: 1, y: 1 },
  });
  const resolved = resolvePlayLayout({
    descriptor: coreDescriptor('corebump.gameboy'),
    storage,
  });
  const a = resolved.controls.find((c) => c.field === 'button.a');
  assert.equal(a.x, 96);
  assert.equal(a.y, 2);
  assert.equal(a.moved, true);
  assert.equal(resolved.source, 'your saved layout for this system');
  // another system does not inherit the override
  const nes = resolvePlayLayout({ descriptor: coreDescriptor('corebump.nes'), storage });
  assert.equal(nes.source, 'system layout');
  assert.deepEqual(loadLayoutOverrides(storage, 'corebump.nes'), {});
  clearLayoutOverrides(storage, 'corebump.gameboy');
  assert.deepEqual(loadLayoutOverrides(storage, 'corebump.gameboy'), {});
});

test('minimal is default; cockpit toggle persists', () => {
  const storage = fakeStorage();
  assert.deepEqual(loadPlayPrefs(storage), { cockpit: false, skin: 'system', touchOverlay: null });
  savePlayPrefs(storage, { cockpit: true, skin: 'ghost' });
  assert.deepEqual(loadPlayPrefs(storage), { cockpit: true, skin: 'ghost', touchOverlay: null });
  savePlayPrefs(storage, { cockpit: false, skin: 'bogus' });
  assert.deepEqual(loadPlayPrefs(storage), { cockpit: false, skin: 'system', touchOverlay: null });
});

test('touch overlay defaults hidden on desktop incl touchscreen laptops, shown coarse, persisted choice wins', () => {
  const storage = fakeStorage();
  const fresh = loadPlayPrefs(storage);
  assert.equal(resolveTouchOverlayVisible({ prefs: fresh }), false, 'keyboard-first desktop unobstructed');
  assert.equal(resolveTouchOverlayVisible({ prefs: fresh, coarsePointer: true }), true);
  assert.equal(resolveTouchOverlayVisible({ prefs: fresh, touchCapable: true }), false, 'touchscreen laptop keyboard-first stays hidden');
  savePlayPrefs(storage, { ...fresh, touchOverlay: true });
  assert.equal(resolveTouchOverlayVisible({ prefs: loadPlayPrefs(storage) }), true, 'desktop opt-in persists');
  savePlayPrefs(storage, { ...fresh, touchOverlay: false });
  assert.equal(
    resolveTouchOverlayVisible({ prefs: loadPlayPrefs(storage), coarsePointer: true, touchCapable: true }),
    false,
    'touch opt-out persists',
  );
});

test('game skin is never default unless saved for that game', () => {
  const storage = fakeStorage();
  // fresh: system default, no game skin anywhere
  assert.deepEqual(resolvePlaySkin({}), { skin: 'system', source: 'system default' });
  // session choice applies now but does not persist as a default
  assert.equal(resolvePlaySkin({ sessionSkin: 'solid' }).source, 'session choice');
  assert.equal(loadGameDefault(storage, 'abc123'), null);
  // save as default for one game: applies there, nowhere else
  saveGameDefault(storage, 'abc123', {
    skin: 'solid',
    layoutOverrides: { 'button.a': { x: 70, y: 60 } },
  });
  const gameDefault = loadGameDefault(storage, 'abc123');
  assert.deepEqual(
    resolvePlaySkin({ gameDefault }),
    { skin: 'solid', source: 'saved default for this game' },
  );
  assert.equal(loadGameDefault(storage, 'other-game'), null);
  assert.deepEqual(resolvePlaySkin({ gameDefault: loadGameDefault(storage, 'other-game') }),
    { skin: 'system', source: 'system default' });
  const layout = resolvePlayLayout({
    descriptor: coreDescriptor('corebump.gameboy'),
    storage,
    gameDefault,
  });
  assert.equal(layout.source, 'saved default for this game');
  assert.equal(layout.controls.find((c) => c.field === 'button.a').x, 70);
  clearGameDefault(storage, 'abc123');
  assert.equal(loadGameDefault(storage, 'abc123'), null);
});

test('cockpit rows carry glyph + label + value, budget as labeled bar', () => {
  const rows = cockpitRows({
    running: true,
    fps: 59.7,
    quantum: 1234,
    stateHash: 'abcdef0123456789',
    audioState: 'running',
    saveDirty: true,
    frameMs: 12.4,
    budgetMs: 8,
  });
  assert.deepEqual(rows.map((row) => row.label),
    ['state', 'fps', 'quantum', 'hash', 'perf', 'audio', 'save', 'frame budget']);
  for (const row of rows) {
    assert.ok(row.glyph.length > 0, row.label);
    assert.ok(row.value.length > 0, row.label);
  }
  assert.match(rows[6].value, /dirty/);
  assert.match(rows[7].value, /▰{10} 12\.4\/8ms over/);
  const idle = cockpitRows({});
  assert.match(idle[7].value, /▱{10} —\/8ms/);
  assert.match(idle[6].value, /clean/);
});

test('background gate pauses, remembers running, no resume for user pause', async () => {
  const { createBackgroundGate } = await import('../src/play-surface.js');
  const gate = createBackgroundGate();
  assert.equal(gate.backgrounded, false);
  assert.deepEqual(gate.enter('tab hidden', true),
    { changed: true, backgrounded: true, wasRunning: true, reason: 'tab hidden' });
  // blur while already hidden does not overwrite the remembered state
  assert.equal(gate.enter('window unfocused', false).changed, false);
  assert.equal(gate.wasRunning, true);
  assert.deepEqual(gate.exit(), { changed: true, resume: true, reason: 'tab hidden' });
  // user-paused stays paused
  gate.enter('window unfocused', false);
  assert.deepEqual(gate.exit(), { changed: true, resume: false, reason: 'window unfocused' });
  assert.equal(gate.exit().changed, false);
});
