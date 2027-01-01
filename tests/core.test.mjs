import assert from 'node:assert/strict';
import test from 'node:test';

import { Chip8Core, chip8Declaration } from '../src/chip8-core.js';
import { keypadMaskToValues } from '../src/input.js';
import { coreWith, coreWithBytes, memoryByte, pixelAt, registers, stepMask, stepMasks, wordsToBytes } from './helpers.mjs';

test('core contract: mandatory subset declared and shaped as specd', () => {
  const declaration = chip8Declaration();
  assert.equal(declaration.identity.id, 'corebump.chip8');
  assert.ok(declaration.identity.version);
  assert.equal(declaration.system, 'CHIP-8');
  assert.equal(declaration.mediaFormats[0].loadAddress, 0x200);
  assert.equal(declaration.mediaFormats[0].maxSize, 3584);
  assert.equal(declaration.inputPorts[0].fields.length, 16);
  const provided = declaration.capabilities.provided;
  for (const id of [
    'core.declare', 'core.load-media', 'core.set-inputs', 'core.run-quantum',
    'core.emit-video-audio', 'core.persistent-storage-handshake',
    'core.snapshot-restore', 'core.determinism',
  ]) {
    const capability = provided.find((entry) => entry.id === id);
    assert.ok(capability, `mandatory capability declared: ${id}`);
    assert.equal(capability.mandatory, true);
    assert.equal(typeof capability.apiVersion, 'number');
  }
  assert.equal(declaration.persistentStorage.present, false);
  assert.equal(declaration.quantum.instructionBudget, 12);
  assert.equal(declaration.quantum.hz, 60);
  assert.equal(declaration.quirks.profile, 'vip');
  assert.deepEqual(declaration.quirks.values, {
    shift_source: 'vy',
    load_store_index: 'increment',
    jump_offset: 'v0',
    sprite_edges: 'wrap',
    logic_flag: 'reset',
    display_wait: 'quantum',
    index_add_flag: 'unchanged',
    key_wait: 'press_and_release',
  });
  assert.ok(declaration.accuracy.derivedTier);
  assert.equal(declaration.determinism.guaranteed, true);

  const core = new Chip8Core();
  assert.deepEqual(core.persistentStorageHandshake(), { present: false, bytes: null, dirty: false });
  core.loadMedia(wordsToBytes([0x1200]));
  core.setInputs('keypad', keypadMaskToValues(0));
  const frame = core.runQuantum();
  assert.equal(frame.video.width, 64);
  assert.equal(frame.video.height, 32);
  assert.equal(frame.video.pixels.length, 2048);
  assert.equal(frame.audio.sampleRate, 44100);
  assert.equal(frame.audio.channels, 1);
  assert.equal(frame.audio.samples.length, 735);
  assert.equal(frame.audio.toneActive, false);
  assert.throws(() => core.setInputs('gamepad', {}), /undeclared input port/);
  assert.throws(() => core.setInputs('keypad', { 'dpad.up': 1 }), /undeclared input field/);
});

test('load rejection leaves previous state untouched', () => {
  const core = coreWith([0x6007]);
  stepMask(core, 0);
  const before = core.stateHash();
  assert.throws(() => core.loadMedia(new Uint8Array(0)), /1 to 3584/);
  assert.throws(() => core.loadMedia(new Uint8Array(3585)), /1 to 3584/);
  assert.equal(core.stateHash(), before);
  assert.equal(registers(core)[0], 7);
});

test('arithmetic flags: carry, not-borrow, equality, flag written last', () => {
  // v0=200, v1=100, v0+=v1 -> 44 carry 1
  let core = coreWith([0x60c8, 0x6164, 0x8014]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 44);
  assert.equal(registers(core)[0xf], 1);
  // v0=10, v1=10, v0-=v1 -> 0, vf=1 (equality, no borrow)
  core = coreWith([0x600a, 0x610a, 0x8015]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 0);
  assert.equal(registers(core)[0xf], 1);
  // v0=5, v1=9, v0-=v1 -> 252, vf=0 (borrow)
  core = coreWith([0x6005, 0x6109, 0x8015]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 252);
  assert.equal(registers(core)[0xf], 0);
  // reversed subtract: v0=5, v1=9, v0 = v1 - v0 = 4, vf=1
  core = coreWith([0x6005, 0x6109, 0x8017]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 4);
  assert.equal(registers(core)[0xf], 1);
  // destination is vf: vf=200, v1=100, vf+=v1 -> flag (1) is final, not 44
  core = coreWith([0x6fc8, 0x6164, 0x8f14]);
  stepMask(core, 0);
  assert.equal(registers(core)[0xf], 1);
  // 7xnn never touches the flag
  core = coreWith([0x6f01, 0x60ff, 0x7002]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 1);
  assert.equal(registers(core)[0xf], 1);
});

