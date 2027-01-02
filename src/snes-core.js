// snes (ntsc) core, slice 7. built from the reader-side behavioral
// spec (docs/snes-behavioral-spec.md version 1, commit eb2d45d) and
// the corebump platform spec only, under the formal two-team
// clean-room process. implements exactly the mandatory core subset,
// plus declared optional capabilities (inspection state/memory,
// mutator poke, recorded reset event) that first-party tooling uses
// through the same public api as everyone else. no reference emulator
// code was read or fetched; lorom/hirom/exhirom are declared
// capabilities and every enhancement chip is declared absent and
// refused by name at load.
//
// declared implementer choices (the spec's open choices, gaps, and
// defects, each also declared in the manifest and docs/snes.md):
// - audio sample count: the reader spec says 357,368 master cycles
//   is 11,364.9 samples, which contradicts its own declared ratio
//   (one stereo pair per 32 spc700 cycles at 21 master cycles per
//   spc cycle = one pair per 672 master cycles, about 532 per
//   frame). the ratio is normative and implemented; the figure is
//   logged as a spec defect.
// - hdma/render ordering: the spec says a scanline renders at its
//   end "after that line's hdma transfer has been applied" and also
//   that hdma at end of line n affects line n+1, never line n. both
//   cannot hold for the same register state; the line renders first
//   from current registers, then hdma transfers. logged as a spec
//   defect, resolved for the never-line-n rule.
// - state enumeration omissions (nmi assertion vs $4210 flag,
//   auto-joy pending values, multiply/divide pending result,
//   frame-latched hdmaen, hdma repeat-entry data, input masks,
//   reset charge, timer phase, in-progress frame) are declared
//   schema fields in src/snes-state-schema.js, not private
//   extensions.
// - vmain remapping modes 1-3: declared unimplemented in the
//   ppu-registers known failures (the spec's named alternative to
//   pinning an unverifiable rotation); the bits are stored.
// - tilemap arrangement for 64-wide/64-tall maps is row-major
//   entries (spec silent); offset-per-tile, direct color, mosaic
//   phase, and priority tables follow the spec's declared models.
// - reset is a recorded event at a quantum boundary (core.reset(),
//   runtime mutator { type: 'reset' }); its 7 accesses are queued
//   in resetPendingMaster and charged into the next quantum.
// - error surface: thrown Error objects with a stable `code` string
//   (load-rejected, restore-rejected, undeclared-input, and
//   friends). rejected loads and restores never mutate the machine
//   and name their reason; cartridge refusals carry the spec's
//   refusal name in the message.
// - snapshots: quantum-boundary only, complete, no private
//   extension (see src/snes-state-schema.js).
// - execution is unit-granular against a master-cycle counter: a
//   unit's bus effects land at the start of its span, then time
//   advances applying scheduled events (scanline transitions, hdma,
//   vblank, h/v irq points, deadlines, spc700 steps, dsp samples)
//   in order, per the spec timing model.

import { snesAccuracyDeclaration } from './accuracy.js';
import { sha256Hex } from './hash.js';
import {
  SNES_CONTROLLER_FIELDS,
  SNES_FIELDS,
  SNES_INPUT_MANIFEST,
  SNES_PORT_IDS,
  SNES_PORT_MANIFESTS,
  snesFrameValuesToMasks,
  snesPortValuesToMask,
} from './input.js';
import {
  SNES_AUDIO_MAPPING_ID,
  SNES_AUDIO_SAMPLE_RATE,
  SNES_BEHAVIORAL_SPEC_VERSION,
  SNES_FRAME_MASTER_CYCLES,
  SNES_FRAME_PIXEL_BYTES,
  SNES_MASTER_CLOCK_HZ,
  SNES_SCANLINE_MASTER_CYCLES,
  SNES_STATE_SCHEMA_VERSION,
  SNES_VIDEO_FORMAT,
  computeSnesStateHash,
  decodeSnesState,
  encodeSnesState,
} from './snes-state-schema.js';

// bg layer bit depths per mode: module constant, not rebuilt per
// layer per scanline (allocation churn in the hottest loop).
const SNES_BG_DEPTHS = [
  [2, 2, 2, 2], [4, 4, 2, 0], [4, 4, 0, 0], [8, 4, 0, 0],
  [8, 2, 0, 0], [4, 2, 0, 0], [4, 0, 0, 0], [8, 0, 0, 0],
];

export const SNES_CORE_ID = 'corebump.snes';
export const SNES_CORE_VERSION = '0.1.0';
export const SNES_QUANTUM_HZ = SNES_MASTER_CLOCK_HZ / SNES_FRAME_MASTER_CYCLES;

export const SNES_VIDEO = {
  width: 256,
  height: 224,
  maxWidth: 512,
  maxHeight: 239,
  displayWidth: 256,
  displayHeight: 224,
  format: SNES_VIDEO_FORMAT,
  note: 'rgb888 bytes, row-major; width 512 when any visible line used a hires mode or pseudo-hires, height 239 with overscan; per-quantum dimensions ride in the frame video metadata; display aspect stays 256/224 regardless (hires pixels are narrower, overscan lines shorter, the screen does not resize). 15-bit color expanded per channel by (v << 3) | (v >> 2), brightness scaled by brightness/15, forced blank black',
};

export const SNES_AUDIO = {
  sampleRate: SNES_AUDIO_SAMPLE_RATE,
  channels: 2,
  mapping: SNES_AUDIO_MAPPING_ID,
  sampleFormat: 'int16',
  sampling: 'one stereo int16 pair per 672 master cycles (32 spc700 cycles at the declared 21:1 ratio), declared integer dsp approximation; silence is exactly 0',
};

export const SNES_MAPPING_CAPABILITIES = [
  {
    id: 'mapping-lorom', name: 'LoROM',
    rom: '32 kb chunks at $8000-$ffff of banks $00-$7d/$80-$ff, chunk modulo; banks $40-$7d lower halves per the declared model rule',
    sram: 'banks $70-$7d/$f0-$ff at $0000-$7fff, plus $6000-$7fff of banks $00-$3f/$80-$bf for sram up to 8 kb; both windows alias',
  },
  {
    id: 'mapping-hirom', name: 'HiROM',
    rom: '64 kb chunks full-range at banks $40-$7d/$c0-$ff, upper halves at $8000-$ffff of banks $00-$3f/$80-$bf, chunk modulo',
    sram: '$6000-$7fff of banks $00-$3f/$80-$bf, bank modulo 32 declared rule',
  },
  {
    id: 'mapping-exhirom', name: 'ExHiROM',
    rom: 'like hirom with the first 4 mb and the remainder swapped between bank groups, declared rule',
    sram: 'as hirom',
  },
];

export const SNES_ABSENT_CHIPS = [
  'super-fx', 'sa-1', 'dsp-1', 'dsp-2', 'dsp-3', 'dsp-4', 'cx4',
  's-dd1', 'spc7110', 'obc1', 'st010', 'st011', 'st018', 's-rtc',
  'unknown-enhancement-chip',
];

export function snesDeclaration() {
  return {
    identity: { id: SNES_CORE_ID, name: 'corebump snes core', version: SNES_CORE_VERSION },
    kind: 'core',
    system: 'SNES (NTSC)',
    behavioralSpecVersion: SNES_BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'snes-cartridge-image',
        extensions: ['.sfc', '.smc'],
        format: 'raw rom dump; a 512-byte copier header is stripped when file size mod 1024 is 512; internal header detection by the declared scoring algorithm over lorom/hirom/exhirom offsets; non-multiple-of-32-kb images and images under 32 kb or over 6 mb refused by name',
        mappingCapabilities: SNES_MAPPING_CAPABILITIES,
        supportedMappings: ['lorom', 'hirom', 'exhirom'],
        absentChips: SNES_ABSENT_CHIPS,
        refusedHeaders: 'enhancement-chip cartridges refused at load by chip name (super-fx, sa-1, dsp-1/dsp-2/dsp-3/dsp-4, cx4/spc7110/srtc family, s-dd1, obc1, st010/st011/st018 family, unknown-enhancement-chip); pal-region cartridges refused by name (pal-region-cartridge); ambiguous or missing internal headers refused by name; no refused image runs',
      },
    ],
    inputPorts: SNES_PORT_IDS.map((portId, index) => ({
      id: portId,
      extension: null,
      fields: [...SNES_CONTROLLER_FIELDS],
      manifestHash: SNES_PORT_MANIFESTS[index].hash,
      frameFieldPrefix: `port${index + 1}.`,
      sampling: 'one input frame per quantum carrying both ports (twenty-four declared fields, three packed bytes), held constant for the quantum; auto-read and manual serial reads operate against the held frame',
      basePadMapping: 'by name per port: dpad to dpad, face.1/2/3/4 to button.a/b/x/y, bumper.left/right to bumper.l/r, start to start, select to select; sticks, triggers, home, and face.5-face.8 are unserved. translation happens before a frame exists',
      oppositeDirections: 'passed through as declared; the core does not sanitize opposite d-pad directions',
      serialOrder: 'b, y, select, start, up, down, left, right, a, x, l, r, then four zero bits, then 1s',
    })),
    inputFrame: {
      port: SNES_INPUT_MANIFEST.port,
      fields: [...SNES_FIELDS],
      manifestHash: SNES_INPUT_MANIFEST.hash,
      encoding: 'packed-bits-canonical-order-v1, three bytes: port 1 fields then port 2 fields',
    },
    capabilities: {
      provided: [
        { id: 'core.declare', apiVersion: 1, mandatory: true },
        { id: 'core.load-media', apiVersion: 1, mandatory: true },
        { id: 'core.set-inputs', apiVersion: 1, mandatory: true },
        { id: 'core.run-quantum', apiVersion: 1, mandatory: true },
        { id: 'core.emit-video-audio', apiVersion: 1, mandatory: true },
        { id: 'core.persistent-storage-handshake', apiVersion: 1, mandatory: true, present: true },
        { id: 'core.snapshot-restore', apiVersion: 1, mandatory: true },
        { id: 'core.determinism', apiVersion: 1, mandatory: true },
        { id: 'inspection.state', apiVersion: 1, mandatory: false },
        { id: 'inspection.memory', apiVersion: 1, mandatory: false },
        { id: 'mutator.poke', apiVersion: 1, mandatory: false },
        { id: 'mutator.reset', apiVersion: 1, mandatory: false },
        ...SNES_MAPPING_CAPABILITIES.map((mapping) => ({
          id: mapping.id, apiVersion: 1, mandatory: false,
        })),
      ],
      required: [],
    },
    accuracy: snesAccuracyDeclaration(),
    quantum: {
      definition: 'one ntsc video frame: 262 scanlines of 1364 master cycles (357,368 master cycles)',
      hz: SNES_QUANTUM_HZ,
      masterCycles: SNES_FRAME_MASTER_CYCLES,
      boundary: 'carried phase: a straddling unit (instruction, dispatch, dma, block move) completes whole and overshoot master cycles carry into the next quantum; boundary frame phase is snapshot state',
      inputSampling: 'one twenty-four-field input frame per quantum, held constant; a press present in no frame is never observed',
      resetEvent: 'reset takes effect at a quantum boundary as a recorded mutator event; its 7 accesses are charged into the next quantum and the frame does not restart. power-on is construction of a fresh machine (shell recreates the instance)',
    },
    video: { ...SNES_VIDEO },
    audio: { ...SNES_AUDIO },
    persistentStorage: {
      present: true,
      handshake: 'when the header declares battery-backed sram, the core exposes the sram bytes plus a dirty signal set on any sram write; the shell owns storage, namespaces bytes by rom hash (of the stripped image), and supplies initial bytes of exactly the declared sram size at load. volatile sram is snapshot state only and declares no persistent bytes',
      battery: 'declared per cartridge in the load result and snapshot header',
      snapshotRule: 'snapshots carry sram contents; restoring does not by itself mark persistent bytes dirty, the first subsequent sram write does',
    },
    declarations: {
      bootState: 'declared power-on state: emulation mode, a=x=y=0, s=$01ff, d=0, pbr=dbr=0, pc from reset vector, wram/vram/oam/cgram/audio ram zeroed (persistent sram excepted), inidisp=$8f, cpu/dma registers zero, spc700 in the ipl upload state with $aa/$bb ready signature, dsp flg=$e0',
      faultModel: 'none: every 65816 and spc700 opcode is defined; stp/sleep/stop halts are machine state, not faults',
      snapshotPhase: 'quantum-boundary only',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: SNES_STATE_SCHEMA_VERSION,
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores name their reason (cartridge refusals carry the refusal name) and do not mutate the machine',
      timingModel: 'unit-granular against a master-cycle counter: bus effects land as a unit, then time advances applying scheduled events in order; scanline-granularity rendering; spc700 interleaved at the declared 21:1 ratio',
      mappings: SNES_MAPPING_CAPABILITIES,
      absentChips: SNES_ABSENT_CHIPS,
      knownAbsences: 'every enhancement chip (super fx, sa-1, dsp-1/2/3/4, cx4, s-dd1, spc7110, obc1, st010/st011/st018, s-rtc, unknown coprocessors), pal timing, multitap, mouse, super scope, justifier, bs-x/satellaview, sufami turbo, super game boy, expansion port, ipl rom bytes, open-bus reads (declared 0), vmain remapping modes 1-3',
      mutatorPoke: 'poke-memory writes through the ordinary cpu write path at a quantum boundary (bank 0 address; register/dma side effects apply); poke-register indices 0..7 are a x y s d pc pbr dbr (16-bit a/x/y/s/d/pc, 8-bit banks)',
      specDefects: 'audio samples-per-frame figure contradicts the declared ratio (ratio implemented); hdma/render ordering sentence contradicts the never-line-n rule (line renders, then hdma); state enumeration omits fields the text requires (declared schema fields); vmain remapping rotations unverifiable from the spec (declared unimplemented)',
    },
    determinism: {
      guaranteed: true,
      statement: 'same cartridge image, same initial persistent bytes, same declared configuration, and same sequence of input frames and recorded events produce identical state at every quantum boundary, every emitted frame, and every emitted sample block, across runs and across snapshot/restore. no wall clock, no host randomness, no rendering or audio device state is an input; floating point is confined to sample quantization and never feeds machine state.',
    },
  };
}

function snesError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function loadRejected(name, detail) {
  return snesError('load-rejected', `${name}: ${detail}`);
}

const HEADER_CANDIDATES = [
  { mapping: 'lorom', offset: 0x7fc0, mapModes: [0x20, 0x22, 0x23, 0x30] },
  { mapping: 'hirom', offset: 0xffc0, mapModes: [0x21, 0x31] },
  { mapping: 'exhirom', offset: 0x40ffc0, mapModes: [0x25, 0x35] },
];
const ALL_MAP_MODES = [0x20, 0x21, 0x22, 0x23, 0x25, 0x30, 0x31, 0x35];
const PLAUSIBLE_FIRST_OPCODES = new Set([0x78, 0x18, 0x38, 0xc2, 0xe2, 0x4c, 0x5c, 0xa9, 0x9c, 0x80]);
const PAL_REGIONS = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17]);

function romChecksum(bytes) {
  // 16-bit sum with the standard mirroring rule for
  // non-power-of-two sizes: the remainder is mirrored to fill the
  // next power of two.
  let size = 1;
  while (size < bytes.length) size <<= 1;
  let sum = 0;
  for (let index = 0; index < size; index += 1) {
    let offset = index;
    if (offset >= bytes.length) {
      const base = size >> 1;
      offset = base + ((index - base) % (bytes.length - base));
    }
    sum = (sum + bytes[offset]) & 0xffff;
  }
  return sum;
}

function resetTargetOffset(mapping, vector) {
  if (mapping === 'lorom') return vector - 0x8000;
  if (mapping === 'hirom') return vector;
  return 0x400000 + vector;
}

function scoreCandidate(bytes, candidate) {
  const at = candidate.offset;
  if (at + 0x40 > bytes.length) return null;
  const mapMode = bytes[at + 0x15];
  let score = 0;
  if (candidate.mapModes.includes(mapMode)) score += 4;
  else if (ALL_MAP_MODES.includes(mapMode)) score -= 4;
  const complement = bytes[at + 0x1c] | (bytes[at + 0x1d] << 8);
  const checksum = bytes[at + 0x1e] | (bytes[at + 0x1f] << 8);
  if ((complement ^ checksum) === 0xffff) score += 4;
  if (checksum === romChecksum(bytes)) score += 2;
  const resetVector = bytes[at + 0x3c] | (bytes[at + 0x3d] << 8);
  if (resetVector >= 0x8000) {
    const target = resetTargetOffset(candidate.mapping, resetVector);
    if (target >= 0 && target < bytes.length
      && PLAUSIBLE_FIRST_OPCODES.has(bytes[target])) score += 2;
  }
  let printable = true;
  for (let index = 0; index < 21; index += 1) {
    const byte = bytes[at + index];
    if (byte < 0x20 || byte > 0x7e) printable = false;
  }
  if (printable) score += 1;
  const declaredRomSize = 1024 << bytes[at + 0x17];
  let rounded = 1;
  while (rounded < bytes.length) rounded <<= 1;
  if (declaredRomSize === rounded) score += 1;
  return score;
}

function chipRefusal(mapMode, cartridgeType) {
  const low = cartridgeType & 0x0f;
  const high = cartridgeType >> 4;
  const hex = `$${cartridgeType.toString(16).padStart(2, '0')}`;
  if (mapMode === 0x23) return ['sa-1', `map mode $23 declares sa-1 (cartridge type ${hex})`];
  if (low < 3 || low > 6) {
    if (mapMode === 0x22) {
      return ['unknown-enhancement-chip', `map mode $22 declares an enhancement chip (cartridge type ${hex})`];
    }
    return null;
  }
  if (high === 1 && (mapMode === 0x20 || mapMode === 0x30)) {
    return ['super-fx', `cartridge type ${hex} with lorom map mode declares super fx (gsu)`];
  }
  if (high === 0) {
    return ['dsp-1/dsp-2/dsp-3/dsp-4', `cartridge type ${hex} declares a dsp-1 family coprocessor; the header alone does not distinguish dsp-1, dsp-2, dsp-3, and dsp-4`];
  }
  if (high === 2) return ['obc1', `cartridge type ${hex} declares obc1 (declared identification)`];
  if (high === 3) return ['sa-1', `cartridge type ${hex} declares sa-1`];
  if (high === 4) return ['s-dd1', `cartridge type ${hex} declares s-dd1`];
  if (high === 0x0e) {
    return ['enhancement-chip-type-$ex', `cartridge type ${hex} declares a super-fx variant / st010/st011/st018 family chip; the header alone does not distinguish them`];
  }
  if (high === 0x0f) {
    return ['cx4/spc7110/srtc', `cartridge type ${hex} declares a cx4, spc7110, or s-rtc family chip; the header alone does not distinguish them`];
  }
  return ['unknown-enhancement-chip', `cartridge type ${hex} declares an unidentified coprocessor`];
}

// parse and validate a cartridge image without mutating anything.
// throws load-rejected naming the refusal. used by loadMedia and by
// the shell-facing inspect path that sizes persistent storage.
export function inspectSnesCartridge(input) {
  if (!(input instanceof Uint8Array)) {
    throw loadRejected('malformed-image', 'cartridge image must be a Uint8Array');
  }
  let bytes = input;
  let copierHeader = false;
  if (bytes.length % 1024 === 512) {
    bytes = bytes.subarray(512);
    copierHeader = true;
  }
  if (bytes.length < 32768 || bytes.length > 6 * 1024 * 1024) {
    throw loadRejected(
      'image-size-out-of-range',
      `stripped image is ${bytes.length} bytes; the declared range is 32 kb to 6 mb`,
    );
  }
  if (bytes.length % 32768 !== 0) {
    throw loadRejected(
      'truncated-or-padded-image',
      `stripped image is ${bytes.length} bytes, not a multiple of 32 kb`,
    );
  }
  const scored = HEADER_CANDIDATES
    .map((candidate) => ({ ...candidate, score: scoreCandidate(bytes, candidate) }))
    .filter((candidate) => candidate.score !== null)
    .sort((left, right) => right.score - left.score);
  const best = scored[0];
  if (best === undefined || best.score < 6) {
    throw loadRejected(
      'no-cartridge-header',
      `no internal header candidate scored at least 6 (best ${best === undefined ? 'none in image' : best.score}); zeroed-header images are refused by declaration`,
    );
  }
  if (scored.length > 1 && best.score - scored[1].score <= 1) {
    throw loadRejected(
      'ambiguous-cartridge-header',
      `${best.mapping} scored ${best.score} and ${scored[1].mapping} scored ${scored[1].score}; a tie or near-tie within 1 point is refused by declaration`,
    );
  }
  const at = best.offset;
  const mapMode = bytes[at + 0x15];
  const cartridgeType = bytes[at + 0x16];
  const region = bytes[at + 0x19];
  const chip = chipRefusal(mapMode, cartridgeType);
  if (chip !== null) {
    throw loadRejected(
      `enhancement-chip-absent-${chip[0]}`,
      `${chip[1]}; enhancement chips are declared absent in this core and the cartridge is refused by chip name, never run with the chip ignored`,
    );
  }
  if (PAL_REGIONS.has(region)) {
    throw loadRejected(
      'pal-region-cartridge',
      `header region ${region} declares a pal cartridge; this core is ntsc only and has no pal mode to fall back to`,
    );
  }
  const typeLow = cartridgeType & 0x0f;
  const sramSizeByte = bytes[at + 0x18];
  let sramSize = sramSizeByte === 0 ? 0 : 1024 << sramSizeByte;
  if (sramSize === 0 && (typeLow === 1 || typeLow === 2)) sramSize = 8192;
  const battery = typeLow === 2;
  let title = '';
  for (let index = 0; index < 21; index += 1) {
    const byte = bytes[at + index];
    title += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' ';
  }
  return {
    mapping: best.mapping,
    mapMode,
    cartridgeType,
    region,
    title: title.trimEnd(),
    romSize: bytes.length,
    declaredRomSize: 1024 << bytes[at + 0x17],
    sramSize,
    battery,
    copierHeader,
    headerOffset: at,
    detectionScore: best.score,
    strippedBytes: bytes,
  };
}

function freshChannel() {
  return {
    dmap: 0, bbad: 0, a1t: 0, a1b: 0, das: 0, dasb: 0, a2a: 0,
    ntrl: 0, storage: 0, hdmaActive: false, hdmaEnded: false,
    hdmaFirstLine: false, hdmaData: [0, 0, 0, 0], hdmaDataLen: 0,
  };
}

function freshVoice() {
  return {
    brrAddr: 0, sampleIndexFixed: 0,
    decoded: new Array(16).fill(0), prev: 0, prev2: 0,
    decodedPrev: [0, 0], decodedNext: [0, 0],
    envLevel: 0, envPhase: 4, envTick: 0,
    keyOnPending: false, ended: true, lastOut: 0,
  };
}

