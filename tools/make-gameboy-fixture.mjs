// hand-authored game boy fixture rom generator. the program below
// was written for corebump slice 1 from the reader behavioral spec;
// no copyrighted rom, boot rom, or logo bytes are involved (the logo
// area is zeroed, so the fixture will not boot on real hardware and
// is not described as hardware-runnable). it exercises mbc1 banking,
// cartridge ram enable and persistence dirty signaling, serial
// transfer with no link partner, timer and vblank interrupts, joypad
// group reads, background/window/sprite rendering, and a channel 1
// square tone, reporting results in work ram at 0xc000 and in
// cartridge ram.
//
// run: node tools/make-gameboy-fixture.mjs
// writes fixtures/gameboy-fixture-rom.js, fixtures/gameboy-input-script.js,
// and fixtures/fixture.gb. regeneration is deterministic; tests
// assert the committed fixture matches this generator exactly.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bytesToBase64 } from '../src/hash.js';

export const GAMEBOY_FIXTURE_CODE_ADDRESS = 0x0150;

// build a cartridge image around hand-emitted code at 0x0150. header
// fields and checksum are computed mechanically. vectors maps an
// interrupt vector address to a handler address (a jp is emitted).
export function makeGameboyImage({
  romSize = 32768,
  type = 0x00,
  ramSizeCode = 0,
  title = 'COREBUMP',
  code = [],
  vectors = {},
  bankMarkers = false,
  colorFlag = 0x00,
} = {}) {
  const image = new Uint8Array(romSize);
  if (bankMarkers) {
    for (let bank = 0; bank < romSize / 16384; bank += 1) {
      image[bank * 16384] = 0x40 + bank;
    }
  }
  image[0x0100] = 0x00; // nop
  image[0x0101] = 0xc3; // jp code
  image[0x0102] = GAMEBOY_FIXTURE_CODE_ADDRESS & 0xff;
  image[0x0103] = GAMEBOY_FIXTURE_CODE_ADDRESS >> 8;
  for (const [vector, handler] of Object.entries(vectors)) {
    const address = Number(vector);
    image[address] = 0xc3;
    image[address + 1] = handler & 0xff;
    image[address + 2] = handler >> 8;
  }
  image.set(code, GAMEBOY_FIXTURE_CODE_ADDRESS);
  const titleBytes = [...title].slice(0, 15);
  titleBytes.forEach((character, index) => {
    image[0x0134 + index] = character.charCodeAt(0) & 0x7f;
  });
  image[0x0143] = colorFlag;
  image[0x0147] = type;
  image[0x0148] = Math.log2(romSize / 32768);
  image[0x0149] = ramSizeCode;
  let checksum = 0;
  for (let address = 0x0134; address <= 0x014c; address += 1) {
    checksum = (checksum - image[address] - 1) & 0xff;
  }
  image[0x014d] = checksum;
  return image;
}

