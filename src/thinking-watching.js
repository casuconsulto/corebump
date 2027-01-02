// reactive thinking and watching: degree-conditioned thinking
// entries with allowance and spent tokens recorded distinctly, so
// degree effect is checkable. stored thinking is caveman-ultra
// compressed working memory; expanded narration is a derived
// timestamped artifact, generated on demand, never stored as the
// thinking itself. a watchable recorded run merges game,
// definition, hook, hypothesis, verdict, thinking, and screen-
// verification events in order within bounded retention with an
// honest horizon (dropped count + earliest retained clock).
// live spectator streaming is the spectator-feedback spec, not here.

export const THINKING_DEGREES = Object.freeze({
  glance: Object.freeze({
    allowance: 200,
    prompt: 'glance: one notion, no plan. name what changed, stop.',
  }),
  reflect: Object.freeze({
    allowance: 1000,
    prompt: 'reflect: weigh hypotheses against evidence, pick next test.',
  }),
  deep: Object.freeze({
    allowance: 4000,
    prompt: 'deep: rebuild model of scene, enumerate falsifiable claims, plan branch.',
  }),
});
export const DEFAULT_THINKING_CAP = 512;
export const DEFAULT_WATCH_CAP = 4096;
export const WATCH_EVENT_KINDS = Object.freeze([
  'game', 'definition', 'hook', 'hypothesis', 'verdict',
  'thinking', 'screen-verification', 'callback', 'budget',
]);

function twError(code, message) {
  const e = new Error(message); e.code = code; return e;
}

function custodyScan(value, path = 'export') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw twError('custody', `custody: exported ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw twError('custody', `custody: exported ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes/i.test(k)) {
        throw twError('custody', `custody: exported ${path}.${k} is a raw byte field`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

const FILLER = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'it',
  'this', 'that', 'i', 'we', 'to', 'of', 'and', 'or', 'but', 'so',
  'just', 'really', 'very', 'maybe', 'probably', 'think', 'thinking',
]);

// deterministic caveman-ultra compression: lowercase, filler and
// articles dropped, punctuation collapsed. lossy by design; stored
// form is working memory, narration expands around it, neither
// claims to be the original reasoning.
export function compressThinking(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_./:+-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .join(' ')
    .trim();
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text ?? '').length / 4));
}

export class ThinkingLedger {
  constructor({ cap = DEFAULT_THINKING_CAP } = {}) {
    this.cap = cap;
    this.entries = [];
    this.dropped = 0;
    this.seq = 0;
  }

  // trigger: callback | hook-change | hypothesis | verdict | manual.
  // thinking is recorded on those events, not as unbounded stream.
  record({ degree = 'glance', text = '', compressed = null, spentTokens = null,
    hook = null, reason = null, trigger = 'callback',
    quantum = 0, humanMs = 0 } = {}) {
    const spec = THINKING_DEGREES[degree];
    if (!spec) throw twError('bad-degree', `unknown thinking degree: ${degree}`);
    const stored = compressed ?? compressThinking(text);
    if (!stored) throw twError('empty-thinking', 'thinking entry needs text');
    const spent = spentTokens ?? estimateTokens(stored);
    const entry = {
      seq: this.seq += 1,
      degree,
      allowance: spec.allowance,
      spentTokens: spent,
      overAllowance: spent > spec.allowance,
      prompt: spec.prompt,
      compressed: stored,
      hook, reason, trigger, quantum, humanMs,
    };
    this.entries.push(entry);
    if (this.entries.length > this.cap) {
      const excess = this.entries.length - this.cap;
      this.entries.splice(0, excess);
      this.dropped += excess;
    }
    return entry;
  }

  horizon() {
    const first = this.entries[0] ?? null;
    return {
      cap: this.cap,
      retained: this.entries.length,
      dropped: this.dropped,
      earliestQuantum: first?.quantum ?? null,
      earliestHumanMs: first?.humanMs ?? null,
      honest: this.dropped > 0
        ? `thinking before quantum ${first?.quantum} evicted (${this.dropped} entries)`
        : 'full thinking history retained',
    };
  }

  byDegree() {
    const out = {};
    for (const degree of Object.keys(THINKING_DEGREES)) {
      const list = this.entries.filter((e) => e.degree === degree);
      out[degree] = {
        entries: list.length,
        allowance: THINKING_DEGREES[degree].allowance,
        spentTokens: list.reduce((n, e) => n + e.spentTokens, 0),
        overAllowance: list.filter((e) => e.overAllowance).length,
      };
    }
    return out;
  }

