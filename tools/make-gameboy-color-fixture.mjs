// hand-authored game boy color fixture rom generator. written for
// corebump slice 8 from docs/gameboy-color-behavioral-spec.md v1; no
// copyrighted rom, boot rom, or logo bytes (logo area zeroed, not
// hardware-runnable). mbc5 + ram + battery, 128kb rom, 128kb ram,
// cgb-only flag. exercises entry a=0x11, palette ram with
// auto-increment, tile attributes (palette select, vram bank 1 tile
// data), gdma into vram, hdma pacing, double-speed switch both ways,
// mbc5 rom banking including bank 0, all 16 mbc5 ram banks, a sprite,
// and a channel 1 tone. results land in work ram at 0xc000.
//
// run: node tools/make-gameboy-color-fixture.mjs
// writes fixtures/gameboy-color-fixture-rom.js,
// fixtures/gameboy-color-input-script.js, and fixtures/fixture.gbc.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bytesToBase64 } from '../src/hash.js';
import { assembleGameboy, makeGameboyImage } from './make-gameboy-fixture.mjs';

export const GAMEBOY_COLOR_FIXTURE_ADDRESSES = {
  entryA: 0xc000,
  key1Double: 0xc001,
  key1Normal: 0xc002,
  ramBanksOk: 0xc003,
  romBank5Marker: 0xc004,
  romBank0Marker: 0xc005,
  hdma5After: 0xc006,
  joypadRead: 0xc007,
  spriteX: 0xc008,
  aPressCount: 0xc009,
};

const label = (name) => ({ label: name });
const jp = (name) => ({ jp: name });
const jr = (name, opcode = 0x18) => ({ jr: name, opcode });
const jrNz = (name) => jr(name, 0x20);
const jrZ = (name) => jr(name, 0x28);
const jrNc = (name) => jr(name, 0x30);
const jrC = (name) => jr(name, 0x38);

