// game boy family state schema, version 3: the color delta against
// schema v2 (docs/gameboy-color-behavioral-spec.md v1, complete
// machine state delta). one family, one schema id; the dmg core keeps
// emitting v2 and the color core emits v3, and neither silently
// restores the other's version. encoding choices declared here:
// json plus base64 regions as v2; frame pixels are 15-bit bgr555
// values packed two bytes per pixel little-endian, bit 15 canonically
// zero; controller state is a tagged union (mbc1 fields and mbc5
// fields both present, the non-live member canonically pinned);
// serial phase is denominated in dots at either cpu speed.

import { base64ToBytes, bytesToBase64, canonicalHashHex } from './hash.js';
import {
  GAMEBOY_AUDIO_MAPPING_ID,
  GAMEBOY_AUDIO_SAMPLE_RATE,
  GAMEBOY_FAULT_CODES,
  GAMEBOY_IO_FIELD_MASKS,
  GAMEBOY_SYSTEM_CLOCK_HZ,
  GAMEBOY_MBC2_CANONICAL,
  GAMEBOY_MBC3_CANONICAL,
  decodeGameboyMbc2,
  decodeGameboyMbc3,
  decodeGameboyMbc5,
  encodeGameboyMbc2,
  encodeGameboyMbc3,
  gameboyChannelDacOn,
  gameboyModeForState,
} from './gameboy-state-schema.js';

export const GAMEBOY_COLOR_STATE_SCHEMA_VERSION = 3;
export const GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION = 1;

