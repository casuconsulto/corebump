// gba core, slice 9. built from the reader-side behavioral spec
// (docs/gba-behavioral-spec.md, commit bb7b9ce) and the corebump
// platform patterns only, under the formal two-team clean-room
// process. implements the mandatory core subset plus declared
// optional capabilities (inspection state/memory, mutator poke,
// recorded reset event). no reference emulator code was read or
// fetched; no bios bytes, no logo bytes, no copyrighted roms.
// backup types sram/flash64/flash128/eeprom are declared
// capabilities; anything else declaring backup hardware this core
// does not serve is refused by name at load.
//
// declared implementer choices (spec section 15 simplifications and
// section 17 uncertainties, each also in the manifest, accuracy
// declaration, and docs/gba.md; never guessed silently):
// - scanline-granular ppu; no game pak prefetch; multiply fixed
//   worst-case timing; sprite per-line budget ignored; open bus is
//   the last fetched opcode; stop is halt plus blank; serial peer
//   absent; green-swap stored and ignored; float mixing with clamp;
//   rom power-of-two mirroring; instant flash/eeprom completion.
// - multiply c flag pinned 0; spsr in usr/sys reads cpsr; invalid
//   mode writes masked to sys; msr t-bit masked; base-in-list stm
//   follows the spec baseline; flash ids sanyo 0x62/0x13 (64k) and
//   macronix 0xc2/0x09 (128k); fresh fill sram 0x00 flash/eeprom
//   0xff; eeprom window always at 0x0d000000, size inferred from
//   first transfer length unless overridden; wave ram cpu bank is
//   the non-playing bank; empty fifo holds last sample; inverted
//   windows are empty; dma masks per the spec table; skip-boot cpsr
//   0x1f and zeroed r0-r12/lr; affine reset identity; arctan
//   formats test-pinned in tests/gba-core.test.mjs.
// - execution is unit-granular: a unit's bus effects land at the
//   start of its span, then device time advances applying scheduled
//   events (scanline, hblank/vblank, timers, sound, dma triggers)
//   in cycle order. the quantum is exactly one frame of device
//   time; a straddling unit carries cycle debt into the next
//   quantum as cpu stall. undefined instructions latch a fatal
//   fault: cpu frozen, devices keep running, frame carries it.

import { gbaAccuracyDeclaration } from './accuracy.js';
import { sha256Hex } from './hash.js';
import {
  GBA_FIELDS,
  GBA_INPUT_MANIFEST,
  gbaValuesToMask,
} from './input.js';
import {
  GBA_AUDIO_MAPPING_ID,
  GBA_AUDIO_SAMPLE_RATE,
  GBA_BEHAVIORAL_SPEC_VERSION,
  GBA_CPU_CLOCK_HZ,
  GBA_FRAME_CYCLES,
  GBA_STATE_SCHEMA_VERSION,
  GBA_VIDEO_FORMAT,
  computeGbaStateHash,
  decodeGbaState,
  encodeGbaState,
} from './gba-state-schema.js';

export const GBA_CORE_ID = 'corebump.gba';
export const GBA_CORE_VERSION = '0.1.0';
export const GBA_QUANTUM_HZ = GBA_CPU_CLOCK_HZ / GBA_FRAME_CYCLES;

export const GBA_VIDEO = {
  width: 240,
  height: 160,
  format: GBA_VIDEO_FORMAT,
  note: 'rgb888 bytes, row-major; 15-bit bgr555 expanded per channel by (v << 3) | (v >> 2); forced blank white, stop-mode blank white',
};

export const GBA_AUDIO = {
  sampleRate: GBA_AUDIO_SAMPLE_RATE,
  channels: 2,
  mapping: GBA_AUDIO_MAPPING_ID,
  sampleFormat: 'int16',
  sampling: 'stereo int16 pairs at 48000 hz from an integer cycle accumulator over the 16777216 hz cpu clock; psg plus direct sound mixed in float with clamp; silence is exactly 0',
};

export const GBA_BACKUP_CAPABILITIES = [
  { id: 'backup-none', name: 'no backup', size: 0, detection: 'no detection string in rom' },
  { id: 'backup-sram', name: 'sram', size: 32768, detection: 'SRAM_V string; 32 kib mirrored across the 64 kib window (SRAM_V with manual override may select 64 kib)' },
  { id: 'backup-flash64', name: 'flash 64 kib', size: 65536, detection: 'FLASH_V or FLASH512_V string' },
  { id: 'backup-flash128', name: 'flash 128 kib', size: 131072, detection: 'FLASH1M_V string' },
  { id: 'backup-eeprom', name: 'eeprom', size: 8192, detection: 'EEPROM_V string; 512 byte vs 8 kib inferred from first transfer length, manual override available; persistent image is the 8 kib maximum' },
];

export const GBA_ABSENT = [
  'bios-rom-bytes', 'link-serial-peer', 'solar-sensor', 'gyro-sensor',
  'tilt-sensor', 'game-pak-prefetch', 'bios-sound-driver',
  'stop-clock-gating', 'fiq-source', 'ds-compatibility',
];

export function gbaDeclaration() {
  return {
    identity: { id: GBA_CORE_ID, name: 'corebump gba core', version: GBA_CORE_VERSION },
    kind: 'core',
    system: 'Game Boy Advance',
    behavioralSpecVersion: GBA_BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'gba-cartridge-image',
        extensions: ['.gba'],
        format: 'raw rom dump, 256 bytes to 32 mib; header at 0xa0 (title, game/maker code, fixed 0x96, complement check); logo bytes neither required nor embedded; backup type by detection-string scan with manual override',
        backupCapabilities: GBA_BACKUP_CAPABILITIES,
        supportedBackups: ['none', 'sram', 'flash64', 'flash128', 'eeprom'],
        absentHardware: GBA_ABSENT,
        refusedImages: 'oversize, truncated-header, bad fixed byte, and bad complement images refused by name; a declared backup override naming an unserved type (for example fram, mram, or a sensor cartridge) refused by name; no refused image runs',
      },
    ],
    inputPorts: [
      {
        id: 'joypad',
        extension: null,
        fields: [...GBA_FIELDS],
        manifestHash: GBA_INPUT_MANIFEST.hash,
        sampling: 'one ten-field input frame per quantum (two packed bytes), held constant for the quantum; keyinput and keycnt irq read the held frame',
        basePadMapping: 'by name: dpad to dpad, face.1/face.2 to button.a/button.b, bumper.left/right to bumper.l/bumper.r, start to start, select to select; face.3-face.8, sticks, triggers, and home are unserved (eight-button subset). translation happens before a frame exists',
        oppositeDirections: 'passed through as declared; the core does not sanitize opposite d-pad directions',
      },
    ],
    inputFrame: {
      port: GBA_INPUT_MANIFEST.port,
      fields: [...GBA_FIELDS],
      manifestHash: GBA_INPUT_MANIFEST.hash,
      encoding: 'packed-bits-canonical-order-v1, two bytes, ten declared fields',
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
        ...GBA_BACKUP_CAPABILITIES.map((backup) => ({
          id: backup.id, apiVersion: 1, mandatory: false,
        })),
      ],
      required: [],
    },
    accuracy: gbaAccuracyDeclaration(),
    quantum: {
      definition: 'one video frame: 228 scanlines of 1232 cpu cycles (280896 cycles at 16777216 hz)',
      hz: GBA_QUANTUM_HZ,
      cycles: GBA_FRAME_CYCLES,
      boundary: 'frame start (vcount 0, dot 0) exactly; a cpu unit straddling the boundary lands its effects before it and carries remaining cost as cycle debt, charged as cpu stall in the next quantum',
      inputSampling: 'one ten-field input frame per quantum, held constant; a press present in no frame is never observed',
      resetEvent: 'reset takes effect at a quantum boundary as a recorded mutator event, restoring the declared skip-boot state with memory and backup preserved except where the boot state names zeroing; the frame does not restart',
    },
    video: { ...GBA_VIDEO },
    audio: { ...GBA_AUDIO },
    persistentStorage: {
      present: true,
      handshake: 'when the cartridge declares backup (sram, flash 64k/128k, eeprom), the core exposes the backup bytes plus a dirty signal set on any backup write; the shell owns storage, namespaces bytes by rom hash, and supplies initial bytes of exactly the declared backup size at load. no-backup cartridges declare no persistent bytes',
      battery: 'declared per cartridge in the load result and snapshot header',
      snapshotRule: 'snapshots carry backup contents; restoring does not by itself mark persistent bytes dirty, the first subsequent backup write does',
    },
    declarations: {
      bootState: 'skip-boot, no bios bytes: pc 0x08000000 arm state, cpsr 0x1f, sp 0x03007f00, sp_irq 0x03007fa0, sp_svc 0x03007fe0, r0-r12 and lr zero, ram/vram/palette/oam zeroed, io at declared reset values (soundbias 0x0200, affine identity, postflg 1), frame boundary start',
      faultModel: 'undefined instruction latches a fatal fault (code, pc, opcode); cpu frozen, devices continue, frame carries the fault; no bios handler exists to recover',
      snapshotPhase: 'quantum-boundary only',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: GBA_STATE_SCHEMA_VERSION,
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores name their reason and do not mutate the machine',
      timingModel: 'unit-granular against a cpu-cycle counter: bus effects land as a unit, then device time advances applying scheduled events in cycle order; scanline-granularity rendering; waitstate timing without prefetch',
      backups: GBA_BACKUP_CAPABILITIES,
      absentHardware: GBA_ABSENT,
      knownAbsences: 'bios rom bytes (hle services instead), link/multiplayer serial peer, solar/gyro/tilt sensors, game pak prefetch buffer, bios sound driver, stop-mode clock gating (halt plus blank), fiq source, ds compatibility',
      ppuModes: 'modes 0-5 all real: 0 four text bg, 1 text+affine, 2 two affine, 3 bitmap 15bpp, 4 bitmap 8bpp two frames, 5 bitmap 160x128 two frames; modes 6-7 treated as mode 0 by declaration',
      mutatorPoke: 'poke-memory writes one byte through the ordinary cpu write path at a quantum boundary (32-bit address; register/dma side effects apply); poke-register indices 0..15 are the current-bank r0-r15 view, 16 is cpsr (mode/flag bits, t-bit masked)',
      specUncertainties: 'section 17 items are test-pinned or declared simplifications in the accuracy areas and docs/gba.md, never silently guessed',
    },
    determinism: {
      guaranteed: true,
      statement: 'same cartridge image, same initial persistent bytes, same declared configuration, and same sequence of input frames and recorded events produce identical state at every quantum boundary, every emitted frame, and every emitted sample block, across runs and across snapshot/restore. no wall clock, no host randomness; floating point is confined to sample mixing and never feeds machine state.',
    },
  };
}

function gbaError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function gbaLoadRejected(name, detail) {
  return gbaError('load-rejected', `${name}: ${detail}`);
}

const GBA_BACKUP_STRINGS = [
  ['FLASH1M_V', 'flash128', 131072],
  ['FLASH512_V', 'flash64', 65536],
  ['FLASH_V', 'flash64', 65536],
  ['EEPROM_V', 'eeprom', 8192],
  ['SRAM_V', 'sram', 32768],
];

const GBA_BACKUP_SIZES = {
  none: 0, sram: 32768, sram64: 65536, flash64: 65536,
  flash128: 131072, eeprom: 8192, eeprom512: 512,
};

// parse and validate a cartridge image without mutating anything.
// throws load-rejected naming the refusal. options.backup overrides
// detection ('none', 'sram', 'sram64', 'flash64', 'flash128',
// 'eeprom', 'eeprom512'); any other named type is refused by name.
export function inspectGbaCartridge(input, options = {}) {
  if (!(input instanceof Uint8Array)) {
    throw gbaLoadRejected('malformed-image', 'cartridge image must be a Uint8Array');
  }
  if (input.length < 256 || input.length > 32 * 1024 * 1024) {
    throw gbaLoadRejected(
      'image-size-out-of-range',
      `image is ${input.length} bytes; the declared range is 256 bytes to 32 mib`,
    );
  }
  if (input[0xb2] !== 0x96) {
    throw gbaLoadRejected(
      'bad-header-fixed-byte',
      `header byte 0xb2 is 0x${input[0xb2].toString(16)}, expected 0x96`,
    );
  }
  let sum = 0x19;
  for (let index = 0xa0; index <= 0xbc; index += 1) sum += input[index];
  const complement = (-sum) & 0xff;
  if (input[0xbd] !== complement) {
    throw gbaLoadRejected(
      'bad-header-complement',
      `header complement 0x${input[0xbd].toString(16)} does not match computed 0x${complement.toString(16)}`,
    );
  }
  let title = '';
  for (let index = 0xa0; index <= 0xab; index += 1) {
    const byte = input[index];
    title += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' ';
  }
  const text = (from, to) => {
    let out = '';
    for (let index = from; index <= to; index += 1) {
      const byte = input[index];
      out += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' ';
    }
    return out.trimEnd();
  };
  let backupType = 'none';
  let backupSize = 0;
  let detection = 'none';
  if (options.backup !== undefined && options.backup !== null) {
    if (!Object.prototype.hasOwnProperty.call(GBA_BACKUP_SIZES, options.backup)) {
      throw gbaLoadRejected(
        `backup-absent-${options.backup}`,
        `backup type ${options.backup} is declared absent in this core and the cartridge is refused by name, never run with backup ignored`,
      );
    }
    backupType = options.backup;
    backupSize = GBA_BACKUP_SIZES[options.backup];
    detection = 'override';
  } else {
    // scan for detection strings; the earliest match in the image
    // wins when several appear (declared rule).
    let bestAt = Infinity;
    for (const [needle, type, size] of GBA_BACKUP_STRINGS) {
      const at = gbaFindAscii(input, needle);
      if (at !== -1 && at < bestAt) {
        bestAt = at;
        backupType = type;
        backupSize = size;
        detection = needle;
      }
    }
  }
  return {
    title: title.trimEnd(),
    gameCode: text(0xac, 0xaf),
    makerCode: text(0xb0, 0xb1),
    version: input[0xbc],
    romSize: input.length,
    backupType,
    backupSize,
    battery: backupSize > 0,
    detection,
  };
}

function gbaFindAscii(bytes, needle) {
  const first = needle.charCodeAt(0);
  outer: for (let index = 0; index + needle.length <= bytes.length; index += 1) {
    if (bytes[index] !== first) continue;
    for (let offset = 1; offset < needle.length; offset += 1) {
      if (bytes[index + offset] !== needle.charCodeAt(offset)) continue outer;
    }
    return index;
  }
  return -1;
}

function gbaFreshPsgChannel() {
  return {
    freq: 0, phaseAcc: 0, length: 0, lengthEnable: false,
    envVolume: 0, envCounter: 0, envDirection: false,
    sweepShadow: 0, sweepTimer: 0, sweepNegateUsed: false,
    active: false, dacOn: false, wavePos: 0, lfsr: 0x7fff,
  };
}

function gbaFreshDmaChannel() {
  return {
    sad: 0, dad: 0, cntl: 0, cnth: 0,
    src: 0, dst: 0, count: 0, enabled: false,
  };
}

export class GbaCore {
  constructor(config = {}) {
    if (config === null || typeof config !== 'object') {
      throw gbaError('bad-config', 'gba core config must be an object');
    }
    this.config = { backup: config.backup ?? null };
    this.romBytes = null;
    this.romHash = null;
    this.cartridge = null;
    this.pendingInputMask = 0;
    this.sampleSink = null;
    this.framePixels = new Uint8Array(240 * 160 * 3);
    this.renderScratch = {
      bgColor: new Int16Array(4 * 240),
      objColor: new Int16Array(240),
      objPriority: new Uint8Array(240),
      objIndex: new Uint8Array(240),
      objSemi: new Uint8Array(240),
      objWindow: new Uint8Array(240),
      tileRowColors: new Int16Array(8),
      layerColors: [null, null, null, null, null],
      layerPriority: new Int8Array(5),
      layerIndex: new Int8Array(5),
      layerBit: new Int8Array(5),
    };
    for (let bg = 0; bg < 4; bg += 1) {
      this.renderScratch.layerColors[bg] =
        this.renderScratch.bgColor.subarray(bg * 240, bg * 240 + 240);
    }
    this.renderScratch.layerColors[4] = this.renderScratch.objColor;
    this.state = this.freshState(null, new Uint8Array(0));
  }

  // declared skip-boot state (spec section 11.1). cartridge null
  // before load; backup is initial persistent bytes or fresh fill.
  freshState(cartridge, backup) {
    const regs = new Array(30).fill(0);
    regs[18] = 0x03007f00; // sp usr/sys
    regs[20] = 0x03007fa0; // sp irq
    regs[22] = 0x03007fe0; // sp svc
    const backupBytes = new Uint8Array(cartridge === null ? 0 : cartridge.backupSize);
    if (backup.length > 0) backupBytes.set(backup);
    else if (cartridge !== null && cartridge.backupType !== 'sram'
      && cartridge.backupType !== 'sram64' && cartridge.backupType !== 'none') {
      backupBytes.fill(0xff);
    }
    return {
      loaded: false,
      quantumIndex: 0,
      cycleDebt: 0,
      inputMask: 0,
      persistentDirty: false,
      cpu: {
        regs, pc: 0x08000000, cpsr: 0x1f,
        spsr: [0x1f, 0x1f, 0x1f, 0x1f, 0x1f],
        halted: 0, haltWakeMask: 0,
        faultCode: 0, faultPc: 0, faultOpcode: 0,
        openBus: 0, irqDispatchDepth: 0,
      },
      mem: {
        ewram: new Uint8Array(262144),
        iwram: new Uint8Array(32768),
        palette: new Uint8Array(1024),
        vram: new Uint8Array(98304),
        oam: new Uint8Array(1024),
        backup: backupBytes,
      },
      io: {
        dispcnt: 0, greenswap: 0, dispstat: 0,
        bgcnt: [0, 0, 0, 0], bgofs: [0, 0, 0, 0, 0, 0, 0, 0],
        affineMatrix: [0x0100, 0, 0, 0x0100, 0x0100, 0, 0, 0x0100],
        affineRef: [0, 0, 0, 0], affineInternal: [0, 0, 0, 0],
        winH: [0, 0], winV: [0, 0], winin: 0, winout: 0, mosaic: 0,
        bldcnt: 0, bldalpha: 0, bldy: 0,
        soundcntL: 0, soundcntH: 0, soundcntX: 0, soundbias: 0x0200,
        waitcnt: 0, postflg: 1, ime: 0, ie: 0, iflags: 0,
        keycnt: 0, rcnt: 0, siocnt: 0, siodata32: 0,
        joy: [0, 0, 0, 0], memctrl: 0, serialCycles: 0,
      },
      ppu: { line: 0, cycleInLine: 0 },
      dma: { channels: Array.from({ length: 4 }, () => gbaFreshDmaChannel()) },
      timers: Array.from({ length: 4 }, () => ({
        reload: 0, counter: 0, control: 0, phase: 0,
      })),
      sound: {
        regs: new Array(24).fill(0),
        waveRam: new Uint8Array(32),
        channels: Array.from({ length: 4 }, () => gbaFreshPsgChannel()),
        frameSeqStep: 0, frameSeqPhase: 0,
        fifoA: { bytes: new Uint8Array(32), count: 0, held: 0 },
        fifoB: { bytes: new Uint8Array(32), count: 0, held: 0 },
        sampleAcc: 0,
      },
      backupDev: {
        flashMode: 0, flashBank: 0, flashCmd: 0,
        eepromMode: 0, eepromBits: 0, eepromShift: 0,
        eepromReadPos: 0, eepromDataLo: 0, eepromDataHi: 0, eepromAddr: 0,
        eepromSize: cartridge !== null && cartridge.backupType === 'eeprom512' ? 512 : 0,
      },
    };
  }