function fixtureProgram() {
  const items = [
    label('start'),
    [0xf3], // di
    [0x31, 0xfe, 0xff], // ld sp,0xfffe
    [0xea, 0x00, 0xc0], // ld (0xc000),a  entry a (0x11 in cgb mode)
    // double speed: arm, stop, read key1; arm, stop back, read key1.
    [0x3e, 0x01, 0xe0, 0x4d],
    [0x10, 0x00], // stop (switch)
    [0xf0, 0x4d, 0xea, 0x01, 0xc0],
    [0x3e, 0x01, 0xe0, 0x4d],
    [0x10, 0x00],
    [0xf0, 0x4d, 0xea, 0x02, 0xc0],
    // mbc5 rom banking: bank 5 marker, bank 0 marker, back to 1.
    [0x3e, 0x05, 0xea, 0x00, 0x20],
    [0xfa, 0x00, 0x40, 0xea, 0x04, 0xc0],
    [0x3e, 0x00, 0xea, 0x00, 0x20],
    [0xfa, 0x00, 0x40, 0xea, 0x05, 0xc0],
    [0x3e, 0x01, 0xea, 0x00, 0x20],
    // mbc5 ram: enable, marker per bank 0-15, verify count.
    [0x3e, 0x0a, 0xea, 0x00, 0x00],
    [0x06, 0x00], // ld b,0 (bank)
    label('ramWriteLoop'),
    [0x78, 0xea, 0x00, 0x40], // ld a,b; ld (0x4000),a select bank
    [0x78, 0xc6, 0xa0, 0xea, 0x00, 0xa0], // ld a,b; add 0xa0; ld (0xa000),a
    [0x04, 0x78, 0xfe, 0x10], // inc b; ld a,b; cp 16
    jrNz('ramWriteLoop'),
    // verify loop with bank counter and ok count in work ram.
    [0x3e, 0x00, 0xea, 0x20, 0xc0, 0xea, 0x21, 0xc0],
    label('ramVerifyLoop'),
    [0xfa, 0x20, 0xc0, 0xea, 0x00, 0x40], // select bank
    [0xfa, 0x00, 0xa0, 0x47], // ld a,(0xa000); ld b,a
    [0xfa, 0x20, 0xc0, 0xc6, 0xa0, 0xb8], // expected; cp b
    jrNz('ramVerifyNext'),
    [0xfa, 0x21, 0xc0, 0x3c, 0xea, 0x21, 0xc0], // ok += 1
    label('ramVerifyNext'),
    [0xfa, 0x20, 0xc0, 0x3c, 0xea, 0x20, 0xc0, 0xfe, 0x10],
    jrNz('ramVerifyLoop'),
    [0xfa, 0x21, 0xc0, 0xea, 0x03, 0xc0],
    // wait vblank, lcd off for vram/palette setup.
    label('waitVblankSetup'),
    [0xf0, 0x44, 0xfe, 0x90],
    jrC('waitVblankSetup'),
    [0x3e, 0x00, 0xe0, 0x40],
  ];
  // palettes: bcps auto-increment from 0; bg pal0 white/red/green/blue,
  // bg pal1 white/magenta/cyan/black. then ocps: obj pal0 entry1 yellow.
  const bgPaletteBytes = [
    0xff, 0x7f, 0x1f, 0x00, 0xe0, 0x03, 0x00, 0x7c,
    0xff, 0x7f, 0x1f, 0x7c, 0xe0, 0x7f, 0x00, 0x00,
  ];
  items.push([0x3e, 0x80, 0xe0, 0x68]);
  for (const byte of bgPaletteBytes) items.push([0x3e, byte, 0xe0, 0x69]);
  items.push([0x3e, 0x80, 0xe0, 0x6a]);
  for (const byte of [0xff, 0x7f, 0xff, 0x03, 0x00, 0x00, 0x00, 0x00]) {
    items.push([0x3e, byte, 0xe0, 0x6b]);
  }
  // tile data bank 0: tile1 color1, tile2 color2, tile4 color1.
  const tileBytes = [];
  for (let row = 0; row < 8; row += 1) tileBytes.push(0xff, 0x00); // tile1
  for (let row = 0; row < 8; row += 1) tileBytes.push(0x00, 0xff); // tile2
  for (let row = 0; row < 8; row += 1) tileBytes.push(0x00, 0x00); // tile3 (gdma fills)
  for (let row = 0; row < 8; row += 1) tileBytes.push(0xff, 0x00); // tile4 sprite
  items.push([0x21, 0x10, 0x80]);
  for (const byte of tileBytes) items.push([0x36, byte, 0x23]);
  // vram bank 1: tile2 color2 (for attribute bank select), map attrs.
  items.push(
    [0x3e, 0x01, 0xe0, 0x4f], // vbk=1
    [0x21, 0x20, 0x80],
  );
  for (let row = 0; row < 8; row += 1) items.push([0x36, 0x00, 0x23, 0x36, 0xff, 0x23]);
  items.push(
    // attributes: (0,0) pal0, (1,0) pal1, (2,0) pal0, (3,0) pal1+bank1
    [0x3e, 0x00, 0xea, 0x00, 0x98],
    [0x3e, 0x01, 0xea, 0x01, 0x98],
    [0x3e, 0x00, 0xea, 0x02, 0x98],
    [0x3e, 0x09, 0xea, 0x03, 0x98],
    [0x3e, 0x00, 0xe0, 0x4f], // vbk=0
    // map indices: 1,1,3,2
    [0x3e, 0x01, 0xea, 0x00, 0x98, 0xea, 0x01, 0x98],
    [0x3e, 0x03, 0xea, 0x02, 0x98],
    [0x3e, 0x02, 0xea, 0x03, 0x98],
    // oam sprite 0: y16 x16 tile4 attr0
    [0x21, 0x00, 0xfe],
    [0x36, 16, 0x23, 0x36, 16, 0x23, 0x36, 4, 0x23, 0x36, 0, 0x23],
    // gdma source pattern at c100: 16 bytes color3 rows (ff ff)
    [0x21, 0x00, 0xc1],
  );
  for (let index = 0; index < 16; index += 1) items.push([0x36, 0xff, 0x23]);
  items.push(
    // gdma 1 block c100 -> 8030 (tile3)
    [0x3e, 0xc1, 0xe0, 0x51],
    [0x3e, 0x00, 0xe0, 0x52],
    [0x3e, 0x00, 0xe0, 0x53],
    [0x3e, 0x30, 0xe0, 0x54],
    [0x3e, 0x00, 0xe0, 0x55],
    // lcd on: bg+window priority bit, sprites on, 8000 tile data
    [0x3e, 0x93, 0xe0, 0x40],
    // hdma 2 blocks c100 -> 8050 (tile5), poll hdma5 until 0xff
    [0x3e, 0xc1, 0xe0, 0x51],
    [0x3e, 0x00, 0xe0, 0x52],
    [0x3e, 0x00, 0xe0, 0x53],
    [0x3e, 0x50, 0xe0, 0x54],
    [0x3e, 0x81, 0xe0, 0x55],
    label('hdmaWait'),
    [0xf0, 0x55, 0xfe, 0xff],
    jrNz('hdmaWait'),
    [0xea, 0x06, 0xc0],
    // channel 1 tone
    [0x3e, 0x80, 0xe0, 0x26],
    [0x3e, 0x77, 0xe0, 0x24],
    [0x3e, 0x11, 0xe0, 0x25],
    [0x3e, 0x80, 0xe0, 0x11],
    [0x3e, 0xf0, 0xe0, 0x12],
    [0x3e, 0xd6, 0xe0, 0x13],
    [0x3e, 0x86, 0xe0, 0x14],
    [0x3e, 16, 0xea, 0x08, 0xc0],
    [0x3e, 0x00, 0xea, 0x09, 0xc0],
    label('mainLoop'),
    label('waitVblank'),
    [0xf0, 0x44, 0xfe, 0x90],
    jrC('waitVblank'),
    [0x3e, 0x20, 0xe0, 0x00], // dpad group
    [0xf0, 0x00, 0xea, 0x07, 0xc0],
    [0xcb, 0x47], // bit 0,a right
    jrNz('noRight'),
    [0xfa, 0x08, 0xc0, 0x3c, 0xea, 0x08, 0xc0, 0xea, 0x01, 0xfe],
    label('noRight'),
    [0xfa, 0x07, 0xc0, 0xcb, 0x4f], // bit 1 left
    jrNz('noLeft'),
    [0xfa, 0x08, 0xc0, 0x3d, 0xea, 0x08, 0xc0, 0xea, 0x01, 0xfe],
    label('noLeft'),
    [0x3e, 0x10, 0xe0, 0x00], // button group
    [0xf0, 0x00, 0xcb, 0x47], // bit 0 a-button
    jrNz('noA'),
    [0xfa, 0x09, 0xc0, 0x3c, 0xea, 0x09, 0xc0],
    label('noA'),
    label('waitVblankEnd'),
    [0xf0, 0x44, 0xfe, 0x90],
    jrNc('waitVblankEnd'),
    jp('mainLoop'),
  );
  return assembleGameboy(items);
}

