// universal nes (ntsc) state schema, version 1: the reader
// behavioral spec's complete machine state enumeration
// (docs/nes-behavioral-spec.md) made machine-readable. the
// human-readable twin is docs/nes-state-schema.md; they version
// together with the spec.
//
// declared implementer choices (changing any is a schema version
// bump):
// - snapshot encoding: json object { header, state }; large byte
//   regions are base64. the canonical byte encoding the spec requires
//   (fixed field order, fixed widths, little-endian integers,
//   booleans as 0/1 bytes, masked/mirrored canonical forms) is built
//   by encodeNesCanonicalBytes and is what the state hash covers and
//   what round-trip byte equality is checked against.
// - fault encoding: { code: 'unofficial-opcode', opcode, pc } or null.
// - cartridge hash and state hash: sha-256. the state hash covers
//   schema version, cartridge configuration (rom hash, mapper, sizes,
//   battery, four-screen), and the canonical state bytes; it excludes
//   the timestamp and core identity/version, so a second core
//   restoring the same snapshot can be checked for identical
//   continuation by hash.
// - snapshots are quantum-boundary only. the boundary phase is not
//   scanline 0 dot 0: an instruction (or dma halt) straddling the
//   quantum boundary completes whole and its overshoot dots are
//   carried phase, so scanline/dot at a boundary sit within the
//   first instruction's worth of dots of frame start, or further when
//   a dma halt straddled. scanline, dot, and frame parity are state.
// - framePixels carries the in-progress frame: visible scanlines
//   already rendered into the frame the next quantum will emit
//   (nonzero only when a straddling dma halt rendered lines of the
//   next frame before the boundary; canonically zero elsewhere in
//   the buffer because the buffer is zeroed at frame wrap and the
//   completed frame is emitted and discarded at the quantum end).
// - three fields extend the spec enumeration where the spec text
//   requires state it does not list, declared here and in the schema
//   doc, not private extensions: apu.enableBits (the spec claims
//   channel enables are derivable from length counters, but a
//   length-load write must know whether the channel is enabled while
//   its length counter is still 0, so the enable bits are real
//   state; logged as a spec defect), resetPendingCycles (a reset
//   event recorded at a quantum boundary charges its 7 cycles into
//   the next quantum, so the queued charge is state until consumed),
//   and inputMasks (the last input frame's per-port masks, so a
//   strobe held high across a boundary and a restore-continue
//   without a fresh setInputs see the same held frame).
// - mapper state is the union tagged by mapper number: fields for
//   other mappers are absent from the encoding, not zeroed filler,
//   and decode rejects fields that do not belong to the cartridge's
//   mapper.
// - completeness: complete, no core-private extension. non-canonical
//   encodings (out-of-range fields, unmasked bits, palette mirrors
//   disagreeing with their sources, unknown fields) are rejected,
//   never normalized, per the spec canonical-form rule.

import { base64ToBytes, bytesToBase64, sha256Hex, utf8Bytes } from './hash.js';

export const NES_STATE_SCHEMA_VERSION = 1;
export const NES_BEHAVIORAL_SPEC_VERSION = 1;
export const NES_FAULT_CODES = ['unofficial-opcode'];
export const NES_AUDIO_SAMPLE_RATE = 48000;
export const NES_AUDIO_MAPPING_ID = 'nes-nonlinear-dac-approx-unipolar-int16-v1';
export const NES_CPU_CLOCK_HZ = 21477272 / 12;
export const NES_FRAME_DOTS = 89342;
export const NES_VIDEO_WIDTH = 256;
export const NES_VIDEO_HEIGHT = 240;

export const NES_MAPPER_STATE_FIELDS = {
  0: [],
  1: ['shiftValue', 'shiftCount', 'control', 'chrBank0', 'chrBank1', 'prgBank'],
  2: ['bank'],
  3: ['chrBank'],
  4: [
    'bankSelect', 'regs', 'mirroring', 'prgRamControl',
    'irqLatch', 'irqCounter', 'irqReload', 'irqEnable', 'irqFlag',
  ],
  7: ['bank', 'page'],
  6: ['latch','latchMode','protect','mirrorType','bankMode','mode4500','prgRegs','sharedChr','chrRegs','ntRegs','irqCounter','irqCounting','irqFlag','scratch'],
  17: ['latch','latchMode','protect','mirrorType','bankMode','mode4500','prgRegs','sharedChr','chrRegs','ntRegs','irqCounter','irqCounting','irqFlag','scratch'],
  11: ['prgBank','chrBank'], 15: ['mode','data'],
  34: ['prgBank','chrBank0','chrBank1'], 66: ['prgBank','chrBank'],
  71: ['bank','singleActive','singlePage'], 79: ['prgBank','chrBank'],
  113: ['mirror','prgBank','chrBank'],
};

