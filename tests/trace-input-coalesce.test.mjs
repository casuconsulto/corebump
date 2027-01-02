import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { Runtime, defaultRuntimeAssembly, sliceEventLog } from '../src/runtime.js';
import { keypadMaskToValues } from '../src/input.js';
import { ToolSession, createDevConsole } from '../src/tools.js';

function fixtureSession(options = {}) {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  return new ToolSession(runtime, options);
}

test('unchanged input coalesces: many quanta no input = one input event', () => {
  const session = fixtureSession();
  for (let i = 0; i < 600; i += 1) session.step(keypadMaskToValues(0));
  const inputs = session.trace({ types: ['input'] });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].quantum, 0);
  assert.equal(inputs[0].repeat, 600);
  assert.equal(session.runtime.eventLog.length, 1);
});

test('press/release edges are the input events, replay bit-exact', () => {
  const session = fixtureSession();
  const script = [0, 0, 64, 64, 64, 0, 0, 256, 0, 0, 0];
  for (const frame of script) session.step(keypadMaskToValues(frame));
  const inputs = session.trace({ types: ['input'] });
  assert.deepEqual(
    inputs.map((e) => [e.quantum, e.repeat]),
    [[0, 2], [2, 3], [5, 2], [7, 1], [8, 3]],
  );
  const exported = session.runtime.exportSession();
  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES, header: exported.header, events: exported.events,
  });
  assert.equal(replay.hashes.length, script.length);
  assert.equal(replay.finalStateHash, exported.finalStateHash);
});

test('legacy per-quantum log imports coalesced and replays', () => {
  const session = fixtureSession();
  for (let i = 0; i < 50; i += 1) session.step(keypadMaskToValues(0));
  const exported = session.runtime.exportSession();
  const legacy = Array.from({ length: 50 }, (_, quantum) => (
    { type: 'input', quantum, frame: exported.events[0].frame }
  ));
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  runtime.importEventLog(legacy);
  assert.equal(runtime.eventLog.length, 1);
  assert.equal(runtime.eventLog[0].repeat, 50);
});

test('rewind into the middle of a held run lands hash-equal', () => {
  const session = fixtureSession({ checkpointInterval: 10 });
  const hashes = new Map();
  for (let i = 0; i < 55; i += 1) {
    session.step(keypadMaskToValues(i < 20 ? 0 : 64));
    hashes.set(session.quantum(), session.runtime.stateHash());
  }
  session.rewind(37);
  assert.equal(session.quantum(), 37);
  assert.equal(session.runtime.stateHash(), hashes.get(37));
  session.resume();
  session.step(keypadMaskToValues(64));
  assert.equal(session.runtime.stateHash(), hashes.get(38));
});

test('sliceEventLog splits runs at window edges', () => {
  const events = [{ type: 'input', quantum: 10, frame: '00', repeat: 30 }];
  assert.deepEqual(sliceEventLog(events, 0, 25), [
    { type: 'input', quantum: 10, frame: '00', repeat: 15 },
  ]);
  assert.deepEqual(sliceEventLog(events, 25), [
    { type: 'input', quantum: 25, frame: '00', repeat: 15 },
  ]);
});

test('trace query bounded by default with labeled truncation + cursor', () => {
  const session = fixtureSession();
  for (let i = 0; i < 500; i += 1) session.step(keypadMaskToValues(i % 2 ? 64 : 0));
  const page = session.trace({ types: ['input'] });
  assert.equal(page.length, 201);
  const marker = page[page.length - 1];
  assert.equal(marker.type, 'trace-truncated');
  assert.equal(marker.total, 500);
  assert.equal(marker.shown, 200);
  assert.equal(marker.nextCursor, 200);
  assert.match(marker.detail, /showing 200 of 500/);
  const next = session.trace({ types: ['input'], cursor: marker.nextCursor });
  assert.equal(next[0].quantum, 200);
  const latest = session.trace({ types: ['input'], limit: 5, latest: true });
  assert.equal(latest[0].quantum, 495);
  assert.equal(latest[latest.length - 1].type, 'trace-truncated');
  assert.throws(() => session.trace({ limit: 0 }), /positive integer/);
});

test('repl render bounded and labeled, value returned whole', () => {
  const session = fixtureSession();
  const devConsole = createDevConsole(session);
  const result = devConsole.evalLine('Array.from({ length: 5000 }, (_, i) => i)');
  assert.equal(result.ok, true);
  assert.equal(result.value.length, 5000);
  assert.ok(result.text.length < 9000);
  assert.match(result.text, /render truncated/);
});
