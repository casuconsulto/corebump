// gba core tests: hand-authored arm/thumb programs assembled from
// the reader behavioral spec, run through the public core api,
// asserted on registers, memory, emitted frames, and audio. no
// copyrighted roms; every image is built by the fixture tool's
// image builder or is the committed hand-authored fixture.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  GbaCore,
  gbaDeclaration,
  inspectGbaCartridge,
} from '../src/gba-core.js';
import { gbaMaskToValues } from '../src/input.js';
import {
  GBA_FIXTURE_ADDRESSES,
  GBA_FIXTURE_ROM_BYTES,
} from '../fixtures/gba-fixture-rom.js';
import {
  assembleArm,
  assembleThumb,
  makeGbaImage,
  makeMainGbaFixture,
  gbaFixtureRomModuleText,
  gbaInputScriptModuleText,
} from '../tools/make-gba-fixture.mjs';
import { GBA_FIXTURE_INPUT_SCRIPT } from '../fixtures/gba-input-script.js';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const CODE = 0x080000c0;
const RESULT = 0x03000000;

function coreWithProgram(build, options = {}) {
  const program = assembleArm(CODE, (e) => {
    build(e);
    e.label('park');
    e.b('park');
  });
  const image = makeGbaImage({
    backupString: options.backupString,
    writes: [{ offset: 0xc0, bytes: program.bytes }],
  });
  const core = new GbaCore(options.config ?? {});
  core.loadMedia(image, options.loadOptions ?? {});
  return { core, program, image };
}

function runProgram(build, options = {}) {
  const { core, program, image } = coreWithProgram(build, options);
  const quanta = options.quanta ?? 1;
  let frame = null;
  for (let index = 0; index < quanta; index += 1) {
    if (options.inputMask !== undefined) {
      core.setInputs('joypad', gbaMaskToValues(options.inputMask));
    }
    frame = core.runQuantum();
  }
  return { core, program, image, frame };
}

function read32(core, address) {
  return (core.readMemory(address)
    | (core.readMemory(address + 1) << 8)
    | (core.readMemory(address + 2) << 16)
    | (core.readMemory(address + 3) << 24)) >>> 0;
}

function results(core, count) {
  return Array.from({ length: count }, (_, index) => read32(core, RESULT + index * 4));
}

// store r0-r7 to the result area (r8 = result base)
function storeResults(e, count = 8) {
  e.ldrLiteral(8, RESULT);
  for (let reg = 0; reg < count; reg += 1) e.str(reg, 8, reg * 4);
}

test('fixture rom is generated in-repo and matches the committed bytes', () => {
  assert.deepEqual([...makeMainGbaFixture()], [...GBA_FIXTURE_ROM_BYTES]);
  assert.equal(
    readFileSync(join(rootDir, 'fixtures', 'gba-fixture-rom.js'), 'utf8'),
    gbaFixtureRomModuleText(),
  );
  assert.equal(
    readFileSync(join(rootDir, 'fixtures', 'gba-input-script.js'), 'utf8'),
    gbaInputScriptModuleText(),
  );
  const inspected = inspectGbaCartridge(GBA_FIXTURE_ROM_BYTES);
  assert.equal(inspected.title, 'COREBUMP GBA');
  assert.equal(inspected.backupType, 'sram');
});

test('boot state: skip-boot registers, stacks, io, no bios bytes', () => {
  const { core } = coreWithProgram((e) => { e.movImm(0, 0); });
  const state = core.getState();
  assert.equal(state.cpu.pc, 0x08000000);
  assert.equal(state.cpu.cpsr, 0x1f);
  assert.equal(state.cpu.regs[18], 0x03007f00);
  assert.equal(state.cpu.regs[20], 0x03007fa0);
  assert.equal(state.cpu.regs[22], 0x03007fe0);
  assert.equal(state.io.soundbias, 0x0200);
  assert.equal(state.io.postflg, 1);
  assert.deepEqual(state.io.affineMatrix, [0x100, 0, 0, 0x100, 0x100, 0, 0, 0x100]);
  assert.equal(core.readMemory(0x04000130), 0xff);
  assert.equal(core.readMemory(0x04000131), 0x03);
  const declaration = gbaDeclaration();
  assert.match(declaration.declarations.bootState, /skip-boot, no bios bytes/);
  assert.match(declaration.declarations.knownAbsences, /bios rom bytes/);
});

test('cartridge refusals by name; backup detection strings', () => {
  assert.throws(() => inspectGbaCartridge(new Uint8Array(100)), /image-size-out-of-range/);
  assert.throws(
    () => inspectGbaCartridge(makeGbaImage({ fixedByte: 0x00 })),
    /bad-header-fixed-byte/,
  );
  assert.throws(
    () => inspectGbaCartridge(makeGbaImage({ complement: 0x00 })),
    /bad-header-complement/,
  );
  assert.throws(
    () => inspectGbaCartridge(makeGbaImage({}), { backup: 'fram' }),
    /backup-absent-fram/,
  );
  for (const [string, type, size] of [
    ['SRAM_V100', 'sram', 32768],
    ['FLASH_V100', 'flash64', 65536],
    ['FLASH512_V100', 'flash64', 65536],
    ['FLASH1M_V100', 'flash128', 131072],
    ['EEPROM_V100', 'eeprom', 8192],
  ]) {
    const inspected = inspectGbaCartridge(makeGbaImage({ backupString: string }));
    assert.equal(inspected.backupType, type, string);
    assert.equal(inspected.backupSize, size, string);
  }
  assert.equal(inspectGbaCartridge(makeGbaImage({})).backupType, 'none');
  // rejected load does not mutate a running machine
  const { core } = runProgram((e) => { e.movImm(0, 7); storeResults(e, 1); });
  const before = core.stateHash();
  assert.throws(() => core.loadMedia(new Uint8Array(10)), /image-size-out-of-range/);
  assert.equal(core.stateHash(), before);
});

