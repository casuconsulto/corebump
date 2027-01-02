import test from 'node:test';
import assert from 'node:assert/strict';
import { ReactiveMachine } from '../src/reactive-machine.js';
import { CallbackSession, CALLBACK_REASONS } from '../src/reactive-callbacks.js';
import { pred } from '../src/tools.js';

test('stub llm: hook yields tiered payload, branches, edits hooks, resumes', async () => {
  const machine = new ReactiveMachine({ gameId: 'synthetic' });
  machine.commitDefinition({ name: 'watch-map', kind: 'thinking', condition: pred.always(), effects: ['thinking.callback'] });
  let seen = null;
  const session = new CallbackSession({
    machine,
    handler: async (payload, tools) => {
      seen = payload;
      tools.guideWrite('route', 'door at north');
      tools.atlasPropose({ id: 'map', value: 3 });
      tools.atlasVerify('map', { method: 'observe', outcome: 'success' });
      tools.machineCommit({ name: 'try-door', kind: 'work', condition: pred.always(), action: 'press up' });
      tools.checkpoint('before-door');
      return { branch: 'try-door', note: 'hypothesis: door opens' };
    },
  });
  const r = await session.yieldCallback('event', {
    detail: 'map changed',
    machineValues: { map: 3 }, atlasValues: { map: 3 },
    atlasEntries: [{ id: 'map', state: 'unverified', confidence: 0.4 }],
    analyzerReport: [{ label: 'overworld', confidence: 0.8 }],
    recentInputs: ['up', 'a'],
  });
  assert.equal(r.branch, 'try-door');
  assert.equal(r.resumed, true);
  assert.equal(seen.tiers.diff.items[0].path, 'map');
  assert.equal(seen.tiers.atlas.items[0].state, 'unverified');
  assert.equal(seen.screen.mode, 'omitted');
  assert.ok(machine.definitions.has('try-door'));
  assert.equal(session.proposals[0].state, 'provisional');
  const log = session.exportLog();
  assert.ok(log.log.some((e) => e.kind === 'callback-yield' && e.scope.diff.shown === 1));
  assert.ok(log.log.some((e) => e.kind === 'callback-branch' && e.branch === 'try-door'));
});

test('all yield reasons accepted, unknown refused', async () => {
  const machine = new ReactiveMachine();
  const session = new CallbackSession({ machine, handler: async () => ({ branch: 'continue' }) });
  for (const reason of CALLBACK_REASONS) {
    const r = await session.yieldCallback(reason, {});
    assert.equal(r.payload.reason, reason);
  }
  await assert.rejects(() => session.yieldCallback('whenever', {}), /unknown callback reason/);
});

test('bounds: oversized state truncates with labels and drill-down, within cap', async () => {
  const machine = new ReactiveMachine();
  for (let i = 0; i < 60; i++) {
    machine.commitDefinition({ name: `hook-${i}`, kind: 'thinking', condition: pred.always(), effects: ['thinking.callback'] });
  }
  const session = new CallbackSession({
    machine, caps: { totalChars: 4000 },
    handler: async () => ({ branch: 'continue' }),
  });
  const guide = new Map();
  session.guide = guide;
  for (let i = 0; i < 30; i++) guide.set(`note-${i}`, 'x'.repeat(500));
  const payload = session.buildPayload('surprise', {
    machineValues: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`v${i}`, i])),
    analyzerReport: Array.from({ length: 50 }, (_, i) => ({ label: `scene-${i}`, detail: 'y'.repeat(100) })),
    hypotheses: Array.from({ length: 50 }, (_, i) => ({ id: `h${i}` })),
  });
  assert.ok(payload.sizeChars <= 4000, `size ${payload.sizeChars}`);
  for (const tier of Object.values(payload.tiers)) {
    if (tier.truncated) {
      assert.ok(tier.omitted > 0);
      assert.ok(tier.drillDown, 'truncation labeled with drill-down');
    }
  }
  assert.ok(payload.tiers.hooks.truncated);
  assert.match(payload.caps.capsAre, /implementation choices/);
});

test('since-last-contact diff only shows changed', async () => {
  const machine = new ReactiveMachine();
  const session = new CallbackSession({ machine, handler: async () => ({}) });
  await session.yieldCallback('checkpoint', { machineValues: { a: 1, b: 2 } });
  const p = session.buildPayload('checkpoint', { machineValues: { a: 1, b: 3 } });
  assert.deepEqual(p.tiers.diff.items.map((d) => d.path), ['b']);
});

test('custody: payload/log exports refuse raw bytes and long base64', async () => {
  const machine = new ReactiveMachine();
  const session = new CallbackSession({ machine, handler: async () => ({}) });
  assert.throws(
    () => session.buildPayload('ask', { detail: 'A'.repeat(300) }),
    /custody/,
  );
  session.log.push({ kind: 'x', romBytes: [1, 2] });
  assert.throws(() => session.exportLog(), /custody/);
});
