// snes fixture generator: hand-authored cartridge images for the
// slice 7 core. no copyrighted roms, no boot bytes. the main fixture
// is a lorom battery image that draws a mode 1 scene with a sprite,
// uploads a hand-authored spc700 program through the ipl protocol
// (two blocks, then jump) that keys on a dsp voice with a
// hand-authored brr sample and echoes a counter through the ports,
// increments a battery sram counter, and responds to both joypads
// (auto-read in the nmi handler, sprite moves with left/right).
//
// run: node tools/make-snes-fixture.mjs
// writes fixtures/fixture.sfc, fixtures/snes-fixture-rom.js, and
// fixtures/snes-input-script.js.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bytesToBase64 } from '../src/hash.js';

// tiny 65816 emitter: bytes, words, labels, relative branches, and
// absolute/long label references. instruction bytes are written
// directly from the behavioral spec opcode table.
export function assemble65816(origin, build) {
  const bytes = [];
  const labels = {};
  const fixups = [];
  const emitter = {
    b(...values) {
      for (const value of values) bytes.push(value & 0xff);
    },
    w(value) {
      bytes.push(value & 0xff, (value >> 8) & 0xff);
    },
    label(name) {
      labels[name] = origin + bytes.length;
    },
    here() {
      return origin + bytes.length;
    },
    branch(opcode, name) {
      fixups.push({ kind: 'branch', at: bytes.length + 1, name });
      bytes.push(opcode, 0);
    },
    abs(opcode, name) {
      fixups.push({ kind: 'word', at: bytes.length + 1, name });
      bytes.push(opcode, 0, 0);
    },
    absX(opcode, name) {
      emitter.abs(opcode, name);
    },
    data(dataBytes) {
      for (const value of dataBytes) bytes.push(value & 0xff);
    },
  };
  build(emitter);
  for (const fixup of fixups) {
    const target = labels[fixup.name];
    if (target === undefined) throw new Error(`unknown label ${fixup.name}`);
    if (fixup.kind === 'branch') {
      const offset = target - (origin + fixup.at + 1);
      if (offset < -128 || offset > 127) {
        throw new Error(`branch to ${fixup.name} out of range: ${offset}`);
      }
      bytes[fixup.at] = offset & 0xff;
    } else {
      bytes[fixup.at] = target & 0xff;
      bytes[fixup.at + 1] = (target >> 8) & 0xff;
    }
  }
  return { bytes: Uint8Array.from(bytes), labels };
}

// tiny spc700 emitter with the same shape.
export function assembleSpc700(origin, build) {
  return assemble65816(origin, build);
}

function romChecksum(bytes) {
  let size = 1;
  while (size < bytes.length) size <<= 1;
  let sum = 0;
  for (let index = 0; index < size; index += 1) {
    let offset = index;
    if (offset >= bytes.length) {
      const base = size >> 1;
      offset = base + ((index - base) % (bytes.length - base));
    }
    sum = (sum + bytes[offset]) & 0xffff;
  }
  return sum;
}

const HEADER_OFFSETS = { lorom: 0x7fc0, hirom: 0xffc0, exhirom: 0x40ffc0 };
const MAP_MODES = { lorom: 0x20, hirom: 0x21, exhirom: 0x25 };

