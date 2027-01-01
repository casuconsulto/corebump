// hand-authored nes fixture rom generator. the programs below were
// written for corebump slice 6 from the reader behavioral spec
// (docs/nes-behavioral-spec.md); no copyrighted rom or boot bytes are
// involved. one fixture image per mapper in the named set
// {0, 1, 2, 3, 4, 7} plus the main bundled fixture (mapper 0,
// battery prg ram) exercising cpu, ppu background and sprites,
// controllers on both ports, oam dma, a pulse tone, and battery ram
// result reporting.
//
// run: node tools/make-nes-fixture.mjs
// writes fixtures/nes-fixture-rom.js, fixtures/nes-input-script.js,
// and fixtures/fixture.nes. regeneration is deterministic; tests
// assert the committed fixtures match this generator exactly.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bytesToBase64 } from '../src/hash.js';

// build an ines image around hand-emitted bytes. prgWrites/chrWrites
// are { offset, bytes } into the prg/chr areas; vectors are written
// at the end of prg rom (and at any extra vectorOffsets, for boards
// whose power-on bank is not the last). header fields are explicit so
// refusal-variant images are one option away.
export function makeNesImage({
  mapper = 0,
  prgUnits = 2,
  chrUnits = 1,
  battery = false,
  trainer = false,
  fourScreen = false,
  vertical = false,
  byte6Extra = 0,
  byte7 = null,
  byte8 = 0,
  byte9 = 0,
  archaicBytes = null,
  magic = [0x4e, 0x45, 0x53, 0x1a],
  prgFill = 0,
  chrFill = 0,
  prgWrites = [],
  chrWrites = [],
  trainerBytes = null,
  vectors = null,
  vectorOffsets = [],
  truncateTo = null,
  trailingBytes = 0,
} = {}) {
  const prgSize = prgUnits * 16384;
  const chrSize = chrUnits * 8192;
  const header = new Uint8Array(16);
  header.set(magic, 0);
  header[4] = prgUnits;
  header[5] = chrUnits;
  header[6] = ((mapper & 0x0f) << 4)
    | (fourScreen ? 0x08 : 0)
    | (trainer ? 0x04 : 0)
    | (battery ? 0x02 : 0)
    | (vertical ? 0x01 : 0)
    | byte6Extra;
  header[7] = byte7 ?? (mapper & 0xf0);
  header[8] = byte8;
  header[9] = byte9;
  if (archaicBytes !== null) header.set(archaicBytes, 12);

  const prg = new Uint8Array(prgSize).fill(prgFill);
  for (const write of prgWrites) prg.set(write.bytes, write.offset);
  if (vectors !== null) {
    const vectorBytes = [
      (vectors.nmi ?? 0) & 0xff, ((vectors.nmi ?? 0) >> 8) & 0xff,
      (vectors.reset ?? 0) & 0xff, ((vectors.reset ?? 0) >> 8) & 0xff,
      (vectors.irq ?? 0) & 0xff, ((vectors.irq ?? 0) >> 8) & 0xff,
    ];
    prg.set(vectorBytes, prgSize - 6);
    for (const offset of vectorOffsets) prg.set(vectorBytes, offset);
  }
  const chr = new Uint8Array(chrSize).fill(chrFill);
  for (const write of chrWrites) chr.set(write.bytes, write.offset);

  const parts = [header];
  if (trainer) {
    const trainerArea = new Uint8Array(512);
    if (trainerBytes !== null) trainerArea.set(trainerBytes);
    parts.push(trainerArea);
  }
  parts.push(prg, chr);
  let image = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    image.set(part, offset);
    offset += part.length;
  }
  if (trailingBytes > 0) {
    const grown = new Uint8Array(image.length + trailingBytes);
    grown.set(image);
    image = grown;
  }
  if (truncateTo !== null) image = image.subarray(0, truncateTo);
  return Uint8Array.from(image);
}

