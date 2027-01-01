// universal gba state schema, version 1: the reader behavioral
// spec's complete machine state enumeration (docs/gba-behavioral-
// spec.md section 13) made machine-readable. the human-readable twin
// is docs/gba-state-schema.md; they version together with the spec.
//
// declared implementer choices (changing any is a schema version
// bump):
// - snapshot encoding: json object { header, state }; large byte
//   regions are base64. the canonical byte encoding (fixed field
//   order, fixed widths, little-endian integers, booleans as 0/1
//   bytes, masked canonical forms) is built by
//   encodeGbaCanonicalBytes and is what the state hash covers and
//   what round-trip byte equality is checked against.
// - cartridge configuration (backup type/size, rom size) is
//   re-derived from the rom on restore; the rom hash check in the
//   snapshot header is what makes that safe.
// - snapshots are quantum-boundary only, and the quantum boundary is
//   exactly frame start (vcount 0, dot 0): device time advances
//   exactly one frame per quantum, and a cpu unit straddling the
//   boundary carries its remaining cost as cycleDebt, charged as cpu
//   stall at the start of the next quantum. ppu.line/cycleInLine are
//   therefore canonically 0 in a snapshot; they are schema fields
//   because the spec enumeration lists ppu position, and the
//   canonical check rejects any other value rather than silently
//   normalizing it. the emitted framebuffer is output, not state.
// - cpu registers are stored banked: r0-r7, r8-r12 usr/sys, r8-r12
//   fiq, sp/lr for usr/sys, fiq, irq, svc, abt, und (30 words), pc,
//   cpsr, and the five spsrs. the current-bank view is derived.
// - fields extending the spec enumeration where the declared model
//   requires state it does not list, declared here, not private
//   extensions: cycleDebt (above), cpu.haltWakeMask (intrwait mask),
//   cpu.fault* (undefined-instruction fatal trap), cpu.irqDispatchDepth
//   (hle dispatcher nesting), io.serialCycles (unconnected serial
//   completion countdown), sound.sampleAcc (audio resampler phase),
//   backupDev.eepromSize (inferred eeprom size, 0 until inferred).
// - completeness: complete, no core-private extension. non-canonical
//   encodings (out-of-range fields, unmasked bits, unknown fields,
//   inconsistent canonical forms) are rejected, never normalized.

import { base64ToBytes, bytesToBase64, sha256Hex, utf8Bytes } from './hash.js';

export const GBA_STATE_SCHEMA_VERSION = 1;
export const GBA_BEHAVIORAL_SPEC_VERSION = 1;
export const GBA_AUDIO_SAMPLE_RATE = 48000;
export const GBA_AUDIO_MAPPING_ID = 'gba-psg-direct-declared-approx-stereo-int16-v1';
export const GBA_CPU_CLOCK_HZ = 16777216;
export const GBA_FRAME_CYCLES = 280896;
export const GBA_SCANLINES = 228;
export const GBA_SCANLINE_CYCLES = 1232;
export const GBA_VIDEO_WIDTH = 240;
export const GBA_VIDEO_HEIGHT = 160;
export const GBA_VIDEO_FORMAT = 'rgb888';

