// gba fixture generator: hand-authored cartridge image for the
// slice 9 core. no copyrighted roms, no bios or logo bytes (the
// header logo area is zero; skip-boot does not check it). the
// fixture runs arm code that sets up a mode 0 scene with a sprite,
// copies tile data by dma, starts psg and direct sound, increments
// an sram boot counter, installs a vblank irq handler, and loops
// on VBlankIntrWait calling a thumb subroutine that moves the
// sprite with the d-pad and counts a presses.
//
// run: node tools/make-gba-fixture.mjs
// writes fixtures/fixture.gba, fixtures/gba-fixture-rom.js, and
// fixtures/gba-input-script.js.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bytesToBase64 } from '../src/hash.js';

export const GBA_FIXTURE_ADDRESSES = {
  frameCounter: 0x03000000,
  spriteX: 0x03000004,
  thumbCounter: 0x03000008,
  aCount: 0x0300000c,
  sramCounter: 0x0e000000,
};

// tiny arm emitter: words, labels, branches, literal pool. encodings
// written directly from the behavioral spec instruction formats.
export function assembleArm(origin, build) {
  const bytes = [];
  const labels = {};
  const fixups = [];
  const literals = [];
  const emitter = {
    word(value) {
      const v = value >>> 0;
      bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
    },
    half(value) {
      bytes.push(value & 0xff, (value >> 8) & 0xff);
    },
    data(dataBytes) {
      for (const value of dataBytes) bytes.push(value & 0xff);
    },
    label(name) {
      labels[name] = origin + bytes.length;
    },
    here() {
      return origin + bytes.length;
    },
    align(alignment = 4) {
      while (bytes.length % alignment !== 0) bytes.push(0);
    },
    b(name, cond = 0xe) {
      fixups.push({ kind: 'branch', at: bytes.length, name });
      emitter.word((cond << 28) | 0x0a000000);
    },
    bl(name) {
      fixups.push({ kind: 'branch', at: bytes.length, name });
      emitter.word(0xeb000000);
    },
    bx(reg) {
      emitter.word(0xe12fff10 | reg);
    },
    aluImm(opcode, rd, rn, imm, setFlags = false) {
      // imm must be an 8-bit rotated immediate; find the rotation
      for (let rotate = 0; rotate < 16; rotate += 1) {
        const shift = rotate * 2;
        const rotated = shift === 0 ? imm >>> 0
          : (((imm << shift) | (imm >>> (32 - shift))) >>> 0);
        if (rotated <= 0xff) {
          emitter.word(0xe2000000 | (opcode << 21) | (setFlags ? 0x100000 : 0)
            | (rn << 16) | (rd << 12) | (rotate << 8) | rotated);
          return;
        }
      }
      throw new Error(`immediate ${imm} is not a rotated 8-bit value`);
    },
    movImm(rd, imm) { emitter.aluImm(13, rd, 0, imm); },
    addImm(rd, rn, imm) { emitter.aluImm(4, rd, rn, imm); },
    subImm(rd, rn, imm) { emitter.aluImm(2, rd, rn, imm); },
    cmpImm(rn, imm) { emitter.aluImm(10, 0, rn, imm, true); },
    aluReg(opcode, rd, rn, rm, setFlags = false) {
      emitter.word(0xe0000000 | (opcode << 21) | (setFlags ? 0x100000 : 0)
        | (rn << 16) | (rd << 12) | rm);
    },
    movReg(rd, rm) { emitter.aluReg(13, rd, 0, rm); },
    loadStore(load, byte, rd, rn, offset) {
      const up = offset >= 0;
      emitter.word(0xe5000000 | (up ? 0x800000 : 0) | (byte ? 0x400000 : 0)
        | (load ? 0x100000 : 0) | (rn << 16) | (rd << 12) | Math.abs(offset));
    },
    ldr(rd, rn, offset = 0) { emitter.loadStore(true, false, rd, rn, offset); },
    str(rd, rn, offset = 0) { emitter.loadStore(false, false, rd, rn, offset); },
    ldrb(rd, rn, offset = 0) { emitter.loadStore(true, true, rd, rn, offset); },
    strb(rd, rn, offset = 0) { emitter.loadStore(false, true, rd, rn, offset); },
    loadStoreHalf(load, rd, rn, offset) {
      const up = offset >= 0;
      const magnitude = Math.abs(offset);
      emitter.word(0xe1c000b0 | (up ? 0x800000 : 0) | (load ? 0x100000 : 0)
        | (rn << 16) | (rd << 12) | ((magnitude >> 4) << 8) | (magnitude & 0xf));
    },
    ldrh(rd, rn, offset = 0) { emitter.loadStoreHalf(true, rd, rn, offset); },
    strh(rd, rn, offset = 0) { emitter.loadStoreHalf(false, rd, rn, offset); },
    ldrLiteral(rd, value) {
      fixups.push({ kind: 'literal', at: bytes.length, rd, value: value >>> 0 });
      emitter.word(0xe59f0000 | (rd << 12));
    },
    ldrLiteralLabel(rd, name) {
      fixups.push({ kind: 'labelLiteral', at: bytes.length, rd, name });
      emitter.word(0xe59f0000 | (rd << 12));
    },
    adr(rd, name) {
      fixups.push({ kind: 'adr', at: bytes.length, rd, name });
      emitter.word(0xe28f0000 | (rd << 12));
    },
    swi(number) {
      emitter.word(0xef000000 | (number << 16));
    },
    stmdb(rn, list, writeback = true) {
      let mask = 0;
      for (const reg of list) mask |= 1 << reg;
      emitter.word(0xe9000000 | (writeback ? 0x200000 : 0) | (rn << 16) | mask);
    },
    ldmia(rn, list, writeback = true) {
      let mask = 0;
      for (const reg of list) mask |= 1 << reg;
      emitter.word(0xe8900000 | (writeback ? 0x200000 : 0) | (rn << 16) | mask);
    },
  };
  build(emitter);
  emitter.align(4);
  const poolStart = bytes.length;
  const poolIndex = new Map();
  for (const fixup of fixups) {
    if (fixup.kind === 'labelLiteral') fixup.value = labels[fixup.name];
    if (fixup.kind !== 'literal' && fixup.kind !== 'labelLiteral') continue;
    if (fixup.value === undefined) throw new Error(`unknown label ${fixup.name}`);
    if (!poolIndex.has(fixup.value)) {
      poolIndex.set(fixup.value, poolStart + poolIndex.size * 4);
      emitter.word(fixup.value);
    }
  }
  for (const fixup of fixups) {
    const at = fixup.at;
    const instructionAddress = origin + at;
    let word = (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
      | (bytes[at + 3] << 24)) >>> 0;
    if (fixup.kind === 'branch') {
      const target = labels[fixup.name];
      if (target === undefined) throw new Error(`unknown label ${fixup.name}`);
      const offset = (target - (instructionAddress + 8)) / 4;
      word = (word | (offset & 0xffffff)) >>> 0;
    } else if (fixup.kind === 'literal' || fixup.kind === 'labelLiteral') {
      const poolAddress = origin + poolIndex.get(fixup.value);
      const offset = poolAddress - (instructionAddress + 8);
      if (offset < 0 || offset > 0xfff) throw new Error('literal pool out of range');
      word = (word | offset) >>> 0;
    } else if (fixup.kind === 'adr') {
      const target = labels[fixup.name];
      if (target === undefined) throw new Error(`unknown label ${fixup.name}`);
      const offset = target - (instructionAddress + 8);
      if (offset < 0 || offset > 0xff) {
        throw new Error(`adr to ${fixup.name} out of range: ${offset}`);
      }
      word = (word | offset) >>> 0;
    }
    bytes[at] = word & 0xff;
    bytes[at + 1] = (word >> 8) & 0xff;
    bytes[at + 2] = (word >> 16) & 0xff;
    bytes[at + 3] = (word >> 24) & 0xff;
  }
  return { bytes: Uint8Array.from(bytes), labels };
}

