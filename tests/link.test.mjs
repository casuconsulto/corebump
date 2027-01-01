// link cable acceptance tests (docs/gameboy-link-spec.md): pairs of
// hand-authored rom fixtures, no copyrighted roms, asserted on
// reported wram bytes, recorded sc/if observations, derived pulse
// events, and pair state hashes. spec test numbers are named in each
// test; the pass/partial/not-tested list is declared in
// docs/accuracy.md and src/accuracy.js, never silently implied.

import assert from 'node:assert/strict';
import test from 'node:test';

import { base64ToBytes } from '../src/hash.js';
import { LinkSession, linkEndpointPins } from '../src/link.js';
import { createTransportPair } from '../src/netplay.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';
import {
  assembleGameboy,
  makeGameboyImage,
} from '../tools/make-gameboy-fixture.mjs';

const PARK = (label = 'park') => [{ label }, { jr: label }];
const DELAY = [
  { label: 'delay' },
  [0x0b, 0x78, 0xb1], // dec bc; ld a,b; or c
  { jr: 'delay', opcode: 0x20 },
  [0xc9], // ret
];
const delayCall = (count) => [
  [0x01, count & 0xff, count >> 8], // ld bc,count
  { call: 'delay' },
];
const loadSb = (byte) => [[0x3e, byte, 0xe0, 0x01]];
const writeSc = (value) => [[0x3e, value, 0xe0, 0x02]];
const pollDone = (label) => [
  { label },
  [0xf0, 0x02, 0xcb, 0x7f], // ldh a,[sc]; bit 7,a
  { jr: label, opcode: 0x20 },
];
// record sb, if, sc at addr, addr+1, addr+2.
const record = (addr) => [
  [0xf0, 0x01, 0xea, addr & 0xff, addr >> 8],
  [0xf0, 0x0f, 0xea, (addr + 1) & 0xff, (addr + 1) >> 8],
  [0xf0, 0x02, 0xea, (addr + 2) & 0xff, (addr + 2) >> 8],
];

function endpoint(items, { vectors = {}, title = 'LINK' } = {}) {
  const { bytes, labels } = assembleGameboy(items);
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.gameboy'));
  runtime.loadMedia(makeGameboyImage({
    code: [...bytes],
    vectors: typeof vectors === 'function' ? vectors(labels) : vectors,
    title,
  }));
  return runtime;
}

function exchangeEndpoint(byte, sc) {
  return endpoint([
    ...loadSb(byte),
    ...writeSc(sc),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
  ]);
}

function wram(runtime, address) {
  return base64ToBytes(runtime.getState().wram)[address - 0xc000];
}

function stepPair(session, quanta) {
  let result = null;
  for (let index = 0; index < quanta; index += 1) {
    result = session.stepQuantum({}, {});
  }
  return result;
}

test('spec 1: unconnected regression, internal completes and external stalls then cancels', () => {
  const internal = exchangeEndpoint(0x55, 0x81);
  internal.step({});
  assert.equal(wram(internal, 0xc000), 0xff);
  assert.equal(wram(internal, 0xc001) & 0x08, 0x08);
  assert.equal(wram(internal, 0xc002) & 0x80, 0);

  const external = endpoint([
    ...loadSb(0x55),
    ...writeSc(0x80),
    ...delayCall(0x0400),
    ...record(0xc000),
    ...writeSc(0x00), // cancel
    [0xf0, 0x02, 0xea, 0x10, 0xc0],
    ...PARK(),
    ...DELAY,
  ]);
  external.step({});
  assert.equal(wram(external, 0xc000), 0x55);
  assert.equal(wram(external, 0xc001) & 0x08, 0);
  assert.equal(wram(external, 0xc002), 0xfe);
  assert.equal(wram(external, 0xc010), 0x7e);
  assert.equal(external.core.linkState().active, false);
});

