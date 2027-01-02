import test from 'node:test';
import assert from 'node:assert/strict';
import { ReactiveOperator, operatorConfig, parseOperatorReply } from '../tools/reactive-operator.mjs';
import { createObservableSession } from '../src/reactive-session.js';

const oz = { principalId: 'pr_test', display: 'oz', scopes: ['*:*'] };

test('operator routes through 343 harness, nim pin, steer acted', async () => {
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true, status: 200,
      headers: { get: (h) => (h === 'x-harness-provider' ? 'nvidia' : null) },
      json: async () => ({
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b', usage: { total_tokens: 42 },
        choices: [{ message: { content: JSON.stringify({
          thinking: 'steer says door, heading right', degree: 'reflect',
          hypotheses: [{ id: 'door-east', claim: 'door is east' }],
          hooks: [{ name: 'watch-door', kind: 'thinking', cooldownQuanta: 600 }],
          procedure: { name: 'to-door', steps: [{ inputs: ['right'], quanta: 90 }, { inputs: ['a'], quanta: 30 }] },
          verdict: 'trying door',
        }) } }],
      }),
    };
  };
  const op = new ReactiveOperator({ fetchFn });
  const d = await op.decide(oz, {
    payload: { kind: 'corebump.reactive-callback', tiers: {} },
    steer: ['try the door'],
  });
  assert.match(seen.url, /api\.casuconsulto\.click\/harness\/v1\/chat\/completions$/);
  assert.equal(seen.body.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(seen.init.headers['x-harness-client'], 'corebump-reactive-operator');
  assert.equal(d.route, '343-harness-api'); assert.equal(d.fallbackUsed, false);
  assert.equal(d.provider, 'nvidia');
  assert.equal(d.steerActedOn, true);
  assert.equal(d.actions.procedure.steps[0].inputs[0], 'right');
  assert.equal(operatorConfig({}).harnessUrl, 'https://api.casuconsulto.click/harness');
  assert.equal(operatorConfig({}).fallbackUrl, 'http://127.0.0.1:18085');
});

test('operator refuses no-scope, custody, budget', async () => {
  const op = new ReactiveOperator({
    fetchFn: async () => { throw new Error('should not call'); },
    config: { ...operatorConfig({}), budget: { maxCallsPerHour: 1, maxTokensPerCall: 10, maxPayloadChars: 100, timeoutMs: 1000 } },
  });
  await assert.rejects(op.decide({ principalId: 'x', scopes: [] }, { payload: {} }), /needs scope/);
  await assert.rejects(op.decide(oz, { payload: { romBytes: [1] } }), /custody/);
  await assert.rejects(op.decide(oz, { payload: { big: 'x '.repeat(100) } }), /over cap/);
  assert.throws(() => parseOperatorReply('no json'), /no json/);
});

test('session applies llm actions, procedure drives inputs, steer payload', () => {
  const s = createObservableSession({});
  s.hub.join({ ...oz, issuer: 'https://auth.casuconsulto.click', kind: 'human', expiresAt: Date.now() + 3600e3 });
  s.hub.steer({ ...oz, issuer: 'https://auth.casuconsulto.click', kind: 'human', expiresAt: Date.now() + 3600e3 }, 'try the door');
  s.step({ quantum: 60, humanMs: 1000 });
  const payload = s.operatorPayload('ask');
  assert.deepEqual(payload.humanSteer, ['try the door']);
  assert.deepEqual(s.takeSteer(), ['try the door']);
  const applied = s.applyOperatorActions({
    thinking: 'door east', degree: 'reflect',
    hypotheses: [{ id: 'door-east', claim: 'door east' }],
    hooks: [{ name: 'watch-door', kind: 'thinking', cooldownQuanta: 600 }],
    procedure: { name: 'to-door', steps: [{ inputs: ['right'], quanta: 90 }] },
    verdict: 'going',
  }, { quantum: 60 });
  assert.ok(applied.includes('procedure:to-door'));
  const v = s.inputValues(['dpad.right', 'dpad.left', 'a'], 100);
  assert.equal(v['dpad.right'], 1);
  assert.equal(v['dpad.left'], 0);
  assert.ok(s.state().hooks.some((h) => h.name === 'watch-door'));
  assert.ok(s.state().hypotheses.some((h) => h.id === 'door-east'));
});

test('operator api failure falls back loopback named, auth refusal does not', async () => {
  const ok = { ok: true, status: 200, headers: { get: () => 'nvidia' },
    json: async () => ({ model: 'm', choices: [{ message: { content: '{"thinking":"x","verdict":"y"}' } }] }) };
  let n = 0;
  const op = new ReactiveOperator({ fetchFn: async () => { n++; if (n === 1) throw new Error('down'); return ok; } });
  const d = await op.decide(oz, { payload: {} });
  assert.equal(d.route, '343-harness-loopback-fallback'); assert.equal(d.fallbackUsed, true);
  const op2 = new ReactiveOperator({ fetchFn: async () => ({ ok: false, status: 401,
    headers: { get: () => null }, json: async () => ({ error: { message: 'bad token' } }) }) });
  await assert.rejects(op2.decide(oz, { payload: {} }), /bad token/);
});

test('custody: budget token counts accepted, secret fields refused', async () => {
  const { custodyScanPayload } = await import('../tools/reactive-operator.mjs');
  // oz defect: payload.budget.thinkingTokens refused by /token/i
  custodyScanPayload({ budget: { thinkingTokens: 4000, maxThinkingTokens: 4000 },
    thinking: [{ spentTokens: 200, allowance: 200 }], maxTokensPerCall: 1200 });
  for (const bad of [{ token: 'x' }, { access_token: 'x' }, { apiKey: 'x' },
    { nested: { secret: 'x' } }, { romBytes: [1] }, { Authorization: 'x' }]) {
    assert.throws(() => custodyScanPayload(bad), /custody/);
  }
});

test('pin family ineligible retries autopick, plain error', async () => {
  const models = [];
  const fetchFn = async (url, init) => {
    models.push(JSON.parse(init.body).model);
    if (models.length === 1) return { ok: false, status: 502,
      headers: { get: () => null },
      json: async () => ({ error: { message: "inference failed across all eligible pool entries [gemini: not pinned entry or provider family 'nvidia'; groq: not pinned]" } }) };
    return { ok: true, status: 200, headers: { get: () => 'gemini' },
      json: async () => ({ model: 'auto-picked', choices: [{ message: { content: '{"thinking":"ok","verdict":"go"}' } }] }) };
  };
  const op = new ReactiveOperator({ fetchFn });
  const d = await op.decide(oz, { payload: {} });
  assert.equal(models[1], 'auto');
  assert.equal(d.modelFallbackUsed, true);
  assert.equal(d.actions.verdict, 'go');
});
