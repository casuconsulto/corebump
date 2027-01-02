// reactive machine core: growing script of work/thinking/sentinel
// hooks for llm exploration. definitions are tested against live
// context before commit; commit versions the per-game image,
// rollback restores a prior version. hooks run through a declared
// reads/effects api: undeclared access, network, and filesystem
// reach are refused by name and logged. honesty limit matches
// sandbox.js: capability facade in the same realm, not a vm isolate;
// ambient-global escape is a worker/iframe question, not claimed.
//
// budgets defaults are implementation choices (configurable):
// quanta, callbacks per human interval, hook fires, thinking tokens.

import { evaluateCondition, conditionReads, validateRead } from './tools.js';

export const REACTIVE_MACHINE_VERSION = 1;
export const HOOK_KINDS = Object.freeze(['work', 'thinking', 'sentinel']);
export const DEFAULT_BUDGETS = Object.freeze({
  maxQuanta: 216000,
  maxCallbacksPerInterval: 60,
  callbackIntervalMs: 60000,
  maxHookFires: 10000,
  maxThinkingTokens: 200000,
  noProgressQuanta: 600,
});
const REACTIVE_EFFECTS = Object.freeze([
  'input.inject', 'machine.poke', 'thinking.callback', 'sentinel.wait', 'log',
]);
const KIND_RANK = { work: 0, thinking: 1, sentinel: 2 };