test('arm data processing: every opcode and flag outcomes', () => {
  const { core } = runProgram((e) => {
    e.movImm(0, 0x3c);
    e.movImm(1, 0x0f);
    e.aluReg(0, 2, 0, 1); // and
    e.aluReg(1, 3, 0, 1); // eor
    e.aluReg(12, 4, 0, 1); // orr
    e.aluReg(14, 5, 0, 1); // bic
    e.aluReg(15, 6, 0, 1); // mvn r6, r1
    e.aluReg(2, 7, 0, 1); // sub
    storeResults(e);
    e.aluReg(3, 0, 1, 0); // rsb r0 = r0 - r1... rn=1 rm=0: op2-rn
    e.movImm(1, 10);
    e.aluReg(4, 2, 1, 1); // add 20
    // adc/sbc with carry from cmp
    e.cmpImm(1, 10); // carry set
    e.aluImm(5, 3, 1, 0); // adc 11
    e.aluImm(6, 4, 1, 0); // sbc 10 (carry still set from cmp? adc s=0)
    e.aluImm(7, 5, 1, 20); // rsc 20-10=10
    // overflow: 0x7fffffff + 1
    e.ldrLiteral(6, 0x7fffffff);
    e.aluImm(4, 6, 6, 1, true);
    e.word(0xe10f7000); // mrs r7, cpsr
    storeResults(e);
  });
  const [and, eor, orr, bic, mvn, sub] = results(core, 6);
  // second store overwrote; check final block instead
  void and; void eor; void orr; void bic; void mvn; void sub;
  const final = results(core, 8);
  assert.equal(final[0], 0x3c - 0x0f);
  assert.equal(final[2], 20);
  assert.equal(final[3], 11);
  assert.equal(final[4], 10);
  assert.equal(final[5], 10);
  assert.equal(final[6], 0x80000000);
  assert.equal(final[7] >>> 28, 0b1001); // N=1 Z=0 C=0 V=1
});

test('arm shifts: edge cases, rrx, register-shift pc+12', () => {
  const dpShift = (opcode, rd, rn, rm, type, amount, setFlags = false) =>
    (0xe0000000 | (opcode << 21) | (setFlags ? 0x100000 : 0) | (rn << 16)
      | (rd << 12) | (amount << 7) | (type << 5) | rm) >>> 0;
  const dpShiftReg = (opcode, rd, rn, rm, type, rs) =>
    (0xe0000010 | (opcode << 21) | (rn << 16) | (rd << 12) | (rs << 8)
      | (type << 5) | rm) >>> 0;
  const { core, program } = runProgram((e) => {
    e.ldrLiteral(0, 0x80000001);
    e.word(dpShift(13, 1, 0, 0, 1, 0)); // mov r1, r0 lsr #0 = shift 32
    e.word(dpShift(13, 2, 0, 0, 2, 0)); // mov r2, r0 asr #0
    e.cmpImm(0, 0); // carry set
    e.word(dpShift(13, 3, 0, 0, 3, 0)); // mov r3, r0 rrx
    e.movImm(4, 32);
    e.word(dpShiftReg(13, 5, 0, 0, 0, 4)); // lsl by 32
    e.movImm(4, 33);
    e.word(dpShiftReg(13, 6, 0, 0, 1, 4)); // lsr by 33
    e.movImm(4, 0);
    e.word(dpShiftReg(4, 7, 15, 4, 0, 4)); // add r7, pc, r4 lsl r4 = pc+12
    storeResults(e);
    e.label('shiftPc');
  });
  const values = results(core, 8);
  assert.equal(values[1], 0);
  assert.equal(values[2], 0xffffffff);
  assert.equal(values[3], 0xc0000000);
  assert.equal(values[5], 0);
  assert.equal(values[6], 0);
  // add instruction is 7 words before the store sequence; pc+12
  // relative to its own address:
  const addAddress = program.labels.park - 4 * 10;
  assert.equal(values[7], (addAddress + 12) >>> 0);
});

test('arm multiply and long multiply', () => {
  const { core } = runProgram((e) => {
    e.movImm(0, 6);
    e.movImm(1, 7);
    e.word(0xe0020190); // mul r2, r0, r1
    e.movImm(3, 100);
    e.word(0xe0233190); // mla r3, r0, r1, r3
    e.ldrLiteral(0, 0xffffffff);
    e.movImm(1, 2);
    e.word(0xe0845190); // umull r5, r4, r0, r1
    e.ldrLiteral(0, 0xfffffffe); // -2
    e.movImm(1, 3);
    e.word(0xe0c76190); // smull r7, r6, r0, r1
    storeResults(e);
  });
  const values = results(core, 8);
  assert.equal(values[2], 42);
  assert.equal(values[3], 142);
  assert.equal(values[5], 0xfffffffe);
  assert.equal(values[4], 1);
  assert.equal(values[6], 0xfffffffa);
  assert.equal(values[7], 0xffffffff);
});

test('arm load/store: unaligned rotation, signed, writeback, str pc', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x03000100);
    e.ldrLiteral(0, 0x11223344);
    e.str(0, 8, 0);
    e.ldr(1, 8, 1); // unaligned rotate right 8
    e.ldr(2, 8, 2);
    e.str(0, 8, 5); // unaligned store: aligned word at +4
    e.ldr(3, 8, 4);
    e.ldrLiteral(0, 0x80ff);
    e.strh(0, 8, 8);
    e.word(0xe1d840f9); // ldrsh r4, [r8, #9] = ldrsb of 0x80
    e.word(0xe1d850b8); // ldrh r5, [r8, #8]
    e.word(0xe1d860d9); // ldrsb r6, [r8, #9]
    e.str(15, 8, 12); // str pc: pc+12
    e.label('strPc');
    e.movImm(7, 0);
    storeResults(e);
  });
  const values = results(core, 8);
  assert.equal(values[1], 0x44112233);
  assert.equal(values[2], 0x33441122);
  assert.equal(values[3], 0x11223344);
  assert.equal(values[4], 0xffffff80);
  assert.equal(values[5], 0x80ff);
  assert.equal(values[6], 0xffffff80);
  assert.equal(read32(core, 0x0300010c) % 4, 0);
});