// scanline priority orders, packed: obj class c = c;
// bg layer l priority p = 4 + l*2 + p. front to back, per mode
// (hardware tables; the reader spec's single default table put
// obj0 ahead of bg3p1 in mode 1 and bg1p0/bg2p0 ahead of
// bg3p1/bg4p1 in mode 0 — reader defect, corrected 2027-01-01
// after dkc sprites vanished behind bg layers).
const SNES_ORDER_MODE0 = [3, 5, 7, 2, 9, 11, 1, 4, 6, 0, 8, 10];
const SNES_ORDER_MODE1_BG3 = [9, 3, 5, 7, 2, 4, 6, 1, 0, 8];
const SNES_ORDER_MODE1 = [3, 5, 7, 2, 4, 6, 1, 9, 0, 8];
const SNES_ORDER_MODE2 = [3, 5, 2, 7, 1, 4, 0, 6];
const SNES_ORDER_MODE6 = [3, 5, 2, 1, 4, 0];
const SNES_ORDER_MODE7 = [3, 5, 2, 4, 1, 0];
// plane-byte expansion: byte -> 8 nibbles, column c at bits
// c*4, value = bit (7-c). or-ing shifted expansions decodes a
// tile row in depth table lookups instead of depth*8 bit tests
// (renderBgLine was 30% of quantum under profile, oz battery
// perf 2027-01-01).
const SNES_PLANE_EXPAND = (() => {
  const table = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte += 1) {
    let packed = 0;
    for (let column = 0; column < 8; column += 1) {
      packed |= ((byte >> (7 - column)) & 1) << (column * 4);
    }
    table[byte] = packed;
  }
  return table;
})();

const SNES_ORDERS = [
  SNES_ORDER_MODE0, SNES_ORDER_MODE1, SNES_ORDER_MODE2,
  SNES_ORDER_MODE2, SNES_ORDER_MODE2, SNES_ORDER_MODE2,
  SNES_ORDER_MODE6, SNES_ORDER_MODE7,
];

// dsp voice interpolation: 4-tap gaussian kernel (hardware shape;
// exact coefficient table is a declared approximation). linear
// interpolation left spectral images that read as bitcrush on
// high-pitch voices (oz, dkc 2027-01-01). weights per 1/256
// fraction step, taps at position-1..position+2, sum 4096.
const SNES_GAUSS = (() => {
  const table = new Int32Array(256 * 4);
  const sigma = 0.6;
  for (let step = 0; step < 256; step += 1) {
    const frac = step / 256;
    let sum = 0;
    const raw = [];
    for (let tap = 0; tap < 4; tap += 1) {
      const distance = (tap - 1) - frac;
      const weight = Math.exp(-(distance * distance) / (2 * sigma * sigma));
      raw.push(weight);
      sum += weight;
    }
    let assigned = 0;
    for (let tap = 0; tap < 4; tap += 1) {
      const value = tap === 3
        ? 4096 - assigned
        : Math.round((raw[tap] / sum) * 4096);
      table[step * 4 + tap] = value;
      assigned += value;
    }
  }
  return table;
})();

export class SnesCore {
  constructor(config = {}) {
    if (config === null || typeof config !== 'object') {
      throw snesError('bad-config', 'snes core config must be an object');
    }
    this.romBytes = null;
    this.romHash = null;
    this.cartridge = null;
    this.pendingInputMasks = [0, 0];
    this.completedFrame = null;
    this.sampleSink = null;
    this.advancedMaster = 0;
    this.extraMaster = 0;
    // render scratch, not machine state: typed-array scanline
    // buffers reused every line (per-pixel objects were the frame
    // budget: ~100ms/quantum headless, gc-dominated).
    this.renderScratch = {
      bgColor: new Int32Array(4 * 512),
      bgPriority: new Uint8Array(4 * 512),
      objColor: new Int32Array(4 * 512),
      masks: new Uint8Array(6 * 512),
      expandLut: new Uint8Array(32),
      expandBrightness: -1,
      tileRow: new Uint8Array(8),
      bgColorLut: new Int32Array(16),
      composeEntries: new Int8Array(16),
      composeEntriesSub: new Int8Array(16),
      composeMask: new Int16Array(16),
      composeMaskSub: new Int16Array(16),
      lineHires: new Uint8Array(240),
    };
    this.state = this.freshState(null, new Uint8Array(0));
  }

  // declared power-on state. cartridge is the inspected header (null
  // before any load); sram is the initial persistent bytes or zeros
  // at the declared size. pc is loaded from the reset vector by
  // loadMedia once rom banking exists.
  freshState(cartridge, sram) {
    return {
      loaded: false,
      quantumIndex: 0,
      framePhase: 0,
      resetPendingMaster: 0,
      spcRemainder: 0,
      dspSampleAcc: 0,
      fieldParity: 0,
      inputMasks: [0, 0],
      persistentDirty: false,
      cpu: {
        a: 0, x: 0, y: 0, s: 0x01ff, d: 0, pc: 0, pbr: 0, dbr: 0,
        p: 0x34, e: true, halted: 0,
        nmiFlag: false, nmiAsserted: false, timerIrq: false,
      },
      regs: {
        nmitimen: 0, wrio: 0, wrmpya: 0, wrdiv: 0, wrdivb: 0,
        divResult: 0, mpyResult: 0, pendingDiv: 0, pendingMpy: 0,
        busyKind: 0, busyRemaining: 0, htime: 0, vtime: 0, memsel: 0,
        joyAuto: [0, 0, 0, 0], joyAutoPending: [0, 0, 0, 0],
        autoJoyBusyRemaining: 0, wramPortAddr: 0,
      },
      wram: new Uint8Array(131072),
      sram: Uint8Array.from(sram),
      ppu: {
        inidisp: 0x8f, obsel: 0, oamAddr: 0, oamRotation: false,
        oamReloadPending: false, oamReloadValue: 0,
        oamInternalAddr: 0, oamPairLatch: 0, oamPairPending: false,
        oamFirstSprite: 0,
        bgmode: 0, mosaic: 0, bgSc: [0, 0, 0, 0], bg12nba: 0, bg34nba: 0,
        scroll: [0, 0, 0, 0, 0, 0, 0, 0], latchPhase: false,
        vmain: 0, vmadd: 0, prefetch: [0, 0], m7sel: 0,
        m7: [0, 0, 0, 0, 0, 0], cgadd: 0,
        cgWriteLatch: 0, cgWritePhase: false, cgReadPhase: false,
        w12sel: 0, w34sel: 0, wobjsel: 0, wh: [0, 0, 0, 0],
        wbglog: 0, wobjlog: 0, tm: 0, ts: 0, tmw: 0, tsw: 0,
        cgwsel: 0, cgadsub: 0, fixedColor: 0, setini: 0,
        ophct: 0, opvct: 0, ophctPhase: false, opvctPhase: false,
        stat77Flags: 0, frameHires: false, frameLinesRendered: 0,
        framePixels: new Uint8Array(SNES_FRAME_PIXEL_BYTES),
      },
      ppuMem: {
        vram: new Uint8Array(65536),
        oam: new Uint8Array(544),
        cgram: new Uint8Array(512),
      },
      dma: {
        hdmaen: 0, hdmaenFrame: 0,
        channels: Array.from({ length: 8 }, () => freshChannel()),
      },
      joy: { strobe: false, latched: [0, 0], position: [0, 0] },
      audio: {
        a: 0, x: 0, y: 0, sp: 0xef, pc: 0xffc0, psw: 0, halted: false,
        iplMode: 0, iplDest: 0, iplIndex: 0, iplLastEcho: 0,
        control: 0x80, dspAddr: 0,
        portsIn: [0, 0, 0, 0], portsOut: [0xaa, 0xbb, 0, 0],
        aux: [0, 0],
        timerTargets: [0, 0, 0], timerInternal: [0, 0, 0],
        timerOutput: [0, 0, 0], timerPhase: [0, 0, 0],
        ram: new Uint8Array(65536),
        dspRegs: (() => { const regs = new Uint8Array(128); regs[0x6c] = 0xe0; return regs; })(),
        voices: Array.from({ length: 8 }, () => freshVoice()),
        endx: 0, noiseLfsr: 1, noiseTick: 0, echoPos: 0,
      },
    };
  }

  declaration() {
    return snesDeclaration();
  }

  sessionHeaderFields() {
    return {
      mapping: this.cartridge === null ? null : this.cartridge.mapping,
      sramSize: this.cartridge === null ? 0 : this.cartridge.sramSize,
      battery: this.cartridge === null ? false : this.cartridge.battery,
    };
  }

  inspectMedia(bytes) {
    const cartridge = inspectSnesCartridge(bytes);
    return {
      romHash: sha256Hex(cartridge.strippedBytes),
      romSize: cartridge.romSize,
      cartridge: publicCartridge(cartridge),
      persistentBytesLength: cartridge.battery ? cartridge.sramSize : 0,
    };
  }

  loadMedia(bytes, options = {}) {
    const cartridge = inspectSnesCartridge(bytes);
    const supplied = options.persistentBytes ?? null;
    if (supplied !== null) {
      if (!cartridge.battery) {
        throw loadRejected(
          'persistent-bytes-not-declared',
          'initial persistent bytes supplied but the cartridge has no battery-backed sram',
        );
      }
      if (!(supplied instanceof Uint8Array) || supplied.length !== cartridge.sramSize) {
        throw loadRejected(
          'persistent-bytes-size',
          `initial persistent bytes must be exactly ${cartridge.sramSize} bytes for this cartridge, got ${supplied?.length ?? 'non-bytes'}`,
        );
      }
    }
    const romHash = sha256Hex(cartridge.strippedBytes);
    const state = this.freshState(
      cartridge,
      supplied === null ? new Uint8Array(cartridge.sramSize) : supplied,
    );
    state.loaded = true;
    this.state = state;
    this.romBytes = Uint8Array.from(cartridge.strippedBytes);
    this.romHash = romHash;
    this.cartridge = cartridge;
    this.pendingInputMasks = [0, 0];
    this.completedFrame = null;
    this.state.cpu.pc = this.readBus(0, 0xfffc) | (this.readBus(0, 0xfffd) << 8);
    return {
      romHash,
      romSize: cartridge.romSize,
      cartridge: publicCartridge(cartridge),
      persistentBytesLength: cartridge.battery ? cartridge.sramSize : 0,
    };
  }

  setInputs(portId, values) {
    try {
      if (portId === 'controllers') {
        this.pendingInputMasks = snesFrameValuesToMasks(values ?? {});
      } else if (portId === 'controller-1' || portId === 'controller-2') {
        const index = portId === 'controller-1' ? 0 : 1;
        this.pendingInputMasks[index] = snesPortValuesToMask(values ?? {});
      } else {
        throw new Error(`undeclared input port: ${portId}`);
      }
    } catch (error) {
      throw snesError('undeclared-input', error.message);
    }
  }

  persistentStorageHandshake() {
    if (this.cartridge === null || !this.cartridge.battery) {
      return { present: false, bytes: null, dirty: false, battery: false };
    }
    const ramBytes = this.state.sram;
    return {
      present: true,
      // lazy: shell pickup polls every quantum; copying ram
      // each poll (128kb gbc) ate cycles. copy on read only.
      get bytes() { return Uint8Array.from(ramBytes); },
      dirty: this.state.persistentDirty,
      battery: true,
    };
  }

  clearPersistentDirty() {
    this.state.persistentDirty = false;
  }

  getState() {
    return encodeSnesState(this.state, this.cartridge);
  }

  cartridgeConfigForHash() {
    if (this.cartridge === null) return null;
    return { romHash: this.romHash, ...publicCartridge(this.cartridge) };
  }

  stateHash() {
    return computeSnesStateHash({
      cartridge: this.cartridgeConfigForHash(),
      state: this.state,
    });
  }

  snapshot() {
    return {
      header: {
        coreId: SNES_CORE_ID,
        coreVersion: SNES_CORE_VERSION,
        romHash: this.romHash,
        romSize: this.cartridge === null ? 0 : this.cartridge.romSize,
        mapping: this.cartridge === null ? null : this.cartridge.mapping,
        sramSize: this.cartridge === null ? 0 : this.cartridge.sramSize,
        battery: this.cartridge === null ? false : this.cartridge.battery,
        region: this.cartridge === null ? null : this.cartridge.region,
        mapMode: this.cartridge === null ? null : this.cartridge.mapMode,
        cartridgeType: this.cartridge === null ? null : this.cartridge.cartridgeType,
        quantumIndex: this.state.quantumIndex,
        inputManifestHash: SNES_INPUT_MANIFEST.hash,
        stateSchemaVersion: SNES_STATE_SCHEMA_VERSION,
        behavioralSpecVersion: SNES_BEHAVIORAL_SPEC_VERSION,
        completeness: 'complete',
        privateExtension: null,
        timestamp: new Date().toISOString(),
        audioSampleRate: SNES_AUDIO_SAMPLE_RATE,
        audioMapping: SNES_AUDIO_MAPPING_ID,
        snapshotPhase: 'quantum-boundary-only',
      },
      state: this.getState(),
    };
  }

  restore(snapshot) {
    try {
      this.validateSnapshot(snapshot);
      const decoded = decodeSnesState(snapshot.state, this.cartridge);
      if (decoded.quantumIndex !== snapshot.header.quantumIndex) {
        throw new Error('snapshot header quantumIndex does not match state quantumIndex');
      }
      if (!decoded.loaded) {
        throw new Error('snapshot state is not loaded');
      }
      this.state = decoded;
      this.pendingInputMasks = [...decoded.inputMasks];
      this.completedFrame = null;
    } catch (error) {
      throw snesError('restore-rejected', error.message);
    }
  }

