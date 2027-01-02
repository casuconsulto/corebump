// netplay session bundle (slice 2): peers exchange input frames
// only. rollback is the default: predict remote input, snapshot per
// quantum, re-simulate on correction. delay mode is selectable:
// never step a quantum until both inputs are actual. handshake pins
// rom hash, core id/version, input-manifest hash, state-schema
// version, and the agreed mutator set; mismatch refuses with a named
// reason. state hash every n confirmed quanta; mismatch is a desync
// fault, ends the session, and emits a replay/bug artifact.
// spectating is a subscription to the confirmed input stream.
// transport is an interface ({send, onMessage}); the loopback pair
// below is local/direct with simulated latency/loss and needs no
// server. a relay is just another transport; single-player never
// constructs any of this.
//
// merge rule: both peers drive the same single declared input port,
// frames merge by union (bitwise or), pinned in the handshake.
// initial quanta before the input delay are empty frames on both
// sides, agreed by construction.

import { bytesToHex, hexToBytes, sha256Hex } from './hash.js';
import { encodeInputFrame } from './input.js';
import { sliceEventLog } from './runtime.js';

export const NETPLAY_PROTOCOL_VERSION = 1;
const INPUT_WINDOW = 8;

function netplayError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function mergeFrames(a, b) {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] | b[i];
  return out;
}

function framesEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// local/direct transport pair with simulated latency and loss.
// pump() advances delivery one tick. loss drops whole messages;
// input redundancy (windowed frames) is what recovers, same as a
// real udp relay would rely on.
export function createTransportPair({ latency = 0, loss = 0, rng = Math.random } = {}) {
  const queues = [[], []];
  const handlers = [null, null];
  let tick = 0;
  const stats = { sent: 0, dropped: 0, delivered: 0 };
  function endpoint(index) {
    return {
      send(message) {
        stats.sent += 1;
        if (loss > 0 && rng() < loss) {
          stats.dropped += 1;
          return;
        }
        queues[1 - index].push({ at: tick + latency, message });
      },
      onMessage(handler) {
        handlers[index] = handler;
      },
    };
  }
  return {
    a: endpoint(0),
    b: endpoint(1),
    stats,
    pump() {
      tick += 1;
      for (let i = 0; i < 2; i += 1) {
        const due = queues[i].filter((entry) => entry.at <= tick);
        queues[i] = queues[i].filter((entry) => entry.at > tick);
        for (const entry of due) {
          stats.delivered += 1;
          if (handlers[i]) handlers[i](entry.message);
        }
      }
    },
  };
}

export class NetplaySession {
  constructor({
    runtime,
    transport,
    mode = 'rollback',
    inputDelay = 2,
    hashEvery = 10,
    mutators = [],
  }) {
    if (!['rollback', 'delay'].includes(mode)) {
      throw netplayError('bad-mode', `unknown netplay mode: ${mode}`);
    }
    this.runtime = runtime;
    this.transport = transport;
    this.mode = mode;
    this.inputDelay = inputDelay;
    this.hashEvery = hashEvery;
    this.mutators = [...mutators].sort();
    this.state = 'handshake'; // handshake | established | refused | desync | ended
    this.refusalReason = null;
    this.desyncArtifact = null;
    this.peerHello = null;
    this.localInputs = new Map();
    this.remoteInputs = new Map();
    this.mutatorsByQuantum = new Map();
    this.snapshots = new Map(); // quantum -> {snapshot, eventLogLength}
    this.mergedStepped = new Map(); // quantum -> merged frame bytes stepped
    this.hashAfter = new Map(); // quantum -> state hash after stepping it
    this.localHashesSent = new Set();
    this.remoteHashes = new Map();
    this.nextLocalQuantum = inputDelay;
    this.stats = { rollbacks: 0, resimulatedQuanta: 0, predictedQuanta: 0 };
    this.spectators = [];
    const empty = new Uint8Array(runtime.assembly.inputManifest.frameByteLength);
    for (let q = 0; q < inputDelay; q += 1) {
      this.localInputs.set(q, empty);
      this.remoteInputs.set(q, empty);
    }
    transport.onMessage((message) => this.receive(message));
  }

