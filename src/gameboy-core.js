// game boy (dmg) core, slice 1 plus the slice 2 link cable
// capability. built from the reader-side behavioral spec (version 1,
// commit 9aa2bbe), the reader-side link amendment
// (docs/gameboy-link-spec.md version 1, commit 3272946), and the
// corebump platform spec only, under the formal two-team clean-room
// process. implements exactly the mandatory core subset, plus
// declared optional capabilities (inspection state/memory, mutator
// poke, link-cable endpoint with cooperative sub-quantum advance)
// that first-party tooling uses through the same public api as
// everyone else. no reference emulator code was read or fetched.
// the coupling session itself lives in src/link.js; this core only
// exposes the endpoint behavior the link spec declares.
//
// declared implementer choices (the spec's open choices, each also
// declared in the manifest):
// - audio: 48000hz stereo, interval-averaged (box-filtered) sampling,
//   centered-unipolar-v1 mapping, no dc or
//   high-pass modeling.
// - snapshot encoding, pixel packing, fault code, hashes, and the
//   sample accumulator representation: see gameboy-state-schema.js.
// - snapshots: quantum-boundary only.
// - error surface: thrown Error objects with a stable `code` string
//   (load-rejected, restore-rejected, undeclared-input, and friends).
//   rejected loads and restores never mutate the machine and name
//   their reason.
// - cartridge title display: the shell may surface the header title;
//   non-printable bytes render as question marks, bytes after the
//   first zero are ignored.
// - subsystem advance granularity: per m-cycle, with timer, serial,
//   sequencer, and picture events resolved inside the m-cycle where
//   the spec makes them observable at instruction boundaries.
// - quantum boundary: an instruction (or interrupt dispatch) that
//   would straddle the 70224 t-cycle boundary is deferred whole to
//   the next quantum and idle m-cycles fill the boundary, so every
//   quantum is exactly one frame and every snapshot sits at
//   scanline 0 dot 0. declared in the accuracy declaration.
// - spec defects resolved as declared choices, logged for a reader
//   revision: the frame sequencer is stated at 512 per second driven
//   from divider bit 4; bit 4 of the div byte is counter bit 12,
//   whose falling edge is 512 per second, and that is what this core
//   taps. the nr10 read mask in the spec table (0x80) contradicts
//   its own boot read-back value (0x80) under the stated read rule;
//   this core uses the readable-bits mask 0x7f, which reproduces the
//   boot table. stop has no stated duration; this core uses one
//   m-cycle. halt-bug state may be pending at a quantum boundary
//   when halt ends exactly on it, so the schema carries it as a real
//   field rather than canonically false.

import {
  gameboyAccuracyDeclaration,
  gameboyColorAccuracyDeclaration,
} from './accuracy.js';
import { sha256Hex } from './hash.js';
import {
  GAMEBOY_FIELDS,
  GAMEBOY_INPUT_MANIFEST,
  gameboyValuesToMask,
} from './input.js';
import {
  GAMEBOY_AUDIO_MAPPING_ID,
  GAMEBOY_AUDIO_SAMPLE_RATE,
  GAMEBOY_BEHAVIORAL_SPEC_VERSION,
  GAMEBOY_LINK_SPEC_VERSION,
  GAMEBOY_QUANTUM_T_CYCLES,
  GAMEBOY_STATE_SCHEMA_VERSION,
  GAMEBOY_MBC3_CANONICAL,
  GAMEBOY_SYSTEM_CLOCK_HZ,
  computeGameboyStateHash,
  decodeGameboyState,
  encodeGameboyState,
  gameboyChannelDacOn,
  gameboyModeForState,
} from './gameboy-state-schema.js';
import {
  GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION,
  GAMEBOY_COLOR_STATE_SCHEMA_VERSION,
  computeGameboyColorStateHash,
  decodeGameboyColorState,
  encodeGameboyColorState,
} from './gameboy-color-state-schema.js';

// slice 8: game boy color is a sibling descriptor over this same
// family core (design decision recorded in docs/gameboy-color.md),
// built from docs/gameboy-color-behavioral-spec.md v1 (commit
// afeca4e) plus the platform code. the constructor takes
// { system: 'dmg' | 'cgb' }; dmg is the default and its observable
// behavior, state schema v2, and hashes are unchanged. the color
// system adds machine modes (cgb / dmg-compat by header flag),
// palettes and attributes, vram/wram banks, double speed, vram dma,
// mbc5, uncoupled infrared, and state schema v3.

export const GAMEBOY_CORE_ID = 'corebump.gameboy';
export const GAMEBOY_CORE_VERSION = '0.2.0';
export const GAMEBOY_COLOR_CORE_ID = 'corebump.gameboy-color';
export const GAMEBOY_COLOR_CORE_VERSION = '0.1.0';
export const GAMEBOY_COLOR_VIDEO = {
  width: 160,
  height: 144,
  format: 'bgr555-15bit-per-pixel',
  colorSpace: 'raw bgr555 (bits 4-0 red, 9-5 green, 14-10 blue); shell expansion to rgb888 is presentation only, no color correction applied',
};
export const GAMEBOY_COLOR_LINK_CAPABILITY = {
  id: 'link-cable',
  version: 1,
  specVersion: GAMEBOY_LINK_SPEC_VERSION,
  system: 'Game Boy Color',
  endpoints: 2,
  clockModes: 'internal normal clock (512 dots per pulse at normal speed, 256 in double speed) and fast clock (16 dots per pulse at normal speed, 8 in double speed, sc bit 1 in cgb mode), and external; bits most-significant first, simultaneous exchange; compat mode offers only the normal period',
  couplingGranularity: 'pulse-event exchange in a common logical timeline; endpoints interleaved at pulse granularity; the generating endpoint period governs, mismatched cpu speeds included',
  snapshotParticipation: 'pair snapshots are session envelopes carrying both lone snapshots plus link state; lone restore continues under unconnected rules',
  unconnectedBehavior: 'internal-clock transfers complete shifting in 1 bits at the selected period; external clock with no partner stalls',
  absences: 'no infrared coupling (uncoupled register surface only), no multi-drop adapter, no accessory devices (printer/camera)',
  declaredModels: 'both-internal contention (first armer clocks, endpoint a wins a tie), start-relative clock phase in dots, not-ready partner shifts in 1 bits, mid-transfer speed or clock-select change applies at the next bit boundary with phase counted in dots and not rescaled',
};
// declared link capability (docs/gameboy-link-spec.md). the version
// bumps whenever any observable link behavior changes, including the
// declared both-internal and start-relative clock-phase models.
export const GAMEBOY_LINK_CAPABILITY = {
  id: 'link-cable',
  version: 1,
  specVersion: GAMEBOY_LINK_SPEC_VERSION,
  system: 'Game Boy (DMG)',
  endpoints: 2,
  clockModes: 'internal 8192 pulses per second (512 t-cycles per pulse, 8 pulses per transfer) and external; no fast clock; bits most-significant first, simultaneous exchange',
  couplingGranularity: 'pulse-event exchange in a common logical timeline; endpoints interleaved at pulse granularity, never quantum-boundary byte swap; unknown partner bits stall, never substitute',
  snapshotParticipation: 'pair snapshots are session envelopes carrying both lone snapshots plus link state (connected, a/b assignment, clock source); lone restore continues under unconnected rules',
  unconnectedBehavior: 'identical to slice 1 when no session is established; single-player needs no transport',
  absences: 'no color fast clock, no infrared, no multi-drop adapter, no accessory devices (printer/camera); split simulation is a session absence declared in docs/link-cable.md',
  declaredModels: 'both-internal contention (first armer clocks, endpoint a wins a tie), start-relative clock phase (pulses 512 t-cycles after the arming instruction ends, not divider-aligned), not-ready partner shifts in 1 bits and is untouched, mid-transfer sb writes replace the shift register, stop interaction inherited from the slice 1 declared stop model',
};
export const GAMEBOY_QUANTUM_HZ = GAMEBOY_SYSTEM_CLOCK_HZ / GAMEBOY_QUANTUM_T_CYCLES;
export const GAMEBOY_VIDEO = {
  width: 160,
  height: 144,
  format: 'shade-index-2bit-per-pixel',
  shades: 4,
  paletteRgb: [
    [232, 240, 232],
    [160, 176, 160],
    [88, 104, 88],
    [16, 20, 24],
  ],
};
export const GAMEBOY_AUDIO = {
  sampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
  channels: 2,
  mapping: GAMEBOY_AUDIO_MAPPING_ID,
  sampling: 'interval-averaged (box-filtered) channel amplitudes over each 48khz sample interval, interleaved stereo',
};

// both cores serve the same controller set: rom-only, mbc1, mbc2
// (internal nibble ram, spec amendment 2), mbc3 (+rtc), and mbc5
// in full. every other controller is declared absent by name on
// both cores (mbc6, mbc7, huc1, huc3, mmm01, pocket camera,
// rom-plus-ram, tama5).
const GAMEBOY_CARTRIDGE_TYPES = {
  0x00: { name: 'rom-only', kind: 'rom-only', ram: false, battery: false, rumble: false, timer: false },
  0x01: { name: 'MBC1', kind: 'MBC1', ram: false, battery: false, rumble: false, timer: false },
  0x02: { name: 'MBC1+RAM', kind: 'MBC1', ram: true, battery: false, rumble: false, timer: false },
  0x03: { name: 'MBC1+RAM+BATTERY', kind: 'MBC1', ram: true, battery: true, rumble: false, timer: false },
  0x05: { name: 'MBC2', kind: 'MBC2', ram: true, battery: false, rumble: false, timer: false },
  0x06: { name: 'MBC2+BATTERY', kind: 'MBC2', ram: true, battery: true, rumble: false, timer: false },
  0x0f: { name: 'MBC3+TIMER+BATTERY', kind: 'MBC3', ram: false, battery: true, rumble: false, timer: true },
  0x10: { name: 'MBC3+TIMER+RAM+BATTERY', kind: 'MBC3', ram: true, battery: true, rumble: false, timer: true },
  0x11: { name: 'MBC3', kind: 'MBC3', ram: false, battery: false, rumble: false, timer: false },
  0x12: { name: 'MBC3+RAM', kind: 'MBC3', ram: true, battery: false, rumble: false, timer: false },
  0x13: { name: 'MBC3+RAM+BATTERY', kind: 'MBC3', ram: true, battery: true, rumble: false, timer: false },
  0x19: { name: 'MBC5', kind: 'MBC5', ram: false, battery: false, rumble: false, timer: false },
  0x1a: { name: 'MBC5+RAM', kind: 'MBC5', ram: true, battery: false, rumble: false, timer: false },
  0x1b: { name: 'MBC5+RAM+BATTERY', kind: 'MBC5', ram: true, battery: true, rumble: false, timer: false },
  0x1c: { name: 'MBC5+RUMBLE', kind: 'MBC5', ram: false, battery: false, rumble: true, timer: false },
  0x1d: { name: 'MBC5+RUMBLE+RAM', kind: 'MBC5', ram: true, battery: false, rumble: true, timer: false },
  0x1e: { name: 'MBC5+RUMBLE+RAM+BATTERY', kind: 'MBC5', ram: true, battery: true, rumble: true, timer: false },
};

// named rejections for controllers outside this slice. naming the
// controller is required behavior; the core never runs one of these
// as if it were MBC1 or rom-only.
const GAMEBOY_UNSUPPORTED_CONTROLLERS = {
  0x08: 'ROM+RAM', 0x09: 'ROM+RAM+BATTERY',
  0x0b: 'MMM01', 0x0c: 'MMM01+RAM', 0x0d: 'MMM01+RAM+BATTERY',
  0x20: 'MBC6', 0x22: 'MBC7+SENSOR+RUMBLE+RAM+BATTERY',
  0xfc: 'POCKET CAMERA', 0xfd: 'BANDAI TAMA5',
  0xfe: 'HuC3', 0xff: 'HuC1+RAM+BATTERY',
};

// mbc3 timer persistent clock bytes, appended after cartridge ram
// bytes in the shell handshake (clock bytes alone for 0x0f), in
// select order: seconds, minutes, hours, day low, day high.
// supplied bytes are masked to stored widths, never rejected for
// range; latched copy starts equal to live and phase at zero, so
// at most one second is lost across save/reload (snapshots exact).
export const GAMEBOY_MBC3_RTC_TRAILER_BYTES = 5;

function encodeMbc3RtcTrailer(mbc3) {
  const rtc = mbc3.rtc;
  return new Uint8Array([
    rtc.seconds, rtc.minutes, rtc.hours, rtc.dayLow, rtc.dayHigh,
  ]);
}

function decodeMbc3RtcTrailer(trailer) {
  const live = {
    seconds: trailer[0] & 0x3f,
    minutes: trailer[1] & 0x3f,
    hours: trailer[2] & 0x1f,
    dayLow: trailer[3],
    dayHigh: trailer[4] & 0xc1,
  };
  return {
    rtc: { ...live, latched: { ...live }, subSecondDots: 0 },
    latchArmed: false,
  };
}

const GAMEBOY_RAM_SIZES = { 0: 0, 1: 2048, 2: 8192, 3: 32768 };
// mbc5 ram sizes reach 128 kilobytes on both cores; other
// controllers keep the base table (codes 4/5 reject by name).
const GAMEBOY_MBC5_RAM_SIZES = { 0: 0, 1: 2048, 2: 8192, 3: 32768, 5: 65536, 4: 131072 };
// grayscale ramp: white, light gray (21,21,21), dark gray (10,10,10),
// black, as bgr555 values; boot palettes in both color modes.
const GAMEBOY_COLOR_GRAYSCALE_RAMP = [0x7fff, 0x56b5, 0x294a, 0x0000];
const GAMEBOY_INVALID_OPCODES = new Set([
  0xd3, 0xdb, 0xdd, 0xe3, 0xe4, 0xeb, 0xec, 0xed, 0xf4, 0xfc, 0xfd,
]);
const GAMEBOY_DUTY_PATTERNS = [
  [0, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 0],
];
const GAMEBOY_NOISE_DIVISORS = [8, 16, 32, 48, 64, 80, 96, 112];
const GAMEBOY_TIMER_BITS = [9, 3, 5, 7];
const GAMEBOY_REGISTER_NAMES = ['b', 'c', 'd', 'e', 'h', 'l', null, 'a'];
const GAMEBOY_ALU_IMMEDIATE = {
  0xc6: 0, 0xce: 1, 0xd6: 2, 0xde: 3, 0xe6: 4, 0xee: 5, 0xf6: 6, 0xfe: 7,
};
const GAMEBOY_FIXED_DURATIONS = {
  0x00: 1, 0x02: 2, 0x07: 1, 0x08: 5, 0x0a: 2, 0x0f: 1, 0x10: 1,
  0x12: 2, 0x17: 1, 0x18: 3, 0x1a: 2, 0x1f: 1, 0x22: 2, 0x27: 1,
  0x2a: 2, 0x2f: 1, 0x32: 2, 0x37: 1, 0x3a: 2, 0x3f: 1,
  0xc3: 4, 0xc6: 2, 0xc9: 4, 0xcd: 6, 0xce: 2, 0xd6: 2, 0xd9: 4,
  0xde: 2, 0xe0: 3, 0xe2: 2, 0xe6: 2, 0xe8: 4, 0xe9: 1, 0xea: 4,
  0xee: 2, 0xf0: 3, 0xf2: 2, 0xf3: 1, 0xf6: 2, 0xf8: 3, 0xf9: 2,
  0xfa: 4, 0xfb: 1, 0xfe: 2,
};
// readable-bits masks for audio registers; bits outside the mask
// read as 1. nr10 uses 0x7f per the declared spec-defect resolution
// in the file header.
const GAMEBOY_AUDIO_READ_MASKS = {
  nr10: 0x7f, nr11: 0xc0, nr12: 0xff, nr13: 0x00, nr14: 0x40,
  nr21: 0xc0, nr22: 0xff, nr23: 0x00, nr24: 0x40,
  nr30: 0x80, nr31: 0x00, nr32: 0x60, nr33: 0x00, nr34: 0x40,
  nr41: 0x00, nr42: 0xff, nr43: 0xff, nr44: 0x40,
  nr50: 0xff, nr51: 0xff,
};

export function gameboyDeclaration() {
  return {
    identity: { id: GAMEBOY_CORE_ID, name: 'corebump game boy core', version: GAMEBOY_CORE_VERSION },
    kind: 'core',
    system: 'Game Boy (DMG)',
    behavioralSpecVersion: GAMEBOY_BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'gameboy-cartridge-image',
        extensions: ['.gb', '.gbc'],
        minSize: 32768,
        maxSize: 8388608,
        supportedCartridgeTypes: ['0x00 rom-only', '0x01 MBC1', '0x02 MBC1+RAM', '0x03 MBC1+RAM+BATTERY', '0x05 MBC2', '0x06 MBC2+BATTERY', '0x0f MBC3+TIMER+BATTERY', '0x10 MBC3+TIMER+RAM+BATTERY', '0x11 MBC3', '0x12 MBC3+RAM', '0x13 MBC3+RAM+BATTERY', '0x19 MBC5', '0x1a MBC5+RAM', '0x1b MBC5+RAM+BATTERY', '0x1c MBC5+RUMBLE', '0x1d MBC5+RUMBLE+RAM', '0x1e MBC5+RUMBLE+RAM+BATTERY'],
        absentCartridgeTypes: 'MBC6, MBC7, HuC1, HuC3, MMM01, pocket camera, rom-plus-ram (0x08/0x09), bandai tama5, and every other controller are absent and rejected at load with a named reason',
        mbc2: 'real (spec amendment 2): address-bit-8 register decode across 0x0000-0x3fff, four-bit rom bank (zero selects bank 1, stored unmasked, masked modulo image banks), 512 four-bit internal ram cells mirrored across 0xa000-0xbfff, low-nibble writes and 0xf0-or-ed reads, 512-byte one-nibble-per-byte persistent handshake on both types (battery declared per type); rom codes 0-3 and ram code 0 only',
        mbc5: 'real on the dmg core: 9-bit rom banking to 8 megabytes (rom codes to 8, bank 0 selectable in the switchable area), ram to 128 kilobytes, rumble recorded output on rumble types',
        colorAndSuperGameBoy: 'absent; a color-only header (0x0143 = 0xc0) is rejected at load, a color-compatible cartridge runs in DMG mode',
        linkCable: 'declared capability link-cable version 1 (docs/gameboy-link-spec.md, docs/link-cable.md); uncoupled, the serial registers behave exactly as the slice 1 unconnected port',
        logoVerification: 'the logo area is not checked and no logo or boot rom bytes are embedded; execution starts at the declared post-boot state',
      },
    ],
    inputPorts: [
      {
        id: 'joypad',
        extension: GAMEBOY_INPUT_MANIFEST.extension,
        fields: [...GAMEBOY_FIELDS],
        manifestHash: GAMEBOY_INPUT_MANIFEST.hash,
        sampling: 'one 8-bit joypad frame per quantum, held constant for the quantum',
        basePadMapping: 'dpad to dpad, face.1 to button.a, face.2 to button.b, start to start, select to select; the other six face buttons are unserved. translation happens in the shell before a frame exists',
        oppositeDirections: 'reported as supplied; the core does not sanitize opposite d-pad directions',
      },
    ],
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
        { id: 'link-cable', apiVersion: 1, mandatory: false },
        { id: 'core.cooperative-advance', apiVersion: 1, mandatory: false },
        { id: 'mbc2', apiVersion: 1, mandatory: false },
        { id: 'mbc3', apiVersion: 1, mandatory: false },
        { id: 'mbc3-rtc', apiVersion: 1, mandatory: false },
        { id: 'mbc5', apiVersion: 1, mandatory: false },
        { id: 'rumble', apiVersion: 1, mandatory: false },
      ],
      required: [],
    },
    accuracy: gameboyAccuracyDeclaration(),
    linkCable: { ...GAMEBOY_LINK_CAPABILITY },
    quantum: {
      definition: 'one video frame: 154 scanlines of 456 t-cycles',
      hz: GAMEBOY_QUANTUM_HZ,
      tCycles: GAMEBOY_QUANTUM_T_CYCLES,
      mCycles: GAMEBOY_QUANTUM_T_CYCLES / 4,
      boundary: 'scanline 0 dot 0, lcd in mode 2 or the equivalent phase point while the lcd is off',
      inputSampling: 'one input frame per quantum; joypad interrupt edges occur only at quantum boundaries or on joypad select writes',
      straddleRule: 'an instruction or interrupt dispatch that would straddle the boundary is deferred whole to the next quantum; idle m-cycles fill the boundary so every quantum is exactly 70224 t-cycles',
    },
    video: { ...GAMEBOY_VIDEO },
    audio: { ...GAMEBOY_AUDIO },
    persistentStorage: {
      present: true,
      handshake: 'for cartridges with ram the core exposes the full cartridge ram bytes (including 65536 and 131072 byte mbc5 ram, and the 512-byte one-nibble-per-byte mbc2 internal ram on both mbc2 types) plus a dirty signal; timer cartridges (mbc3 0x0f/0x10) append a declared 5 clock bytes in select order (seconds, minutes, hours, day low, day high) after the ram bytes, and a timer cartridge without ram exposes the trailer alone. the shell owns storage and supplies initial bytes of exactly the declared size at load. rom-only and ram-less non-timer non-mbc2 cartridges declare no persistent bytes',
      battery: 'declared per cartridge in the load result and snapshot header; the byte handshake is identical with or without battery and the shell decides whether bytes survive',
      snapshotRule: 'snapshots carry cartridge ram contents; restoring does not by itself mark persistent bytes dirty, the first subsequent cpu write does',
    },
    declarations: {
      bootState: 'declared post-boot state at pc 0x0100, no boot rom executed; registers and io read-back values as in the behavioral spec boot table',
      bootDeviations: 'video ram, work ram, oam, high ram, and wave ram zeroed (no boot residue); divider fixed at 0xab00; audio silent with nr52 reading 0xf0 instead of the boot chime; all-zero initial cartridge ram when the shell supplies none',
      faultModel: 'invalid_opcode only; frozen machine, no partial effects, pc stays on the faulting instruction; quanta still advance the index, emit the frozen frame, and emit silent audio at the declared sample count',
      snapshotPhase: 'quantum-boundary only; mid-quantum snapshots are rejected',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: GAMEBOY_STATE_SCHEMA_VERSION,
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores name their reason and do not mutate the machine',
      audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
      audioMapping: 'centered-unipolar-v1: per side, when any routed dac is on, sample = ((sum of routed amplitudes / 60) * ((side volume + 1) / 8)) * 2 - 1; exactly 0 when no routed dac is on that side or power is off. vin bits ignored',
      audioSampling: 'interval-averaged (box-filtered) over each sample interval, integrated exactly at channel timer events; integer filter accumulators are snapshot state; no dc/high-pass modeling',
      subsystemAdvanceGranularity: 'per m-cycle with in-cycle event resolution where observable at instruction boundaries',
      cartridgeTitleDisplay: 'shell may surface the header title; non-printable bytes render as question marks and bytes after the first zero are ignored',
      ram2kMirroring: '2 kilobyte cartridge ram is mirrored across the window in 2 kilobyte repeats (declared choice)',
      unusableArea: '0xfea0-0xfeff reads 0xff and ignores writes (declared simplification)',
      stopModel: 'divider resets, cpu suspends, subsystem time continues (declared inaccuracy vs hardware clock freeze); wake at the first quantum boundary with a pressed button in a selected joypad group; stop duration one m-cycle (spec leaves it unstated)',
      addSpFlagExample: 'flags follow the instruction-table low-byte unsigned addition rule; the spec faults-section example (adding -1 to an sp ending in 0x00 setting both flags) contradicts that rule and is logged as a defect for reader revision',
      frameSequencerDividerBit: 'counter bit 12 (bit 4 of the div byte), falling edge at 512 per second as the spec rate states; the spec wording divider bit 4 is logged as a defect for reader revision',
      nr10ReadMask: 'readable-bits mask 0x7f; the spec table value 0x80 contradicts its boot read-back table and is logged as a spec defect for reader revision',
      mutatorPoke: 'poke-memory writes through the ordinary cpu write path at a quantum boundary (blocks and register side effects apply); poke-register indices 0..7 are a f b c d e h l, f masked to its high nibble',
      linkCable: 'capability link-cable version 1 per docs/gameboy-link-spec.md v1; coupling is a session property (src/link.js), adds no input-frame fields, and a coupled core refuses runQuantum so no endpoint can run past an unresolved pulse',
      cooperativeAdvance: 'beginQuantum plus advanceQuantum(maxMCycles) advance a quantum in bounded m-cycle slices, pausing with pulseDue at the exact m-cycle a link clock pulse falls due; runQuantum is begin plus unbounded advance and is unchanged for uncoupled play',
      serialClockPhase: 'start-relative declared model: pulses land 512, 1024, ..., 4096 t-cycles after the end of the arming (or clock-switching/takeover) instruction, not aligned to the divider; writing div does not shift an in-flight schedule',
      mbc3Rtc: 'deterministic quantum-derived clock: rtc seconds tick from emulated dot time (4194304 dots per second), never wall clock; snapshot carries live + latched registers and sub-second phase; persistent bytes carry live registers only; halt bit freezes ticking; day counter 9-bit with carry flag',
      mbc2: 'spec amendment 2 declared choices: enable compares the low nibble only, bank stores the low four bits only, bit-8 decode spans the whole 0x0000-0x3fff range, cells mirror across the full window, nonzero header ram code rejects, power-on cells zero when none supplied; supplied persistent bytes are masked to their low nibble',
      mbc5: '9-bit rom banking, ram banks to 128 kilobytes, rumble recorded boolean output in state and snapshots; host mapping is a shell choice and never feeds back into execution',
      optionalControllers: 'MBC2 present, MBC3 present, MBC5 present, MBC6 absent, MBC7 absent, HuC1 absent, HuC3 absent, MMM01 absent, pocket camera absent, rom-plus-ram absent, bandai tama5 absent; each absent controller rejected at load naming it',
    },
    determinism: {
      guaranteed: true,
      statement: 'same cartridge image, same initial persistent bytes, same declared configuration, and same sequence of input frames produce identical state at every quantum boundary, every emitted frame, and every emitted sample block, across runs and across snapshot/restore. no wall clock, no host randomness, no rendering or audio device state is an input.',
    },
  };
}