// build a cartridge image with a valid internal header. writes are
// { offset, bytes } into the image; vectors name cpu offsets.
export function makeSnesImage(options = {}) {
  const mapping = options.mapping ?? 'lorom';
  const size = options.size ?? (mapping === 'lorom' ? 32768 : mapping === 'hirom' ? 65536 : 0x440000);
  const image = new Uint8Array(size);
  for (const write of options.writes ?? []) {
    image.set(write.bytes, write.offset);
  }
  const at = options.headerOffset ?? HEADER_OFFSETS[mapping];
  const title = (options.title ?? 'COREBUMP FIXTURE').padEnd(21, ' ').slice(0, 21);
  for (let index = 0; index < 21; index += 1) image[at + index] = title.charCodeAt(index);
  image[at + 0x15] = options.mapMode ?? MAP_MODES[mapping];
  image[at + 0x16] = options.cartridgeType ?? 0x00;
  let romSizeByte = 5;
  while ((1024 << romSizeByte) < size) romSizeByte += 1;
  image[at + 0x17] = options.romSizeByte ?? romSizeByte;
  image[at + 0x18] = options.sramSizeByte ?? 0;
  image[at + 0x19] = options.region ?? 1;
  image[at + 0x1a] = options.licensee ?? 0;
  image[at + 0x1b] = options.version ?? 0;
  const vectors = {
    cop: 0x8000, brk: 0x8000, abort: 0x8000, nmi: 0x8000,
    irq: 0x8000, reset: 0x8000, ...(options.vectors ?? {}),
  };
  const putVector = (offset, value) => {
    image[at + offset] = value & 0xff;
    image[at + offset + 1] = (value >> 8) & 0xff;
  };
  putVector(0x24, vectors.cop);
  putVector(0x26, vectors.brk);
  putVector(0x28, vectors.abort);
  putVector(0x2a, vectors.nmi);
  putVector(0x2e, vectors.irq);
  putVector(0x34, vectors.cop);
  putVector(0x38, vectors.abort);
  putVector(0x3a, vectors.nmi);
  putVector(0x3c, vectors.reset);
  putVector(0x3e, vectors.irq);
  for (const [offset, value] of Object.entries(options.headerBytes ?? {})) {
    image[at + Number(offset)] = value;
  }
  // checksum last, over the finished image with the checksum fields
  // zeroed, then complement written so the relation holds. the sum
  // the core recomputes includes the checksum bytes themselves, so
  // iterate: choose checksum C with sum(image with C and ~C) == C.
  // the pair contributes 0xff + 0xff = 0x1fe regardless of C, so
  // C = base + 0x1fe where base is the sum with both fields zero.
  image[at + 0x1c] = 0;
  image[at + 0x1d] = 0;
  image[at + 0x1e] = 0;
  image[at + 0x1f] = 0;
  const checksum = (romChecksum(image) + 0x1fe) & 0xffff;
  const complement = checksum ^ 0xffff;
  image[at + 0x1c] = complement & 0xff;
  image[at + 0x1d] = complement >> 8;
  image[at + 0x1e] = checksum & 0xff;
  image[at + 0x1f] = checksum >> 8;
  if (options.breakChecksum) image[at + 0x1e] ^= 0xff;
  return image;
}

// lorom image with code at bank 0 $8000 (file offset 0).
export function makeLoromImage(code, options = {}) {
  return makeSnesImage({
    mapping: 'lorom',
    ...options,
    writes: [{ offset: 0, bytes: code }, ...(options.writes ?? [])],
  });
}

// hirom image with code at bank 0 $8000 (file offset $8000).
export function makeHiromImage(code, options = {}) {
  return makeSnesImage({
    mapping: 'hirom',
    ...options,
    writes: [{ offset: 0x8000, bytes: code }, ...(options.writes ?? [])],
  });
}

// exhirom image with code at bank 0 $8000 (file offset $408000).
export function makeExhiromImage(code, options = {}) {
  return makeSnesImage({
    mapping: 'exhirom',
    ...options,
    writes: [{ offset: 0x408000, bytes: code }, ...(options.writes ?? [])],
  });
}

export const SNES_FIXTURE_ADDRESSES = {
  sramCount: 0x0200,
  frameCount: 0x0201,
  joy1Low: 0x0202,
  joy1High: 0x0203,
  spcCounter: 0x0204,
  spriteX: 0x0205,
  irqCount: 0x0206,
  brkCount: 0x0207,
  copCount: 0x0208,
  ready: 0x0209,
};

