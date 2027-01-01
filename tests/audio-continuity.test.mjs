// audio continuity + overlay descriptor regression (oz 2027-01-01:
// gb/gbc fixture beep-beep instead of sustained tone, tobu
// underruns, gbc overlay stacked/wrong, desktop overlay shown).
// core sample stream must be sustained and exact-count per quantum;
// shell scheduling gaps were production cost, measured separately
// by tools/perf-measure.mjs (wall-clock, not asserted here).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GameboyCore } from '../src/gameboy-core.js';
import { CORE_REGISTRY } from '../src/cores.js';

function rms(samples) {
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.sqrt(sum / samples.length);
}

for (const [name, path, system] of [
  ['gb fixture', 'fixtures/fixture.gb', null],
  ['gbc fixture', 'fixtures/fixture.gbc', 'cgb'],
]) {
  test(`${name}: sustained tone, no silent quantum after warmup`, () => {
    const core = new GameboyCore(system ? { system } : {});
    core.loadMedia(readFileSync(new URL(`../${path}`, import.meta.url)));
    for (let quantum = 0; quantum < 300; quantum += 1) {
      const frame = core.runQuantum();
      // 48khz stereo, 70224 dots: 803 or 804 frames per quantum.
      assert.ok([1606, 1608].includes(frame.audio.samples.length),
        `quantum ${quantum} sample count ${frame.audio.samples.length}`);
      if (quantum >= 10) {
        assert.ok(rms(frame.audio.samples) > 0.5,
          `quantum ${quantum} rms ${rms(frame.audio.samples)}: tone gated`);
      }
    }
  });
}

test('tobu pack rom: audio present across quanta, exact sample counts', () => {
  const core = new GameboyCore();
  core.loadMedia(readFileSync(new URL('../pack/roms/tobu.gb', import.meta.url)));
  let audible = 0;
  for (let quantum = 0; quantum < 600; quantum += 1) {
    const frame = core.runQuantum();
    assert.ok([1606, 1608].includes(frame.audio.samples.length));
    if (rms(frame.audio.samples) > 0.01) audible += 1;
  }
  assert.ok(audible > 300, `audible quanta ${audible}/600`);
});

test('every core descriptor declares a positioned overlay', () => {
  for (const descriptor of CORE_REGISTRY) {
    const overlay = descriptor.controls.overlay;
    assert.ok(overlay, `${descriptor.id} missing controls.overlay (stacked fallback)`);
    assert.ok(overlay.controls.length >= 8, descriptor.id);
    for (const control of overlay.controls) {
      assert.ok(Number.isFinite(control.x) && Number.isFinite(control.y),
        `${descriptor.id} ${control.field} unpositioned`);
    }
  }
  const gbc = CORE_REGISTRY.find((entry) => entry.id === 'corebump.gameboy-color');
  const gb = CORE_REGISTRY.find((entry) => entry.id === 'corebump.gameboy');
  assert.equal(gbc.controls.overlay, gb.controls.overlay);
});
