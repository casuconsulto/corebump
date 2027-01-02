// universal game boy (dmg) state schema, version 2: the reader
// behavioral spec's complete machine state enumeration made
// machine-readable. the human-readable twin is
// docs/gameboy-state-schema.md; they version together with the spec.
//
// declared implementer choices (changing any is a schema version bump):
// - snapshot encoding: json object { header, state }; large byte
//   regions are base64; frame pixels pack two bits per pixel,
//   row-major from the top-left, most significant pair first within
//   each byte (160 by 144 pixels = 5760 bytes, no padding bits).
// - fault code encoding: the string invalid_opcode, or null.
// - cartridge hash and state hash: sha-256. the state hash covers
//   schema version, cartridge configuration (rom hash, size, type,
//   ram size), and the full mutable state; it excludes the timestamp
//   and core identity/version, so a second core restoring the same
//   snapshot can be checked for identical continuation by hash.
// - fractional sample accumulator: an integer phase numerator in
//   units of sample-rate ticks per system clock; each t-cycle adds
//   the sample rate, a sample is emitted whenever the numerator
//   reaches the system clock rate and the clock rate is subtracted.
//   emitted counts are therefore floor((phase + quanta * 70224 *
//   rate) / clock) exactly.
// - snapshots are quantum-boundary only; executionPhase carries the
//   single canonical boundary value and a snapshot whose phase is
//   not the boundary value is rejected without mutation.
// - completeness: complete, no core-private extension. two fields
//   extend the spec enumeration where the spec text and the quantum
//   boundary rule conflict, declared here: haltBugFetchPending may
//   be true at a boundary (halt ending exactly on the boundary), and
//   dma.startDelayM carries the not-yet-started portion of a dma
//   transfer written at the end of a quantum. mode3EndDot carries
//   the captured mode 3 length for the current line, and
//   windowLineCounter may reach 144 after the last visible line.
// - version 2 (link cable amendment, docs/gameboy-link-spec.md v1):
//   serial.active means armed on either clock (bit 7 set), and
//   serial.clockSource names the endpoint generating pulses, which
//   the two sc values alone cannot say in the both-internal case.
//   phaseT is t-cycles elapsed toward the next pulse and is
//   canonically 0 unless this endpoint is the clock source. the
//   snapshot header gains snapshotKind ('lone'; a coupled pair
//   snapshot is a session-level envelope, never a lone snapshot).

import { base64ToBytes, bytesToBase64, canonicalHashHex } from './hash.js';

export const GAMEBOY_STATE_SCHEMA_VERSION = 2;
export const GAMEBOY_LINK_SPEC_VERSION = 1;
export const GAMEBOY_BEHAVIORAL_SPEC_VERSION = 1;
export const GAMEBOY_FAULT_CODES = ['invalid_opcode'];
export const GAMEBOY_AUDIO_SAMPLE_RATE = 48000;
export const GAMEBOY_AUDIO_MAPPING_ID = 'centered-unipolar-v1';
export const GAMEBOY_SYSTEM_CLOCK_HZ = 4194304;
export const GAMEBOY_QUANTUM_T_CYCLES = 70224;

