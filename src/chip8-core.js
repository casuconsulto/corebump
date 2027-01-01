// chip-8 core, slice zero. built from the reader-side behavioral spec
// (version 1) and the corebump platform spec only, under the formal
// two-team clean-room process. implements exactly the mandatory core
// subset, plus two declared optional capabilities (inspection state,
// mutator poke) that first-party tooling uses through the same public
// api as everyone else.
//
// declared implementer choices:
// - quirk profiles shipped: vip only (the behavioral spec's
//   recommended original-hardware profile). it is the default and the
//   only supported profile in slice zero.
// - audio: square wave, 440hz, 44100hz sample rate, amplitude 0.15,
//   one channel. samples for a quantum are a deterministic function of
//   the tone-active flag and the quantum index; no oscillator phase
//   lives in machine state.
// - random seed: supplied per session by the shell/runtime assembly,
//   recorded in session and snapshot headers; default 0x9e3779b9,
//   supplied 0 remaps to the default.
// - snapshots: quantum-boundary only.
// - error surface: thrown Error objects with a stable `code` string
//   (load-rejected, restore-rejected, undeclared-input, and friends).
//   rejected loads and restores never mutate the machine.

import { chip8AccuracyDeclaration } from './accuracy.js';
import { sha256Hex } from './hash.js';
import { CHIP8_INPUT_MANIFEST, KEYPAD_FIELDS, keypadValuesToMask } from './input.js';
import {
  BEHAVIORAL_SPEC_VERSION,
  RNG_ALGORITHM_ID,
  STATE_SCHEMA_VERSION,
  computeStateHash,
  decodeMachineState,
  encodeMachineState,
} from './state-schema.js';

export const CHIP8_CORE_ID = 'corebump.chip8';
export const CHIP8_CORE_VERSION = '0.1.0';
export const CHIP8_LOAD_ADDRESS = 0x200;
export const CHIP8_FONT_BASE = 0x050;
export const CHIP8_MAX_PROGRAM_SIZE = 3584;
export const CHIP8_INSTRUCTION_BUDGET = 12;
export const CHIP8_QUANTUM_HZ = 60;
export const CHIP8_DEFAULT_SEED = 0x9e3779b9;
export const CHIP8_AUDIO = {
  waveform: 'square',
  frequencyHz: 440,
  sampleRate: 44100,
  channels: 1,
  amplitude: 0.15,
  samplesPerQuantum: 735,
};

export const CHIP8_QUIRKS_VIP = {
  shift_source: 'vy',
  load_store_index: 'increment',
  jump_offset: 'v0',
  sprite_edges: 'wrap',
  logic_flag: 'reset',
  display_wait: 'quantum',
  index_add_flag: 'unchanged',
  key_wait: 'press_and_release',
};

const FONT_SPRITES = [
  0xf0, 0x90, 0x90, 0x90, 0xf0,
  0x20, 0x60, 0x20, 0x20, 0x70,
  0xf0, 0x10, 0xf0, 0x80, 0xf0,
  0xf0, 0x10, 0xf0, 0x10, 0xf0,
  0x90, 0x90, 0xf0, 0x10, 0x10,
  0xf0, 0x80, 0xf0, 0x10, 0xf0,
  0xf0, 0x80, 0xf0, 0x90, 0xf0,
  0xf0, 0x10, 0x20, 0x40, 0x40,
  0xf0, 0x90, 0xf0, 0x90, 0xf0,
  0xf0, 0x90, 0xf0, 0x10, 0xf0,
  0xf0, 0x90, 0xf0, 0x90, 0x90,
  0xe0, 0x90, 0xe0, 0x90, 0xe0,
  0xf0, 0x80, 0x80, 0x80, 0xf0,
  0xe0, 0x90, 0x90, 0x90, 0xe0,
  0xf0, 0x80, 0xf0, 0x80, 0xf0,
  0xf0, 0x80, 0xf0, 0x80, 0x80,
];

