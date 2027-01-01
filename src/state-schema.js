// universal chip-8 state schema, version 1: the behavioral spec's
// complete machine state enumeration made machine-readable.
//
// declared implementer choices (changing any of these is a schema
// version bump):
// - snapshot encoding: json object; memory and display are base64;
//   display pixels are packed one bit per pixel, row-major from the
//   top-left, most significant bit leftmost within each byte
//   (2048 pixels = 256 bytes, no padding bits).
// - fault code encoding: the strings stack_overflow, stack_underflow,
//   invalid_opcode, or null when not faulted.
// - program hash and state hash: sha-256 over canonical json
//   (recursively sorted keys). the state hash covers schema version,
//   quirk declarations, instruction budget, random algorithm
//   identifier, and the full mutable state; it excludes the timestamp
//   and core identity/version.
// - quantum index is a json number, exact up to 2^53 - 1.
// - snapshots are taken and restored only at quantum boundaries;
//   executionPhase carries the single canonical boundary value and
//   remainingBudget is canonically the full budget. a snapshot whose
//   phase is not the boundary value is rejected.
// - completeness: complete, no core-private extension. the header
//   carries a labeled privateExtension section whose value is null.

import { base64ToBytes, bytesToBase64, canonicalHashHex } from './hash.js';

export const STATE_SCHEMA_VERSION = 1;
export const BEHAVIORAL_SPEC_VERSION = 1;
export const RNG_ALGORITHM_ID = 'xorshift32-13-17-5-msb-v1';
export const FAULT_CODES = ['stack_overflow', 'stack_underflow', 'invalid_opcode'];
export const KEY_WAIT_PHASES = ['not-waiting', 'waiting-for-press', 'waiting-for-release'];

export const STATE_SCHEMA = {
  id: 'corebump.chip8.state',
  version: STATE_SCHEMA_VERSION,
  behavioralSpecVersion: BEHAVIORAL_SPEC_VERSION,
  encoding: 'json-base64-v1',
  hashAlgorithm: 'sha256-canonical-json-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'quantumIndex',
    'inputManifestHash', 'stateSchemaVersion', 'behavioralSpecVersion',
    'completeness', 'privateExtension', 'timestamp', 'profile',
    'quirks', 'instructionBudget', 'fontBase', 'loadAddress',
    'rngAlgorithm', 'seed',
  ],
  stateFields: [
    { path: 'loaded', type: 'boolean' },
    { path: 'memory', type: 'bytes', length: 4096, encoding: 'base64' },
    { path: 'registers', type: 'byte-array', length: 16, note: 'v0 to vf in register order' },
    { path: 'indexRegister', type: 'integer', min: 0, max: 65535, note: 'full 16 bits, not masked' },
    { path: 'programCounter', type: 'integer', min: 0, max: 4095 },
    { path: 'stack', type: 'address-array', length: 16, min: 0, max: 4095, note: 'slots at or above stackDepth are canonically zero' },
    { path: 'stackDepth', type: 'integer', min: 0, max: 16 },
    { path: 'delayTimer', type: 'integer', min: 0, max: 255 },
    { path: 'soundTimer', type: 'integer', min: 0, max: 255 },
    { path: 'display', type: 'pixels', width: 64, height: 32, encoding: 'base64-packed-bits-row-major-msb-first', length: 256 },
    { path: 'rngState', type: 'integer', min: 1, max: 4294967295, note: 'current generator state, nonzero, not the seed' },
    { path: 'quantumIndex', type: 'integer', min: 0, note: 'quanta completed; json number exact to 2^53 - 1' },
    { path: 'keyWait.phase', type: 'enum', values: KEY_WAIT_PHASES },
    { path: 'keyWait.destination', type: 'integer', min: 0, max: 15, note: 'canonically 0 when not waiting' },
    { path: 'keyWait.capturedKey', type: 'integer', min: 0, max: 15, note: 'meaningful only in waiting-for-release; canonically 0 otherwise' },
    { path: 'lastInputMask', type: 'integer', min: 0, max: 65535 },
    { path: 'fault.code', type: 'enum-or-null', values: [...FAULT_CODES, null] },
    { path: 'fault.pc', type: 'integer', min: 0, max: 4095, note: 'canonically 0 when not faulted' },
    { path: 'fault.opcode', type: 'integer', min: 0, max: 65535, note: 'canonically 0 when not faulted' },
    { path: 'executionPhase', type: 'enum', values: ['boundary'] },
    { path: 'remainingBudget', type: 'integer', note: 'canonically the full instruction budget at a boundary' },
  ],
  canonicalization: [
    'stack slots at or above stackDepth are zero',
    'keyWait destination and capturedKey are zero when not waiting; capturedKey is zero unless waiting-for-release',
    'fault pc and opcode are zero when not faulted',
    'display packing has no padding bits (2048 pixels in 256 bytes)',
    'non-canonical snapshots are rejected without mutation',
  ],
  derivedNotState: [
    'tone-active per quantum (derived from soundTimer and fault)',
    'audio waveform phase (absent by design; samples are a deterministic function of configuration, tone flag, and quantum index)',
    'display-dirty flags, wall-clock time, rendering choices, physical control mapping, shell library data',
  ],
};