export const GAMEBOY_STATE_SCHEMA = {
  id: 'corebump.gameboy.state',
  version: GAMEBOY_STATE_SCHEMA_VERSION,
  behavioralSpecVersion: GAMEBOY_BEHAVIORAL_SPEC_VERSION,
  linkSpecVersion: GAMEBOY_LINK_SPEC_VERSION,
  encoding: 'json-base64-v1',
  hashAlgorithm: 'sha256-canonical-json-v1',
  cartridgeHashAlgorithm: 'sha256-rom-bytes-hex-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
  audioMapping: GAMEBOY_AUDIO_MAPPING_ID,
  sampleAccumulator: 'integer phase numerator; add sample rate per t-cycle, emit and subtract system clock rate at threshold',
  pixelPacking: 'two bits per pixel, row-major, most significant pair first, 5760 bytes, no padding',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'cartridgeType',
    'cartridgeRamSize', 'battery', 'quantumIndex', 'inputManifestHash',
    'stateSchemaVersion', 'behavioralSpecVersion', 'completeness',
    'privateExtension', 'timestamp', 'audioSampleRate', 'audioMapping',
    'snapshotPhase', 'snapshotKind',
  ],
  stateFields: [
    { path: 'loaded', type: 'boolean' },
    { path: 'registers', type: 'object', note: 'a b c d e h l f bytes; f low nibble canonically zero' },
    { path: 'sp', type: 'integer', min: 0, max: 65535 },
    { path: 'pc', type: 'integer', min: 0, max: 65535 },
    { path: 'ime', type: 'boolean' },
    { path: 'pendingEi', type: 'boolean' },
    { path: 'halted', type: 'boolean' },
    { path: 'haltBugFetchPending', type: 'boolean', note: 'may be true at a boundary when halt ends exactly on it' },
    { path: 'stopped', type: 'boolean' },
    { path: 'ieBits', type: 'integer', min: 0, max: 31 },
    { path: 'ifBits', type: 'integer', min: 0, max: 31 },
    { path: 'vram', type: 'bytes', length: 8192, encoding: 'base64' },
    { path: 'wram', type: 'bytes', length: 8192, encoding: 'base64', note: 'echo ram is a mirror, not state' },
    { path: 'oam', type: 'bytes', length: 160, encoding: 'base64' },
    { path: 'hram', type: 'bytes', length: 127, encoding: 'base64' },
    { path: 'cartridgeRam', type: 'bytes', encoding: 'base64', note: 'length is the declared ram size: 0, 512 (mbc2 internal nibble cells, one nibble per byte, high nibble canonically zero), 2048, 8192, 32768, 65536, or 131072' },
    { path: 'mbc.ramEnabled', type: 'boolean', note: 'mbc1 union member; canonically false unless controllerKind is MBC1' },
    { path: 'mbc.lowBankBits', type: 'integer', min: 1, max: 31, note: 'never zero; canonically 1 unless controllerKind is MBC1' },
    { path: 'mbc.highBankBits', type: 'integer', min: 0, max: 3 },
    { path: 'mbc.mode', type: 'integer', min: 0, max: 1 },
    { path: 'mbc2', type: 'object', note: 'mbc2 union member {ramEnabled, romBank 1-15 stored unmasked}; canonical (disabled, bank 1) unless controllerKind is MBC2; additive, absent in older snapshots decodes canonical. the 512 internal nibble cells are cartridgeRam' },
    { path: 'mbc5', type: 'object', note: 'mbc5 union member {ramEnabled, romBank 0-511, ramBank, rumble}; canonical unless controllerKind is MBC5; additive, absent in older snapshots decodes canonical' },
    { path: 'mbc3', type: 'object', note: 'mbc3 union member {ramEnabled, romBank 1-127, select, latchArmed, rtc}; canonical unless controllerKind is MBC3; additive, absent in older snapshots decodes canonical. rtc {seconds, minutes, hours, dayLow, dayHigh, latched{seconds,minutes,hours,dayLow,dayHigh}, subSecondDots}; canonical zero on non-timer types' },
    { path: 'io', type: 'object', note: 'stored register fields only; read masks applied on read, unused stored bits canonically zero' },
    { path: 'divider', type: 'integer', min: 0, max: 65535, note: 'full counter, not just div' },
    { path: 'tima', type: 'integer', min: 0, max: 255 },
    { path: 'timerOverflowPending', type: 'boolean' },
    { path: 'timerOverflowRemainingT', type: 'integer', min: 0, max: 8, note: 'canonically 0 when not pending' },
    { path: 'serial.active', type: 'boolean', note: 'armed on either clock; agrees with sc bit 7' },
    { path: 'serial.bitsRemaining', type: 'integer', min: 0, max: 8, note: '1-8 while active, canonically 0 when inactive' },
    { path: 'serial.phaseT', type: 'integer', min: 0, max: 511, note: 't-cycles toward next pulse; canonically 0 unless clockSource' },
    { path: 'serial.clockSource', type: 'boolean', note: 'this endpoint generates pulses; only while active on internal clock' },
    { path: 'joypadPreviousLines', type: 'integer', min: 0, max: 15 },
    { path: 'lastInputMask', type: 'integer', min: 0, max: 255 },
    { path: 'lcdOn', type: 'boolean' },
    { path: 'ly', type: 'integer', min: 0, max: 153, note: '0 while lcd off' },
    { path: 'dot', type: 'integer', min: 0, max: 455, note: 'phase the line would have had while lcd off' },
    { path: 'mode', type: 'integer', min: 0, max: 3, note: 'must agree with ly, dot, mode3EndDot, and lcdOn' },
    { path: 'mode3EndDot', type: 'integer', min: 252, max: 375, note: 'captured at mode 3 start: 80 + 172 + (scx mod 8) + window/object fetch penalties' },
    { path: 'mode3FirstPixelDot', type: 'integer', min: 92, max: 99, note: 'captured 92 + (scx mod 8); additive, absent in older snapshots derives mode3EndDot - 160' },
    { path: 'windowLineCounter', type: 'integer', min: 0, max: 144 },
    { path: 'windowDrawnThisLine', type: 'boolean' },
    { path: 'windowYCondition', type: 'boolean', note: 'wy==ly latched at scanline start; additive, absent in older snapshots decodes false' },
    { path: 'statLinePrevious', type: 'boolean' },
    { path: 'statCoincidence', type: 'boolean', note: 'latched while lcd off; additive, absent in older v2 snapshots decodes false' },
    { path: 'lcdStartup', type: 'boolean', note: 'first line after lcd enable reports mode 0 for 80 dots' },
    { path: 'framePixels', type: 'pixels', width: 160, height: 144, encoding: 'base64-packed-2bit-row-major-msb-first', length: 5760 },
    { path: 'dma.active', type: 'boolean' },
    { path: 'dma.sourceBase', type: 'integer', min: 0, max: 255 },
    { path: 'dma.nextIndex', type: 'integer', min: 0, max: 159, note: 'canonically 0 when inactive' },
    { path: 'dma.startDelayM', type: 'integer', min: 0, max: 6, note: 'm-cycles of the writing instruction not yet elapsed; canonically 0 when inactive' },
    { path: 'audio.power', type: 'boolean' },
    { path: 'audio.frameSequencerStep', type: 'integer', min: 0, max: 7, note: 'next step to clock' },
    { path: 'audio.waveRam', type: 'bytes', length: 16, encoding: 'base64' },
    { path: 'audio.channels', type: 'array', length: 4, note: 'per-channel active, dacOn (derived, validated), timer countdown, length counter, and channel-specific fields' },
    { path: 'audio.samplePhaseNumerator', type: 'integer', min: 0, max: GAMEBOY_SYSTEM_CLOCK_HZ - 1 },
    { path: 'quantumIndex', type: 'integer', min: 0, note: 'quanta completed; json number exact to 2^53 - 1' },
    { path: 'fault.code', type: 'enum-or-null', values: [...GAMEBOY_FAULT_CODES, null] },
    { path: 'fault.pc', type: 'integer', min: 0, max: 65535, note: 'canonically 0 when not faulted' },
    { path: 'fault.opcode', type: 'integer', min: 0, max: 255, note: 'canonically 0 when not faulted' },
    { path: 'persistentDirty', type: 'boolean' },
    { path: 'executionPhase', type: 'enum', values: ['boundary'] },
  ],
  canonicalization: [
    'f low nibble is zero; ie/if high bits are zero',
    'io stored values carry only their fields; unused bits are zero',
    'inactive serial, timer-overflow, dma, and fault fields are zero',
    'exactly one controller union member is live; the others are canonical (mbc1 ramEnabled false/lowBankBits 1/highBankBits 0/mode 0, mbc2 disabled/bank 1, mbc5 disabled/romBank 1/ramBank 0/rumble false) and a non-canonical member rejects',
    'mbc2 cartridgeRam cells carry only their low nibble; a nonzero high nibble rejects',
    'non-mbc3 mbc3 fields are canonical (ramEnabled false, romBank 1, select 0, latchArmed false, rtc zero); rtc zero on non-timer mbc3 types; dayHigh carries only bits 0, 6, 7',
    'mode agrees with ly, dot, mode3EndDot, and lcdOn; ly is 0 and mode is 0 while lcd off',
    'channel dacOn agrees with the stored envelope/nr30 registers; an active channel has its dac on and audio power on',
    'frame pixel packing has no padding bits (23040 pixels in 5760 bytes)',
    'non-canonical snapshots are rejected without mutation',
  ],
  derivedNotState: [
    'emitted shade frame once handed to the shell, shell colors and scaling',
    'audio device buffers and shell volume',
    'wall-clock time, host pacing, physical control mapping, shell library data',
    'cartridge rom bytes, identified by hash in the header',
    'echo ram contents, a mirror of work ram',
    'coincidence flag, derived from ly and lyc',
  ],
};

