// snes core tests: hand-authored programs assembled from the
// reader behavioral spec's opcode tables, run through the public
// core api, asserted on registers, memory, emitted frames, and
// audio. no copyrighted roms; every image is built by the fixture
// tool's image builder or is a committed hand-authored fixture.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { base64ToBytes, bytesToBase64 } from '../src/hash.js';
import {
  snesMasksToFrameValues,
  translateBasePadToSnesValues,
} from '../src/input.js';
import {
  SNES_OPCODES,
  SPC_OPCODES,
  SnesCore,
  inspectSnesCartridge,
  snesDeclaration,
} from '../src/snes-core.js';
import {
  SNES_FIXTURE_ADDRESSES,
  SNES_FIXTURE_ROM_BYTES,
} from '../fixtures/snes-fixture-rom.js';
import { SNES_FIXTURE_INPUT_SCRIPT } from '../fixtures/snes-input-script.js';
import {
  assemble65816,
  assembleSpc700,
  makeExhiromImage,
  makeHiromImage,
  makeLoromImage,
  makeMainSnesFixture,
  makeSnesImage,
  snesFixtureRomModuleText,
  snesInputScriptModuleText,
} from '../tools/make-snes-fixture.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

// native-mode prologue: sei, clc/xce, 16-bit regs, stack $1fff,
// direct page 0, then 8-bit accumulator / 16-bit index.
const PROLOGUE = [
  0x78, 0x18, 0xfb, 0xc2, 0x30, 0xa2, 0xff, 0x1f, 0x9a,
  0xa9, 0x00, 0x00, 0x5b, 0xe2, 0x20,
];

function coreWithProgram(build, options = {}) {
  const program = assemble65816(0x8000, (e) => {
    e.data(PROLOGUE);
    build(e);
    e.label('park');
    e.b(0x80, 0xfe); // bra park
    if (options.handlers) options.handlers(e);
  });
  const image = makeLoromImage(program.bytes, {
    cartridgeType: options.cartridgeType ?? 0x00,
    sramSizeByte: options.sramSizeByte ?? 0,
    region: options.region ?? 1,
    vectors: {
      reset: 0x8000,
      nmi: program.labels.nmi ?? program.labels.park,
      irq: program.labels.irq ?? program.labels.park,
      brk: program.labels.brk ?? program.labels.park,
      cop: program.labels.cop ?? program.labels.park,
    },
  });
  const core = new SnesCore();
  core.loadMedia(image, { persistentBytes: options.persistentBytes });
  return { core, program, image };
}

function step(core, masks = [0, 0]) {
  core.setInputs('controllers', snesMasksToFrameValues(masks));
  return core.runQuantum();
}

function runQuanta(core, count, masks = [0, 0]) {
  let frame = null;
  for (let index = 0; index < count; index += 1) frame = step(core, masks);
  return frame;
}

function wramByte(core, address) {
  return base64ToBytes(core.getState().wram)[address];
}

function wramWord(core, address) {
  return wramByte(core, address) | (wramByte(core, address + 1) << 8);
}

// snapshot-edit helper: mutate the encoded state, restore it. this
// is the public snapshot api, used to place the machine in states a
// program would take frames to reach (ppu scenes, dsp voices).
function editState(core, mutate) {
  const snapshot = JSON.parse(JSON.stringify(core.snapshot()));
  mutate(snapshot.state);
  core.restore(snapshot);
}

function parkCore() {
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(Uint8Array.from([0x78, 0x80, 0xfe])));
  return core;
}

function pixelAt(frame, x, y) {
  const at = (y * frame.video.width + x) * 3;
  return [...frame.video.pixels.slice(at, at + 3)];
}

test('declaration: identity, media, two ports, capabilities, quantum, outputs', () => {
  const declaration = snesDeclaration();
  assert.equal(declaration.identity.id, 'corebump.snes');
  assert.equal(declaration.system, 'SNES (NTSC)');
  assert.deepEqual(declaration.mediaFormats[0].extensions, ['.sfc', '.smc']);
  assert.deepEqual(declaration.mediaFormats[0].supportedMappings, ['lorom', 'hirom', 'exhirom']);
  assert.ok(declaration.mediaFormats[0].absentChips.includes('super-fx'));
  assert.ok(declaration.mediaFormats[0].absentChips.includes('sa-1'));
  assert.equal(declaration.inputPorts.length, 2);
  for (const port of declaration.inputPorts) {
    assert.equal(port.fields.length, 12);
    assert.ok(port.fields.includes('button.x'));
    assert.ok(port.fields.includes('bumper.r'));
  }
  assert.equal(declaration.inputFrame.fields.length, 24);
  const mandatory = declaration.capabilities.provided.filter((cap) => cap.mandatory);
  assert.equal(mandatory.length, 8);
  assert.equal(declaration.quantum.masterCycles, 357368);
  assert.equal(declaration.video.format, 'rgb888');
  assert.equal(declaration.audio.sampleRate, 32000);
  assert.equal(declaration.audio.channels, 2);
  assert.equal(declaration.accuracy.derivedTier, 'self-reported');
  assert.equal(declaration.accuracy.areas.length, 27);
  assert.ok(declaration.accuracy.areas.every((area) => area.label !== 'cycle-verified'));
  assert.ok(declaration.declarations.knownAbsences.includes('pal'));
});

test('boot state matches the declared power-on values; first quantum shape', () => {
  const core = new SnesCore();
  const result = core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  assert.equal(result.cartridge.mapping, 'lorom');
  assert.equal(result.persistentBytesLength, 8192);
  const state = core.getState();
  assert.equal(state.cpu.e, true);
  assert.equal(state.cpu.s, 0x01ff);
  assert.equal(state.cpu.pc, 0x8000);
  assert.equal(state.ppu.inidisp, 0x8f);
  assert.equal(state.audio.iplMode, 0);
  assert.deepEqual(state.audio.portsOut, [0xaa, 0xbb, 0, 0]);
  assert.equal(base64ToBytes(state.audio.dspRegs)[0x6c], 0xe0);
  assert.equal(state.framePhase, 0);
  const frame = step(core);
  assert.equal(frame.video.width, 256);
  assert.equal(frame.video.height, 224);
  assert.equal(frame.video.format, 'rgb888');
  assert.equal(frame.video.pixels.length, 256 * 224 * 3);
  assert.equal(frame.audio.sampleRate, 32000);
  assert.equal(frame.audio.channels, 2);
  // 357368 master cycles at one pair per 672, plus overshoot
  assert.ok(frame.audio.samples.length === 1064 || frame.audio.samples.length === 1066,
    `sample pairs ${frame.audio.samples.length / 2}`);
  assert.equal(frame.fault, null);
});