export function packDisplayPixels(pixels) {
  const packed = new Uint8Array(256);
  for (let index = 0; index < 2048; index += 1) {
    if (pixels[index]) packed[index >> 3] |= 0x80 >> (index & 7);
  }
  return packed;
}

export function unpackDisplayPixels(packed) {
  const pixels = new Uint8Array(2048);
  for (let index = 0; index < 2048; index += 1) {
    pixels[index] = (packed[index >> 3] >> (7 - (index & 7))) & 1;
  }
  return pixels;
}

// internal machine state (typed arrays) -> canonical encoded state
// (plain json values). canonical zeroing is applied here.
export function encodeMachineState(state, instructionBudget) {
  const waiting = state.keyWait.phase !== 'not-waiting';
  const faulted = state.fault !== null;
  return {
    loaded: state.loaded,
    memory: bytesToBase64(state.memory),
    registers: [...state.registers],
    indexRegister: state.indexRegister,
    programCounter: state.programCounter,
    stack: [...state.stack].map((slot, index) => (index < state.stackDepth ? slot : 0)),
    stackDepth: state.stackDepth,
    delayTimer: state.delayTimer,
    soundTimer: state.soundTimer,
    display: bytesToBase64(packDisplayPixels(state.display)),
    rngState: state.rngState >>> 0,
    quantumIndex: state.quantumIndex,
    keyWait: {
      phase: state.keyWait.phase,
      destination: waiting ? state.keyWait.destination : 0,
      capturedKey: state.keyWait.phase === 'waiting-for-release' ? state.keyWait.capturedKey : 0,
    },
    lastInputMask: state.lastInputMask,
    fault: {
      code: faulted ? state.fault.code : null,
      pc: faulted ? state.fault.pc : 0,
      opcode: faulted ? state.fault.opcode : 0,
    },
    executionPhase: 'boundary',
    remainingBudget: instructionBudget,
  };
}

function requireInteger(value, min, max, path) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return value;
}

