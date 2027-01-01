// link cable session (slice 2): couples two game boy endpoints that
// declare the link-cable capability, per docs/gameboy-link-spec.md.
//
// shape, mirroring the netplay session: paired simulation. each peer
// simulates both endpoints; only the two input-frame sequences cross
// the transport, link pulse events are derived identically on each
// peer from the paired simulation and are never transmitted. the
// handshake pins, per endpoint, rom hash, core id/version,
// input-manifest hash, state-schema version, and link capability
// id/version; any mismatch refuses with the field named. transport
// mode is delay-mode only (never step past unconfirmed inputs);
// prediction/rollback for link sessions and split simulation (one
// machine per peer, pulse events on the wire) are declared absences
// in docs/link-cable.md, not silent approximations.
//
// interleaving: endpoints advance in lockstep one m-cycle at a time
// through the core's cooperative advance, pausing at the exact
// m-cycle a clock pulse falls due. both outgoing bits are sampled
// before either register shifts, then the pulse is applied to both.
// neither endpoint ever executes past an unresolved pulse, and no
// pulse is ever completed with a substituted bit: a not-ready or
// disconnected partner is the only source of shifted-in 1 bits, per
// the spec's declared model.

import { bytesToHex, canonicalHashHex, hexToBytes } from './hash.js';
import { encodeInputFrame } from './input.js';

export const LINK_PROTOCOL_VERSION = 1;
const PIN_FIELDS = [
  'romHash', 'coreId', 'coreVersion', 'inputManifestHash',
  'stateSchemaVersion', 'linkCapabilityId', 'linkCapabilityVersion',
];

function linkError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// handshake pins for one endpoint runtime. throws, naming the
// absence, when the core does not declare the link capability.
export function linkEndpointPins(runtime) {
  const declaration = runtime.declaration();
  const capability = declaration.capabilities.provided
    .find((entry) => entry.id === 'link-cable');
  if (!capability || !declaration.linkCable) {
    throw linkError(
      'link-refused',
      `handshake mismatch: linkCapabilityId (core ${declaration.identity.id} declares no link-cable capability)`,
    );
  }
  const header = runtime.sessionHeader();
  if (header.romHash === null) {
    throw linkError('link-refused', 'handshake mismatch: romHash (no media loaded)');
  }
  return {
    romHash: header.romHash,
    coreId: header.coreId,
    coreVersion: header.coreVersion,
    inputManifestHash: header.inputManifestHash,
    stateSchemaVersion: header.stateSchemaVersion,
    linkCapabilityId: declaration.linkCable.id,
    linkCapabilityVersion: declaration.linkCable.version,
  };
}

function pinsMismatch(mine, theirs) {
  for (const endpoint of ['a', 'b']) {
    for (const field of PIN_FIELDS) {
      if (mine[endpoint][field] !== theirs?.[endpoint]?.[field]) {
        return `handshake mismatch: ${endpoint}.${field}`;
      }
    }
  }
  return null;
}

export class LinkSession {
  // a and b are runtimes with media loaded, at the same quantum
  // index; the a/b assignment is fixed here and is session state
  // (the both-internal tie-break). with a transport, localEndpoint
  // names which endpoint's input frames this peer supplies; without
  // one, stepQuantum(frameA, frameB) drives the pair locally.
  // expectedPins, when given, is the peer-agreed pin set both
  // endpoints must match before anything runs.
  constructor({
    a, b, transport = null, localEndpoint = null, expectedPins = null,
  }) {
    this.runtimes = { a, b };
    this.transport = transport;
    this.localEndpoint = localEndpoint;
    this.pins = { a: linkEndpointPins(a), b: linkEndpointPins(b) };
    if (expectedPins !== null) {
      const mismatch = pinsMismatch(this.pins, expectedPins);
      if (mismatch !== null) throw linkError('link-refused', mismatch);
    }
    const quantumA = a.getState().quantumIndex;
    const quantumB = b.getState().quantumIndex;
    if (quantumA !== quantumB) {
      throw linkError(
        'link-refused',
        `handshake mismatch: quantumIndex (a=${quantumA}, b=${quantumB}); coupling machines at different quantum indices is refused, not silently aligned`,
      );
    }
    if (transport !== null && !['a', 'b'].includes(localEndpoint)) {
      throw linkError('link-refused', 'transport mode needs localEndpoint a or b');
    }
    this.state = transport === null ? 'established' : 'handshake';
    this.refusalReason = null;
    this.desyncArtifact = null;
    this.connected = true;
    this.pulseEvents = [];
    this.currentSource = null;
    this.localInputs = new Map();
    this.remoteInputs = new Map();
    this.pairHashes = new Map();
    this.nextQuantum = quantumA;
    a.core.setLinkCoupled(true);
    b.core.setLinkCoupled(true);
    this.reconcileClockSource(true);
    if (transport !== null) {
      transport.onMessage((message) => this.receive(message));
    }
  }