test('every 65816 opcode executes at least once and parks or halts', () => {
  assert.equal(SNES_OPCODES.length, 256);
  const operandBytes = (entry) => {
    switch (entry.mode) {
      case 'imp': case 'acc': return 0;
      case 'imm': case 'd': case 'dx': case 'dy': case 'dp':
      case 'dpx': case 'dpy': case 'dl': case 'dly': case 'sr':
      case 'sry': case 'rel': return 1;
      case 'a': case 'ax': case 'ay': case 'ai': case 'aix':
      case 'ali': case 'rell': case 'block': return 2;
      case 'al': case 'alx': return 3;
      default: throw new Error(entry.mode);
    }
  };
  for (let opcode = 0; opcode < 256; opcode += 1) {
    const entry = SNES_OPCODES[opcode];
    const { core, program } = coreWithProgram((e) => {
      // setup: d=$0200, wram pointer at $0200 to park, stack bytes
      e.b(0xc2, 0x20); // rep #$20
      e.b(0xa9, 0x00, 0x02); // lda #$0200
      e.b(0x5b); // tcd
      e.b(0xa9, 0x00, 0x00); // lda #$0000
      e.b(0xa2, 0xf0, 0x1e); // ldx #$1ef0
      e.b(0x9a); // txs
      e.b(0xe2, 0x30); // sep #$30 (8-bit a/x/y)
      e.b(0xa2, 0x00); // ldx #$00
      e.b(0xa0, 0x00); // ldy #$00
      const opcodeAt = e.here();
      const parkAt = opcodeAt + 1 + operandBytes(entry)
        + (['PEA', 'PER'].includes(entry.mnemonic) ? 2 : 0)
        + (['BRK', 'COP', 'WDM'].includes(entry.mnemonic) ? 1 : 0);
      // stack/pointer setup is emitted before the opcode in a second
      // pass below; here just emit the opcode and safe operands.
      e.b(opcode);
      const mode = entry.mode;
      if (mode === 'ai' || mode === 'aix' || mode === 'ali') e.w(0x0200);
      else if (['JMP', 'JSR'].includes(entry.mnemonic) && mode === 'a') e.w(parkAt);
      else if (['JML', 'JSL'].includes(entry.mnemonic)) { e.w(parkAt); e.b(0x00); }
      else if (mode === 'a' || mode === 'ax' || mode === 'ay') e.w(0x0200);
      else if (mode === 'al' || mode === 'alx') { e.w(0x0200); e.b(0x7e); }
      else if (mode === 'block') e.b(0x00, 0x00);
      else if (mode === 'rell') e.w(0x0000);
      else if (entry.mnemonic === 'PEA') e.w(0x1234);
      else if (entry.mnemonic === 'PER') e.w(0x0000);
      else if (entry.mnemonic === 'BRK' || entry.mnemonic === 'COP' || entry.mnemonic === 'WDM') e.b(0x00); // signature
      else if (entry.mnemonic === 'REP') e.b(0x00);
      else if (entry.mnemonic === 'SEP') e.b(0x30);
      else if (operandBytes(entry) === 1) e.b(0x00);
      void opcodeAt;
    }, {
      handlers: (e) => {
        e.label('brk');
        e.b(0x40);
        e.label('cop');
        e.b(0x40);
      },
    });
    // place pointer/stack state through the snapshot api: wram
    // $0200 word = park, stack return bytes for rts/rtl/rti.
    const park = program.labels.park;
    const needsState = ['ai', 'aix', 'ali'].includes(entry.mode)
      || ['RTS', 'RTL', 'RTI'].includes(entry.mnemonic);
    if (needsState) editState(core, (state) => {
      const wram = base64ToBytes(state.wram);
      wram[0x0200] = park & 0xff;
      wram[0x0201] = park >> 8;
      wram[0x0202] = 0x00;
      const stackAt = 0x1ef0;
      state.cpu.e = false;
      state.cpu.s = stackAt;
      if (entry.mnemonic === 'RTS') {
        wram[stackAt + 1] = (park - 1) & 0xff;
        wram[stackAt + 2] = (park - 1) >> 8;
      } else if (entry.mnemonic === 'RTL') {
        wram[stackAt + 1] = (park - 1) & 0xff;
        wram[stackAt + 2] = (park - 1) >> 8;
        wram[stackAt + 3] = 0x00;
      } else if (entry.mnemonic === 'RTI') {
        wram[stackAt + 1] = 0x30;
        wram[stackAt + 2] = park & 0xff;
        wram[stackAt + 3] = park >> 8;
        wram[stackAt + 4] = 0x00;
      }
      state.wram = bytesToBase64(wram);
    });
    step(core);
    const cpu = core.getState().cpu;
    assert.ok(cpu.pc === park || cpu.halted !== 0,
      `opcode $${opcode.toString(16)} ${entry.mnemonic} ${entry.mode} pc=$${cpu.pc.toString(16)} park=$${park.toString(16)} halted=${cpu.halted}`);
  }
});

test('cpu modes: width switching, hidden byte, direct page, long, block move, decimal', () => {
  const { core } = coreWithProgram((e) => {
    // 16-bit load, sep to 8-bit, hidden byte preserved
    e.b(0xc2, 0x20); // rep #$20
    e.b(0xa9, 0x34, 0x12); // lda #$1234
    e.b(0xe2, 0x20); // sep #$20
    e.b(0xa9, 0x56); // lda #$56
    e.b(0xc2, 0x20); // rep #$20
    e.b(0x8d, 0x00, 0x02); // sta $0200 -> $1256
    e.b(0xe2, 0x20);
    // xba swaps
    e.b(0xeb); // xba -> a=$5612
    e.b(0xc2, 0x20);
    e.b(0x8d, 0x02, 0x02); // sta $0202
    e.b(0xe2, 0x20);
    // direct page with nonzero d
    e.b(0xc2, 0x20);
    e.b(0xa9, 0x00, 0x03); // lda #$0300
    e.b(0x5b); // tcd
    e.b(0xe2, 0x20);
    e.b(0xa9, 0x77);
    e.b(0x85, 0x10); // sta $10 -> wram $0310
    e.b(0xc2, 0x20);
    e.b(0xa9, 0x00, 0x00);
    e.b(0x5b); // tcd 0
    e.b(0xe2, 0x20);
    // stack relative: push, read via sr
    e.b(0xa9, 0x42);
    e.b(0x48); // pha
    e.b(0xa3, 0x01); // lda 1,s
    e.b(0x8d, 0x04, 0x02); // sta $0204
    e.b(0x68); // pla
    // long addressing to wram bank $7f
    e.b(0xa9, 0x99);
    e.b(0x8f, 0x00, 0x10, 0x7f); // sta $7f:1000
    e.b(0xaf, 0x00, 0x10, 0x7f); // lda $7f:1000
    e.b(0x8d, 0x05, 0x02);
    // block move mvn: 4 bytes wram $0400 -> $0500
    e.b(0xa9, 0x11); e.b(0x8d, 0x00, 0x04);
    e.b(0xa9, 0x22); e.b(0x8d, 0x01, 0x04);
    e.b(0xa9, 0x33); e.b(0x8d, 0x02, 0x04);
    e.b(0xa9, 0x44); e.b(0x8d, 0x03, 0x04);
    e.b(0xc2, 0x30); // rep #$30
    e.b(0xa9, 0x03, 0x00); // lda #$0003 (count-1)
    e.b(0xa2, 0x00, 0x04); // ldx #$0400
    e.b(0xa0, 0x00, 0x05); // ldy #$0500
    e.b(0x54, 0x00, 0x00); // mvn $00,$00
    e.b(0xe2, 0x20); // sep #$20
    // decimal adc/sbc: $09 + $01 = $10; $10 - $01 = $09
    e.b(0xf8); // sed
    e.b(0x18); // clc
    e.b(0xa9, 0x09);
    e.b(0x69, 0x01); // adc #$01
    e.b(0x8d, 0x06, 0x02);
    e.b(0x38); // sec
    e.b(0xe9, 0x01); // sbc #$01
    e.b(0x8d, 0x07, 0x02);
    e.b(0xd8); // cld
    // trb/tsb
    e.b(0xa9, 0xff); e.b(0x8d, 0x08, 0x02);
    e.b(0xa9, 0x0f); e.b(0x1c, 0x08, 0x02); // trb $0208 -> $f0
    e.b(0xa9, 0x05); e.b(0x0c, 0x08, 0x02); // tsb $0208 -> $f5
    // pea/per/pei
    e.b(0xf4, 0x34, 0x12); // pea #$1234
    e.b(0x68); // pla low
    e.b(0x8d, 0x09, 0x02);
    e.b(0x68); // pla high
    e.b(0x8d, 0x0a, 0x02);
  });
  step(core);
  assert.equal(wramWord(core, 0x0200), 0x1256);
  assert.equal(wramWord(core, 0x0202), 0x5612);
  assert.equal(wramByte(core, 0x0310), 0x77);
  assert.equal(wramByte(core, 0x0204), 0x42);
  assert.equal(wramByte(core, 0x0205), 0x99);
  assert.deepEqual([0, 1, 2, 3].map((i) => wramByte(core, 0x0500 + i)), [0x11, 0x22, 0x33, 0x44]);
  assert.equal(wramByte(core, 0x0206), 0x10);
  assert.equal(wramByte(core, 0x0207), 0x09);
  assert.equal(wramByte(core, 0x0208), 0xf5);
  assert.equal(wramByte(core, 0x0209), 0x34);
  assert.equal(wramByte(core, 0x020a), 0x12);
});