// canonical encoded state -> internal machine state. validates every
// range and canonicalization rule; throws before any mutation happens
// in the caller.
export function decodeMachineState(encoded, instructionBudget) {
  if (encoded === null || typeof encoded !== 'object') {
    throw new Error('snapshot state must be an object');
  }
  if (typeof encoded.loaded !== 'boolean') {
    throw new Error('snapshot field out of range: loaded');
  }
  const memory = base64ToBytes(encoded.memory);
  if (memory.length !== 4096) throw new Error('snapshot field out of range: memory');
  if (!Array.isArray(encoded.registers) || encoded.registers.length !== 16) {
    throw new Error('snapshot field out of range: registers');
  }
  const registers = Uint8Array.from(encoded.registers.map(
    (value, index) => requireInteger(value, 0, 255, `registers[${index}]`),
  ));
  if (!Array.isArray(encoded.stack) || encoded.stack.length !== 16) {
    throw new Error('snapshot field out of range: stack');
  }
  const stackDepth = requireInteger(encoded.stackDepth, 0, 16, 'stackDepth');
  const stack = new Uint16Array(16);
  encoded.stack.forEach((value, index) => {
    stack[index] = requireInteger(value, 0, 4095, `stack[${index}]`);
    if (index >= stackDepth && stack[index] !== 0) {
      throw new Error('snapshot is not canonical: unused stack slot is nonzero');
    }
  });
  const packedDisplay = base64ToBytes(encoded.display);
  if (packedDisplay.length !== 256) throw new Error('snapshot field out of range: display');

  const keyWait = encoded.keyWait ?? {};
  if (!KEY_WAIT_PHASES.includes(keyWait.phase)) {
    throw new Error('snapshot field out of range: keyWait.phase');
  }
  const destination = requireInteger(keyWait.destination, 0, 15, 'keyWait.destination');
  const capturedKey = requireInteger(keyWait.capturedKey, 0, 15, 'keyWait.capturedKey');
  if (keyWait.phase === 'not-waiting' && (destination !== 0 || capturedKey !== 0)) {
    throw new Error('snapshot is not canonical: keyWait fields nonzero while not waiting');
  }
  if (keyWait.phase === 'waiting-for-press' && capturedKey !== 0) {
    throw new Error('snapshot is not canonical: capturedKey nonzero while waiting for press');
  }

  const fault = encoded.fault ?? {};
  if (fault.code !== null && !FAULT_CODES.includes(fault.code)) {
    throw new Error('snapshot field out of range: fault.code');
  }
  const faultPc = requireInteger(fault.pc, 0, 4095, 'fault.pc');
  const faultOpcode = requireInteger(fault.opcode, 0, 65535, 'fault.opcode');
  if (fault.code === null && (faultPc !== 0 || faultOpcode !== 0)) {
    throw new Error('snapshot is not canonical: fault fields nonzero while not faulted');
  }

  if (encoded.executionPhase !== 'boundary') {
    throw new Error('snapshot phase is not a quantum boundary; mid-quantum snapshots are not supported');
  }
  if (encoded.remainingBudget !== instructionBudget) {
    throw new Error('snapshot remainingBudget is not the canonical full budget');
  }

  return {
    loaded: encoded.loaded,
    memory,
    registers,
    indexRegister: requireInteger(encoded.indexRegister, 0, 65535, 'indexRegister'),
    programCounter: requireInteger(encoded.programCounter, 0, 4095, 'programCounter'),
    stack,
    stackDepth,
    delayTimer: requireInteger(encoded.delayTimer, 0, 255, 'delayTimer'),
    soundTimer: requireInteger(encoded.soundTimer, 0, 255, 'soundTimer'),
    display: unpackDisplayPixels(packedDisplay),
    rngState: requireInteger(encoded.rngState, 1, 4294967295, 'rngState'),
    quantumIndex: requireInteger(encoded.quantumIndex, 0, Number.MAX_SAFE_INTEGER, 'quantumIndex'),
    keyWait: { phase: keyWait.phase, destination, capturedKey },
    lastInputMask: requireInteger(encoded.lastInputMask, 0, 65535, 'lastInputMask'),
    fault: fault.code === null ? null : { code: fault.code, pc: faultPc, opcode: faultOpcode },
  };
}

export function computeStateHash({ quirks, instructionBudget, encodedState }) {
  return canonicalHashHex({
    stateSchemaVersion: STATE_SCHEMA_VERSION,
    quirks,
    instructionBudget,
    rngAlgorithm: RNG_ALGORITHM_ID,
    state: encodedState,
  });
}
