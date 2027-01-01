// snes visual + region acceptance (oz 2027-01-01): a usa cartridge
// showed the wrong-region screen because stat78 bit 4 was inverted
// (hardware: 0 = ntsc, 1 = pal; this core is ntsc-only and pal
// cartridges are refused at load, so bit 4 must read 0). synthetic
// program branches on the bit exactly like a region check and paints
// the backdrop green for ntsc / red for pal; frames are checked
// across quanta with the visual harness, not single-frame.

import assert from 'node:assert/strict';
import test from 'node:test';

import { SnesCore } from '../src/snes-core.js';
import { SNES_FIXTURE_ROM_BYTES } from '../fixtures/snes-fixture-rom.js';
import { assemble65816, makeLoromImage } from '../tools/make-snes-fixture.mjs';
import { analyzeFrames, captureFrames } from './visual-harness.mjs';

const PROLOGUE = [
  0x78, 0x18, 0xfb, 0xc2, 0x30, 0xa2, 0xff, 0x1f, 0x9a,
  0xa9, 0x00, 0x00, 0x5b, 0xe2, 0x20,
];

function regionCore(region) {
  const program = assemble65816(0x8000, (e) => {
    e.data(PROLOGUE);
    e.b(0xad, 0x3f, 0x21); // lda $213f stat78
    e.b(0x8d, 0x00, 0x02); // sta $0200
    e.b(0x29, 0x10); // and #$10 region bit
    e.b(0xd0, 0x0a); // bne pal (skip green setup)
    // ntsc: backdrop green $03e0
    e.b(0xa9, 0x00); e.b(0x8d, 0x21, 0x21);
    e.b(0xa9, 0xe0); e.b(0x8d, 0x22, 0x21);
    e.b(0xa9, 0x03); e.b(0x8d, 0x22, 0x21);
    e.b(0x80, 0x0a); // bra done
    // pal: backdrop red $001f
    e.b(0xa9, 0x00); e.b(0x8d, 0x21, 0x21);
    e.b(0xa9, 0x1f); e.b(0x8d, 0x22, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x22, 0x21);
    // done: screen on full brightness, park
    e.b(0xa9, 0x0f); e.b(0x8d, 0x00, 0x21);
    e.label('park'); e.b(0x80, 0xfe);
  });
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(program.bytes, {
    region,
    vectors: { reset: 0x8000, nmi: program.labels.park, irq: program.labels.park },
  }));
  return core;
}

test('region: stat78 bit4 reads ntsc (0) for japan/usa/canada headers', () => {
  for (const region of [0, 1, 14, 15]) {
    const core = regionCore(region);
    const frames = captureFrames(core, 12);
    const analysis = analyzeFrames(frames, { width: 256, warmup: 2 });
    assert.deepEqual(analysis.blank, [], `region ${region} blank frames`);
    assert.deepEqual(analysis.alternating, [], `region ${region} alternating`);
    const px = frames.at(-1);
    const [r, g, b] = [px[0], px[1], px[2]];
    assert.ok(g > r && g > b, `region ${region} backdrop green (ntsc branch), got ${r},${g},${b}`);
    assert.equal(analysis.unique, 1, `region ${region} stable across frames`);
  }
});

test('region: pal headers refused by name, never run as ntsc', () => {
  assert.throws(() => regionCore(2), /pal-region-cartridge/);
});

test('visual: bundled snes fixture multi-frame stable, no blank/alternating', () => {
  const core = new SnesCore();
  core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  const frames = captureFrames(core, 120);
  const analysis = analyzeFrames(frames, { width: 256, warmup: 10 });
  assert.deepEqual(analysis.blank, []);
  assert.deepEqual(analysis.alternating, []);
  assert.ok(analysis.unique >= 1);
});

test('boot sequence: dma upload, nmi, auto-joy, spc signature, stable frames', () => {
  const program = assemble65816(0x8000, (e) => {
    e.data(PROLOGUE);
    const lda = (v) => e.b(0xa9, v);
    const sta = (a) => e.b(0x8d, a & 0xff, a >> 8);
    lda(0x8f); sta(0x2100); // forced blank
    e.b(0xad, 0x40, 0x21); sta(0x0202); // spc signature low
    e.b(0xad, 0x41, 0x21); sta(0x0203);
    const dma = (mode, bbad, label, len) => {
      lda(mode); sta(0x4300); lda(bbad); sta(0x4301);
      e.abs(0xa2, label); e.b(0x8e, 0x02, 0x43); // ldx #label; stx $4302
      lda(0x00); sta(0x4304);
      lda(len & 0xff); sta(0x4305); lda(len >> 8); sta(0x4306);
      lda(0x01); sta(0x420b);
    };
    lda(0x80); sta(0x2115); lda(0x00); sta(0x2116); sta(0x2117);
    dma(0x01, 0x18, 'tiles', 32);
    lda(0x00); sta(0x2116); lda(0x04); sta(0x2117);
    dma(0x01, 0x18, 'tilemap', 2048);
    lda(0x00); sta(0x2121);
    dma(0x00, 0x22, 'palette', 8);
    lda(0x01); sta(0x2105); // bgmode 1
    lda(0x04); sta(0x2107); // bg1 tilemap $0400
    lda(0x00); sta(0x210b); // bg1 tiles $0000
    lda(0x01); sta(0x212c); // tm bg1
    lda(0x0f); sta(0x2100);
    lda(0x81); sta(0x4200); // nmi + auto-joy
    e.b(0x58);
    e.label('wait'); e.b(0xcb); e.branch(0x80, 'wait');
    e.label('nmi');
    e.b(0xee, 0x00, 0x02); // inc $0200
    e.b(0xad, 0x18, 0x42); sta(0x0201); // joy1 auto low
    e.b(0xad, 0x10, 0x42); // ack nmi
    e.b(0x40);
    e.label('tiles'); e.data(new Array(16).fill(0xff).concat(new Array(16).fill(0x00)));
    e.label('palette'); e.data([0x00, 0x00, 0xff, 0x7f, 0x1f, 0x00, 0xe0, 0x03]);
    e.label('tilemap'); e.data(new Array(2048).fill(0x00));
  });
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(program.bytes, {
    region: 1,
    vectors: { reset: 0x8000, nmi: program.labels.nmi, irq: program.labels.wait },
  }));
  const frames = captureFrames(core, 30);
  const analysis = analyzeFrames(frames, { width: 256, warmup: 5 });
  assert.deepEqual(analysis.blank, []);
  assert.deepEqual(analysis.alternating, []);
  assert.equal(analysis.unique, 1, 'boot scene stable across frames');
  const state = core.getState();
  const wram = Buffer.from(state.wram, 'base64');
  assert.ok(wram[0x0200] >= 20, `nmi count ${wram[0x0200]}`);
  assert.equal(wram[0x0202], 0xaa, 'spc ipl signature low');
  assert.equal(wram[0x0203], 0xbb, 'spc ipl signature high');
});