export function chip8Declaration() {
  return {
    identity: { id: CHIP8_CORE_ID, name: 'corebump chip-8 core', version: CHIP8_CORE_VERSION },
    kind: 'core',
    system: 'CHIP-8',
    behavioralSpecVersion: BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'chip8-rom',
        extensions: ['.ch8'],
        loadAddress: CHIP8_LOAD_ADDRESS,
        maxSize: CHIP8_MAX_PROGRAM_SIZE,
        minSize: 1,
      },
    ],
    inputPorts: [
      {
        id: 'keypad',
        extension: CHIP8_INPUT_MANIFEST.extension,
        fields: [...KEYPAD_FIELDS],
        manifestHash: CHIP8_INPUT_MANIFEST.hash,
        sampling: 'one 16-key mask per quantum, held constant for the quantum',
      },
    ],
    capabilities: {
      provided: [
        { id: 'core.declare', apiVersion: 1, mandatory: true },
        { id: 'core.load-media', apiVersion: 1, mandatory: true },
        { id: 'core.set-inputs', apiVersion: 1, mandatory: true },
        { id: 'core.run-quantum', apiVersion: 1, mandatory: true },
        { id: 'core.emit-video-audio', apiVersion: 1, mandatory: true },
        { id: 'core.persistent-storage-handshake', apiVersion: 1, mandatory: true, present: false },
        { id: 'core.snapshot-restore', apiVersion: 1, mandatory: true },
        { id: 'core.determinism', apiVersion: 1, mandatory: true },
        { id: 'inspection.state', apiVersion: 1, mandatory: false },
        { id: 'mutator.poke', apiVersion: 1, mandatory: false },
      ],
      required: [],
    },
    accuracy: chip8AccuracyDeclaration(),
    quantum: {
      definition: 'one nominal 60-per-second frame period',
      hz: CHIP8_QUANTUM_HZ,
      instructionBudget: CHIP8_INSTRUCTION_BUDGET,
      timers: 'delay and sound timers tick once at quantum end',
      inputSampling: 'one input frame per quantum',
    },
    video: { width: 64, height: 32, format: 'monochrome-1bit-per-pixel', shades: 2, paletteRgb: [[16, 20, 24], [232, 240, 232]] },
    audio: { ...CHIP8_AUDIO, tone: 'active for a quantum exactly when the sound timer is above zero after execution and the machine is not faulted' },
    persistentStorage: {
      present: false,
      reason: 'classic CHIP-8 hardware has no persistent storage; the platform handshake declares absence for this core',
    },
    quirks: {
      profile: 'vip',
      supportedProfiles: ['vip'],
      defaultProfile: 'vip',
      values: { ...CHIP8_QUIRKS_VIP },
    },
    declarations: {
      fontBase: CHIP8_FONT_BASE,
      loadAddress: CHIP8_LOAD_ADDRESS,
      eti660LoadAddress: 'unsupported',
      machineCall0nnn: 'no-operation; machine-code calls unsupported',
      drawHeightZero: 'draws nothing, sets vf to 0, still triggers display wait',
      keyValueMasking: 'ex9e/exa1 key value and fx29 digit are the low nibble of vx',
      simultaneousKeys: 'fx0a resolves to the lowest down key value',
      memoryAddressWrap: 'all memory access addresses wrap modulo 4096',
      powerOnState: 'registers and memory zero, never randomized',
      writableInterpreterRegion: 'declared simplification: all 4096 bytes are writable ram, font included',
      randomGenerator: RNG_ALGORITHM_ID,
      randomDefaultSeed: CHIP8_DEFAULT_SEED,
      randomSeedSupply: 'per-session assembly value recorded in session and snapshot headers',
      faultModel: 'stack_overflow, stack_underflow, invalid_opcode; frozen machine, no partial effects, pc stays on the faulting instruction',
      snapshotPhase: 'quantum-boundary only; mid-quantum snapshots are rejected',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: STATE_SCHEMA_VERSION,
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores do not mutate the machine',
    },
    determinism: {
      guaranteed: true,
      statement: 'same program image, same session configuration (profile, budget, seed), and same input masks produce identical state at every quantum boundary, across runs and across snapshot/restore. no wall clock, no host randomness, no rendering state is an input.',
    },
  };
}

function coreError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function lowestDownKey(mask) {
  for (let key = 0; key < 16; key += 1) {
    if ((mask >> key) & 1) return key;
  }
  return -1;
}

