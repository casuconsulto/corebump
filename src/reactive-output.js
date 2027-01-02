// reactive output contract: what the machine does and outputs is
// decided by the llm operating it, not tacitus defaults. every
// trigger produces a corresponding output: tag, plain statement,
// effect, evidence, thinking excerpt where available. missing a
// required field is a named violation with a cascade (oz seq
// 2027-01-02): first pauses + human invited decide/abstain, next
// logged + runs + llm notified, next blocks hook until fixed with
// human override/input/steer. only tacitus-authored behavior is
// the safety sentinel, labeled tacitus in its output.

export const OUTPUT_AUTHORS = Object.freeze(['llm', 'tacitus', 'human']);
export const REQUIRED_OUTPUT_FIELDS = Object.freeze([
  'tag', 'statement', 'effect', 'evidence',
]);

function outError(code, message) {
  const e = new Error(message); e.code = code; return e;
}

export function slugTag(value) {
  return String(value ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

// derived fallback tag from predicate structure: condition kind +
// path, else first declared read, else hook name. deterministic,
// so the same predicate derives the same tag every run.
export function deriveTag(def = {}) {
  const c = def.condition;
  if (c && typeof c === 'object') {
    const path = c.path ?? c.namespaced ?? c.id ?? '';
    const derived = slugTag(`${c.kind ?? 'condition'} ${c.namespace ?? ''} ${path}`);
    if (derived) return derived;
  }
  if (def.reads?.length) return slugTag(`reads ${def.reads[0]}`);
  return slugTag(def.name ?? 'trigger') || 'trigger';
}

// tag registry: author namespace + collision versioning. claiming
// the same tag for the same owner is stable; a different owner
// gets tag.v2, v3... never silent reuse.
export class TagRegistry {
  constructor() { this.claims = new Map(); } // tag -> ownerKey

  claim({ name = null, author = 'llm', def = null, ownerKey = null } = {}) {
    if (!OUTPUT_AUTHORS.includes(author)) {
      throw outError('bad-author', `unknown output author: ${author}`);
    }
    const base = slugTag(name) || deriveTag(def ?? {});
    const owner = ownerKey ?? def?.name ?? base;
    let tag = `${author}:${base}`;
    let version = 1;
    while (this.claims.has(tag) && this.claims.get(tag) !== owner) {
      version += 1;
      tag = `${author}:${base}.v${version}`;
    }
    this.claims.set(tag, owner);
    return tag;
  }
}

function evidencePresent(evidence) {
  if (evidence == null) return false;
  if (typeof evidence === 'string') return evidence.trim().length > 0;
  if (Array.isArray(evidence)) return evidence.length > 0;
  if (typeof evidence === 'object') return Object.keys(evidence).length > 0;
  return true;
}

// validate one output draft. thinking is required only where
// available, so it is never a missing field. returns missing[].
export function validateOutput(output = {}) {
  const missing = [];
  if (!slugTag(String(output.tag ?? '').split(':').at(-1))) missing.push('tag');
  if (!String(output.statement ?? '').trim()) missing.push('statement');
  if (!String(output.effect ?? '').trim()) missing.push('effect');
  if (!evidencePresent(output.evidence)) missing.push('evidence');
  return { ok: missing.length === 0, missing };
}

export function plainOutputLabel(entry) {
  const parts = [`[${entry.tag}] ${entry.statement}`];
  if (entry.effect) parts.push(`effect: ${entry.effect}`);
  if (entry.thinking) parts.push(`💭 ${entry.thinking}`);
  if (entry.violation) {
    parts.push(`⚠ output contract violation #${entry.violation.count} `
      + `(${entry.violation.stage}): missing ${entry.violation.missing.join(', ')}`);
  }
  return parts.join(' · ');
}

// contract state per hook: violation count drives the cascade.
// stage 1 pause+invite, stage 2 log+run+notify, stage 3+ block.
export class OutputContract {
  constructor({ onOutput = null, onViolation = null } = {}) {
    this.onOutput = onOutput;
    this.onViolation = onViolation;
    this.tags = new TagRegistry();
    this.outputs = [];
    this.violations = new Map(); // hook -> count
    this.blocked = new Set();
    this.awaitingHuman = null; // {hook, missing, draft, run}
    this.llmNotices = [];
    this.seq = 0;
  }

  // resolve + claim the tag for a hook definition. llm name wins,
  // derived fallback otherwise; author namespaces it.
  tagFor(def = {}) {
    return this.tags.claim({
      name: def.output?.tag ?? def.outputTag ?? null,
      author: def.author ?? 'llm',
      def,
      ownerKey: def.name,
    });
  }

  isBlocked(hook) { return this.blocked.has(hook); }
  violationCount(hook) { return this.violations.get(hook) ?? 0; }

  // gate one trigger. draft is the output the hook declares for
  // this firing; run() executes the effect. returns
  // {ran, paused, blocked, entry, violation}.
  trigger({ hook, author = 'llm', draft = {}, quantum = 0, humanMs = 0, run = null } = {}) {
    if (this.blocked.has(hook)) {
      const entry = this.#record({
        hook, author, quantum, humanMs, blocked: true,
        tag: draft.tag ?? `${author}:${slugTag(hook)}`,
        statement: `hook ${hook} is blocked: output contract still unfixed`,
        effect: 'nothing ran; human can override, provide input, or steer',
        evidence: { violations: this.violationCount(hook) },
        thinking: draft.thinking ?? null,
      });
      return { ran: false, blocked: true, entry, violation: null };
    }
    const { ok, missing } = validateOutput(draft);
    if (ok) {
      const result = run ? run() : null;
      const entry = this.#record({ hook, author, quantum, humanMs, ...draft });
      return { ran: true, entry, violation: null, result };
    }
    const count = this.violationCount(hook) + 1;
    this.violations.set(hook, count);
    if (count === 1) {
      // stage 1: pause, effect held, human invited decide/abstain.
      this.awaitingHuman = { hook, author, missing, draft, quantum, humanMs, run };
      const entry = this.#record({
        hook, author, quantum, humanMs, ...draft,
        tag: draft.tag ?? `${author}:${slugTag(hook)}`,
        statement: draft.statement
          || `machine paused: hook ${hook} fired without a complete output`,
        effect: 'paused — human invited to decide or abstain',
        evidence: draft.evidence ?? { missing },
        violation: { count, stage: 'pause-invite-human', missing },
      });
      this.onViolation?.(entry);
      return { ran: false, paused: true, entry, violation: entry.violation };
    }
    if (count === 2) {
      // stage 2: logged, trigger runs, llm notified next call.
      const result = run ? run() : null;
      const entry = this.#record({
        hook, author, quantum, humanMs, ...draft,
        tag: draft.tag ?? `${author}:${slugTag(hook)}`,
        statement: draft.statement || `hook ${hook} fired with incomplete output`,
        effect: draft.effect || 'trigger ran (effect undeclared)',
        evidence: draft.evidence ?? { missing },
        violation: { count, stage: 'log-run-notify-llm', missing },
      });
      this.llmNotices.push({
        hook, missing, count,
        note: `output contract violation on hook ${hook}: missing `
          + `${missing.join(', ')}. fix the hook output; next violation blocks it.`,
      });
      this.onViolation?.(entry);
      return { ran: true, entry, violation: entry.violation, result };
    }
    // stage 3+: block hook until fixed.
    this.blocked.add(hook);
    const entry = this.#record({
      hook, author, quantum, humanMs, ...draft,
      tag: draft.tag ?? `${author}:${slugTag(hook)}`,
      statement: draft.statement || `hook ${hook} blocked: output contract unfixed`,
      effect: 'hook blocked until output is fixed; human can override, provide input, or steer',
      evidence: draft.evidence ?? { missing },
      violation: { count, stage: 'block-hook', missing },
    });
    this.llmNotices.push({
      hook, missing, count,
      note: `hook ${hook} blocked: output contract missing ${missing.join(', ')}. `
        + 'recommit the hook with complete output to unblock.',
    });
    this.onViolation?.(entry);
    return { ran: false, blocked: true, entry, violation: entry.violation };
  }

  // human answers the stage-1 pause (or overrides a block):
  // abstain discards held effect, override/run executes it,
  // steer records human input for the llm and resumes.
  humanDecide(decision, { text = null, quantum = 0, humanMs = 0 } = {}) {
    if (!['abstain', 'override', 'run', 'steer'].includes(decision)) {
      throw outError('bad-decision', `unknown human decision: ${decision}`);
    }
    const held = this.awaitingHuman;
    if (!held && decision !== 'override') {
      return { decided: false, reason: 'no violation awaiting human decision' };
    }
    let ran = false;
    if (held && (decision === 'override' || decision === 'run')) {
      held.run?.(); ran = true;
    }
    if (decision === 'override') {
      for (const hook of [...this.blocked]) this.blocked.delete(hook);
    }
    if (decision === 'steer' && text) {
      this.llmNotices.push({ hook: held?.hook ?? null, note: `human steer on violation: ${text}` });
    }
    const entry = this.#record({
      hook: held?.hook ?? 'human-override', author: 'human', quantum, humanMs,
      tag: `human:violation-${decision}`,
      statement: held
        ? `human ${decision === 'abstain' ? 'abstained on' : 'decided'} the paused ${held.hook} output violation`
        : 'human overrode blocked hook(s)',
      effect: ran ? 'held trigger ran' : 'machine resumed',
      evidence: { decision, missing: held?.missing ?? [] },
      thinking: text,
    });
    this.awaitingHuman = null;
    return { decided: true, decision, ran, entry };
  }

  // llm (or human) recommits a hook with complete output: clears
  // block + violation count for that hook. incomplete fix refused.
  fixHook(hook, output = {}) {
    const { ok, missing } = validateOutput(output);
    if (!ok) return { fixed: false, missing };
    this.blocked.delete(hook);
    this.violations.delete(hook);
    if (this.awaitingHuman?.hook === hook) this.awaitingHuman = null;
    return { fixed: true, hook };
  }

  drainLlmNotices() {
    const out = [...this.llmNotices];
    this.llmNotices = [];
    return out;
  }

  // evidence-bearing outputs as atlas candidates, unverified.
  // nothing is promoted here; existing gates decide post-run.
  atlasCandidates() {
    return this.outputs
      .filter((e) => evidencePresent(e.evidence) && !e.violation && !e.blocked)
      .map((e) => ({
        id: e.tag, summary: e.statement, entryState: 'unverified',
        evidence: e.evidence, provenance: `reactive-output:${e.author}`,
        attempts: [],
      }));
  }

  #record(entry) {
    const stored = {
      seq: this.seq += 1,
      kind: 'corebump.reactive-output',
      thinking: null,
      ...entry,
    };
    stored.label = plainOutputLabel(stored);
    this.outputs.push(stored);
    if (this.outputs.length > 1024) {
      this.outputs.splice(0, this.outputs.length - 1024);
    }
    this.onOutput?.(stored);
    return stored;
  }
}

// the one tacitus-authored definition: safety sentinel. fires on
// budget/no-progress danger only, output complete + labeled.
export function safetySentinelDefinition() {
  return {
    name: 'safety-sentinel', kind: 'sentinel', author: 'tacitus',
    priority: 0, cooldownQuanta: 600, reads: [], effects: ['sentinel.wait'],
    output: {
      tag: 'safety-sentinel',
      statement: 'safety sentinel (tacitus): machine paused itself before wasting budget or spinning without progress',
      effect: 'paused and waiting for llm or human direction',
      evidence: { reason: 'safety' },
    },
  };
}