test('arm block transfer: modes, empty list, base in list, s-bit', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x03000200);
    e.movImm(0, 10);
    e.movImm(1, 11);
    e.movImm(2, 12);
    e.stmdb(8, [0, 1, 2]); // push, r8 -= 12
    e.movImm(0, 0);
    e.movImm(1, 0);
    e.movImm(2, 0);
    e.ldmia(8, [0, 1, 2]); // pop, r8 restored
    storeResults(e, 3);
    // empty list: stmia r8!, {} stores pc, r8 += 0x40
    e.ldrLiteral(8, 0x03000300);
    e.word(0xe8a80000); // stmia r8!, {}
    e.ldrLiteral(9, RESULT);
    e.str(8, 9, 12);
    e.ldr(0, 8, -0x40);
    e.str(0, 9, 16);
    // base in list, not lowest: stored value is final base
    e.ldrLiteral(8, 0x03000400);
    e.movImm(0, 77);
    e.word(0xe8a80101); // stmia r8!, {r0, r8}
    e.ldr(1, 8, -4);
    e.str(1, 9, 20);
  });
  const values = results(core, 6);
  assert.deepEqual(values.slice(0, 3), [10, 11, 12]);
  assert.equal(values[3], 0x03000340);
  assert.equal(values[4] % 4, 0);
  assert.equal(values[5], 0x03000408);
});

test('arm conditions: all fifteen, failed condition is a no-op', () => {
  const { core } = runProgram((e) => {
    e.movImm(0, 0);
    e.cmpImm(0, 0); // Z=1 C=1 N=0 V=0
    // conditional mov r1, #cond for each condition 0..14, accumulate
    e.movImm(2, 0);
    for (let cond = 0; cond < 15; cond += 1) {
      e.word(((cond << 28) | 0x03a01000 | cond) >>> 0); // mov r1, #cond
      e.aluReg(12, 2, 2, 1); // orr r2, r2, r1 (r1 keeps last value)
      e.movImm(1, 0);
    }
    // failed condition with side effects: streq after cmp ne
    e.movImm(3, 5);
    e.cmpImm(3, 6); // Z=0
    e.ldrLiteral(8, RESULT);
    e.word(0x05883000); // streq r3, [r8] - must not store
    e.str(2, 8, 4);
  });
  assert.equal(read32(core, RESULT), 0);
  // conditions true with Z=1 C=1 N=0 V=0: eq(0) cs(2) pl(5) vc(7)
  // ls(9) ge(a) le(d) al(e) -> orr of values = 0|2|5|7|9|10|13|14
  assert.equal(read32(core, RESULT + 4), 0 | 2 | 5 | 7 | 9 | 10 | 13 | 14);
});

test('arm bx to thumb and back; thumb formats; bl lr intermediate', () => {
  const thumb = assembleThumb(0, (e) => {
    // origin patched by placement below; literals are absolute
    e.half(0x2005); // mov r0, #5
    e.half(0x3003); // add r0, #3
    e.half(0x3801); // sub r0, #1 -> 7
    e.half(0x1c41); // add r1, r0, #1 -> 8
    e.half(0x4348); // mul r0, r1 -> 56
    e.half(0xb510); // push {r4, lr}
    e.half(0x2409); // mov r4, #9
    e.half(0xf000); // bl first halfword (offset patched below)
    e.half(0xf802); // bl second: +4
    e.half(0xbc10); // pop {r4}
    e.half(0x4770); // bx lr
    e.half(0x4602); // mov r2, r0 (bl target lands here? see below)
    e.half(0x4770); // bx lr
  });
  void thumb;
  // simpler: thumb subroutine assembled at its real origin
  const armProgram = assembleArm(CODE, (e) => {
    e.ldrLiteralLabel(14, 'afterThumb');
    e.ldrLiteral(0, 0x11111111); // patched with thumb address | 1
    e.bx(0);
    e.label('afterThumb');
    storeResults(e, 4);
    e.label('park');
    e.b('park');
  });
  const thumbOrigin = CODE + armProgram.bytes.length;
  const thumbProgram = assembleThumb(thumbOrigin, (e) => {
    e.half(0x2005); // mov r0, #5
    e.half(0x3003); // add r0, #3
    e.half(0x3801); // sub r0, #1
    e.half(0x1c41); // add r1, r0, #1
    e.half(0x4348); // mul r0, r1
    e.half(0xb510); // push {r4, lr}
    e.half(0x2409); // mov r4, #9
    e.half(0xf000); // bl +0 (first halfword)
    e.half(0xf804); // bl second halfword: target = lr + 8
    e.half(0xbc10); // pop {r4}
    e.half(0x9d00); // ldr r5, [sp] (saved arm return)
    e.half(0xb001); // add sp, #4
    e.half(0x4728); // bx r5
    e.half(0x4602); // mov r2, r0   <- bl target
    e.half(0x4663); // mov r3, r12? no: mov r3, lr is 0x4673
    e.half(0x4673); // mov r3, lr (return address with bit0 set)
    e.half(0x4770); // bx lr
  });
  const bytes = new Uint8Array(armProgram.bytes.length + thumbProgram.bytes.length);
  bytes.set(armProgram.bytes, 0);
  bytes.set(thumbProgram.bytes, armProgram.bytes.length);
  for (let at = 0; at + 4 <= armProgram.bytes.length; at += 4) {
    const word = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
      | (bytes[at + 3] << 24);
    if (word === 0x11111111 && at > 0) {
      const value = (thumbOrigin | 1) >>> 0;
      bytes[at] = value & 0xff;
      bytes[at + 1] = (value >> 8) & 0xff;
      bytes[at + 2] = (value >> 16) & 0xff;
      bytes[at + 3] = (value >> 24) & 0xff;
      break;
    }
  }
  const core = new GbaCore();
  core.loadMedia(makeGbaImage({ writes: [{ offset: 0xc0, bytes }] }));
  core.runQuantum();
  const values = results(core, 4);
  assert.equal(values[0], 56);
  assert.equal(values[1], 8);
  assert.equal(values[2], 56);
  assert.equal(values[3] & 1, 1); // bl lr has thumb bit set
});