export function packGameboyFramePixels(pixels) {
  const packed = new Uint8Array(5760);
  for (let index = 0; index < 23040; index += 1) {
    packed[index >> 2] |= (pixels[index] & 3) << (6 - 2 * (index & 3));
  }
  return packed;
}

export function unpackGameboyFramePixels(packed) {
  const pixels = new Uint8Array(23040);
  for (let index = 0; index < 23040; index += 1) {
    pixels[index] = (packed[index >> 2] >> (6 - 2 * (index & 3))) & 3;
  }
  return pixels;
}

// dac state is derived from stored registers; the schema carries it
// per channel for validation, so encode and decode share this rule.
export function gameboyChannelDacOn(io, channelIndex) {
  if (channelIndex === 0) return (io.nr12 & 0xf8) !== 0;
  if (channelIndex === 1) return (io.nr22 & 0xf8) !== 0;
  if (channelIndex === 2) return (io.nr30 & 0x80) !== 0;
  return (io.nr42 & 0xf8) !== 0;
}

export function gameboyModeForState({ lcdOn, ly, dot, mode3EndDot, lcdStartup }) {
  if (!lcdOn) return 0;
  if (ly >= 144) return 1;
  if (dot < 80) return lcdStartup ? 0 : 2;
  if (dot < mode3EndDot) return 3;
  return 0;
}

// mbc3 union member, shared by schema v2 (dmg) and v3 (color).
// canonical form is pinned for every non-mbc3 cartridge; the rtc
// block is pinned zero for mbc3 types without a timer (0x11-0x13).
// additive field: snapshots written before mbc3 landed carry no
// mbc3 member and decode to the canonical form.
export const GAMEBOY_MBC3_CANONICAL = {
  ramEnabled: false,
  romBank: 1,
  select: 0,
  latchArmed: false,
  rtc: {
    seconds: 0, minutes: 0, hours: 0, dayLow: 0, dayHigh: 0,
    latched: { seconds: 0, minutes: 0, hours: 0, dayLow: 0, dayHigh: 0 },
    subSecondDots: 0,
  },
};

export function encodeGameboyMbc3(mbc3) {
  return {
    ramEnabled: mbc3.ramEnabled,
    romBank: mbc3.romBank,
    select: mbc3.select,
    latchArmed: mbc3.latchArmed,
    rtc: {
      seconds: mbc3.rtc.seconds,
      minutes: mbc3.rtc.minutes,
      hours: mbc3.rtc.hours,
      dayLow: mbc3.rtc.dayLow,
      dayHigh: mbc3.rtc.dayHigh,
      latched: { ...mbc3.rtc.latched },
      subSecondDots: mbc3.rtc.subSecondDots,
    },
  };
}

function gameboyMbc3IsCanonical(mbc3) {
  const rtc = mbc3.rtc;
  const latched = rtc.latched;
  return !mbc3.ramEnabled && mbc3.romBank === 1 && mbc3.select === 0
    && !mbc3.latchArmed
    && rtc.seconds === 0 && rtc.minutes === 0 && rtc.hours === 0
    && rtc.dayLow === 0 && rtc.dayHigh === 0 && rtc.subSecondDots === 0
    && latched.seconds === 0 && latched.minutes === 0
    && latched.hours === 0 && latched.dayLow === 0 && latched.dayHigh === 0;
}

function gameboyMbc3RtcIsZero(mbc3) {
  const rtc = mbc3.rtc;
  const latched = rtc.latched;
  return rtc.seconds === 0 && rtc.minutes === 0 && rtc.hours === 0
    && rtc.dayLow === 0 && rtc.dayHigh === 0 && rtc.subSecondDots === 0
    && latched.seconds === 0 && latched.minutes === 0
    && latched.hours === 0 && latched.dayLow === 0 && latched.dayHigh === 0;
}

