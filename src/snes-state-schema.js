// universal snes (ntsc) state schema, version 1: the reader
// behavioral spec's complete machine state enumeration
// (docs/snes-behavioral-spec.md) made machine-readable. the
// human-readable twin is docs/snes-state-schema.md; they version
// together with the spec.
//
// declared implementer choices (changing any is a schema version
// bump):
// - snapshot encoding: json object { header, state }; large byte
//   regions are base64. the canonical byte encoding the spec requires
//   (fixed field order, fixed widths, little-endian integers,
//   booleans as 0/1 bytes, masked canonical forms) is built by
//   encodeSnesCanonicalBytes and is what the state hash covers and
//   what round-trip byte equality is checked against.
// - cartridge configuration (mapping, sizes, battery, region, header
//   bytes) is re-derived from the rom on restore; the rom hash check
//   in the snapshot header is what makes that safe. the rom hash is
//   over the stripped cartridge image (copier header removed), per
//   the reader spec.
// - snapshots are quantum-boundary only. the boundary phase is not
//   scanline 0: a unit straddling the quantum boundary completes
//   whole and its overshoot master cycles are carried phase, so
//   framePhase at a boundary sits within one unit's cost of frame
//   start (further when a long dma or block move straddled).
//   framePixels carries the in-progress frame (lines of the next
//   frame already rendered by a straddling unit, at 512-pixel stride,
//   256-wide lines pixel-doubled, rows past frameLinesRendered
//   canonically zero) so those lines are not lost or double-emitted.
// - fields extending the spec enumeration where the spec text
//   requires state it does not list, declared here and in the schema
//   doc, not private extensions: cpu.nmiAsserted (the spec lists one
//   nmi-pending flag, but the $4210 flag and the dispatch assertion
//   have different lifetimes when nmi is enabled during vblank);
//   regs.joyAutoPending and regs.autoJoyBusyRemaining split the
//   auto-read deadline the spec lists into the pending values plus
//   the remaining window; regs.pendingDiv/pendingMpy/busyKind carry
//   the not-yet-visible multiply/divide result the busy model
//   requires; dma.hdmaenFrame (mid-frame $420c writes apply next
//   frame, so the frame-latched enable is separate state);
//   per-channel hdmaData/hdmaDataLen/hdmaFirstLine (a repeat entry's
//   direct-mode data bytes must survive after the table pointer
//   advances); inputMasks (the last input frame's per-port masks, so
//   a strobe held high across a boundary and a restore-continue
//   without a fresh setInputs see the same held frame);
//   resetPendingMaster (a reset event charges its 7 accesses into
//   the next quantum, so the queued charge is state until consumed);
//   audio.timerPhase (per-timer spc-cycle phase toward the next
//   tick); ppu.frameHires/frameLinesRendered/framePixels (the
//   in-progress frame above).
// - completeness: complete, no core-private extension. non-canonical
//   encodings (out-of-range fields, unmasked bits, unknown fields,
//   inconsistent canonical forms) are rejected, never normalized,
//   per the spec canonical-form rule.

import { base64ToBytes, bytesToBase64, sha256Hex, utf8Bytes } from './hash.js';

export const SNES_STATE_SCHEMA_VERSION = 1;
export const SNES_BEHAVIORAL_SPEC_VERSION = 1;
export const SNES_AUDIO_SAMPLE_RATE = 32000;
export const SNES_AUDIO_MAPPING_ID = 'snes-dsp-declared-approx-stereo-int16-v1';
export const SNES_MASTER_CLOCK_HZ = 21477272;
export const SNES_FRAME_MASTER_CYCLES = 357368;
export const SNES_SCANLINES = 262;
export const SNES_SCANLINE_MASTER_CYCLES = 1364;
export const SNES_VIDEO_FORMAT = 'rgb888';
export const SNES_FRAME_PIXEL_BYTES = 512 * 239 * 3;

