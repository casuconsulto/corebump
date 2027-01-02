// gbc visual acceptance (oz 2027-01-01, pokemon gold intro
// partial + start black screen; user rom not fetched/held):
// synthetic window/attribute/priority scenes rendered across
// several frames, plus documented hdma quirks (pan docs vdma:
// starting hdma during hblank immediately copies first block;
// starting while lcd off immediately copies one block and no
// more until lcd on; transfers cannot occur while cpu halted)
// and the window y condition (pan docs window: y condition set
// only when wy == ly at beginning of a scanline, cleared at
// vblank; on gbc clearing lcdc bit5 resets it).

import assert from 'node:assert/strict';
import test from 'node:test';

import { GameboyCore } from '../src/gameboy-core.js';
import { gameboyMaskToValues } from '../src/input.js';
import { assembleGameboy, makeGameboyImage } from '../tools/make-gameboy-fixture.mjs';
import { analyzeFrames } from './visual-harness.mjs';

const PARK = [0x18, 0xfe];

function gbcCore(code = [], options = {}) {
  const core = new GameboyCore({ system: 'cgb' });
  core.loadMedia(makeGameboyImage({
    type: options.type ?? 0x00,
    ramSizeCode: options.ramSizeCode ?? 0,
    title: 'VISUAL',
    code: [...code, ...PARK],
    vectors: options.vectors ?? {},
    colorFlag: options.colorFlag ?? 0x80,
  }), { persistentBytes: options.persistentBytes });
  return core;
}

function runQuanta(core, count, mask = 0) {
  const frames = [];
  for (let q = 0; q < count; q += 1) {
    core.setInputs('joypad', gameboyMaskToValues(mask));
    frames.push(core.runQuantum().video.pixels);
  }
  return frames;
}

function setBgPalette(core, palette, colors) {
  core.pokeMemory(0xff68, 0x80 | (palette * 8));
  for (const color of colors) {
    core.pokeMemory(0xff69, color & 0xff);
    core.pokeMemory(0xff69, (color >> 8) & 0x7f);
  }
}

function solidTile(core, tile, colorIndex, bank = 0) {
  core.pokeMemory(0xff4f, bank);
  for (let row = 0; row < 8; row += 1) {
    core.pokeMemory(0x8000 + tile * 16 + row * 2,
      (colorIndex & 1) !== 0 ? 0xff : 0x00);
    core.pokeMemory(0x8000 + tile * 16 + row * 2 + 1,
      (colorIndex & 2) !== 0 ? 0xff : 0x00);
  }
  core.pokeMemory(0xff4f, 0);
}

test('visual: window split + bg attributes + sprite priority stable across frames', () => {
  const core = gbcCore();
  core.pokeMemory(0xff40, 0x00); // lcd off for setup
  setBgPalette(core, 0, [0x7fff, 0x001f, 0x03e0, 0x7c00]); // white red green blue
  setBgPalette(core, 1, [0x7fff, 0x7c00, 0x03e0, 0x001f]);
  core.pokeMemory(0xff6a, 0x80);
  for (const color of [0x7fff, 0x03ff, 0x7c00, 0x001f]) {
    core.pokeMemory(0xff6b, color & 0xff);
    core.pokeMemory(0xff6b, (color >> 8) & 0x7f);
  }
  solidTile(core, 1, 1); // bg red via palette0
  solidTile(core, 2, 2); // window green/blue by palette
  // bg map 0x9800 tile1 everywhere; window map 0x9c00 tile2.
  for (let cell = 0; cell < 1024; cell += 1) {
    core.pokeMemory(0x9800 + cell, 1);
    core.pokeMemory(0x9c00 + cell, 2);
  }
  // window attributes palette1 (bank1 map), bg attributes
  // priority bit on first bg row cells.
  core.pokeMemory(0xff4f, 1);
  for (let cell = 0; cell < 1024; cell += 1) {
    core.pokeMemory(0x9c00 + cell, 0x01);
    core.pokeMemory(0x9800 + cell, cell < 32 ? 0x80 : 0x00);
  }
  core.pokeMemory(0xff4f, 0);
  // sprite tile3 color1 at (8,16) screen (0,0); oam writable lcd off.
  solidTile(core, 3, 1);
  core.pokeMemory(0xfe00, 16);
  core.pokeMemory(0xfe01, 8);
  core.pokeMemory(0xfe02, 3);
  core.pokeMemory(0xfe03, 0x00);
  core.pokeMemory(0xff4a, 72); // wy: window bottom half
  core.pokeMemory(0xff4b, 7); // wx: full width
  // lcd on, bg+window+sprites, window map 9c00, unsigned tiles.
  core.pokeMemory(0xff40, 0xf3);
  const frames = runQuanta(core, 12);
  const analysis = analyzeFrames(frames, { width: 160, warmup: 2 });
  assert.deepEqual(analysis.blank, []);
  assert.deepEqual(analysis.alternating, []);
  const frame = frames.at(-1);
  // sprite loses to bg priority attribute row0: red, not yellow.
  assert.equal(frame[0], 0x001f);
  // bg above window: red.
  assert.equal(frame[40 * 160 + 80], 0x001f);
  // window bottom: tile2 color2 via palette1 = green.
  assert.equal(frame[100 * 160 + 80], 0x03e0);
});