// tiny thumb emitter: halfwords, labels, literal pool for ldr.
export function assembleThumb(origin, build) {
  const bytes = [];
  const labels = {};
  const fixups = [];
  const emitter = {
    half(value) {
      bytes.push(value & 0xff, (value >> 8) & 0xff);
    },
    word(value) {
      const v = value >>> 0;
      bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
    },
    data(dataBytes) {
      for (const value of dataBytes) bytes.push(value & 0xff);
    },
    label(name) {
      labels[name] = origin + bytes.length;
    },
    here() {
      return origin + bytes.length;
    },
    align(alignment = 4) {
      while (bytes.length % alignment !== 0) bytes.push(0);
    },
    ldrLiteral(rd, value) {
      fixups.push({ at: bytes.length, rd, value: value >>> 0 });
      emitter.half(0x4800 | (rd << 8));
    },
  };
  build(emitter);
  emitter.align(4);
  const poolStart = bytes.length;
  const poolIndex = new Map();
  for (const fixup of fixups) {
    if (!poolIndex.has(fixup.value)) {
      poolIndex.set(fixup.value, poolStart + poolIndex.size * 4);
      emitter.word(fixup.value);
    }
  }
  for (const fixup of fixups) {
    const instructionAddress = origin + fixup.at;
    const poolAddress = origin + poolIndex.get(fixup.value);
    const base = (instructionAddress + 4) & ~2;
    const offset = poolAddress - base;
    if (offset < 0 || offset % 4 !== 0 || offset / 4 > 0xff) {
      throw new Error('thumb literal pool out of range');
    }
    const half = 0x4800 | (fixup.rd << 8) | (offset / 4);
    bytes[fixup.at] = half & 0xff;
    bytes[fixup.at + 1] = half >> 8;
  }
  return { bytes: Uint8Array.from(bytes), labels };
}