export const NES_STATE_SCHEMA = {
  id: 'corebump.nes.state',
  version: NES_STATE_SCHEMA_VERSION,
  behavioralSpecVersion: NES_BEHAVIORAL_SPEC_VERSION,
  encoding: 'json-base64-v1',
  canonicalEncoding: 'fixed field order, fixed widths, little-endian integers, booleans as 0/1 bytes, arrays at declared lengths, masked/mirrored canonical forms (palette mirrors, oam attribute mask $e3, normalized p); see encodeNesCanonicalBytes',
  hashAlgorithm: 'sha256-canonical-bytes-v1',
  cartridgeHashAlgorithm: 'sha256-rom-bytes-hex-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  audioSampleRate: NES_AUDIO_SAMPLE_RATE,
  audioMapping: NES_AUDIO_MAPPING_ID,
  sampleAccumulator: 'integer phase; add 48000*12 per cpu cycle, emit and subtract 21477272 at threshold (cpu clock is master/12 exactly)',
  pixelEncoding: 'one 6-bit palette index per byte, row-major 256 by 240, in-progress frame only',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'mapper', 'mapperName',
    'prgRomSize', 'chrRomSize', 'chrRam', 'prgRamSize', 'battery',
    'fourScreen', 'quantumIndex', 'inputManifestHash',
    'stateSchemaVersion', 'behavioralSpecVersion', 'completeness',
    'privateExtension', 'timestamp', 'audioSampleRate', 'audioMapping',
    'snapshotPhase',
  ],
  stateFields: [
    { path: 'loaded', type: 'boolean' },
    { path: 'quantumIndex', type: 'integer', min: 0 },
    { path: 'totalCpuCycles', type: 'integer', min: 0, note: 'parity and apu phase derive from it' },
    { path: 'scanline', type: 'integer', min: 0, max: 261 },
    { path: 'dot', type: 'integer', min: 0, max: 340 },
    { path: 'frameParity', type: 'integer', min: 0, max: 1, note: '0 even frame, 1 odd frame (odd-frame dot skip)' },
    { path: 'resetPendingCycles', type: 'integer', min: 0, max: 7, note: 'declared schema field: queued reset charge, canonically 0 or 7' },
    { path: 'cpu', type: 'object', note: 'a x y sp pc bytes/word, normalized p (bit 5 set, bit 4 clear), pendingNmi, fault' },
    { path: 'ram', type: 'bytes', length: 2048, encoding: 'base64' },
    { path: 'prgRam', type: 'bytes', encoding: 'base64', note: 'length is the declared prg ram size: 0 or 8192' },
    { path: 'persistentDirty', type: 'boolean' },
    { path: 'inputMasks', type: 'array', note: 'two per-port button masks in shift order; declared schema field' },
    { path: 'controllers', type: 'object', note: 'strobe level, per-port latched bits and read position 0-8 saturating' },
    { path: 'ppu', type: 'object', note: 'control, mask, status flags, oam address, loopy v/t/x/w, read buffer' },
    { path: 'oam', type: 'bytes', length: 256, encoding: 'base64', note: 'attribute bytes masked with $e3 canonical' },
    { path: 'palette', type: 'bytes', length: 32, encoding: 'base64', note: '6-bit entries; mirror entries equal their sources canonical' },
    { path: 'nametable', type: 'bytes', length: 4096, encoding: 'base64', note: 'pages c/d zero unless four-screen' },
    { path: 'chrRam', type: 'bytes', encoding: 'base64', note: '8192 when the cartridge has chr ram, else 0' },
    { path: 'framePixels', type: 'bytes', length: 61440, encoding: 'base64', note: 'in-progress frame; lines not yet rendered canonically zero' },
    { path: 'apu', type: 'object', note: 'enableBits (declared schema field), pulses x2, triangle, noise, dmc, frame counter, sample phase' },
    { path: 'mapper', type: 'object', note: 'union tagged by cartridge mapper number; other mappers fields absent' },
  ],
  derivedNotState: [
    'emitted frame pixels and audio samples (outputs)',
    'bank window mappings (derived from mapper registers and rom)',
    'irq line level (derived from apu frame, dmc, and mapper irq flags)',
    'cartridge configuration (re-derived from the rom; the rom hash check makes that safe)',
    'shell pacing and persistent-storage flush bookkeeping',
  ],
};

function schemaError(message) {
  const error = new Error(message);
  error.code = 'state-schema';
  return error;
}

function checkKeys(object, expected, path) {
  if (object === null || typeof object !== 'object' || Array.isArray(object)) {
    throw schemaError(`state field ${path} must be an object`);
  }
  for (const key of Object.keys(object)) {
    if (!expected.includes(key)) {
      throw schemaError(`state field ${path}.${key} is not in the schema (no unlabeled extension)`);
    }
  }
  for (const key of expected) {
    if (!(key in object)) {
      throw schemaError(`state field ${path}.${key} is missing`);
    }
  }
}

function checkInt(value, min, max, path) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw schemaError(`state field ${path} must be an integer ${min}..${max}, got ${value}`);
  }
  return value;
}

function checkBool(value, path) {
  if (typeof value !== 'boolean') {
    throw schemaError(`state field ${path} must be a boolean, got ${typeof value}`);
  }
  return value;
}

function decodeBytesField(value, length, path) {
  if (typeof value !== 'string') {
    throw schemaError(`state field ${path} must be a base64 string`);
  }
  let bytes;
  try {
    bytes = base64ToBytes(value);
  } catch {
    throw schemaError(`state field ${path} is not valid base64`);
  }
  if (bytes.length !== length) {
    throw schemaError(`state field ${path} must be ${length} bytes, got ${bytes.length}`);
  }
  // canonical base64: re-encoding must reproduce the input exactly.
  if (bytesToBase64(bytes) !== value) {
    throw schemaError(`state field ${path} is not canonical base64`);
  }
  return bytes;
}

const PULSE_FIELDS = [
  'duty', 'halt', 'constant', 'volume', 'sweepEnable', 'sweepPeriod',
  'sweepNegate', 'sweepShift', 'period', 'timer', 'dutyStep', 'length',
  'envStart', 'envDivider', 'envDecay', 'sweepDivider', 'sweepReload',
];