  declaration() {
    return gbaDeclaration();
  }

  sessionHeaderFields() {
    return {
      backupType: this.cartridge === null ? null : this.cartridge.backupType,
      backupSize: this.cartridge === null ? 0 : this.cartridge.backupSize,
      battery: this.cartridge === null ? false : this.cartridge.battery,
    };
  }

  inspectMedia(bytes, options = {}) {
    const cartridge = inspectGbaCartridge(bytes, {
      backup: options.backup ?? this.config.backup,
    });
    return {
      romHash: sha256Hex(bytes),
      romSize: cartridge.romSize,
      cartridge: { ...cartridge },
      persistentBytesLength: cartridge.backupSize,
    };
  }

  loadMedia(bytes, options = {}) {
    const cartridge = inspectGbaCartridge(bytes, {
      backup: options.backup ?? this.config.backup,
    });
    const supplied = options.persistentBytes ?? null;
    if (supplied !== null) {
      if (cartridge.backupSize === 0) {
        throw gbaLoadRejected(
          'persistent-bytes-not-declared',
          'initial persistent bytes supplied but the cartridge has no backup',
        );
      }
      if (!(supplied instanceof Uint8Array) || supplied.length !== cartridge.backupSize) {
        throw gbaLoadRejected(
          'persistent-bytes-size',
          `initial persistent bytes must be exactly ${cartridge.backupSize} bytes for this cartridge, got ${supplied?.length ?? 'non-bytes'}`,
        );
      }
    }
    const romHash = sha256Hex(bytes);
    const state = this.freshState(cartridge, supplied ?? new Uint8Array(0));
    state.loaded = true;
    this.state = state;
    this.romBytes = Uint8Array.from(bytes);
    this.romHash = romHash;
    this.cartridge = cartridge;
    this.pendingInputMask = 0;
    return {
      romHash,
      romSize: cartridge.romSize,
      cartridge: { ...cartridge },
      persistentBytesLength: cartridge.backupSize,
    };
  }

  setInputs(portId, values) {
    try {
      if (portId !== 'joypad') throw new Error(`undeclared input port: ${portId}`);
      this.pendingInputMask = gbaValuesToMask(values ?? {});
    } catch (error) {
      throw gbaError('undeclared-input', error.message);
    }
  }

  persistentStorageHandshake() {
    if (this.cartridge === null || this.cartridge.backupSize === 0) {
      return { present: false, bytes: null, dirty: false, battery: false };
    }
    return {
      present: true,
      bytes: Uint8Array.from(this.state.mem.backup),
      dirty: this.state.persistentDirty,
      battery: true,
    };
  }

  clearPersistentDirty() {
    this.state.persistentDirty = false;
  }

  getState() {
    return encodeGbaState(this.state, this.cartridge);
  }

  cartridgeConfigForHash() {
    if (this.cartridge === null) return null;
    return { romHash: this.romHash, ...this.cartridge };
  }

  stateHash() {
    return computeGbaStateHash({
      cartridge: this.cartridgeConfigForHash(),
      state: this.state,
    });
  }

  snapshot() {
    return {
      header: {
        coreId: GBA_CORE_ID,
        coreVersion: GBA_CORE_VERSION,
        romHash: this.romHash,
        romSize: this.cartridge === null ? 0 : this.cartridge.romSize,
        backupType: this.cartridge === null ? null : this.cartridge.backupType,
        backupSize: this.cartridge === null ? 0 : this.cartridge.backupSize,
        quantumIndex: this.state.quantumIndex,
        inputManifestHash: GBA_INPUT_MANIFEST.hash,
        stateSchemaVersion: GBA_STATE_SCHEMA_VERSION,
        behavioralSpecVersion: GBA_BEHAVIORAL_SPEC_VERSION,
        completeness: 'complete',
        privateExtension: null,
        timestamp: new Date().toISOString(),
        audioSampleRate: GBA_AUDIO_SAMPLE_RATE,
        audioMapping: GBA_AUDIO_MAPPING_ID,
        snapshotPhase: 'quantum-boundary-only',
      },
      state: this.getState(),
    };
  }

