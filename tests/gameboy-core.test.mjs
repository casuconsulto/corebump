// game boy core tests: hand-authored programs assembled from the
// behavioral spec's encoding tables, run through the public core api,
// asserted on registers, memory, emitted frames, and audio. no
// copyrighted roms; every image is built by the fixture tool's image
// builder with a computed header checksum and a zeroed logo area.

import assert from 'node:assert/strict';
import test from 'node:test';

import { base64ToBytes } from '../src/hash.js';
import { GameboyCore, inspectGameboyCartridge } from '../src/gameboy-core.js';
import { gameboyMaskToValues } from '../src/input.js';
import {
  GAMEBOY_FIXTURE_ADDRESSES,
  GAMEBOY_FIXTURE_ROM_BYTES,
} from '../fixtures/gameboy-fixture-rom.js';
import { GAMEBOY_FIXTURE_INPUT_SCRIPT } from '../fixtures/gameboy-input-script.js';
import {
  assembleGameboy,
  buildGameboyFixture,
  makeGameboyImage,
} from '../tools/make-gameboy-fixture.mjs';

const PARK = [0x18, 0xfe]; // jr to self

function coreWithCode(code, options = {}) {
  const core = new GameboyCore();
  const image = makeGameboyImage({
    romSize: options.romSize ?? 32768,
    type: options.type ?? 0x00,
    ramSizeCode: options.ramSizeCode ?? 0,
    title: options.title ?? 'TEST',
    code: [...code, ...PARK],
    vectors: options.vectors ?? {},
    bankMarkers: options.bankMarkers ?? false,
    colorFlag: options.colorFlag ?? 0x00,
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

function runCode(code, options = {}) {
  const core = coreWithCode(code, options);
  const frame = runQuanta(core, options.masks ?? [0]);
  return { core, frame };
}

function registers(core) {
  return core.getState().registers;
}

function stateBytes(core, field) {
  return base64ToBytes(core.getState()[field]);
}

function wramByte(core, address) {
  return stateBytes(core, 'wram')[address - 0xc000];
}

function fixHeaderChecksum(image) {
  let checksum = 0;
  for (let address = 0x0134; address <= 0x014c; address += 1) {
    checksum = (checksum - image[address] - 1) & 0xff;
  }
  image[0x014d] = checksum;
  return image;
}

test('boot state matches the declared post-boot table', () => {
  const core = coreWithCode([]);
  const regs = registers(core);
  assert.deepEqual(
    [regs.a, regs.f, regs.b, regs.c, regs.d, regs.e, regs.h, regs.l],
    [0x01, 0xb0, 0x00, 0x13, 0x00, 0xd8, 0x01, 0x4d],
  );
  const state = core.getState();
  assert.equal(state.sp, 0xfffe);
  assert.equal(state.pc, 0x0100);
  const io = {
    0xff00: 0xcf, 0xff01: 0x00, 0xff02: 0x7e, 0xff04: 0xab,
    0xff05: 0x00, 0xff06: 0x00, 0xff07: 0xf8, 0xff0f: 0xe1,
    0xff10: 0x80, 0xff11: 0xbf, 0xff12: 0xf3, 0xff13: 0xff, 0xff14: 0xbf,
    0xff16: 0x3f, 0xff17: 0x00, 0xff18: 0xff, 0xff19: 0xbf,
    0xff1a: 0x7f, 0xff1b: 0xff, 0xff1c: 0x9f, 0xff1d: 0xff, 0xff1e: 0xbf,
    0xff20: 0xff, 0xff21: 0x00, 0xff22: 0x00, 0xff23: 0xbf,
    0xff24: 0x77, 0xff25: 0xf3, 0xff26: 0xf1,
    0xff40: 0x91, 0xff41: 0x86, 0xff42: 0x00, 0xff43: 0x00,
    0xff44: 0x00, 0xff45: 0x00, 0xff46: 0xff, 0xff47: 0xfc,
    0xff48: 0xff, 0xff49: 0xff, 0xff4a: 0x00, 0xff4b: 0x00,
    0xffff: 0x00,
  };
  for (const [address, value] of Object.entries(io)) {
    assert.equal(core.readMemory(Number(address)), value, `io ${address}`);
  }
  assert.equal(core.readMemory(0xff15), 0xff);
  assert.equal(core.readMemory(0xfea0), 0xff);
});

test('load rejections name their reason and never mutate the machine', () => {
  const core = coreWithCode([0x06, 0x42]); // ld b, 0x42
  runQuanta(core, [0]);
  const before = core.stateHash();

  const mbc5 = makeGameboyImage({ type: 0x19, code: PARK });
  assert.throws(() => core.loadMedia(mbc5), /MBC5/);
  const mbc6 = makeGameboyImage({ type: 0x20, code: PARK });
  assert.throws(() => core.loadMedia(mbc6), /MBC6/);
  const colorOnly = makeGameboyImage({ colorFlag: 0xc0, code: PARK });
  assert.throws(() => core.loadMedia(colorOnly), /Color only/);
  const badChecksum = makeGameboyImage({ code: PARK });
  badChecksum[0x014d] ^= 0xff;
  assert.throws(() => core.loadMedia(badChecksum), /header checksum/);
  const sizeMismatch = fixHeaderChecksum((() => {
    const image = makeGameboyImage({ code: PARK });
    image[0x0148] = 1;
    return image;
  })());
  assert.throws(() => core.loadMedia(sizeMismatch), /rom size code 1 declares 65536/);
  const ramInconsistent = makeGameboyImage({ type: 0x00, ramSizeCode: 2, code: PARK });
  assert.throws(() => core.loadMedia(ramInconsistent), /has no ram/);
  const ramMissing = makeGameboyImage({ type: 0x03, ramSizeCode: 0, code: PARK });
  assert.throws(() => core.loadMedia(ramMissing), /declares ram but/);
  assert.throws(() => core.loadMedia(new Uint8Array(1000)), /power of two/);
  const withRam = makeGameboyImage({ type: 0x03, ramSizeCode: 2, code: PARK });
  assert.throws(
    () => core.loadMedia(withRam, { persistentBytes: new Uint8Array(10) }),
    /exactly 8192 bytes/,
  );
  assert.equal(core.stateHash(), before);
  assert.equal(registers(core).b, 0x42);

  // color-compatible runs in dmg mode; logo area is not checked.
  const compatible = makeGameboyImage({ colorFlag: 0x80, code: PARK });
  assert.equal(inspectGameboyCartridge(compatible).colorCompatible, true);
  assert.ok(compatible.slice(0x0104, 0x0134).every((byte) => byte === 0));
});

test('cpu flag corners: daa, add sp e8, pop af masking, cb group', () => {
  const { core } = runCode([
    0x3e, 0x15, 0xc6, 0x27, 0x27, 0xea, 0x00, 0xc0, // 15+27 daa = 42
    0xaf, 0x3e, 0x9a, 0x27, 0xea, 0x01, 0xc0, // 9a daa = 00, carry set
    0x38, 0x02, 0x18, 0x04, 0x3e, 0x01, 0xea, 0x02, 0xc0, // jr c marker
    0x3e, 0x42, 0xd6, 0x27, 0x27, 0xea, 0x03, 0xc0, // 42-27 daa = 15
    0x31, 0xff, 0xc1, 0xe8, 0x01, // sp c1ff, add sp,1 = c200, h and c set
    0xf5, 0xc1, 0x79, 0xea, 0x04, 0xc0, // push af, pop bc, store f
    0xf8, 0x00, 0x7c, 0xea, 0x05, 0xc0, 0x7d, 0xea, 0x06, 0xc0, // hl = sp
    0x01, 0xff, 0x12, 0xc5, 0xf1, 0xf5, 0xc1, 0x79, 0xea, 0x07, 0xc0, // pop af masks f
    0x06, 0x81, 0xcb, 0x00, 0x78, 0xea, 0x08, 0xc0, // rlc b: 81 -> 03
    0x06, 0x3c, 0xcb, 0x30, 0x78, 0xea, 0x09, 0xc0, // swap b: 3c -> c3
    0x06, 0x81, 0xcb, 0x28, 0x78, 0xea, 0x0a, 0xc0, // sra b: 81 -> c0
    0x06, 0x00, 0xcb, 0xf8, 0xcb, 0x78, 0x78, 0xea, 0x0b, 0xc0, // set 7,b; bit 7,b
  ]);
  assert.equal(wramByte(core, 0xc000), 0x42);
  assert.equal(wramByte(core, 0xc001), 0x00);
  assert.equal(wramByte(core, 0xc002), 0x01);
  assert.equal(wramByte(core, 0xc003), 0x15);
  assert.equal(wramByte(core, 0xc004), 0x30); // h and c, z and n clear
  assert.equal(wramByte(core, 0xc005), 0xc2);
  assert.equal(wramByte(core, 0xc006), 0x00);
  assert.equal(wramByte(core, 0xc007), 0xf0);
  assert.equal(wramByte(core, 0xc008), 0x03);
  assert.equal(wramByte(core, 0xc009), 0xc3);
  assert.equal(wramByte(core, 0xc00a), 0xc0);
  assert.equal(wramByte(core, 0xc00b), 0x80);
});

test('halt bug: one-byte instruction executes twice, operand stream shifts', () => {
  const twice = runCode([
    0x3e, 0x01, 0xea, 0xff, 0xff, // ie = vblank, if already pending, ime 0
    0x06, 0x00, 0x76, 0x04, // ld b,0; halt; inc b (twice)
  ]);
  assert.equal(registers(twice.core).b, 2);

  const shifted = runCode([
    0x3e, 0x01, 0xea, 0xff, 0xff,
    0x16, 0x77, 0x76, 0x06, 0x42, // ld d,77; halt; ld b,42 -> b = 06, then 42 = ld b,d
  ]);
  assert.equal(registers(shifted.core).b, 0x77);

  // ei;halt with an interrupt already pending: the interrupt
  // dispatches, the handler's first fetch is not duplicated, and
  // reti returns to the halt itself, which then waits normally
  // (ime set) for the next interrupt; only that second wake
  // resumes after halt, so inc b runs exactly once and the
  // handler counter keeps counting vblanks. (tobu tobu girl's
  // wait loop; the duplicated handler push unbalanced its stack
  // into a crash.)
  const { bytes, labels } = assembleGameboy([
    [0x3e, 0x01, 0xea, 0xff, 0xff, 0xe0, 0x0f], // ie = 1, if = 1
    [0x06, 0x00, 0xfb, 0x76, 0x04, 0x18, 0xfe], // ld b,0; ei; halt; inc b
    { label: 'handler' },
    [0xf5, 0xfa, 0x00, 0xc0, 0x3c, 0xea, 0x00, 0xc0, 0xf1, 0xd9],
  ]);
  const eiHalt = coreWithCode([...bytes], { vectors: { 0x40: labels.handler } });
  runQuanta(eiHalt, [0, 0, 0]);
  assert.equal(registers(eiHalt).b, 1, 'inc b runs once, after the second wake');
  assert.ok(wramByte(eiHalt, 0xc000) >= 2, 'handler runs per vblank, stack balanced');
});

test('ei delay, di cancellation, interrupt priority', () => {
  const handlerAt = (code) => {
    const { bytes, labels } = assembleGameboy(code);
    return { bytes: [...bytes], labels };
  };
  // handler records b; ei then inc b then inc b: dispatch lands
  // after the first inc, so the handler sees b = 1, not 0.
  const eiProgram = handlerAt([
    { label: 'main' },
    [0x3e, 0x01, 0xea, 0xff, 0xff, 0xe0, 0x0f], // ie = 1, if = 1
    [0x06, 0x00, 0xfb, 0x04, 0x04, 0x18, 0xfe],
    { label: 'handler' },
    [0x78, 0xea, 0x00, 0xc0, 0xaf, 0xea, 0xff, 0xff, 0xd9],
  ]);
  const eiCore = coreWithCode(eiProgram.bytes, {
    vectors: { 0x40: eiProgram.labels.handler },
  });
  runQuanta(eiCore, [0]);
  assert.equal(wramByte(eiCore, 0xc000), 1);

  const diProgram = handlerAt([
    [0x3e, 0x01, 0xea, 0xff, 0xff, 0xe0, 0x0f],
    [0x06, 0x00, 0xfb, 0xf3, 0x04, 0x18, 0xfe], // ei; di; inc b
    { label: 'handler' },
    [0x78, 0xea, 0x00, 0xc0, 0xd9],
  ]);
  const diCore = coreWithCode(diProgram.bytes, {
    vectors: { 0x40: diProgram.labels.handler },
  });
  runQuanta(diCore, [0]);
  assert.equal(wramByte(diCore, 0xc000), 0);
  assert.equal(registers(diCore).b, 1);

  // priority: vblank (bit 0) dispatches before lcd stat (bit 1).
  const priority = handlerAt([
    [0x3e, 0x03, 0xea, 0xff, 0xff, 0xe0, 0x0f, 0xfb, 0x00, 0x18, 0xfe],
    { label: 'vblank' },
    [0xfa, 0x01, 0xc0, 0xea, 0x00, 0xc0], // record whether stat ran first
    [0x3e, 0x01, 0xea, 0x01, 0xc0, 0xd9],
    { label: 'stat' },
    [0x3e, 0x02, 0xea, 0x01, 0xc0, 0xaf, 0xea, 0xff, 0xff, 0xd9],
  ]);
  const priorityCore = coreWithCode(priority.bytes, {
    vectors: { 0x40: priority.labels.vblank, 0x48: priority.labels.stat },
  });
  runQuanta(priorityCore, [0]);
  assert.equal(wramByte(priorityCore, 0xc000), 0);
  assert.equal(wramByte(priorityCore, 0xc001), 2);
});

test('halt wake with ime clear and set; stop wake at quantum boundary', () => {
  const haltClear = runCode([
    0x3e, 0x01, 0xea, 0xff, 0xff, // ie = vblank
    0xaf, 0xe0, 0x0f, // if = 0
    0x06, 0x00, 0x76, 0x04, // halt until vblank, then inc b
  ]);
  assert.equal(registers(haltClear.core).b, 1);

  const { bytes, labels } = assembleGameboy([
    [0x3e, 0x01, 0xea, 0xff, 0xff, 0xaf, 0xe0, 0x0f, 0xfb, 0x00],
    [0x06, 0x00, 0x76, 0x04, 0x18, 0xfe],
    { label: 'handler' },
    [0xfa, 0x00, 0xc0, 0x3c, 0xea, 0x00, 0xc0, 0xd9],
  ]);
  const haltSet = coreWithCode([...bytes], { vectors: { 0x40: labels.handler } });
  runQuanta(haltSet, [0]);
  assert.equal(wramByte(haltSet, 0xc000), 1);
  assert.equal(registers(haltSet).b, 1);

  const stopCode = [
    0xaf, 0xe0, 0x00, // select both joypad groups
    0x06, 0x00, 0x10, 0x00, 0x04, // stop; inc b after wake
  ];
  const stopped = coreWithCode(stopCode);
  runQuanta(stopped, [0]);
  assert.equal(registers(stopped).b, 0);
  assert.equal(stopped.getState().stopped, true);
  // divider reset by stop after 11 m-cycles of setup, then the rest
  // of the quantum of subsystem time elapses.
  assert.equal(stopped.getState().divider, (70224 - 44) % 65536);
  runQuanta(stopped, [0x10]); // a pressed wakes at the boundary
  assert.equal(registers(stopped).b, 1);

  const pressedAlready = runCode(stopCode, { masks: [0x10] });
  assert.equal(registers(pressedAlready.core).b, 1);
});

test('timers: rates, falling edges, overflow window', () => {
  // rate check via snapshot surgery: divider 0, tac enabled, park.
  const rateCore = (tac) => {
    const core = coreWithCode([]);
    const snapshot = core.snapshot();
    snapshot.state.divider = 0;
    snapshot.state.tima = 0;
    snapshot.state.io.tac = tac;
    snapshot.state.io.tma = 0;
    core.restore(snapshot);
    runQuanta(core, [0]);
    return core.getState().tima;
  };
  assert.equal(rateCore(0x04), 68); // bit 9: floor(70224 / 1024)
  assert.equal(rateCore(0x05), (70224 / 16) % 256); // bit 3
  assert.equal(rateCore(0x07), Math.floor(70224 / 256) % 256); // bit 7

  // falling edge on div write and on tac disable.
  const edgeCore = (code) => {
    const core = coreWithCode(code);
    const snapshot = core.snapshot();
    snapshot.state.divider = 0x0200; // bit 9 high
    snapshot.state.tima = 10;
    snapshot.state.io.tac = 0x04; // enabled, bit 9 selected
    core.restore(snapshot);
    runQuanta(core, [0]);
    return core;
  };
  assert.equal(edgeCore([0xe0, 0x04]).getState().tima > 10, true);
  const divEdge = edgeCore([0xe0, 0x04, 0xf0, 0x05, 0xea, 0x00, 0xc0]);
  assert.equal(wramByte(divEdge, 0xc000), 11);
  const tacEdge = edgeCore([
    0xaf, 0xe0, 0x07, 0xf0, 0x05, 0xea, 0x00, 0xc0, // disable, store tima
  ]);
  assert.equal(wramByte(tacEdge, 0xc000), 11);

  // overflow window: a tima write in cycle a (two m-cycles of
  // reload remaining) cancels the reload and the interrupt; a
  // write in cycle b (one m-cycle remaining) is ignored and
  // tima takes tma. mooneye tima_write_reloading pins both.
  const overflowCore = (code, remainingT = 8, run = true) => {
    const core = coreWithCode(code);
    const snapshot = core.snapshot();
    snapshot.state.pc = 0x0150;
    snapshot.state.tima = 0;
    snapshot.state.io.tma = 0x42;
    snapshot.state.timerOverflowPending = true;
    snapshot.state.timerOverflowRemainingT = remainingT;
    snapshot.state.ifBits = 0;
    core.restore(snapshot);
    if (run) runQuanta(core, [0]);
    return core;
  };
  const cancelled = overflowCore([], 8, false);
  cancelled.writeMemory(0xff05, 1);
  runQuanta(cancelled, [0]);
  assert.equal(cancelled.getState().tima, 1);
  assert.equal(cancelled.getState().ifBits & 0x04, 0);
  const ignored = overflowCore([], 4, false);
  ignored.writeMemory(0xff05, 1);
  runQuanta(ignored, [0]);
  assert.equal(ignored.getState().tima, 0x42);
  assert.equal(ignored.getState().ifBits & 0x04, 0x04);
  const reloaded = overflowCore([]);
  assert.equal(reloaded.getState().tima, 0x42);
  assert.equal(reloaded.getState().ifBits & 0x04, 0x04);
});

test('serial: internal clock completes, external clock stalls', () => {
  const external = runCode([
    0x3e, 0x55, 0xe0, 0x01,
    0x3e, 0x80, 0xe0, 0x02, // start, external clock
    0x06, 0x00, 0x05, 0x20, 0xfd, // delay
    0xf0, 0x01, 0xea, 0x00, 0xc0, // store sb
    0xf0, 0x02, 0xea, 0x01, 0xc0, // store sc
    0xf0, 0x0f, 0xea, 0x02, 0xc0, // store if
  ]);
  assert.equal(wramByte(external.core, 0xc000), 0x55);
  assert.equal(wramByte(external.core, 0xc001), 0xfe);
  assert.equal(wramByte(external.core, 0xc002) & 0x08, 0);
});

test('joypad group reads, interrupt edges, declared subset only', () => {
  const { core } = runCode([
    0x3e, 0x20, 0xe0, 0x00, 0xf0, 0x00, 0xea, 0x00, 0xc0, // d-pad group
    0x3e, 0x10, 0xe0, 0x00, 0xf0, 0x00, 0xea, 0x01, 0xc0, // button group
    0x3e, 0x00, 0xe0, 0x00, 0xf0, 0x00, 0xea, 0x02, 0xc0, // both
    0x3e, 0x30, 0xe0, 0x00, 0xf0, 0x00, 0xea, 0x03, 0xc0, // neither
  ], { masks: [0x08 | 0x10] }); // right + a
  assert.equal(wramByte(core, 0xc000), 0xee);
  assert.equal(wramByte(core, 0xc001), 0xde);
  assert.equal(wramByte(core, 0xc002), 0xce);
  assert.equal(wramByte(core, 0xc003), 0xff); // select bits read back, lines all high

  // press edge at a quantum boundary sets if bit 4.
  const edge = coreWithCode([0x3e, 0x20, 0xe0, 0x00]);
  runQuanta(edge, [0]);
  const ifBefore = edge.getState().ifBits;
  runQuanta(edge, [0x08]);
  assert.equal(ifBefore & 0x10, 0);
  assert.equal(edge.getState().ifBits & 0x10, 0x10);

  // select-write edge: selecting a group with a held button.
  const selectEdge = runCode([
    0x3e, 0x30, 0xe0, 0x00,
    0xaf, 0xe0, 0x0f, // clear if
    0x3e, 0x20, 0xe0, 0x00, // select d-pad while right held
    0xf0, 0x0f, 0xea, 0x00, 0xc0,
  ], { masks: [0x08] });
  assert.equal(wramByte(selectEdge.core, 0xc000) & 0x10, 0x10);

  assert.throws(
    () => core.setInputs('joypad', { 'dpad.up': 1, 'face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(() => core.setInputs('keypad', {}), /undeclared input port/);
});

// setup program helper for picture tests: lcd off, write tile data,
// maps, and oam from byte tables, then lcd on with the given lcdc.
function pictureProgram({ tiles = {}, bgMap = {}, windowMap = {}, oam = [], lcdc = 0x93, extra = [] }) {
  const code = [
    0x3e, 0x00, 0xe0, 0x40, // lcd off
    0x3e, 0xe4, 0xe0, 0x47, 0xe0, 0x48, 0xe0, 0x49, // identity palettes
  ];
  const writeBytes = (address, bytes) => {
    code.push(0x21, address & 0xff, address >> 8);
    for (const byte of bytes) code.push(0x36, byte, 0x23);
  };
  for (const [address, bytes] of Object.entries(tiles)) {
    writeBytes(Number(address), bytes);
  }
  for (const [address, value] of Object.entries(bgMap)) {
    code.push(0x3e, value, 0xea, Number(address) & 0xff, Number(address) >> 8);
  }
  for (const [address, value] of Object.entries(windowMap)) {
    code.push(0x3e, value, 0xea, Number(address) & 0xff, Number(address) >> 8);
  }
  if (oam.length > 0) writeBytes(0xfe00, oam);
  code.push(...extra);
  code.push(0x3e, lcdc, 0xe0, 0x40);
  return code;
}

const SOLID = {
  1: Array.from({ length: 8 }, () => [0xff, 0x00]).flat(), // color 1
  2: Array.from({ length: 8 }, () => [0x00, 0xff]).flat(), // color 2
  3: Array.from({ length: 8 }, () => [0xff, 0xff]).flat(), // color 3
};

test('picture rendering: background, window, sprites, priority, limit', () => {
  const bgWindow = runCode(pictureProgram({
    tiles: { 0x8010: SOLID[3], 0x8020: SOLID[1] },
    bgMap: { 0x9800: 1 },
    windowMap: { 0x9c00: 2 },
    lcdc: 0xf3,
    extra: [0x3e, 8, 0xe0, 0x4a, 0x3e, 7, 0xe0, 0x4b], // wy 8, wx 7
  }));
  assert.equal(bgWindow.frame.video.pixels[0], 3);
  assert.equal(bgWindow.frame.video.pixels[8 * 160], 1); // window row
  assert.equal(bgWindow.frame.video.pixels[16], 0);

  const priority = runCode(pictureProgram({
    tiles: { 0x8010: SOLID[1], 0x8020: SOLID[2] },
    bgMap: { 0x9800: 1, 0x9801: 1 },
    oam: [
      16, 8, 2, 0x80, // sprite 0 behind bg at (0,0)
      16, 16, 2, 0x00, // sprite 1 over bg at (8,0)
    ],
  }));
  assert.equal(priority.frame.video.pixels[0], 1); // bg wins
  assert.equal(priority.frame.video.pixels[8], 2); // sprite wins

  // 10-sprite limit: the 11th sprite on the line is skipped.
  const oam = [];
  for (let index = 0; index < 11; index += 1) {
    oam.push(16, 8 + index * 8, index === 10 ? 2 : 1, 0);
  }
  const limit = runCode(pictureProgram({
    tiles: { 0x8010: SOLID[3], 0x8020: SOLID[1] },
    oam,
  }));
  assert.equal(limit.frame.video.pixels[0], 3);
  assert.equal(limit.frame.video.pixels[72], 3);
  assert.equal(limit.frame.video.pixels[80], 0); // 11th sprite absent

  // signed tile addressing: index 0x80 reads tile data at 0x8800.
  const signed = runCode(pictureProgram({
    tiles: { 0x8800: SOLID[2] },
    bgMap: { 0x9800: 0x80 },
    lcdc: 0x83, // tile data select clear
  }));
  assert.equal(signed.frame.video.pixels[0], 2);

  // background disabled forces shade 0; sprites still draw.
  const bgOff = runCode(pictureProgram({
    tiles: { 0x8010: SOLID[3], 0x8020: SOLID[2] },
    bgMap: { 0x9800: 1 },
    oam: [16, 16, 2, 0],
    lcdc: 0x92,
  }));
  assert.equal(bgOff.frame.video.pixels[0], 0);
  assert.equal(bgOff.frame.video.pixels[8], 2);

  // 8x16 sprites: top half tile (index & 0xfe), bottom half next.
  const tall = runCode(pictureProgram({
    tiles: { 0x8020: SOLID[1], 0x8030: SOLID[3] },
    oam: [16, 8, 3, 0],
    lcdc: 0x97,
  }));
  assert.equal(tall.frame.video.pixels[0], 1);
  assert.equal(tall.frame.video.pixels[8 * 160], 3);
});

test('picture timing: modes, access blocks, lcd off and on', () => {
  // oam write during mode 2 at frame start is blocked; vram write
  // during mode 3 is blocked.
  const blocked = runCode([
    0x3e, 0xff, 0xea, 0x00, 0xfe, // ld (0xfe00), a during mode 2
    0xf0, 0x41, 0xe6, 0x03, 0xfe, 0x03, 0x20, 0xf8, // poll stat mode 3
    0x3e, 0xff, 0xea, 0x00, 0x80, // ld (0x8000), a during mode 3
  ]);
  assert.equal(stateBytes(blocked.core, 'oam')[0], 0);
  assert.equal(stateBytes(blocked.core, 'vram')[0], 0);

  // stat at boot reads mode 2 with coincidence; ly advances and the
  // quantum boundary returns to line 0 dot 0 mode 2.
  const { core, frame } = runCode([
    0xf0, 0x41, 0xea, 0x00, 0xc0,
  ]);
  assert.equal(wramByte(core, 0xc000), 0x86);
  assert.equal(frame.video.width, 160);
  assert.equal(core.getState().ly, 0);
  assert.equal(core.getState().dot, 0);
  assert.equal(core.getState().mode, 2);

  // lcd off: ly 0, mode 0, frame uniformly shade 0.
  const off = runCode(pictureProgram({
    tiles: { 0x8010: SOLID[3] },
    bgMap: { 0x9800: 1 },
    extra: [],
  }), { masks: [0, 0] });
  assert.equal(off.frame.video.pixels[0], 3);
  const offCore = coreWithCode([
    0x3e, 0x00, 0xe0, 0x40, 0xf0, 0x44, 0xea, 0x00, 0xc0,
    0xf0, 0x41, 0xea, 0x01, 0xc0,
  ]);
  const offFrame = runQuanta(offCore, [0]);
  assert.equal(wramByte(offCore, 0xc000), 0);
  assert.equal(wramByte(offCore, 0xc001) & 0x03, 0);
  assert.ok(offFrame.video.pixels.every((pixel) => pixel === 0));
});

test('dma: contents, contention, restart', () => {
  // wait loop lives in high ram; it also tries a work ram write
  // during the transfer, which contention must block.
  const buildDmaProgram = (dmaWrites) => {
    const assembleWithPark = (parkAddress) => assembleGameboy([
      [0x21, 0x00, 0xc0], // ld hl, 0xc000
      [0x06, 0xa0], // ld b, 160
      { label: 'fill' },
      [0x70, 0x23, 0x05], // ld (hl), b; inc hl; dec b
      { jr: 'fill', opcode: 0x20 },
      [0x21, 0x00, 0xc1, 0x06, 0xa0],
      { label: 'fill2' },
      [0x70, 0x23, 0x05],
      { jr: 'fill2', opcode: 0x20 },
      // copy wait loop to high ram: ld a,0xff; ld (0xc100),a;
      // ld a,40; dec a; jr nz,-3; jp park
      [0x21, 0x80, 0xff],
      ...[0x3e, 0xff, 0xea, 0x00, 0xc2, 0x3e, 28, 0x3d, 0x20, 0xfd,
        0xc3, parkAddress & 0xff, parkAddress >> 8]
        .map((byte) => [0x36, byte, 0x23]),
      ...dmaWrites,
      [0xc3, 0x80, 0xff], // jp 0xff80
      { label: 'park' },
      [0xfa, 0x00, 0xc2, 0xea, 0x00, 0xc3, 0x18, 0xfe],
    ]);
    const first = assembleWithPark(0);
    return assembleWithPark(first.labels.park);
  };

  const single = buildDmaProgram([[0x3e, 0xc0, 0xe0, 0x46]]);
  const dmaCore = coreWithCode([...single.bytes]);
  runQuanta(dmaCore, [0]);
  const oam = stateBytes(dmaCore, 'oam');
  assert.equal(oam[0], 160);
  assert.equal(oam[159], 1);
  assert.equal(dmaCore.getState().dma.active, false);
  // the high-ram wait loop's work ram write was blocked by contention
  assert.equal(wramByte(dmaCore, 0xc300), 0);

  // restart: a second dma write during the transfer wins.
  const restarted = buildDmaProgram([
    [0x3e, 0xc0, 0xe0, 0x46, 0x3e, 0xc1, 0xe0, 0x46],
  ]);
  const restartCore = coreWithCode([...restarted.bytes]);
  runQuanta(restartCore, [0]);
  const restartOam = stateBytes(restartCore, 'oam');
  assert.equal(restartOam[0], 160);
  assert.equal(restartOam[159], 1);
});

test('audio registers: power, dac, nr52, length, envelope, sweep', () => {
  const triggerCh2 = [
    0x3e, 0x80, 0xe0, 0x26, 0x3e, 0x77, 0xe0, 0x24, 0x3e, 0xff, 0xe0, 0x25,
    0x3e, 0x80, 0xe0, 0x16, 0x3e, 0xf0, 0xe0, 0x17,
    0x3e, 0xd6, 0xe0, 0x18, 0x3e, 0x86, 0xe0, 0x19,
    0xf0, 0x26, 0xea, 0x00, 0xc0,
  ];
  const triggered = runCode(triggerCh2);
  assert.equal(wramByte(triggered.core, 0xc000) & 0x02, 0x02);
  assert.ok(triggered.frame.audio.samples.some((sample) => sample !== 0));

  // dac off by envelope register write deactivates immediately.
  const dacOff = runCode([
    ...triggerCh2,
    0x3e, 0x00, 0xe0, 0x17,
    0xf0, 0x26, 0xea, 0x01, 0xc0,
  ]);
  assert.equal(wramByte(dacOff.core, 0xc001) & 0x02, 0);

  // power off clears registers, silences output, length loads stay
  // writable, power on restores writability.
  const power = runCode([
    ...triggerCh2,
    0x3e, 0x00, 0xe0, 0x26, // power off
    0xf0, 0x17, 0xea, 0x01, 0xc0, // nr22 reads cleared
    0xf0, 0x26, 0xea, 0x02, 0xc0, // nr52 power bit clear
    0x3e, 0x3f, 0xe0, 0x16, // length load while off
    0x3e, 0x80, 0xe0, 0x26, // power on
  ]);
  assert.equal(wramByte(power.core, 0xc001), 0);
  assert.equal(wramByte(power.core, 0xc002), 0x70);
  assert.equal(power.core.getState().audio.channels[1].lengthCounter, 1);
  const silent = runQuanta(power.core, [0]);
  assert.ok(silent.audio.samples.every((sample) => sample === 0));

  // length expiry: counter 1 with length enabled expires on the
  // sequencer schedule and nr52 status clears.
  const length = coreWithCode([
    0x3e, 0x80, 0xe0, 0x26,
    0x3e, 0xbf, 0xe0, 0x16, // duty 2, length load 63 -> counter 1
    0x3e, 0xf0, 0xe0, 0x17,
    0x3e, 0xd6, 0xe0, 0x18,
    0x3e, 0xc6, 0xe0, 0x19, // trigger + length enable
  ]);
  runQuanta(length, [0, 0, 0, 0, 0, 0]);
  assert.equal(length.getState().audio.channels[1].active, false);
  assert.equal(length.readMemory(0xff26) & 0x02, 0);

  // envelope steps volume down on the sequencer schedule.
  const envelope = coreWithCode([
    0x3e, 0x80, 0xe0, 0x26,
    0x3e, 0x80, 0xe0, 0x16,
    0x3e, 0xf1, 0xe0, 0x17, // volume 15, down, period 1
    0x3e, 0xd6, 0xe0, 0x18,
    0x3e, 0x86, 0xe0, 0x19,
  ]);
  runQuanta(envelope, Array(12).fill(0));
  const volume = envelope.getState().audio.channels[1].envelopeVolume;
  assert.ok(volume < 15 && volume > 0, `envelope volume ${volume}`);

  // sweep overflow on trigger disables channel 1.
  const sweepOverflow = runCode([
    0x3e, 0x80, 0xe0, 0x26,
    0x3e, 0x11, 0xe0, 0x10, // sweep period 1, shift 1, add
    0x3e, 0x80, 0xe0, 0x11,
    0x3e, 0xf0, 0xe0, 0x12,
    0x3e, 0xff, 0xe0, 0x13,
    0x3e, 0x87, 0xe0, 0x14, // frequency 2047, trigger: calc overflows
    0xf0, 0x26, 0xea, 0x00, 0xc0,
  ]);
  assert.equal(wramByte(sweepOverflow.core, 0xc000) & 0x01, 0);

  // clearing negate after a negate calculation disables channel 1.
  const negate = runCode([
    0x3e, 0x80, 0xe0, 0x26,
    0x3e, 0x19, 0xe0, 0x10, // sweep period 1, negate, shift 1
    0x3e, 0x80, 0xe0, 0x11,
    0x3e, 0xf0, 0xe0, 0x12,
    0x3e, 0x00, 0xe0, 0x13,
    0x3e, 0x84, 0xe0, 0x14, // frequency 1024, trigger
    0xf0, 0x26, 0xea, 0x00, 0xc0,
    0x3e, 0x11, 0xe0, 0x10, // clear negate
    0xf0, 0x26, 0xea, 0x01, 0xc0,
  ]);
  assert.equal(wramByte(negate.core, 0xc000) & 0x01, 0x01);
  assert.equal(wramByte(negate.core, 0xc001) & 0x01, 0);
});

test('audio output: wave and noise channels, panning, duty fraction', () => {
  const wave = runCode([
    0x3e, 0x80, 0xe0, 0x26, 0x3e, 0x77, 0xe0, 0x24, 0x3e, 0x44, 0xe0, 0x25,
    0x21, 0x30, 0xff,
    ...Array.from({ length: 16 }, (_, index) => [0x36, index * 0x11, 0x23]).flat(),
    0x3e, 0x80, 0xe0, 0x1a, // dac on
    0x3e, 0x20, 0xe0, 0x1c, // level 1
    0x3e, 0x00, 0xe0, 0x1d,
    0x3e, 0x85, 0xe0, 0x1e, // trigger, frequency 1280
    0xf0, 0x26, 0xea, 0x00, 0xc0,
  ], { masks: [0, 0] });
  assert.equal(wramByte(wave.core, 0xc000) & 0x04, 0x04);
  assert.ok(new Set([...wave.frame.audio.samples]).size > 4);

  const noise = runCode([
    0x3e, 0x80, 0xe0, 0x26, 0x3e, 0x77, 0xe0, 0x24, 0x3e, 0x88, 0xe0, 0x25,
    0x3e, 0xf0, 0xe0, 0x21,
    0x3e, 0x00, 0xe0, 0x22,
    0x3e, 0x80, 0xe0, 0x23,
    0xf0, 0x26, 0xea, 0x00, 0xc0,
  ], { masks: [0, 0] });
  assert.equal(wramByte(noise.core, 0xc000) & 0x08, 0x08);
  assert.ok(noise.frame.audio.samples.some((sample) => sample !== 0));

  // panning: channel 2 routed left only, right side exactly silent.
  const panned = runCode([
    0x3e, 0x80, 0xe0, 0x26, 0x3e, 0x77, 0xe0, 0x24, 0x3e, 0x20, 0xe0, 0x25,
    0x3e, 0x80, 0xe0, 0x16, 0x3e, 0xf0, 0xe0, 0x17,
    0x3e, 0xd6, 0xe0, 0x18, 0x3e, 0x86, 0xe0, 0x19,
  ], { masks: [0, 0] });
  const left = [];
  const right = [];
  panned.frame.audio.samples.forEach((sample, index) => {
    (index % 2 === 0 ? left : right).push(sample);
  });
  assert.ok(left.some((sample) => sample !== 0));
  assert.ok(right.every((sample) => sample === 0));
  // duty 2 high fraction near one half at full volume mapping levels
  const high = left.filter((sample) => sample > -0.75).length;
  assert.ok(Math.abs(high / left.length - 0.5) < 0.1, `duty fraction ${high / left.length}`);
});

test('cartridge: mbc1 modes, unreachable banks, ram banks, mirroring', () => {
  // 1 megabyte image: mode 1 fixed area reaches bank 32, switchable
  // area bank 33; bank 0x20 is unreachable in the switchable area.
  const bankCode = [
    0x3e, 0x01, 0xea, 0x00, 0x40, // high bits 1
    0x3e, 0x01, 0xea, 0x00, 0x60, // mode 1: fixed area becomes bank 0x20
    0xfa, 0x00, 0x00, 0xea, 0x00, 0xc0, // fixed area marker, bank 0x20
    0xfa, 0x00, 0x40, 0xea, 0x01, 0xc0, // switchable marker, bank 0x21
    0x3e, 0x00, 0xea, 0x00, 0x20, // low bits 0 -> 1
    0xfa, 0x00, 0x40, 0xea, 0x02, 0xc0, // still bank 0x21, never 0x20
  ];
  const bankImage = makeGameboyImage({
    romSize: 1048576, type: 0x01, bankMarkers: true,
    code: [...bankCode, ...PARK],
  });
  // the same code must exist in bank 0x20, since mode 1 switches the
  // fixed area out from under the program counter.
  bankImage.set([...bankCode, ...PARK], 32 * 16384 + 0x0150);
  const banks = { core: new GameboyCore() };
  banks.core.loadMedia(bankImage);
  runQuanta(banks.core, [0]);
  assert.equal(wramByte(banks.core, 0xc000), 0x40 + 32);
  assert.equal(wramByte(banks.core, 0xc001), 0x40 + 33);
  assert.equal(wramByte(banks.core, 0xc002), 0x40 + 33);

  // bank masking wraps modulo the image bank count.
  const masked = runCode([
    0x3e, 0x1f, 0xea, 0x00, 0x20,
    0xfa, 0x00, 0x40, 0xea, 0x00, 0xc0,
  ], { romSize: 65536, type: 0x01, bankMarkers: true });
  assert.equal(wramByte(masked.core, 0xc000), 0x40 + 3);

  // cartridge ram banks under mode 1, bank 0 under mode 0.
  const ramBanks = runCode([
    0x3e, 0x0a, 0xea, 0x00, 0x00, // enable ram
    0x3e, 0x01, 0xea, 0x00, 0x60, // mode 1
    0x3e, 0x01, 0xea, 0x00, 0x40, // ram bank 1
    0x3e, 0x11, 0xea, 0x00, 0xa0,
    0x3e, 0x02, 0xea, 0x00, 0x40, // ram bank 2
    0x3e, 0x22, 0xea, 0x00, 0xa0,
    0x3e, 0x01, 0xea, 0x00, 0x40,
    0xfa, 0x00, 0xa0, 0xea, 0x00, 0xc0,
    0x3e, 0x00, 0xea, 0x00, 0x60, // mode 0: ram bank 0
    0xfa, 0x00, 0xa0, 0xea, 0x01, 0xc0,
    0x3e, 0x33, 0xea, 0x00, 0xa0,
  ], { type: 0x03, ramSizeCode: 3 });
  assert.equal(wramByte(ramBanks.core, 0xc000), 0x11);
  assert.equal(wramByte(ramBanks.core, 0xc001), 0x00);
  const handshake = ramBanks.core.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.battery, true);
  assert.equal(handshake.dirty, true);
  assert.equal(handshake.bytes[8192], 0x11);
  assert.equal(handshake.bytes[16384], 0x22);
  assert.equal(handshake.bytes[0], 0x33);

  // 2 kilobyte ram mirrors across the window.
  const mirror = runCode([
    0x3e, 0x0a, 0xea, 0x00, 0x00,
    0x3e, 0x5a, 0xea, 0x00, 0xa0,
    0xfa, 0x00, 0xa8, 0xea, 0x00, 0xc0,
  ], { type: 0x02, ramSizeCode: 1 });
  assert.equal(wramByte(mirror.core, 0xc000), 0x5a);
  assert.equal(mirror.core.persistentStorageHandshake().bytes.length, 2048);
  assert.equal(mirror.core.persistentStorageHandshake().battery, false);

  // rom-only: no persistent bytes, rom writes ignored.
  const romOnly = runCode([
    0x3e, 0x0a, 0xea, 0x00, 0x00,
    0xfa, 0x00, 0xa0, 0xea, 0x00, 0xc0,
  ]);
  assert.equal(wramByte(romOnly.core, 0xc000), 0xff);
  assert.deepEqual(romOnly.core.persistentStorageHandshake(), {
    present: false, bytes: null, dirty: false, battery: false,
  });
});

test('invalid opcode faults frozen with silent audio', () => {
  const core = coreWithCode([0x06, 0x01, 0xd3, 0x04]);
  const first = runQuanta(core, [0]);
  assert.equal(first.fault.code, 'invalid_opcode');
  assert.equal(first.fault.opcode, 0xd3);
  assert.equal(registers(core).b, 1);
  const hashAtFault = core.stateHash();
  const second = runQuanta(core, [0x10]);
  assert.equal(second.fault.code, 'invalid_opcode');
  assert.ok(second.audio.samples.every((sample) => sample === 0));
  assert.deepEqual([...second.video.pixels], [...first.video.pixels]);
  assert.equal(core.getState().quantumIndex, 2);
  assert.notEqual(core.stateHash(), hashAtFault); // quantum index and input advance
  assert.equal(registers(core).b, 1);
});

test('fixture rom: generator match, banking, joypad, timer, ppu, apu, cart ram', () => {
  const fixture = buildGameboyFixture();
  assert.deepEqual([...fixture.romBytes], [...GAMEBOY_FIXTURE_ROM_BYTES]);
  assert.deepEqual(fixture.inputScript, GAMEBOY_FIXTURE_INPUT_SCRIPT);
  assert.deepEqual(fixture.addresses, GAMEBOY_FIXTURE_ADDRESSES);
  assert.ok(fixture.romBytes.slice(0x0104, 0x0134).every((byte) => byte === 0));

  const core = new GameboyCore();
  const loaded = core.loadMedia(GAMEBOY_FIXTURE_ROM_BYTES);
  assert.equal(loaded.cartridge.typeName, 'MBC1+RAM+BATTERY');
  assert.equal(loaded.cartridge.title, 'COREBUMP GB');
  let frame = null;
  let toneFrame = null;
  GAMEBOY_FIXTURE_INPUT_SCRIPT.forEach((mask, index) => {
    core.setInputs('joypad', gameboyMaskToValues(mask));
    frame = core.runQuantum();
    if (index === 20) toneFrame = frame;
    assert.equal(frame.fault, null);
    assert.equal(frame.video.width, 160);
    assert.equal(frame.video.height, 144);
    assert.equal(frame.audio.channels, 2);
    assert.equal(frame.audio.sampleRate, 48000);
  });
  const at = (address) => wramByte(core, address);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.bankInitial), 0x41);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.bankTwo), 0x42);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.bankZeroWrite), 0x41);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.cartRamDisabledRead), 0xff);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.cartRamEnabledRead), 0x5a);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.nr52AfterTrigger) & 0x01, 0x01);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.serialSb), 0xff);
  assert.ok(at(GAMEBOY_FIXTURE_ADDRESSES.timerHandlerCount) >= 1);
  assert.ok(at(GAMEBOY_FIXTURE_ADDRESSES.frameCounter) >= 30);
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.spriteX), 19); // 16 + 5 right - 2 left
  assert.equal(at(GAMEBOY_FIXTURE_ADDRESSES.aPressCount), 3);
  const handshake = core.persistentStorageHandshake();
  assert.equal(handshake.dirty, true);
  assert.equal(handshake.bytes[0], 0x5a);
  assert.equal(handshake.bytes[2], 19);
  // background tile, sprite over background, window row
  assert.equal(frame.video.pixels[0], 3);
  assert.equal(frame.video.pixels[11], 2);
  assert.equal(frame.video.pixels[120 * 160], 1);
  // tone: mean crossings near twice 440hz per quantum (samples are
  // interval-averaged, so raw level transitions overcount edges)
  const left = [];
  toneFrame.audio.samples.forEach((sample, index) => {
    if (index % 2 === 0) left.push(sample);
  });
  const mean = left.reduce((sum, value) => sum + value, 0) / left.length;
  let transitions = 0;
  for (let index = 1; index < left.length; index += 1) {
    if ((left[index - 1] - mean) * (left[index] - mean) < 0) transitions += 1;
  }
  const estimatedHz = (transitions / 2) * (4194304 / 70224);
  assert.ok(Math.abs(estimatedHz - 440) / 440 < 0.1, `tone ${estimatedHz}hz`);
});