export const SNES_STATE_SCHEMA = {
  id: 'corebump.snes.state',
  version: SNES_STATE_SCHEMA_VERSION,
  behavioralSpecVersion: SNES_BEHAVIORAL_SPEC_VERSION,
  encoding: 'json-base64-v1',
  canonicalEncoding: 'fixed field order, fixed widths, little-endian integers, booleans as 0/1 bytes, arrays at declared lengths, masked canonical forms (10-bit scrolls, 15-bit colors, m/x forced in emulation mode); see encodeSnesCanonicalBytes',
  hashAlgorithm: 'sha256-canonical-bytes-v1',
  cartridgeHashAlgorithm: 'sha256-stripped-rom-bytes-hex-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  audioSampleRate: SNES_AUDIO_SAMPLE_RATE,
  audioMapping: SNES_AUDIO_MAPPING_ID,
  sampleAccumulator: 'integer master-cycle accumulator; one stereo sample pair per 672 master cycles (32 spc700 cycles at the declared 21:1 ratio), remainder is state',
  pixelEncoding: 'rgb888 bytes at 512-pixel stride, 239 rows, in-progress frame only; 256-wide lines pixel-doubled, rows past frameLinesRendered canonically zero',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'mapping',
    'sramSize', 'battery', 'region', 'mapMode', 'cartridgeType',
    'quantumIndex', 'inputManifestHash', 'stateSchemaVersion',
    'behavioralSpecVersion', 'completeness', 'privateExtension',
    'timestamp', 'audioSampleRate', 'audioMapping', 'snapshotPhase',
  ],
  stateFields: [
    { path: 'loaded', type: 'boolean' },
    { path: 'quantumIndex', type: 'integer', min: 0 },
    { path: 'framePhase', type: 'integer', min: 0, max: SNES_FRAME_MASTER_CYCLES - 1, note: 'master cycle within the frame; scanline and line position derive from it' },
    { path: 'resetPendingMaster', type: 'integer', min: 0, max: 56, note: 'declared schema field: queued reset charge, canonically 0 or 56' },
    { path: 'spcRemainder', type: 'integer', min: -512, max: 20, note: 'master cycles accumulated toward the next spc700 cycle; negative is debt from a straddling spc700 instruction' },
    { path: 'dspSampleAcc', type: 'integer', min: 0, max: 671 },
    { path: 'fieldParity', type: 'integer', min: 0, max: 1 },
    { path: 'inputMasks', type: 'array', note: 'two per-port button masks in serial order; declared schema field' },
    { path: 'persistentDirty', type: 'boolean' },
    { path: 'cpu', type: 'object', note: 'a x y s d pc words, pbr dbr p bytes, e, halted, nmi flag/asserted, timer irq flag' },
    { path: 'regs', type: 'object', note: 'cpu registers $4200-$421f state, multiply/divide visible+pending results and busy window, auto-joy registers+pending+window, wram port address' },
    { path: 'wram', type: 'bytes', length: 131072, encoding: 'base64' },
    { path: 'sram', type: 'bytes', encoding: 'base64', note: 'length is the declared sram size from the cartridge header' },
    { path: 'ppu', type: 'object', note: 'all $2100-$213f register state, latches, counters, stat77 flags, in-progress frame' },
    { path: 'ppuMem', type: 'object', note: 'vram 65536, oam 544, cgram 512 bytes, base64' },
    { path: 'dma', type: 'object', note: 'hdmaen written+frame-latched, 8 channels with registers and hdma walk state' },
    { path: 'joy', type: 'object', note: 'strobe level, per-port latched bits and manual read position 0-16 saturating' },
    { path: 'audio', type: 'object', note: 'spc700 registers, ipl state machine, ports both directions, timers, 64 kb audio ram, dsp registers, 8 voice runtime states, endx, noise lfsr, echo position' },
  ],
  derivedNotState: [
    'emitted frame pixels and audio samples (outputs)',
    'bank window mappings (derived from mapping and rom)',
    'irq/nmi line levels (derived from flags)',
    'cartridge configuration (re-derived from the rom; the rom hash check makes that safe)',
    'shell pacing and persistent-storage flush bookkeeping',
  ],
};

// schema tree driving encode, decode/validate, and canonical bytes.
// one definition, three walks, so the three cannot drift apart.
const B = { kind: 'bool' };
const I = (max) => ({ kind: 'int', min: 0, max });
const S16 = { kind: 'int', min: -32768, max: 32767 };
const BYTES = (length) => ({ kind: 'bytes', length });
const ARR = (length, item) => ({ kind: 'array', length, item });
const OBJ = (fields) => ({ kind: 'object', fields });