  quantumIndex() {
    return this.runtimes.a.getState().quantumIndex;
  }

  endpointState(endpoint) {
    return this.runtimes[endpoint].core.linkState();
  }

  // clock-source assignment under the declared both-internal model:
  // the first endpoint to arm internal clocks; a second internal
  // armer is demoted (its schedule does not run); a same-instant tie
  // goes to endpoint a. when the source cancels, switches to
  // external, or completes while the partner is still armed
  // internal, the partner takes over with its schedule restarting
  // at the takeover instant.
  reconcileClockSource(initial = false) {
    const states = { a: this.endpointState('a'), b: this.endpointState('b') };
    const sources = ['a', 'b'].filter((endpoint) => states[endpoint].clockSource);
    if (sources.length > 1) {
      const keep = !initial && sources.includes(this.currentSource)
        ? this.currentSource : 'a';
      const demote = keep === 'a' ? 'b' : 'a';
      this.runtimes[demote].core.setLinkClockSource(false);
      this.currentSource = keep;
      return;
    }
    if (sources.length === 1) {
      this.currentSource = sources[0];
      return;
    }
    this.currentSource = null;
    if (!this.connected) return;
    const candidates = ['a', 'b'].filter(
      (endpoint) => states[endpoint].active && states[endpoint].internalClock,
    );
    if (candidates.length > 0) {
      const promote = candidates[0];
      this.runtimes[promote].core.setLinkClockSource(true);
      this.currentSource = promote;
    }
  }

  applyPulse(quantum, elapsedM) {
    const coreA = this.runtimes.a.core;
    const coreB = this.runtimes.b.core;
    // sample both outgoing bits before either register shifts.
    const bitA = coreA.linkOutgoingBit();
    const bitB = coreB.linkOutgoingBit();
    const resultA = coreA.applyLinkPulse(bitB);
    const resultB = coreB.applyLinkPulse(bitA);
    const event = {
      quantum,
      elapsedM,
      source: this.currentSource,
      bits: { a: bitA, b: bitB },
      participated: { a: resultA.participated, b: resultB.participated },
      completed: { a: resultA.completed, b: resultB.completed },
    };
    this.pulseEvents.push(event);
    return event;
  }

  // one coupled quantum from both input frames. returns both emitted
  // frames and the pulse events derived inside the quantum.
  stepQuantum(frameA, frameB) {
    if (this.state === 'refused') {
      throw linkError('link-refused', this.refusalReason);
    }
    if (this.state === 'desync') {
      throw linkError('link-desync', 'session ended on a pair-hash mismatch; see desyncArtifact');
    }
    if (this.state !== 'established') {
      throw linkError('link-refused', 'handshake not established; nothing runs before pins agree');
    }
    if (!this.connected) {
      return {
        a: this.runtimes.a.step(frameA),
        b: this.runtimes.b.step(frameB),
        pulses: [],
      };
    }
    const quantum = this.quantumIndex();
    const begunA = this.runtimes.a.beginQuantum(frameA);
    const begunB = this.runtimes.b.beginQuantum(frameB);
    const pulses = [];
    let resultA = { done: false, elapsedM: 0 };
    let resultB = { done: false, elapsedM: 0 };
    let guard = 0;
    while (!resultA.done || !resultB.done) {
      guard += 1;
      if (guard > 40000) {
        throw linkError('link-internal', 'coupled advance did not reach the quantum boundary');
      }
      if (!resultA.done) resultA = this.runtimes.a.core.advanceQuantum(1);
      if (!resultB.done) resultB = this.runtimes.b.core.advanceQuantum(1);
      this.reconcileClockSource();
      if (this.runtimes.a.core.linkPulseDue || this.runtimes.b.core.linkPulseDue) {
        pulses.push(this.applyPulse(quantum, Math.max(resultA.elapsedM, resultB.elapsedM)));
        this.reconcileClockSource();
      }
    }
    this.runtimes.a.completeQuantum(begunA, resultA.frame);
    this.runtimes.b.completeQuantum(begunB, resultB.frame);
    this.nextQuantum = quantum + 1;
    return { a: resultA.frame, b: resultB.frame, pulses };
  }

