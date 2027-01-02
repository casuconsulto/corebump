// nes (ntsc) core tests: hand-authored programs assembled from the
// reader behavioral spec's opcode table, run through the public core
// api, asserted on registers, memory, emitted frames, and audio. no
// copyrighted roms; every image is built by the fixture tool's image
// builder or is a committed hand-authored fixture.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { base64ToBytes, bytesToBase64 } from '../src/hash.js';
import { nesMasksToFrameValues, translateBasePadToNesValues } from '../src/input.js';
import {
  NES_OPCODES,
  NesCore,
  inspectNesCartridge,
  nesDeclaration,
} from '../src/nes-core.js';
import {
  NES_FIXTURE_ADDRESSES,
  NES_FIXTURE_ROM_BYTES,
  NES_MAPPER_FIXTURE_BYTES,
} from '../fixtures/nes-fixture-rom.js';
import { NES_FIXTURE_INPUT_SCRIPT } from '../fixtures/nes-input-script.js';
import {
  assemble6502,
  makeMainNesFixture,
  makeMapperFixture,
  makeNesImage,
  nesFixtureRomModuleText,
  nesInputScriptModuleText,
} from '../tools/make-nes-fixture.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

// assemble a program at $8000 on a mapper-0 32 kb image (chr rom
// unless chrUnits 0) and load it. labels nmi/irq become vectors.
function coreWithProgram(build, options = {}) {
  const program = assemble6502(options.origin ?? 0x8000, build);
  const image = makeNesImage({
    mapper: options.mapper ?? 0,
    prgUnits: options.prgUnits ?? 2,
    chrUnits: options.chrUnits ?? 1,
    battery: options.battery ?? false,
    vertical: options.vertical ?? false,
    fourScreen: options.fourScreen ?? false,
    byte8: options.byte8 ?? 0,
    prgWrites: [
      { offset: (options.origin ?? 0x8000) - 0x8000, bytes: program.bytes },
      ...(options.prgWrites ?? []),
    ],
    chrWrites: options.chrWrites ?? [],
    vectors: {
      nmi: program.labels.nmi ?? 0x8000,
      reset: options.origin ?? 0x8000,
      irq: program.labels.irq ?? 0x8000,
    },
  });
  const core = new NesCore();
  core.loadMedia(image, { persistentBytes: options.persistentBytes });
  return { core, program, image };
}

function step(core, masks = [0, 0]) {
  core.setInputs('controllers', nesMasksToFrameValues(masks));
  return core.runQuantum();
}

function runQuanta(core, count, masks = [0, 0]) {
  let frame = null;
  for (let index = 0; index < count; index += 1) frame = step(core, masks);
  return frame;
}

function ramByte(core, address) {
  return base64ToBytes(core.getState().ram)[address & 0x07ff];
}

function prgRamByte(core, address) {
  return base64ToBytes(core.getState().prgRam)[address - 0x6000];
}

// snapshot-edit helper: mutate the encoded state, restore it. this is
// the public snapshot api, used to place the machine in states a
// program would take frames to reach (vblank set, rendering on).
function editState(core, mutate) {
  const snapshot = JSON.parse(JSON.stringify(core.snapshot()));
  mutate(snapshot.state);
  core.restore(snapshot);
}

test('declaration: identity, media, two ports, capabilities, quantum, outputs', () => {
  const declaration = nesDeclaration();
  assert.equal(declaration.identity.id, 'corebump.nes');
  assert.equal(declaration.system, 'NES (NTSC)');
  assert.equal(declaration.mediaFormats[0].extensions[0], '.nes');
  assert.deepEqual(declaration.mediaFormats[0].supportedMappers, [0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113]);
  assert.equal(declaration.mediaFormats[0].mapperCapabilities.length, 15);
  assert.equal(declaration.inputPorts.length, 2);
  for (const port of declaration.inputPorts) {
    assert.deepEqual(port.fields, [
      'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
      'button.a', 'button.b', 'start', 'select',
    ]);
  }
  assert.equal(declaration.inputFrame.fields.length, 16);
  const provided = declaration.capabilities.provided.map((capability) => capability.id);
  for (const id of [
    'core.declare', 'core.load-media', 'core.set-inputs', 'core.run-quantum',
    'core.emit-video-audio', 'core.persistent-storage-handshake',
    'core.snapshot-restore', 'core.determinism',
    'mapper-0-nrom', 'mapper-1-mmc1', 'mapper-2-uxrom',
    'mapper-3-cnrom', 'mapper-4-mmc3', 'mapper-7-aorom',
  ]) {
    assert.ok(provided.includes(id), `capability ${id}`);
  }
  assert.equal(declaration.quantum.dots, 89342);
  assert.equal(declaration.video.width, 256);
  assert.equal(declaration.video.height, 240);
  assert.equal(declaration.audio.sampleRate, 48000);
  assert.equal(declaration.audio.channels, 1);
  assert.equal(declaration.persistentStorage.present, true);
  assert.equal(declaration.determinism.guaranteed, true);
  assert.equal(declaration.accuracy.derivedTier, 'self-reported');
  assert.equal(declaration.accuracy.areas.length, 30);
});

test('boot state matches the declared power-on values; first quantum shape', () => {
  const { core } = coreWithProgram((e) => { e.park(); });
  const state = core.getState();
  assert.deepEqual(
    [state.cpu.a, state.cpu.x, state.cpu.y, state.cpu.sp, state.cpu.p, state.cpu.pc],
    [0, 0, 0, 0xfd, 0x24, 0x8000],
  );
  assert.equal(state.scanline, 0);
  assert.equal(state.dot, 0);
  assert.equal(state.frameParity, 0);
  assert.equal(state.quantumIndex, 0);
  assert.ok(base64ToBytes(state.ram).every((byte) => byte === 0));
  assert.equal(state.apu.frame.inhibit, true);
  assert.equal(state.apu.noise.lfsr, 1);
  const frame = step(core);
  assert.equal(frame.quantumIndex, 0);
  assert.equal(frame.video.width, 256);
  assert.equal(frame.video.height, 240);
  assert.equal(frame.video.pixels.length, 256 * 240);
  assert.equal(frame.audio.sampleRate, 48000);
  assert.equal(frame.audio.channels, 1);
  assert.ok(frame.audio.samples instanceof Int16Array);
  assert.ok(frame.audio.samples.length >= 790 && frame.audio.samples.length <= 810);
  assert.equal(frame.fault, null);
  // silence is the declared dc value: triangle step 15 + dmc 0.
  assert.ok(frame.audio.samples.every((sample) => sample === frame.audio.samples[0]));
  assert.ok(frame.audio.samples[0] > 0);
  assert.equal(core.getState().frameParity, 1);
});

test('every official opcode executes at least once without faulting', () => {
  const official = NES_OPCODES.filter((entry) => entry !== null);
  assert.equal(official.length, 151);
  const operandForMode = {
    imp: [], acc: [], imm: [0x00], zp: [0x10], zpx: [0x10], zpy: [0x10],
    abs: [0x00, 0x02], abx: [0x00, 0x02], aby: [0x00, 0x02],
    izx: [0x10], izy: [0x10], rel: [0x00], ind: [0x00, 0x02],
  };
  NES_OPCODES.forEach((entry, opcode) => {
    if (entry === null) return;
    const { core } = coreWithProgram((e) => {
      // zp pointer at $10 -> $0200 for izx/izy; stack setup for
      // rts/rti; subroutine target for jsr at $8100.
      e.b(0xa9, 0x00, 0x85, 0x10, 0xa9, 0x02, 0x85, 0x11);
      e.b(0xa9, 0x00, 0x8d, 0x00, 0x02, 0xa9, 0x81, 0x8d, 0x01, 0x02);
      if (entry.mnemonic === 'RTS' || entry.mnemonic === 'RTI') {
        // push park address $8100 (rts adds 1, so push $80ff), plus
        // a status byte for rti.
        if (entry.mnemonic === 'RTI') e.b(0xa9, 0x24, 0x48);
        e.b(0xa9, entry.mnemonic === 'RTS' ? 0x80 : 0x81, 0x48);
        e.b(0xa9, entry.mnemonic === 'RTS' ? 0xff : 0x00, 0x48);
      }
      e.label('target');
      if (entry.mnemonic === 'JSR') e.b(opcode, 0x10, 0x81);
      else if (entry.mnemonic === 'JMP' && entry.mode === 'abs') e.b(opcode, 0x00, 0x81);
      else if (entry.mnemonic === 'BRK') e.b(opcode, 0x00);
      else e.b(opcode, ...operandForMode[entry.mode]);
      e.jmp(0x8100);
      // pad to $8100 with nops via a second write below instead:
      e.label('end');
    }, {
      prgWrites: [
        // $8100: rts (for jsr), then park. brk/irq vector points at
        // $8000 by default in this helper, which would loop; the irq
        // label is absent so use a prg write + vector override via a
        // label in the program instead.
        { offset: 0x0100, bytes: [0x4c, 0x03, 0x81, 0x4c, 0x03, 0x81] },
        { offset: 0x0110, bytes: [0x60] },
      ],
    });
    const frame = step(core);
    assert.equal(frame.fault, null, `opcode 0x${opcode.toString(16)} ${entry.mnemonic} ${entry.mode}`);
  });
});