function machineError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function custodyScan(value, path = 'image') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw machineError('custody', `custody: exported ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw machineError('custody', `custody: exported ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes/i.test(k)) {
        throw machineError('custody', `custody: exported ${path}.${k} is a raw byte field`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

export class ReactiveMachine {
  constructor({ gameId = 'unmapped', budgets = {}, onThinking = null, onAction = null,
    outputContract = null } = {}) {
    // output contract (oz 2027-01-02): when present, every trigger
    // produces tag/statement/effect/evidence/thinking output or a
    // named violation cascade. absent = legacy machine-core tests.
    this.outputContract = outputContract;
    this.gameId = gameId;
    this.budgets = { ...DEFAULT_BUDGETS, ...budgets };
    this.onThinking = onThinking;
    this.onAction = onAction;
    this.definitions = new Map();
    this.version = 0;
    this.history = [];
    this.log = [];
    this.paused = null;
    this.spent = { quanta: 0, callbacks: [], hookFires: 0, thinkingTokens: 0 };
    this.lastProgressKey = undefined;
    this.noProgressFor = 0;
    this.clock = { quantum: 0, humanMs: 0 };
    this.lastFired = new Map();
  }

  #record(kind, detail) {
    const entry = { kind, quantum: this.clock.quantum, humanMs: this.clock.humanMs, ...detail };
    this.log.push(entry);
    if (this.log.length > 4096) this.log.splice(0, this.log.length - 4096);
    return entry;
  }

  remainingBudget() {
    const now = this.clock.humanMs;
    const recent = this.spent.callbacks.filter((t) => now - t < this.budgets.callbackIntervalMs);
    return {
      quanta: this.budgets.maxQuanta - this.spent.quanta,
      callbacksThisInterval: this.budgets.maxCallbacksPerInterval - recent.length,
      hookFires: this.budgets.maxHookFires - this.spent.hookFires,
      thinkingTokens: this.budgets.maxThinkingTokens - this.spent.thinkingTokens,
    };
  }

  #validate(def) {
    if (!def?.name) throw machineError('bad-definition', 'definition needs a name');
    if (!HOOK_KINDS.includes(def.kind)) throw machineError('bad-definition', `unknown hook kind: ${def.kind}`);
    for (const read of def.reads ?? []) validateRead(read);
    for (const effect of def.effects ?? []) {
      if (!REACTIVE_EFFECTS.includes(effect)) throw machineError('bad-effect', `unknown declared effect: ${effect}`);
    }
    if (def.condition && typeof def.condition === 'object') conditionReads(def.condition);
    return Object.freeze({
      priority: 0, cooldownQuanta: 0, cooldownMs: 0, thinkingDegree: 'glance',
      reads: [], effects: [], entryState: null, confidence: null,
      author: 'llm', output: null,
      ...def,
      reads: Object.freeze([...(def.reads ?? [])]),
      effects: Object.freeze([...(def.effects ?? [])]),
      specificity: def.specificity ?? (def.condition ? conditionReads(def.condition).length : (def.reads?.length ?? 0)),
    });
  }

  // stage + test against context without committing. returns verdict.
  testDefinition(def, context = {}) {
    const staged = this.#validate(def);
    try {
      const matched = this.#matches(staged, context);
      return { ok: true, name: staged.name, matched, committed: false };
    } catch (error) {
      this.#record('definition-test-failed', { name: staged.name, code: error.code ?? 'error', message: error.message });
      return { ok: false, name: staged.name, matched: false, committed: false, code: error.code ?? 'error', message: error.message };
    }
  }

  commitDefinition(def, context = null) {
    if (context) {
      const verdict = this.testDefinition(def, context);
      if (!verdict.ok) throw machineError('definition-test-failed', `definition ${def.name} failed test: ${verdict.message}`);
    }
    let staged = this.#validate(def);
    if (this.outputContract) {
      // tag claimed once at commit: llm name or derived fallback,
      // author-namespaced, collision-versioned.
      const tag = this.outputContract.tagFor(staged);
      // recommitting with complete output fixes a blocked hook.
      if (staged.output) {
        this.outputContract.fixHook(staged.name, { ...staged.output, tag });
      }
      staged = Object.freeze({ ...staged, outputTag: tag });
    }
    this.history.push({ version: this.version, definitions: new Map(this.definitions) });
    this.definitions.set(staged.name, staged);
    this.version += 1;
    this.#record('definition-committed', { name: staged.name, hookKind: staged.kind, version: this.version });
    return { name: staged.name, version: this.version };
  }

  rollback(toVersion = null) {
    const target = toVersion ?? this.history.at(-1)?.version;
    const entry = [...this.history].reverse().find((h) => h.version === target);
    if (!entry) throw machineError('no-rollback', `no machine image version to roll back to: ${target}`);
    this.definitions = new Map(entry.definitions);
    this.version = entry.version;
    this.history = this.history.filter((h) => h.version < entry.version);
    this.#record('rollback', { version: this.version });
    return { version: this.version };
  }

  seedFromAtlas(entries = []) {
    let seeded = 0;
    for (const entry of entries) {
      if (!entry?.id) continue;
      this.commitDefinition({
        name: `seed:${entry.id}`,
        kind: 'thinking',
        condition: { kind: 'changed', namespace: 'atlas', path: entry.id },
        reads: [`atlas.${entry.id}`],
        effects: ['thinking.callback'],
        entryState: entry.state ?? 'unverified',
        confidence: entry.confidence ?? null,
        label: entry.state === 'verified' ? entry.id : `${entry.id} (${entry.state ?? 'unverified'})`,
      });
      seeded += 1;
    }
    return seeded;
  }

  #api(def, context) {
    const machine = this;
    const refuse = (what) => {
      machine.#record('sandbox-refusal', { name: def.name, what });
      throw machineError('sandbox-refusal', `hook ${def.name} refused: ${what} is not declared`);
    };
    return Object.freeze({
      read(namespaced) {
        validateRead(namespaced);
        if (!def.reads.includes(namespaced)) refuse(`read ${namespaced}`);
        const dot = namespaced.indexOf('.');
        const ns = namespaced.slice(0, dot); const path = namespaced.slice(dot + 1);
        if (ns === 'atlas') return context.atlasValues?.[path];
        if (ns === 'session') return context.session?.[path];
        return context.machineValues?.[path];
      },
      effect(name, payload = null) {
        if (!def.effects.includes(name)) refuse(`effect ${name}`);
        machine.#record('effect', { name: def.name, effect: name });
        return machine.onAction?.({ hook: def.name, effect: name, payload, clock: { ...machine.clock } });
      },
      network: Object.freeze({ fetch: () => refuse('network fetch') }),
      files: Object.freeze({ read: () => refuse('filesystem read'), write: () => refuse('filesystem write') }),
      budget: () => machine.remainingBudget(),
      clock: Object.freeze({ ...this.clock }),
    });
  }

  #matches(def, context) {
    if (typeof def.when === 'function') return Boolean(def.when(this.#api(def, context)));
    if (def.condition) {
      return evaluateCondition(def.condition, {
        machineState: context.machineState ?? {},
        atlasValues: context.atlasValues ?? {},
        session: { quantum: this.clock.quantum, ...(context.session ?? {}) },
        previous: context.previous ?? null,
      });
    }
    return def.kind === 'sentinel';
  }

  #fire(def, context, reason) {
    if (this.outputContract) {
      const draft = typeof def.output === 'function'
        ? def.output(context, reason)
        : { ...(def.output ?? {}) };
      draft.tag = def.outputTag ?? draft.tag;
      const gated = this.outputContract.trigger({
        hook: def.name, author: def.author ?? 'llm', draft,
        quantum: this.clock.quantum, humanMs: this.clock.humanMs,
        run: () => this.#execute(def, context, reason),
      });
      if (gated.paused) {
        this.paused = `output-contract:${def.name}`;
        return { fired: def.name, kind: def.kind, reason, paused: this.paused,
          violation: gated.violation, output: gated.entry };
      }
      return { fired: def.name, kind: def.kind, reason,
        blocked: gated.blocked ?? false, violation: gated.violation,
        output: gated.entry, ...(gated.result ?? {}) };
    }
    return this.#execute(def, context, reason);
  }

  #execute(def, context, reason) {
    this.spent.hookFires += 1;
    this.lastFired.set(def.name, { quantum: this.clock.quantum, humanMs: this.clock.humanMs });
    this.#record('hook-fired', { name: def.name, hookKind: def.kind, reason });
    try {
      if (typeof def.run === 'function') def.run(this.#api(def, context));
      else if (def.kind === 'thinking' || reason === 'no-progress') this.#thinking(def, reason);
      else if (def.kind === 'sentinel') this.#record('sentinel-wait', { name: def.name });
      else if (def.action) this.onAction?.({ hook: def.name, action: def.action, clock: { ...this.clock } });
    } catch (error) {
      this.#record('hook-error', { name: def.name, code: error.code ?? 'error', message: error.message });
      if (error.code === 'sandbox-refusal') return { fired: def.name, refused: true };
      throw error;
    }
    return { fired: def.name, kind: def.kind, reason };
  }

  #thinking(def, reason) {
    const tokens = { glance: 200, reflect: 1000, deep: 4000 }[def.thinkingDegree] ?? 200;
    this.spent.thinkingTokens += tokens;
    this.spent.callbacks.push(this.clock.humanMs);
    this.#record('thinking-callback', { name: def.name, degree: def.thinkingDegree, allowance: tokens, spentTokens: tokens, tokens, reason, budget: this.remainingBudget() });
    this.onThinking?.({ hook: def.name, degree: def.thinkingDegree, allowance: tokens, spentTokens: tokens, reason, clock: { ...this.clock }, budget: this.remainingBudget() });
  }

  #budgetPause() {
    const remaining = this.remainingBudget();
    for (const [key, value] of Object.entries(remaining)) {
      if (value <= 0) return `budget-exhausted:${key}`;
    }
    return null;
  }

  tick(context = {}) {
    if (this.paused) return { paused: this.paused, clock: { ...this.clock } };
    this.clock.quantum = context.quantum ?? (this.clock.quantum + 1);
    this.clock.humanMs = context.humanMs ?? this.clock.humanMs;
    this.spent.quanta += 1;

    const progressKey = context.progressKey;
    if (progressKey !== undefined && progressKey === this.lastProgressKey) this.noProgressFor += 1;
    else { this.noProgressFor = 0; this.lastProgressKey = progressKey; }

    const pause = this.#budgetPause();
    if (pause) {
      this.paused = pause;
      this.#record('paused', { reason: pause });
      return { paused: pause, clock: { ...this.clock }, budget: this.remainingBudget() };
    }

    const defs = [...this.definitions.values()]
      .filter((d) => !this.outputContract?.isBlocked(d.name))
      .filter((d) => { const last = this.lastFired.get(d.name) ?? { quantum: -Infinity, humanMs: -Infinity };
        return this.clock.quantum - last.quantum >= d.cooldownQuanta && this.clock.humanMs - last.humanMs >= d.cooldownMs; })
      .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]
        || b.priority - a.priority || b.specificity - a.specificity);

    const matched = [];
    for (const def of defs) {
      if (def.kind === 'sentinel') continue;
      try { if (this.#matches(def, context)) matched.push(def); }
      catch (error) { this.#record('hook-error', { name: def.name, code: error.code ?? 'error', message: error.message }); }
    }
    const work = matched.filter((d) => d.kind === 'work');
    if (work.length > 1 && work[0].priority === work[1].priority && work[0].specificity === work[1].specificity) {
      this.#record('conflict', { hooks: work.map((d) => d.name), resolution: work[0].name });
    }
    if (matched.length) return { ...this.#fire(matched[0], context, 'matched'), clock: { ...this.clock }, budget: this.remainingBudget() };

    if (this.noProgressFor >= this.budgets.noProgressQuanta) {
      const thinking = defs.find((d) => d.kind === 'thinking');
      this.noProgressFor = 0;
      if (thinking) return { ...this.#fire(thinking, context, 'no-progress'), clock: { ...this.clock } };
      if (this.outputContract) {
        const safety = defs.find((d) => d.name === 'safety-sentinel');
        if (safety) return { ...this.#fire(safety, context, 'no-progress'), clock: { ...this.clock } };
        return { fired: null, waiting: 'no llm hooks yet — machine waiting for llm direction', clock: { ...this.clock } };
      }
      this.#record('sentinel-wait', { name: 'default', reason: 'no-progress' });
      this.#thinking({ name: 'default-sentinel', thinkingDegree: 'glance' }, 'no-progress');
      return { fired: 'default-sentinel', kind: 'sentinel', reason: 'no-progress', clock: { ...this.clock } };
    }

    if (this.outputContract) {
      // no default sentinel/explore behavior: nothing matched and
      // no llm hook fired means wait, plainly, no log spam.
      return { fired: null, waiting: 'nothing matched — waiting for llm direction', clock: { ...this.clock } };
    }
    const sentinel = defs.find((d) => d.kind === 'sentinel');
    if (sentinel) return { ...this.#fire(sentinel, context, 'fallback'), clock: { ...this.clock } };
    this.#record('sentinel-wait', { name: 'default' });
    return { fired: 'default-sentinel', kind: 'sentinel', reason: 'fallback', clock: { ...this.clock } };
  }

  resume() { const was = this.paused; this.paused = null; this.#record('resumed', { was }); return was; }

  exportImage() {
    const image = {
      format: 'corebump-reactive-machine',
      version: this.version,
      gameId: this.gameId,
      budgets: { ...this.budgets },
      definitions: [...this.definitions.values()].map((d) => ({
        name: d.name, kind: d.kind, priority: d.priority,
        cooldownQuanta: d.cooldownQuanta, cooldownMs: d.cooldownMs,
        thinkingDegree: d.thinkingDegree, reads: [...d.reads], effects: [...d.effects],
        condition: d.condition ?? null, action: d.action ?? null,
        author: d.author ?? 'llm',
        output: d.output && typeof d.output === 'object' ? { ...d.output } : null,
        outputTag: d.outputTag ?? null,
        entryState: d.entryState, confidence: d.confidence, label: d.label ?? d.name,
        js: typeof d.when === 'function' || typeof d.run === 'function',
      })),
      log: this.log.map((e) => ({ ...e })),
    };
    custodyScan(image);
    return image;
  }

  static importImage(image, options = {}) {
    custodyScan(image);
    if (image?.format !== 'corebump-reactive-machine') throw machineError('bad-image', 'not a reactive machine image');
    const machine = new ReactiveMachine({ gameId: image.gameId, budgets: image.budgets, ...options });
    for (const def of image.definitions ?? []) machine.commitDefinition(def);
    machine.version = image.version ?? machine.version;
    return machine;
  }
}