function encodePulse(pulse) {
  const out = {};
  for (const field of PULSE_FIELDS) out[field] = pulse[field];
  return out;
}

function decodePulse(encoded, path) {
  checkKeys(encoded, PULSE_FIELDS, path);
  return {
    duty: checkInt(encoded.duty, 0, 3, `${path}.duty`),
    halt: checkBool(encoded.halt, `${path}.halt`),
    constant: checkBool(encoded.constant, `${path}.constant`),
    volume: checkInt(encoded.volume, 0, 15, `${path}.volume`),
    sweepEnable: checkBool(encoded.sweepEnable, `${path}.sweepEnable`),
    sweepPeriod: checkInt(encoded.sweepPeriod, 0, 7, `${path}.sweepPeriod`),
    sweepNegate: checkBool(encoded.sweepNegate, `${path}.sweepNegate`),
    sweepShift: checkInt(encoded.sweepShift, 0, 7, `${path}.sweepShift`),
    period: checkInt(encoded.period, 0, 2047, `${path}.period`),
    timer: checkInt(encoded.timer, 0, 2047, `${path}.timer`),
    dutyStep: checkInt(encoded.dutyStep, 0, 7, `${path}.dutyStep`),
    length: checkInt(encoded.length, 0, 254, `${path}.length`),
    envStart: checkBool(encoded.envStart, `${path}.envStart`),
    envDivider: checkInt(encoded.envDivider, 0, 15, `${path}.envDivider`),
    envDecay: checkInt(encoded.envDecay, 0, 15, `${path}.envDecay`),
    sweepDivider: checkInt(encoded.sweepDivider, 0, 7, `${path}.sweepDivider`),
    sweepReload: checkBool(encoded.sweepReload, `${path}.sweepReload`),
  };
}

export function defaultMapperState(mapper) {
  switch (mapper) {
    case 1:
      return {
        shiftValue: 0, shiftCount: 0, control: 0x0c,
        chrBank0: 0, chrBank1: 0, prgBank: 0,
      };
    case 2:
      return { bank: 0 };
    case 3:
      return { chrBank: 0 };
    case 4:
      return {
        bankSelect: 0, regs: [0, 0, 0, 0, 0, 0, 0, 0], mirroring: 0,
        prgRamControl: 0x80, irqLatch: 0, irqCounter: 0,
        irqReload: false, irqEnable: false, irqFlag: false,
      };
    case 7:
      return { bank: 0, page: 0 };
    case 6: case 17:
      return { latch:0,latchMode:1,protect:true,mirrorType:3,bankMode:0,mode4500:mapper===6?0x42:0x47,prgRegs:[0,0,0,0],sharedChr:0,chrRegs:[0,1,2,3,4,5,6,7],ntRegs:[8,9,10,11],irqCounter:0,irqCounting:false,irqFlag:false,scratch:new Uint8Array(4096) };
    case 11: case 66: case 79: return {prgBank:0,chrBank:0};
    case 15: return {mode:0,data:0};
    case 34: return {prgBank:0,chrBank0:0,chrBank1:0};
    case 71: return {bank:0,singleActive:false,singlePage:0};
    case 113: return {mirror:0,prgBank:0,chrBank:0};
    default:
      return {};
  }
}

function encodeMapper(mapperState, mapper) {
  const out = {};
  for (const field of NES_MAPPER_STATE_FIELDS[mapper] ?? []) {
    out[field] = Array.isArray(mapperState[field]) ? [...mapperState[field]] : mapperState[field] instanceof Uint8Array ? bytesToBase64(mapperState[field]) : mapperState[field];
  }
  return out;
}