export function gameboyColorDeclaration() {
  return {
    identity: { id: GAMEBOY_COLOR_CORE_ID, name: 'corebump game boy color core', version: GAMEBOY_COLOR_CORE_VERSION },
    kind: 'core',
    system: 'Game Boy Color',
    behavioralSpecVersion: GAMEBOY_BEHAVIORAL_SPEC_VERSION,
    colorBehavioralSpecVersion: GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'gameboy-color-cartridge-image',
        extensions: ['.gbc', '.gb'],
        routingNote: 'the shell routes by header first (0x0143 = 0x80 gb-compatible or 0xc0 color-only, or an mbc5 type 0x19-0x1e, routes here regardless of extension and overrides a stale library core pin), then by extension (.gbc here, .gb to the dmg core), with sibling fallback when the preferred core refuses the image; this core itself accepts dmg images and runs them in dmg-compat mode',
        minSize: 32768,
        maxSize: 8388608,
        machineModes: 'header 0x0143 exact 0x80 or 0xc0 selects cgb mode, any other value selects dmg-compat mode, decided once at load; on the dmg core 0xc0 is refused by name (color-only) and 0x80 runs as dmg',
        supportedCartridgeTypes: [
          '0x00 rom-only', '0x01 MBC1', '0x02 MBC1+RAM', '0x03 MBC1+RAM+BATTERY',
          '0x05 MBC2', '0x06 MBC2+BATTERY',
          '0x0f MBC3+TIMER+BATTERY', '0x10 MBC3+TIMER+RAM+BATTERY',
          '0x11 MBC3', '0x12 MBC3+RAM', '0x13 MBC3+RAM+BATTERY',
          '0x19 MBC5', '0x1a MBC5+RAM', '0x1b MBC5+RAM+BATTERY',
          '0x1c MBC5+RUMBLE', '0x1d MBC5+RUMBLE+RAM', '0x1e MBC5+RUMBLE+RAM+BATTERY',
        ],
        absentCartridgeTypes: 'MBC6, MBC7, HuC1, HuC3, MMM01, pocket camera, rom-plus-ram (0x08/0x09), bandai tama5, and every unassigned type are absent and rejected at load naming the controller',
        capabilities: 'color palettes (8 bg + 8 obj, palette ram via bcps/bcpd/ocps/ocpd), tile attributes from vram bank 1, double-speed mode (key1 + stop), vram bank 1 (vbk), wram banks 0-7 (svbk), gdma/hdma vram dma, mbc2 with internal nibble ram in both machine modes, mbc3 with rtc on timer types, mbc5 with 9-bit rom banking and up to 128-kilobyte ram, rumble recorded output on rumble types, link cable carried over with fast serial clock, infrared uncoupled (rp register surface, dark sensor, no peer)',
        superGameBoy: 'absent; the sgb flag is not interpreted and an sgb-enhanced cartridge runs as its cgb flag dictates',
        logoVerification: 'the logo area is not checked and no logo or boot rom bytes are embedded; execution starts at the declared per-mode post-boot state',
      },
    ],
    inputPorts: [
      {
        id: 'joypad',
        extension: GAMEBOY_INPUT_MANIFEST.extension,
        fields: [...GAMEBOY_FIELDS],
        manifestHash: GAMEBOY_INPUT_MANIFEST.hash,
        sampling: 'one 8-bit joypad frame per quantum, held constant for the quantum; undeclared fields refused',
        basePadMapping: 'dpad to dpad, face.1 to button.a, face.2 to button.b, start to start, select to select; the other six face buttons are unserved',
        oppositeDirections: 'reported as supplied; the core does not sanitize opposite d-pad directions',
      },
    ],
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
        { id: 'link-cable', apiVersion: 1, mandatory: false },
        { id: 'core.cooperative-advance', apiVersion: 1, mandatory: false },
        { id: 'color-palettes-attributes', apiVersion: 1, mandatory: false },
        { id: 'double-speed', apiVersion: 1, mandatory: false },
        { id: 'vram-bank-1', apiVersion: 1, mandatory: false },
        { id: 'wram-banks', apiVersion: 1, mandatory: false },
        { id: 'vram-dma', apiVersion: 1, mandatory: false },
        { id: 'mbc2', apiVersion: 1, mandatory: false },
        { id: 'mbc3', apiVersion: 1, mandatory: false },
        { id: 'mbc3-rtc', apiVersion: 1, mandatory: false },
        { id: 'mbc5', apiVersion: 1, mandatory: false },
        { id: 'rumble', apiVersion: 1, mandatory: false },
        { id: 'infrared-uncoupled', apiVersion: 1, mandatory: false },
        { id: 'dmg-compat-mode', apiVersion: 1, mandatory: false },
      ],
      required: [],
    },
    accuracy: gameboyColorAccuracyDeclaration(),
    linkCable: { ...GAMEBOY_COLOR_LINK_CAPABILITY },
    quantum: {
      definition: 'one video frame: 154 scanlines of 456 dots, 70224 dots at either cpu speed',
      hz: GAMEBOY_QUANTUM_HZ,
      dots: GAMEBOY_QUANTUM_T_CYCLES,
      boundary: 'scanline 0 dot 0 in both modes and both speeds; quantum alignment never changes',
      inputSampling: 'one input frame per quantum; joypad interrupt edges occur only at quantum boundaries or on joypad select writes',
      straddleRule: 'an instruction or interrupt dispatch that would straddle the 70224-dot boundary is deferred whole to the next quantum; idle m-cycles of the current speed fill the boundary',
    },
    video: { ...GAMEBOY_COLOR_VIDEO },
    audio: { ...GAMEBOY_AUDIO },
    persistentStorage: {
      present: true,
      handshake: 'for cartridges with ram the core exposes the full cartridge ram bytes (including 65536 and 131072 byte mbc5 ram, and the 512-byte one-nibble-per-byte mbc2 internal ram on both mbc2 types) plus a dirty signal; timer cartridges (mbc3 0x0f/0x10) append a declared 5 clock bytes in select order after the ram bytes, trailer alone when the cartridge has no ram. the shell owns storage and supplies initial bytes of exactly the declared size at load',
      battery: 'declared per cartridge in the load result and snapshot header; the byte handshake is identical with or without battery and the shell decides whether bytes survive',
      snapshotRule: 'snapshots carry cartridge ram contents, all banks; restoring does not by itself mark persistent bytes dirty',
    },
    declarations: {
      familyDesign: 'sibling core descriptor over the shared game boy family core with a system mode, not a fork; dmg behavior, schema v2, and hashes unchanged (docs/gameboy-color.md)',
      bootState: 'declared per-mode post-boot state at pc 0x0100, no boot rom executed; a=0x11 in cgb mode, a=0x01 in compat mode; divider fixed 0x1e00; grayscale palette defaults',
      bootDeviations: 'no boot residue or chime; compat palettes grayscale for every game (no checksum table, no boot button combinations); cgb palettes grayscale ramp; stat/sc read-backs fixed by declaration',
      faultModel: 'invalid_opcode only; frozen machine, no partial effects; speed-switch and dma halts are not faults',
      snapshotPhase: 'quantum-boundary only; mid-quantum snapshots are rejected',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: GAMEBOY_COLOR_STATE_SCHEMA_VERSION,
      stateSchema: 'corebump.gameboy.state version 3 (family schema extension); version 2 snapshots are refused by name here and version 3 snapshots are refused by the dmg core; no silent cross-version restore',
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores name their reason (controller and mode where relevant) and do not mutate the machine',
      audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
      audioMapping: 'centered-unipolar-v1 as the dmg core; samples per quantum are speed-independent (dot clock)',
      subsystemAdvanceGranularity: 'per m-cycle (4 dots normal speed, 2 dots double speed) with in-cycle event resolution where observable at instruction boundaries',
      speedSwitchStall: 'declared fixed 8192 dots; subsystems advance, interrupts pend, new speed from the first instruction after the stall',
      hdmaPlacement: 'hdma block transfers at the declared mode-0 placement (cpu halt occupies the first 32 dots of mode 0, block lands as the halt completes); armed during hblank or with lcd off copies one block immediately; no transfer while cpu halted, stopped, or in the speed-switch pause; gdma 32 dots per block at either speed and blocks landing in mode 3 fail their vram writes; a bit-7 hdma5 write while hdma is active restarts with the new block count; known issue: a hblank trigger latched while halted copies one block on wake (one block per frame in a halt-per-frame loop), hardware latch-vs-miss unverified',
      vramDmaOutOfRange: 'out-of-range sources follow the ordinary memory map (declared, not hardware-verified); the destination is a full 16-bit counter whose upper bits come from the hdma3 write: overflow aborts the transfer, otherwise the vram destination wraps 0x9ff0 to 0x8000; source wraps modulo 65536',
      opriKey0: 'read-only, mode-derived; writes ignored in both modes',
      paletteHighByte: 'bit 7 of odd palette bytes is not stored and reads 0',
      infrared: 'uncoupled: rp register surface real, sensor permanently dark, emitter state recorded; no peer',
      rumble: 'recorded boolean output in state and snapshots; host mapping is a shell choice and never feeds back into execution',
      optionalControllers: 'MBC2 present, MBC3 present, MBC5 present, MBC6 absent, MBC7 absent, HuC1 absent, HuC3 absent, MMM01 absent, pocket camera absent, rom-plus-ram absent, bandai tama5 absent; each absent controller rejected at load naming it',
      mbc2: 'spec amendment 2 (both specs): machine mode and cpu speed do not change the controller; gdma/hdma sources in the window read 0xf0-or-ed cells or 0xff while disabled with no dirty side effect; compat-mode canonical pins do not pin mbc2 fields',
      mbc3Rtc: 'deterministic quantum-derived clock: rtc seconds tick from emulated dot time (4194304 dots per second at either cpu speed), never wall clock; snapshot carries live + latched registers and sub-second phase; persistent bytes carry live registers only; halt bit freezes ticking; day counter 9-bit with carry flag',
      mutatorPoke: 'poke-memory writes through the ordinary cpu write path at a quantum boundary; poke-register indices 0..7 are a f b c d e h l',
      linkCable: 'capability link-cable version 1 carried over with fast serial clock; coupling is a session property (src/link.js) and adds no input-frame fields',
      colorCorrection: 'none in the core; raw bgr555 values are emitted and carried in snapshots/hashes; shell expansion to rgb888 is presentation only',
    },
    determinism: {
      guaranteed: true,
      statement: 'same cartridge image, same initial persistent bytes, and same sequence of input frames produce identical state at every quantum boundary, every emitted frame, and every emitted sample block, across runs and across snapshot/restore, in both modes and speeds. no wall clock, no host randomness, no rendering or audio device state is an input.',
    },
  };
}

function gameboyError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function gameboyHexByte(value) {
  return `0x${value.toString(16).padStart(2, '0')}`;
}

// parse and validate a cartridge header without mutating anything.
// throws load-rejected naming the reason. used by loadMedia and by
// the shell-facing inspect path that sizes persistent storage.
export function inspectGameboyCartridge(bytes, system = 'dmg') {
  if (!(bytes instanceof Uint8Array)) {
    throw gameboyError('load-rejected', 'cartridge image must be a Uint8Array');
  }
  const color = system === 'cgb';
  // 8 megabytes is the mbc5 ceiling on both cores; other
  // controllers are capped lower by their rom size code below.
  const maxSize = 8388608;
  const size = bytes.length;
  if (size < 32768 || size > maxSize || (size & (size - 1)) !== 0) {
    throw gameboyError(
      'load-rejected',
      `cartridge image size must be a power of two between 32768 and ${maxSize} bytes, got ${size}`,
    );
  }
  const colorFlag = bytes[0x0143];
  if (!color && colorFlag === 0xc0) {
    throw gameboyError(
      'load-rejected',
      'cartridge declares Game Boy Color only operation (header 0x0143 = 0xc0); this core is DMG only',
    );
  }
  const type = bytes[0x0147];
  const typeInfo = GAMEBOY_CARTRIDGE_TYPES[type];
  const supported = 'rom-only, MBC1, MBC2, MBC3, and MBC5 only';
  if (typeInfo === undefined) {
    const named = GAMEBOY_UNSUPPORTED_CONTROLLERS[type];
    throw gameboyError(
      'load-rejected',
      named === undefined
        ? `unsupported cartridge type ${gameboyHexByte(type)}: unknown controller, this core supports ${supported}`
        : `unsupported cartridge controller ${named} (type ${gameboyHexByte(type)}): this core supports ${supported}`,
    );
  }
  const romSizeCode = bytes[0x0148];
  const maxRomCode = typeInfo.kind === 'MBC2' ? 3 : typeInfo.kind === 'MBC5' ? 8 : 6;
  if (romSizeCode > maxRomCode) {
    throw gameboyError(
      'load-rejected',
      `unsupported rom size code ${gameboyHexByte(romSizeCode)}: ${typeInfo.name} accepts at most code ${maxRomCode}`,
    );
  }
  const declaredRomSize = 32768 << romSizeCode;
  if (declaredRomSize !== size) {
    throw gameboyError(
      'load-rejected',
      `rom size code ${romSizeCode} declares ${declaredRomSize} bytes but the image is ${size} bytes`,
    );
  }
  if (color && typeInfo.kind === 'rom-only' && size !== 32768) {
    throw gameboyError('load-rejected', 'rom-only cartridges are 32768 bytes on the color core');
  }
  const ramSizeCode = bytes[0x0149];
  const ramSizes = typeInfo.kind === 'MBC5' ? GAMEBOY_MBC5_RAM_SIZES : GAMEBOY_RAM_SIZES;
  if (!(ramSizeCode in ramSizes)) {
    throw gameboyError(
      'load-rejected',
      `unsupported ram size code ${gameboyHexByte(ramSizeCode)} for ${typeInfo.name}`,
    );
  }
  // mbc2: the header ram code counts external ram and must be 0;
  // the declared ram size the core reports is the 512-byte
  // internal nibble storage shape (spec amendment 2).
  if (typeInfo.kind === 'MBC2' && ramSizeCode !== 0) {
    throw gameboyError(
      'load-rejected',
      `cartridge type ${typeInfo.name} has internal ram only but ram size code ${ramSizeCode} declares ${ramSizes[ramSizeCode]} bytes of external ram; MBC2 header ram size code must be 0`,
    );
  }
  const ramSize = typeInfo.kind === 'MBC2' ? 512 : ramSizes[ramSizeCode];
  if (!typeInfo.ram && ramSizeCode !== 0) {
    throw gameboyError(
      'load-rejected',
      `cartridge type ${typeInfo.name} has no ram but ram size code ${ramSizeCode} declares ${ramSize} bytes`,
    );
  }
  if (typeInfo.ram && typeInfo.kind !== 'MBC2' && ramSizeCode === 0) {
    throw gameboyError(
      'load-rejected',
      `cartridge type ${typeInfo.name} declares ram but ram size code 0 declares none`,
    );
  }
  let checksum = 0;
  for (let address = 0x0134; address <= 0x014c; address += 1) {
    checksum = (checksum - bytes[address] - 1) & 0xff;
  }
  if (checksum !== bytes[0x014d]) {
    throw gameboyError(
      'load-rejected',
      `header checksum mismatch: computed ${gameboyHexByte(checksum)}, header carries ${gameboyHexByte(bytes[0x014d])}`,
    );
  }
  let title = '';
  const titleEnd = color ? 0x0142 : 0x0143;
  for (let address = 0x0134; address <= titleEnd; address += 1) {
    const byte = bytes[address];
    if (byte === 0) break;
    title += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '?';
  }
  return {
    type,
    typeName: typeInfo.name,
    controllerKind: typeInfo.kind,
    battery: typeInfo.battery,
    rumble: typeInfo.rumble,
    timer: typeInfo.timer === true,
    romSize: size,
    romBanks: size / 16384,
    ramSize,
    ramSizeCode,
    persistentBytesLength: ramSize + (typeInfo.timer === true ? GAMEBOY_MBC3_RTC_TRAILER_BYTES : 0),
    title,
    colorFlag,
    cgbFlag: colorFlag,
    colorCompatible: colorFlag === 0x80,
    mode: color ? (colorFlag === 0x80 || colorFlag === 0xc0 ? 'cgb' : 'dmg-compat') : 'dmg',
  };
}

export function inspectGameboyColorCartridge(bytes) {
  return inspectGameboyCartridge(bytes, 'cgb');
}

export class GameboyCore {
  constructor(config = {}) {
    if (config === null || typeof config !== 'object') {
      throw gameboyError('bad-config', 'game boy core config must be an object');
    }
    this.system = config.system ?? 'dmg';
    if (this.system !== 'dmg' && this.system !== 'cgb') {
      throw gameboyError('bad-config', `unknown game boy family system: ${this.system}`);
    }
    this.romBytes = null;
    this.romHash = null;
    this.cartridge = null;
    this.pendingInputMask = 0;
    this.currentInputMask = 0;
    this.linkCoupled = false;
    this.linkPulseDue = false;
    this.partialQuantum = null;
    this.prefetchedOperands = null;
    this.state = this.freshState(new Uint8Array(0));
  }

