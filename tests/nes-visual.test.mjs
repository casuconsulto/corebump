// nes visual acceptance: multi-frame rendering checks over pack
// roms and synthetic scroll/mirroring/chr-banking programs.
// flashing class (oz video 2027-01-01, nes dig dug alternating
// corrupted frames): quantum boundary phase drift -- a fixed dot
// target plus instruction overshoot drifted the boundary until a
// quantum contained no completed frame and emitted blank. the
// cross-frame assertions below fail on that behavior (blank frames
// after warmup, unbounded boundary phase) and pass with the
// frame-completion quantum boundary.

import assert from 'node:assert/strict';
import test from 'node:test';

import { HOMEBREW_PACK } from '../src/homebrew-pack.js';
import { NES_CORE_VERSION, NesCore } from '../src/nes-core.js';
import { assemble6502, makeNesImage } from '../tools/make-nes-fixture.mjs';
import { analyzeFrames, captureFrames, frameHash } from './visual-harness.mjs';

const W = 256;

// reference frame hashes. provenance: pack rom id, idle inputs,
// quantum index of the captured frame, corebump.nes v0.1.0,
// recorded 2027-01-01 with the visual harness. re-record only with
// an explained rendering change.
const REFERENCE = {
  'corebump.pack.solar-wars': { quantum: 180, hash: '4ed646d2151fd415111f4e652b3380342d4fb05802bce5c238a9b0a5540feb3e' },
  'corebump.pack.thwaite': { quantum: 180, hash: '2974195534dc88e5f15f158e47c97712fb1d5454d6af72130e59f9db4959fcd4' },
  'corebump.pack.concentration-room': { quantum: 180, hash: '8fa9e3df25108bbf6437970bf08d924e86dd48d02bb70d1ba3a7e0f1c86e1e59' },
  'corebump.pack.rhde': { quantum: 180, hash: 'f89a72ea7981a0ce091da1662e58cdf2ff5a35f1463d2b7af31086939aad3635' },
  'corebump.pack.240p-test-suite': { quantum: 180, hash: '1b02e24dddb473d781a9fb3b9fbf1aed264cc9ea0f0e5d60aaf2c5cb7a8c6c65' },
};

test('visual: pack roms render multi-frame without blank/alternating corruption', () => {
  const nes = HOMEBREW_PACK.filter((entry) => entry.coreId === 'corebump.nes');
  assert.equal(nes.length, 5);
  for (const entry of nes) {
    const core = new NesCore();
    core.loadMedia(entry.bytes);
    const frames = captureFrames(core, 200);
    const report = analyzeFrames(frames, { width: W, warmup: 60 });
    assert.deepEqual(report.blank, [], `${entry.id}: no blank frames after warmup`);
    assert.deepEqual(
      report.alternating, [],
      `${entry.id}: no alternating-frame corruption signature`,
    );
    assert.ok(report.unique >= 1, `${entry.id}: frames captured`);
    // boundary phase stays bounded near frame start: the drift
    // regression walked scanline 13+ by quantum 900 and grew
    // without bound.
    const state = core.getState();
    assert.ok(
      state.scanline <= 1,
      `${entry.id}: quantum boundary phase bounded (scanline ${state.scanline})`,
    );
    const reference = REFERENCE[entry.id];
    assert.equal(
      frameHash(frames[reference.quantum]), reference.hash,
      `${entry.id}: reference frame at quantum ${reference.quantum} `
      + `(core v${NES_CORE_VERSION})`,
    );
  }
});

test('visual: static pack scenes are frame-stable, hud region included', () => {
  for (const id of ['corebump.pack.thwaite', 'corebump.pack.concentration-room']) {
    const entry = HOMEBREW_PACK.find((candidate) => candidate.id === id);
    const core = new NesCore();
    core.loadMedia(entry.bytes);
    const frames = captureFrames(core, 160);
    const report = analyzeFrames(frames, { width: W, warmup: 100 });
    assert.equal(report.unique, 1, `${id}: static scene, one unique frame`);
    assert.equal(
      new Set(report.hudHashes.slice(100)).size, 1,
      `${id}: hud/text region stable across frames`,
    );
  }
});