test('logic ops reset vf under vip, written after the result', () => {
  const core = coreWith([0x6f01, 0x60f0, 0x610f, 0x8011]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 0xff);
  assert.equal(registers(core)[0xf], 0);
  // x is f: final value is the reset 0, not the or result
  const coreF = coreWith([0x6ff0, 0x610f, 0x8f11]);
  stepMask(coreF, 0);
  assert.equal(registers(coreF)[0xf], 0);
});

test('shift quirk vip: vy is the source, vy unchanged', () => {
  // v0=0, v1=0x85, v0 = v1 >> 1 = 0x42, vf = 1, v1 still 0x85
  let core = coreWith([0x6000, 0x6185, 0x8016]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 0x42);
  assert.equal(registers(core)[0xf], 1);
  assert.equal(registers(core)[1], 0x85);
  // v0 = v1 << 1 = 0x0a, vf = old msb = 1
  core = coreWith([0x6000, 0x6185, 0x801e]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 0x0a);
  assert.equal(registers(core)[0xf], 1);
  assert.equal(registers(core)[1], 0x85);
});

test('fx55/fx65 increment i by x+1 under vip, transfers wrap memory', () => {
  const core = coreWith([
    0x600a, 0x610b, 0x620c, // v0..v2
    0xa300, // i = 0x300
    0xf255, // store v0..v2, i becomes 0x303
    0x6000, 0x6100, 0x6200, // clear
    0xa300, // i = 0x300
    0xf265, // load v0..v2, i becomes 0x303
  ]);
  stepMask(core, 0);
  assert.deepEqual(registers(core).slice(0, 3), [0x0a, 0x0b, 0x0c]);
  assert.equal(core.getState().indexRegister, 0x303);
  assert.equal(memoryByte(core, 0x300), 0x0a);
  assert.equal(memoryByte(core, 0x302), 0x0c);
  // wrap: store v0..vf starting at 0xff8 writes last eight to 0x000..0x007
  const wrap = coreWith([0x6001, 0x6f02, 0xaff8, 0xff55]);
  stepMask(wrap, 0);
  assert.equal(memoryByte(wrap, 0xff8), 1);
  assert.equal(memoryByte(wrap, 0x007), 2);
});

test('jump offset uses v0 under vip; fx1e leaves vf unchanged past 0xfff', () => {
  // v0=2, jump to 0x204+v0 = 0x206; at 0x204 v1=1 (skipped), 0x206 v1=2
  const core = coreWith([0x6002, 0xb204, 0x6101, 0x6102]);
  stepMask(core, 0);
  assert.equal(registers(core)[1], 2);
  // i=0xfff, vf=1, v0=5, i+=v0 -> 0x1004 full 16 bits, vf unchanged
  const coreI = coreWith([0x6f01, 0x6005, 0xafff, 0xf01e]);
  stepMask(coreI, 0);
  assert.equal(coreI.getState().indexRegister, 0x1004);
  assert.equal(registers(coreI)[0xf], 1);
});

test('font address and decimal store', () => {
  // v0=0x1a -> digit a, i = 0x050 + 50 = 0x082; font a row 0 is 0xf0
  let core = coreWith([0x601a, 0xf029, 0xf165]);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 0xf0);
  // v0=237, store decimal at 0x300: 2,3,7; i unchanged by fx33
  core = coreWith([0x60ed, 0xa300, 0xf033]);
  stepMask(core, 0);
  assert.deepEqual([0x300, 0x301, 0x302].map((address) => memoryByte(core, address)), [2, 3, 7]);
  assert.equal(core.getState().indexRegister, 0x300);
});