test('visual: wy written below current ly mid-frame does not summon window', () => {
  const core = gbcCore();
  core.pokeMemory(0xff40, 0x00);
  setBgPalette(core, 0, [0x7fff, 0x001f, 0x03e0, 0x7c00]);
  solidTile(core, 1, 1);
  solidTile(core, 2, 3);
  for (let cell = 0; cell < 1024; cell += 1) {
    core.pokeMemory(0x9800 + cell, 1);
    core.pokeMemory(0x9c00 + cell, 2);
  }
  core.pokeMemory(0xff4a, 200); // wy offscreen: no y condition
  core.pokeMemory(0xff4b, 7);
  core.pokeMemory(0xff40, 0xf3);
  // advance to ly 80, then write wy=40 (already passed): window
  // must not appear this frame (y condition never triggered).
  core.beginQuantum();
  while (core.state.ly < 80) core.advanceQuantum(1);
  core.pokeMemory(0xff4a, 40);
  let result;
  do { result = core.advanceQuantum(100000); } while (!result.done);
  const frame = result.frame.video.pixels;
  assert.equal(frame[100 * 160 + 80], 0x001f, 'bg red, window not summoned');
  // next frame wy=40 triggers at ly40: window blue below.
  const next = runQuanta(core, 2).at(-1);
  assert.equal(next[20 * 160 + 80], 0x001f);
  assert.equal(next[100 * 160 + 80], 0x7c00);
});

function armHdma(core, blocks) {
  for (let index = 0; index < blocks * 16; index += 1) {
    core.pokeMemory(0xc100 + index, (0xa0 + index) & 0xff);
  }
  core.pokeMemory(0xff51, 0xc1); core.pokeMemory(0xff52, 0x00);
  core.pokeMemory(0xff53, 0x00); core.pokeMemory(0xff54, 0x00);
  core.pokeMemory(0xff55, 0x80 | (blocks - 1));
}

test('hdma: arming during hblank copies first block same line', () => {
  const core = gbcCore();
  core.beginQuantum();
  while (!(core.state.ly === 10 && core.state.mode === 0)) {
    core.advanceQuantum(1);
  }
  armHdma(core, 4);
  // first block lands within this hblank, before ly advances.
  while (core.state.ly === 10) core.advanceQuantum(1);
  assert.equal(core.state.cgb.vramDma.remaining, 3);
  assert.equal(core.state.vram[0], 0xa0);
});

test('hdma: arming with lcd off copies exactly one block', () => {
  const core = gbcCore();
  core.pokeMemory(0xff40, 0x00);
  armHdma(core, 2);
  runQuanta(core, 1);
  assert.equal(core.state.cgb.vramDma.remaining, 1);
  assert.equal(core.state.vram[0], 0xa0);
  assert.equal(core.state.vram[16], 0x00);
  core.pokeMemory(0xff40, 0x91);
  runQuanta(core, 1);
  assert.equal(core.state.cgb.vramDma.active, false);
  assert.equal(core.state.vram[16], 0xb0);
});

