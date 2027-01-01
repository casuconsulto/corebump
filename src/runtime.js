// public, frontend-agnostic runtime. no dom, no registry knowledge
// beyond the resolved assembly handed to it. anyone can hand the
// runtime a resolved assembly directly; the library/registry layer is
// a convenient resolver, never a gatekeeper.
//
// session truth is the append-only event log: input frames and
// mutator actions, in order, each stamped with the quantum index at
// which it applies. snapshots are checkpoints, not the record.
// replay is rom + session header + event log, bit-exact.

import { CHIP8_CORE_ID, CHIP8_CORE_VERSION, Chip8Core } from './chip8-core.js';
import { bytesToHex, hexToBytes, sha256Hex } from './hash.js';
import {
  CHIP8_INPUT_MANIFEST,
  decodeInputFrame,
  encodeInputFrame,
} from './input.js';
import { BEHAVIORAL_SPEC_VERSION, STATE_SCHEMA_VERSION } from './state-schema.js';

export const RUNTIME_API_VERSION = 1;

function runtimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// resolved assembly shape:
// { coreId, coreVersion, profile, seed, inputManifest }
// the input manifest declares the consumed subset; frames are encoded
// from it and carry no unused fields.
export class Runtime {
  constructor(assembly) {
    if (assembly === null || typeof assembly !== 'object') {
      throw runtimeError('bad-assembly', 'runtime needs a resolved assembly object');
    }
    if (assembly.coreId !== CHIP8_CORE_ID) {
      throw runtimeError('bad-assembly', `unknown core in assembly: ${assembly.coreId}`);
    }
    if (assembly.coreVersion !== CHIP8_CORE_VERSION) {
      throw runtimeError(
        'bad-assembly',
        `assembly pins core version ${assembly.coreVersion}, runtime carries ${CHIP8_CORE_VERSION}`,
      );
    }
    this.assembly = {
      coreId: assembly.coreId,
      coreVersion: assembly.coreVersion,
      profile: assembly.profile ?? 'vip',
      seed: assembly.seed,
      inputManifest: assembly.inputManifest ?? CHIP8_INPUT_MANIFEST,
    };
    if (this.assembly.inputManifest.hash !== CHIP8_INPUT_MANIFEST.hash) {
      throw runtimeError('bad-assembly', 'assembly input manifest does not match the core declared subset');
    }
    this.core = new Chip8Core({ profile: this.assembly.profile, seed: this.assembly.seed });
    this.eventLog = [];
    this.romBytes = null;
    this.romHash = null;
  }

  declaration() {
    return this.core.declaration();
  }

  loadMedia(bytes) {
    const result = this.core.loadMedia(bytes);
    this.romBytes = Uint8Array.from(bytes);
    this.romHash = result.romHash;
    this.eventLog = [];
    return result;
  }

  sessionHeader() {
    return {
      coreId: this.assembly.coreId,
      coreVersion: this.assembly.coreVersion,
      profile: this.assembly.profile,
      seed: this.core.seed,
      romHash: this.romHash,
      romSize: this.romBytes === null ? 0 : this.romBytes.length,
      inputManifestHash: this.assembly.inputManifest.hash,
      inputManifest: {
        port: this.assembly.inputManifest.port,
        extension: this.assembly.inputManifest.extension,
        fields: [...this.assembly.inputManifest.fields],
        encoding: this.assembly.inputManifest.encoding,
      },
      stateSchemaVersion: STATE_SCHEMA_VERSION,
      behavioralSpecVersion: BEHAVIORAL_SPEC_VERSION,
      instructionBudget: this.core.instructionBudget,
    };
  }

  // step one quantum. frame is either encoded frame bytes or a values
  // object carrying only declared fields. the encoded frame is what
  // the event log records.
  step(frame) {
    if (this.romBytes === null) {
      throw runtimeError('no-media', 'load media before stepping the runtime');
    }
    const manifest = this.assembly.inputManifest;
    const frameBytes = frame instanceof Uint8Array
      ? Uint8Array.from(frame)
      : encodeInputFrame(manifest, frame ?? {});
    const values = decodeInputFrame(manifest, frameBytes);
    const quantum = this.core.getState().quantumIndex;
    this.core.setInputs(manifest.port, values);
    const output = this.core.runQuantum();
    this.eventLog.push({ type: 'input', quantum, frame: bytesToHex(frameBytes) });
    return output;
  }

  // mutator actions apply at the current quantum boundary and are
  // recorded in the event log, so replay and netplay honesty survives
  // poking. supported actions: poke-register, poke-memory.
  applyMutator(action) {
    const quantum = this.core.getState().quantumIndex;
    if (action.type === 'poke-register') {
      this.core.pokeRegister(action.index, action.value);
    } else if (action.type === 'poke-memory') {
      this.core.pokeMemory(action.address, action.value);
    } else {
      throw runtimeError('bad-mutator', `unknown mutator action: ${action.type}`);
    }
    this.eventLog.push({ type: 'mutator', quantum, action: { ...action } });
  }

  snapshot() {
    return this.core.snapshot();
  }

  restore(snapshot) {
    this.core.restore(snapshot);
  }

  stateHash() {
    return this.core.stateHash();
  }

  getState() {
    return this.core.getState();
  }

  exportSession() {
    return {
      header: this.sessionHeader(),
      events: this.eventLog.map((event) => JSON.parse(JSON.stringify(event))),
      quantumCount: this.core.getState().quantumIndex,
      finalStateHash: this.stateHash(),
    };
  }

  // restore a previously exported session's event log after loading
  // the same rom and restoring its snapshot (shell save/resume path).
  importEventLog(events) {
    if (!Array.isArray(events)) {
      throw runtimeError('bad-session', 'event log must be an array');
    }
    this.eventLog = events.map((event) => JSON.parse(JSON.stringify(event)));
  }

  // replay a recorded session from rom + header + event log alone.
  // returns the runtime at the end of the replay plus the state hash
  // after every input quantum, for comparison against the recording.
  static replay({ rom, header, events }) {
    if (sha256Hex(rom) !== header.romHash) {
      throw runtimeError('replay-rejected', 'rom hash does not match the session header');
    }
    const runtime = new Runtime({
      coreId: header.coreId,
      coreVersion: header.coreVersion,
      profile: header.profile,
      seed: header.seed,
      inputManifest: CHIP8_INPUT_MANIFEST,
    });
    if (header.inputManifestHash !== CHIP8_INPUT_MANIFEST.hash) {
      throw runtimeError('replay-rejected', 'input manifest hash does not match the declared subset');
    }
    runtime.loadMedia(rom);
    const hashes = [];
    for (const event of events) {
      const currentQuantum = runtime.core.getState().quantumIndex;
      if (event.quantum !== currentQuantum) {
        throw runtimeError(
          'replay-rejected',
          `event quantum ${event.quantum} does not match replay quantum ${currentQuantum}`,
        );
      }
      if (event.type === 'input') {
        runtime.step(hexToBytes(event.frame));
        hashes.push(runtime.stateHash());
      } else if (event.type === 'mutator') {
        runtime.applyMutator(event.action);
      } else {
        throw runtimeError('replay-rejected', `unknown event type: ${event.type}`);
      }
    }
    return { runtime, hashes, finalStateHash: runtime.stateHash() };
  }
}

export function defaultRuntimeAssembly(seed) {
  return {
    coreId: CHIP8_CORE_ID,
    coreVersion: CHIP8_CORE_VERSION,
    profile: 'vip',
    seed,
    inputManifest: CHIP8_INPUT_MANIFEST,
  };
}