export const GAMEBOY_COLOR_STATE_SCHEMA = {
  id: 'corebump.gameboy.state',
  version: GAMEBOY_COLOR_STATE_SCHEMA_VERSION,
  behavioralSpecVersion: 1,
  colorBehavioralSpecVersion: GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION,
  encoding: 'json-base64-v1',
  hashAlgorithm: 'sha256-canonical-json-v1',
  cartridgeHashAlgorithm: 'sha256-rom-bytes-hex-v1',
  completeness: 'complete',
  privateExtension: 'none; header privateExtension section is present and null',
  snapshotPhase: 'quantum-boundary-only',
  audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
  audioMapping: GAMEBOY_AUDIO_MAPPING_ID,
  sampleAccumulator: 'integer phase numerator against the dot clock; samples per quantum are speed-independent',
  pixelPacking: '15-bit bgr555 per pixel, two bytes little-endian, bit 15 canonically zero, 46080 bytes',
  headerFields: [
    'coreId', 'coreVersion', 'romHash', 'romSize', 'cartridgeType',
    'cartridgeRamSize', 'battery', 'quantumIndex', 'inputManifestHash',
    'stateSchemaVersion', 'behavioralSpecVersion',
    'colorBehavioralSpecVersion', 'machineMode', 'cgbFlag',
    'controllerKind', 'infrared', 'optionalControllers', 'completeness',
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
    { path: 'haltBugFetchPending', type: 'boolean' },
    { path: 'stopped', type: 'boolean' },
    { path: 'ieBits', type: 'integer', min: 0, max: 31 },
    { path: 'ifBits', type: 'integer', min: 0, max: 31 },
    { path: 'vram', type: 'bytes', length: 16384, encoding: 'base64', note: 'bank 0 then bank 1; bank 1 canonically zero in compat mode' },
    { path: 'wram', type: 'bytes', length: 32768, encoding: 'base64', note: 'banks 0-7; banks 2-7 canonically zero in compat mode; echo is a mirror, not state' },
    { path: 'oam', type: 'bytes', length: 160, encoding: 'base64' },
    { path: 'hram', type: 'bytes', length: 127, encoding: 'base64' },
    { path: 'cartridgeRam', type: 'bytes', encoding: 'base64', note: 'declared size: 0, 512 (mbc2 internal nibble cells, one nibble per byte, high nibble canonically zero), 2048, 8192, 32768, 65536, or 131072' },
    { path: 'mbc', type: 'object', note: 'mbc1 union member; canonical unless controllerKind is MBC1' },
    { path: 'mbc2', type: 'object', note: 'mbc2 union member {ramEnabled, romBank 1-15 stored unmasked}; canonical unless controllerKind is MBC2; additive, absent in older v3 snapshots decodes canonical. the 512 internal nibble cells are cartridgeRam; live in compat mode exactly as in cgb mode' },
    { path: 'mbc5', type: 'object', note: 'mbc5 union member {ramEnabled, romBank 0-511, ramBank, rumble}; canonical unless controllerKind is MBC5; additive, absent in older v3 snapshots decodes canonical' },
    { path: 'mbc3', type: 'object', note: 'mbc3 union member {ramEnabled, romBank 1-127, select, latchArmed, rtc}; canonical unless controllerKind is MBC3; additive, absent in older v3 snapshots decodes canonical; rtc canonical zero on non-timer types' },
    { path: 'io', type: 'object', note: 'stored dmg register fields; bgp/obp0/obp1 canonically at boot values in cgb mode; scBits carries bits 7/1/0 in cgb mode, bit 1 canonically zero in compat' },
    { path: 'divider', type: 'integer', min: 0, max: 65535 },
    { path: 'tima', type: 'integer', min: 0, max: 255 },
    { path: 'timerOverflowPending', type: 'boolean' },
    { path: 'timerOverflowRemainingT', type: 'integer', min: 0, max: 8, note: 'cpu t-cycles; canonically 0 when not pending' },
    { path: 'serial', type: 'object', note: 'phaseDots denominated in dots at either speed and clock select; canonically 0 unless clockSource' },
    { path: 'joypadPreviousLines', type: 'integer', min: 0, max: 15 },
    { path: 'lastInputMask', type: 'integer', min: 0, max: 255 },
    { path: 'lcdOn', type: 'boolean' },
    { path: 'ly', type: 'integer', min: 0, max: 153 },
    { path: 'dot', type: 'integer', min: 0, max: 455 },
    { path: 'mode', type: 'integer', min: 0, max: 3 },
    { path: 'mode3EndDot', type: 'integer', min: 252, max: 375, note: 'captured at mode 3 start including window/object fetch penalties' },
    { path: 'mode3FirstPixelDot', type: 'integer', min: 92, max: 99, note: 'additive, absent in older snapshots derives mode3EndDot - 160' },
    { path: 'windowLineCounter', type: 'integer', min: 0, max: 144 },
    { path: 'windowDrawnThisLine', type: 'boolean' },
    { path: 'windowYCondition', type: 'boolean', note: 'wy==ly latched at scanline start; additive, absent in older snapshots decodes false' },
    { path: 'statLinePrevious', type: 'boolean' },
    { path: 'statCoincidence', type: 'boolean', note: 'latched while lcd off' },
    { path: 'lcdStartup', type: 'boolean', note: 'first line after lcd enable reports mode 0 for 80 dots' },
    { path: 'framePixels', type: 'pixels', width: 160, height: 144, encoding: 'base64-bgr555-le', length: 46080 },
    { path: 'dma', type: 'object', note: 'oam dma as schema v2' },
    { path: 'audio', type: 'object', note: 'as schema v2; sample phase against the dot clock' },
    { path: 'cgb.mode', type: 'enum', values: ['cgb', 'dmg-compat'] },
    { path: 'cgb.doubleSpeed', type: 'boolean', note: 'canonically false in compat mode' },
    { path: 'cgb.key1Prepare', type: 'boolean', note: 'canonically false in compat mode' },
    { path: 'cgb.speedSwitchStallDots', type: 'integer', min: 0, max: 8192 },
    { path: 'cgb.vbk', type: 'integer', min: 0, max: 1, note: 'canonically 0 in compat mode' },
    { path: 'cgb.svbk', type: 'integer', min: 0, max: 7, note: 'as written including 0 (effective bank treats 0 as 1); canonically 1 in compat mode' },
    { path: 'cgb.bgPaletteRam', type: 'bytes', length: 64, encoding: 'base64', note: 'odd bytes bit 7 canonically zero' },
    { path: 'cgb.objPaletteRam', type: 'bytes', length: 64, encoding: 'base64', note: 'odd bytes bit 7 canonically zero' },
    { path: 'cgb.bcpsIndex', type: 'integer', min: 0, max: 63 },
    { path: 'cgb.bcpsAutoIncrement', type: 'boolean' },
    { path: 'cgb.ocpsIndex', type: 'integer', min: 0, max: 63 },
    { path: 'cgb.ocpsAutoIncrement', type: 'boolean' },
    { path: 'cgb.vramDma', type: 'object', note: '{source, destination, destinationCounter, active, mode, remaining, cancelledReadable, blockHaltDots}; destinationCounter is the full 16-bit counter whose overflow aborts the transfer, additive (absent derives destination); canonically inactive in compat mode' },
    { path: 'cgb.rpStored', type: 'integer', min: 0, max: 255, note: 'bits 6 and 0 only; canonically 0x01 in compat mode; sensor bit derived dark (uncoupled)' },
    { path: 'cgb.undocumented72', type: 'integer', min: 0, max: 255 },
    { path: 'cgb.undocumented73', type: 'integer', min: 0, max: 255 },
    { path: 'cgb.undocumented74', type: 'integer', min: 0, max: 255, note: 'canonically 0 in compat mode' },
    { path: 'cgb.undocumented75', type: 'integer', min: 0, max: 255, note: 'bits 6-4 only in storage' },
    { path: 'quantumIndex', type: 'integer', min: 0 },
    { path: 'fault', type: 'object' },
    { path: 'persistentDirty', type: 'boolean' },
    { path: 'executionPhase', type: 'enum', values: ['boundary'] },
  ],
  canonicalization: [
    'compat mode pins every cgb-only field (speed, vbk, svbk, palette indices, vram dma, rp, 0xff74, vram bank 1, wram banks 2-7); palette ram contents are carried as rendering state',
    'palette ram odd bytes have bit 7 zero; frame pixel bit 15 is zero',
    'exactly one controller union member is live; the others are canonical and a non-canonical member rejects',
    'vram dma active/cancelledReadable/remaining form a reachable combination only',
    'a version 2 snapshot does not restore here and a version 3 snapshot does not restore into the dmg core; no silent cross-version restore',
    'non-canonical snapshots are rejected without mutation',
  ],
  derivedNotState: [
    'key0 and opri read-backs (functions of machine mode)',
    'pcm12/pcm34 amplitudes (functions of audio channel state)',
    'infrared sensor bit while uncoupled (constant dark)',
    'effective wram/rom/ram banks (functions of stored registers and image size)',
    'shell color correction of raw bgr555 values',
    'echo ram contents, coincidence flag, emitted frame once handed to the shell',
  ],
};