test('cpu flag corners: adc/sbc overflow, bit, cmp, binary adc after sed', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0x18); // clc
    e.b(0xa9, 0x50, 0x69, 0x50); // lda #$50, adc #$50 -> $a0, v=1, n=1, c=0
    e.b(0x08, 0x68); // php, pla
    e.b(0x8d, 0x00, 0x02); // sta $0200 (pushed p)
    e.b(0x38); // sec
    e.b(0xa9, 0x50, 0xe9, 0xb0); // lda #$50, sbc #$b0 -> $a0, v=1, c=0
    e.b(0x08, 0x68, 0x8d, 0x01, 0x02);
    e.b(0xa9, 0xff, 0x85, 0x10); // lda #$ff, sta $10
    e.b(0xa9, 0x00, 0x24, 0x10); // lda #$00, bit $10 -> z=1, n=1, v=1
    e.b(0x08, 0x68, 0x8d, 0x02, 0x02);
    e.b(0xa9, 0x10, 0xc9, 0x20); // cmp #$20 -> c=0, n=1
    e.b(0x08, 0x68, 0x8d, 0x03, 0x02);
    e.b(0xf8); // sed
    e.b(0x18, 0xa9, 0x09, 0x69, 0x01); // clc, lda #$09, adc #$01 -> $0a binary
    e.b(0x8d, 0x04, 0x02);
    e.b(0xd8); // cld
    e.park();
  });
  step(core);
  const p1 = ramByte(core, 0x0200);
  assert.equal(p1 & 0xc3, 0xc0); // n+v set, z+c clear
  assert.equal(p1 & 0x30, 0x30); // pushed bits 5 and 4 set
  const p2 = ramByte(core, 0x0201);
  assert.equal(p2 & 0xc3, 0xc0);
  const p3 = ramByte(core, 0x0202);
  assert.equal(p3 & 0xc2, 0xc2); // n+v+z
  const p4 = ramByte(core, 0x0203);
  assert.equal(p4 & 0x83, 0x80); // n set, z+c clear
  assert.equal(ramByte(core, 0x0204), 0x0a);
});

test('addressing wraps and the jmp indirect page bug', () => {
  const { core } = coreWithProgram((e) => {
    // zpx wrap: lda $f0,x with x=$20 reads $0010.
    e.b(0xa9, 0x77, 0x85, 0x10);
    e.b(0xa2, 0x20, 0xb5, 0xf0, 0x8d, 0x05, 0x02);
    // izx pointer wrap: pointer at ($ff + 0) reads high byte from $00.
    e.b(0xa9, 0x34, 0x85, 0xff); // $00ff = $34 (low)
    e.b(0xa9, 0x12, 0x85, 0x00); // $0000 = $12 (high)
    e.b(0xa9, 0x99, 0x8d, 0x34, 0x12); // $1234 = $99 (ram mirror)
    e.b(0xa2, 0x00, 0xa1, 0xff, 0x8d, 0x01, 0x02); // lda ($ff,x)
    // izy pointer wrap: pointer at $ff, +y.
    e.b(0xa0, 0x00, 0xb1, 0xff, 0x8d, 0x02, 0x02); // lda ($ff),y
    // jmp ($02ff): low from $02ff, high from $0200 (bug), not $0300.
    e.b(0xa9, 0x00, 0x8d, 0xff, 0x02); // $02ff = $00 low
    e.b(0xa9, 0x81, 0x8d, 0x00, 0x02); // $0200 = $81 high (bug source)
    e.b(0xa9, 0x82, 0x8d, 0x00, 0x03); // $0300 = $82 (would-be high)
    e.b(0x6c, 0xff, 0x02); // jmp ($02ff) -> $8100
    e.label('wrong');
    e.b(0xa9, 0xee, 0x8d, 0x03, 0x02);
    e.park();
  }, {
    prgWrites: [{
      offset: 0x0100, // $8100
      bytes: [0xa9, 0x5a, 0x8d, 0x03, 0x02, 0x4c, 0x05, 0x81],
    }],
  });
  step(core);
  assert.equal(ramByte(core, 0x0205), 0x77); // zpx wrap read $0010
  assert.equal(ramByte(core, 0x0201), 0x99);
  assert.equal(ramByte(core, 0x0202), 0x99);
  assert.equal(ramByte(core, 0x0203), 0x5a);
});

test('stack order, jsr/rts, brk pushed b bit vs irq pushed b bit', () => {
  const brk = coreWithProgram((e) => {
    e.b(0xa2, 0xff, 0x9a); // ldx #$ff, txs
    e.jsr('sub');
    e.b(0x8d, 0x00, 0x02); // sta $0200 (a from subroutine)
    e.b(0x00, 0x00); // brk
    e.park();
    e.label('sub');
    e.b(0xa9, 0x42, 0x60); // lda #$42, rts
    e.label('irq');
    e.b(0xba); // tsx
    e.b(0xbd, 0x01, 0x01); // lda $0101,x (pushed p)
    e.b(0x8d, 0x01, 0x02);
    e.park();
  });
  step(brk.core);
  assert.equal(ramByte(brk.core, 0x0200), 0x42);
  assert.equal(ramByte(brk.core, 0x0201) & 0x30, 0x30); // brk: b set

  const irq = coreWithProgram((e) => {
    e.b(0xa2, 0xff, 0x9a);
    e.b(0xa9, 0x00, 0x8d, 0x17, 0x40); // frame counter 4-step, irq enabled
    e.b(0x58); // cli
    e.label('wait');
    e.jmp('wait');
    e.label('irq');
    e.b(0xba, 0xbd, 0x01, 0x01, 0x8d, 0x01, 0x02);
    e.b(0xa9, 0x40, 0x8d, 0x17, 0x40); // inhibit further frame irq
    e.b(0x40); // rti
  });
  runQuanta(irq.core, 2);
  assert.equal(ramByte(irq.core, 0x0201) & 0x30, 0x20); // irq: b clear, bit5 set
});

test('cycle counts: page-cross and branch penalties change loop throughput', () => {
  function loopCount(instructionBytes) {
    const { core } = coreWithProgram((e) => {
      e.b(0xa2, 0x01); // ldx #$01
      e.label('loop');
      e.b(0xe6, 0x10); // inc $10 (5 cycles)
      e.b(...instructionBytes);
      e.jmp('loop'); // 3 cycles
    });
    step(core);
    return ramByte(core, 0x10);
  }
  // lda $8100,x (no cross, 4) vs lda $80ff,x (cross, 5): the cross
  // loop runs fewer iterations in one quantum. counters wrap mod 256,
  // so compare against the iteration counts the cycle totals imply:
  // roughly 29781/12 = 2481 vs 29781/13 = 2290 iterations.
  const noCross = loopCount([0xbd, 0x00, 0x81]);
  const cross = loopCount([0xbd, 0xff, 0x80]);
  assert.ok(Math.abs(((noCross - cross) & 0xff) - ((2481 - 2290) & 0xff)) <= 2,
    `noCross ${noCross} cross ${cross}`);
  // store indexed never adds: sta $80ff,x is fixed 5 like sta $8100,x.
  const storeCross = loopCount([0x9d, 0xff, 0x80]);
  const storeNoCross = loopCount([0x9d, 0x00, 0x81]);
  assert.equal(storeCross, storeNoCross);
  // branch taken (3) vs not taken (2) in the loop.
  function branchCount(taken) {
    const { core } = coreWithProgram((e) => {
      e.b(taken ? 0x38 : 0x18); // sec/clc: inc does not touch carry
      e.label('loop');
      e.b(0xe6, 0x10);
      e.branch(0xb0, 'next'); // bcs next
      e.label('next');
      e.jmp('loop');
    });
    step(core);
    return ramByte(core, 0x10);
  }
  assert.notEqual(branchCount(true), branchCount(false));
  // opcode table carries the spec cycle data.
  assert.equal(NES_OPCODES[0xbd].cycles, 4);
  assert.equal(NES_OPCODES[0xbd].pageCrossAdd, true);
  assert.equal(NES_OPCODES[0x9d].cycles, 5);
  assert.equal(NES_OPCODES[0x9d].pageCrossAdd, false);
  assert.equal(NES_OPCODES[0xfe].cycles, 7); // inc abx rmw fixed
});

test('unofficial opcode faults by name, picture free-runs, reset recovers', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x01, 0x8d, 0x00, 0x02);
    e.label('bad');
    e.b(0x02); // unofficial
    e.b(0xa9, 0x02, 0x8d, 0x00, 0x02);
    e.park();
  });
  const frame = step(core);
  assert.deepEqual(frame.fault, { code: 'unofficial-opcode', opcode: 0x02, pc: 0x8005 });
  assert.equal(frame.video.pixels.length, 256 * 240);
  const frame2 = step(core);
  assert.equal(frame2.fault.code, 'unofficial-opcode');
  assert.equal(ramByte(core, 0x0200), 0x01); // never executed past the fault
  assert.equal(core.getState().quantumIndex, 2);
  core.reset();
  assert.equal(core.getState().cpu.fault, null);
  assert.equal(core.getState().cpu.pc, 0x8000);
  // re-execution from the reset vector reaches the fault again,
  // proving the reset sequence ran rather than the fault persisting.
  const frame3 = step(core);
  assert.equal(frame3.fault.code, 'unofficial-opcode');
});

test('reset preserves ram/mapper state, clears named registers, charges 7 cycles', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x5a, 0x8d, 0x00, 0x02);
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x20); // nmi enable
    e.b(0xa9, 0x1e, 0x8d, 0x01, 0x20); // rendering on
    e.park();
  }, { battery: true });
  runQuanta(core, 2);
  const before = core.getState();
  core.reset();
  const after = core.getState();
  assert.equal(ramByte(core, 0x0200), 0x5a);
  assert.equal(after.ppu.control, 0);
  assert.equal(after.ppu.mask, 0);
  assert.equal(after.ppu.w, 0);
  assert.equal(after.cpu.sp, (before.cpu.sp - 3) & 0xff);
  assert.equal(after.cpu.pc, 0x8000);
  assert.equal(after.cpu.p & 0x04, 0x04);
  assert.equal(after.resetPendingCycles, 7);
  assert.equal(after.apu.enableBits, 0);
  assert.equal(after.apu.frame.inhibit, true);
  step(core);
  assert.equal(core.getState().resetPendingCycles, 0);
});

