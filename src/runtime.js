// public, frontend-agnostic runtime. no dom, no registry knowledge
// beyond the resolved assembly handed to it. anyone can hand the
// runtime a resolved assembly directly; the library/registry layer is
// a convenient resolver, never a gatekeeper.
//
// the runtime is generic over cores: the assembly names a core from
// the registry (src/cores.js) and everything else — input subset,
// media validation, persistent-storage handshake, snapshot shape,
// session header fields — comes from that core's descriptor and
// declaration data. there are no per-system code paths here.
//
// session truth is the append-only event log: input frames and
// mutator actions, in order, each stamped with the quantum index at
// which it applies. snapshots are checkpoints, not the record.
// replay is rom + session header (including initial persistent
// bytes) + event log, bit-exact.

import { CORE_REGISTRY, coreDescriptor } from './cores.js';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  hexToBytes,
} from './hash.js';
import { decodeInputFrame, encodeInputFrame } from './input.js';

export const RUNTIME_API_VERSION = 1;

// input events are run-length coalesced: an unchanged frame held for
// many quanta is one event {type:'input', quantum, frame, repeat},
// not one event per quantum (oz 2027-01-02: trace({types:['input']})
// froze on thousands of identical frame "00" rows). press/release
// edges are exactly the frame changes, so edges are the events.
// legacy logs without repeat mean repeat 1. replay expands runs, so
// session truth stays bit-exact.
export function inputRepeat(event) {
  return event?.type === 'input' && Number.isInteger(event.repeat) && event.repeat > 0
    ? event.repeat : 1;
}

// clipped copy of an event log over [fromQuantum, toQuantum):
// input runs overlapping the window are split at the edges, other
// events are kept when their quantum falls inside.
export function sliceEventLog(events, fromQuantum = 0, toQuantum = Infinity) {
  const out = [];
  for (const event of events) {
    if (event.type === 'input') {
      const start = event.quantum;
      const end = start + inputRepeat(event);
      const clipStart = Math.max(start, fromQuantum);
      const clipEnd = Math.min(end, toQuantum);
      if (clipEnd > clipStart) {
        out.push({ ...event, quantum: clipStart, repeat: clipEnd - clipStart });
      }
    } else if (event.quantum >= fromQuantum && event.quantum < toQuantum) {
      out.push({ ...event });
    }
  }
  return out;
}

function runtimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// resolved assembly shape:
// { coreId, coreVersion, config, inputManifest }
// config carries core-specific session configuration (chip-8 quirk
// profile and random seed; game boy needs none). legacy assemblies
// may pass profile/seed at the top level. the input manifest declares
// the consumed subset; frames are encoded from it and carry no
// unused fields.
export class Runtime {
  constructor(assembly) {
    if (assembly === null || typeof assembly !== 'object') {
      throw runtimeError('bad-assembly', 'runtime needs a resolved assembly object');
    }
    const descriptor = coreDescriptor(assembly.coreId);
    if (descriptor === null) {
      throw runtimeError('bad-assembly', `unknown core in assembly: ${assembly.coreId}`);
    }
    if (assembly.coreVersion !== descriptor.version) {
      throw runtimeError(
        'bad-assembly',
        `assembly pins core version ${assembly.coreVersion}, runtime carries ${descriptor.version}`,
      );
    }
    const config = assembly.config ?? {
      profile: assembly.profile,
      seed: assembly.seed,
    };
    this.descriptor = descriptor;
    this.assembly = {
      coreId: assembly.coreId,
      coreVersion: assembly.coreVersion,
      config,
      profile: config.profile,
      seed: config.seed,
      inputManifest: assembly.inputManifest ?? descriptor.inputManifest,
    };
    if (this.assembly.inputManifest.hash !== descriptor.inputManifest.hash) {
      throw runtimeError('bad-assembly', 'assembly input manifest does not match the core declared subset');
    }
    this.core = descriptor.create(config);
    this.eventLog = [];
    this.romBytes = null;
    this.romHash = null;
    this.initialPersistentBytes = null;
    this.traceBase = null; // {quantum,snapshot} after trace compaction
  }