const BYTE = I(255);
const WORD = I(65535);

const CHANNEL = OBJ({
  dmap: BYTE, bbad: BYTE, a1t: WORD, a1b: BYTE, das: WORD, dasb: BYTE,
  a2a: WORD, ntrl: BYTE, storage: BYTE,
  hdmaActive: B, hdmaEnded: B, hdmaFirstLine: B,
  hdmaData: ARR(4, BYTE), hdmaDataLen: I(4),
});

const VOICE = OBJ({
  brrAddr: WORD, sampleIndexFixed: I(65535),
  decoded: ARR(16, S16), prev: S16, prev2: S16,
  // gaussian interpolation taps across block edges; additive
  // fields, older snapshots decode as silence at the edges.
  decodedPrev: { ...ARR(2, S16), defaultValue: [0, 0] },
  decodedNext: { ...ARR(2, S16), defaultValue: [0, 0] },
  envLevel: I(2047), envPhase: I(4), envTick: I(1000000),
  keyOnPending: B, ended: B, lastOut: S16,
});

const STATE_TREE = OBJ({
  loaded: B,
  quantumIndex: I(2147483647),
  framePhase: I(SNES_FRAME_MASTER_CYCLES - 1),
  resetPendingMaster: I(56),
  spcRemainder: { kind: 'int', min: -512, max: 20 },
  dspSampleAcc: I(671),
  fieldParity: I(1),
  inputMasks: ARR(2, I(4095)),
  persistentDirty: B,
  cpu: OBJ({
    a: WORD, x: WORD, y: WORD, s: WORD, d: WORD, pc: WORD,
    pbr: BYTE, dbr: BYTE, p: BYTE, e: B, halted: I(2),
    nmiFlag: B, nmiAsserted: B, timerIrq: B,
  }),
  regs: OBJ({
    nmitimen: BYTE, wrio: BYTE, wrmpya: BYTE, wrdiv: WORD, wrdivb: BYTE,
    divResult: WORD, mpyResult: WORD, pendingDiv: WORD, pendingMpy: WORD,
    busyKind: I(2), busyRemaining: I(128),
    htime: I(511), vtime: I(511), memsel: BYTE,
    joyAuto: ARR(4, BYTE), joyAutoPending: ARR(4, BYTE),
    autoJoyBusyRemaining: I(4224), wramPortAddr: I(131071),
  }),
  wram: BYTES(131072),
  sram: BYTES('sram'),
  ppu: OBJ({
    inidisp: BYTE, obsel: BYTE, oamAddr: I(511), oamRotation: B,
    oamReloadPending: B, oamReloadValue: I(511),
    oamInternalAddr: I(543), oamPairLatch: BYTE, oamPairPending: B,
    // priority-rotation first sprite, refreshed by oam writes and
    // oam reset; additive field, older snapshots decode as 0.
    oamFirstSprite: { ...I(127), defaultValue: 0 },
    bgmode: BYTE, mosaic: BYTE, bgSc: ARR(4, BYTE),
    bg12nba: BYTE, bg34nba: BYTE, scroll: ARR(8, I(1023)),
    latchPhase: B, vmain: BYTE, vmadd: I(32767), prefetch: ARR(2, BYTE),
    m7sel: BYTE, m7: ARR(6, WORD), cgadd: BYTE,
    cgWriteLatch: BYTE, cgWritePhase: B, cgReadPhase: B,
    w12sel: BYTE, w34sel: BYTE, wobjsel: BYTE, wh: ARR(4, BYTE),
    wbglog: BYTE, wobjlog: BYTE, tm: BYTE, ts: BYTE, tmw: BYTE, tsw: BYTE,
    cgwsel: BYTE, cgadsub: BYTE, fixedColor: I(32767), setini: BYTE,
    ophct: I(511), opvct: I(511), ophctPhase: B, opvctPhase: B,
    stat77Flags: I(3), frameHires: B, frameLinesRendered: I(239),
    framePixels: BYTES(SNES_FRAME_PIXEL_BYTES),
  }),
  ppuMem: OBJ({
    vram: BYTES(65536), oam: BYTES(544), cgram: BYTES(512),
  }),
  dma: OBJ({
    hdmaen: BYTE, hdmaenFrame: BYTE, channels: ARR(8, CHANNEL),
  }),
  joy: OBJ({
    strobe: B, latched: ARR(2, I(4095)), position: ARR(2, I(16)),
  }),
  audio: OBJ({
    a: BYTE, x: BYTE, y: BYTE, sp: BYTE, pc: WORD, psw: BYTE,
    halted: B, iplMode: I(2), iplDest: WORD, iplIndex: BYTE,
    iplLastEcho: BYTE, control: BYTE, dspAddr: BYTE,
    portsIn: ARR(4, BYTE), portsOut: ARR(4, BYTE), aux: ARR(2, BYTE),
    timerTargets: ARR(3, BYTE), timerInternal: ARR(3, BYTE),
    timerOutput: ARR(3, I(15)), timerPhase: ARR(3, I(127)),
    ram: BYTES(65536), dspRegs: BYTES(128),
    voices: ARR(8, VOICE), endx: BYTE,
    noiseLfsr: { kind: 'int', min: 1, max: 32767 },
    noiseTick: I(1000000), echoPos: WORD,
  }),
});