  pairHash() {
    return canonicalHashHex({
      a: this.runtimes.a.stateHash(),
      b: this.runtimes.b.stateHash(),
      link: {
        connected: this.connected,
        currentSource: this.currentSource,
        quantumIndex: this.quantumIndex(),
      },
    });
  }

  // atomic pair snapshot at a quantum boundary: both lone snapshots
  // plus link state. restoring it as a lone machine is refused by
  // the core; restoring a lone snapshot here is refused by name.
  snapshotPair() {
    return {
      kind: 'link-pair',
      version: 1,
      assignment: { a: 'a', b: 'b' },
      connected: this.connected,
      quantumIndex: this.quantumIndex(),
      pins: JSON.parse(JSON.stringify(this.pins)),
      link: {
        currentSource: this.currentSource,
        pendingPulseEvents: [],
      },
      endpoints: {
        a: this.runtimes.a.snapshot(),
        b: this.runtimes.b.snapshot(),
      },
    };
  }

  restorePair(snapshot) {
    if (snapshot === null || typeof snapshot !== 'object'
      || snapshot.kind !== 'link-pair') {
      throw linkError(
        'link-refused',
        'snapshot kind mismatch: a lone snapshot cannot restore into a coupled session; re-handshake as a new session',
      );
    }
    const mismatch = pinsMismatch(this.pins, snapshot.pins);
    if (mismatch !== null) throw linkError('link-refused', mismatch);
    if (snapshot.endpoints.a.header.quantumIndex !== snapshot.quantumIndex
      || snapshot.endpoints.b.header.quantumIndex !== snapshot.quantumIndex) {
      throw linkError('link-refused', 'snapshot kind mismatch: endpoint quantumIndex disagrees with pair quantumIndex');
    }
    this.runtimes.a.restore(snapshot.endpoints.a);
    this.runtimes.b.restore(snapshot.endpoints.b);
    this.connected = snapshot.connected;
    this.runtimes.a.core.setLinkCoupled(this.connected);
    this.runtimes.b.core.setLinkCoupled(this.connected);
    // re-impose the pair clock source exactly; lone-restore promotion
    // inside core.restore must not rewrite the both-internal state.
    for (const endpoint of this.connected ? ['a', 'b'] : []) {
      const state = this.endpointState(endpoint);
      const shouldSource = snapshot.link.currentSource === endpoint
        && state.active && state.internalClock;
      if (state.clockSource !== shouldSource) {
        this.runtimes[endpoint].core.setLinkClockSource(shouldSource);
        // setLinkClockSource restarts phase on takeover; a restored
        // source keeps its snapshot phase, so restore it directly.
        if (shouldSource) {
          this.runtimes[endpoint].core.state.serial.phaseT = state.phaseT;
        }
      }
    }
    this.currentSource = this.connected ? snapshot.link.currentSource : null;
    this.nextQuantum = snapshot.quantumIndex;
  }

  // disconnect/connect are session events applied at quantum
  // boundaries. neither resets sb, sc, or pulse counts: after a
  // disconnect the clocking endpoint shifts in 1 bits and completes,
  // a waiting external endpoint stays armed and pending.
  disconnect() {
    this.connected = false;
    this.runtimes.a.core.setLinkCoupled(false);
    this.runtimes.b.core.setLinkCoupled(false);
    this.currentSource = null;
  }