function decodeMapper(encoded, mapper) {
  const fields = NES_MAPPER_STATE_FIELDS[mapper];
  if (fields === undefined) {
    throw schemaError(`no mapper state schema for mapper ${mapper}`);
  }
  checkKeys(encoded, fields, 'mapper');
  const out = defaultMapperState(mapper);
  if (mapper === 1) {
    out.shiftValue = checkInt(encoded.shiftValue, 0, 31, 'mapper.shiftValue');
    out.shiftCount = checkInt(encoded.shiftCount, 0, 4, 'mapper.shiftCount');
    out.control = checkInt(encoded.control, 0, 31, 'mapper.control');
    out.chrBank0 = checkInt(encoded.chrBank0, 0, 31, 'mapper.chrBank0');
    out.chrBank1 = checkInt(encoded.chrBank1, 0, 31, 'mapper.chrBank1');
    out.prgBank = checkInt(encoded.prgBank, 0, 31, 'mapper.prgBank');
    // canonical: bits above the shifted count are zero.
    if ((out.shiftValue >> out.shiftCount) !== 0) {
      throw schemaError('mapper.shiftValue has bits above shiftCount (non-canonical)');
    }
  } else if (mapper === 2) {
    out.bank = checkInt(encoded.bank, 0, 255, 'mapper.bank');
  } else if (mapper === 3) {
    out.chrBank = checkInt(encoded.chrBank, 0, 255, 'mapper.chrBank');
  } else if (mapper === 4) {
    out.bankSelect = checkInt(encoded.bankSelect, 0, 255, 'mapper.bankSelect');
    if (!Array.isArray(encoded.regs) || encoded.regs.length !== 8) {
      throw schemaError('mapper.regs must be an array of 8 bank registers');
    }
    out.regs = encoded.regs.map((value, index) => checkInt(value, 0, 255, `mapper.regs[${index}]`));
    out.mirroring = checkInt(encoded.mirroring, 0, 1, 'mapper.mirroring');
    out.prgRamControl = checkInt(encoded.prgRamControl, 0, 255, 'mapper.prgRamControl');
    if ((out.prgRamControl & 0x3f) !== 0) {
      throw schemaError('mapper.prgRamControl has unimplemented bits set (non-canonical)');
    }
    out.irqLatch = checkInt(encoded.irqLatch, 0, 255, 'mapper.irqLatch');
    out.irqCounter = checkInt(encoded.irqCounter, 0, 255, 'mapper.irqCounter');
    out.irqReload = checkBool(encoded.irqReload, 'mapper.irqReload');
    out.irqEnable = checkBool(encoded.irqEnable, 'mapper.irqEnable');
    out.irqFlag = checkBool(encoded.irqFlag, 'mapper.irqFlag');
  } else if (mapper === 7) {
    out.bank = checkInt(encoded.bank, 0, 15, 'mapper.bank');
    out.page = checkInt(encoded.page, 0, 1, 'mapper.page');
  } else if (mapper === 6 || mapper === 17) {
    out.latch=checkInt(encoded.latch,0,255,'mapper.latch'); out.latchMode=checkInt(encoded.latchMode,0,7,'mapper.latchMode');
    out.protect=checkBool(encoded.protect,'mapper.protect'); out.mirrorType=checkInt(encoded.mirrorType,0,3,'mapper.mirrorType');
    out.bankMode=checkInt(encoded.bankMode,0,4,'mapper.bankMode'); if(![0,2,4].includes(out.bankMode)) throw schemaError('mapper.bankMode non-canonical');
    out.mode4500=checkInt(encoded.mode4500,0,255,'mapper.mode4500');
    for(const [f,n,max] of [['prgRegs',4,63],['chrRegs',8,255],['ntRegs',4,255]]){ if(!Array.isArray(encoded[f])||encoded[f].length!==n) throw schemaError(`mapper.${f} length`); out[f]=encoded[f].map((v,i)=>checkInt(v,0,max,`mapper.${f}[${i}]`)); }
    out.sharedChr=checkInt(encoded.sharedChr,0,3,'mapper.sharedChr'); out.irqCounter=checkInt(encoded.irqCounter,0,65535,'mapper.irqCounter');
    out.irqCounting=checkBool(encoded.irqCounting,'mapper.irqCounting'); out.irqFlag=checkBool(encoded.irqFlag,'mapper.irqFlag');
    out.scratch=decodeBytesField(encoded.scratch,4096,'mapper.scratch');
  } else if ([11,66,79].includes(mapper)) {
    out.prgBank=checkInt(encoded.prgBank,0,mapper===79?1:3,'mapper.prgBank'); out.chrBank=checkInt(encoded.chrBank,0,mapper===11?15:mapper===66?3:7,'mapper.chrBank');
  } else if (mapper===15) { out.mode=checkInt(encoded.mode,0,3,'mapper.mode'); out.data=checkInt(encoded.data,0,255,'mapper.data');
  } else if (mapper===34) { out.prgBank=checkInt(encoded.prgBank,0,3,'mapper.prgBank'); out.chrBank0=checkInt(encoded.chrBank0,0,15,'mapper.chrBank0'); out.chrBank1=checkInt(encoded.chrBank1,0,15,'mapper.chrBank1');
  } else if (mapper===71) { out.bank=checkInt(encoded.bank,0,15,'mapper.bank'); out.singleActive=checkBool(encoded.singleActive,'mapper.singleActive'); out.singlePage=checkInt(encoded.singlePage,0,1,'mapper.singlePage');
  } else if (mapper===113) { out.mirror=checkInt(encoded.mirror,0,1,'mapper.mirror'); out.prgBank=checkInt(encoded.prgBank,0,7,'mapper.prgBank'); out.chrBank=checkInt(encoded.chrBank,0,15,'mapper.chrBank'); }
  return out;
}

export function encodeNesState(state, cartridge) {
  return {
    loaded: state.loaded,
    quantumIndex: state.quantumIndex,
    totalCpuCycles: state.totalCpuCycles,
    scanline: state.scanline,
    dot: state.dot,
    frameParity: state.frameParity,
    resetPendingCycles: state.resetPendingCycles,
    cpu: {
      a: state.cpu.a, x: state.cpu.x, y: state.cpu.y, sp: state.cpu.sp,
      pc: state.cpu.pc, p: state.cpu.p, pendingNmi: state.cpu.pendingNmi,
      fault: state.cpu.fault === null ? null : { ...state.cpu.fault },
    },
    ram: bytesToBase64(state.ram),
    prgRam: bytesToBase64(state.prgRam),
    persistentDirty: state.persistentDirty,
    inputMasks: [...state.inputMasks],
    controllers: {
      strobe: state.controllers.strobe,
      latched: [...state.controllers.latched],
      position: [...state.controllers.position],
    },
    ppu: {
      control: state.ppu.control, mask: state.ppu.mask,
      vblank: state.ppu.vblank, sprite0: state.ppu.sprite0,
      overflow: state.ppu.overflow, oamAddress: state.ppu.oamAddress,
      v: state.ppu.v, t: state.ppu.t, x: state.ppu.x, w: state.ppu.w,
      readBuffer: state.ppu.readBuffer,
    },
    oam: bytesToBase64(state.ppu.oam),
    palette: bytesToBase64(state.ppu.palette),
    nametable: bytesToBase64(state.ppu.nametable),
    chrRam: bytesToBase64(state.ppu.chrRam),
    framePixels: bytesToBase64(state.ppu.framePixels),
    apu: {
      enableBits: state.apu.enableBits,
      pulses: state.apu.pulses.map(encodePulse),
      triangle: { ...state.apu.triangle },
      noise: { ...state.apu.noise },
      dmc: { ...state.apu.dmc },
      frame: { ...state.apu.frame },
      samplePhase: state.apu.samplePhase,
    },
    mapper: encodeMapper(state.mapper, cartridge === null ? 0 : cartridge.mapper),
  };
}

