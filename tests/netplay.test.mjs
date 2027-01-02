import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { keypadMaskToValues } from '../src/input.js';
import {
  NetplaySession,
  SpectatorSession,
  createTransportPair,
} from '../src/netplay.js';
import { Runtime, defaultRuntimeAssembly, sliceEventLog } from '../src/runtime.js';

function runtimeWithFixture(rom = FIXTURE_ROM_BYTES) {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(rom);
  return runtime;
}

function sessionPair({ latency = 0, loss = 0, mode = 'rollback', mutators = [], rng } = {}) {
  const pair = createTransportPair({ latency, loss, rng });
  const a = new NetplaySession({
    runtime: runtimeWithFixture(), transport: pair.a, mode, mutators, hashEvery: 10,
  });
  const b = new NetplaySession({
    runtime: runtimeWithFixture(), transport: pair.b, mode, mutators, hashEvery: 10,
  });
  a.start();
  b.start();
  for (let i = 0; i < 20 && (a.state !== 'established' || b.state !== 'established'); i += 1) {
    pair.pump();
    a.advance({});
    b.advance({});
  }
  return { pair, a, b };
}

// drive both peers for n ticks with scripted masks, pumping transport
// each tick; returns after extra drain ticks so confirmations land.
function drive({ pair, a, b }, ticks, maskA, maskB) {
  for (let t = 0; t < ticks; t += 1) {
    a.advance(keypadMaskToValues(maskA(t)));
    b.advance(keypadMaskToValues(maskB(t)));
    pair.pump();
  }
  for (let t = 0; t < 30; t += 1) {
    a.advance(keypadMaskToValues(0));
    b.advance(keypadMaskToValues(0));
    pair.pump();
  }
}

test('handshake establishes when pins match', () => {
  const { a, b } = sessionPair();
  assert.equal(a.state, 'established');
  assert.equal(b.state, 'established');
  const pins = a.pins();
  for (const field of ['romHash', 'coreId', 'coreVersion', 'inputManifestHash',
    'stateSchemaVersion', 'mutators']) {
    assert.ok(field in pins, `pin ${field}`);
  }
});

test('handshake mismatch refuses with named reason (rom, mutators)', () => {
  const pair = createTransportPair();
  const otherRom = Uint8Array.from(FIXTURE_ROM_BYTES);
  otherRom[10] ^= 0xff;
  const a = new NetplaySession({ runtime: runtimeWithFixture(), transport: pair.a });
  const b = new NetplaySession({ runtime: runtimeWithFixture(otherRom), transport: pair.b });
  a.start();
  b.start();
  pair.pump();
  pair.pump();
  assert.equal(a.state, 'refused');
  assert.match(a.refusalReason, /romHash/);

  const pair2 = createTransportPair();
  const c = new NetplaySession({
    runtime: runtimeWithFixture(), transport: pair2.a, mutators: ['poke-memory'],
  });
  const d = new NetplaySession({ runtime: runtimeWithFixture(), transport: pair2.b });
  c.start();
  d.start();
  pair2.pump();
  pair2.pump();
  assert.equal(c.state, 'refused');
  assert.match(c.refusalReason, /mutators/);
});

test('rollback under simulated latency and loss converges to merged-input truth', () => {
  let seed = 42;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const ctx = sessionPair({ latency: 3, loss: 0.25, rng });
  assert.equal(ctx.a.state, 'established');
  drive(ctx, 120, (t) => (t % 7 === 0 ? 0x0010 : 0), (t) => (t % 5 === 0 ? 0x0040 : 0));
  assert.ok(ctx.pair.stats.dropped > 0, 'loss actually simulated');
  assert.ok(ctx.a.stats.rollbacks > 0 || ctx.b.stats.rollbacks > 0, 'rollback exercised');
  const confirmed = Math.min(ctx.a.confirmedQuantum(), ctx.b.confirmedQuantum());
  assert.ok(confirmed >= 100, `confirmed through ${confirmed}`);
  assert.equal(ctx.a.hashAfter.get(confirmed), ctx.b.hashAfter.get(confirmed));
  assert.notEqual(ctx.a.state, 'desync');
  assert.notEqual(ctx.b.state, 'desync');
  // offline truth: replay a's confirmed event log from rom alone
  const events = sliceEventLog(ctx.a.runtime.eventLog, 0, confirmed + 1);
  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES,
    header: ctx.a.runtime.sessionHeader(),
    events,
  });
  assert.equal(replay.finalStateHash, ctx.a.hashAfter.get(confirmed));
});