test('sprite draw wraps past edges and reports collision on xor erase', () => {
  // sprite byte 0xff at 0x20c; draw at (60, 30) one row, then redraw same
  const words = [
    0x603c, // v0 = 60
    0x611e, // v1 = 30
    0xa20c, // i = sprite
    0xd011, // draw 1 row -> display wait stalls the quantum
    0xd011, // redraw -> collision, pixels off
    0x120a, // park (also appended by helper; explicit park keeps addresses)
  ];
  const bytes = new Uint8Array([...wordsToBytes(words), 0xff]);
  const core = coreWithBytes(bytes);
  stepMask(core, 0);
  for (const x of [60, 61, 62, 63, 0, 1, 2, 3]) {
    assert.equal(pixelAt(core, x, 30), 1, `wrapped pixel at x=${x}`);
  }
  assert.equal(registers(core)[0xf], 0);
  // display wait: second draw has not executed yet in the same quantum
  assert.equal(core.getState().programCounter, 0x208);
  stepMask(core, 0);
  for (const x of [60, 61, 62, 63, 0, 1, 2, 3]) {
    assert.equal(pixelAt(core, x, 30), 0, `erased pixel at x=${x}`);
  }
  assert.equal(registers(core)[0xf], 1);
  // coordinate reduction: vx=200 starts at x=8
  const coreMod = coreWithBytes(new Uint8Array([
    ...wordsToBytes([0x60c8, 0x6100, 0xa208, 0xd011]), 0x80,
  ]));
  stepMask(coreMod, 0);
  assert.equal(pixelAt(coreMod, 8, 0), 1);
  // n=0 draws nothing, vf=0, still stalls
  const coreZero = coreWith([0x6f01, 0x6000, 0x6100, 0xa200, 0xd010, 0x6207]);
  stepMask(coreZero, 0);
  assert.equal(registers(coreZero)[0xf], 0);
  assert.equal(registers(coreZero)[2], 0);
});

test('key skips test vx modulo 16 against the quantum mask', () => {
  // v0=0x1a tests key a; skip v1=1 when down
  const words = [0x601a, 0xe09e, 0x6101, 0x6202];
  let core = coreWith(words);
  stepMask(core, 1 << 0xa);
  assert.equal(registers(core)[1], 0);
  assert.equal(registers(core)[2], 2);
  core = coreWith(words);
  stepMask(core, 0);
  assert.equal(registers(core)[1], 1);
  // exa1 skips when up
  core = coreWith([0x6005, 0xe0a1, 0x6101, 0x6202]);
  stepMask(core, 0);
  assert.equal(registers(core)[1], 0);
  assert.equal(registers(core)[2], 2);
});

test('key wait: press-and-release, lowest key, timers tick while waiting', () => {
  // v1=3 delay set, then fx0a -> v0, then v2=9
  const core = coreWith([0x6103, 0xf115, 0xf00a, 0x6209]);
  stepMask(core, 0); // enters waiting-for-press, budget discarded
  assert.equal(core.getState().keyWait.phase, 'waiting-for-press');
  assert.equal(core.getState().delayTimer, 2);
  stepMask(core, (1 << 7) | (1 << 3)); // lowest down key 3 captured
  assert.equal(core.getState().keyWait.phase, 'waiting-for-release');
  assert.equal(core.getState().keyWait.capturedKey, 3);
  assert.equal(core.getState().delayTimer, 1);
  assert.equal(registers(core)[2], 0);
  stepMask(core, 1 << 3); // still held, still waiting
  assert.equal(core.getState().keyWait.phase, 'waiting-for-release');
  assert.equal(core.getState().delayTimer, 0);
  stepMask(core, 0); // released: completes, full budget runs v2=9
  assert.equal(registers(core)[0], 3);
  assert.equal(registers(core)[2], 9);
  assert.equal(core.getState().keyWait.phase, 'not-waiting');
  // key already held when fx0a executes is captured immediately
  const held = coreWith([0xf00a, 0x6209]);
  stepMask(held, 1 << 5);
  assert.equal(held.getState().keyWait.phase, 'waiting-for-release');
  assert.equal(held.getState().keyWait.capturedKey, 5);
  stepMask(held, 0);
  assert.equal(registers(held)[0], 5);
  assert.equal(registers(held)[2], 9);
});

test('timers tick at quantum end; sound timer 1 sounds one quantum', () => {
  // v0=1 delay, v1=1 sound, read delay into v2 same quantum
  const core = coreWith([0x6001, 0xf015, 0x6101, 0xf118, 0xf207]);
  const frame1 = stepMask(core, 0);
  assert.equal(registers(core)[2], 1);
  assert.equal(frame1.audio.toneActive, true);
  assert.ok(frame1.audio.samples.some((sample) => sample !== 0));
  assert.equal(core.getState().delayTimer, 0);
  assert.equal(core.getState().soundTimer, 0);
  const frame2 = stepMask(core, 0);
  assert.equal(frame2.audio.toneActive, false);
  assert.ok(frame2.audio.samples.every((sample) => sample === 0));
});