  // declared post-boot state. cartridgeRam is the initial persistent
  // bytes (or zeros at the declared size).
  freshState(cartridgeRam, cartridge = null) {
    const color = this.system === 'cgb';
    const cgbMode = color && cartridge !== null && cartridge.mode === 'cgb';
    const paletteRam = () => {
      const ram = new Uint8Array(64);
      for (let palette = 0; palette < 8; palette += 1) {
        GAMEBOY_COLOR_GRAYSCALE_RAMP.forEach((value, entry) => {
          ram[palette * 8 + entry * 2] = value & 0xff;
          ram[palette * 8 + entry * 2 + 1] = (value >> 8) & 0x7f;
        });
      }
      return ram;
    };
    return {
      loaded: false,
      ...(cgbMode
        ? { a: 0x11, b: 0x00, c: 0x00, d: 0xff, e: 0x56, h: 0x00, l: 0x0d, f: 0x80 }
        : { a: 0x01, b: 0x00, c: 0x13, d: 0x00, e: 0xd8, h: 0x01, l: 0x4d, f: 0xb0 }),
      sp: 0xfffe, pc: 0x0100,
      ime: false, pendingEi: false, halted: false,
      haltBugFetchPending: false, stopped: false,
      ieBits: 0, ifBits: 1,
      vram: new Uint8Array(color ? 16384 : 8192),
      wram: new Uint8Array(color ? 32768 : 8192),
      oam: new Uint8Array(160),
      hram: new Uint8Array(127),
      cartridgeRam: Uint8Array.from(cartridgeRam),
      mbc: { ramEnabled: false, lowBankBits: 1, highBankBits: 0, mode: 0 },
      mbc2: { ramEnabled: false, romBank: 1 },
      mbc5: { ramEnabled: false, romBank: 1, ramBank: 0, rumble: false },
      mbc3: JSON.parse(JSON.stringify(GAMEBOY_MBC3_CANONICAL)),
      cgb: color ? {
        mode: cgbMode ? 'cgb' : 'compat',
        doubleSpeed: false,
        key1Prepare: false,
        speedSwitchStallDots: 0,
        vbk: 0,
        svbk: 1,
        bgPaletteRam: paletteRam(),
        objPaletteRam: paletteRam(),
        bcpsIndex: 0,
        bcpsAutoIncrement: false,
        ocpsIndex: 0,
        ocpsAutoIncrement: false,
        vramDma: {
          source: 0x0000, destination: 0x8000, destinationCounter: 0x8000,
          active: false, mode: 'gdma',
          remaining: 0, cancelledReadable: false, blockHaltDots: 0,
        },
        rpStored: 0x01,
        undocumented72: 0,
        undocumented73: 0,
        undocumented74: 0,
        undocumented75: 0,
      } : null,
      io: {
        joypadSelect: 0x00, sb: 0x00, scBits: 0x00, tma: 0x00, tac: 0x00,
        lcdc: 0x91, statEnable: 0x00, scy: 0x00, scx: 0x00, lyc: 0x00,
        bgp: 0xfc, obp0: 0xff, obp1: 0xff, wy: 0x00, wx: 0x00, dmaLast: 0xff,
        nr10: 0x00, nr11: 0xbf, nr12: 0xf3, nr13: 0x83, nr14: 0x07,
        nr21: 0x3f, nr22: 0x00, nr23: 0x00, nr24: 0x00,
        nr30: 0x00, nr31: 0x00, nr32: 0x00, nr33: 0x00, nr34: 0x00,
        nr41: 0x3f, nr42: 0x00, nr43: 0x00, nr44: 0x00,
        nr50: 0x77, nr51: 0xf3,
      },
      divider: color ? 0x1e00 : 0xabcc,
      tima: 0,
      timerOverflowPending: false,
      timerOverflowRemainingT: 0,
      serial: { active: false, bitsRemaining: 0, phaseT: 0, clockSource: false },
      joypadPreviousLines: 0x0f,
      lastInputMask: 0,
      lcdOn: true,
      ly: 0,
      dot: 0,
      mode: 2,
      mode3EndDot: 252,
      mode3FirstPixelDot: 92,
      windowLineCounter: 0,
      windowDrawnThisLine: false,
      windowYCondition: true, // ly 0 == wy 0 at boot
      statLinePrevious: false,
      statCoincidence: true,
      lcdStartup: false,
      framePixels: color ? new Uint16Array(160 * 144) : new Uint8Array(160 * 144),
      dma: { active: false, sourceBase: 0xff, nextIndex: 0, startDelayM: 0 },
      audio: {
        power: true,
        frameSequencerStep: 0,
        waveRam: new Uint8Array(16),
        // the boot chime leaves channel 1 active, decaying from
        // full volume; nr52 reads f1 at cartridge entry.
        ch1: {
          active: true, dutyPosition: 0, timerCountdownT: 0, lengthCounter: 1,
          envelopeVolume: 0, envelopeTimer: 0, sweepShadowFrequency: 0x783,
          sweepTimer: 0, sweepEnabled: false, sweepNegateUsed: false,
        },
        ch2: {
          active: false, dutyPosition: 0, timerCountdownT: 0, lengthCounter: 1,
          envelopeVolume: 0, envelopeTimer: 0,
        },
        ch3: {
          active: false, samplePosition: 0, timerCountdownT: 0, lengthCounter: 256,
        },
        ch4: {
          active: false, lfsr: 0x7fff, timerCountdownT: 0, lengthCounter: 1,
          envelopeVolume: 0, envelopeTimer: 0,
        },
        samplePhaseNumerator: 0,
        sampleAccumLeft: 0,
        sampleAccumRight: 0,
        sampleDacDotsLeft: 0,
        sampleDacDotsRight: 0,
        sampleAccumDots: 0,
      },
      quantumIndex: 0,
      fault: null,
      persistentDirty: false,
    };
  }

  get isColor() {
    return this.system === 'cgb';
  }

  // cgb mode proper (color hardware reachable), vs compat mode on
  // the color core and plain dmg on the dmg core.
  get isCgbMode() {
    return this.isColor && this.state.cgb !== null && this.state.cgb.mode === 'cgb';
  }

  get doubleSpeed() {
    return this.isCgbMode && this.state.cgb.doubleSpeed;
  }

  dotsPerM() {
    return this.doubleSpeed ? 2 : 4;
  }

  declaration() {
    return this.isColor ? gameboyColorDeclaration() : gameboyDeclaration();
  }

  sessionHeaderFields() {
    return {
      cartridgeType: this.cartridge === null ? null : this.cartridge.type,
      cartridgeRamSize: this.cartridge === null ? 0 : this.cartridge.ramSize,
      battery: this.cartridge === null ? false : this.cartridge.battery,
      timer: this.cartridge === null ? false : this.cartridge.timer,
    };
  }

  inspectMedia(bytes) {
    const cartridge = inspectGameboyCartridge(bytes, this.system);
    return {
      romHash: sha256Hex(bytes),
      romSize: cartridge.romSize,
      cartridge,
      persistentBytesLength: cartridge.persistentBytesLength,
    };
  }

  loadMedia(bytes, options = {}) {
    const cartridge = inspectGameboyCartridge(bytes, this.system);
    const supplied = options.persistentBytes ?? null;
    if (supplied !== null) {
      if (!(supplied instanceof Uint8Array)
        || supplied.length !== cartridge.persistentBytesLength) {
        throw gameboyError(
          'load-rejected',
          `initial persistent bytes must be exactly ${cartridge.persistentBytesLength} bytes for this cartridge, got ${supplied?.length ?? 'non-bytes'}`,
        );
      }
    }
    // validate the rtc trailer before any mutation.
    const trailer = cartridge.timer && supplied !== null
      ? decodeMbc3RtcTrailer(supplied.subarray(cartridge.ramSize))
      : null;
    const romHash = sha256Hex(bytes);
    // mbc2 supplied bytes are masked to their low nibble (a save
    // in read-back 0xf0-or-ed form loads with its meaning intact).
    const initialRam = supplied === null
      ? new Uint8Array(cartridge.ramSize)
      : cartridge.controllerKind === 'MBC2'
        ? Uint8Array.from(supplied, (byte) => byte & 0x0f)
        : supplied.subarray(0, cartridge.ramSize);
    const state = this.freshState(initialRam, cartridge);
    if (trailer !== null) {
      state.mbc3.rtc = trailer.rtc;
      state.mbc3.latchArmed = trailer.latchArmed;
    }
    state.loaded = true;
    this.state = state;
    this.romBytes = Uint8Array.from(bytes);
    this.romHash = romHash;
    this.cartridge = cartridge;
    this.pendingInputMask = 0;
    this.currentInputMask = 0;
    this.linkCoupled = false;
    this.linkPulseDue = false;
    this.partialQuantum = null;
    return {
      romHash,
      romSize: cartridge.romSize,
      cartridge: { ...cartridge },
      persistentBytesLength: cartridge.persistentBytesLength,
    };
  }

  setInputs(portId, values) {
    if (portId !== 'joypad') {
      throw gameboyError('undeclared-input', `undeclared input port: ${portId}`);
    }
    try {
      this.pendingInputMask = gameboyValuesToMask(values);
    } catch (error) {
      throw gameboyError('undeclared-input', error.message);
    }
  }

  persistentStorageHandshake() {
    if (this.cartridge === null || this.cartridge.persistentBytesLength === 0) {
      return { present: false, bytes: null, dirty: false, battery: false };
    }
    const ramBytes = this.state.cartridgeRam;
    const timer = this.cartridge.timer;
    const mbc3 = this.state.mbc3;
    return {
      present: true,
      // lazy: shell pickup polls every quantum; copying ram
      // each poll (128kb gbc) ate cycles. copy on read only.
      // timer cartridges append the 5 clock bytes.
      get bytes() {
        if (!timer) return Uint8Array.from(ramBytes);
        const out = new Uint8Array(ramBytes.length + GAMEBOY_MBC3_RTC_TRAILER_BYTES);
        out.set(ramBytes, 0);
        out.set(encodeMbc3RtcTrailer(mbc3), ramBytes.length);
        return out;
      },
      dirty: this.state.persistentDirty,
      battery: this.cartridge.battery,
      timer,
    };
  }

  clearPersistentDirty() {
    this.state.persistentDirty = false;
  }

  getState() {
    return this.isColor
      ? encodeGameboyColorState(this.state, this.cartridge)
      : encodeGameboyState(this.state, this.cartridge);
  }

  cartridgeConfigForHash() {
    if (this.cartridge === null) return null;
    const base = {
      romHash: this.romHash,
      romSize: this.cartridge.romSize,
      type: this.cartridge.type,
      ramSize: this.cartridge.ramSize,
    };
    if (!this.isColor) return base;
    return {
      ...base,
      mode: this.cartridge.mode,
      cgbFlag: this.cartridge.cgbFlag,
      controllerKind: this.cartridge.controllerKind,
    };
  }

  stateHash() {
    const args = {
      cartridge: this.cartridgeConfigForHash(),
      encodedState: this.getState(),
    };
    return this.isColor
      ? computeGameboyColorStateHash(args)
      : computeGameboyStateHash(args);
  }

  snapshot() {
    if (this.partialQuantum !== null) {
      throw gameboyError('snapshot-rejected', 'snapshots are quantum-boundary only; a cooperative advance is mid-quantum');
    }
    return {
      header: {
        coreId: this.isColor ? GAMEBOY_COLOR_CORE_ID : GAMEBOY_CORE_ID,
        coreVersion: this.isColor ? GAMEBOY_COLOR_CORE_VERSION : GAMEBOY_CORE_VERSION,
        romHash: this.romHash,
        romSize: this.cartridge === null ? 0 : this.cartridge.romSize,
        cartridgeType: this.cartridge === null ? null : this.cartridge.type,
        cartridgeRamSize: this.cartridge === null ? 0 : this.cartridge.ramSize,
        battery: this.cartridge === null ? false : this.cartridge.battery,
        timer: this.cartridge === null ? false : this.cartridge.timer,
        quantumIndex: this.state.quantumIndex,
        inputManifestHash: GAMEBOY_INPUT_MANIFEST.hash,
        stateSchemaVersion: this.isColor
          ? GAMEBOY_COLOR_STATE_SCHEMA_VERSION : GAMEBOY_STATE_SCHEMA_VERSION,
        behavioralSpecVersion: GAMEBOY_BEHAVIORAL_SPEC_VERSION,
        ...(this.isColor ? {
          colorBehavioralSpecVersion: GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION,
          machineMode: this.cartridge === null ? null : this.cartridge.mode,
          cgbFlag: this.cartridge === null ? null : this.cartridge.cgbFlag,
          controllerKind: this.cartridge === null ? null : this.cartridge.controllerKind,
          infrared: 'uncoupled',
          optionalControllers: {
            MBC2: 'present', MBC3: 'present', MBC5: 'present',
            MBC6: 'absent', MBC7: 'absent',
            HuC1: 'absent', HuC3: 'absent', MMM01: 'absent',
            pocketCamera: 'absent', romPlusRam: 'absent', tama5: 'absent',
          },
        } : {}),
        completeness: 'complete',
        privateExtension: null,
        timestamp: new Date().toISOString(),
        audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
        audioMapping: GAMEBOY_AUDIO_MAPPING_ID,
        snapshotPhase: 'quantum-boundary-only',
        snapshotKind: 'lone',
      },
      state: this.getState(),
    };
  }

  restore(snapshot) {
    if (this.partialQuantum !== null) {
      throw gameboyError('restore-rejected', 'cannot restore mid-quantum; finish the cooperative advance first');
    }
    try {
      this.validateSnapshot(snapshot);
      const decoded = this.isColor
        ? decodeGameboyColorState(snapshot.state, this.cartridge)
        : decodeGameboyState(snapshot.state, this.cartridge);
      if (decoded.quantumIndex !== snapshot.header.quantumIndex) {
        throw new Error('snapshot header quantumIndex does not match state quantumIndex');
      }
      if (!decoded.loaded) {
        throw new Error('snapshot state is not loaded');
      }
      this.state = decoded;
      this.pendingInputMask = 0;
      this.currentInputMask = decoded.lastInputMask;
      this.linkPulseDue = false;
      // lone restore semantics: an internal-clock transfer that was
      // the non-source half of a both-internal pair becomes its own
      // clock source and completes receiving 1 bits; an external
      // transfer stays pending. a coupled session restoring a pair
      // snapshot re-imposes the pair clock source afterwards.
      if (!this.linkCoupled && decoded.serial.active
        && (decoded.io.scBits & 0x01) !== 0 && !decoded.serial.clockSource) {
        decoded.serial.clockSource = true;
        decoded.serial.phaseT = 0;
      }
    } catch (error) {
      throw gameboyError('restore-rejected', error.message);
    }
  }