test('delay mode never steps past confirmed inputs and still converges', () => {
  const ctx = sessionPair({ latency: 4, mode: 'delay' });
  drive(ctx, 80, (t) => (t % 3 === 0 ? 0x0004 : 0), () => 0);
  const confirmed = Math.min(ctx.a.confirmedQuantum(), ctx.b.confirmedQuantum());
  assert.ok(confirmed >= 60);
  assert.ok(ctx.a.currentQuantum() <= confirmed + 1);
  assert.equal(ctx.a.stats.rollbacks, 0);
  assert.equal(ctx.a.hashAfter.get(confirmed), ctx.b.hashAfter.get(confirmed));
});

test('hash mismatch ends session with replayable desync artifact', () => {
  const ctx = sessionPair({ latency: 1 });
  drive(ctx, 30, () => 0, () => 0);
  // corrupt b's machine outside the session: next hash check must fault
  ctx.b.runtime.applyMutator({ type: 'poke-memory', address: 0x300, value: 0x99 });
  drive(ctx, 40, () => 0, () => 0);
  assert.ok(ctx.a.state === 'desync' || ctx.b.state === 'desync');
  const artifact = ctx.a.desyncArtifact ?? ctx.b.desyncArtifact;
  assert.equal(artifact.kind, 'corebump-desync-artifact');
  assert.match(artifact.reason, /hash mismatch/);
  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES,
    header: artifact.header,
    events: artifact.events,
  });
  assert.ok(replay.finalStateHash);
});

test('spectator subscribes to confirmed stream and matches host hash', () => {
  const ctx = sessionPair({ latency: 2 });
  const specPair = createTransportPair({ latency: 1 });
  const spectator = new SpectatorSession({
    runtime: runtimeWithFixture(), transport: specPair.b, delayQuanta: 5,
  });
  ctx.a.addSpectator(specPair.a);
  for (let t = 0; t < 90; t += 1) {
    ctx.a.advance(keypadMaskToValues(t % 4 === 0 ? 0x0010 : 0));
    ctx.b.advance(keypadMaskToValues(0));
    ctx.pair.pump();
    specPair.pump();
    spectator.advance();
  }
  for (let t = 0; t < 20; t += 1) {
    ctx.pair.pump();
    specPair.pump();
  }
  spectator.advance({ flush: true });
  const q = spectator.nextQuantum - 1;
  assert.ok(q >= 60, `spectator reached ${q}`);
  assert.equal(spectator.stateHash(), ctx.a.hashAfter.get(q));
});

test('mutators: agreed set applies on both peers, unagreed refused', () => {
  const ctx = sessionPair({ latency: 2, mutators: ['poke-memory'] });
  drive(ctx, 20, () => 0, () => 0);
  assert.throws(
    () => ctx.a.applyMutator({ type: 'poke-register', index: 0, value: 1 }),
    /not in agreed set/,
  );
  ctx.a.applyMutator({ type: 'poke-memory', address: 0x310, value: 0x42 });
  drive(ctx, 40, () => 0, () => 0);
  const confirmed = Math.min(ctx.a.confirmedQuantum(), ctx.b.confirmedQuantum());
  assert.equal(ctx.a.hashAfter.get(confirmed), ctx.b.hashAfter.get(confirmed));
  assert.notEqual(ctx.a.state, 'desync');
  assert.notEqual(ctx.b.state, 'desync');
});

test('input frames only: wire carries no state or rom bytes', () => {
  const pair = createTransportPair();
  const seen = [];
  const tap = (endpoint) => ({
    send(message) {
      seen.push(message);
      endpoint.send(message);
    },
    onMessage(handler) {
      endpoint.onMessage(handler);
    },
  });
  const a = new NetplaySession({ runtime: runtimeWithFixture(), transport: tap(pair.a) });
  const b = new NetplaySession({ runtime: runtimeWithFixture(), transport: tap(pair.b) });
  a.start();
  b.start();
  pair.pump();
  pair.pump();
  drive({ pair, a, b }, 30, () => 0x0010, () => 0);
  const types = new Set(seen.map((m) => m.type));
  assert.deepEqual([...types].sort(), ['hash', 'hello', 'hello-ack', 'input']);
  for (const message of seen) {
    const text = JSON.stringify(message);
    assert.ok(!text.includes('snapshot') && !text.includes('memory'));
    if (message.type === 'input') {
      for (const entry of message.frames) assert.match(entry.frame, /^[0-9a-f]{4}$/);
    }
  }
});