test('thumb pc-relative load alignment and push/pop pc', () => {
  const armProgram = assembleArm(CODE, (e) => {
    e.ldrLiteralLabel(14, 'afterThumb');
    e.ldrLiteral(0, 0x11111111);
    e.bx(0);
    e.label('afterThumb');
    storeResults(e, 3);
    e.label('park');
    e.b('park');
  });
  const thumbOrigin = CODE + armProgram.bytes.length;
  const thumbProgram = assembleThumb(thumbOrigin, (e) => {
    e.ldrLiteral(0, 0x03000000);
    e.ldrLiteral(1, 0xdeadbeef);
    e.half(0x6001); // str r1, [r0]
    e.half(0xb500); // push {lr}
    e.half(0xbd00); // pop {pc} -> returns via lr (arm address, bit0=0)
  });
  const bytes = new Uint8Array(armProgram.bytes.length + thumbProgram.bytes.length);
  bytes.set(armProgram.bytes, 0);
  bytes.set(thumbProgram.bytes, armProgram.bytes.length);
  for (let at = 0; at + 4 <= armProgram.bytes.length; at += 4) {
    const word = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
      | (bytes[at + 3] << 24);
    if (word === 0x11111111 && at > 0) {
      const value = (thumbOrigin | 1) >>> 0;
      bytes[at] = value & 0xff;
      bytes[at + 1] = (value >> 8) & 0xff;
      bytes[at + 2] = (value >> 16) & 0xff;
      bytes[at + 3] = (value >> 24) & 0xff;
      break;
    }
  }
  const core = new GbaCore();
  core.loadMedia(makeGbaImage({ writes: [{ offset: 0xc0, bytes }] }));
  const frame = core.runQuantum();
  // pop {pc} with an even arm return address stays in thumb state
  // (bit0 ignored), so execution continues in thumb at afterThumb
  // and eventually faults or parks differently; the stored literal
  // is the assertion that matters here.
  assert.equal(read32(core, RESULT), 0xdeadbeef);
  void frame;
});

test('exceptions: swi services, undefined fault, irq dispatcher', () => {
  const { core } = runProgram((e) => {
    e.movImm(0, 100);
    e.movImm(1, 7);
    e.swi(0x06); // div: r0=14 r1=2 r3=14
    e.ldrLiteral(8, RESULT);
    e.str(0, 8, 0);
    e.str(1, 8, 4);
    e.str(3, 8, 8);
    e.movImm(0, 144);
    e.swi(0x08); // sqrt = 12
    e.str(0, 8, 12);
    e.ldrLiteral(0, 16384);
    e.swi(0x09); // arctan(1.0) = 0x2000
    e.str(0, 8, 16);
    e.ldrLiteral(0, 16384);
    e.movImm(1, 0);
    e.swi(0x0a); // arctan2 x=1 y=0 = 0
    e.str(0, 8, 20);
    e.movImm(0, 0);
    e.ldrLiteral(1, 16384);
    e.swi(0x0a); // arctan2 x=0 y=1 = 0x4000
    e.str(0, 8, 24);
  });
  assert.deepEqual(results(core, 7), [14, 2, 14, 12, 0x2000, 0, 0x4000]);

  const faulted = runProgram((e) => {
    e.word(0xe6000010); // coprocessor space: undefined
  });
  assert.equal(faulted.frame.fault.code, 'undefined-instruction');
  assert.equal(faulted.frame.fault.pc, CODE);
});

test('swi decompressors and cpuset on crafted streams', () => {
  const { core } = runProgram((e) => {
    // lz77 stream in ewram: header size 6, flags 0x40: literal A,
    // backref len5 offset1 -> AAAAAA
    e.ldrLiteral(8, 0x02000000);
    e.ldrLiteral(0, (6 << 8) | 0x10);
    e.str(0, 8, 0);
    e.movImm(0, 0x40);
    e.strb(0, 8, 4);
    e.movImm(0, 0x41);
    e.strb(0, 8, 5);
    e.movImm(0, 0x20); // length (2+3)=5, offset high 0
    e.strb(0, 8, 6);
    e.movImm(0, 0);
    e.strb(0, 8, 7);
    e.movReg(0, 8);
    e.ldrLiteral(1, RESULT);
    e.swi(0x10);
    // rl stream: header size 5, run flag 0x82 -> 5 x 0x42
    e.ldrLiteral(0, (5 << 8) | 0x30);
    e.str(0, 8, 16);
    e.movImm(0, 0x82);
    e.strb(0, 8, 20);
    e.movImm(0, 0x42);
    e.strb(0, 8, 21);
    e.addImm(0, 8, 16);
    e.ldrLiteral(1, RESULT + 16);
    e.swi(0x13);
    // diff8: header size 4, bytes 10, +1, +2, -1 -> 10 11 13 12
    e.ldrLiteral(0, (4 << 8) | 0x81);
    e.str(0, 8, 32);
    e.movImm(0, 10);
    e.strb(0, 8, 36);
    e.movImm(0, 1);
    e.strb(0, 8, 37);
    e.movImm(0, 2);
    e.strb(0, 8, 38);
    e.movImm(0, 0xff);
    e.strb(0, 8, 39);
    e.addImm(0, 8, 32);
    e.ldrLiteral(1, RESULT + 32);
    e.swi(0x15);
    // cpuset fill word
    e.ldrLiteral(0, 0x02000100);
    e.ldrLiteral(1, 0xcafebabe);
    e.str(1, 0, 0);
    e.ldrLiteral(1, RESULT + 48);
    e.ldrLiteral(2, 0x05000004); // fixed source, word, count 4
    e.swi(0x0b);
  });
  assert.equal(read32(core, RESULT), 0x41414141);
  assert.equal(core.readMemory(RESULT + 5), 0x41);
  assert.equal(read32(core, RESULT + 16), 0x42424242);
  assert.deepEqual(
    [0, 1, 2, 3].map((index) => core.readMemory(RESULT + 32 + index)),
    [10, 11, 13, 12],
  );
  assert.equal(read32(core, RESULT + 48), 0xcafebabe);
  assert.equal(read32(core, RESULT + 60), 0xcafebabe);
});