  pins() {
    const header = this.runtime.sessionHeader();
    return {
      protocol: NETPLAY_PROTOCOL_VERSION,
      romHash: header.romHash,
      coreId: header.coreId,
      coreVersion: header.coreVersion,
      inputManifestHash: header.inputManifestHash,
      stateSchemaVersion: header.stateSchemaVersion,
      mutators: this.mutators,
      mode: this.mode,
      inputDelay: this.inputDelay,
      hashEvery: this.hashEvery,
      merge: 'union',
      initialPersistentHash: header.initialPersistentBytes
        ? sha256Hex(header.initialPersistentBytes)
        : null,
    };
  }

  start() {
    this.transport.send({ type: 'hello', pins: this.pins() });
  }

  refuse(reason) {
    this.state = 'refused';
    this.refusalReason = reason;
    this.transport.send({ type: 'refuse', reason });
  }

  receive(message) {
    if (this.state === 'refused' || this.state === 'desync' || this.state === 'ended') return;
    if (message.type === 'hello') {
      const mine = this.pins();
      const theirs = message.pins;
      for (const field of [
        'protocol', 'romHash', 'coreId', 'coreVersion', 'inputManifestHash',
        'stateSchemaVersion', 'mode', 'inputDelay', 'hashEvery', 'merge',
        'initialPersistentHash',
      ]) {
        if (mine[field] !== theirs[field]) {
          this.refuse(`handshake mismatch: ${field}`);
          return;
        }
      }
      if (JSON.stringify(mine.mutators) !== JSON.stringify([...theirs.mutators].sort())) {
        this.refuse('handshake mismatch: mutators');
        return;
      }
      this.peerHello = theirs;
      this.state = 'established';
      this.transport.send({ type: 'hello-ack', pins: mine });
    } else if (message.type === 'hello-ack') {
      this.peerHello = message.pins;
      if (this.state === 'handshake') this.state = 'established';
    } else if (message.type === 'refuse') {
      this.state = 'refused';
      this.refusalReason = message.reason;
    } else if (message.type === 'input') {
      let earliestCorrection = null;
      for (const entry of message.frames) {
        const frame = hexToBytes(entry.frame);
        if (!this.remoteInputs.has(entry.quantum)) {
          this.remoteInputs.set(entry.quantum, frame);
          const stepped = this.mergedStepped.get(entry.quantum);
          if (stepped) {
            const local = this.localInputs.get(entry.quantum);
            if (local && !framesEqual(stepped, mergeFrames(local, frame))) {
              if (earliestCorrection === null || entry.quantum < earliestCorrection) {
                earliestCorrection = entry.quantum;
              }
            }
          }
        }
      }
      if (message.hash) this.receiveHash(message.hash.quantum, message.hash.hash);
      if (earliestCorrection !== null && this.mode === 'rollback') {
        this.rollbackTo(earliestCorrection);
      }
      this.afterProgress();
    } else if (message.type === 'hash') {
      this.receiveHash(message.quantum, message.hash);
    } else if (message.type === 'mutator') {
      if (!this.mutators.includes(message.action.type)) {
        this.endWithDesync(`unagreed mutator from peer: ${message.action.type}`, message.quantum);
        return;
      }
      this.recordMutator(message.quantum, message.action);
      if (message.quantum < this.currentQuantum() && this.mode === 'rollback') {
        this.rollbackTo(message.quantum);
      }
      this.afterProgress();
    }
  }

  currentQuantum() {
    return this.runtime.quantumIndex();
  }

  confirmedQuantum() {
    let q = -1;
    while (this.localInputs.has(q + 1) && this.remoteInputs.has(q + 1)) q += 1;
    return q;
  }

  predictedRemote(quantum) {
    let best = null;
    for (const [q, frame] of this.remoteInputs) {
      if (q <= quantum && (best === null || q > best.q)) best = { q, frame };
    }
    return best ? best.frame : new Uint8Array(this.runtime.assembly.inputManifest.frameByteLength);
  }