test('tilemap screens: 64-wide/64-high maps read 32x32 screen blocks', () => {
  // hardware tilemaps compose 32x32 screens (right/lower screen at
  // +$400 words), not one linear stride. a linear read garbles
  // tiles and palettes on any map larger than 32x32 (dkc2 title).
  const cases = [
    { sc: 0x05, h: 256, v: 0, blocks: [1, 2] },
    { sc: 0x06, h: 0, v: 256, blocks: [1, 2] },
    { sc: 0x07, h: 256, v: 256, blocks: [1, 1, 1, 2] },
  ];
  for (const { sc, h, v, blocks } of cases) {
    const tilemap = [];
    for (const tile of blocks) {
      for (let index = 0; index < 1024; index += 1) tilemap.push(tile, 0x00);
    }
    const program = assemble65816(0x8000, (e) => {
      e.data(PROLOGUE);
      const lda = (value) => e.b(0xa9, value);
      const sta = (address) => e.b(0x8d, address & 0xff, address >> 8);
      const dma = (mode, bbad, label, len) => {
        lda(mode); sta(0x4300); lda(bbad); sta(0x4301);
        e.abs(0xa2, label); e.b(0x8e, 0x02, 0x43);
        lda(0x00); sta(0x4304);
        lda(len & 0xff); sta(0x4305); lda(len >> 8); sta(0x4306);
        lda(0x01); sta(0x420b);
      };
      lda(0x8f); sta(0x2100);
      lda(0x80); sta(0x2115); lda(0x00); sta(0x2116); sta(0x2117);
      dma(0x01, 0x18, 'tiles', 96);
      lda(0x00); sta(0x2116); lda(0x04); sta(0x2117);
      dma(0x01, 0x18, 'tilemap', tilemap.length);
      lda(0x00); sta(0x2121);
      dma(0x00, 0x22, 'palette', 8);
      lda(0x01); sta(0x2105);
      lda(sc); sta(0x2107); // bg1 map $0400, size in low bits
      lda(0x00); sta(0x210b);
      lda(h & 0xff); sta(0x210d); lda(h >> 8); sta(0x210d);
      lda(v & 0xff); sta(0x210e); lda(v >> 8); sta(0x210e);
      lda(0x01); sta(0x212c);
      lda(0x0f); sta(0x2100);
      e.label('park'); e.b(0x80, 0xfe);
      e.label('tiles');
      e.data(new Array(32).fill(0x00));
      // 4bpp: planes 0/1 interleaved first 16 bytes, planes 2/3 next
      e.data(Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 0xff : 0x00))
        .concat(new Array(16).fill(0x00)));
      e.data(Array.from({ length: 16 }, (_, i) => (i % 2 === 1 ? 0xff : 0x00))
        .concat(new Array(16).fill(0x00)));
      e.label('palette'); e.data([0x00, 0x00, 0x1f, 0x00, 0xe0, 0x03, 0xff, 0x7f]);
      e.label('tilemap'); e.data(tilemap);
    });
    const core = new SnesCore();
    core.loadMedia(makeLoromImage(program.bytes, {
      region: 1,
      vectors: { reset: 0x8000, nmi: program.labels.park, irq: program.labels.park },
    }));
    const frames = captureFrames(core, 12);
    const analysis = analyzeFrames(frames, { width: 256, warmup: 2 });
    // solid green scene: harness calls uniform frames blank, so
    // exact pixel color below is the assertion, not blank list.
    assert.equal(analysis.unique, 1, `sc ${sc} stable`);
    const px = frames.at(-1);
    const [r, g, b] = [px[0], px[1], px[2]];
    assert.ok(g > r && g > b, `sc ${sc} far screen green tile2, got ${r},${g},${b}`);
    const mid = (112 * 256 + 128) * 3;
    assert.ok(px[mid + 1] > px[mid], `sc ${sc} center green`);
  }
});