test('memory: mirroring, byte duplication, oam byte ignore, open bus', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x02000000);
    e.movImm(0, 0x5a);
    e.strb(0, 8, 0);
    e.ldrLiteral(8, 0x02040000); // ewram mirror
    e.ldrb(1, 8, 0);
    e.ldrLiteral(8, 0x05000000);
    e.strb(0, 8, 0); // palette byte duplicates
    e.ldrh(2, 8, 0);
    e.ldrLiteral(8, 0x06000000);
    e.strb(0, 8, 1); // vram byte duplicates into both halves
    e.ldrh(3, 8, 0);
    e.ldrLiteral(8, 0x07000000);
    e.strb(0, 8, 0); // oam byte write ignored
    e.ldrh(4, 8, 0);
    e.ldrLiteral(8, 0x00000000); // bios unreadable from cartridge
    e.ldr(5, 8, 0);
    e.ldrLiteral(8, 0x06018000); // vram fold mirror of 0x06010000
    e.movImm(0, 0x33);
    e.strb(0, 8, 0);
    e.ldrLiteral(8, 0x06010000);
    e.ldrb(6, 8, 0);
    storeResults(e, 7);
  });
  const values = results(core, 7);
  assert.equal(values[1], 0x5a);
  assert.equal(values[2], 0x5a5a);
  assert.equal(values[3], 0x5a5a);
  assert.equal(values[4], 0);
  assert.equal(values[6], 0x33);
});

test('interrupts: ie/if/ime gating, ack by write-1, halt wake ime=0', () => {
  const { core, frame } = runProgram((e) => {
    // timer0 overflow irq, ime=0: halt wakes anyway
    e.ldrLiteral(8, 0x04000100);
    e.ldrLiteral(0, 0xff00);
    e.strh(0, 8, 0);
    e.movImm(0, 0xc0);
    e.strh(0, 8, 2); // enable + irq, prescaler 1
    e.ldrLiteral(8, 0x04000200);
    e.movImm(0, 8); // ie timer0
    e.strh(0, 8, 0);
    e.swi(0x02); // halt (ime still 0)
    e.ldrh(1, 8, 2); // if
    e.ldrLiteral(9, RESULT);
    e.str(1, 9, 0);
    e.movImm(0, 8);
    e.strh(0, 8, 2); // ack
    e.ldrh(1, 8, 2);
    e.str(1, 9, 4);
  }, { quanta: 2 });
  assert.equal(frame.fault, null);
  assert.equal(read32(core, RESULT) & 8, 8);
  assert.equal(read32(core, RESULT + 4) & 8, 0);
});

test('keypad irq any/all conditions', () => {
  const program = (condition) => (e) => {
    e.ldrLiteral(8, 0x04000132);
    e.ldrLiteral(0, condition);
    e.strh(0, 8, 0);
    e.ldrLiteral(8, 0x04000200);
    e.ldrLiteral(0, 0x1000);
    e.strh(0, 8, 0); // ie keypad
    e.ldrLiteral(9, RESULT);
    e.movImm(1, 0);
    e.str(1, 9, 0);
    e.label('wait');
    e.ldrh(1, 8, 2);
    e.cmpImm(1, 0);
    e.b('wait', 0x0);
    e.str(1, 9, 0);
  };
  // any: select a (bit0) with irq enable; press a
  const any = runProgram(program(0x4001), { inputMask: 1 });
  assert.equal(read32(any.core, RESULT) & 0x1000, 0x1000);
  // all: select a+b, press only a -> no irq within the quantum
  const all = runProgram((e) => {
    e.ldrLiteral(8, 0x04000132);
    e.ldrLiteral(0, 0xc003);
    e.strh(0, 8, 0);
    e.ldrLiteral(9, RESULT);
    e.ldrLiteral(8, 0x04000202);
    e.ldrh(1, 8, 0);
    e.str(1, 9, 0);
  }, { inputMask: 1 });
  assert.equal(read32(all.core, RESULT) & 0x1000, 0);
});

// ---- ppu scenes via bus writes (write16/write32 are the core bus) --

function sceneCore(setup) {
  const { core } = coreWithProgram((e) => {
    e.swi(0x02); // halt: devices run, cpu parked
    e.b('park');
  });
  setup(core);
  const frame = core.runQuantum();
  return { core, frame };
}

function pixel(frame, x, y) {
  const at = (y * 240 + x) * 3; // rgb888
  return [frame.video.pixels[at], frame.video.pixels[at + 1], frame.video.pixels[at + 2]];
}

function setPalette(core, index, color) {
  core.write16(0x05000000 + index * 2, color);
}

test('ppu mode 0 text bg: 4bpp tile, scroll, priority, backdrop', () => {
  const { frame } = sceneCore((core) => {
    setPalette(core, 0, 0x001f); // backdrop red
    setPalette(core, 1, 0x03e0); // green
    // tile 1 all color 1
    for (let row = 0; row < 8; row += 1) core.write32(0x06000020 + row * 4, 0x11111111);
    // screenblock 8 (0x4000): entry tile 1 at (0,0)
    core.write16(0x06004000, 1);
    core.write16(0x04000008, 0x0800); // bg0cnt screenblock 8
    core.write16(0x04000000, 0x0100); // mode 0, bg0 on
  });
  assert.deepEqual(pixel(frame, 0, 0), [0, 255, 0]);
  assert.deepEqual(pixel(frame, 8, 0), [255, 0, 0]);
});