// encoded mbc3 member -> internal form. cartridge is the loaded
// cartridge ({ type, controllerKind, timer }) or null. throws on
// range or canonicalization violations, before any caller mutation.
export function decodeGameboyMbc3(encoded, cartridge) {
  if (encoded === undefined) {
    return JSON.parse(JSON.stringify(GAMEBOY_MBC3_CANONICAL));
  }
  const source = encoded ?? {};
  const rtcSource = source.rtc ?? {};
  const latchedSource = rtcSource.latched ?? {};
  const clock = (entry, path) => ({
    seconds: gameboyRequireInteger(entry.seconds, 0, 63, `${path}.seconds`),
    minutes: gameboyRequireInteger(entry.minutes, 0, 63, `${path}.minutes`),
    hours: gameboyRequireInteger(entry.hours, 0, 31, `${path}.hours`),
    dayLow: gameboyRequireInteger(entry.dayLow, 0, 255, `${path}.dayLow`),
    dayHigh: gameboyRequireInteger(entry.dayHigh, 0, 255, `${path}.dayHigh`),
  });
  const mbc3 = {
    ramEnabled: gameboyRequireBoolean(source.ramEnabled, 'mbc3.ramEnabled'),
    romBank: gameboyRequireInteger(source.romBank, 1, 127, 'mbc3.romBank'),
    select: gameboyRequireInteger(source.select, 0, 255, 'mbc3.select'),
    latchArmed: gameboyRequireBoolean(source.latchArmed, 'mbc3.latchArmed'),
    rtc: {
      ...clock(rtcSource, 'mbc3.rtc'),
      latched: clock(latchedSource, 'mbc3.rtc.latched'),
      subSecondDots: gameboyRequireInteger(
        rtcSource.subSecondDots, 0, GAMEBOY_SYSTEM_CLOCK_HZ - 1, 'mbc3.rtc.subSecondDots',
      ),
    },
  };
  if ((mbc3.rtc.dayHigh & ~0xc1) !== 0 || (mbc3.rtc.latched.dayHigh & ~0xc1) !== 0) {
    throw new Error('snapshot is not canonical: mbc3 rtc dayHigh carries unused bits');
  }
  const kind = cartridge === null ? null : cartridge.controllerKind;
  if (kind !== 'MBC3' && !gameboyMbc3IsCanonical(mbc3)) {
    throw new Error('snapshot is not canonical: non-live mbc3 union member is nonzero');
  }
  if (kind === 'MBC3' && !cartridge.timer && !gameboyMbc3RtcIsZero(mbc3)) {
    throw new Error('snapshot is not canonical: rtc state on a non-timer mbc3 type');
  }
  return mbc3;
}

// mbc2 / mbc5 union members, shared by schema v2 (dmg) and v3
// (color). additive fields: snapshots written before a member
// landed carry no such member and decode to the canonical form.
// the mbc2 internal ram cells themselves are cartridgeRam (512
// bytes, one nibble per byte, high nibble canonically zero).
export const GAMEBOY_MBC2_CANONICAL = { ramEnabled: false, romBank: 1 };
export const GAMEBOY_MBC5_CANONICAL = {
  ramEnabled: false, romBank: 1, ramBank: 0, rumble: false,
};

export function encodeGameboyMbc2(mbc2) {
  return { ramEnabled: mbc2.ramEnabled, romBank: mbc2.romBank };
}

export function decodeGameboyMbc2(encoded, cartridge) {
  if (encoded === undefined) return { ...GAMEBOY_MBC2_CANONICAL };
  const source = encoded ?? {};
  const mbc2 = {
    ramEnabled: gameboyRequireBoolean(source.ramEnabled, 'mbc2.ramEnabled'),
    romBank: gameboyRequireInteger(source.romBank, 1, 15, 'mbc2.romBank'),
  };
  const kind = cartridge === null ? null : cartridge.controllerKind;
  if (kind !== 'MBC2' && (mbc2.ramEnabled || mbc2.romBank !== 1)) {
    throw new Error('snapshot is not canonical: non-live mbc2 union member is nonzero');
  }
  return mbc2;
}

export function encodeGameboyMbc5(mbc5) {
  return {
    ramEnabled: mbc5.ramEnabled,
    romBank: mbc5.romBank,
    ramBank: mbc5.ramBank,
    rumble: mbc5.rumble,
  };
}

export function decodeGameboyMbc5(encoded, cartridge) {
  if (encoded === undefined) return { ...GAMEBOY_MBC5_CANONICAL };
  const source = encoded ?? {};
  const mbc5 = {
    ramEnabled: gameboyRequireBoolean(source.ramEnabled, 'mbc5.ramEnabled'),
    romBank: gameboyRequireInteger(source.romBank, 0, 511, 'mbc5.romBank'),
    ramBank: gameboyRequireInteger(source.ramBank, 0, 15, 'mbc5.ramBank'),
    rumble: gameboyRequireBoolean(source.rumble, 'mbc5.rumble'),
  };
  const kind = cartridge === null ? null : cartridge.controllerKind;
  if (kind !== 'MBC5'
    && (mbc5.ramEnabled || mbc5.romBank !== 1 || mbc5.ramBank !== 0 || mbc5.rumble)) {
    throw new Error('snapshot is not canonical: non-live mbc5 union member is nonzero');
  }
  if (kind === 'MBC5') {
    const width = cartridge.rumble ? 7 : 15;
    if (mbc5.ramBank > width) {
      throw new Error('snapshot is not canonical: mbc5 ram bank exceeds the type width');
    }
    if (!cartridge.rumble && mbc5.rumble) {
      throw new Error('snapshot is not canonical: rumble state on a non-rumble type');
    }
  }
  return mbc5;
}

