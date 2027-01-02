// oz 2027-01-01 ios: libbet audio triggered, frames frozen; 2048
// fine. fullscreen hid everything, frame same size.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GameboyCore } from '../src/gameboy-core.js';
import { HOMEBREW_PACK } from '../src/homebrew-pack.js';
import { sha256Hex } from '../src/hash.js';
import { shouldRenderFrame } from '../src/shell.js';
import { buildBundleText } from '../tools/bundle.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

test('libbet framebuffer changes headless while audio runs (presentation, not core)', () => {
  const entry = HOMEBREW_PACK.find((e) => e.id === 'corebump.pack.libbet');
  const core = new GameboyCore();
  core.loadMedia(entry.bytes);
  const hashes = new Set();
  let audible = 0;
  for (let q = 0; q < 600; q += 1) {
    const frame = core.runQuantum();
    if (q % 10 === 0) hashes.add(sha256Hex(frame.video.pixels));
    if (frame.audio.samples?.some((s) => s !== 0)) audible += 1;
  }
  assert.ok(hashes.size > 5, `distinct frames ${hashes.size}`);
  assert.ok(audible > 100, `audible quanta ${audible}`);
});

test('scroll-yield cannot starve render past 250ms', () => {
  // mobile scroll events renewing scrollingUntil every frame:
  let lastRenderAt = 0; let renders = 0;
  for (let now = 16; now <= 2000; now += 16) {
    if (shouldRenderFrame({ now, scrollingUntil: now + 120, lastRenderAt })) {
      renders += 1; lastRenderAt = now;
    }
  }
  assert.ok(renders >= 7, `renders during perpetual scroll: ${renders}`);
  assert.equal(shouldRenderFrame({ now: 100, scrollingUntil: 220, lastRenderAt: 90 }), false);
  assert.equal(shouldRenderFrame({ stageVisible: false, now: 9999 }), false);
  assert.equal(shouldRenderFrame({ now: 9999, quantaSinceRender: 1, renderSkip: 2 }), false);
  assert.equal(shouldRenderFrame({ now: 9999, quantaSinceRender: 2, renderSkip: 2 }), true);
});

test('fullscreen css scales canvas to viewport, never intrinsic size', () => {
  const html = buildBundleText(rootDir);
  assert.match(html, /\.corebump-stage:fullscreen[^{]*\{[^}]*width: 100vw !important; height: 100dvh !important/);
  assert.match(html, /corebump-stage-pseudo-fullscreen/);
  assert.match(html, /-webkit-full-screen/);
  assert.match(html, /\.corebump-canvas \{ width: min\(100vw, calc\(100dvh \* var\(--corebump-frame-ratio/);
  assert.doesNotMatch(html, /:fullscreen \.corebump-canvas \{ width: auto/);
  assert.match(html, /--corebump-frame-ratio/);
});