test('interrupts: nmi on vblank enable on/off, enable during vblank, $2002 clear', () => {
  function nmiProgram(control) {
    return coreWithProgram((e) => {
      e.b(0xa9, control, 0x8d, 0x00, 0x20);
      e.label('wait');
      e.jmp('wait');
      e.label('nmi');
      e.b(0xe6, 0x10); // inc $10
      e.b(0x40);
    });
  }
  const on = nmiProgram(0x80);
  runQuanta(on.core, 3);
  assert.ok(ramByte(on.core, 0x0010) >= 2);
  const off = nmiProgram(0x00);
  runQuanta(off.core, 3);
  assert.equal(ramByte(off.core, 0x0010), 0);

  // enabling nmi while vblank is already set asserts it.
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x20);
    e.label('wait');
    e.jmp('wait');
    e.label('nmi');
    e.b(0xa9, 0x01, 0x8d, 0x00, 0x02);
    e.b(0x40);
  });
  editState(core, (state) => { state.ppu.vblank = true; });
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x01);

  // reading $2002 returns then clears vblank.
  const reader = coreWithProgram((e) => {
    e.b(0xad, 0x02, 0x20, 0x8d, 0x00, 0x02);
    e.b(0xad, 0x02, 0x20, 0x8d, 0x01, 0x02);
    e.park();
  });
  editState(reader.core, (state) => { state.ppu.vblank = true; });
  step(reader.core);
  assert.equal(ramByte(reader.core, 0x0200) & 0x80, 0x80);
  assert.equal(ramByte(reader.core, 0x0201) & 0x80, 0x00);
});

test('interrupts: frame irq inhibit and $4015 clear, i masking, nmi priority', () => {
  function frameIrqProgram(inhibitValue) {
    return coreWithProgram((e) => {
      e.b(0xa9, inhibitValue, 0x8d, 0x17, 0x40);
      e.b(0x58); // cli
      e.label('wait');
      e.jmp('wait');
      e.label('irq');
      e.b(0xe6, 0x10);
      e.b(0xad, 0x15, 0x40); // read $4015 clears frame irq flag
      e.b(0x40);
    });
  }
  const enabled = frameIrqProgram(0x00);
  runQuanta(enabled.core, 3);
  assert.ok(ramByte(enabled.core, 0x0010) >= 2);
  const inhibited = frameIrqProgram(0x40);
  runQuanta(inhibited.core, 3);
  assert.equal(ramByte(inhibited.core, 0x0010), 0);

  // i flag masks irq but not nmi: both pending, only nmi runs.
  const masked = coreWithProgram((e) => {
    e.label('wait');
    e.jmp('wait');
    e.label('nmi');
    e.b(0xa9, 0x01, 0x8d, 0x00, 0x02, 0x40);
    e.label('irq');
    e.b(0xa9, 0x01, 0x8d, 0x01, 0x02, 0x40);
  });
  editState(masked.core, (state) => {
    state.cpu.pendingNmi = true;
    state.apu.frame.irqFlag = true;
    state.apu.frame.inhibit = false;
    state.cpu.p |= 0x04; // i set
  });
  step(masked.core);
  assert.equal(ramByte(masked.core, 0x0200), 0x01);
  assert.equal(ramByte(masked.core, 0x0201), 0x00);

  // nmi wins over irq at the same boundary: the nmi handler inhibits
  // the frame irq, so the irq handler never runs.
  const priority = coreWithProgram((e) => {
    e.b(0x58); // cli
    e.label('wait');
    e.jmp('wait');
    e.label('nmi');
    e.b(0xa9, 0x01, 0x8d, 0x00, 0x02);
    e.b(0xa9, 0x40, 0x8d, 0x17, 0x40);
    e.b(0x40);
    e.label('irq');
    e.b(0xa9, 0x01, 0x8d, 0x01, 0x02, 0x40);
  });
  editState(priority.core, (state) => {
    state.cpu.pendingNmi = true;
    state.apu.frame.irqFlag = true;
    state.apu.frame.inhibit = false;
  });
  step(priority.core);
  assert.equal(ramByte(priority.core, 0x0200), 0x01);
  assert.equal(ramByte(priority.core, 0x0201), 0x00);
});

test('memory map: ram and ppu register mirroring, unmapped reads, rom writes to mapper', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x66, 0x8d, 0x34, 0x12); // sta $1234 (ram mirror of $0234)
    e.b(0xad, 0x34, 0x02, 0x8d, 0x00, 0x02); // lda $0234
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x3f); // sta $3f00? no: $2000 mirror is $2008..$3ff8 step 8
    e.b(0xa9, 0x80, 0x8d, 0x08, 0x20); // sta $2008 -> $2000 control nmi on
    e.b(0xad, 0x18, 0x40, 0x8d, 0x01, 0x02); // lda $4018 unmapped -> 0
    e.b(0xad, 0x00, 0x50, 0x8d, 0x02, 0x02); // lda $5000 expansion -> 0
    e.b(0xad, 0x00, 0x40, 0x8d, 0x03, 0x02); // lda $4000 write-only -> 0
    e.b(0xa9, 0xff, 0x8d, 0x00, 0x80); // write to rom space (mapper 0: ignored)
    e.b(0xad, 0x00, 0x80, 0x8d, 0x04, 0x02); // rom byte unchanged
    e.park();
  });
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x66);
  assert.equal(core.getState().ppu.control, 0x80);
  assert.equal(ramByte(core, 0x0201), 0);
  assert.equal(ramByte(core, 0x0202), 0);
  assert.equal(ramByte(core, 0x0203), 0);
  assert.notEqual(ramByte(core, 0x0204), 0xff);
});

test('oam dma: contents, oam address wrap, 513/514 halt by parity', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa2, 0x00);
    e.label('fill');
    e.b(0x8a, 0x9d, 0x00, 0x02); // txa, sta $0200,x
    e.b(0xe8);
    e.branch(0xd0, 'fill');
    e.b(0xa9, 0xf0, 0x8d, 0x03, 0x20); // oam address $f0 (wrap test)
    e.b(0xa9, 0x02, 0x8d, 0x14, 0x40); // dma from $0200
    e.park();
  });
  step(core);
  const oam = base64ToBytes(core.getState().oam);
  for (let index = 0; index < 256; index += 1) {
    const expected = (index - 0xf0 + 256) % 256;
    const masked = (index & 0x03) === 2 ? expected & 0xe3 : expected;
    assert.equal(oam[index], masked, `oam[${index}]`);
  }
  assert.equal(core.getState().ppu.oamAddress, 0xf0);

  // parity: the same program with the total cycle counter edited to
  // even vs odd at the boundary. the dma write completes at opposite
  // parity, so the halt is 513 vs 514 and the boundary dot phase
  // shifts by exactly 3 dots (one cpu cycle) modulo the park loop's
  // 9-dot granularity.
  function boundaryDot(cycleParity) {
    const program = coreWithProgram((e) => {
      e.b(0xa9, 0x02, 0x8d, 0x14, 0x40); // lda #$02, sta $4014
      e.park();
    });
    editState(program.core, (state) => { state.totalCpuCycles = cycleParity; });
    step(program.core);
    const state = program.core.getState();
    return state.scanline * 341 + state.dot;
  }
  const even = boundaryDot(0);
  const odd = boundaryDot(1);
  assert.equal(((odd - even) % 9 + 9) % 9, 3);
});

test('controllers: shift sequence both ports, 1s after 8, strobe, re-strobe, opposite', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x01, 0x8d, 0x16, 0x40); // strobe high
    e.b(0xad, 0x16, 0x40, 0x8d, 0x20, 0x02); // strobe-high read = a
    e.b(0xad, 0x16, 0x40, 0x8d, 0x21, 0x02); // again a, no shift
    e.b(0xa9, 0x00, 0x8d, 0x16, 0x40); // strobe low: latch
    e.b(0xa2, 0x00);
    e.label('readLoop');
    e.b(0xad, 0x16, 0x40, 0x9d, 0x00, 0x02); // port1 -> $0200,x
    e.b(0xad, 0x17, 0x40, 0x9d, 0x10, 0x02); // port2 -> $0210,x
    e.b(0xe8, 0xe0, 0x0a); // inx, cpx #$0a
    e.branch(0xd0, 'readLoop');
    // re-strobe mid-sequence restarts from a.
    e.b(0xa9, 0x01, 0x8d, 0x16, 0x40);
    e.b(0xa9, 0x00, 0x8d, 0x16, 0x40);
    e.b(0xad, 0x16, 0x40, 0x8d, 0x22, 0x02);
    e.park();
  });
  // port1: a + start + up + down (opposite pair) ; port2: b + right.
  const port1Mask = 0x01 | 0x08 | 0x10 | 0x20;
  const port2Mask = 0x02 | 0x80;
  step(core, [port1Mask, port2Mask]);
  assert.equal(ramByte(core, 0x0220), 1); // a while strobe high
  assert.equal(ramByte(core, 0x0221), 1);
  for (let bit = 0; bit < 8; bit += 1) {
    assert.equal(ramByte(core, 0x0200 + bit), (port1Mask >> bit) & 1, `port1 bit ${bit}`);
    assert.equal(ramByte(core, 0x0210 + bit), (port2Mask >> bit) & 1, `port2 bit ${bit}`);
  }
  assert.equal(ramByte(core, 0x0208), 1); // 1s after 8 reads
  assert.equal(ramByte(core, 0x0209), 1);
  assert.equal(ramByte(core, 0x0218), 1);
  assert.equal(ramByte(core, 0x0222), 1); // re-strobe: a again
});