// tiny two-pass assembler for the fixture program: raw bytes, labels,
// and jp/call/jr fixups. instruction bytes are written directly from
// the behavioral spec's encoding tables.
export function assembleGameboy(items) {
  const labels = {};
  let offset = 0;
  const sizeOf = (item) => {
    if (item.label) return 0;
    if (item.jp || item.call) return 3;
    if (item.jr) return 2;
    return item.length;
  };
  for (const item of items) {
    if (item.label) labels[item.label] = GAMEBOY_FIXTURE_CODE_ADDRESS + offset;
    else offset += sizeOf(item);
  }
  const bytes = [];
  offset = 0;
  for (const item of items) {
    if (item.label) continue;
    if (item.jp || item.call) {
      const target = labels[item.jp ?? item.call];
      bytes.push(item.jp ? 0xc3 : 0xcd, target & 0xff, target >> 8);
    } else if (item.jr) {
      const target = labels[item.jr];
      const from = GAMEBOY_FIXTURE_CODE_ADDRESS + offset + 2;
      bytes.push(item.opcode ?? 0x18, (target - from) & 0xff);
    } else {
      bytes.push(...item);
    }
    offset += sizeOf(item);
  }
  return { bytes: Uint8Array.from(bytes), labels };
}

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
    [0x31, 0xfe, 0xff], // ld sp, 0xfffe
    // mbc1 banking: initial switchable bank, bank 2, bank 0 write
    // selecting bank 1 in the low bits.
    [0xfa, 0x00, 0x40, 0xea, 0x00, 0xc0], // ld a,(0x4000); ld (0xc000),a
    [0x3e, 0x02, 0xea, 0x00, 0x20], // ld a,2; ld (0x2000),a
    [0xfa, 0x00, 0x40, 0xea, 0x01, 0xc0],
    [0x3e, 0x00, 0xea, 0x00, 0x20],
    [0xfa, 0x00, 0x40, 0xea, 0x02, 0xc0],
    // cartridge ram: enable, write signature, disable (read 0xff),
    // enable again (read signature back).
    [0x3e, 0x0a, 0xea, 0x00, 0x00],
    [0x3e, 0x5a, 0xea, 0x00, 0xa0],
    [0x3e, 0x00, 0xea, 0x00, 0x00],
    [0xfa, 0x00, 0xa0, 0xea, 0x03, 0xc0],
    [0x3e, 0x0a, 0xea, 0x00, 0x00],
    [0xfa, 0x00, 0xa0, 0xea, 0x04, 0xc0],
    // serial: internal clock transfer, poll until complete, sb = 0xff.
    [0x3e, 0x55, 0xe0, 0x01], // ld a,0x55; ldh (0x01),a
    [0x3e, 0x81, 0xe0, 0x02], // start, internal clock
    label('serialWait'),
    [0xf0, 0x02, 0xcb, 0x7f], // ldh a,(0x02); bit 7,a
    jrNz('serialWait'),
    [0xf0, 0x01, 0xea, 0x0e, 0xc0], // store sb
    // timer interrupt: tma 0x42, tima 0xff, fast rate, count handler
    // entries over a delay loop, then disable and store tima.
    [0x3e, 0x42, 0xe0, 0x06],
    [0x3e, 0xff, 0xe0, 0x05],
    [0x3e, 0x04, 0xea, 0xff, 0xff], // ie = timer only
    [0x3e, 0x05, 0xe0, 0x07], // tac enable, divider bit 3
    [0xfb], // ei
    [0x06, 0x00], // ld b,0
    label('timerDelay'),
    [0x05], // dec b
    jrNz('timerDelay'),
    [0xf3], // di
    [0x3e, 0x00, 0xe0, 0x07], // tac disable
    [0xf0, 0x05, 0xea, 0x0d, 0xc0], // store tima
    [0xf0, 0x04, 0xea, 0x0c, 0xc0], // store div
    // wait for vblank, then lcd off for vram/oam setup.
    label('waitVblankSetup'),
    [0xf0, 0x44, 0xfe, 0x90], // ldh a,(ly); cp 144
    jrC('waitVblankSetup'),
    [0x3e, 0x00, 0xe0, 0x40], // lcd off
  ];
  // tile data: tile 1 solid color 3, tile 2 checker colors 1/2,
  // tile 3 solid color 2, tile 4 solid color 1.
  const tileBytes = [];
  for (let row = 0; row < 8; row += 1) tileBytes.push(0xff, 0xff);
  for (let row = 0; row < 8; row += 1) tileBytes.push(0xaa, 0x55);
  for (let row = 0; row < 8; row += 1) tileBytes.push(0x00, 0xff);
  for (let row = 0; row < 8; row += 1) tileBytes.push(0xff, 0x00);
  items.push([0x21, 0x10, 0x80]); // ld hl, 0x8010
  for (const byte of tileBytes) {
    items.push([0x36, byte, 0x23]); // ld (hl),byte; inc hl
  }
  items.push(
    // background map: tile 1 at (0,0), tile 2 at (1,0) and (0,1).
    [0x3e, 0x01, 0xea, 0x00, 0x98],
    [0x3e, 0x02, 0xea, 0x01, 0x98, 0xea, 0x20, 0x98],
    // window map first row: tile 4.
    [0x3e, 0x04, 0xea, 0x00, 0x9c, 0xea, 0x01, 0x9c, 0xea, 0x02, 0x9c],
    // oam sprite 0: y 16 x 16 tile 3 attr 0 (screen 8,0).
    // sprite 1: y 32 x 8 tile 1 attr 0x80 (behind background).
    [0x21, 0x00, 0xfe],
    [0x36, 16, 0x23, 0x36, 16, 0x23, 0x36, 3, 0x23, 0x36, 0, 0x23],
    [0x36, 32, 0x23, 0x36, 8, 0x23, 0x36, 1, 0x23, 0x36, 0x80, 0x23],
    // palettes identity, scroll zero, window at (0,120).
    [0x3e, 0xe4, 0xe0, 0x47, 0xe0, 0x48, 0xe0, 0x49],
    [0x3e, 0x00, 0xe0, 0x42, 0xe0, 0x43],
    [0x3e, 120, 0xe0, 0x4a],
    [0x3e, 7, 0xe0, 0x4b],
    // lcd on, window map 0x9c00, window on, tile data 0x8000,
    // background map 0x9800, 8x8 sprites on, background on.
    [0x3e, 0xf3, 0xe0, 0x40],
    // channel 1 tone: duty 2, volume 15, frequency for about 440hz.
    [0x3e, 0x80, 0xe0, 0x26], // nr52 power on
    [0x3e, 0x77, 0xe0, 0x24], // nr50
    [0x3e, 0x11, 0xe0, 0x25], // nr51 channel 1 both sides
    [0x3e, 0x80, 0xe0, 0x11], // nr11 duty 2 length 0
    [0x3e, 0xf0, 0xe0, 0x12], // nr12 volume 15
    [0x3e, 0xd6, 0xe0, 0x13], // nr13 frequency low
    [0x3e, 0x86, 0xe0, 0x14], // nr14 trigger, frequency high 6
    [0xf0, 0x26, 0xea, 0x05, 0xc0], // store nr52
    [0x3e, 16, 0xea, 0x0a, 0xc0], // sprite x = 16
    [0x3e, 0x01, 0xea, 0xff, 0xff], // ie = vblank only
    [0xfb], // ei
    label('mainLoop'),
    label('waitVblank'),
    [0xf0, 0x44, 0xfe, 0x90],
    jrC('waitVblank'),
    // d-pad group read; right/left move sprite 0.
    [0x3e, 0x20, 0xe0, 0x00],
    [0xf0, 0x00, 0xea, 0x06, 0xc0],
    [0xcb, 0x47], // bit 0,a (right line, low when pressed)
    jrNz('noRight'),
    [0xfa, 0x0a, 0xc0, 0x3c, 0xea, 0x0a, 0xc0, 0xea, 0x01, 0xfe],
    label('noRight'),
    [0xfa, 0x06, 0xc0, 0xcb, 0x4f], // bit 1 (left line)
    jrNz('noLeft'),
    [0xfa, 0x0a, 0xc0, 0x3d, 0xea, 0x0a, 0xc0, 0xea, 0x01, 0xfe],
    label('noLeft'),
    // button group read; a increments a counter while held.
    [0x3e, 0x10, 0xe0, 0x00],
    [0xf0, 0x00, 0xea, 0x07, 0xc0],
    [0xcb, 0x47], // bit 0,a (a button line)
    jrNz('noA'),
    [0xfa, 0x0b, 0xc0, 0x3c, 0xea, 0x0b, 0xc0],
    label('noA'),
    // cartridge ram mirrors frame counter and sprite x; each write
    // raises the persistent dirty signal for the shell.
    [0xfa, 0x08, 0xc0, 0xea, 0x01, 0xa0],
    [0xfa, 0x0a, 0xc0, 0xea, 0x02, 0xa0],
    label('waitNotVblank'),
    [0xf0, 0x44, 0xfe, 0x90],
    jrNc('waitNotVblank'),
    jp('mainLoop'),
    label('vblankHandler'),
    [0xfa, 0x08, 0xc0, 0x3c, 0xea, 0x08, 0xc0, 0xd9], // frame counter++, reti
    label('timerHandler'),
    [0xfa, 0x09, 0xc0, 0x3c, 0xea, 0x09, 0xc0, 0xd9], // timer count++, reti
  );
  return assembleGameboy(items);
}