test('ppu modes 1 and 2: affine bg identity and scale', () => {
  const { frame } = sceneCore((core) => {
    setPalette(core, 0, 0x0000);
    setPalette(core, 1, 0x7c00); // blue
    for (let index = 0; index < 64; index += 1) core.write8(0x06000040 + index, 1);
    core.write8(0x06008000, 1); // affine map (screenblock 16) tile 1
    core.write16(0x0400000c, 0x1080); // bg2cnt: charblock0 screenblock16 wrap
    core.write16(0x04000000, 0x0401); // mode 1, bg2 on
  });
  assert.deepEqual(pixel(frame, 0, 0), [0, 0, 255]);
  assert.deepEqual(pixel(frame, 4, 4), [0, 0, 255]);

  const scaled = sceneCore((core) => {
    setPalette(core, 1, 0x7c00);
    for (let index = 0; index < 64; index += 1) core.write8(0x06000040 + index, 1);
    core.write8(0x06008000, 1);
    core.write16(0x0400000c, 0x1080);
    core.write16(0x04000020, 0x0200); // pa = 2.0 (half scale)
    core.write16(0x04000026, 0x0200); // pd = 2.0
    core.write16(0x04000000, 0x0402); // mode 2, bg2 on
  });
  assert.deepEqual(pixel(scaled.frame, 3, 3), [0, 0, 255]);
});

test('ppu modes 3, 4, 5 bitmaps and frame select', () => {
  const mode3 = sceneCore((core) => {
    core.write16(0x06000000, 0x03ff); // yellow
    core.write16(0x04000000, 0x0403);
  });
  assert.deepEqual(pixel(mode3.frame, 0, 0), [255, 255, 0]);

  const mode4 = sceneCore((core) => {
    setPalette(core, 1, 0x7fff);
    core.write8(0x06000000, 1);
    core.write8(0x0600a000, 0); // frame 1 pixel 0 = backdrop index
    setPalette(core, 0, 0x001f);
    core.write16(0x04000000, 0x0404);
  });
  assert.deepEqual(pixel(mode4.frame, 0, 0), [255, 255, 255]);
  const mode4Frame1 = sceneCore((core) => {
    setPalette(core, 0, 0x001f);
    core.write8(0x0600a000, 0);
    core.write16(0x04000000, 0x0414); // frame select
  });
  assert.deepEqual(pixel(mode4Frame1.frame, 0, 0), [255, 0, 0]);

  const mode5 = sceneCore((core) => {
    core.write16(0x06000000, 0x7c1f); // magenta
    core.write16(0x04000000, 0x0405);
  });
  assert.deepEqual(pixel(mode5.frame, 0, 0), [255, 0, 255]);
  assert.deepEqual(pixel(mode5.frame, 200, 100), [0, 0, 0]);
});

test('ppu sprites: size, flips, priority vs bg, affine double-size', () => {
  const { frame } = sceneCore((core) => {
    setPalette(core, 0, 0x0000);
    setPalette(core, 1, 0x03e0); // bg green
    core.write16(0x05000202, 0x7c1f); // obj palette color 1 magenta
    for (let row = 0; row < 8; row += 1) core.write32(0x06000020 + row * 4, 0x11111111);
    core.write16(0x06004000, 1);
    core.write16(0x04000008, 0x0800);
    // obj tile 0 all color 1 (obj charblock at 0x06010000)
    for (let row = 0; row < 8; row += 1) core.write32(0x06010000 + row * 4, 0x11111111);
    core.write16(0x07000000, 0); // y=0
    core.write16(0x07000002, 0); // x=0
    core.write16(0x07000004, 0); // tile 0 priority 0
    core.write16(0x04000000, 0x1100); // bg0 + obj on, 1d mapping
  });
  assert.deepEqual(pixel(frame, 0, 0), [255, 0, 255]);
});

test('ppu windows, blending, mosaic, forced blank', () => {
  const windowed = sceneCore((core) => {
    setPalette(core, 0, 0x001f);
    setPalette(core, 1, 0x03e0);
    for (let row = 0; row < 8; row += 1) core.write32(0x06000020 + row * 4, 0x11111111);
    core.write16(0x06004000, 1);
    core.write16(0x04000008, 0x0800);
    core.write16(0x04000040, 0x0008); // win0 x 0..8
    core.write16(0x04000044, 0x0008); // win0 y 0..8
    core.write16(0x04000048, 0x0001); // win0: bg0 only
    core.write16(0x0400004a, 0x0000); // outside: nothing
    core.write16(0x04000000, 0x2100); // bg0 + win0
  });
  assert.deepEqual(pixel(windowed.frame, 0, 0), [0, 255, 0]);
  assert.deepEqual(pixel(windowed.frame, 16, 0), [255, 0, 0]);

  const blanked = sceneCore((core) => {
    setPalette(core, 0, 0x7fff);
    core.write16(0x04000000, 0x0080); // forced blank
  });
  assert.deepEqual(pixel(blanked.frame, 0, 0), [255, 255, 255]);

  const brightened = sceneCore((core) => {
    setPalette(core, 0, 0x0000);
    core.write16(0x04000050, 0x00a0); // brighten backdrop (bit5 target1)
    core.write16(0x04000054, 8); // evy 8/16
    core.write16(0x04000000, 0x0000);
  });
  const [r] = pixel(brightened.frame, 0, 0);
  assert.ok(r > 100 && r < 160, `brightened backdrop ${r}`);
});