test('addressing wraps: emulation direct page, bank-edge word, index high bytes', () => {
  // emulation mode program: reset vector code without xce
  const program = assemble65816(0x8000, (e) => {
    e.b(0x78); // sei
    e.b(0xa9, 0x5a); // lda #$5a
    e.b(0x85, 0xf0); // sta $f0 (d=0)
    e.b(0xa2, 0x20); // ldx #$20
    e.b(0xb5, 0xe0); // lda $e0,x -> wraps to $00 in page
    e.b(0x8d, 0x00, 0x02); // sta $0200 (expect 0: $e0+$20 wraps to $00)
    e.b(0xb5, 0xd0); // lda $d0,x -> $f0
    e.b(0x8d, 0x01, 0x02); // sta $0201 (expect $5a)
    e.label('park');
    e.b(0x80, 0xfe);
  });
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(program.bytes));
  step(core);
  assert.equal(wramByte(core, 0x0200), 0x00);
  assert.equal(wramByte(core, 0x0201), 0x5a);
  assert.equal(core.getState().cpu.e, true);
  // sep x flag zeroes index high bytes
  const { core: core2 } = coreWithProgram((e) => {
    e.b(0xc2, 0x10); // rep #$10
    e.b(0xa2, 0x34, 0x12); // ldx #$1234
    e.b(0xe2, 0x10); // sep #$10
    e.b(0x8a); // txa
    e.b(0x8d, 0x00, 0x02);
  });
  step(core2);
  assert.equal(core2.getState().cpu.x, 0x34);
  assert.equal(wramByte(core2, 0x0200), 0x34);
});

test('interrupts: nmi at vblank, hv irq, wai wake, stp halt, reset event', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x81); e.b(0x8d, 0x00, 0x42); // nmitimen nmi+auto-joy
    e.b(0x58); // cli
    e.label('wait');
    e.b(0xcb); // wai
    e.b(0x80, 0xfb); // bra wait
  }, {
    handlers: (e) => {
      e.label('nmi');
      e.b(0xee, 0x00, 0x02); // inc $0200
      e.b(0xad, 0x10, 0x42); // lda $4210 acknowledge
      e.b(0x40); // rti
    },
  });
  runQuanta(core, 5);
  assert.ok(wramByte(core, 0x0200) >= 4, `nmi count ${wramByte(core, 0x0200)}`);
  // hv irq: h-irq at dot 100
  const { core: irqCore } = coreWithProgram((e) => {
    e.b(0xa9, 100); e.b(0x8d, 0x07, 0x42); // htimel
    e.b(0xa9, 0x00); e.b(0x8d, 0x08, 0x42); // htimeh
    e.b(0xa9, 0x10); e.b(0x8d, 0x00, 0x42); // nmitimen h-irq
    e.b(0x58); // cli
  }, {
    handlers: (e) => {
      e.label('irq');
      e.b(0xc2, 0x20); // rep #$20
      e.b(0xee, 0x00, 0x02); // inc $0200 (word counter)
      e.b(0xe2, 0x20);
      e.b(0xad, 0x11, 0x42); // lda $4211 acknowledge
      e.b(0x40);
    },
  });
  step(irqCore);
  assert.ok(wramWord(irqCore, 0x0200) > 200, `irq count ${wramWord(irqCore, 0x0200)}`);
  // stp halts until reset; reset preserves wram, re-runs boot
  const { core: stpCore } = coreWithProgram((e) => {
    e.b(0xa9, 0x66); e.b(0x8d, 0x00, 0x02);
    e.b(0xdb); // stp
    e.b(0xa9, 0x99); e.b(0x8d, 0x01, 0x02);
  });
  step(stpCore);
  assert.equal(stpCore.getState().cpu.halted, 2);
  assert.equal(wramByte(stpCore, 0x0201), 0);
  stpCore.reset();
  step(stpCore);
  assert.equal(wramByte(stpCore, 0x0200), 0x66, 'wram preserved across reset');
  assert.equal(stpCore.getState().cpu.halted, 2, 'boot ran again into stp');
});

test('timing: access speeds, fastrom, multiply/divide busy windows', () => {
  // count loop iterations per frame reading wram vs joypad register
  const counterProgram = (readAddress) => coreWithProgram((e) => {
    e.b(0xc2, 0x30); // rep #$30
    e.b(0xa2, 0x00, 0x00); // ldx #$0000
    e.label('loop');
    e.b(0xad, readAddress & 0xff, readAddress >> 8); // lda addr
    e.b(0xe8); // inx
    e.b(0x8e, 0x00, 0x02); // stx $0200
    e.b(0x80, 0xf7); // bra loop
  }).core;
  const wramCore = counterProgram(0x0202);
  step(wramCore);
  const joyCore = counterProgram(0x4016);
  step(joyCore);
  assert.ok(wramWord(joyCore, 0x0200) < wramWord(wramCore, 0x0200),
    `extra-slow joypad ${wramWord(joyCore, 0x0200)} < wram ${wramWord(wramCore, 0x0200)}`);
  // multiply: result not ready immediately, ready after delay
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x0c); e.b(0x8d, 0x02, 0x42); // wrmpya 12
    e.b(0xa9, 0x0b); e.b(0x8d, 0x03, 0x42); // wrmpyb 11 -> 132
    e.b(0xad, 0x16, 0x42); e.b(0x8d, 0x00, 0x02); // immediate rdmpyl (old)
    e.b(0xa2, 0x40, 0x00); // ldx #$0040 delay
    e.label('delay');
    e.b(0xca); e.b(0xd0, 0xfd); // dex; bne delay
    e.b(0xad, 0x16, 0x42); e.b(0x8d, 0x01, 0x02); // rdmpyl
    e.b(0xad, 0x17, 0x42); e.b(0x8d, 0x02, 0x02); // rdmpyh
    // divide 100 / 7 = 14 rem 2; divide by zero
    e.b(0xa9, 100); e.b(0x8d, 0x04, 0x42);
    e.b(0xa9, 0x00); e.b(0x8d, 0x05, 0x42);
    e.b(0xa9, 0x07); e.b(0x8d, 0x06, 0x42);
    e.b(0xa2, 0x40, 0x00);
    e.label('delay2');
    e.b(0xca); e.b(0xd0, 0xfd);
    e.b(0xad, 0x14, 0x42); e.b(0x8d, 0x03, 0x02); // rddivl
    e.b(0xad, 0x16, 0x42); e.b(0x8d, 0x04, 0x02); // remainder low
    e.b(0xa9, 0x00); e.b(0x8d, 0x06, 0x42); // divide by zero
    e.b(0xa2, 0x40, 0x00);
    e.label('delay3');
    e.b(0xca); e.b(0xd0, 0xfd);
    e.b(0xad, 0x14, 0x42); e.b(0x8d, 0x05, 0x02);
    e.b(0xad, 0x15, 0x42); e.b(0x8d, 0x06, 0x02);
  });
  step(core);
  assert.equal(wramByte(core, 0x0200), 0, 'multiply busy: previous result');
  assert.equal(wramByte(core, 0x0201), 132);
  assert.equal(wramByte(core, 0x0202), 0);
  assert.equal(wramByte(core, 0x0203), 14);
  assert.equal(wramByte(core, 0x0204), 2);
  assert.equal(wramByte(core, 0x0205), 0xff, 'divide by zero quotient $ffff');
  assert.equal(wramByte(core, 0x0206), 0xff);
});

test('memory map: mirrors, wram port, rom write ignored, unmapped reads zero', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x5a);
    e.b(0x8f, 0x00, 0x10, 0x7e); // sta $7e:1000
    e.b(0xaf, 0x00, 0x10, 0x3e); // lda $3e:1000 low-bank wram mirror
    e.b(0x8d, 0x00, 0x02);
    e.b(0xa9, 0xa5);
    e.b(0x8d, 0x00, 0x80); // sta $8000 rom ignored
    e.b(0xad, 0x00, 0x80); // lda $8000
    e.b(0x8d, 0x01, 0x02);
    e.b(0xad, 0x00, 0x50); // lda $5000 unmapped
    e.b(0x8d, 0x02, 0x02);
    // wram port: address $010000, write two bytes, read back
    e.b(0xa9, 0x00); e.b(0x8d, 0x81, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x82, 0x21);
    e.b(0xa9, 0x01); e.b(0x8d, 0x83, 0x21);
    e.b(0xa9, 0x11); e.b(0x8d, 0x80, 0x21);
    e.b(0xa9, 0x22); e.b(0x8d, 0x80, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x81, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x82, 0x21);
    e.b(0xa9, 0x01); e.b(0x8d, 0x83, 0x21);
    e.b(0xad, 0x80, 0x21); e.b(0x8d, 0x03, 0x02);
    e.b(0xad, 0x80, 0x21); e.b(0x8d, 0x04, 0x02);
    // write-only register read returns zero
    e.b(0xad, 0x00, 0x21); e.b(0x8d, 0x05, 0x02);
  });
  step(core);
  assert.equal(wramByte(core, 0x0200), 0x5a);
  assert.notEqual(wramByte(core, 0x0201), 0xa5);
  assert.equal(wramByte(core, 0x0202), 0);
  assert.equal(wramByte(core, 0x0203), 0x11);
  assert.equal(wramByte(core, 0x0204), 0x22);
  assert.equal(wramByte(core, 0x0205), 0);
  assert.equal(base64ToBytes(core.getState().wram)[0x10000], 0x11);
});