// build a cartridge image: entry branch at 0, zeroed logo area,
// header fields, complement check. writes are { offset, bytes }.
export function makeGbaImage(options = {}) {
  const size = options.size ?? 32768;
  const image = new Uint8Array(size);
  for (const write of options.writes ?? []) {
    image.set(write.bytes, write.offset);
  }
  // entry branch to 0xc0 (past the header)
  const entryOffset = (0xc0 - 8) / 4;
  const entry = (0xea000000 | entryOffset) >>> 0;
  image[0] = entry & 0xff;
  image[1] = (entry >> 8) & 0xff;
  image[2] = (entry >> 16) & 0xff;
  image[3] = (entry >> 24) & 0xff;
  const title = (options.title ?? 'COREBUMP GBA').padEnd(12, '\0').slice(0, 12);
  for (let index = 0; index < 12; index += 1) image[0xa0 + index] = title.charCodeAt(index);
  const gameCode = (options.gameCode ?? 'CBGB').padEnd(4, ' ').slice(0, 4);
  for (let index = 0; index < 4; index += 1) image[0xac + index] = gameCode.charCodeAt(index);
  const makerCode = (options.makerCode ?? '01').padEnd(2, ' ').slice(0, 2);
  image[0xb0] = makerCode.charCodeAt(0);
  image[0xb1] = makerCode.charCodeAt(1);
  image[0xb2] = options.fixedByte ?? 0x96;
  image[0xb3] = 0;
  image[0xb4] = 0;
  image[0xbc] = options.version ?? 0;
  let sum = 0x19;
  for (let index = 0xa0; index <= 0xbc; index += 1) sum += image[index];
  image[0xbd] = options.complement ?? ((-sum) & 0xff);
  if (options.backupString) {
    const at = options.backupStringAt ?? (size - 256);
    for (let index = 0; index < options.backupString.length; index += 1) {
      image[at + index] = options.backupString.charCodeAt(index);
    }
  }
  return image;
}

