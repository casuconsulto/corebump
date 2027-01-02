import assert from 'node:assert/strict';
import test from 'node:test';

import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import { ToolSession } from '../src/tools.js';
import { createMemoryTraceArchive } from '../src/trace-archive.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';

function session(options = {}) {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  return new ToolSession(runtime, {
    checkpointInterval: 10,
    retention: { maxTraceQuanta: 50, maxCheckpoints: 4, maxToolEvents: 20 },
    ...options,
  });
}

test('long run stays bounded: checkpoints, events, tool events capped; horizon honest', async () => {
  const archive = createMemoryTraceArchive({ maxSegments: 3, maxBytes: 10_000_000 });
  const s = session({ traceArchive: archive });
  for (let i = 0; i < 400; i += 1) s.step({});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const status = s.retentionStatus();
  assert.ok(status.checkpoints <= 4, `checkpoints ${status.checkpoints}`);
  assert.ok(status.runtimeEvents <= 90, `runtime events ${status.runtimeEvents}`);
  assert.ok(status.horizonQuantum > 0);
  assert.equal(status.rewindHorizon, status.horizonQuantum);
  assert.ok(status.archivedSegments > 0);
  assert.ok(archive.segments.length <= 3);
  assert.equal(archive.kind, 'memory-volatile');
  assert.ok(s.trace().some((e) => e.type === 'trace-horizon'));
  assert.throws(() => s.rewind(status.horizonQuantum - 1), /rewind horizon/);
  const rewound = s.rewind(status.horizonQuantum + 5);
  assert.equal(rewound.quantum, status.horizonQuantum + 5);
});

test('export after compaction replays bit-exact from traceBase', () => {
  const s = session();
  for (let i = 0; i < 200; i += 1) s.step({});
  const exported = s.runtime.exportSession();
  assert.ok(exported.traceBase.quantum > 0);
  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES, header: exported.header,
    events: exported.events, traceBase: exported.traceBase,
  });
  assert.equal(replay.finalStateHash, exported.finalStateHash);
});

test('branch at/after horizon works, before refuses', () => {
  const s = session();
  for (let i = 0; i < 200; i += 1) s.step({});
  const horizon = s.retentionStatus().horizonQuantum;
  assert.throws(() => s.branch(horizon - 1), /rewind horizon/);
  const fork = s.branch(horizon + 10);
  assert.equal(fork.quantum(), horizon + 10);
});

test('tool events hard-capped', () => {
  const s = session();
  for (let i = 0; i < 100; i += 1) s.record('log', { message: String(i) });
  assert.ok(s.toolEvents.length <= 20);
});
