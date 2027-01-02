// game boy color core tests: hand-authored programs and header
// mutations against docs/gameboy-color-behavioral-spec.md v1
// acceptance list, asserted on registers, memory, emitted bgr555
// frames, and audio. no copyrighted roms; images are built with a
// computed header checksum and a zeroed logo area.

import assert from 'node:assert/strict';
import test from 'node:test';

import { base64ToBytes, sha256Hex } from '../src/hash.js';
import { GameboyCore, inspectGameboyColorCartridge } from '../src/gameboy-core.js';
import { gameboyMaskToValues } from '../src/input.js';
import {
  GAMEBOY_COLOR_FIXTURE_ADDRESSES,
  GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
} from '../fixtures/gameboy-color-fixture-rom.js';
import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import {
  assembleGameboy,
  makeGameboyImage,
} from '../tools/make-gameboy-fixture.mjs';
import { buildGameboyColorFixture } from '../tools/make-gameboy-color-fixture.mjs';

const PARK = [0x18, 0xfe];

function gbcCore(code, options = {}) {
  const core = new GameboyCore({ system: 'cgb' });
  const image = options.image ?? makeGameboyImage({
    romSize: options.romSize ?? 32768,
    type: options.type ?? 0x00,
    ramSizeCode: options.ramSizeCode ?? 0,
    title: options.title ?? 'TEST',
    code: [...code, ...PARK],
    vectors: options.vectors ?? {},
    bankMarkers: options.bankMarkers ?? false,
    colorFlag: options.colorFlag ?? 0xc0,
  });
  core.loadMedia(image, { persistentBytes: options.persistentBytes });
  return core;
}

function runQuanta(core, masks) {
  let frame = null;
  for (const mask of masks) {
    core.setInputs('joypad', gameboyMaskToValues(mask));
    frame = core.runQuantum();
  }
  return frame;
}

function wram(core, address) {
  return base64ToBytes(core.getState().wram)[address - 0xc000];
}

function fixChecksum(image) {
  let checksum = 0;
  for (let address = 0x0134; address <= 0x014c; address += 1) {
    checksum = (checksum - image[address] - 1) & 0xff;
  }
  image[0x014d] = checksum;
  return image;
}

test('flag matrix: 0x80/0xc0 cgb mode, others compat; dmg core refuses 0xc0 by name', () => {
  const storeA = [0xea, 0x00, 0xc0]; // ld (0xc000),a
  for (const [flag, expectedA, mode] of [
    [0x80, 0x11, 'cgb'], [0xc0, 0x11, 'cgb'], [0x00, 0x01, 'dmg-compat'],
    [0x81, 0x01, 'dmg-compat'], [0x41, 0x01, 'dmg-compat'],
  ]) {
    const core = gbcCore(storeA, { colorFlag: flag });
    assert.equal(core.cartridge.mode, mode, `flag ${flag}`);
    runQuanta(core, [0]);
    assert.equal(wram(core, 0xc000), expectedA, `flag ${flag} entry a`);
  }
  const dmg = new GameboyCore();
  const colorOnly = makeGameboyImage({ colorFlag: 0xc0, code: PARK });
  assert.throws(() => dmg.loadMedia(colorOnly), /Color only/);
  const enhanced = makeGameboyImage({ colorFlag: 0x80, code: [...storeA, ...PARK] });
  dmg.loadMedia(enhanced);
  runQuanta(dmg, [0]);
  assert.equal(base64ToBytes(dmg.getState().wram)[0], 0x01);
});

test('boot values per mode and grayscale palette defaults', () => {
  const cgb = gbcCore([]);
  const regs = cgb.getState().registers;
  assert.deepEqual(
    [regs.a, regs.f, regs.b, regs.c, regs.d, regs.e, regs.h, regs.l],
    [0x11, 0x80, 0x00, 0x00, 0xff, 0x56, 0x00, 0x0d],
  );
  const io = {
    0xff02: 0x7c, 0xff04: 0x1e, 0xff40: 0x91, 0xff41: 0x86,
    0xff47: 0xff, 0xff48: 0xff, 0xff49: 0xff, 0xff4c: 0x00,
    0xff4d: 0x7e, 0xff4f: 0xfe, 0xff51: 0xff, 0xff55: 0xff,
    0xff56: 0x3f, 0xff68: 0x40, 0xff69: 0xff, 0xff6a: 0x40,
    0xff6b: 0xff, 0xff6c: 0xfe, 0xff70: 0xf9, 0xff72: 0x00,
    0xff74: 0x00, 0xff75: 0x8f, 0xff76: 0x00, 0xff77: 0x00,
  };
  for (const [address, value] of Object.entries(io)) {
    assert.equal(cgb.readMemory(Number(address)), value, `cgb io ${address}`);
  }
  // all 16 palettes hold the grayscale ramp.
  const state = cgb.getState().cgb;
  for (const ram of [state.bgPaletteRam, state.objPaletteRam]) {
    const bytes = base64ToBytes(ram);
    for (let palette = 0; palette < 8; palette += 1) {
      assert.deepEqual(
        [...bytes.slice(palette * 8, palette * 8 + 8)],
        [0xff, 0x7f, 0xb5, 0x56, 0x4a, 0x29, 0x00, 0x00],
      );
    }
  }

  const compat = gbcCore([], { colorFlag: 0x00 });
  const cregs = compat.getState().registers;
  assert.deepEqual(
    [cregs.a, cregs.f, cregs.b, cregs.c, cregs.d, cregs.e, cregs.h, cregs.l],
    [0x01, 0xb0, 0x00, 0x13, 0x00, 0xd8, 0x01, 0x4d],
  );
  const cio = {
    0xff02: 0x7e, 0xff04: 0x1e, 0xff47: 0xfc, 0xff4c: 0x04,
    0xff4d: 0xff, 0xff4f: 0xff, 0xff55: 0xff, 0xff56: 0xff,
    0xff68: 0xff, 0xff69: 0xff, 0xff6a: 0xff, 0xff6b: 0xff,
    0xff6c: 0xff, 0xff70: 0xff, 0xff74: 0xff, 0xff75: 0x8f,
  };
  for (const [address, value] of Object.entries(cio)) {
    assert.equal(compat.readMemory(Number(address)), value, `compat io ${address}`);
  }
});