function thumbSubroutine(origin) {
  return assembleThumb(origin, (e) => {
    e.half(0xb5f0); // push {r4-r7, lr}
    e.ldrLiteral(4, 0x04000130); // keyinput
    e.half(0x6825); // ldr r5, [r4]
    e.ldrLiteral(6, GBA_FIXTURE_ADDRESSES.spriteX);
    e.half(0x6837); // ldr r7, [r6]
    e.half(0x2010); // mov r0, #16 (right bit)
    e.half(0x4205); // tst r5, r0
    e.half(0xd100); // bne +0 (skip increment when released)
    e.half(0x1c7f); // add r7, r7, #1... encoding below fixed by hand
    e.half(0x2020); // mov r0, #32 (left bit)
    e.half(0x4205); // tst r5, r0
    e.half(0xd100); // bne +0 (skip decrement when released)
    e.half(0x1e7f); // sub r7, r7, #1
    e.half(0x6037); // str r7, [r6]
    e.ldrLiteral(4, 0x07000002); // oam obj0 attr1
    e.half(0x8027); // strh r7, [r4]
    e.half(0x2001); // mov r0, #1 (a bit)
    e.half(0x4205); // tst r5, r0
    e.half(0xd103); // bne +6 (skip a count)
    e.ldrLiteral(4, GBA_FIXTURE_ADDRESSES.aCount);
    e.half(0x6820); // ldr r0, [r4]
    e.half(0x1c40); // add r0, r0, #1
    e.half(0x6020); // str r0, [r4]
    e.ldrLiteral(4, GBA_FIXTURE_ADDRESSES.thumbCounter);
    e.half(0x6820); // ldr r0, [r4]
    e.half(0x1c40); // add r0, r0, #1
    e.half(0x6020); // str r0, [r4]
    e.half(0xbcf0); // pop {r4-r7}
    e.half(0x4770); // bx lr (interworking return to arm)
  });
}

