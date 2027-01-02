// reactive input, procedures, events: compact raw sequences,
// per-game timing profiles, transition-predicate events as
// atlas-encoded claims, ensure/press/wait procedures with named
// failure kind. exploration starts with no notion of any event for
// an unmapped game; events are earned unverified -> provisional ->
// verified through the attempt ledger. timing failures record
// against the timing profile, never as failed verification attempts
// against atlas/event claims.

import { evaluateCondition, conditionReads } from './tools.js';

export const INPUT_PROCEDURES_VERSION = 1;
export const FAILURE_KINDS = Object.freeze(['timing', 'predicate', 'timeout', 'unknown']);
export const EVENT_ENTRY_STATES = Object.freeze(['unverified', 'provisional', 'verified', 'refuted']);

function procError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function custodyScan(value, path = 'export') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw procError('custody', `custody: exported ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw procError('custody', `custody: exported ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes/i.test(k)) {
        throw procError('custody', `custody: exported ${path}.${k} is a raw byte field`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

// ---- raw sequences --------------------------------------------------
// `up up leftx3 a`, chords `a+b`, explicit idle `wait:12`.
// repeat suffix xN repeats the token; fields validated when a
// declared set is supplied, refused by name otherwise unknown.
export function parseRawSequence(text, { declaredFields = null } = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    throw procError('bad-sequence', 'raw sequence needs non-empty text');
  }
  const declared = declaredFields ? new Set(declaredFields) : null;
  const tokens = [];
  for (const raw of text.trim().split(/\s+/)) {
    const wait = raw.match(/^wait:(\d+)$/);
    if (wait) {
      tokens.push({ kind: 'wait', quanta: Number(wait[1]) });
      continue;
    }
    const match = raw.match(/^([a-z0-9.]+?(?:\+[a-z0-9.]+?)*)(?:x(\d+))?$/i);
    if (!match) throw procError('bad-sequence', `unparseable sequence token: ${raw}`);
    const fields = match[1].split('+').map((f) => f.toLowerCase());
    if (declared) {
      for (const field of fields) {
        if (!declared.has(field)) {
          throw procError('undeclared-input', `input field not declared by this core: ${field}`);
        }
      }
    }
    const repeat = match[2] ? Number(match[2]) : 1;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10000) {
      throw procError('bad-sequence', `repeat count out of range in token: ${raw}`);
    }
    for (let i = 0; i < repeat; i += 1) tokens.push({ kind: 'press', fields });
  }
  return Object.freeze(tokens);
}

// ---- timing profiles -------------------------------------------------
// atlas-adjacent, verified by play. defaults are implementation
// choices, labeled as such on the profile.
export function createTimingProfile({ gameId = 'unmapped', holdQuanta = 4, gapQuanta = 4 } = {}) {
  for (const [name, value] of [['holdQuanta', holdQuanta], ['gapQuanta', gapQuanta]]) {
    if (!Number.isInteger(value) || value < 0 || value > 100000) {
      throw procError('bad-profile', `${name} must be an integer 0..100000, got ${value}`);
    }
  }
  return {
    gameId, holdQuanta, gapQuanta,
    defaultsLabeled: 'implementation choice, verified by play',
    entryState: 'unverified',
    attempts: [], failures: [],
  };
}

export function recordTimingOutcome(profile, { ok, detail = null, quantum = null }) {
  const entry = { ok: Boolean(ok), detail, quantum };
  profile.attempts.push(entry);
  if (!ok) profile.failures.push(entry);
  if (ok && profile.entryState === 'unverified') profile.entryState = 'provisional';
  return entry;
}

// expand a raw sequence into timed steps. hybrid timing: profile
// hold/gap by default; a known wait-until event overrides the gap
// after each press (discovery graduates timing to events).
export function expandSequence(tokens, profile, { waitUntilEvent = null, waitTimeoutQuanta = 600 } = {}) {
  const steps = [];
  tokens.forEach((token, index) => {
    if (token.kind === 'wait') {
      steps.push({ kind: 'wait', quanta: token.quanta });
      return;
    }
    steps.push({ kind: 'press', fields: token.fields, quanta: Math.max(1, profile.holdQuanta) });
    const last = index === tokens.length - 1;
    if (!last && waitUntilEvent) {
      steps.push({ kind: 'wait-until', eventId: waitUntilEvent, withinQuanta: waitTimeoutQuanta, override: 'event' });
    } else if (!last && profile.gapQuanta > 0) {
      steps.push({ kind: 'wait', quanta: profile.gapQuanta });
    }
  });
  return steps;
}