function schemaError(message) {
  const error = new Error(message);
  error.code = 'state-schema';
  return error;
}

function bytesLength(node, cartridge) {
  if (node.length === 'sram') return cartridge === null ? 0 : cartridge.sramSize;
  return node.length;
}

function encodeNode(node, value, cartridge, path) {
  switch (node.kind) {
    case 'bool':
    case 'int':
      return value;
    case 'bytes': {
      const length = bytesLength(node, cartridge);
      if (!(value instanceof Uint8Array) || value.length !== length) {
        throw schemaError(`state field ${path} must be ${length} bytes`);
      }
      return bytesToBase64(value);
    }
    case 'array':
      return value.map((item, index) => encodeNode(node.item, item, cartridge, `${path}[${index}]`));
    case 'object': {
      const out = {};
      for (const [field, child] of Object.entries(node.fields)) {
        out[field] = encodeNode(child, value[field], cartridge, path ? `${path}.${field}` : field);
      }
      return out;
    }
    default:
      throw schemaError(`unknown schema node at ${path}`);
  }
}

function decodeNode(node, value, cartridge, path) {
  switch (node.kind) {
    case 'bool':
      if (typeof value !== 'boolean') {
        throw schemaError(`state field ${path} must be a boolean, got ${typeof value}`);
      }
      return value;
    case 'int':
      if (!Number.isInteger(value) || value < node.min || value > node.max) {
        throw schemaError(`state field ${path} must be an integer ${node.min}..${node.max}, got ${value}`);
      }
      return value;
    case 'bytes': {
      const length = bytesLength(node, cartridge);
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
      if (bytesToBase64(bytes) !== value) {
        throw schemaError(`state field ${path} is not canonical base64`);
      }
      return bytes;
    }
    case 'array': {
      if (!Array.isArray(value) || value.length !== node.length) {
        throw schemaError(`state field ${path} must be an array of ${node.length}`);
      }
      return value.map((item, index) => decodeNode(node.item, item, cartridge, `${path}[${index}]`));
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw schemaError(`state field ${path} must be an object`);
      }
      const expected = Object.keys(node.fields);
      for (const key of Object.keys(value)) {
        if (!expected.includes(key)) {
          throw schemaError(`state field ${path ? `${path}.` : ''}${key} is not in the schema (no unlabeled extension)`);
        }
      }
      const out = {};
      for (const [field, child] of Object.entries(node.fields)) {
        if (!(field in value)) {
          if (child.defaultValue !== undefined) {
            out[field] = structuredClone(child.defaultValue);
            continue;
          }
          throw schemaError(`state field ${path ? `${path}.` : ''}${field} is missing`);
        }
        out[field] = decodeNode(child, value[field], cartridge, path ? `${path}.${field}` : field);
      }
      return out;
    }
    default:
      throw schemaError(`unknown schema node at ${path}`);
  }
}