// tiny two-pass assembler: raw bytes, labels, branch and absolute
// word fixups. instruction bytes are written directly from the
// behavioral spec opcode table.
export function assemble6502(origin, build) {
  const bytes = [];
  const labels = {};
  const fixups = [];
  const emitter = {
    b(...values) {
      for (const value of values) bytes.push(value & 0xff);
    },
    label(name) {
      labels[name] = origin + bytes.length;
    },
    branch(opcode, name) {
      fixups.push({ kind: 'branch', at: bytes.length + 1, name });
      bytes.push(opcode, 0);
    },
    word(nameOrAddress) {
      if (typeof nameOrAddress === 'string') {
        fixups.push({ kind: 'word', at: bytes.length, name: nameOrAddress });
        bytes.push(0, 0);
      } else {
        bytes.push(nameOrAddress & 0xff, (nameOrAddress >> 8) & 0xff);
      }
    },
    jmp(nameOrAddress) {
      bytes.push(0x4c);
      emitter.word(nameOrAddress);
    },
    jsr(nameOrAddress) {
      bytes.push(0x20);
      emitter.word(nameOrAddress);
    },
    park() {
      const here = origin + bytes.length;
      bytes.push(0x4c, here & 0xff, (here >> 8) & 0xff);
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

// main fixture program at $8000 (32 kb prg, mapper 0, battery).
// results land in battery prg ram at $6000 and mirror in ram $0200:
//   $6000 frame counter, $6001 sprite x, $6002 a-press count,
//   $6003 pad1 mask, $6004 pad2 mask, $6005 signature $a5.
// zero page: $10 frame, $11 last frame, $12 sprite x, $13 a count,
// $14 pad1, $15 pad2, $16 previous a.
export const NES_FIXTURE_ADDRESSES = {
  frameCounter: 0x6000,
  spriteX: 0x6001,
  aPressCount: 0x6002,
  pad1: 0x6003,
  pad2: 0x6004,
  signature: 0x6005,
};

function mainFixtureProgram() {
  return assemble6502(0x8000, (e) => {
    e.label('reset');
    e.b(0x78); // sei
    e.b(0xd8); // cld
    e.b(0xa2, 0xff, 0x9a); // ldx #$ff, txs
    e.label('waitVblank1');
    e.b(0x2c, 0x02, 0x20); // bit $2002
    e.branch(0x10, 'waitVblank1'); // bpl
    e.label('waitVblank2');
    e.b(0x2c, 0x02, 0x20);
    e.branch(0x10, 'waitVblank2');
    // palette at $3f00: backdrop, bg palette 0, sprite palette 0.
    e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20); // lda #$3f, sta $2006
    e.b(0xa9, 0x00, 0x8d, 0x06, 0x20);
    for (const value of [0x0f, 0x16, 0x2a, 0x12]) e.b(0xa9, value, 0x8d, 0x07, 0x20);
    e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0x10, 0x8d, 0x06, 0x20);
    for (const value of [0x0f, 0x30, 0x16, 0x2a]) e.b(0xa9, value, 0x8d, 0x07, 0x20);
    // nametable row 5 ($20a0): 32 copies of tile 1.
    e.b(0xa9, 0x20, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0xa0, 0x8d, 0x06, 0x20);
    e.b(0xa2, 0x20); // ldx #$20
    e.label('tileRow');
    e.b(0xa9, 0x01, 0x8d, 0x07, 0x20); // lda #$01, sta $2007
    e.b(0xca); // dex
    e.branch(0xd0, 'tileRow'); // bne
    // sprite 0 in oam buffer $0200: y=99, tile 1, attr 0, x=32.
    e.b(0xa9, 99, 0x8d, 0x00, 0x02);
    e.b(0xa9, 0x01, 0x8d, 0x01, 0x02);
    e.b(0xa9, 0x00, 0x8d, 0x02, 0x02);
    e.b(0xa9, 32, 0x8d, 0x03, 0x02);
    e.b(0x85, 0x12); // sta $12 (sprite x)
    // hide sprites 1-63 below the screen (y=$f8).
    e.b(0xa2, 0x04); // ldx #$04
    e.label('hideSprites');
    e.b(0xa9, 0xf8, 0x9d, 0x00, 0x02); // lda #$f8, sta $0200,x
    e.b(0xe8, 0xe8, 0xe8, 0xe8); // inx x4
    e.branch(0xd0, 'hideSprites');
    // pulse 1 tone: duty 2, halt+constant volume 15, period $0ab.
    e.b(0xa9, 0xbf, 0x8d, 0x00, 0x40);
    e.b(0xa9, 0xab, 0x8d, 0x02, 0x40);
    e.b(0xa9, 0x01, 0x8d, 0x15, 0x40); // enable pulse 1
    e.b(0xa9, 0xf8, 0x8d, 0x03, 0x40); // length index 31, period high 0
    // signature + rendering on, nmi on.
    e.b(0xa9, 0xa5, 0x8d, 0x05, 0x60);
    e.b(0xa9, 0x00, 0x8d, 0x05, 0x20, 0x8d, 0x05, 0x20); // scroll 0,0
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x20); // control: nmi on
    e.b(0xa9, 0x1e, 0x8d, 0x01, 0x20); // mask: bg+sprites+left columns
    e.label('mainLoop');
    e.b(0xa5, 0x10); // lda $10
    e.b(0xc5, 0x11); // cmp $11
    e.branch(0xf0, 'mainLoop'); // beq (wait for next frame)
    e.b(0x85, 0x11); // sta $11
    // strobe controllers, read 8 bits each into $14/$15 (a first).
    e.b(0xa9, 0x01, 0x8d, 0x16, 0x40);
    e.b(0xa9, 0x00, 0x8d, 0x16, 0x40);
    e.b(0xa2, 0x08); // ldx #$08
    e.label('readPads');
    e.b(0xad, 0x16, 0x40); // lda $4016
    e.b(0x4a); // lsr a
    e.b(0x66, 0x14); // ror $14
    e.b(0xad, 0x17, 0x40); // lda $4017
    e.b(0x4a);
    e.b(0x66, 0x15); // ror $15
    e.b(0xca);
    e.branch(0xd0, 'readPads');
    // masks now hold right..a in bits 7..0 (shift order reversed):
    // right = $80, left = $40, a = $01 after the ror chain? first
    // bit read (a) ends in bit 0, last (right) in bit 7.
    e.b(0xa5, 0x14, 0x29, 0x80); // lda $14, and #$80 (right)
    e.branch(0xf0, 'noRight');
    e.b(0xe6, 0x12); // inc $12
    e.label('noRight');
    e.b(0xa5, 0x14, 0x29, 0x40); // left
    e.branch(0xf0, 'noLeft');
    e.b(0xc6, 0x12); // dec $12
    e.label('noLeft');
    e.b(0xa5, 0x14, 0x29, 0x01); // a
    e.branch(0xf0, 'aUp');
    e.b(0xa5, 0x16);
    e.branch(0xd0, 'aHeld');
    e.b(0xe6, 0x13); // inc a count on rising edge
    e.label('aHeld');
    e.b(0xa9, 0x01, 0x85, 0x16);
    e.jmp('report');
    e.label('aUp');
    e.b(0xa9, 0x00, 0x85, 0x16);
    e.label('report');
    e.b(0xa5, 0x12, 0x8d, 0x03, 0x02); // sprite x into oam buffer
    e.b(0xa5, 0x10, 0x8d, 0x00, 0x60);
    e.b(0xa5, 0x12, 0x8d, 0x01, 0x60);
    e.b(0xa5, 0x13, 0x8d, 0x02, 0x60);
    e.b(0xa5, 0x14, 0x8d, 0x03, 0x60);
    e.b(0xa5, 0x15, 0x8d, 0x04, 0x60);
    e.jmp('mainLoop');
    e.label('nmi');
    e.b(0xe6, 0x10); // inc frame counter
    e.b(0xa9, 0x02, 0x8d, 0x14, 0x40); // oam dma from $0200
    e.b(0xa9, 0x00, 0x8d, 0x05, 0x20, 0x8d, 0x05, 0x20); // scroll 0,0
    e.b(0x40); // rti
    e.label('irq');
    e.b(0x40);
  });
}