test('compat lockout and cgb lockout survive writes', () => {
  const compat = gbcCore([], { colorFlag: 0x00 });
  for (const address of [0xff4d, 0xff4f, 0xff55, 0xff56, 0xff68, 0xff69, 0xff6a, 0xff6b, 0xff70]) {
    compat.pokeMemory(address, 0x42);
    assert.equal(compat.readMemory(address), 0xff, `compat ${address.toString(16)}`);
  }
  compat.pokeMemory(0xff4c, 0xff);
  assert.equal(compat.readMemory(0xff4c), 0x04);
  compat.pokeMemory(0xff6c, 0x00);
  assert.equal(compat.readMemory(0xff6c), 0xff);
  assert.equal(compat.readMemory(0xff02) & 0x02, 0x02);

  const cgb = gbcCore([]);
  for (const address of [0xff47, 0xff48, 0xff49]) {
    cgb.pokeMemory(address, 0x1b);
    assert.equal(cgb.readMemory(address), 0xff);
  }
  cgb.pokeMemory(0xff4c, 0xff);
  assert.equal(cgb.readMemory(0xff4c), 0x00);
  cgb.pokeMemory(0xff6c, 0xff);
  assert.equal(cgb.readMemory(0xff6c), 0xfe);
});

test('palette ram round-trip, auto-increment wrap, odd-byte bit 7, mode 3 block', () => {
  const core = gbcCore([]);
  core.pokeMemory(0xff68, 0x80); // bcps index 0 auto-increment
  for (let index = 0; index < 64; index += 1) {
    core.pokeMemory(0xff69, index | 0x80);
  }
  assert.equal(core.readMemory(0xff68), 0xc0); // wrapped to 0, auto set, bit6 reads 1
  const bytes = base64ToBytes(core.getState().cgb.bgPaletteRam);
  for (let index = 0; index < 64; index += 1) {
    assert.equal(bytes[index], (index & 1) === 1 ? index & 0x7f : index | 0x80);
  }
  // no auto-increment: repeated writes hit one byte.
  core.pokeMemory(0xff68, 0x05);
  core.pokeMemory(0xff69, 0x11);
  core.pokeMemory(0xff69, 0x22);
  assert.equal(core.readMemory(0xff68), 0x45);
  assert.equal(base64ToBytes(core.getState().cgb.bgPaletteRam)[5], 0x22);
  // reads never auto-increment (pan docs palettes).
  core.pokeMemory(0xff68, 0x85);
  assert.equal(core.readMemory(0xff69), 0x22);
  assert.equal(core.readMemory(0xff68), 0xc5);

  // mode 3 block: program polls stat for mode 3, writes bcpd, records
  // index; then in mode 0 reads the byte back.
  const { bytes: code } = assembleGameboy([
    { label: 'waitMode3' },
    [0xf0, 0x41, 0xe6, 0x03, 0xfe, 0x03],
    { jr: 'waitMode3', opcode: 0x20 },
    [0x3e, 0x80, 0xe0, 0x68], // bcps 0 auto
    [0x3e, 0x5a, 0xe0, 0x69], // blocked write
    [0xf0, 0x68, 0xea, 0x00, 0xc0], // record bcps (blocked write still increments)
    { label: 'waitMode0' },
    [0xf0, 0x41, 0xe6, 0x03],
    { jr: 'waitMode0', opcode: 0x20 },
    [0x3e, 0x00, 0xe0, 0x68], // index back to byte 0
    [0xf0, 0x69, 0xea, 0x01, 0xc0], // read byte 0 in mode 0
    { label: 'park' }, { jr: 'park' },
  ]);
  const blocked = gbcCore([...code]);
  runQuanta(blocked, [0]);
  assert.equal(wram(blocked, 0xc000), 0xc1); // index advanced despite block
  assert.equal(wram(blocked, 0xc001), 0xff); // boot white low byte, write never landed
});

// scene helper: lcd poked setup at the boundary (mode 2, vram open),
// tile1 row0 has color1 at column 0 only; palettes distinct.
function sceneCore({ colorFlag = 0xc0, lcdc = 0x93 } = {}) {
  const core = gbcCore([], { colorFlag });
  core.pokeMemory(0xff40, 0x00); // lcd off for setup
  // bg pal0: entry0 white, entry1 red; pal1 entry1 green, entry2 blue.
  core.pokeMemory(0xff68, 0x80);
  for (const byte of [0xff, 0x7f, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0x7f, 0xe0, 0x03, 0x00, 0x7c, 0x00, 0x00]) {
    core.pokeMemory(0xff69, byte);
  }
  // obj pal0 entry1 yellow; obj pal1 entry1 cyan.
  core.pokeMemory(0xff6a, 0x80);
  for (const byte of [0xff, 0x7f, 0xff, 0x03, 0x00, 0x00, 0x00, 0x00,
    0xff, 0x7f, 0xe0, 0x7f, 0x00, 0x00, 0x00, 0x00]) {
    core.pokeMemory(0xff6b, byte);
  }
  // tile1: row0 color1 at col0, row7 color2 at col0.
  core.pokeMemory(0x8010, 0x80); core.pokeMemory(0x8011, 0x00);
  core.pokeMemory(0x801e, 0x00); core.pokeMemory(0x801f, 0x80);
  // tile2: solid color1 (sprite/bg filler).
  for (let row = 0; row < 8; row += 1) {
    core.pokeMemory(0x8020 + row * 2, 0xff);
    core.pokeMemory(0x8020 + row * 2 + 1, 0x00);
  }
  core.pokeMemory(0xff40, lcdc);
  return core;
}