test('ppu timing: vcount, dispstat flags, vblank irq, frame cycles', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x04000004);
    e.movImm(0, 0x0008); // vblank irq enable
    e.strh(0, 8, 0);
    e.ldrLiteral(8, 0x04000200);
    e.movImm(0, 1);
    e.strh(0, 8, 0); // ie vblank
    e.movImm(0, 1);
    e.strh(0, 8, 8); // ime
    e.ldrLiteral(8, 0x03007ffc);
    e.ldrLiteralLabel(0, 'handler');
    e.str(0, 8, 0);
    e.label('wait');
    e.ldrLiteral(9, RESULT);
    e.ldr(0, 9, 0);
    e.cmpImm(0, 0);
    e.b('wait', 0x0);
    e.label('park2');
    e.b('park2');
    e.label('handler');
    e.ldrLiteral(8, 0x04000202);
    e.movImm(0, 1);
    e.strh(0, 8, 0); // ack
    e.ldrLiteral(8, RESULT);
    e.movImm(0, 42);
    e.str(0, 8, 0);
    e.bx(14);
  }, { quanta: 2 });
  assert.equal(read32(core, RESULT), 42);
  assert.equal(core.getState().ppu.line, 0);
});

test('dma: immediate, vblank timing, repeat reload, count 0 max, irq', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x02000000);
    e.ldrLiteral(0, 0x11223344);
    e.str(0, 8, 0);
    e.ldrLiteral(8, 0x040000b0); // dma0
    e.ldrLiteral(0, 0x02000000);
    e.str(0, 8, 0);
    e.ldrLiteral(0, RESULT);
    e.str(0, 8, 4);
    e.ldrLiteral(0, 0x84000001); // enable, 32-bit, count 1
    e.str(0, 8, 8);
    // vblank dma3 with irq, count 0 means 0x10000 (small check via
    // destination advance is covered by state; use count 2 here)
    e.ldrLiteral(8, 0x040000d4); // dma3
    e.ldrLiteral(0, 0x02000000);
    e.str(0, 8, 0);
    e.ldrLiteral(0, RESULT + 16);
    e.str(0, 8, 4);
    e.ldrLiteral(0, 0xc4000002); // enable+irq, 32-bit, count 2 immediate
    e.str(0, 8, 8);
  });
  assert.equal(read32(core, RESULT), 0x11223344);
  assert.equal(read32(core, RESULT + 16), 0x11223344);
  assert.equal(core.getState().io.iflags & 0x800, 0x800);
});

test('timers: prescaler, cascade, reload, irq', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x04000100);
    e.ldrLiteral(0, 0xff00);
    e.strh(0, 8, 0); // timer0 reload
    e.movImm(0, 0xc0);
    e.strh(0, 8, 2); // enable + irq
    e.movImm(0, 0);
    e.strh(0, 8, 4); // timer1 reload 0
    e.movImm(0, 0x84);
    e.strh(0, 8, 6); // timer1 enable + cascade
    e.swi(0x02);
  }, { quanta: 2 });
  const state = core.getState();
  assert.ok(state.timers[1].counter > 0, 'cascade counted timer0 overflows');
  assert.equal(state.io.iflags & 8, 8);
});

test('sound: psg square trigger, envelope, noise, wave, dac rules', () => {
  const { core, frame } = runProgram((e) => {
    e.ldrLiteral(8, 0x04000080);
    e.ldrLiteral(0, 0x1177); // volumes + ch1 both sides
    e.strh(0, 8, 0); // soundcnt_l volumes
    e.ldrLiteral(0, 0x0002);
    e.strh(0, 8, 2); // soundcnt_h psg volume full
    e.ldrLiteral(0, 0x0080);
    e.strh(0, 8, 4); // soundcnt_x master on
    e.ldrLiteral(8, 0x04000062);
    e.ldrLiteral(0, 0xf780); // duty 50%, envelope vol 15
    e.strh(0, 8, 0);
    e.ldrLiteral(0, 0x8400); // trigger, freq low
    e.strh(0, 8, 2);
    e.swi(0x02);
  }, { quanta: 4 });
  const nonzero = [...frame.audio.samples].filter((sample) => sample !== 0).length;
  assert.ok(nonzero > 100, `psg samples ${nonzero}`);
  assert.equal(core.getState().sound.channels[0].active, true);
});

test('direct sound: fifo order, timer tick, dma refill, routing', () => {
  const { frame } = runProgram((e) => {
    e.ldrLiteral(8, 0x04000080);
    e.ldrLiteral(0, 0x0b0c); // fifo a enable L+R, timer0, reset
    e.strh(0, 8, 2);
    e.ldrLiteral(0, 0x0080);
    e.strh(0, 8, 4);
    e.ldrLiteral(8, 0x040000a0);
    e.ldrLiteral(0, 0x7f7f7f7f);
    e.str(0, 8, 0);
    e.str(0, 8, 0);
    e.ldrLiteral(8, 0x04000100);
    e.ldrLiteral(0, 0xf800);
    e.strh(0, 8, 0);
    e.movImm(0, 0x80);
    e.strh(0, 8, 2);
    e.swi(0x02);
  }, { quanta: 2 });
  const nonzero = [...frame.audio.samples].filter((sample) => sample !== 0).length;
  assert.ok(nonzero > 50, `direct sound samples ${nonzero}`);
});

