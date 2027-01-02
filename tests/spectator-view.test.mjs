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
  assert.match(v.stateRows.join('\n'), /rom hash abc/);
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