test('attribute rendering: palette select, bank 1 data, flips', () => {
  const core = sceneCore();
  core.pokeMemory(0xff40, 0x00);
  // bank1 tile1: row0 color2 at col0.
  core.pokeMemory(0xff4f, 0x01);
  core.pokeMemory(0x8010, 0x00); core.pokeMemory(0x8011, 0x80);
  // attributes: (0,0) pal0, (1,0) xflip, (2,0) yflip, (3,0) pal1, (4,0) bank1
  core.pokeMemory(0x9800, 0x00);
  core.pokeMemory(0x9801, 0x20);
  core.pokeMemory(0x9802, 0x40);
  core.pokeMemory(0x9803, 0x01);
  core.pokeMemory(0x9804, 0x08);
  core.pokeMemory(0xff4f, 0x00);
  for (let cell = 0; cell < 5; cell += 1) core.pokeMemory(0x9800 + cell, 0x01);
  core.pokeMemory(0xff40, 0x93);
  const frame = runQuanta(core, [0]);
  const px = (x, y) => frame.video.pixels[y * 160 + x];
  assert.equal(frame.video.format, 'bgr555-15bit-per-pixel');
  assert.equal(px(0, 0), 0x001f); // pal0 entry1 red
  assert.equal(px(1, 0), 0x7fff);
  assert.equal(px(15, 0), 0x001f); // x-flip mirrors to last column
  assert.equal(px(8, 0), 0x7fff);
  assert.equal(px(16, 7), 0x001f); // y-flip: row0 pattern on row7
  assert.equal(px(16, 0), 0x0000); // y-flip: row7 color2 -> pal0 entry2 black
  assert.equal(px(24, 0), 0x03e0); // pal1 entry1 green
  assert.equal(px(32, 0), 0x0000); // bank1 tile color2 -> pal0 entry2
});

test('cgb priority table rows and sprite oam-order vs compat x-priority', () => {
  // bg tile2 solid color1 pal0 (red); sprite tile2 at (0,0) obj pal0
  // entry1 yellow. vary lcdc bit0, bg attr prio, sprite prio, bg color.
  function priorityCase({ lcdcBit0, bgPrio, objPrio, bgTile }) {
    const core = sceneCore({ lcdc: 0x92 | lcdcBit0 });
    core.pokeMemory(0xff40, 0x00);
    core.pokeMemory(0xff4f, 0x01);
    core.pokeMemory(0x9800, bgPrio ? 0x80 : 0x00);
    core.pokeMemory(0xff4f, 0x00);
    core.pokeMemory(0x9800, bgTile);
    // sprite 0 at y16 x8 tile2
    core.pokeMemory(0xfe00, 16); core.pokeMemory(0xfe01, 8);
    core.pokeMemory(0xfe02, 2); core.pokeMemory(0xfe03, objPrio ? 0x80 : 0x00);
    core.pokeMemory(0xff40, 0x92 | lcdcBit0);
    const frame = runQuanta(core, [0]);
    return frame.video.pixels[0];
  }
  assert.equal(priorityCase({ lcdcBit0: 0, bgPrio: true, objPrio: true, bgTile: 2 }), 0x03ff);
  assert.equal(priorityCase({ lcdcBit0: 1, bgPrio: true, objPrio: true, bgTile: 0 }), 0x03ff);
  assert.equal(priorityCase({ lcdcBit0: 1, bgPrio: true, objPrio: false, bgTile: 2 }), 0x001f);
  assert.equal(priorityCase({ lcdcBit0: 1, bgPrio: false, objPrio: true, bgTile: 2 }), 0x001f);
  assert.equal(priorityCase({ lcdcBit0: 1, bgPrio: false, objPrio: false, bgTile: 2 }), 0x03ff);

  // two overlapping sprites: entry0 at x16 (screen 8) obj pal0 yellow,
  // entry1 at x12 (screen 4) obj pal1 cyan; overlap at screen x8.
  function overlap(colorFlag) {
    const core = gbcCore([], { colorFlag });
    core.pokeMemory(0xff40, 0x00);
    if (colorFlag === 0xc0) {
      core.pokeMemory(0xff6a, 0x80);
      for (const byte of [0xff, 0x7f, 0xff, 0x03, 0, 0, 0, 0,
        0xff, 0x7f, 0xe0, 0x7f, 0, 0, 0, 0]) core.pokeMemory(0xff6b, byte);
    } else {
      core.pokeMemory(0xff48, 0xe4); core.pokeMemory(0xff49, 0x1b); // obp1 permuted
    }
    for (let row = 0; row < 8; row += 1) {
      core.pokeMemory(0x8020 + row * 2, 0xff);
      core.pokeMemory(0x8020 + row * 2 + 1, 0x00);
    }
    core.pokeMemory(0xfe00, 16); core.pokeMemory(0xfe01, 16);
    core.pokeMemory(0xfe02, 2); core.pokeMemory(0xfe03, 0x00);
    core.pokeMemory(0xfe04, 16); core.pokeMemory(0xfe05, 12);
    core.pokeMemory(0xfe06, 2);
    core.pokeMemory(0xfe07, colorFlag === 0xc0 ? 0x01 : 0x10);
    core.pokeMemory(0xff40, 0x93);
    return runQuanta(core, [0]).video.pixels[8];
  }
  assert.equal(overlap(0xc0), 0x03ff); // earlier oam entry wins despite larger x
  // compat: smaller x wins; obp1 shade for color1 is 2 -> dark gray ramp.
  assert.equal(overlap(0x00), 0x294a);
});