function fixtureSpcProgram() {
  return assembleSpc700(0x0200, (e) => {
    const setDsp = (register, value) => {
      e.b(0x8f, register, 0xf2); // mov $f2,#register
      e.b(0x8f, value, 0xf3); // mov $f3,#value
    };
    e.b(0x8f, 0x81, 0xf1); // mov $f1,#$81 (timer 0 on, ipl window on)
    e.b(0x8f, 0x10, 0xfa); // mov $fa,#$10 (timer 0 target)
    setDsp(0x5d, 0x03); // dir: directory at $0300
    setDsp(0x00, 0x7f); // voll
    setDsp(0x01, 0x7f); // volr
    setDsp(0x02, 0x00); // pitchl
    setDsp(0x03, 0x04); // pitchh (pitch $0400: quarter rate)
    setDsp(0x04, 0x00); // srcn
    setDsp(0x05, 0x8f); // adsr1: enable, attack 15
    setDsp(0x06, 0xe0); // adsr2: sustain level 7
    setDsp(0x0c, 0x7f); // mvoll
    setDsp(0x1c, 0x7f); // mvolr
    setDsp(0x6c, 0x00); // flg: unmute
    setDsp(0x4c, 0x01); // kon voice 0
    e.label('loop');
    e.b(0xab, 0x10); // inc $10
    e.b(0xe4, 0x10); // mov a,$10
    e.b(0xc4, 0xf4); // mov $f4,a (port 0 counter)
    e.b(0xe4, 0xfd); // mov a,$fd (timer 0 counter, read clears)
    e.b(0xc4, 0x11); // mov $11,a
    e.branch(0x2f, 'loop'); // bra loop
  }).bytes;
}

function fixtureSampleData() {
  // directory at $0300: entry 0 start $0310, loop $0310. brr block
  // at $0310: shift 12, filter 0, loop+end, eight +6 nibbles then
  // eight -6: at pitch $0400 the 16-sample loop plays over 64
  // output samples, a continuous 500hz square. (alternating
  // nibbles at pitch $1000 was a 16khz nyquist buzz, oz 2027-01-01.)
  const data = new Uint8Array(0x19);
  data[0] = 0x10;
  data[1] = 0x03;
  data[2] = 0x10;
  data[3] = 0x03;
  data[0x10] = 0xc3;
  for (let index = 0; index < 4; index += 1) data[0x11 + index] = 0x66;
  for (let index = 4; index < 8; index += 1) data[0x11 + index] = 0xaa;
  return data;
}

function fixtureTiles() {
  // bg1 4bpp tiles: 0 transparent, 1 solid color 1, 2 solid color 2
  const tile = (plane) => {
    const bytes = new Uint8Array(32);
    for (let row = 0; row < 8; row += 1) {
      if (plane === 0) bytes[row * 2] = 0xff;
      if (plane === 1) bytes[row * 2 + 1] = 0xff;
    }
    return bytes;
  };
  const bg1 = new Uint8Array(96);
  bg1.set(tile(0), 32);
  bg1.set(tile(1), 64);
  // bg3 2bpp tile 1 solid color 1, tile 2 checker color 2
  const bg3 = new Uint8Array(48);
  for (let row = 0; row < 8; row += 1) {
    bg3[16 + row * 2] = 0xff;
    bg3[32 + row * 2 + 1] = row % 2 === 0 ? 0xaa : 0x55;
  }
  // sprite 4bpp tile 0 solid color 1
  const sprite = tile(0);
  return { bg1, bg3, sprite };
}

function fixtureTilemaps() {
  const bg1 = new Uint8Array(32 * 32 * 2);
  const bg3 = new Uint8Array(32 * 32 * 2);
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      const at = (y * 32 + x) * 2;
      const border = x === 0 || y === 0 || x === 31 || y === 31;
      bg1[at] = border ? 1 : 2;
      if (y >= 10 && y < 14) {
        bg3[at] = 2;
        bg3[at + 1] = 0x24; // priority 1, palette 1
      }
    }
  }
  return { bg1, bg3 };
}

function fixturePalette() {
  const palette = new Uint8Array(512);
  const set = (index, color) => {
    palette[index * 2] = color & 0xff;
    palette[index * 2 + 1] = color >> 8;
  };
  set(0, 0x0000);
  set(1, 0x001f); // red
  set(2, 0x03e0); // green
  set(3, 0x7c00); // blue
  set(5, 0x7fff); // bg3 color 1 (palette 1) white
  set(6, 0x03ff); // bg3 color 2 yellow
  set(129, 0x7fff); // sprite color 1 white
  return palette;
}

