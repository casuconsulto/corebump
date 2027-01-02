import test from 'node:test';
import assert from 'node:assert/strict';
import { createObservableSession, STUB_OPERATOR_LABEL, operatorLabelForStatus } from '../src/reactive-session.js';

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

test('server operator status relabels session from stub to 343 llm', () => {
  const s = createObservableSession({});
  assert.equal(s.operatorLabel, STUB_OPERATOR_LABEL);
  const label = s.setOperatorStatus({
    configured: true, route: '343-harness-api',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  assert.match(label, /llm operator via 343 harness api/);
  assert.match(label, /nemotron-3.5-lightning-30b-a3b/);
  assert.doesNotMatch(label, /stub/);
  assert.equal(s.hub.join(oz).state.operator, label);
  assert.equal(s.state().operator, label);
  assert.equal(operatorLabelForStatus(null), STUB_OPERATOR_LABEL);
  assert.equal(operatorLabelForStatus({ configured: false }), STUB_OPERATOR_LABEL);
});

test('hook log plain language, no undefined effect', async () => {
  const { plainHookLabel } = await import('../src/reactive-session.js');
  assert.match(plainHookLabel('explore-periodic', 'explore'), /periodic explore check/);
  assert.match(plainHookLabel('default-sentinel', null, 'fallback'), /watching and waiting/);
  assert.doesNotMatch(plainHookLabel('watch-door', undefined, 'matched'), /undefined/);
  const s = createObservableSession({});
  for (let i = 0; i < 5; i++) s.step({ quantum: i * 60, humanMs: i * 1000 });
  const labels = s.hub.run.ordered().map((e) => e.label).join('\n');
  assert.doesNotMatch(labels, /undefined|effect undefined/);
});

test('session binds current rom, no baked libbet', async () => {
  const { createObservableSession } = await import('../src/reactive-session.js');
  const s = createObservableSession({});
  assert.equal(s.hub.machineState().gameId, 'unmapped');
  s.setGame({ title: 'pokemon gold.gbc', romHash: 'abcdef1234567890' });
  const st = s.hub.machineState();
  assert.equal(st.gameTitle, 'pokemon gold.gbc');
  assert.equal(st.romHash, 'abcdef123456');
  assert.equal(s.operatorPayload().gameTitle, 'pokemon gold.gbc');
  assert.ok(s.hub.run.ordered().some((e) => /now watching pokemon gold/.test(e.label)));
  assert.ok(!s.hub.run.ordered().some((e) => /libbet/i.test(e.label)));
});