export class Chip8Core {
  constructor(config = {}) {
    const profile = config.profile ?? 'vip';
    if (profile !== 'vip') {
      throw coreError('unsupported-profile', `unsupported quirk profile: ${profile} (slice zero ships vip only)`);
    }
    this.profile = profile;
    this.quirks = { ...CHIP8_QUIRKS_VIP };
    const seed = (config.seed ?? CHIP8_DEFAULT_SEED) >>> 0;
    this.seed = seed === 0 ? CHIP8_DEFAULT_SEED : seed;
    this.instructionBudget = CHIP8_INSTRUCTION_BUDGET;
    this.romHash = null;
    this.romSize = 0;
    this.pendingInputMask = 0;
    this.state = this.freshState();
  }

  freshState() {
    const memory = new Uint8Array(4096);
    memory.set(FONT_SPRITES, CHIP8_FONT_BASE);
    return {
      loaded: false,
      memory,
      registers: new Uint8Array(16),
      indexRegister: 0,
      programCounter: CHIP8_LOAD_ADDRESS,
      stack: new Uint16Array(16),
      stackDepth: 0,
      delayTimer: 0,
      soundTimer: 0,
      display: new Uint8Array(2048),
      rngState: this.seed,
      quantumIndex: 0,
      keyWait: { phase: 'not-waiting', destination: 0, capturedKey: 0 },
      lastInputMask: 0,
      fault: null,
    };
  }

  declaration() {
    return chip8Declaration();
  }

  sessionHeaderFields() {
    return {
      profile: this.profile,
      seed: this.seed,
      instructionBudget: this.instructionBudget,
    };
  }

  inspectMedia(bytes) {
    if (!(bytes instanceof Uint8Array)
      || bytes.length < 1 || bytes.length > CHIP8_MAX_PROGRAM_SIZE) {
      throw coreError(
        'load-rejected',
        `program image must be 1 to ${CHIP8_MAX_PROGRAM_SIZE} bytes, got ${bytes?.length ?? 'non-bytes'}`,
      );
    }
    return {
      romHash: sha256Hex(bytes),
      romSize: bytes.length,
      persistentBytesLength: 0,
    };
  }