test('input declaration: undeclared fields refused, extra base-pad buttons unserved', () => {
  const { core } = coreWithProgram((e) => { e.park(); });
  assert.throws(
    () => core.setInputs('controllers', { 'port1.face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(
    () => core.setInputs('controller-1', { 'face.3': 1 }),
    /undeclared input field/,
  );
  assert.throws(() => core.setInputs('zapper', {}), /undeclared input port/);
  const values = translateBasePadToNesValues({
    'dpad.up': 1, 'face.1': 1, 'face.3': 1, 'face.8': 1,
    'stick.left.x': 1, 'bumper.left': 1, home: 1, start: 1,
  }, 1);
  assert.equal(values['port1.dpad.up'], 1);
  assert.equal(values['port1.button.a'], 1);
  assert.equal(values['port1.start'], 1);
  assert.deepEqual(
    Object.keys(values).sort(),
    [
      'port1.button.a', 'port1.button.b', 'port1.dpad.down', 'port1.dpad.left',
      'port1.dpad.right', 'port1.dpad.up', 'port1.select', 'port1.start',
    ],
  );
});

// rendering setup through the snapshot api: chr ram image, park
// program, machine placed with rendering state a program would have
// built. tile 1 = solid value 3, tile 2 = solid value 1,
// tile 3 = solid value 2, tile 4 = single leftmost value-1 pixel.
function renderCore(options = {}) {
  const { core } = coreWithProgram((e) => { e.park(); }, {
    chrUnits: 0,
    vertical: options.vertical ?? false,
    fourScreen: options.fourScreen ?? false,
  });
  editState(core, (state) => {
    const chr = new Uint8Array(8192);
    for (let row = 0; row < 8; row += 1) {
      chr[16 + row] = 0xff; chr[24 + row] = 0xff;
      chr[32 + row] = 0xff;
      chr[48 + 8 + row] = 0xff;
    }
    chr[64] = 0x80;
    for (const [offset, value] of options.chrWrites ?? []) chr[offset] = value;
    state.chrRam = bytesToBase64(chr);
    const palette = new Uint8Array(32);
    palette.set([0x0f, 0x16, 0x2a, 0x12, 0x0f, 0x21, 0x22, 0x23]);
    palette.set([0x0f, 0x30, 0x31, 0x32], 16);
    palette.set([0x0f, 0x11, 0x12, 0x13], 20);
    palette[0x10] = palette[0];
    palette[0x14] = palette[4];
    if (options.palette) palette.set(options.palette);
    state.palette = bytesToBase64(palette);
    const nametable = new Uint8Array(4096);
    for (const [offset, value] of options.nametableWrites ?? []) {
      nametable[offset] = value;
    }
    state.nametable = bytesToBase64(nametable);
    const oam = new Uint8Array(256);
    for (let index = 0; index < 64; index += 1) oam[index * 4] = 0xf8;
    for (const [index, y, tile, attr, x] of options.sprites ?? []) {
      oam.set([y, tile, attr, x], index * 4);
    }
    state.oam = bytesToBase64(oam);
    state.ppu.control = options.control ?? 0x00;
    state.ppu.mask = options.mask ?? 0x1e;
    state.ppu.v = options.v ?? 0;
    state.ppu.t = options.t ?? options.v ?? 0;
    state.ppu.x = options.x ?? 0;
  });
  return core;
}

function pixel(frame, x, y) {
  return frame.video.pixels[y * 256 + x];
}

test('ppu registers: $2005/$2006 pairs, w reset, $2007 buffered and palette reads, +32', () => {
  const { core } = coreWithProgram((e) => {
    const setAddr = (hi, lo) => e.b(0xa9, hi, 0x8d, 0x06, 0x20, 0xa9, lo, 0x8d, 0x06, 0x20);
    setAddr(0x21, 0x00);
    e.b(0xa9, 0xaa, 0x8d, 0x07, 0x20); // nametable $2100 = $aa
    setAddr(0x21, 0x00);
    e.b(0xad, 0x07, 0x20, 0x8d, 0x00, 0x02); // buffered: stale 0
    e.b(0xad, 0x07, 0x20, 0x8d, 0x01, 0x02); // $aa
    setAddr(0x2f, 0x00);
    e.b(0xa9, 0xbb, 0x8d, 0x07, 0x20); // underneath palette $3f00
    setAddr(0x3f, 0x00);
    e.b(0xa9, 0x2a, 0x8d, 0x07, 0x20); // palette backdrop = $2a
    setAddr(0x3f, 0x00);
    e.b(0xad, 0x07, 0x20, 0x8d, 0x02, 0x02); // palette immediate $2a
    setAddr(0x20, 0x00);
    e.b(0xad, 0x07, 0x20, 0x8d, 0x03, 0x02); // buffer refilled from $2f00 = $bb
    // +32 increment
    e.b(0xa9, 0x04, 0x8d, 0x00, 0x20);
    setAddr(0x20, 0x00);
    e.b(0xa9, 0x11, 0x8d, 0x07, 0x20); // $2000, v -> $2020
    e.b(0xa9, 0x22, 0x8d, 0x07, 0x20); // $2020
    setAddr(0x20, 0x20);
    e.b(0xad, 0x07, 0x20);
    e.b(0xad, 0x07, 0x20, 0x8d, 0x04, 0x02);
    // w toggle shared and reset by $2002 read
    e.b(0xa9, 0x08, 0x8d, 0x05, 0x20); // first scroll write: coarse x 1
    e.b(0xad, 0x02, 0x20); // read status: w = 0
    e.b(0xa9, 0x13, 0x8d, 0x05, 0x20); // first again: fine x 3, coarse x 2
    e.park();
  });
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x00);
  assert.equal(ramByte(core, 0x0201), 0xaa);
  assert.equal(ramByte(core, 0x0202), 0x2a);
  assert.equal(ramByte(core, 0x0203), 0xbb);
  assert.equal(ramByte(core, 0x0204), 0x22);
  const ppu = core.getState().ppu;
  assert.equal(ppu.x, 3);
  assert.equal(ppu.t & 0x1f, 2);
  assert.equal(ppu.w, 1);
});

test('mirroring modes alias nametables as declared; palette mirrors alias', () => {
  function aliasResult(options, writeAddr, readAddr) {
    const { core } = coreWithProgram((e) => {
      e.b(0xa9, writeAddr >> 8, 0x8d, 0x06, 0x20, 0xa9, writeAddr & 0xff, 0x8d, 0x06, 0x20);
      e.b(0xa9, 0x5c, 0x8d, 0x07, 0x20);
      e.b(0xa9, readAddr >> 8, 0x8d, 0x06, 0x20, 0xa9, readAddr & 0xff, 0x8d, 0x06, 0x20);
      e.b(0xad, 0x07, 0x20);
      e.b(0xad, 0x07, 0x20, 0x8d, 0x00, 0x02);
      e.park();
    }, options);
    step(core);
    return ramByte(core, 0x0200);
  }
  // vertical: $2000 = $2800, $2400 distinct
  assert.equal(aliasResult({ vertical: true }, 0x2000, 0x2800), 0x5c);
  assert.equal(aliasResult({ vertical: true }, 0x2000, 0x2400), 0x00);
  // horizontal: $2000 = $2400, $2800 distinct
  assert.equal(aliasResult({}, 0x2000, 0x2400), 0x5c);
  assert.equal(aliasResult({}, 0x2000, 0x2800), 0x00);
  // four-screen: all distinct
  assert.equal(aliasResult({ fourScreen: true }, 0x2000, 0x2400), 0x00);
  assert.equal(aliasResult({ fourScreen: true }, 0x2000, 0x2000), 0x5c);
  // palette $3f10 mirrors $3f00 both ways (immediate reads)
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x10, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0x2d, 0x8d, 0x07, 0x20);
    e.b(0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
    e.b(0xad, 0x07, 0x20, 0x8d, 0x00, 0x02);
    e.park();
  });
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x2d);
});

test('rendering: background composition, backdrop, greyscale, left clipping', () => {
  const writes = [[0, 1], [1, 2], [960, 0x01]]; // tiles + attribute palette 1
  const core = renderCore({ nametableWrites: writes });
  const frame = step(core);
  assert.equal(pixel(frame, 0, 0), 0x23); // tile1 value3 palette1
  assert.equal(pixel(frame, 8, 0), 0x21); // tile2 value1 palette1
  assert.equal(pixel(frame, 16, 0), 0x0f); // backdrop through tile 0
  assert.equal(pixel(frame, 0, 100), 0x0f);

  const grey = renderCore({ nametableWrites: writes, mask: 0x1f });
  const greyFrame = step(grey);
  assert.equal(pixel(greyFrame, 0, 0), 0x20); // 0x23 & 0x30
  assert.equal(pixel(greyFrame, 16, 0), 0x00); // 0x0f & 0x30

  const clipped = renderCore({ nametableWrites: writes, mask: 0x18 });
  const clippedFrame = step(clipped);
  assert.equal(pixel(clippedFrame, 0, 0), 0x0f); // left 8 hidden
  assert.equal(pixel(clippedFrame, 8, 0), 0x21);

  const disabled = renderCore({ nametableWrites: writes, mask: 0x00 });
  const disabledFrame = step(disabled);
  assert.ok(disabledFrame.video.pixels.every((value) => value === 0x0f));
});

test('scrolling: vblank scroll next frame, horizontal wrap, vertical 29/30, $2006 split', () => {
  // t coarse x = 1: after the pre-render copy the next frame starts
  // at tile column 1.
  const scrolled = renderCore({
    nametableWrites: [[0, 1], [1, 2]],
    v: 0, t: 1,
  });
  step(scrolled);
  const scrolledFrame = step(scrolled);
  assert.equal(pixel(scrolledFrame, 0, 0), 0x16); // tile2 value1 palette0

  // horizontal wrap into the adjacent nametable (vertical mirroring:
  // table 0 = page a, table 1 = page b).
  const wrap = renderCore({
    vertical: true,
    nametableWrites: [[31, 1], [1024, 2]],
    v: 31, t: 31, x: 4,
  });
  const wrapFrame = step(wrap);
  assert.equal(pixel(wrapFrame, 0, 0), 0x12); // tile1 value3 palette0
  assert.equal(pixel(wrapFrame, 4, 0), 0x16); // tile2 from page b

  // vertical: coarse y 29 fine y 7, next line wraps to row 0 of the
  // vertically adjacent table (horizontal mirroring: nt2 = page b).
  const vertical = renderCore({
    nametableWrites: [[29 * 32, 1], [1024, 2]],
    v: (7 << 12) | (29 << 5), t: (7 << 12) | (29 << 5),
  });
  const verticalFrame = step(vertical);
  assert.equal(pixel(verticalFrame, 0, 0), 0x12);
  assert.equal(pixel(verticalFrame, 0, 1), 0x16);

  // mid-frame $2006 split: delay half a frame, point v at row 10.
  const { core } = coreWithProgram((e) => {
    e.b(0xa0, 12); // ldy #12
    e.label('outer');
    e.b(0xa2, 0xff); // ldx #$ff
    e.label('inner');
    e.b(0xca); // dex
    e.branch(0xd0, 'inner');
    e.b(0x88); // dey
    e.branch(0xd0, 'outer');
    e.b(0xa9, 0x21, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0x40, 0x8d, 0x06, 0x20); // v = $2140 (row 10)
    e.park();
  }, { chrUnits: 0 });
  editState(core, (state) => {
    const chr = new Uint8Array(8192);
    for (let row = 0; row < 8; row += 1) {
      chr[16 + row] = 0xff; chr[24 + row] = 0xff; chr[32 + row] = 0xff;
    }
    state.chrRam = bytesToBase64(chr);
    const palette = new Uint8Array(32);
    palette.set([0x0f, 0x16, 0x2a, 0x12]);
    palette[0x10] = palette[0];
    state.palette = bytesToBase64(palette);
    const nametable = new Uint8Array(4096);
    for (let column = 0; column < 32; column += 1) {
      nametable[column] = 1;
      for (let row = 10; row < 30; row += 1) nametable[row * 32 + column] = 2;
    }
    state.nametable = bytesToBase64(nametable);
    state.ppu.mask = 0x0a; // bg + left bg
  });
  const splitFrame = step(core);
  assert.equal(pixel(splitFrame, 0, 0), 0x12); // row 0 tile1 before split
  assert.equal(pixel(splitFrame, 0, 200), 0x16); // row 10 tile2 after split
});

