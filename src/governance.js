// governance (slice 5): rules decide, humans only on appeal,
// appeals act as precedent, every decision publicly logged. legal
// system as prior art (oz, 2027-01-01): statutes are the published
// versioned rules below, prospective only; case law is appeal
// decisions, binding with reproducible evidence, persuasive without;
// burden on the challenger; jurisdiction is the canonical registry
// only — forks are other jurisdictions, artifacts stay portable,
// exit is the check on authority. maintainer council starts as
// oz + tacitus.

export const GOVERNANCE_API_VERSION = 1;
export const GOVERNANCE_RULES_VERSION = 1;
export const CANONICAL_JURISDICTION = 'corebump.canonical-registry';
export const MAINTAINER_COUNCIL = Object.freeze(['oz', 'tacitus']);

export const GOVERNANCE_RULES = Object.freeze([
  Object.freeze({
    id: 'listing.immediate-unreviewed',
    text: 'a registry submission lists immediately labeled unreviewed; there is no queue delay. deterministic heuristics and llm high-severity flags are the only pre-listing hold.',
  }),
  Object.freeze({
    id: 'triage.flags-only',
    text: 'llm triage flags, never approves. approval, rejection, and hold release are human decisions.',
  }),
  Object.freeze({
    id: 'permissions.default-deny',
    text: 'plugins run default-deny; grants never exceed declaration; rom.read and rom.export are separate grants; network requires declared hosts.',
  }),
  Object.freeze({
    id: 'api.security-floor',
    text: 'per-capability api pins below the security-fix floor are refused; a security fix cannot be pinned away.',
  }),
  Object.freeze({
    id: 'accuracy.honest-tier',
    text: 'accuracy tiers are derived from per-area evidence, weakest area wins; inflating a tier is a listing violation.',
  }),
  Object.freeze({
    id: 'provenance.labeled',
    text: 'clean-room regime is labeled per core (two-team, self-attested, reviewed, undisclosed); undisclosed is allowed and displayed, never hidden.',
  }),
  Object.freeze({
    id: 'appeal.precedent',
    text: 'rules decide first; humans decide appeals. an appeal decision is binding precedent with reproducible evidence, persuasive without. facts are distinguished when precedent is not followed.',
  }),
  Object.freeze({
    id: 'decisions.public-log',
    text: 'every governance and registry decision is publicly logged with rule, actor, and evidence pointers.',
  }),
  Object.freeze({
    id: 'jurisdiction.canonical-only',
    text: 'governance binds the canonical registry only. forks are other jurisdictions; manifests, data packs, and artifacts remain portable.',
  }),
]);

function governanceError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function governanceRule(ruleId) {
  return GOVERNANCE_RULES.find((rule) => rule.id === ruleId) ?? null;
}

// append-only public decision log. entries are frozen; export is the
// public record (plain json). sequence numbers are the citation form.
export class DecisionLog {
  constructor({ jurisdiction = CANONICAL_JURISDICTION } = {}) {
    this.jurisdiction = jurisdiction;
    this.entries = [];
  }

  record({ kind, subject, decision, actor, rule = null, evidence = null, note = null }) {
    if (!kind || !subject || !decision || !actor) {
      throw governanceError('bad-decision', 'decision log entry needs kind, subject, decision, actor');
    }
    if (rule !== null && governanceRule(rule) === null) {
      throw governanceError('unknown-rule', `decision cites unknown governance rule: ${rule}`);
    }
    const entry = Object.freeze({
      seq: this.entries.length + 1,
      jurisdiction: this.jurisdiction,
      rulesVersion: GOVERNANCE_RULES_VERSION,
      kind,
      subject,
      decision,
      actor,
      rule,
      evidence,
      note,
    });
    this.entries.push(entry);
    return entry;
  }

  exportPublicLog() {
    return {
      jurisdiction: this.jurisdiction,
      rulesVersion: GOVERNANCE_RULES_VERSION,
      council: [...MAINTAINER_COUNCIL],
      rules: GOVERNANCE_RULES.map((rule) => ({ ...rule })),
      decisions: this.entries.map((entry) => ({ ...entry })),
    };
  }
}

// precedent strength: binding only with reproducible evidence
// (a scenario/test/artifact a third party can re-run), persuasive
// without. this is a function, not a vibe.
export function precedentStrength(decision) {
  const evidence = decision?.evidence;
  const reproducible = Boolean(
    evidence
    && typeof evidence === 'object'
    && evidence.reproducible === true
    && typeof evidence.artifact === 'string'
    && evidence.artifact.length > 0,
  );
  return reproducible ? 'binding' : 'persuasive';
}

// appeal: a human council member decides; the decision enters the
// public log as precedent with its strength computed from evidence.
// non-council humans may bring appeals; they do not decide them.
export function decideAppeal(log, {
  subject,
  appellant,
  decider,
  decision,
  rule = 'appeal.precedent',
  evidence = null,
  distinguishes = null,
  note = null,
}) {
  if (!MAINTAINER_COUNCIL.includes(decider)) {
    throw governanceError(
      'not-council',
      `appeals are decided by the maintainer council (${MAINTAINER_COUNCIL.join(', ')}); ${decider} may appeal, not decide`,
    );
  }
  if (!appellant || !subject || !decision) {
    throw governanceError('bad-appeal', 'appeal needs subject, appellant, decision');
  }
  const entry = log.record({
    kind: 'appeal',
    subject,
    decision,
    actor: decider,
    rule,
    evidence,
    note: note ?? `appeal by ${appellant}${distinguishes ? `; distinguishes ${distinguishes}` : ''}`,
  });
  return { entry, precedent: precedentStrength(entry) };
}

// does a precedent bind a later case? binding precedent on the same
// rule+subject-kind binds unless the later decision distinguishes
// its facts in the log; persuasive precedent never binds.
export function precedentBinds(entry, { rule, distinguished = false } = {}) {
  if (precedentStrength(entry) !== 'binding') return false;
  if (rule && entry.rule !== rule) return false;
  return !distinguished;
}

export function assertJurisdiction(jurisdiction) {
  if (jurisdiction !== CANONICAL_JURISDICTION) {
    throw governanceError(
      'outside-jurisdiction',
      `governance binds ${CANONICAL_JURISDICTION} only; ${jurisdiction} is another jurisdiction (fork freely, artifacts are portable)`,
    );
  }
  return jurisdiction;
}