const TRIANGLE_FIELDS = [
  'control', 'reloadValue', 'linear', 'linearReload',
  'period', 'timer', 'step', 'length',
];
const NOISE_FIELDS = [
  'halt', 'constant', 'volume', 'mode', 'periodIndex', 'timer',
  'lfsr', 'length', 'envStart', 'envDivider', 'envDecay',
];
const DMC_FIELDS = [
  'irqEnable', 'loop', 'rateIndex', 'level', 'addressReg', 'lengthReg',
  'currentAddress', 'bytesRemaining', 'buffer', 'bufferFull',
  'shift', 'bitsRemaining', 'timer', 'irqFlag', 'fetchPending',
];
const FRAME_FIELDS = ['mode', 'inhibit', 'position', 'irqFlag'];

export function decodeNesState(encoded, cartridge) {
  if (cartridge === null || cartridge === undefined) {
    throw schemaError('cannot decode nes state without a cartridge');
  }
  checkKeys(encoded, [
    'loaded', 'quantumIndex', 'totalCpuCycles', 'scanline', 'dot',
    'frameParity', 'resetPendingCycles', 'cpu', 'ram', 'prgRam',
    'persistentDirty', 'inputMasks', 'controllers', 'ppu', 'oam',
    'palette', 'nametable', 'chrRam', 'framePixels', 'apu', 'mapper',
  ], 'state');

  checkKeys(encoded.cpu, ['a', 'x', 'y', 'sp', 'pc', 'p', 'pendingNmi', 'fault'], 'cpu');
  const p = checkInt(encoded.cpu.p, 0, 255, 'cpu.p');
  if ((p & 0x30) !== 0x20) {
    throw schemaError('cpu.p is not normalized (bit 5 must be set, bit 4 clear)');
  }
  let fault = null;
  if (encoded.cpu.fault !== null) {
    checkKeys(encoded.cpu.fault, ['code', 'opcode', 'pc'], 'cpu.fault');
    if (!NES_FAULT_CODES.includes(encoded.cpu.fault.code)) {
      throw schemaError(`cpu.fault.code is not a declared fault code: ${encoded.cpu.fault.code}`);
    }
    fault = {
      code: encoded.cpu.fault.code,
      opcode: checkInt(encoded.cpu.fault.opcode, 0, 255, 'cpu.fault.opcode'),
      pc: checkInt(encoded.cpu.fault.pc, 0, 65535, 'cpu.fault.pc'),
    };
    if (fault.pc !== encoded.cpu.pc) {
      throw schemaError('cpu.fault.pc must equal cpu.pc (pc does not advance on fault)');
    }
  }

  if (!Array.isArray(encoded.inputMasks) || encoded.inputMasks.length !== 2) {
    throw schemaError('inputMasks must be an array of two port masks');
  }
  checkKeys(encoded.controllers, ['strobe', 'latched', 'position'], 'controllers');
  if (!Array.isArray(encoded.controllers.latched) || encoded.controllers.latched.length !== 2
    || !Array.isArray(encoded.controllers.position) || encoded.controllers.position.length !== 2) {
    throw schemaError('controllers.latched and controllers.position must be two-element arrays');
  }

  checkKeys(encoded.ppu, [
    'control', 'mask', 'vblank', 'sprite0', 'overflow', 'oamAddress',
    'v', 't', 'x', 'w', 'readBuffer',
  ], 'ppu');

  const oam = decodeBytesField(encoded.oam, 256, 'oam');
  for (let index = 0; index < 64; index += 1) {
    if ((oam[index * 4 + 2] & 0x1c) !== 0) {
      throw schemaError('oam attribute byte has unimplemented bits 4:2 set (non-canonical)');
    }
  }
  const palette = decodeBytesField(encoded.palette, 32, 'palette');
  for (let index = 0; index < 32; index += 1) {
    if ((palette[index] & 0xc0) !== 0) {
      throw schemaError('palette entry exceeds 6 bits (non-canonical)');
    }
  }
  for (const mirror of [0x10, 0x14, 0x18, 0x1c]) {
    if (palette[mirror] !== palette[mirror - 0x10]) {
      throw schemaError('palette mirror entry disagrees with its source (non-canonical)');
    }
  }
  const nametable = decodeBytesField(encoded.nametable, 4096, 'nametable');
  if (!cartridge.fourScreen) {
    for (let index = 2048; index < 4096; index += 1) {
      if (nametable[index] !== 0) {
        throw schemaError('nametable pages c/d must be zero without four-screen (non-canonical)');
      }
    }
  }
  const framePixels = decodeBytesField(encoded.framePixels, NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT, 'framePixels');
  for (let index = 0; index < framePixels.length; index += 1) {
    if ((framePixels[index] & 0xc0) !== 0) {
      throw schemaError('framePixels entry exceeds 6 bits (non-canonical)');
    }
  }

  checkKeys(encoded.apu, ['enableBits', 'pulses', 'triangle', 'noise', 'dmc', 'frame', 'samplePhase'], 'apu');
  if (!Array.isArray(encoded.apu.pulses) || encoded.apu.pulses.length !== 2) {
    throw schemaError('apu.pulses must be an array of two pulse channels');
  }
  checkKeys(encoded.apu.triangle, TRIANGLE_FIELDS, 'apu.triangle');
  checkKeys(encoded.apu.noise, NOISE_FIELDS, 'apu.noise');
  checkKeys(encoded.apu.dmc, DMC_FIELDS, 'apu.dmc');
  checkKeys(encoded.apu.frame, FRAME_FIELDS, 'apu.frame');
  const frameMode = checkInt(encoded.apu.frame.mode, 0, 1, 'apu.frame.mode');
  const framePosition = checkInt(
    encoded.apu.frame.position, 0, frameMode === 0 ? 29829 : 37281, 'apu.frame.position',
  );

  const resetPendingCycles = checkInt(encoded.resetPendingCycles, 0, 7, 'resetPendingCycles');
  if (resetPendingCycles !== 0 && resetPendingCycles !== 7) {
    throw schemaError('resetPendingCycles must be canonically 0 or 7');
  }

  return {
    loaded: checkBool(encoded.loaded, 'loaded'),
    quantumIndex: checkInt(encoded.quantumIndex, 0, Number.MAX_SAFE_INTEGER, 'quantumIndex'),
    totalCpuCycles: checkInt(encoded.totalCpuCycles, 0, Number.MAX_SAFE_INTEGER, 'totalCpuCycles'),
    scanline: checkInt(encoded.scanline, 0, 261, 'scanline'),
    dot: checkInt(encoded.dot, 0, 340, 'dot'),
    frameParity: checkInt(encoded.frameParity, 0, 1, 'frameParity'),
    resetPendingCycles,
    cpu: {
      a: checkInt(encoded.cpu.a, 0, 255, 'cpu.a'),
      x: checkInt(encoded.cpu.x, 0, 255, 'cpu.x'),
      y: checkInt(encoded.cpu.y, 0, 255, 'cpu.y'),
      sp: checkInt(encoded.cpu.sp, 0, 255, 'cpu.sp'),
      pc: checkInt(encoded.cpu.pc, 0, 65535, 'cpu.pc'),
      p,
      pendingNmi: checkBool(encoded.cpu.pendingNmi, 'cpu.pendingNmi'),
      fault,
    },
    ram: decodeBytesField(encoded.ram, 2048, 'ram'),
    prgRam: decodeBytesField(encoded.prgRam, cartridge.prgRamSize, 'prgRam'),
    persistentDirty: checkBool(encoded.persistentDirty, 'persistentDirty'),
    inputMasks: encoded.inputMasks.map((mask, index) => checkInt(mask, 0, 255, `inputMasks[${index}]`)),
    controllers: {
      strobe: checkBool(encoded.controllers.strobe, 'controllers.strobe'),
      latched: encoded.controllers.latched.map((mask, index) => checkInt(mask, 0, 255, `controllers.latched[${index}]`)),
      position: encoded.controllers.position.map((pos, index) => checkInt(pos, 0, 8, `controllers.position[${index}]`)),
    },
    ppu: {
      control: checkInt(encoded.ppu.control, 0, 255, 'ppu.control'),
      mask: checkInt(encoded.ppu.mask, 0, 255, 'ppu.mask'),
      vblank: checkBool(encoded.ppu.vblank, 'ppu.vblank'),
      sprite0: checkBool(encoded.ppu.sprite0, 'ppu.sprite0'),
      overflow: checkBool(encoded.ppu.overflow, 'ppu.overflow'),
      oamAddress: checkInt(encoded.ppu.oamAddress, 0, 255, 'ppu.oamAddress'),
      v: checkInt(encoded.ppu.v, 0, 32767, 'ppu.v'),
      t: checkInt(encoded.ppu.t, 0, 32767, 'ppu.t'),
      x: checkInt(encoded.ppu.x, 0, 7, 'ppu.x'),
      w: checkInt(encoded.ppu.w, 0, 1, 'ppu.w'),
      readBuffer: checkInt(encoded.ppu.readBuffer, 0, 255, 'ppu.readBuffer'),
      oam,
      palette,
      nametable,
      chrRam: decodeBytesField(encoded.chrRam, cartridge.chrRam ? (cartridge.chrRamSize ?? 8192) : 0, 'chrRam'),
      framePixels,
    },
    apu: {
      enableBits: checkInt(encoded.apu.enableBits, 0, 31, 'apu.enableBits'),
      pulses: encoded.apu.pulses.map((pulse, index) => decodePulse(pulse, `apu.pulses[${index}]`)),
      triangle: {
        control: checkBool(encoded.apu.triangle.control, 'apu.triangle.control'),
        reloadValue: checkInt(encoded.apu.triangle.reloadValue, 0, 127, 'apu.triangle.reloadValue'),
        linear: checkInt(encoded.apu.triangle.linear, 0, 127, 'apu.triangle.linear'),
        linearReload: checkBool(encoded.apu.triangle.linearReload, 'apu.triangle.linearReload'),
        period: checkInt(encoded.apu.triangle.period, 0, 2047, 'apu.triangle.period'),
        timer: checkInt(encoded.apu.triangle.timer, 0, 2047, 'apu.triangle.timer'),
        step: checkInt(encoded.apu.triangle.step, 0, 31, 'apu.triangle.step'),
        length: checkInt(encoded.apu.triangle.length, 0, 254, 'apu.triangle.length'),
      },
      noise: {
        halt: checkBool(encoded.apu.noise.halt, 'apu.noise.halt'),
        constant: checkBool(encoded.apu.noise.constant, 'apu.noise.constant'),
        volume: checkInt(encoded.apu.noise.volume, 0, 15, 'apu.noise.volume'),
        mode: checkBool(encoded.apu.noise.mode, 'apu.noise.mode'),
        periodIndex: checkInt(encoded.apu.noise.periodIndex, 0, 15, 'apu.noise.periodIndex'),
        timer: checkInt(encoded.apu.noise.timer, 0, 4067, 'apu.noise.timer'),
        lfsr: checkInt(encoded.apu.noise.lfsr, 0, 32767, 'apu.noise.lfsr'),
        length: checkInt(encoded.apu.noise.length, 0, 254, 'apu.noise.length'),
        envStart: checkBool(encoded.apu.noise.envStart, 'apu.noise.envStart'),
        envDivider: checkInt(encoded.apu.noise.envDivider, 0, 15, 'apu.noise.envDivider'),
        envDecay: checkInt(encoded.apu.noise.envDecay, 0, 15, 'apu.noise.envDecay'),
      },
      dmc: {
        irqEnable: checkBool(encoded.apu.dmc.irqEnable, 'apu.dmc.irqEnable'),
        loop: checkBool(encoded.apu.dmc.loop, 'apu.dmc.loop'),
        rateIndex: checkInt(encoded.apu.dmc.rateIndex, 0, 15, 'apu.dmc.rateIndex'),
        level: checkInt(encoded.apu.dmc.level, 0, 127, 'apu.dmc.level'),
        addressReg: checkInt(encoded.apu.dmc.addressReg, 0, 255, 'apu.dmc.addressReg'),
        lengthReg: checkInt(encoded.apu.dmc.lengthReg, 0, 255, 'apu.dmc.lengthReg'),
        currentAddress: checkInt(encoded.apu.dmc.currentAddress, 0, 65535, 'apu.dmc.currentAddress'),
        bytesRemaining: checkInt(encoded.apu.dmc.bytesRemaining, 0, 4081, 'apu.dmc.bytesRemaining'),
        buffer: checkInt(encoded.apu.dmc.buffer, 0, 255, 'apu.dmc.buffer'),
        bufferFull: checkBool(encoded.apu.dmc.bufferFull, 'apu.dmc.bufferFull'),
        shift: checkInt(encoded.apu.dmc.shift, 0, 255, 'apu.dmc.shift'),
        bitsRemaining: checkInt(encoded.apu.dmc.bitsRemaining, 0, 8, 'apu.dmc.bitsRemaining'),
        timer: checkInt(encoded.apu.dmc.timer, 0, 427, 'apu.dmc.timer'),
        irqFlag: checkBool(encoded.apu.dmc.irqFlag, 'apu.dmc.irqFlag'),
        fetchPending: checkBool(encoded.apu.dmc.fetchPending, 'apu.dmc.fetchPending'),
      },
      frame: {
        mode: frameMode,
        inhibit: checkBool(encoded.apu.frame.inhibit, 'apu.frame.inhibit'),
        position: framePosition,
        irqFlag: checkBool(encoded.apu.frame.irqFlag, 'apu.frame.irqFlag'),
      },
      samplePhase: checkInt(encoded.apu.samplePhase, 0, 21477271, 'apu.samplePhase'),
    },
    mapper: decodeMapper(encoded.mapper, cartridge.mapper),
  };
}