test('compat color path: bgp permutation and lcdc bit0 white', () => {
  const core = gbcCore([], { colorFlag: 0x00 });
  core.pokeMemory(0xff40, 0x00);
  for (let row = 0; row < 8; row += 1) {
    core.pokeMemory(0x8020 + row * 2, 0xff);
    core.pokeMemory(0x8020 + row * 2 + 1, 0x00);
  }
  core.pokeMemory(0x9800, 2);
  core.pokeMemory(0xff47, 0x1b); // color1 -> shade2
  core.pokeMemory(0xff40, 0x91);
  let frame = runQuanta(core, [0]);
  assert.equal(frame.video.pixels[0], 0x294a);
  // bg off: white background, sprite over it.
  core.pokeMemory(0xff40, 0x00);
  core.pokeMemory(0xfe00, 16); core.pokeMemory(0xfe01, 8);
  core.pokeMemory(0xfe02, 2); core.pokeMemory(0xfe03, 0x00);
  core.pokeMemory(0xff48, 0xe4);
  core.pokeMemory(0xff40, 0x92);
  frame = runQuanta(core, [0]);
  assert.equal(frame.video.pixels[0], 0x56b5); // sprite color1 shade1
  assert.equal(frame.video.pixels[8], 0x7fff); // forced white
});

test('vbk and svbk banking, echo follows bank, compat fixed', () => {
  const core = gbcCore([]);
  core.pokeMemory(0xff40, 0x00);
  core.pokeMemory(0x8000, 0x11);
  core.pokeMemory(0xff4f, 0x01);
  assert.equal(core.readMemory(0xff4f), 0xff);
  core.pokeMemory(0x8000, 0x22);
  assert.equal(core.readMemory(0x8000), 0x22);
  core.pokeMemory(0xff4f, 0x00);
  assert.equal(core.readMemory(0xff4f), 0xfe);
  assert.equal(core.readMemory(0x8000), 0x11);

  for (let bank = 1; bank <= 7; bank += 1) {
    core.pokeMemory(0xff70, bank);
    core.pokeMemory(0xd000, 0x40 + bank);
  }
  for (let bank = 1; bank <= 7; bank += 1) {
    core.pokeMemory(0xff70, bank);
    assert.equal(core.readMemory(0xd000), 0x40 + bank);
    assert.equal(core.readMemory(0xf000), 0x40 + bank); // echo follows
  }
  core.pokeMemory(0xc000, 0x99);
  core.pokeMemory(0xff70, 0x00); // stored 0, effective bank 1
  assert.equal(core.readMemory(0xff70), 0xf8);
  assert.equal(core.readMemory(0xd000), 0x41);
  assert.equal(core.readMemory(0xc000), 0x99);

  const compat = gbcCore([], { colorFlag: 0x00 });
  compat.pokeMemory(0xff70, 0x05);
  compat.pokeMemory(0xd000, 0x77);
  compat.pokeMemory(0xff70, 0x02);
  assert.equal(compat.readMemory(0xd000), 0x77); // bank 1 fixed
});

test('key1 surface and switch toggling; stop unarmed suspends until input', () => {
  const code = [
    0xf0, 0x4d, 0xea, 0x00, 0xc0, // key1 boot 0x7e
    0x3e, 0x01, 0xe0, 0x4d, 0xf0, 0x4d, 0xea, 0x01, 0xc0, // armed 0x7f
    0x3e, 0x00, 0xe0, 0x4d, 0xf0, 0x4d, 0xea, 0x02, 0xc0, // disarmed 0x7e
    0x3e, 0xff, 0xe0, 0x4d, 0xf0, 0x4d, 0xea, 0x03, 0xc0, // bits 6-1/7 ignored: 0x7f
    0x10, 0x00, // stop switch to double
    0xf0, 0x4d, 0xea, 0x04, 0xc0, // 0xfe
    0xf0, 0x04, 0xea, 0x05, 0xc0, // div near zero after switch
    0x3e, 0x01, 0xe0, 0x4d, 0xf0, 0x4d, 0xea, 0x06, 0xc0, // armed double 0xff
    0x10, 0x00, // switch back
    0xf0, 0x4d, 0xea, 0x07, 0xc0, // 0x7e
  ];
  const core = gbcCore(code);
  runQuanta(core, [0]);
  assert.deepEqual(
    [0, 1, 2, 3, 4, 6, 7].map((index) => wram(core, 0xc000 + index)),
    [0x7e, 0x7f, 0x7e, 0x7f, 0xfe, 0xff, 0x7e],
  );
  // divider resets at the switch and does not tick during the
  // speed-switch pause, so div is still near zero on resume.
  assert.ok(wram(core, 0xc005) <= 1, 'divider reset and frozen through stall');

  // unarmed stop at double speed suspends until a selected press.
  const stopCode = [
    0x3e, 0x01, 0xe0, 0x4d, 0x10, 0x00, // to double
    0x3e, 0x10, 0xe0, 0x00, // select button group
    0x10, 0x00, // ordinary stop
    0x3e, 0x42, 0xea, 0x00, 0xc0,
  ];
  const stopped = gbcCore(stopCode);
  runQuanta(stopped, [0, 0]);
  assert.equal(wram(stopped, 0xc000), 0x00);
  runQuanta(stopped, [0x10]); // a pressed
  assert.equal(wram(stopped, 0xc000), 0x42);
});

