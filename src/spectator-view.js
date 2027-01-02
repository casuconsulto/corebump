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
    // plain-language run state first; raw json is drill-down
    // (rawState, rendered collapsed as the debug menu's debug menu).
    stateRows: state ? [
      `▶ watching ${state.gameTitle ?? state.gameId} — ${state.operator ?? 'no operator yet'}`,
      state.clock
        ? `${state.steps ?? 0} steps in · game at frame ${state.clock.quantum}`
        : 'no machine attached yet',
      state.budget
        ? `thinking allowance left: ${state.budget.thinkingTokens ?? 'n/a'} tokens · ${state.budget.hookFires ?? 'n/a'} hook firings · ${state.budget.callbacksThisInterval ?? 'n/a'} callbacks this interval`
        : 'budget not reported',
      // visible thought process: latest thinking content itself
      // (stored caveman-compressed working memory, labeled as such).
      ...state.thinking.slice(-3).map((t) =>
        `💭 ${t.degree}: ${t.compressed ?? t.text ?? ''}`),
      ...(state.awaitingHuman
        ? [`⏸ output contract violation on ${state.awaitingHuman.hook}: missing ${state.awaitingHuman.missing.join(', ')} — decide or abstain below`]
        : []),
      ...(state.blockedHooks?.length
        ? [`⛔ blocked hooks (output unfixed): ${state.blockedHooks.join(', ')} — override, steer, or llm recommits complete`]
        : []),
      ...(state.outputs ?? []).slice(-5).map((o) => o.label),
      state.horizon?.honest ?? 'run history horizon not reported',
      `run ${state.runId} · rom ${state.romHash ?? 'unhashed'} (hash only, never bytes)`,
    ] : ['○ no spectator run joined yet'],
    // counts pinned as drill-down chips, not stuck in header rows
    pinnedChips: state ? [
      { id: 'hooks', label: `⚓ ${state.hooks.length} hooks watching`,
        detail: state.hooks.map((h) => typeof h === 'object'
          ? `${h.name} (${h.kind})` : String(h)) },
      { id: 'hypotheses', label: `? ${state.hypotheses.length} hypotheses open`,
        detail: state.hypotheses.map((h) => typeof h === 'object'
          ? `${h.id}: ${h.claim} [${h.state}]` : String(h)) },
      { id: 'thinking', label: `💭 ${state.thinking.length} thinking entries`,
        detail: state.thinking.map((t) => typeof t === 'object'
          ? `${t.degree}: ${t.compressed ?? t.text ?? ''}` : String(t)) },
    ] : [],
    rawState: state ? JSON.stringify(state, null, 1).slice(0, 4000) : null,
    logTail,
    logBound: SPECTATOR_VIEW_LOG_BOUND,
    error: error ? String(error.message ?? error) : null,
  };
}