test('spec 2 + 5 (partial): 0xa5<->0x3c swap, both complete with if bit 3, pulses 128 m-cycles apart', () => {
  const a = exchangeEndpoint(0xa5, 0x81);
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  const { pulses } = session.stepQuantum({}, {});
  assert.equal(wram(a, 0xc000), 0x3c);
  assert.equal(wram(b, 0xc000), 0xa5);
  assert.equal(wram(a, 0xc001) & 0x08, 0x08);
  assert.equal(wram(b, 0xc001) & 0x08, 0x08);
  assert.equal(wram(a, 0xc002) & 0x80, 0);
  assert.equal(wram(b, 0xc002) & 0x80, 0);
  assert.equal(pulses.length, 8);
  assert.ok(pulses.every((pulse) => pulse.source === 'a'));
  assert.ok(pulses.every((pulse) => pulse.participated.a && pulse.participated.b));
  for (let index = 1; index < pulses.length; index += 1) {
    assert.equal(pulses[index].elapsedM - pulses[index - 1].elapsedM, 128);
  }
  assert.deepEqual(pulses[7].completed, { a: true, b: true });
  assert.ok(pulses.slice(0, 7).every((pulse) => !pulse.completed.a && !pulse.completed.b));
});

function interruptEndpoint(byte, sc, preDelay = 0) {
  return endpoint([
    [0x3e, 0x08, 0xea, 0xff, 0xff, 0xfb], // ie = serial; ei
    ...(preDelay > 0 ? delayCall(preDelay) : []),
    ...loadSb(byte),
    ...writeSc(sc),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
    { label: 'handler' },
    [0xf5, 0xfa, 0x00, 0xc1, 0x3c, 0xea, 0x00, 0xc1], // push af; counter++
    [0xf0, 0x01, 0xea, 0x01, 0xc1, 0xf1, 0xd9], // record sb; pop af; reti
    ...DELAY,
  ], { vectors: (labels) => ({ 0x58: labels.handler }) });
}

test('spec 3: serial interrupt fires exactly once per side with the swapped byte', () => {
  const a = interruptEndpoint(0xa5, 0x81);
  const b = interruptEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  stepPair(session, 2);
  assert.equal(wram(a, 0xc100), 1);
  assert.equal(wram(b, 0xc100), 1);
  assert.equal(wram(a, 0xc101), 0x3c);
  assert.equal(wram(b, 0xc101), 0xa5);
});

test('spec 6: multi-byte computed-reply protocol across a quantum boundary', () => {
  const sent = [0x10, 0x20, 0x30, 0x40];
  const masterItems = [...delayCall(2400)];
  sent.forEach((byte, index) => {
    masterItems.push(
      ...loadSb(byte),
      ...writeSc(0x81),
      ...pollDone(`mpoll${index}`),
      [0xf0, 0x01, 0xea, index, 0xc0],
      ...delayCall(60), // let the slave load its reply and re-arm
    );
  });
  masterItems.push(...PARK(), ...DELAY);
  const slaveItems = [...loadSb(0x00), ...writeSc(0x80)];
  sent.forEach((_, index) => {
    slaveItems.push(
      ...pollDone(`spoll${index}`),
      [0xf0, 0x01, 0xea, 0x10 + index, 0xc0, 0x3c, 0xe0, 0x01], // record; sb = received + 1
      ...writeSc(0x80),
    );
  });
  slaveItems.push(...PARK());
  const a = endpoint(masterItems);
  const b = endpoint(slaveItems);
  const session = new LinkSession({ a, b });
  stepPair(session, 3);
  assert.deepEqual(sent.map((_, index) => wram(b, 0xc010 + index)), sent);
  assert.deepEqual(
    sent.map((_, index) => wram(a, 0xc000 + index)),
    [0x00, 0x11, 0x21, 0x31],
  );
  assert.equal(session.pulseEvents.length, 32);
  const quanta = new Set(session.pulseEvents.map((pulse) => pulse.quantum));
  assert.ok(quanta.has(0) && quanta.has(1), 'transfers straddle the quantum boundary');
});