  validateSnapshot(snapshot) {
    if (snapshot !== null && typeof snapshot === 'object' && snapshot.kind === 'link-pair') {
      throw new Error('snapshot kind mismatch: a link-pair snapshot cannot restore as a lone machine; restore it through the link session');
    }
    if (snapshot === null || typeof snapshot !== 'object' || snapshot.header === undefined) {
      throw new Error('snapshot must carry a header and state');
    }
    if (this.cartridge === null) {
      throw new Error('no cartridge loaded; load media before restoring a snapshot');
    }
    const header = snapshot.header;
    const expectedSchema = this.isColor
      ? GAMEBOY_COLOR_STATE_SCHEMA_VERSION : GAMEBOY_STATE_SCHEMA_VERSION;
    if (header.stateSchemaVersion !== expectedSchema) {
      throw new Error(
        `snapshot state schema version ${header.stateSchemaVersion} does not restore into the ${this.isColor ? 'game boy color' : 'dmg'} core (expects version ${expectedSchema}); no silent cross-version restore`,
      );
    }
    const checks = [
      ['stateSchemaVersion', header.stateSchemaVersion, expectedSchema],
      ['behavioralSpecVersion', header.behavioralSpecVersion, GAMEBOY_BEHAVIORAL_SPEC_VERSION],
      ['inputManifestHash', header.inputManifestHash, GAMEBOY_INPUT_MANIFEST.hash],
      ['completeness', header.completeness, 'complete'],
      ['privateExtension', header.privateExtension, null],
      ['romHash', header.romHash, this.romHash],
      ['romSize', header.romSize, this.cartridge.romSize],
      ['cartridgeType', header.cartridgeType, this.cartridge.type],
      ['cartridgeRamSize', header.cartridgeRamSize, this.cartridge.ramSize],
      // timer is additive: snapshots written before mbc3 landed
      // carry no timer field and restore as non-timer.
      ...(header.timer === undefined ? [] : [['timer', header.timer, this.cartridge.timer]]),
      ['battery', header.battery, this.cartridge.battery],
      ['audioSampleRate', header.audioSampleRate, GAMEBOY_AUDIO_SAMPLE_RATE],
      ['audioMapping', header.audioMapping, GAMEBOY_AUDIO_MAPPING_ID],
      ['snapshotPhase', header.snapshotPhase, 'quantum-boundary-only'],
      ['snapshotKind', header.snapshotKind, 'lone'],
      ...(this.isColor ? [
        ['colorBehavioralSpecVersion', header.colorBehavioralSpecVersion, GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION],
        ['machineMode', header.machineMode, this.cartridge.mode],
        ['cgbFlag', header.cgbFlag, this.cartridge.cgbFlag],
        ['controllerKind', header.controllerKind, this.cartridge.controllerKind],
        ['infrared', header.infrared, 'uncoupled'],
      ] : []),
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) {
        throw new Error(`snapshot header mismatch: ${field}`);
      }
    }
  }

  // declared optional mutator capability; the runtime records pokes
  // as mutator events so replay stays honest.
  pokeRegister(index, value) {
    const names = ['a', 'f', 'b', 'c', 'd', 'e', 'h', 'l'];
    if (!Number.isInteger(index) || index < 0 || index > 7
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw gameboyError('poke-rejected', 'pokeRegister needs index 0..7 (a f b c d e h l) and value 0..255');
    }
    this.state[names[index]] = names[index] === 'f' ? value & 0xf0 : value;
  }

  pokeMemory(address, value) {
    if (!Number.isInteger(address) || address < 0 || address > 65535
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw gameboyError('poke-rejected', 'pokeMemory needs address 0..65535 and value 0..255');
    }
    this.writeMemory(address, value);
  }

  // declared optional inspection capability: cpu-path read with all
  // access blocks applied, no side effects.
  readMemory(address) {
    if (!Number.isInteger(address) || address < 0 || address > 65535) {
      throw gameboyError('inspect-rejected', 'readMemory needs address 0..65535');
    }
    return this.readMemoryAt(address, false);
  }

  // compact live discriminator for black-screen reports: is the
  // cpu advancing, is the ppu in a sane mode, is hdma stuck, are
  // palette 0 entries black, and does the emitted frame contain
  // anything but black. read-only, no state encode.
  diagnosticSummary() {
    const state = this.state;
    const cgb = this.isColor ? state.cgb : null;
    const unique = new Set();
    let nonblack = 0;
    for (const pixel of state.framePixels) {
      unique.add(pixel);
      if (this.isColor ? pixel !== 0 : pixel !== 3) nonblack += 1;
    }
    return {
      kind: 'gameboy-diagnostic',
      quantum: state.quantumIndex,
      pc: state.pc,
      halted: state.halted,
      stopped: state.stopped,
      ie: state.ieBits,
      if: state.ifBits,
      lcdc: state.io.lcdc,
      ly: state.ly,
      dot: state.dot,
      mode: state.mode,
      mode3EndDot: state.mode3EndDot,
      vbk: cgb?.vbk ?? null,
      svbk: cgb?.svbk ?? null,
      doubleSpeed: cgb?.doubleSpeed ?? false,
      hdma: cgb ? {
        active: cgb.vramDma.active,
        mode: cgb.vramDma.mode,
        remaining: cgb.vramDma.remaining,
        source: cgb.vramDma.source,
        destination: cgb.vramDma.destination,
      } : null,
      bgPalette0: cgb
        ? [0, 1, 2, 3].map((entry) => this.paletteColor(false, 0, entry))
        : null,
      frame: { nonblack, unique: unique.size },
    };
  }

  // ---- memory map -------------------------------------------------

  romBankFixed() {
    if (this.cartridge.controllerKind !== 'MBC1' || this.state.mbc.mode === 0) return 0;
    return ((this.state.mbc.highBankBits << 5) & (this.cartridge.romBanks - 1));
  }

  romBankSwitchable() {
    if (this.cartridge.controllerKind === 'rom-only') return 1;
    if (this.cartridge.controllerKind === 'MBC2') {
      return this.state.mbc2.romBank & (this.cartridge.romBanks - 1);
    }
    if (this.cartridge.controllerKind === 'MBC3') {
      return this.state.mbc3.romBank & (this.cartridge.romBanks - 1);
    }
    if (this.cartridge.controllerKind === 'MBC5') {
      return this.state.mbc5.romBank & (this.cartridge.romBanks - 1);
    }
    const bank = (this.state.mbc.highBankBits << 5) | this.state.mbc.lowBankBits;
    return bank & (this.cartridge.romBanks - 1);
  }

  cartridgeRamEnabled() {
    if (this.cartridge.controllerKind === 'MBC2') return this.state.mbc2.ramEnabled;
    if (this.cartridge.controllerKind === 'MBC5') return this.state.mbc5.ramEnabled;
    if (this.cartridge.controllerKind === 'MBC3') return this.state.mbc3.ramEnabled;
    if (this.cartridge.controllerKind === 'MBC1') return this.state.mbc.ramEnabled;
    return false;
  }

  cartridgeRamOffset(address) {
    const offset = address - 0xa000;
    const ramSize = this.cartridge.ramSize;
    if (ramSize === 2048) return offset & 0x07ff;
    if (this.cartridge.controllerKind === 'MBC5') {
      const banks = ramSize / 8192;
      const bank = banks <= 1 ? 0 : this.state.mbc5.ramBank & (banks - 1);
      return bank * 8192 + offset;
    }
    if (this.cartridge.controllerKind === 'MBC3') {
      const banks = ramSize / 8192;
      const bank = banks <= 1 ? 0 : this.state.mbc3.select & (banks - 1);
      return bank * 8192 + offset;
    }
    if (ramSize === 32768) {
      const bank = this.state.mbc.mode === 1 ? this.state.mbc.highBankBits & 3 : 0;
      return bank * 8192 + offset;
    }
    return offset;
  }

  // cpu-visible vram offset: vbk bank in cgb mode, bank 0 otherwise.
  vramOffset(address) {
    const bank = this.isCgbMode ? this.state.cgb.vbk : 0;
    return bank * 8192 + (address - 0x8000);
  }

  // wram offset for a canonical 0xc000-0xddff address (echo callers
  // subtract 0x2000 first): bank 0 low, svbk bank high in cgb mode.
  wramOffset(address) {
    if (!this.isColor) return address - 0xc000;
    if (address < 0xd000) return address - 0xc000;
    const stored = this.isCgbMode ? this.state.cgb.svbk : 1;
    const bank = stored === 0 ? 1 : stored;
    return bank * 4096 + (address - 0xd000);
  }

  // bus assignment for oam dma conflicts. dmg: external bus carries
  // rom, cartridge ram, wram and its echo; video bus carries vram
  // and oam; internal bus carries io, hram and ie. cgb moves wram
  // (and echo) to its own bus.
  busOf(address) {
    if (address >= 0x8000 && address < 0xa000) return 'video';
    if (address >= 0xfe00 && address < 0xff00) return 'video';
    if (address >= 0xff00) return 'internal';
    if (address >= 0xc000 && this.isCgbMode) return 'wram';
    return 'external';
  }

  // a running transfer (past its two start m-cycles) conflicts
  // with cpu accesses on the source bus; oam reads return ff for
  // the whole running transfer regardless of source.
  dmaConflict(address, cycleOffset = 0) {
    const dma = this.state.dma;
    if (!dma.active || dma.startDelayM > cycleOffset) return false;
    if (dma.nextIndex + cycleOffset >= 160) return false;
    if (address >= 0xfe00 && address < 0xfea0) return true;
    return this.busOf(address) === this.busOf(dma.sourceBase << 8);
  }

  dmaSourceByte(cycleOffset = 0) {
    const dma = this.state.dma;
    if (dma.sourceBase >= 0xe0 && this.isCgbMode) return 0xff;
    let source = (dma.sourceBase << 8)
      | Math.min(159, dma.nextIndex + cycleOffset);
    if (source >= 0xe000 && source < 0xfe00) source -= 0x2000;
    return this.readMemoryAt(source, true);
  }

  // cpu-path read. dmaSource reads bypass the vram/oam access
  // blocks. a cpu read on the dma source bus returns the byte the
  // transfer is reading this m-cycle; an oam read returns ff.
  readMemoryAt(address, dmaSource, dmaCycleOffset = 0) {
    const state = this.state;
    if (!dmaSource && this.dmaConflict(address, dmaCycleOffset)) {
      if (address >= 0xfe00 && address < 0xfea0) return 0xff;
      return this.dmaSourceByte(dmaCycleOffset);
    }
    if (address < 0x4000) {
      return this.romBytes[this.romBankFixed() * 16384 + address];
    }
    if (address < 0x8000) {
      return this.romBytes[this.romBankSwitchable() * 16384 + (address - 0x4000)];
    }
    if (address < 0xa000) {
      if (!dmaSource && state.lcdOn && state.mode === 3) return 0xff;
      return state.vram[this.vramOffset(address)];
    }
    if (address < 0xc000) {
      if (!this.cartridgeRamEnabled()) return 0xff;
      if (this.cartridge.controllerKind === 'MBC2') {
        // 512 nibble cells, low nine address bits decoded, mirrored
        // across the window; reads carry the high nibble all set.
        return 0xf0 | state.cartridgeRam[address & 0x01ff];
      }
      if (this.cartridge.controllerKind === 'MBC3' && state.mbc3.select >= 0x08) {
        return this.readMbc3RtcRegister(state.mbc3.select);
      }
      if (this.cartridge.ramSize === 0) return 0xff;
      if (this.cartridge.controllerKind === 'MBC3' && state.mbc3.select > 0x03) return 0xff;
      return state.cartridgeRam[this.cartridgeRamOffset(address)];
    }
    if (address < 0xe000) return state.wram[this.wramOffset(address)];
    if (address < 0xfe00) return state.wram[this.wramOffset(address - 0x2000)];
    if (address < 0xfea0) {
      if (!dmaSource && state.lcdOn && (state.mode === 2 || state.mode === 3)) return 0xff;
      return state.oam[address - 0xfe00];
    }
    if (address < 0xff00) return 0xff;
    if (address < 0xff80) return this.readIo(address);
    if (address < 0xffff) return state.hram[address - 0xff80];
    return state.ieBits;
  }

  writeMemory(address, value) {
    const state = this.state;
    value &= 0xff;
    if (address !== 0xff46 && this.dmaConflict(address)) {
      return;
    }
    if (address < 0x8000) {
      this.writeController(address, value);
      return;
    }
    if (address < 0xa000) {
      if (state.lcdOn && state.mode === 3) return;
      state.vram[this.vramOffset(address)] = value;
      return;
    }
    if (address < 0xc000) {
      if (!this.cartridgeRamEnabled()) return;
      if (this.cartridge.controllerKind === 'MBC2') {
        state.cartridgeRam[address & 0x01ff] = value & 0x0f;
        state.persistentDirty = true;
        return;
      }
      if (this.cartridge.controllerKind === 'MBC3' && state.mbc3.select >= 0x08) {
        this.writeMbc3RtcRegister(state.mbc3.select, value);
        return;
      }
      if (this.cartridge.ramSize === 0) return;
      if (this.cartridge.controllerKind === 'MBC3' && state.mbc3.select > 0x03) return;
      state.cartridgeRam[this.cartridgeRamOffset(address)] = value;
      state.persistentDirty = true;
      return;
    }
    if (address < 0xe000) {
      state.wram[this.wramOffset(address)] = value;
      return;
    }
    if (address < 0xfe00) {
      state.wram[this.wramOffset(address - 0x2000)] = value;
      return;
    }
    if (address < 0xfea0) {
      if (state.lcdOn && (state.mode === 2 || state.mode === 3)) return;
      state.oam[address - 0xfe00] = value;
      return;
    }
    if (address < 0xff00) return;
    if (address < 0xff80) {
      this.writeIo(address, value);
      return;
    }
    if (address < 0xffff) {
      state.hram[address - 0xff80] = value;
      return;
    }
    state.ieBits = value & 0x1f;
  }

  // mbc3 rtc register surface: select 0x08-0x0c maps seconds,
  // minutes, hours, day low, day high. reads return the latched
  // copy; writes set the live registers only, reads stay stale
  // until the next latch.
  // non-timer mbc3 types have no rtc: reads 0xff, writes ignored.
  readMbc3RtcRegister(select) {
    if (!this.cartridge.timer) return 0xff;
    const latched = this.state.mbc3.rtc.latched;
    switch (select) {
      case 0x08: return latched.seconds;
      case 0x09: return latched.minutes;
      case 0x0a: return latched.hours;
      case 0x0b: return latched.dayLow;
      case 0x0c: return latched.dayHigh;
      default: return 0xff;
    }
  }

  writeMbc3RtcRegister(select, value) {
    if (!this.cartridge.timer) return;
    const rtc = this.state.mbc3.rtc;
    switch (select) {
      case 0x08:
        rtc.seconds = value & 0x3f;
        rtc.subSecondDots = 0;
        break;
      case 0x09:
        rtc.minutes = value & 0x3f;
        break;
      case 0x0a:
        rtc.hours = value & 0x1f;
        break;
      case 0x0b:
        rtc.dayLow = value;
        break;
      case 0x0c:
        rtc.dayHigh = value & 0xc1;
        break;
      default:
        return;
    }
    this.state.persistentDirty = true;
  }

  latchMbc3Rtc() {
    const rtc = this.state.mbc3.rtc;
    rtc.latched = {
      seconds: rtc.seconds,
      minutes: rtc.minutes,
      hours: rtc.hours,
      dayLow: rtc.dayLow,
      dayHigh: rtc.dayHigh,
    };
  }

  // deterministic rtc ticking from emulated dot time: one second
  // per 4194304 dots at either cpu speed, never wall clock. the
  // halt bit (dayHigh bit 6) freezes the counter including the
  // sub-second phase. day overflow past 511 wraps and sets carry.
  advanceMbc3Rtc(dots) {
    if (!this.cartridge.timer) return;
    const rtc = this.state.mbc3.rtc;
    if ((rtc.dayHigh & 0x40) !== 0) return;
    rtc.subSecondDots += dots;
    while (rtc.subSecondDots >= GAMEBOY_SYSTEM_CLOCK_HZ) {
      rtc.subSecondDots -= GAMEBOY_SYSTEM_CLOCK_HZ;
      rtc.seconds += 1;
      if (rtc.seconds >= 60) {
        rtc.seconds = 0;
        rtc.minutes += 1;
        if (rtc.minutes >= 60) {
          rtc.minutes = 0;
          rtc.hours += 1;
          if (rtc.hours >= 24) {
            rtc.hours = 0;
            const day = ((rtc.dayHigh & 0x01) << 8 | rtc.dayLow) + 1;
            if (day > 511) {
              rtc.dayLow = 0;
              rtc.dayHigh = (rtc.dayHigh & 0x40) | 0x80;
            } else {
              rtc.dayLow = day & 0xff;
              rtc.dayHigh = (rtc.dayHigh & 0xc0) | ((day >> 8) & 0x01);
            }
          }
        }
      }
      this.state.persistentDirty = true;
    }
  }

  writeController(address, value) {
    if (this.cartridge.controllerKind === 'rom-only') return;
    if (this.cartridge.controllerKind === 'MBC2') {
      // one write range, decoded on address bit 8 alone: clear is
      // ram enable, set is the four-bit rom bank. writes at
      // 0x4000-0x7fff hit no register.
      if (address >= 0x4000) return;
      if ((address & 0x0100) !== 0) {
        const bank = value & 0x0f;
        this.state.mbc2.romBank = bank === 0 ? 1 : bank;
      } else {
        this.state.mbc2.ramEnabled = (value & 0x0f) === 0x0a;
      }
      return;
    }
    if (this.cartridge.controllerKind === 'MBC3') {
      const mbc3 = this.state.mbc3;
      if (address < 0x2000) {
        mbc3.ramEnabled = (value & 0x0f) === 0x0a;
      } else if (address < 0x4000) {
        const bank = value & 0x7f;
        mbc3.romBank = bank === 0 ? 1 : bank;
      } else if (address < 0x6000) {
        mbc3.select = value & 0x0f;
      } else if (this.cartridge.timer) {
        // latch clock data on a bit 0 low -> high write sequence.
        if ((value & 0x01) === 0x00) {
          mbc3.latchArmed = true;
        } else if ((value & 0x01) === 0x01 && mbc3.latchArmed) {
          mbc3.latchArmed = false;
          this.latchMbc3Rtc();
        } else {
          mbc3.latchArmed = false;
        }
      }
      return;
    }
    if (this.cartridge.controllerKind === 'MBC5') {
      const mbc5 = this.state.mbc5;
      if (address < 0x2000) {
        mbc5.ramEnabled = (value & 0x0f) === 0x0a;
      } else if (address < 0x3000) {
        mbc5.romBank = (mbc5.romBank & 0x100) | value;
      } else if (address < 0x4000) {
        mbc5.romBank = (mbc5.romBank & 0xff) | ((value & 0x01) << 8);
      } else if (address < 0x6000) {
        if (this.cartridge.rumble) {
          mbc5.ramBank = value & 0x07;
          mbc5.rumble = (value & 0x08) !== 0;
        } else {
          mbc5.ramBank = value & 0x0f;
        }
      }
      return;
    }
    const mbc = this.state.mbc;
    if (address < 0x2000) {
      mbc.ramEnabled = (value & 0x0f) === 0x0a;
    } else if (address < 0x4000) {
      const low = value & 0x1f;
      mbc.lowBankBits = low === 0 ? 1 : low;
    } else if (address < 0x6000) {
      mbc.highBankBits = value & 0x03;
    } else {
      mbc.mode = value & 0x01;
    }
  }

  // ---- joypad ------------------------------------------------------

  joypadLines(mask) {
    const select = this.state.io.joypadSelect;
    let lines = 0x0f;
    if ((select & 0x10) === 0) {
      // d-pad group: bit3 down, bit2 up, bit1 left, bit0 right.
      // mask order: up0 down1 left2 right3 a4 b5 start6 select7.
      let group = 0x0f;
      if (mask & 0x02) group &= ~0x08;
      if (mask & 0x01) group &= ~0x04;
      if (mask & 0x04) group &= ~0x02;
      if (mask & 0x08) group &= ~0x01;
      lines &= group;
    }
    if ((select & 0x20) === 0) {
      // button group: bit3 start, bit2 select, bit1 b, bit0 a.
      let group = 0x0f;
      if (mask & 0x40) group &= ~0x08;
      if (mask & 0x80) group &= ~0x04;
      if (mask & 0x20) group &= ~0x02;
      if (mask & 0x10) group &= ~0x01;
      lines &= group;
    }
    return lines;
  }

  evaluateJoypadEdges() {
    const state = this.state;
    const lines = this.joypadLines(this.currentInputMask);
    if ((state.joypadPreviousLines & ~lines) !== 0) {
      state.ifBits |= 0x10;
    }
    state.joypadPreviousLines = lines;
  }

  selectedJoypadPressed(mask) {
    return this.joypadLines(mask) !== 0x0f;
  }

  // ---- picture status line ----------------------------------------

  // ly reports 0 a few dots into line 153, while the ppu is
  // still in vblank; the coincidence comparison uses the
  // reported value, so lyc=0 matches early in line 153.
  reportedLy() {
    const state = this.state;
    if (state.ly === 153 && state.dot >= 4) return 0;
    return state.ly;
  }

  statLineLevel() {
    const state = this.state;
    const enable = state.io.statEnable;
    if (!state.lcdOn) {
      // mode conditions stop with the lcd, but the latched
      // coincidence condition can hold the line while it is off,
      // so turning the lcd back on with a match already latched
      // produces no rising edge.
      return Boolean(state.statCoincidence && (enable & 0x40));
    }
    return Boolean(
      (state.mode === 0 && (enable & 0x08))
      || (state.mode === 1 && (enable & 0x10))
      || (state.mode === 2 && (enable & 0x20))
      || (state.statCoincidence && (enable & 0x40)),
    );
  }

  evaluateStatLine() {
    const state = this.state;
    if (state.lcdOn) {
      // the coincidence flag is latched while the lcd is off:
      // it keeps the value it had when the lcd turned off,
      // whatever lyc is written afterwards.
      state.statCoincidence = this.reportedLy() === state.io.lyc;
    }
    const level = this.statLineLevel();
    if (level && !state.statLinePrevious) {
      state.ifBits |= 0x02;
    }
    state.statLinePrevious = level;
  }

  refreshMode() {
    const state = this.state;
    state.mode = gameboyModeForState(state);
  }

  // ---- io registers ------------------------------------------------

  paletteDataRead(objectPalettes) {
    const state = this.state;
    const cgb = state.cgb;
    if (state.lcdOn && state.mode === 3) return 0xff;
    const ram = objectPalettes ? cgb.objPaletteRam : cgb.bgPaletteRam;
    const index = objectPalettes ? cgb.ocpsIndex : cgb.bcpsIndex;
    // pan docs palettes: reads never trigger auto-increment,
    // only writes do.
    return ram[index];
  }

  paletteDataWrite(objectPalettes, value) {
    const state = this.state;
    const cgb = state.cgb;
    const ram = objectPalettes ? cgb.objPaletteRam : cgb.bgPaletteRam;
    const index = objectPalettes ? cgb.ocpsIndex : cgb.bcpsIndex;
    // mode 3 blocks the write itself, but a blocked write still
    // auto-increments the index (pan docs palettes); skipping
    // the increment desyncs every later byte of a palette copy
    // that strays into mode 3.
    if (!(state.lcdOn && state.mode === 3)) {
      ram[index] = (index & 1) === 1 ? value & 0x7f : value;
    }
    if (objectPalettes ? cgb.ocpsAutoIncrement : cgb.bcpsAutoIncrement) {
      if (objectPalettes) cgb.ocpsIndex = (index + 1) & 0x3f;
      else cgb.bcpsIndex = (index + 1) & 0x3f;
    }
  }

  readIo(address) {
    const state = this.state;
    const io = state.io;
    if (this.isColor) {
      const cgb = state.cgb;
      const cgbMode = cgb.mode === 'cgb';
      switch (address) {
        case 0xff4c: return cgbMode ? 0x00 : 0x04;
        case 0xff4d:
          return cgbMode
            ? 0x7e | (cgb.doubleSpeed ? 0x80 : 0) | (cgb.key1Prepare ? 0x01 : 0)
            : 0xff;
        case 0xff4f: return cgbMode ? 0xfe | cgb.vbk : 0xff;
        case 0xff51: case 0xff52: case 0xff53: case 0xff54: return 0xff;
        case 0xff55: {
          if (!cgbMode) return 0xff;
          const dma = cgb.vramDma;
          if (dma.active) return (dma.remaining - 1) & 0x7f;
          if (dma.cancelledReadable) return 0x80 | ((dma.remaining - 1) & 0x7f);
          return 0xff;
        }
        case 0xff56:
          return cgbMode ? 0x3c | 0x02 | (cgb.rpStored & 0x41) : 0xff;
        case 0xff68:
          return cgbMode ? 0x40 | (cgb.bcpsAutoIncrement ? 0x80 : 0) | cgb.bcpsIndex : 0xff;
        case 0xff69: return cgbMode ? this.paletteDataRead(false) : 0xff;
        case 0xff6a:
          return cgbMode ? 0x40 | (cgb.ocpsAutoIncrement ? 0x80 : 0) | cgb.ocpsIndex : 0xff;
        case 0xff6b: return cgbMode ? this.paletteDataRead(true) : 0xff;
        case 0xff6c: return cgbMode ? 0xfe : 0xff;
        case 0xff70: return cgbMode ? 0xf8 | cgb.svbk : 0xff;
        case 0xff72: return cgb.undocumented72;
        case 0xff73: return cgb.undocumented73;
        case 0xff74: return cgbMode ? cgb.undocumented74 : 0xff;
        case 0xff75: return 0x8f | cgb.undocumented75;
        case 0xff76:
          return this.channelAmplitude(0) | (this.channelAmplitude(1) << 4);
        case 0xff77:
          return this.channelAmplitude(2) | (this.channelAmplitude(3) << 4);
        default: break;
      }
      if (cgbMode && (address === 0xff47 || address === 0xff48 || address === 0xff49)) {
        return 0xff;
      }
    }
    switch (address) {
      case 0xff00:
        return 0xc0 | io.joypadSelect | this.joypadLines(this.currentInputMask);
      case 0xff01: return io.sb;
      case 0xff02: return (this.isCgbMode ? 0x7c : 0x7e) | io.scBits;
      case 0xff04: return (state.divider >> 8) & 0xff;
      case 0xff05: return state.tima;
      case 0xff06: return io.tma;
      case 0xff07: return 0xf8 | io.tac;
      case 0xff0f: return 0xe0 | state.ifBits;
      case 0xff40: return io.lcdc;
      case 0xff41: {
        const coincidence = state.statCoincidence ? 0x04 : 0x00;
        return 0x80 | io.statEnable | coincidence | state.mode;
      }
      case 0xff42: return io.scy;
      case 0xff43: return io.scx;
      case 0xff44: return this.reportedLy();
      case 0xff45: return io.lyc;
      case 0xff46: return io.dmaLast;
      case 0xff47: return io.bgp;
      case 0xff48: return io.obp0;
      case 0xff49: return io.obp1;
      case 0xff4a: return io.wy;
      case 0xff4b: return io.wx;
      case 0xff26: {
        const status = (state.audio.ch1.active ? 0x01 : 0)
          | (state.audio.ch2.active ? 0x02 : 0)
          | (state.audio.ch3.active ? 0x04 : 0)
          | (state.audio.ch4.active ? 0x08 : 0);
        return (state.audio.power ? 0x80 : 0x00) | 0x70 | status;
      }
      default: break;
    }
    if (address >= 0xff30 && address <= 0xff3f) {
      return state.audio.waveRam[address - 0xff30];
    }
    const audioField = GAMEBOY_AUDIO_IO_FIELDS[address];
    if (audioField !== undefined) {
      const mask = GAMEBOY_AUDIO_READ_MASKS[audioField];
      return (io[audioField] & mask) | (~mask & 0xff);
    }
    return 0xff;
  }

  writeVramDmaControl(value) {
    const dma = this.state.cgb.vramDma;
    if (dma.active && dma.mode === 'hblank') {
      if ((value & 0x80) === 0) {
        dma.active = false;
        dma.cancelledReadable = true;
        dma.blockHaltDots = 0;
        dma.mode = 'gdma';
        return;
      }
      // a bit-7-set write while hdma is active restarts the
      // transfer with the new block count from the current
      // source/destination counters; it is not ignored.
      dma.remaining = (value & 0x7f) + 1;
      dma.cancelledReadable = false;
      if (dma.blockHaltDots === 0) {
        const state = this.state;
        dma.blockHaltDots = (!state.lcdOn
          || (state.ly < 144 && state.mode === 0)) ? 32 : 0;
      }
      return;
    }
    if (dma.active) return; // gdma cannot be observed or cancelled by cpu
    dma.remaining = (value & 0x7f) + 1;
    dma.cancelledReadable = false;
    dma.active = true;
    if ((value & 0x80) !== 0) {
      dma.mode = 'hblank';
      // pan docs vdma quirks: starting hdma during hblank copies
      // the first block immediately; starting while the lcd is
      // off copies exactly one block, then waits for lcd on.
      const state = this.state;
      dma.blockHaltDots = (!state.lcdOn
        || (state.ly < 144 && state.mode === 0)) ? 32 : 0;
    } else {
      dma.mode = 'gdma';
      dma.blockHaltDots = 32;
    }
  }

  writeIo(address, value) {
    const state = this.state;
    const io = state.io;
    if (this.isColor) {
      const cgb = state.cgb;
      const cgbMode = cgb.mode === 'cgb';
      switch (address) {
        case 0xff4c: return; // key0 read-only after boot
        case 0xff4d:
          if (cgbMode) cgb.key1Prepare = (value & 0x01) !== 0;
          return;
        case 0xff4f:
          if (cgbMode) cgb.vbk = value & 0x01;
          return;
        case 0xff51:
          if (cgbMode) cgb.vramDma.source = (value << 8) | (cgb.vramDma.source & 0xf0);
          return;
        case 0xff52:
          if (cgbMode) cgb.vramDma.source = (cgb.vramDma.source & 0xff00) | (value & 0xf0);
          return;
        case 0xff53:
          if (cgbMode) {
            // only bits 4-0 select the vram destination, but the
            // full written byte lives in the destination counter:
            // its upper bits decide whether a long transfer wraps
            // inside vram or aborts on 16-bit counter overflow.
            cgb.vramDma.destinationCounter = (value << 8)
              | (cgb.vramDma.destinationCounter & 0xf0);
            cgb.vramDma.destination = 0x8000 | ((value & 0x1f) << 8)
              | (cgb.vramDma.destination & 0xf0);
          }
          return;
        case 0xff54:
          if (cgbMode) {
            cgb.vramDma.destinationCounter = (cgb.vramDma.destinationCounter & 0xff00)
              | (value & 0xf0);
            cgb.vramDma.destination = (cgb.vramDma.destination & 0xff00) | (value & 0xf0);
          }
          return;
        case 0xff55:
          if (cgbMode) this.writeVramDmaControl(value);
          return;
        case 0xff56:
          if (cgbMode) cgb.rpStored = value & 0x41;
          return;
        case 0xff68:
          if (cgbMode) {
            cgb.bcpsIndex = value & 0x3f;
            cgb.bcpsAutoIncrement = (value & 0x80) !== 0;
          }
          return;
        case 0xff69:
          if (cgbMode) this.paletteDataWrite(false, value);
          return;
        case 0xff6a:
          if (cgbMode) {
            cgb.ocpsIndex = value & 0x3f;
            cgb.ocpsAutoIncrement = (value & 0x80) !== 0;
          }
          return;
        case 0xff6b:
          if (cgbMode) this.paletteDataWrite(true, value);
          return;
        case 0xff6c: return; // opri read-only, mode-derived
        case 0xff70:
          if (cgbMode) cgb.svbk = value & 0x07;
          return;
        case 0xff72: cgb.undocumented72 = value; return;
        case 0xff73: cgb.undocumented73 = value; return;
        case 0xff74:
          if (cgbMode) cgb.undocumented74 = value;
          return;
        case 0xff75: cgb.undocumented75 = value & 0x70; return;
        case 0xff76: case 0xff77: return; // pcm read-only
        default: break;
      }
      if (cgbMode && (address === 0xff47 || address === 0xff48 || address === 0xff49)) {
        return;
      }
    }
    switch (address) {
      case 0xff00:
        io.joypadSelect = value & 0x30;
        this.evaluateJoypadEdges();
        return;
      case 0xff01:
        io.sb = value;
        return;
      case 0xff02: {
        const wasActive = state.serial.active;
        const wasInternal = (io.scBits & 0x01) !== 0;
        const internal = (value & 0x01) !== 0;
        io.scBits = value & (this.isCgbMode ? 0x83 : 0x81);
        if ((value & 0x80) === 0) {
          // cancel: silent, no completion, no interrupt, sb keeps its
          // partially shifted value.
          state.serial = {
            active: false, bitsRemaining: 0, phaseT: 0, clockSource: false,
          };
        } else if (!wasActive) {
          // arm. the write lands in the writing instruction's
          // last m-cycle; phase starts one m-cycle negative so
          // the first pulse lands 512 t-cycles after that
          // instruction ends (start-relative declared model).
          state.serial = {
            active: true,
            bitsRemaining: 8,
            phaseT: internal && this.executingInstruction ? -this.dotsPerM() : 0,
            clockSource: internal,
          };
        } else if (internal === wasInternal) {
          // rewrite with the same clock selection: no-op, schedule
          // and bits-remaining preserved.
        } else if (internal) {
          // external to internal: become a clock source from this
          // write, preserving bits-remaining. a coupled session may
          // demote this endpoint if the partner already clocks.
          state.serial.clockSource = true;
          state.serial.phaseT = this.executingInstruction ? -this.dotsPerM() : 0;
        } else {
          // internal to external: stop generating pulses, keep the
          // remaining count as a waiting slave.
          state.serial.clockSource = false;
          state.serial.phaseT = 0;
        }
        return;
      }
      case 0xff04:
        this.resetDivider();
        return;
      case 0xff05:
        // the overflow edge lands in advanceOneM, so at write
        // time a pending overflow with more than one m-cycle
        // remaining is cycle A (tima reads 00): the write acts
        // as if the overflow never happened, cancelling the
        // reload and the interrupt. one m-cycle remaining is
        // cycle B, the reload cycle: the write is ignored and
        // tima takes tma as the cycle advances.
        if (state.timerOverflowPending
          && state.timerOverflowRemainingT > 4) {
          state.tima = value;
          state.timerOverflowPending = false;
          state.timerOverflowRemainingT = 0;
        } else if (!state.timerOverflowPending) {
          state.tima = value;
        }
        return;
      case 0xff06:
        io.tma = value;
        return;
      case 0xff07: {
        const wasHigh = this.timerSignalHigh();
        io.tac = value & 0x07;
        if (wasHigh && !this.timerSignalHigh()) this.incrementTima();
        return;
      }
      case 0xff0f:
        state.ifBits = value & 0x1f;
        return;
      case 0xff40:
        this.writeLcdc(value);
        this.rerenderMode3Tail();
        return;
      case 0xff41:
        if (!this.isColor && state.lcdOn
          && (state.mode !== 3 || state.statCoincidence)) {
          // dmg stat write quirk: the write behaves as if ff
          // were written for one m-cycle, then the written
          // value; a rising edge in between requests the
          // interrupt. absent on gbc, including dmg mode.
          io.statEnable = 0x78;
          this.evaluateStatLine();
        }
        io.statEnable = value & 0x78;
        this.evaluateStatLine();
        return;
      case 0xff42: io.scy = value; this.rerenderMode3Tail(); return;
      case 0xff43: io.scx = value; this.rerenderMode3Tail(); return;
      case 0xff44: return;
      case 0xff45:
        io.lyc = value;
        this.evaluateStatLine();
        return;
      case 0xff46:
        io.dmaLast = value;
        state.dma = {
          active: true,
          sourceBase: value,
          nextIndex: 0,
          // the write lands in the writing instruction's last
          // m-cycle (m-cycle 0 of the transfer); nothing moves
          // in m-cycle 1 and the first byte moves in m-cycle 2.
          startDelayM: 2,
        };
        return;
      case 0xff47: if (io.bgp !== value) { io.bgp = value; this.recolorMode3Tail(); } return;
      case 0xff48: if (io.obp0 !== value) { io.obp0 = value; this.recolorMode3Tail(); } return;
      case 0xff49: if (io.obp1 !== value) { io.obp1 = value; this.recolorMode3Tail(); } return;
      case 0xff4a: io.wy = value; this.rerenderMode3Tail(); return;
      case 0xff4b: io.wx = value; this.rerenderMode3Tail(); return;
      case 0xff26:
        this.writeAudioPower(value);
        return;
      default: break;
    }
    if (address >= 0xff30 && address <= 0xff3f) {
      state.audio.waveRam[address - 0xff30] = value;
      return;
    }
    const audioField = GAMEBOY_AUDIO_IO_FIELDS[address];
    if (audioField !== undefined) {
      this.writeAudioRegister(audioField, value);
    }
  }

  // mode 3 end dot for the current line, captured when mode 3
  // begins: 80 dots oam scan + 172 base drawing + scx fine-scroll
  // discard + 6 when the window activates + 6..11 per object
  // fetched on the line. the object wait depends on where the
  // object's leftmost pixel falls inside its background/window
  // tile; only the first object in a tile pays the wait, later
  // objects in the same tile pay the flat 6-dot fetch. objects
  // are considered leftmost first, oam order breaking ties, and
  // only the first 10 overlapping the line are fetched. on the
  // color machine object fetches (and their penalties) happen
  // even with lcdc bit 1 clear; the dmg honors the bit.
  mode3EndDotForLine() {
    const state = this.state;
    const io = state.io;
    let end = 252 + (io.scx & 7);
    const cgbMode = this.isColor && state.cgb.mode === 'cgb';
    const bgEnabled = cgbMode || (io.lcdc & 0x01) !== 0;
    const windowActive = bgEnabled && (io.lcdc & 0x20) !== 0
      && state.windowYCondition && io.wx <= 166;
    if (windowActive) end += 6;
    if ((io.lcdc & 0x02) !== 0 || this.isColor) {
      const spriteHeight = (io.lcdc & 0x04) !== 0 ? 16 : 8;
      const selected = [];
      for (let index = 0; index < 40 && selected.length < 10; index += 1) {
        const spriteY = state.oam[index * 4] - 16;
        if (state.ly >= spriteY && state.ly < spriteY + spriteHeight) {
          selected.push(index);
        }
      }
      selected.sort((left, right) => (state.oam[left * 4 + 1] - state.oam[right * 4 + 1])
        || (left - right));
      const windowStartX = io.wx - 7;
      const seenTiles = new Set();
      for (const index of selected) {
        const oamX = state.oam[index * 4 + 1];
        if (oamX >= 168) continue; // wholly right of the screen: never fetched
        if (oamX === 0) {
          end += seenTiles.has('x0') ? 6 : 11;
          seenTiles.add('x0');
          continue;
        }
        const pixel = oamX - 8;
        let tileKey;
        let positionInTile;
        if (windowActive && pixel >= windowStartX) {
          tileKey = `w${Math.floor((pixel - windowStartX) / 8)}`;
          positionInTile = (pixel - windowStartX) & 7;
        } else {
          tileKey = `b${(((pixel + io.scx) & 0xff) >> 3)}`;
          positionInTile = (pixel + io.scx) & 7;
        }
        end += 6;
        if (!seenTiles.has(tileKey)) {
          seenTiles.add(tileKey);
          end += Math.max(0, 7 - positionInTile - 2);
        }
      }
    }
    return end;
  }

  captureMode3Timing() {
    this.state.mode3FirstPixelDot = 92 + (this.state.io.scx & 7);
    this.state.mode3EndDot = this.mode3EndDotForLine();
  }

  // a picture register write during mode 3 affects the pixels
  // not yet output: pixel x leaves the ppu at dot
  // 92 + (scx mod 8) + x plus any fetch stalls before it; the
  // tail model uses the captured first-pixel dot and ignores
  // stall placement within the line. re-render the tail of the
  // line with the new register values; earlier pixels keep
  // what they were output with.
  mode3TailFromX() {
    const state = this.state;
    if (!state.lcdOn || state.mode !== 3 || state.ly >= 144) return 160;
    const firstPixelDot = state.mode3FirstPixelDot ?? (state.mode3EndDot - 160);
    return Math.max(0, Math.min(160, state.dot - firstPixelDot));
  }

  rerenderMode3Tail() {
    const fromX = this.mode3TailFromX();
    if (fromX < 160) this.renderScanline(fromX);
  }

  // palette-only writes recolor the tail from the line's cached
  // bg colors and sprite winners; the underlying pixels do not
  // change, only the shade mapping applied at output.
  recolorMode3Tail() {
    const state = this.state;
    const io = state.io;
    const fromX = this.mode3TailFromX();
    if (fromX >= 160 || this.renderBgColors === undefined) return;
    const ly = state.ly;
    const cgbMode = this.isColor && state.cgb.mode === 'cgb';
    const bgEnabled = cgbMode || (io.lcdc & 0x01) !== 0;
    for (let x = fromX; x < 160; x += 1) {
      const color = this.renderBgColors[x];
      if (!this.isColor) {
        state.framePixels[ly * 160 + x] = bgEnabled
          ? (io.bgp >> (color * 2)) & 3 : 0;
      } else if (!bgEnabled) {
        state.framePixels[ly * 160 + x] = 0x7fff;
      } else if (!cgbMode) {
        const shade = (io.bgp >> (color * 2)) & 3;
        state.framePixels[ly * 160 + x] = this.paletteColor(false, 0, shade);
      }
      // cgb-mode bg pixels come from palette ram, not bgp; only
      // the sprite layer below can change on a palette write.
      const winner = this.renderWinners[x];
      if (winner === -1 || (io.lcdc & 0x02) === 0) continue;
      const attributes = winner & 0xff;
      const spriteColor = (winner >> 8) & 3;
      if (!this.isColor) {
        if ((attributes & 0x80) !== 0 && color !== 0) continue;
        const palette = (attributes & 0x10) !== 0 ? io.obp1 : io.obp0;
        state.framePixels[ly * 160 + x] = (palette >> (spriteColor * 2)) & 3;
      } else if (!cgbMode) {
        if (bgEnabled && (attributes & 0x80) !== 0 && color !== 0) continue;
        const palette = (attributes & 0x10) !== 0 ? io.obp1 : io.obp0;
        const shade = (palette >> (spriteColor * 2)) & 3;
        const assigned = (attributes & 0x10) !== 0 ? 1 : 0;
        state.framePixels[ly * 160 + x] = this.paletteColor(true, assigned, shade);
      }
    }
  }

  writeLcdc(value) {
    const state = this.state;
    const wasOn = state.lcdOn;
    // on gbc, clearing the window enable bit resets the window
    // y condition for the rest of the frame (pan docs window).
    if (this.isColor && (state.io.lcdc & 0x20) !== 0 && (value & 0x20) === 0) {
      state.windowYCondition = false;
    }
    state.io.lcdc = value;
    state.lcdOn = (value & 0x80) !== 0;
    if (wasOn && !state.lcdOn) {
      state.ly = 0;
      state.windowDrawnThisLine = false;
      state.framePixels.fill(this.isColor ? 0x7fff : 0);
      this.refreshMode();
      this.evaluateStatLine();
    } else if (!wasOn && state.lcdOn) {
      state.ly = 0;
      state.dot = 0;
      // the first line after lcd enable reports mode 0 for its
      // first 80 dots instead of oam scan.
      state.lcdStartup = true;
      state.windowLineCounter = 0;
      state.windowDrawnThisLine = false;
      state.windowYCondition = state.io.wy === 0;
      this.captureMode3Timing();
      state.framePixels.fill(this.isColor ? 0x7fff : 0);
      this.refreshMode();
      this.evaluateStatLine();
    }
  }

  // ---- timers -------------------------------------------------------

  timerSignalHigh() {
    const tac = this.state.io.tac;
    if ((tac & 0x04) === 0) return false;
    return ((this.state.divider >> GAMEBOY_TIMER_BITS[tac & 0x03]) & 1) === 1;
  }

  incrementTima() {
    const state = this.state;
    if (state.tima === 0xff) {
      state.tima = 0;
      state.timerOverflowPending = true;
      state.timerOverflowRemainingT = 8;
    } else {
      state.tima += 1;
    }
  }

  resetDivider() {
    const state = this.state;
    if (this.timerSignalHigh()) this.incrementTima();
    if (state.audio.power
      && (state.divider & (this.doubleSpeed ? 0x2000 : 0x1000)) !== 0) {
      this.clockFrameSequencer();
    }
    state.divider = 0;
  }

  // ---- scanline rendering ------------------------------------------

  tileDataByte(tileIndex, row, highPlane, signedAddressing) {
    const state = this.state;
    let base;
    if (signedAddressing) {
      const signed = tileIndex > 127 ? tileIndex - 256 : tileIndex;
      base = 0x1000 + signed * 16;
    } else {
      base = tileIndex * 16;
    }
    return state.vram[base + row * 2 + (highPlane ? 1 : 0)];
  }

  paletteColor(objectPalettes, palette, entry) {
    const ram = objectPalettes
      ? this.state.cgb.objPaletteRam : this.state.cgb.bgPaletteRam;
    const offset = palette * 8 + entry * 2;
    return ram[offset] | (ram[offset + 1] << 8);
  }

  // color scanline: cgb mode uses tile attributes, palette ram, and
  // oam-order sprite priority with the lcdc bit 0 priority table;
  // compat mode is the dmg composition with shades mapped through
  // the assigned grayscale palettes and white forced when bg off.
  renderScanlineColor(fromX = 0) {
    const state = this.state;
    const io = state.io;
    const ly = state.ly;
    if (ly >= 144) return;
    const cgbMode = state.cgb.mode === 'cgb';
    const bgEnabled = cgbMode || (io.lcdc & 0x01) !== 0;
    const signedAddressing = (io.lcdc & 0x10) === 0;
    const bgMapBase = (io.lcdc & 0x08) !== 0 ? 0x1c00 : 0x1800;
    const windowMapBase = (io.lcdc & 0x40) !== 0 ? 0x1c00 : 0x1800;
    const windowActive = bgEnabled && (io.lcdc & 0x20) !== 0
      && state.windowYCondition && io.wx <= 166;
    const windowStartX = io.wx - 7;
    if (this.renderBgColors === undefined) {
      this.renderBgColors = new Uint8Array(160);
      this.renderBgPrio = new Uint8Array(160);
      this.renderWinners = new Int32Array(160);
    }
    const bgColors = this.renderBgColors;
    const bgPrio = this.renderBgPrio;
    let windowDrawn = fromX > 0 && windowActive && windowStartX < 160;

    for (let x = fromX; x < 160; x += 1) {
      let color = 0;
      let attribute = 0;
      if (bgEnabled) {
        let mapBase;
        let pixelX;
        let pixelY;
        if (windowActive && x >= windowStartX) {
          mapBase = windowMapBase;
          pixelX = x - windowStartX;
          pixelY = state.windowLineCounter;
          windowDrawn = true;
        } else {
          mapBase = bgMapBase;
          pixelX = (x + io.scx) & 0xff;
          pixelY = (ly + io.scy) & 0xff;
        }
        const cell = mapBase + (pixelY >> 3) * 32 + (pixelX >> 3);
        const tileIndex = state.vram[cell];
        attribute = cgbMode ? state.vram[8192 + cell] : 0;
        let row = pixelY & 7;
        if ((attribute & 0x40) !== 0) row = 7 - row;
        let column = pixelX & 7;
        if ((attribute & 0x20) !== 0) column = 7 - column;
        const bit = 7 - column;
        const bankBase = (attribute & 0x08) !== 0 ? 8192 : 0;
        let tileBase;
        if (signedAddressing) {
          const signed = tileIndex > 127 ? tileIndex - 256 : tileIndex;
          tileBase = 0x1000 + signed * 16;
        } else {
          tileBase = tileIndex * 16;
        }
        const low = (state.vram[bankBase + tileBase + row * 2] >> bit) & 1;
        const high = (state.vram[bankBase + tileBase + row * 2 + 1] >> bit) & 1;
        color = (high << 1) | low;
      }
      bgColors[x] = color;
      bgPrio[x] = (attribute & 0x80) !== 0 ? 1 : 0;
      if (!bgEnabled) {
        state.framePixels[ly * 160 + x] = 0x7fff;
      } else if (cgbMode) {
        state.framePixels[ly * 160 + x] = this.paletteColor(false, attribute & 0x07, color);
      } else {
        const shade = (io.bgp >> (color * 2)) & 3;
        state.framePixels[ly * 160 + x] = this.paletteColor(false, 0, shade);
      }
    }
    state.windowDrawnThisLine = fromX > 0 ? (state.windowDrawnThisLine || windowDrawn) : windowDrawn;

    if ((io.lcdc & 0x02) === 0) return;
    const spriteHeight = (io.lcdc & 0x04) !== 0 ? 16 : 8;
    const selected = [];
    for (let index = 0; index < 40 && selected.length < 10; index += 1) {
      const spriteY = state.oam[index * 4] - 16;
      if (ly >= spriteY && ly < spriteY + spriteHeight) {
        selected.push(index);
      }
    }
    const winners = this.renderWinners.fill(-1);
    for (const index of selected) {
      const oamY = state.oam[index * 4];
      const oamX = state.oam[index * 4 + 1];
      const tile = state.oam[index * 4 + 2];
      const attributes = state.oam[index * 4 + 3];
      let rowInSprite = ly - (oamY - 16);
      if ((attributes & 0x40) !== 0) rowInSprite = spriteHeight - 1 - rowInSprite;
      let tileIndex;
      let rowInTile;
      if (spriteHeight === 16) {
        tileIndex = (tile & 0xfe) + (rowInSprite >= 8 ? 1 : 0);
        rowInTile = rowInSprite & 7;
      } else {
        tileIndex = tile;
        rowInTile = rowInSprite;
      }
      const bankBase = cgbMode && (attributes & 0x08) !== 0 ? 8192 : 0;
      const lowByte = state.vram[bankBase + tileIndex * 16 + rowInTile * 2];
      const highByte = state.vram[bankBase + tileIndex * 16 + rowInTile * 2 + 1];
      for (let column = 0; column < 8; column += 1) {
        const screenX = oamX - 8 + column;
        if (screenX < 0 || screenX >= 160) continue;
        const bit = (attributes & 0x20) !== 0 ? column : 7 - column;
        const color = (((highByte >> bit) & 1) << 1) | ((lowByte >> bit) & 1);
        if (color === 0) continue;
        const existing = winners[screenX];
        // cgb: earliest oam entry wins. compat: smallest x wins,
        // oam order breaks ties.
        if (existing === -1 || (!cgbMode && oamX < (existing >> 10))) {
          winners[screenX] = (oamX << 10) | (color << 8) | attributes;
        }
      }
    }
    for (let x = fromX; x < 160; x += 1) {
      const winner = winners[x];
      if (winner === -1) continue;
      const attributes = winner & 0xff;
      const color = (winner >> 8) & 3;
      if (cgbMode) {
        if ((io.lcdc & 0x01) !== 0 && bgColors[x] !== 0
          && (bgPrio[x] === 1 || (attributes & 0x80) !== 0)) {
          continue;
        }
        state.framePixels[ly * 160 + x] = this.paletteColor(true, attributes & 0x07, color);
      } else {
        if (bgEnabled && (attributes & 0x80) !== 0 && bgColors[x] !== 0) continue;
        const palette = (attributes & 0x10) !== 0 ? io.obp1 : io.obp0;
        const shade = (palette >> (color * 2)) & 3;
        const assigned = (attributes & 0x10) !== 0 ? 1 : 0;
        state.framePixels[ly * 160 + x] = this.paletteColor(true, assigned, shade);
      }
    }
  }

  renderScanline(fromX = 0) {
    if (this.isColor) {
      this.renderScanlineColor(fromX);
      return;
    }
    const state = this.state;
    const io = state.io;
    const ly = state.ly;
    if (ly >= 144) return;
    const bgEnabled = (io.lcdc & 0x01) !== 0;
    const signedAddressing = (io.lcdc & 0x10) === 0;
    const bgMapBase = (io.lcdc & 0x08) !== 0 ? 0x1c00 : 0x1800;
    const windowMapBase = (io.lcdc & 0x40) !== 0 ? 0x1c00 : 0x1800;
    const windowActive = bgEnabled && (io.lcdc & 0x20) !== 0
      && state.windowYCondition && io.wx <= 166;
    const windowStartX = io.wx - 7;
    if (this.renderBgColors === undefined) {
      this.renderBgColors = new Uint8Array(160);
      this.renderWinners = new Int32Array(160);
    }
    const bgColors = this.renderBgColors;
    let windowDrawn = fromX > 0 && windowActive && windowStartX < 160;

    for (let x = fromX; x < 160; x += 1) {
      let color = 0;
      if (bgEnabled) {
        let mapBase;
        let pixelX;
        let pixelY;
        if (windowActive && x >= windowStartX) {
          mapBase = windowMapBase;
          pixelX = x - windowStartX;
          pixelY = state.windowLineCounter;
          windowDrawn = true;
        } else {
          mapBase = bgMapBase;
          pixelX = (x + io.scx) & 0xff;
          pixelY = (ly + io.scy) & 0xff;
        }
        const tileIndex = state.vram[mapBase + (pixelY >> 3) * 32 + (pixelX >> 3)];
        const row = pixelY & 7;
        const bit = 7 - (pixelX & 7);
        const low = (this.tileDataByte(tileIndex, row, false, signedAddressing) >> bit) & 1;
        const high = (this.tileDataByte(tileIndex, row, true, signedAddressing) >> bit) & 1;
        color = (high << 1) | low;
      }
      bgColors[x] = color;
      state.framePixels[ly * 160 + x] = bgEnabled
        ? (io.bgp >> (color * 2)) & 3
        : 0;
    }
    state.windowDrawnThisLine = fromX > 0 ? (state.windowDrawnThisLine || windowDrawn) : windowDrawn;

    if ((io.lcdc & 0x02) === 0) return;
    const spriteHeight = (io.lcdc & 0x04) !== 0 ? 16 : 8;
    const selected = [];
    for (let index = 0; index < 40 && selected.length < 10; index += 1) {
      const spriteY = state.oam[index * 4] - 16;
      if (ly >= spriteY && ly < spriteY + spriteHeight) {
        selected.push(index);
      }
    }
    // per-pixel winner: smallest x value, ties to the earlier entry.
    // packed as oamX << 10 | color << 8 | attributes, -1 for none.
    const winners = this.renderWinners.fill(-1);
    for (const index of selected) {
      const oamY = state.oam[index * 4];
      const oamX = state.oam[index * 4 + 1];
      const tile = state.oam[index * 4 + 2];
      const attributes = state.oam[index * 4 + 3];
      let rowInSprite = ly - (oamY - 16);
      if ((attributes & 0x40) !== 0) rowInSprite = spriteHeight - 1 - rowInSprite;
      let tileIndex;
      let rowInTile;
      if (spriteHeight === 16) {
        tileIndex = (tile & 0xfe) + (rowInSprite >= 8 ? 1 : 0);
        rowInTile = rowInSprite & 7;
      } else {
        tileIndex = tile;
        rowInTile = rowInSprite;
      }
      const lowByte = state.vram[tileIndex * 16 + rowInTile * 2];
      const highByte = state.vram[tileIndex * 16 + rowInTile * 2 + 1];
      for (let column = 0; column < 8; column += 1) {
        const screenX = oamX - 8 + column;
        if (screenX < 0 || screenX >= 160) continue;
        const bit = (attributes & 0x20) !== 0 ? column : 7 - column;
        const color = (((highByte >> bit) & 1) << 1) | ((lowByte >> bit) & 1);
        if (color === 0) continue;
        const existing = winners[screenX];
        if (existing === -1 || oamX < (existing >> 10)) {
          winners[screenX] = (oamX << 10) | (color << 8) | attributes;
        }
      }
    }
    for (let x = fromX; x < 160; x += 1) {
      const winner = winners[x];
      if (winner === -1) continue;
      const attributes = winner & 0xff;
      if ((attributes & 0x80) !== 0 && bgColors[x] !== 0) continue;
      const palette = (attributes & 0x10) !== 0 ? io.obp1 : io.obp0;
      state.framePixels[ly * 160 + x] = (palette >> (((winner >> 8) & 3) * 2)) & 3;
    }
  }

  // ---- audio --------------------------------------------------------

  audioChannel(index) {
    const audio = this.state.audio;
    return [audio.ch1, audio.ch2, audio.ch3, audio.ch4][index];
  }

  audioFrequency(index) {
    const io = this.state.io;
    if (index === 0) return ((io.nr14 & 0x07) << 8) | io.nr13;
    if (index === 1) return ((io.nr24 & 0x07) << 8) | io.nr23;
    return ((io.nr34 & 0x07) << 8) | io.nr33;
  }

  setAudioFrequency(index, frequency) {
    const io = this.state.io;
    if (index === 0) {
      io.nr13 = frequency & 0xff;
      io.nr14 = (io.nr14 & 0x40) | ((frequency >> 8) & 0x07);
    } else if (index === 1) {
      io.nr23 = frequency & 0xff;
      io.nr24 = (io.nr24 & 0x40) | ((frequency >> 8) & 0x07);
    }
  }

  audioLengthEnabled(index) {
    const io = this.state.io;
    const field = ['nr14', 'nr24', 'nr34', 'nr44'][index];
    return (io[field] & 0x40) !== 0;
  }

  clockAudioLength(index) {
    const channel = this.audioChannel(index);
    if (channel.lengthCounter > 0) {
      channel.lengthCounter -= 1;
      if (channel.lengthCounter === 0) channel.active = false;
    }
  }

  clockAudioEnvelope(index) {
    const io = this.state.io;
    const field = ['nr12', 'nr22', null, 'nr42'][index];
    if (field === null) return;
    const period = io[field] & 0x07;
    if (period === 0) return;
    const channel = this.audioChannel(index);
    channel.envelopeTimer -= 1;
    if (channel.envelopeTimer <= 0) {
      channel.envelopeTimer = period;
      if ((io[field] & 0x08) !== 0) {
        channel.envelopeVolume = Math.min(15, channel.envelopeVolume + 1);
      } else {
        channel.envelopeVolume = Math.max(0, channel.envelopeVolume - 1);
      }
    }
  }

  sweepCalculate() {
    const io = this.state.io;
    const channel = this.state.audio.ch1;
    const shift = io.nr10 & 0x07;
    const delta = channel.sweepShadowFrequency >> shift;
    const negate = (io.nr10 & 0x08) !== 0;
    if (negate) channel.sweepNegateUsed = true;
    return negate
      ? channel.sweepShadowFrequency - delta
      : channel.sweepShadowFrequency + delta;
  }

  clockAudioSweep() {
    const io = this.state.io;
    const channel = this.state.audio.ch1;
    const period = (io.nr10 >> 4) & 0x07;
    if (!channel.sweepEnabled || period === 0) return;
    channel.sweepTimer -= 1;
    if (channel.sweepTimer > 0) return;
    channel.sweepTimer = period;
    const shift = io.nr10 & 0x07;
    if (shift === 0) return;
    const next = this.sweepCalculate();
    if (next > 2047) {
      channel.active = false;
      return;
    }
    channel.sweepShadowFrequency = next;
    this.setAudioFrequency(0, next);
    if (this.sweepCalculate() > 2047) {
      channel.active = false;
    }
  }

  clockFrameSequencer() {
    const audio = this.state.audio;
    const step = audio.frameSequencerStep;
    if (step % 2 === 0) {
      for (let index = 0; index < 4; index += 1) {
        if (this.audioLengthEnabled(index)) this.clockAudioLength(index);
      }
    }
    if (step === 2 || step === 6) this.clockAudioSweep();
    if (step === 7) {
      this.clockAudioEnvelope(0);
      this.clockAudioEnvelope(1);
      this.clockAudioEnvelope(3);
    }
    audio.frameSequencerStep = (step + 1) & 7;
  }

  triggerAudioChannel(index) {
    const state = this.state;
    const io = state.io;
    const channel = this.audioChannel(index);
    const lengthMax = index === 2 ? 256 : 64;
    const lengthEnabled = this.audioLengthEnabled(index);
    const nextStepOdd = state.audio.frameSequencerStep % 2 === 1;
    if (channel.lengthCounter === 0) {
      channel.lengthCounter = lengthMax;
      if (lengthEnabled && nextStepOdd) channel.lengthCounter -= 1;
    }
    const envelopeField = ['nr12', 'nr22', null, 'nr42'][index];
    if (envelopeField !== null) {
      channel.envelopeVolume = (io[envelopeField] >> 4) & 0x0f;
      const period = io[envelopeField] & 0x07;
      channel.envelopeTimer = period === 0 ? 8 : period;
    }
    if (index === 0 || index === 1) {
      channel.timerCountdownT = (2048 - this.audioFrequency(index)) * 4;
    } else if (index === 2) {
      channel.samplePosition = 0;
      channel.timerCountdownT = (2048 - this.audioFrequency(2)) * 2;
    } else {
      channel.lfsr = 0x7fff;
      channel.timerCountdownT = this.noisePeriodT();
    }
    channel.active = gameboyChannelDacOn(io, index);
    if (index === 0) {
      const period = (io.nr10 >> 4) & 0x07;
      const shift = io.nr10 & 0x07;
      channel.sweepShadowFrequency = this.audioFrequency(0);
      channel.sweepTimer = period === 0 ? 8 : period;
      channel.sweepEnabled = period !== 0 || shift !== 0;
      channel.sweepNegateUsed = false;
      if (shift !== 0 && this.sweepCalculate() > 2047) {
        channel.active = false;
      }
    }
  }

  noisePeriodT() {
    const io = this.state.io;
    const divisor = GAMEBOY_NOISE_DIVISORS[io.nr43 & 0x07];
    return divisor << ((io.nr43 >> 4) & 0x0f);
  }

  writeAudioPower(value) {
    const state = this.state;
    const audio = state.audio;
    if ((value & 0x80) === 0) {
      audio.power = false;
      for (const field of Object.keys(GAMEBOY_AUDIO_READ_MASKS)) {
        state.io[field] = 0;
      }
      audio.ch1.active = false;
      audio.ch2.active = false;
      audio.ch3.active = false;
      audio.ch4.active = false;
    } else if (!audio.power) {
      audio.power = true;
      audio.frameSequencerStep = 0;
    }
  }

  writeAudioRegister(field, value) {
    const state = this.state;
    const io = state.io;
    const audio = state.audio;
    const lengthLoadFields = { nr11: 0, nr21: 1, nr31: 2, nr41: 3 };
    if (!audio.power) {
      // only length load fields remain writable while powered off.
      if (field in lengthLoadFields) {
        const index = lengthLoadFields[field];
        if (field === 'nr31') {
          io.nr31 = value;
          audio.ch3.lengthCounter = 256 - value;
        } else {
          io[field] = value & 0x3f;
          this.audioChannel(index).lengthCounter = 64 - (value & 0x3f);
        }
      }
      return;
    }
    switch (field) {
      case 'nr10': {
        const wasNegate = (io.nr10 & 0x08) !== 0;
        io.nr10 = value & 0x7f;
        if (wasNegate && (value & 0x08) === 0 && audio.ch1.sweepNegateUsed) {
          audio.ch1.active = false;
        }
        return;
      }
      case 'nr11':
        io.nr11 = value;
        audio.ch1.lengthCounter = 64 - (value & 0x3f);
        return;
      case 'nr21':
        io.nr21 = value;
        audio.ch2.lengthCounter = 64 - (value & 0x3f);
        return;
      case 'nr31':
        io.nr31 = value;
        audio.ch3.lengthCounter = 256 - value;
        return;
      case 'nr41':
        io.nr41 = value & 0x3f;
        audio.ch4.lengthCounter = 64 - (value & 0x3f);
        return;
      case 'nr12':
        io.nr12 = value;
        if (!gameboyChannelDacOn(io, 0)) audio.ch1.active = false;
        return;
      case 'nr22':
        io.nr22 = value;
        if (!gameboyChannelDacOn(io, 1)) audio.ch2.active = false;
        return;
      case 'nr42':
        io.nr42 = value;
        if (!gameboyChannelDacOn(io, 3)) audio.ch4.active = false;
        return;
      case 'nr30':
        io.nr30 = value & 0x80;
        if (!gameboyChannelDacOn(io, 2)) audio.ch3.active = false;
        return;
      case 'nr32':
        io.nr32 = value & 0x60;
        return;
      case 'nr14': case 'nr24': case 'nr34': case 'nr44': {
        const index = { nr14: 0, nr24: 1, nr34: 2, nr44: 3 }[field];
        const wasLengthEnabled = (io[field] & 0x40) !== 0;
        io[field] = value & (field === 'nr44' ? 0x40 : 0x47);
        const lengthEnabled = (value & 0x40) !== 0;
        const trigger = (value & 0x80) !== 0;
        if (trigger) {
          // enabling length on an odd next step is folded into the
          // trigger reload rule when the counter was zero; when it
          // was nonzero the extra clock still applies.
          const counterWasZero = this.audioChannel(index).lengthCounter === 0;
          this.triggerAudioChannel(index);
          if (!counterWasZero && lengthEnabled && !wasLengthEnabled
            && audio.frameSequencerStep % 2 === 1) {
            this.clockAudioLength(index);
          }
        } else if (lengthEnabled && !wasLengthEnabled
          && audio.frameSequencerStep % 2 === 1) {
          this.clockAudioLength(index);
        }
        return;
      }
      default:
        io[field] = value;
    }
  }

  channelAmplitude(index) {
    const state = this.state;
    const io = state.io;
    const channel = this.audioChannel(index);
    if (!state.audio.power || !channel.active || !gameboyChannelDacOn(io, index)) {
      return 0;
    }
    if (index === 0 || index === 1) {
      const duty = (io[index === 0 ? 'nr11' : 'nr21'] >> 6) & 0x03;
      return GAMEBOY_DUTY_PATTERNS[duty][channel.dutyPosition]
        ? channel.envelopeVolume : 0;
    }
    if (index === 2) {
      const level = (io.nr32 >> 5) & 0x03;
      if (level === 0) return 0;
      const byte = state.audio.waveRam[channel.samplePosition >> 1];
      const sample = (channel.samplePosition & 1) === 0
        ? (byte >> 4) & 0x0f : byte & 0x0f;
      return sample >> (level - 1);
    }
    return (channel.lfsr & 1) === 0 ? channel.envelopeVolume : 0;
  }

  // interval-averaged (box-filtered) sampling under the declared
  // centered-unipolar-v1 mapping. point sampling aliased ultrasonic
  // channel content (square/wave/noise clocks above the 48khz
  // nyquist) to a constant full-amplitude high whine — oz
  // 2027-01-01, crystalis gbc. instead the instantaneous mixed
  // value is integrated over each sample interval: per side we
  // accumulate sum(amplitude) * (volume + 1) * dots and the dots a
  // routed dac was on, both integers, so the filter state is exact
  // and snapshot-carried. emitted sample per side =
  //   (2 / (60 * 8)) * accum / dots - dacDots / dots
  // which is the time average of ((sum / 60) * ((vol + 1) / 8)) * 2
  // - 1 over dac-on time and 0 over dac-off time.
  accumulateAudio(dots) {
    const state = this.state;
    const io = state.io;
    const audio = state.audio;
    audio.sampleAccumDots += dots;
    if (!audio.power) return;
    let leftSum = 0;
    let rightSum = 0;
    let leftDac = false;
    let rightDac = false;
    for (let index = 0; index < 4; index += 1) {
      const amplitude = this.channelAmplitude(index);
      const dacOn = gameboyChannelDacOn(io, index);
      if ((io.nr51 >> (index + 4)) & 1) {
        leftSum += amplitude;
        if (dacOn) leftDac = true;
      }
      if ((io.nr51 >> index) & 1) {
        rightSum += amplitude;
        if (dacOn) rightDac = true;
      }
    }
    if (leftDac) {
      audio.sampleAccumLeft += leftSum * (((io.nr50 >> 4) & 0x07) + 1) * dots;
      audio.sampleDacDotsLeft += dots;
    }
    if (rightDac) {
      audio.sampleAccumRight += rightSum * ((io.nr50 & 0x07) + 1) * dots;
      audio.sampleDacDotsRight += dots;
    }
  }

  emitAudioSample(sampleSink) {
    const audio = this.state.audio;
    const dots = audio.sampleAccumDots;
    if (dots === 0) {
      sampleSink.push(0, 0);
      return;
    }
    const left = (2 / (60 * 8)) * (audio.sampleAccumLeft / dots)
      - audio.sampleDacDotsLeft / dots;
    const right = (2 / (60 * 8)) * (audio.sampleAccumRight / dots)
      - audio.sampleDacDotsRight / dots;
    audio.sampleAccumLeft = 0;
    audio.sampleAccumRight = 0;
    audio.sampleDacDotsLeft = 0;
    audio.sampleDacDotsRight = 0;
    audio.sampleAccumDots = 0;
    sampleSink.push(left, right);
  }

  resetAudioAccumulator() {
    const audio = this.state.audio;
    audio.sampleAccumLeft = 0;
    audio.sampleAccumRight = 0;
    audio.sampleDacDotsLeft = 0;
    audio.sampleDacDotsRight = 0;
    audio.sampleAccumDots = 0;
  }

  // dots until the next active channel timer event changes an
  // amplitude; integration segments split there so the average is
  // exact, not m-cycle-quantized.
  nextAudioEventDots() {
    const audio = this.state.audio;
    let next = Infinity;
    for (const channel of [audio.ch1, audio.ch2, audio.ch3, audio.ch4]) {
      if (channel.active) next = Math.min(next, channel.timerCountdownT);
    }
    return next === Infinity ? Infinity : Math.max(1, next);
  }

  advanceAudioTimers(dots = 4) {
    const state = this.state;
    const audio = state.audio;
    if (!audio.ch1.active && !audio.ch2.active
      && !audio.ch3.active && !audio.ch4.active) return;
    for (const index of [0, 1]) {
      const channel = this.audioChannel(index);
      if (!channel.active) continue;
      channel.timerCountdownT -= dots;
      while (channel.timerCountdownT <= 0) {
        channel.timerCountdownT += (2048 - this.audioFrequency(index)) * 4;
        channel.dutyPosition = (channel.dutyPosition + 1) & 7;
      }
    }
    if (audio.ch3.active) {
      audio.ch3.timerCountdownT -= dots;
      while (audio.ch3.timerCountdownT <= 0) {
        audio.ch3.timerCountdownT += (2048 - this.audioFrequency(2)) * 2;
        audio.ch3.samplePosition = (audio.ch3.samplePosition + 1) & 31;
      }
    }
    if (audio.ch4.active) {
      audio.ch4.timerCountdownT -= dots;
      while (audio.ch4.timerCountdownT <= 0) {
        audio.ch4.timerCountdownT += this.noisePeriodT();
        const feedback = (audio.ch4.lfsr & 1) ^ ((audio.ch4.lfsr >> 1) & 1);
        audio.ch4.lfsr = (audio.ch4.lfsr >> 1) | (feedback << 14);
        if ((state.io.nr43 & 0x08) !== 0) {
          audio.ch4.lfsr = (audio.ch4.lfsr & ~(1 << 6)) | (feedback << 6);
        }
      }
    }
  }

  // ---- subsystem advance -------------------------------------------
  // one m-cycle at a time. events inside the m-cycle are resolved in
  // an order that makes them observable correctly at instruction
  // boundaries: timer overflow reload, divider edges (timer and
  // audio sequencer), serial shift, dma byte, picture dot/mode/line,
  // audio channel timers, then sample capture.

  serialPeriodDots() {
    const fast = this.isCgbMode && (this.state.io.scBits & 0x02) !== 0;
    if (fast) return this.doubleSpeed ? 8 : 16;
    return this.doubleSpeed ? 256 : 512;
  }

  transferVramDmaBlock() {
    const state = this.state;
    const dma = state.cgb.vramDma;
    const bankBase = state.cgb.vbk * 8192;
    // gdma blindly attempts the copy even while the ppu is
    // reading vram; bytes landing in mode 3 fail like cpu
    // writes (per byte across the 32-dot block, so a block
    // straddling the mode 3 -> 0 boundary lands partially),
    // while source/destination/remaining still advance. an
    // hdma block is placed in hblank by construction, and a
    // latched block copied on wake lands whole rather than
    // silently losing data to the wake mode.
    for (let index = 0; index < 16; index += 1) {
      const byte = this.readMemoryAt((dma.source + index) & 0xffff, true);
      const byteDot = state.dot - 28 + index * 2;
      const writeBlocked = dma.mode === 'gdma' && state.lcdOn
        && state.ly < 144 && byteDot >= 80 && byteDot < state.mode3EndDot;
      if (!writeBlocked) {
        state.vram[bankBase + (dma.destination - 0x8000) + index] = byte;
      }
    }
    dma.source = (dma.source + 16) & 0xffff;
    dma.destinationCounter = (dma.destinationCounter + 16) & 0xffff;
    dma.destination = 0x8000 | ((dma.destination - 0x8000 + 16) & 0x1ff0);
    dma.remaining -= 1;
    if (dma.remaining > 0 && dma.destinationCounter === 0) {
      // the 16-bit destination counter overflowed: the transfer
      // aborts instead of wrapping inside vram. hdma3 values
      // whose upper bits keep the counter below overflow wrap
      // 0x9ff0 -> 0x8000 and continue.
      dma.remaining = 0;
      dma.active = false;
      dma.mode = 'gdma';
      dma.cancelledReadable = false;
      dma.blockHaltDots = 0;
    } else if (dma.remaining <= 0) {
      dma.remaining = 0;
      dma.active = false;
      dma.mode = 'gdma';
      dma.cancelledReadable = false;
      dma.blockHaltDots = 0;
    } else if (dma.mode === 'gdma') {
      dma.blockHaltDots = 32;
    } else {
      dma.blockHaltDots = 0;
    }
  }

  // kind: 'cpu' for an instruction/dispatch span (halts created by
  // that instruction do not consume during its own span), 'idle' for
  // stall/halt/stopped/straddle-fill m-cycles.
  advanceOneM(sampleSink, dots = this.dotsPerM(), kind = 'idle') {
    const state = this.state;
    const io = state.io;

    if (this.cartridge !== null && this.cartridge.controllerKind === 'MBC3') {
      this.advanceMbc3Rtc(dots);
    }

    // during the speed-switch pause div does not tick (and with
    // it the timer and the audio frame sequencer); the ppu and
    // audio channel timers keep running below.
    const speedSwitchStalled = this.isColor
      && state.cgb.speedSwitchStallDots > 0;
    if (!speedSwitchStalled && state.timerOverflowPending) {
      state.timerOverflowRemainingT -= 4;
      if (state.timerOverflowRemainingT <= 0) {
        state.timerOverflowPending = false;
        state.timerOverflowRemainingT = 0;
        state.tima = io.tma;
        state.ifBits |= 0x04;
      }
    }

    if (!speedSwitchStalled) {
      const oldDivider = state.divider;
      state.divider = (oldDivider + 4) & 0xffff;
      if ((io.tac & 0x04) !== 0) {
        const bit = GAMEBOY_TIMER_BITS[io.tac & 0x03];
        if (((oldDivider + 4) >> (bit + 1)) !== (oldDivider >> (bit + 1))) {
          this.incrementTima();
        }
      }
      const sequencerShift = this.doubleSpeed ? 14 : 13;
      if (state.audio.power
        && ((oldDivider + 4) >> sequencerShift) !== (oldDivider >> sequencerShift)) {
        this.clockFrameSequencer();
      }
    }

    if (state.serial.active && state.serial.clockSource) {
      state.serial.phaseT += dots;
      const period = this.serialPeriodDots();
      if (state.serial.phaseT >= period) {
        state.serial.phaseT -= period;
        if (this.linkCoupled) {
          // pulse due: pause the cooperative advance at this exact
          // m-cycle. the session samples both outgoing bits, then
          // applies the pulse to both endpoints; nothing shifts
          // here, so no substituted bit can leak in.
          this.linkPulseDue = true;
        } else {
          this.shiftSerialBit(1);
        }
      }
    }

    if (state.dma.active) {
      if (state.dma.startDelayM > 0) {
        state.dma.startDelayM -= 1;
      } else {
        state.oam[state.dma.nextIndex] = this.dmaSourceByte();
        state.dma.nextIndex += 1;
        if (state.dma.nextIndex >= 160) {
          state.dma.active = false;
          state.dma.nextIndex = 0;
        }
      }
    }

    if (this.isColor && kind !== 'cpu') {
      const cgb = state.cgb;
      if (cgb.speedSwitchStallDots > 0) {
        cgb.speedSwitchStallDots = Math.max(0, cgb.speedSwitchStallDots - dots);
      }
      const dma = cgb.vramDma;
      // vram dma transfers cannot occur while the cpu is halted,
      // stopped, or in the speed-switch pause; they resume when
      // the cpu does.
      if (!state.halted && !state.stopped && !speedSwitchStalled
        && dma.active && dma.blockHaltDots > 0) {
        dma.blockHaltDots -= dots;
        if (dma.blockHaltDots <= 0) {
          dma.blockHaltDots = 0;
          this.transferVramDmaBlock();
        }
      }
    }

    if (state.lcdOn) {
      const oldMode = state.mode;
      const oldLy = state.ly;
      const oldDot = state.dot;
      state.dot += dots;
      if (this.isCgbMode && state.ly < 144
        && oldDot < state.mode3EndDot && state.dot >= state.mode3EndDot) {
        const dma = state.cgb.vramDma;
        if (dma.active && dma.mode === 'hblank' && dma.blockHaltDots === 0) {
          dma.blockHaltDots = 32;
        }
      }
      if (state.ly < 144 && oldDot < 80 && state.dot >= 80) {
        this.captureMode3Timing();
        this.renderScanline();
      }
      if (state.dot >= 456) {
        state.dot -= 456;
        if (state.windowDrawnThisLine) {
          state.windowLineCounter = Math.min(144, state.windowLineCounter + 1);
          state.windowDrawnThisLine = false;
        }
        state.ly += 1;
        state.lcdStartup = false;
        if (state.ly === 144) {
          state.ifBits |= 0x01;
          state.windowYCondition = false;
        }
        if (state.ly > 153) {
          state.ly = 0;
          state.windowLineCounter = 0;
        }
        // window y condition: latched only when wy == ly at the
        // beginning of a scanline; a mid-frame wy write below
        // the current ly cannot summon the window this frame.
        if (state.ly < 144 && io.wy === state.ly) {
          state.windowYCondition = true;
        }
      }
      this.refreshMode();
      if (state.mode !== oldMode || state.ly !== oldLy
        || (oldLy === 153 && oldDot < 4 && state.dot >= 4)) {
        this.evaluateStatLine();
      }
    } else {
      state.dot = (state.dot + dots) % 456;
    }

    // audio timers and sample capture advance per dot, not per
    // m-cycle, so emitted samples are speed-independent in double
    // speed (an m-cycle is 2 dots there, 4 at normal speed).
    // batched in exact segments: advance to the dot where the next
    // sample falls due, capture, then the remainder — identical
    // sample stream, without 70k per-dot calls per quantum
    // (oz 2027-01-01 fixture eating cycles / beep gaps).
    let remainingDots = dots;
    while (remainingDots > 0) {
      const dotsToSample = Math.max(1, Math.ceil(
        (GAMEBOY_SYSTEM_CLOCK_HZ - state.audio.samplePhaseNumerator)
          / GAMEBOY_AUDIO_SAMPLE_RATE,
      ));
      const segment = Math.min(
        remainingDots, dotsToSample, this.nextAudioEventDots(),
      );
      // integrate the amplitude holding over [now, now + segment),
      // then advance timers across the event at its end.
      this.accumulateAudio(segment);
      this.advanceAudioTimers(segment);
      state.audio.samplePhaseNumerator += GAMEBOY_AUDIO_SAMPLE_RATE * segment;
      remainingDots -= segment;
      while (state.audio.samplePhaseNumerator >= GAMEBOY_SYSTEM_CLOCK_HZ) {
        state.audio.samplePhaseNumerator -= GAMEBOY_SYSTEM_CLOCK_HZ;
        if (sampleSink !== null) this.emitAudioSample(sampleSink);
        else this.resetAudioAccumulator();
      }
    }
  }

  advanceMCycles(count, sampleSink) {
    for (let index = 0; index < count; index += 1) {
      this.advanceOneM(sampleSink);
    }
  }

  // ---- link cable endpoint (declared capability) -------------------
  // the session (src/link.js) owns coupling policy: who clocks when
  // both endpoints select internal, pulse exchange, handshake pins.
  // the core owns endpoint behavior: arming, shifting, completion.

  shiftSerialBit(incomingBit) {
    const state = this.state;
    state.io.sb = ((state.io.sb << 1) | (incomingBit & 1)) & 0xff;
    state.serial.bitsRemaining -= 1;
    if (state.serial.bitsRemaining === 0) {
      state.serial = {
        active: false, bitsRemaining: 0, phaseT: 0, clockSource: false,
      };
      state.io.scBits &= ~0x80;
      state.ifBits |= 0x08;
      return true;
    }
    return false;
  }

  linkState() {
    const state = this.state;
    return {
      active: state.serial.active,
      bitsRemaining: state.serial.active ? state.serial.bitsRemaining : 0,
      phaseT: state.serial.active && state.serial.clockSource
        ? Math.max(0, state.serial.phaseT) : 0,
      clockSource: state.serial.active && state.serial.clockSource,
      internalClock: (state.io.scBits & 0x01) !== 0,
      sb: state.io.sb,
      sc: (this.isCgbMode ? 0x7c : 0x7e) | state.io.scBits,
      phaseDots: state.serial.active && state.serial.clockSource
        ? Math.max(0, state.serial.phaseT) : 0,
      periodDots: this.serialPeriodDots(),
      coupled: this.linkCoupled,
      pulseDue: this.linkPulseDue,
    };
  }

  // outgoing bit for a pulse: bit 7 of sb while participating, else
  // the declared not-ready model, a pulled-high 1 that leaves the
  // idle endpoint's sb untouched.
  linkOutgoingBit() {
    return this.state.serial.active ? (this.state.io.sb >> 7) & 1 : 1;
  }

  applyLinkPulse(incomingBit) {
    this.linkPulseDue = false;
    if (!this.state.serial.active || this.state.fault !== null) {
      return { participated: false, completed: false };
    }
    const completed = this.shiftSerialBit(incomingBit);
    return { participated: true, completed };
  }

  // session clock-source assignment for the both-internal declared
  // model and takeover after cancellation/completion/switch. taking
  // over restarts the pulse schedule from the assignment instant;
  // demotion zeroes the phase canonically.
  setLinkClockSource(isSource) {
    const serial = this.state.serial;
    if (!serial.active) return;
    if (isSource && (this.state.io.scBits & 0x01) === 0) return;
    if (serial.clockSource === isSource) return;
    serial.clockSource = isSource;
    serial.phaseT = 0;
    if (!isSource) this.linkPulseDue = false;
  }

  setLinkCoupled(coupled) {
    this.linkCoupled = Boolean(coupled);
    this.linkPulseDue = false;
    if (!this.linkCoupled) {
      // disconnect / lone continuation: an internal-clock endpoint
      // that was not clocking becomes its own source and completes
      // receiving 1 bits; an external endpoint stays pending.
      const serial = this.state.serial;
      if (serial.active && !serial.clockSource
        && (this.state.io.scBits & 0x01) !== 0) {
        serial.clockSource = true;
        serial.phaseT = 0;
      }
    }
  }

  // ---- cpu ----------------------------------------------------------

  pairValue(index) {
    const state = this.state;
    if (index === 0) return (state.b << 8) | state.c;
    if (index === 1) return (state.d << 8) | state.e;
    if (index === 2) return (state.h << 8) | state.l;
    return state.sp;
  }

  setPairValue(index, value) {
    const state = this.state;
    value &= 0xffff;
    if (index === 0) { state.b = value >> 8; state.c = value & 0xff; } else if (index === 1) { state.d = value >> 8; state.e = value & 0xff; } else if (index === 2) { state.h = value >> 8; state.l = value & 0xff; } else state.sp = value;
  }

  pair2Value(index) {
    const state = this.state;
    if (index === 3) return (state.a << 8) | (state.f & 0xf0);
    return this.pairValue(index);
  }

  setPair2Value(index, value) {
    const state = this.state;
    if (index === 3) {
      state.a = (value >> 8) & 0xff;
      state.f = value & 0xf0;
    } else {
      this.setPairValue(index, value);
    }
  }

  push16(value) {
    const state = this.state;
    state.sp = (state.sp - 1) & 0xffff;
    this.writeMemory(state.sp, (value >> 8) & 0xff);
    state.sp = (state.sp - 1) & 0xffff;
    this.writeMemory(state.sp, value & 0xff);
  }

  pop16() {
    const state = this.state;
    const low = this.readMemoryAt(state.sp, false);
    const high = this.readMemoryAt((state.sp + 1) & 0xffff, false);
    state.sp = (state.sp + 2) & 0xffff;
    return (high << 8) | low;
  }

  operandR(code) {
    const state = this.state;
    if (code === 6) return this.readMemoryAt(this.pairValue(2), false);
    return state[GAMEBOY_REGISTER_NAMES[code]];
  }

  setOperandR(code, value) {
    const state = this.state;
    if (code === 6) this.writeMemory(this.pairValue(2), value & 0xff);
    else state[GAMEBOY_REGISTER_NAMES[code]] = value & 0xff;
  }

  setFlags(z, n, h, c) {
    this.state.f = (z ? 0x80 : 0) | (n ? 0x40 : 0) | (h ? 0x20 : 0) | (c ? 0x10 : 0);
  }

  flagBit(bit) {
    return (this.state.f & bit) !== 0;
  }

  conditionHolds(cc) {
    if (cc === 0) return !this.flagBit(0x80);
    if (cc === 1) return this.flagBit(0x80);
    if (cc === 2) return !this.flagBit(0x10);
    return this.flagBit(0x10);
  }

  fetchByte() {
    const state = this.state;
    if (this.prefetchedOperands !== null
      && this.prefetchedOperands.length > 0) {
      state.pc = (state.pc + 1) & 0xffff;
      return this.prefetchedOperands.shift();
    }
    const value = this.readMemoryAt(state.pc, false);
    state.pc = (state.pc + 1) & 0xffff;
    return value;
  }

  fetchWord() {
    const low = this.fetchByte();
    const high = this.fetchByte();
    return (high << 8) | low;
  }

  aluOperation(operation, value) {
    const state = this.state;
    const a = state.a;
    const carry = this.flagBit(0x10) ? 1 : 0;
    if (operation === 0 || operation === 1) {
      const addend = value + (operation === 1 ? carry : 0);
      const result = a + addend;
      state.a = result & 0xff;
      this.setFlags(
        state.a === 0, false,
        ((a & 0x0f) + (value & 0x0f) + (operation === 1 ? carry : 0)) > 0x0f,
        result > 0xff,
      );
    } else if (operation === 2 || operation === 3 || operation === 7) {
      const subtrahend = value + (operation === 3 ? carry : 0);
      const result = (a - subtrahend) & 0xff;
      const halfBorrow = (a & 0x0f) < ((value & 0x0f) + (operation === 3 ? carry : 0));
      const borrow = a < subtrahend;
      if (operation !== 7) state.a = result;
      this.setFlags(result === 0, true, halfBorrow, borrow);
    } else if (operation === 4) {
      state.a = a & value;
      this.setFlags(state.a === 0, false, true, false);
    } else if (operation === 5) {
      state.a = a ^ value;
      this.setFlags(state.a === 0, false, false, false);
    } else {
      state.a = a | value;
      this.setFlags(state.a === 0, false, false, false);
    }
  }

  spPlusOffset(offsetByte) {
    const state = this.state;
    const signed = offsetByte > 127 ? offsetByte - 256 : offsetByte;
    const lowSum = (state.sp & 0xff) + offsetByte;
    this.setFlags(
      false, false,
      ((state.sp & 0x0f) + (offsetByte & 0x0f)) > 0x0f,
      lowSum > 0xff,
    );
    return (state.sp + signed) & 0xffff;
  }

  instructionLengthBytes(opcode) {
    if ((opcode & 0xcf) === 0x01) return 3;
    if ([0x08, 0xc2, 0xc3, 0xc4, 0xca, 0xcc, 0xcd, 0xd2, 0xd4,
      0xda, 0xdc, 0xea, 0xfa].includes(opcode)) return 3;
    if ((opcode & 0xc7) === 0x06) return 2;
    if ((opcode & 0xe7) === 0x20) return 2;
    if ((opcode & 0xc7) === 0xc6) return 2;
    if ([0x10, 0x18, 0xcb, 0xe0, 0xe8, 0xf0, 0xf8].includes(opcode)) return 2;
    return 1;
  }

  instructionDurationM(opcode, cbByte) {
    if (opcode === 0xcb) {
      const code = cbByte & 0x07;
      const group = cbByte >> 6;
      if (code !== 6) return 2;
      return group === 1 ? 3 : 4;
    }
    if (opcode >= 0x40 && opcode <= 0x7f) {
      if (opcode === 0x76) return 1;
      return ((opcode >> 3) & 7) === 6 || (opcode & 7) === 6 ? 2 : 1;
    }
    if (opcode >= 0x80 && opcode <= 0xbf) {
      return (opcode & 7) === 6 ? 2 : 1;
    }
    if ((opcode & 0xc7) === 0x06) return ((opcode >> 3) & 7) === 6 ? 3 : 2;
    if ((opcode & 0xc7) === 0x04 || (opcode & 0xc7) === 0x05) {
      return ((opcode >> 3) & 7) === 6 ? 3 : 1;
    }
    if ((opcode & 0xcf) === 0x01) return 3;
    if ((opcode & 0xcf) === 0x03 || (opcode & 0xcf) === 0x0b
      || (opcode & 0xcf) === 0x09) return 2;
    if ((opcode & 0xcf) === 0xc5) return 4;
    if ((opcode & 0xcf) === 0xc1) return 3;
    if ((opcode & 0xc7) === 0xc7) return 4;
    if ((opcode & 0xe7) === 0xc2) return this.conditionHolds((opcode >> 3) & 3) ? 4 : 3;
    if ((opcode & 0xe7) === 0xc4) return this.conditionHolds((opcode >> 3) & 3) ? 6 : 3;
    if ((opcode & 0xe7) === 0xc0) return this.conditionHolds((opcode >> 3) & 3) ? 5 : 2;
    if ((opcode & 0xe7) === 0x20) return this.conditionHolds((opcode >> 3) & 3) ? 3 : 2;
    return GAMEBOY_FIXED_DURATIONS[opcode] ?? 1;
  }

  executeCbInstruction(cbByte) {
    const state = this.state;
    const group = cbByte >> 6;
    const middle = (cbByte >> 3) & 7;
    const code = cbByte & 7;
    const value = this.operandR(code);
    if (group === 1) {
      const carry = this.flagBit(0x10);
      this.setFlags(((value >> middle) & 1) === 0, false, true, carry);
      return;
    }
    if (group === 2) {
      this.setOperandR(code, value & ~(1 << middle));
      return;
    }
    if (group === 3) {
      this.setOperandR(code, value | (1 << middle));
      return;
    }
    const carryIn = this.flagBit(0x10) ? 1 : 0;
    let result;
    let carryOut;
    if (middle === 0) {
      carryOut = (value >> 7) & 1;
      result = ((value << 1) | carryOut) & 0xff;
    } else if (middle === 1) {
      carryOut = value & 1;
      result = (value >> 1) | (carryOut << 7);
    } else if (middle === 2) {
      carryOut = (value >> 7) & 1;
      result = ((value << 1) | carryIn) & 0xff;
    } else if (middle === 3) {
      carryOut = value & 1;
      result = (value >> 1) | (carryIn << 7);
    } else if (middle === 4) {
      carryOut = (value >> 7) & 1;
      result = (value << 1) & 0xff;
    } else if (middle === 5) {
      carryOut = value & 1;
      result = (value >> 1) | (value & 0x80);
    } else if (middle === 6) {
      carryOut = 0;
      result = ((value & 0x0f) << 4) | (value >> 4);
    } else {
      carryOut = value & 1;
      result = value >> 1;
    }
    this.setOperandR(code, result);
    this.setFlags(result === 0, false, false, carryOut === 1);
  }

  executeInstruction(opcode) {
    const state = this.state;
    if (opcode === 0xcb) {
      this.executeCbInstruction(this.fetchByte());
      return;
    }
    if (opcode >= 0x40 && opcode <= 0x7f && opcode !== 0x76) {
      this.setOperandR((opcode >> 3) & 7, this.operandR(opcode & 7));
      return;
    }
    if (opcode >= 0x80 && opcode <= 0xbf) {
      this.aluOperation((opcode >> 3) & 7, this.operandR(opcode & 7));
      return;
    }
    if ((opcode & 0xc7) === 0x06) {
      this.setOperandR((opcode >> 3) & 7, this.fetchByte());
      return;
    }
    if ((opcode & 0xc7) === 0x04) {
      const code = (opcode >> 3) & 7;
      const result = (this.operandR(code) + 1) & 0xff;
      const carry = this.flagBit(0x10);
      this.setOperandR(code, result);
      this.setFlags(result === 0, false, (result & 0x0f) === 0, carry);
      return;
    }
    if ((opcode & 0xc7) === 0x05) {
      const code = (opcode >> 3) & 7;
      const before = this.operandR(code);
      const result = (before - 1) & 0xff;
      const carry = this.flagBit(0x10);
      this.setOperandR(code, result);
      this.setFlags(result === 0, true, (before & 0x0f) === 0, carry);
      return;
    }
    if ((opcode & 0xcf) === 0x01) {
      this.setPairValue((opcode >> 4) & 3, this.fetchWord());
      return;
    }
    if ((opcode & 0xcf) === 0x03) {
      const index = (opcode >> 4) & 3;
      this.setPairValue(index, this.pairValue(index) + 1);
      return;
    }
    if ((opcode & 0xcf) === 0x0b) {
      const index = (opcode >> 4) & 3;
      this.setPairValue(index, this.pairValue(index) - 1);
      return;
    }
    if ((opcode & 0xcf) === 0x09) {
      const hl = this.pairValue(2);
      const addend = this.pairValue((opcode >> 4) & 3);
      const result = hl + addend;
      const zero = this.flagBit(0x80);
      this.setPairValue(2, result);
      this.setFlags(zero, false, ((hl & 0x0fff) + (addend & 0x0fff)) > 0x0fff, result > 0xffff);
      return;
    }
    if ((opcode & 0xcf) === 0xc5) {
      this.push16(this.pair2Value((opcode >> 4) & 3));
      return;
    }
    if ((opcode & 0xcf) === 0xc1) {
      this.setPair2Value((opcode >> 4) & 3, this.pop16());
      return;
    }
    if ((opcode & 0xc7) === 0xc7) {
      this.push16(state.pc);
      state.pc = opcode & 0x38;
      return;
    }
    if ((opcode & 0xe7) === 0xc2) {
      const address = this.fetchWord();
      if (this.conditionHolds((opcode >> 3) & 3)) state.pc = address;
      return;
    }
    if ((opcode & 0xe7) === 0xc4) {
      const address = this.fetchWord();
      if (this.conditionHolds((opcode >> 3) & 3)) {
        this.push16(state.pc);
        state.pc = address;
      }
      return;
    }
    if ((opcode & 0xe7) === 0xc0) {
      if (this.conditionHolds((opcode >> 3) & 3)) state.pc = this.pop16();
      return;
    }
    if ((opcode & 0xe7) === 0x20) {
      const offsetByte = this.fetchByte();
      if (this.conditionHolds((opcode >> 3) & 3)) {
        const signed = offsetByte > 127 ? offsetByte - 256 : offsetByte;
        state.pc = (state.pc + signed) & 0xffff;
      }
      return;
    }
    if (opcode in GAMEBOY_ALU_IMMEDIATE) {
      this.aluOperation(GAMEBOY_ALU_IMMEDIATE[opcode], this.fetchByte());
      return;
    }
    switch (opcode) {
      case 0x00: return;
      case 0x02: this.writeMemory(this.pairValue(0), state.a); return;
      case 0x12: this.writeMemory(this.pairValue(1), state.a); return;
      case 0x0a: state.a = this.readMemoryAt(this.pairValue(0), false); return;
      case 0x1a: state.a = this.readMemoryAt(this.pairValue(1), false); return;
      case 0x22: {
        const hl = this.pairValue(2);
        this.writeMemory(hl, state.a);
        this.setPairValue(2, hl + 1);
        return;
      }
      case 0x32: {
        const hl = this.pairValue(2);
        this.writeMemory(hl, state.a);
        this.setPairValue(2, hl - 1);
        return;
      }
      case 0x2a: {
        const hl = this.pairValue(2);
        state.a = this.readMemoryAt(hl, false);
        this.setPairValue(2, hl + 1);
        return;
      }
      case 0x3a: {
        const hl = this.pairValue(2);
        state.a = this.readMemoryAt(hl, false);
        this.setPairValue(2, hl - 1);
        return;
      }
      case 0x08: {
        const address = this.fetchWord();
        this.writeMemory(address, state.sp & 0xff);
        this.writeMemory((address + 1) & 0xffff, (state.sp >> 8) & 0xff);
        return;
      }
      case 0x07: {
        const carry = (state.a >> 7) & 1;
        state.a = ((state.a << 1) | carry) & 0xff;
        this.setFlags(false, false, false, carry === 1);
        return;
      }
      case 0x0f: {
        const carry = state.a & 1;
        state.a = (state.a >> 1) | (carry << 7);
        this.setFlags(false, false, false, carry === 1);
        return;
      }
      case 0x17: {
        const carryIn = this.flagBit(0x10) ? 1 : 0;
        const carryOut = (state.a >> 7) & 1;
        state.a = ((state.a << 1) | carryIn) & 0xff;
        this.setFlags(false, false, false, carryOut === 1);
        return;
      }
      case 0x1f: {
        const carryIn = this.flagBit(0x10) ? 1 : 0;
        const carryOut = state.a & 1;
        state.a = (state.a >> 1) | (carryIn << 7);
        this.setFlags(false, false, false, carryOut === 1);
        return;
      }
      case 0x27: {
        let a = state.a;
        let carry = this.flagBit(0x10);
        if (!this.flagBit(0x40)) {
          if (carry || a > 0x99) {
            a = (a + 0x60) & 0xff;
            carry = true;
          }
          if (this.flagBit(0x20) || (a & 0x0f) > 9) {
            a = (a + 0x06) & 0xff;
          }
        } else {
          if (carry) a = (a - 0x60) & 0xff;
          if (this.flagBit(0x20)) a = (a - 0x06) & 0xff;
        }
        state.a = a;
        this.setFlags(a === 0, this.flagBit(0x40), false, carry);
        return;
      }
      case 0x2f:
        state.a = (~state.a) & 0xff;
        this.setFlags(this.flagBit(0x80), true, true, this.flagBit(0x10));
        return;
      case 0x37:
        this.setFlags(this.flagBit(0x80), false, false, true);
        return;
      case 0x3f:
        this.setFlags(this.flagBit(0x80), false, false, !this.flagBit(0x10));
        return;
      case 0x18: {
        const offsetByte = this.fetchByte();
        const signed = offsetByte > 127 ? offsetByte - 256 : offsetByte;
        state.pc = (state.pc + signed) & 0xffff;
        return;
      }
      case 0xc3:
        state.pc = this.fetchWord();
        return;
      case 0xcd: {
        const address = this.fetchWord();
        this.push16(state.pc);
        state.pc = address;
        return;
      }
      case 0xc9:
        state.pc = this.pop16();
        return;
      case 0xd9:
        state.pc = this.pop16();
        state.ime = true;
        state.pendingEi = false;
        return;
      case 0xe9:
        state.pc = this.pairValue(2);
        return;
      case 0xe0:
        this.writeMemory(0xff00 + this.fetchByte(), state.a);
        return;
      case 0xf0:
        state.a = this.readMemoryAt(0xff00 + this.fetchByte(), false);
        return;
      case 0xe2:
        this.writeMemory(0xff00 + state.c, state.a);
        return;
      case 0xf2:
        state.a = this.readMemoryAt(0xff00 + state.c, false);
        return;
      case 0xea:
        this.writeMemory(this.fetchWord(), state.a);
        return;
      case 0xfa:
        state.a = this.readMemoryAt(this.fetchWord(), false);
        return;
      case 0xe8:
        state.sp = this.spPlusOffset(this.fetchByte());
        return;
      case 0xf8:
        this.setPairValue(2, this.spPlusOffset(this.fetchByte()));
        return;
      case 0xf9:
        state.sp = this.pairValue(2);
        return;
      case 0xf3:
        state.ime = false;
        state.pendingEi = false;
        return;
      case 0xfb:
        state.pendingEi = true;
        this.eiJustSet = true;
        return;
      case 0x76: {
        const pending = (state.ieBits & state.ifBits) !== 0;
        if (!state.ime && pending) {
          state.haltBugFetchPending = true;
          if (state.pendingEi) {
            // ei;halt with an interrupt already pending: ime takes
            // effect after halt, the interrupt dispatches, and the
            // handler returns to the halt itself (the halt bug's
            // failed pc increment), so halt runs again and waits.
            // pc already points past halt; step back onto it. the
            // dispatch clears the bug flag so the handler's first
            // fetch is not duplicated.
            state.pc = (state.pc - 1) & 0xffff;
          }
        } else if (!pending) {
          state.halted = true;
        }
        return;
      }
      case 0x10: {
        this.fetchByte();
        if (this.isCgbMode && state.cgb.key1Prepare) {
          state.cgb.key1Prepare = false;
          state.cgb.doubleSpeed = !state.cgb.doubleSpeed;
          state.cgb.speedSwitchStallDots = 8192;
          this.resetDivider();
          return;
        }
        this.resetDivider();
        if (!this.selectedJoypadPressed(this.currentInputMask)) {
          state.stopped = true;
        }
        return;
      }
      default:
        // unreachable: invalid opcodes fault before execution, and
        // every other opcode is decoded above.
        throw gameboyError('internal', `undecoded opcode ${gameboyHexByte(opcode)}`);
    }
  }

  dispatchInterrupt() {
    const state = this.state;
    const pending = state.ieBits & state.ifBits;
    let bit = 0;
    while (((pending >> bit) & 1) === 0) bit += 1;
    state.ifBits &= ~(1 << bit);
    state.ime = false;
    state.pendingEi = false;
    // a halt-bug flag still set at dispatch belongs to the ei;halt
    // case, where the pushed pc already encodes the failed
    // increment; it must not duplicate the handler's first fetch.
    state.haltBugFetchPending = false;
    this.push16(state.pc);
    state.pc = 0x40 + bit * 8;
    return 5;
  }

  // executes one cpu step's effects and returns its m-cycle span;
  // the quantum runner advances subsystems over that span, in slices
  // when a link session interleaves endpoints. returns 0 when the
  // step would straddle the quantum boundary (deferred whole), -1
  // on fault.
  stepCpu(elapsedDots, totalDots) {
    const state = this.state;
    const dotsPerM = this.dotsPerM();
    const idle = (durationM) => ({ durationM, dotsPerM, kind: 'idle' });
    const cpu = (durationM) => ({ durationM, dotsPerM, kind: 'cpu' });
    if (this.isColor) {
      const cgb = state.cgb;
      if (!state.halted && cgb.vramDma.active && cgb.vramDma.blockHaltDots > 0) return idle(1);
      if (cgb.speedSwitchStallDots > 0) return idle(1);
    }
    if (state.stopped) {
      return idle(Math.ceil((totalDots - elapsedDots) / dotsPerM));
    }
    const pending = (state.ieBits & state.ifBits) !== 0;
    if (state.halted) {
      if (!pending) {
        return idle(1);
      }
      state.halted = false;
      if (state.ime) {
        if (elapsedDots + 5 * dotsPerM > totalDots) {
          state.halted = true;
          return { durationM: 0, dotsPerM, kind: 'idle' };
        }
        return { ...cpu(5), execute: () => this.dispatchInterrupt() };
      }
      // ime clear: resume at the instruction after halt, below.
    } else if (state.ime && pending) {
      const opcode = this.readMemoryAt(state.pc, false);
      if (opcode === 0x76 && !state.haltBugFetchPending) {
        if (elapsedDots + 5 * dotsPerM > totalDots) {
          return { durationM: 0, dotsPerM, kind: 'idle' };
        }
        state.pc = (state.pc + 1) & 0xffff;
        return { ...cpu(5), execute: () => this.dispatchInterrupt() };
      }
      if (elapsedDots + 5 * dotsPerM > totalDots) {
        return { durationM: 0, dotsPerM, kind: 'idle' };
      }
      return { ...cpu(5), execute: () => this.dispatchInterrupt() };
    }

    const opcodeAddress = state.pc;
    const opcode = this.readMemoryAt(opcodeAddress, false);
    if (GAMEBOY_INVALID_OPCODES.has(opcode)) {
      state.fault = { code: 'invalid_opcode', pc: opcodeAddress, opcode };
      return { fault: true, durationM: 0, dotsPerM, kind: 'cpu' };
    }
    const cbByte = opcode === 0xcb
      ? this.readMemoryAt((opcodeAddress + 1) & 0xffff, false) : 0;
    const duration = this.instructionDurationM(opcode, cbByte);
    if (elapsedDots + duration * dotsPerM > totalDots) {
      return { durationM: 0, dotsPerM, kind: 'idle' };
    }

    // fetch and decode happen at the instruction's first m-cycle;
    // operand bytes are read then too, so a dma bus conflict or
    // mode block on the operand address resolves as of the fetch
    // span, not the final cycle. its effects (register writes,
    // memory reads and writes, io writes) land in its last
    // m-cycle, where hardware performs the final bus access.
    // advanceQuantum runs execute just before advancing that
    // last m-cycle, so a write timestamps at the cycle the bus
    // carries it, not the fetch cycle.
    const operandBase = state.haltBugFetchPending
      ? opcodeAddress : (opcodeAddress + 1) & 0xffff;
    const operands = [];
    for (let index = 1; index < this.instructionLengthBytes(opcode); index += 1) {
      operands.push(this.readMemoryAt(
        (operandBase + index - 1) & 0xffff, false, index,
      ));
    }
    const execute = () => {
      if (state.haltBugFetchPending) {
        state.haltBugFetchPending = false;
      } else {
        state.pc = (state.pc + 1) & 0xffff;
      }
      this.eiJustSet = false;
      this.prefetchedOperands = operands;
      this.executingInstruction = true;
      this.executeInstruction(opcode);
      this.executingInstruction = false;
      this.prefetchedOperands = null;
      if (state.pendingEi && !this.eiJustSet) {
        state.ime = true;
        state.pendingEi = false;
      }
      this.eiJustSet = false;
    };
    return { ...cpu(duration), execute };
  }

  // declared cooperative advance: beginQuantum starts a quantum,
  // advanceQuantum(maxMCycles) runs at most that many m-cycles and
  // pauses early with pulseDue at the m-cycle a coupled link pulse
  // falls due, and the final advance returns the emitted frame.
  // runQuantum is begin plus unbounded advance; uncoupled behavior
  // is exactly the slice 1 quantum.
  beginQuantum() {
    const state = this.state;
    if (!state.loaded) {
      throw gameboyError('no-media', 'load media before running a quantum');
    }
    if (this.partialQuantum !== null) {
      throw gameboyError('bad-advance', 'a quantum is already in progress; advance it to completion first');
    }
    const mask = this.pendingInputMask & 0xff;
    this.currentInputMask = mask;
    state.lastInputMask = mask;
    const totalDots = GAMEBOY_QUANTUM_T_CYCLES;
    const expectedSamples = Math.floor(
      (state.audio.samplePhaseNumerator
        + GAMEBOY_QUANTUM_T_CYCLES * GAMEBOY_AUDIO_SAMPLE_RATE)
        / GAMEBOY_SYSTEM_CLOCK_HZ,
    );
    const partial = {
      quantumIndex: state.quantumIndex,
      totalDots,
      elapsedDots: 0,
      elapsedM: 0,
      pendingAdvanceM: 0,
      pendingDotsPerM: 4,
      pendingKind: 'idle',
      pendingExecute: null,
      expectedSamples,
      sampleSink: [],
    };
    if (state.fault !== null) {
      state.audio.samplePhaseNumerator = (
        state.audio.samplePhaseNumerator
        + GAMEBOY_QUANTUM_T_CYCLES * GAMEBOY_AUDIO_SAMPLE_RATE
      ) % GAMEBOY_SYSTEM_CLOCK_HZ;
      this.resetAudioAccumulator();
      while (partial.sampleSink.length < expectedSamples * 2) {
        partial.sampleSink.push(0, 0);
      }
      partial.elapsedDots = totalDots;
      partial.elapsedM = totalDots / 4;
    } else {
      this.evaluateJoypadEdges();
      if (state.stopped && this.selectedJoypadPressed(mask)) {
        state.stopped = false;
      }
    }
    this.partialQuantum = partial;
    return partial.quantumIndex;
  }

  advanceQuantum(maxMCycles = Infinity) {
    const state = this.state;
    const partial = this.partialQuantum;
    if (partial === null) {
      throw gameboyError('bad-advance', 'beginQuantum before advanceQuantum');
    }
    if (!(maxMCycles > 0)) {
      throw gameboyError('bad-advance', 'advanceQuantum needs a positive m-cycle budget');
    }
    let advancedM = 0;
    while (partial.elapsedDots < partial.totalDots && advancedM < maxMCycles) {
      if (partial.pendingAdvanceM === 0) {
        const step = this.stepCpu(partial.elapsedDots, partial.totalDots);
        if (step.fault) {
          const remainingDots = partial.totalDots - partial.elapsedDots;
          state.audio.samplePhaseNumerator = (
            state.audio.samplePhaseNumerator
            + remainingDots * GAMEBOY_AUDIO_SAMPLE_RATE
          ) % GAMEBOY_SYSTEM_CLOCK_HZ;
          this.resetAudioAccumulator();
          while (partial.sampleSink.length < partial.expectedSamples * 2) {
            partial.sampleSink.push(0, 0);
          }
          partial.elapsedDots = partial.totalDots;
          break;
        }
        // durationM 0: the next step straddles the boundary and is
        // deferred whole; idle m-cycles fill the boundary.
        partial.pendingAdvanceM = step.durationM === 0
          ? Math.ceil((partial.totalDots - partial.elapsedDots) / step.dotsPerM)
          : step.durationM;
        partial.pendingDotsPerM = step.dotsPerM;
        partial.pendingKind = step.kind;
        partial.pendingExecute = step.execute ?? null;
      }
      if (partial.pendingAdvanceM === 1 && partial.pendingExecute !== null) {
        const execute = partial.pendingExecute;
        partial.pendingExecute = null;
        execute();
      }
      const dots = Math.min(
        partial.pendingDotsPerM,
        partial.totalDots - partial.elapsedDots,
      );
      this.advanceOneM(partial.sampleSink, dots, partial.pendingKind);
      partial.pendingAdvanceM -= 1;
      partial.elapsedDots += dots;
      partial.elapsedM += 1;
      advancedM += 1;
      if (this.linkPulseDue) {
        return {
          done: false,
          pulseDue: true,
          elapsedM: partial.elapsedM,
          elapsedDots: partial.elapsedDots,
          quantumIndex: partial.quantumIndex,
          frame: null,
        };
      }
    }
    if (partial.elapsedDots < partial.totalDots) {
      return {
        done: false,
        pulseDue: false,
        elapsedM: partial.elapsedM,
        elapsedDots: partial.elapsedDots,
        quantumIndex: partial.quantumIndex,
        frame: null,
      };
    }
    const video = this.isColor ? GAMEBOY_COLOR_VIDEO : GAMEBOY_VIDEO;
    const frame = {
      quantumIndex: partial.quantumIndex,
      video: {
        width: video.width,
        height: video.height,
        format: video.format,
        pixels: this.isColor
          ? Uint16Array.from(state.framePixels)
          : Uint8Array.from(state.framePixels),
      },
      audio: {
        sampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
        channels: 2,
        mapping: GAMEBOY_AUDIO_MAPPING_ID,
        samples: Float32Array.from(partial.sampleSink),
      },
      fault: state.fault === null ? null : { ...state.fault },
      persistentDirty: state.persistentDirty,
    };
    state.quantumIndex += 1;
    this.partialQuantum = null;
    return {
      done: true,
      pulseDue: false,
      elapsedM: partial.elapsedM,
      elapsedDots: partial.elapsedDots,
      quantumIndex: frame.quantumIndex,
      frame,
    };
  }

  runQuantum() {
    if (this.linkCoupled) {
      throw gameboyError(
        'link-coupled',
        'a coupled endpoint cannot run a whole quantum alone; step the pair through the link session so no pulse is resolved with a substituted bit',
      );
    }
    this.beginQuantum();
    return this.advanceQuantum(Infinity).frame;
  }

}

const GAMEBOY_AUDIO_IO_FIELDS = {
  0xff10: 'nr10', 0xff11: 'nr11', 0xff12: 'nr12', 0xff13: 'nr13', 0xff14: 'nr14',
  0xff16: 'nr21', 0xff17: 'nr22', 0xff18: 'nr23', 0xff19: 'nr24',
  0xff1a: 'nr30', 0xff1b: 'nr31', 0xff1c: 'nr32', 0xff1d: 'nr33', 0xff1e: 'nr34',
  0xff20: 'nr41', 0xff21: 'nr42', 0xff22: 'nr43', 0xff23: 'nr44',
  0xff24: 'nr50', 0xff25: 'nr51',
};