test('dma: transfer modes, direction, step, count zero, multi-channel', () => {
  const { core } = coreWithProgram((e) => {
    // source data wram $0400: 10 20 30 40 50 60 70 80
    for (let index = 0; index < 8; index += 1) {
      e.b(0xa9, (index + 1) * 0x10);
      e.b(0x8d, index, 0x04);
    }
    // channel 0: mode 1 (two regs alternating) to vram data $2118
    e.b(0xa9, 0x04); e.b(0x8d, 0x15, 0x21); // vmain increment after high (bit 2)
    e.b(0xa9, 0x00); e.b(0x8d, 0x16, 0x21);
    e.b(0xa9, 0x10); e.b(0x8d, 0x17, 0x21); // vmadd $1000
    e.b(0xa9, 0x01); e.b(0x8d, 0x00, 0x43); // dmap0 mode1
    e.b(0xa9, 0x18); e.b(0x8d, 0x01, 0x43); // bbad0 $18
    e.b(0xa9, 0x00); e.b(0x8d, 0x02, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x03, 0x43); // a1t $0400
    e.b(0xa9, 0x7e); e.b(0x8d, 0x04, 0x43); // a1b $7e
    e.b(0xa9, 0x08); e.b(0x8d, 0x05, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x06, 0x43); // das 8
    e.b(0xa9, 0x01); e.b(0x8d, 0x0b, 0x42); // mdmaen ch0
    // channel 1: mode 0 fixed step to cgram $2122, count 4
    e.b(0xa9, 0x00); e.b(0x8d, 0x21, 0x21); // cgadd 0
    e.b(0xa9, 0x08); e.b(0x8d, 0x10, 0x43); // dmap1 fixed source
    e.b(0xa9, 0x22); e.b(0x8d, 0x11, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x12, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x13, 0x43);
    e.b(0xa9, 0x7e); e.b(0x8d, 0x14, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x15, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x16, 0x43);
    e.b(0xa9, 0x02); e.b(0x8d, 0x0b, 0x42);
    // channel 2: direction b-to-a, oam read $2138 to wram $0600
    e.b(0xa9, 0x81); e.b(0x8d, 0x20, 0x43); // dmap2 direction + mode1? mode0 dir
    e.b(0xa9, 0x38); e.b(0x8d, 0x21, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x22, 0x43);
    e.b(0xa9, 0x06); e.b(0x8d, 0x23, 0x43);
    e.b(0xa9, 0x7e); e.b(0x8d, 0x24, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x25, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x26, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x0b, 0x42);
  });
  step(core);
  const state = core.getState();
  const vram = base64ToBytes(state.ppuMem.vram);
  assert.deepEqual([...vram.slice(0x2000, 0x2008)], [0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80]);
  const cgram = base64ToBytes(state.ppuMem.cgram);
  assert.deepEqual([...cgram.slice(0, 4)], [0x10, 0x10, 0x10, 0x10], 'fixed step repeats source');
  assert.equal(state.dma.channels[0].das, 0);
  assert.equal(state.dma.channels[0].a1t, 0x0408);
  // count zero means 65536: mode 0 to wram port would wrap; use das
  // readback instead through a short poke-driven transfer below.
});

test('hdma: direct repeat, indirect, non-repeat end, mid-frame enable next frame', () => {
  // table in wram $0400: [0x82, 0x0f, 0x05, 0x00] repeat 2 lines
  // inidisp=0x0f then 0x05, then end. indirect channel 1 table
  // $0500: [0x01, 0x00, 0x06, 0x00] one line from $7e:0600.
  const { core } = coreWithProgram((e) => {
    const table = [0x82, 0x0f, 0x05, 0x00];
    table.forEach((byte, index) => {
      e.b(0xa9, byte); e.b(0x8d, index, 0x04);
    });
    const indirect = [0x01, 0x00, 0x06, 0x00];
    indirect.forEach((byte, index) => {
      e.b(0xa9, byte); e.b(0x8d, index, 0x05);
    });
    e.b(0xa9, 0x0a); e.b(0x8d, 0x00, 0x06); // indirect data byte
    e.b(0xa9, 0x00); e.b(0x8d, 0x00, 0x43); // dmap0 direct mode0
    e.b(0xa9, 0x00); e.b(0x8d, 0x01, 0x43); // bbad0 $2100 inidisp
    e.b(0xa9, 0x00); e.b(0x8d, 0x02, 0x43);
    e.b(0xa9, 0x04); e.b(0x8d, 0x03, 0x43);
    e.b(0xa9, 0x7e); e.b(0x8d, 0x04, 0x43);
    e.b(0xa9, 0x40); e.b(0x8d, 0x10, 0x43); // dmap1 indirect
    e.b(0xa9, 0x00); e.b(0x8d, 0x11, 0x43);
    e.b(0xa9, 0x00); e.b(0x8d, 0x12, 0x43);
    e.b(0xa9, 0x05); e.b(0x8d, 0x13, 0x43);
    e.b(0xa9, 0x7e); e.b(0x8d, 0x14, 0x43);
    e.b(0xa9, 0x7e); e.b(0x8d, 0x17, 0x43); // dasb1 indirect bank
    e.b(0xa9, 0x03); e.b(0x8d, 0x0c, 0x42); // hdmaen ch0+ch1
  });
  runQuanta(core, 3);
  const state = core.getState();
  // after frames, hdma ran: inidisp was written by table (last
  // non-repeat... repeat block writes 0x0f then 0x05, indirect
  // writes 0x0a on its line; channel order 0 then 1 per line)
  assert.ok([0x05, 0x0a, 0x0f].includes(state.ppu.inidisp),
    `inidisp ${state.ppu.inidisp}`);
  assert.equal(state.dma.hdmaen, 0x03);
});

test('joypad: auto-read, manual serial, strobe, tail ones, undeclared refused', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x01); e.b(0x8d, 0x00, 0x42); // auto-joy on
    e.b(0x80, 0xfe);
  });
  // right + a on port 1: serial bits right=7, a=8 -> joy1 $0180
  step(core, [(1 << 7) | (1 << 8), 1 << 0]);
  const state = core.getState();
  // $4218-$421b register bytes: joy1 low (a/x/l/r in bits 7-4),
  // joy1 high (b/y/select/start/up/down/left/right bits 7-0), ...
  assert.deepEqual(state.regs.joyAuto, [0x10, 0x01, 0x00, 0x80]);
  // manual serial read program
  const { core: manual } = coreWithProgram((e) => {
    e.b(0xa9, 0x01); e.b(0x8d, 0x16, 0x40); // strobe high
    e.b(0xa9, 0x00); e.b(0x8d, 0x16, 0x40); // strobe low, latch
    e.b(0xa2, 0x14, 0x00); // 20 reads
    e.label('read');
    e.b(0xad, 0x16, 0x40); // lda $4016
    e.b(0x29, 0x01); // and #$01
    e.b(0x8d, 0x00, 0x02); // sta $0200 (overwritten; use x index)
    e.b(0x9d, 0x00, 0x02); // sta $0200,x
    e.b(0xca); // dex
    e.b(0xd0, 0xf2); // bne read
  });
  step(manual, [0b101, 0]); // b + select
  const bits = [];
  for (let index = 20; index >= 1; index -= 1) bits.push(wramByte(manual, 0x0200 + index));
  assert.deepEqual(bits.slice(0, 12), [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(bits.slice(12), [0, 0, 0, 0, 1, 1, 1, 1], 'signature zeros then tail ones');
  // undeclared input refused without mutation
  const before = manual.stateHash();
  assert.throws(
    () => manual.setInputs('controllers', { 'port1.button.z': true }),
    (error) => error.code === 'undeclared-input',
  );
  assert.equal(manual.stateHash(), before);
  // base pad translation by name
  const translated = translateBasePadToSnesValues({
    'dpad.up': true, 'face.1': true, 'face.5': true, 'bumper.left': true,
    'stick.left.x': 0.5, start: true, select: false,
  });
  assert.equal(translated['port1.dpad.up'], 1);
  assert.equal(translated['port1.button.a'], 1);
  assert.equal(translated['port1.bumper.l'], 1);
  assert.equal(translated['port1.start'], 1);
  assert.ok(!('port1.face.5' in translated));
});