// ---- events -----------------------------------------------------------
// transition predicates over atlas/analyzer values. registry starts
// empty: no notion of any event until one is proposed as a claim.
export function createEventRegistry() {
  const events = new Map();
  return {
    size: () => events.size,
    list: () => [...events.values()].map((e) => ({ ...e, attempts: [...e.attempts] })),
    get: (id) => events.get(id) ?? null,
    propose({ id, label = id, condition, source = 'exploration' }) {
      if (!id) throw procError('bad-event', 'event needs an id');
      if (events.has(id)) throw procError('bad-event', `event already proposed: ${id}`);
      if (!condition || typeof condition !== 'object') {
        throw procError('bad-event', `event ${id} needs a transition condition`);
      }
      conditionReads(condition);
      const event = {
        id, label, condition, source,
        entryState: 'unverified', attempts: [],
      };
      events.set(id, event);
      return event;
    },
    // attempt ledger: success earns provisional; verified only via
    // explicit promotion gate (post-run review), never inline.
    recordAttempt(id, { outcome, method = 'observe', detail = null }) {
      const event = events.get(id);
      if (!event) throw procError('unknown-event', `no event: ${id}`);
      if (!['success', 'failure', 'inconclusive'].includes(outcome)) {
        throw procError('bad-attempt', `unknown attempt outcome: ${outcome}`);
      }
      const entry = { outcome, method, detail };
      event.attempts.push(entry);
      if (outcome === 'success' && event.entryState === 'unverified') {
        event.entryState = 'provisional';
      }
      return entry;
    },
    promote(id, { reviewer, gate }) {
      const event = events.get(id);
      if (!event) throw procError('unknown-event', `no event: ${id}`);
      if (!reviewer || !gate) {
        throw procError('bad-promotion', 'promotion needs reviewer and gate recorded');
      }
      if (!event.attempts.some((a) => a.outcome === 'success')) {
        throw procError('bad-promotion', `event ${id} has no successful attempt to promote on`);
      }
      event.entryState = 'verified';
      event.promotion = { reviewer, gate };
      return event;
    },
  };
}

// transition: condition false in previous context, true now.
export function evaluateEventTransition(event, previousContext, context) {
  const now = evaluateCondition(event.condition, { ...context, previous: previousContext });
  if (!now) return false;
  if (!previousContext) return true;
  const before = evaluateCondition(event.condition, { ...previousContext, previous: null });
  return !before;
}

// ---- procedures --------------------------------------------------------
// ensure/press/wait composition; shape is a vibe formalized here,
// not literal required syntax for authors.
export function procedure(name) {
  if (!name) throw procError('bad-procedure', 'procedure needs a name');
  const steps = [];
  const builder = {
    ensure(condition, label = null) { steps.push({ kind: 'ensure', condition, label }); return builder; },
    press(sequence, options = {}) { steps.push({ kind: 'press', sequence, ...options }); return builder; },
    wait(quanta) { steps.push({ kind: 'wait', quanta }); return builder; },
    waitUntil(eventId, withinQuanta = 600) {
      steps.push({ kind: 'wait-until', eventId, withinQuanta }); return builder;
    },
    build() { return Object.freeze({ name, steps: Object.freeze([...steps]) }); },
  };
  return builder;
}

function stateSummary(host) {
  try {
    const context = host.context();
    return {
      quantum: context.session?.quantum ?? host.quantum?.() ?? null,
      atlasValues: { ...(context.atlasValues ?? {}) },
      session: { ...(context.session ?? {}) },
    };
  } catch {
    return { quantum: host.quantum?.() ?? null, atlasValues: {}, session: {} };
  }
}

function failure(kind, message, host, stepIndex, extra = {}) {
  return procError('procedure-failed', message, {
    failureKind: kind, stepIndex, state: stateSummary(host), ...extra,
  });
}