  stepQuantum(quantum) {
    this.snapshots.set(quantum, {
      snapshot: this.runtime.snapshot(),
      eventLogLength: this.runtime.eventLog.length,
      // coalesced input run at the tail may grow in place; rollback
      // must restore its repeat count, not only the log length.
      eventLogTail: this.runtime.eventLog.length
        ? JSON.parse(JSON.stringify(this.runtime.eventLog[this.runtime.eventLog.length - 1]))
        : null,
    });
    for (const action of this.mutatorsByQuantum.get(quantum) ?? []) {
      this.runtime.applyMutator(action);
    }
    const local = this.localInputs.get(quantum);
    const remoteActual = this.remoteInputs.get(quantum);
    const remote = remoteActual ?? this.predictedRemote(quantum);
    if (!remoteActual) this.stats.predictedQuanta += 1;
    const merged = mergeFrames(local, remote);
    this.mergedStepped.set(quantum, merged);
    const output = this.runtime.step(merged);
    this.hashAfter.set(quantum, this.runtime.stateHash());
    return output;
  }

  rollbackTo(quantum) {
    const target = this.currentQuantum();
    const entry = this.snapshots.get(quantum);
    if (!entry) {
      this.endWithDesync(`rollback beyond retained snapshots at quantum ${quantum}`, quantum);
      return;
    }
    this.stats.rollbacks += 1;
    this.stats.resimulatedQuanta += target - quantum;
    this.runtime.restore(entry.snapshot);
    this.runtime.eventLog.length = entry.eventLogLength;
    if (entry.eventLogLength > 0 && entry.eventLogTail) {
      this.runtime.eventLog[entry.eventLogLength - 1] = JSON.parse(JSON.stringify(entry.eventLogTail));
    }
    for (let q = quantum; q < target; q += 1) this.stepQuantum(q);
  }

  // advance one local tick: record + send local input for
  // current+inputDelay, then step as far as the mode allows.
  // returns outputs of quanta stepped this tick.
  advance(localValues) {
    if (this.state === 'handshake') {
      this.start(); // retransmit hello until established (loss recovery)
      return [];
    }
    if (this.state !== 'established') return [];
    const manifest = this.runtime.assembly.inputManifest;
    const frame = localValues instanceof Uint8Array
      ? Uint8Array.from(localValues)
      : encodeInputFrame(manifest, localValues ?? {});
    const quantum = this.nextLocalQuantum;
    this.nextLocalQuantum += 1;
    this.localInputs.set(quantum, frame);
    const frames = [];
    for (let q = Math.max(0, quantum - INPUT_WINDOW + 1); q <= quantum; q += 1) {
      if (this.localInputs.has(q)) {
        frames.push({ quantum: q, frame: bytesToHex(this.localInputs.get(q)) });
      }
    }
    const message = { type: 'input', frames };
    const latestHash = this.latestUnsentOrLastHash();
    if (latestHash) message.hash = latestHash;
    this.transport.send(message);
    const outputs = [];
    if (this.mode === 'rollback') {
      while (this.currentQuantum() < this.nextLocalQuantum - this.inputDelay + 1
        && this.localInputs.has(this.currentQuantum())) {
        outputs.push(this.stepQuantum(this.currentQuantum()));
      }
    } else {
      while (this.localInputs.has(this.currentQuantum())
        && this.remoteInputs.has(this.currentQuantum())) {
        outputs.push(this.stepQuantum(this.currentQuantum()));
      }
    }
    this.afterProgress();
    return outputs;
  }

  latestUnsentOrLastHash() {
    const confirmed = this.confirmedQuantum();
    let latest = null;
    for (let q = this.hashEvery - 1; q <= confirmed; q += this.hashEvery) {
      if (this.hashAfter.has(q)) latest = { quantum: q, hash: this.hashAfter.get(q) };
    }
    return latest;
  }

  afterProgress() {
    if (this.state !== 'established') return;
    const confirmed = this.confirmedQuantum();
    for (let q = this.hashEvery - 1; q <= confirmed; q += this.hashEvery) {
      if (this.hashAfter.has(q) && !this.localHashesSent.has(q)) {
        this.localHashesSent.add(q);
        this.transport.send({ type: 'hash', quantum: q, hash: this.hashAfter.get(q) });
      }
      if (this.remoteHashes.has(q) && this.hashAfter.has(q)
        && this.remoteHashes.get(q) !== this.hashAfter.get(q)) {
        this.endWithDesync(`state hash mismatch at quantum ${q}`, q);
        return;
      }
    }
    this.pushToSpectators(confirmed);
  }

