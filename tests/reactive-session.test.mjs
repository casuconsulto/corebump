import test from 'node:test';
import assert from 'node:assert/strict';
import { createObservableSession, STUB_OPERATOR_LABEL } from '../src/reactive-session.js';

const oz = { issuer: 'https://auth.casuconsulto.click', principalId: 'pr_test', kind: 'human', display: 'oz', scopes: ['*:*'], expiresAt: Date.now() + 3600e3 };

test('observable session steps advance hooks thinking budget', () => {
  const s = createObservableSession({ romHash: 'abc123' });
  const sync0 = s.hub.join(oz);
  assert.equal(sync0.state.operator, STUB_OPERATOR_LABEL);
  for (let i = 0; i < 5; i += 1) s.step({ quantum: i * 240, humanMs: i * 1000 });
  const sync = s.hub.join(oz);
  assert.equal(sync.state.steps, 5);
  assert.ok(sync.state.hooks.length >= 3);
  assert.ok(sync.logTail.length > 2);
  assert.equal(sync.state.hypotheses[0].state, 'provisional');
  assert.ok(sync.state.budget.quanta < 1e9);
});

test('human steer consumed live, spawn stub labeled', async () => {
  const s = createObservableSession({});
  s.hub.join(oz);
  s.hub.steer(oz, 'try the door');
  s.step({ quantum: 60, humanMs: 1000 });
  assert.equal(s.state().steerQueued, 0);
  assert.ok(s.thinkingLedger.entries.some((e) => e.compressed.includes('door')));
  const ev = await s.hub.spawnLlmBranch(oz, { charter: 'door opens' });
  assert.match(JSON.stringify(ev), /stub operator/);
});

test('reactive input values drive any manifest, human fields ignored by caller swap', () => {
  const s = createObservableSession({});
  const fields = ['dpad.right', 'dpad.up', 'a', 'b', 'start'];
  const v0 = s.inputValues(fields, 0);
  assert.equal(v0['dpad.right'], 1);
  const v1 = s.inputValues(['port1.dpad.down', 'port1.a'], 90);
  assert.equal(v1['port1.dpad.down'], 1);
  assert.equal(v1['port1.a'], 0);
});
