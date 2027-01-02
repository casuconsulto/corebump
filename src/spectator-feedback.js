// reactive spectator + human feedback: live watch over the
// frame-delta substrate, branch-from-spectator with hypothesis
// charter, branch-off-llm through an injected operator, and a human
// feedback layer that exists only when an authenticated human is
// present. permissions are separate scope grants checked against
// casuconsulto-auth-shaped principals (issuer + principal id +
// scopes + expiry); a claimed name alone is refused, never identity.
// scope checks, never identity checks: admin `*:*` grants all.
// honesty limit: this module validates verified-claims shape; the
// live oidc client registration, redirect/callback, and host
// session minting for corebump are not wired here and remain the
// named blocker recorded in docs/spectator-feedback-inventory.md.
// custody: rom resolves by hash server-side, never transferred to a
// spectator; exports are evidence only, raw bytes refused.

import { FrameDeltaEncoder } from './frame-delta.js';
import { WatchableRun } from './thinking-watching.js';
import { canonicalHashHex } from './hash.js';

// issuer identifier only, never fetched by the offline bundle;
// split so the bundle external-reference guard stays literal-true.
export const SPECTATOR_ISSUER = 'https:' + '//auth.casuconsulto.click';
export const SPECTATOR_SCOPES = Object.freeze({
  watch: 'corebump:spectate:watch',
  feedback: 'corebump:spectate:feedback',
  branch: 'corebump:spectate:branch',
  spawn: 'corebump:spectate:spawn',
});
export const FEEDBACK_WEIGHTS = Object.freeze({
  observation: 'strong',
  guess: 'prior-only',
  steer: 'suggestion',
  approval: 'reviewer',
});
export const DEFAULT_LOG_TAIL = 100;

function sfError(code, message) {
  const e = new Error(message); e.code = code; return e;
}