  receiveHash(quantum, hash) {
    this.remoteHashes.set(quantum, hash);
    if (this.hashAfter.has(quantum) && quantum <= this.confirmedQuantum()
      && this.hashAfter.get(quantum) !== hash) {
      this.endWithDesync(`state hash mismatch at quantum ${quantum}`, quantum);
    }
  }

  recordMutator(quantum, action) {
    const list = this.mutatorsByQuantum.get(quantum) ?? [];
    list.push({ ...action });
    this.mutatorsByQuantum.set(quantum, list);
  }

  // mutators only from the agreed set, applied at a quantum boundary
  // on both peers and recorded in the event log like local pokes.
  applyMutator(action) {
    if (this.state !== 'established') {
      throw netplayError('not-established', 'mutators need an established session');
    }
    if (!this.mutators.includes(action.type)) {
      throw netplayError('unagreed-mutator', `mutator not in agreed set: ${action.type}`);
    }
    const quantum = Math.max(this.currentQuantum(), this.nextLocalQuantum - this.inputDelay);
    this.recordMutator(quantum, action);
    this.transport.send({ type: 'mutator', quantum, action });
    if (quantum < this.currentQuantum() && this.mode === 'rollback') {
      this.rollbackTo(quantum);
    }
    this.afterProgress();
  }

  endWithDesync(reason, quantum) {
    if (this.state === 'desync') return;
    this.state = 'desync';
    const confirmed = Math.min(this.confirmedQuantum(), quantum);
    const events = sliceEventLog(this.runtime.eventLog, 0, confirmed + 1);
    this.desyncArtifact = {
      kind: 'corebump-desync-artifact',
      reason,
      quantum,
      header: this.runtime.sessionHeader(),
      events,
      localHash: this.hashAfter.get(quantum) ?? null,
      remoteHash: this.remoteHashes.get(quantum) ?? null,
    };
  }

  addSpectator(transport) {
    const spectator = { transport, sentThrough: -1 };
    this.spectators.push(spectator);
    transport.send({
      type: 'spectate-header',
      pins: this.pins(),
      header: this.runtime.sessionHeader(),
    });
    this.pushToSpectators(this.confirmedQuantum());
    return spectator;
  }

  pushToSpectators(confirmedInput) {
    // never stream quanta the host has not stepped yet
    const confirmed = Math.min(confirmedInput, this.currentQuantum() - 1);
    for (const spectator of this.spectators) {
      if (confirmed <= spectator.sentThrough) continue;
      const frames = [];
      for (let q = spectator.sentThrough + 1; q <= confirmed; q += 1) {
        const merged = mergeFrames(this.localInputs.get(q), this.remoteInputs.get(q));
        frames.push({ quantum: q, frame: bytesToHex(merged) });
      }
      spectator.sentThrough = confirmed;
      spectator.transport.send({ type: 'spectate-stream', frames });
    }
  }

  end() {
    if (this.state === 'established') this.state = 'ended';
  }
}

// spectator: subscribes to the confirmed input stream, runs the same
// machine locally behind a delay buffer. never sends input.
export class SpectatorSession {
  constructor({ runtime, transport, delayQuanta = 5 }) {
    this.runtime = runtime;
    this.delayQuanta = delayQuanta;
    this.header = null;
    this.buffer = new Map();
    this.nextQuantum = 0;
    transport.onMessage((message) => {
      if (message.type === 'spectate-header') {
        this.header = message.header;
      } else if (message.type === 'spectate-stream') {
        for (const entry of message.frames) {
          this.buffer.set(entry.quantum, hexToBytes(entry.frame));
        }
      }
    });
  }

  // step while the buffer holds more than the delay, or drain fully
  // when the stream is known complete (flush).
  advance({ flush = false } = {}) {
    let stepped = 0;
    while (this.buffer.has(this.nextQuantum)
      && (flush || this.buffer.size > this.delayQuanta)) {
      this.runtime.step(this.buffer.get(this.nextQuantum));
      this.buffer.delete(this.nextQuantum);
      this.nextQuantum += 1;
      stepped += 1;
    }
    return stepped;
  }

  stateHash() {
    return this.runtime.stateHash();
  }
}