export function makeMainSnesFixture() {
  const spcProgram = fixtureSpcProgram();
  const sampleData = fixtureSampleData();
  const tiles = fixtureTiles();
  const tilemaps = fixtureTilemaps();
  const palette = fixturePalette();
  const program = assemble65816(0x8000, (e) => {
    const staAbs = (address) => e.b(0x8d, address & 0xff, address >> 8);
    const ldaImm = (value) => e.b(0xa9, value);
    // dma setup helper: channel 0, source label in bank 0.
    const dma = (label, length, bbad, mode) => {
      ldaImm(mode); staAbs(0x4300);
      ldaImm(bbad); staAbs(0x4301);
      // a1t low/high from label via absolute loads of immediate
      // bytes are not available; use lda label (absolute) is wrong.
      // the emitter word fixup with opcode $a9 and 8-bit a loads the
      // low byte then the high byte as the next opcode, so emit a
      // 16-bit immediate load instead: rep #$20 already cleared by
      // sep #$20 in setup; temporarily widen.
      e.b(0xc2, 0x20); // rep #$20
      e.abs(0xa9, label); // lda #label
      staAbs(0x4302); // sta $4302 (16-bit: a1tl/a1th)
      e.b(0xe2, 0x20); // sep #$20
      ldaImm(0x00); staAbs(0x4304);
      e.b(0xc2, 0x20);
      e.b(0xa9, length & 0xff, length >> 8); // lda #length
      staAbs(0x4305);
      e.b(0xe2, 0x20);
      ldaImm(0x01); staAbs(0x420b);
    };
    const vmadd = (word) => {
      e.b(0xc2, 0x20);
      e.b(0xa9, word & 0xff, word >> 8);
      staAbs(0x2116);
      e.b(0xe2, 0x20);
    };

    e.label('reset');
    e.b(0x78); // sei
    e.b(0x18); // clc
    e.b(0xfb); // xce (native)
    e.b(0xc2, 0x30); // rep #$30
    e.b(0xa2, 0xff, 0x1f); // ldx #$1fff
    e.b(0x9a); // txs
    e.b(0xa9, 0x00, 0x00); // lda #$0000
    e.b(0x5b); // tcd
    e.b(0xe2, 0x20); // sep #$20 (8-bit a, 16-bit index)
    ldaImm(0x8f); staAbs(0x2100); // inidisp forced blank
    ldaImm(0x01); staAbs(0x2105); // bgmode 1
    ldaImm(0x10); staAbs(0x2107); // bg1sc tilemap $1000 (base bits 7-2)
    ldaImm(0x14); staAbs(0x2109); // bg3sc tilemap $1400
    ldaImm(0x02); staAbs(0x210b); // bg12nba bg1 char $2000
    ldaImm(0x03); staAbs(0x210c); // bg34nba bg3 char $3000
    ldaImm(0x00); staAbs(0x2101); // obsel
    ldaImm(0x80); staAbs(0x2115); // vmain increment after high (bit 7)
    vmadd(0x2000); dma('bg1Tiles', tiles.bg1.length, 0x18, 0x01);
    vmadd(0x3000); dma('bg3Tiles', tiles.bg3.length, 0x18, 0x01);
    vmadd(0x0000); dma('spriteTile', tiles.sprite.length, 0x18, 0x01);
    vmadd(0x1000); dma('bg1Map', tilemaps.bg1.length, 0x18, 0x01);
    vmadd(0x1400); dma('bg3Map', tilemaps.bg3.length, 0x18, 0x01);
    ldaImm(0x00); staAbs(0x2121); // cgadd 0
    dma('palette', palette.length, 0x22, 0x00);
    // sprite 0 at (100, 100): oam pair writes
    ldaImm(0x00); staAbs(0x2102); staAbs(0x2103);
    ldaImm(100); staAbs(0x2104); // x latch
    ldaImm(99); staAbs(0x2104); // y commit
    ldaImm(0x00); staAbs(0x2104); // tile latch
    ldaImm(0x20); staAbs(0x2104); // attr priority 2 commit
    ldaImm(100); staAbs(0x0205); // spriteX shadow
    ldaImm(0x15); staAbs(0x212c); // tm bg1+bg3+obj
    // battery sram counter at $70:0000
    e.b(0xaf, 0x00, 0x00, 0x70); // lda $70:0000
    e.b(0x1a); // inc a
    e.b(0x8f, 0x00, 0x00, 0x70); // sta $70:0000
    staAbs(0x0200);
    // spc upload: wait for ready signature
    e.label('waitAa');
    e.b(0xad, 0x40, 0x21); // lda $2140
    e.b(0xc9, 0xaa); // cmp #$aa
    e.branch(0xd0, 'waitAa');
    e.label('waitBb');
    e.b(0xad, 0x41, 0x21);
    e.b(0xc9, 0xbb);
    e.branch(0xd0, 'waitBb');
    const upload = (label, length, dest) => {
      ldaImm(dest & 0xff); staAbs(0x2142);
      ldaImm(dest >> 8); staAbs(0x2143);
      ldaImm(0x01); staAbs(0x2141);
      ldaImm(0xcc); staAbs(0x2140);
      e.label(`waitEcho${label}`);
      e.b(0xad, 0x40, 0x21);
      e.b(0xc9, 0xcc);
      e.branch(0xd0, `waitEcho${label}`);
      e.b(0xa2, 0x00, 0x00); // ldx #$0000
      e.label(`loop${label}`);
      e.absX(0xbd, label); // lda label,x
      staAbs(0x2141);
      e.b(0x8a); // txa
      staAbs(0x2140);
      e.label(`waitIdx${label}`);
      e.b(0xcd, 0x40, 0x21); // cmp $2140
      e.branch(0xd0, `waitIdx${label}`);
      e.b(0xe8); // inx
      e.b(0xe0, length & 0xff, length >> 8); // cpx #length
      e.branch(0xd0, `loop${label}`);
    };
    upload('spcProgram', spcProgram.length, 0x0200);
    // restart for block 2: apuio0 = last index + 2
    const restartValue = ((spcProgram.length - 1) + 2) & 0xff;
    ldaImm(0x00); staAbs(0x2142);
    ldaImm(0x03); staAbs(0x2143);
    ldaImm(0x01); staAbs(0x2141);
    ldaImm(restartValue); staAbs(0x2140);
    e.label('waitRestart');
    e.b(0xad, 0x40, 0x21);
    e.b(0xc9, restartValue);
    e.branch(0xd0, 'waitRestart');
    e.b(0xa2, 0x00, 0x00);
    e.label('loopSample');
    e.absX(0xbd, 'sampleData');
    staAbs(0x2141);
    e.b(0x8a);
    staAbs(0x2140);
    e.label('waitIdxSample');
    e.b(0xcd, 0x40, 0x21);
    e.branch(0xd0, 'waitIdxSample');
    e.b(0xe8);
    e.b(0xe0, sampleData.length & 0xff, sampleData.length >> 8);
    e.branch(0xd0, 'loopSample');
    // jump to $0200: apuio1 = 0, apuio0 = last index + 2
    const jumpValue = ((sampleData.length - 1) + 2) & 0xff;
    ldaImm(0x00); staAbs(0x2142);
    ldaImm(0x02); staAbs(0x2143);
    ldaImm(0x00); staAbs(0x2141);
    ldaImm(jumpValue); staAbs(0x2140);
    ldaImm(0x0f); staAbs(0x2100); // inidisp on
    ldaImm(0x81); staAbs(0x4200); // nmi + auto-joy
    ldaImm(0xa5); staAbs(0x0209); // ready marker
    e.b(0x58); // cli
    e.label('main');
    e.b(0xcb); // wai
    e.branch(0x80, 'main'); // bra main

    e.label('nmi');
    e.b(0xee, 0x01, 0x02); // inc $0201
    e.b(0xad, 0x18, 0x42); staAbs(0x0202); // joy1 low
    e.b(0xad, 0x19, 0x42); staAbs(0x0203); // joy1 high
    e.b(0xad, 0x40, 0x21); staAbs(0x0204); // spc counter
    e.b(0xad, 0x19, 0x42); // joy1 high
    e.b(0x29, 0x01); // and #$01 (right)
    e.branch(0xf0, 'noRight');
    e.b(0xee, 0x05, 0x02); // inc spriteX
    e.label('noRight');
    e.b(0xad, 0x19, 0x42);
    e.b(0x29, 0x02); // and #$02 (left)
    e.branch(0xf0, 'noLeft');
    e.b(0xce, 0x05, 0x02); // dec spriteX
    e.label('noLeft');
    ldaImm(0x00); staAbs(0x2102); staAbs(0x2103);
    e.b(0xad, 0x05, 0x02); staAbs(0x2104); // x latch
    ldaImm(99); staAbs(0x2104); // y commit
    e.b(0xad, 0x10, 0x42); // read $4210 clear nmi flag
    e.b(0x40); // rti
    e.label('irq');
    e.b(0xee, 0x06, 0x02);
    e.b(0x40);
    e.label('brk');
    e.b(0xee, 0x07, 0x02);
    e.b(0x40);
    e.label('cop');
    e.b(0xee, 0x08, 0x02);
    e.b(0x40);

    e.label('spcProgram'); e.data(spcProgram);
    e.label('sampleData'); e.data(sampleData);
    e.label('bg1Tiles'); e.data(tiles.bg1);
    e.label('bg3Tiles'); e.data(tiles.bg3);
    e.label('spriteTile'); e.data(tiles.sprite);
    e.label('bg1Map'); e.data(tilemaps.bg1);
    e.label('bg3Map'); e.data(tilemaps.bg3);
    e.label('palette'); e.data(palette);
  });
  return makeLoromImage(program.bytes, {
    title: 'COREBUMP SNES FIXTURE',
    cartridgeType: 0x02, // rom + ram + battery
    sramSizeByte: 3, // 8 kb
    vectors: {
      reset: program.labels.reset,
      nmi: program.labels.nmi,
      irq: program.labels.irq,
      brk: program.labels.brk,
      cop: program.labels.cop,
    },
  });
}