test('rng determinism: same seed same bytes, seed 0 remaps, cx00 advances', () => {
  const words = [0xc0ff, 0xc1ff, 0xc2ff, 0xc3ff];
  const first = coreWith(words, { seed: 12345 });
  const second = coreWith(words, { seed: 12345 });
  stepMask(first, 0);
  stepMask(second, 0);
  assert.deepEqual(registers(first).slice(0, 4), registers(second).slice(0, 4));
  assert.equal(first.getState().rngState, second.getState().rngState);
  const remapped = coreWith(words, { seed: 0 });
  const fallback = coreWith(words);
  stepMask(remapped, 0);
  stepMask(fallback, 0);
  assert.deepEqual(registers(remapped).slice(0, 4), registers(fallback).slice(0, 4));
  // cx00 stores 0 but advances the generator, changing the next random
  const masked = coreWith([0xc000, 0xc1ff], { seed: 999 });
  const unmasked = coreWith([0xc1ff], { seed: 999 });
  stepMask(masked, 0);
  stepMask(unmasked, 0);
  assert.equal(registers(masked)[0], 0);
  assert.notEqual(registers(masked)[1], registers(unmasked)[1]);
});

test('faults: invalid opcode, stack underflow, stack overflow freeze the machine', () => {
  let core = coreWith([0x8018]);
  const frame = stepMask(core, 0);
  assert.equal(frame.fault.code, 'invalid_opcode');
  assert.equal(frame.fault.pc, 0x200);
  assert.equal(frame.fault.opcode, 0x8018);
  assert.equal(core.getState().programCounter, 0x200);
  const frozenHash = core.stateHash();
  stepMasks(core, [0xffff, 0xffff]);
  // quantum index and last mask advance; everything else frozen
  const state = core.getState();
  assert.equal(state.quantumIndex, 3);
  assert.equal(state.fault.code, 'invalid_opcode');
  assert.notEqual(core.stateHash(), frozenHash);
  // other invalid patterns
  for (const word of [0x5011, 0x9011, 0xe09c, 0xf099, 0x8f1f]) {
    const invalid = coreWith([word]);
    stepMask(invalid, 0);
    assert.equal(invalid.getState().fault.code, 'invalid_opcode', `word ${word.toString(16)}`);
  }
  // 0nnn is a no-operation, not a fault
  core = coreWith([0x0123, 0x6007]);
  stepMask(core, 0);
  assert.equal(core.getState().fault.code, null);
  assert.equal(registers(core)[0], 7);
  // return at depth 0 underflows, pc unchanged
  core = coreWith([0x00ee]);
  stepMask(core, 0);
  assert.equal(core.getState().fault.code, 'stack_underflow');
  assert.equal(core.getState().programCounter, 0x200);
  // call self: 12 calls in quantum one, depth 16 then overflow in quantum two
  core = coreWithBytes(wordsToBytes([0x2200]));
  stepMask(core, 0);
  assert.equal(core.getState().stackDepth, 12);
  assert.equal(core.getState().fault.code, null);
  stepMask(core, 0);
  assert.equal(core.getState().fault.code, 'stack_overflow');
  assert.equal(core.getState().stackDepth, 16);
  // call/return round trip
  core = coreWith([0x2206, 0x6101, 0x1204, 0x6202, 0x00ee]);
  stepMask(core, 0);
  assert.equal(registers(core)[1], 1);
  assert.equal(registers(core)[2], 2);
  assert.equal(core.getState().stackDepth, 0);
});

test('instruction budget is 12 per quantum, unspent budget discarded', () => {
  // v0 increments in a 2-instruction loop: 6 increments per quantum
  const core = coreWithBytes(wordsToBytes([0x7001, 0x1200]));
  stepMask(core, 0);
  assert.equal(registers(core)[0], 6);
  stepMask(core, 0);
  assert.equal(registers(core)[0], 12);
});

test('snapshot header carries the full declared field set', () => {
  const core = coreWith([0x6001]);
  stepMask(core, 0);
  const snapshot = core.snapshot();
  for (const field of [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'quantumIndex',
    'inputManifestHash', 'stateSchemaVersion', 'behavioralSpecVersion',
    'completeness', 'privateExtension', 'timestamp', 'profile', 'quirks',
    'instructionBudget', 'fontBase', 'loadAddress', 'rngAlgorithm', 'seed',
  ]) {
    assert.ok(field in snapshot.header, `header field ${field}`);
  }
  assert.equal(snapshot.header.completeness, 'complete');
  assert.equal(snapshot.header.privateExtension, null);
  assert.equal(snapshot.state.executionPhase, 'boundary');
});