  declaration() {
    return this.core.declaration();
  }

  inspectMedia(bytes) {
    return this.core.inspectMedia(bytes);
  }

  loadMedia(bytes, options = {}) {
    const result = this.core.loadMedia(bytes, options);
    this.romBytes = Uint8Array.from(bytes);
    this.romHash = result.romHash;
    this.initialPersistentBytes = options.persistentBytes
      ? Uint8Array.from(options.persistentBytes)
      : null;
    this.eventLog = [];
    this.traceBase = null;
    return result;
  }

  persistentStorageHandshake() {
    return this.core.persistentStorageHandshake();
  }

  clearPersistentDirty() {
    if (typeof this.core.clearPersistentDirty === 'function') {
      this.core.clearPersistentDirty();
    }
  }

  // shell pickup of persistent bytes: returns the handshake and, when
  // bytes were dirty, clears the signal as a recorded event so replay
  // of a shell session stays bit-exact (the dirty bit is machine
  // state, so clearing it is session truth, not a side effect).
  pickupPersistentStorage() {
    const handshake = this.persistentStorageHandshake();
    if (handshake.present && handshake.dirty) {
      const quantum = this.quantumIndex();
      this.clearPersistentDirty();
      this.eventLog.push({ type: 'persistent-pickup', quantum });
    }
    return handshake;
  }

  sessionHeader() {
    const declaration = this.declaration();
    return {
      coreId: this.assembly.coreId,
      coreVersion: this.assembly.coreVersion,
      ...(typeof this.core.sessionHeaderFields === 'function'
        ? this.core.sessionHeaderFields() : {}),
      romHash: this.romHash,
      romSize: this.romBytes === null ? 0 : this.romBytes.length,
      inputManifestHash: this.assembly.inputManifest.hash,
      inputManifest: {
        port: this.assembly.inputManifest.port,
        extension: this.assembly.inputManifest.extension,
        fields: [...this.assembly.inputManifest.fields],
        encoding: this.assembly.inputManifest.encoding,
      },
      stateSchemaVersion: declaration.declarations.stateSchemaVersion,
      behavioralSpecVersion: declaration.behavioralSpecVersion,
      initialPersistentBytes: this.initialPersistentBytes === null
        ? null
        : bytesToBase64(this.initialPersistentBytes),
    };
  }

  // step one quantum. frame is either encoded frame bytes or a values
  // object carrying only declared fields. the encoded frame is what
  // the event log records.
  step(frame) {
    if (this.core.linkCoupled) {
      throw runtimeError(
        'link-coupled',
        'this endpoint is coupled in a link session; step the pair through the session',
      );
    }
    if (typeof this.core.beginQuantum === 'function') {
      const begun = this.beginQuantum(frame);
      const output = this.core.advanceQuantum(Infinity).frame;
      return this.completeQuantum(begun, output);
    }
    if (this.romBytes === null) {
      throw runtimeError('no-media', 'load media before stepping the runtime');
    }
    const manifest = this.assembly.inputManifest;
    const frameBytes = frame instanceof Uint8Array
      ? Uint8Array.from(frame)
      : encodeInputFrame(manifest, frame ?? {});
    const values = decodeInputFrame(manifest, frameBytes);
    const quantum = this.quantumIndex();
    this.core.setInputs(manifest.port, values);
    const output = this.core.runQuantum();
    this.recordInput(quantum, bytesToHex(frameBytes));
    return output;
  }

  recordInput(quantum, frame) {
    const last = this.eventLog[this.eventLog.length - 1];
    if (last?.type === 'input' && last.frame === frame
      && last.quantum + inputRepeat(last) === quantum) {
      last.repeat = inputRepeat(last) + 1;
      return last;
    }
    const event = { type: 'input', quantum, frame, repeat: 1 };
    this.eventLog.push(event);
    return event;
  }