test('sprites: 8x8, 8x16, flips, priority, lower index wins, overflow not drawn', () => {
  const core = renderCore({
    nametableWrites: [[32, 1]], // bg tile row 1 col 0
    sprites: [
      [0, 0, 1, 0x00, 16], // sprite 0: top line 1, x 16, palette 0
      [1, 0, 2, 0x01, 32], // palette 1
      [2, 0, 4, 0x40, 48], // tile 4 flipped horizontally
      [3, 8, 1, 0x20, 0], // behind bg at line 9..16, x 0
    ],
  });
  const frame = step(core);
  assert.equal(pixel(frame, 16, 1), 0x32); // sprite palette0 value3
  assert.equal(pixel(frame, 32, 1), 0x11); // sprite palette1 value1
  assert.equal(pixel(frame, 55, 1), 0x30); // flipped single pixel at right
  assert.equal(pixel(frame, 48, 1), 0x0f);
  assert.equal(pixel(frame, 0, 9), 0x12); // bg wins over priority-1 sprite... bg row1
  // priority 0 sprite in front of opaque bg
  const front = renderCore({
    nametableWrites: [[32, 1]],
    sprites: [[0, 8, 2, 0x00, 0]],
  });
  assert.equal(pixel(step(front), 0, 9), 0x30);
  // lower oam index wins where opaque pixels overlap
  const overlap = renderCore({
    sprites: [
      [0, 0, 1, 0x00, 16],
      [1, 0, 2, 0x01, 16],
    ],
  });
  assert.equal(pixel(step(overlap), 16, 1), 0x32);
  // 8x16: tile 2 top half (value1), tile 3 bottom half (value2)
  const tall = renderCore({
    control: 0x20,
    sprites: [[0, 0, 2, 0x00, 16]],
  });
  const tallFrame = step(tall);
  assert.equal(pixel(tallFrame, 16, 1), 0x30);
  assert.equal(pixel(tallFrame, 16, 9), 0x31);
  // 9 sprites on a line: the 9th is not drawn
  const many = renderCore({
    sprites: Array.from({ length: 9 }, (_, index) => [index, 0, 1, 0x00, index * 16]),
  });
  const manyFrame = step(many);
  assert.equal(pixel(manyFrame, 0, 1), 0x32);
  assert.equal(pixel(manyFrame, 128, 1), 0x0f); // 9th sprite absent
});

test('sprite 0 hit and overflow flags via $2002 polling, including non-set cases', () => {
  function pollFlag(options, flagBit) {
    const { core } = coreWithProgram((e) => {
      e.b(0xa2, 0x00);
      e.label('poll');
      e.b(0xe8); // inx
      e.b(0xad, 0x02, 0x20); // lda $2002
      e.b(0x29, flagBit); // and #flag
      e.branch(0xd0, 'hit');
      e.b(0xe0, 0xff); // cpx #$ff
      e.branch(0xd0, 'poll');
      e.b(0xa9, 0x00, 0x8d, 0x00, 0x02);
      e.park();
      e.label('hit');
      e.b(0xa9, 0x01, 0x8d, 0x00, 0x02);
      e.park();
    }, { chrUnits: 0 });
    editState(core, (state) => {
      const chr = new Uint8Array(8192);
      for (let row = 0; row < 8; row += 1) {
        chr[16 + row] = 0xff; chr[24 + row] = 0xff;
      }
      state.chrRam = bytesToBase64(chr);
      const nametable = new Uint8Array(4096);
      for (const [offset, value] of options.nametableWrites ?? []) nametable[offset] = value;
      state.nametable = bytesToBase64(nametable);
      const oam = new Uint8Array(256);
    for (let index = 0; index < 64; index += 1) oam[index * 4] = 0xf8;
      for (const [index, y, tile, attr, x] of options.sprites ?? []) {
        oam.set([y, tile, attr, x], index * 4);
      }
      state.oam = bytesToBase64(oam);
      state.ppu.mask = options.mask ?? 0x1e;
    });
    step(core);
    return ramByte(core, 0x0200);
  }
  const bgRow = Array.from({ length: 32 }, (_, column) => [32 + column, 1]);
  assert.equal(pollFlag({ nametableWrites: bgRow, sprites: [[0, 8, 1, 0, 16]] }, 0x40), 1);
  assert.equal(pollFlag({ nametableWrites: bgRow, sprites: [[0, 8, 1, 0, 255]] }, 0x40), 0);
  assert.equal(pollFlag({
    nametableWrites: bgRow, sprites: [[0, 8, 1, 0, 0]], mask: 0x18,
  }, 0x40), 0); // left-clipped
  assert.equal(pollFlag({
    nametableWrites: bgRow, sprites: [[0, 8, 1, 0, 16]], mask: 0x16,
  }, 0x40), 0); // sprites disabled (bg+left only)
  assert.equal(pollFlag({ sprites: [[0, 8, 1, 0, 16]] }, 0x40), 0); // transparent bg
  assert.equal(pollFlag({
    sprites: Array.from({ length: 9 }, (_, index) => [index, 8, 1, 0, index * 16]),
  }, 0x20), 1); // overflow
  assert.equal(pollFlag({
    sprites: Array.from({ length: 8 }, (_, index) => [index, 8, 1, 0, index * 16]),
  }, 0x20), 0);
});

test('ppu timing: odd-frame dot skip, quantum phase carried in state', () => {
  // faulted machine free-runs one cycle at a time to the exact dot
  // target, so the boundary dot exposes the frame dot total.
  function faultBoundaryDot(mask) {
    const { core } = coreWithProgram((e) => { e.b(0x02); }, { chrUnits: 0 });
    editState(core, (state) => {
      state.ppu.mask = mask;
      state.frameParity = 1; // odd frame
      state.scanline = 0;
      state.dot = 0;
    });
    step(core);
    const state = core.getState();
    return state.scanline * 341 + state.dot;
  }
  // bg enabled: 89341-dot frame, advanced 89343 dots (whole cycles)
  // -> dot 2 of the next frame. bg disabled: 89342 -> dot 1.
  assert.equal(faultBoundaryDot(0x0a), 2);
  assert.equal(faultBoundaryDot(0x00), 1);

  const { core } = coreWithProgram((e) => { e.park(); });
  const dots = [];
  for (let index = 0; index < 4; index += 1) {
    step(core);
    const state = core.getState();
    dots.push(state.scanline * 341 + state.dot);
    assert.equal(state.frameParity, (index + 1) % 2);
  }
  assert.ok(dots.every((dot) => dot < 341)); // carried phase near frame start
});

test('apu pulse: duty, constant volume, envelope decay and loop, length expiry', () => {
  // duty 2 (50%), constant volume 15, period $0ab, length long.
  const tone = coreWithProgram((e) => {
    e.b(0xa9, 0xbf, 0x8d, 0x00, 0x40);
    e.b(0xa9, 0xab, 0x8d, 0x02, 0x40);
    e.b(0xa9, 0x01, 0x8d, 0x15, 0x40);
    e.b(0xa9, 0xf8, 0x8d, 0x03, 0x40);
    e.park();
  });
  const toneFrame = step(tone.core);
  const samples = toneFrame.audio.samples;
  const distinct = new Set(samples);
  assert.ok(distinct.size >= 2, 'tone alternates');
  assert.ok(Math.max(...samples) > Math.min(...samples));

  // envelope: period 0, no loop, length halt set so length persists.
  // quarter clocks at 7457/14913/22371 fall inside the first
  // quantum (29829 is past the boundary): start -> decay 15, then
  // two decrements -> 13.
  const envelope = coreWithProgram((e) => {
    e.b(0xa9, 0x20, 0x8d, 0x00, 0x40); // halt, envelope period 0
    e.b(0xa9, 0xab, 0x8d, 0x02, 0x40);
    e.b(0xa9, 0x01, 0x8d, 0x15, 0x40);
    e.b(0xa9, 0xf8, 0x8d, 0x03, 0x40);
    e.park();
  });
  step(envelope.core);
  assert.equal(envelope.core.getState().apu.pulses[0].envDecay, 13);

  // length expiry: length index 3 -> 2, no halt; two half clocks in
  // one quantum silence the channel and clear its $4015 bit.
  const length = coreWithProgram((e) => {
    e.b(0xa9, 0x1f, 0x8d, 0x00, 0x40); // constant volume, no halt
    e.b(0xa9, 0xab, 0x8d, 0x02, 0x40);
    e.b(0xa9, 0x01, 0x8d, 0x15, 0x40);
    e.b(0xa9, 0x18, 0x8d, 0x03, 0x40); // length index 3
    e.label('wait');
    e.b(0xad, 0x15, 0x40, 0x8d, 0x00, 0x02);
    e.jmp('wait');
  });
  runQuanta(length.core, 2);
  assert.equal(length.core.getState().apu.pulses[0].length, 0);
  assert.equal(ramByte(length.core, 0x0200) & 0x01, 0);
});

