// hypothesis + atlas promotion: propose anything inside the machine,
// nothing enters atlas directly. one confirming test = provisional in
// run log, absent from atlas until post-run review. confidence
// accretes across different tests, not repetition. promotion records
// reviewer, gate checks, cited evidence — auditable, appealable.

export const ATTEMPT_METHODS = {
  correlation: 1,
  poke: 3,
  decisive: 6,
};

export function createHypothesisLedger({ runId, branchId = 'main' } = {}) {
  if (!runId) throw new Error('hypothesis ledger needs runId');
  return { runId, branchId, hypotheses: {}, log: [] };
}

export function proposeHypothesis(ledger, { id, claim, source = 'machine', branchId } = {}) {
  if (!id || !claim) throw new Error('hypothesis needs id and claim');
  if (ledger.hypotheses[id]) throw new Error(`hypothesis ${id} already proposed`);
  const h = {
    id, claim, source,
    branchId: branchId ?? ledger.branchId,
    state: 'unverified',
    attempts: [],
    inAtlas: false,
  };
  ledger.hypotheses[id] = h;
  ledger.log.push({ kind: 'propose', id, branchId: h.branchId, source });
  return h;
}

export function recordAttempt(ledger, id, { method, outcome, evidenceRef = null, branchId } = {}) {
  const h = ledger.hypotheses[id];
  if (!h) throw new Error(`unknown hypothesis ${id}`);
  if (!(method in ATTEMPT_METHODS)) throw new Error(`unknown attempt method ${method}`);
  if (!['confirm', 'fail', 'inconclusive'].includes(outcome)) throw new Error(`unknown attempt outcome ${outcome}`);
  const attempt = { method, outcome, evidenceRef, branchId: branchId ?? h.branchId };
  h.attempts.push(attempt);
  ledger.log.push({ kind: 'attempt', id, ...attempt });
  h.state = deriveState(h);
  return h;
}

// different tests accrete, repetition does not: score counts each
// confirming method once, failures subtract their method weight,
// inconclusive recorded with no weight.
export function confidenceScore(h) {
  const confirmed = new Set();
  let score = 0;
  for (const a of h.attempts) {
    if (a.outcome === 'confirm' && !confirmed.has(a.method)) {
      confirmed.add(a.method);
      score += ATTEMPT_METHODS[a.method];
    } else if (a.outcome === 'fail') {
      score -= ATTEMPT_METHODS[a.method];
    }
  }
  return score;
}

export function deriveState(h) {
  const confirms = h.attempts.filter((a) => a.outcome === 'confirm');
  if (!confirms.length) return 'unverified';
  if (confidenceScore(h) <= 0) return 'contested';
  return 'provisional';
}

// consumer prior weight by entry state: analyzer/machine priors use
// provisional, procedures provisional-plus, bundled/public verified
// only (enforced at atlas gate, not here).
export function priorWeight(h, consumer = 'analyzer') {
  if (h.state !== 'provisional') return 0;
  const score = confidenceScore(h);
  if (consumer === 'procedure') return score >= ATTEMPT_METHODS.poke ? score : 0;
  return score;
}

// post-run review: reads run history against recorded evidence.
// gate checks: provisional state, observe evidence, poke evidence
// for bundled. promoted and refused both get a full record.
export function reviewPromotion(ledger, id, {
  reviewer,
  targetLayer = 'registry',
  observeEvidence = null,
  pokeEvidence = null,
} = {}) {
  const h = ledger.hypotheses[id];
  if (!h) throw new Error(`unknown hypothesis ${id}`);
  if (!reviewer) throw new Error('promotion review needs reviewer identity');
  const gateChecks = [
    { gate: 'provisional', pass: h.state === 'provisional', detail: `state ${h.state}` },
    { gate: 'observe', pass: !!observeEvidence?.pass, detail: observeEvidence ? 'observe evidence cited' : 'no observe evidence' },
    {
      gate: 'poke-for-bundled',
      pass: targetLayer !== 'bundled' || !!pokeEvidence?.pass,
      detail: targetLayer === 'bundled'
        ? (pokeEvidence?.pass ? 'poke evidence cited' : 'bundled requires observe+poke')
        : 'not bundled, observe-only labeled read-verified',
    },
    { gate: 'no-unanswered-failure', pass: confidenceScore(h) > 0, detail: `score ${confidenceScore(h)}` },
  ];
  const promoted = gateChecks.every((g) => g.pass);
  const record = {
    kind: 'corebump.promotion-record',
    hypothesisId: id,
    runId: ledger.runId,
    branchId: h.branchId,
    reviewer,
    targetLayer,
    promoted,
    status: promoted
      ? (pokeEvidence?.pass ? 'observe-and-poke' : 'read-verified')
      : 'refused',
    gateChecks,
    evidenceCited: {
      attempts: h.attempts.map((a) => ({ ...a })),
      observe: observeEvidence,
      poke: pokeEvidence,
    },
    confidenceScore: confidenceScore(h),
    appealable: true,
  };
  ledger.log.push({ kind: 'review', id, reviewer, promoted, status: record.status });
  if (promoted) h.inAtlas = true;
  return record;
}

export function exportHypothesisLedger(ledger) {
  const out = {
    kind: 'corebump.hypothesis-ledger',
    runId: ledger.runId,
    branchId: ledger.branchId,
    hypotheses: Object.values(ledger.hypotheses).map((h) => ({
      ...h, attempts: h.attempts.map((a) => ({ ...a })),
    })),
    log: ledger.log.map((e) => ({ ...e })),
  };
  const text = JSON.stringify(out);
  if (/[A-Za-z0-9+/]{200,}={0,2}/.test(text)) {
    throw new Error('custody: ledger export contains long base64-like payload');
  }
  return out;
}