export function buildGameboyFixture() {
  const { bytes: code, labels } = fixtureProgram();
  const romBytes = makeGameboyImage({
    romSize: 131072,
    type: 0x03,
    ramSizeCode: 3,
    title: 'COREBUMP GB',
    code,
    vectors: {
      0x40: labels.vblankHandler,
      0x50: labels.timerHandler,
    },
    bankMarkers: true,
  });
  // deterministic input script, one 8-bit joypad mask per quantum:
  // mask order up down left right a b start select.
  const inputScript = [
    ...Array(10).fill(0),
    ...Array(5).fill(0x08), // right
    ...Array(3).fill(0),
    ...Array(3).fill(0x10), // a
    ...Array(5).fill(0),
    ...Array(2).fill(0x04), // left
    ...Array(12).fill(0),
  ];
  return {
    romBytes,
    addresses: {
      results: 0xc000,
      bankInitial: 0xc000,
      bankTwo: 0xc001,
      bankZeroWrite: 0xc002,
      cartRamDisabledRead: 0xc003,
      cartRamEnabledRead: 0xc004,
      nr52AfterTrigger: 0xc005,
      joypadDpad: 0xc006,
      joypadButtons: 0xc007,
      frameCounter: 0xc008,
      timerHandlerCount: 0xc009,
      spriteX: 0xc00a,
      aPressCount: 0xc00b,
      divAtSetup: 0xc00c,
      timaAfterDelay: 0xc00d,
      serialSb: 0xc00e,
      cartRamSignature: 0xa000,
      cartRamFrameCounter: 0xa001,
      cartRamSpriteX: 0xa002,
    },
    inputScript,
  };
}