  validateSnapshot(snapshot) {
    if (snapshot === null || typeof snapshot !== 'object' || snapshot.header === undefined) {
      throw new Error('snapshot must carry a header and state');
    }
    if (this.cartridge === null) {
      throw new Error('no cartridge loaded; load media before restoring a snapshot');
    }
    const header = snapshot.header;
    const checks = [
      ['coreId', header.coreId, SNES_CORE_ID],
      ['stateSchemaVersion', header.stateSchemaVersion, SNES_STATE_SCHEMA_VERSION],
      ['behavioralSpecVersion', header.behavioralSpecVersion, SNES_BEHAVIORAL_SPEC_VERSION],
      ['inputManifestHash', header.inputManifestHash, SNES_INPUT_MANIFEST.hash],
      ['completeness', header.completeness, 'complete'],
      ['privateExtension', header.privateExtension, null],
      ['romHash', header.romHash, this.romHash],
      ['romSize', header.romSize, this.cartridge.romSize],
      ['mapping', header.mapping, this.cartridge.mapping],
      ['sramSize', header.sramSize, this.cartridge.sramSize],
      ['battery', header.battery, this.cartridge.battery],
      ['region', header.region, this.cartridge.region],
      ['mapMode', header.mapMode, this.cartridge.mapMode],
      ['cartridgeType', header.cartridgeType, this.cartridge.cartridgeType],
      ['audioSampleRate', header.audioSampleRate, SNES_AUDIO_SAMPLE_RATE],
      ['audioMapping', header.audioMapping, SNES_AUDIO_MAPPING_ID],
      ['snapshotPhase', header.snapshotPhase, 'quantum-boundary-only'],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) {
        throw new Error(`snapshot header mismatch: ${field}`);
      }
    }
  }

  // declared optional mutator capability; the runtime records pokes
  // and resets as mutator events so replay stays honest.
  pokeRegister(index, value) {
    const wordNames = ['a', 'x', 'y', 's', 'd', 'pc'];
    if (Number.isInteger(index) && index >= 0 && index < wordNames.length) {
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        throw snesError('poke-rejected', `pokeRegister index ${index} (${wordNames[index]}) needs value 0..65535`);
      }
      this.state.cpu[wordNames[index]] = value;
      return;
    }
    if (index === 6 || index === 7) {
      if (!Number.isInteger(value) || value < 0 || value > 255) {
        throw snesError('poke-rejected', 'pokeRegister index 6/7 (pbr/dbr) needs value 0..255');
      }
      this.state.cpu[index === 6 ? 'pbr' : 'dbr'] = value;
      return;
    }
    throw snesError('poke-rejected', 'pokeRegister needs index 0..7 (a x y s d pc pbr dbr)');
  }

  pokeMemory(address, value) {
    if (!Number.isInteger(address) || address < 0 || address > 16777215
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw snesError('poke-rejected', 'pokeMemory needs address 0..16777215 (bank<<16|offset) and value 0..255');
    }
    this.writeBus(address >> 16, address & 0xffff, value);
    this.extraMaster = 0;
  }

  // reset event at a quantum boundary: sequence applies now, its 7
  // accesses are queued and charged into the next quantum. the frame
  // does not restart; audio keeps running (reader spec, reset state).
  reset() {
    if (this.cartridge === null) {
      throw snesError('no-media', 'load media before resetting the core');
    }
    const state = this.state;
    const cpu = state.cpu;
    cpu.e = true;
    cpu.p |= 0x34;
    cpu.p &= ~0x08;
    cpu.s = 0x0100 | ((cpu.s - 3) & 0xff);
    cpu.x &= 0xff;
    cpu.y &= 0xff;
    cpu.pbr = 0;
    cpu.dbr = 0;
    cpu.halted = 0;
    cpu.pc = this.readBus(0, 0xfffc) | (this.readBus(0, 0xfffd) << 8);
    state.ppu.inidisp |= 0x80;
    state.regs.nmitimen = 0;
    state.dma.hdmaen = 0;
    cpu.timerIrq = false;
    cpu.nmiAsserted = false;
    state.resetPendingMaster = 56;
  }

  // declared optional inspection capability: cpu-path read with no
  // side effects (status does not clear, counters do not latch,
  // ports do not shift).
  readMemory(address) {
    if (!Number.isInteger(address) || address < 0 || address > 16777215) {
      throw snesError('inspect-rejected', 'readMemory needs address 0..16777215 (bank<<16|offset)');
    }
    return this.readBus(address >> 16, address & 0xffff, false);
  }

  // ---- cartridge mapping -------------------------------------------

  romOffset(bank, address) {
    const size = this.romBytes.length;
    const mapping = this.cartridge.mapping;
    if (mapping === 'lorom') {
      if (address >= 0x8000) {
        const chunks = size / 32768;
        return ((bank & 0x7f) % chunks) * 32768 + (address - 0x8000);
      }
      if (bank >= 0x40 && bank <= 0x7d) {
        const chunks = size / 32768;
        return ((2 * (bank - 0x40)) % chunks) * 32768 + address;
      }
      return -1;
    }
    if (mapping === 'hirom') {
      const chunks = size / 65536;
      if (bank >= 0x40 && bank <= 0x7d) return ((bank - 0x40) % chunks) * 65536 + address;
      if (bank >= 0xc0) return ((bank - 0xc0) % chunks) * 65536 + address;
      if (address >= 0x8000) return ((bank & 0x3f) % chunks) * 65536 + address;
      return -1;
    }
    // exhirom: first 4 mb and the remainder swap bank groups.
    if (bank >= 0xc0) {
      const chunks = Math.min(size, 0x400000) / 65536;
      return ((bank - 0xc0) % chunks) * 65536 + address;
    }
    const rest = size - 0x400000;
    if (rest <= 0) return -1;
    const chunks = Math.max(1, Math.floor(rest / 65536));
    let chunk = null;
    if (bank >= 0x40 && bank <= 0x7d) chunk = bank - 0x40;
    else if (address >= 0x8000) chunk = bank & 0x3f;
    if (chunk === null) return -1;
    return 0x400000 + (chunk % chunks) * 65536 + address;
  }

  sramOffset(bank, address) {
    const size = this.cartridge.sramSize;
    if (size === 0) return -1;
    if (this.cartridge.mapping === 'lorom') {
      if (((bank >= 0x70 && bank <= 0x7d) || bank >= 0xf0) && address < 0x8000) {
        return (((bank & 0x7f) - 0x70) * 32768 + address) % size;
      }
      if (size <= 8192 && (bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf))
        && address >= 0x6000 && address < 0x8000) {
        return (address - 0x6000) % size;
      }
      return -1;
    }
    if ((bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf))
      && address >= 0x6000 && address < 0x8000) {
      return ((bank % 32) * 8192 + (address - 0x6000)) % size;
    }
    return -1;
  }

  accessSpeed(bank, address) {
    if ((bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf))
      && address >= 0x4000 && address < 0x4200) return 12;
    if ((this.state.regs.memsel & 1) !== 0) {
      if (bank >= 0xc0) return 6;
      if (bank >= 0x80 && bank <= 0xbf && address >= 0x8000) return 6;
    }
    return 8;
  }

  visibleLines() {
    return (this.state.ppu.setini & 0x04) !== 0 ? 239 : 224;
  }

  scanline() {
    return Math.floor(this.state.framePhase / SNES_SCANLINE_MASTER_CYCLES);
  }

  linePosition() {
    return this.state.framePhase % SNES_SCANLINE_MASTER_CYCLES;
  }

  inVblank() {
    return this.scanline() >= this.visibleLines();
  }

  // ---- bus ----------------------------------------------------------

  readBus(bank, address, sideEffects = true) {
    const state = this.state;
    if (bank === 0x7e || bank === 0x7f) {
      return state.wram[((bank - 0x7e) << 16) | address];
    }
    if (bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf)) {
      if (address < 0x2000) return state.wram[address];
      if (address >= 0x2100 && address < 0x2140) {
        return this.ppuRegisterRead(address, sideEffects);
      }
      if (address >= 0x2140 && address < 0x2144) {
        return state.audio.portsOut[address - 0x2140];
      }
      if (address === 0x2180) {
        const value = state.wram[state.regs.wramPortAddr];
        if (sideEffects) {
          state.regs.wramPortAddr = (state.regs.wramPortAddr + 1) & 0x1ffff;
        }
        return value;
      }
      if (address === 0x4016 || address === 0x4017) {
        return this.joypadSerialRead(address - 0x4016, sideEffects);
      }
      if (address >= 0x4200 && address < 0x4220) {
        return this.cpuRegisterRead(address, sideEffects);
      }
      if (address >= 0x4300 && address < 0x4380) {
        return this.dmaRegisterRead(address);
      }
    }
    const sramAt = this.sramOffset(bank, address);
    if (sramAt >= 0) return state.sram[sramAt];
    const romAt = this.romOffset(bank, address);
    if (romAt >= 0 && romAt < this.romBytes.length) return this.romBytes[romAt];
    return 0;
  }

  writeBus(bank, address, value) {
    const state = this.state;
    value &= 0xff;
    if (bank === 0x7e || bank === 0x7f) {
      state.wram[((bank - 0x7e) << 16) | address] = value;
      return;
    }
    if (bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf)) {
      if (address < 0x2000) {
        state.wram[address] = value;
        return;
      }
      if (address >= 0x2100 && address < 0x2140) {
        this.ppuRegisterWrite(address, value);
        return;
      }
      if (address >= 0x2140 && address < 0x2144) {
        state.audio.portsIn[address - 0x2140] = value;
        return;
      }
      if (address === 0x2180) {
        state.wram[state.regs.wramPortAddr] = value;
        state.regs.wramPortAddr = (state.regs.wramPortAddr + 1) & 0x1ffff;
        return;
      }
      if (address >= 0x2181 && address <= 0x2183) {
        const shift = (address - 0x2181) * 8;
        const mask = address === 0x2183 ? 0x01 : 0xff;
        state.regs.wramPortAddr = (state.regs.wramPortAddr & ~(mask << shift))
          | ((value & mask) << shift);
        return;
      }
      if (address === 0x4016) {
        this.joypadStrobeWrite(value);
        return;
      }
      if (address >= 0x4200 && address < 0x4220) {
        this.cpuRegisterWrite(address, value);
        return;
      }
      if (address >= 0x4300 && address < 0x4380) {
        this.dmaRegisterWrite(address, value);
        return;
      }
    }
    const sramAt = this.sramOffset(bank, address);
    if (sramAt >= 0) {
      state.sram[sramAt] = value;
      if (this.cartridge.battery) state.persistentDirty = true;
    }
    // writes to rom and unmapped space are ignored (declared).
  }

  joypadSerialRead(port, sideEffects) {
    const joy = this.state.joy;
    if (joy.strobe) {
      return this.state.inputMasks[port] & 1;
    }
    const position = joy.position[port];
    let bit;
    if (position < 12) bit = (joy.latched[port] >> position) & 1;
    else if (position < 16) bit = 0;
    else bit = 1;
    if (sideEffects && position < 16) joy.position[port] = position + 1;
    return bit;
  }

  joypadStrobeWrite(value) {
    const joy = this.state.joy;
    const strobe = (value & 1) !== 0;
    if (strobe || joy.strobe) {
      joy.latched = [...this.state.inputMasks];
      joy.position = [0, 0];
    }
    joy.strobe = strobe;
  }

  // ---- cpu registers ------------------------------------------------

  cpuRegisterRead(address, sideEffects) {
    const state = this.state;
    const regs = state.regs;
    switch (address) {
      case 0x4210: {
        const value = (state.cpu.nmiFlag ? 0x80 : 0) | 2;
        if (sideEffects) state.cpu.nmiFlag = false;
        return value;
      }
      case 0x4211: {
        const value = state.cpu.timerIrq ? 0x80 : 0;
        if (sideEffects) state.cpu.timerIrq = false;
        return value;
      }
      case 0x4212:
        return (this.inVblank() ? 0x80 : 0)
          | (this.linePosition() >= 1092 ? 0x40 : 0)
          | (regs.autoJoyBusyRemaining > 0 ? 1 : 0);
      case 0x4213:
        return regs.wrio;
      case 0x4214: return regs.divResult & 0xff;
      case 0x4215: return regs.divResult >> 8;
      case 0x4216: return regs.mpyResult & 0xff;
      case 0x4217: return regs.mpyResult >> 8;
      default:
        if (address >= 0x4218 && address <= 0x421f) {
          return regs.joyAuto[address - 0x4218] ?? 0;
        }
        return 0;
    }
  }

  cpuRegisterWrite(address, value) {
    const state = this.state;
    const regs = state.regs;
    switch (address) {
      case 0x4200: {
        const wasEnabled = (regs.nmitimen & 0x80) !== 0;
        regs.nmitimen = value;
        if (!wasEnabled && (value & 0x80) !== 0 && this.inVblank()
          && state.cpu.nmiFlag) {
          state.cpu.nmiAsserted = true;
        }
        break;
      }
      case 0x4201: regs.wrio = value; break;
      case 0x4202: regs.wrmpya = value; break;
      case 0x4203:
        regs.pendingMpy = regs.wrmpya * value;
        regs.busyKind = 1;
        regs.busyRemaining = 64;
        break;
      case 0x4204: regs.wrdiv = (regs.wrdiv & 0xff00) | value; break;
      case 0x4205: regs.wrdiv = (regs.wrdiv & 0x00ff) | (value << 8); break;
      case 0x4206: {
        regs.wrdivb = value;
        if (value === 0) {
          regs.pendingDiv = 0xffff;
          regs.pendingMpy = regs.wrdiv;
        } else {
          regs.pendingDiv = Math.floor(regs.wrdiv / value);
          regs.pendingMpy = regs.wrdiv % value;
        }
        regs.busyKind = 2;
        regs.busyRemaining = 128;
        break;
      }
      case 0x4207: regs.htime = (regs.htime & 0x100) | value; break;
      case 0x4208: regs.htime = (regs.htime & 0x0ff) | ((value & 1) << 8); break;
      case 0x4209: regs.vtime = (regs.vtime & 0x100) | value; break;
      case 0x420a: regs.vtime = (regs.vtime & 0x0ff) | ((value & 1) << 8); break;
      case 0x420b: this.runGeneralDma(value); break;
      case 0x420c: state.dma.hdmaen = value; break;
      case 0x420d: regs.memsel = value & 1; break;
      default: break;
    }
  }

  // ---- dma / hdma ----------------------------------------------------

  dmaRegisterRead(address) {
    const channel = this.state.dma.channels[(address >> 4) & 7];
    switch (address & 0x0f) {
      case 0x0: return channel.dmap;
      case 0x1: return channel.bbad;
      case 0x2: return channel.a1t & 0xff;
      case 0x3: return channel.a1t >> 8;
      case 0x4: return channel.a1b;
      case 0x5: return channel.das & 0xff;
      case 0x6: return channel.das >> 8;
      case 0x7: return channel.dasb;
      case 0x8: return channel.a2a & 0xff;
      case 0x9: return channel.a2a >> 8;
      case 0xa: return channel.ntrl;
      case 0xb: return channel.storage;
      default: return 0;
    }
  }

  dmaRegisterWrite(address, value) {
    const channel = this.state.dma.channels[(address >> 4) & 7];
    switch (address & 0x0f) {
      case 0x0: channel.dmap = value; break;
      case 0x1: channel.bbad = value; break;
      case 0x2: channel.a1t = (channel.a1t & 0xff00) | value; break;
      case 0x3: channel.a1t = (channel.a1t & 0x00ff) | (value << 8); break;
      case 0x4: channel.a1b = value; break;
      case 0x5: channel.das = (channel.das & 0xff00) | value; break;
      case 0x6: channel.das = (channel.das & 0x00ff) | (value << 8); break;
      case 0x7: channel.dasb = value; break;
      case 0x8: channel.a2a = (channel.a2a & 0xff00) | value; break;
      case 0x9: channel.a2a = (channel.a2a & 0x00ff) | (value << 8); break;
      case 0xa: channel.ntrl = value; break;
      case 0xb: channel.storage = value; break;
      default: break;
    }
  }

  dmaPattern(dmap) {
    return [[0], [0, 1], [0, 0], [0, 0, 1, 1], [0, 1, 2, 3], [0, 1, 0, 1], [0, 0], [0, 0, 1, 1]][dmap & 7];
  }

  dmaStep(dmap) {
    const mode = (dmap >> 3) & 3;
    if (mode === 0) return 1;
    if (mode === 2) return -1;
    return 0;
  }

  // general dma runs as part of the writing unit; its halt cost is
  // added to the unit's master-cycle span via extraMaster.
  runGeneralDma(mask) {
    for (let index = 0; index < 8; index += 1) {
      if ((mask & (1 << index)) === 0) continue;
      const channel = this.state.dma.channels[index];
      const pattern = this.dmaPattern(channel.dmap);
      const step = this.dmaStep(channel.dmap);
      const toCpu = (channel.dmap & 0x80) !== 0;
      let count = channel.das === 0 ? 65536 : channel.das;
      let cpuAddress = (channel.a1b << 16) | channel.a1t;
      let patternIndex = 0;
      const total = count;
      while (count > 0) {
        const ppuAddress = 0x2100 + channel.bbad + pattern[patternIndex % pattern.length];
        if (toCpu) {
          const value = this.readBus(0, ppuAddress & 0xffff);
          this.writeBus(cpuAddress >> 16, cpuAddress & 0xffff, value);
        } else {
          const value = this.readBus(cpuAddress >> 16, cpuAddress & 0xffff);
          this.writeBus(0, ppuAddress & 0xffff, value);
        }
        cpuAddress = (cpuAddress + step) & 0xffffff;
        patternIndex += 1;
        count -= 1;
      }
      channel.a1t = cpuAddress & 0xffff;
      channel.a1b = cpuAddress >> 16;
      channel.das = 0;
      this.extraMaster += 8 + total * 8;
    }
  }

  hdmaInitFrame() {
    const dma = this.state.dma;
    dma.hdmaenFrame = dma.hdmaen;
    for (let index = 0; index < 8; index += 1) {
      const channel = dma.channels[index];
      channel.hdmaActive = false;
      channel.hdmaEnded = false;
      channel.hdmaDataLen = 0;
      if ((dma.hdmaenFrame & (1 << index)) !== 0) {
        channel.a2a = channel.a1t;
        this.hdmaReadEntry(channel);
      }
    }
  }

  hdmaReadEntry(channel) {
    const count = this.readBus(channel.a1b, channel.a2a);
    channel.a2a = (channel.a2a + 1) & 0xffff;
    if (count === 0) {
      channel.ntrl = 0;
      channel.hdmaActive = false;
      channel.hdmaEnded = true;
      channel.hdmaDataLen = 0;
      return;
    }
    channel.ntrl = count;
    channel.hdmaActive = true;
    channel.hdmaEnded = false;
    channel.hdmaFirstLine = true;
    const patternLength = this.dmaPattern(channel.dmap).length;
    if ((channel.dmap & 0x40) !== 0) {
      const low = this.readBus(channel.a1b, channel.a2a);
      const high = this.readBus(channel.a1b, (channel.a2a + 1) & 0xffff);
      channel.a2a = (channel.a2a + 2) & 0xffff;
      channel.das = low | (high << 8);
      channel.hdmaDataLen = patternLength;
    } else {
      channel.hdmaData = [0, 0, 0, 0];
      for (let index = 0; index < patternLength; index += 1) {
        channel.hdmaData[index] = this.readBus(channel.a1b, (channel.a2a + index) & 0xffff);
      }
      channel.a2a = (channel.a2a + patternLength) & 0xffff;
      channel.hdmaDataLen = patternLength;
    }
  }

  // hdma transfers for the line that just ended; cost charged as
  // master time taken from the following line.
  hdmaTransferLine() {
    const dma = this.state.dma;
    for (let index = 0; index < 8; index += 1) {
      const channel = dma.channels[index];
      if (!channel.hdmaActive) continue;
      const repeat = (channel.ntrl & 0x80) !== 0;
      if (repeat || channel.hdmaFirstLine) {
        const pattern = this.dmaPattern(channel.dmap);
        const toCpu = (channel.dmap & 0x80) !== 0;
        for (let byteIndex = 0; byteIndex < pattern.length; byteIndex += 1) {
          const ppuAddress = 0x2100 + channel.bbad + pattern[byteIndex];
          if ((channel.dmap & 0x40) !== 0) {
            const dataAddress = (channel.das + byteIndex) & 0xffff;
            if (toCpu) {
              this.writeBus(channel.dasb, dataAddress, this.readBus(0, ppuAddress));
            } else {
              this.writeBus(0, ppuAddress, this.readBus(channel.dasb, dataAddress));
            }
          } else if (toCpu) {
            channel.hdmaData[byteIndex] = this.readBus(0, ppuAddress);
          } else {
            this.writeBus(0, ppuAddress, channel.hdmaData[byteIndex]);
          }
        }
        this.extraMaster += 8 + pattern.length * 8;
      }
      channel.hdmaFirstLine = false;
      const lines = (channel.ntrl & 0x7f) - 1;
      if (lines <= 0) {
        this.hdmaReadEntry(channel);
      } else {
        channel.ntrl = (channel.ntrl & 0x80) | lines;
        if (repeat) {
          // repeat entries carry one data pattern per line in the
          // table (direct) or at successive indirect addresses.
          const patternLength = this.dmaPattern(channel.dmap).length;
          if ((channel.dmap & 0x40) !== 0) {
            channel.das = (channel.das + patternLength) & 0xffff;
          } else {
            for (let index = 0; index < patternLength; index += 1) {
              channel.hdmaData[index] = this.readBus(
                channel.a1b, (channel.a2a + index) & 0xffff,
              );
            }
            channel.a2a = (channel.a2a + patternLength) & 0xffff;
          }
        }
      }
    }
  }

  // ---- ppu registers --------------------------------------------------

  refillVramBuffer() {
    const ppu = this.state.ppu;
    const at = (ppu.vmadd & 0x7fff) * 2;
    ppu.prefetch = [this.state.ppuMem.vram[at], this.state.ppuMem.vram[at + 1]];
  }

  vramIncrement() {
    const ppu = this.state.ppu;
    const amount = [1, 32, 128, 128][ppu.vmain & 3];
    ppu.vmadd = (ppu.vmadd + amount) & 0x7fff;
  }

  ppuRegisterRead(address, sideEffects) {
    const state = this.state;
    const ppu = state.ppu;
    switch (address) {
      case 0x2134: case 0x2135: case 0x2136: {
        const m7a = ppu.m7[0] >= 0x8000 ? ppu.m7[0] - 0x10000 : ppu.m7[0];
        const product = m7a * (ppu.m7[1] & 0xff);
        return (product >> ((address - 0x2134) * 8)) & 0xff;
      }
      case 0x2137:
        if (sideEffects) {
          ppu.ophct = Math.floor(this.linePosition() / 4);
          ppu.opvct = this.scanline();
        }
        return 0;
      case 0x2138: {
        const value = state.ppuMem.oam[ppu.oamInternalAddr];
        if (sideEffects) {
          ppu.oamInternalAddr = (ppu.oamInternalAddr + 1) % 544;
        }
        return value;
      }
      case 0x2139: case 0x213a: {
        const high = address === 0x213a;
        const value = ppu.prefetch[high ? 1 : 0];
        // vmain bit 7 selects increment after high-byte access
        // (reader spec said bit 2 / bit 7 unused: reader defect,
        // corrected 2027-01-01; bit 2 is remapping mode low bit).
        if (sideEffects && ((ppu.vmain & 0x80) !== 0) === high) {
          this.vramIncrement();
          this.refillVramBuffer();
        }
        return value;
      }
      case 0x213b: {
        const at = ppu.cgadd * 2 + (ppu.cgReadPhase ? 1 : 0);
        const value = state.ppuMem.cgram[at] & (ppu.cgReadPhase ? 0x7f : 0xff);
        if (sideEffects) {
          if (ppu.cgReadPhase) ppu.cgadd = (ppu.cgadd + 1) & 0xff;
          ppu.cgReadPhase = !ppu.cgReadPhase;
        }
        return value;
      }
      case 0x213c: {
        const value = ppu.ophctPhase ? (ppu.ophct >> 8) & 1 : ppu.ophct & 0xff;
        if (sideEffects) ppu.ophctPhase = !ppu.ophctPhase;
        return value;
      }
      case 0x213d: {
        const value = ppu.opvctPhase ? (ppu.opvct >> 8) & 1 : ppu.opvct & 0xff;
        if (sideEffects) ppu.opvctPhase = !ppu.opvctPhase;
        return value;
      }
      case 0x213e:
        return (ppu.stat77Flags << 6) | 1;
      case 0x213f: {
        // stat78 bit 4: 0 = ntsc, 1 = pal. this core is ntsc-only
        // (pal cartridges refused at load), so bit 4 reads 0.
        const value = (state.fieldParity << 7) | 3;
        if (sideEffects) {
          ppu.latchPhase = false;
          ppu.ophctPhase = false;
          ppu.opvctPhase = false;
        }
        return value;
      }
      default:
        return 0;
    }
  }

  ppuRegisterWrite(address, value) {
    const state = this.state;
    const ppu = state.ppu;
    if (address >= 0x210d && address <= 0x2114) {
      const index = address - 0x210d;
      if (!ppu.latchPhase) {
        ppu.scroll[index] = (ppu.scroll[index] & 0x300) | value;
      } else {
        ppu.scroll[index] = (ppu.scroll[index] & 0x0ff) | ((value & 3) << 8);
      }
      ppu.latchPhase = !ppu.latchPhase;
      return;
    }
    if (address >= 0x211b && address <= 0x2120) {
      const index = address - 0x211b;
      if (!ppu.latchPhase) {
        ppu.m7[index] = (ppu.m7[index] & 0xff00) | value;
      } else {
        ppu.m7[index] = (ppu.m7[index] & 0x00ff) | (value << 8);
      }
      ppu.latchPhase = !ppu.latchPhase;
      return;
    }
    switch (address) {
      case 0x2100: {
        const wasForcedBlank = (ppu.inidisp & 0x80) !== 0;
        ppu.inidisp = value;
        // leaving forced blank triggers oam reset (hardware: the
        // 1->0 transition of inidisp bit 7 reloads the internal
        // oam address from oamaddr).
        if (wasForcedBlank && (value & 0x80) === 0) this.oamAddressReload();
        break;
      }
      case 0x2101: ppu.obsel = value; break;
      case 0x2102:
        ppu.oamAddr = (ppu.oamAddr & 0x100) | value;
        this.oamAddressReload();
        break;
      case 0x2103:
        ppu.oamAddr = (ppu.oamAddr & 0x0ff) | ((value & 1) << 8);
        ppu.oamRotation = (value & 0x80) !== 0;
        this.oamAddressReload();
        break;
      case 0x2104: {
        const at = ppu.oamInternalAddr;
        if (at < 512 && (at & 1) === 0) {
          ppu.oamPairLatch = value;
          ppu.oamPairPending = true;
        } else if (at < 512) {
          if (ppu.oamPairPending) state.ppuMem.oam[at - 1] = ppu.oamPairLatch;
          state.ppuMem.oam[at] = value;
          ppu.oamPairLatch = 0;
          ppu.oamPairPending = false;
        } else {
          state.ppuMem.oam[at] = value;
        }
        ppu.oamInternalAddr = (at + 1) % 544;
        this.oamRefreshFirstSprite();
        break;
      }
      case 0x2105: ppu.bgmode = value; break;
      case 0x2106: ppu.mosaic = value; break;
      case 0x2107: case 0x2108: case 0x2109: case 0x210a:
        ppu.bgSc[address - 0x2107] = value;
        break;
      case 0x210b: ppu.bg12nba = value; break;
      case 0x210c: ppu.bg34nba = value; break;
      case 0x2115: ppu.vmain = value; break;
      case 0x2116:
        ppu.vmadd = (ppu.vmadd & 0x7f00) | value;
        this.refillVramBuffer();
        break;
      case 0x2117:
        ppu.vmadd = (ppu.vmadd & 0x00ff) | ((value & 0x7f) << 8);
        this.refillVramBuffer();
        break;
      case 0x2118: case 0x2119: {
        const high = address === 0x2119;
        state.ppuMem.vram[(ppu.vmadd & 0x7fff) * 2 + (high ? 1 : 0)] = value;
        if (((ppu.vmain & 0x80) !== 0) === high) this.vramIncrement();
        break;
      }
      case 0x211a: ppu.m7sel = value; break;
      case 0x2121:
        ppu.cgadd = value;
        ppu.cgWritePhase = false;
        ppu.cgWriteLatch = 0;
        ppu.cgReadPhase = false;
        break;
      case 0x2122:
        if (!ppu.cgWritePhase) {
          ppu.cgWriteLatch = value;
          ppu.cgWritePhase = true;
        } else {
          state.ppuMem.cgram[ppu.cgadd * 2] = ppu.cgWriteLatch;
          state.ppuMem.cgram[ppu.cgadd * 2 + 1] = value & 0x7f;
          ppu.cgadd = (ppu.cgadd + 1) & 0xff;
          ppu.cgWriteLatch = 0;
          ppu.cgWritePhase = false;
        }
        break;
      case 0x2123: ppu.w12sel = value; break;
      case 0x2124: ppu.w34sel = value; break;
      case 0x2125: ppu.wobjsel = value; break;
      case 0x2126: case 0x2127: case 0x2128: case 0x2129:
        ppu.wh[address - 0x2126] = value;
        break;
      case 0x212a: ppu.wbglog = value; break;
      case 0x212b: ppu.wobjlog = value; break;
      case 0x212c: ppu.tm = value; break;
      case 0x212d: ppu.ts = value; break;
      case 0x212e: ppu.tmw = value; break;
      case 0x212f: ppu.tsw = value; break;
      case 0x2130: ppu.cgwsel = value; break;
      case 0x2131: ppu.cgadsub = value; break;
      case 0x2132: {
        const intensity = value & 0x1f;
        if ((value & 0x20) !== 0) {
          ppu.fixedColor = (ppu.fixedColor & ~0x001f) | intensity;
        }
        if ((value & 0x40) !== 0) {
          ppu.fixedColor = (ppu.fixedColor & ~0x03e0) | (intensity << 5);
        }
        if ((value & 0x80) !== 0) {
          ppu.fixedColor = (ppu.fixedColor & ~0x7c00) | (intensity << 10);
        }
        break;
      }
      case 0x2133: ppu.setini = value; break;
      default: break;
    }
  }

  // oamaddr is a 9-bit word address: bit 8 selects the high
  // table, where only the low 4 bits index (32 bytes = 16 words);
  // the low table is 256 words. internal address here is the
  // linear byte index 0..543, which cycles low table then high
  // table then back, matching the hardware increment sequence.
  oamByteAddress(wordAddress) {
    return wordAddress < 0x100
      ? wordAddress * 2
      : 512 + ((wordAddress & 0x0f) * 2);
  }

  oamWordAddress(byteAddress) {
    return byteAddress < 512
      ? byteAddress >> 1
      : 0x100 + ((byteAddress - 512) >> 1);
  }

  // priority rotation: first sprite derives from the current
  // internal oam word address, refreshed on oam writes and oam
  // reset (rendering invalidates the internal address itself,
  // but not this latched priority start).
  oamRefreshFirstSprite() {
    const ppu = this.state.ppu;
    const word = this.oamWordAddress(ppu.oamInternalAddr);
    ppu.oamFirstSprite = ((word & 0xfe) >> 1) & 0x7f;
  }

  // oam reset: internal address reloads from the last value
  // written to $2102/$2103. happens on either register write, at
  // the beginning of vblank when forced blank is off (games dma
  // oam in nmi without rewriting oamaddr and rely on this; the
  // earlier pending-only model let a short oam dma walk into the
  // high table frame after frame, garbling sprites), and on the
  // forced-blank 1->0 transition of $2100.
  oamAddressReload() {
    const ppu = this.state.ppu;
    ppu.oamInternalAddr = this.oamByteAddress(ppu.oamAddr);
    ppu.oamPairLatch = 0;
    ppu.oamPairPending = false;
    ppu.oamReloadPending = false;
    ppu.oamReloadValue = 0;
    this.oamRefreshFirstSprite();
  }

  // ---- ppu rendering --------------------------------------------------
  // scanline-granular: a visible line renders whole at its end from
  // current register state, then hdma transfers for the next line.
  // layer pixels land in renderScratch typed arrays: color 15-bit
  // or -1 for transparent, priority in a parallel byte array.

  cgramColor(index) {
    const at = (index & 0xff) * 2;
    return this.state.ppuMem.cgram[at] | ((this.state.ppuMem.cgram[at + 1] & 0x7f) << 8);
  }

  bgDepths(mode) {
    return SNES_BG_DEPTHS[mode];
  }

  tilePixel(charBaseWord, tile, row, column, depth) {
    const vram = this.state.ppuMem.vram;
    const tileBytes = depth * 8;
    const at = ((charBaseWord + tile * (tileBytes / 2)) & 0x7fff) * 2;
    const bit = 7 - column;
    let value = 0;
    for (let plane = 0; plane < depth; plane += 1) {
      const planeAt = at + Math.floor(plane / 2) * 16 + row * 2 + (plane & 1);
      value |= ((vram[planeAt & 0xffff] >> bit) & 1) << plane;
    }
    return value;
  }

  // tile-segment iteration: entry/palette/tile-row decode once per
  // tile segment, then blit. per-pixel division/modulo/opt lookup
  // was the ppu hot spot on battery/phone (oz 2027-01-01).
  renderBgLine(layer, line, width) {
    const ppu = this.state.ppu;
    const scratch = this.renderScratch;
    const base = layer * 512;
    scratch.bgColor.fill(-1, base, base + width);
    const mode = ppu.bgmode & 7;
    const depth = this.bgDepths(mode)[layer];
    if (depth === 0) return;
    if (mode === 7) { this.renderMode7Line(line, width); return; }
    const vram = this.state.ppuMem.vram;
    const cgram = this.state.ppuMem.cgram;
    const hires = mode === 5 || mode === 6;
    const sc = ppu.bgSc[layer];
    const mapBase = (sc >> 2) << 10;
    const mapTilesWide = (sc & 1) !== 0 ? 64 : 32;
    const mapTilesHigh = (sc & 2) !== 0 ? 64 : 32;
    const charNibble = layer < 2
      ? (layer === 0 ? ppu.bg12nba & 0x0f : ppu.bg12nba >> 4)
      : (layer === 2 ? ppu.bg34nba & 0x0f : ppu.bg34nba >> 4);
    const charBase = charNibble << 12;
    const bigTiles = ((ppu.bgmode >> (4 + layer)) & 1) !== 0;
    const tilePixelWidth = hires ? 16 : bigTiles ? 16 : 8;
    const tilePixelHeight = !hires && bigTiles ? 16 : 8;
    const mosaicOn = ((ppu.mosaic >> layer) & 1) !== 0;
    const mosaicBlock = (ppu.mosaic >> 4) + 1;
    const optMode = (mode === 2 || mode === 4 || mode === 6) && layer < 2;
    const mapPixelWidth = mapTilesWide * tilePixelWidth;
    const mapPixelHeight = mapTilesHigh * tilePixelHeight;
    const screenY0 = mosaicOn ? Math.floor(line / mosaicBlock) * mosaicBlock : line;
    const tileRow = scratch.tileRow;
    const colorLut = scratch.bgColorLut;
    let lutPalette = -1;
    let x = 0;
    while (x < width) {
      const screenX = mosaicOn ? Math.floor(x / mosaicBlock) * mosaicBlock : x;
      let hScroll = ppu.scroll[layer * 2];
      let vScroll = ppu.scroll[layer * 2 + 1];
      if (optMode) {
        const column = Math.floor(screenX / 8);
        const optBase = (ppu.bgSc[2] >> 2) << 10;
        const entryAt = ((optBase + column) & 0x7fff) * 2;
        const entry = vram[entryAt] | (vram[entryAt + 1] << 8);
        const applies = layer === 0 ? (entry & 0x2000) !== 0 : (entry & 0x4000) !== 0;
        if (applies) {
          if ((entry & 0x8000) !== 0) vScroll = entry & 0x3ff;
          else hScroll = entry & 0x3ff;
        }
      }
      const sourceX = (screenX + hScroll) % mapPixelWidth;
      const sourceY = (screenY0 + vScroll) % mapPixelHeight;
      const tileX = Math.floor(sourceX / tilePixelWidth);
      const tileY = Math.floor(sourceY / tilePixelHeight);
      // tilemaps are composed of 32x32 screens: 64-wide maps put
      // the right screen at +$400 words, 64-high maps the lower
      // screen after the upper row of screens.
      const screenBlock = (tileY >= 32 ? mapTilesWide / 32 : 0)
        + (tileX >= 32 ? 1 : 0);
      const entryWord = mapBase + screenBlock * 0x400
        + (tileY & 31) * 32 + (tileX & 31);
      const entryAt = (entryWord & 0x7fff) * 2;
      const entry = vram[entryAt] | (vram[entryAt + 1] << 8);
      const palette = (entry >> 10) & 7;
      const flipX = (entry & 0x4000) !== 0;
      const flipY = (entry & 0x8000) !== 0;
      let withinX = sourceX % tilePixelWidth;
      let withinY = sourceY % tilePixelHeight;
      if (flipX) withinX = tilePixelWidth - 1 - withinX;
      if (flipY) withinY = tilePixelHeight - 1 - withinY;
      // segment: until tile edge, sub-tile (quadrant) edge, opt
      // column edge, mosaic block edge, or line end.
      let segment = flipX ? withinX + 1 : tilePixelWidth - withinX;
      const subEdge = flipX ? (withinX % 8) + 1 : 8 - (withinX % 8);
      if (subEdge < segment) segment = subEdge;
      if (optMode) {
        const columnEdge = 8 - (screenX % 8);
        if (columnEdge < segment) segment = columnEdge;
      }
      if (mosaicOn) {
        const blockEdge = mosaicBlock - (x % mosaicBlock);
        if (blockEdge < segment) segment = blockEdge;
      }
      if (x + segment > width) segment = width - x;
      let tile = entry & 0x3ff;
      let rowWithinY = withinY;
      if (hires) {
        if (withinX >= 8) tile = (tile + 1) & 0x3ff;
      } else if (bigTiles) {
        const quadrantX = withinX >= 8 ? 1 : 0;
        const quadrantY = withinY >= 8 ? 16 : 0;
        tile = (tile + quadrantX + quadrantY) & 0x3ff;
        rowWithinY = withinY & 7;
      }
      // decode tile row from plane bytes directly (tilePixel per
      // column was function-call + modulo heavy).
      {
        const at = ((charBase + tile * depth * 4) & 0x7fff) * 2
          + rowWithinY * 2;
        if (depth === 8) {
          for (let column = 0; column < 8; column += 1) {
            const bit = 7 - column;
            let value = 0;
            for (let plane = 0; plane < 8; plane += 1) {
              const planeAt = at + Math.floor(plane / 2) * 16 + (plane & 1);
              value |= ((vram[planeAt & 0xffff] >> bit) & 1) << plane;
            }
            tileRow[column] = value;
          }
        } else {
        let packed = SNES_PLANE_EXPAND[vram[at & 0xffff]];
        if (depth >= 2) {
          packed |= SNES_PLANE_EXPAND[vram[(at + 1) & 0xffff]] << 1;
        }
        if (depth >= 4) {
          packed |= SNES_PLANE_EXPAND[vram[(at + 16) & 0xffff]] << 2;
          packed |= SNES_PLANE_EXPAND[vram[(at + 17) & 0xffff]] << 3;
        }
        for (let column = 0; column < 8; column += 1) {
          tileRow[column] = (packed >> (column * 4)) & 0x0f;
        }
        }
      }
      if (depth !== 8 && palette !== lutPalette) {
        lutPalette = palette;
        const maxValue = depth === 4 ? 16 : 4;
        for (let value = 1; value < maxValue; value += 1) {
          let at;
          if (depth === 4) at = ((palette * 16 + value) & 0xff) * 2;
          else if (mode === 0) at = ((layer * 32 + palette * 4 + value) & 0xff) * 2;
          else at = ((palette * 4 + value) & 0xff) * 2;
          colorLut[value] = cgram[at] | ((cgram[at + 1] & 0x7f) << 8);
        }
      }
      const priority = (entry >> 13) & 1;
      const startWithin = withinX % 8;
      for (let index = 0; index < segment; index += 1) {
        const column = mosaicOn
          ? startWithin
          : flipX ? startWithin - index : startWithin + index;
        const value = tileRow[column];
        if (value === 0) continue;
        let color;
        if (depth === 8) {
          if ((ppu.cgwsel & 1) !== 0) {
            const red = ((value & 7) << 2) | ((palette & 1) << 1);
            const green = (((value >> 3) & 7) << 2) | (((palette >> 1) & 1) << 1);
            const blue = (((value >> 6) & 3) << 3) | (((palette >> 2) & 1) << 2);
            color = red | (green << 5) | (blue << 10);
          } else {
            const at = (value & 0xff) * 2;
            color = cgram[at] | ((cgram[at + 1] & 0x7f) << 8);
          }
        } else {
          color = colorLut[value];
        }
        scratch.bgColor[base + x + index] = color;
        scratch.bgPriority[base + x + index] = priority;
      }
      x += segment;
    }
  }

  renderMode7Line(line, width) {
    const ppu = this.state.ppu;
    const scratch = this.renderScratch;
    const vram = this.state.ppuMem.vram;
    const signed = (value) => (value >= 0x8000 ? value - 0x10000 : value);
    const centerX = ((ppu.m7[4] << 19) >> 19);
    const centerY = ((ppu.m7[5] << 19) >> 19);
    const m0 = signed(ppu.m7[0]); const m1 = signed(ppu.m7[1]);
    const m2 = signed(ppu.m7[2]); const m3 = signed(ppu.m7[3]);
    const extbg = (ppu.setini & 0x40) !== 0;
    const outside = ppu.m7sel & 3;
    let screenY = line;
    if ((ppu.m7sel & 0x80) !== 0) screenY = (this.visibleLines() - 1) - line;
    const dy = screenY - centerY;
    for (let x = 0; x < width; x += 1) {
      let screenX = x;
      if ((ppu.m7sel & 0x40) !== 0) screenX = 255 - x;
      const dx = screenX - centerX;
      let sourceX = centerX + ppu.scroll[0]
        + Math.floor((m0 * dx + m1 * dy) / 256);
      let sourceY = centerY + ppu.scroll[1]
        + Math.floor((m2 * dx + m3 * dy) / 256);
      if (outside === 2 && (sourceX < 0 || sourceX >= 1024 || sourceY < 0 || sourceY >= 1024)) {
        continue;
      }
      if (outside === 3 && (sourceX < 0 || sourceX >= 1024 || sourceY < 0 || sourceY >= 1024)) {
        sourceX = ((sourceX % 8) + 8) % 8;
        sourceY = ((sourceY % 8) + 8) % 8;
      } else {
        sourceX = ((sourceX % 1024) + 1024) % 1024;
        sourceY = ((sourceY % 1024) + 1024) % 1024;
      }
      const tileX = Math.floor(sourceX / 8);
      const tileY = Math.floor(sourceY / 8);
      const tile = vram[(tileY * 128 + tileX) * 2];
      const charAt = (tile * 64 + (sourceY % 8) * 8 + (sourceX % 8));
      const pixel = vram[(charAt & 0x7fff) * 2 + 1];
      if (extbg) {
        const value = pixel & 0x7f;
        if (value === 0) continue;
        scratch.bgColor[x] = this.cgramColor(value);
        scratch.bgPriority[x] = (pixel >> 7) & 1;
      } else {
        if (pixel === 0) continue;
        scratch.bgColor[x] = this.cgramColor(pixel);
        scratch.bgPriority[x] = 0;
      }
    }
  }

  // sprite pixels per priority class 0-3 in renderScratch
  // objColor, first drawn wins, -1 transparent.
  renderSpriteLine(line, width) {
    const ppu = this.state.ppu;
    const oam = this.state.ppuMem.oam;
    const scratch = this.renderScratch;
    scratch.objColor.fill(-1);
    // obsel size pairs (small, large) as [width, height]; pairs
    // 6/7 are the undocumented rectangular sizes.
    const sizes = [
      [[8, 8], [16, 16]], [[8, 8], [32, 32]], [[8, 8], [64, 64]],
      [[16, 16], [32, 32]], [[16, 16], [64, 64]], [[32, 32], [64, 64]],
      [[16, 32], [32, 64]], [[16, 32], [32, 32]],
    ][ppu.obsel >> 5];
    // name base is in 16kb units (word address base<<13); the
    // second name table sits (name+1) 8kb units past it. the
    // earlier <<12 base fetched sprite tiles at half the
    // hardware address (dkc sprites missing/fragments).
    const baseWord = (ppu.obsel & 7) << 13;
    const secondWord = baseWord + 0x1000 + (((ppu.obsel >> 3) & 3) << 12);
    const start = ppu.oamRotation ? ppu.oamFirstSprite : 0;
    let spritesOnLine = 0;
    let tilesOnLine = 0;
    let rangeOver = false;
    let timeOver = false;
    const scale = width === 512 ? 2 : 1;
    for (let n = 0; n < 128; n += 1) {
      const index = (start + n) & 0x7f;
      const at = index * 4;
      const high = oam[512 + (index >> 2)];
      const highBits = (high >> ((index & 3) * 2)) & 3;
      let spriteX = oam[at] | ((highBits & 1) << 8);
      if (spriteX >= 256) spriteX -= 512;
      const spriteY = oam[at + 1];
      const [spriteWidth, spriteHeight] = sizes[(highBits >> 1) & 1];
      const row = line - (spriteY + 1);
      if (row < 0 || row >= spriteHeight) continue;
      spritesOnLine += 1;
      if (spritesOnLine > 32) {
        rangeOver = true;
        continue;
      }
      const attributes = oam[at + 3];
      const priority = (attributes >> 4) & 3;
      const palette = (attributes >> 1) & 7;
      const halfBase = (attributes & 1) !== 0 ? secondWord : baseWord;
      const flipX = (attributes & 0x40) !== 0;
      const flipY = (attributes & 0x80) !== 0;
      const withinY = flipY ? spriteHeight - 1 - row : row;
      const classBase = priority * 512;
      const baseTile = oam[at + 2];
      const tileRowIndex = Math.floor(withinY / 8);
      // time-over budget is per 8-pixel tile column fetched, in
      // evaluation order: a sprite that crosses the 34-tile budget
      // draws its fetched columns and loses the rest (partial),
      // it does not vanish whole. columns are fetched left to
      // right in sprite space, flip or not.
      const tilesWide = spriteWidth / 8;
      for (let tileColumn = 0; tileColumn < tilesWide; tileColumn += 1) {
        if (tilesOnLine >= 34) {
          timeOver = true;
          break;
        }
        tilesOnLine += 1;
        const tile = ((((baseTile >> 4) + tileRowIndex) & 0x0f) << 4)
          | (((baseTile & 0x0f) + tileColumn) & 0x0f);
        const rowValues = scratch.tileRow;
        {
          const vram = this.state.ppuMem.vram;
          const at = ((halfBase + tile * 16) & 0x7fff) * 2
            + (withinY % 8) * 2;
          const packed = SNES_PLANE_EXPAND[vram[at & 0xffff]]
            | (SNES_PLANE_EXPAND[vram[(at + 1) & 0xffff]] << 1)
            | (SNES_PLANE_EXPAND[vram[(at + 16) & 0xffff]] << 2)
            | (SNES_PLANE_EXPAND[vram[(at + 17) & 0xffff]] << 3);
          for (let column = 0; column < 8; column += 1) {
            rowValues[column] = (packed >> (column * 4)) & 0x0f;
          }
        }
        for (let column = 0; column < 8; column += 1) {
          const value = rowValues[column];
          if (value === 0) continue;
          const spriteColumn = flipX
            ? spriteWidth - 1 - (tileColumn * 8 + column)
            : tileColumn * 8 + column;
          const screenX = spriteX + spriteColumn;
          if (screenX < 0 || screenX >= 256) continue;
          // color math reaches only sprite palettes 4-7
          // (cgram 192-255); palettes 0-3 are exempt. flag
          // eligibility in bit 15 (dkc blue sprite edges:
          // fixed-color math tinting exempt palettes).
          const color = this.cgramColor(128 + palette * 16 + value)
            | (palette >= 4 ? 0x8000 : 0);
          for (let repeat = 0; repeat < scale; repeat += 1) {
            const outX = screenX * scale + repeat;
            if (scratch.objColor[classBase + outX] === -1) {
              scratch.objColor[classBase + outX] = color;
            }
          }
        }
      }
    }
    ppu.stat77Flags = (rangeOver ? 2 : 0) | (timeOver ? 1 : 0);
  }

  windowMask(layer, width) {
    const ppu = this.state.ppu;
    const scratch = this.renderScratch;
    const base = layer * 512;
    scratch.masks.fill(0, base, base + width);
    let nibble;
    let logic;
    if (layer < 2) {
      nibble = layer === 0 ? ppu.w12sel & 0x0f : ppu.w12sel >> 4;
      logic = (ppu.wbglog >> (layer * 2)) & 3;
    } else if (layer < 4) {
      nibble = layer === 2 ? ppu.w34sel & 0x0f : ppu.w34sel >> 4;
      logic = (ppu.wbglog >> (layer * 2)) & 3;
    } else if (layer === 4) {
      nibble = ppu.wobjsel & 0x0f;
      logic = ppu.wobjlog & 3;
    } else {
      nibble = ppu.wobjsel >> 4;
      logic = (ppu.wobjlog >> 2) & 3;
    }
    const enable1 = (nibble & 2) !== 0;
    const enable2 = (nibble & 8) !== 0;
    if (!enable1 && !enable2) return;
    const scale = width === 512 ? 2 : 1;
    for (let x = 0; x < width; x += 1) {
      const coordinate = Math.floor(x / scale);
      let inside1 = coordinate >= ppu.wh[0] && coordinate <= ppu.wh[1];
      let inside2 = coordinate >= ppu.wh[2] && coordinate <= ppu.wh[3];
      if ((nibble & 1) !== 0) inside1 = !inside1;
      if ((nibble & 4) !== 0) inside2 = !inside2;
      let active;
      if (enable1 && enable2) {
        active = logic === 0 ? inside1 || inside2
          : logic === 1 ? inside1 && inside2
            : logic === 2 ? inside1 !== inside2 : inside1 === inside2;
      } else {
        active = enable1 ? inside1 : inside2;
      }
      scratch.masks[base + x] = active ? 1 : 0;
    }
  }

  renderScanline(line) {
    const state = this.state;
    const ppu = state.ppu;
    const scratch = this.renderScratch;
    const mode = ppu.bgmode & 7;
    const pseudoHires = (ppu.setini & 0x08) !== 0 && mode !== 5 && mode !== 6;
    const hires = mode === 5 || mode === 6 || pseudoHires;
    const width = hires ? 512 : 256;
    if (hires) ppu.frameHires = true;
    scratch.lineHires[line] = hires ? 1 : 0;
    const backdropColor = this.cgramColor(0);
    const forcedBlank = (ppu.inidisp & 0x80) !== 0;
    const brightness = ppu.inidisp & 0x0f;
    const blank = forcedBlank || brightness === 0;
    const layerWidth = pseudoHires ? 256 : width;
    if (blank) {
      ppu.stat77Flags = 0;
      const blankStride = hires ? 1536 : 768;
      ppu.framePixels.fill(0, line * 1536, line * 1536 + blankStride);
      ppu.frameLinesRendered = Math.max(ppu.frameLinesRendered, line + 1);
      return;
    }
    const enabled = ppu.tm | ppu.ts;
    for (let layer = 0; layer < 4; layer += 1) {
      if (!blank && (enabled & (1 << layer)) !== 0) {
        this.renderBgLine(layer, line, layerWidth);
      } else {
        scratch.bgColor.fill(-1, layer * 512, layer * 512 + layerWidth);
      }
    }
    if (!blank && (enabled & 0x10) !== 0) {
      this.renderSpriteLine(line, layerWidth);
    } else {
      scratch.objColor.fill(-1);
      ppu.stat77Flags = 0;
    }
    const maskEnabled = ppu.tmw | ppu.tsw;
    const needColorWindow = ((ppu.cgwsel >> 6) & 3) === 1
      || ((ppu.cgwsel >> 6) & 3) === 2
      || ((ppu.cgwsel >> 4) & 3) === 1
      || ((ppu.cgwsel >> 4) & 3) === 2;
    for (let layer = 0; layer < 6; layer += 1) {
      if ((layer === 5 && needColorWindow)
        || (layer < 5 && (maskEnabled & (1 << layer)) !== 0)) {
        this.windowMask(layer, layerWidth);
      } else {
        scratch.masks.fill(0, layer * 512, layer * 512 + layerWidth);
      }
    }
    // priority order, front to back, packed entries:
    // obj class c = c; bg layer l priority p = 4 + l*2 + p.
    const order = mode === 1 && (ppu.bgmode & 0x08) !== 0
      ? SNES_ORDER_MODE1_BG3
      : SNES_ORDERS[mode];
    // compose returns color | layer<<15 (layer 5 = backdrop).
    // entries prefiltered by enable once per line (color-math lines
    // compose twice per pixel; per-pixel enable/mask-bit tests were
    // the battery stutter). mask offset -1 = unmasked entry.
    const buildEntries = (enable, maskEnable, entries, maskOffsets) => {
      let count = 0;
      for (let i = 0; i < order.length; i += 1) {
        const entry = order[i];
        if (entry < 4) {
          if ((enable & 0x10) === 0) continue;
          entries[count] = entry;
          maskOffsets[count] = (maskEnable & 0x10) !== 0 ? 4 * 512 : -1;
          count += 1;
        } else {
          const layer = (entry - 4) >> 1;
          if ((enable & (1 << layer)) === 0) continue;
          entries[count] = entry;
          maskOffsets[count] = (maskEnable & (1 << layer)) !== 0
            ? layer * 512 : -1;
          count += 1;
        }
      }
      return count;
    };
    const mainEntries = scratch.composeEntries;
    const mainMask = scratch.composeMask;
    const mainCount = buildEntries(ppu.tm, ppu.tmw, mainEntries, mainMask);
    const subEntries = scratch.composeEntriesSub;
    const subMask = scratch.composeMaskSub;
    const subCount = buildEntries(ppu.ts, ppu.tsw, subEntries, subMask);
    const bgColorAll = scratch.bgColor;
    const bgPriorityAll = scratch.bgPriority;
    const objColorAll = scratch.objColor;
    const masksAll = scratch.masks;
    const compose = (entries, maskOffsets, count, x) => {
      for (let i = 0; i < count; i += 1) {
        const maskAt = maskOffsets[i];
        if (maskAt !== -1 && masksAll[maskAt + x] !== 0) continue;
        const entry = entries[i];
        if (entry < 4) {
          const color = objColorAll[entry * 512 + x];
          if (color !== -1) {
            return (color & 0x7fff) | (4 << 15)
              | ((color & 0x8000) !== 0 ? 1 << 18 : 0);
          }
        } else {
          const layer = (entry - 4) >> 1;
          const color = bgColorAll[layer * 512 + x];
          if (color !== -1
            && bgPriorityAll[layer * 512 + x] === ((entry - 4) & 1)) {
            return color | (layer << 15);
          }
        }
      }
      return backdropColor | (5 << 15);
    };
    if (scratch.expandBrightness !== brightness) {
      scratch.expandBrightness = brightness;
      for (let value = 0; value < 32; value += 1) {
        scratch.expandLut[value] = Math.floor((((value << 3) | (value >> 2)) * brightness) / 15);
      }
    }
    const lut = scratch.expandLut;
    const pixels = ppu.framePixels;
    const rowAt = line * 1536;
    const outWidth = pseudoHires ? 256 : width;
    const repeat = 1;
    // fast path: single screen, no color math, no clipping — the
    // common game line. prefilter order by enable/mask once.
    if (!pseudoHires && (ppu.cgadsub & 0x3f) === 0
      && ((ppu.cgwsel >> 6) & 3) === 0) {
      const entries = scratch.composeEntries;
      let entryCount = 0;
      for (const entry of order) {
        if (entry < 4) {
          if ((ppu.tm & 0x10) !== 0) entries[entryCount++] = entry;
        } else if ((ppu.tm & (1 << ((entry - 4) >> 1))) !== 0) {
          entries[entryCount++] = entry;
        }
      }
      const bgColor = scratch.bgColor;
      const bgPriority = scratch.bgPriority;
      const objColor = scratch.objColor;
      const masks = scratch.masks;
      for (let x = 0; x < outWidth; x += 1) {
        let color = backdropColor;
        for (let i = 0; i < entryCount; i += 1) {
          const entry = entries[i];
          if (entry < 4) {
            if ((ppu.tmw & 0x10) !== 0 && masks[4 * 512 + x] !== 0) continue;
            const candidate = objColor[entry * 512 + x];
            if (candidate !== -1) { color = candidate & 0x7fff; break; }
          } else {
            const layer = (entry - 4) >> 1;
            if ((ppu.tmw & (1 << layer)) !== 0
              && masks[layer * 512 + x] !== 0) continue;
            const candidate = bgColor[layer * 512 + x];
            if (candidate !== -1
              && bgPriority[layer * 512 + x] === ((entry - 4) & 1)) {
              color = candidate;
              break;
            }
          }
        }
        const red = lut[color & 31];
        const green = lut[(color >> 5) & 31];
        const blue = lut[(color >> 10) & 31];
        let at = rowAt + x * repeat * 3;
        for (let r = 0; r < repeat; r += 1) {
          pixels[at] = red;
          pixels[at + 1] = green;
          pixels[at + 2] = blue;
          at += 3;
        }
      }
      ppu.frameLinesRendered = Math.max(ppu.frameLinesRendered, line + 1);
      return;
    }
    for (let x = 0; x < outWidth; x += 1) {
      let mainColor;
      let subColor = 0;
      if (pseudoHires) {
        mainColor = compose(mainEntries, mainMask, mainCount, x) & 0x7fff;
        subColor = compose(subEntries, subMask, subCount, x) & 0x7fff;
      } else {
        const main = compose(mainEntries, mainMask, mainCount, x);
        const mainLayer = (main >> 15) & 7;
        let color = main & 0x7fff;
        const colorWindow = needColorWindow
          && scratch.masks[5 * 512 + x] !== 0;
        const clipMode = (ppu.cgwsel >> 6) & 3;
        const clipped = clipMode === 3 || (clipMode === 1 && !colorWindow)
          || (clipMode === 2 && colorWindow);
        if (clipped) color = 0;
        const preventMode = (ppu.cgwsel >> 4) & 3;
        const prevented = preventMode === 3 || (preventMode === 1 && !colorWindow)
          || (preventMode === 2 && colorWindow);
        const mathEnabled = ((ppu.cgadsub >> mainLayer) & 1) !== 0
          && (mainLayer !== 4 || (main & (1 << 18)) !== 0);
        if (mathEnabled && !prevented && !clipped) {
          const useSub = (ppu.cgwsel & 2) !== 0;
          const sub = useSub ? compose(subEntries, subMask, subCount, x) : 0;
          const other = useSub ? sub & 0x7fff : ppu.fixedColor;
          const subtract = (ppu.cgadsub & 0x80) !== 0;
          const half = (ppu.cgadsub & 0x40) !== 0
            && !(useSub && (sub >> 15) === 5);
          let result = 0;
          for (let shift = 0; shift < 15; shift += 5) {
            let channel = ((color >> shift) & 31)
              + (subtract ? -((other >> shift) & 31) : ((other >> shift) & 31));
            channel = Math.max(0, Math.min(31, channel));
            if (half) channel = Math.floor(channel / 2);
            result |= channel << shift;
          }
          color = result;
        }
        mainColor = color;
      }
      if (pseudoHires) {
        let at = rowAt + x * 6;
        if (mainColor === -1) {
          pixels.fill(0, at, at + 6);
        } else {
          pixels[at] = lut[mainColor & 31];
          pixels[at + 1] = lut[(mainColor >> 5) & 31];
          pixels[at + 2] = lut[(mainColor >> 10) & 31];
          pixels[at + 3] = lut[subColor & 31];
          pixels[at + 4] = lut[(subColor >> 5) & 31];
          pixels[at + 5] = lut[(subColor >> 10) & 31];
        }
      } else {
        const red = mainColor === -1 ? 0 : lut[mainColor & 31];
        const green = mainColor === -1 ? 0 : lut[(mainColor >> 5) & 31];
        const blue = mainColor === -1 ? 0 : lut[(mainColor >> 10) & 31];
        let at = rowAt + x * repeat * 3;
        for (let r = 0; r < repeat; r += 1) {
          pixels[at] = red;
          pixels[at + 1] = green;
          pixels[at + 2] = blue;
          at += 3;
        }
      }
    }
    ppu.frameLinesRendered = Math.max(ppu.frameLinesRendered, line + 1);
  }

  finishFrame() {
    const ppu = this.state.ppu;
    const width = ppu.frameHires ? 512 : 256;
    const height = Math.max(224, ppu.frameLinesRendered);
    const source = ppu.framePixels;
    let pixels;
    if (width === 256) {
      // lines rendered directly at 256-wide stride: one memcpy,
      // no per-pixel downsample (was gc + loop every frame).
      pixels = new Uint8Array(height * 768);
      for (let line = 0; line < height; line += 1) {
        pixels.set(source.subarray(line * 1536, line * 1536 + 768), line * 768);
      }
      source.fill(0, 0, 240 * 1536);
    } else {
      pixels = new Uint8Array(width * height * 3);
      const lineHires = this.renderScratch.lineHires;
      for (let line = 0; line < height; line += 1) {
        if (lineHires[line]) {
          pixels.set(
            source.subarray(line * 1536, line * 1536 + 1536), line * 1536);
        } else {
          let from = line * 1536;
          let to = line * 1536;
          for (let x = 0; x < 256; x += 1) {
            pixels[to] = source[from];
            pixels[to + 1] = source[from + 1];
            pixels[to + 2] = source[from + 2];
            pixels[to + 3] = source[from];
            pixels[to + 4] = source[from + 1];
            pixels[to + 5] = source[from + 2];
            from += 3;
            to += 6;
          }
        }
      }
      source.fill(0);
    }
    this.completedFrame = { width, height, pixels };
    ppu.frameHires = false;
    ppu.frameLinesRendered = 0;
  }

  // ---- 65816 cpu ------------------------------------------------------
  // opcode table from the reader spec: mnemonic + addressing mode.
  // modes: imp acc imm d dx dy a ax ay al alx dp (d) dpx (d,x)
  // dpy (d),y dl [d] dly [d],y sr sry (sr),y ai (a) aix (a,x)
  // ali [a] rel rell block imm16

  cpuFlag(bit) {
    return (this.state.cpu.p & bit) !== 0;
  }

  setCpuFlag(bit, on) {
    const cpu = this.state.cpu;
    cpu.p = on ? cpu.p | bit : cpu.p & ~bit;
  }

  setNZ(value, width) {
    const mask = width === 16 ? 0xffff : 0xff;
    const sign = width === 16 ? 0x8000 : 0x80;
    this.setCpuFlag(0x80, (value & sign) !== 0);
    this.setCpuFlag(0x02, (value & mask) === 0);
  }

  accumulatorWidth() {
    return this.cpuFlag(0x20) ? 8 : 16;
  }

  indexWidth() {
    return this.cpuFlag(0x10) ? 8 : 16;
  }

  fetchByte() {
    const cpu = this.state.cpu;
    const value = this.readBus(cpu.pbr, cpu.pc);
    cpu.pc = (cpu.pc + 1) & 0xffff;
    return value;
  }

  fetchWord() {
    return this.fetchByte() | (this.fetchByte() << 8);
  }

  readWordAt(bank, address) {
    return this.readBus(bank, address)
      | (this.readBus(bank, (address + 1) & 0xffff) << 8);
  }

  readLongAt(bank, address) {
    return this.readWordAt(bank, address)
      | (this.readBus(bank, (address + 2) & 0xffff) << 16);
  }

  pushByte(value) {
    const cpu = this.state.cpu;
    this.writeBus(0, cpu.s, value & 0xff);
    cpu.s = cpu.e
      ? 0x0100 | ((cpu.s - 1) & 0xff)
      : (cpu.s - 1) & 0xffff;
  }

  pushWord(value) {
    this.pushByte(value >> 8);
    this.pushByte(value & 0xff);
  }

  pullByte() {
    const cpu = this.state.cpu;
    cpu.s = cpu.e
      ? 0x0100 | ((cpu.s + 1) & 0xff)
      : (cpu.s + 1) & 0xffff;
    return this.readBus(0, cpu.s);
  }

  pullWord() {
    return this.pullByte() | (this.pullByte() << 8);
  }

  // resolve an addressing mode to { bank, address, pageCrossed,
  // operandBytes } or { immediate } for imm/imm16. bank/address are
  // the effective data address; 16-bit operand high byte wraps in
  // the bank except long modes (declared wrap rule), handled by
  // readOperand/writeOperand via the long flag.
  resolveAddress(mode) {
    const cpu = this.state.cpu;
    const direct = (operand, index) => {
      let sum = cpu.d + operand + index;
      if (cpu.e && (cpu.d & 0xff) === 0) {
        sum = (cpu.d & 0xff00) | (sum & 0xff);
      }
      return sum & 0xffff;
    };
    switch (mode) {
      case 'imm': return { immediate: true };
      case 'imm16': return { immediate: true, word: true };
      case 'd': return { bank: 0, address: direct(this.fetchByte(), 0) };
      case 'dx': return { bank: 0, address: direct(this.fetchByte(), cpu.x) };
      case 'dy': return { bank: 0, address: direct(this.fetchByte(), cpu.y) };
      case 'a': return { bank: cpu.dbr, address: this.fetchWord() };
      case 'ax': {
        const base = this.fetchWord();
        return {
          bank: cpu.dbr, address: (base + cpu.x) & 0xffff,
          pageCrossed: (base & 0xff00) !== ((base + cpu.x) & 0xff00),
        };
      }
      case 'ay': {
        const base = this.fetchWord();
        return {
          bank: cpu.dbr, address: (base + cpu.y) & 0xffff,
          pageCrossed: (base & 0xff00) !== ((base + cpu.y) & 0xff00),
        };
      }
      case 'al': {
        const low = this.fetchWord();
        return { bank: this.fetchByte(), address: low, long: true };
      }
      case 'alx': {
        const low = this.fetchWord();
        const bank = this.fetchByte();
        const sum = ((bank << 16) | low) + cpu.x;
        return {
          bank: (sum >> 16) & 0xff, address: sum & 0xffff, long: true,
          pageCrossed: (low & 0xff00) !== (sum & 0xff00) || (sum >> 16) !== bank,
        };
      }
      case 'dp': {
        const pointer = this.readWordAt(0, direct(this.fetchByte(), 0));
        return { bank: cpu.dbr, address: pointer };
      }
      case 'dpx': {
        const pointer = this.readWordAt(0, direct(this.fetchByte(), cpu.x));
        return { bank: cpu.dbr, address: pointer };
      }
      case 'dpy': {
        const pointer = this.readWordAt(0, direct(this.fetchByte(), 0));
        return {
          bank: cpu.dbr, address: (pointer + cpu.y) & 0xffff,
          pageCrossed: (pointer & 0xff00) !== ((pointer + cpu.y) & 0xff00),
        };
      }
      case 'dl': {
        const pointer = this.readLongAt(0, direct(this.fetchByte(), 0));
        return { bank: pointer >> 16, address: pointer & 0xffff, long: true };
      }
      case 'dly': {
        const pointer = this.readLongAt(0, direct(this.fetchByte(), 0));
        const sum = pointer + cpu.y;
        return {
          bank: (sum >> 16) & 0xff, address: sum & 0xffff, long: true,
          pageCrossed: (pointer & 0xff00) !== (sum & 0xff00),
        };
      }
      case 'sr':
        return { bank: 0, address: (cpu.s + this.fetchByte()) & 0xffff };
      case 'sry': {
        const pointer = this.readWordAt(0, (cpu.s + this.fetchByte()) & 0xffff);
        return { bank: cpu.dbr, address: (pointer + cpu.y) & 0xffff };
      }
      default:
        throw snesError('internal', `unresolved addressing mode ${mode}`);
    }
  }

  readOperand(resolved, width) {
    if (resolved.immediate) {
      return width === 16 || resolved.word ? this.fetchWord() : this.fetchByte();
    }
    const low = this.readBus(resolved.bank, resolved.address);
    if (width === 8) return low;
    const highAddress = resolved.long
      ? (resolved.address + 1) & 0xffff
      : (resolved.address + 1) & 0xffff;
    const highBank = resolved.long && resolved.address === 0xffff
      ? (resolved.bank + 1) & 0xff
      : resolved.bank;
    return low | (this.readBus(highBank, highAddress) << 8);
  }

  writeOperand(resolved, width, value) {
    this.writeBus(resolved.bank, resolved.address, value & 0xff);
    if (width === 16) {
      const highBank = resolved.long && resolved.address === 0xffff
        ? (resolved.bank + 1) & 0xff
        : resolved.bank;
      this.writeBus(highBank, (resolved.address + 1) & 0xffff, (value >> 8) & 0xff);
    }
  }

  operandAccesses(mode, kind, width, resolved) {
    const base = {
      imm: 2, d: 3, dx: 4, dy: 4, a: 4, ax: 4, ay: 4, al: 5, alx: 5,
      dp: 5, dpx: 6, dpy: 5, dl: 6, dly: 6, sr: 4, sry: 7,
    }[mode];
    let accesses = base;
    if (kind === 'rmw') {
      accesses = { d: 5, dx: 6, dy: 6, a: 6, ax: 7 }[mode] ?? base + 2;
    }
    if (width === 16 && mode !== 'imm16') accesses += 1;
    if (['d', 'dx', 'dy', 'dp', 'dpx', 'dpy', 'dl', 'dly'].includes(mode)
      && (this.state.cpu.d & 0xff) !== 0) accesses += 1;
    if (resolved.pageCrossed && (kind === 'read' || kind === 'store')) {
      if (kind === 'store' || ['ax', 'ay', 'dpy', 'dly'].includes(mode)) {
        accesses += 1;
      }
    }
    if (kind === 'store' && ['ax', 'ay', 'dpy', 'dly'].includes(mode)
      && !resolved.pageCrossed) accesses += 1;
    return accesses;
  }

  // master-cycle cost: opcode fetch at program-bank speed, remaining
  // accesses at the effective-address speed (slow for internal).
  unitCost(accesses, resolved) {
    const cpu = this.state.cpu;
    const fetchSpeed = this.accessSpeed(cpu.pbr, cpu.pc);
    let dataSpeed = 8;
    if (resolved !== null && resolved !== undefined && !resolved.immediate) {
      dataSpeed = this.accessSpeed(resolved.bank, resolved.address);
    } else if (resolved !== null && resolved !== undefined && resolved.immediate) {
      dataSpeed = fetchSpeed;
    }
    return fetchSpeed + (accesses - 1) * dataSpeed;
  }

  applyWidthFlags() {
    const cpu = this.state.cpu;
    if (cpu.e) {
      cpu.p |= 0x30;
      cpu.s = 0x0100 | (cpu.s & 0xff);
    }
    if ((cpu.p & 0x10) !== 0) {
      cpu.x &= 0xff;
      cpu.y &= 0xff;
    }
  }

  dispatchInterrupt(vector, software) {
    const cpu = this.state.cpu;
    if (!cpu.e) this.pushByte(cpu.pbr);
    this.pushWord(cpu.pc);
    let status = cpu.p;
    if (cpu.e) status = (status & ~0x30) | 0x20 | (software ? 0x10 : 0);
    this.pushByte(status);
    this.setCpuFlag(0x04, true);
    this.setCpuFlag(0x08, false);
    cpu.pbr = 0;
    cpu.pc = this.readWordAt(0, vector);
    cpu.halted = 0;
    return 7 * 8;
  }

  executeCpuUnit() {
    const state = this.state;
    const cpu = state.cpu;
    if (state.resetPendingMaster > 0) {
      const cost = state.resetPendingMaster;
      state.resetPendingMaster = 0;
      return cost;
    }
    if (cpu.nmiAsserted) {
      cpu.nmiAsserted = false;
      return this.dispatchInterrupt(cpu.e ? 0xfffa : 0xffea, false);
    }
    if (!this.cpuFlag(0x04) && cpu.timerIrq) {
      return this.dispatchInterrupt(cpu.e ? 0xfffe : 0xffee, false);
    }
    if (cpu.halted === 1 && cpu.timerIrq) {
      cpu.halted = 0; // masked irq wakes wai, execution resumes
    }
    if (cpu.halted !== 0) {
      // wai/stp: time advances in line-sized chunks until an
      // interrupt wakes wai (checked above and in advanceTime) or
      // the quantum ends. stp wakes only on reset.
      return SNES_SCANLINE_MASTER_CYCLES;
    }
    const opcodeAt = cpu.pc;
    const opcode = this.fetchByte();
    const entry = SNES_OPCODES[opcode];
    const cost = this.executeOpcode(entry, opcodeAt);
    return cost + this.extraMasterDelta();
  }

  extraMasterDelta() {
    const extra = this.extraMaster;
    this.extraMaster = 0;
    return extra;
  }

  executeOpcode(entry, opcodeAt) {
    const cpu = this.state.cpu;
    const { mnemonic, mode } = entry;
    const widthA = this.accumulatorWidth();
    const widthX = this.indexWidth();
    const maskA = widthA === 16 ? 0xffff : 0xff;
    const readKinds = new Set([
      'ORA', 'AND', 'EOR', 'ADC', 'SBC', 'CMP', 'LDA', 'BIT',
    ]);
    const storeKinds = new Set(['STA', 'STX', 'STY', 'STZ']);
    const rmwKinds = new Set(['ASL', 'LSR', 'ROL', 'ROR', 'INC', 'DEC', 'TRB', 'TSB']);

    const setAccumulator = (value) => {
      cpu.a = widthA === 16 ? value & 0xffff : (cpu.a & 0xff00) | (value & 0xff);
      this.setNZ(value, widthA);
    };
    const compare = (register, value, width) => {
      const mask = width === 16 ? 0xffff : 0xff;
      const result = (register - value) & mask;
      this.setCpuFlag(0x01, (register & mask) >= (value & mask));
      this.setNZ(result, width);
    };
    const addWithCarry = (value, subtract) => {
      const carry = this.cpuFlag(0x01) ? 1 : 0;
      const operand = subtract ? ~value : value;
      if (this.cpuFlag(0x08)) {
        // decimal mode: result and carry decimal-correct, n/z from
        // adjusted result, v from pre-adjust binary result (declared).
        const digits = widthA === 16 ? 4 : 2;
        const toDecimal = (binary) => {
          let decimal = 0;
          let place = 1;
          for (let index = 0; index < digits; index += 1) {
            decimal += ((binary >> (index * 4)) & 0x0f) * place;
            place *= 10;
          }
          return decimal;
        };
        const fromDecimal = (decimal) => {
          let binary = 0;
          for (let index = 0; index < digits; index += 1) {
            binary |= (decimal % 10) << (index * 4);
            decimal = Math.floor(decimal / 10);
          }
          return binary;
        };
        const limit = 10 ** digits;
        const binaryResult = (cpu.a & maskA) + (operand & maskA) + carry;
        const sign = widthA === 16 ? 0x8000 : 0x80;
        this.setCpuFlag(0x40,
          (((cpu.a ^ binaryResult) & (operand ^ binaryResult)) & sign) !== 0);
        let decimalResult = subtract
          ? toDecimal(cpu.a & maskA) - toDecimal(value & maskA) - (1 - carry)
          : toDecimal(cpu.a & maskA) + toDecimal(value & maskA) + carry;
        this.setCpuFlag(0x01, subtract ? decimalResult >= 0 : decimalResult >= limit);
        decimalResult = ((decimalResult % limit) + limit) % limit;
        const adjusted = fromDecimal(decimalResult);
        setAccumulator(adjusted);
        return;
      }
      const result = (cpu.a & maskA) + (operand & maskA) + carry;
      const sign = widthA === 16 ? 0x8000 : 0x80;
      this.setCpuFlag(0x40,
        (((cpu.a ^ result) & (operand ^ result)) & sign) !== 0);
      this.setCpuFlag(0x01, result > maskA);
      setAccumulator(result & maskA);
    };

    // branches and jumps first: they do not resolve a data address.
    const branchConditions = {
      BPL: !this.cpuFlag(0x80), BMI: this.cpuFlag(0x80),
      BVC: !this.cpuFlag(0x40), BVS: this.cpuFlag(0x40),
      BCC: !this.cpuFlag(0x01), BCS: this.cpuFlag(0x01),
      BNE: !this.cpuFlag(0x02), BEQ: this.cpuFlag(0x02),
      BRA: true,
    };
    if (mnemonic in branchConditions) {
      const offset = this.fetchByte();
      const signed = offset >= 0x80 ? offset - 0x100 : offset;
      let accesses = mnemonic === 'BRA' ? 3 : 2;
      if (branchConditions[mnemonic]) {
        const from = cpu.pc;
        cpu.pc = (cpu.pc + signed) & 0xffff;
        if (mnemonic !== 'BRA') accesses += 1;
        if (cpu.e && (from & 0xff00) !== (cpu.pc & 0xff00)) accesses += 1;
      }
      return this.unitCost(accesses, null);
    }
    if (mnemonic === 'BRL') {
      const offset = this.fetchWord();
      const signed = offset >= 0x8000 ? offset - 0x10000 : offset;
      cpu.pc = (cpu.pc + signed) & 0xffff;
      return this.unitCost(4, null);
    }
    if (mnemonic === 'JMP' || mnemonic === 'JML' || mnemonic === 'JSR' || mnemonic === 'JSL') {
      let targetBank = cpu.pbr;
      let target;
      let accesses;
      if (mode === 'a') {
        target = this.fetchWord();
        accesses = mnemonic === 'JSR' ? 6 : 3;
      } else if (mode === 'al') {
        target = this.fetchWord();
        targetBank = this.fetchByte();
        accesses = mnemonic === 'JSL' ? 8 : 4;
      } else if (mode === 'ai') {
        target = this.readWordAt(0, this.fetchWord());
        accesses = 5;
      } else if (mode === 'ali') {
        const pointer = this.readLongAt(0, this.fetchWord());
        target = pointer & 0xffff;
        targetBank = pointer >> 16;
        accesses = 6;
      } else { // aix
        const base = this.fetchWord();
        target = this.readWordAt(cpu.pbr, (base + cpu.x) & 0xffff);
        accesses = mnemonic === 'JSR' ? 8 : 6;
      }
      if (mnemonic === 'JSR') {
        this.pushWord((cpu.pc - 1) & 0xffff);
      } else if (mnemonic === 'JSL') {
        this.pushByte(cpu.pbr);
        this.pushWord((cpu.pc - 1) & 0xffff);
      }
      cpu.pc = target;
      cpu.pbr = targetBank;
      return this.unitCost(accesses, null);
    }
    if (mnemonic === 'MVN' || mnemonic === 'MVP') {
      const destinationBank = this.fetchByte();
      const sourceBank = this.fetchByte();
      const count = cpu.a + 1;
      const step = mnemonic === 'MVN' ? 1 : -1;
      for (let index = 0; index < count; index += 1) {
        const value = this.readBus(sourceBank, cpu.x);
        this.writeBus(destinationBank, cpu.y, value);
        cpu.x = (cpu.x + step) & 0xffff;
        cpu.y = (cpu.y + step) & 0xffff;
        cpu.a = (cpu.a - 1) & 0xffff;
      }
      cpu.dbr = destinationBank;
      return count * 7 * 8;
    }
    if (mnemonic === 'BRK' || mnemonic === 'COP') {
      this.fetchByte(); // signature byte, skipped
      const vector = mnemonic === 'BRK'
        ? (cpu.e ? 0xfffe : 0xffe6)
        : (cpu.e ? 0xfff4 : 0xffe4);
      return this.dispatchInterrupt(vector, true);
    }

    // implied / accumulator / stack / control group.
    const implied = () => {
      switch (mnemonic) {
        case 'NOP': case 'WDM':
          if (mnemonic === 'WDM') this.fetchByte();
          return 2;
        case 'CLC': this.setCpuFlag(0x01, false); return 2;
        case 'SEC': this.setCpuFlag(0x01, true); return 2;
        case 'CLI': this.setCpuFlag(0x04, false); return 2;
        case 'SEI': this.setCpuFlag(0x04, true); return 2;
        case 'CLD': this.setCpuFlag(0x08, false); return 2;
        case 'SED': this.setCpuFlag(0x08, true); return 2;
        case 'CLV': this.setCpuFlag(0x40, false); return 2;
        case 'XCE': {
          const carry = this.cpuFlag(0x01);
          this.setCpuFlag(0x01, cpu.e);
          cpu.e = carry;
          this.applyWidthFlags();
          return 2;
        }
        case 'XBA':
          cpu.a = ((cpu.a & 0xff) << 8) | (cpu.a >> 8);
          this.setNZ(cpu.a & 0xff, 8);
          return 3;
        case 'REP': case 'SEP': {
          const bits = this.fetchByte();
          if (mnemonic === 'REP') cpu.p &= ~bits;
          else cpu.p |= bits;
          this.applyWidthFlags();
          return 3;
        }
        case 'WAI': cpu.halted = 1; return 3;
        case 'STP': cpu.halted = 2; return 3;
        case 'TAX': cpu.x = widthX === 16 ? cpu.a : cpu.a & 0xff; this.setNZ(cpu.x, widthX); return 2;
        case 'TAY': cpu.y = widthX === 16 ? cpu.a : cpu.a & 0xff; this.setNZ(cpu.y, widthX); return 2;
        case 'TXA': setAccumulator(cpu.x); return 2;
        case 'TYA': setAccumulator(cpu.y); return 2;
        case 'TSX': cpu.x = widthX === 16 ? cpu.s : cpu.s & 0xff; this.setNZ(cpu.x, widthX); return 2;
        case 'TXS':
          cpu.s = cpu.e ? 0x0100 | (cpu.x & 0xff) : cpu.x;
          return 2;
        case 'TXY': cpu.y = cpu.x; this.setNZ(cpu.y, widthX); return 2;
        case 'TYX': cpu.x = cpu.y; this.setNZ(cpu.x, widthX); return 2;
        case 'TCD': cpu.d = cpu.a; this.setNZ(cpu.d, 16); return 2;
        case 'TDC': cpu.a = cpu.d; this.setNZ(cpu.a, 16); return 2;
        case 'TCS': cpu.s = cpu.e ? 0x0100 | (cpu.a & 0xff) : cpu.a; return 2;
        case 'TSC': cpu.a = cpu.s; this.setNZ(cpu.a, 16); return 2;
        case 'INX': cpu.x = (cpu.x + 1) & (widthX === 16 ? 0xffff : 0xff); this.setNZ(cpu.x, widthX); return 2;
        case 'INY': cpu.y = (cpu.y + 1) & (widthX === 16 ? 0xffff : 0xff); this.setNZ(cpu.y, widthX); return 2;
        case 'DEX': cpu.x = (cpu.x - 1) & (widthX === 16 ? 0xffff : 0xff); this.setNZ(cpu.x, widthX); return 2;
        case 'DEY': cpu.y = (cpu.y - 1) & (widthX === 16 ? 0xffff : 0xff); this.setNZ(cpu.y, widthX); return 2;
        case 'INC': setAccumulator((cpu.a + 1) & maskA); return 2;
        case 'DEC': setAccumulator((cpu.a - 1) & maskA); return 2;
        case 'ASL': case 'LSR': case 'ROL': case 'ROR': {
          const value = cpu.a & maskA;
          const result = this.shiftValue(mnemonic, value, widthA);
          setAccumulator(result);
          return 2;
        }
        case 'PHA': if (widthA === 16) this.pushWord(cpu.a); else this.pushByte(cpu.a); return widthA === 16 ? 4 : 3;
        case 'PHX': if (widthX === 16) this.pushWord(cpu.x); else this.pushByte(cpu.x); return widthX === 16 ? 4 : 3;
        case 'PHY': if (widthX === 16) this.pushWord(cpu.y); else this.pushByte(cpu.y); return widthX === 16 ? 4 : 3;
        case 'PHP': {
          let status = cpu.p;
          if (cpu.e) status = (status & ~0x30) | 0x30;
          this.pushByte(status);
          return 3;
        }
        case 'PHB': this.pushByte(cpu.dbr); return 3;
        case 'PHK': this.pushByte(cpu.pbr); return 3;
        case 'PHD': this.pushWord(cpu.d); return 4;
        case 'PLA': {
          const value = widthA === 16 ? this.pullWord() : this.pullByte();
          setAccumulator(value);
          return widthA === 16 ? 5 : 4;
        }
        case 'PLX': cpu.x = widthX === 16 ? this.pullWord() : this.pullByte(); this.setNZ(cpu.x, widthX); return widthX === 16 ? 5 : 4;
        case 'PLY': cpu.y = widthX === 16 ? this.pullWord() : this.pullByte(); this.setNZ(cpu.y, widthX); return widthX === 16 ? 5 : 4;
        case 'PLP': cpu.p = this.pullByte(); this.applyWidthFlags(); return 4;
        case 'PLB': cpu.dbr = this.pullByte(); this.setNZ(cpu.dbr, 8); return 4;
        case 'PLD': cpu.d = this.pullWord(); this.setNZ(cpu.d, 16); return 5;
        case 'PEA': this.pushWord(this.fetchWord()); return 5;
        case 'PER': {
          const offset = this.fetchWord();
          const signed = offset >= 0x8000 ? offset - 0x10000 : offset;
          this.pushWord((cpu.pc + signed) & 0xffff);
          return 5;
        }
        case 'RTS': cpu.pc = (this.pullWord() + 1) & 0xffff; return 6;
        case 'RTL': {
          cpu.pc = (this.pullWord() + 1) & 0xffff;
          cpu.pbr = this.pullByte();
          return 6;
        }
        case 'RTI': {
          cpu.p = this.pullByte();
          cpu.pc = this.pullWord();
          if (!cpu.e) cpu.pbr = this.pullByte();
          this.applyWidthFlags();
          return 6;
        }
        default:
          return null;
      }
    };
    if (mode === 'imp' || mode === 'acc') {
      const accesses = implied();
      if (accesses === null) {
        throw snesError('internal', `unimplemented implied opcode ${mnemonic}`);
      }
      return this.unitCost(accesses, null);
    }
    if (mnemonic === 'PEI') {
      const resolved = this.resolveAddress('d');
      this.pushWord(this.readWordAt(0, resolved.address));
      return this.unitCost(6 + ((cpu.d & 0xff) !== 0 ? 1 : 0), resolved);
    }

    // memory operand group.
    const resolved = this.resolveAddress(mode);
    const isIndexOp = ['LDX', 'LDY', 'STX', 'STY', 'CPX', 'CPY'].includes(mnemonic);
    const width = isIndexOp ? widthX : widthA;
    const kind = storeKinds.has(mnemonic) ? 'store'
      : rmwKinds.has(mnemonic) ? 'rmw' : 'read';
    const accesses = this.operandAccesses(mode, kind, width, resolved);
    if (storeKinds.has(mnemonic)) {
      const value = mnemonic === 'STA' ? cpu.a
        : mnemonic === 'STX' ? cpu.x
          : mnemonic === 'STY' ? cpu.y : 0;
      this.writeOperand(resolved, width, value);
      return this.unitCost(accesses, resolved);
    }
    const value = this.readOperand(resolved, width);
    switch (mnemonic) {
      case 'LDA': setAccumulator(value); break;
      case 'LDX': cpu.x = value; this.setNZ(cpu.x, widthX); break;
      case 'LDY': cpu.y = value; this.setNZ(cpu.y, widthX); break;
      case 'ORA': setAccumulator((cpu.a & maskA) | value); break;
      case 'AND': setAccumulator((cpu.a & maskA) & value); break;
      case 'EOR': setAccumulator((cpu.a & maskA) ^ value); break;
      case 'ADC': addWithCarry(value, false); break;
      case 'SBC': addWithCarry(value, true); break;
      case 'CMP': compare(cpu.a, value, widthA); break;
      case 'CPX': compare(cpu.x, value, widthX); break;
      case 'CPY': compare(cpu.y, value, widthX); break;
      case 'BIT': {
        this.setCpuFlag(0x02, ((cpu.a & maskA) & value) === 0);
        if (mode !== 'imm') {
          const sign = widthA === 16 ? 0x8000 : 0x80;
          this.setCpuFlag(0x80, (value & sign) !== 0);
          this.setCpuFlag(0x40, (value & (sign >> 1)) !== 0);
        }
        break;
      }
      case 'ASL': case 'LSR': case 'ROL': case 'ROR': {
        const result = this.shiftValue(mnemonic, value, widthA);
        this.writeOperand(resolved, widthA, result);
        this.setNZ(result, widthA);
        break;
      }
      case 'INC': case 'DEC': {
        const result = (value + (mnemonic === 'INC' ? 1 : -1)) & maskA;
        this.writeOperand(resolved, widthA, result);
        this.setNZ(result, widthA);
        break;
      }
      case 'TRB': case 'TSB': {
        this.setCpuFlag(0x02, ((cpu.a & maskA) & value) === 0);
        const result = mnemonic === 'TRB'
          ? value & ~(cpu.a & maskA)
          : value | (cpu.a & maskA);
        this.writeOperand(resolved, widthA, result & maskA);
        break;
      }
      default:
        throw snesError('internal', `unimplemented opcode ${mnemonic} at ${opcodeAt}`);
    }
    void readKinds;
    return this.unitCost(accesses, resolved);
  }

  shiftValue(mnemonic, value, width) {
    const mask = width === 16 ? 0xffff : 0xff;
    const sign = width === 16 ? 0x8000 : 0x80;
    let result;
    if (mnemonic === 'ASL') {
      this.setCpuFlag(0x01, (value & sign) !== 0);
      result = (value << 1) & mask;
    } else if (mnemonic === 'LSR') {
      this.setCpuFlag(0x01, (value & 1) !== 0);
      result = value >> 1;
    } else if (mnemonic === 'ROL') {
      const carry = this.cpuFlag(0x01) ? 1 : 0;
      this.setCpuFlag(0x01, (value & sign) !== 0);
      result = ((value << 1) | carry) & mask;
    } else {
      const carry = this.cpuFlag(0x01) ? sign : 0;
      this.setCpuFlag(0x01, (value & 1) !== 0);
      result = (value >> 1) | carry;
    }
    this.setNZ(result, width);
    return result;
  }

  // ---- audio: spc700, ipl protocol, s-dsp ----------------------------

  spcRead(address) {
    const audio = this.state.audio;
    if (address >= 0xf0 && address <= 0xff) {
      switch (address) {
        case 0xf0: return audio.aux[0];
        case 0xf1: return audio.control;
        case 0xf2: return audio.dspAddr;
        case 0xf3: return this.dspRead(audio.dspAddr);
        case 0xf4: case 0xf5: case 0xf6: case 0xf7:
          return audio.portsIn[address - 0xf4];
        case 0xf8: return audio.aux[0];
        case 0xf9: return audio.aux[1];
        case 0xfa: case 0xfb: case 0xfc:
          return audio.timerTargets[address - 0xfa];
        case 0xfd: case 0xfe: case 0xff: {
          const index = address - 0xfd;
          const value = audio.timerOutput[index];
          audio.timerOutput[index] = 0;
          return value;
        }
        default: return 0;
      }
    }
    if (address >= 0xffc0 && (audio.control & 0x80) !== 0) return 0;
    return audio.ram[address];
  }

  spcWrite(address, value) {
    const audio = this.state.audio;
    value &= 0xff;
    if (address >= 0xf0 && address <= 0xff) {
      switch (address) {
        case 0xf0: audio.aux[0] = value; return;
        case 0xf1: {
          const previous = audio.control;
          audio.control = value;
          if ((value & 0x10) !== 0) {
            audio.portsIn[0] = 0;
            audio.portsIn[1] = 0;
          }
          if ((value & 0x20) !== 0) {
            audio.portsIn[2] = 0;
            audio.portsIn[3] = 0;
          }
          for (let index = 0; index < 3; index += 1) {
            const wasOn = (previous & (1 << index)) !== 0;
            const isOn = (value & (1 << index)) !== 0;
            if (wasOn && !isOn) {
              audio.timerInternal[index] = 0;
              audio.timerOutput[index] = 0;
              audio.timerPhase[index] = 0;
            }
          }
          return;
        }
        case 0xf2: audio.dspAddr = value; return;
        case 0xf3: this.dspWrite(audio.dspAddr, value); return;
        case 0xf4: case 0xf5: case 0xf6: case 0xf7:
          audio.portsOut[address - 0xf4] = value;
          return;
        case 0xf8: audio.aux[0] = value; return;
        case 0xf9: audio.aux[1] = value; return;
        case 0xfa: case 0xfb: case 0xfc:
          audio.timerTargets[address - 0xfa] = value;
          return;
        default: return;
      }
    }
    audio.ram[address] = value;
  }

  // ipl upload state machine: one step per spc700 step boundary.
  iplStep() {
    const audio = this.state.audio;
    if (audio.iplMode === 0) {
      if (audio.portsIn[0] === 0xcc && audio.portsIn[1] !== 0) {
        audio.iplDest = audio.portsIn[2] | (audio.portsIn[3] << 8);
        audio.iplIndex = 0;
        audio.iplLastEcho = 0xcc;
        audio.portsOut[0] = 0xcc;
        audio.iplMode = 1;
      }
      return;
    }
    if (audio.iplMode !== 1) return;
    const index = audio.portsIn[0];
    if (index === audio.iplIndex) {
      audio.ram[(audio.iplDest + index) & 0xffff] = audio.portsIn[1];
      audio.portsOut[0] = index;
      audio.iplLastEcho = index;
      audio.iplIndex = (index + 1) & 0xff;
      if (audio.iplIndex === 0) {
        // index wrapped: destination advances by the block size so
        // the next 256 bytes land contiguously (declared restart
        // rule for long blocks).
        audio.iplDest = (audio.iplDest + 256) & 0xffff;
      }
      return;
    }
    // not the expected index: a restart/jump command needs an apuio0
    // value at least 2 greater than the last echoed index.
    const delta = (index - audio.iplLastEcho) & 0xff;
    if (delta >= 2) {
      const destination = audio.portsIn[2] | (audio.portsIn[3] << 8);
      if (audio.portsIn[1] === 0) {
        audio.a = 0;
        audio.x = 0;
        audio.y = 0;
        audio.sp = 0xef;
        audio.psw = 0;
        audio.pc = destination;
        audio.halted = false;
        audio.iplMode = 2;
        audio.portsOut[0] = index;
        audio.iplLastEcho = index;
      } else {
        audio.iplDest = destination;
        audio.iplIndex = 0;
        audio.portsOut[0] = index;
        audio.iplLastEcho = index;
      }
    }
  }

  spcTimersAdvance(cycles) {
    const audio = this.state.audio;
    for (let index = 0; index < 3; index += 1) {
      if ((audio.control & (1 << index)) === 0) continue;
      const period = index === 2 ? 16 : 128;
      audio.timerPhase[index] += cycles;
      while (audio.timerPhase[index] >= period) {
        audio.timerPhase[index] -= period;
        audio.timerInternal[index] += 1;
        const target = audio.timerTargets[index] === 0 ? 256 : audio.timerTargets[index];
        if (audio.timerInternal[index] >= target) {
          audio.timerInternal[index] = 0;
          audio.timerOutput[index] = (audio.timerOutput[index] + 1) & 0x0f;
        }
      }
    }
  }

  spcFlag(bit) {
    return (this.state.audio.psw & bit) !== 0;
  }

  setSpcFlag(bit, on) {
    const audio = this.state.audio;
    audio.psw = on ? audio.psw | bit : audio.psw & ~bit;
  }

  setSpcNZ(value) {
    this.setSpcFlag(0x80, (value & 0x80) !== 0);
    this.setSpcFlag(0x02, (value & 0xff) === 0);
  }

  spcFetch() {
    const audio = this.state.audio;
    const value = this.spcRead(audio.pc);
    audio.pc = (audio.pc + 1) & 0xffff;
    return value;
  }

  spcDirectAddress(offset) {
    const page = this.spcFlag(0x20) ? 0x100 : 0;
    return page | (offset & 0xff);
  }

  spcPush(value) {
    const audio = this.state.audio;
    audio.ram[0x100 | audio.sp] = value & 0xff;
    audio.sp = (audio.sp - 1) & 0xff;
  }

  spcPull() {
    const audio = this.state.audio;
    audio.sp = (audio.sp + 1) & 0xff;
    return audio.ram[0x100 | audio.sp];
  }

  // one spc700 step: an ipl state-machine step, or one instruction.
  // returns spc cycles consumed.
  advanceSpcTimers(cycles) {
    this.spcTimersAdvance(cycles);
  }

  runSpcCycles(cycles) {
    const audio = this.state.audio;
    let remaining = cycles;
    while (remaining > 0) {
      // idle fast paths with identical observable state: the ipl
      // ready loop polling a port that has not started an upload,
      // and sleep/stop. timers still advance in bulk.
      const iplIdle = audio.pc >= 0xffc0 && (audio.control & 0x80) !== 0
        && audio.iplMode === 0 && audio.portsIn[0] !== 0xcc;
      if (iplIdle || audio.halted) {
        this.advanceSpcTimers(remaining);
        audio.spcCycles += remaining;
        return cycles;
      }
      remaining -= this.spcStep();
    }
    return cycles - remaining;
  }

  spcStep() {
    const audio = this.state.audio;
    if (audio.iplMode !== 2) {
      this.iplStep();
      this.spcTimersAdvance(2);
      return 2;
    }
    if (audio.pc === 0xffc0 && (audio.control & 0x80) !== 0) {
      audio.iplMode = 0;
      audio.portsOut[0] = 0xaa;
      audio.portsOut[1] = 0xbb;
      this.spcTimersAdvance(2);
      return 2;
    }
    if (audio.halted) {
      this.spcTimersAdvance(2);
      return 2;
    }
    const opcode = this.spcFetch();
    const entry = SPC_OPCODES[opcode];
    const cycles = this.executeSpc(entry, opcode);
    this.spcTimersAdvance(cycles);
    return cycles;
  }

  executeSpc(entry, opcode) {
    const audio = this.state.audio;
    const { mnemonic, operands } = entry;
    const directByte = () => this.spcDirectAddress(this.spcFetch());
    const absoluteWord = () => this.spcFetch() | (this.spcFetch() << 8);

    // resolve a memory operand form to an address (null for
    // register/immediate forms handled by the caller).
    const addressOf = (form) => {
      switch (form) {
        case 'd': return directByte();
        case 'd+x': return this.spcDirectAddress(this.spcFetch() + audio.x);
        case 'd+y': return this.spcDirectAddress(this.spcFetch() + audio.y);
        case '!a': return absoluteWord();
        case '!a+x': return (absoluteWord() + audio.x) & 0xffff;
        case '!a+y': return (absoluteWord() + audio.y) & 0xffff;
        case '(x)': return this.spcDirectAddress(audio.x);
        case '(y)': return this.spcDirectAddress(audio.y);
        case '[d+x]': {
          const pointerAt = this.spcDirectAddress(this.spcFetch() + audio.x);
          const page = pointerAt & 0xff00;
          return this.spcRead(pointerAt)
            | (this.spcRead(page | ((pointerAt + 1) & 0xff)) << 8);
        }
        case '[d]+y': {
          const pointerAt = directByte();
          const page = pointerAt & 0xff00;
          const pointer = this.spcRead(pointerAt)
            | (this.spcRead(page | ((pointerAt + 1) & 0xff)) << 8);
          return (pointer + audio.y) & 0xffff;
        }
        default: return null;
      }
    };
    const cyclesFor = (form, write) => {
      switch (form) {
        case '#': case 'A': case 'X': case 'Y': case 'SP': case 'PSW': return 2;
        case 'd': return write ? 4 : 3;
        case 'd+x': case 'd+y': return write ? 5 : 4;
        case '!a': return write ? 5 : 4;
        case '!a+x': case '!a+y': return write ? 6 : 5;
        case '(x)': case '(y)': return write ? 4 : 3;
        case '[d+x]': case '[d]+y': return write ? 7 : 6;
        default: return 4;
      }
    };
    const registerValue = (form) => {
      switch (form) {
        case 'A': return audio.a;
        case 'X': return audio.x;
        case 'Y': return audio.y;
        case 'SP': return audio.sp;
        case 'PSW': return audio.psw;
        default: return null;
      }
    };
    const setRegister = (form, value) => {
      value &= 0xff;
      if (form === 'A') audio.a = value;
      else if (form === 'X') audio.x = value;
      else if (form === 'Y') audio.y = value;
      else if (form === 'SP') audio.sp = value;
      else if (form === 'PSW') audio.psw = value;
    };
    const readForm = (form) => {
      if (form === '#') return { value: this.spcFetch(), cycles: 2 };
      if (form === '(x)+') {
        const value = this.spcRead(this.spcDirectAddress(audio.x));
        audio.x = (audio.x + 1) & 0xff;
        return { value, cycles: 4 };
      }
      const register = registerValue(form);
      if (register !== null) return { value: register, cycles: 2 };
      const address = addressOf(form);
      return { value: this.spcRead(address), address, cycles: cyclesFor(form, false) };
    };
    const writeForm = (form, value) => {
      if (form === '(x)+') {
        this.spcWrite(this.spcDirectAddress(audio.x), value);
        audio.x = (audio.x + 1) & 0xff;
        return 4;
      }
      if (registerValue(form) !== null) {
        setRegister(form, value);
        return 2;
      }
      const address = addressOf(form);
      this.spcWrite(address, value);
      return cyclesFor(form, true);
    };

    const alu = (operation, left, right) => {
      switch (operation) {
        case 'OR': {
          const result = left | right;
          this.setSpcNZ(result);
          return result;
        }
        case 'AND': {
          const result = left & right;
          this.setSpcNZ(result);
          return result;
        }
        case 'EOR': {
          const result = left ^ right;
          this.setSpcNZ(result);
          return result;
        }
        case 'CMP': {
          const result = (left - right) & 0xff;
          this.setSpcFlag(0x01, left >= right);
          this.setSpcNZ(result);
          return left;
        }
        case 'ADC': case 'SBC': {
          const carry = this.spcFlag(0x01) ? 1 : 0;
          const operand = operation === 'SBC' ? ~right : right;
          const result = left + (operand & 0xff) + carry;
          this.setSpcFlag(0x08, ((left & 0x0f) + (operand & 0x0f) + carry) > 0x0f);
          this.setSpcFlag(0x40, ((left ^ result) & (operand ^ result) & 0x80) !== 0);
          this.setSpcFlag(0x01, result > 0xff);
          this.setSpcNZ(result);
          return result & 0xff;
        }
        default: return left;
      }
    };

    // branches
    const branchConditions = {
      BPL: !this.spcFlag(0x80), BMI: this.spcFlag(0x80),
      BVC: !this.spcFlag(0x40), BVS: this.spcFlag(0x40),
      BCC: !this.spcFlag(0x01), BCS: this.spcFlag(0x01),
      BNE: !this.spcFlag(0x02), BEQ: this.spcFlag(0x02),
      BRA: true,
    };
    if (mnemonic in branchConditions) {
      const offset = this.spcFetch();
      if (branchConditions[mnemonic]) {
        audio.pc = (audio.pc + (offset >= 0x80 ? offset - 0x100 : offset)) & 0xffff;
        return 4;
      }
      return 2;
    }

    switch (mnemonic) {
      case 'NOP': return 2;
      case 'SLEEP': case 'STOP': audio.halted = true; return 3;
      case 'CLRP': this.setSpcFlag(0x20, false); return 2;
      case 'SETP': this.setSpcFlag(0x20, true); return 2;
      case 'CLRC': this.setSpcFlag(0x01, false); return 2;
      case 'SETC': this.setSpcFlag(0x01, true); return 2;
      case 'NOTC': this.setSpcFlag(0x01, !this.spcFlag(0x01)); return 2;
      case 'CLRV': this.setSpcFlag(0x40, false); this.setSpcFlag(0x08, false); return 2;
      case 'EI': this.setSpcFlag(0x04, true); return 2;
      case 'DI': this.setSpcFlag(0x04, false); return 2;
      case 'RET':
        audio.pc = this.spcPull() | (this.spcPull() << 8);
        return 5;
      case 'RETI':
        audio.psw = this.spcPull();
        audio.pc = this.spcPull() | (this.spcPull() << 8);
        return 6;
      case 'BRK': {
        this.spcPush(audio.pc >> 8);
        this.spcPush(audio.pc & 0xff);
        this.spcPush(audio.psw);
        this.setSpcFlag(0x10, true);
        this.setSpcFlag(0x04, false);
        audio.pc = this.spcRead(0xffde) | (this.spcRead(0xffdf) << 8);
        return 8;
      }
      case 'CALL': {
        const target = absoluteWord();
        this.spcPush(audio.pc >> 8);
        this.spcPush(audio.pc & 0xff);
        audio.pc = target;
        return 8;
      }
      case 'PCALL': {
        const target = 0xff00 | this.spcFetch();
        this.spcPush(audio.pc >> 8);
        this.spcPush(audio.pc & 0xff);
        audio.pc = target;
        return 8;
      }
      case 'TCALL': {
        const number = Number(operands[0]);
        const vector = 0xffc0 + 2 * (15 - number);
        this.spcPush(audio.pc >> 8);
        this.spcPush(audio.pc & 0xff);
        audio.pc = this.spcRead(vector) | (this.spcRead(vector + 1) << 8);
        return 8;
      }
      case 'JMP': {
        if (operands[0] === '[!a+x]') {
          const base = absoluteWord();
          const at = (base + audio.x) & 0xffff;
          audio.pc = this.spcRead(at) | (this.spcRead((at + 1) & 0xffff) << 8);
          return 6;
        }
        audio.pc = absoluteWord();
        return 3;
      }
      case 'PUSH':
        this.spcPush(registerValue(operands[0]));
        return 4;
      case 'POP': {
        const value = this.spcPull();
        setRegister(operands[0], value);
        return 4;
      }
      case 'MOV': {
        const [destination, source] = operands;
        if (destination === 'dd' && source === 'ds') {
          const sourceAddress = directByte();
          const destinationAddress = directByte();
          this.spcWrite(destinationAddress, this.spcRead(sourceAddress));
          return 5;
        }
        if (destination === 'd' && source === '#') {
          const value = this.spcFetch();
          const address = directByte();
          this.spcWrite(address, value);
          return 5;
        }
        const read = readForm(source);
        const writeCycles = writeForm(destination, read.value);
        if (['A', 'X', 'Y'].includes(destination)
          && !['A', 'X', 'Y', 'SP'].includes(source)) {
          this.setSpcNZ(read.value);
        }
        if (destination === 'SP' || source === 'SP') {
          // stack pointer moves set no flags (declared)
        } else if (['A', 'X', 'Y'].includes(destination)
          && ['A', 'X', 'Y'].includes(source)) {
          this.setSpcNZ(read.value);
        }
        return Math.max(read.cycles, writeCycles) + (read.cycles > 2 && writeCycles > 2 ? 1 : 0);
      }
      case 'OR': case 'AND': case 'EOR': case 'CMP': case 'ADC': case 'SBC': {
        const [destination, source] = operands;
        if (destination === 'dd' && source === 'ds') {
          const sourceAddress = directByte();
          const destinationAddress = directByte();
          const result = alu(mnemonic, this.spcRead(destinationAddress), this.spcRead(sourceAddress));
          if (mnemonic !== 'CMP') this.spcWrite(destinationAddress, result);
          return 5;
        }
        if (destination === 'd' && source === '#') {
          const value = this.spcFetch();
          const address = directByte();
          const result = alu(mnemonic, this.spcRead(address), value);
          if (mnemonic !== 'CMP') this.spcWrite(address, result);
          return 5;
        }
        if (destination === '(x)' && source === '(y)') {
          const destinationAddress = this.spcDirectAddress(audio.x);
          const result = alu(mnemonic, this.spcRead(destinationAddress),
            this.spcRead(this.spcDirectAddress(audio.y)));
          if (mnemonic !== 'CMP') this.spcWrite(destinationAddress, result);
          return 5;
        }
        // register destination (a, or x/y for cmp)
        const read = readForm(source);
        const result = alu(mnemonic, registerValue(destination), read.value);
        if (mnemonic !== 'CMP') setRegister(destination, result);
        return read.cycles + 1;
      }
      case 'INC': case 'DEC': {
        const form = operands[0];
        const delta = mnemonic === 'INC' ? 1 : -1;
        if (registerValue(form) !== null) {
          const result = (registerValue(form) + delta) & 0xff;
          setRegister(form, result);
          this.setSpcNZ(result);
          return 2;
        }
        const address = addressOf(form);
        const result = (this.spcRead(address) + delta) & 0xff;
        this.spcWrite(address, result);
        this.setSpcNZ(result);
        return cyclesFor(form, true) + 1;
      }
      case 'ASL': case 'LSR': case 'ROL': case 'ROR': {
        const form = operands[0];
        const shift = (value) => {
          let result;
          if (mnemonic === 'ASL') {
            this.setSpcFlag(0x01, (value & 0x80) !== 0);
            result = (value << 1) & 0xff;
          } else if (mnemonic === 'LSR') {
            this.setSpcFlag(0x01, (value & 1) !== 0);
            result = value >> 1;
          } else if (mnemonic === 'ROL') {
            const carry = this.spcFlag(0x01) ? 1 : 0;
            this.setSpcFlag(0x01, (value & 0x80) !== 0);
            result = ((value << 1) | carry) & 0xff;
          } else {
            const carry = this.spcFlag(0x01) ? 0x80 : 0;
            this.setSpcFlag(0x01, (value & 1) !== 0);
            result = (value >> 1) | carry;
          }
          this.setSpcNZ(result);
          return result;
        };
        if (form === 'A') {
          audio.a = shift(audio.a);
          return 2;
        }
        const address = addressOf(form);
        this.spcWrite(address, shift(this.spcRead(address)));
        return cyclesFor(form, true) + 1;
      }
      case 'XCN':
        audio.a = ((audio.a & 0x0f) << 4) | (audio.a >> 4);
        this.setSpcNZ(audio.a);
        return 5;
      case 'DAA': {
        let value = audio.a;
        if ((value & 0x0f) > 9 || this.spcFlag(0x08)) value += 0x06;
        if (value > 0x9f || this.spcFlag(0x01)) {
          value += 0x60;
          this.setSpcFlag(0x01, true);
        }
        audio.a = value & 0xff;
        this.setSpcNZ(audio.a);
        return 3;
      }
      case 'DAS': {
        let value = audio.a;
        if ((value & 0x0f) > 9 || this.spcFlag(0x08)) value -= 0x06;
        if (value > 0x9f || !this.spcFlag(0x01)) {
          value -= 0x60;
          this.setSpcFlag(0x01, false);
        }
        audio.a = value & 0xff;
        this.setSpcNZ(audio.a);
        return 3;
      }
      case 'MUL': {
        const result = audio.y * audio.a;
        audio.a = result & 0xff;
        audio.y = result >> 8;
        this.setSpcFlag(0x80, (audio.y & 0x80) !== 0);
        this.setSpcFlag(0x02, audio.y === 0);
        return 9;
      }
      case 'DIV': {
        const dividend = (audio.y << 8) | audio.a;
        if (audio.x === 0) {
          audio.a = 0xff;
          // remainder stays in y (declared model for the gap)
        } else {
          audio.a = Math.floor(dividend / audio.x) & 0xff;
          audio.y = dividend % audio.x;
        }
        this.setSpcFlag(0x40, audio.y >= audio.x && audio.x !== 0);
        this.setSpcFlag(0x08, (audio.y & 0x0f) >= (audio.x & 0x0f));
        this.setSpcNZ(audio.a);
        return 12;
      }
      case 'MOVW': case 'INCW': case 'DECW':
      case 'ADDW': case 'SUBW': case 'CMPW': {
        const wordAt = (address) => {
          const page = address & 0xff00;
          return this.spcRead(address)
            | (this.spcRead(page | ((address + 1) & 0xff)) << 8);
        };
        const writeWordAt = (address, value) => {
          const page = address & 0xff00;
          this.spcWrite(address, value & 0xff);
          this.spcWrite(page | ((address + 1) & 0xff), value >> 8);
        };
        if (mnemonic === 'MOVW' && operands[0] === 'd') {
          const address = directByte();
          writeWordAt(address, (audio.y << 8) | audio.a);
          return 5;
        }
        const address = directByte();
        const word = wordAt(address);
        const ya = (audio.y << 8) | audio.a;
        if (mnemonic === 'MOVW') {
          audio.a = word & 0xff;
          audio.y = word >> 8;
          this.setSpcFlag(0x80, (word & 0x8000) !== 0);
          this.setSpcFlag(0x02, word === 0);
          return 5;
        }
        if (mnemonic === 'INCW' || mnemonic === 'DECW') {
          const result = (word + (mnemonic === 'INCW' ? 1 : -1)) & 0xffff;
          writeWordAt(address, result);
          this.setSpcFlag(0x80, (result & 0x8000) !== 0);
          this.setSpcFlag(0x02, result === 0);
          return 6;
        }
        if (mnemonic === 'CMPW') {
          const result = (ya - word) & 0xffff;
          this.setSpcFlag(0x01, ya >= word);
          this.setSpcFlag(0x80, (result & 0x8000) !== 0);
          this.setSpcFlag(0x02, result === 0);
          return 5;
        }
        const operand = mnemonic === 'SUBW' ? ~word : word;
        const result = ya + (operand & 0xffff) + (mnemonic === 'SUBW' ? 1 : 0);
        this.setSpcFlag(0x40, ((ya ^ result) & (operand ^ result) & 0x8000) !== 0);
        this.setSpcFlag(0x01, result > 0xffff);
        const wrapped = result & 0xffff;
        audio.a = wrapped & 0xff;
        audio.y = wrapped >> 8;
        this.setSpcFlag(0x80, (wrapped & 0x8000) !== 0);
        this.setSpcFlag(0x02, wrapped === 0);
        return 5;
      }
      case 'SET1': case 'CLR1': case 'BBS': case 'BBC': {
        const bit = Number(operands[0].split('.')[1]);
        const address = directByte();
        if (mnemonic === 'SET1' || mnemonic === 'CLR1') {
          const value = this.spcRead(address);
          this.spcWrite(address, mnemonic === 'SET1'
            ? value | (1 << bit)
            : value & ~(1 << bit));
          return 4;
        }
        const offset = this.spcFetch();
        const isSet = ((this.spcRead(address) >> bit) & 1) !== 0;
        if ((mnemonic === 'BBS') === isSet) {
          audio.pc = (audio.pc + (offset >= 0x80 ? offset - 0x100 : offset)) & 0xffff;
          return 7;
        }
        return 5;
      }
      case 'MOV1': case 'AND1': case 'OR1': case 'EOR1': case 'NOT1': {
        const form = mnemonic === 'NOT1' ? operands[0]
          : operands[0] === 'C' ? operands[1] : operands[0];
        const negated = form.startsWith('/');
        const clean = negated ? form.slice(1) : form;
        const operand = this.spcFetch() | (this.spcFetch() << 8);
        const address = operand & 0x1fff;
        const bit = operand >> 13;
        const current = ((this.spcRead(address) >> bit) & 1) !== 0;
        if (mnemonic === 'NOT1') {
          this.spcWrite(address, current
            ? this.spcRead(address) & ~(1 << bit)
            : this.spcRead(address) | (1 << bit));
          return 5;
        }
        if (operands[0] !== 'C') {
          // MOV1 m.b,C
          const value = this.spcRead(address);
          this.spcWrite(address, this.spcFlag(0x01)
            ? value | (1 << bit)
            : value & ~(1 << bit));
          return 6;
        }
        const bitValue = negated ? !current : current;
        if (mnemonic === 'MOV1') this.setSpcFlag(0x01, bitValue);
        else if (mnemonic === 'AND1') this.setSpcFlag(0x01, this.spcFlag(0x01) && bitValue);
        else if (mnemonic === 'OR1') this.setSpcFlag(0x01, this.spcFlag(0x01) || bitValue);
        else this.setSpcFlag(0x01, this.spcFlag(0x01) !== bitValue);
        return 4;
      }
      case 'CBNE': {
        const form = operands[0];
        const address = form === 'd+x'
          ? this.spcDirectAddress(this.spcFetch() + audio.x)
          : directByte();
        const offset = this.spcFetch();
        if (audio.a !== this.spcRead(address)) {
          audio.pc = (audio.pc + (offset >= 0x80 ? offset - 0x100 : offset)) & 0xffff;
          return 7;
        }
        return 5;
      }
      case 'DBNZ': {
        if (operands[0] === 'Y') {
          const offset = this.spcFetch();
          audio.y = (audio.y - 1) & 0xff;
          if (audio.y !== 0) {
            audio.pc = (audio.pc + (offset >= 0x80 ? offset - 0x100 : offset)) & 0xffff;
            return 6;
          }
          return 4;
        }
        const address = directByte();
        const offset = this.spcFetch();
        const result = (this.spcRead(address) - 1) & 0xff;
        this.spcWrite(address, result);
        if (result !== 0) {
          audio.pc = (audio.pc + (offset >= 0x80 ? offset - 0x100 : offset)) & 0xffff;
          return 7;
        }
        return 5;
      }
      case 'TSET1': case 'TCLR1': {
        const address = absoluteWord();
        const value = this.spcRead(address);
        this.setSpcNZ(audio.a - value);
        this.spcWrite(address, mnemonic === 'TSET1'
          ? value | audio.a
          : value & ~audio.a);
        return 6;
      }
      default:
        throw snesError('internal', `unimplemented spc opcode ${mnemonic} (${opcode})`);
    }
  }

  dspRead(address) {
    const audio = this.state.audio;
    const register = address & 0x7f;
    if ((register & 0x0f) === 0x08) {
      const voice = audio.voices[register >> 4];
      return (voice.envLevel >> 4) & 0xff;
    }
    if ((register & 0x0f) === 0x09) {
      const voice = audio.voices[register >> 4];
      return (voice.lastOut >> 8) & 0xff;
    }
    if (register === 0x7c) return audio.endx;
    return audio.dspRegs[register];
  }

  dspWrite(address, value) {
    const audio = this.state.audio;
    if (address >= 0x80) return; // mirror writes ignored (declared)
    const register = address & 0x7f;
    if ((register & 0x0f) === 0x08 || (register & 0x0f) === 0x09) return;
    if (register === 0x7c) {
      audio.endx = 0;
      return;
    }
    audio.dspRegs[register] = value;
    if (register === 0x4c) {
      for (let index = 0; index < 8; index += 1) {
        if ((value & (1 << index)) !== 0
          && (audio.dspRegs[0x5c] & (1 << index)) === 0) {
          audio.voices[index].keyOnPending = true;
        }
      }
    }
    if (register === 0x5c) {
      for (let index = 0; index < 8; index += 1) {
        if ((value & (1 << index)) !== 0) {
          const voice = audio.voices[index];
          if (!voice.ended && voice.envPhase !== 3) voice.envPhase = 3;
          voice.keyOnPending = false;
        }
      }
    }
    if (register === 0x6c && (value & 0x80) !== 0) {
      for (const voice of audio.voices) {
        voice.ended = true;
        voice.envLevel = 0;
        voice.keyOnPending = false;
      }
      audio.endx = 0;
    }
  }

  decodeBrrBlock(voice) {
    const audio = this.state.audio;
    voice.decodedPrev = [voice.decoded[14], voice.decoded[15]];
    const header = audio.ram[voice.brrAddr];
    const shift = Math.min((header >> 4) & 0x0f, 12);
    const filter = (header >> 2) & 3;
    for (let index = 0; index < 16; index += 1) {
      const byte = audio.ram[(voice.brrAddr + 1 + (index >> 1)) & 0xffff];
      let nibble = (index & 1) === 0 ? byte >> 4 : byte & 0x0f;
      if (nibble >= 8) nibble -= 16;
      const sample = nibble << shift;
      let out;
      if (filter === 0) out = sample;
      else if (filter === 1) out = sample + Math.trunc((voice.prev * 15) / 16);
      else if (filter === 2) {
        out = sample + Math.trunc((voice.prev * 61) / 32)
          - Math.trunc((voice.prev2 * 15) / 16);
      } else {
        out = sample + Math.trunc((voice.prev * 115) / 64)
          - Math.trunc((voice.prev2 * 13) / 16);
      }
      out = Math.max(-32768, Math.min(32767, out));
      voice.decoded[index] = out;
      voice.prev2 = voice.prev;
      voice.prev = out;
    }
    voice.brrAddr = (voice.brrAddr + 9) & 0xffff;
    voice.decodedNext = this.peekBrrSamples(voice, header);
    return header;
  }

  // first two samples of the block after the just-decoded one,
  // for gaussian taps at the block edge. end+loop peeks the loop
  // block; end without loop is silence.
  peekBrrSamples(voice, decodedHeader) {
    const audio = this.state.audio;
    let nextAddr = voice.brrAddr;
    if ((decodedHeader & 1) !== 0) {
      if ((decodedHeader & 2) === 0) return [0, 0];
      const index = audio.voices.indexOf(voice);
      const directory = (audio.dspRegs[0x5d] << 8)
        + audio.dspRegs[index * 16 + 4] * 4;
      nextAddr = audio.ram[(directory + 2) & 0xffff]
        | (audio.ram[(directory + 3) & 0xffff] << 8);
    }
    const header = audio.ram[nextAddr & 0xffff];
    const shift = Math.min((header >> 4) & 0x0f, 12);
    const filter = (header >> 2) & 3;
    let prev = voice.decoded[15];
    let prev2 = voice.decoded[14];
    const out = [];
    for (let index = 0; index < 2; index += 1) {
      const byte = audio.ram[(nextAddr + 1 + (index >> 1)) & 0xffff];
      let nibble = (index & 1) === 0 ? byte >> 4 : byte & 0x0f;
      if (nibble >= 8) nibble -= 16;
      const sample = nibble << shift;
      let value;
      if (filter === 0) value = sample;
      else if (filter === 1) value = sample + Math.trunc((prev * 15) / 16);
      else if (filter === 2) {
        value = sample + Math.trunc((prev * 61) / 32)
          - Math.trunc((prev2 * 15) / 16);
      } else {
        value = sample + Math.trunc((prev * 115) / 64)
          - Math.trunc((prev2 * 13) / 16);
      }
      value = Math.max(-32768, Math.min(32767, value));
      out.push(value);
      prev2 = prev;
      prev = value;
    }
    return out;
  }

  keyOnVoice(index) {
    const audio = this.state.audio;
    const voice = audio.voices[index];
    const base = index * 16;
    const directory = (audio.dspRegs[0x5d] << 8) + audio.dspRegs[base + 4] * 4;
    voice.brrAddr = audio.ram[directory & 0xffff]
      | (audio.ram[(directory + 1) & 0xffff] << 8);
    voice.sampleIndexFixed = 0;
    voice.prev = 0;
    voice.prev2 = 0;
    voice.decoded = new Array(16).fill(0);
    voice.envLevel = 0;
    voice.envPhase = (audio.dspRegs[base + 5] & 0x80) !== 0 ? 0 : 4;
    voice.envTick = 0;
    voice.ended = false;
    voice.keyOnPending = false;
    audio.endx &= ~(1 << index);
    const header = this.decodeBrrBlock(voice);
    void header;
  }

  envelopeRatePeriod(rate) {
    const periods = [
      0, 2048, 1536, 1280, 1024, 768, 640, 512, 384, 320, 256, 192,
      160, 128, 96, 80, 64, 48, 40, 32, 24, 20, 16, 12, 10, 8, 6, 5,
      4, 3, 2, 1,
    ];
    return periods[Math.min(rate, 31)];
  }

  envelopeStep(index) {
    const audio = this.state.audio;
    const voice = audio.voices[index];
    const base = index * 16;
    if (voice.ended) return;
    if (voice.envPhase === 3) {
      voice.envLevel = Math.max(0, voice.envLevel - 8);
      if (voice.envLevel === 0) voice.ended = true;
      return;
    }
    const adsr1 = audio.dspRegs[base + 5];
    const adsr2 = audio.dspRegs[base + 6];
    if ((adsr1 & 0x80) === 0 || voice.envPhase === 4) {
      // gain mode
      const gain = audio.dspRegs[base + 7];
      if ((gain & 0x80) === 0) {
        voice.envLevel = (gain & 0x7f) << 4;
        return;
      }
      const mode = (gain >> 5) & 3;
      const period = this.envelopeRatePeriod(gain & 0x1f);
      if (period === 0) return;
      voice.envTick += 1;
      if (voice.envTick < period) return;
      voice.envTick = 0;
      if (mode === 0) voice.envLevel = Math.max(0, voice.envLevel - 32);
      else if (mode === 1) voice.envLevel = Math.max(0, voice.envLevel - Math.max(1, voice.envLevel >> 8));
      else if (mode === 2) voice.envLevel = Math.min(2047, voice.envLevel + 32);
      else voice.envLevel = Math.min(2047, voice.envLevel + (voice.envLevel >= 1792 ? 8 : 32));
      return;
    }
    let rate;
    if (voice.envPhase === 0) rate = ((adsr1 & 0x0f) << 1) + 1;
    else if (voice.envPhase === 1) rate = ((adsr1 >> 4) & 7) * 4 + 16;
    else rate = adsr2 & 0x1f;
    const period = this.envelopeRatePeriod(rate);
    if (period === 0) return;
    voice.envTick += 1;
    if (voice.envTick < period) return;
    voice.envTick = 0;
    if (voice.envPhase === 0) {
      voice.envLevel = Math.min(2047, voice.envLevel + 32);
      if (voice.envLevel >= 2047) voice.envPhase = 1;
    } else if (voice.envPhase === 1) {
      const sustain = ((adsr2 >> 5) + 1) * 256 - 1;
      voice.envLevel = Math.max(sustain, voice.envLevel - Math.max(1, voice.envLevel >> 8));
      if (voice.envLevel <= sustain) voice.envPhase = 2;
    } else {
      voice.envLevel = Math.max(0, voice.envLevel - Math.max(1, voice.envLevel >> 8));
    }
  }

  // one stereo sample pair. deterministic integer arithmetic; the
  // only division is truncating, never feeding float state.
  dspSample() {
    const audio = this.state.audio;
    const regs = audio.dspRegs;
    // silent fast path: soft reset + mute + echo write disabled and
    // no key-on pending means every voice is ended and the output
    // is exact silence; only echo position and noise clock advance.
    if ((regs[0x6c] & 0xe0) === 0xe0
      && audio.voices.every((voice) => voice.ended && !voice.keyOnPending)) {
      const period = this.envelopeRatePeriod(regs[0x6c] & 0x1f);
      if (period > 0) {
        audio.noiseTick += 1;
        if (audio.noiseTick >= period) {
          audio.noiseTick = 0;
          const feedback = ((audio.noiseLfsr >> 14) ^ (audio.noiseLfsr >> 13)) & 1;
          audio.noiseLfsr = ((audio.noiseLfsr << 1) & 0x7fff) | feedback;
          if (audio.noiseLfsr === 0) audio.noiseLfsr = 1;
        }
      }
      const echoLength = Math.max(4, (regs[0x7d] & 0x0f) * 2048);
      audio.echoPos = (audio.echoPos + 4) % echoLength;
      return 0;
    }
    const flg = regs[0x6c];
    for (let index = 0; index < 8; index += 1) {
      if (audio.voices[index].keyOnPending) this.keyOnVoice(index);
    }
    // noise clock
    const noisePeriod = this.envelopeRatePeriod(flg & 0x1f);
    if (noisePeriod > 0) {
      audio.noiseTick += 1;
      if (audio.noiseTick >= noisePeriod) {
        audio.noiseTick = 0;
        const feedback = ((audio.noiseLfsr >> 14) ^ (audio.noiseLfsr >> 13)) & 1;
        audio.noiseLfsr = ((audio.noiseLfsr << 1) & 0x7fff) | feedback;
        if (audio.noiseLfsr === 0) audio.noiseLfsr = 1;
      }
    }
    const signedByte = (value) => (value >= 0x80 ? value - 0x100 : value);
    let mixLeft = 0;
    let mixRight = 0;
    let echoLeft = 0;
    let echoRight = 0;
    for (let index = 0; index < 8; index += 1) {
      const voice = audio.voices[index];
      const base = index * 16;
      this.envelopeStep(index);
      let sample = 0;
      if (!voice.ended && voice.envLevel > 0) {
        if ((regs[0x3d] & (1 << index)) !== 0) {
          sample = (audio.noiseLfsr & 0x4000) !== 0 ? 16384 : -16384;
        } else {
          const position = voice.sampleIndexFixed >> 12;
          const fraction = voice.sampleIndexFixed & 0x0fff;
          // 4-tap gaussian interpolation across block edges
          // (declared coefficient approximation). linear left
          // bitcrush images on high-pitch voices.
          const decoded = voice.decoded;
          const p = position & 15;
          const weights = (fraction >> 4) * 4;
          const tapPrev = p === 0 ? voice.decodedPrev[1] : decoded[p - 1];
          const tapNext = p === 15 ? voice.decodedNext[0] : decoded[p + 1];
          const tapNext2 = p >= 14
            ? voice.decodedNext[p - 14]
            : decoded[p + 2];
          sample = Math.trunc((
            tapPrev * SNES_GAUSS[weights]
            + decoded[p] * SNES_GAUSS[weights + 1]
            + tapNext * SNES_GAUSS[weights + 2]
            + tapNext2 * SNES_GAUSS[weights + 3]
          ) / 4096);
          let pitch = regs[base + 2] | ((regs[base + 3] & 0x3f) << 8);
          if (index > 0 && (regs[0x2d] & (1 << index)) !== 0) {
            const previous = audio.voices[index - 1].lastOut;
            pitch = Math.max(0, Math.min(0x3fff,
              pitch + Math.trunc((pitch * previous) / 32768)));
          }
          voice.sampleIndexFixed += pitch;
          while (voice.sampleIndexFixed >= 16 * 4096) {
            voice.sampleIndexFixed -= 16 * 4096;
            const header = audio.ram[(voice.brrAddr - 9) & 0xffff];
            if ((header & 1) !== 0) {
              if ((header & 2) !== 0) {
                const directory = (regs[0x5d] << 8) + regs[base + 4] * 4;
                voice.brrAddr = audio.ram[(directory + 2) & 0xffff]
                  | (audio.ram[(directory + 3) & 0xffff] << 8);
              } else {
                voice.ended = true;
                voice.envLevel = 0;
                audio.endx |= 1 << index;
                break;
              }
            }
            this.decodeBrrBlock(voice);
          }
        }
      }
      const output = Math.trunc((sample * voice.envLevel) / 2048);
      voice.lastOut = Math.max(-32768, Math.min(32767, output));
      const left = Math.trunc((output * signedByte(regs[base])) / 128);
      const right = Math.trunc((output * signedByte(regs[base + 1])) / 128);
      mixLeft += left;
      mixRight += right;
      if ((regs[0x4d] & (1 << index)) !== 0) {
        echoLeft += left;
        echoRight += right;
      }
    }
    // echo: fir over the circular buffer in audio ram, feedback,
    // declared 16-bit stereo little-endian layout.
    const edl = regs[0x7d] & 0x0f;
    const echoSize = edl === 0 ? 4 : edl * 2048;
    const echoBase = regs[0x6d] << 8;
    let firLeft = 0;
    let firRight = 0;
    for (let tap = 0; tap < 8; tap += 1) {
      const coefficient = signedByte(regs[0x0f + tap * 0x10]);
      if (coefficient === 0) continue;
      const offset = -tap * 4;
      const at = echoBase
        + (((audio.echoPos + offset) % echoSize) + echoSize) % echoSize;
      let left = audio.ram[at & 0xffff]
        | (audio.ram[(at + 1) & 0xffff] << 8);
      let right = audio.ram[(at + 2) & 0xffff]
        | (audio.ram[(at + 3) & 0xffff] << 8);
      if (left >= 0x8000) left -= 0x10000;
      if (right >= 0x8000) right -= 0x10000;
      firLeft += Math.trunc((left * coefficient) / 128);
      firRight += Math.trunc((right * coefficient) / 128);
    }
    if ((flg & 0x20) === 0) {
      const feedback = signedByte(regs[0x0d]);
      const writeLeft = Math.max(-32768, Math.min(32767,
        echoLeft + Math.trunc((firLeft * feedback) / 128)));
      const writeRight = Math.max(-32768, Math.min(32767,
        echoRight + Math.trunc((firRight * feedback) / 128)));
      const at = echoBase + audio.echoPos;
      audio.ram[at & 0xffff] = writeLeft & 0xff;
      audio.ram[(at + 1) & 0xffff] = (writeLeft >> 8) & 0xff;
      audio.ram[(at + 2) & 0xffff] = writeRight & 0xff;
      audio.ram[(at + 3) & 0xffff] = (writeRight >> 8) & 0xff;
    }
    audio.echoPos = (audio.echoPos + 4) % echoSize;
    mixLeft += Math.trunc((firLeft * signedByte(regs[0x2c])) / 128);
    mixRight += Math.trunc((firRight * signedByte(regs[0x3c])) / 128);
    let outLeft = Math.trunc((mixLeft * signedByte(regs[0x0c])) / 128);
    let outRight = Math.trunc((mixRight * signedByte(regs[0x1c])) / 128);
    if ((flg & 0xc0) !== 0) {
      outLeft = 0;
      outRight = 0;
    }
    const clamp = (value) => Math.max(-32768, Math.min(32767, value));
    return (clamp(outLeft) << 16) | (clamp(outRight) & 0xffff);
  }

  // ---- time -----------------------------------------------------------

  autoJoyValues() {
    const reverse8 = (value) => {
      let out = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        if ((value & (1 << bit)) !== 0) out |= 1 << (7 - bit);
      }
      return out;
    };
    const values = [];
    for (const mask of this.state.inputMasks) {
      values.push(((mask >> 8) & 0x0f) << 4, reverse8(mask & 0xff));
    }
    return values;
  }

  onScanlineStart(line) {
    const state = this.state;
    if (line === this.visibleLines()) {
      state.cpu.nmiFlag = true;
      if ((state.regs.nmitimen & 0x80) !== 0) state.cpu.nmiAsserted = true;
      // oam reset at vblank start, unless forced blank is on
      // (then the internal address keeps walking; leaving forced
      // blank resets it instead).
      if ((state.ppu.inidisp & 0x80) === 0) this.oamAddressReload();
      if ((state.regs.nmitimen & 1) !== 0) {
        state.regs.joyAutoPending = this.autoJoyValues();
        state.regs.autoJoyBusyRemaining = 4224;
      }
    }
    if (line === 0) {
      state.cpu.nmiFlag = false;
    }
    // v-irq / hv-irq at line start (h position handled in advance)
    const regs = state.regs;
    const vEnabled = (regs.nmitimen & 0x20) !== 0;
    const hEnabled = (regs.nmitimen & 0x10) !== 0;
    if (vEnabled && !hEnabled && line === regs.vtime) {
      state.cpu.timerIrq = true;
    }
  }

  onFrameWrap() {
    const state = this.state;
    this.finishFrame();
    if ((state.ppu.setini & 1) !== 0) {
      state.fieldParity ^= 1;
    } else {
      state.fieldParity = 0;
    }
    this.hdmaInitFrame();
    this.onScanlineStart(0);
  }

  // advance master time, applying scheduled events in order and
  // interleaving spc700 steps and dsp samples. hdma cost charged at
  // line boundaries extends the span via extraMaster.
  advanceTime(duration) {
    const state = this.state;
    let remaining = duration;
    while (remaining > 0 || this.extraMaster > 0) {
      if (this.extraMaster > 0) {
        remaining += this.extraMaster;
        this.extraMaster = 0;
      }
      const line = this.scanline();
      const position = this.linePosition();
      let nextEvent = SNES_SCANLINE_MASTER_CYCLES - position;
      // h-irq point within the line
      const regs = state.regs;
      const hEnabled = (regs.nmitimen & 0x10) !== 0;
      const vEnabled = (regs.nmitimen & 0x20) !== 0;
      if (hEnabled && regs.htime <= 339 && (!vEnabled || line === regs.vtime)) {
        const at = regs.htime * 4;
        if (at > position && at - position < nextEvent) nextEvent = at - position;
        if (at === position && position !== 0) {
          // handled when the chunk lands exactly on it below
        }
      }
      if (regs.busyRemaining > 0 && regs.busyRemaining < nextEvent) {
        nextEvent = regs.busyRemaining;
      }
      if (regs.autoJoyBusyRemaining > 0 && regs.autoJoyBusyRemaining < nextEvent) {
        nextEvent = regs.autoJoyBusyRemaining;
      }
      const step = Math.min(remaining, nextEvent);
      // spc700 + dsp interleave over this chunk
      // spc700 steps whole whenever accumulated master time covers
      // a cycle; an instruction straddling the accumulated time
      // carries negative remainder debt against future master time.
      state.spcRemainder += step;
      if (state.spcRemainder >= 21) {
        // bulk run: ipl-idle/halted fast paths advance timers in
        // one step instead of per-instruction polling (battery
        // perf); consumed may overshoot, debt carries as before.
        const consumed = this.runSpcCycles(
          Math.floor(state.spcRemainder / 21),
        );
        state.spcRemainder -= consumed * 21;
      }
      state.dspSampleAcc += step;
      while (state.dspSampleAcc >= 672) {
        state.dspSampleAcc -= 672;
        const packed = this.dspSample();
        if (this.sampleSink !== null) {
          this.sampleSink.push(packed >> 16, (packed << 16) >> 16);
        }
      }
      state.framePhase = (state.framePhase + step) % SNES_FRAME_MASTER_CYCLES;
      remaining -= step;
      this.advancedMaster += step;
      // deadlines
      if (regs.busyRemaining > 0) {
        regs.busyRemaining -= step;
        if (regs.busyRemaining <= 0) {
          regs.busyRemaining = 0;
          regs.divResult = regs.pendingDiv;
          regs.mpyResult = regs.pendingMpy;
          regs.busyKind = 0;
        }
      }
      if (regs.autoJoyBusyRemaining > 0) {
        regs.autoJoyBusyRemaining -= step;
        if (regs.autoJoyBusyRemaining <= 0) {
          regs.autoJoyBusyRemaining = 0;
          regs.joyAuto = [...regs.joyAutoPending];
        }
      }
      // h-irq landing
      if (hEnabled && regs.htime <= 339 && (!vEnabled || this.scanline() === regs.vtime)
        && this.linePosition() === regs.htime * 4 && step > 0) {
        state.cpu.timerIrq = true;
      }
      // scanline transition
      if (this.linePosition() === 0 && step > 0) {
        const endedLine = (this.scanline() + 261) % 262;
        if (endedLine < this.visibleLines()) {
          this.renderScanline(endedLine);
          this.hdmaTransferLine();
        }
        if (this.scanline() === 0) {
          this.onFrameWrap();
        } else {
          this.onScanlineStart(this.scanline());
        }
      }
      if (step === 0) break;
    }
  }

  runQuantum() {
    if (this.cartridge === null || !this.state.loaded) {
      throw snesError('no-media', 'load media before running a quantum');
    }
    const state = this.state;
    state.inputMasks = [...this.pendingInputMasks];
    if (state.joy.strobe) {
      state.joy.latched = [...state.inputMasks];
      state.joy.position = [0, 0];
    }
    this.sampleSink = [];
    this.advancedMaster = 0;
    const quantumIndex = state.quantumIndex;
    while (this.advancedMaster < SNES_FRAME_MASTER_CYCLES) {
      const cost = this.executeCpuUnit();
      this.advanceTime(cost);
    }
    const completed = this.completedFrame ?? {
      width: 256, height: 224, pixels: new Uint8Array(256 * 224 * 3),
    };
    this.completedFrame = null;
    const frame = {
      quantumIndex,
      video: {
        width: completed.width,
        height: completed.height,
        format: SNES_VIDEO_FORMAT,
        pixels: completed.pixels,
      },
      audio: {
        sampleRate: SNES_AUDIO_SAMPLE_RATE,
        channels: 2,
        mapping: SNES_AUDIO_MAPPING_ID,
        sampleFormat: 'int16',
        samples: Int16Array.from(this.sampleSink),
      },
      fault: null,
      persistentDirty: state.persistentDirty,
    };
    this.sampleSink = null;
    state.quantumIndex += 1;
    return frame;
  }
}