test('spec 7: neither clock waits quanta, then one rewrites internal and the exchange completes', () => {
  const a = endpoint([
    ...loadSb(0xa5),
    ...writeSc(0x80),
    ...delayCall(6000),
    ...record(0xc010),
    ...writeSc(0x81),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
    ...DELAY,
  ]);
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  stepPair(session, 4);
  assert.equal(wram(a, 0xc010), 0xa5);
  assert.equal(wram(a, 0xc011) & 0x08, 0);
  assert.equal(wram(a, 0xc012), 0xfe);
  assert.equal(wram(a, 0xc000), 0x3c);
  assert.equal(wram(b, 0xc000), 0xa5);
  assert.equal(session.pulseEvents.length, 8);
  assert.ok(session.pulseEvents[0].quantum >= 2);
});

test('spec 4: slave armed external waits quanta for the master, no timeout', () => {
  const a = endpoint([
    ...delayCall(6000),
    ...loadSb(0xa5),
    ...writeSc(0x81),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
    ...DELAY,
  ]);
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  session.stepQuantum({}, {});
  assert.equal(session.endpointState('b').active, true);
  assert.equal(session.endpointState('b').sb, 0x3c);
  assert.equal(session.pulseEvents.length, 0);
  stepPair(session, 3);
  assert.equal(wram(a, 0xc000), 0x3c);
  assert.equal(wram(b, 0xc000), 0xa5);
});

test('spec 8: both internal, tie goes to endpoint a and a staggered second armer is clocked by the first', () => {
  const tieA = interruptEndpoint(0xa5, 0x81);
  const tieB = interruptEndpoint(0x3c, 0x81);
  const tie = new LinkSession({ a: tieA, b: tieB });
  const { pulses } = tie.stepQuantum({}, {});
  assert.equal(wram(tieA, 0xc000), 0x3c);
  assert.equal(wram(tieB, 0xc000), 0xa5);
  assert.equal(wram(tieA, 0xc100), 1);
  assert.equal(wram(tieB, 0xc100), 1);
  assert.equal(pulses.length, 8);
  assert.ok(pulses.every((pulse) => pulse.source === 'a'));
  for (let index = 1; index < pulses.length; index += 1) {
    assert.equal(pulses[index].elapsedM - pulses[index - 1].elapsedM, 128);
  }

  const stagA = exchangeEndpoint(0xa5, 0x81);
  const stagB = endpoint([
    ...delayCall(8),
    ...loadSb(0x3c),
    ...writeSc(0x81),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
    ...DELAY,
  ]);
  const staggered = new LinkSession({ a: stagA, b: stagB });
  const staggeredResult = staggered.stepQuantum({}, {});
  assert.equal(wram(stagA, 0xc000), 0x3c);
  assert.equal(wram(stagB, 0xc000), 0xa5);
  assert.equal(staggeredResult.pulses.length, 8);
  assert.ok(staggeredResult.pulses.every((pulse) => pulse.source === 'a'));
});

test('spec 9: partner connected but not armed observes nothing, master receives 0xff', () => {
  for (const masterIsA of [true, false]) {
    const master = exchangeEndpoint(0xa5, 0x81);
    const idle = endpoint([...loadSb(0x55), ...PARK()]);
    const session = new LinkSession({
      a: masterIsA ? master : idle,
      b: masterIsA ? idle : master,
    });
    const { pulses } = session.stepQuantum({}, {});
    assert.equal(wram(master, 0xc000), 0xff);
    assert.equal(wram(master, 0xc001) & 0x08, 0x08);
    const idleState = session.endpointState(masterIsA ? 'b' : 'a');
    assert.equal(idleState.sb, 0x55);
    assert.equal(idleState.active, false);
    assert.equal(idle.core.readMemory(0xff0f) & 0x08, 0);
    assert.ok(pulses.every((pulse) => pulse.bits[masterIsA ? 'b' : 'a'] === 1));
  }
});