test('clock table: cpu/divider/timer double, picture and audio invariant', () => {
  const countLoop = (prefix) => {
    const { bytes } = assembleGameboy([
      ...prefix,
      [0x3e, 0x00, 0xea, 0x00, 0xc0, 0xea, 0x01, 0xc0],
      { label: 'count' },
      [0x21, 0x00, 0xc0, 0x34], // ld hl,c000; inc (hl)
      { jr: 'count', opcode: 0x20 },
      [0x23, 0x34], // inc hl; inc (hl)
      { jr: 'count' },
    ]);
    return [...bytes];
  };
  const normal = gbcCore(countLoop([]));
  runQuanta(normal, [0]);
  const normalCount = wram(normal, 0xc000) | (wram(normal, 0xc001) << 8);
  const dividerBefore = normal.state.divider;
  runQuanta(normal, [0]);
  const normalDelta = ((wram(normal, 0xc000) | (wram(normal, 0xc001) << 8)) - normalCount) & 0xffff;
  assert.equal((normal.state.divider - dividerBefore) & 0xffff, 70224 & 0xffff);

  const dbl = gbcCore(countLoop([[0x3e, 0x01, 0xe0, 0x4d], [0x10, 0x00]]));
  runQuanta(dbl, [0]); // stall + partial counting
  const doubleCount = wram(dbl, 0xc000) | (wram(dbl, 0xc001) << 8);
  const doubleDividerBefore = dbl.state.divider;
  runQuanta(dbl, [0]);
  const doubleDelta = ((wram(dbl, 0xc000) | (wram(dbl, 0xc001) << 8)) - doubleCount) & 0xffff;
  assert.equal((dbl.state.divider - doubleDividerBefore) & 0xffff, (70224 * 2) & 0xffff);
  assert.ok(Math.abs(doubleDelta - normalDelta * 2) <= 2,
    `loop iterations double: ${normalDelta} -> ${doubleDelta}`);

  // timer interrupts per quantum double.
  const timerProgram = (prefix) => {
    const { bytes, labels } = assembleGameboy([
      ...prefix,
      [0x3e, 0x00, 0xea, 0x00, 0xc0],
      [0x3e, 0xff, 0xe0, 0x06, 0xe0, 0x05], // tma=tima=0xff
      [0x3e, 0x04, 0xea, 0xff, 0xff, 0xfb], // ie timer, ei
      [0x3e, 0x05, 0xe0, 0x07], // tac enable fastest
      { label: 'park' }, { jr: 'park' },
      { label: 'handler' },
      [0xf5, 0xfa, 0x00, 0xc0, 0x3c, 0xea, 0x00, 0xc0, 0xf1, 0xd9],
    ]);
    return { code: [...bytes], vectors: { 0x50: labels.handler } };
  };
  const tNormal = gbcCore(timerProgram([]).code, { vectors: timerProgram([]).vectors });
  runQuanta(tNormal, [0]);
  const tCount1 = wram(tNormal, 0xc000);
  runQuanta(tNormal, [0]);
  const tDeltaNormal = (wram(tNormal, 0xc000) - tCount1) & 0xff;
  const dblTimer = timerProgram([[0x3e, 0x01, 0xe0, 0x4d], [0x10, 0x00]]);
  const tDouble = gbcCore(dblTimer.code, { vectors: dblTimer.vectors });
  runQuanta(tDouble, [0]);
  const tCount2 = wram(tDouble, 0xc000);
  runQuanta(tDouble, [0]);
  const tDeltaDouble = (wram(tDouble, 0xc000) - tCount2) & 0xff;
  assert.ok(Math.abs(tDeltaDouble - tDeltaNormal * 2) <= 2,
    `timer interrupts double: ${tDeltaNormal} -> ${tDeltaDouble}`);

  // audio: identical trigger pokes at a quantum boundary produce
  // hash-identical sample blocks at either speed (dot clock), and
  // the emitted picture is identical.
  const trigger = (core) => {
    for (const [address, value] of [
      [0xff26, 0x80], [0xff24, 0x77], [0xff25, 0x11], [0xff11, 0x80],
      [0xff12, 0xf0], [0xff13, 0xd6], [0xff14, 0x86],
    ]) core.pokeMemory(address, value);
  };
  const aNormal = gbcCore([]);
  const aDouble = gbcCore([]);
  aDouble.state.cgb.doubleSpeed = true;
  trigger(aNormal); trigger(aDouble);
  const frameNormal = runQuanta(aNormal, [0]);
  const frameDouble = runQuanta(aDouble, [0]);
  assert.equal(frameNormal.audio.samples.length, frameDouble.audio.samples.length);
  assert.equal(
    sha256Hex(new Uint8Array(frameNormal.audio.samples.buffer)),
    sha256Hex(new Uint8Array(frameDouble.audio.samples.buffer)),
  );
  assert.deepEqual([...frameNormal.video.pixels], [...frameDouble.video.pixels]);
});

test('serial periods in dots at both clocks and speeds; compat normal only', () => {
  function measureDots({ colorFlag = 0xc0, double = false, sc }) {
    const core = gbcCore([], { colorFlag });
    if (double) core.state.cgb.doubleSpeed = true;
    core.pokeMemory(0xff01, 0x55);
    core.pokeMemory(0xff02, sc);
    core.beginQuantum();
    let dots = 0;
    while ((core.state.ifBits & 0x08) === 0 && dots < 70224) {
      const result = core.advanceQuantum(1);
      dots = result.elapsedDots;
      if (result.done) break;
    }
    return dots;
  }
  assert.equal(measureDots({ sc: 0x81 }), 4096);
  assert.equal(measureDots({ sc: 0x81, double: true }), 2048);
  assert.equal(measureDots({ sc: 0x83 }), 128);
  assert.equal(measureDots({ sc: 0x83, double: true }), 64);
  assert.equal(measureDots({ colorFlag: 0x00, sc: 0x83 }), 4096);
});

