// reactive reverse callbacks: the tool calls the llm. yields on
// events, checkpoints, assertions, budgets, surprise, explicit ask;
// scenario breakpoints into observation and resume. payload is tiered
// working memory, bounded per tier; truncation labeled with drill-
// down paths, never silent. summary/changed-only by default, screen
// only verification or sparse analysis. caps are implementation
// choices, configurable. nothing enters atlas during a run: atlas
// tools propose/verify-record only, promotion is post-run.

export const CALLBACK_REASONS = Object.freeze([
  'event', 'checkpoint', 'assertion', 'budget', 'surprise', 'ask',
]);
// implementation choices, configurable per session
export const DEFAULT_PAYLOAD_CAPS = Object.freeze({
  diff: 40, analyzer: 20, atlas: 40, hooks: 40, hypotheses: 20,
  inputs: 20, guide: 10, totalChars: 24000,
});

function cbError(code, message) {
  const e = new Error(message); e.code = code; return e;
}

function custodyScan(value, path = 'payload') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw cbError('custody', `custody: exported ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw cbError('custody', `custody: exported ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes/i.test(k)) {
        throw cbError('custody', `custody: exported ${path}.${k} is a raw byte field`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

function boundedTier(name, items, cap, drillDown) {
  const list = Array.isArray(items) ? items : [];
  const kept = list.slice(0, cap);
  const omitted = list.length - kept.length;
  return {
    items: kept,
    truncated: omitted > 0,
    ...(omitted > 0 ? { omitted, drillDown } : {}),
  };
}

export class CallbackSession {
  constructor({ machine, handler, caps = {}, guide = null } = {}) {
    if (!machine) throw cbError('bad-session', 'callback session needs a machine');
    if (typeof handler !== 'function') throw cbError('bad-session', 'callback session needs a handler (llm)');
    this.machine = machine;
    this.handler = handler;
    this.caps = { ...DEFAULT_PAYLOAD_CAPS, ...caps };
    this.guide = guide ?? new Map(); // name -> text, holder-local
    this.log = [];
    this.lastContact = null; // atlas/machine values at last callback
    this.proposals = [];
    this.checkpoints = [];
  }

  #diff(current = {}) {
    const prev = this.lastContact ?? {};
    const changed = [];
    for (const [k, v] of Object.entries(current)) {
      if (JSON.stringify(prev[k]) !== JSON.stringify(v)) {
        changed.push({ path: k, from: prev[k] ?? null, to: v });
      }
    }
    return changed;
  }

  buildPayload(reason, context = {}) {
    if (!CALLBACK_REASONS.includes(reason)) {
      throw cbError('bad-reason', `unknown callback reason: ${reason}`);
    }
    const values = { ...(context.machineValues ?? {}), ...(context.atlasValues ?? {}) };
    const payload = {
      kind: 'corebump.reactive-callback',
      reason,
      detail: context.detail ?? null,
      clock: { ...this.machine.clock },
      budget: this.machine.remainingBudget(),
      caps: { ...this.caps, capsAre: 'implementation choices, configurable' },
      tiers: {
        diff: boundedTier('diff', this.#diff(values), this.caps.diff, 'tools.analyzerDrillDown(path)'),
        analyzer: boundedTier('analyzer', context.analyzerReport ?? [], this.caps.analyzer, 'tools.analyzerDrillDown(index)'),
        atlas: boundedTier('atlas', context.atlasEntries ?? [], this.caps.atlas, 'tools.atlasPropose / atlas entries by id'),
        hooks: boundedTier('hooks', [...this.machine.definitions.values()].map((d) => ({
          name: d.name, kind: d.kind, priority: d.priority,
          entryState: d.entryState, confidence: d.confidence,
        })), this.caps.hooks, 'tools.machineTest(definition)'),
        hypotheses: boundedTier('hypotheses', context.hypotheses ?? [], this.caps.hypotheses, 'tools.guideSearch(query)'),
        inputs: boundedTier('inputs', context.recentInputs ?? [], this.caps.inputs, 'run log inputs'),
        guide: boundedTier('guide', this.guide.names ? this.guide.names() : [...this.guide.keys()], this.caps.guide, 'tools.guideRead(name)'),
      },
      // screen only verification or sparse analysis, never default
      screen: context.screenVerification
        ? { mode: 'verification', note: context.screenVerification }
        : { mode: 'omitted', drillDown: 'tools.screenVerify(note)' },
    };
    // total size cap: shrink largest tier with label until within cap
    let serialized = JSON.stringify(payload);
    while (serialized.length > this.caps.totalChars) {
      const tiers = Object.values(payload.tiers).filter((t) => t.items.length > 0);
      if (!tiers.length) break;
      const biggest = tiers.sort((a, b) => JSON.stringify(b.items).length - JSON.stringify(a.items).length)[0];
      const dropped = biggest.items.splice(Math.ceil(biggest.items.length / 2));
      biggest.truncated = true;
      biggest.omitted = (biggest.omitted ?? 0) + dropped.length;
      biggest.drillDown = biggest.drillDown ?? 'harness tools';
      serialized = JSON.stringify(payload);
    }
    payload.sizeChars = serialized.length;
    custodyScan(payload);
    return payload;
  }

  #tools(context) {
    const session = this;
    return Object.freeze({
      guideRead: (name) => {
        const entry = session.guide.get(name);
        if (!entry) return null;
        return typeof entry === 'string' ? entry : (entry.text || entry.summary);
      },
      guideWrite: (name, text) => {
        if (session.guide.add) {
          session.guide.add({ id: name, kind: 'note', title: name, text: String(text), provenance: 'callback' });
        } else session.guide.set(name, String(text));
        return { written: name };
      },
      guideSearch: (query) => (session.guide.search
        ? session.guide.search(query).results.map((r) => r.id)
        : [...session.guide.entries()]
          .filter(([n, t]) => n.includes(query) || t.includes(query))
          .map(([n]) => n)),
      atlasPropose: (proposal) => {
        // propose only; nothing enters atlas during a run
        const entry = { ...proposal, state: 'unverified', attempts: [] };
        session.proposals.push(entry);
        return { proposed: proposal?.id ?? null, state: 'unverified' };
      },
      atlasVerify: (id, attempt) => {
        const entry = session.proposals.find((p) => p.id === id);
        if (!entry) throw cbError('no-proposal', `no proposal to verify: ${id}`);
        entry.attempts.push(attempt);
        if (attempt?.outcome === 'success') entry.state = 'provisional';
        return { id, state: entry.state, attempts: entry.attempts.length };
      },
      analyzerDrillDown: (key) => (context.analyzerFull ?? {})[key] ?? null,
      machineTest: (def) => session.machine.testDefinition(def, context),
      machineCommit: (def) => session.machine.commitDefinition(def, context),
      machineRollback: (version = null) => session.machine.rollback(version),
      input: (sequence) => { session.log.push({ kind: 'input', sequence }); return { queued: sequence }; },
      procedure: (name, steps) => { session.log.push({ kind: 'procedure', name, steps }); return { queued: name }; },
      checkpoint: (name) => { session.checkpoints.push({ name, clock: { ...session.machine.clock } }); return { checkpoint: name }; },
      rewind: (name) => {
        const cp = session.checkpoints.find((c) => c.name === name);
        if (!cp) throw cbError('no-checkpoint', `no checkpoint: ${name}`);
        session.log.push({ kind: 'rewind', name });
        return { rewoundTo: name, clock: cp.clock };
      },
      screenVerify: (note) => ({ mode: 'verification', note }),
    });
  }

  // yield to the llm; handler branches, may edit hooks via tools,
  // returns { branch, note }. resume is implicit on return.
  async yieldCallback(reason, context = {}) {
    const payload = this.buildPayload(reason, context);
    const scope = Object.fromEntries(Object.entries(payload.tiers)
      .map(([k, t]) => [k, { shown: t.items.length, truncated: t.truncated }]));
    this.log.push({ kind: 'callback-yield', reason, scope, sizeChars: payload.sizeChars, clock: payload.clock });
    const decision = await this.handler(payload, this.#tools(context));
    const branch = decision?.branch ?? 'continue';
    this.log.push({ kind: 'callback-branch', reason, branch, note: decision?.note ?? null, clock: { ...this.machine.clock } });
    this.lastContact = { ...(context.machineValues ?? {}), ...(context.atlasValues ?? {}) };
    return { branch, payload, resumed: true };
  }

  exportLog() {
    const exported = {
      kind: 'corebump.reactive-callback-log',
      gameId: this.machine.gameId,
      log: this.log, proposals: this.proposals, checkpoints: this.checkpoints,
    };
    custodyScan(exported, 'log');
    return exported;
  }
}