test('apu sweep: up/down, pulse1 vs pulse2 negate difference, muting', () => {
  function sweepPeriod(channel, sweepByte, period) {
    const base = channel === 0 ? 0x4000 : 0x4004;
    const { core } = coreWithProgram((e) => {
      e.b(0xa9, 0xbf, 0x8d, base & 0xff, base >> 8);
      e.b(0xa9, sweepByte, 0x8d, (base + 1) & 0xff, base >> 8);
      e.b(0xa9, period & 0xff, 0x8d, (base + 2) & 0xff, base >> 8);
      e.b(0xa9, 0x03, 0x8d, 0x15, 0x40);
      e.b(0xa9, 0xf8 | (period >> 8), 0x8d, (base + 3) & 0xff, base >> 8);
      e.park();
    });
    step(core);
    return core.getState().apu.pulses[channel].period;
  }
  // sweep up shift 1, divider period 0: one half clock (14913) falls
  // inside the first quantum; the 29829 clock is past the boundary.
  let expected = 0x100;
  for (let index = 0; index < 1; index += 1) expected += expected >> 1;
  assert.equal(sweepPeriod(0, 0x81, 0x100), expected);
  // negate: pulse 1 subtracts change+1, pulse 2 subtracts change.
  let expected1 = 0x100;
  let expected2 = 0x100;
  for (let index = 0; index < 1; index += 1) {
    expected1 -= (expected1 >> 1) + 1;
    expected2 -= expected2 >> 1;
  }
  assert.equal(sweepPeriod(0, 0x89, 0x100), expected1);
  assert.equal(sweepPeriod(1, 0x89, 0x100), expected2);
  assert.notEqual(expected1, expected2);

  // muting: period below 8 silences despite constant volume.
  const muted = coreWithProgram((e) => {
    e.b(0xa9, 0xbf, 0x8d, 0x00, 0x40);
    e.b(0xa9, 0x04, 0x8d, 0x02, 0x40);
    e.b(0xa9, 0x01, 0x8d, 0x15, 0x40);
    e.b(0xa9, 0xf8, 0x8d, 0x03, 0x40);
    e.park();
  });
  const mutedFrame = step(muted.core);
  assert.ok(mutedFrame.audio.samples.every(
    (sample) => sample === mutedFrame.audio.samples[0],
  ));
});

test('apu triangle linear counter and held level; noise lfsr both modes', () => {
  const triangle = coreWithProgram((e) => {
    e.b(0xa9, 0x81, 0x8d, 0x08, 0x40); // control set, reload value 1
    e.b(0xa9, 0xab, 0x8d, 0x0a, 0x40);
    e.b(0xa9, 0x04, 0x8d, 0x15, 0x40);
    e.b(0xa9, 0xf8, 0x8d, 0x0b, 0x40);
    e.park();
  });
  const triFrame = step(triangle.core);
  const triState = triangle.core.getState().apu.triangle;
  assert.equal(triState.linear, 1); // control holds reload
  assert.ok(triState.length > 0);
  assert.ok(new Set(triFrame.audio.samples).size > 4, 'triangle waveform varies');

  // held level: length zero from the start, output holds step 15 dc.
  const held = coreWithProgram((e) => { e.park(); });
  const heldFrame = step(held.core);
  assert.ok(heldFrame.audio.samples.every(
    (sample) => sample === heldFrame.audio.samples[0] && sample > 0,
  ));

  function noiseLfsr(mode) {
    const { core } = coreWithProgram((e) => {
      e.b(0xa9, 0x3f, 0x8d, 0x0c, 0x40); // halt, constant volume 15
      e.b(0xa9, (mode ? 0x80 : 0x00), 0x8d, 0x0e, 0x40); // period index 0
      e.b(0xa9, 0x08, 0x8d, 0x15, 0x40);
      e.b(0xa9, 0xf8, 0x8d, 0x0f, 0x40);
      e.park();
    });
    step(core);
    const state = core.getState();
    // timer period 4 cpu cycles, first expiry on cycle 1 of the
    // quantum (timer starts at 0): expiries = floor((cycles-1)/4)+1,
    // minus the setup cycles before the period index was written
    // (period index is already 0 at power-on, so no offset).
    const expiries = Math.floor((state.totalCpuCycles - 1) / 4) + 1;
    let lfsr = 1;
    for (let index = 0; index < expiries; index += 1) {
      const feedback = (lfsr & 1) ^ ((lfsr >> (mode ? 6 : 1)) & 1);
      lfsr = (lfsr >> 1) | (feedback << 14);
    }
    assert.equal(state.apu.noise.lfsr, lfsr, `mode ${mode}`);
    return state.apu.noise.lfsr;
  }
  assert.notEqual(noiseLfsr(false), noiseLfsr(true));
});

test('apu dmc: playback, loop, irq at end, direct load, $4015 bits', () => {
  const { core } = coreWithProgram((e) => {
    e.b(0x58); // cli
    e.b(0xa9, 0x8f, 0x8d, 0x10, 0x40); // irq enable, rate index 15
    e.b(0xa9, 0x00, 0x8d, 0x12, 0x40); // sample at $c000
    e.b(0xa9, 0x00, 0x8d, 0x13, 0x40); // 1 byte
    e.b(0xa9, 0x10, 0x8d, 0x15, 0x40); // start dmc
    e.label('wait');
    e.b(0xad, 0x15, 0x40, 0x8d, 0x01, 0x02);
    e.jmp('wait');
    e.label('irq');
    e.b(0xe6, 0x10);
    e.b(0xa9, 0x00, 0x8d, 0x15, 0x40); // $4015 write clears dmc irq, stops restart
    e.b(0x40);
  }, {
    prgWrites: [{ offset: 0x4000, bytes: [0xff] }], // sample byte at $c000
  });
  runQuanta(core, 2);
  assert.ok(ramByte(core, 0x0010) >= 1, 'dmc irq fired');
  // eight 1 bits from level 0: level rises by 2 per bit to 16.
  assert.equal(core.getState().apu.dmc.level, 16);
  assert.equal(core.getState().apu.dmc.bytesRemaining, 0);

  // loop: playback restarts, bytes remaining never stays 0.
  const loop = coreWithProgram((e) => {
    e.b(0xa9, 0x4f, 0x8d, 0x10, 0x40); // loop, rate 15
    e.b(0xa9, 0x00, 0x8d, 0x12, 0x40);
    e.b(0xa9, 0x00, 0x8d, 0x13, 0x40);
    e.b(0xa9, 0x10, 0x8d, 0x15, 0x40);
    e.park();
  }, { prgWrites: [{ offset: 0x4000, bytes: [0xaa] }] });
  runQuanta(loop.core, 2);
  assert.equal(loop.core.getState().apu.dmc.bytesRemaining, 1);
  assert.ok(loop.core.getState().apu.dmc.level > 0);

  // direct load sets the level immediately; $4015 read shows dmc
  // bytes-remaining bit while playing.
  const direct = coreWithProgram((e) => {
    e.b(0xa9, 64, 0x8d, 0x11, 0x40);
    e.b(0xa9, 0x0f, 0x8d, 0x10, 0x40);
    e.b(0xa9, 0x00, 0x8d, 0x12, 0x40);
    e.b(0xa9, 0x10, 0x8d, 0x13, 0x40); // 257 bytes
    e.b(0xa9, 0x10, 0x8d, 0x15, 0x40);
    e.b(0xad, 0x15, 0x40, 0x8d, 0x00, 0x02);
    e.park();
  }, { prgWrites: [{ offset: 0x4000, bytes: new Uint8Array(257) }] });
  step(direct.core);
  assert.equal(ramByte(direct.core, 0x0200) & 0x10, 0x10);
  assert.ok(direct.core.getState().apu.dmc.level <= 64);
});

test('apu frame counter: quarter/half effects, 5-step immediate clocks and no irq', () => {
  // 5-step write generates quarter+half immediately: envelope start
  // is consumed (decay 15) before the first scheduled quarter clock,
  // so after one quantum decay has stepped one extra time vs 4-step.
  function envelopeDecay(frameWrite) {
    const { core } = coreWithProgram((e) => {
      e.b(0xa9, 0x20, 0x8d, 0x00, 0x40);
      e.b(0xa9, 0xab, 0x8d, 0x02, 0x40);
      e.b(0xa9, 0x01, 0x8d, 0x15, 0x40);
      e.b(0xa9, 0xf8, 0x8d, 0x03, 0x40); // envelope start
      e.b(0xa9, frameWrite, 0x8d, 0x17, 0x40);
      e.park();
    });
    step(core);
    return core.getState().apu.pulses[0].envDecay;
  }
  assert.equal(envelopeDecay(0x40), 13); // 4-step, inhibited
  assert.equal(envelopeDecay(0xc0), 12); // 5-step immediate quarter

  // 5-step never raises frame irq even with inhibit clear.
  const { core } = coreWithProgram((e) => {
    e.b(0xa9, 0x80, 0x8d, 0x17, 0x40);
    e.b(0x58);
    e.label('wait');
    e.jmp('wait');
    e.label('irq');
    e.b(0xe6, 0x10, 0x40);
  });
  runQuanta(core, 3);
  assert.equal(ramByte(core, 0x0010), 0);
  assert.equal(core.getState().apu.frame.mode, 1);
});

// mmc1 serial write emitter: five writes, bit 0 first.
function mmc1Serial(e, address, value) {
  for (let bit = 0; bit < 5; bit += 1) {
    e.b(0xa9, (value >> bit) & 1, 0x8d, address & 0xff, address >> 8);
  }
}

function ppuReadTo(e, address, ramAddress) {
  e.b(0xa9, address >> 8, 0x8d, 0x06, 0x20, 0xa9, address & 0xff, 0x8d, 0x06, 0x20);
  e.b(0xad, 0x07, 0x20);
  e.b(0xad, 0x07, 0x20, 0x8d, ramAddress & 0xff, ramAddress >> 8);
}