// internal machine state (typed arrays) -> canonical encoded state.
// cartridge (or null) selects the live controller union member; the
// non-live members encode canonically whatever the internal state
// carries, mirroring the color schema.
export function encodeGameboyState(state, cartridge = null) {
  const kind = cartridge === null ? null : cartridge.controllerKind;
  const faulted = state.fault !== null;
  const channel = (entry, index, extra) => ({
    active: entry.active,
    dacOn: gameboyChannelDacOn(state.io, index),
    timerCountdownT: entry.timerCountdownT,
    lengthCounter: entry.lengthCounter,
    ...extra,
  });
  return {
    loaded: state.loaded,
    registers: {
      a: state.a, b: state.b, c: state.c, d: state.d,
      e: state.e, h: state.h, l: state.l, f: state.f & 0xf0,
    },
    sp: state.sp,
    pc: state.pc,
    ime: state.ime,
    pendingEi: state.pendingEi,
    halted: state.halted,
    haltBugFetchPending: state.haltBugFetchPending,
    stopped: state.stopped,
    ieBits: state.ieBits & 0x1f,
    ifBits: state.ifBits & 0x1f,
    vram: bytesToBase64(state.vram),
    wram: bytesToBase64(state.wram),
    oam: bytesToBase64(state.oam),
    hram: bytesToBase64(state.hram),
    cartridgeRam: bytesToBase64(state.cartridgeRam),
    mbc: kind === 'MBC1'
      ? {
        ramEnabled: state.mbc.ramEnabled,
        lowBankBits: state.mbc.lowBankBits,
        highBankBits: state.mbc.highBankBits,
        mode: state.mbc.mode,
      }
      : { ramEnabled: false, lowBankBits: 1, highBankBits: 0, mode: 0 },
    mbc2: encodeGameboyMbc2(
      kind === 'MBC2' ? state.mbc2 : GAMEBOY_MBC2_CANONICAL,
    ),
    mbc5: encodeGameboyMbc5(
      kind === 'MBC5' ? state.mbc5 : GAMEBOY_MBC5_CANONICAL,
    ),
    mbc3: encodeGameboyMbc3(
      kind === 'MBC3' ? state.mbc3 : GAMEBOY_MBC3_CANONICAL,
    ),
    io: { ...state.io },
    divider: state.divider,
    tima: state.tima,
    timerOverflowPending: state.timerOverflowPending,
    timerOverflowRemainingT: state.timerOverflowPending ? state.timerOverflowRemainingT : 0,
    serial: {
      active: state.serial.active,
      bitsRemaining: state.serial.active ? state.serial.bitsRemaining : 0,
      phaseT: state.serial.active && state.serial.clockSource
        ? Math.max(0, state.serial.phaseT) : 0,
      clockSource: state.serial.active && state.serial.clockSource,
    },
    joypadPreviousLines: state.joypadPreviousLines,
    lastInputMask: state.lastInputMask,
    lcdOn: state.lcdOn,
    ly: state.ly,
    dot: state.dot,
    mode: state.mode,
    mode3EndDot: state.mode3EndDot,
    mode3FirstPixelDot: state.mode3FirstPixelDot ?? 92,
    windowLineCounter: state.windowLineCounter,
    windowDrawnThisLine: state.windowDrawnThisLine,
    windowYCondition: state.windowYCondition,
    statLinePrevious: state.statLinePrevious,
    statCoincidence: state.statCoincidence,
    lcdStartup: state.lcdStartup,
    framePixels: bytesToBase64(packGameboyFramePixels(state.framePixels)),
    dma: {
      active: state.dma.active,
      sourceBase: state.dma.sourceBase,
      nextIndex: state.dma.active ? state.dma.nextIndex : 0,
      startDelayM: state.dma.active ? state.dma.startDelayM : 0,
    },
    audio: {
      power: state.audio.power,
      frameSequencerStep: state.audio.frameSequencerStep,
      waveRam: bytesToBase64(state.audio.waveRam),
      channels: [
        channel(state.audio.ch1, 0, {
          dutyPosition: state.audio.ch1.dutyPosition,
          envelopeVolume: state.audio.ch1.envelopeVolume,
          envelopeTimer: state.audio.ch1.envelopeTimer,
          sweepShadowFrequency: state.audio.ch1.sweepShadowFrequency,
          sweepTimer: state.audio.ch1.sweepTimer,
          sweepEnabled: state.audio.ch1.sweepEnabled,
          sweepNegateUsed: state.audio.ch1.sweepNegateUsed,
        }),
        channel(state.audio.ch2, 1, {
          dutyPosition: state.audio.ch2.dutyPosition,
          envelopeVolume: state.audio.ch2.envelopeVolume,
          envelopeTimer: state.audio.ch2.envelopeTimer,
        }),
        channel(state.audio.ch3, 2, {
          samplePosition: state.audio.ch3.samplePosition,
        }),
        channel(state.audio.ch4, 3, {
          lfsr: state.audio.ch4.lfsr,
          envelopeVolume: state.audio.ch4.envelopeVolume,
          envelopeTimer: state.audio.ch4.envelopeTimer,
        }),
      ],
      samplePhaseNumerator: state.audio.samplePhaseNumerator,
      sampleAccumLeft: state.audio.sampleAccumLeft,
      sampleAccumRight: state.audio.sampleAccumRight,
      sampleDacDotsLeft: state.audio.sampleDacDotsLeft,
      sampleDacDotsRight: state.audio.sampleDacDotsRight,
      sampleAccumDots: state.audio.sampleAccumDots,
    },
    quantumIndex: state.quantumIndex,
    fault: {
      code: faulted ? state.fault.code : null,
      pc: faulted ? state.fault.pc : 0,
      opcode: faulted ? state.fault.opcode : 0,
    },
    persistentDirty: state.persistentDirty,
    executionPhase: 'boundary',
  };
}

function gameboyRequireInteger(value, min, max, path) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return value;
}