export function makeMainGbaFixture() {
  const codeOrigin = 0x080000c0;
  // thumb subroutine placed after the arm program; its address is
  // fixed by assembling arm first with a placeholder length check.
  const program = assembleArm(codeOrigin, (e) => {
    // palette: backdrop dark blue, bg color 1 green, obj color 1 magenta
    e.ldrLiteral(0, 0x05000000);
    e.ldrLiteral(1, 0x03e00000);
    e.str(1, 0, 0); // backdrop 0, color1 green (0x03e0) in high half
    e.ldrLiteral(1, 0x7c1f0000);
    e.str(1, 0, 0x200); // obj palette color1 magenta
    // dma3 copy tile1 (solid color 1) from rom table to vram
    e.ldrLiteralLabel(0, 'tileData');
    e.ldrLiteral(1, 0x06000020);
    e.ldrLiteral(2, 0x040000d4); // dma3sad
    e.str(0, 2, 0);
    e.str(1, 2, 4);
    e.movImm(0, 8);
    e.strh(0, 2, 8); // count 8 words
    e.ldrLiteral(0, 0x8400);
    e.strh(0, 2, 10); // enable, word, immediate
    // obj tile0 solid color 1 at vram 0x06010000
    e.ldrLiteral(0, 0x06010000);
    e.ldrLiteral(1, 0x11111111);
    for (let index = 0; index < 8; index += 1) e.str(1, 0, index * 4);
    // bg map at vram 0x06004000: fill 32x32 entries with tile 1
    e.ldrLiteral(0, 0x06004000);
    e.movImm(1, 1);
    e.ldrLiteral(2, 1024);
    e.label('mapLoop');
    e.strh(1, 0, 0);
    e.addImm(0, 0, 2);
    e.subImm(2, 2, 1);
    e.cmpImm(2, 0);
    e.b('mapLoop', 0x1); // bne
    // oam: obj0 at (112, 64), others disabled
    e.ldrLiteral(0, 0x07000000);
    e.movImm(1, 64);
    e.strh(1, 0, 0); // attr0 y=64
    e.movImm(1, 112);
    e.strh(1, 0, 2); // attr1 x=112
    e.movImm(1, 0);
    e.strh(1, 0, 4); // attr2 tile0 priority0
    e.ldrLiteral(1, 0x0200);
    e.movImm(2, 127);
    e.addImm(0, 0, 8);
    e.label('oamLoop');
    e.strh(1, 0, 0);
    e.addImm(0, 0, 8);
    e.subImm(2, 2, 1);
    e.cmpImm(2, 0);
    e.b('oamLoop', 0x1);
    // spriteX state
    e.ldrLiteral(0, GBA_FIXTURE_ADDRESSES.spriteX);
    e.movImm(1, 112);
    e.str(1, 0, 0);
    // sram boot counter
    e.ldrLiteral(0, 0x0e000000);
    e.ldrb(1, 0, 0);
    e.addImm(1, 1, 1);
    e.strb(1, 0, 0);
    e.movImm(1, 0x42);
    e.strb(1, 0, 1);
    // display: mode 0, bg0 + obj, 1d obj mapping
    e.ldrLiteral(0, 0x04000000);
    e.ldrLiteral(1, 0x1140);
    e.strh(1, 0, 0);
    e.ldrLiteral(1, 0x0800); // bg0cnt screen base 8
    e.strh(1, 0, 8);
    // sound: psg master on, ch1 square
    e.ldrLiteral(0, 0x04000060);
    e.ldrLiteral(1, 0x0080);
    e.strh(1, 0, 0x24); // soundcnt_x
    e.ldrLiteral(1, 0x1177);
    e.strh(1, 0, 0x20); // soundcnt_l
    e.ldrLiteral(1, 0xc080);
    e.strh(1, 0, 0x02); // sound1cnt_h duty 50%, env 12
    e.ldrLiteral(1, 0x8600);
    e.strh(1, 0, 0x04); // sound1cnt_x trigger, freq 0x600
    // direct sound a: timer0 16384 hz, fifo filled, dma1 refill
    e.ldrLiteral(0, 0x02000000);
    e.ldrLiteral(1, 0x40404040);
    for (let index = 0; index < 16; index += 1) e.str(1, 0, index * 4);
    e.ldrLiteral(0, 0x040000a0);
    e.ldrLiteral(1, 0x7f7f7f7f);
    for (let index = 0; index < 4; index += 1) e.str(1, 0, 0);
    e.ldrLiteral(0, 0x04000082);
    e.ldrLiteral(1, 0x0306);
    e.strh(1, 0, 0); // soundcnt_h: ratio, fifo a vol/routing
    e.ldrLiteral(0, 0x04000100);
    e.ldrLiteral(1, 0xfc00);
    e.strh(1, 0, 0); // tm0 reload
    e.movImm(1, 0x80);
    e.strh(1, 0, 2); // tm0 enable
    e.ldrLiteral(0, 0x040000bc); // dma1sad
    e.ldrLiteral(1, 0x02000000);
    e.str(1, 0, 0);
    e.ldrLiteral(1, 0x040000a0);
    e.str(1, 0, 4);
    e.movImm(1, 4);
    e.strh(1, 0, 8);
    e.ldrLiteral(1, 0xb600);
    e.strh(1, 0, 10); // special, repeat, word, enable
    // irq handler pointer, vblank irq
    e.ldrLiteralLabel(0, 'irqHandler');
    e.ldrLiteral(1, 0x03007ffc);
    e.str(0, 1, 0);
    e.ldrLiteral(0, 0x04000004);
    e.movImm(1, 8);
    e.strh(1, 0, 0); // dispstat vblank irq enable
    e.ldrLiteral(0, 0x04000200);
    e.movImm(1, 1);
    e.strh(1, 0, 0); // ie vblank
    e.movImm(1, 1);
    e.strh(1, 0, 8); // ime
    e.label('mainLoop');
    e.swi(0x05); // VBlankIntrWait
    e.ldrLiteralLabel(14, 'afterThumb');
    e.ldrLiteral(0, 0); // patched below with thumb address | 1
    e.bx(0);
    e.label('afterThumb');
    e.b('mainLoop');
    e.label('irqHandler');
    e.ldrLiteral(0, GBA_FIXTURE_ADDRESSES.frameCounter);
    e.ldr(1, 0, 0);
    e.addImm(1, 1, 1);
    e.str(1, 0, 0);
    e.ldrLiteral(0, 0x04000202);
    e.movImm(1, 1);
    e.strh(1, 0, 0); // ack vblank if
    e.bx(14);
    e.label('tileData');
    for (let index = 0; index < 8; index += 1) e.word(0x11111111);
  });
  const thumbOrigin = codeOrigin + program.bytes.length;
  const thumb = thumbSubroutine(thumbOrigin);
  const bytes = new Uint8Array(program.bytes.length + thumb.bytes.length);
  bytes.set(program.bytes, 0);
  bytes.set(thumb.bytes, program.bytes.length);
  // patch the literal 0 with the thumb subroutine address | 1: the
  // literal pool entry holding 0 is unique in this program.
  for (let at = 0; at + 4 <= program.bytes.length; at += 4) {
    const word = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
      | (bytes[at + 3] << 24);
    if (word === 0 && at > 0) {
      const value = (thumbOrigin | 1) >>> 0;
      bytes[at] = value & 0xff;
      bytes[at + 1] = (value >> 8) & 0xff;
      bytes[at + 2] = (value >> 16) & 0xff;
      bytes[at + 3] = (value >> 24) & 0xff;
      break;
    }
  }
  return makeGbaImage({
    title: 'COREBUMP GBA',
    backupString: 'SRAM_V100',
    writes: [{ offset: 0xc0, bytes }],
  });
}