test('mapper 1 mmc1: serial, prg/chr modes, mirroring, prg ram disable, bit-7 reset', () => {
  const program = assemble6502(0xc000, (e) => {
    e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02); // mode 3, bank 0 marker
    mmc1Serial(e, 0xe000, 2); // prg bank 2
    e.b(0xad, 0x00, 0x80, 0x8d, 0x01, 0x02);
    mmc1Serial(e, 0xe000, 3); // prg bank 3 (code bank, safe to remap)
    mmc1Serial(e, 0x8000, 0x08); // control: prg mode 2
    e.b(0xad, 0x00, 0x80, 0x8d, 0x02, 0x02); // fixed first bank
    e.b(0xad, 0x00, 0xc0, 0x8d, 0x03, 0x02); // selected bank 3 at $c000 (code)
    mmc1Serial(e, 0x8000, 0x00); // control: prg mode 0 (32 kb)
    e.b(0xad, 0x00, 0x80, 0x8d, 0x04, 0x02); // 32k bank 1 low half = bank 2
    e.b(0xad, 0x00, 0x81, 0x8d, 0x05, 0x02);
    // chr 4 kb mode: control chr mode 1 + prg mode 3
    mmc1Serial(e, 0x8000, 0x1c);
    mmc1Serial(e, 0xa000, 1); // chr bank 0 = 1
    mmc1Serial(e, 0xc000, 0); // chr bank 1 = 0
    ppuReadTo(e, 0x0000, 0x0206);
    ppuReadTo(e, 0x1000, 0x0207);
    // mirroring single-screen low (control mirroring 0, prg mode 3)
    mmc1Serial(e, 0x8000, 0x0c);
    e.b(0xa9, 0x20, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0x5c, 0x8d, 0x07, 0x20);
    ppuReadTo(e, 0x2400, 0x0208); // alias in single-low
    // prg ram disable via prg bank bit 4
    mmc1Serial(e, 0xe000, 0x10);
    e.b(0xa9, 0x77, 0x8d, 0x00, 0x60);
    e.b(0xad, 0x00, 0x60, 0x8d, 0x09, 0x02);
    mmc1Serial(e, 0xe000, 0x00);
    e.b(0xa9, 0x77, 0x8d, 0x00, 0x60);
    e.b(0xad, 0x00, 0x60, 0x8d, 0x0a, 0x02);
    // bit-7 reset mid-sequence clears the shift register
    e.b(0xa9, 0x01, 0x8d, 0x00, 0xe0);
    e.b(0xa9, 0x01, 0x8d, 0x00, 0xe0);
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x80); // reset shift, prg mode 3
    mmc1Serial(e, 0xe000, 1); // prg bank 1
    e.b(0xad, 0x00, 0x80, 0x8d, 0x0b, 0x02);
    e.park();
  });
  const writes = [{ offset: 3 * 16384, bytes: program.bytes }];
  for (let bank = 0; bank < 3; bank += 1) {
    writes.push({ offset: bank * 16384, bytes: [0x40 + bank] });
  }
  writes.push({ offset: 2 * 16384 + 0x0100, bytes: [0x62] });
  const core = new NesCore();
  core.loadMedia(makeNesImage({
    mapper: 1, prgUnits: 4, chrUnits: 2,
    prgWrites: writes,
    chrWrites: [
      { offset: 0, bytes: [0x30] },
      { offset: 4096, bytes: [0x31] },
    ],
    vectors: { reset: 0xc000 },
  }));
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x40);
  assert.equal(ramByte(core, 0x0201), 0x42);
  assert.equal(ramByte(core, 0x0202), 0x40);
  assert.equal(ramByte(core, 0x0203), 0xad); // first code byte at $c000
  assert.equal(ramByte(core, 0x0204), 0x42);
  assert.equal(ramByte(core, 0x0205), 0x62);
  assert.equal(ramByte(core, 0x0206), 0x31);
  assert.equal(ramByte(core, 0x0207), 0x30);
  assert.equal(ramByte(core, 0x0208), 0x5c);
  assert.equal(ramByte(core, 0x0209), 0x00);
  assert.equal(ramByte(core, 0x020a), 0x77);
  assert.equal(ramByte(core, 0x020b), 0x41);
  assert.equal(inspectNesCartridge(makeNesImage({ mapper: 1 })).prgRamSize, 8192);
});

test('mappers 2/3/7: bank switch, fixed banks, chr switch, masking, single-screen page', () => {
  // uxrom masking: bank 6 on a 4-bank image wraps to bank 2.
  const uxrom = assemble6502(0xc000, (e) => {
    e.b(0xa9, 0x06, 0x8d, 0x00, 0x80);
    e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02);
    e.b(0xad, 0xf0, 0xff, 0x8d, 0x01, 0x02);
    e.park();
  });
  const uxWrites = [{ offset: 3 * 16384, bytes: uxrom.bytes }];
  for (let bank = 0; bank < 3; bank += 1) {
    uxWrites.push({ offset: bank * 16384, bytes: [0x40 + bank] });
  }
  for (let bank = 0; bank < 4; bank += 1) {
    uxWrites.push({ offset: bank * 16384 + 0x3ff0, bytes: [0x50 + bank] });
  }
  const uxCore = new NesCore();
  uxCore.loadMedia(makeNesImage({
    mapper: 2, prgUnits: 4, chrUnits: 0, prgWrites: uxWrites, vectors: { reset: 0xc000 },
  }));
  step(uxCore);
  assert.equal(ramByte(uxCore, 0x0200), 0x42);
  assert.equal(ramByte(uxCore, 0x0201), 0x53);

  // cnrom masking: chr bank 3 on 2 banks wraps to bank 1.
  const cnrom = assemble6502(0x8000, (e) => {
    e.b(0xa9, 0x03, 0x8d, 0x00, 0x80);
    ppuReadTo(e, 0x0000, 0x0200);
    e.park();
  });
  const cnCore = new NesCore();
  cnCore.loadMedia(makeNesImage({
    mapper: 3, prgUnits: 2, chrUnits: 2,
    prgWrites: [{ offset: 0, bytes: cnrom.bytes }],
    chrWrites: [{ offset: 0, bytes: [0x60] }, { offset: 8192, bytes: [0x61] }],
    vectors: { reset: 0x8000 },
  }));
  step(cnCore);
  assert.equal(ramByte(cnCore, 0x0200), 0x61);

  // aorom fixture + single-screen page alias after switch.
  const aoCore = new NesCore();
  aoCore.loadMedia(NES_MAPPER_FIXTURE_BYTES[7]);
  step(aoCore);
  assert.equal(ramByte(aoCore, 0x0200), 0x07);
  assert.equal(ramByte(aoCore, 0x0201), 0x71);
  assert.equal(aoCore.getState().mapper.page, 1);
});

test('mapper 4 mmc3: prg modes, chr inversion, mirroring, prg ram protect, masking', () => {
  const program = assemble6502(0xe000, (e) => {
    const bankWrite = (select, value) => {
      e.b(0xa9, select, 0x8d, 0x00, 0x80, 0xa9, value, 0x8d, 0x01, 0x80);
    };
    bankWrite(6, 1); // r6 = 1
    e.b(0xad, 0x00, 0x80, 0x8d, 0x00, 0x02); // mode 0: $8000 = r6
    e.b(0xad, 0x00, 0xc0, 0x8d, 0x01, 0x02); // $c000 = second-to-last
    e.b(0xa9, 0x46, 0x8d, 0x00, 0x80); // prg mode 1, select r6
    e.b(0xad, 0x00, 0x80, 0x8d, 0x02, 0x02); // $8000 = second-to-last
    e.b(0xad, 0x00, 0xc0, 0x8d, 0x03, 0x02); // $c000 = r6
    bankWrite(0x46, 6); // r6 = 6, masking wraps to bank 2
    e.b(0xad, 0x00, 0xc0, 0x8d, 0x04, 0x02);
    // chr: r0 = 2 (2 kb), r2 = 5 (1 kb)
    bankWrite(0, 2);
    bankWrite(2, 5);
    ppuReadTo(e, 0x0000, 0x0205); // inversion 0: r0
    ppuReadTo(e, 0x1000, 0x0206); // r2
    e.b(0xa9, 0x80, 0x8d, 0x00, 0x80); // chr inversion 1
    ppuReadTo(e, 0x0000, 0x0207); // r2 at $0000
    ppuReadTo(e, 0x1000, 0x0208); // r0 at $1000
    // mirroring horizontal then vertical alias check
    e.b(0xa9, 0x01, 0x8d, 0x00, 0xa0); // horizontal
    e.b(0xa9, 0x20, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20);
    e.b(0xa9, 0x5c, 0x8d, 0x07, 0x20);
    ppuReadTo(e, 0x2400, 0x0209); // alias horizontal
    e.b(0xa9, 0x00, 0x8d, 0x00, 0xa0); // vertical
    ppuReadTo(e, 0x2400, 0x020a); // distinct page now
    // prg ram protect and enable
    e.b(0xa9, 0x77, 0x8d, 0x00, 0x60); // enabled at power-on
    e.b(0xa9, 0xc0, 0x8d, 0x01, 0xa0); // enable + protect
    e.b(0xa9, 0x11, 0x8d, 0x00, 0x60); // ignored
    e.b(0xad, 0x00, 0x60, 0x8d, 0x0b, 0x02);
    e.b(0xa9, 0x00, 0x8d, 0x01, 0xa0); // disable
    e.b(0xad, 0x00, 0x60, 0x8d, 0x0c, 0x02);
    e.park();
  });
  const writes = [{ offset: 3 * 8192, bytes: program.bytes }];
  for (let bank = 0; bank < 3; bank += 1) {
    writes.push({ offset: bank * 8192, bytes: [0x40 + bank] });
  }
  const chrWrites = [];
  for (let bank = 0; bank < 8; bank += 1) {
    chrWrites.push({ offset: bank * 1024, bytes: [0x30 + bank] });
  }
  const core = new NesCore();
  core.loadMedia(makeNesImage({
    mapper: 4, prgUnits: 2, chrUnits: 1,
    prgWrites: writes, chrWrites, vectors: { reset: 0xe000 },
  }));
  step(core);
  assert.equal(ramByte(core, 0x0200), 0x41);
  assert.equal(ramByte(core, 0x0201), 0x42);
  assert.equal(ramByte(core, 0x0202), 0x42);
  assert.equal(ramByte(core, 0x0203), 0x41);
  assert.equal(ramByte(core, 0x0204), 0x42);
  assert.equal(ramByte(core, 0x0205), 0x32);
  assert.equal(ramByte(core, 0x0206), 0x35);
  assert.equal(ramByte(core, 0x0207), 0x35);
  assert.equal(ramByte(core, 0x0208), 0x32);
  assert.equal(ramByte(core, 0x0209), 0x5c);
  assert.equal(ramByte(core, 0x020a), 0x00);
  assert.equal(ramByte(core, 0x020b), 0x77);
  assert.equal(ramByte(core, 0x020c), 0x00);
});

