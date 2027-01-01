// homebrew + test rom pack: provenance hashes, deterministic headless
// runs in each entry's core, and honest expected results (mooneye
// pass protocol, acid2/mealybug reference frame hashes). failures
// recorded here feed the accuracy declarations in src/accuracy.js;
// a result changing means the declaration changes with it, never
// silently.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Chip8Core } from '../src/chip8-core.js';
import { GameboyCore } from '../src/gameboy-core.js';
import { NesCore } from '../src/nes-core.js';
import { decodeGameboyState } from '../src/gameboy-state-schema.js';
import { sha256Hex } from '../src/hash.js';
import { HOMEBREW_PACK } from '../src/homebrew-pack.js';
import { BUNDLED_LIBRARY } from '../src/shell.js';
import { buildHomebrewPackSource } from '../tools/make-homebrew-pack.mjs';
import { buildBundleText } from '../tools/bundle.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(rootDir, 'pack', 'homebrew-pack.json'), 'utf8'));

function runGameboy(bytes, quanta, inputAt = () => ({})) {
  const core = new GameboyCore();
  core.loadMedia(bytes);
  let frame = null;
  for (let q = 0; q < quanta; q += 1) {
    core.setInputs('joypad', inputAt(q));
    frame = core.runQuantum();
  }
  return { core, frame };
}

test('pack manifest provenance: every entry hashed, licensed, sourced', () => {
  assert.equal(manifest.entries.length, HOMEBREW_PACK.length);
  assert.ok(manifest.exclusions.length >= 5, 'exclusions are named, not silent');
  for (const entry of manifest.entries) {
    const bytes = readFileSync(join(rootDir, 'pack', entry.file));
    assert.equal(bytes.length, entry.bytes, entry.id);
    assert.equal(sha256Hex(new Uint8Array(bytes)), entry.sha256, entry.id);
    assert.ok(entry.author && entry.license && entry.source, entry.id);
    const licenseText = readFileSync(join(rootDir, 'pack', entry.licenseFile), 'utf8');
    assert.ok(licenseText.length > 100, `${entry.id} license text present`);
    const bundled = HOMEBREW_PACK.find((candidate) => candidate.id === entry.id);
    assert.ok(bundled, `${entry.id} in generated pack module`);
    assert.equal(sha256Hex(bundled.bytes), entry.sha256, `${entry.id} bundled bytes match manifest`);
  }
  const generated = readFileSync(join(rootDir, 'src', 'homebrew-pack.js'), 'utf8');
  assert.equal(generated, buildHomebrewPackSource(rootDir), 'generated pack module is not stale');
});

test('picker surfaces the pack with licenses', () => {
  const packIds = new Set(HOMEBREW_PACK.map((entry) => entry.id));
  const inLibrary = BUNDLED_LIBRARY.filter((entry) => packIds.has(entry.id));
  assert.equal(inLibrary.length, HOMEBREW_PACK.length);
  for (const entry of inLibrary) {
    assert.ok(entry.label.includes(entry.license), `${entry.id} label carries its license`);
    assert.ok(!entry.label.includes('known issue'), `${entry.id} carries no known-issue label`);
  }
});

test('every pack rom loads in its core and runs deterministically', () => {
  for (const entry of HOMEBREW_PACK) {
    if (entry.coreId === 'corebump.gameboy') {
      const first = runGameboy(entry.bytes, 90);
      const second = runGameboy(entry.bytes, 90);
      assert.equal(first.core.stateHash(), second.core.stateHash(), entry.id);
      assert.equal(first.frame.fault, null, entry.id);
    } else if (entry.coreId === 'corebump.nes') {
      const run = () => {
        const core = new NesCore();
        core.loadMedia(entry.bytes);
        let frame = null;
        for (let q = 0; q < 120; q += 1) frame = core.runQuantum();
        return { core, frame };
      };
      const first = run();
      const second = run();
      assert.equal(first.core.stateHash(), second.core.stateHash(), entry.id);
      assert.equal(first.frame.fault, null, entry.id);
    } else {
      assert.equal(entry.coreId, 'corebump.chip8', entry.id);
      const run = () => {
        const core = new Chip8Core();
        core.loadMedia(entry.bytes);
        let frame = null;
        for (let q = 0; q < 300; q += 1) frame = core.runQuantum();
        return frame;
      };
      const first = run();
      const second = run();
      assert.equal(sha256Hex(first.video.pixels), sha256Hex(second.video.pixels), entry.id);
      assert.equal(first.fault, null, entry.id);
    }
  }
});