test('gdma contents and halt; hdma pacing, cancel, vbk redirect, ignored, lcd off', () => {
  // gdma: copy 128 bytes wram -> vram bank1, hdma5 reads ff after.
  const gdma = gbcCore([]);
  gdma.pokeMemory(0xff40, 0x00);
  for (let index = 0; index < 128; index += 1) gdma.pokeMemory(0xc100 + index, index ^ 0x5a);
  gdma.pokeMemory(0xff4f, 0x01);
  gdma.pokeMemory(0xff51, 0xc1); gdma.pokeMemory(0xff52, 0x00);
  gdma.pokeMemory(0xff53, 0x00); gdma.pokeMemory(0xff54, 0x00);
  gdma.pokeMemory(0xff55, 0x07); // gdma 8 blocks
  runQuanta(gdma, [0]);
  assert.equal(gdma.readMemory(0xff55), 0xff);
  for (let index = 0; index < 128; index += 1) {
    assert.equal(gdma.state.vram[8192 + index], index ^ 0x5a);
  }

  // hdma pacing: one block per visible line.
  const hdma = gbcCore([]);
  for (let index = 0; index < 128; index += 1) hdma.pokeMemory(0xc100 + index, (0xa0 + index) & 0xff);
  hdma.pokeMemory(0xff51, 0xc1); hdma.pokeMemory(0xff52, 0x00);
  hdma.pokeMemory(0xff53, 0x00); hdma.pokeMemory(0xff54, 0x00);
  hdma.pokeMemory(0xff55, 0x87); // hdma 8 blocks
  hdma.beginQuantum();
  const remainingByLine = new Map();
  for (;;) {
    const result = hdma.advanceQuantum(1);
    if (!remainingByLine.has(hdma.state.ly)) {
      remainingByLine.set(hdma.state.ly, hdma.state.cgb.vramDma.remaining);
    }
    if (result.done) break;
  }
  assert.equal(hdma.state.cgb.vramDma.active, false);
  assert.equal(hdma.readMemory(0xff55), 0xff);
  // remaining only decreases, by at most one per line transition.
  const sequence = [...remainingByLine.values()];
  for (let index = 1; index < sequence.length; index += 1) {
    assert.ok(sequence[index - 1] - sequence[index] <= 1);
  }

  // cancel after 3 of 16 land: hdma5 reads 0x80 | 12.
  const cancel = gbcCore([]);
  for (let index = 0; index < 256; index += 1) cancel.pokeMemory(0xc100 + index, index);
  cancel.pokeMemory(0xff51, 0xc1); cancel.pokeMemory(0xff52, 0x00);
  cancel.pokeMemory(0xff53, 0x00); cancel.pokeMemory(0xff54, 0x00);
  cancel.pokeMemory(0xff55, 0x8f);
  cancel.beginQuantum();
  while (cancel.state.cgb.vramDma.remaining > 13) cancel.advanceQuantum(1);
  // finish the in-flight block halt so exactly 13 remain untransferred
  while (cancel.state.cgb.vramDma.blockHaltDots > 0) cancel.advanceQuantum(1);
  cancel.pokeMemory(0xff55, 0x00); // cancel
  assert.equal(cancel.readMemory(0xff55), 0x80 | 12);
  const landed = cancel.state.vram.slice(0, 256);
  while (!cancel.advanceQuantum(100000).done) { /* finish quantum */ }
  runQuanta(cancel, [0, 0]);
  assert.deepEqual([...cancel.state.vram.slice(0, 256)], [...landed]);

  // vbk redirection between blocks + ignored bit7 write while active.
  const redirect = gbcCore([]);
  for (let index = 0; index < 64; index += 1) redirect.pokeMemory(0xc100 + index, 0x30 + index);
  redirect.pokeMemory(0xff51, 0xc1); redirect.pokeMemory(0xff52, 0x00);
  redirect.pokeMemory(0xff53, 0x00); redirect.pokeMemory(0xff54, 0x00);
  redirect.pokeMemory(0xff55, 0x83); // 4 blocks
  redirect.pokeMemory(0xff55, 0x80); // ignored while active
  assert.equal(redirect.state.cgb.vramDma.remaining, 4);
  redirect.beginQuantum();
  while (redirect.state.cgb.vramDma.remaining > 3
    || redirect.state.cgb.vramDma.blockHaltDots > 0) {
    redirect.advanceQuantum(1);
  }
  redirect.pokeMemory(0xff4f, 0x01);
  while (!redirect.advanceQuantum(100000).done) { /* finish */ }
  assert.equal(redirect.state.vram[0], 0x30); // first block bank0
  assert.equal(redirect.state.vram[8192 + 16], 0x40); // later blocks bank1
  assert.equal(redirect.state.vram[8192 + 48], 0x60);

  // armed with lcd off copies exactly one block immediately
  // (pan docs vdma quirk), then paces when lcd turns on.
  const lcdOff = gbcCore([]);
  lcdOff.pokeMemory(0xff40, 0x00);
  for (let index = 0; index < 32; index += 1) lcdOff.pokeMemory(0xc100 + index, 0x70 + index);
  lcdOff.pokeMemory(0xff51, 0xc1); lcdOff.pokeMemory(0xff52, 0x00);
  lcdOff.pokeMemory(0xff53, 0x00); lcdOff.pokeMemory(0xff54, 0x00);
  lcdOff.pokeMemory(0xff55, 0x81);
  runQuanta(lcdOff, [0]);
  assert.equal(lcdOff.state.cgb.vramDma.remaining, 1);
  assert.equal(lcdOff.state.vram[0], 0x70);
  assert.equal(lcdOff.state.vram[16], 0x00);
  lcdOff.pokeMemory(0xff40, 0x91);
  runQuanta(lcdOff, [0]);
  assert.equal(lcdOff.state.cgb.vramDma.active, false);
  assert.equal(lcdOff.state.vram[0], 0x70);
});