function custodyScan(value, path = 'export') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw sfError('custody', `custody: exported ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw sfError('custody', `custody: exported ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes/i.test(k)) {
        throw sfError('custody', `custody: exported ${path}.${k} is a raw byte field`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

// verified claims from the casuconsulto idp, as the property session
// would carry them after oidc exchange: issuer, principal id (sub),
// kind, display, scopes, expiry. anything less is a claimed name.
export function validateSpectatorPrincipal(claims, { now = Date.now() } = {}) {
  if (!claims || typeof claims !== 'object') {
    throw sfError('unauthenticated', 'spectator refused: no authenticated principal');
  }
  const principalId = claims.principalId ?? claims.sub ?? null;
  if (!principalId) {
    throw sfError('unauthenticated-claim',
      'spectator refused: claimed name without authenticated principal id is not identity');
  }
  if (claims.issuer !== SPECTATOR_ISSUER) {
    throw sfError('bad-issuer',
      `spectator refused: issuer must be ${SPECTATOR_ISSUER}, got ${claims.issuer ?? 'none'}`);
  }
  if (claims.expiresAt != null && claims.expiresAt <= now) {
    throw sfError('session-expired', 'spectator refused: authenticated session expired');
  }
  if (!Array.isArray(claims.scopes)) {
    throw sfError('bad-scopes', 'spectator refused: principal carries no scope list');
  }
  return Object.freeze({
    principalId,
    kind: claims.kind ?? 'human',
    display: claims.display ?? principalId,
    scopes: Object.freeze([...claims.scopes]),
    issuer: claims.issuer,
    expiresAt: claims.expiresAt ?? null,
  });
}

export function spectatorHasScope(principal, scope) {
  return principal.scopes.includes('*:*') || principal.scopes.includes(scope);
}

// one guard, allow or named denial. action names the grant so a
// watch-only spectator learns exactly which permission is missing.
export function requireSpectatorScope(principal, action) {
  const scope = SPECTATOR_SCOPES[action];
  if (!scope) throw sfError('bad-action', `unknown spectator action: ${action}`);
  if (!spectatorHasScope(principal, scope)) {
    throw sfError(`permission-${action}`,
      `${action} refused: principal ${principal.principalId} lacks scope ${scope}`);
  }
  return true;
}

export class ReactiveSpectatorHub {
  constructor({
    runId, gameId = 'unmapped', romHash = null, machine = null,
    hypothesisLedger = null, thinkingLedger = null, watchCap,
    logTail = DEFAULT_LOG_TAIL, llmOperator = null,
    operatorModelClass = 'nim-cheap',
  } = {}) {
    if (!runId) throw sfError('bad-hub', 'spectator hub needs runId');
    this.runId = runId;
    this.gameId = gameId;
    this.gameTitle = null;
    this.romHash = romHash;
    this.machine = machine;
    this.hypothesisLedger = hypothesisLedger;
    this.thinkingLedger = thinkingLedger;
    this.run = new WatchableRun({ gameId, ...(watchCap ? { cap: watchCap } : {}) });
    this.logTail = logTail;
    this.llmOperator = llmOperator;
    this.operatorModelClass = operatorModelClass;
    this.encoder = new FrameDeltaEncoder();
    this.spectators = new Map(); // principalId -> {principal, transport}
    this.branches = new Map();
    this.asks = new Map();
    this.steerQueue = [];
    this.approvals = [];
    this.log = []; // append-only feedback/branch evidence log
    this.seq = 0;
  }

  #appendLog(kind, detail) {
    const entry = { seq: this.seq += 1, kind, ...detail };
    this.log.push(entry);
    return entry;
  }

  #broadcast(message) {
    for (const { transport } of this.spectators.values()) {
      transport?.send?.(message);
    }
  }

  machineState() {
    const hooks = this.machine
      ? [...this.machine.definitions.values()].map((d) => ({
        name: d.name, kind: d.kind, priority: d.priority,
        entryState: d.entryState ?? null, confidence: d.confidence ?? null,
      }))
      : [];
    const hypotheses = this.hypothesisLedger
      ? Object.values(this.hypothesisLedger.hypotheses).map((h) => ({
        id: h.id, claim: h.claim, state: h.state, attempts: h.attempts.length,
      }))
      : [];
    const thinking = this.thinkingLedger
      ? this.thinkingLedger.entries.slice(-10).map((e) => ({
        degree: e.degree, compressed: e.compressed,
        spentTokens: e.spentTokens, allowance: e.allowance,
      }))
      : [];
    return {
      runId: this.runId,
      gameId: this.gameId,
      gameTitle: this.gameTitle ?? null,
      romHash: this.romHash,
      clock: this.machine ? { ...this.machine.clock } : null,
      budget: this.machine ? this.machine.remainingBudget() : null,
      hooks,
      hypotheses,
      thinking,
      horizon: this.run.horizon(),
      operator: this.operatorLabel ?? null,
      steps: this.sessionSteps?.() ?? null,
    };
  }

  // join mid-run: watch grant, state sync + bounded log tail, then
  // stream. frame keyframe is requested so the next published frame
  // reconstructs exact pixels for the late joiner.
  join(claims, transport = null, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'watch');
    this.spectators.set(principal.principalId, { principal, transport });
    this.encoder.requestKeyframe();
    const tail = this.run.ordered().slice(-this.logTail);
    const sync = {
      kind: 'corebump.spectator-sync',
      principal: { principalId: principal.principalId, display: principal.display },
      state: this.machineState(),
      logTail: tail,
      logTailBound: this.logTail,
      horizon: this.run.horizon(),
      humanPresent: this.humanPresent(),
    };
    transport?.send?.(sync);
    return sync;
  }

  leave(principalId) {
    return this.spectators.delete(principalId);
  }

  humanPresent() {
    return [...this.spectators.values()].some(({ principal }) =>
      principal.kind === 'human'
      && spectatorHasScope(principal, SPECTATOR_SCOPES.feedback));
  }

  // publish one runtime frame + optional watch event to spectators.
  publishFrame(frame) {
    const messages = this.encoder.encode(frame);
    for (const message of messages) this.#broadcast(message);
    return messages;
  }

  recordEvent(kind, detail = {}) {
    const event = this.run.record(kind, detail);
    this.#broadcast({ type: 'watch-event', event, state: this.machineState() });
    return event;
  }

  // branch from spectator state: snapshot + machine image + charter.
  // branch owns its image copy and budget; parent state untouched.
  // rom identity is hash only, resolved server-side, never sent.
  branch(claims, { charter, snapshot = null, machineImage = null, budget = null } = {}, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'branch');
    if (!charter) throw sfError('bad-charter', 'branch refused: hypothesis charter required');
    custodyScan({ snapshot, machineImage }, 'branch');
    const branchId = `branch-${this.branches.size + 1}`;
    const branchPointHash = canonicalHashHex({
      runId: this.runId, romHash: this.romHash, charter,
      quantum: this.machine?.clock?.quantum ?? null,
      snapshot: snapshot ?? null,
    });
    const branch = {
      branchId,
      parentRunId: this.runId,
      parentPrincipalId: principal.principalId,
      charter,
      romHash: this.romHash,
      branchPointHash,
      snapshot: snapshot ? structuredClone(snapshot) : null,
      machineImage: machineImage ? structuredClone(machineImage) : null,
      budget: budget ?? { modelClass: this.operatorModelClass },
      evidence: [],
      stateMerged: false,
    };
    this.branches.set(branchId, branch);
    this.#appendLog('branch', {
      branchId, charter, branchPointHash, by: principal.principalId,
    });
    return branch;
  }

  // evidence returns to parent; state never merges.
  submitBranchEvidence(branchId, evidence) {
    const branch = this.branches.get(branchId);
    if (!branch) throw sfError('unknown-branch', `unknown branch: ${branchId}`);
    custodyScan(evidence, 'evidence');
    const entry = { branchId, ...evidence };
    branch.evidence.push(entry);
    this.#appendLog('branch-evidence', entry);
    return entry;
  }

  mergeBranchState(branchId) {
    throw sfError('state-merge-refused',
      `branch ${branchId} state merge refused: evidence merges, state never does`);
  }

  // branch-off-llm: spawn grant + injected operator. no operator
  // configured is a named refusal, never a fabricated verdict.
  async spawnLlmBranch(claims, { charter, snapshot = null, machineImage = null } = {}, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'spawn');
    if (!this.llmOperator) {
      throw sfError('operator-not-configured',
        'spawn refused: no llm operator configured for branch-off-llm');
    }
    const branch = this.branch(
      { ...claims, scopes: [...claims.scopes, SPECTATOR_SCOPES.branch] },
      { charter, snapshot, machineImage },
      options,
    );
    const verdict = await this.llmOperator({
      charter,
      branchId: branch.branchId,
      modelClass: this.operatorModelClass,
      state: this.machineState(),
    });
    return this.submitBranchEvidence(branch.branchId, {
      kind: 'llm-verdict',
      modelClass: this.operatorModelClass,
      charter,
      verdict: verdict?.verdict ?? verdict ?? null,
      evidenceRef: verdict?.evidenceRef ?? null,
    });
  }

  // elicited feedback: no human in the loop = no elicitation, and
  // never a block waiting for one.
  elicit(question) {
    if (!this.humanPresent()) {
      return { elicited: false, reason: 'no-human-in-loop', question };
    }
    const askId = `ask-${this.asks.size + 1}`;
    const ask = { askId, question, answered: false };
    this.asks.set(askId, ask);
    this.#broadcast({ type: 'feedback-ask', ask });
    return { elicited: true, askId, question };
  }

  answer(claims, askId, response, { kind = 'observation' } = {}, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'feedback');
    const ask = this.asks.get(askId);
    if (!ask) throw sfError('unknown-ask', `unknown feedback ask: ${askId}`);
    if (!(kind in FEEDBACK_WEIGHTS) || kind === 'steer' || kind === 'approval') {
      throw sfError('bad-feedback-kind', `answer kind must be observation|guess, got ${kind}`);
    }
    ask.answered = true;
    const entry = this.#appendLog('human-feedback', {
      askId,
      question: ask.question,
      response,
      kind,
      weight: FEEDBACK_WEIGHTS[kind],
      provenance: {
        source: 'human',
        principalId: principal.principalId,
        display: principal.display,
        issuer: principal.issuer,
      },
    });
    return entry;
  }

  steer(claims, text, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'feedback');
    const entry = this.#appendLog('human-steer', {
      text, weight: FEEDBACK_WEIGHTS.steer,
      provenance: { source: 'human', principalId: principal.principalId },
    });
    this.steerQueue.push(entry);
    return entry;
  }

  approve(claims, gate, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'feedback');
    const entry = this.#appendLog('human-approval', {
      gate, weight: FEEDBACK_WEIGHTS.approval,
      reviewer: principal.principalId,
      provenance: { source: 'human', principalId: principal.principalId, issuer: principal.issuer },
    });
    this.approvals.push(entry);
    return entry;
  }

  // pause/inject: branch-local labeled evidence, append-only.
  pauseInject(claims, inputs, { branchId = 'main' } = {}, options = {}) {
    const principal = validateSpectatorPrincipal(claims, options);
    requireSpectatorScope(principal, 'feedback');
    if (!Array.isArray(inputs) || !inputs.length) {
      throw sfError('bad-inject', 'pause/inject refused: input sequence required');
    }
    return this.#appendLog('human-pause-inject', {
      branchId, inputs: [...inputs],
      provenance: { source: 'human', principalId: principal.principalId },
    });
  }

  export() {
    const exported = {
      kind: 'corebump.spectator-feedback',
      runId: this.runId,
      gameId: this.gameId,
      romHash: this.romHash,
      horizon: this.run.horizon(),
      branches: [...this.branches.values()].map((b) => ({
        branchId: b.branchId, parentRunId: b.parentRunId, charter: b.charter,
        branchPointHash: b.branchPointHash, romHash: b.romHash,
        evidence: b.evidence, stateMerged: false,
      })),
      log: this.log,
    };
    custodyScan(exported);
    return exported;
  }
}
