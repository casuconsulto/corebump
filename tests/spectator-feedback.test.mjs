import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReactiveSpectatorHub, SPECTATOR_SCOPES, SPECTATOR_ISSUER,
  validateSpectatorPrincipal, requireSpectatorScope,
} from '../src/spectator-feedback.js';
import { ReactiveMachine } from '../src/reactive-machine.js';
import { FrameDeltaSpectator } from '../src/frame-delta.js';
import {
  createHypothesisLedger, proposeHypothesis,
} from '../src/hypothesis-promotion.js';

const claims = (scopes, extra = {}) => ({
  issuer: SPECTATOR_ISSUER,
  sub: 'principal-oz',
  kind: 'human',
  display: 'oz',
  scopes,
  expiresAt: Date.now() + 60_000,
  ...extra,
});
const all = Object.values(SPECTATOR_SCOPES);
const watchOnly = [SPECTATOR_SCOPES.watch];

function hubWithMachine(extra = {}) {
  const machine = new ReactiveMachine({ gameId: 'synthetic' });
  machine.commitDefinition({
    name: 'think-door', kind: 'thinking', thinkingDegree: 'reflect',
    condition: { kind: 'always' }, effects: ['thinking.callback'],
  });
  machine.tick({ quantum: 10, humanMs: 100 });
  const ledger = createHypothesisLedger({ runId: 'run-1' });
  proposeHypothesis(ledger, { id: 'h1', claim: 'door needs key' });
  return new ReactiveSpectatorHub({
    runId: 'run-1', gameId: 'synthetic', romHash: 'abc123',
    machine, hypothesisLedger: ledger, ...extra,
  });
}

test('identity: claimed name refused, wrong issuer and expiry refused, admin scope grants all', () => {
  assert.throws(() => validateSpectatorPrincipal({ display: 'oz', scopes: all }),
    /claimed name without authenticated principal/);
  assert.throws(() => validateSpectatorPrincipal(claims(all, { issuer: 'https://evil.example' })),
    /issuer must be/);
  assert.throws(() => validateSpectatorPrincipal(claims(all, { expiresAt: 1 })),
    /session expired/);
  const admin = validateSpectatorPrincipal(claims(['*:*']));
  for (const action of ['watch', 'feedback', 'branch', 'spawn']) {
    assert.equal(requireSpectatorScope(admin, action), true);
  }
});

test('join mid-run: state sync, bounded log tail, horizon, frame stream reconstructs', () => {
  const hub = hubWithMachine({ logTail: 2 });
  hub.recordEvent('game', { quantum: 1, label: 'boot' });
  hub.recordEvent('hook', { quantum: 5, label: 'think-door' });
  hub.recordEvent('hypothesis', { quantum: 9, label: 'door needs key' });
  const spectator = new FrameDeltaSpectator();
  const received = [];
  const sync = hub.join(claims(watchOnly), {
    send: (m) => { received.push(m); spectator.receive(m); },
  });
  assert.equal(sync.state.hooks[0].name, 'think-door');
  assert.equal(sync.state.hypotheses[0].state, 'unverified');
  assert.ok(sync.state.budget.quanta > 0);
  assert.equal(sync.logTail.length, 2);
  assert.match(sync.horizon.honest, /full run retained|evicted/);
  hub.publishFrame({
    quantumIndex: 11,
    video: { width: 2, height: 2, format: 'indexed', pixels: new Uint8Array([1, 2, 3, 4]) },
    audio: null,
  });
  assert.deepEqual([...spectator.pixels], [1, 2, 3, 4]);
  hub.recordEvent('verdict', { quantum: 12, label: 'provisional' });
  assert.ok(received.some((m) => m.type === 'watch-event'));
});