function publicCartridge(cartridge) {
  const { strippedBytes, ...rest } = cartridge;
  void strippedBytes;
  return rest;
}

// 65816 opcode table from the reader spec (rows are the high
// nibble). mode codes are documented at executeOpcode.
const SNES_OPCODE_ROWS = [
  'BRK imp|ORA dpx|COP imp|ORA sr|TSB d|ORA d|ASL d|ORA dl|PHP imp|ORA imm|ASL acc|PHD imp|TSB a|ORA a|ASL a|ORA al',
  'BPL rel|ORA dpy|ORA dp|ORA sry|TRB d|ORA dx|ASL dx|ORA dly|CLC imp|ORA ay|INC acc|TCS imp|TRB a|ORA ax|ASL ax|ORA alx',
  'JSR a|AND dpx|JSL al|AND sr|BIT d|AND d|ROL d|AND dl|PLP imp|AND imm|ROL acc|PLD imp|BIT a|AND a|ROL a|AND al',
  'BMI rel|AND dpy|AND dp|AND sry|BIT dx|AND dx|ROL dx|AND dly|SEC imp|AND ay|DEC acc|TSC imp|BIT ax|AND ax|ROL ax|AND alx',
  'RTI imp|EOR dpx|WDM imp|EOR sr|MVP block|EOR d|LSR d|EOR dl|PHA imp|EOR imm|LSR acc|PHK imp|JMP a|EOR a|LSR a|EOR al',
  'BVC rel|EOR dpy|EOR dp|EOR sry|MVN block|EOR dx|LSR dx|EOR dly|CLI imp|EOR ay|PHY imp|TCD imp|JML al|EOR ax|LSR ax|EOR alx',
  'RTS imp|ADC dpx|PER imp|ADC sr|STZ d|ADC d|ROR d|ADC dl|PLA imp|ADC imm|ROR acc|RTL imp|JMP ai|ADC a|ROR a|ADC al',
  'BVS rel|ADC dpy|ADC dp|ADC sry|STZ dx|ADC dx|ROR dx|ADC dly|SEI imp|ADC ay|PLY imp|TDC imp|JMP aix|ADC ax|ROR ax|ADC alx',
  'BRA rel|STA dpx|BRL rell|STA sr|STY d|STA d|STX d|STA dl|DEY imp|BIT imm|TXA imp|PHB imp|STY a|STA a|STX a|STA al',
  'BCC rel|STA dpy|STA dp|STA sry|STY dx|STA dx|STX dy|STA dly|TYA imp|STA ay|TXS imp|TXY imp|STZ a|STA ax|STZ ax|STA alx',
  'LDY imm|LDA dpx|LDX imm|LDA sr|LDY d|LDA d|LDX d|LDA dl|TAY imp|LDA imm|TAX imp|PLB imp|LDY a|LDA a|LDX a|LDA al',
  'BCS rel|LDA dpy|LDA dp|LDA sry|LDY dx|LDA dx|LDX dy|LDA dly|CLV imp|LDA ay|TSX imp|TYX imp|LDY ax|LDA ax|LDX ay|LDA alx',
  'CPY imm|CMP dpx|REP imp|CMP sr|CPY d|CMP d|DEC d|CMP dl|INY imp|CMP imm|DEX imp|WAI imp|CPY a|CMP a|DEC a|CMP al',
  'BNE rel|CMP dpy|CMP dp|CMP sry|PEI d|CMP dx|DEC dx|CMP dly|CLD imp|CMP ay|PHX imp|STP imp|JML ali|CMP ax|DEC ax|CMP alx',
  'CPX imm|SBC dpx|SEP imp|SBC sr|CPX d|SBC d|INC d|SBC dl|INX imp|SBC imm|NOP imp|XBA imp|CPX a|SBC a|INC a|SBC al',
  'BEQ rel|SBC dpy|SBC dp|SBC sry|PEA imp|SBC dx|INC dx|SBC dly|SED imp|SBC ay|PLX imp|XCE imp|JSR aix|SBC ax|INC ax|SBC alx',
];