// host: { press(fields, quanta), idle(quanta), context(), quantum() }
// press step options: expectEvent + withinQuanta turns a missed
// transition into a timing failure recorded on the profile; the
// event claim ledger is not polluted. wait-until timeout is its own
// kind. ensure false is predicate. host throw is unknown.
export function runProcedure(proc, host, { profile = createTimingProfile(), events = createEventRegistry(), declaredFields = null } = {}) {
  const log = [];
  let previousContext = null;
  const observe = () => {
    const context = host.context();
    const prev = previousContext;
    previousContext = context;
    return { context, prev };
  };
  const waitForEvent = (eventId, withinQuanta, stepIndex, kindOnMiss) => {
    const event = events.get(eventId);
    if (!event) throw failure('unknown', `procedure ${proc.name}: no such event: ${eventId}`, host, stepIndex);
    for (let waited = 0; waited <= withinQuanta; waited += 1) {
      const { context, prev } = observe();
      if (evaluateEventTransition(event, prev, context)) return waited;
      if (waited < withinQuanta) host.idle(1);
    }
    if (kindOnMiss === 'timing') {
      recordTimingOutcome(profile, {
        ok: false, quantum: stateSummary(host).quantum,
        detail: `expected event ${eventId} within ${withinQuanta} quanta after press`,
      });
      throw failure('timing',
        `procedure ${proc.name}: timing failure, event ${eventId} not observed within ${withinQuanta} quanta`,
        host, stepIndex, { eventId });
    }
    throw failure('timeout',
      `procedure ${proc.name}: wait-until ${eventId} timed out after ${withinQuanta} quanta`,
      host, stepIndex, { eventId });
  };

  proc.steps.forEach((step, stepIndex) => {
    try {
      if (step.kind === 'ensure') {
        const { context, prev } = observe();
        if (!evaluateCondition(step.condition, { ...context, previous: prev })) {
          throw failure('predicate',
            `procedure ${proc.name}: ensure failed${step.label ? ` (${step.label})` : ''}`,
            host, stepIndex);
        }
        log.push({ stepIndex, kind: 'ensure', ok: true });
      } else if (step.kind === 'wait') {
        host.idle(step.quanta);
        observe();
        log.push({ stepIndex, kind: 'wait', quanta: step.quanta });
      } else if (step.kind === 'wait-until') {
        const waited = waitForEvent(step.eventId, step.withinQuanta, stepIndex, 'timeout');
        log.push({ stepIndex, kind: 'wait-until', eventId: step.eventId, waited });
      } else if (step.kind === 'press') {
        const tokens = typeof step.sequence === 'string'
          ? parseRawSequence(step.sequence, { declaredFields })
          : step.sequence;
        const expanded = expandSequence(tokens, profile, {
          waitUntilEvent: step.waitUntilEvent ?? null,
          waitTimeoutQuanta: step.withinQuanta ?? 600,
        });
        for (const sub of expanded) {
          if (sub.kind === 'press') host.press(sub.fields, sub.quanta);
          else if (sub.kind === 'wait') host.idle(sub.quanta);
          else if (sub.kind === 'wait-until') waitForEvent(sub.eventId, sub.withinQuanta, stepIndex, 'timeout');
          observe();
        }
        if (step.expectEvent) {
          const waited = waitForEvent(step.expectEvent, step.withinQuanta ?? 600, stepIndex, 'timing');
          recordTimingOutcome(profile, { ok: true, detail: `event ${step.expectEvent} after press`, quantum: stateSummary(host).quantum });
          log.push({ stepIndex, kind: 'press', sequence: step.sequence, expectEvent: step.expectEvent, waited });
        } else {
          log.push({ stepIndex, kind: 'press', sequence: step.sequence });
        }
      } else {
        throw failure('unknown', `procedure ${proc.name}: unknown step kind: ${step.kind}`, host, stepIndex);
      }
    } catch (error) {
      if (error.code === 'procedure-failed') throw error;
      throw failure('unknown', `procedure ${proc.name}: ${error.message}`, host, stepIndex, { cause: error.code ?? 'error' });
    }
  });
  return { name: proc.name, ok: true, log, state: stateSummary(host) };
}

// ---- export -------------------------------------------------------------
export function exportProcedures({ procedures = [], profiles = [], events = null } = {}) {
  const pack = {
    version: INPUT_PROCEDURES_VERSION,
    procedures: procedures.map((p) => ({ name: p.name, steps: p.steps })),
    profiles: profiles.map((p) => ({ ...p })),
    events: events ? events.list() : [],
  };
  custodyScan(pack);
  return pack;
}