export const GBA_STATE_SCHEMA = {
  id: 'corebump.gba.state',
  version: GBA_STATE_SCHEMA_VERSION,
  behavioralSpecVersion: GBA_BEHAVIORAL_SPEC_VERSION,
  encoding: 'json-base64-v1',
  canonicalEncoding: 'fixed field order, fixed widths, little-endian integers, booleans as 0/1 bytes, arrays at declared lengths, masked canonical forms; see encodeGbaCanonicalBytes',
  hashAlgorithm: 'sha256-canonical-bytes-v1',
  cartridgeHashAlgorithm: 'sha256-rom-bytes-hex-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  audioSampleRate: GBA_AUDIO_SAMPLE_RATE,
  audioMapping: GBA_AUDIO_MAPPING_ID,
  sampleAccumulator: 'integer cycle accumulator; one stereo sample pair per 16777216/48000 cycles on average, remainder is state (sound.sampleAcc)',
  pixelEncoding: 'rgb888 bytes, 240x160, emitted per quantum; framebuffer is output, not snapshot state',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'backupType',
    'backupSize', 'quantumIndex', 'inputManifestHash',
    'stateSchemaVersion', 'behavioralSpecVersion', 'completeness',
    'privateExtension', 'timestamp', 'audioSampleRate',
    'audioMapping', 'snapshotPhase',
  ],
  stateFields: [
    { path: 'loaded', type: 'boolean' },
    { path: 'quantumIndex', type: 'integer', min: 0 },
    { path: 'cycleDebt', type: 'integer', min: 0, note: 'cpu stall cycles carried across the quantum boundary from a straddling unit' },
    { path: 'inputMask', type: 'integer', min: 0, max: 1023, note: 'last quantum keyinput-order pressed mask' },
    { path: 'persistentDirty', type: 'boolean' },
    { path: 'cpu', type: 'object', note: 'banked registers (30 words), pc, cpsr, five spsrs, halt state and wake mask, fault trap, open-bus latch, irq dispatch depth' },
    { path: 'mem', type: 'object', note: 'ewram 256 kib, iwram 32 kib, palette 1 kib, vram 96 kib, oam 1 kib, backup image at cartridge-declared size, base64' },
    { path: 'io', type: 'object', note: 'display, background, affine (matrix, reference, internal latched reference), window, blend, sound control, waitcnt, interrupt, keypad, serial registers' },
    { path: 'ppu', type: 'object', note: 'scanline and cycle-in-line; canonically 0/0 at a quantum boundary' },
    { path: 'dma', type: 'object', note: 'four channels: register values plus internal latched source/destination/count and enable state' },
    { path: 'timers', type: 'object', note: 'four timers: reload, live counter, control, prescaler phase' },
    { path: 'sound', type: 'object', note: 'psg register image, wave ram both banks, four channel runtime states, frame sequencer, direct-sound fifos and held samples, resampler phase' },
    { path: 'backupDev', type: 'object', note: 'flash mode/bank/command state, eeprom protocol state' },
  ],
  derivedNotState: [
    'emitted frame pixels and audio samples (outputs)',
    'current-bank register view (derived from banked registers and cpsr mode)',
    'dispstat vblank/hblank/vcount flags (derived from ppu position and vcount setting)',
    'keyinput register (derived from inputMask)',
    'soundcnt_x channel active flags (derived from channel state)',
    'cartridge configuration (re-derived from the rom; the rom hash check makes that safe)',
    'shell pacing and persistent-storage flush bookkeeping',
  ],
};

const GBA_BOOL = { kind: 'bool' };
const gbaInt = (max) => ({ kind: 'int', min: 0, max });
const gbaSignedInt = (min, max) => ({ kind: 'int', min, max });
const gbaBytes = (length) => ({ kind: 'bytes', length });
const gbaArr = (length, item) => ({ kind: 'array', length, item });
const gbaObj = (fields) => ({ kind: 'object', fields });

const GBA_BYTE = gbaInt(255);
const GBA_WORD = gbaInt(65535);
const GBA_DWORD = gbaInt(4294967295);
const GBA_SBYTE = gbaSignedInt(-128, 127);

const GBA_DMA_CHANNEL_SCHEMA = gbaObj({
  sad: GBA_DWORD, dad: GBA_DWORD, cntl: GBA_WORD, cnth: GBA_WORD,
  src: GBA_DWORD, dst: GBA_DWORD, count: gbaInt(65536), enabled: GBA_BOOL,
});

const GBA_TIMER_SCHEMA = gbaObj({
  reload: GBA_WORD, counter: GBA_WORD, control: GBA_BYTE, phase: gbaInt(1023),
});

const GBA_PSG_CHANNEL_SCHEMA = gbaObj({
  freq: gbaInt(2047), phaseAcc: gbaInt(1048575), length: gbaInt(256),
  lengthEnable: GBA_BOOL, envVolume: gbaInt(15), envCounter: gbaInt(7),
  envDirection: GBA_BOOL, sweepShadow: gbaInt(2047), sweepTimer: gbaInt(7),
  sweepNegateUsed: GBA_BOOL, active: GBA_BOOL, dacOn: GBA_BOOL, wavePos: gbaInt(63),
  lfsr: gbaInt(32767),
});

const GBA_FIFO_SCHEMA = gbaObj({
  bytes: gbaBytes(32), count: gbaInt(32), held: GBA_SBYTE,
});