function fixtureRomModule(fixture) {
  return `// generated by tools/make-gameboy-fixture.mjs; do not edit by hand.
// hand-authored corebump game boy fixture rom: mbc1 banking, cartridge
// ram, serial, timer/vblank interrupts, joypad, background/window/
// sprites, channel 1 tone. logo area zeroed; not hardware-runnable.
// no copyrighted rom material.
import { base64ToBytes } from '../src/hash.js';

export const GAMEBOY_FIXTURE_ROM_ID = 'corebump.fixture.gameboy';
export const GAMEBOY_FIXTURE_ROM_BYTES = base64ToBytes('${bytesToBase64(fixture.romBytes)}');
export const GAMEBOY_FIXTURE_ADDRESSES = ${JSON.stringify(fixture.addresses, null, 2)};
`;
}

function inputScriptModule(fixture) {
  return `// generated by tools/make-gameboy-fixture.mjs; do not edit by hand.
// deterministic input script for the game boy fixture rom: one 8-bit
// joypad mask per quantum (up down left right a b start select).
export const GAMEBOY_FIXTURE_INPUT_SCRIPT = ${JSON.stringify(fixture.inputScript)};
`;
}

export function writeGameboyFixture(rootDir) {
  const fixture = buildGameboyFixture();
  const fixturesDir = join(rootDir, 'fixtures');
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(join(fixturesDir, 'gameboy-fixture-rom.js'), fixtureRomModule(fixture));
  writeFileSync(join(fixturesDir, 'gameboy-input-script.js'), inputScriptModule(fixture));
  writeFileSync(join(fixturesDir, 'fixture.gb'), fixture.romBytes);
  return fixture;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  const fixture = writeGameboyFixture(rootDir);
  console.log(`game boy fixture rom: ${fixture.romBytes.length} bytes, results at 0xc000`);
  console.log(`input script: ${fixture.inputScript.length} quanta`);
}