test('spec 12 (partial): rewriting 0x81 while polling does not restart the transfer', () => {
  const a = endpoint([
    ...loadSb(0xa5),
    ...writeSc(0x81),
    [0x06, 100], // ld b,100 counted rewrites, all before completion
    { label: 'rewrite' },
    ...writeSc(0x81),
    [0x05],
    { jr: 'rewrite', opcode: 0x20 },
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
  ]);
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  const { pulses } = session.stepQuantum({}, {});
  assert.equal(wram(a, 0xc000), 0x3c);
  assert.equal(wram(b, 0xc000), 0xa5);
  assert.equal(pulses.length, 8);
  for (let index = 1; index < pulses.length; index += 1) {
    assert.equal(pulses[index].elapsedM - pulses[index - 1].elapsedM, 128);
  }
});

function lateMaster() {
  return endpoint([
    ...delayCall(2400),
    ...loadSb(0xa5),
    ...writeSc(0x81),
    ...pollDone('poll'),
    ...record(0xc000),
    ...PARK(),
    ...DELAY,
  ]);
}

test('spec 13: pair snapshot mid-transfer restores and continues identically; lone restores follow unconnected rules', () => {
  const a = lateMaster();
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  session.stepQuantum({}, {});
  const midA = session.endpointState('a');
  assert.equal(midA.active, true);
  assert.equal(midA.clockSource, true);
  assert.ok(midA.bitsRemaining >= 1 && midA.bitsRemaining <= 7);
  const snapshot = JSON.parse(JSON.stringify(session.snapshotPair()));
  session.stepQuantum({}, {});
  const uninterruptedHash = session.pairHash();
  assert.equal(wram(a, 0xc000), 0x3c);
  assert.equal(wram(b, 0xc000), 0xa5);

  const restoredA = lateMaster();
  const restoredB = exchangeEndpoint(0x3c, 0x80);
  const restored = new LinkSession({ a: restoredA, b: restoredB });
  restored.restorePair(snapshot);
  restored.stepQuantum({}, {});
  assert.equal(restored.pairHash(), uninterruptedHash);
  assert.equal(wram(restoredA, 0xc000), 0x3c);
  assert.equal(wram(restoredB, 0xc000), 0xa5);

  // kind honesty both ways.
  assert.throws(() => restoredA.core.restore(snapshot), /link-pair/);
  assert.throws(
    () => restored.restorePair(snapshot.endpoints.a),
    /lone snapshot/,
  );

  // lone restore of the master: internal clock completes on 1 bits.
  const loneMaster = lateMaster();
  loneMaster.restore(snapshot.endpoints.a);
  loneMaster.step({});
  assert.equal(wram(loneMaster, 0xc002) & 0x80, 0);
  assert.equal(wram(loneMaster, 0xc001) & 0x08, 0x08);

  // lone restore of the slave: external clock stays pending.
  const loneSlave = exchangeEndpoint(0x3c, 0x80);
  loneSlave.restore(snapshot.endpoints.b);
  loneSlave.step({});
  assert.equal(loneSlave.core.linkState().active, true);
  assert.equal(loneSlave.core.readMemory(0xff0f) & 0x08, 0);
});

test('disconnect at a boundary: clocking endpoint completes on 1 bits, waiting slave stays armed', () => {
  const a = exchangeEndpoint(0xa5, 0x81);
  const b = exchangeEndpoint(0x3c, 0x80);
  const session = new LinkSession({ a, b });
  session.disconnect();
  session.stepQuantum({}, {});
  assert.equal(wram(a, 0xc000), 0xff);
  assert.equal(session.endpointState('b').active, true);
  assert.equal(session.endpointState('b').sb, 0x3c);
});