test('hdma: no transfer while cpu halted, resumes on wake', () => {
  // ei; halt; park. vblank interrupt wakes.
  const core = gbcCore([0x3e, 0x00, 0xe0, 0x0f, 0x3e, 0x01, 0xea, 0xff, 0xff, 0xfb, 0x76], { vectors: { 0x40: [0xd9] } });
  armHdma(core, 8);
  runQuanta(core, 1);
  // transfer may progress before halt executes (first lines);
  // once halted for the frame body it must not complete early:
  // 8 blocks need 8 hblanks, halt spans most of frame, so after
  // one quantum from load it cannot be done if halt held it.
  assert.equal(core.state.cgb.vramDma.active, true);
  runQuanta(core, 10);
  assert.equal(core.state.cgb.vramDma.active, false);
  assert.equal(core.state.vram[0], 0xa0);
});

// deeper synthetic boot/title/menu-shaped scenes (oz 2027-01-01,
// gold still black after the window fix): palette copies that
// stray into mode 3, gdma into mode 3, hdma armed in vblank
// while the cpu halts between vblanks, a stat hblank palette
// raster, and start press -> window menu.
test('palette copy straying into mode 3 keeps byte alignment', () => {
  const core = gbcCore();
  core.beginQuantum();
  while (!(core.state.ly === 10 && core.state.mode === 3)) {
    core.advanceQuantum(1);
  }
  // 8 palette bytes written starting in mode 3: blocked bytes
  // still advance the index, so bytes landing after mode 3 keep
  // their intended slots instead of shifting.
  core.pokeMemory(0xff68, 0x80);
  for (let index = 0; index < 8; index += 1) {
    core.pokeMemory(0xff69, 0x10 + index);
    core.advanceQuantum(10); // 40 dots per write: crosses into mode 0
  }
  assert.equal(core.readMemory(0xff68), 0xc8);
  const ram = core.state.cgb.bgPaletteRam;
  // mode-3 bytes blocked, tail bytes landed in their own slots.
  assert.equal(ram[0], 0xff);
  assert.equal(ram[5], 0x15);
  assert.equal(ram[7], 0x17);
});

test('gdma blocks landing in mode 3 fail writes, transfer completes', () => {
  const core = gbcCore();
  for (let index = 0; index < 32; index += 1) {
    core.pokeMemory(0xc100 + index, 0xa0 + index);
  }
  core.beginQuantum();
  while (!(core.state.ly === 10 && core.state.mode === 3
    && core.state.dot < 140)) {
    core.advanceQuantum(1);
  }
  core.pokeMemory(0xff51, 0xc1); core.pokeMemory(0xff52, 0x00);
  core.pokeMemory(0xff53, 0x00); core.pokeMemory(0xff54, 0x00);
  core.pokeMemory(0xff55, 0x01); // gdma 2 blocks, both land in mode 3
  while (!core.advanceQuantum(100000).done) { /* finish */ }
  assert.equal(core.state.cgb.vramDma.active, false);
  assert.equal(core.readMemory(0xff55), 0xff);
  assert.equal(core.state.vram[0], 0x00);
  assert.equal(core.state.vram[16], 0x00);
});

// known-issue pin, not design: a hblank trigger latched while
// halted copies one block on wake, so a halt-per-frame loop
// leaks one block per frame. whether hardware latches or
// misses the trigger is unverified; this pins current behavior
// so a change is deliberate, and the leak is named in the
// accuracy declaration.
test('hdma armed in vblank with cpu halting leaks one block per frame', () => {
  const { bytes, labels } = assembleGameboy([
    [0x3e, 0x01, 0xea, 0xff, 0xff, 0xfb], // ie vblank, ei
    { label: 'wait' }, [0x76], { jr: 'wait' }, // halt loop
    { label: 'handler' }, [0xd9],
  ]);
  const core = gbcCore([...bytes], { vectors: { 0x40: labels.handler } });
  runQuanta(core, 2);
  core.beginQuantum();
  while (core.state.ly < 150) core.advanceQuantum(1);
  armHdma(core, 4);
  while (!core.advanceQuantum(100000).done) { /* finish */ }
  runQuanta(core, 6);
  assert.equal(core.state.cgb.vramDma.active, false);
  assert.equal(core.state.vram[0], 0xa0);
  assert.equal(core.state.vram[48], 0xd0);
});