  // cooperative quantum halves for sessions that interleave two
  // machines inside a quantum (the link session): beginQuantum
  // encodes and applies the input frame exactly as step does, the
  // session advances the core in bounded slices, and completeQuantum
  // records the same event-log entry step would have. cores without
  // the cooperative-advance capability refuse by name.
  beginQuantum(frame) {
    if (this.romBytes === null) {
      throw runtimeError('no-media', 'load media before stepping the runtime');
    }
    if (typeof this.core.beginQuantum !== 'function'
      || typeof this.core.advanceQuantum !== 'function') {
      throw runtimeError(
        'no-cooperative-advance',
        'this core does not declare the core.cooperative-advance capability',
      );
    }
    const manifest = this.assembly.inputManifest;
    const frameBytes = frame instanceof Uint8Array
      ? Uint8Array.from(frame)
      : encodeInputFrame(manifest, frame ?? {});
    const values = decodeInputFrame(manifest, frameBytes);
    const quantum = this.quantumIndex();
    this.core.setInputs(manifest.port, values);
    this.core.beginQuantum();
    return { quantum, frame: bytesToHex(frameBytes) };
  }

  completeQuantum(begun, output) {
    this.recordInput(begun.quantum, begun.frame);
    return output;
  }

  // mutator actions apply at the current quantum boundary and are
  // recorded in the event log, so replay and netplay honesty survives
  // poking. supported actions: poke-register, poke-memory, and reset
  // (a recorded reset event at the boundary), for cores that declare
  // the corresponding mutator capability.
  applyMutator(action) {
    const quantum = this.quantumIndex();
    if (action.type === 'poke-register' && typeof this.core.pokeRegister === 'function') {
      this.core.pokeRegister(action.index, action.value);
    } else if (action.type === 'poke-memory' && typeof this.core.pokeMemory === 'function') {
      this.core.pokeMemory(action.address, action.value);
    } else if (action.type === 'poke-state-path') {
      // byte-region state-schema path (wram[n]): bank-exact where a
      // machine address alone is bank-ambiguous. snapshot edit +
      // restore inside this process; recorded like every mutator.
      const match = /^([a-zA-Z]+)\[(\d+)\]$/.exec(action.path ?? '');
      if (!match || !Number.isInteger(action.value) || action.value < 0 || action.value > 255) {
        throw runtimeError('bad-mutator', `poke-state-path needs path field[index] and value 0..255: ${action.path}`);
      }
      const snapshot = this.core.snapshot();
      if (typeof snapshot.state[match[1]] !== 'string') {
        throw runtimeError('bad-mutator', `state path is not a byte region: ${action.path}`);
      }
      const region = base64ToBytes(snapshot.state[match[1]]);
      if (Number(match[2]) >= region.length) {
        throw runtimeError('bad-mutator', `state path index out of range: ${action.path}`);
      }
      region[Number(match[2])] = action.value;
      snapshot.state[match[1]] = bytesToBase64(region);
      this.core.restore(snapshot);
    } else if (action.type === 'reset' && typeof this.core.reset === 'function') {
      this.core.reset();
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

  // optional core diagnostic summary (black-screen discriminator
  // row in the atlas panel); null when the core declares none.
  diagnosticSummary() {
    return typeof this.core.diagnosticSummary === 'function'
      ? this.core.diagnosticSummary() : null;
  }

  // cheap quantum counter: getState() is a full state encode
  // (base64 ram/vram) and must never run per quantum in the shell
  // scheduler path — that was the gb+nes audio underrun root
  // (oz 2027-01-01: notes pause/resume with underrun crackle).
  quantumIndex() {
    if (typeof this.core.quantumIndex === 'function') return this.core.quantumIndex();
    if (typeof this.core.state?.quantumIndex === 'number') return this.core.state.quantumIndex;
    return this.core.getState().quantumIndex;
  }

  exportSession() {
    return {
      header: this.sessionHeader(),
      events: this.eventLog.map((event) => JSON.parse(JSON.stringify(event))),
      traceBase: this.traceBase ? JSON.parse(JSON.stringify(this.traceBase)) : null,
      quantumCount: this.quantumIndex(),
      finalStateHash: this.stateHash(),
    };
  }

  // restore a previously exported session's event log after loading
  // the same rom and restoring its snapshot (shell save/resume path).
  importEventLog(events, traceBase = null) {
    if (!Array.isArray(events)) {
      throw runtimeError('bad-session', 'event log must be an array');
    }
    this.eventLog = [];
    for (const raw of events) {
      const event = JSON.parse(JSON.stringify(raw));
      if (event.type === 'input') {
        const repeat = inputRepeat(event);
        for (let i = 0; i < repeat; i += 1) this.recordInput(event.quantum + i, event.frame);
      } else {
        this.eventLog.push(event);
      }
    }
    this.traceBase = traceBase ? JSON.parse(JSON.stringify(traceBase)) : null;
  }

  // replay a recorded session from rom + header + event log alone.
  // returns the runtime at the end of the replay plus the state hash
  // after every input quantum, for comparison against the recording.
  static replay({ rom, header, events, traceBase = null }) {
    const descriptor = coreDescriptor(header.coreId);
    if (descriptor === null) {
      throw runtimeError('replay-rejected', `unknown core in session header: ${header.coreId}`);
    }
    // the media hash is core-defined (a core may strip a copier
    // header before hashing); ask the core, never assume raw bytes.
    if (descriptor.create(descriptor.configFromSessionHeader(header))
      .inspectMedia(rom).romHash !== header.romHash) {
      throw runtimeError('replay-rejected', 'rom hash does not match the session header');
    }
    if (header.inputManifestHash !== descriptor.inputManifest.hash) {
      throw runtimeError('replay-rejected', 'input manifest hash does not match the declared subset');
    }
    const runtime = new Runtime({
      coreId: header.coreId,
      coreVersion: header.coreVersion,
      config: descriptor.configFromSessionHeader(header),
      inputManifest: descriptor.inputManifest,
    });
    runtime.loadMedia(rom, {
      persistentBytes: header.initialPersistentBytes
        ? base64ToBytes(header.initialPersistentBytes)
        : undefined,
    });
    if (traceBase) runtime.restore(traceBase.snapshot);
    const hashes = [];
    for (const event of events) {
      const currentQuantum = runtime.quantumIndex();
      if (event.quantum !== currentQuantum) {
        throw runtimeError(
          'replay-rejected',
          `event quantum ${event.quantum} does not match replay quantum ${currentQuantum}`,
        );
      }
      if (event.type === 'input') {
        const repeat = inputRepeat(event);
        for (let i = 0; i < repeat; i += 1) {
          if (runtime.quantumIndex() !== event.quantum + i) {
            throw runtimeError(
              'replay-rejected',
              `input run quantum ${event.quantum + i} does not match replay quantum ${runtime.quantumIndex()}`,
            );
          }
          runtime.step(hexToBytes(event.frame));
          hashes.push(runtime.stateHash());
        }
      } else if (event.type === 'mutator') {
        runtime.applyMutator(event.action);
      } else if (event.type === 'persistent-pickup') {
        runtime.pickupPersistentStorage();
        // a pickup belongs to the boundary of the quantum it follows,
        // so that quantum's recorded hash includes the cleared dirty bit.
        if (hashes.length > 0) hashes[hashes.length - 1] = runtime.stateHash();
      } else {
        throw runtimeError('replay-rejected', `unknown event type: ${event.type}`);
      }
    }
    return { runtime, hashes, finalStateHash: runtime.stateHash() };
  }
}

export function runtimeAssemblyForCore(coreId, config = {}) {
  const descriptor = coreDescriptor(coreId);
  if (descriptor === null) {
    throw runtimeError('bad-assembly', `unknown core: ${coreId}`);
  }
  return {
    coreId: descriptor.id,
    coreVersion: descriptor.version,
    config: { ...descriptor.defaultConfig, ...config },
    inputManifest: descriptor.inputManifest,
  };
}

// slice zero default: the chip-8 assembly. kept so existing callers
// and saved sessions resolve exactly as before.
export function defaultRuntimeAssembly(seed) {
  const assembly = runtimeAssemblyForCore(CORE_REGISTRY[0].id, { seed });
  return {
    ...assembly,
    profile: assembly.config.profile,
    seed,
  };
}
