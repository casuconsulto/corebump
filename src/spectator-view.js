// shell spectator view model: pure derivation from auth session +
// hub sync. labels carry shape + text, never color alone
// (protanomaly). controls exist but disabled with named reason
// when scope or human presence is absent; hub re-checks on action.

import { SPECTATOR_SCOPES } from './spectator-feedback.js';

export const SPECTATOR_VIEW_LOG_BOUND = 30;

const ACTIONS = [
  ['watch', '◉ watch'],
  ['feedback', '✎ feedback'],
  ['branch', '⑂ branch'],
  ['spawn', '⚙ spawn llm branch'],
];

export function spectatorViewState({ session = null, sync = null, error = null } = {}) {
  const principal = session?.authenticated ? session.principal : null;
  const scopes = principal?.scopes ?? [];
  const has = (action) => scopes.includes('*:*') || scopes.includes(SPECTATOR_SCOPES[action]);
  const humanPresent = Boolean(sync?.humanPresent)
    || (principal?.kind === 'human' && has('feedback'));
  const controls = ACTIONS.map(([action, label]) => {
    let enabled = Boolean(principal) && has(action);
    let reason = enabled ? 'allowed' : !principal
      ? 'sign in required' : `missing scope ${SPECTATOR_SCOPES[action]}`;
    if (action === 'feedback' && enabled && !humanPresent) {
      enabled = false; reason = 'no human in loop';
    }
    return {
      action, label, scope: SPECTATOR_SCOPES[action], enabled,
      mark: enabled ? '✓' : '✕', reason,
    };
  });
  const state = sync?.state ?? null;
  // coalesce consecutive identical kind+label entries into one
  // row with a repeat count: identical status spam is one fact.
  const coalesced = [];
  for (const entry of sync?.logTail ?? []) {
    const last = coalesced.at(-1);
    if (last && last.kind === entry.kind && last.label === entry.label) {
      last.repeat += 1; last.seq = entry.seq ?? last.seq;
    } else coalesced.push({ ...entry, repeat: 1 });
  }
  const logTail = coalesced.slice(-SPECTATOR_VIEW_LOG_BOUND);
  return {
    authenticated: Boolean(principal),
    identityLabel: principal
      ? `◆ ${principal.display} · ${principal.kind} · scopes ${scopes.join(' ') || 'none'}`
      : '○ not signed in · spectator controls disabled',
    loginPath: session?.login ?? '/auth/login',
    humanPresent,
    humanLabel: humanPresent ? '● human in loop' : '○ no human in loop — no elicitation',
    controls,
    stateRows: state ? [
      `run ${state.runId} · game ${state.gameId}`,
      `rom hash ${state.romHash ?? 'none (hash only, never bytes)'}`,
      `clock ${state.clock ? JSON.stringify(state.clock) : 'no machine attached'}`,
      `budget ${state.budget ? JSON.stringify(state.budget) : 'n/a'}`,
      `hooks ${state.hooks.length} · hypotheses ${state.hypotheses.length} · thinking ${state.thinking.length}`,
      `operator ${state.operator ?? 'none'} · steps ${state.steps ?? 'n/a'}`,
      `horizon ${JSON.stringify(state.horizon)}`,
    ] : ['○ no spectator run joined yet'],
    logTail,
    logBound: SPECTATOR_VIEW_LOG_BOUND,
    error: error ? String(error.message ?? error) : null,
  };
}
