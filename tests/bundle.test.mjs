import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import { Chip8Core } from '../src/chip8-core.js';
import { keypadMaskToValues } from '../src/input.js';
import { assertBundleImportsCovered, buildBundleText, BUNDLE_FILES } from '../tools/bundle.mjs';
import { stepMask } from './helpers.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = join(rootDir, 'dist', 'corebump.html');

test('offline bundle exists, is self-contained, and is not stale', () => {
  const html = readFileSync(bundlePath, 'utf8');
  assert.ok(html.length > 10000);
  assert.ok(!/https?:\/\//.test(html), 'no external urls');
  assert.ok(!/<script[^>]+src=/.test(html), 'no external scripts');
  assert.ok(!/<link[^>]+href=/.test(html), 'no external stylesheets');
  assert.ok(!/<img[^>]+src=/.test(html), 'no external images');
  assert.equal(html, buildBundleText(rootDir), 'dist matches a fresh bundle build');
});

test('offline bundle contains core, runtime, shell, fixture, and atlas', () => {
  const html = readFileSync(bundlePath, 'utf8');
  for (const marker of [
    'corebump.chip8',
    'class Chip8Core',
    'class Runtime',
    'createShell',
    'FIXTURE_ROM_BYTES',
    'GAMEBOY_FIXTURE_ROM_BYTES',
    'class GameboyCore',
    'corebump.nes',
    'class NesCore',
    'NES_FIXTURE_ROM_BYTES',
    'corebump.snes',
    'class SnesCore',
    'SNES_FIXTURE_ROM_BYTES',
    'FIXTURE_ATLAS_PACK',
    'corebump-root',
    'rom in, or load a bundled fixture, homebrew game, or test rom',
    'HOMEBREW_PACK',
    'Libbet and the Magic Floor',
    'save to local storage',
    'resume saved session',
  ]) {
    assert.ok(html.includes(marker), `bundle contains: ${marker}`);
  }
});

test('bundle includes every imported module, trace-archive included', () => {
  assert.ok(BUNDLE_FILES.includes('src/trace-archive.js'));
  assert.doesNotThrow(() => assertBundleImportsCovered(rootDir));
  assert.throws(
    () => assertBundleImportsCovered(rootDir, BUNDLE_FILES.filter((f) => f !== 'src/trace-archive.js')),
    /trace-archive\.js, which is not in BUNDLE_FILES/,
  );
  const html = readFileSync(bundlePath, 'utf8');
  assert.ok(html.includes('function createIndexedDbTraceArchive'), 'bundle defines createIndexedDbTraceArchive, not only calls it');
});

test('bundle logic runs headless and hashes identically to the source core', () => {
  const html = readFileSync(bundlePath, 'utf8');
  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'bundle carries one inline script');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  assert.equal(typeof sandbox.corebump.Chip8Core, 'function');
  assert.equal(typeof sandbox.corebump.Runtime, 'function');
  assert.equal(typeof sandbox.corebump.createShell, 'function');
  assert.deepEqual([...sandbox.corebump.FIXTURE_ROM_BYTES], [...FIXTURE_ROM_BYTES]);

  const bundleCore = new sandbox.corebump.Chip8Core();
  bundleCore.loadMedia(sandbox.corebump.FIXTURE_ROM_BYTES);
  const sourceCore = new Chip8Core();
  sourceCore.loadMedia(FIXTURE_ROM_BYTES);
  for (const mask of FIXTURE_INPUT_SCRIPT) {
    bundleCore.setInputs('keypad', keypadMaskToValues(mask));
    bundleCore.runQuantum();
    stepMask(sourceCore, mask);
    assert.equal(bundleCore.stateHash(), sourceCore.stateHash());
  }
  // snapshot taken inside the bundle restores into the source core
  const snapshot = JSON.parse(JSON.stringify(bundleCore.snapshot()));
  sourceCore.restore(snapshot);
  assert.equal(sourceCore.stateHash(), bundleCore.stateHash());
});

test('bundle layout css contains overflow and sizes stage', () => {
  const html = readFileSync(bundlePath, 'utf8');
  assert.match(html, /box-sizing: border-box/);
  assert.match(html, /overflow-x: clip/);
  assert.match(html, /\.corebump-stage \{ position: relative; width: min\(100%, 900px\)/);
  assert.equal((html.match(/\.corebump-stage \{/g) ?? []).length, 1, 'single stage rule, no fit-content override');
  assert.ok(!html.includes('width: fit-content'));
  assert.ok(!html.includes('96vw'));
  assert.match(html, /\.corebump-controls > \* \{ max-width: 100%; min-width: 0; \}/);
  assert.match(html, /@media \(max-width: 480px\)/);
});

test('stage scales to space and scheduler preserves audio debt', () => {
  const html = readFileSync(bundlePath, 'utf8');
  assert.match(html, /stage\.style\.width = `min\(100%, 900px, calc\(78vh/);
  assert.match(html, /audioCushionSeconds/);
  assert.match(html, /rewindResumePlan/);
  assert.match(html, /fullscreenchange/);
  assert.match(html, /accumulator = Math\.min\(accumulator \+ \(quanta - index - 1\) \* quantumMs, 250\)/);
});