export function buildGameboyColorFixture() {
  const { bytes: code, labels } = fixtureProgram();
  const image = makeGameboyImage({
    romSize: 131072,
    type: 0x1b,
    ramSizeCode: 4,
    title: 'COREBUMP CGB',
    code,
    bankMarkers: true,
    colorFlag: 0xc0,
  });
  return { bytes: image, labels };
}

export const GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT = [
  ...Array(30).fill(0),
  ...Array(20).fill(0x08), // right
  ...Array(10).fill(0x10), // a
  ...Array(20).fill(0x04), // left
  ...Array(40).fill(0),
];

function main() {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { bytes } = buildGameboyColorFixture();
  mkdirSync(join(rootDir, 'fixtures'), { recursive: true });
  writeFileSync(join(rootDir, 'fixtures', 'fixture.gbc'), bytes);
  writeFileSync(
    join(rootDir, 'fixtures', 'gameboy-color-fixture-rom.js'),
    `// generated by tools/make-gameboy-color-fixture.mjs; do not edit.\n`
    + `import { base64ToBytes } from '../src/hash.js';\n\n`
    + `export const GAMEBOY_COLOR_FIXTURE_ADDRESSES = ${JSON.stringify(GAMEBOY_COLOR_FIXTURE_ADDRESSES, null, 2)};\n\n`
    + `export const GAMEBOY_COLOR_FIXTURE_ROM_BYTES = base64ToBytes('${bytesToBase64(bytes)}');\n`,
  );
  writeFileSync(
    join(rootDir, 'fixtures', 'gameboy-color-input-script.js'),
    `// generated by tools/make-gameboy-color-fixture.mjs; do not edit.\n`
    + `export const GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT = ${JSON.stringify(GAMEBOY_COLOR_FIXTURE_INPUT_SCRIPT)};\n`,
  );
  console.log(`game boy color fixture written: ${bytes.length} bytes`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