const GBA_STATE_TREE = gbaObj({
  loaded: GBA_BOOL,
  quantumIndex: gbaInt(2147483647),
  cycleDebt: gbaInt(16777216),
  inputMask: gbaInt(1023),
  persistentDirty: GBA_BOOL,
  cpu: gbaObj({
    regs: gbaArr(30, GBA_DWORD), pc: GBA_DWORD, cpsr: GBA_DWORD, spsr: gbaArr(5, GBA_DWORD),
    halted: gbaInt(3), haltWakeMask: GBA_WORD,
    faultCode: gbaInt(255), faultPc: GBA_DWORD, faultOpcode: GBA_DWORD,
    openBus: GBA_DWORD, irqDispatchDepth: gbaInt(255),
  }),
  mem: gbaObj({
    ewram: gbaBytes(262144), iwram: gbaBytes(32768), palette: gbaBytes(1024),
    vram: gbaBytes(98304), oam: gbaBytes(1024), backup: gbaBytes('backup'),
  }),
  io: gbaObj({
    dispcnt: GBA_WORD, greenswap: GBA_WORD, dispstat: GBA_WORD,
    bgcnt: gbaArr(4, GBA_WORD), bgofs: gbaArr(8, gbaInt(511)),
    affineMatrix: gbaArr(8, GBA_WORD),
    affineRef: gbaArr(4, gbaSignedInt(-134217728, 134217727)),
    affineInternal: gbaArr(4, gbaSignedInt(-1073741824, 1073741823)),
    winH: gbaArr(2, GBA_WORD), winV: gbaArr(2, GBA_WORD),
    winin: GBA_WORD, winout: GBA_WORD, mosaic: GBA_WORD,
    bldcnt: GBA_WORD, bldalpha: GBA_WORD, bldy: GBA_WORD,
    soundcntL: GBA_WORD, soundcntH: GBA_WORD, soundcntX: GBA_WORD, soundbias: GBA_WORD,
    waitcnt: GBA_WORD, postflg: GBA_BYTE, ime: gbaInt(1), ie: GBA_WORD, iflags: GBA_WORD,
    keycnt: GBA_WORD, rcnt: GBA_WORD, siocnt: GBA_WORD, siodata32: GBA_DWORD,
    joy: gbaArr(4, GBA_WORD), memctrl: GBA_DWORD, serialCycles: gbaInt(16777216),
  }),
  ppu: gbaObj({ line: gbaInt(227), cycleInLine: gbaInt(1231) }),
  dma: gbaObj({ channels: gbaArr(4, GBA_DMA_CHANNEL_SCHEMA) }),
  timers: gbaArr(4, GBA_TIMER_SCHEMA),
  sound: gbaObj({
    regs: gbaArr(24, GBA_WORD), waveRam: gbaBytes(32),
    channels: gbaArr(4, GBA_PSG_CHANNEL_SCHEMA),
    frameSeqStep: gbaInt(7), frameSeqPhase: gbaInt(32767),
    fifoA: GBA_FIFO_SCHEMA, fifoB: GBA_FIFO_SCHEMA, sampleAcc: gbaInt(16777215),
  }),
  backupDev: gbaObj({
    flashMode: gbaInt(7), flashBank: gbaInt(1), flashCmd: gbaInt(7),
    eepromMode: gbaInt(7), eepromBits: gbaInt(255), eepromShift: GBA_DWORD,
    eepromReadPos: gbaInt(255), eepromDataLo: GBA_DWORD, eepromDataHi: GBA_DWORD,
    eepromAddr: gbaInt(16383), eepromSize: gbaInt(8192),
  }),
});

function gbaSchemaError(message) {
  const error = new Error(message);
  error.code = 'state-schema';
  return error;
}

function gbaBytesLength(node, cartridge) {
  if (node.length === 'backup') return cartridge === null ? 0 : cartridge.backupSize;
  return node.length;
}

function gbaEncodeNode(node, value, cartridge, path) {
  switch (node.kind) {
    case 'bool':
    case 'int':
      return value;
    case 'bytes': {
      const length = gbaBytesLength(node, cartridge);
      if (!(value instanceof Uint8Array) || value.length !== length) {
        throw gbaSchemaError(`state field ${path} must be ${length} bytes`);
      }
      return bytesToBase64(value);
    }
    case 'array':
      return value.map((item, index) => gbaEncodeNode(node.item, item, cartridge, `${path}[${index}]`));
    case 'object': {
      const out = {};
      for (const [field, child] of Object.entries(node.fields)) {
        out[field] = gbaEncodeNode(child, value[field], cartridge, path ? `${path}.${field}` : field);
      }
      return out;
    }
    default:
      throw gbaSchemaError(`unknown schema node at ${path}`);
  }
}