test('mapper 4 mmc3 scanline irq: latch n, latch 0, reload, rendering off', () => {
  function irqCount({ latch, rendering, quanta = 4, reloadMidway = false }) {
    const program = assemble6502(0xe000, (e) => {
      e.b(0xa9, rendering ? 0x0a : 0x00, 0x8d, 0x01, 0x20); // mask
      e.b(0xa9, latch, 0x8d, 0x00, 0xc0); // irq latch
      e.b(0xa9, 0x00, 0x8d, 0x01, 0xc0); // reload request
      e.b(0xa9, 0x00, 0x8d, 0x01, 0xe0); // irq enable
      e.b(0x58); // cli
      if (reloadMidway) {
        e.label('wait');
        e.b(0xa5, 0x10, 0xc9, 0x05); // lda $10, cmp #5
        e.branch(0xd0, 'wait');
        e.b(0xa9, 0x00, 0x8d, 0x01, 0xc0); // reload request again
      }
      e.label('park');
      e.jmp('park');
      e.label('irq');
      e.b(0xe6, 0x10); // inc counter
      e.b(0xa9, 0x00, 0x8d, 0x00, 0xe0); // acknowledge + disable
      e.b(0xa9, 0x00, 0x8d, 0x01, 0xe0); // re-enable
      e.b(0x40);
    });
    const core = new NesCore();
    core.loadMedia(makeNesImage({
      mapper: 4, prgUnits: 2, chrUnits: 1,
      prgWrites: [{ offset: 3 * 8192, bytes: program.bytes }],
      vectors: { reset: 0xe000, irq: program.labels.irq },
    }));
    runQuanta(core, quanta);
    return ramByte(core, 0x0010);
  }
  // 241 clocks per frame; latch 9 -> irq every 10 clocks, ~24/frame.
  const latch9 = irqCount({ latch: 9, rendering: true });
  assert.ok(latch9 > 60 && latch9 < 130, `latch9 count ${latch9}`);
  const latch0 = irqCount({ latch: 0, rendering: true, quanta: 2 });
  assert.ok(latch0 > 200, `latch0 count ${latch0}`);
  assert.equal(irqCount({ latch: 0, rendering: false, quanta: 2 }), 0);
  const reloaded = irqCount({ latch: 9, rendering: true, reloadMidway: true });
  assert.ok(reloaded > 60, `reload count ${reloaded}`);
});

test('cartridge refusals are named and never mutate the machine', () => {
  const { core } = coreWithProgram((e) => { e.park(); });
  step(core);
  const before = core.stateHash();
  const cases = [
    [{ magic: [0, 0, 0, 0] }, /not-an-ines-image/],
    [{ prgUnits: 0 }, /malformed-ines/],
    [{ truncateTo: 100 }, /malformed-ines/],
    [{ trailingBytes: 4 }, /malformed-ines/],
    [{ byte7: 0x08 }, /nes-2\.0-header/],
    [{ byte7: 0x01 }, /vs-system/],
    [{ byte7: 0x02 }, /playchoice-10/],
    [{ byte9: 0x01 }, /pal-only/],
    [{ mapper: 5 }, /unsupported-mapper-5/],
    [{ mapper: 255 }, /unsupported-mapper-255/],
    [{ mapper: 0, prgUnits: 4 }, /malformed-ines/],
    [{ mapper: 0, chrUnits: 2 }, /malformed-ines/],
    [{ byte8: 2 }, /prg-ram-too-large/],
  ];
  for (const [options, pattern] of cases) {
    assert.throws(() => core.loadMedia(makeNesImage(options)), pattern, JSON.stringify(options));
    assert.equal(core.stateHash(), before);
  }
  // archaic header: bytes 12-15 nonzero ignores mapper high nibble,
  // byte 8, and byte 9 (pal bit) fields.
  const archaic = makeNesImage({
    mapper: 0, byte7: 0xf1, byte8: 9, byte9: 0x01,
    archaicBytes: [1, 0, 0, 0],
  });
  const info = inspectNesCartridge(archaic);
  assert.equal(info.mapper, 0);
  assert.equal(info.archaicHeader, true);
});

test('trainer load, battery handshake round-trip, volatile prg ram', () => {
  const trainerBytes = new Uint8Array(512);
  trainerBytes[0] = 0xaa;
  trainerBytes[511] = 0xbb;
  const { core } = coreWithProgram((e) => {
    e.b(0xad, 0x00, 0x70, 0x8d, 0x00, 0x02);
    e.b(0xad, 0xff, 0x71, 0x8d, 0x01, 0x02);
    e.park();
  }, { battery: true });
  const trainerImage = makeNesImage({
    mapper: 0, prgUnits: 2, chrUnits: 1, battery: true, trainer: true,
    trainerBytes,
    prgWrites: [{ offset: 0, bytes: [0xad, 0x00, 0x70, 0x8d, 0x00, 0x02, 0xad, 0xff, 0x71, 0x8d, 0x01, 0x02, 0x4c, 0x0a, 0x80] }],
    vectors: { reset: 0x8000 },
  });
  core.loadMedia(trainerImage);
  step(core);
  assert.equal(ramByte(core, 0x0200), 0xaa);
  assert.equal(ramByte(core, 0x0201), 0xbb);

  // battery round-trip through the persistent handshake.
  const first = new NesCore();
  first.loadMedia(NES_FIXTURE_ROM_BYTES);
  for (const masks of NES_FIXTURE_INPUT_SCRIPT) step(first, masks);
  const handshake = first.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.battery, true);
  assert.equal(handshake.dirty, true);
  assert.equal(handshake.bytes.length, 8192);
  assert.equal(handshake.bytes[5], 0xa5); // signature
  const second = new NesCore();
  second.loadMedia(NES_FIXTURE_ROM_BYTES, { persistentBytes: handshake.bytes });
  assert.equal(prgRamByte(second, NES_FIXTURE_ADDRESSES.signature), 0xa5);
  assert.equal(
    prgRamByte(second, NES_FIXTURE_ADDRESSES.frameCounter),
    handshake.bytes[0],
  );
  assert.throws(
    () => second.loadMedia(NES_FIXTURE_ROM_BYTES, { persistentBytes: new Uint8Array(10) }),
    /persistent-bytes-size/,
  );

  // volatile prg ram: present, zeroed at power-on, no handshake.
  const volatileProgram = coreWithProgram((e) => {
    e.b(0xa9, 0x77, 0x8d, 0x00, 0x60);
    e.park();
  }, { byte8: 1 });
  step(volatileProgram.core);
  assert.equal(prgRamByte(volatileProgram.core, 0x6000), 0x77);
  assert.equal(volatileProgram.core.persistentStorageHandshake().present, false);
  const fresh = new NesCore();
  fresh.loadMedia(volatileProgram.image);
  assert.equal(prgRamByte(fresh, 0x6000), 0);
  assert.throws(
    () => fresh.loadMedia(volatileProgram.image, { persistentBytes: new Uint8Array(8192) }),
    /persistent-bytes-not-declared/,
  );
});

test('fixtures: generator matches committed files; per-mapper markers; main fixture plays', () => {
  assert.equal(
    readFileSync(join(rootDir, 'fixtures', 'nes-fixture-rom.js'), 'utf8'),
    nesFixtureRomModuleText(),
  );
  assert.equal(
    readFileSync(join(rootDir, 'fixtures', 'nes-input-script.js'), 'utf8'),
    nesInputScriptModuleText(),
  );
  assert.deepEqual(
    [...readFileSync(join(rootDir, 'fixtures', 'fixture.nes'))],
    [...makeMainNesFixture()],
  );
  const expectedMarkers = {
    0: [0x40, 0x40], 1: [0x42, 0], 2: [0x51, 0x53],
    3: [0x61, 0], 4: [0x41, 0xa9], 7: [0x07, 0x71],
  };
  for (const mapper of [0, 1, 2, 3, 4, 7]) {
    assert.deepEqual(
      [...NES_MAPPER_FIXTURE_BYTES[mapper]],
      [...makeMapperFixture(mapper)],
    );
    const core = new NesCore();
    core.loadMedia(NES_MAPPER_FIXTURE_BYTES[mapper]);
    const frame = step(core);
    assert.equal(frame.fault, null, `mapper ${mapper}`);
    assert.equal(ramByte(core, 0x0200), expectedMarkers[mapper][0], `mapper ${mapper} marker`);
    assert.equal(ramByte(core, 0x0201), expectedMarkers[mapper][1], `mapper ${mapper} marker 2`);
  }

  const core = new NesCore();
  core.loadMedia(NES_FIXTURE_ROM_BYTES);
  let frame = null;
  let sawPad = false;
  for (const masks of NES_FIXTURE_INPUT_SCRIPT) {
    frame = step(core, masks);
    if (prgRamByte(core, NES_FIXTURE_ADDRESSES.pad1) !== 0) sawPad = true;
  }
  assert.equal(prgRamByte(core, NES_FIXTURE_ADDRESSES.signature), 0xa5);
  assert.ok(prgRamByte(core, NES_FIXTURE_ADDRESSES.frameCounter) > 20);
  assert.ok(prgRamByte(core, NES_FIXTURE_ADDRESSES.aPressCount) >= 1);
  assert.ok(sawPad);
  assert.ok(new Set(frame.video.pixels).size > 2, 'picture has background and sprite colors');
  assert.ok(new Set(frame.audio.samples).size > 1, 'tone is sounding');
});
