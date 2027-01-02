import test from 'node:test';
import assert from 'node:assert/strict';
import { spectatorViewState, SPECTATOR_VIEW_LOG_BOUND } from '../src/spectator-view.js';
import { SPECTATOR_ISSUER } from '../src/spectator-feedback.js';

const session = (scopes, kind = 'human') => ({
  authenticated: true,
  principal: { issuer: SPECTATOR_ISSUER, principalId: 'pr_test', kind, display: 'oz', scopes },
});

test('admin human: all controls enabled, shape+text labels', () => {
  const v = spectatorViewState({ session: session(['*:*']) });
  assert.match(v.identityLabel, /◆ oz · human/);
  assert.equal(v.humanPresent, true);
  assert.ok(v.controls.every((c) => c.enabled && c.mark === '✓'));
});

test('watch-only: feedback/branch/spawn disabled named scope', () => {
  const v = spectatorViewState({ session: session(['corebump:spectate:watch']) });
  const by = Object.fromEntries(v.controls.map((c) => [c.action, c]));
  assert.equal(by.watch.enabled, true);
  for (const a of ['feedback', 'branch', 'spawn']) {
    assert.equal(by[a].enabled, false);
    assert.match(by[a].reason, /missing scope corebump:spectate:/);
    assert.equal(by[a].mark, '✕');
  }
});

test('unauthenticated: all disabled sign-in, login path', () => {
  const v = spectatorViewState({ session: { authenticated: false, login: '/auth/login' } });
  assert.ok(v.controls.every((c) => !c.enabled && c.reason === 'sign in required'));
  assert.equal(v.loginPath, '/auth/login');
});

test('agent with feedback scope but no human: feedback disabled', () => {
  const v = spectatorViewState({
    session: session(['corebump:spectate:watch', 'corebump:spectate:feedback'], 'agent'),
  });
  const fb = v.controls.find((c) => c.action === 'feedback');
  assert.equal(fb.enabled, false);
  assert.equal(fb.reason, 'no human in loop');
});

test('sync state rows + bounded log tail', () => {
  const sync = {
    humanPresent: true,
    state: { runId: 'r1', gameId: 'g', romHash: 'abc', clock: { quantum: 3 }, budget: { quanta: 9 }, hooks: [1], hypotheses: [], thinking: [], horizon: { dropped: 0 } },
    logTail: Array.from({ length: 100 }, (_, i) => ({ seq: i, kind: 'event', label: `entry ${i}` })),
  };
  const v = spectatorViewState({ session: session(['*:*']), sync });
  assert.equal(v.logTail.length, SPECTATOR_VIEW_LOG_BOUND);
  assert.match(v.stateRows.join('\n'), /rom abc/);
});

test('identical consecutive log entries coalesce with repeat count', () => {
  const sync = {
    humanPresent: true,
    state: { runId: 'r1', gameId: 'g', romHash: 'abc', clock: { quantum: 0 }, budget: {}, hooks: [], hypotheses: [], thinking: [], horizon: {}, operator: 'stub operator', steps: 0 },
    logTail: [
      { seq: 1, kind: 'game', label: 'session started' },
      ...Array.from({ length: 12 }, (_, i) => ({ seq: i + 2, kind: 'callback', label: 'operator status: stub operator' })),
      { seq: 99, kind: 'hook', label: 'explore fired' },
    ],
  };
  const v = spectatorViewState({ session: session(['*:*']), sync });
  assert.equal(v.logTail.length, 3);
  assert.equal(v.logTail[1].repeat, 12);
});

test('state rows plain language, raw json drill-down only', () => {
  const sync = { humanPresent: true, logTail: [], state: {
    runId: 'r1', gameId: 'libbet', romHash: 'abc123',
    clock: { quantum: 600, humanMs: 10000 },
    budget: { quanta: 9, callbacksThisInterval: 2, hookFires: 7, thinkingTokens: 3800 },
    hooks: [1, 2], hypotheses: [1], thinking: [1],
    horizon: { honest: 'full run retained', dropped: 0 },
    operator: 'llm operator via 343 harness api', steps: 12 } };
  const v = spectatorViewState({ session: session(['*:*']), sync });
  const rows = v.stateRows.join('\n');
  assert.match(rows, /watching libbet/);
  assert.match(rows, /12 steps in · game at frame 600/);
  assert.match(rows, /thinking allowance left: 3800 tokens/);
  assert.match(rows, /full run retained/);
  assert.doesNotMatch(rows, /\{/);
  assert.match(v.rawState, /"thinkingTokens": 3800/);
});

test('thinking content visible in state rows', () => {
  const sync = { humanPresent: true, logTail: [], state: {
    runId: 'r1', gameId: 'g', romHash: 'abc', clock: { quantum: 1 },
    budget: { thinkingTokens: 10 }, hooks: [], hypotheses: [],
    thinking: [{ degree: 'reflect', compressed: 'door east, test right+a' }],
    horizon: { honest: 'full run retained' }, operator: 'llm', steps: 1 } };
  const v = spectatorViewState({ session: session(['*:*']), sync });
  assert.match(v.stateRows.join('\n'), /💭 reflect: door east, test right\+a/);
});

test('counts pinned chips drill-down, not header rows', async () => {
  const { spectatorViewState } = await import('../src/spectator-view.js');
  const v = spectatorViewState({ session: null, sync: { humanPresent: false, logTail: [],
    state: { runId: 'r', gameId: 'g', gameTitle: 'gold', romHash: 'abc',
      clock: { quantum: 1 }, budget: {}, horizon: {},
      hooks: [{ name: 'door', kind: 'work' }],
      hypotheses: [{ id: 'h1', claim: 'east door', state: 'unverified' }],
      thinking: [{ degree: 'reflect', compressed: 'try right' }] } } });
  assert.ok(!v.stateRows.some((r) => /hooks watching/.test(r)));
  assert.deepEqual(v.pinnedChips.map((c) => c.id), ['hooks', 'hypotheses', 'thinking']);
  assert.match(v.pinnedChips[0].detail[0], /door/);
  assert.match(v.stateRows[0], /watching gold/);
});