test('mbc5 rom banking incl bank 0 and ninth bit; ram 128k persistence; rumble', () => {
  const image = makeGameboyImage({
    romSize: 8388608, type: 0x1b, ramSizeCode: 4, colorFlag: 0xc0, code: PARK,
  });
  for (const bank of [0, 1, 255, 256, 511]) {
    image[bank * 16384] = bank & 0xff;
    image[bank * 16384 + 1] = bank >> 8;
  }
  const core = gbcCore([], { image });
  for (const bank of [0, 1, 255, 256, 511]) {
    core.pokeMemory(0x2000, bank & 0xff);
    core.pokeMemory(0x3000, bank >> 8);
    assert.equal(core.readMemory(0x4000), bank & 0xff, `bank ${bank} low`);
    assert.equal(core.readMemory(0x4001), bank >> 8, `bank ${bank} high`);
    assert.equal(core.readMemory(0x0000), image[0]); // fixed bank 0
  }
  // independent registers: write low only, high persists.
  core.pokeMemory(0x2000, 0x00);
  assert.equal(core.readMemory(0x4000) | (core.readMemory(0x4001) << 8), 256);

  // 128k ram: marker per bank, disable/enable, handshake pickup.
  const ram = gbcCore([], { type: 0x1b, ramSizeCode: 4, romSize: 65536 });
  assert.equal(ram.persistentStorageHandshake().dirty, false);
  ram.pokeMemory(0x0000, 0x0a);
  for (let bank = 0; bank < 16; bank += 1) {
    ram.pokeMemory(0x4000, bank);
    ram.pokeMemory(0xa000, 0x60 + bank);
  }
  assert.equal(ram.persistentStorageHandshake().dirty, true);
  ram.pokeMemory(0x0000, 0x00);
  assert.equal(ram.readMemory(0xa000), 0xff);
  ram.pokeMemory(0x0000, 0x0a);
  for (let bank = 0; bank < 16; bank += 1) {
    ram.pokeMemory(0x4000, bank);
    assert.equal(ram.readMemory(0xa000), 0x60 + bank);
  }
  const pickup = ram.persistentStorageHandshake();
  assert.equal(pickup.bytes.length, 131072);
  for (let bank = 0; bank < 16; bank += 1) {
    assert.equal(pickup.bytes[bank * 8192], 0x60 + bank);
  }
  // fresh load with pickup bytes restores ram (lsdj-shaped cart).
  const reloaded = gbcCore([], {
    type: 0x1b, ramSizeCode: 4, romSize: 65536, persistentBytes: pickup.bytes,
  });
  reloaded.pokeMemory(0x0000, 0x0a);
  reloaded.pokeMemory(0x4000, 15);
  assert.equal(reloaded.readMemory(0xa000), 0x6f);

  // rumble type: bit3 motor, low 3 bits bank; non-rumble: bank 8.
  const rumble = gbcCore([], { type: 0x1e, ramSizeCode: 4, romSize: 65536 });
  rumble.pokeMemory(0x4000, 0x0d);
  assert.equal(rumble.state.mbc5.rumble, true);
  assert.equal(rumble.state.mbc5.ramBank, 5);
  rumble.pokeMemory(0x4000, 0x05);
  assert.equal(rumble.state.mbc5.rumble, false);
  const plain = gbcCore([], { type: 0x1b, ramSizeCode: 4, romSize: 65536 });
  plain.pokeMemory(0x4000, 0x08);
  assert.equal(plain.state.mbc5.ramBank, 8);
  assert.equal(plain.state.mbc5.rumble, false);
});

test('load validation names absent controllers and never mutates', () => {
  const core = gbcCore([0x06, 0x42]);
  runQuanta(core, [0]);
  const before = core.stateHash();
  const absent = [
    [0x05, 0, /MBC2/], [0x20, 0, /MBC6/],
    [0x22, 3, /MBC7/], [0xfc, 4, /POCKET CAMERA/], [0xfd, 0, /TAMA5/],
    [0xfe, 0, /HuC3/], [0xff, 3, /HuC1/], [0x0b, 0, /MMM01/],
    [0x08, 2, /ROM\+RAM/], [0x04, 0, /unknown controller/],
  ];
  for (const [type, ramSizeCode, pattern] of absent) {
    const image = makeGameboyImage({ type, ramSizeCode, colorFlag: 0xc0, code: PARK });
    assert.throws(() => core.loadMedia(image), pattern, `type ${type}`);
  }
  const badRomCode = makeGameboyImage({ type: 0x19, colorFlag: 0xc0, code: PARK });
  badRomCode[0x0148] = 8;
  assert.throws(() => core.loadMedia(fixChecksum(badRomCode)), /declares 8388608/);
  const ramOnNoRam = makeGameboyImage({ type: 0x19, ramSizeCode: 4, colorFlag: 0xc0, code: PARK });
  assert.throws(() => core.loadMedia(ramOnNoRam), /has no ram/);
  const noRamCode = makeGameboyImage({ type: 0x1b, ramSizeCode: 0, colorFlag: 0xc0, code: PARK });
  assert.throws(() => core.loadMedia(noRamCode), /declares none/);
  const badChecksum = makeGameboyImage({ colorFlag: 0xc0, code: PARK });
  badChecksum[0x014d] ^= 0xff;
  assert.throws(() => core.loadMedia(badChecksum), /checksum/);
  assert.equal(core.stateHash(), before);
  assert.equal(inspectGameboyColorCartridge(
    makeGameboyImage({ type: 0x1e, ramSizeCode: 4, colorFlag: 0x80, code: PARK }),
  ).mode, 'cgb');
});