export const SNES_OPCODES = SNES_OPCODE_ROWS.flatMap((row) => row.split('|').map((cell) => {
  const [mnemonic, mode] = cell.split(' ');
  return { mnemonic, mode };
}));

// spc700 opcode table from the reader spec (rows are the high
// nibble); operands keep the spec's spelling.
const SPC_OPCODE_ROWS = [
  'NOP|TCALL 0|SET1 d.0|BBS d.0,r|OR A,d|OR A,!a|OR A,(x)|OR A,[d+x]|OR A,#|OR dd,ds|OR1 C,m.b|ASL d|ASL !a|PUSH PSW|TSET1 !a|BRK',
  'BPL r|TCALL 1|CLR1 d.0|BBC d.0,r|OR A,d+x|OR A,!a+x|OR A,!a+y|OR A,[d]+y|OR d,#|OR (x),(y)|DECW d|ASL d+x|ASL A|DEC X|CMP X,!a|JMP [!a+x]',
  'CLRP|TCALL 2|SET1 d.1|BBS d.1,r|AND A,d|AND A,!a|AND A,(x)|AND A,[d+x]|AND A,#|AND dd,ds|OR1 C,/m.b|ROL d|ROL !a|PUSH A|CBNE d,r|BRA r',
  'BMI r|TCALL 3|CLR1 d.1|BBC d.1,r|AND A,d+x|AND A,!a+x|AND A,!a+y|AND A,[d]+y|AND d,#|AND (x),(y)|INCW d|ROL d+x|ROL A|INC X|CMP X,d|CALL !a',
  'SETP|TCALL 4|SET1 d.2|BBS d.2,r|EOR A,d|EOR A,!a|EOR A,(x)|EOR A,[d+x]|EOR A,#|EOR dd,ds|AND1 C,m.b|LSR d|LSR !a|PUSH X|TCLR1 !a|PCALL',
  'BVC r|TCALL 5|CLR1 d.2|BBC d.2,r|EOR A,d+x|EOR A,!a+x|EOR A,!a+y|EOR A,[d]+y|EOR d,#|EOR (x),(y)|CMPW YA,d|LSR d+x|LSR A|MOV X,A|CMP Y,!a|JMP !a',
  'CLRC|TCALL 6|SET1 d.3|BBS d.3,r|CMP A,d|CMP A,!a|CMP A,(x)|CMP A,[d+x]|CMP A,#|CMP dd,ds|AND1 C,/m.b|ROR d|ROR !a|PUSH Y|DBNZ d,r|RET',
  'BVS r|TCALL 7|CLR1 d.3|BBC d.3,r|CMP A,d+x|CMP A,!a+x|CMP A,!a+y|CMP A,[d]+y|CMP d,#|CMP (x),(y)|ADDW YA,d|ROR d+x|ROR A|MOV A,X|CMP Y,d|RETI',
  'SETC|TCALL 8|SET1 d.4|BBS d.4,r|ADC A,d|ADC A,!a|ADC A,(x)|ADC A,[d+x]|ADC A,#|ADC dd,ds|EOR1 C,m.b|DEC d|DEC !a|MOV Y,#|POP PSW|MOV d,#',
  'BCC r|TCALL 9|CLR1 d.4|BBC d.4,r|ADC A,d+x|ADC A,!a+x|ADC A,!a+y|ADC A,[d]+y|ADC d,#|ADC (x),(y)|SUBW YA,d|DEC d+x|DEC A|MOV X,SP|DIV YA,X|XCN A',
  'EI|TCALL 10|SET1 d.5|BBS d.5,r|SBC A,d|SBC A,!a|SBC A,(x)|SBC A,[d+x]|SBC A,#|SBC dd,ds|MOV1 C,m.b|INC d|INC !a|CMP Y,#|POP A|MOV (x)+,A',
  'BCS r|TCALL 11|CLR1 d.5|BBC d.5,r|SBC A,d+x|SBC A,!a+x|SBC A,!a+y|SBC A,[d]+y|SBC d,#|SBC (x),(y)|MOVW YA,d|INC d+x|INC A|MOV SP,X|DAS A|MOV A,(x)+',
  'DI|TCALL 12|SET1 d.6|BBS d.6,r|MOV d,A|MOV !a,A|MOV (x),A|MOV [d+x],A|CMP X,#|MOV !a,X|MOV1 m.b,C|MOV d,Y|MOV !a,Y|MOV X,#|POP X|MUL YA',
  'BNE r|TCALL 13|CLR1 d.6|BBC d.6,r|MOV d+x,A|MOV !a+x,A|MOV !a+y,A|MOV [d]+y,A|MOV d,X|MOV d+y,X|MOVW d,YA|MOV d+x,Y|DEC Y|MOV A,Y|CBNE d+x,r|DAA A',
  'CLRV|TCALL 14|SET1 d.7|BBS d.7,r|MOV A,d|MOV A,!a|MOV A,(x)|MOV A,[d+x]|MOV A,#|MOV X,!a|NOT1 m.b|MOV Y,d|MOV Y,!a|NOTC|POP Y|SLEEP',
  'BEQ r|TCALL 15|CLR1 d.7|BBC d.7,r|MOV A,d+x|MOV A,!a+x|MOV A,!a+y|MOV A,[d]+y|MOV X,d|MOV X,d+y|MOV dd,ds|MOV Y,d+x|INC Y|MOV Y,A|DBNZ Y,r|STOP',
];

export const SPC_OPCODES = SPC_OPCODE_ROWS.flatMap((row) => row.split('|').map((cell) => {
  const space = cell.indexOf(' ');
  if (space === -1) return { mnemonic: cell, operands: [] };
  return {
    mnemonic: cell.slice(0, space),
    operands: cell.slice(space + 1).split(','),
  };
}));