  loadMedia(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw coreError('load-rejected', 'program image must be a Uint8Array');
    }
    if (bytes.length < 1 || bytes.length > CHIP8_MAX_PROGRAM_SIZE) {
      throw coreError(
        'load-rejected',
        `program image must be 1 to ${CHIP8_MAX_PROGRAM_SIZE} bytes, got ${bytes.length}`,
      );
    }
    const romHash = sha256Hex(bytes);
    const state = this.freshState();
    state.memory.set(bytes, CHIP8_LOAD_ADDRESS);
    state.loaded = true;
    this.state = state;
    this.romHash = romHash;
    this.romSize = bytes.length;
    this.pendingInputMask = 0;
    return { romHash, romSize: bytes.length, loadAddress: CHIP8_LOAD_ADDRESS };
  }

  setInputs(portId, values) {
    if (portId !== 'keypad') {
      throw coreError('undeclared-input', `undeclared input port: ${portId}`);
    }
    try {
      this.pendingInputMask = keypadValuesToMask(values);
    } catch (error) {
      throw coreError('undeclared-input', error.message);
    }
  }

  persistentStorageHandshake() {
    return { present: false, bytes: null, dirty: false };
  }

  getState() {
    return encodeMachineState(this.state, this.instructionBudget);
  }

  stateHash() {
    return computeStateHash({
      quirks: this.quirks,
      instructionBudget: this.instructionBudget,
      encodedState: this.getState(),
    });
  }

  snapshot() {
    return {
      header: {
        coreId: CHIP8_CORE_ID,
        coreVersion: CHIP8_CORE_VERSION,
        romHash: this.romHash,
        romSize: this.romSize,
        quantumIndex: this.state.quantumIndex,
        inputManifestHash: CHIP8_INPUT_MANIFEST.hash,
        stateSchemaVersion: STATE_SCHEMA_VERSION,
        behavioralSpecVersion: BEHAVIORAL_SPEC_VERSION,
        completeness: 'complete',
        privateExtension: null,
        timestamp: new Date().toISOString(),
        profile: this.profile,
        quirks: { ...this.quirks },
        instructionBudget: this.instructionBudget,
        fontBase: CHIP8_FONT_BASE,
        loadAddress: CHIP8_LOAD_ADDRESS,
        rngAlgorithm: RNG_ALGORITHM_ID,
        seed: this.seed,
      },
      state: this.getState(),
    };
  }

  restore(snapshot) {
    try {
      this.validateSnapshot(snapshot);
      const decoded = decodeMachineState(snapshot.state, this.instructionBudget);
      if (decoded.quantumIndex !== snapshot.header.quantumIndex) {
        throw new Error('snapshot header quantumIndex does not match state quantumIndex');
      }
      this.state = decoded;
      this.pendingInputMask = 0;
    } catch (error) {
      throw coreError('restore-rejected', error.message);
    }
  }

  validateSnapshot(snapshot) {
    if (snapshot === null || typeof snapshot !== 'object' || snapshot.header === undefined) {
      throw new Error('snapshot must carry a header and state');
    }
    const header = snapshot.header;
    const checks = [
      ['stateSchemaVersion', header.stateSchemaVersion, STATE_SCHEMA_VERSION],
      ['behavioralSpecVersion', header.behavioralSpecVersion, BEHAVIORAL_SPEC_VERSION],
      ['profile', header.profile, this.profile],
      ['instructionBudget', header.instructionBudget, this.instructionBudget],
      ['fontBase', header.fontBase, CHIP8_FONT_BASE],
      ['loadAddress', header.loadAddress, CHIP8_LOAD_ADDRESS],
      ['rngAlgorithm', header.rngAlgorithm, RNG_ALGORITHM_ID],
      ['seed', header.seed, this.seed],
      ['inputManifestHash', header.inputManifestHash, CHIP8_INPUT_MANIFEST.hash],
      ['completeness', header.completeness, 'complete'],
      ['privateExtension', header.privateExtension, null],
      ['romHash', header.romHash, this.romHash],
      ['romSize', header.romSize, this.romSize],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) {
        throw new Error(`snapshot header mismatch: ${field}`);
      }
    }
    for (const [quirk, value] of Object.entries(this.quirks)) {
      if (header.quirks?.[quirk] !== value) {
        throw new Error(`snapshot header mismatch: quirks.${quirk}`);
      }
    }
    if (!this.state.loaded) {
      throw new Error('no program loaded; load media before restoring a snapshot');
    }
  }

  // declared optional mutator capability. pokes happen at quantum
  // boundaries; the runtime records them as mutator events so replay
  // stays honest.
  pokeRegister(index, value) {
    if (!Number.isInteger(index) || index < 0 || index > 15
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw coreError('poke-rejected', 'pokeRegister needs index 0..15 and value 0..255');
    }
    this.state.registers[index] = value;
  }

  pokeMemory(address, value) {
    if (!Number.isInteger(address) || address < 0 || address > 4095
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw coreError('poke-rejected', 'pokeMemory needs address 0..4095 and value 0..255');
    }
    this.state.memory[address] = value;
  }

  advanceRandom() {
    let state = this.state.rngState >>> 0;
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    this.state.rngState = state;
    return state >>> 24;
  }

  runQuantum() {
    const state = this.state;
    const mask = this.pendingInputMask & 0xffff;
    state.lastInputMask = mask;
    const quantumIndex = state.quantumIndex;

    if (state.fault === null) {
      const consumedByWait = this.applyKeyWaitAtQuantumStart(mask);
      if (!consumedByWait) {
        let budget = this.instructionBudget;
        while (budget > 0) {
          budget -= 1;
          const outcome = this.executeInstruction(mask);
          if (outcome !== 'continue') break;
        }
      }
    }

    const toneActive = state.fault === null && state.soundTimer > 0;
    const frame = {
      quantumIndex,
      video: { width: 64, height: 32, format: 'monochrome-1bit-per-pixel', pixels: Uint8Array.from(state.display) },
      audio: {
        sampleRate: CHIP8_AUDIO.sampleRate,
        channels: CHIP8_AUDIO.channels,
        toneActive,
        samples: this.renderAudioSamples(quantumIndex, toneActive),
      },
      fault: state.fault === null ? null : { ...state.fault },
    };

    if (state.fault === null) {
      if (state.delayTimer > 0) state.delayTimer -= 1;
      if (state.soundTimer > 0) state.soundTimer -= 1;
    }
    state.quantumIndex += 1;
    return frame;
  }

  renderAudioSamples(quantumIndex, toneActive) {
    const samples = new Float32Array(CHIP8_AUDIO.samplesPerQuantum);
    if (!toneActive) return samples;
    const startSample = quantumIndex * CHIP8_AUDIO.samplesPerQuantum;
    for (let index = 0; index < samples.length; index += 1) {
      const phase = ((startSample + index) * CHIP8_AUDIO.frequencyHz) / CHIP8_AUDIO.sampleRate;
      samples[index] = (phase % 1) < 0.5 ? CHIP8_AUDIO.amplitude : -CHIP8_AUDIO.amplitude;
    }
    return samples;
  }

  // returns true when the whole quantum is consumed by waiting.
  applyKeyWaitAtQuantumStart(mask) {
    const wait = this.state.keyWait;
    if (wait.phase === 'not-waiting') return false;
    if (wait.phase === 'waiting-for-press') {
      const key = lowestDownKey(mask);
      if (key >= 0) {
        wait.phase = 'waiting-for-release';
        wait.capturedKey = key;
      }
      return true;
    }
    // waiting-for-release
    if ((mask >> wait.capturedKey) & 1) return true;
    this.state.registers[wait.destination] = wait.capturedKey;
    this.state.keyWait = { phase: 'not-waiting', destination: 0, capturedKey: 0 };
    this.state.programCounter = (this.state.programCounter + 2) & 0xfff;
    return false;
  }

  faultMachine(code, pc, opcode) {
    this.state.fault = { code, pc, opcode };
    return 'fault';
  }

  // executes one instruction. returns 'continue', 'stall' (display
  // wait or key-wait entry discards the rest of the budget), or
  // 'fault'. operand values are read before any write; the flag vf is
  // written last where an instruction defines one.
  executeInstruction(mask) {
    const state = this.state;
    const pc = state.programCounter;
    const opcode = (state.memory[pc] << 8) | state.memory[(pc + 1) & 0xfff];
    const nnn = opcode & 0x0fff;
    const nn = opcode & 0x00ff;
    const n = opcode & 0x000f;
    const x = (opcode >> 8) & 0x000f;
    const y = (opcode >> 4) & 0x000f;
    const vx = state.registers[x];
    const vy = state.registers[y];
    const next = (pc + 2) & 0xfff;
    const skip = (pc + 4) & 0xfff;

    switch (opcode >> 12) {
      case 0x0: {
        if (opcode === 0x00e0) {
          state.display.fill(0);
          state.programCounter = next;
        } else if (opcode === 0x00ee) {
          if (state.stackDepth === 0) return this.faultMachine('stack_underflow', pc, opcode);
          state.stackDepth -= 1;
          state.programCounter = state.stack[state.stackDepth];
          state.stack[state.stackDepth] = 0;
        } else {
          state.programCounter = next;
        }
        return 'continue';
      }
      case 0x1:
        state.programCounter = nnn;
        return 'continue';
      case 0x2: {
        if (state.stackDepth === 16) return this.faultMachine('stack_overflow', pc, opcode);
        state.stack[state.stackDepth] = next;
        state.stackDepth += 1;
        state.programCounter = nnn;
        return 'continue';
      }
      case 0x3:
        state.programCounter = vx === nn ? skip : next;
        return 'continue';
      case 0x4:
        state.programCounter = vx !== nn ? skip : next;
        return 'continue';
      case 0x5:
        if (n !== 0) return this.faultMachine('invalid_opcode', pc, opcode);
        state.programCounter = vx === vy ? skip : next;
        return 'continue';
      case 0x6:
        state.registers[x] = nn;
        state.programCounter = next;
        return 'continue';
      case 0x7:
        state.registers[x] = (vx + nn) & 0xff;
        state.programCounter = next;
        return 'continue';
      case 0x8: {
        switch (n) {
          case 0x0:
            state.registers[x] = vy;
            break;
          case 0x1:
            state.registers[x] = vx | vy;
            state.registers[0xf] = 0;
            break;
          case 0x2:
            state.registers[x] = vx & vy;
            state.registers[0xf] = 0;
            break;
          case 0x3:
            state.registers[x] = vx ^ vy;
            state.registers[0xf] = 0;
            break;
          case 0x4: {
            const sum = vx + vy;
            state.registers[x] = sum & 0xff;
            state.registers[0xf] = sum > 255 ? 1 : 0;
            break;
          }
          case 0x5:
            state.registers[x] = (vx - vy) & 0xff;
            state.registers[0xf] = vx >= vy ? 1 : 0;
            break;
          case 0x6:
            state.registers[x] = vy >> 1;
            state.registers[0xf] = vy & 1;
            break;
          case 0x7:
            state.registers[x] = (vy - vx) & 0xff;
            state.registers[0xf] = vy >= vx ? 1 : 0;
            break;
          case 0xe:
            state.registers[x] = (vy << 1) & 0xff;
            state.registers[0xf] = (vy >> 7) & 1;
            break;
          default:
            return this.faultMachine('invalid_opcode', pc, opcode);
        }
        state.programCounter = next;
        return 'continue';
      }
      case 0x9:
        if (n !== 0) return this.faultMachine('invalid_opcode', pc, opcode);
        state.programCounter = vx !== vy ? skip : next;
        return 'continue';
      case 0xa:
        state.indexRegister = nnn;
        state.programCounter = next;
        return 'continue';
      case 0xb:
        state.programCounter = (nnn + state.registers[0]) & 0xfff;
        return 'continue';
      case 0xc:
        state.registers[x] = this.advanceRandom() & nn;
        state.programCounter = next;
        return 'continue';
      case 0xd: {
        const startX = vx % 64;
        const startY = vy % 32;
        let collision = 0;
        for (let row = 0; row < n; row += 1) {
          const spriteByte = state.memory[(state.indexRegister + row) & 0xfff];
          for (let column = 0; column < 8; column += 1) {
            if ((spriteByte >> (7 - column)) & 1) {
              const pixelX = (startX + column) % 64;
              const pixelY = (startY + row) % 32;
              const index = pixelY * 64 + pixelX;
              if (state.display[index] === 1) collision = 1;
              state.display[index] ^= 1;
            }
          }
        }
        state.registers[0xf] = collision;
        state.programCounter = next;
        return 'stall';
      }
      case 0xe: {
        const keyDown = (mask >> (vx & 0x0f)) & 1;
        if (nn === 0x9e) state.programCounter = keyDown ? skip : next;
        else if (nn === 0xa1) state.programCounter = keyDown ? next : skip;
        else return this.faultMachine('invalid_opcode', pc, opcode);
        return 'continue';
      }
      case 0xf: {
        switch (nn) {
          case 0x07:
            state.registers[x] = state.delayTimer;
            state.programCounter = next;
            return 'continue';
          case 0x0a: {
            const key = lowestDownKey(mask);
            if (key >= 0) {
              state.keyWait = { phase: 'waiting-for-release', destination: x, capturedKey: key };
            } else {
              state.keyWait = { phase: 'waiting-for-press', destination: x, capturedKey: 0 };
            }
            return 'stall';
          }
          case 0x15:
            state.delayTimer = vx;
            state.programCounter = next;
            return 'continue';
          case 0x18:
            state.soundTimer = vx;
            state.programCounter = next;
            return 'continue';
          case 0x1e:
            state.indexRegister = (state.indexRegister + vx) & 0xffff;
            state.programCounter = next;
            return 'continue';
          case 0x29:
            state.indexRegister = CHIP8_FONT_BASE + 5 * (vx & 0x0f);
            state.programCounter = next;
            return 'continue';
          case 0x33: {
            state.memory[state.indexRegister & 0xfff] = Math.floor(vx / 100);
            state.memory[(state.indexRegister + 1) & 0xfff] = Math.floor(vx / 10) % 10;
            state.memory[(state.indexRegister + 2) & 0xfff] = vx % 10;
            state.programCounter = next;
            return 'continue';
          }
          case 0x55: {
            for (let index = 0; index <= x; index += 1) {
              state.memory[(state.indexRegister + index) & 0xfff] = state.registers[index];
            }
            state.indexRegister = (state.indexRegister + x + 1) & 0xffff;
            state.programCounter = next;
            return 'continue';
          }
          case 0x65: {
            for (let index = 0; index <= x; index += 1) {
              state.registers[index] = state.memory[(state.indexRegister + index) & 0xfff];
            }
            state.indexRegister = (state.indexRegister + x + 1) & 0xffff;
            state.programCounter = next;
            return 'continue';
          }
          default:
            return this.faultMachine('invalid_opcode', pc, opcode);
        }
      }
      default:
        return this.faultMachine('invalid_opcode', pc, opcode);
    }
  }
}