test('stat hblank interrupt palette raster recolors following lines', () => {
  const { bytes, labels } = assembleGameboy([
    [0x3e, 0x02, 0xea, 0xff, 0xff], // ie stat
    [0x3e, 0x08, 0xe0, 0x41], // stat mode0 interrupt enable
    [0xfb], // ei
    { label: 'park' }, { jr: 'park' },
    { label: 'handler' },
    // bcps palette0 color1 auto-increment, write green 0x03e0.
    [0xf5, 0x3e, 0x82, 0xe0, 0x68, 0x3e, 0xe0, 0xe0, 0x69,
      0x3e, 0x03, 0xe0, 0x69, 0xf1, 0xd9],
  ]);
  const core = gbcCore([...bytes], { vectors: { 0x48: labels.handler } });
  core.pokeMemory(0xff40, 0x00);
  setBgPalette(core, 0, [0x7fff, 0x001f, 0x03e0, 0x7c00]);
  solidTile(core, 1, 1);
  for (let cell = 0; cell < 1024; cell += 1) core.pokeMemory(0x9800 + cell, 1);
  core.pokeMemory(0xff40, 0x91);
  const frames = runQuanta(core, 4);
  const frame = frames.at(-1);
  // handler ran in line 0 hblank of an early frame, so by the
  // last frame every line is green; uniform green is the
  // recolored scene, so stability is the check, not blankness.
  assert.deepEqual([...frames.at(-1)], [...frames.at(-2)]);
  assert.equal(frame[10 * 160 + 80], 0x03e0);
  assert.equal(frame[100 * 160 + 80], 0x03e0);
});

test('start press opens window menu over title scene', () => {
  // poll joypad button group for start (bit3 low), then enable
  // window full-screen and park.
  const { bytes } = assembleGameboy([
    [0x3e, 0x10, 0xe0, 0x00], // select buttons
    { label: 'poll' },
    [0xf0, 0x00, 0xe6, 0x08], // start bit
    { jr: 'poll', opcode: 0x20 }, // jr nz: not pressed
    [0x3e, 0xf1, 0xe0, 0x40], // lcd on, window on, bg on
    { label: 'park' }, { jr: 'park' },
  ]);
  const core = gbcCore([...bytes]);
  core.pokeMemory(0xff40, 0x00);
  setBgPalette(core, 0, [0x7fff, 0x001f, 0x03e0, 0x7c00]);
  solidTile(core, 1, 1); // title red
  solidTile(core, 2, 3); // menu blue
  for (let cell = 0; cell < 1024; cell += 1) {
    core.pokeMemory(0x9800 + cell, 1);
    core.pokeMemory(0x9c00 + cell, 2);
  }
  core.pokeMemory(0xff4a, 0); // wy 0
  core.pokeMemory(0xff4b, 7); // wx 7
  core.pokeMemory(0xff40, 0x91); // title: bg only, window map 9c00 bit6
  core.pokeMemory(0xff40, 0xd1);
  const title = runQuanta(core, 3).at(-1);
  assert.equal(title[80 * 160 + 80], 0x001f);
  const menu = runQuanta(core, 3, 0x40).at(-1); // start held
  assert.equal(menu[80 * 160 + 80], 0x7c00);
  assert.equal(menu[10 * 160 + 80], 0x7c00);
});

test('stat mode2 enable alone does not hold line through vblank', () => {
  const core = gbcCore();
  runQuanta(core, 2);
  core.beginQuantum();
  while (core.state.ly < 150) core.advanceQuantum(1);
  core.pokeMemory(0xff41, 0x20); // mode2 enable, written mid-vblank
  assert.equal(core.state.ifBits & 0x02, 0);
  while (!core.advanceQuantum(100000).done) { /* finish */ }
  // lyc=0 coincidence is not enabled; mode2 at line0 next frame
  // raises exactly through the mode2 source.
  core.beginQuantum();
  while (!(core.state.ly === 0 && core.state.mode === 2)) {
    core.advanceQuantum(1);
  }
  assert.equal(core.state.ifBits & 0x02, 0x02);
  while (!core.advanceQuantum(100000).done) { /* finish */ }
});