test('spec 15: handshake pins refuse mismatches by name and absent capability declares itself', () => {
  const a = exchangeEndpoint(0xa5, 0x81);
  const b = exchangeEndpoint(0x3c, 0x80);
  const pins = { a: linkEndpointPins(a), b: linkEndpointPins(b) };
  assert.equal(pins.a.linkCapabilityId, 'link-cable');
  assert.equal(pins.a.linkCapabilityVersion, 1);
  const wrongRom = JSON.parse(JSON.stringify(pins));
  wrongRom.b.romHash = '0'.repeat(64);
  assert.throws(
    () => new LinkSession({
      a: exchangeEndpoint(0xa5, 0x81),
      b: exchangeEndpoint(0x3c, 0x80),
      expectedPins: wrongRom,
    }),
    /handshake mismatch: b\.romHash/,
  );
  const wrongCapability = JSON.parse(JSON.stringify(pins));
  wrongCapability.a.linkCapabilityVersion = 99;
  assert.throws(
    () => new LinkSession({
      a: exchangeEndpoint(0xa5, 0x81),
      b: exchangeEndpoint(0x3c, 0x80),
      expectedPins: wrongCapability,
    }),
    /handshake mismatch: a\.linkCapabilityVersion/,
  );

  const chip8 = new Runtime(runtimeAssemblyForCore('corebump.chip8'));
  assert.throws(() => linkEndpointPins(chip8), /no link-cable capability/);

  const declaration = a.declaration();
  assert.equal(declaration.linkCable.id, 'link-cable');
  assert.ok(declaration.capabilities.provided
    .some((entry) => entry.id === 'link-cable' && entry.apiVersion === 1));
  const serialArea = declaration.accuracy.areas.find((area) => area.id === 'serial');
  assert.ok(serialArea.knownFailures.length > 0, 'partial acceptance is declared, not silent');
});

test('spec 14 (partial): transport paired simulation from input frames only matches the local pair hash', () => {
  const local = new LinkSession({
    a: exchangeEndpoint(0xa5, 0x81),
    b: exchangeEndpoint(0x3c, 0x80),
  });
  stepPair(local, 2);

  const pair = createTransportPair({ latency: 1 });
  const sent = [];
  for (const side of ['a', 'b']) {
    const original = pair[side].send;
    pair[side].send = (message) => {
      sent.push(message);
      original(message);
    };
  }
  const peerA = new LinkSession({
    a: exchangeEndpoint(0xa5, 0x81),
    b: exchangeEndpoint(0x3c, 0x80),
    transport: pair.a,
    localEndpoint: 'a',
  });
  const peerB = new LinkSession({
    a: exchangeEndpoint(0xa5, 0x81),
    b: exchangeEndpoint(0x3c, 0x80),
    transport: pair.b,
    localEndpoint: 'b',
  });
  peerA.start();
  peerB.start();
  for (let index = 0; index < 4; index += 1) pair.pump();
  assert.equal(peerA.state, 'established');
  assert.equal(peerB.state, 'established');
  peerA.submitInput({});
  peerB.submitInput({});
  peerA.submitInput({});
  peerB.submitInput({});
  for (let index = 0; index < 8; index += 1) pair.pump();
  assert.equal(peerA.quantumIndex(), 2);
  assert.equal(peerB.quantumIndex(), 2);
  assert.equal(peerA.pairHash(), local.pairHash());
  assert.equal(peerB.pairHash(), local.pairHash());
  assert.equal(peerA.state, 'established');
  assert.equal(peerB.state, 'established');
  // input frames and pins/hashes only: no rom bytes, no machine state.
  for (const message of sent) {
    assert.ok(message.type.startsWith('link-'));
    assert.ok(!('rom' in message) && !('state' in message) && !('snapshot' in message));
  }
});

test('spec 15 (transport): mismatched peer rom refuses the handshake by name and runs nothing', () => {
  const pair = createTransportPair({ latency: 0 });
  const peerA = new LinkSession({
    a: exchangeEndpoint(0xa5, 0x81),
    b: exchangeEndpoint(0x3c, 0x80),
    transport: pair.a,
    localEndpoint: 'a',
  });
  const peerB = new LinkSession({
    a: exchangeEndpoint(0xa5, 0x81),
    b: exchangeEndpoint(0x3d, 0x80),
    transport: pair.b,
    localEndpoint: 'b',
  });
  peerA.start();
  peerB.start();
  for (let index = 0; index < 4; index += 1) pair.pump();
  assert.equal(peerA.state, 'refused');
  assert.match(peerA.refusalReason, /b\.romHash/);
  assert.equal(peerA.quantumIndex(), 0);
  assert.throws(() => peerA.stepQuantum({}, {}), /b\.romHash/);
});