function gameboyRequireBoolean(value, path) {
  if (typeof value !== 'boolean') {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return value;
}

function gameboyRequireBytes(value, length, path) {
  const bytes = base64ToBytes(value);
  if (bytes.length !== length) {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return bytes;
}

// stored io fields and the mask of bits each may carry. anything
// outside the mask is non-canonical.
export const GAMEBOY_IO_FIELD_MASKS = {
  joypadSelect: 0x30, sb: 0xff, scBits: 0x81, tma: 0xff, tac: 0x07,
  lcdc: 0xff, statEnable: 0x78, scy: 0xff, scx: 0xff, lyc: 0xff,
  bgp: 0xff, obp0: 0xff, obp1: 0xff, wy: 0xff, wx: 0xff, dmaLast: 0xff,
  nr10: 0x7f, nr11: 0xff, nr12: 0xff, nr13: 0xff, nr14: 0x47,
  nr21: 0xff, nr22: 0xff, nr23: 0xff, nr24: 0x47,
  nr30: 0x80, nr31: 0xff, nr32: 0x60, nr33: 0xff, nr34: 0x47,
  nr41: 0x3f, nr42: 0xff, nr43: 0xff, nr44: 0x40,
  nr50: 0xff, nr51: 0xff,
};

// canonical encoded state -> internal machine state. validates every
// range and canonicalization rule; throws before any mutation in the
// caller. cartridge is { type, ramSize } of the loaded cartridge, or
// null when nothing is loaded (then only an unloaded state decodes).
export function decodeGameboyState(encoded, cartridge) {
  if (encoded === null || typeof encoded !== 'object') {
    throw new Error('snapshot state must be an object');
  }
  const loaded = gameboyRequireBoolean(encoded.loaded, 'loaded');
  const ramSize = cartridge === null ? 0 : cartridge.ramSize;
  const registers = encoded.registers ?? {};
  const reg = (name) => gameboyRequireInteger(registers[name], 0, 255, `registers.${name}`);
  const f = reg('f');
  if ((f & 0x0f) !== 0) throw new Error('snapshot is not canonical: registers.f low nibble is nonzero');

  const io = {};
  for (const [field, mask] of Object.entries(GAMEBOY_IO_FIELD_MASKS)) {
    const value = gameboyRequireInteger(encoded.io?.[field], 0, 255, `io.${field}`);
    if ((value & ~mask) !== 0) {
      throw new Error(`snapshot is not canonical: io.${field} carries unused bits`);
    }
    io[field] = value;
  }

  const mbcEncoded = encoded.mbc ?? {};
  const mbc = {
    ramEnabled: gameboyRequireBoolean(mbcEncoded.ramEnabled, 'mbc.ramEnabled'),
    lowBankBits: gameboyRequireInteger(mbcEncoded.lowBankBits, 1, 31, 'mbc.lowBankBits'),
    highBankBits: gameboyRequireInteger(mbcEncoded.highBankBits, 0, 3, 'mbc.highBankBits'),
    mode: gameboyRequireInteger(mbcEncoded.mode, 0, 1, 'mbc.mode'),
  };
  if ((cartridge === null || cartridge.controllerKind !== 'MBC1')
    && (mbc.ramEnabled || mbc.lowBankBits !== 1 || mbc.highBankBits !== 0 || mbc.mode !== 0)) {
    throw new Error('snapshot is not canonical: non-live mbc1 union member is nonzero');
  }
  const mbc2 = decodeGameboyMbc2(encoded.mbc2, cartridge);
  const mbc5 = decodeGameboyMbc5(encoded.mbc5, cartridge);
  const mbc3 = decodeGameboyMbc3(encoded.mbc3, cartridge);
  const cartridgeRam = gameboyRequireBytes(encoded.cartridgeRam, ramSize, 'cartridgeRam');
  if (cartridge !== null && cartridge.controllerKind === 'MBC2'
    && cartridgeRam.some((byte) => (byte & 0xf0) !== 0)) {
    throw new Error('snapshot is not canonical: mbc2 internal ram cell carries a nonzero high nibble');
  }

  const timerOverflowPending = gameboyRequireBoolean(
    encoded.timerOverflowPending, 'timerOverflowPending',
  );
  const timerOverflowRemainingT = gameboyRequireInteger(
    encoded.timerOverflowRemainingT, 0, 8, 'timerOverflowRemainingT',
  );
  if (timerOverflowPending && timerOverflowRemainingT === 0) {
    throw new Error('snapshot is not canonical: timer overflow pending with zero delay');
  }
  if (!timerOverflowPending && timerOverflowRemainingT !== 0) {
    throw new Error('snapshot is not canonical: timer overflow delay nonzero while not pending');
  }

  const serialEncoded = encoded.serial ?? {};
  const serial = {
    active: gameboyRequireBoolean(serialEncoded.active, 'serial.active'),
    bitsRemaining: gameboyRequireInteger(serialEncoded.bitsRemaining, 0, 8, 'serial.bitsRemaining'),
    phaseT: gameboyRequireInteger(serialEncoded.phaseT, 0, 511, 'serial.phaseT'),
    clockSource: gameboyRequireBoolean(serialEncoded.clockSource, 'serial.clockSource'),
  };
  if (serial.active && serial.bitsRemaining === 0) {
    throw new Error('snapshot is not canonical: serial active with zero bits remaining');
  }
  if (!serial.active && (serial.bitsRemaining !== 0 || serial.phaseT !== 0 || serial.clockSource)) {
    throw new Error('snapshot is not canonical: serial fields nonzero while inactive');
  }
  if (serial.active !== ((io.scBits & 0x80) !== 0)) {
    throw new Error('snapshot is not canonical: serial.active disagrees with sc bit 7');
  }
  if (serial.clockSource && (io.scBits & 0x01) === 0) {
    throw new Error('snapshot is not canonical: serial clock source on external clock');
  }
  if (!serial.clockSource && serial.phaseT !== 0) {
    throw new Error('snapshot is not canonical: serial phase nonzero while not clock source');
  }

  const lcdOn = gameboyRequireBoolean(encoded.lcdOn, 'lcdOn');
  const ly = gameboyRequireInteger(encoded.ly, 0, 153, 'ly');
  const dot = gameboyRequireInteger(encoded.dot, 0, 455, 'dot');
  const mode = gameboyRequireInteger(encoded.mode, 0, 3, 'mode');
  const mode3EndDot = gameboyRequireInteger(encoded.mode3EndDot, 252, 375, 'mode3EndDot');
  const mode3FirstPixelDot = encoded.mode3FirstPixelDot === undefined
    ? mode3EndDot - 160
    : gameboyRequireInteger(encoded.mode3FirstPixelDot, 92, 99, 'mode3FirstPixelDot');
  if (mode3EndDot - mode3FirstPixelDot < 160 || mode3EndDot - mode3FirstPixelDot > 276) {
    throw new Error('snapshot is not canonical: mode3 end/first-pixel span out of range');
  }
  if (!lcdOn && ly !== 0) {
    throw new Error('snapshot is not canonical: ly nonzero while lcd off');
  }
  if (mode !== gameboyModeForState({ lcdOn, ly, dot, mode3EndDot, lcdStartup: encoded.lcdStartup === undefined ? false : gameboyRequireBoolean(encoded.lcdStartup, 'lcdStartup') })) {
    throw new Error('snapshot is not canonical: mode disagrees with ly, dot, and lcd state');
  }

  const dmaEncoded = encoded.dma ?? {};
  const dma = {
    active: gameboyRequireBoolean(dmaEncoded.active, 'dma.active'),
    sourceBase: gameboyRequireInteger(dmaEncoded.sourceBase, 0, 255, 'dma.sourceBase'),
    nextIndex: gameboyRequireInteger(dmaEncoded.nextIndex, 0, 159, 'dma.nextIndex'),
    startDelayM: gameboyRequireInteger(dmaEncoded.startDelayM, 0, 6, 'dma.startDelayM'),
  };
  if (!dma.active && (dma.nextIndex !== 0 || dma.startDelayM !== 0)) {
    throw new Error('snapshot is not canonical: dma fields nonzero while inactive');
  }

  const audioEncoded = encoded.audio ?? {};
  const power = gameboyRequireBoolean(audioEncoded.power, 'audio.power');
  const channelsEncoded = audioEncoded.channels;
  if (!Array.isArray(channelsEncoded) || channelsEncoded.length !== 4) {
    throw new Error('snapshot field out of range: audio.channels');
  }
  const lengthMax = [64, 64, 256, 64];
  const timerMax = [8192, 8192, 4096, 112 << 15];
  const channels = channelsEncoded.map((entry, index) => {
    const path = `audio.channels[${index}]`;
    const active = gameboyRequireBoolean(entry?.active, `${path}.active`);
    const dacOn = gameboyRequireBoolean(entry?.dacOn, `${path}.dacOn`);
    if (dacOn !== gameboyChannelDacOn(io, index)) {
      throw new Error(`snapshot is not canonical: ${path}.dacOn disagrees with stored registers`);
    }
    if (active && (!dacOn || !power)) {
      throw new Error(`snapshot is not canonical: ${path} active with dac or power off`);
    }
    return {
      active,
      timerCountdownT: gameboyRequireInteger(entry.timerCountdownT, 0, timerMax[index], `${path}.timerCountdownT`),
      lengthCounter: gameboyRequireInteger(entry.lengthCounter, 0, lengthMax[index], `${path}.lengthCounter`),
    };
  });
  const envelope = (entry, index) => ({
    envelopeVolume: gameboyRequireInteger(entry.envelopeVolume, 0, 15, `audio.channels[${index}].envelopeVolume`),
    envelopeTimer: gameboyRequireInteger(entry.envelopeTimer, 0, 8, `audio.channels[${index}].envelopeTimer`),
  });
  const duty = (entry, index) => ({
    dutyPosition: gameboyRequireInteger(entry.dutyPosition, 0, 7, `audio.channels[${index}].dutyPosition`),
  });
  const ch1 = {
    ...channels[0], ...duty(channelsEncoded[0], 0), ...envelope(channelsEncoded[0], 0),
    sweepShadowFrequency: gameboyRequireInteger(channelsEncoded[0].sweepShadowFrequency, 0, 2047, 'audio.channels[0].sweepShadowFrequency'),
    sweepTimer: gameboyRequireInteger(channelsEncoded[0].sweepTimer, 0, 8, 'audio.channels[0].sweepTimer'),
    sweepEnabled: gameboyRequireBoolean(channelsEncoded[0].sweepEnabled, 'audio.channels[0].sweepEnabled'),
    sweepNegateUsed: gameboyRequireBoolean(channelsEncoded[0].sweepNegateUsed, 'audio.channels[0].sweepNegateUsed'),
  };
  const ch2 = { ...channels[1], ...duty(channelsEncoded[1], 1), ...envelope(channelsEncoded[1], 1) };
  const ch3 = {
    ...channels[2],
    samplePosition: gameboyRequireInteger(channelsEncoded[2].samplePosition, 0, 31, 'audio.channels[2].samplePosition'),
  };
  const ch4 = {
    ...channels[3], ...envelope(channelsEncoded[3], 3),
    lfsr: gameboyRequireInteger(channelsEncoded[3].lfsr, 0, 32767, 'audio.channels[3].lfsr'),
  };

  const faultEncoded = encoded.fault ?? {};
  if (faultEncoded.code !== null && !GAMEBOY_FAULT_CODES.includes(faultEncoded.code)) {
    throw new Error('snapshot field out of range: fault.code');
  }
  const faultPc = gameboyRequireInteger(faultEncoded.pc, 0, 65535, 'fault.pc');
  const faultOpcode = gameboyRequireInteger(faultEncoded.opcode, 0, 255, 'fault.opcode');
  if (faultEncoded.code === null && (faultPc !== 0 || faultOpcode !== 0)) {
    throw new Error('snapshot is not canonical: fault fields nonzero while not faulted');
  }

  if (encoded.executionPhase !== 'boundary') {
    throw new Error('snapshot phase is not a quantum boundary; mid-quantum snapshots are not supported');
  }

  return {
    loaded,
    a: reg('a'), b: reg('b'), c: reg('c'), d: reg('d'),
    e: reg('e'), h: reg('h'), l: reg('l'), f,
    sp: gameboyRequireInteger(encoded.sp, 0, 65535, 'sp'),
    pc: gameboyRequireInteger(encoded.pc, 0, 65535, 'pc'),
    ime: gameboyRequireBoolean(encoded.ime, 'ime'),
    pendingEi: gameboyRequireBoolean(encoded.pendingEi, 'pendingEi'),
    halted: gameboyRequireBoolean(encoded.halted, 'halted'),
    haltBugFetchPending: gameboyRequireBoolean(encoded.haltBugFetchPending, 'haltBugFetchPending'),
    stopped: gameboyRequireBoolean(encoded.stopped, 'stopped'),
    ieBits: gameboyRequireInteger(encoded.ieBits, 0, 31, 'ieBits'),
    ifBits: gameboyRequireInteger(encoded.ifBits, 0, 31, 'ifBits'),
    vram: gameboyRequireBytes(encoded.vram, 8192, 'vram'),
    wram: gameboyRequireBytes(encoded.wram, 8192, 'wram'),
    oam: gameboyRequireBytes(encoded.oam, 160, 'oam'),
    hram: gameboyRequireBytes(encoded.hram, 127, 'hram'),
    cartridgeRam,
    mbc,
    mbc2,
    mbc5,
    mbc3,
    io,
    divider: gameboyRequireInteger(encoded.divider, 0, 65535, 'divider'),
    tima: gameboyRequireInteger(encoded.tima, 0, 255, 'tima'),
    timerOverflowPending,
    timerOverflowRemainingT,
    serial,
    joypadPreviousLines: gameboyRequireInteger(encoded.joypadPreviousLines, 0, 15, 'joypadPreviousLines'),
    lastInputMask: gameboyRequireInteger(encoded.lastInputMask, 0, 255, 'lastInputMask'),
    lcdOn,
    ly,
    dot,
    mode,
    mode3EndDot,
    mode3FirstPixelDot,
    windowLineCounter: gameboyRequireInteger(encoded.windowLineCounter, 0, 144, 'windowLineCounter'),
    windowDrawnThisLine: gameboyRequireBoolean(encoded.windowDrawnThisLine, 'windowDrawnThisLine'),
    windowYCondition: encoded.windowYCondition === undefined ? false : gameboyRequireBoolean(encoded.windowYCondition, 'windowYCondition'),
    statLinePrevious: gameboyRequireBoolean(encoded.statLinePrevious, 'statLinePrevious'),
    statCoincidence: encoded.statCoincidence === undefined ? false : gameboyRequireBoolean(encoded.statCoincidence, 'statCoincidence'),
    lcdStartup: encoded.lcdStartup === undefined ? false : gameboyRequireBoolean(encoded.lcdStartup, 'lcdStartup'),
    framePixels: unpackGameboyFramePixels(gameboyRequireBytes(encoded.framePixels, 5760, 'framePixels')),
    dma,
    audio: {
      power,
      frameSequencerStep: gameboyRequireInteger(audioEncoded.frameSequencerStep, 0, 7, 'audio.frameSequencerStep'),
      waveRam: gameboyRequireBytes(audioEncoded.waveRam, 16, 'audio.waveRam'),
      ch1, ch2, ch3, ch4,
      samplePhaseNumerator: gameboyRequireInteger(
        audioEncoded.samplePhaseNumerator, 0, GAMEBOY_SYSTEM_CLOCK_HZ - 1, 'audio.samplePhaseNumerator',
      ),
      sampleAccumLeft: audioEncoded.sampleAccumLeft === undefined ? 0
        : gameboyRequireInteger(audioEncoded.sampleAccumLeft, 0, 60 * 8 * 128, 'audio.sampleAccumLeft'),
      sampleAccumRight: audioEncoded.sampleAccumRight === undefined ? 0
        : gameboyRequireInteger(audioEncoded.sampleAccumRight, 0, 60 * 8 * 128, 'audio.sampleAccumRight'),
      sampleDacDotsLeft: audioEncoded.sampleDacDotsLeft === undefined ? 0
        : gameboyRequireInteger(audioEncoded.sampleDacDotsLeft, 0, 128, 'audio.sampleDacDotsLeft'),
      sampleDacDotsRight: audioEncoded.sampleDacDotsRight === undefined ? 0
        : gameboyRequireInteger(audioEncoded.sampleDacDotsRight, 0, 128, 'audio.sampleDacDotsRight'),
      sampleAccumDots: audioEncoded.sampleAccumDots === undefined ? 0
        : gameboyRequireInteger(audioEncoded.sampleAccumDots, 0, 128, 'audio.sampleAccumDots'),
    },
    quantumIndex: gameboyRequireInteger(encoded.quantumIndex, 0, Number.MAX_SAFE_INTEGER, 'quantumIndex'),
    fault: faultEncoded.code === null ? null : { code: faultEncoded.code, pc: faultPc, opcode: faultOpcode },
    persistentDirty: gameboyRequireBoolean(encoded.persistentDirty, 'persistentDirty'),
  };
}

export function computeGameboyStateHash({ cartridge, encodedState }) {
  return canonicalHashHex({
    stateSchemaVersion: GAMEBOY_STATE_SCHEMA_VERSION,
    behavioralSpecVersion: GAMEBOY_BEHAVIORAL_SPEC_VERSION,
    cartridge: cartridge === null ? null : {
      romHash: cartridge.romHash,
      romSize: cartridge.romSize,
      type: cartridge.type,
      ramSize: cartridge.ramSize,
    },
    audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
    audioMapping: GAMEBOY_AUDIO_MAPPING_ID,
    state: encodedState,
  });
}