function fixtureChr() {
  const chr = new Uint8Array(8192);
  // tile 1: solid. tile 2: left half. tile 3: border.
  for (let row = 0; row < 8; row += 1) {
    chr[16 + row] = 0xff;
    chr[16 + 8 + row] = 0xff;
    chr[32 + row] = 0xf0;
    chr[32 + 8 + row] = 0xf0;
    chr[48 + row] = row === 0 || row === 7 ? 0xff : 0x81;
    chr[48 + 8 + row] = row === 0 || row === 7 ? 0xff : 0x81;
  }
  return chr;
}

export function makeMainNesFixture() {
  const program = mainFixtureProgram();
  return makeNesImage({
    mapper: 0,
    prgUnits: 2,
    chrUnits: 1,
    battery: true,
    vertical: true,
    prgWrites: [{ offset: 0, bytes: program.bytes }],
    chrWrites: [{ offset: 0, bytes: fixtureChr() }],
    vectors: {
      nmi: program.labels.nmi,
      reset: program.labels.reset,
      irq: program.labels.irq,
    },
  });
}

// per-mapper fixture images: each program reports bank markers into
// ram $0200.. and parks. marker bytes are 0x40+bank at a fixed offset
// in every bank unless stated.
export function makeMapperFixture(mapper) {
  if (mapper === 0) {
    const program = assemble6502(0x8000, (e) => {
      e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02); // lda $8000, sta $0200
      e.b(0xad, 0x00, 0xc0, 0x8d, 0x01, 0x02); // lda $c000, sta $0201
      e.park();
    });
    return makeNesImage({
      mapper: 0, prgUnits: 1, chrUnits: 1,
      prgWrites: [
        { offset: 0x0100, bytes: program.bytes },
        { offset: 0x0000, bytes: [0x40] },
      ],
      vectors: { reset: 0x8100 },
    });
  }
  if (mapper === 1) {
    // code in the last 16 kb bank ($c000, fixed at power-on mode 3);
    // serial-write prg bank 2, read marker at $8000.
    const program = assemble6502(0xc000, (e) => {
      for (const bit of [0, 1, 0, 0, 0]) {
        e.b(0xa9, bit, 0x8d, 0x00, 0xe0); // lda #bit, sta $e000
      }
      e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02);
      e.park();
    });
    const writes = [{ offset: 3 * 16384, bytes: program.bytes }];
    for (let bank = 0; bank < 4; bank += 1) {
      writes.push({ offset: bank * 16384 + 0x0100, bytes: [0x40 + bank] });
    }
    // marker at $8000 of bank 2 is offset 2*16k; code reads $8000.
    writes.push({ offset: 2 * 16384, bytes: [0x42] });
    return makeNesImage({
      mapper: 1, prgUnits: 4, chrUnits: 2,
      prgWrites: writes,
      vectors: { reset: 0xc000 },
    });
  }
  if (mapper === 2) {
    const program = assemble6502(0xc000, (e) => {
      e.b(0xa9, 0x01, 0x8d, 0x00, 0x80); // select bank 1 at $8000
      e.b(0xad, 0xf0, 0xbf, 0x8d, 0x00, 0x02); // lda $bff0
      e.b(0xad, 0xf0, 0xff, 0x8d, 0x01, 0x02); // lda $fff0 (fixed last)
      e.park();
    });
    const writes = [{ offset: 3 * 16384, bytes: program.bytes }];
    for (let bank = 0; bank < 4; bank += 1) {
      writes.push({ offset: bank * 16384 + 0x3ff0, bytes: [0x50 + bank] });
    }
    return makeNesImage({
      mapper: 2, prgUnits: 4, chrUnits: 0,
      prgWrites: writes,
      vectors: { reset: 0xc000 },
    });
  }
  if (mapper === 3) {
    const program = assemble6502(0x8000, (e) => {
      e.b(0xa9, 0x01, 0x8d, 0x00, 0x80); // chr bank 1
      e.b(0xa9, 0x00, 0x8d, 0x06, 0x20, 0x8d, 0x06, 0x20); // ppu addr $0000
      e.b(0xad, 0x07, 0x20); // buffered read (discard)
      e.b(0xad, 0x07, 0x20, 0x8d, 0x00, 0x02); // chr byte -> $0200
      e.park();
    });
    return makeNesImage({
      mapper: 3, prgUnits: 2, chrUnits: 2,
      prgWrites: [{ offset: 0, bytes: program.bytes }],
      chrWrites: [
        { offset: 0, bytes: [0x60] },
        { offset: 8192, bytes: [0x61] },
      ],
      vectors: { reset: 0x8000 },
    });
  }
  if (mapper === 4) {
    // code in the last 8 kb bank ($e000 fixed); r6 = 1, read $8000.
    const program = assemble6502(0xe000, (e) => {
      e.b(0xa9, 0x06, 0x8d, 0x00, 0x80); // bank select r6
      e.b(0xa9, 0x01, 0x8d, 0x01, 0x80); // r6 = 1
      e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02); // lda $8000
      e.b(0xad, 0x00, 0xe0, 0x8d, 0x01, 0x02); // lda $e000 (code byte)
      e.park();
    });
    const writes = [{ offset: 3 * 8192, bytes: program.bytes }];
    for (let bank = 0; bank < 4; bank += 1) {
      writes.push({ offset: bank * 8192 + 0x0100, bytes: [0x40 + bank] });
    }
    writes.push({ offset: 8192, bytes: [0x41] }); // bank 1 marker at $8000
    return makeNesImage({
      mapper: 4, prgUnits: 2, chrUnits: 1,
      prgWrites: writes,
      vectors: { reset: 0xe000 },
    });
  }
  if (mapper === 7) {
    const bank0 = assemble6502(0x8000, (e) => {
      e.b(0xa9, 0x07, 0x8d, 0x00, 0x02); // marker: ran bank 0
      e.b(0xa9, 0x11, 0x8d, 0x00, 0x80); // bank 1, single-screen page b
      e.jmp(0x800d);
    });
    const bank1 = assemble6502(0x800a, (e) => {
      e.b(0xad, 0x00, 0x81, 0x8d, 0x01, 0x02); // lda $8100 marker
      e.park();
    });
    return makeNesImage({
      mapper: 7, prgUnits: 4, chrUnits: 0,
      prgWrites: [
        { offset: 0, bytes: bank0.bytes },
        { offset: 32768 + 0x0a, bytes: bank1.bytes },
        { offset: 32768 + 0x0100, bytes: [0x71] },
      ],
      vectors: { reset: 0x8000 },
      vectorOffsets: [32768 - 6],
    });
  }
  throw new Error(`no fixture for mapper ${mapper}`);
}