// canonical byte encoding: fixed field order (the order below), fixed
// widths, little-endian. two machines are in the same state iff these
// bytes are equal.
export function encodeNesCanonicalBytes(state, cartridge) {
  const chunks = [];
  const pushBytes = (bytes) => chunks.push(Uint8Array.from(bytes));
  const u8 = (value) => pushBytes([value & 0xff]);
  const bool = (value) => u8(value ? 1 : 0);
  const u16 = (value) => pushBytes([value & 0xff, (value >> 8) & 0xff]);
  const u32 = (value) => pushBytes([
    value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff,
    Math.floor(value / 0x1000000) & 0xff,
  ]);
  const u64 = (value) => {
    u32(value % 0x100000000);
    u32(Math.floor(value / 0x100000000));
  };
  const raw = (bytes) => chunks.push(Uint8Array.from(bytes));

  u8(NES_STATE_SCHEMA_VERSION);
  bool(state.loaded);
  u64(state.quantumIndex);
  u64(state.totalCpuCycles);
  u16(state.scanline);
  u16(state.dot);
  u8(state.frameParity);
  u8(state.resetPendingCycles);
  u8(state.cpu.a); u8(state.cpu.x); u8(state.cpu.y); u8(state.cpu.sp);
  u16(state.cpu.pc); u8(state.cpu.p); bool(state.cpu.pendingNmi);
  bool(state.cpu.fault !== null);
  if (state.cpu.fault !== null) {
    u8(state.cpu.fault.opcode);
    u16(state.cpu.fault.pc);
  }
  raw(state.ram);
  raw(state.prgRam);
  bool(state.persistentDirty);
  u8(state.inputMasks[0]); u8(state.inputMasks[1]);
  bool(state.controllers.strobe);
  u8(state.controllers.latched[0]); u8(state.controllers.latched[1]);
  u8(state.controllers.position[0]); u8(state.controllers.position[1]);
  u8(state.ppu.control); u8(state.ppu.mask);
  bool(state.ppu.vblank); bool(state.ppu.sprite0); bool(state.ppu.overflow);
  u8(state.ppu.oamAddress);
  u16(state.ppu.v); u16(state.ppu.t); u8(state.ppu.x); u8(state.ppu.w);
  u8(state.ppu.readBuffer);
  raw(state.ppu.oam);
  raw(state.ppu.palette);
  raw(state.ppu.nametable);
  raw(state.ppu.chrRam);
  raw(state.ppu.framePixels);
  u8(state.apu.enableBits);
  for (const pulse of state.apu.pulses) {
    u8(pulse.duty); bool(pulse.halt); bool(pulse.constant); u8(pulse.volume);
    bool(pulse.sweepEnable); u8(pulse.sweepPeriod); bool(pulse.sweepNegate);
    u8(pulse.sweepShift); u16(pulse.period); u16(pulse.timer);
    u8(pulse.dutyStep); u8(pulse.length);
    bool(pulse.envStart); u8(pulse.envDivider); u8(pulse.envDecay);
    u8(pulse.sweepDivider); bool(pulse.sweepReload);
  }
  const tri = state.apu.triangle;
  bool(tri.control); u8(tri.reloadValue); u8(tri.linear);
  bool(tri.linearReload); u16(tri.period); u16(tri.timer);
  u8(tri.step); u8(tri.length);
  const noise = state.apu.noise;
  bool(noise.halt); bool(noise.constant); u8(noise.volume); bool(noise.mode);
  u8(noise.periodIndex); u16(noise.timer); u16(noise.lfsr); u8(noise.length);
  bool(noise.envStart); u8(noise.envDivider); u8(noise.envDecay);
  const dmc = state.apu.dmc;
  bool(dmc.irqEnable); bool(dmc.loop); u8(dmc.rateIndex); u8(dmc.level);
  u8(dmc.addressReg); u8(dmc.lengthReg); u16(dmc.currentAddress);
  u16(dmc.bytesRemaining); u8(dmc.buffer); bool(dmc.bufferFull);
  u8(dmc.shift); u8(dmc.bitsRemaining); u16(dmc.timer);
  bool(dmc.irqFlag); bool(dmc.fetchPending);
  u8(state.apu.frame.mode); bool(state.apu.frame.inhibit);
  u32(state.apu.frame.position); bool(state.apu.frame.irqFlag);
  u32(state.apu.samplePhase);
  const mapper = cartridge === null ? 0 : cartridge.mapper;
  u8(mapper);
  const m = state.mapper;
  if (mapper === 1) {
    u8(m.shiftValue); u8(m.shiftCount); u8(m.control);
    u8(m.chrBank0); u8(m.chrBank1); u8(m.prgBank);
  } else if (mapper === 2) {
    u8(m.bank);
  } else if (mapper === 3) {
    u8(m.chrBank);
  } else if (mapper === 4) {
    u8(m.bankSelect);
    for (const reg of m.regs) u8(reg);
    u8(m.mirroring); u8(m.prgRamControl);
    u8(m.irqLatch); u8(m.irqCounter);
    bool(m.irqReload); bool(m.irqEnable); bool(m.irqFlag);
  } else if (mapper === 7) {
    u8(m.bank); u8(m.page);
  } else if (mapper===6||mapper===17) {
    u8(m.latch);u8(m.latchMode);bool(m.protect);u8(m.mirrorType);u8(m.bankMode);u8(m.mode4500);
    m.prgRegs.forEach(u8);u8(m.sharedChr);m.chrRegs.forEach(u8);m.ntRegs.forEach(u8);
    u16(m.irqCounter);bool(m.irqCounting);bool(m.irqFlag);raw(m.scratch);
  } else if ([11,66,79].includes(mapper)) { u8(m.prgBank);u8(m.chrBank);
  } else if (mapper===15) { u8(m.mode);u8(m.data);
  } else if (mapper===34) { u8(m.prgBank);u8(m.chrBank0);u8(m.chrBank1);
  } else if (mapper===71) { u8(m.bank);bool(m.singleActive);u8(m.singlePage);
  } else if (mapper===113) { u8(m.mirror);u8(m.prgBank);u8(m.chrBank); }

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function computeNesStateHash({ cartridge, state }) {
  const canonical = encodeNesCanonicalBytes(state, cartridge);
  const configText = cartridge === null
    ? 'no-cartridge'
    : [
      cartridge.romHash, cartridge.mapper, cartridge.prgRomSize,
      cartridge.chrRomSize, cartridge.chrRam ? 1 : 0,
      cartridge.prgRamSize, cartridge.battery ? 1 : 0,
      cartridge.fourScreen ? 1 : 0,
    ].join(':');
  const prefix = utf8Bytes(
    `corebump.nes.state v${NES_STATE_SCHEMA_VERSION} ${configText} `,
  );
  const joined = new Uint8Array(prefix.length + canonical.length);
  joined.set(prefix, 0);
  joined.set(canonical, prefix.length);
  return sha256Hex(joined);
}