  // derived expanded narration: timestamped artifact generated from
  // compressed entries on demand. never stored in the ledger/export.
  narration() {
    return this.entries.map((e) => ({
      derived: true,
      quantum: e.quantum,
      humanMs: e.humanMs,
      degree: e.degree,
      text: `[q${e.quantum}] ${e.degree} thinking (${e.spentTokens}/${e.allowance} tokens`
        + `${e.hook ? `, hook ${e.hook}` : ''}${e.reason ? `, ${e.reason}` : ''}): ${e.compressed}`,
    }));
  }

  export() {
    const exported = {
      kind: 'corebump.thinking-ledger',
      horizon: this.horizon(),
      byDegree: this.byDegree(),
      entries: this.entries.map((e) => ({ ...e })),
    };
    custodyScan(exported, 'thinking');
    return exported;
  }
}

const MACHINE_LOG_KIND = {
  'definition-committed': 'definition',
  rollback: 'definition',
  'hook-fired': 'hook',
  'thinking-callback': 'thinking',
  'sentinel-wait': 'hook',
  conflict: 'hook',
  'hook-error': 'hook',
  'sandbox-refusal': 'hook',
  effect: 'game',
  paused: 'budget',
  resumed: 'budget',
};
const CALLBACK_LOG_KIND = {
  'callback-yield': 'callback',
  'callback-branch': 'hypothesis',
  input: 'game',
  procedure: 'game',
  rewind: 'game',
};

export class WatchableRun {
  constructor({ cap = DEFAULT_WATCH_CAP, gameId = 'unmapped' } = {}) {
    this.cap = cap;
    this.gameId = gameId;
    this.events = [];
    this.dropped = 0;
    this.seq = 0;
  }

  record(kind, detail = {}) {
    if (!WATCH_EVENT_KINDS.includes(kind)) {
      throw twError('bad-watch-kind', `unknown watch event kind: ${kind}`);
    }
    const event = {
      seq: this.seq += 1,
      kind,
      quantum: detail.quantum ?? 0,
      humanMs: detail.humanMs ?? 0,
      label: detail.label ?? detail.name ?? kind,
      detail: detail.detail ?? null,
    };
    this.events.push(event);
    if (this.events.length > this.cap) {
      const excess = this.events.length - this.cap;
      this.events.splice(0, excess);
      this.dropped += excess;
    }
    return event;
  }

  ingestMachineLog(log = []) {
    for (const e of log) {
      const kind = MACHINE_LOG_KIND[e.kind];
      if (!kind) continue;
      this.record(kind, {
        quantum: e.quantum, humanMs: e.humanMs,
        label: e.kind === 'thinking-callback'
          ? `thinking ${e.degree} ${e.spentTokens ?? e.tokens ?? '?'}/${e.allowance ?? e.tokens ?? '?'}`
          : `${e.kind}${e.name ? ` ${e.name}` : ''}`,
        detail: { ...e },
      });
    }
    return this;
  }

  ingestCallbackLog(log = []) {
    for (const e of log) {
      const kind = CALLBACK_LOG_KIND[e.kind];
      if (!kind) continue;
      this.record(kind, {
        quantum: e.clock?.quantum ?? 0, humanMs: e.clock?.humanMs ?? 0,
        label: `${e.kind}${e.reason ? ` ${e.reason}` : ''}${e.branch ? ` -> ${e.branch}` : ''}`,
        detail: { ...e },
      });
    }
    return this;
  }

  ingestThinking(ledger) {
    for (const e of ledger.entries) {
      this.record('thinking', {
        quantum: e.quantum, humanMs: e.humanMs,
        label: `${e.degree} ${e.spentTokens}/${e.allowance}: ${e.compressed}`,
        detail: { degree: e.degree, allowance: e.allowance, spentTokens: e.spentTokens, trigger: e.trigger },
      });
    }
    return this;
  }

  horizon() {
    const first = this.events[0] ?? null;
    return {
      cap: this.cap,
      retained: this.events.length,
      dropped: this.dropped,
      earliestQuantum: first?.quantum ?? null,
      honest: this.dropped > 0
        ? `run before quantum ${first?.quantum} evicted (${this.dropped} events)`
        : 'full run retained',
    };
  }

  ordered() {
    return [...this.events].sort((a, b) => a.quantum - b.quantum
      || a.humanMs - b.humanMs || a.seq - b.seq);
  }

  render() {
    const lines = [`watchable run ${this.gameId} — ${this.horizon().honest}`];
    for (const e of this.ordered()) {
      lines.push(`[q${e.quantum}] ${e.kind}: ${e.label}`);
    }
    return lines.join('\n');
  }

  export() {
    const exported = {
      kind: 'corebump.watchable-run',
      gameId: this.gameId,
      horizon: this.horizon(),
      events: this.ordered(),
    };
    custodyScan(exported, 'watch');
    return exported;
  }
}