// deterministic input script: [port1Mask, port2Mask] per quantum in
// shift order (a b select start up down left right = bits 0..7).
export const NES_FIXTURE_INPUT_SCRIPT = [
  ...Array.from({ length: 6 }, () => [0, 0]),
  ...Array.from({ length: 8 }, () => [0x80, 0]), // port1 right
  ...Array.from({ length: 4 }, () => [0x01, 0x80]), // port1 a, port2 right
  ...Array.from({ length: 4 }, () => [0, 0]),
  ...Array.from({ length: 6 }, () => [0x40, 0x01]), // port1 left, port2 a
  ...Array.from({ length: 4 }, () => [0x08, 0x04]), // start / select
  ...Array.from({ length: 8 }, () => [0, 0]),
];

export function nesFixtureRomModuleText() {
  const mapperFixtures = {};
  for (const mapper of [0, 1, 2, 3, 4, 7]) {
    mapperFixtures[mapper] = bytesToBase64(makeMapperFixture(mapper));
  }
  return `// generated by tools/make-nes-fixture.mjs; do not edit by hand.
// hand-authored nes fixture roms: main mapper-0 battery fixture plus
// one image per mapper in the named set {0, 1, 2, 3, 4, 7}. no
// copyrighted rom or boot bytes.
import { base64ToBytes } from '../src/hash.js';

export const NES_FIXTURE_ROM_BYTES = base64ToBytes('${bytesToBase64(makeMainNesFixture())}');

export const NES_MAPPER_FIXTURE_BYTES = {
${Object.entries(mapperFixtures).map(([mapper, text]) => `  ${mapper}: base64ToBytes('${text}'),`).join('\n')}
};

export const NES_FIXTURE_ADDRESSES = ${JSON.stringify(NES_FIXTURE_ADDRESSES, null, 2)};
`;
}

export function nesInputScriptModuleText() {
  return `// generated by tools/make-nes-fixture.mjs; do not edit by hand.
// deterministic input script for the nes fixture rom: one
// [port1Mask, port2Mask] pair per quantum, masks in shift order
// (a b select start up down left right = bits 0..7).
export const NES_FIXTURE_INPUT_SCRIPT = ${JSON.stringify(NES_FIXTURE_INPUT_SCRIPT)};
`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  mkdirSync(join(rootDir, 'fixtures'), { recursive: true });
  writeFileSync(join(rootDir, 'fixtures', 'nes-fixture-rom.js'), nesFixtureRomModuleText());
  writeFileSync(join(rootDir, 'fixtures', 'nes-input-script.js'), nesInputScriptModuleText());
  writeFileSync(join(rootDir, 'fixtures', 'fixture.nes'), makeMainNesFixture());
  console.log('nes fixtures written: fixtures/nes-fixture-rom.js, fixtures/nes-input-script.js, fixtures/fixture.nes');
}