  restore(snapshot) {
    try {
      this.validateSnapshot(snapshot);
      const decoded = decodeGbaState(snapshot.state, this.cartridge);
      if (decoded.quantumIndex !== snapshot.header.quantumIndex) {
        throw new Error('snapshot header quantumIndex does not match state quantumIndex');
      }
      if (!decoded.loaded) throw new Error('snapshot state is not loaded');
      this.state = decoded;
      this.pendingInputMask = decoded.inputMask;
    } catch (error) {
      throw gbaError('restore-rejected', error.message);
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
      ['coreId', header.coreId, GBA_CORE_ID],
      ['stateSchemaVersion', header.stateSchemaVersion, GBA_STATE_SCHEMA_VERSION],
      ['behavioralSpecVersion', header.behavioralSpecVersion, GBA_BEHAVIORAL_SPEC_VERSION],
      ['inputManifestHash', header.inputManifestHash, GBA_INPUT_MANIFEST.hash],
      ['completeness', header.completeness, 'complete'],
      ['privateExtension', header.privateExtension, null],
      ['romHash', header.romHash, this.romHash],
      ['romSize', header.romSize, this.cartridge.romSize],
      ['backupType', header.backupType, this.cartridge.backupType],
      ['backupSize', header.backupSize, this.cartridge.backupSize],
      ['audioSampleRate', header.audioSampleRate, GBA_AUDIO_SAMPLE_RATE],
      ['audioMapping', header.audioMapping, GBA_AUDIO_MAPPING_ID],
      ['snapshotPhase', header.snapshotPhase, 'quantum-boundary-only'],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) throw new Error(`snapshot header mismatch: ${field}`);
    }
  }

  // declared optional mutator capability; the runtime records pokes
  // and resets as mutator events so replay stays honest.
  pokeRegister(index, value) {
    if (!Number.isInteger(index) || index < 0 || index > 16
      || !Number.isInteger(value) || value < 0 || value > 4294967295) {
      throw gbaError('poke-rejected', 'pokeRegister needs index 0..16 (r0-r15 current bank, 16 cpsr) and a 32-bit value');
    }
    if (index === 16) {
      this.writeCpsr(value & ~0x20, 0xffffffff);
      return;
    }
    this.setReg(index, value >>> 0);
  }

  pokeMemory(address, value) {
    if (!Number.isInteger(address) || address < 0 || address > 4294967295
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw gbaError('poke-rejected', 'pokeMemory needs a 32-bit address and value 0..255');
    }
    this.write8(address >>> 0, value);
  }

  // reset event at a quantum boundary: back to the declared
  // skip-boot cpu/io state; memory and backup preserved, frame not
  // restarted (the boundary is frame start by construction).
  reset() {
    if (this.cartridge === null) {
      throw gbaError('no-media', 'load media before resetting the core');
    }
    const fresh = this.freshState(this.cartridge, this.state.mem.backup);
    fresh.loaded = true;
    fresh.quantumIndex = this.state.quantumIndex;
    fresh.inputMask = this.state.inputMask;
    fresh.persistentDirty = this.state.persistentDirty;
    fresh.mem.ewram = this.state.mem.ewram;
    fresh.mem.iwram = this.state.mem.iwram;
    fresh.mem.palette = this.state.mem.palette;
    fresh.mem.vram = this.state.mem.vram;
    fresh.mem.oam = this.state.mem.oam;
    this.state = fresh;
  }

  // declared optional inspection capability: cpu-path byte read with
  // no side effects (iflags do not clear, fifo does not pop,
  // eeprom bitstream does not advance).
  readMemory(address) {
    if (!Number.isInteger(address) || address < 0 || address > 4294967295) {
      throw gbaError('inspect-rejected', 'readMemory needs a 32-bit address');
    }
    return this.read8(address >>> 0, false);
  }

  // ---- register banks -------------------------------------------------
  // regs layout: 0-7 r0-r7, 8-12 usr/sys r8-r12, 13-17 fiq r8-r12,
  // 18/19 sp/lr usr/sys, 20/21 irq, 22/23 svc, 24/25 abt, 26/27 und,
  // 28/29 fiq.
  mode() {
    return this.state.cpu.cpsr & 0x1f;
  }

  thumb() {
    return (this.state.cpu.cpsr & 0x20) !== 0;
  }

  bankIndex(n, mode = this.mode()) {
    if (n < 8) return n;
    if (n < 13) return mode === 0x11 ? 13 + (n - 8) : n;
    const spBase = { 0x10: 18, 0x1f: 18, 0x12: 20, 0x13: 22, 0x17: 24, 0x1b: 26, 0x11: 28 }[mode] ?? 18;
    return spBase + (n - 13);
  }

  getReg(n) {
    return this.state.cpu.regs[this.bankIndex(n)];
  }

  setReg(n, value) {
    if (n === 15) {
      this.state.cpu.pc = (value & (this.thumb() ? ~1 : ~3)) >>> 0;
      return;
    }
    this.state.cpu.regs[this.bankIndex(n)] = value >>> 0;
  }

  getUsrReg(n) {
    if (n < 13) return this.state.cpu.regs[n];
    return this.state.cpu.regs[18 + (n - 13)];
  }

  setUsrReg(n, value) {
    if (n < 13) this.state.cpu.regs[n] = value >>> 0;
    else this.state.cpu.regs[18 + (n - 13)] = value >>> 0;
  }

  spsrIndex(mode = this.mode()) {
    return { 0x11: 0, 0x12: 1, 0x13: 2, 0x17: 3, 0x1b: 4 }[mode] ?? -1;
  }

  // write cpsr fields selected by mask (byte fields already expanded
  // by caller). t-bit handling is the caller's choice; invalid modes
  // are masked to sys (declared benign, spec section 17).
  writeCpsr(value, mask) {
    const cpu = this.state.cpu;
    let next = ((cpu.cpsr & ~mask) | (value & mask)) >>> 0;
    next &= ~0x0fffff00;
    const mode = next & 0x1f;
    if (![0x10, 0x11, 0x12, 0x13, 0x17, 0x1b, 0x1f].includes(mode)) {
      next = (next & ~0x1f) | 0x1f;
    }
    cpu.cpsr = next >>> 0;
    cpu.pc = (cpu.pc & (this.thumb() ? ~1 : ~3)) >>> 0;
  }

  setFlags(n, z, c, v) {
    const cpu = this.state.cpu;
    let cpsr = cpu.cpsr & 0x0fffffff;
    if (n) cpsr |= 0x80000000;
    if (z) cpsr |= 0x40000000;
    if (c) cpsr |= 0x20000000;
    if (v) cpsr |= 0x10000000;
    cpu.cpsr = cpsr >>> 0;
  }

  flag(bit) {
    return (this.state.cpu.cpsr & bit) !== 0;
  }

  conditionMet(cond) {
    const n = this.flag(0x80000000);
    const z = this.flag(0x40000000);
    const c = this.flag(0x20000000);
    const v = this.flag(0x10000000);
    switch (cond) {
      case 0x0: return z;
      case 0x1: return !z;
      case 0x2: return c;
      case 0x3: return !c;
      case 0x4: return n;
      case 0x5: return !n;
      case 0x6: return v;
      case 0x7: return !v;
      case 0x8: return c && !z;
      case 0x9: return !c || z;
      case 0xa: return n === v;
      case 0xb: return n !== v;
      case 0xc: return !z && n === v;
      case 0xd: return z || n !== v;
      case 0xe: return true;
      default: return false;
    }
  }

  // ---- bus timing (declared model, spec sections 2.12/3.4) ----------
  waitFirst(field) {
    return [4, 3, 2, 8][field & 3];
  }

  accessCost(address, size, sequential = false) {
    const region = address >>> 24;
    const waitcnt = this.state.io.waitcnt;
    if (region === 2) return size === 4 ? 6 : 3; // ewram 16-bit bus
    if (region >= 8 && region <= 13) {
      const slot = region <= 9 ? 0 : region <= 11 ? 1 : 2;
      const first = this.waitFirst(slot === 0 ? (waitcnt >> 2) : slot === 1 ? (waitcnt >> 6) : (waitcnt >> 9));
      const second = ((waitcnt >> (5 + slot * 3)) & 1) ? 1 : 2;
      if (size === 4) return first + second;
      return sequential ? second : first;
    }
    if (region === 14) {
      const per = this.waitFirst(waitcnt);
      return per * size;
    }
    return 1;
  }

  fetchCost(address, size) {
    // declared: sequential fetch cost; branch refill is charged by
    // the branching unit. no prefetch buffer.
    return this.accessCost(address, size, true);
  }

  // ---- memory ----------------------------------------------------------
  romMirrorSize() {
    let size = 32768;
    while (size < this.romBytes.length) size <<= 1;
    return size;
  }

  isEepromWindow(address) {
    return this.cartridge !== null
      && this.cartridge.backupType.startsWith('eeprom')
      && (address >>> 24) === 13;
  }

  openBusByte(address) {
    return (this.state.cpu.openBus >>> ((address & 3) * 8)) & 0xff;
  }

  read8(address, sideEffects = true) {
    address >>>= 0;
    const region = address >>> 24;
    const mem = this.state.mem;
    switch (region) {
      case 2: return mem.ewram[address & 0x3ffff];
      case 3: return mem.iwram[address & 0x7fff];
      case 4: {
        const offset = address & 0xffff;
        if (offset === 0x800 || offset === 0x801) {
          return (this.state.io.memctrl >>> ((offset & 1) * 8)) & 0xff;
        }
        if (offset >= 0x400) return 0;
        const half = this.ioRead16(offset & ~1, sideEffects);
        return (half >>> ((offset & 1) * 8)) & 0xff;
      }
      case 5: return mem.palette[address & 0x3ff];
      case 6: return mem.vram[gbaVramOffset(address)];
      case 7: return mem.oam[address & 0x3ff];
      case 8: case 9: case 10: case 11: case 12: case 13: {
        if (this.isEepromWindow(address)) {
          return sideEffects ? this.eepromReadBit() : this.eepromPeekBit();
        }
        const offset = (address & 0x1ffffff) & (this.romMirrorSize() - 1);
        if (offset >= this.romBytes.length) return this.openBusByte(address);
        return this.romBytes[offset];
      }
      case 14: return this.backupRead8(address & 0xffff);
      default: return this.openBusByte(address);
    }
  }

  read16(address, sideEffects = true) {
    address >>>= 0;
    if ((address >>> 24) === 4 && (address & 0xffff) < 0x400) {
      return this.ioRead16(address & 0x3fe, sideEffects);
    }
    if (this.isEepromWindow(address)) {
      return sideEffects ? this.eepromReadBit() : this.eepromPeekBit();
    }
    return this.read8(address, sideEffects)
      | (this.read8((address + 1) >>> 0, sideEffects) << 8);
  }

  read32(address, sideEffects = true) {
    address >>>= 0;
    if ((address >>> 24) === 4 && (address & 0xffff) < 0x400) {
      return (this.ioRead16(address & 0x3fe, sideEffects)
        | (this.ioRead16((address & 0x3fe) + 2, sideEffects) << 16)) >>> 0;
    }
    return (this.read16(address, sideEffects)
      | (this.read16((address + 2) >>> 0, sideEffects) << 16)) >>> 0;
  }

  write8(address, value) {
    address >>>= 0;
    value &= 0xff;
    const region = address >>> 24;
    const mem = this.state.mem;
    switch (region) {
      case 2: mem.ewram[address & 0x3ffff] = value; return;
      case 3: mem.iwram[address & 0x7fff] = value; return;
      case 4: {
        const offset = address & 0xffff;
        if (offset === 0x800 || offset === 0x801) {
          const shift = (offset & 1) * 8;
          this.state.io.memctrl = ((this.state.io.memctrl & ~(0xff << shift))
            | (value << shift)) >>> 0;
          return;
        }
        if (offset >= 0x400) return;
        this.ioWrite16(offset & ~1, value << ((offset & 1) * 8), 0xff << ((offset & 1) * 8));
        return;
      }
      case 5: {
        const at = address & 0x3fe;
        mem.palette[at] = value;
        mem.palette[at + 1] = value;
        return;
      }
      case 6: {
        const at = gbaVramOffset(address) & ~1;
        mem.vram[at] = value;
        mem.vram[at + 1] = value;
        return;
      }
      case 7: return; // oam byte writes ignored
      case 13:
        if (this.isEepromWindow(address)) this.eepromWriteBit(value & 1);
        return;
      case 14: this.backupWrite8(address & 0xffff, value); return;
      default: return;
    }
  }

  write16(address, value) {
    address >>>= 0;
    value &= 0xffff;
    const region = address >>> 24;
    const mem = this.state.mem;
    switch (region) {
      case 2: case 3: case 5: case 6: case 7: {
        const at = region === 2 ? address & 0x3fffe
          : region === 3 ? address & 0x7ffe
            : region === 5 ? address & 0x3fe
              : region === 6 ? gbaVramOffset(address) & ~1
                : address & 0x3fe;
        const target = region === 2 ? mem.ewram : region === 3 ? mem.iwram
          : region === 5 ? mem.palette : region === 6 ? mem.vram : mem.oam;
        target[at] = value & 0xff;
        target[at + 1] = value >> 8;
        return;
      }
      case 4: {
        const offset = address & 0xffff;
        if (offset === 0x800) { this.state.io.memctrl = value; return; }
        if (offset >= 0x400) return;
        this.ioWrite16(offset & ~1, value, 0xffff);
        return;
      }
      case 13:
        if (this.isEepromWindow(address)) this.eepromWriteBit(value & 1);
        return;
      case 14:
        this.backupWrite8(address & 0xffff, value & 0xff);
        this.backupWrite8((address + 1) & 0xffff, value >> 8);
        return;
      default: return;
    }
  }

  write32(address, value) {
    address >>>= 0;
    value >>>= 0;
    const region = address >>> 24;
    if (region === 4 && (address & 0xffff) < 0x400) {
      this.ioWrite16(address & 0x3fe, value & 0xffff, 0xffff);
      this.ioWrite16((address & 0x3fe) + 2, value >>> 16, 0xffff);
      return;
    }
    if (region === 13 && this.isEepromWindow(address)) {
      this.eepromWriteBit(value & 1);
      this.eepromWriteBit((value >>> 16) & 1);
      return;
    }
    this.write16(address, value & 0xffff);
    this.write16((address + 2) >>> 0, value >>> 16);
  }

  // ---- backup devices ---------------------------------------------------
  backupRead8(offset) {
    const type = this.cartridge === null ? 'none' : this.cartridge.backupType;
    const backup = this.state.mem.backup;
    if (type === 'sram' || type === 'sram64') {
      return backup[offset % backup.length];
    }
    if (type === 'flash64' || type === 'flash128') {
      const dev = this.state.backupDev;
      if (dev.flashMode === 1) {
        if (offset === 0) return type === 'flash64' ? 0x62 : 0xc2;
        if (offset === 1) return type === 'flash64' ? 0x13 : 0x09;
      }
      const bankBase = type === 'flash128' ? dev.flashBank * 65536 : 0;
      return backup[bankBase + offset];
    }
    return this.openBusByte(0x0e000000 + offset);
  }

  backupWrite8(offset, value) {
    const type = this.cartridge === null ? 'none' : this.cartridge.backupType;
    const backup = this.state.mem.backup;
    if (type === 'sram' || type === 'sram64') {
      backup[offset % backup.length] = value;
      this.state.persistentDirty = true;
      return;
    }
    if (type !== 'flash64' && type !== 'flash128') return;
    const dev = this.state.backupDev;
    const bankBase = type === 'flash128' ? dev.flashBank * 65536 : 0;
    // flashCmd: 0 idle, 1 unlock-aa, 2 unlock-55 (await command),
    // 3 erase-setup, 4 erase-aa, 5 erase-55 (await erase command),
    // 6 program next, 7 bank next.
    if (dev.flashCmd === 6) {
      backup[bankBase + offset] &= value;
      this.state.persistentDirty = true;
      dev.flashCmd = 0;
      return;
    }
    if (dev.flashCmd === 7) {
      if (offset === 0) dev.flashBank = value & 1;
      dev.flashCmd = 0;
      return;
    }
    if (offset === 0x5555 && value === 0xaa && (dev.flashCmd === 0 || dev.flashCmd === 3)) {
      dev.flashCmd = dev.flashCmd === 0 ? 1 : 4;
      return;
    }
    if (offset === 0x2aaa && value === 0x55 && (dev.flashCmd === 1 || dev.flashCmd === 4)) {
      dev.flashCmd = dev.flashCmd === 1 ? 2 : 5;
      return;
    }
    if (dev.flashCmd === 2 && offset === 0x5555) {
      dev.flashCmd = 0;
      if (value === 0x90) dev.flashMode = 1;
      else if (value === 0xf0) dev.flashMode = 0;
      else if (value === 0x80) dev.flashCmd = 3;
      else if (value === 0xa0) dev.flashCmd = 6;
      else if (value === 0xb0 && type === 'flash128') dev.flashCmd = 7;
      return;
    }
    if (dev.flashCmd === 5) {
      dev.flashCmd = 0;
      if (value === 0x10 && offset === 0x5555) {
        backup.fill(0xff);
        this.state.persistentDirty = true;
      } else if (value === 0x30) {
        const sector = bankBase + (offset & 0xf000);
        backup.fill(0xff, sector, sector + 4096);
        this.state.persistentDirty = true;
      }
      return;
    }
    // writes outside a valid command sequence are ignored; a reset
    // command byte at 0x5555 exits id mode even without unlock
    // (declared tolerance, games poll-exit this way).
    if (offset === 0x5555 && value === 0xf0) dev.flashMode = 0;
    dev.flashCmd = 0;
  }

  eepromAddrBits() {
    const dev = this.state.backupDev;
    const size = dev.eepromSize || 8192;
    return size === 512 ? 6 : 14;
  }

  eepromInferSize() {
    const dev = this.state.backupDev;
    if (dev.eepromSize !== 0) return;
    const length = this.eepromDmaLength ?? 0;
    // declared heuristic: exact command transfer lengths
    // (read 9/17, write 73/81 halfwords) name the size.
    dev.eepromSize = (length === 9 || length === 73) ? 512 : 8192;
  }

  // eepromMode: 0 command, 1 address, 2 write data, 3 terminator,
  // 4 read data ready.
  eepromWriteBit(bit) {
    const dev = this.state.backupDev;
    this.eepromInferSize();
    if (dev.eepromMode === 0) {
      dev.eepromShift = ((dev.eepromShift << 1) | bit) >>> 0;
      dev.eepromBits += 1;
      if (dev.eepromBits === 2) {
        dev.eepromMode = 1;
        dev.eepromBits = 0;
        dev.eepromAddr = 0;
      }
      return;
    }
    if (dev.eepromMode === 1) {
      dev.eepromAddr = ((dev.eepromAddr << 1) | bit) & 0x3fff;
      dev.eepromBits += 1;
      if (dev.eepromBits === this.eepromAddrBits()) {
        dev.eepromBits = 0;
        if ((dev.eepromShift & 3) === 3) {
          // read request: load the block
          const base = (dev.eepromAddr * 8) % this.state.mem.backup.length;
          dev.eepromDataHi = 0;
          dev.eepromDataLo = 0;
          for (let index = 0; index < 8; index += 1) {
            const byte = this.state.mem.backup[(base + index) % this.state.mem.backup.length];
            if (index < 4) dev.eepromDataHi = ((dev.eepromDataHi << 8) | byte) >>> 0;
            else dev.eepromDataLo = ((dev.eepromDataLo << 8) | byte) >>> 0;
          }
          dev.eepromMode = 4;
          dev.eepromReadPos = 0;
        } else {
          dev.eepromMode = 2;
          dev.eepromDataHi = 0;
          dev.eepromDataLo = 0;
        }
        dev.eepromShift = 0;
      }
      return;
    }
    if (dev.eepromMode === 2) {
      dev.eepromDataHi = ((dev.eepromDataHi << 1) | (dev.eepromDataLo >>> 31)) >>> 0;
      dev.eepromDataLo = ((dev.eepromDataLo << 1) | bit) >>> 0;
      dev.eepromBits += 1;
      if (dev.eepromBits === 64) {
        dev.eepromMode = 3;
        dev.eepromBits = 0;
      }
      return;
    }
    if (dev.eepromMode === 3) {
      // terminating bit; commit the block (instant-ready declared)
      const base = (dev.eepromAddr * 8) % this.state.mem.backup.length;
      const words = [dev.eepromDataHi, dev.eepromDataLo];
      for (let index = 0; index < 8; index += 1) {
        const word = words[index >> 2];
        this.state.mem.backup[(base + index) % this.state.mem.backup.length] =
          (word >>> (24 - (index & 3) * 8)) & 0xff;
      }
      this.state.persistentDirty = true;
      dev.eepromMode = 0;
      dev.eepromBits = 0;
      dev.eepromShift = 0;
    }
  }

  eepromPeekBit() {
    const dev = this.state.backupDev;
    if (dev.eepromMode !== 4) return 1;
    const pos = dev.eepromReadPos;
    if (pos < 4) return 0;
    const bitIndex = pos - 4;
    if (bitIndex >= 64) return 1;
    const word = bitIndex < 32 ? dev.eepromDataHi : dev.eepromDataLo;
    return (word >>> (31 - (bitIndex & 31))) & 1;
  }

  eepromReadBit() {
    const dev = this.state.backupDev;
    const bit = this.eepromPeekBit();
    if (dev.eepromMode === 4) {
      dev.eepromReadPos += 1;
      if (dev.eepromReadPos >= 68) {
        dev.eepromMode = 0;
        dev.eepromReadPos = 0;
      }
    }
    return bit;
  }

  // ---- i/o registers ----------------------------------------------------
  dispstatFlags() {
    const { line, cycleInLine } = this.state.ppu;
    let flags = 0;
    if (line >= 160 && line <= 226) flags |= 1;
    if (cycleInLine >= 960) flags |= 2;
    if (line === ((this.state.io.dispstat >> 8) & 0xff)) flags |= 4;
    return flags;
  }

  keyinputValue() {
    return (~this.state.inputMask) & 0x03ff;
  }

  ioRead16(offset, sideEffects = true) {
    const io = this.state.io;
    const sound = this.state.sound;
    if (offset >= 0x60 && offset < 0x90) {
      if (offset === 0x84) {
        let active = io.soundcntX;
        sound.channels.forEach((channel, index) => {
          if (channel.active) active |= 1 << index;
        });
        return active;
      }
      if (offset === 0x88) return io.soundbias;
      const masks = {
        0x60: 0x007f, 0x62: 0xffc0, 0x64: 0x4000, 0x68: 0xffc0,
        0x6c: 0x4000, 0x70: 0x00e0, 0x72: 0xe000, 0x74: 0x4000,
        0x78: 0xff00, 0x7c: 0x4000, 0x80: 0xffff, 0x82: 0xffff,
        0x8a: 0x0000,
      };
      return sound.regs[(offset - 0x60) >> 1] & (masks[offset] ?? 0xffff);
    }
    if (offset >= 0x90 && offset < 0xa0) {
      const bank = this.waveCpuBank();
      const at = bank * 16 + (offset - 0x90);
      return sound.waveRam[at] | (sound.waveRam[at + 1] << 8);
    }
    if (offset >= 0xb0 && offset < 0xe0) {
      const channel = this.state.dma.channels[(offset - 0xb0) / 12 | 0];
      const within = (offset - 0xb0) % 12;
      return within === 10 ? channel.cnth : 0;
    }
    if (offset >= 0x100 && offset < 0x110) {
      const timer = this.state.timers[(offset - 0x100) >> 2];
      return (offset & 2) ? timer.control : timer.counter;
    }
    switch (offset) {
      case 0x00: return io.dispcnt;
      case 0x02: return io.greenswap;
      case 0x04: return io.dispstat | this.dispstatFlags();
      case 0x06: return this.state.ppu.line;
      case 0x08: case 0x0a: case 0x0c: case 0x0e:
        return io.bgcnt[(offset - 0x08) >> 1];
      case 0x40: return io.winH[0];
      case 0x42: return io.winH[1];
      case 0x44: return io.winV[0];
      case 0x46: return io.winV[1];
      case 0x48: return io.winin;
      case 0x4a: return io.winout;
      case 0x50: return io.bldcnt;
      case 0x52: return io.bldalpha;
      case 0x54: return io.bldy;
      case 0x120: return io.siodata32 & 0xffff;
      case 0x122: return io.siodata32 >>> 16;
      case 0x128: return io.siocnt;
      case 0x12a: return io.siodata32 & 0xff;
      case 0x130: return this.keyinputValue();
      case 0x132: return io.keycnt;
      case 0x134: return io.rcnt;
      case 0x140: return io.joy[0];
      case 0x150: return io.joy[1];
      case 0x152: return 0;
      case 0x154: return io.joy[2];
      case 0x156: return 0;
      case 0x158: return io.joy[3];
      case 0x200: return io.ie;
      case 0x202: return io.iflags;
      case 0x204: return io.waitcnt;
      case 0x208: return io.ime;
      case 0x300: return io.postflg;
      default: return 0;
    }
  }

  waveCpuBank() {
    const cntL = this.state.sound.regs[(0x70 - 0x60) >> 1];
    // declared rule: cpu accesses the bank not currently playing
    // (selected bank bit inverted), on or off.
    return ((cntL >> 6) & 1) ^ 1;
  }

  ioWrite16(offset, value, mask) {
    const io = this.state.io;
    const sound = this.state.sound;
    const merged = (current) => ((current & ~mask) | (value & mask)) & 0xffff;
    if (offset >= 0x60 && offset < 0x90) {
      this.soundRegWrite(offset, value, mask);
      return;
    }
    if (offset >= 0x90 && offset < 0xa0) {
      const bank = this.waveCpuBank();
      const at = bank * 16 + (offset - 0x90);
      if (mask & 0x00ff) sound.waveRam[at] = value & 0xff;
      if (mask & 0xff00) sound.waveRam[at + 1] = value >> 8;
      return;
    }
    if (offset === 0xa0 || offset === 0xa2) {
      this.fifoPush(sound.fifoA, value, mask);
      return;
    }
    if (offset === 0xa4 || offset === 0xa6) {
      this.fifoPush(sound.fifoB, value, mask);
      return;
    }
    if (offset >= 0xb0 && offset < 0xe0) {
      const index = (offset - 0xb0) / 12 | 0;
      const within = (offset - 0xb0) % 12;
      const channel = this.state.dma.channels[index];
      if (within === 0) channel.sad = ((channel.sad & ~mask) | (value & mask)) >>> 0;
      else if (within === 2) channel.sad = ((channel.sad & ~(mask << 16)) | ((value & mask) << 16)) >>> 0;
      else if (within === 4) channel.dad = ((channel.dad & ~mask) | (value & mask)) >>> 0;
      else if (within === 6) channel.dad = ((channel.dad & ~(mask << 16)) | ((value & mask) << 16)) >>> 0;
      else if (within === 8) channel.cntl = merged(channel.cntl);
      else if (within === 10) this.dmaControlWrite(index, merged(channel.cnth));
      return;
    }
    if (offset >= 0x100 && offset < 0x110) {
      const index = (offset - 0x100) >> 2;
      const timer = this.state.timers[index];
      if (offset & 2) {
        const wasEnabled = (timer.control & 0x80) !== 0;
        timer.control = merged(timer.control) & 0xc7;
        if (!wasEnabled && (timer.control & 0x80)) {
          timer.counter = timer.reload;
          timer.phase = 0;
        }
      } else {
        timer.reload = merged(timer.reload);
      }
      return;
    }
    switch (offset) {
      case 0x00: io.dispcnt = merged(io.dispcnt); return;
      case 0x02: io.greenswap = merged(io.greenswap) & 1; return;
      case 0x04: io.dispstat = merged(io.dispstat) & 0xff38; return;
      case 0x08: case 0x0a: case 0x0c: case 0x0e:
        io.bgcnt[(offset - 0x08) >> 1] = merged(io.bgcnt[(offset - 0x08) >> 1]);
        return;
      case 0x10: case 0x12: case 0x14: case 0x16:
      case 0x18: case 0x1a: case 0x1c: case 0x1e: {
        const index = (offset - 0x10) >> 1;
        io.bgofs[index] = merged(io.bgofs[index]) & 0x1ff;
        return;
      }
      case 0x20: case 0x22: case 0x24: case 0x26:
      case 0x30: case 0x32: case 0x34: case 0x36: {
        const index = offset < 0x30 ? (offset - 0x20) >> 1 : 4 + ((offset - 0x30) >> 1);
        io.affineMatrix[index] = merged(io.affineMatrix[index]);
        return;
      }
      case 0x28: case 0x2a: case 0x2c: case 0x2e:
      case 0x38: case 0x3a: case 0x3c: case 0x3e: {
        const base = offset < 0x30 ? 0 : 2;
        const which = base + (((offset & 0x0f) - 8) >> 2);
        const high = (offset & 2) !== 0;
        let ref = io.affineRef[which] & 0x0fffffff;
        if (high) ref = (ref & 0xffff) | ((merged(ref >>> 16) & 0x0fff) << 16);
        else ref = (ref & 0x0fff0000) | merged(ref & 0xffff);
        if (ref & 0x08000000) ref -= 0x10000000;
        io.affineRef[which] = ref;
        io.affineInternal[which] = ref;
        return;
      }
      case 0x40: io.winH[0] = merged(io.winH[0]); return;
      case 0x42: io.winH[1] = merged(io.winH[1]); return;
      case 0x44: io.winV[0] = merged(io.winV[0]); return;
      case 0x46: io.winV[1] = merged(io.winV[1]); return;
      case 0x48: io.winin = merged(io.winin) & 0x3f3f; return;
      case 0x4a: io.winout = merged(io.winout) & 0x3f3f; return;
      case 0x4c: io.mosaic = merged(io.mosaic); return;
      case 0x50: io.bldcnt = merged(io.bldcnt) & 0x3fff; return;
      case 0x52: io.bldalpha = merged(io.bldalpha) & 0x1f1f; return;
      case 0x54: io.bldy = merged(io.bldy) & 0x001f; return;
      case 0x120:
        io.siodata32 = ((io.siodata32 & ~mask) | (value & mask)) >>> 0;
        return;
      case 0x122:
        io.siodata32 = ((io.siodata32 & ~(mask << 16)) | ((value & mask) << 16)) >>> 0;
        return;
      case 0x128: {
        io.siocnt = merged(io.siocnt);
        if ((io.siocnt & 0x0080) && this.state.io.serialCycles === 0) {
          // unconnected transfer: completes with all-ones received
          this.state.io.serialCycles = 512;
        }
        return;
      }
      case 0x12a:
        io.siodata32 = (io.siodata32 & ~0xff) | (value & mask & 0xff);
        if (mask & 0xff00) io.siodata32 = (io.siodata32 & ~0xff00) | (value & 0xff00);
        return;
      case 0x132: io.keycnt = merged(io.keycnt) & 0xc3ff; return;
      case 0x134: io.rcnt = merged(io.rcnt); return;
      case 0x140: io.joy[0] = merged(io.joy[0]); return;
      case 0x150: io.joy[1] = merged(io.joy[1]); return;
      case 0x154: io.joy[2] = merged(io.joy[2]); return;
      case 0x158: io.joy[3] = merged(io.joy[3]); return;
      case 0x200: io.ie = merged(io.ie) & 0x3fff; return;
      case 0x202:
        // ack by writing 1 bits
        io.iflags = (io.iflags & ~(value & mask)) & 0x3fff;
        return;
      case 0x204: io.waitcnt = merged(io.waitcnt) & 0x7fff; return;
      case 0x208: io.ime = merged(io.ime) & 1; return;
      case 0x300:
        if (mask & 0xff) io.postflg = value & 1;
        if (mask & 0xff00) {
          const haltcnt = (value >> 8) & 0xff;
          if (haltcnt === 0x80) {
            this.state.cpu.halted = 2;
            this.state.cpu.haltWakeMask = 0xffff;
          } else {
            this.state.cpu.halted = 1;
            this.state.cpu.haltWakeMask = 0xffff;
          }
        }
        return;
      default: return;
    }
  }

  fifoPush(fifo, value, mask) {
    if (mask & 0x00ff) this.fifoPushByte(fifo, value & 0xff);
    if (mask & 0xff00) this.fifoPushByte(fifo, value >> 8);
  }

  fifoPushByte(fifo, byte) {
    if (fifo.count >= 32) return; // overflow bytes dropped (declared)
    fifo.bytes[fifo.count] = byte;
    fifo.count += 1;
  }

  fifoPop(fifo) {
    if (fifo.count === 0) return fifo.held;
    const byte = fifo.bytes[0];
    fifo.bytes.copyWithin(0, 1, fifo.count);
    fifo.count -= 1;
    fifo.bytes[fifo.count] = 0;
    fifo.held = byte < 128 ? byte : byte - 256;
    return fifo.held;
  }

  raiseIrq(bit) {
    this.state.io.iflags = (this.state.io.iflags | (1 << bit)) & 0x3fff;
  }

  keypadIrqCondition() {
    const io = this.state.io;
    if (!(io.keycnt & 0x4000)) return false;
    const selected = io.keycnt & 0x3ff;
    if (selected === 0) return false;
    const pressed = this.state.inputMask & selected;
    return (io.keycnt & 0x8000) ? pressed === selected : pressed !== 0;
  }

  // ---- dma ---------------------------------------------------------------
  dmaControlWrite(index, value) {
    const channel = this.state.dma.channels[index];
    const wasEnabled = channel.enabled;
    channel.cnth = value;
    channel.enabled = (value & 0x8000) !== 0;
    if (!channel.enabled) return;
    if (!wasEnabled) {
      const srcMasks = [0x07ffffff, 0x0fffffff, 0x0fffffff, 0x0fffffff];
      const dstMasks = [0x07ffffff, 0x07ffffff, 0x07ffffff, 0x0fffffff];
      channel.src = (channel.sad & srcMasks[index]) >>> 0;
      channel.dst = (channel.dad & dstMasks[index]) >>> 0;
      channel.count = this.dmaLatchedCount(index);
    }
    const timing = (value >> 12) & 3;
    if (timing === 0 && !wasEnabled) {
      this.extraCycles = (this.extraCycles ?? 0) + 2;
      this.dmaBurst(index, 'immediate');
    } else if (timing === 3) {
      this.checkFifoDma();
    }
  }

  dmaLatchedCount(index) {
    const channel = this.state.dma.channels[index];
    if (index === 3) return channel.cntl === 0 ? 0x10000 : channel.cntl;
    const count = channel.cntl & 0x3fff;
    return count === 0 ? 0x4000 : count;
  }

  dmaBurst(index, kind) {
    const channel = this.state.dma.channels[index];
    if (!channel.enabled) return 0;
    const cnth = channel.cnth;
    const fifoSpecial = kind === 'fifo-a' || kind === 'fifo-b';
    const word = fifoSpecial ? true : (cnth & 0x0400) !== 0;
    const size = word ? 4 : 2;
    const units = fifoSpecial ? 4 : channel.count;
    const dstAdjust = fifoSpecial ? 2 : (cnth >> 5) & 3;
    const srcAdjust = fifoSpecial ? 0 : (cnth >> 7) & 3;
    const srcMasks = [0x07ffffff, 0x0fffffff, 0x0fffffff, 0x0fffffff];
    const dstMasks = [0x07ffffff, 0x07ffffff, 0x07ffffff, 0x0fffffff];
    let cost = 2;
    if (this.isEepromWindow(channel.dst)) this.eepromDmaLength = units;
    for (let unit = 0; unit < units; unit += 1) {
      const src = channel.src >>> 0;
      const dst = channel.dst >>> 0;
      const value = word ? this.read32(src) : this.read16(src);
      if (word) this.write32(dst, value);
      else this.write16(dst, value);
      cost += this.accessCost(src, size, unit > 0 && srcAdjust === 0)
        + this.accessCost(dst, size, unit > 0 && (dstAdjust === 0 || dstAdjust === 3));
      if (srcAdjust === 0) channel.src = (channel.src + size) & srcMasks[index];
      else if (srcAdjust === 1) channel.src = (channel.src - size) & srcMasks[index];
      if (dstAdjust === 0 || dstAdjust === 3) channel.dst = (channel.dst + size) & dstMasks[index];
      else if (dstAdjust === 1) channel.dst = (channel.dst - size) & dstMasks[index];
    }
    this.eepromDmaLength = 0;
    if (cnth & 0x4000) this.raiseIrq(8 + index);
    const timing = (cnth >> 12) & 3;
    const repeat = (cnth & 0x0200) !== 0;
    if (repeat && timing !== 0 && !fifoSpecial) {
      channel.count = this.dmaLatchedCount(index);
      if (dstAdjust === 3) channel.dst = (channel.dad & dstMasks[index]) >>> 0;
    } else if (fifoSpecial) {
      // fifo service stays enabled for the next refill request
    } else {
      channel.enabled = false;
      channel.cnth &= ~0x8000;
    }
    this.dmaStallCycles = (this.dmaStallCycles ?? 0) + cost;
    return cost;
  }

  dmaTriggerTiming(timing, line) {
    // priority order dma0 > dma1 > dma2 > dma3 at a shared trigger
    for (let index = 0; index < 4; index += 1) {
      const channel = this.state.dma.channels[index];
      if (!channel.enabled) continue;
      if (((channel.cnth >> 12) & 3) !== timing) continue;
      if (timing === 3) {
        // special: dma3 video capture during hblank lines 2..161;
        // dma1/2 fifo service is request-driven, dma0 never.
        if (index === 3 && line >= 2 && line <= 161) this.dmaBurst(index, 'capture');
        continue;
      }
      this.dmaBurst(index, timing === 1 ? 'vblank' : 'hblank');
    }
  }

  checkFifoDma() {
    for (const index of [1, 2]) {
      const channel = this.state.dma.channels[index];
      if (!channel.enabled || ((channel.cnth >> 12) & 3) !== 3) continue;
      const dst = channel.dst >>> 0;
      let fifo = null;
      let kind = null;
      if (dst === 0x040000a0) { fifo = this.state.sound.fifoA; kind = 'fifo-a'; }
      else if (dst === 0x040000a4) { fifo = this.state.sound.fifoB; kind = 'fifo-b'; }
      if (fifo !== null && fifo.count <= 16) this.dmaBurst(index, kind);
    }
  }

  // ---- timers --------------------------------------------------------------
  timerPrescalerShift(timer) {
    return [0, 6, 8, 10][timer.control & 3];
  }

  timerCyclesToOverflow(timer) {
    if (!(timer.control & 0x80) || (timer.control & 0x04)) return Infinity;
    const ticks = 0x10000 - timer.counter;
    return (ticks << this.timerPrescalerShift(timer)) - timer.phase;
  }

  timerAdvance(cycles) {
    for (const timer of this.state.timers) {
      if (!(timer.control & 0x80) || (timer.control & 0x04)) continue;
      const shift = this.timerPrescalerShift(timer);
      timer.phase += cycles;
      const ticks = timer.phase >> shift;
      timer.phase &= (1 << shift) - 1;
      timer.counter += ticks;
    }
  }

  timerOverflow(index) {
    const timer = this.state.timers[index];
    timer.counter = timer.reload;
    timer.phase = 0;
    if (timer.control & 0x40) this.raiseIrq(3 + index);
    if (index < 2) this.directSoundTick(index);
    if (index < 3) {
      const next = this.state.timers[index + 1];
      if ((next.control & 0x80) && (next.control & 0x04)) {
        next.counter += 1;
        if (next.counter > 0xffff) this.timerOverflow(index + 1);
      }
    }
  }

  directSoundTick(timerIndex) {
    const io = this.state.io;
    const sound = this.state.sound;
    const aTimer = (io.soundcntH >> 10) & 1;
    const bTimer = (io.soundcntH >> 14) & 1;
    if (aTimer === timerIndex) this.fifoPop(sound.fifoA);
    if (bTimer === timerIndex) this.fifoPop(sound.fifoB);
    this.checkFifoDma();
  }

  // ---- sound ----------------------------------------------------------------
  soundRegWrite(offset, value, mask) {
    const io = this.state.io;
    const sound = this.state.sound;
    const merged = (current) => ((current & ~mask) | (value & mask)) & 0xffff;
    if (offset === 0x80) {
      io.soundcntL = merged(io.soundcntL);
      sound.regs[(offset - 0x60) >> 1] = io.soundcntL;
      return;
    }
    if (offset === 0x82) {
      let next = merged(io.soundcntH);
      if (next & 0x0800) {
        sound.fifoA.count = 0;
        sound.fifoA.bytes.fill(0);
        sound.fifoA.held = 0;
      }
      if (next & 0x8000) {
        sound.fifoB.count = 0;
        sound.fifoB.bytes.fill(0);
        sound.fifoB.held = 0;
      }
      next &= ~0x8800;
      io.soundcntH = next;
      sound.regs[(offset - 0x60) >> 1] = next;
      return;
    }
    if (offset === 0x84) {
      const wasOn = (io.soundcntX & 0x80) !== 0;
      io.soundcntX = merged(io.soundcntX) & 0x80;
      sound.regs[(offset - 0x60) >> 1] = io.soundcntX;
      if (wasOn && !(io.soundcntX & 0x80)) {
        for (let at = 0x60; at < 0x80; at += 2) sound.regs[(at - 0x60) >> 1] = 0;
        for (const channel of sound.channels) {
          channel.active = false;
          channel.dacOn = false;
        }
      }
      return;
    }
    if (offset === 0x88) {
      io.soundbias = merged(io.soundbias);
      sound.regs[(offset - 0x60) >> 1] = io.soundbias;
      return;
    }
    const index = (offset - 0x60) >> 1;
    sound.regs[index] = merged(sound.regs[index]);
    const reg = sound.regs[index];
    const powered = (io.soundcntX & 0x80) !== 0;
    // channel field updates
    if (offset === 0x62 || offset === 0x68) {
      const channel = sound.channels[offset === 0x62 ? 0 : 1];
      if (mask & 0x00ff) channel.length = 64 - (reg & 0x3f);
      channel.dacOn = ((reg >> 12) & 0xf) !== 0 || (reg & 0x0800) !== 0;
      if (!channel.dacOn) channel.active = false;
    } else if (offset === 0x64 || offset === 0x6c || offset === 0x74) {
      const channelIndex = offset === 0x64 ? 0 : offset === 0x6c ? 1 : 2;
      const channel = sound.channels[channelIndex];
      channel.freq = reg & 0x7ff;
      channel.lengthEnable = (reg & 0x4000) !== 0;
      if (powered && (mask & 0x8000) && (value & 0x8000)) this.psgTrigger(channelIndex);
    } else if (offset === 0x70) {
      const channel = sound.channels[2];
      channel.dacOn = (reg & 0x80) !== 0;
      if (!channel.dacOn) channel.active = false;
    } else if (offset === 0x72) {
      if (mask & 0x00ff) sound.channels[2].length = 256 - (reg & 0xff);
    } else if (offset === 0x78) {
      const channel = sound.channels[3];
      if (mask & 0x00ff) channel.length = 64 - (reg & 0x3f);
      channel.dacOn = ((reg >> 12) & 0xf) !== 0 || (reg & 0x0800) !== 0;
      if (!channel.dacOn) channel.active = false;
    } else if (offset === 0x7c) {
      const channel = sound.channels[3];
      channel.lengthEnable = (reg & 0x4000) !== 0;
      if (powered && (mask & 0x8000) && (value & 0x8000)) this.psgTrigger(3);
    }
  }

  psgTrigger(index) {
    const sound = this.state.sound;
    const channel = sound.channels[index];
    if (!channel.dacOn) {
      channel.active = false;
      return;
    }
    channel.active = true;
    channel.phaseAcc = 0;
    const maxLength = index === 2 ? 256 : 64;
    if (channel.length === 0) {
      channel.length = maxLength;
      // declared gb-family quirk: length-enable in the triggering
      // write decrements the reloaded length once.
      if (channel.lengthEnable) channel.length -= 1;
    }
    if (index === 0 || index === 1 || index === 3) {
      const envReg = sound.regs[((index === 0 ? 0x62 : index === 1 ? 0x68 : 0x78) - 0x60) >> 1];
      channel.envVolume = (envReg >> 12) & 0xf;
      channel.envDirection = (envReg & 0x0800) !== 0;
      channel.envCounter = envReg & 0x7;
    }
    if (index === 0) {
      const sweepReg = sound.regs[0];
      channel.sweepShadow = channel.freq;
      channel.sweepTimer = (sweepReg >> 4) & 7;
      channel.sweepNegateUsed = false;
      if ((sweepReg & 7) !== 0) this.sweepCalculate(true);
    }
    if (index === 2) channel.wavePos = 0;
    if (index === 3) channel.lfsr = 0x7fff;
  }

  sweepCalculate(atTrigger = false) {
    const channel = this.state.sound.channels[0];
    const sweepReg = this.state.sound.regs[0];
    const shift = sweepReg & 7;
    if (shift === 0) return channel.sweepShadow;
    const negate = (sweepReg & 8) !== 0;
    if (negate) channel.sweepNegateUsed = true;
    else if (channel.sweepNegateUsed && !atTrigger) {
      // negate-after-positive rule (declared mainstream model)
    }
    let next = channel.sweepShadow + (negate
      ? -(channel.sweepShadow >> shift)
      : (channel.sweepShadow >> shift));
    if (next > 2047) {
      channel.active = false;
      return next;
    }
    if (next < 0) next = 0;
    return next;
  }

  frameSequencerTick() {
    const sound = this.state.sound;
    const step = sound.frameSeqStep;
    if (step % 2 === 0) {
      for (const channel of sound.channels) {
        if (channel.lengthEnable && channel.length > 0) {
          channel.length -= 1;
          if (channel.length === 0) channel.active = false;
        }
      }
    }
    if (step === 2 || step === 6) {
      const channel = sound.channels[0];
      const sweepReg = sound.regs[0];
      const period = (sweepReg >> 4) & 7;
      if (period > 0 && channel.active) {
        channel.sweepTimer -= 1;
        if (channel.sweepTimer <= 0) {
          channel.sweepTimer = period;
          if ((sweepReg & 7) !== 0) {
            const next = this.sweepCalculate();
            if (channel.active && next <= 2047) {
              channel.sweepShadow = next;
              channel.freq = next;
              this.sweepCalculate();
            }
          }
        }
      }
    }
    if (step === 7) {
      [0, 1, 3].forEach((index) => {
        const channel = sound.channels[index];
        const envReg = sound.regs[((index === 0 ? 0x62 : index === 1 ? 0x68 : 0x78) - 0x60) >> 1];
        const period = envReg & 7;
        if (period === 0 || !channel.active) return;
        channel.envCounter -= 1;
        if (channel.envCounter <= 0) {
          channel.envCounter = period;
          const next = channel.envVolume + (channel.envDirection ? 1 : -1);
          if (next >= 0 && next <= 15) channel.envVolume = next;
        }
      });
    }
    sound.frameSeqStep = (step + 1) & 7;
  }

  psgAdvance(cycles) {
    const sound = this.state.sound;
    sound.channels.forEach((channel, index) => {
      if (!channel.active) return;
      channel.phaseAcc += cycles;
      if (index === 0 || index === 1) {
        const period = 128 * (2048 - channel.freq);
        if (channel.phaseAcc >= period) channel.phaseAcc %= period;
      } else if (index === 2) {
        const samplePeriod = 8 * (2048 - channel.freq);
        while (channel.phaseAcc >= samplePeriod) {
          channel.phaseAcc -= samplePeriod;
          const dimension = (sound.regs[(0x70 - 0x60) >> 1] & 0x20) !== 0;
          channel.wavePos = (channel.wavePos + 1) % (dimension ? 64 : 32);
        }
      } else {
        const poly = sound.regs[(0x7c - 0x60) >> 1];
        const divisorCode = poly & 7;
        const divisor = divisorCode === 0 ? 0.5 : divisorCode;
        const tickPeriod = Math.round(32 * divisor * (1 << (((poly >> 4) & 0xf) + 1)));
        while (channel.phaseAcc >= tickPeriod) {
          channel.phaseAcc -= tickPeriod;
          const feedback = (channel.lfsr & 1) ^ ((channel.lfsr >> 1) & 1);
          channel.lfsr = (channel.lfsr >> 1) | (feedback << 14);
          if (poly & 0x08) {
            channel.lfsr = (channel.lfsr & ~(1 << 6)) | (feedback << 6);
          }
          channel.lfsr &= 0x7fff;
        }
      }
    });
  }

  psgChannelOutput(index) {
    const sound = this.state.sound;
    const channel = sound.channels[index];
    if (!channel.active || !channel.dacOn) return 0;
    if (index === 0 || index === 1) {
      const reg = sound.regs[((index === 0 ? 0x62 : 0x68) - 0x60) >> 1];
      const duty = [1, 2, 4, 6][(reg >> 6) & 3];
      const period = 128 * (2048 - channel.freq);
      const position = Math.floor((channel.phaseAcc * 8) / period);
      return position < duty ? channel.envVolume : 0;
    }
    if (index === 2) {
      const cntL = sound.regs[(0x70 - 0x60) >> 1];
      const cntH = sound.regs[(0x72 - 0x60) >> 1];
      const dimension = (cntL & 0x20) !== 0;
      const bank = dimension ? (channel.wavePos >> 5) : ((cntL >> 6) & 1);
      const pos = channel.wavePos & 31;
      const byte = sound.waveRam[bank * 16 + (pos >> 1)];
      const sample = (pos & 1) === 0 ? byte >> 4 : byte & 0xf;
      const volumeCode = (cntH >> 13) & 3;
      if (volumeCode === 0) return 0;
      return sample >> (volumeCode - 1);
    }
    return (channel.lfsr & 1) === 0 ? channel.envVolume : 0;
  }

  mixSample() {
    const io = this.state.io;
    const sound = this.state.sound;
    const ratio = [0.25, 0.5, 1, 1][io.soundcntH & 3];
    let left = 0;
    let right = 0;
    if (io.soundcntX & 0x80) {
      for (let index = 0; index < 4; index += 1) {
        const output = this.psgChannelOutput(index);
        if (io.soundcntL & (0x0100 << index)) {
          right += output * (((io.soundcntL & 7) + 1)) * ratio * 16;
        }
        if (io.soundcntL & (0x1000 << index)) {
          left += output * ((((io.soundcntL >> 4) & 7) + 1)) * ratio * 16;
        }
      }
    }
    const directScale = (full) => (full ? 64 : 32);
    if (io.soundcntH & 0x0100) right += sound.fifoA.held * directScale(io.soundcntH & 0x0004);
    if (io.soundcntH & 0x0200) left += sound.fifoA.held * directScale(io.soundcntH & 0x0004);
    if (io.soundcntH & 0x1000) right += sound.fifoB.held * directScale(io.soundcntH & 0x0008);
    if (io.soundcntH & 0x2000) left += sound.fifoB.held * directScale(io.soundcntH & 0x0008);
    const bias = ((io.soundbias & 0x3ff) - 0x200) * 4;
    const clamp = (value) => Math.max(-32768, Math.min(32767, Math.round(value + bias)));
    return [clamp(left), clamp(right)];
  }

  // ---- cpu execution -------------------------------------------------------
  latchFault(code, pc, opcode) {
    const cpu = this.state.cpu;
    cpu.faultCode = code;
    cpu.faultPc = pc >>> 0;
    cpu.faultOpcode = opcode >>> 0;
    cpu.pc = pc >>> 0;
  }

  executeUnit() {
    const cpu = this.state.cpu;
    this.extraCycles = 0;
    this.dmaStallCycles = 0;
    // hle irq dispatcher return sentinel (fiq vector address)
    if (cpu.pc === 0x0000001c && cpu.irqDispatchDepth > 0) {
      this.irqDispatchReturn();
      return 12;
    }
    const io = this.state.io;
    if (io.ime && (io.ie & io.iflags) !== 0 && !this.flag(0x80)) {
      return this.irqEnter();
    }
    const pcBefore = cpu.pc;
    const thumb = this.thumb();
    let cost;
    if (thumb) {
      const opcode = this.read16(pcBefore);
      cpu.openBus = (opcode | (opcode << 16)) >>> 0;
      cost = this.fetchCost(pcBefore, 2) + this.executeThumb(opcode, pcBefore);
      if (cpu.pc !== ((pcBefore + 2) >>> 0) && cpu.faultCode === 0) {
        cost += this.accessCost(cpu.pc, 2, false);
      }
    } else {
      const opcode = this.read32(pcBefore);
      cpu.openBus = opcode >>> 0;
      cost = this.fetchCost(pcBefore, 4) + this.executeArm(opcode, pcBefore);
      if (cpu.pc !== ((pcBefore + 4) >>> 0) && cpu.faultCode === 0) {
        cost += this.accessCost(cpu.pc, 4, false);
      }
    }
    cost += this.extraCycles + this.dmaStallCycles;
    this.extraCycles = 0;
    this.dmaStallCycles = 0;
    return Math.max(1, cost);
  }

  irqEnter() {
    const cpu = this.state.cpu;
    const handler = this.read32(0x03007ffc);
    if (handler === 0) return 20; // dispatcher returns; irq re-enters
    cpu.spsr[1] = cpu.cpsr;
    const lrIrq = (cpu.pc + 4) >>> 0;
    // enter irq mode, push r0-r3, r12, lr_irq on the irq stack
    const saved = [this.getReg(0), this.getReg(1), this.getReg(2), this.getReg(3),
      this.getReg(12), lrIrq];
    cpu.cpsr = ((cpu.cpsr & ~0x3f) | 0x12 | 0x80) >>> 0;
    cpu.regs[21] = lrIrq;
    cpu.regs[20] = (cpu.regs[20] - 24) >>> 0;
    saved.forEach((value, index) => this.write32((cpu.regs[20] + index * 4) >>> 0, value));
    // switch to sys mode on the irq stack, call the handler
    cpu.cpsr = ((cpu.cpsr & ~0x1f) | 0x1f) >>> 0;
    if (handler & 1) cpu.cpsr |= 0x20;
    else cpu.cpsr &= ~0x20;
    cpu.regs[18] = cpu.regs[20];
    cpu.regs[19] = 0x0000001c;
    cpu.pc = (handler & ~1) >>> 0;
    cpu.pc = (cpu.pc & (this.thumb() ? ~1 : ~3)) >>> 0;
    cpu.irqDispatchDepth += 1;
    return 24;
  }

  irqDispatchReturn() {
    const cpu = this.state.cpu;
    const stack = cpu.regs[18];
    const values = [];
    for (let index = 0; index < 6; index += 1) {
      values.push(this.read32((stack + index * 4) >>> 0));
    }
    cpu.cpsr = ((cpu.cpsr & ~0x1f) | 0x12) >>> 0;
    cpu.regs[20] = (stack + 24) >>> 0;
    cpu.regs[21] = values[5];
    [0, 1, 2, 3, 12].forEach((reg, index) => this.setReg(reg, values[index]));
    cpu.cpsr = cpu.spsr[1];
    cpu.pc = (values[5] - 4) >>> 0;
    cpu.pc = (cpu.pc & (this.thumb() ? ~1 : ~3)) >>> 0;
    cpu.irqDispatchDepth -= 1;
  }

  shiftValue(value, type, amount, immediateForm) {
    const carryIn = this.flag(0x20000000) ? 1 : 0;
    value >>>= 0;
    if (immediateForm && amount === 0) {
      if (type === 0) return [value, carryIn];
      if (type === 1) return [0, value >>> 31];
      if (type === 2) return [value & 0x80000000 ? 0xffffffff : 0, value >>> 31];
      // rrx
      return [((carryIn << 31) | (value >>> 1)) >>> 0, value & 1];
    }
    if (amount === 0) return [value, carryIn];
    if (type === 0) {
      if (amount < 32) return [(value << amount) >>> 0, (value >>> (32 - amount)) & 1];
      if (amount === 32) return [0, value & 1];
      return [0, 0];
    }
    if (type === 1) {
      if (amount < 32) return [value >>> amount, (value >>> (amount - 1)) & 1];
      if (amount === 32) return [0, value >>> 31];
      return [0, 0];
    }
    if (type === 2) {
      const signed = value | 0;
      if (amount < 32) return [(signed >> amount) >>> 0, (value >>> (amount - 1)) & 1];
      return [value & 0x80000000 ? 0xffffffff : 0, value >>> 31];
    }
    const rotate = amount & 31;
    if (rotate === 0) return [value, value >>> 31];
    const result = ((value >>> rotate) | (value << (32 - rotate))) >>> 0;
    return [result, result >>> 31];
  }

  // data-processing core shared by arm and thumb alu forms.
  // returns result; writes flags when setFlags.
  alu(opcode, a, b, shifterCarry, setFlags) {
    a >>>= 0;
    b >>>= 0;
    const carryIn = this.flag(0x20000000) ? 1 : 0;
    let result;
    let carry = shifterCarry;
    let overflow = this.flag(0x10000000) ? 1 : 0;
    const add = (x, y, carryBit) => {
      const sum = x + y + carryBit;
      result = sum >>> 0;
      carry = sum > 0xffffffff ? 1 : 0;
      overflow = (((x ^ result) & (y ^ result)) >>> 31) & 1;
    };
    const subtract = (x, y, borrow) => {
      const diff = x - y - borrow;
      result = diff >>> 0;
      carry = diff >= 0 ? 1 : 0;
      overflow = (((x ^ y) & (x ^ result)) >>> 31) & 1;
    };
    switch (opcode) {
      case 0: result = (a & b) >>> 0; break;
      case 1: result = (a ^ b) >>> 0; break;
      case 2: subtract(a, b, 0); break;
      case 3: subtract(b, a, 0); break;
      case 4: add(a, b, 0); break;
      case 5: add(a, b, carryIn); break;
      case 6: subtract(a, b, carryIn ? 0 : 1); break;
      case 7: subtract(b, a, carryIn ? 0 : 1); break;
      case 8: result = (a & b) >>> 0; break;
      case 9: result = (a ^ b) >>> 0; break;
      case 10: subtract(a, b, 0); break;
      case 11: add(a, b, 0); break;
      case 12: result = (a | b) >>> 0; break;
      case 13: result = b; break;
      case 14: result = (a & ~b) >>> 0; break;
      default: result = (~b) >>> 0; break;
    }
    if (setFlags) {
      this.setFlags(result >>> 31, result === 0 ? 1 : 0, carry, overflow);
    }
    return result >>> 0;
  }

  loadValue(address, size, signed) {
    address >>>= 0;
    if (size === 4) {
      const aligned = address & ~3;
      const word = this.read32(aligned);
      const rotate = (address & 3) * 8;
      return rotate === 0 ? word : ((word >>> rotate) | (word << (32 - rotate))) >>> 0;
    }
    if (size === 2) {
      const half = this.read16(address & ~1);
      if (address & 1) {
        if (signed) {
          const byte = (half >> 8) & 0xff;
          return (byte & 0x80 ? byte | 0xffffff00 : byte) >>> 0;
        }
        return (((half & 0xff) << 8) | (half >> 8)) & 0xffff;
      }
      return signed && (half & 0x8000) ? (half | 0xffff0000) >>> 0 : half;
    }
    const byte = this.read8(address);
    return signed && (byte & 0x80) ? (byte | 0xffffff00) >>> 0 : byte;
  }

  storeValue(address, size, value) {
    address >>>= 0;
    if (size === 4) this.write32(address & ~3, value);
    else if (size === 2) this.write16(address & ~1, value & 0xffff);
    else this.write8(address, value & 0xff);
  }

  executeArm(opcode, pc) {
    const cpu = this.state.cpu;
    const cond = opcode >>> 28;
    if (cond === 0xf) {
      this.latchFault(1, pc, opcode);
      return 1;
    }
    if (!this.conditionMet(cond)) {
      cpu.pc = (pc + 4) >>> 0;
      return 0;
    }
    const nextPc = (pc + 4) >>> 0;
    cpu.pc = nextPc;
    const pcRead = (pc + 8) >>> 0;
    const regOrPc = (n, plus = 8) => (n === 15 ? (pc + plus) >>> 0 : this.getReg(n));
    const top = (opcode >>> 25) & 7;

    // branch / branch with link
    if (top === 5) {
      let offset = opcode & 0xffffff;
      if (offset & 0x800000) offset -= 0x1000000;
      if (opcode & 0x01000000) this.setReg(14, nextPc);
      cpu.pc = (pcRead + (offset << 2)) >>> 0;
      return 2;
    }
    // block transfer
    if (top === 4) return this.armBlock(opcode, pc);
    // load/store immediate or register offset
    if (top === 2 || top === 3) {
      if (top === 3 && (opcode & 0x10)) {
        this.latchFault(1, pc, opcode);
        return 1;
      }
      const pre = (opcode & 0x01000000) !== 0;
      const up = (opcode & 0x00800000) !== 0;
      const byte = (opcode & 0x00400000) !== 0;
      const writeback = !pre || (opcode & 0x00200000) !== 0;
      const load = (opcode & 0x00100000) !== 0;
      const rn = (opcode >> 16) & 0xf;
      const rd = (opcode >> 12) & 0xf;
      let offset;
      if (top === 2) offset = opcode & 0xfff;
      else {
        const rm = opcode & 0xf;
        const amount = (opcode >> 7) & 0x1f;
        const type = (opcode >> 5) & 3;
        [offset] = this.shiftValue(regOrPc(rm), type, amount, true);
      }
      const base = regOrPc(rn);
      const address = (pre ? base + (up ? offset : -offset) : base) >>> 0;
      const size = byte ? 1 : 4;
      let cost = this.accessCost(address, size);
      if (load) {
        const value = this.loadValue(address, size, false);
        if (writeback && rn !== rd) this.setReg(rn, (base + (up ? offset : -offset)) >>> 0);
        if (rd === 15) cpu.pc = value & ~3;
        else this.setReg(rd, value);
        cost += 1;
      } else {
        const value = rd === 15 ? (pc + 12) >>> 0 : this.getReg(rd);
        this.storeValue(address, size, value);
        if (writeback) this.setReg(rn, (base + (up ? offset : -offset)) >>> 0);
      }
      return cost;
    }
    if (top === 6 || top === 7) {
      if (top === 7 && (opcode & 0x01000000)) {
        const number = (opcode >> 16) & 0xff;
        return this.hleSwi(number, nextPc);
      }
      this.latchFault(1, pc, opcode);
      return 1;
    }
    // top 0 or 1: data processing / multiply / misc / halfword
    if ((opcode & 0x0ffffff0) === 0x012fff10) {
      const target = regOrPc(opcode & 0xf);
      cpu.cpsr = ((cpu.cpsr & ~0x20) | ((target & 1) ? 0x20 : 0)) >>> 0;
      cpu.pc = (target & ~1) >>> 0;
      cpu.pc = (cpu.pc & (this.thumb() ? ~1 : ~3)) >>> 0;
      return 2;
    }
    if (((opcode >> 23) & 0x1f) === 0x02 && ((opcode >> 20) & 3) === 0
      && ((opcode >> 16) & 0xf) === 0xf && (opcode & 0xfff) === 0) {
      // mrs
      const rd = (opcode >> 12) & 0xf;
      const useSpsr = (opcode & 0x00400000) !== 0;
      const index = this.spsrIndex();
      const value = useSpsr && index >= 0 ? cpu.spsr[index] : cpu.cpsr;
      if (rd === 15) cpu.pc = value & ~3;
      else this.setReg(rd, value);
      return 1;
    }
    if ((((opcode >> 23) & 0x1f) === 0x02 || ((opcode >> 23) & 0x1f) === 0x06)
      && ((opcode >> 20) & 3) === 2 && ((opcode >> 12) & 0xf) === 0xf) {
      // msr register or immediate
      const useSpsr = (opcode & 0x00400000) !== 0;
      const fields = (opcode >> 16) & 0xf;
      let mask = 0;
      if (fields & 1) mask |= 0x000000ff;
      if (fields & 2) mask |= 0x0000ff00;
      if (fields & 4) mask |= 0x00ff0000;
      if (fields & 8) mask |= 0xff000000;
      let value;
      if (top === 1) {
        const imm = opcode & 0xff;
        const rotate = ((opcode >> 8) & 0xf) * 2;
        [value] = this.shiftValue(imm, 3, rotate, false);
        if (rotate === 0) value = imm;
      } else {
        if (opcode & 0xff0) {
          this.latchFault(1, pc, opcode);
          return 1;
        }
        value = regOrPc(opcode & 0xf);
      }
      mask &= ~0x20; // t-bit writes masked (declared)
      if (useSpsr) {
        const index = this.spsrIndex();
        if (index >= 0) {
          let next = ((cpu.spsr[index] & ~mask) | (value & mask)) >>> 0;
          next &= ~0x0fffff00;
          if (![0x10, 0x11, 0x12, 0x13, 0x17, 0x1b, 0x1f].includes(next & 0x1f)) {
            next = (next & ~0x1f) | 0x1f;
          }
          cpu.spsr[index] = next >>> 0;
        }
      } else {
        if (this.mode() === 0x10) mask &= 0xff000000;
        this.writeCpsr(value, mask);
      }
      return 1;
    }
    if ((opcode & 0x0fc000f0) === 0x00000090) {
      // mul / mla
      const accumulate = (opcode & 0x00200000) !== 0;
      const setFlags = (opcode & 0x00100000) !== 0;
      const rd = (opcode >> 16) & 0xf;
      const rn = (opcode >> 12) & 0xf;
      const rs = (opcode >> 8) & 0xf;
      const rm = opcode & 0xf;
      let result = Math.imul(regOrPc(rm), regOrPc(rs)) >>> 0;
      if (accumulate) result = (result + regOrPc(rn)) >>> 0;
      if (rd === 15) cpu.pc = result & ~3;
      else this.setReg(rd, result);
      if (setFlags) {
        this.setFlags(result >>> 31, result === 0 ? 1 : 0, 0,
          this.flag(0x10000000) ? 1 : 0);
      }
      return accumulate ? 5 : 4;
    }
    if ((opcode & 0x0f8000f0) === 0x00800090) {
      // long multiply
      const signed = (opcode & 0x00400000) !== 0;
      const accumulate = (opcode & 0x00200000) !== 0;
      const setFlags = (opcode & 0x00100000) !== 0;
      const rdHi = (opcode >> 16) & 0xf;
      const rdLo = (opcode >> 12) & 0xf;
      const rs = (opcode >> 8) & 0xf;
      const rm = opcode & 0xf;
      let a = BigInt(regOrPc(rm) >>> 0);
      let b = BigInt(regOrPc(rs) >>> 0);
      if (signed) {
        if (a & 0x80000000n) a -= 0x100000000n;
        if (b & 0x80000000n) b -= 0x100000000n;
      }
      let product = a * b;
      if (accumulate) {
        product += (BigInt(regOrPc(rdHi) >>> 0) << 32n) | BigInt(regOrPc(rdLo) >>> 0);
      }
      const lo = Number(product & 0xffffffffn) >>> 0;
      const hi = Number((product >> 32n) & 0xffffffffn) >>> 0;
      this.setReg(rdLo, lo);
      this.setReg(rdHi, hi);
      if (setFlags) {
        this.setFlags(hi >>> 31, hi === 0 && lo === 0 ? 1 : 0, 0,
          this.flag(0x10000000) ? 1 : 0);
      }
      return accumulate ? 6 : 5;
    }
    if ((opcode & 0x0f800ff0) === 0x01000090) {
      // swp / swpb
      const byte = (opcode & 0x00400000) !== 0;
      const rn = (opcode >> 16) & 0xf;
      const rd = (opcode >> 12) & 0xf;
      const rm = opcode & 0xf;
      const address = regOrPc(rn);
      const size = byte ? 1 : 4;
      const loaded = this.loadValue(address, size, false);
      this.storeValue(address, size, regOrPc(rm));
      if (rd === 15) cpu.pc = loaded & ~3;
      else this.setReg(rd, loaded);
      return this.accessCost(address, size) * 2 + 1;
    }
    if (top === 0 && (opcode & 0x90) === 0x90 && ((opcode >> 5) & 3) !== 0) {
      // halfword / signed load-store
      const pre = (opcode & 0x01000000) !== 0;
      const up = (opcode & 0x00800000) !== 0;
      const immediate = (opcode & 0x00400000) !== 0;
      const writeback = !pre || (opcode & 0x00200000) !== 0;
      const load = (opcode & 0x00100000) !== 0;
      const rn = (opcode >> 16) & 0xf;
      const rd = (opcode >> 12) & 0xf;
      const sh = (opcode >> 5) & 3;
      const offset = immediate
        ? (((opcode >> 8) & 0xf) << 4) | (opcode & 0xf)
        : regOrPc(opcode & 0xf);
      const base = regOrPc(rn);
      const address = (pre ? base + (up ? offset : -offset) : base) >>> 0;
      if (!load && sh !== 1) {
        this.latchFault(1, pc, opcode);
        return 1;
      }
      const size = sh === 2 ? 1 : 2;
      const signed = sh !== 1;
      let cost = this.accessCost(address, size);
      if (load) {
        const value = this.loadValue(address, size, signed);
        if (writeback && rn !== rd) this.setReg(rn, (base + (up ? offset : -offset)) >>> 0);
        if (rd === 15) cpu.pc = value & ~3;
        else this.setReg(rd, value);
        cost += 1;
      } else {
        this.storeValue(address, 2, rd === 15 ? (pc + 12) >>> 0 : this.getReg(rd));
        if (writeback) this.setReg(rn, (base + (up ? offset : -offset)) >>> 0);
      }
      return cost;
    }
    if (top === 0 && (opcode & 0x90) === 0x90) {
      this.latchFault(1, pc, opcode);
      return 1;
    }
    // data processing
    const immediate = top === 1;
    const aluOpcode = (opcode >> 21) & 0xf;
    const setFlagsBit = (opcode & 0x00100000) !== 0;
    const rn = (opcode >> 16) & 0xf;
    const rd = (opcode >> 12) & 0xf;
    if (aluOpcode >= 8 && aluOpcode <= 11 && !setFlagsBit) {
      this.latchFault(1, pc, opcode);
      return 1;
    }
    let operand2;
    let shifterCarry;
    let cost = 1;
    let pcPlus = 8;
    if (immediate) {
      const imm = opcode & 0xff;
      const rotate = ((opcode >> 8) & 0xf) * 2;
      if (rotate === 0) {
        operand2 = imm;
        shifterCarry = this.flag(0x20000000) ? 1 : 0;
      } else {
        [operand2, shifterCarry] = this.shiftValue(imm, 3, rotate, false);
      }
    } else if (opcode & 0x10) {
      // register-specified shift: pc reads +12, one internal cycle
      if (opcode & 0x80) {
        this.latchFault(1, pc, opcode);
        return 1;
      }
      pcPlus = 12;
      cost += 1;
      const rs = (opcode >> 8) & 0xf;
      const amount = regOrPc(rs, 12) & 0xff;
      const type = (opcode >> 5) & 3;
      [operand2, shifterCarry] = this.shiftValue(regOrPc(opcode & 0xf, 12), type, amount, false);
    } else {
      const amount = (opcode >> 7) & 0x1f;
      const type = (opcode >> 5) & 3;
      [operand2, shifterCarry] = this.shiftValue(regOrPc(opcode & 0xf), type, amount, true);
    }
    const testOnly = aluOpcode >= 8 && aluOpcode <= 11;
    const result = this.alu(aluOpcode, regOrPc(rn, pcPlus), operand2,
      shifterCarry, setFlagsBit || testOnly);
    if (!testOnly) {
      if (rd === 15) {
        cpu.pc = result & ~3;
        if (setFlagsBit) {
          const index = this.spsrIndex();
          if (index >= 0) {
            cpu.cpsr = cpu.spsr[index];
            cpu.pc = (result & (this.thumb() ? ~1 : ~3)) >>> 0;
          }
        }
      } else {
        this.setReg(rd, result);
      }
    }
    return cost;
  }

  armBlock(opcode, pc) {
    const cpu = this.state.cpu;
    const pre = (opcode & 0x01000000) !== 0;
    const up = (opcode & 0x00800000) !== 0;
    const sBit = (opcode & 0x00400000) !== 0;
    const writeback = (opcode & 0x00200000) !== 0;
    const load = (opcode & 0x00100000) !== 0;
    const rn = (opcode >> 16) & 0xf;
    let list = [];
    for (let reg = 0; reg < 16; reg += 1) {
      if (opcode & (1 << reg)) list.push(reg);
    }
    const empty = list.length === 0;
    if (empty) list = [15];
    const count = empty ? 16 : list.length;
    const base = rn === 15 ? (pc + 8) >>> 0 : this.getReg(rn);
    let start;
    if (up) start = pre ? base + 4 : base;
    else start = pre ? base - 4 * count : base - 4 * count + 4;
    start >>>= 0;
    const finalBase = (base + (up ? 4 * count : -4 * count)) >>> 0;
    let cost = 1;
    if (load) {
      if (writeback) this.setReg(rn, finalBase);
      list.forEach((reg, index) => {
        const address = (start + index * 4) >>> 0;
        const value = this.read32(address);
        cost += this.accessCost(address, 4, index > 0);
        if (reg === 15) {
          cpu.pc = value & ~3;
          if (sBit) {
            const index2 = this.spsrIndex();
            if (index2 >= 0) {
              cpu.cpsr = cpu.spsr[index2];
              cpu.pc = (value & (this.thumb() ? ~1 : ~3)) >>> 0;
            }
          }
        } else if (sBit) this.setUsrReg(reg, value);
        else this.setReg(reg, value);
      });
      cost += 1;
    } else {
      list.forEach((reg, index) => {
        const address = (start + index * 4) >>> 0;
        let value;
        if (reg === 15) value = (pc + 12) >>> 0;
        else if (reg === rn && writeback) {
          value = list[0] === rn ? base : finalBase;
        } else if (sBit) value = this.getUsrReg(reg);
        else value = this.getReg(reg);
        this.write32(address, value);
        cost += this.accessCost(address, 4, index > 0);
      });
      if (writeback) this.setReg(rn, finalBase);
    }
    return cost;
  }

  executeThumb(opcode, pc) {
    const cpu = this.state.cpu;
    const nextPc = (pc + 2) >>> 0;
    cpu.pc = nextPc;
    const pcRead = (pc + 4) >>> 0;
    const top = opcode >> 12;
    const setNZ = (result) => {
      this.setFlags(result >>> 31, result === 0 ? 1 : 0,
        this.flag(0x20000000) ? 1 : 0, this.flag(0x10000000) ? 1 : 0);
    };
    if ((opcode & 0xf800) === 0x1800 || (opcode & 0xf800) === 0x1a00
      || (opcode & 0xf800) === 0x1c00 || (opcode & 0xf800) === 0x1e00) {
      // add/subtract register or 3-bit immediate
      const subtract = (opcode & 0x0200) !== 0;
      const immediate = (opcode & 0x0400) !== 0;
      const operand = immediate ? (opcode >> 6) & 7 : this.getReg((opcode >> 6) & 7);
      const rn = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const result = this.alu(subtract ? 2 : 4, this.getReg(rn), operand,
        this.flag(0x20000000) ? 1 : 0, true);
      this.setReg(rd, result);
      return 1;
    }
    if (top < 2) {
      // move shifted register
      const type = (opcode >> 11) & 3;
      if (type === 3) {
        this.latchFault(1, pc, opcode);
        return 1;
      }
      const amount = (opcode >> 6) & 0x1f;
      const rs = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const [result, carry] = this.shiftValue(this.getReg(rs), type, amount, true);
      this.setReg(rd, result);
      this.setFlags(result >>> 31, result === 0 ? 1 : 0, carry,
        this.flag(0x10000000) ? 1 : 0);
      return 1;
    }
    if (top === 2 || top === 3) {
      // immediate operations (mov/cmp/add/sub imm8)
      const operation = (opcode >> 11) & 3;
      const rd = (opcode >> 8) & 7;
      const imm = opcode & 0xff;
      if (operation === 0) {
        this.setReg(rd, imm);
        setNZ(imm);
      } else if (operation === 1) {
        this.alu(10, this.getReg(rd), imm, this.flag(0x20000000) ? 1 : 0, true);
      } else {
        const result = this.alu(operation === 2 ? 4 : 2, this.getReg(rd), imm,
          this.flag(0x20000000) ? 1 : 0, true);
        this.setReg(rd, result);
      }
      return 1;
    }
    if ((opcode & 0xfc00) === 0x4000) {
      // alu register operations
      const operation = (opcode >> 6) & 0xf;
      const rs = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const a = this.getReg(rd);
      const b = this.getReg(rs);
      const carryIn = this.flag(0x20000000) ? 1 : 0;
      let result;
      let cost = 1;
      switch (operation) {
        case 0: result = this.alu(0, a, b, carryIn, true); break;
        case 1: result = this.alu(1, a, b, carryIn, true); break;
        case 2: case 3: case 4: case 7: {
          const type = operation === 2 ? 0 : operation === 3 ? 1 : operation === 4 ? 2 : 3;
          const [shifted, carry] = this.shiftValue(a, type, b & 0xff, false);
          result = shifted;
          this.setFlags(result >>> 31, result === 0 ? 1 : 0, carry,
            this.flag(0x10000000) ? 1 : 0);
          break;
        }
        case 5: result = this.alu(5, a, b, carryIn, true); break;
        case 6: result = this.alu(6, a, b, carryIn, true); break;
        case 8: result = this.alu(8, a, b, carryIn, true); break;
        case 9: result = this.alu(3, b, 0, carryIn, true); break;
        case 10: result = this.alu(10, a, b, carryIn, true); break;
        case 11: result = this.alu(11, a, b, carryIn, true); break;
        case 12: result = this.alu(12, a, b, carryIn, true); break;
        case 13:
          result = Math.imul(a, b) >>> 0;
          this.setFlags(result >>> 31, result === 0 ? 1 : 0, 0,
            this.flag(0x10000000) ? 1 : 0);
          cost = 4;
          break;
        case 14: result = this.alu(14, a, b, carryIn, true); break;
        default: result = this.alu(15, a, b, carryIn, true); break;
      }
      if (operation !== 8 && operation !== 10 && operation !== 11) {
        this.setReg(rd, result);
      }
      return cost;
    }
    if ((opcode & 0xfc00) === 0x4400) {
      // hi-register operations / bx
      const operation = (opcode >> 8) & 3;
      const rd = (opcode & 7) | ((opcode & 0x80) ? 8 : 0);
      const rs = ((opcode >> 3) & 7) | ((opcode & 0x40) ? 8 : 0);
      const valueOf = (reg) => (reg === 15 ? pcRead : this.getReg(reg));
      if (operation === 3) {
        const target = valueOf(rs);
        cpu.cpsr = ((cpu.cpsr & ~0x20) | ((target & 1) ? 0x20 : 0)) >>> 0;
        cpu.pc = (target & ~1) >>> 0;
        cpu.pc = (cpu.pc & (this.thumb() ? ~1 : ~3)) >>> 0;
        return 2;
      }
      if (operation === 1) {
        this.alu(10, valueOf(rd), valueOf(rs), this.flag(0x20000000) ? 1 : 0, true);
        return 1;
      }
      const result = operation === 0
        ? (valueOf(rd) + valueOf(rs)) >>> 0
        : valueOf(rs);
      if (rd === 15) cpu.pc = result & ~1;
      else this.setReg(rd, result);
      return 1;
    }
    if ((opcode & 0xf800) === 0x4800) {
      // ldr pc-relative
      const rd = (opcode >> 8) & 7;
      const address = ((pcRead & ~2) + (opcode & 0xff) * 4) >>> 0;
      this.setReg(rd, this.loadValue(address, 4, false));
      return this.accessCost(address, 4) + 1;
    }
    if ((opcode & 0xf000) === 0x5000) {
      // load/store register offset
      const operation = (opcode >> 9) & 7;
      const ro = (opcode >> 6) & 7;
      const rn = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const address = (this.getReg(rn) + this.getReg(ro)) >>> 0;
      const table = [
        [false, 4, false], [false, 2, false], [false, 1, false], [true, 1, true],
        [true, 4, false], [true, 2, false], [true, 1, false], [true, 2, true],
      ];
      const [load, size, signed] = table[operation];
      if (load) {
        this.setReg(rd, this.loadValue(address, size, signed));
        return this.accessCost(address, size) + 1;
      }
      this.storeValue(address, size, this.getReg(rd));
      return this.accessCost(address, size);
    }
    if ((opcode & 0xe000) === 0x6000) {
      // load/store immediate offset
      const byte = (opcode & 0x1000) !== 0;
      const load = (opcode & 0x0800) !== 0;
      const offset = ((opcode >> 6) & 0x1f) * (byte ? 1 : 4);
      const rn = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const address = (this.getReg(rn) + offset) >>> 0;
      const size = byte ? 1 : 4;
      if (load) {
        this.setReg(rd, this.loadValue(address, size, false));
        return this.accessCost(address, size) + 1;
      }
      this.storeValue(address, size, this.getReg(rd));
      return this.accessCost(address, size);
    }
    if ((opcode & 0xf000) === 0x8000) {
      const load = (opcode & 0x0800) !== 0;
      const offset = ((opcode >> 6) & 0x1f) * 2;
      const rn = (opcode >> 3) & 7;
      const rd = opcode & 7;
      const address = (this.getReg(rn) + offset) >>> 0;
      if (load) {
        this.setReg(rd, this.loadValue(address, 2, false));
        return this.accessCost(address, 2) + 1;
      }
      this.storeValue(address, 2, this.getReg(rd));
      return this.accessCost(address, 2);
    }
    if ((opcode & 0xf000) === 0x9000) {
      const load = (opcode & 0x0800) !== 0;
      const rd = (opcode >> 8) & 7;
      const address = (this.getReg(13) + (opcode & 0xff) * 4) >>> 0;
      if (load) {
        this.setReg(rd, this.loadValue(address, 4, false));
        return this.accessCost(address, 4) + 1;
      }
      this.storeValue(address, 4, this.getReg(rd));
      return this.accessCost(address, 4);
    }
    if ((opcode & 0xf000) === 0xa000) {
      const rd = (opcode >> 8) & 7;
      const base = (opcode & 0x0800) ? this.getReg(13) : (pcRead & ~2);
      this.setReg(rd, (base + (opcode & 0xff) * 4) >>> 0);
      return 1;
    }
    if ((opcode & 0xff00) === 0xb000) {
      let offset = (opcode & 0x7f) * 4;
      if (opcode & 0x80) offset = -offset;
      this.setReg(13, (this.getReg(13) + offset) >>> 0);
      return 1;
    }
    if ((opcode & 0xf600) === 0xb400) {
      // push / pop
      const load = (opcode & 0x0800) !== 0;
      const extra = (opcode & 0x0100) !== 0;
      const list = [];
      for (let reg = 0; reg < 8; reg += 1) {
        if (opcode & (1 << reg)) list.push(reg);
      }
      if (extra) list.push(load ? 15 : 14);
      let cost = 1;
      if (load) {
        let sp = this.getReg(13);
        list.forEach((reg) => {
          const value = this.read32(sp);
          cost += this.accessCost(sp, 4, true);
          sp = (sp + 4) >>> 0;
          if (reg === 15) cpu.pc = value & ~1;
          else this.setReg(reg, value);
        });
        this.setReg(13, sp);
        cost += 1;
      } else {
        let sp = (this.getReg(13) - list.length * 4) >>> 0;
        this.setReg(13, sp);
        list.forEach((reg) => {
          this.write32(sp, this.getReg(reg));
          cost += this.accessCost(sp, 4, true);
          sp = (sp + 4) >>> 0;
        });
      }
      return cost;
    }
    if ((opcode & 0xf000) === 0xc000) {
      // multiple load/store
      const load = (opcode & 0x0800) !== 0;
      const rn = (opcode >> 8) & 7;
      let list = [];
      for (let reg = 0; reg < 8; reg += 1) {
        if (opcode & (1 << reg)) list.push(reg);
      }
      const empty = list.length === 0;
      if (empty) list = [15];
      const base = this.getReg(rn);
      const finalBase = (base + (empty ? 0x40 : list.length * 4)) >>> 0;
      let cost = 1;
      if (load) {
        this.setReg(rn, finalBase);
        list.forEach((reg, index) => {
          const address = (base + index * 4) >>> 0;
          const value = this.read32(address);
          cost += this.accessCost(address, 4, index > 0);
          if (reg === 15) cpu.pc = value & ~1;
          else this.setReg(reg, value);
        });
        cost += 1;
      } else {
        list.forEach((reg, index) => {
          const address = (base + index * 4) >>> 0;
          const value = reg === 15 ? pcRead : this.getReg(reg);
          this.write32(address, value);
          cost += this.accessCost(address, 4, index > 0);
        });
        this.setReg(rn, finalBase);
      }
      return cost;
    }
    if ((opcode & 0xf000) === 0xd000) {
      const cond = (opcode >> 8) & 0xf;
      if (cond === 0xf) return this.hleSwi(opcode & 0xff, nextPc);
      if (cond === 0xe) {
        this.latchFault(1, pc, opcode);
        return 1;
      }
      if (this.conditionMet(cond)) {
        let offset = (opcode & 0xff) << 1;
        if (offset & 0x100) offset -= 0x200;
        cpu.pc = (pcRead + offset) >>> 0;
        return 2;
      }
      return 1;
    }
    if ((opcode & 0xf800) === 0xe000) {
      let offset = (opcode & 0x7ff) << 1;
      if (offset & 0x800) offset -= 0x1000;
      cpu.pc = (pcRead + offset) >>> 0;
      return 2;
    }
    if ((opcode & 0xf800) === 0xf000) {
      // bl first halfword: lr holds the intermediate value
      let offset = (opcode & 0x7ff) << 12;
      if (offset & 0x400000) offset -= 0x800000;
      this.setReg(14, (pcRead + offset) >>> 0);
      return 1;
    }
    if ((opcode & 0xf800) === 0xf800) {
      // bl second halfword
      const target = (this.getReg(14) + ((opcode & 0x7ff) << 1)) >>> 0;
      this.setReg(14, (nextPc | 1) >>> 0);
      cpu.pc = target & ~1;
      return 2;
    }
    this.latchFault(1, pc, opcode);
    return 1;
  }

  // ---- bios hle (spec section 11.2) -----------------------------------------
  hleSwi(number, returnPc) {
    const cpu = this.state.cpu;
    cpu.pc = returnPc;
    const r = (n) => this.getReg(n);
    const set = (n, value) => this.setReg(n, value >>> 0);
    switch (number) {
      case 0x00: { // SoftReset
        const entry = this.read8(0x03007ffa) === 0 ? 0x08000000 : 0x02000000;
        const quantumIndex = this.state.quantumIndex;
        const inputMask = this.state.inputMask;
        const backup = this.state.mem.backup;
        const dirty = this.state.persistentDirty;
        const mem = this.state.mem;
        this.state = this.freshState(this.cartridge, backup);
        this.state.loaded = true;
        this.state.quantumIndex = quantumIndex;
        this.state.inputMask = inputMask;
        this.state.persistentDirty = dirty;
        this.state.mem.ewram = mem.ewram;
        this.state.mem.iwram = mem.iwram;
        this.state.mem.palette = mem.palette;
        this.state.mem.vram = mem.vram;
        this.state.mem.oam = mem.oam;
        this.state.cpu.pc = entry;
        return 100;
      }
      case 0x01: { // RegisterRamReset
        const flags = r(0) & 0xff;
        const mem = this.state.mem;
        if (flags & 0x01) mem.ewram.fill(0);
        if (flags & 0x02) mem.iwram.fill(0, 0, 0x7e00);
        if (flags & 0x04) mem.palette.fill(0);
        if (flags & 0x08) mem.vram.fill(0);
        if (flags & 0x10) mem.oam.fill(0);
        if (flags & 0x20) {
          this.state.io.siocnt = 0;
          this.state.io.rcnt = 0;
        }
        if (flags & 0x40) {
          this.state.io.soundcntL = 0;
          this.state.io.soundcntH = 0;
          this.state.io.soundcntX = 0;
          this.state.sound.regs.fill(0);
          for (const channel of this.state.sound.channels) channel.active = false;
        }
        if (flags & 0x80) {
          const io = this.state.io;
          io.dispcnt = 0; io.dispstat = 0; io.bgcnt = [0, 0, 0, 0];
          io.bgofs = [0, 0, 0, 0, 0, 0, 0, 0];
          io.winin = 0; io.winout = 0; io.bldcnt = 0;
          io.ie = 0; io.iflags = 0; io.ime = 0;
          for (const channel of this.state.dma.channels) {
            channel.enabled = false;
            channel.cnth &= ~0x8000;
          }
          for (const timer of this.state.timers) timer.control = 0;
        }
        return 200;
      }
      case 0x02: // Halt
        cpu.halted = 1;
        cpu.haltWakeMask = 0xffff;
        return 10;
      case 0x03: // Stop
        cpu.halted = 2;
        cpu.haltWakeMask = 0xffff;
        return 10;
      case 0x04: { // IntrWait
        const discard = r(0) !== 0;
        const mask = r(1) & 0x3fff;
        if (discard) this.state.io.iflags &= ~mask;
        if ((this.state.io.ie & this.state.io.iflags & mask) !== 0) {
          this.intrWaitAck(mask);
        } else {
          cpu.halted = 3;
          cpu.haltWakeMask = mask;
        }
        return 10;
      }
      case 0x05: { // VBlankIntrWait
        const mask = 1;
        this.state.io.iflags &= ~mask;
        if ((this.state.io.ie & this.state.io.iflags & mask) !== 0) {
          this.intrWaitAck(mask);
        } else {
          cpu.halted = 3;
          cpu.haltWakeMask = mask;
        }
        return 10;
      }
      case 0x06: case 0x07: { // Div / DivArm
        const numerator = (number === 0x06 ? r(0) : r(1)) | 0;
        const denominator = (number === 0x06 ? r(1) : r(0)) | 0;
        if (denominator === 0) {
          set(0, 0); set(1, 0); set(3, 0);
        } else {
          const quotient = Math.trunc(numerator / denominator);
          const remainder = numerator - quotient * denominator;
          set(0, quotient);
          set(1, remainder);
          set(3, Math.abs(quotient));
        }
        return 40;
      }
      case 0x08: // Sqrt
        set(0, Math.floor(Math.sqrt(r(0) >>> 0)));
        return 20;
      case 0x09: { // ArcTan: input signed 1.14 ratio, result signed
        // 0x4000 per pi/2 (declared, test-pinned)
        const ratio = ((r(0) << 16) >> 16) / 16384;
        set(0, Math.round((Math.atan(ratio) / (Math.PI / 2)) * 16384));
        return 40;
      }
      case 0x0a: { // ArcTan2: r0 x, r1 y signed 1.14, result
        // 0..0xffff full circle (declared, test-pinned)
        const x = ((r(0) << 16) >> 16) / 16384;
        const y = ((r(1) << 16) >> 16) / 16384;
        let angle = Math.atan2(y, x) / (2 * Math.PI);
        if (angle < 0) angle += 1;
        set(0, Math.round(angle * 65536) & 0xffff);
        return 60;
      }
      case 0x0b: { // CpuSet
        const src = r(0);
        const dst = r(1);
        const control = r(2);
        const count = control & 0x1fffff;
        const fixed = (control & 0x01000000) !== 0;
        const word = (control & 0x04000000) !== 0;
        const size = word ? 4 : 2;
        for (let index = 0; index < count; index += 1) {
          const from = fixed ? src : (src + index * size) >>> 0;
          const to = (dst + index * size) >>> 0;
          if (word) this.write32(to, this.read32(from));
          else this.write16(to, this.read16(from));
        }
        return 10 + count * 2;
      }
      case 0x0c: { // CpuFastSet
        const src = r(0);
        const dst = r(1);
        const control = r(2);
        const blocks = control & 0x1fffff;
        const fixed = (control & 0x01000000) !== 0;
        const count = blocks * 8;
        for (let index = 0; index < count; index += 1) {
          const from = fixed ? src : (src + index * 4) >>> 0;
          this.write32((dst + index * 4) >>> 0, this.read32(from));
        }
        return 10 + count;
      }
      case 0x0d: { // BgAffineSet
        const src = r(0);
        const dst = r(1);
        const count = r(2);
        for (let index = 0; index < count; index += 1) {
          const at = (src + index * 20) >>> 0;
          const ox = this.read32(at) | 0;
          const oy = this.read32((at + 4) >>> 0) | 0;
          const cx = (this.read16((at + 8) >>> 0) << 16) >> 16;
          const cy = (this.read16((at + 10) >>> 0) << 16) >> 16;
          const sx = (this.read16((at + 12) >>> 0) << 16) >> 16;
          const sy = (this.read16((at + 14) >>> 0) << 16) >> 16;
          const theta = ((this.read16((at + 16) >>> 0) >> 8) & 0xff) / 256 * 2 * Math.PI;
          const cos = Math.cos(theta);
          const sin = Math.sin(theta);
          const pa = sx === 0 ? 0 : Math.round((cos * 65536) / sx);
          const pb = sx === 0 ? 0 : Math.round((-sin * 65536) / sx);
          const pc = sy === 0 ? 0 : Math.round((sin * 65536) / sy);
          const pd = sy === 0 ? 0 : Math.round((cos * 65536) / sy);
          const out = (dst + index * 16) >>> 0;
          this.write16(out, pa & 0xffff);
          this.write16((out + 2) >>> 0, pb & 0xffff);
          this.write16((out + 4) >>> 0, pc & 0xffff);
          this.write16((out + 6) >>> 0, pd & 0xffff);
          this.write32((out + 8) >>> 0, (ox - ((cx * pa + cy * pb) >> 8)) >>> 0);
          this.write32((out + 12) >>> 0, (oy - ((cx * pc + cy * pd) >> 8)) >>> 0);
        }
        return 30 + count * 20;
      }
      case 0x0e: { // ObjAffineSet
        const src = r(0);
        const dst = r(1);
        const count = r(2);
        const stride = r(3);
        for (let index = 0; index < count; index += 1) {
          const at = (src + index * 8) >>> 0;
          const sx = (this.read16(at) << 16) >> 16;
          const sy = (this.read16((at + 2) >>> 0) << 16) >> 16;
          const theta = ((this.read16((at + 4) >>> 0) >> 8) & 0xff) / 256 * 2 * Math.PI;
          const cos = Math.cos(theta);
          const sin = Math.sin(theta);
          const pa = sx === 0 ? 0 : Math.round((cos * 65536) / sx);
          const pb = sx === 0 ? 0 : Math.round((-sin * 65536) / sx);
          const pc = sy === 0 ? 0 : Math.round((sin * 65536) / sy);
          const pd = sy === 0 ? 0 : Math.round((cos * 65536) / sy);
          const out = (dst + index * stride * 8) >>> 0;
          this.write16(out, pa & 0xffff);
          this.write16((out + stride * 2) >>> 0, pb & 0xffff);
          this.write16((out + stride * 4) >>> 0, pc & 0xffff);
          this.write16((out + stride * 6) >>> 0, pd & 0xffff);
        }
        return 30 + count * 20;
      }
      case 0x0f: return this.hleBitUnPack();
      case 0x10: case 0x11: return this.hleLz77(number === 0x11);
      case 0x12: return this.hleHuff();
      case 0x13: case 0x14: return this.hleRl(number === 0x14);
      case 0x15: case 0x16: return this.hleDiff8(number === 0x16);
      case 0x17: return this.hleDiff16();
      case 0x18: // SoundBias
        this.state.io.soundbias = (this.state.io.soundbias & ~0x3ff)
          | (r(0) ? 0x200 : 0);
        return 20;
      default:
        // bios sound driver and unknown services: no-op stubs
        // returning 0 (declared, spec section 11.2)
        if (number >= 0x19 && number <= 0x28) set(0, 0);
        return 10;
    }
  }

  intrWaitAck(mask) {
    const io = this.state.io;
    const consumed = io.ie & io.iflags & mask;
    const mirrorAt = 0x03007ff8;
    const mirror = this.read16(mirrorAt);
    this.write16(mirrorAt, mirror | consumed);
    io.iflags &= ~consumed;
  }

  hleWriteBytes(dst, bytes, vramSafe) {
    if (vramSafe) {
      for (let index = 0; index < bytes.length; index += 2) {
        const low = bytes[index];
        const high = index + 1 < bytes.length ? bytes[index + 1] : 0;
        this.write16((dst + index) >>> 0, low | (high << 8));
      }
    } else {
      bytes.forEach((byte, index) => this.write8((dst + index) >>> 0, byte));
    }
  }

  hleBitUnPack() {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const params = this.getReg(2);
    const length = this.read16(src);
    const srcWidth = this.read8((src + 2) >>> 0);
    const dstWidth = this.read8((params) >>> 0);
    const offsetWord = this.read32((params + 4) >>> 0);
    const offset = offsetWord & 0x7fffffff;
    const zeroFlag = (offsetWord & 0x80000000) !== 0;
    const out = [];
    const srcMask = (1 << srcWidth) - 1;
    let accumulator = 0;
    let accumulatorBits = 0;
    const pushValue = (value) => {
      accumulator |= (value & ((1 << dstWidth) - 1)) << accumulatorBits;
      accumulatorBits += dstWidth;
      while (accumulatorBits >= 8) {
        out.push(accumulator & 0xff);
        accumulator >>= 8;
        accumulatorBits -= 8;
      }
    };
    for (let index = 0; index < length; index += 1) {
      const byte = this.read8((src + 4 + index) >>> 0);
      for (let shift = 0; shift < 8; shift += srcWidth) {
        let value = (byte >> shift) & srcMask;
        if (value !== 0 || zeroFlag) value += offset;
        pushValue(value);
      }
    }
    if (accumulatorBits > 0) out.push(accumulator & 0xff);
    this.hleWriteBytes(dst, out, false);
    return 20 + length * 4;
  }

  hleLz77(vramSafe) {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const header = this.read32(src);
    const size = header >>> 8;
    const out = [];
    let at = (src + 4) >>> 0;
    while (out.length < size) {
      const flags = this.read8(at);
      at = (at + 1) >>> 0;
      for (let bit = 7; bit >= 0 && out.length < size; bit -= 1) {
        if (flags & (1 << bit)) {
          const b0 = this.read8(at);
          const b1 = this.read8((at + 1) >>> 0);
          at = (at + 2) >>> 0;
          const length = (b0 >> 4) + 3;
          const offset = (((b0 & 0xf) << 8) | b1) + 1;
          for (let index = 0; index < length && out.length < size; index += 1) {
            out.push(out[out.length - offset] ?? 0);
          }
        } else {
          out.push(this.read8(at));
          at = (at + 1) >>> 0;
        }
      }
    }
    this.hleWriteBytes(dst, out, vramSafe);
    return 20 + size * 2;
  }

  hleRl(vramSafe) {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const header = this.read32(src);
    const size = header >>> 8;
    const out = [];
    let at = (src + 4) >>> 0;
    while (out.length < size) {
      const flag = this.read8(at);
      at = (at + 1) >>> 0;
      if (flag & 0x80) {
        const length = (flag & 0x7f) + 3;
        const byte = this.read8(at);
        at = (at + 1) >>> 0;
        for (let index = 0; index < length && out.length < size; index += 1) out.push(byte);
      } else {
        const length = flag + 1;
        for (let index = 0; index < length && out.length < size; index += 1) {
          out.push(this.read8(at));
          at = (at + 1) >>> 0;
        }
      }
    }
    this.hleWriteBytes(dst, out, vramSafe);
    return 20 + size;
  }

  hleDiff8(vramSafe) {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const header = this.read32(src);
    const size = header >>> 8;
    const out = [];
    let value = 0;
    for (let index = 0; index < size; index += 1) {
      const byte = this.read8((src + 4 + index) >>> 0);
      if (index === 0) value = byte;
      else value = (value + ((byte << 24) >> 24)) & 0xff;
      out.push(value);
    }
    this.hleWriteBytes(dst, out, vramSafe);
    return 20 + size;
  }

  hleDiff16() {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const header = this.read32(src);
    const size = header >>> 8;
    let value = 0;
    const count = Math.floor(size / 2);
    for (let index = 0; index < count; index += 1) {
      const half = this.read16((src + 4 + index * 2) >>> 0);
      if (index === 0) value = half;
      else value = (value + ((half << 16) >> 16)) & 0xffff;
      this.write16((dst + index * 2) >>> 0, value);
    }
    return 20 + size;
  }

  hleHuff() {
    const src = this.getReg(0);
    const dst = this.getReg(1);
    const header = this.read32(src);
    const bitSize = header & 0xf;
    const size = header >>> 8;
    const treeBytes = this.read8((src + 4) >>> 0);
    const treeAt = (src + 5) >>> 0;
    // declared format model: tree table of node bytes; bit 7/6 mark
    // right/left child as leaf; low 6 bits are the offset to the
    // child pair. bitstream is 32-bit words, msb first.
    let streamAt = (treeAt + treeBytes + 1) >>> 0;
    streamAt = (streamAt + 3) & ~3;
    let streamWord = this.read32(streamAt);
    let streamBits = 32;
    const nextBit = () => {
      if (streamBits === 0) {
        streamAt = (streamAt + 4) >>> 0;
        streamWord = this.read32(streamAt);
        streamBits = 32;
      }
      const bit = streamWord >>> 31;
      streamWord = (streamWord << 1) >>> 0;
      streamBits -= 1;
      return bit;
    };
    const out = [];
    let nibble = -1;
    while (out.length < size) {
      let nodeAt = treeAt;
      for (;;) {
        const node = this.read8(nodeAt);
        const bit = nextBit();
        const childOffset = (node & 0x3f) * 2 + 2;
        const childAt = (nodeAt + childOffset + bit) >>> 0;
        const leaf = bit ? (node & 0x80) : (node & 0x40);
        if (leaf) {
          const value = this.read8(childAt);
          if (bitSize === 4) {
            if (nibble < 0) nibble = value & 0xf;
            else {
              out.push(nibble | ((value & 0xf) << 4));
              nibble = -1;
            }
          } else {
            out.push(value);
          }
          break;
        }
        nodeAt = childAt;
      }
    }
    this.hleWriteBytes(dst, out, false);
    return 20 + size * 4;
  }

  // ---- ppu rendering (scanline granular, declared) -------------------------
  paletteColor(offset) {
    const palette = this.state.mem.palette;
    return palette[offset] | (palette[offset + 1] << 8);
  }

  bgTextLine(bg, y, out) {
    const io = this.state.io;
    const cnt = io.bgcnt[bg];
    const charBase = ((cnt >> 2) & 3) * 16384;
    const colorMode = (cnt & 0x80) !== 0;
    const screenBase = ((cnt >> 8) & 0x1f) * 2048;
    const size = (cnt >> 14) & 3;
    const mapW = size === 1 || size === 3 ? 512 : 256;
    const mapH = size === 2 || size === 3 ? 512 : 256;
    const hofs = io.bgofs[bg * 2];
    const vofs = io.bgofs[bg * 2 + 1];
    const mosaic = (cnt & 0x40) !== 0;
    const mosaicH = (io.mosaic & 0xf) + 1;
    const mosaicV = ((io.mosaic >> 4) & 0xf) + 1;
    const effY = mosaic ? y - (y % mosaicV) : y;
    const mapY = (effY + vofs) % mapH;
    const vram = this.state.mem.vram;
    const tileRow = this.renderScratch.tileRowColors;
    let cachedBlock = -1;
    for (let x = 0; x < 240; x += 1) {
      const effX = mosaic ? x - (x % mosaicH) : x;
      const mapX = (effX + hofs) % mapW;
      const block = (mapY >> 3) * (mapW >> 3) + (mapX >> 3);
      if (block !== cachedBlock) {
        cachedBlock = block;
        const blockX = mapX >> 8;
        const blockY = mapY >> 8;
        const blocksWide = mapW >> 8;
        const entryAt = screenBase + (blockY * blocksWide + blockX) * 2048
          + ((mapY & 0xff) >> 3) * 64 + ((mapX & 0xff) >> 3) * 2;
        const entry = vram[entryAt & 0xffff] | (vram[(entryAt + 1) & 0xffff] << 8);
        const tile = entry & 0x3ff;
        let tileY = mapY & 7;
        if (entry & 0x0800) tileY = 7 - tileY;
        const flipX = (entry & 0x0400) !== 0;
        for (let tx = 0; tx < 8; tx += 1) {
          const sourceX = flipX ? 7 - tx : tx;
          let colorIndex;
          if (colorMode) {
            colorIndex = vram[(charBase + tile * 64 + tileY * 8 + sourceX) & 0xffff];
          } else {
            const byte = vram[(charBase + tile * 32 + tileY * 4 + (sourceX >> 1)) & 0xffff];
            colorIndex = (sourceX & 1) ? byte >> 4 : byte & 0xf;
            if (colorIndex !== 0) colorIndex += ((entry >> 12) & 0xf) * 16;
          }
          tileRow[tx] = colorIndex === 0 ? -1 : this.paletteColor(colorIndex * 2);
        }
      }
      out[x] = tileRow[mapX & 7];
    }
  }

  bgAffineLine(bg, y, out) {
    const io = this.state.io;
    const cnt = io.bgcnt[bg];
    const charBase = ((cnt >> 2) & 3) * 16384;
    const screenBase = ((cnt >> 8) & 0x1f) * 2048;
    const sizeTiles = [16, 32, 64, 128][(cnt >> 14) & 3];
    const wrap = (cnt & 0x2000) !== 0;
    const matrixBase = bg === 2 ? 0 : 4;
    const pa = gbaSigned16(io.affineMatrix[matrixBase]);
    const pc = gbaSigned16(io.affineMatrix[matrixBase + 2]);
    const refIndex = bg === 2 ? 0 : 2;
    const internalX = io.affineInternal[refIndex];
    const internalY = io.affineInternal[refIndex + 1];
    const mosaic = (cnt & 0x40) !== 0;
    const mosaicH = (io.mosaic & 0xf) + 1;
    const vram = this.state.mem.vram;
    const sizePixels = sizeTiles * 8;
    for (let x = 0; x < 240; x += 1) {
      const effX = mosaic ? x - (x % mosaicH) : x;
      let srcX = Math.floor((internalX + pa * effX) / 256);
      let srcY = Math.floor((internalY + pc * effX) / 256);
      if (wrap) {
        srcX = ((srcX % sizePixels) + sizePixels) % sizePixels;
        srcY = ((srcY % sizePixels) + sizePixels) % sizePixels;
      } else if (srcX < 0 || srcY < 0 || srcX >= sizePixels || srcY >= sizePixels) {
        out[x] = -1;
        continue;
      }
      const tile = vram[(screenBase + (srcY >> 3) * sizeTiles + (srcX >> 3)) & 0xffff];
      const colorIndex = vram[(charBase + tile * 64 + (srcY & 7) * 8 + (srcX & 7)) & 0xffff];
      out[x] = colorIndex === 0 ? -1 : this.paletteColor(colorIndex * 2);
    }
  }

  bgBitmapLine(mode, y, out) {
    const io = this.state.io;
    const pa = gbaSigned16(io.affineMatrix[0]);
    const pc = gbaSigned16(io.affineMatrix[2]);
    const internalX = io.affineInternal[0];
    const internalY = io.affineInternal[1];
    const frameBase = (io.dispcnt & 0x10) ? 0xa000 : 0;
    const vram = this.state.mem.vram;
    const width = mode === 5 ? 160 : 240;
    const height = mode === 5 ? 128 : 160;
    for (let x = 0; x < 240; x += 1) {
      const srcX = Math.floor((internalX + pa * x) / 256);
      const srcY = Math.floor((internalY + pc * x) / 256);
      if (srcX < 0 || srcY < 0 || srcX >= width || srcY >= height) {
        out[x] = -1;
        continue;
      }
      if (mode === 4) {
        const colorIndex = vram[frameBase + srcY * 240 + srcX];
        out[x] = colorIndex === 0 ? -1 : this.paletteColor(colorIndex * 2);
      } else {
        const at = (mode === 3 ? 0 : frameBase) + (srcY * width + srcX) * 2;
        out[x] = (vram[at] | (vram[at + 1] << 8)) & 0x7fff;
      }
    }
  }

  objLine(y) {
    const io = this.state.io;
    const scratch = this.renderScratch;
    scratch.objColor.fill(-1);
    scratch.objPriority.fill(255);
    scratch.objIndex.fill(255);
    scratch.objSemi.fill(0);
    scratch.objWindow.fill(0);
    if (!(io.dispcnt & 0x1000)) return;
    const mode = io.dispcnt & 7;
    const mapping1d = (io.dispcnt & 0x40) !== 0;
    const oam = this.state.mem.oam;
    const vram = this.state.mem.vram;
    const sizes = {
      0: [[8, 8], [16, 16], [32, 32], [64, 64]],
      1: [[16, 8], [32, 8], [32, 16], [64, 32]],
      2: [[8, 16], [8, 32], [16, 32], [32, 64]],
    };
    for (let index = 0; index < 128; index += 1) {
      const at = index * 8;
      const attr0 = oam[at] | (oam[at + 1] << 8);
      const attr1 = oam[at + 2] | (oam[at + 3] << 8);
      const attr2 = oam[at + 4] | (oam[at + 5] << 8);
      const affine = (attr0 & 0x100) !== 0;
      if (!affine && (attr0 & 0x200)) continue; // disabled
      const objMode = (attr0 >> 10) & 3;
      if (objMode === 3) continue;
      const shape = (attr0 >> 14) & 3;
      if (shape === 3) continue;
      const [width, height] = sizes[shape][(attr1 >> 14) & 3];
      const doubleSize = affine && (attr0 & 0x200);
      const boxW = doubleSize ? width * 2 : width;
      const boxH = doubleSize ? height * 2 : height;
      let objY = attr0 & 0xff;
      if (objY >= 160) objY -= 256;
      if (y < objY || y >= objY + boxH) continue;
      let objX = attr1 & 0x1ff;
      if (objX >= 240) objX -= 512;
      const colorMode = (attr0 & 0x2000) !== 0;
      const priority = (attr2 >> 10) & 3;
      const tileNumber = attr2 & 0x3ff;
      const paletteBank = (attr2 >> 12) & 0xf;
      const mosaic = (attr0 & 0x1000) !== 0;
      const mosaicH = ((io.mosaic >> 8) & 0xf) + 1;
      let pa = 0x100; let pb = 0; let pc = 0; let pd = 0x100;
      if (affine) {
        const group = (attr1 >> 9) & 0x1f;
        const param = (k) => {
          const offset = 0x20 * group + 8 * k + 6;
          return gbaSigned16(oam[offset] | (oam[offset + 1] << 8));
        };
        pa = param(0); pb = param(1); pc = param(2); pd = param(3);
      }
      for (let screenX = Math.max(0, objX); screenX < Math.min(240, objX + boxW); screenX += 1) {
        const effScreenX = mosaic ? screenX - (screenX % mosaicH) : screenX;
        const relX = effScreenX - objX - boxW / 2;
        const relY = y - objY - boxH / 2;
        let srcX;
        let srcY;
        if (affine) {
          srcX = Math.floor((pa * relX + pb * relY) / 256) + width / 2;
          srcY = Math.floor((pc * relX + pd * relY) / 256) + height / 2;
        } else {
          srcX = effScreenX - objX;
          srcY = y - objY;
          if (attr1 & 0x1000) srcX = width - 1 - srcX;
          if (attr1 & 0x2000) srcY = height - 1 - srcY;
        }
        if (srcX < 0 || srcY < 0 || srcX >= width || srcY >= height) continue;
        const units = colorMode ? 2 : 1;
        let tileIndex;
        if (mapping1d) {
          tileIndex = tileNumber + (srcY >> 3) * (width >> 3) * units + (srcX >> 3) * units;
        } else {
          const col = ((tileNumber & 31) + (srcX >> 3) * units) & 31;
          const row = (tileNumber >> 5) + (srcY >> 3);
          tileIndex = row * 32 + col;
        }
        const byteAt = 0x10000 + tileIndex * 32
          + (srcY & 7) * (colorMode ? 8 : 4)
          + (colorMode ? (srcX & 7) : (srcX & 7) >> 1);
        if (byteAt >= 0x18000) continue;
        let colorIndex;
        if (colorMode) colorIndex = vram[byteAt];
        else {
          const byte = vram[byteAt];
          colorIndex = (srcX & 1) ? byte >> 4 : byte & 0xf;
          if (colorIndex !== 0) colorIndex += paletteBank * 16;
        }
        if (colorIndex === 0) continue;
        if (objMode === 2) {
          scratch.objWindow[screenX] = 1;
          continue;
        }
        const existingPriority = scratch.objPriority[screenX];
        if (priority < existingPriority
          || (priority === existingPriority && index < scratch.objIndex[screenX])) {
          scratch.objPriority[screenX] = priority;
          scratch.objIndex[screenX] = index;
          scratch.objColor[screenX] = this.paletteColor(0x200 + colorIndex * 2);
          scratch.objSemi[screenX] = objMode === 1 ? 1 : 0;
        }
      }
      void mode;
    }
  }

  windowMaskAt(x, y) {
    const io = this.state.io;
    const anyWindow = (io.dispcnt & 0x6000) !== 0 || (io.dispcnt & 0x8000) !== 0;
    if (!anyWindow) return 0x3f;
    const inWindow = (which) => {
      const h = io.winH[which];
      const v = io.winV[which];
      const x1 = h >> 8;
      const x2 = h & 0xff;
      const y1 = v >> 8;
      const y2 = v & 0xff;
      if (x1 > x2 || y1 > y2) return false; // declared baseline
      return x >= x1 && x < x2 && y >= y1 && y < y2;
    };
    if ((io.dispcnt & 0x2000) && inWindow(0)) return io.winin & 0x3f;
    if ((io.dispcnt & 0x4000) && inWindow(1)) return (io.winin >> 8) & 0x3f;
    if ((io.dispcnt & 0x8000) && this.renderScratch.objWindow[x]) {
      return (io.winout >> 8) & 0x3f;
    }
    return io.winout & 0x3f;
  }

  renderScanline(y) {
    const io = this.state.io;
    const pixels = this.framePixels;
    const lineAt = y * 240 * 3;
    if ((io.dispcnt & 0x80) || this.state.cpu.halted === 2) {
      pixels.fill(255, lineAt, lineAt + 240 * 3);
      return;
    }
    let mode = io.dispcnt & 7;
    if (mode > 5) mode = 0;
    const scratch = this.renderScratch;
    const bgKinds = mode === 0 ? ['text', 'text', 'text', 'text']
      : mode === 1 ? ['text', 'text', 'affine', null]
        : mode === 2 ? [null, null, 'affine', 'affine']
          : [null, null, 'bitmap', null];
    let layerCount = 0;
    for (let bg = 0; bg < 4; bg += 1) {
      if (bgKinds[bg] === null || !(io.dispcnt & (0x100 << bg))) continue;
      const out = scratch.layerColors[bg];
      if (bgKinds[bg] === 'text') this.bgTextLine(bg, y, out);
      else if (bgKinds[bg] === 'affine') this.bgAffineLine(bg, y, out);
      else this.bgBitmapLine(mode, y, out);
      scratch.layerPriority[layerCount] = io.bgcnt[bg] & 3;
      scratch.layerIndex[layerCount] = bg;
      scratch.layerBit[layerCount] = 1 << bg;
      layerCount += 1;
    }
    this.objLine(y);
    const objEnabled = (io.dispcnt & 0x1000) !== 0;
    const backdrop = this.paletteColor(0) & 0x7fff;
    const blendMode = (io.bldcnt >> 6) & 3;
    const eva = Math.min(16, io.bldalpha & 0x1f);
    const evb = Math.min(16, (io.bldalpha >> 8) & 0x1f);
    const evy = Math.min(16, io.bldy & 0x1f);
    const anyWindow = (io.dispcnt & 0xe000) !== 0;
    for (let x = 0; x < 240; x += 1) {
      const mask = anyWindow ? this.windowMaskAt(x, y) : 0x3f;
      let topColor = backdrop;
      let topIndex = 5;
      let topPriority = 99;
      let topIsObj = false;
      let secondColor = -1;
      let secondIndex = -1;
      let secondPriority = 100;
      let secondIsObj = false;
      for (let layer = 0; layer < layerCount; layer += 1) {
        if (!(mask & scratch.layerBit[layer])) continue;
        const index = scratch.layerIndex[layer];
        const color = scratch.layerColors[index][x];
        if (color < 0) continue;
        const priority = scratch.layerPriority[layer];
        if (priority < topPriority
          || (priority === topPriority && !topIsObj && index < topIndex)) {
          secondColor = topColor; secondIndex = topIndex;
          secondPriority = topPriority; secondIsObj = topIsObj;
          topColor = color & 0x7fff; topIndex = index;
          topPriority = priority; topIsObj = false;
        } else if (priority < secondPriority
          || (priority === secondPriority && !secondIsObj && index < secondIndex)) {
          secondColor = color & 0x7fff; secondIndex = index;
          secondPriority = priority; secondIsObj = false;
        }
      }
      if (objEnabled && (mask & 0x10) && scratch.objColor[x] >= 0) {
        const color = scratch.objColor[x] & 0x7fff;
        const priority = scratch.objPriority[x];
        if (priority < topPriority
          || (priority === topPriority && !topIsObj)) {
          secondColor = topColor; secondIndex = topIndex;
          secondPriority = topPriority; secondIsObj = topIsObj;
          topColor = color; topIndex = 4;
          topPriority = priority; topIsObj = true;
        } else if (priority < secondPriority
          || (priority === secondPriority && !secondIsObj)) {
          secondColor = color; secondIndex = 4;
          secondPriority = priority; secondIsObj = true;
        }
      }
      let color = topColor;
      const sfxAllowed = (mask & 0x20) !== 0;
      const semi = topIsObj && scratch.objSemi[x] === 1;
      const firstTarget = (io.bldcnt & (1 << topIndex)) !== 0;
      if (sfxAllowed && (semi || (blendMode !== 0 && firstTarget))) {
        const effect = semi ? 1 : blendMode;
        if (effect === 1 && secondColor >= 0
          && (semi || (io.bldcnt & (1 << (8 + secondIndex))) !== 0)) {
          color = gbaBlendAlpha(topColor, secondColor, eva, evb);
        } else if (effect === 2) {
          color = gbaBlendBright(topColor, evy);
        } else if (effect === 3) {
          color = gbaBlendDark(topColor, evy);
        }
      }
      const at = lineAt + x * 3;
      const red = color & 31;
      const green = (color >> 5) & 31;
      const blue = (color >> 10) & 31;
      pixels[at] = (red << 3) | (red >> 2);
      pixels[at + 1] = (green << 3) | (green >> 2);
      pixels[at + 2] = (blue << 3) | (blue >> 2);
    }
    // affine internal reference advance for the next line
    const ioRef = this.state.io;
    ioRef.affineInternal[0] += gbaSigned16(ioRef.affineMatrix[1]);
    ioRef.affineInternal[1] += gbaSigned16(ioRef.affineMatrix[3]);
    ioRef.affineInternal[2] += gbaSigned16(ioRef.affineMatrix[5]);
    ioRef.affineInternal[3] += gbaSigned16(ioRef.affineMatrix[7]);
  }

  // ---- device time -----------------------------------------------------------
  nextEventCycles() {
    const ppu = this.state.ppu;
    let next = ppu.cycleInLine < 960 ? 960 - ppu.cycleInLine : 1232 - ppu.cycleInLine;
    for (const timer of this.state.timers) {
      next = Math.min(next, this.timerCyclesToOverflow(timer));
    }
    next = Math.min(next, 32768 - this.state.sound.frameSeqPhase);
    if (this.state.io.serialCycles > 0) next = Math.min(next, this.state.io.serialCycles);
    const sampleRemaining = 16777216 - this.state.sound.sampleAcc;
    next = Math.min(next, Math.ceil(sampleRemaining / 48000));
    return Math.max(1, next);
  }

  advanceDevices(desired, cap) {
    let budget = desired;
    let advanced = 0;
    while (budget > 0 && advanced < cap) {
      const chunk = Math.min(budget, cap - advanced, this.nextEventCycles());
      this.advanceChunk(chunk);
      budget -= chunk;
      advanced += chunk;
      this.processEvents();
      if (this.dmaStallCycles) {
        budget += this.dmaStallCycles;
        this.dmaStallCycles = 0;
      }
      if (this.extraCycles) {
        budget += this.extraCycles;
        this.extraCycles = 0;
      }
    }
    return { advanced, leftover: budget };
  }

  advanceChunk(cycles) {
    const state = this.state;
    state.ppu.cycleInLine += cycles;
    this.timerAdvance(cycles);
    this.psgAdvance(cycles);
    state.sound.frameSeqPhase += cycles;
    if (state.io.serialCycles > 0) state.io.serialCycles -= cycles;
    const sound = state.sound;
    sound.sampleAcc += cycles * 48000;
    while (sound.sampleAcc >= 16777216) {
      sound.sampleAcc -= 16777216;
      if (this.sampleSink !== null) {
        const [left, right] = this.mixSample();
        this.sampleSink.push(left, right);
      }
    }
  }

  processEvents() {
    const state = this.state;
    const io = state.io;
    state.timers.forEach((timer, index) => {
      if (timer.counter > 0xffff) this.timerOverflow(index);
    });
    if (state.sound.frameSeqPhase >= 32768) {
      state.sound.frameSeqPhase -= 32768;
      this.frameSequencerTick();
    }
    if (io.serialCycles <= 0 && (io.siocnt & 0x0080)) {
      io.siocnt &= ~0x0080;
      io.siodata32 = 0xffffffff;
      io.serialCycles = 0;
      if (io.siocnt & 0x4000) this.raiseIrq(7);
    }
    const ppu = state.ppu;
    if (ppu.cycleInLine === 960) {
      if (ppu.line < 160) {
        this.renderScanline(ppu.line);
        this.dmaTriggerTiming(2, ppu.line);
      }
      this.dmaTriggerTiming(3, ppu.line);
      if (io.dispstat & 0x10) this.raiseIrq(1);
    }
    if (ppu.cycleInLine >= 1232) {
      ppu.cycleInLine = 0;
      ppu.line += 1;
      if (ppu.line === 160) {
        if (io.dispstat & 0x08) this.raiseIrq(0);
        this.dmaTriggerTiming(1, ppu.line);
        io.affineInternal = [...io.affineRef];
      }
      if (ppu.line === 162) {
        const capture = state.dma.channels[3];
        if (capture.enabled && ((capture.cnth >> 12) & 3) === 3) {
          capture.enabled = false;
          capture.cnth &= ~0x8000;
        }
      }
      if (ppu.line >= 228) ppu.line = 0;
      if ((io.dispstat & 0x20) && ppu.line === ((io.dispstat >> 8) & 0xff)) {
        this.raiseIrq(2);
      }
    }
    if (this.keypadIrqCondition()) this.raiseIrq(12);
  }

  haltWakeReady() {
    const cpu = this.state.cpu;
    const io = this.state.io;
    if (cpu.halted === 1) return (io.ie & io.iflags) !== 0;
    if (cpu.halted === 3) return (io.ie & io.iflags & cpu.haltWakeMask) !== 0;
    if (cpu.halted === 2) {
      return this.keypadIrqCondition()
        || (io.ie & io.iflags & ((1 << 7) | (1 << 13))) !== 0;
    }
    return false;
  }

  runQuantum() {
    if (this.cartridge === null || !this.state.loaded) {
      throw gbaError('no-media', 'load media before running a quantum');
    }
    const state = this.state;
    state.inputMask = this.pendingInputMask;
    if (this.keypadIrqCondition()) this.raiseIrq(12);
    this.sampleSink = [];
    const quantumIndex = state.quantumIndex;
    const io = state.io;
    let remaining = GBA_FRAME_CYCLES;
    let debt = state.cycleDebt;
    state.cycleDebt = 0;
    while (remaining > 0) {
      if (debt > 0) {
        const result = this.advanceDevices(debt, remaining);
        remaining -= result.advanced;
        debt = result.leftover;
        continue;
      }
      const cpu = state.cpu;
      if (cpu.faultCode !== 0) {
        const result = this.advanceDevices(remaining, remaining);
        remaining -= result.advanced;
        debt = result.leftover;
        continue;
      }
      if (cpu.halted !== 0) {
        if (this.haltWakeReady()) {
          // if the irq will be taken, the handler runs first and
          // the wait returns after it; otherwise the wait itself
          // consumes the flags (declared intrwait model).
          const irqTaken = io.ime && (io.ie & io.iflags) !== 0 && !this.flag(0x80);
          if (!irqTaken && cpu.halted === 3) this.intrWaitAck(cpu.haltWakeMask);
          cpu.halted = 0;
          cpu.haltWakeMask = 0;
          continue;
        }
        const desired = Math.min(remaining, this.nextEventCycles());
        const result = this.advanceDevices(desired, remaining);
        remaining -= result.advanced;
        debt = result.leftover;
        continue;
      }
      const cost = this.executeUnit();
      const result = this.advanceDevices(cost, remaining);
      remaining -= result.advanced;
      debt = result.leftover;
    }
    state.cycleDebt = debt;
    const frame = {
      quantumIndex,
      video: {
        width: 240,
        height: 160,
        format: GBA_VIDEO_FORMAT,
        pixels: Uint8Array.from(this.framePixels),
      },
      audio: {
        sampleRate: GBA_AUDIO_SAMPLE_RATE,
        channels: 2,
        mapping: GBA_AUDIO_MAPPING_ID,
        sampleFormat: 'int16',
        samples: Int16Array.from(this.sampleSink),
      },
      fault: state.cpu.faultCode === 0 ? null : {
        code: state.cpu.faultCode === 1 ? 'undefined-instruction' : `fault-${state.cpu.faultCode}`,
        pc: state.cpu.faultPc,
        opcode: state.cpu.faultOpcode,
      },
      persistentDirty: state.persistentDirty,
    };
    this.sampleSink = null;
    state.quantumIndex += 1;
    return frame;
  }
}

function gbaVramOffset(address) {
  let offset = address & 0x1ffff;
  if (offset >= 0x18000) offset -= 0x8000;
  return offset;
}

function gbaSigned16(value) {
  return (value << 16) >> 16;
}

function gbaBlendAlpha(first, second, eva, evb) {
  const channel = (shift) => Math.min(31,
    Math.floor((((first >> shift) & 31) * eva + ((second >> shift) & 31) * evb) / 16));
  return channel(0) | (channel(5) << 5) | (channel(10) << 10);
}

function gbaBlendBright(color, evy) {
  const channel = (shift) => {
    const value = (color >> shift) & 31;
    return value + Math.floor(((31 - value) * evy) / 16);
  };
  return channel(0) | (channel(5) << 5) | (channel(10) << 10);
}

function gbaBlendDark(color, evy) {
  const channel = (shift) => {
    const value = (color >> shift) & 31;
    return value - Math.floor((value * evy) / 16);
  };
  return channel(0) | (channel(5) << 5) | (channel(10) << 10);
}