function gbaDecodeNode(node, value, cartridge, path) {
  switch (node.kind) {
    case 'bool':
      if (typeof value !== 'boolean') {
        throw gbaSchemaError(`state field ${path} must be a boolean, got ${typeof value}`);
      }
      return value;
    case 'int':
      if (!Number.isInteger(value) || value < node.min || value > node.max) {
        throw gbaSchemaError(`state field ${path} must be an integer ${node.min}..${node.max}, got ${value}`);
      }
      return value;
    case 'bytes': {
      const length = gbaBytesLength(node, cartridge);
      if (typeof value !== 'string') {
        throw gbaSchemaError(`state field ${path} must be a base64 string`);
      }
      let bytes;
      try {
        bytes = base64ToBytes(value);
      } catch {
        throw gbaSchemaError(`state field ${path} is not valid base64`);
      }
      if (bytes.length !== length) {
        throw gbaSchemaError(`state field ${path} must be ${length} bytes, got ${bytes.length}`);
      }
      if (bytesToBase64(bytes) !== value) {
        throw gbaSchemaError(`state field ${path} is not canonical base64`);
      }
      return bytes;
    }
    case 'array': {
      if (!Array.isArray(value) || value.length !== node.length) {
        throw gbaSchemaError(`state field ${path} must be an array of ${node.length}`);
      }
      return value.map((item, index) => gbaDecodeNode(node.item, item, cartridge, `${path}[${index}]`));
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw gbaSchemaError(`state field ${path} must be an object`);
      }
      const expected = Object.keys(node.fields);
      for (const key of Object.keys(value)) {
        if (!expected.includes(key)) {
          throw gbaSchemaError(`state field ${path ? `${path}.` : ''}${key} is not in the schema (no unlabeled extension)`);
        }
      }
      const out = {};
      for (const [field, child] of Object.entries(node.fields)) {
        if (!(field in value)) {
          throw gbaSchemaError(`state field ${path ? `${path}.` : ''}${field} is missing`);
        }
        out[field] = gbaDecodeNode(child, value[field], cartridge, path ? `${path}.${field}` : field);
      }
      return out;
    }
    default:
      throw gbaSchemaError(`unknown schema node at ${path}`);
  }
}

const GBA_VALID_MODES = new Set([0x10, 0x11, 0x12, 0x13, 0x17, 0x1b, 0x1f]);