// deterministic input script: [port1Mask, port2Mask] per quantum,
// masks in serial order (b y select start up down left right a x l
// r = bits 0..11). right held, then a, then left, port 2 taps b.
export const SNES_FIXTURE_INPUT_SCRIPT = [
  ...Array.from({ length: 6 }, () => [0, 0]),
  ...Array.from({ length: 8 }, () => [128, 0]),
  ...Array.from({ length: 4 }, () => [256, 1]),
  ...Array.from({ length: 6 }, () => [64, 0]),
  ...Array.from({ length: 16 }, () => [0, 0]),
];

export function snesFixtureRomModuleText() {
  const bytes = makeMainSnesFixture();
  return `// generated by tools/make-snes-fixture.mjs; do not edit by hand.
// hand-authored snes fixture rom: lorom battery image, mode 1 scene,
// sprite, spc700 upload with dsp voice, sram counter. no copyrighted
// rom or boot bytes.
import { base64ToBytes } from '../src/hash.js';

export const SNES_FIXTURE_ROM_BYTES = base64ToBytes('${bytesToBase64(bytes)}');

export const SNES_FIXTURE_ADDRESSES = ${JSON.stringify(SNES_FIXTURE_ADDRESSES, null, 2)};
`;
}

export function snesInputScriptModuleText() {
  return `// generated by tools/make-snes-fixture.mjs; do not edit by hand.
// deterministic input script for the snes fixture rom: one
// [port1Mask, port2Mask] pair per quantum, masks in serial order
// (b y select start up down left right a x l r = bits 0..11).
export const SNES_FIXTURE_INPUT_SCRIPT = ${JSON.stringify(SNES_FIXTURE_INPUT_SCRIPT)};
`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  writeFileSync(join(rootDir, 'fixtures', 'fixture.sfc'), makeMainSnesFixture());
  writeFileSync(join(rootDir, 'fixtures', 'snes-fixture-rom.js'), snesFixtureRomModuleText());
  writeFileSync(join(rootDir, 'fixtures', 'snes-input-script.js'), snesInputScriptModuleText());
  console.log('snes fixture written: fixtures/fixture.sfc, fixtures/snes-fixture-rom.js, fixtures/snes-input-script.js');
}