// canonical-form cross checks: two encodings of one machine state
// must not both validate.
function checkCanonical(state) {
  const { cpu, regs, ppu, dma, audio } = state;
  if (cpu.e) {
    if ((cpu.p & 0x30) !== 0x30) throw schemaError('emulation mode requires m and x flags set in p');
    if ((cpu.s & 0xff00) !== 0x0100) throw schemaError('emulation mode requires stack high byte $01');
  }
  if ((cpu.p & 0x10) !== 0 && (cpu.x > 255 || cpu.y > 255)) {
    throw schemaError('x flag set requires index high bytes zero');
  }
  if (state.resetPendingMaster !== 0 && state.resetPendingMaster !== 56) {
    throw schemaError('resetPendingMaster is canonically 0 or 56');
  }
  if ((regs.busyKind === 0) !== (regs.busyRemaining === 0)) {
    throw schemaError('multiply/divide busy kind and remaining window disagree');
  }
  if (regs.autoJoyBusyRemaining === 0
    && regs.joyAuto.some((value, index) => value !== regs.joyAutoPending[index])) {
    throw schemaError('auto-joy pending values must equal visible values when not busy');
  }
  if (!ppu.oamPairPending && ppu.oamPairLatch !== 0) {
    throw schemaError('oam pair latch must be zero when no pair is pending');
  }
  if (!ppu.cgWritePhase && ppu.cgWriteLatch !== 0) {
    throw schemaError('cgram write latch must be zero in low phase');
  }
  if (!ppu.oamReloadPending && ppu.oamReloadValue !== 0) {
    throw schemaError('oam reload value must be zero when no reload is pending');
  }
  const pixels = ppu.framePixels;
  for (let index = ppu.frameLinesRendered * 512 * 3; index < pixels.length; index += 1) {
    if (pixels[index] !== 0) {
      throw schemaError('framePixels rows past frameLinesRendered must be canonically zero');
    }
  }
  for (const [index, channel] of dma.channels.entries()) {
    if (channel.hdmaActive && channel.hdmaEnded) {
      throw schemaError(`dma channel ${index} cannot be both hdma-active and hdma-ended`);
    }
    if (!channel.hdmaActive && channel.hdmaDataLen !== 0) {
      throw schemaError(`dma channel ${index} hdma data length must be zero when inactive`);
    }
  }
  for (const [index, voice] of audio.voices.entries()) {
    if (voice.ended && voice.envLevel !== 0) {
      throw schemaError(`dsp voice ${index} ended requires envelope level zero`);
    }
  }
}

export function encodeSnesState(state, cartridge) {
  return encodeNode(STATE_TREE, state, cartridge, '');
}

export function decodeSnesState(encoded, cartridge) {
  const state = decodeNode(STATE_TREE, encoded, cartridge, '');
  checkCanonical(state);
  return state;
}

function canonicalNode(node, value, cartridge, chunks) {
  switch (node.kind) {
    case 'bool':
      chunks.push(Uint8Array.of(value ? 1 : 0));
      return;
    case 'int': {
      const width = node.max <= 255 && node.min >= 0 ? 1 : node.max <= 65535 ? 2 : 4;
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
      for (const item of value) canonicalNode(node.item, item, cartridge, chunks);
      return;
    case 'object':
      for (const [field, child] of Object.entries(node.fields)) {
        canonicalNode(child, value[field], cartridge, chunks);
      }
      return;
    default:
      throw schemaError('unknown schema node');
  }
}

export function encodeSnesCanonicalBytes(state, cartridge) {
  const chunks = [];
  canonicalNode(STATE_TREE, state, cartridge, chunks);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function computeSnesStateHash({ cartridge, state }) {
  const header = utf8Bytes(JSON.stringify({
    schema: SNES_STATE_SCHEMA_VERSION,
    cartridge: cartridge === null ? null : {
      romHash: cartridge.romHash,
      mapping: cartridge.mapping,
      romSize: cartridge.romSize,
      sramSize: cartridge.sramSize,
      battery: cartridge.battery,
      region: cartridge.region,
      mapMode: cartridge.mapMode,
      cartridgeType: cartridge.cartridgeType,
    },
  }));
  const body = encodeSnesCanonicalBytes(state, cartridge);
  const joined = new Uint8Array(header.length + 1 + body.length);
  joined.set(header, 0);
  joined[header.length] = 0x0a;
  joined.set(body, header.length + 1);
  return sha256Hex(joined);
}