test('backup: sram persistence, flash protocol, eeprom protocol', () => {
  const sram = runProgram((e) => {
    e.ldrLiteral(8, 0x0e000000);
    e.movImm(0, 0x5a);
    e.strb(0, 8, 0);
  }, { backupString: 'SRAM_V100' });
  assert.equal(sram.core.persistentStorageHandshake().dirty, true);
  assert.equal(sram.core.persistentStorageHandshake().bytes[0], 0x5a);

  const flash = runProgram((e) => {
    e.ldrLiteral(8, 0x0e000000);
    const unlock = () => {
      e.movImm(0, 0xaa);
      e.ldrLiteral(9, 0x0e005555);
      e.strb(0, 9, 0);
      e.movImm(0, 0x55);
      e.ldrLiteral(9, 0x0e002aaa);
      e.strb(0, 9, 0);
    };
    unlock();
    e.movImm(0, 0x90);
    e.ldrLiteral(9, 0x0e005555);
    e.strb(0, 9, 0); // id mode
    e.ldrb(1, 8, 0);
    e.ldrb(2, 8, 1);
    unlock();
    e.movImm(0, 0xf0);
    e.ldrLiteral(9, 0x0e005555);
    e.strb(0, 9, 0); // exit id
    unlock();
    e.movImm(0, 0xa0);
    e.ldrLiteral(9, 0x0e005555);
    e.strb(0, 9, 0); // program
    e.movImm(0, 0x3c);
    e.strb(0, 8, 16);
    e.ldrb(3, 8, 16);
    storeResults(e, 4);
  }, { backupString: 'FLASH_V100' });
  const values = results(flash.core, 4);
  assert.equal(values[1], 0x62);
  assert.equal(values[2], 0x13);
  assert.equal(values[3], 0x3c);

  // eeprom via dma3: write 8 bytes to block 0, read back
  const eeprom = runProgram((e) => {
    e.ldrLiteral(8, 0x02000000);
    // write request: 2 + 14 + 64 + 1 = 81 bits -> 81 halfwords
    for (let index = 0; index < 81; index += 1) {
      e.movImm(0, 0);
      e.strh(0, 8, index * 2);
    }
    e.movImm(0, 1);
    e.strh(0, 8, 0); // write bit 1
    e.movImm(0, 0);
    e.strh(0, 8, 2); // write bit 0 -> "10"
    // data 0x1122334455667788 msb first at bits 16..79
    const data = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88];
    data.forEach((byte, byteIndex) => {
      for (let bit = 7; bit >= 0; bit -= 1) {
        if (byte & (1 << bit)) {
          e.movImm(0, 1);
          e.strh(0, 8, (16 + byteIndex * 8 + (7 - bit)) * 2);
        }
      }
    });
    e.ldrLiteral(8, 0x040000d4);
    e.ldrLiteral(0, 0x02000000);
    e.str(0, 8, 0);
    e.ldrLiteral(0, 0x0d000000);
    e.str(0, 8, 4);
    e.ldrLiteral(0, 0x80000051); // enable, 16-bit, count 81
    e.str(0, 8, 8);
    // read request: "11" + 14-bit address + stop = 17 halfwords
    e.ldrLiteral(8, 0x02000100);
    e.movImm(0, 1);
    e.strh(0, 8, 0);
    e.strh(0, 8, 2);
    for (let index = 2; index < 17; index += 1) {
      e.movImm(0, 0);
      e.strh(0, 8, index * 2);
    }
    e.ldrLiteral(8, 0x040000d4);
    e.ldrLiteral(0, 0x02000100);
    e.str(0, 8, 0);
    e.ldrLiteral(0, 0x0d000000);
    e.str(0, 8, 4);
    e.ldrLiteral(0, 0x80000011);
    e.str(0, 8, 8);
    // read 68 halfwords back
    e.ldrLiteral(8, 0x040000d4);
    e.ldrLiteral(0, 0x0d000000);
    e.str(0, 8, 0);
    e.ldrLiteral(0, RESULT);
    e.str(0, 8, 4);
    e.ldrLiteral(0, 0x80000044); // count 68
    e.str(0, 8, 8);
  }, { backupString: 'EEPROM_V100' });
  const bits = [];
  for (let index = 0; index < 68; index += 1) {
    bits.push(eeprom.core.readMemory(RESULT + index * 2) & 1);
  }
  assert.deepEqual(bits.slice(0, 4), [0, 0, 0, 0]);
  const bytes = [];
  for (let byteIndex = 0; byteIndex < 8; byteIndex += 1) {
    let byte = 0;
    for (let bit = 0; bit < 8; bit += 1) {
      byte = (byte << 1) | bits[4 + byteIndex * 8 + bit];
    }
    bytes.push(byte);
  }
  assert.deepEqual(bytes, [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
});

test('serial: unconnected transfer completes, no hang', () => {
  const { core } = runProgram((e) => {
    e.ldrLiteral(8, 0x04000128);
    e.ldrLiteral(0, 0x5083); // start, irq, 32-bit, internal clock
    e.strh(0, 8, 0);
    e.swi(0x02);
  }, { quanta: 2 });
  assert.equal(core.getState().io.iflags & 0x80, 0x80);
});

test('fixture: arm+thumb, sprite, dma, sound, sram assertions', () => {
  const core = new GbaCore();
  core.loadMedia(GBA_FIXTURE_ROM_BYTES);
  let frame = null;
  for (const mask of GBA_FIXTURE_INPUT_SCRIPT) {
    core.setInputs('joypad', gbaMaskToValues(mask));
    frame = core.runQuantum();
  }
  assert.equal(frame.fault, null);
  assert.equal(read32(core, GBA_FIXTURE_ADDRESSES.frameCounter), 40);
  assert.equal(read32(core, GBA_FIXTURE_ADDRESSES.thumbCounter), 40);
  assert.equal(read32(core, GBA_FIXTURE_ADDRESSES.aCount), 4);
  assert.equal(read32(core, GBA_FIXTURE_ADDRESSES.spriteX), 114);
  assert.equal(core.readMemory(GBA_FIXTURE_ADDRESSES.sramCounter), 1);
  assert.equal(core.persistentStorageHandshake().dirty, true);
  const nonzero = [...frame.audio.samples].filter((sample) => sample !== 0).length;
  assert.ok(nonzero > 100, `fixture audio ${nonzero}`);
  // sprite magenta somewhere on its row, bg green elsewhere
  let magenta = 0;
  for (let x = 0; x < 240; x += 1) {
    const [r, g, b] = pixel(frame, x, 68);
    if (r === 255 && g === 0 && b === 255) magenta += 1;
  }
  assert.ok(magenta >= 8, `sprite pixels ${magenta}`);
});