// canonical-form cross checks: two encodings of one machine state
// must not both validate.
function gbaCheckCanonical(state, cartridge) {
  const { cpu, io, ppu, dma, timers, sound, backupDev } = state;
  if ((cpu.cpsr & 0x0fffff00) !== 0) {
    throw gbaSchemaError('cpsr bits 27-8 are canonically zero on arm7tdmi');
  }
  if (!GBA_VALID_MODES.has(cpu.cpsr & 0x1f)) {
    throw gbaSchemaError('cpsr mode bits must name a valid mode');
  }
  for (const spsr of cpu.spsr) {
    if ((spsr & 0x0fffff00) !== 0 || !GBA_VALID_MODES.has(spsr & 0x1f)) {
      throw gbaSchemaError('spsr canonical form: bits 27-8 zero, valid mode');
    }
  }
  const thumb = (cpu.cpsr & 0x20) !== 0;
  if (thumb ? (cpu.pc & 1) !== 0 : (cpu.pc & 3) !== 0) {
    throw gbaSchemaError('pc alignment must match cpsr thumb state');
  }
  if (cpu.faultCode === 0 && (cpu.faultPc !== 0 || cpu.faultOpcode !== 0)) {
    throw gbaSchemaError('fault pc/opcode must be zero when no fault is latched');
  }
  if (cpu.halted === 0 && cpu.haltWakeMask !== 0) {
    throw gbaSchemaError('haltWakeMask must be zero when the cpu is running');
  }
  if (ppu.line !== 0 || ppu.cycleInLine !== 0) {
    throw gbaSchemaError('ppu position is canonically line 0 cycle 0 at a quantum boundary');
  }
  if ((io.dispstat & ~0xff38) !== 0) throw gbaSchemaError('dispstat stored form holds writable bits only');
  if ((io.soundcntX & ~0x0080) !== 0) throw gbaSchemaError('soundcnt_x stored form holds the master enable bit only');
  if ((io.waitcnt & 0x8000) !== 0) throw gbaSchemaError('waitcnt bit 15 is canonically zero');
  if ((io.keycnt & ~0xc3ff) !== 0) throw gbaSchemaError('keycnt stored form is masked to declared bits');
  if ((io.ie & 0xc000) !== 0 || (io.iflags & 0xc000) !== 0) {
    throw gbaSchemaError('ie/if bits 14-15 are canonically zero');
  }
  dma.channels.forEach((channel, index) => {
    if (channel.enabled !== ((channel.cnth & 0x8000) !== 0)) {
      throw gbaSchemaError(`dma channel ${index} enable state must agree with cnth bit 15`);
    }
  });
  timers.forEach((timer, index) => {
    if ((timer.control & ~0x00c7) !== 0) {
      throw gbaSchemaError(`timer ${index} control stored form is masked to declared bits`);
    }
  });
  for (const [name, fifo] of [['fifoA', sound.fifoA], ['fifoB', sound.fifoB]]) {
    for (let index = fifo.count; index < 32; index += 1) {
      if (fifo.bytes[index] !== 0) {
        throw gbaSchemaError(`${name} bytes past occupancy must be canonically zero`);
      }
    }
  }
  const backupType = cartridge === null ? 'none' : cartridge.backupType;
  if (!backupType.startsWith('flash')
    && (backupDev.flashMode !== 0 || backupDev.flashBank !== 0 || backupDev.flashCmd !== 0)) {
    throw gbaSchemaError('flash device state must be zero on a non-flash cartridge');
  }
  if (!backupType.startsWith('eeprom')
    && (backupDev.eepromMode !== 0 || backupDev.eepromBits !== 0
      || backupDev.eepromShift !== 0 || backupDev.eepromReadPos !== 0
      || backupDev.eepromSize !== 0)) {
    throw gbaSchemaError('eeprom device state must be zero on a non-eeprom cartridge');
  }
}

export function encodeGbaState(state, cartridge) {
  return gbaEncodeNode(GBA_STATE_TREE, state, cartridge, '');
}

export function decodeGbaState(encoded, cartridge) {
  const state = gbaDecodeNode(GBA_STATE_TREE, encoded, cartridge, '');
  gbaCheckCanonical(state, cartridge);
  return state;
}

function gbaCanonicalNode(node, value, cartridge, chunks) {
  switch (node.kind) {
    case 'bool':
      chunks.push(Uint8Array.of(value ? 1 : 0));
      return;
    case 'int': {
      const width = node.max <= 255 && node.min >= 0 ? 1 : node.max <= 65535 && node.min >= 0 ? 2 : 4;
      const bytes = new Uint8Array(width);
      let remaining = value >>> 0;
      for (let index = 0; index < width; index += 1) {
        bytes[index] = remaining & 0xff;
        remaining >>>= 8;
      }
      chunks.push(bytes);
      return;
    }
    case 'bytes':
      chunks.push(value);
      return;
    case 'array':
      for (const item of value) gbaCanonicalNode(node.item, item, cartridge, chunks);
      return;
    case 'object':
      for (const [field, child] of Object.entries(node.fields)) {
        gbaCanonicalNode(child, value[field], cartridge, chunks);
      }
      return;
    default:
      throw gbaSchemaError('unknown schema node');
  }
}

export function encodeGbaCanonicalBytes(state, cartridge) {
  const chunks = [];
  gbaCanonicalNode(GBA_STATE_TREE, state, cartridge, chunks);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function computeGbaStateHash({ cartridge, state }) {
  const header = utf8Bytes(JSON.stringify({
    schema: GBA_STATE_SCHEMA_VERSION,
    cartridge: cartridge === null ? null : {
      romHash: cartridge.romHash,
      romSize: cartridge.romSize,
      backupType: cartridge.backupType,
      backupSize: cartridge.backupSize,
    },
  }));
  const body = encodeGbaCanonicalBytes(state, cartridge);
  const joined = new Uint8Array(header.length + 1 + body.length);
  joined.set(header, 0);
  joined[header.length] = 0x0a;
  joined.set(body, header.length + 1);
  return sha256Hex(joined);
}