// synthetic scroll scene: nametables filled with distinct solid
// tiles (page0 tile3 -> palette 0x30, page1 tile1 -> 0x16 under
// vertical mirroring after all four tables are written), scroll
// x=128 y=120 set in nmi. expected screen: left half 0x30, right
// half 0x16, every row, no backdrop band, stable across frames.
function scrollRom(mode, vertical = true) {
  const prog = assemble6502(0x8000, (e) => {
    e.label('reset');
    e.b(0x78, 0xd8, 0xa2, 0xff, 0x9a);
    e.label('w1'); e.b(0x2c, 0x02, 0x20); e.branch(0x10, 'w1');
    e.label('w2'); e.b(0x2c, 0x02, 0x20); e.branch(0x10, 'w2');
    e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
    for (const p of [0x0f, 0x16, 0x2a, 0x30]) e.b(0xa9, p, 0x8d, 0x07, 0x20);
    for (const [hi, tile] of [[0x20, 1], [0x24, 2], [0x28, 3], [0x2c, 1]]) {
      e.b(0xa9, hi, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
      for (const tag of ['f', 'h', 'i']) {
        e.b(0xa2, 0x00);
        e.label(tag + hi);
        e.b(0xa9, tile, 0x8d, 0x07, 0x20, 0xe8);
        e.branch(0xd0, tag + hi);
      }
      e.b(0xa2, 0x00);
      e.label('g' + hi);
      e.b(0xa9, tile, 0x8d, 0x07, 0x20, 0xe8, 0xe0, 0xc0);
      e.branch(0xd0, 'g' + hi);
      e.b(0xa2, 0x40);
      e.label('a' + hi);
      e.b(0xa9, 0x00, 0x8d, 0x07, 0x20, 0xca);
      e.branch(0xd0, 'a' + hi);
    }
    e.b(0xa9, 0x90, 0x8d, 0x00, 0x20);
    e.b(0xa9, 0x0a, 0x8d, 0x01, 0x20);
    e.park();
    e.label('nmi');
    if (mode === '2005') {
      e.b(0xa9, 128, 0x8d, 0x05, 0x20, 0xa9, 120, 0x8d, 0x05, 0x20);
    } else {
      e.b(0xa9, 0x01, 0x8d, 0x06, 0x20, 0xa9, 128, 0x8d, 0x05, 0x20,
        0xa9, 120, 0x8d, 0x05, 0x20, 0xa9, 0xf0, 0x8d, 0x06, 0x20);
    }
    e.b(0x40);
  });
  const chrWrites = [];
  for (const base of [0, 0x1000]) {
    for (const [tile, lo, hi] of [[1, 0xff, 0], [2, 0, 0xff], [3, 0xff, 0xff]]) {
      chrWrites.push({ offset: base + tile * 16, bytes: new Uint8Array(8).fill(lo) });
      chrWrites.push({ offset: base + tile * 16 + 8, bytes: new Uint8Array(8).fill(hi) });
    }
  }
  return makeNesImage({
    mapper: 0, prgUnits: 2, chrUnits: 1, vertical,
    prgWrites: [{ offset: 0, bytes: prog.bytes }],
    chrWrites,
    vectors: { nmi: prog.labels.nmi, reset: prog.labels.reset, irq: prog.labels.reset },
  });
}

test('visual: synthetic scroll x/y + mirroring quadrants, stable across frames', () => {
  for (const mode of ['2005', 'seq']) {
    const core = new NesCore();
    core.loadMedia(scrollRom(mode));
    const frames = captureFrames(core, 60);
    const report = analyzeFrames(frames, { width: W, warmup: 30 });
    assert.deepEqual(report.blank, [], `${mode}: no blank`);
    assert.equal(report.unique, 1, `${mode}: scrolled scene stable`);
    const px = frames[59];
    for (const y of [0, 40, 80, 120, 160, 200, 239]) {
      assert.equal(px[y * W + 0], 0x30, `${mode} row ${y} left`);
      assert.equal(px[y * W + 127], 0x30, `${mode} row ${y} left edge`);
      assert.equal(px[y * W + 128], 0x16, `${mode} row ${y} right`);
      assert.equal(px[y * W + 255], 0x16, `${mode} row ${y} right edge`);
    }
  }
  const core = new NesCore();
  core.loadMedia(scrollRom('2005', false));
  const frames = captureFrames(core, 60);
  const px = frames[59];
  assert.equal(px[0], 0x2a, 'horizontal mirroring left');
  assert.equal(px[128], 0x2a, 'horizontal mirroring right (same page)');
});

test('visual: chr banking switch is detected as alternation; static bank is stable', () => {
  function cnromRom(toggle) {
    const prog = assemble6502(0x8000, (e) => {
      e.label('reset');
      e.b(0x78, 0xd8, 0xa2, 0xff, 0x9a);
      e.label('w1'); e.b(0x2c, 0x02, 0x20); e.branch(0x10, 'w1');
      e.label('w2'); e.b(0x2c, 0x02, 0x20); e.branch(0x10, 'w2');
      e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
      for (const p of [0x0f, 0x16, 0x2a, 0x30]) e.b(0xa9, p, 0x8d, 0x07, 0x20);
      e.b(0xa9, 0x20, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
      for (const tag of ['f', 'h', 'i']) {
        e.b(0xa2, 0x00);
        e.label(tag);
        e.b(0xa9, 0x01, 0x8d, 0x07, 0x20, 0xe8);
        e.branch(0xd0, tag);
      }
      e.b(0xa2, 0x00);
      e.label('g');
      e.b(0xa9, 0x01, 0x8d, 0x07, 0x20, 0xe8, 0xe0, 0xc0);
      e.branch(0xd0, 'g');
      e.b(0xa2, 0x40);
      e.label('a');
      e.b(0xa9, 0x00, 0x8d, 0x07, 0x20, 0xca);
      e.branch(0xd0, 'a');
      e.b(0xa9, 0x80, 0x8d, 0x00, 0x20);
      e.b(0xa9, 0x0a, 0x8d, 0x01, 0x20);
      e.b(0xa9, 0x00, 0x8d, 0x05, 0x20, 0x8d, 0x05, 0x20);
      e.park();
      e.label('nmi');
      if (toggle) e.b(0xa5, 0x10, 0x49, 0x01, 0x85, 0x10, 0x8d, 0x00, 0x80);
      e.b(0xa9, 0x00, 0x8d, 0x05, 0x20, 0x8d, 0x05, 0x20);
      e.b(0x40);
    });
    const chrWrites = [
      { offset: 16, bytes: new Uint8Array(8).fill(0xff) },
      { offset: 8192 + 16, bytes: new Uint8Array(8).fill(0xff) },
      { offset: 8192 + 24, bytes: new Uint8Array(8).fill(0xff) },
    ];
    return makeNesImage({
      mapper: 3, prgUnits: 2, chrUnits: 2,
      prgWrites: [{ offset: 0, bytes: prog.bytes }],
      chrWrites,
      vectors: { nmi: prog.labels.nmi, reset: prog.labels.reset, irq: prog.labels.reset },
    });
  }
  const toggling = new NesCore();
  toggling.loadMedia(cnromRom(true));
  const toggleReport = analyzeFrames(captureFrames(toggling, 60), { width: W, warmup: 30 });
  assert.ok(toggleReport.alternating.length >= 1,
    'detector fires on per-frame chr bank alternation');
  const still = new NesCore();
  still.loadMedia(cnromRom(false));
  const stillReport = analyzeFrames(captureFrames(still, 60), { width: W, warmup: 30 });
  assert.deepEqual(stillReport.alternating, [], 'static chr bank: no alternation');
  assert.equal(stillReport.unique, 1, 'static chr bank: stable frame');
});