test('permission matrix: watch-only cannot feedback, branch, or spawn; refusals named', async () => {
  const hub = hubWithMachine({ llmOperator: async () => ({ verdict: 'x' }) });
  hub.join(claims(watchOnly));
  assert.throws(() => hub.steer(claims(watchOnly), 'try door'),
    /feedback refused: .* lacks scope corebump:spectate:feedback/);
  assert.throws(() => hub.branch(claims(watchOnly), { charter: 'test door' }),
    /branch refused: .* lacks scope corebump:spectate:branch/);
  await assert.rejects(() => hub.spawnLlmBranch(claims(watchOnly), { charter: 'test' }),
    /spawn refused: .* lacks scope corebump:spectate:spawn/);
  assert.throws(() => hub.join(claims([])), /watch refused/);
});

test('branch runs independently, evidence returns, state merge refused, no rom bytes', () => {
  const hub = hubWithMachine();
  const image = { version: 3, definitions: [{ name: 'think-door' }] };
  const branch = hub.branch(claims(all), {
    charter: 'door needs key: try east route',
    snapshot: { quantum: 10, registers: { a: 1 } },
    machineImage: image,
  });
  branch.machineImage.definitions.push({ name: 'branch-only' });
  assert.equal(image.definitions.length, 1);
  assert.equal(branch.romHash, 'abc123');
  assert.ok(branch.branchPointHash.length >= 32);
  const evidence = hub.submitBranchEvidence(branch.branchId, {
    kind: 'attempt', method: 'poke', outcome: 'confirm', evidenceRef: 'east-door',
  });
  assert.equal(evidence.outcome, 'confirm');
  assert.throws(() => hub.mergeBranchState(branch.branchId), /evidence merges, state never/);
  assert.throws(() => hub.branch(claims(all), {
    charter: 'x', snapshot: { romBytes: [1, 2] },
  }), /custody/);
  const exported = hub.export();
  assert.ok(!JSON.stringify(exported).includes('romBytes'));
  assert.equal(exported.branches[0].stateMerged, false);
});

test('branch-off-llm returns verdict evidence; unconfigured operator named refusal', async () => {
  const hub = hubWithMachine({
    llmOperator: async ({ charter, modelClass }) => ({
      verdict: `tested: ${charter}`, evidenceRef: 'branch-log', modelClass,
    }),
  });
  const entry = await hub.spawnLlmBranch(claims(all), { charter: 'guard blocks bridge' });
  assert.equal(entry.kind, 'llm-verdict');
  assert.equal(entry.modelClass, 'nim-cheap');
  assert.match(entry.verdict, /guard blocks bridge/);
  const bare = hubWithMachine();
  await assert.rejects(() => bare.spawnLlmBranch(claims(all), { charter: 'x' }),
    /no llm operator configured/);
});

test('human feedback: elicited answer carries authenticated provenance and weight', () => {
  const hub = hubWithMachine();
  hub.join(claims(all));
  const ask = hub.elicit('scene label battle right?');
  assert.equal(ask.elicited, true);
  const entry = hub.answer(claims(all), ask.askId, 'yes, battle menu visible');
  assert.equal(entry.weight, 'strong');
  assert.equal(entry.provenance.principalId, 'principal-oz');
  assert.equal(entry.provenance.issuer, SPECTATOR_ISSUER);
  const guessAsk = hub.elicit('door locked?');
  const guess = hub.answer(claims(all), guessAsk.askId, 'probably', { kind: 'guess' });
  assert.equal(guess.weight, 'prior-only');
  const steer = hub.steer(claims(all), 'try the east door');
  assert.equal(steer.weight, 'suggestion');
  const approval = hub.approve(claims(all), 'promote h1');
  assert.equal(approval.reviewer, 'principal-oz');
  const inject = hub.pauseInject(claims(all), ['up', 'a'], { branchId: 'branch-1' });
  assert.equal(inject.branchId, 'branch-1');
});

test('no human in loop: no elicitation, never blocks; watch-only human does not count', () => {
  const hub = hubWithMachine();
  assert.deepEqual(hub.elicit('hint?'),
    { elicited: false, reason: 'no-human-in-loop', question: 'hint?' });
  hub.join(claims(watchOnly));
  assert.equal(hub.humanPresent(), false);
  assert.equal(hub.elicit('hint?').elicited, false);
  hub.join(claims(all, { sub: 'principal-llm', kind: 'agent' }));
  assert.equal(hub.humanPresent(), false);
});