// deterministic input script: keyinput-order pressed masks
// (a b select start right left up down r l = bits 0..9).
export const GBA_FIXTURE_INPUT_SCRIPT = [
  ...Array.from({ length: 6 }, () => 0),
  ...Array.from({ length: 8 }, () => 16), // right
  ...Array.from({ length: 4 }, () => 1), // a
  ...Array.from({ length: 6 }, () => 32), // left
  ...Array.from({ length: 16 }, () => 0),
];

export function gbaFixtureRomModuleText() {
  const bytes = makeMainGbaFixture();
  return `// generated by tools/make-gba-fixture.mjs; do not edit by hand.
// hand-authored gba fixture rom: arm + thumb code, mode 0 scene,
// sprite, dma tile copy, psg + direct sound, sram counter. no
// copyrighted rom, bios, or logo bytes.
import { base64ToBytes } from '../src/hash.js';

export const GBA_FIXTURE_ROM_BYTES = base64ToBytes('${bytesToBase64(bytes)}');

export const GBA_FIXTURE_ADDRESSES = ${JSON.stringify(GBA_FIXTURE_ADDRESSES, null, 2)};
`;
}

export function gbaInputScriptModuleText() {
  return `// generated by tools/make-gba-fixture.mjs; do not edit by hand.
// deterministic input script for the gba fixture rom: one
// keyinput-order pressed mask per quantum.
export const GBA_FIXTURE_INPUT_SCRIPT = ${JSON.stringify(GBA_FIXTURE_INPUT_SCRIPT)};
`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  writeFileSync(join(rootDir, 'fixtures', 'fixture.gba'), makeMainGbaFixture());
  writeFileSync(join(rootDir, 'fixtures', 'gba-fixture-rom.js'), gbaFixtureRomModuleText());
  writeFileSync(join(rootDir, 'fixtures', 'gba-input-script.js'), gbaInputScriptModuleText());
  console.log('gba fixture written: fixtures/fixture.gba, fixtures/gba-fixture-rom.js, fixtures/gba-input-script.js');
}