test('mooneye acceptance subset: recorded pass/fail per rom', () => {
  const mooneye = manifest.entries.filter((entry) => entry.id.startsWith('corebump.pack.mooneye-'));
  assert.equal(mooneye.length, 14);
  let passes = 0;
  for (const entry of mooneye) {
    const bundled = HOMEBREW_PACK.find((candidate) => candidate.id === entry.id);
    // early exit once the pass/fail register signature settles;
    // crash-shaped failures run the full 600 quanta.
    const core = new GameboyCore();
    core.loadMedia(bundled.bytes);
    let regs = [];
    for (let q = 0; q < 600; q += 1) {
      core.runQuantum();
      if (q % 30 === 29) {
        const state = decodeGameboyState(core.getState(), core.cartridge);
        regs = [state.b, state.c, state.d, state.e, state.h, state.l];
        if (JSON.stringify(regs) === JSON.stringify([3, 5, 8, 13, 21, 34])) break;
        if (regs.every((value) => value === 0x42)) break;
      }
    }
    const pass = JSON.stringify(regs) === JSON.stringify([3, 5, 8, 13, 21, 34]);
    assert.equal(pass ? 'pass' : 'fail', entry.expected.result,
      `${entry.id} regs ${regs.join(',')} vs recorded ${entry.expected.result}`);
    if (pass) passes += 1;
  }
  assert.equal(passes, 14, 'mooneye subset is 14 pass / 0 fail as declared');
});

test('acid2 pixel-perfect, mealybug within-line failures recorded', () => {
  for (const id of ['corebump.pack.dmg-acid2', 'corebump.pack.mealybug-m3_bgp_change', 'corebump.pack.mealybug-m3_window_timing']) {
    const entry = manifest.entries.find((candidate) => candidate.id === id);
    const bundled = HOMEBREW_PACK.find((candidate) => candidate.id === id);
    const { frame } = runGameboy(bundled.bytes, 300);
    const frameHash = sha256Hex(frame.video.pixels);
    const matchesReference = frameHash === entry.expected.referenceFrameSha256;
    assert.equal(matchesReference ? 'pass' : 'fail', entry.expected.result, id);
  }
});

test('homebrew games run; libbet, 2048, and tobu respond to input', () => {
  const script = (q) => {
    if (q >= 300 && q < 310) return { start: true };
    if (q >= 400 && q < 430) return { 'dpad.right': true };
    if (q >= 500 && q < 510) return { 'button.a': true };
    return {};
  };
  for (const id of ['corebump.pack.libbet', 'corebump.pack.2048']) {
    const bundled = HOMEBREW_PACK.find((entry) => entry.id === id);
    const idle = runGameboy(bundled.bytes, 600);
    const played = runGameboy(bundled.bytes, 600, script);
    assert.notEqual(
      sha256Hex(played.frame.video.pixels),
      sha256Hex(idle.frame.video.pixels),
      `${id} frame responds to input`,
    );
    const lit = played.frame.video.pixels.reduce((sum, p) => sum + (p ? 1 : 0), 0);
    assert.ok(lit > 100, `${id} renders a non-blank frame`);
  }
  const tobu = HOMEBREW_PACK.find((entry) => entry.id === 'corebump.pack.tobu-tobu-girl');
  const title = runGameboy(tobu.bytes, 60);
  assert.ok(title.frame.video.pixels.some((p) => p !== 0), 'tobu title renders');
  // attract demo (intro) runs without crashing: non-blank animated
  // gameplay frames well past the old q380 freeze.
  const attract = runGameboy(tobu.bytes, 900);
  assert.ok(
    attract.frame.video.pixels.some((p) => p !== 0),
    'tobu attract demo runs, no freeze',
  );
  // start skips intro to title, start again to stage select, a
  // enters gameplay: final frame is a lit gameplay frame distinct
  // from the idle attract frame at the same quantum.
  const tap = (at, values) => (q) => (q >= at && q < at + 5 ? values : {});
  const played = runGameboy(tobu.bytes, 1100, (q) => ({
    ...tap(720, { start: true })(q),
    ...tap(780, { start: true })(q),
    ...tap(960, { 'button.a': true })(q),
  }));
  const idle = runGameboy(tobu.bytes, 1100);
  assert.ok(
    played.frame.video.pixels.reduce((sum, p) => sum + (p ? 1 : 0), 0) > 1000,
    'tobu gameplay renders a non-blank frame',
  );
  assert.notEqual(
    sha256Hex(played.frame.video.pixels),
    sha256Hex(idle.frame.video.pixels),
    'tobu start sequence enters gameplay, distinct from attract',
  );
});