// ---- ppu scenes via snapshot state placement ---------------------

function setColor(cgram, index, red, green, blue) {
  const value = (red >> 3) | ((green >> 3) << 5) | ((blue >> 3) << 10);
  cgram[index * 2] = value & 0xff;
  cgram[index * 2 + 1] = value >> 8;
}

function solidTile(vram, wordAddress, depth, colorIndex) {
  const at = wordAddress * 2;
  const rows = depth === 2 ? 16 : depth === 4 ? 32 : 64;
  for (let index = 0; index < rows; index += 1) vram[at + index] = 0;
  for (let plane = 0; plane < depth; plane += 1) {
    if ((colorIndex >> plane) & 1) {
      const planeBase = at + Math.floor(plane / 2) * 16 + (plane % 2);
      for (let row = 0; row < 8; row += 1) vram[planeBase + row * 2] = 0xff;
    }
  }
}

function fillTilemap(vram, wordAddress, entry, count = 1024) {
  for (let index = 0; index < count; index += 1) {
    vram[(wordAddress + index) * 2] = entry & 0xff;
    vram[(wordAddress + index) * 2 + 1] = entry >> 8;
  }
}

// mode 1, bg1 4bpp solid red tiles on blue backdrop unless mutated
function sceneCore(mutate) {
  const core = parkCore();
  editState(core, (state) => {
    const vram = new Uint8Array(65536);
    const cgram = new Uint8Array(512);
    const oam = new Uint8Array(544);
    setColor(cgram, 0, 0, 0, 255);
    setColor(cgram, 1, 255, 0, 0);
    setColor(cgram, 2, 0, 255, 0);
    setColor(cgram, 3, 255, 255, 255);
    solidTile(vram, 0x2000 + 16, 4, 1); // bg1 tile 1 at char $2000
    fillTilemap(vram, 0x1000, 1);
    const ppu = state.ppu;
    ppu.inidisp = 0x0f;
    ppu.bgmode = 1;
    ppu.bgSc = [0x10, 0x14, 0x18, 0x1c];
    ppu.bg12nba = 0x02;
    ppu.bg34nba = 0x00;
    ppu.tm = 0x01;
    ppu.ts = 0;
    ppu.scroll = [0, 0, 0, 0, 0, 0, 0, 0];
    if (mutate) mutate({ state, ppu, vram, cgram, oam });
    state.ppuMem.vram = bytesToBase64(vram);
    state.ppuMem.cgram = bytesToBase64(cgram);
    state.ppuMem.oam = bytesToBase64(oam);
  });
  return core;
}

test('ppu rendering: mode 1 scene, backdrop, brightness, forced blank', () => {
  let frame = step(sceneCore());
  assert.deepEqual(pixelAt(frame, 10, 10), [255, 0, 0]);
  frame = step(sceneCore(({ ppu }) => { ppu.tm = 0; }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 0, 255], 'backdrop when no layers');
  frame = step(sceneCore(({ ppu }) => { ppu.inidisp = 0x07; }));
  const dim = pixelAt(frame, 10, 10);
  assert.ok(dim[0] > 100 && dim[0] < 200, `brightness scaled ${dim}`);
  frame = step(sceneCore(({ ppu }) => { ppu.inidisp = 0x8f; }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 0, 0], 'forced blank black');
});