const MBC1_CANONICAL = { ramEnabled: false, lowBankBits: 1, highBankBits: 0, mode: 0 };
const MBC5_CANONICAL = { ramEnabled: false, romBank: 1, ramBank: 0, rumble: false };

export function packGameboyColorFramePixels(pixels) {
  const packed = new Uint8Array(46080);
  for (let index = 0; index < 23040; index += 1) {
    packed[index * 2] = pixels[index] & 0xff;
    packed[index * 2 + 1] = (pixels[index] >> 8) & 0x7f;
  }
  return packed;
}

export function unpackGameboyColorFramePixels(packed) {
  const pixels = new Uint16Array(23040);
  for (let index = 0; index < 23040; index += 1) {
    if ((packed[index * 2 + 1] & 0x80) !== 0) {
      throw new Error('snapshot is not canonical: frame pixel bit 15 is set');
    }
    pixels[index] = packed[index * 2] | (packed[index * 2 + 1] << 8);
  }
  return pixels;
}

export function encodeGameboyColorState(state, cartridge) {
  const faulted = state.fault !== null;
  const kind = cartridge === null ? 'rom-only' : cartridge.controllerKind;
  const channel = (entry, index, extra) => ({
    active: entry.active,
    dacOn: gameboyChannelDacOn(state.io, index),
    timerCountdownT: entry.timerCountdownT,
    lengthCounter: entry.lengthCounter,
    ...extra,
  });
  const cgb = state.cgb;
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
    mbc: kind === 'MBC1' ? { ...state.mbc } : { ...MBC1_CANONICAL },
    mbc2: encodeGameboyMbc2(kind === 'MBC2' ? state.mbc2 : GAMEBOY_MBC2_CANONICAL),
    mbc5: kind === 'MBC5' ? { ...state.mbc5 } : { ...MBC5_CANONICAL },
    mbc3: kind === 'MBC3'
      ? encodeGameboyMbc3(state.mbc3)
      : encodeGameboyMbc3(GAMEBOY_MBC3_CANONICAL),
    io: { ...state.io },
    divider: state.divider,
    tima: state.tima,
    timerOverflowPending: state.timerOverflowPending,
    timerOverflowRemainingT: state.timerOverflowPending ? state.timerOverflowRemainingT : 0,
    serial: {
      active: state.serial.active,
      bitsRemaining: state.serial.active ? state.serial.bitsRemaining : 0,
      phaseDots: state.serial.active && state.serial.clockSource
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
    framePixels: bytesToBase64(packGameboyColorFramePixels(state.framePixels)),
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
    cgb: {
      mode: cgb.mode === 'cgb' ? 'cgb' : 'dmg-compat',
      doubleSpeed: cgb.doubleSpeed,
      key1Prepare: cgb.key1Prepare,
      speedSwitchStallDots: cgb.speedSwitchStallDots,
      vbk: cgb.vbk,
      svbk: cgb.svbk,
      bgPaletteRam: bytesToBase64(cgb.bgPaletteRam),
      objPaletteRam: bytesToBase64(cgb.objPaletteRam),
      bcpsIndex: cgb.bcpsIndex,
      bcpsAutoIncrement: cgb.bcpsAutoIncrement,
      ocpsIndex: cgb.ocpsIndex,
      ocpsAutoIncrement: cgb.ocpsAutoIncrement,
      vramDma: { ...cgb.vramDma },
      rpStored: cgb.rpStored,
      undocumented72: cgb.undocumented72,
      undocumented73: cgb.undocumented73,
      undocumented74: cgb.undocumented74,
      undocumented75: cgb.undocumented75,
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

function requireInteger(value, min, max, path) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return value;
}

function requireBoolean(value, path) {
  if (typeof value !== 'boolean') {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return value;
}

function requireBytes(value, length, path) {
  const bytes = base64ToBytes(value);
  if (bytes.length !== length) {
    throw new Error(`snapshot field out of range: ${path}`);
  }
  return bytes;
}

function canonicalFail(what) {
  throw new Error(`snapshot is not canonical: ${what}`);
}

export function decodeGameboyColorState(encoded, cartridge) {
  if (encoded === null || typeof encoded !== 'object') {
    throw new Error('snapshot state must be an object');
  }
  if (cartridge === null) {
    throw new Error('no cartridge loaded; load media before restoring a snapshot');
  }
  const loaded = requireBoolean(encoded.loaded, 'loaded');
  const registers = encoded.registers ?? {};
  const reg = (name) => requireInteger(registers[name], 0, 255, `registers.${name}`);
  const f = reg('f');
  if ((f & 0x0f) !== 0) canonicalFail('registers.f low nibble is nonzero');

  const cgbEncoded = encoded.cgb ?? {};
  const mode = cgbEncoded.mode;
  if (mode !== 'cgb' && mode !== 'dmg-compat') {
    throw new Error('snapshot field out of range: cgb.mode');
  }
  if (mode !== cartridge.mode) {
    throw new Error(`snapshot machine mode mismatch: snapshot is ${mode}, loaded cartridge runs ${cartridge.mode}`);
  }
  const compat = mode === 'dmg-compat';

  const io = {};
  for (const [field, mask] of Object.entries(GAMEBOY_IO_FIELD_MASKS)) {
    const effectiveMask = field === 'scBits' ? (compat ? 0x81 : 0x83) : mask;
    const value = requireInteger(encoded.io?.[field], 0, 255, `io.${field}`);
    if ((value & ~effectiveMask) !== 0) {
      canonicalFail(`io.${field} carries unused bits`);
    }
    io[field] = value;
  }
  if (!compat && (io.bgp !== 0xfc || io.obp0 !== 0xff || io.obp1 !== 0xff)) {
    canonicalFail('bgp/obp0/obp1 not at boot values in cgb mode');
  }

  const mbcEncoded = encoded.mbc ?? {};
  const mbc = {
    ramEnabled: requireBoolean(mbcEncoded.ramEnabled, 'mbc.ramEnabled'),
    lowBankBits: requireInteger(mbcEncoded.lowBankBits, 1, 31, 'mbc.lowBankBits'),
    highBankBits: requireInteger(mbcEncoded.highBankBits, 0, 3, 'mbc.highBankBits'),
    mode: requireInteger(mbcEncoded.mode, 0, 1, 'mbc.mode'),
  };
  const kind = cartridge.controllerKind;
  if (kind !== 'MBC1'
    && (mbc.ramEnabled || mbc.lowBankBits !== 1 || mbc.highBankBits !== 0 || mbc.mode !== 0)) {
    canonicalFail('non-live mbc1 union member is nonzero');
  }
  let mbc2;
  let mbc5;
  let mbc3;
  try {
    mbc2 = decodeGameboyMbc2(encoded.mbc2, cartridge);
    mbc5 = decodeGameboyMbc5(encoded.mbc5, cartridge);
    mbc3 = decodeGameboyMbc3(encoded.mbc3, cartridge);
  } catch (error) {
    canonicalFail(error.message.replace(/^snapshot (field out of range|is not canonical): /, ''));
  }
  const cartridgeRam = requireBytes(encoded.cartridgeRam, cartridge.ramSize, 'cartridgeRam');
  if (kind === 'MBC2' && cartridgeRam.some((byte) => (byte & 0xf0) !== 0)) {
    canonicalFail('mbc2 internal ram cell carries a nonzero high nibble');
  }

  const timerOverflowPending = requireBoolean(encoded.timerOverflowPending, 'timerOverflowPending');
  const timerOverflowRemainingT = requireInteger(
    encoded.timerOverflowRemainingT, 0, 8, 'timerOverflowRemainingT',
  );
  if (timerOverflowPending === (timerOverflowRemainingT === 0)) {
    canonicalFail('timer overflow pending/delay combination');
  }

  const serialEncoded = encoded.serial ?? {};
  const serial = {
    active: requireBoolean(serialEncoded.active, 'serial.active'),
    bitsRemaining: requireInteger(serialEncoded.bitsRemaining, 0, 8, 'serial.bitsRemaining'),
    phaseT: requireInteger(serialEncoded.phaseDots, 0, 511, 'serial.phaseDots'),
    clockSource: requireBoolean(serialEncoded.clockSource, 'serial.clockSource'),
  };
  if (serial.active && serial.bitsRemaining === 0) canonicalFail('serial active with zero bits');
  if (!serial.active && (serial.bitsRemaining !== 0 || serial.phaseT !== 0 || serial.clockSource)) {
    canonicalFail('serial fields nonzero while inactive');
  }
  if (serial.active !== ((io.scBits & 0x80) !== 0)) canonicalFail('serial.active disagrees with sc bit 7');
  if (serial.clockSource && (io.scBits & 0x01) === 0) canonicalFail('serial clock source on external clock');
  if (!serial.clockSource && serial.phaseT !== 0) canonicalFail('serial phase nonzero while not clock source');

  const lcdOn = requireBoolean(encoded.lcdOn, 'lcdOn');
  const ly = requireInteger(encoded.ly, 0, 153, 'ly');
  const dot = requireInteger(encoded.dot, 0, 455, 'dot');
  const ppuMode = requireInteger(encoded.mode, 0, 3, 'mode');
  const mode3EndDot = requireInteger(encoded.mode3EndDot, 252, 375, 'mode3EndDot');
  const mode3FirstPixelDot = encoded.mode3FirstPixelDot === undefined
    ? mode3EndDot - 160
    : requireInteger(encoded.mode3FirstPixelDot, 92, 99, 'mode3FirstPixelDot');
  if (mode3EndDot - mode3FirstPixelDot < 160 || mode3EndDot - mode3FirstPixelDot > 276) {
    canonicalFail('mode3 end/first-pixel span out of range');
  }
  if (!lcdOn && ly !== 0) canonicalFail('ly nonzero while lcd off');
  if (ppuMode !== gameboyModeForState({ lcdOn, ly, dot, mode3EndDot, lcdStartup: encoded.lcdStartup === undefined ? false : requireBoolean(encoded.lcdStartup, 'lcdStartup') })) {
    canonicalFail('mode disagrees with ly, dot, and lcd state');
  }

  const dmaEncoded = encoded.dma ?? {};
  const dma = {
    active: requireBoolean(dmaEncoded.active, 'dma.active'),
    sourceBase: requireInteger(dmaEncoded.sourceBase, 0, 255, 'dma.sourceBase'),
    nextIndex: requireInteger(dmaEncoded.nextIndex, 0, 159, 'dma.nextIndex'),
    startDelayM: requireInteger(dmaEncoded.startDelayM, 0, 6, 'dma.startDelayM'),
  };
  if (!dma.active && (dma.nextIndex !== 0 || dma.startDelayM !== 0)) {
    canonicalFail('dma fields nonzero while inactive');
  }

  const audioEncoded = encoded.audio ?? {};
  const power = requireBoolean(audioEncoded.power, 'audio.power');
  const channelsEncoded = audioEncoded.channels;
  if (!Array.isArray(channelsEncoded) || channelsEncoded.length !== 4) {
    throw new Error('snapshot field out of range: audio.channels');
  }
  const lengthMax = [64, 64, 256, 64];
  const timerMax = [8192, 8192, 4096, 112 << 15];
  const channels = channelsEncoded.map((entry, index) => {
    const path = `audio.channels[${index}]`;
    const active = requireBoolean(entry?.active, `${path}.active`);
    const dacOn = requireBoolean(entry?.dacOn, `${path}.dacOn`);
    if (dacOn !== gameboyChannelDacOn(io, index)) {
      canonicalFail(`${path}.dacOn disagrees with stored registers`);
    }
    if (active && (!dacOn || !power)) canonicalFail(`${path} active with dac or power off`);
    return {
      active,
      timerCountdownT: requireInteger(entry.timerCountdownT, 0, timerMax[index], `${path}.timerCountdownT`),
      lengthCounter: requireInteger(entry.lengthCounter, 0, lengthMax[index], `${path}.lengthCounter`),
    };
  });
  const envelope = (entry, index) => ({
    envelopeVolume: requireInteger(entry.envelopeVolume, 0, 15, `audio.channels[${index}].envelopeVolume`),
    envelopeTimer: requireInteger(entry.envelopeTimer, 0, 8, `audio.channels[${index}].envelopeTimer`),
  });
  const duty = (entry, index) => ({
    dutyPosition: requireInteger(entry.dutyPosition, 0, 7, `audio.channels[${index}].dutyPosition`),
  });
  const ch1 = {
    ...channels[0], ...duty(channelsEncoded[0], 0), ...envelope(channelsEncoded[0], 0),
    sweepShadowFrequency: requireInteger(channelsEncoded[0].sweepShadowFrequency, 0, 2047, 'audio.channels[0].sweepShadowFrequency'),
    sweepTimer: requireInteger(channelsEncoded[0].sweepTimer, 0, 8, 'audio.channels[0].sweepTimer'),
    sweepEnabled: requireBoolean(channelsEncoded[0].sweepEnabled, 'audio.channels[0].sweepEnabled'),
    sweepNegateUsed: requireBoolean(channelsEncoded[0].sweepNegateUsed, 'audio.channels[0].sweepNegateUsed'),
  };
  const ch2 = { ...channels[1], ...duty(channelsEncoded[1], 1), ...envelope(channelsEncoded[1], 1) };
  const ch3 = {
    ...channels[2],
    samplePosition: requireInteger(channelsEncoded[2].samplePosition, 0, 31, 'audio.channels[2].samplePosition'),
  };
  const ch4 = {
    ...channels[3], ...envelope(channelsEncoded[3], 3),
    lfsr: requireInteger(channelsEncoded[3].lfsr, 0, 32767, 'audio.channels[3].lfsr'),
  };

  const vram = requireBytes(encoded.vram, 16384, 'vram');
  const wram = requireBytes(encoded.wram, 32768, 'wram');
  const bgPaletteRam = requireBytes(cgbEncoded.bgPaletteRam, 64, 'cgb.bgPaletteRam');
  const objPaletteRam = requireBytes(cgbEncoded.objPaletteRam, 64, 'cgb.objPaletteRam');
  for (const [name, ram] of [['bgPaletteRam', bgPaletteRam], ['objPaletteRam', objPaletteRam]]) {
    for (let index = 1; index < 64; index += 2) {
      if ((ram[index] & 0x80) !== 0) canonicalFail(`${name} odd byte bit 7 is set`);
    }
  }

  const vramDmaEncoded = cgbEncoded.vramDma ?? {};
  const vramDma = {
    source: requireInteger(vramDmaEncoded.source, 0, 65535, 'cgb.vramDma.source'),
    destination: requireInteger(vramDmaEncoded.destination, 0x8000, 0x9ff0, 'cgb.vramDma.destination'),
    destinationCounter: vramDmaEncoded.destinationCounter === undefined
      ? requireInteger(vramDmaEncoded.destination, 0x8000, 0x9ff0, 'cgb.vramDma.destination')
      : requireInteger(vramDmaEncoded.destinationCounter, 0, 65535, 'cgb.vramDma.destinationCounter'),
    active: requireBoolean(vramDmaEncoded.active, 'cgb.vramDma.active'),
    mode: vramDmaEncoded.mode,
    remaining: requireInteger(vramDmaEncoded.remaining, 0, 128, 'cgb.vramDma.remaining'),
    cancelledReadable: requireBoolean(vramDmaEncoded.cancelledReadable, 'cgb.vramDma.cancelledReadable'),
    blockHaltDots: requireInteger(vramDmaEncoded.blockHaltDots, 0, 32, 'cgb.vramDma.blockHaltDots'),
  };
  if (vramDma.mode !== 'gdma' && vramDma.mode !== 'hblank') {
    throw new Error('snapshot field out of range: cgb.vramDma.mode');
  }
  if ((vramDma.source & 0x0f) !== 0 || (vramDma.destination & 0x0f) !== 0
    || (vramDma.destinationCounter & 0x0f) !== 0
    || (vramDma.destinationCounter & 0x1ff0) !== (vramDma.destination & 0x1ff0)) {
    canonicalFail('vram dma addresses are not 16-byte aligned');
  }
  if (vramDma.active && (vramDma.remaining < 1 || vramDma.cancelledReadable)) {
    canonicalFail('vram dma active combination');
  }
  if (vramDma.cancelledReadable && (vramDma.active || vramDma.remaining < 1)) {
    canonicalFail('vram dma cancelled-remainder combination');
  }
  if (!vramDma.active && !vramDma.cancelledReadable && vramDma.remaining !== 0) {
    canonicalFail('vram dma remaining nonzero while idle');
  }
  if (!vramDma.active && vramDma.blockHaltDots !== 0) {
    canonicalFail('vram dma block halt nonzero while inactive');
  }
  if (!vramDma.active && !vramDma.cancelledReadable && vramDma.mode !== 'gdma') {
    canonicalFail('vram dma mode not canonical gdma while idle');
  }

  const cgb = {
    mode: compat ? 'compat' : 'cgb',
    doubleSpeed: requireBoolean(cgbEncoded.doubleSpeed, 'cgb.doubleSpeed'),
    key1Prepare: requireBoolean(cgbEncoded.key1Prepare, 'cgb.key1Prepare'),
    speedSwitchStallDots: requireInteger(cgbEncoded.speedSwitchStallDots, 0, 8192, 'cgb.speedSwitchStallDots'),
    vbk: requireInteger(cgbEncoded.vbk, 0, 1, 'cgb.vbk'),
    svbk: requireInteger(cgbEncoded.svbk, 0, 7, 'cgb.svbk'),
    bgPaletteRam,
    objPaletteRam,
    bcpsIndex: requireInteger(cgbEncoded.bcpsIndex, 0, 63, 'cgb.bcpsIndex'),
    bcpsAutoIncrement: requireBoolean(cgbEncoded.bcpsAutoIncrement, 'cgb.bcpsAutoIncrement'),
    ocpsIndex: requireInteger(cgbEncoded.ocpsIndex, 0, 63, 'cgb.ocpsIndex'),
    ocpsAutoIncrement: requireBoolean(cgbEncoded.ocpsAutoIncrement, 'cgb.ocpsAutoIncrement'),
    vramDma,
    rpStored: requireInteger(cgbEncoded.rpStored, 0, 255, 'cgb.rpStored'),
    undocumented72: requireInteger(cgbEncoded.undocumented72, 0, 255, 'cgb.undocumented72'),
    undocumented73: requireInteger(cgbEncoded.undocumented73, 0, 255, 'cgb.undocumented73'),
    undocumented74: requireInteger(cgbEncoded.undocumented74, 0, 255, 'cgb.undocumented74'),
    undocumented75: requireInteger(cgbEncoded.undocumented75, 0, 255, 'cgb.undocumented75'),
  };
  if ((cgb.rpStored & ~0x41) !== 0) canonicalFail('rp stored bits outside 6 and 0');
  if ((cgb.undocumented75 & ~0x70) !== 0) canonicalFail('undocumented75 stored bits outside 6-4');
  if (compat) {
    if (cgb.doubleSpeed || cgb.key1Prepare || cgb.speedSwitchStallDots !== 0
      || cgb.vbk !== 0 || cgb.svbk !== 1
      || cgb.bcpsIndex !== 0 || cgb.bcpsAutoIncrement
      || cgb.ocpsIndex !== 0 || cgb.ocpsAutoIncrement
      || vramDma.active || vramDma.remaining !== 0 || vramDma.cancelledReadable
      || cgb.rpStored !== 0x01 || cgb.undocumented74 !== 0) {
      canonicalFail('compat mode pins violated');
    }
    if (vram.subarray(8192).some((byte) => byte !== 0)) {
      canonicalFail('vram bank 1 nonzero in compat mode');
    }
    if (wram.subarray(8192).some((byte) => byte !== 0)) {
      canonicalFail('wram banks 2-7 nonzero in compat mode');
    }
  }

  const faultEncoded = encoded.fault ?? {};
  if (faultEncoded.code !== null && !GAMEBOY_FAULT_CODES.includes(faultEncoded.code)) {
    throw new Error('snapshot field out of range: fault.code');
  }
  const faultPc = requireInteger(faultEncoded.pc, 0, 65535, 'fault.pc');
  const faultOpcode = requireInteger(faultEncoded.opcode, 0, 255, 'fault.opcode');
  if (faultEncoded.code === null && (faultPc !== 0 || faultOpcode !== 0)) {
    canonicalFail('fault fields nonzero while not faulted');
  }
  if (encoded.executionPhase !== 'boundary') {
    throw new Error('snapshot phase is not a quantum boundary; mid-quantum snapshots are not supported');
  }

  return {
    loaded,
    a: reg('a'), b: reg('b'), c: reg('c'), d: reg('d'),
    e: reg('e'), h: reg('h'), l: reg('l'), f,
    sp: requireInteger(encoded.sp, 0, 65535, 'sp'),
    pc: requireInteger(encoded.pc, 0, 65535, 'pc'),
    ime: requireBoolean(encoded.ime, 'ime'),
    pendingEi: requireBoolean(encoded.pendingEi, 'pendingEi'),
    halted: requireBoolean(encoded.halted, 'halted'),
    haltBugFetchPending: requireBoolean(encoded.haltBugFetchPending, 'haltBugFetchPending'),
    stopped: requireBoolean(encoded.stopped, 'stopped'),
    ieBits: requireInteger(encoded.ieBits, 0, 31, 'ieBits'),
    ifBits: requireInteger(encoded.ifBits, 0, 31, 'ifBits'),
    vram,
    wram,
    oam: requireBytes(encoded.oam, 160, 'oam'),
    hram: requireBytes(encoded.hram, 127, 'hram'),
    cartridgeRam,
    mbc,
    mbc2,
    mbc5,
    mbc3,
    io,
    divider: requireInteger(encoded.divider, 0, 65535, 'divider'),
    tima: requireInteger(encoded.tima, 0, 255, 'tima'),
    timerOverflowPending,
    timerOverflowRemainingT,
    serial,
    joypadPreviousLines: requireInteger(encoded.joypadPreviousLines, 0, 15, 'joypadPreviousLines'),
    lastInputMask: requireInteger(encoded.lastInputMask, 0, 255, 'lastInputMask'),
    lcdOn,
    ly,
    dot,
    mode: ppuMode,
    mode3EndDot,
    mode3FirstPixelDot,
    windowLineCounter: requireInteger(encoded.windowLineCounter, 0, 144, 'windowLineCounter'),
    windowDrawnThisLine: requireBoolean(encoded.windowDrawnThisLine, 'windowDrawnThisLine'),
    windowYCondition: encoded.windowYCondition === undefined ? false : requireBoolean(encoded.windowYCondition, 'windowYCondition'),
    statLinePrevious: requireBoolean(encoded.statLinePrevious, 'statLinePrevious'),
    statCoincidence: encoded.statCoincidence === undefined ? false : requireBoolean(encoded.statCoincidence, 'statCoincidence'),
    lcdStartup: encoded.lcdStartup === undefined ? false : requireBoolean(encoded.lcdStartup, 'lcdStartup'),
    framePixels: unpackGameboyColorFramePixels(
      requireBytes(encoded.framePixels, 46080, 'framePixels'),
    ),
    dma,
    audio: {
      power,
      frameSequencerStep: requireInteger(audioEncoded.frameSequencerStep, 0, 7, 'audio.frameSequencerStep'),
      waveRam: requireBytes(audioEncoded.waveRam, 16, 'audio.waveRam'),
      ch1, ch2, ch3, ch4,
      samplePhaseNumerator: requireInteger(
        audioEncoded.samplePhaseNumerator, 0, GAMEBOY_SYSTEM_CLOCK_HZ - 1, 'audio.samplePhaseNumerator',
      ),
      sampleAccumLeft: audioEncoded.sampleAccumLeft === undefined ? 0
        : requireInteger(audioEncoded.sampleAccumLeft, 0, 60 * 8 * 128, 'audio.sampleAccumLeft'),
      sampleAccumRight: audioEncoded.sampleAccumRight === undefined ? 0
        : requireInteger(audioEncoded.sampleAccumRight, 0, 60 * 8 * 128, 'audio.sampleAccumRight'),
      sampleDacDotsLeft: audioEncoded.sampleDacDotsLeft === undefined ? 0
        : requireInteger(audioEncoded.sampleDacDotsLeft, 0, 128, 'audio.sampleDacDotsLeft'),
      sampleDacDotsRight: audioEncoded.sampleDacDotsRight === undefined ? 0
        : requireInteger(audioEncoded.sampleDacDotsRight, 0, 128, 'audio.sampleDacDotsRight'),
      sampleAccumDots: audioEncoded.sampleAccumDots === undefined ? 0
        : requireInteger(audioEncoded.sampleAccumDots, 0, 128, 'audio.sampleAccumDots'),
    },
    cgb,
    quantumIndex: requireInteger(encoded.quantumIndex, 0, Number.MAX_SAFE_INTEGER, 'quantumIndex'),
    fault: faultEncoded.code === null ? null : { code: faultEncoded.code, pc: faultPc, opcode: faultOpcode },
    persistentDirty: requireBoolean(encoded.persistentDirty, 'persistentDirty'),
  };
}

export function computeGameboyColorStateHash({ cartridge, encodedState }) {
  return canonicalHashHex({
    stateSchemaVersion: GAMEBOY_COLOR_STATE_SCHEMA_VERSION,
    behavioralSpecVersion: 1,
    colorBehavioralSpecVersion: GAMEBOY_COLOR_BEHAVIORAL_SPEC_VERSION,
    cartridge: cartridge === null ? null : {
      romHash: cartridge.romHash,
      romSize: cartridge.romSize,
      type: cartridge.type,
      ramSize: cartridge.ramSize,
      machineMode: cartridge.mode,
      cgbFlag: cartridge.cgbFlag,
      controllerKind: cartridge.controllerKind,
    },
    audioSampleRate: GAMEBOY_AUDIO_SAMPLE_RATE,
    audioMapping: GAMEBOY_AUDIO_MAPPING_ID,
    state: encodedState,
  });
}