  connect() {
    this.connected = true;
    this.runtimes.a.core.setLinkCoupled(true);
    this.runtimes.b.core.setLinkCoupled(true);
    this.reconcileClockSource(true);
  }

  // ---- transport mode: paired simulation, input frames only -------

  start() {
    if (this.transport === null) return;
    this.transport.send({
      type: 'link-hello',
      protocol: LINK_PROTOCOL_VERSION,
      localEndpoint: this.localEndpoint,
      pins: this.pins,
    });
  }

  refuse(reason) {
    this.state = 'refused';
    this.refusalReason = reason;
    this.disconnect();
    if (this.transport !== null) this.transport.send({ type: 'link-refuse', reason });
  }

  receive(message) {
    if (this.state === 'refused' || this.state === 'desync') return;
    if (message.type === 'link-hello') {
      if (message.protocol !== LINK_PROTOCOL_VERSION) {
        this.refuse('handshake mismatch: protocol');
        return;
      }
      if (message.localEndpoint === this.localEndpoint) {
        this.refuse('handshake mismatch: localEndpoint (both peers claim the same endpoint)');
        return;
      }
      const mismatch = pinsMismatch(this.pins, message.pins);
      if (mismatch !== null) {
        this.refuse(mismatch);
        return;
      }
      this.state = 'established';
      this.transport.send({
        type: 'link-hello-ack',
        protocol: LINK_PROTOCOL_VERSION,
        localEndpoint: this.localEndpoint,
        pins: this.pins,
      });
      this.tryStepTransport();
    } else if (message.type === 'link-hello-ack') {
      const mismatch = pinsMismatch(this.pins, message.pins);
      if (mismatch !== null) {
        this.refuse(mismatch);
        return;
      }
      this.state = 'established';
      this.tryStepTransport();
    } else if (message.type === 'link-refuse') {
      this.state = 'refused';
      this.refusalReason = message.reason;
      this.disconnect();
    } else if (message.type === 'link-input') {
      this.remoteInputs.set(message.quantum, hexToBytes(message.frame));
      this.tryStepTransport();
    } else if (message.type === 'link-hash') {
      const mine = this.pairHashes.get(message.quantum);
      if (mine !== undefined && mine !== message.pairHash) {
        this.state = 'desync';
        this.desyncArtifact = {
          reason: 'pair hash mismatch',
          quantum: message.quantum,
          pins: this.pins,
          localPairHash: mine,
          remotePairHash: message.pairHash,
          pulseEvents: this.pulseEvents.filter((event) => event.quantum <= message.quantum),
        };
      }
    }
  }

  // supply this peer's input frame for the next quantum. the pair
  // steps only when both frames are confirmed (delay mode); returns
  // the stepped result or null while waiting on the peer.
  submitInput(frame) {
    if (this.transport === null) {
      throw linkError('link-refused', 'submitInput needs transport mode; use stepQuantum locally');
    }
    const runtime = this.runtimes[this.localEndpoint];
    const frameBytes = frame instanceof Uint8Array
      ? Uint8Array.from(frame)
      : encodeInputFrame(runtime.assembly.inputManifest, frame ?? {});
    const quantum = this.nextQuantum + this.localInputs.size;
    this.localInputs.set(quantum, frameBytes);
    this.transport.send({
      type: 'link-input',
      quantum,
      frame: bytesToHex(frameBytes),
    });
    return this.tryStepTransport();
  }

  tryStepTransport() {
    if (this.state !== 'established') return null;
    let result = null;
    for (;;) {
      const quantum = this.quantumIndex();
      const local = this.localInputs.get(quantum);
      const remote = this.remoteInputs.get(quantum);
      if (local === undefined || remote === undefined) return result;
      this.localInputs.delete(quantum);
      this.remoteInputs.delete(quantum);
      const frameA = this.localEndpoint === 'a' ? local : remote;
      const frameB = this.localEndpoint === 'a' ? remote : local;
      result = this.stepQuantum(frameA, frameB);
      const hash = this.pairHash();
      this.pairHashes.set(quantum, hash);
      this.transport.send({ type: 'link-hash', quantum, pairHash: hash });
    }
  }
}