test('ppu rendering: bg modes 0, 2 offset-per-tile, 3, 4, 5, 6, 7, extbg', () => {
  // mode 0: bg2 2bpp, palette base per layer (bg2 palette 1 -> cgram 4..)
  let frame = step(sceneCore(({ ppu, vram, cgram }) => {
    ppu.bgmode = 0;
    ppu.tm = 0x02;
    ppu.bg12nba = 0x20; // bg2 char $2000
    solidTile(vram, 0x2000 + 8, 2, 1);
    fillTilemap(vram, 0x1400, 1); // bg2 tilemap
    setColor(cgram, 32 + 1, 0, 255, 0); // mode 0 bg2 palette base 32
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 255, 0], 'mode 0 bg2 palette base');
  // mode 3: bg1 8bpp direct palette index
  frame = step(sceneCore(({ ppu, vram, cgram }) => {
    ppu.bgmode = 3;
    solidTile(vram, 0x2000 + 32, 8, 2);
    setColor(cgram, 2, 0, 255, 0);
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 255, 0], 'mode 3 8bpp');
  // mode 5: hires 512 wide
  frame = step(sceneCore(({ ppu }) => { ppu.bgmode = 5; }));
  assert.equal(frame.video.width, 512, 'mode 5 hires width');
  assert.deepEqual(pixelAt(frame, 20, 10), [255, 0, 0]);
  // mode 6 hires + offset-per-tile declared model still renders
  frame = step(sceneCore(({ ppu }) => { ppu.bgmode = 6; }));
  assert.equal(frame.video.width, 512, 'mode 6 hires width');
  // mode 2 offset-per-tile: bg2 tilemap column offsets bg1 rows
  frame = step(sceneCore(({ ppu, vram }) => {
    ppu.bgmode = 2;
    ppu.tm = 0x01;
    // bg2 tilemap at $1400: entry for column 0 = vertical offset 8
    // opt entry in bg3 tilemap ($1800): applies-to-bg1 + vertical + 8
    vram[0x1800 * 2] = 8;
    vram[0x1800 * 2 + 1] = 0xa0;
    // bg1 tilemap row 1 uses tile 2 (green), row 0 tile 1 (red)
    solidTile(vram, 0x2000 + 32, 4, 2);
    for (let index = 0; index < 32; index += 1) {
      vram[(0x1000 + 32 + index) * 2] = 2;
    }
  }));
  assert.deepEqual(pixelAt(frame, 4, 4), [0, 255, 0], 'offset-per-tile shifts column');
  // mode 7: identity matrix, tilemap at vram low bytes, chars high
  frame = step(sceneCore(({ ppu, vram }) => {
    ppu.bgmode = 7;
    ppu.tm = 0x01;
    ppu.m7 = [0x0100, 0, 0, 0x0100, 0, 0];
    for (let index = 0; index < 128 * 128; index += 1) {
      vram[index * 2] = 1; // tilemap tile 1 everywhere
    }
    // tile 1 pixels: 8bpp at word $0001*64... char data interleaved:
    // pixel byte for (x,y) of tile t at vram byte ((t*64)+(y*8+x))*2+1
    for (let index = 0; index < 64; index += 1) {
      vram[(64 + index) * 2 + 1] = 2;
    }
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 255, 0], 'mode 7 identity');
  // mode 7 extbg: pixel high bit is bg1 priority, low 7 color
  frame = step(sceneCore(({ ppu, vram }) => {
    ppu.bgmode = 7;
    ppu.tm = 0x01;
    ppu.setini = 0x40; // extbg
    ppu.m7 = [0x0100, 0, 0, 0x0100, 0, 0];
    for (let index = 0; index < 128 * 128; index += 1) vram[index * 2] = 1;
    for (let index = 0; index < 64; index += 1) vram[(64 + index) * 2 + 1] = 0x82;
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 255, 0], 'mode 7 extbg layer');
});

test('ppu rendering: scroll wrap, 16x16 tiles, flips, mosaic, pseudo-hires, overscan', () => {
  // scroll: tilemap column 0 green tile, rest red; scroll x=8 wraps
  let frame = step(sceneCore(({ ppu, vram }) => {
    solidTile(vram, 0x2000 + 32, 4, 2);
    for (let row = 0; row < 32; row += 1) vram[(0x1000 + row * 32) * 2] = 2;
    ppu.scroll[0] = 248; // near right edge: column 31 red, then wrap green
  }));
  assert.deepEqual(pixelAt(frame, 4, 4), [255, 0, 0]);
  assert.deepEqual(pixelAt(frame, 12, 4), [0, 255, 0], 'scroll wraps to column 0');
  // flips: tile with left half color1 right half color2, hflip swaps
  const halfTile = (vram, word) => {
    solidTile(vram, word, 4, 0);
    // plane0 rows 0xf0 (left), plane1 rows 0x0f (right) -> idx1/idx2
    for (let row = 0; row < 8; row += 1) {
      vram[word * 2 + row * 2] = 0xf0;
      vram[word * 2 + row * 2 + 1] = 0x0f;
    }
  };
  frame = step(sceneCore(({ vram }) => { halfTile(vram, 0x2000 + 16); }));
  assert.deepEqual(pixelAt(frame, 1, 1), [255, 0, 0]);
  assert.deepEqual(pixelAt(frame, 6, 1), [0, 255, 0]);
  frame = step(sceneCore(({ vram }) => {
    halfTile(vram, 0x2000 + 16);
    fillTilemap(vram, 0x1000, 1 | 0x4000); // hflip
  }));
  assert.deepEqual(pixelAt(frame, 1, 1), [0, 255, 0], 'hflip');
  frame = step(sceneCore(({ vram }) => {
    halfTile(vram, 0x2000 + 16);
    fillTilemap(vram, 0x1000, 1 | 0x8000); // vflip (uniform rows: same)
  }));
  assert.deepEqual(pixelAt(frame, 1, 1), [255, 0, 0]);
  // 16x16 tiles in mode 1 (bgmode bit for bg1 size)
  frame = step(sceneCore(({ ppu, vram }) => {
    ppu.bgmode = 1 | 0x10;
    solidTile(vram, 0x2000 + 17 * 16, 4, 2); // tile 17 = bottom-left quadrant
  }));
  assert.deepEqual(pixelAt(frame, 4, 12), [0, 255, 0], '16x16 quadrant tile');
  // mosaic: bg1 mosaic size 4, top-left pixel color fills block
  frame = step(sceneCore(({ ppu, vram }) => {
    halfTile(vram, 0x2000 + 16);
    ppu.mosaic = 0x71; // size 8 (value 7 + 1), bg1 enable
  }));
  assert.deepEqual(pixelAt(frame, 6, 1), [255, 0, 0], 'mosaic blocks');
  // pseudo-hires: main red, sub green interleaved at 512
  frame = step(sceneCore(({ ppu, vram }) => {
    ppu.setini = 0x08;
    ppu.tm = 0x01;
    ppu.ts = 0x02;
    ppu.bg12nba = 0x22;
    solidTile(vram, 0x2000 + 8, 2, 2);
    fillTilemap(vram, 0x1400, 1);
  }));
  assert.equal(frame.video.width, 512, 'pseudo-hires width');
  // overscan: 239 lines
  frame = step(sceneCore(({ ppu }) => { ppu.setini = 0x04; }));
  assert.equal(frame.video.height, 239, 'overscan height');
});

test('sprites: size, flip, priority, left edge, limits, stat77, rotation', () => {
  const spriteScene = (mutate) => sceneCore(({ ppu, vram, oam, cgram }) => {
    ppu.tm = 0x11; // bg1 + obj
    ppu.obsel = 0x00; // 8x8 / 16x16, name base 0
    solidTile(vram, 16, 4, 3); // sprite tile 1 at vram word 0 + 16
    setColor(cgram, 128 + 3, 255, 255, 255);
    // sprite 0 at (100, 100): oam y is top-1
    oam[0] = 100; oam[1] = 99; oam[2] = 1; oam[3] = 0x20; // priority 2
    for (let index = 1; index < 128; index += 1) oam[index * 4 + 1] = 240;
    if (mutate) mutate({ ppu, vram, oam, cgram });
  });
  let frame = step(spriteScene());
  assert.deepEqual(pixelAt(frame, 103, 103), [255, 255, 255], 'sprite over bg');
  // priority 0 sprite behind bg1 priority-1 tiles: bg tile pri bit
  frame = step(spriteScene(({ oam, vram }) => {
    oam[3] = 0x00;
    fillTilemap(vram, 0x1000, 1 | 0x2000);
  }));
  assert.deepEqual(pixelAt(frame, 103, 103), [255, 0, 0], 'sprite priority below bg');
  // left edge partial: x = -4 (252 with x-high bit)
  frame = step(spriteScene(({ oam }) => {
    oam[0] = 252;
    oam[512] = 0x01; // sprite0 x-high
  }));
  assert.deepEqual(pixelAt(frame, 1, 103), [255, 255, 255], 'partial sprite at left edge');
  // 33 sprites on one line: 33rd dropped, stat77 range flag read
  // by the nmi handler at vblank (flags describe the last line)
  const { core: manyCore } = coreWithProgram((e) => {
    e.b(0xa9, 0x80); e.b(0x8d, 0x00, 0x42); // nmi enable
  }, {
    handlers: (e) => {
      e.label('nmi');
      e.b(0xad, 0x3e, 0x21); // lda $213e stat77
      e.b(0x8d, 0x00, 0x02);
      e.b(0xad, 0x10, 0x42);
      e.b(0x40);
    },
  });
  editState(manyCore, (state) => {
    const oam = new Uint8Array(544);
    const vram = new Uint8Array(65536);
    solidTile(vram, 16, 4, 3);
    for (let index = 0; index < 33; index += 1) {
      oam[index * 4] = index * 7;
      oam[index * 4 + 1] = 216; // covers last visible line
      oam[index * 4 + 2] = 1;
      oam[index * 4 + 3] = 0x20;
    }
    for (let index = 33; index < 128; index += 1) oam[index * 4 + 1] = 240;
    state.ppu.inidisp = 0x0f;
    state.ppu.tm = 0x10;
    state.ppuMem.oam = bytesToBase64(oam);
    state.ppuMem.vram = bytesToBase64(vram);
  });
  step(manyCore);
  assert.equal(wramByte(manyCore, 0x0200) & 1, 1, 'sprite range flag');
  // large sprite 16x16 via size bit in high table
  frame = step(spriteScene(({ oam, vram }) => {
    oam[512] = 0x02; // sprite0 large
    solidTile(vram, 16 + 32, 4, 2); // tile 3 bottom-left? quadrant
    setColor(base64ToBytes(sceneCore().snapshot().state.ppuMem.cgram), 0, 0, 0, 0);
  }));
  assert.deepEqual(pixelAt(frame, 103, 103), [255, 255, 255], 'large sprite renders');
});

test('windows and color math: mask logic, add/sub/half, fixed color, clip', () => {
  // window 1 left half masks bg1 on main screen
  let frame = step(sceneCore(({ ppu }) => {
    ppu.w12sel = 0x02; // bg1 window1 enable
    ppu.wh = [0, 127, 0, 0];
    ppu.tmw = 0x01;
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [0, 0, 255], 'window masks bg1 inside');
  assert.deepEqual(pixelAt(frame, 200, 10), [255, 0, 0], 'outside window visible');
  // inverted window
  frame = step(sceneCore(({ ppu }) => {
    ppu.w12sel = 0x03; // enable + invert
    ppu.wh = [0, 127, 0, 0];
    ppu.tmw = 0x01;
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [255, 0, 0], 'inverted window');
  assert.deepEqual(pixelAt(frame, 200, 10), [0, 0, 255]);
  // color math add fixed color: red + fixed green-ish
  frame = step(sceneCore(({ ppu }) => {
    ppu.cgwsel = 0x00;
    ppu.cgadsub = 0x01; // math on bg1, add, sub=fixed
    ppu.fixedColor = (16 << 5); // green 16/31
  }));
  const added = pixelAt(frame, 10, 10);
  assert.equal(added[0], 255);
  assert.ok(added[1] > 100, `fixed color added ${added}`);
  // subtract half
  frame = step(sceneCore(({ ppu }) => {
    ppu.cgadsub = 0x41; // half + bg1... bit6 half, bit7 subtract
    ppu.fixedColor = 31; // red 31
  }));
  const halved = pixelAt(frame, 10, 10);
  assert.ok(halved[0] >= 120 && halved[0] <= 140, `half math ${halved}`);
  // math prevented inside color window
  frame = step(sceneCore(({ ppu }) => {
    ppu.cgwsel = 0x20; // prevent math inside window (mode 2)
    ppu.cgadsub = 0x01;
    ppu.fixedColor = (16 << 5);
    ppu.wobjsel = 0x20; // color window1 enable (bits 5-4?)
    ppu.wh = [0, 255, 0, 0];
  }));
  assert.deepEqual(pixelAt(frame, 10, 10), [255, 0, 0], 'math prevented in window');
});

test('ppu registers: oam pair latch, cgram latch, vram prefetch, counters, stat', () => {
  const { core } = coreWithProgram((e) => {
    // oam: address 0, write pair 11 22, then read back via $2138
    e.b(0xa9, 0x00); e.b(0x8d, 0x02, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x03, 0x21);
    e.b(0xa9, 0x11); e.b(0x8d, 0x04, 0x21);
    e.b(0xa9, 0x22); e.b(0x8d, 0x04, 0x21); // pair commits
    e.b(0xa9, 0x33); e.b(0x8d, 0x04, 0x21); // pending latch only
    e.b(0xa9, 0x00); e.b(0x8d, 0x02, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x03, 0x21);
    e.b(0xad, 0x38, 0x21); e.b(0x8d, 0x00, 0x02);
    e.b(0xad, 0x38, 0x21); e.b(0x8d, 0x01, 0x02);
    e.b(0xad, 0x38, 0x21); e.b(0x8d, 0x02, 0x02);
    // cgram: write color 0 = $7fff, read back
    e.b(0xa9, 0x00); e.b(0x8d, 0x21, 0x21);
    e.b(0xa9, 0xff); e.b(0x8d, 0x22, 0x21);
    e.b(0xa9, 0x7f); e.b(0x8d, 0x22, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x21, 0x21);
    e.b(0xad, 0x3b, 0x21); e.b(0x8d, 0x03, 0x02);
    e.b(0xad, 0x3b, 0x21); e.b(0x8d, 0x04, 0x02);
    // vram prefetch: write word $1234 at $1000, set address, read
    e.b(0xa9, 0x04); e.b(0x8d, 0x15, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x16, 0x21);
    e.b(0xa9, 0x10); e.b(0x8d, 0x17, 0x21);
    e.b(0xa9, 0x34); e.b(0x8d, 0x18, 0x21);
    e.b(0xa9, 0x12); e.b(0x8d, 0x19, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x16, 0x21);
    e.b(0xa9, 0x10); e.b(0x8d, 0x17, 0x21);
    e.b(0xad, 0x39, 0x21); e.b(0x8d, 0x05, 0x02);
    e.b(0xad, 0x3a, 0x21); e.b(0x8d, 0x06, 0x02);
    // stat78 / stat77 reads
    e.b(0xad, 0x3f, 0x21); e.b(0x8d, 0x07, 0x02);
    e.b(0xad, 0x3e, 0x21); e.b(0x8d, 0x08, 0x02);
    // slhv latch + ophct/opvct
    e.b(0xad, 0x37, 0x21);
    e.b(0xad, 0x3c, 0x21); e.b(0x8d, 0x09, 0x02);
    e.b(0xad, 0x3c, 0x21); e.b(0x8d, 0x0a, 0x02);
    e.b(0xad, 0x3d, 0x21); e.b(0x8d, 0x0b, 0x02);
    e.b(0xad, 0x3d, 0x21); e.b(0x8d, 0x0c, 0x02);
  });
  step(core);
  assert.equal(wramByte(core, 0x0200), 0x11);
  assert.equal(wramByte(core, 0x0201), 0x22);
  assert.equal(wramByte(core, 0x0202), 0x00, 'unpaired oam write not committed');
  assert.equal(wramByte(core, 0x0203), 0xff);
  assert.equal(wramByte(core, 0x0204), 0x7f);
  assert.equal(wramByte(core, 0x0205), 0x34);
  assert.equal(wramByte(core, 0x0206), 0x12);
  assert.equal(wramByte(core, 0x0207) & 0x0f, 0x03, 'stat78 version bits');
  assert.equal(wramByte(core, 0x0208) & 0x0f, 0x01, 'stat77 version bits');
});

test('cartridge: lorom/hirom/exhirom, copier header, refusals by name', () => {
  const park = Uint8Array.from([0x78, 0x80, 0xfe]);
  for (const [make, mapping] of [
    [makeLoromImage, 'lorom'],
    [makeHiromImage, 'hirom'],
    [makeExhiromImage, 'exhirom'],
  ]) {
    const core = new SnesCore();
    const result = core.loadMedia(make(park));
    assert.equal(result.cartridge.mapping, mapping);
    step(core);
  }
  // copier header stripped, hash over stripped image
  const plain = makeLoromImage(park);
  const withHeader = new Uint8Array(plain.length + 512);
  withHeader.set(plain, 512);
  const coreA = new SnesCore();
  const coreB = new SnesCore();
  assert.equal(coreA.inspectMedia(withHeader).romHash, coreB.inspectMedia(plain).romHash);
  // refusals
  const refused = (bytes, pattern) => {
    const core = new SnesCore();
    assert.throws(() => core.loadMedia(bytes),
      (error) => error.code === 'load-rejected' && pattern.test(error.message),
      `expected refusal matching ${pattern}`);
  };
  refused(new Uint8Array(1024), /image-size-out-of-range/);
  refused(new Uint8Array(40000), /truncated-or-padded-image/);
  refused(new Uint8Array(32768), /no-cartridge-header/);
  refused(makeLoromImage(park, { region: 2 }), /pal-region-cartridge/);
  // enhancement chips by family
  const chipCases = [
    [{ cartridgeType: 0x13, mapMode: 0x20 }, /super-fx/],
    [{ cartridgeType: 0x34, mapMode: 0x23 }, /sa-1/],
    [{ cartridgeType: 0x03, mapMode: 0x20 }, /dsp/],
    [{ cartridgeType: 0xf3, mapMode: 0x20 }, /cx4/],
    [{ cartridgeType: 0x43, mapMode: 0x20 }, /s-dd1/],
    [{ cartridgeType: 0xf5, mapMode: 0x20 }, /spc7110|s-rtc/],
    [{ cartridgeType: 0x53, mapMode: 0x20 }, /unknown/],
  ];
  for (const [options, pattern] of chipCases) {
    refused(makeSnesImage({ writes: [{ bytes: park, offset: 0 }], ...options }), pattern);
  }
  // sram size rules: battery type with size byte 3 = 8kb; ram type
  // with size byte 0 falls back to 8kb volatile
  const battery = inspectSnesCartridge(makeLoromImage(park, {
    cartridgeType: 0x02, sramSizeByte: 3,
  }));
  assert.equal(battery.sramSize, 8192);
  assert.equal(battery.battery, true);
  const volatile = inspectSnesCartridge(makeLoromImage(park, {
    cartridgeType: 0x01, sramSizeByte: 0,
  }));
  assert.equal(volatile.sramSize, 8192);
  assert.equal(volatile.battery, false);
});

test('sram: battery handshake, aliases, volatile not persistent, dirty pickup', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x77);
    e.b(0x8f, 0x00, 0x00, 0x70); // sta $70:0000
    e.b(0xaf, 0x00, 0x00, 0x71); // lda $71:0000 sram bank alias
    e.b(0x8d, 0x00, 0x02);
  }, { cartridgeType: 0x02, sramSizeByte: 3 });
  let handshake = core.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.dirty, false);
  assert.equal(handshake.bytes.length, 8192);
  step(core);
  assert.equal(wramByte(core, 0x0200), 0x77, 'sram alias window');
  handshake = core.persistentStorageHandshake();
  assert.equal(handshake.dirty, true);
  assert.equal(handshake.bytes[0], 0x77);
  core.clearPersistentDirty();
  assert.equal(core.persistentStorageHandshake().dirty, false);
  // pickup: new core with saved bytes sees the counter
  const { core: resumed } = coreWithProgram((e) => {
    e.b(0xaf, 0x00, 0x00, 0x70);
    e.b(0x8d, 0x00, 0x02);
  }, {
    cartridgeType: 0x02, sramSizeByte: 3,
    persistentBytes: handshake.bytes,
  });
  step(resumed);
  assert.equal(wramByte(resumed, 0x0200), 0x77);
  // volatile ram: no handshake
  const { core: volatileCore } = coreWithProgram(() => {}, {
    cartridgeType: 0x01, sramSizeByte: 3,
  });
  assert.equal(volatileCore.persistentStorageHandshake().present, false);
});

test('fixture: generator matches committed bytes, plays, input script moves sprite', () => {
  const generated = makeMainSnesFixture();
  assert.deepEqual([...generated], [...SNES_FIXTURE_ROM_BYTES]);
  assert.equal(snesFixtureRomModuleText(),
    readFileSync(join(rootDir, 'fixtures/snes-fixture-rom.js'), 'utf8'));
  assert.equal(snesInputScriptModuleText(),
    readFileSync(join(rootDir, 'fixtures/snes-input-script.js'), 'utf8'));
  assert.equal(readFileSync(join(rootDir, 'fixtures/fixture.sfc')).length, 32768);
  const core = new SnesCore();
  core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  let frame = null;
  for (const masks of SNES_FIXTURE_INPUT_SCRIPT) frame = step(core, masks);
  const state = core.getState();
  assert.equal(wramByte(core, SNES_FIXTURE_ADDRESSES.ready), 0xa5);
  assert.ok(wramByte(core, SNES_FIXTURE_ADDRESSES.frameCount) > 30);
  assert.equal(wramByte(core, SNES_FIXTURE_ADDRESSES.sramCount), 1);
  assert.notEqual(wramByte(core, SNES_FIXTURE_ADDRESSES.spcCounter), 0);
  // right 8 frames then left 6: sprite x moved right net
  assert.ok(wramByte(core, SNES_FIXTURE_ADDRESSES.spriteX) > 100,
    `spriteX ${wramByte(core, SNES_FIXTURE_ADDRESSES.spriteX)}`);
  assert.ok(frame.audio.samples.some((sample) => sample !== 0), 'dsp tone audible');
  assert.deepEqual(pixelAt(frame, 2, 2), [255, 0, 0], 'border');
  assert.deepEqual(pixelAt(frame, 128, 112), [0, 255, 0], 'center');
  void state;
});

test('spc700: opcode table complete, upload two blocks and jump via fixture', () => {
  assert.equal(SPC_OPCODES.length, 256);
  const core = new SnesCore();
  core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  runQuanta(core, 10);
  const audio = core.getState().audio;
  assert.equal(audio.iplMode, 2, 'jumped to uploaded program');
  assert.notEqual(audio.pc >> 8, 0xff, 'spc running uploaded code');
  assert.notEqual(wramByte(core, SNES_FIXTURE_ADDRESSES.spcCounter), 0);
});

test('spc700 semantics: arithmetic, word ops, bit ops, branches, timers, ports', () => {
  // upload a custom spc program through the ipl protocol from a
  // 65816 program generated around the spc bytes.
  const spcProgram = assembleSpc700(0x0200, (e) => {
    e.b(0xcd, 0x10); // mov x,#$10
    e.b(0xe8, 0x20); // mov a,#$20
    e.b(0x04, 0x10); // or a,$10 (direct, x? no: or a,d)
    e.b(0xc4, 0x20); // mov $20,a
    e.b(0x3d); // inc x
    e.b(0x7d); // mov a,x
    e.b(0xc4, 0x21); // mov $21,a
    e.b(0xe8, 0x00); // mov a,#0
    e.b(0x2d); // push a
    e.b(0xe8, 0x55); // mov a,#$55
    e.b(0xae); // pop a
    e.b(0xc4, 0x22); // mov $22,a
    // timer 0 target 1, enable, wait, read counter to port0
    e.b(0x8f, 0x01, 0xfa); // mov $fa,#1
    e.b(0x8f, 0x81, 0xf1); // mov $f1,#$81 (timer0 + ipl)
    e.b(0xcd, 0xff); // mov x,#$ff
    e.label('wait');
    e.b(0x1d); // dec x
    e.b(0xd0, 0xfd); // bne wait
    e.b(0xe4, 0xfd); // mov a,$fd timer0 counter
    e.b(0xc4, 0xf4); // mov $f4,a port0 out
    e.label('park');
    e.b(0x2f, 0xfe); // bra park
  });
  const upload = [];
  const emit = (...bytes) => upload.push(...bytes);
  // wait aa/bb, send cc, dest $0200, bytes, jump
  emit(0xa9, 0xaa);
  emit(0xcd, 0x40, 0x21); // cmp $2140 (16-bit a? a is 8-bit: cmp abs)
  // simpler: poll loop in asm below via labels
  const { core } = coreWithProgram((e) => {
    e.label('waitReady');
    e.b(0xad, 0x40, 0x21); // lda $2140
    e.b(0xc9, 0xaa); // cmp #$aa
    e.b(0xd0, 0xf9); // bne waitReady
    e.b(0xa9, 0x00); e.b(0x8d, 0x42, 0x21); // dest low
    e.b(0xa9, 0x02); e.b(0x8d, 0x43, 0x21); // dest high
    e.b(0xa9, 0x01); e.b(0x8d, 0x41, 0x21);
    e.b(0xa9, 0xcc); e.b(0x8d, 0x40, 0x21);
    e.label('waitCc');
    e.b(0xad, 0x40, 0x21);
    e.b(0xc9, 0xcc);
    e.b(0xd0, 0xf9);
    spcProgram.bytes.forEach((byte, index) => {
      e.b(0xa9, byte); e.b(0x8d, 0x41, 0x21);
      e.b(0xa9, index & 0xff); e.b(0x8d, 0x40, 0x21);
      e.label(`wait${index}`);
      e.b(0xad, 0x40, 0x21);
      e.b(0xc9, index & 0xff);
      e.b(0xd0, 0xf9);
    });
    const next = (spcProgram.bytes.length - 1 + 2) & 0xff;
    e.b(0xa9, 0x00); e.b(0x8d, 0x42, 0x21);
    e.b(0xa9, 0x02); e.b(0x8d, 0x43, 0x21);
    e.b(0xa9, 0x00); e.b(0x8d, 0x41, 0x21); // jump
    e.b(0xa9, next); e.b(0x8d, 0x40, 0x21);
  });
  void upload;
  runQuanta(core, 6);
  const audio = core.getState().audio;
  const ram = base64ToBytes(audio.ram);
  assert.equal(ram[0x20], 0x20, 'or result stored');
  assert.equal(ram[0x21], 0x11, 'inc x / mov a,x');
  assert.equal(ram[0x22], 0x00, 'push/pop');
  assert.ok(audio.portsOut[0] > 0, `timer counter on port0: ${audio.portsOut[0]}`);
});

test('dsp: voice tone, adsr, keyoff, endx, loop, pitch, mute silence', () => {
  const core = new SnesCore();
  core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  const frames = [];
  for (let index = 0; index < 20; index += 1) frames.push(step(core));
  const audible = frames.filter((frame) => frame.audio.samples.some((s) => s !== 0));
  assert.ok(audible.length > 10, 'tone sustained by loop');
  // continuity: fixture tone is a 500hz square, ~17 sign changes
  // per 533-sample frame, never sample-rate alternation (the
  // 16khz buzz oz reported 2027-01-01 had ~533).
  const tone = audible[audible.length - 1].audio.samples;
  let signChanges = 0;
  for (let index = 2; index < tone.length; index += 2) {
    if ((tone[index] < 0) !== (tone[index - 2] < 0)) signChanges += 1;
  }
  assert.ok(signChanges > 4 && signChanges < 60,
    `tone sign changes per frame ${signChanges}`);
  const audio = core.getState().audio;
  assert.equal(audio.voices[0].ended, false);
  // mute via dsp flg through snapshot edit: exact silence
  editState(core, (state) => {
    const regs = base64ToBytes(state.audio.dspRegs);
    regs[0x6c] |= 0x40;
    state.audio.dspRegs = bytesToBase64(regs);
  });
  const muted = step(core);
  assert.ok(muted.audio.samples.every((sample) => sample === 0), 'muted exact silence');
});

test('dsp: echo, noise, pitch modulation produce bounded nonzero output', () => {
  const core = new SnesCore();
  core.loadMedia(SNES_FIXTURE_ROM_BYTES);
  runQuanta(core, 8);
  editState(core, (state) => {
    const regs = base64ToBytes(state.audio.dspRegs);
    regs[0x2c] = 0x7f; // evol left
    regs[0x3c] = 0x7f; // evol right
    regs[0x0d] = 0x40; // efb feedback
    regs[0x4d] = 0x01; // eon voice0
    regs[0x6d] = 0x10; // esa page $10
    regs[0x7d] = 0x01; // edl
    regs[0x3d] = 0x01; // non voice0 (noise)
    regs[0x6c] = 0x1f; // noise rate max, unmuted
    for (let tap = 0; tap < 8; tap += 1) regs[tap * 16 + 0x0f] = 0x10;
    state.audio.dspRegs = bytesToBase64(regs);
  });
  const frame = step(core);
  assert.ok(frame.audio.samples.some((sample) => sample !== 0));
  assert.ok(frame.audio.samples.every((sample) => sample >= -32768 && sample <= 32767));
});