test('mbc1 and rom-only carried over in cgb mode; dmg fixture runs in compat', () => {
  const mbc1 = gbcCore([
    0x3e, 0x02, 0xea, 0x00, 0x20, // bank 2
    0xfa, 0x00, 0x40, 0xea, 0x00, 0xc0,
    0x3e, 0x00, 0xea, 0x00, 0x20, // bank 0 write selects 1
    0xfa, 0x00, 0x40, 0xea, 0x01, 0xc0,
  ], { type: 0x03, ramSizeCode: 3, romSize: 131072, bankMarkers: true });
  runQuanta(mbc1, [0]);
  assert.equal(wram(mbc1, 0xc000), 0x42);
  assert.equal(wram(mbc1, 0xc001), 0x41);

  const compat = new GameboyCore({ system: 'cgb' });
  compat.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  assert.equal(compat.cartridge.mode, 'dmg-compat');
  let frame;
  for (let index = 0; index < 30; index += 1) {
    compat.setInputs('joypad', gameboyMaskToValues(index < 20 ? 0 : 0x08));
    frame = compat.runQuantum();
  }
  assert.equal(frame.video.format, 'bgr555-15bit-per-pixel');
  assert.ok(new Set(frame.video.pixels).size > 2, 'compat fixture renders color frame');
});

test('undocumented registers, infrared surface, pcm amplitudes', () => {
  const core = gbcCore([]);
  core.pokeMemory(0xff72, 0x12); core.pokeMemory(0xff73, 0x34);
  core.pokeMemory(0xff74, 0x56); core.pokeMemory(0xff75, 0xff);
  assert.equal(core.readMemory(0xff72), 0x12);
  assert.equal(core.readMemory(0xff73), 0x34);
  assert.equal(core.readMemory(0xff74), 0x56);
  assert.equal(core.readMemory(0xff75), 0xff);
  core.pokeMemory(0xff75, 0x00);
  assert.equal(core.readMemory(0xff75), 0x8f);
  assert.equal(core.readMemory(0xff76), 0x00);
  // rp: emitter on (bit0=0), sensor enable (bit6=1); sensor dark.
  core.pokeMemory(0xff56, 0x40);
  assert.equal(core.readMemory(0xff56), 0x40 | 0x3c | 0x02);
  core.pokeMemory(0xff56, 0x01);
  assert.equal(core.readMemory(0xff56), 0x3f);

  const compat = gbcCore([], { colorFlag: 0x00 });
  compat.pokeMemory(0xff72, 0x12);
  compat.pokeMemory(0xff74, 0x56);
  assert.equal(compat.readMemory(0xff72), 0x12);
  assert.equal(compat.readMemory(0xff74), 0xff);
  assert.equal(compat.readMemory(0xff56), 0xff);

  // pcm12 nonzero while channel 1 sounds.
  const tone = gbcCore([
    0x3e, 0x80, 0xe0, 0x26, 0x3e, 0x77, 0xe0, 0x24, 0x3e, 0x11, 0xe0, 0x25,
    0x3e, 0x80, 0xe0, 0x11, 0x3e, 0xf0, 0xe0, 0x12,
    0x3e, 0xd6, 0xe0, 0x13, 0x3e, 0x86, 0xe0, 0x14,
  ]);
  runQuanta(tone, [0]);
  let sawNonzero = false;
  for (let index = 0; index < 200; index += 1) {
    if ((tone.readMemory(0xff76) & 0x0f) !== 0) sawNonzero = true;
    tone.beginQuantum();
    tone.advanceQuantum(10);
    while (!tone.advanceQuantum(100000).done) { /* finish */ }
    if (sawNonzero) break;
  }
  assert.ok(sawNonzero, 'pcm12 low nibble nonzero while ch1 sounds');
});

test('fixture rom: generator match, results, pixels, input', () => {
  const built = buildGameboyColorFixture();
  assert.deepEqual([...built.bytes], [...GAMEBOY_COLOR_FIXTURE_ROM_BYTES]);
  const core = new GameboyCore({ system: 'cgb' });
  const loaded = core.loadMedia(GAMEBOY_COLOR_FIXTURE_ROM_BYTES);
  assert.equal(loaded.cartridge.typeName, 'MBC5+RAM+BATTERY');
  assert.equal(loaded.persistentBytesLength, 131072);
  const frame = runQuanta(core, Array(10).fill(0));
  const addr = GAMEBOY_COLOR_FIXTURE_ADDRESSES;
  assert.equal(wram(core, addr.entryA), 0x11);
  assert.equal(wram(core, addr.key1Double), 0xfe);
  assert.equal(wram(core, addr.key1Normal), 0x7e);
  assert.equal(wram(core, addr.ramBanksOk), 16);
  assert.equal(wram(core, addr.romBank5Marker), 0x45);
  assert.equal(wram(core, addr.romBank0Marker), 0x40);
  assert.equal(wram(core, addr.hdma5After), 0xff);
  assert.equal(frame.video.pixels[0], 0x001f); // red tile pal0
  assert.equal(frame.video.pixels[8], 0x03ff); // sprite yellow over magenta tile
  assert.equal(frame.video.pixels[16], 0x7c00); // gdma tile blue
  assert.equal(frame.video.pixels[24], 0x7fe0); // bank1 tile cyan pal1
  const xBefore = wram(core, addr.spriteX);
  runQuanta(core, Array(20).fill(0x08));
  assert.ok(wram(core, addr.spriteX) > xBefore, 'right moves sprite');
  const presses = wram(core, addr.aPressCount);
  runQuanta(core, Array(5).fill(0x10));
  assert.ok(wram(core, addr.aPressCount) > presses, 'a counts');
});