test('chip-8 test suite result screens pinned by frame hash', () => {
  const expected = {
    'corebump.pack.chip8-1-chip8-logo': 'fb73a2421695e8d49a7d5c6b441b99ff7a9a99de409da9e767321c00e1b4541b',
    'corebump.pack.chip8-2-ibm-logo': '3b4e1991dcd518755b7d259bb7d508659e0b31577ba4eda6534990745cdf001a',
    'corebump.pack.chip8-3-corax-plus': '3a169977732592b4c48214c0459177b88779f822c18a722ab3465f4015831048',
    'corebump.pack.chip8-4-flags': 'd7e097532dd8129c83403c93d1f65f80cfa1a4c41d2bddc8973bbeb9115f62c9',
    'corebump.pack.chip8-5-quirks': '4c7808c400dabce15450e351978ca3f5edb1cf1a153a78db3d314aa07d09f6f0',
    'corebump.pack.chip8-6-keypad': '3b3e323c002db4731fc0c824b6182d1c0808d9ab361008c6a868c99757b4dfc4',
    'corebump.pack.chip8-7-beep': 'e5a00aa9991ac8a5ee3109844d84a55583bd20572ad3ffcd42792f3c36b183ad',
  };
  for (const [id, hash] of Object.entries(expected)) {
    const bundled = HOMEBREW_PACK.find((entry) => entry.id === id);
    const core = new Chip8Core();
    core.loadMedia(bundled.bytes);
    let frame = null;
    for (let q = 0; q < 300; q += 1) frame = core.runQuantum();
    assert.equal(sha256Hex(frame.video.pixels), hash, id);
  }
});

test('nes pack entries run and respond to input; 240p menu renders', () => {
  const nes = HOMEBREW_PACK.filter((entry) => entry.coreId === 'corebump.nes');
  assert.equal(nes.length, 5, 'solar wars, thwaite, concentration room, rhde, 240p');
  const script = (q) => {
    if (q >= 120 && q < 135) return { start: true };
    if (q >= 160 && q < 190) return { 'dpad.right': true };
    if (q >= 210 && q < 225) return { 'button.a': true };
    return {};
  };
  for (const entry of nes) {
    const run = (inputAt) => {
      const core = new NesCore();
      core.loadMedia(entry.bytes);
      let frame = null;
      for (let q = 0; q < 240; q += 1) {
        core.setInputs('controller-1', inputAt(q));
        core.setInputs('controller-2', {});
        frame = core.runQuantum();
      }
      return frame;
    };
    const idle = run(() => ({}));
    const played = run(script);
    assert.equal(idle.fault, null, entry.id);
    assert.ok(new Set(idle.video.pixels).size > 2, `${entry.id} renders a real frame, not blank`);
    assert.notEqual(
      sha256Hex(played.video.pixels),
      sha256Hex(idle.video.pixels),
      `${entry.id} frame responds to input`,
    );
  }
});

test('offline bundle carries the pack with no external references', () => {
  const bundle = buildBundleText(rootDir);
  assert.ok(bundle.includes('Libbet and the Magic Floor'));
  assert.ok(bundle.includes('HOMEBREW_PACK'));
  assert.ok(!/https?:\/\//.test(bundle), 'bundle stays self-contained');
});
