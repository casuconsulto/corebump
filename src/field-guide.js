// reactive field guide: working memory across llm instances.
// per-game guide plus overarching process guide; context rotated out
// of callbacks is archived here and found again by embedding search.
// guide knowledge and atlas claims stay distinct: atlas candidates
// are recorded with entry state, never promoted by the guide, and a
// synced process lesson is not an atlas fact. decoded text is
// holder-local only; exports carry summaries, never raw bytes, long
// base64, or decoded dialogue.

export const GUIDE_ENTRY_KINDS = Object.freeze([
  'hypothesis', 'dead-end', 'procedure', 'encoding', 'scene-tell',
  'memory-section', 'offset', 'location', 'process-lesson',
  'rotated-context', 'note',
]);
export const ATLAS_ENTRY_STATES = Object.freeze([
  'unverified', 'provisional', 'verified', 'refuted',
]);
// implementation choices, configurable per guide
export const DEFAULT_MIN_SCORE = 0.15;

function fgError(code, message) {
  const e = new Error(message); e.code = code; return e;
}

function custodyScan(value, path = 'guide') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value.trim())) {
      throw fgError('custody', `custody: ${path} contains a long base64 payload`);
    }
    return;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    throw fgError('custody', `custody: ${path} contains raw bytes`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScan(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/romBytes|saveBytes|snapshotBytes|rawBytes|decodedDialogue|decodedText/i.test(k)) {
        throw fgError('custody', `custody: ${path}.${k} is not guide material`);
      }
      custodyScan(v, `${path}.${k}`);
    }
  }
}

const STOP = new Set(('the a an and or of to in on at is are was were be been it its this that with for from by as into when then than so if but not no yes do does did how what where which who can could should would i you we they he she').split(' '));
// small synonym bridge so related entries rank above unrelated ones
// even when wording differs; embedder is pluggable for real models.
const SYNONYMS = {
  door: ['entrance', 'exit', 'gate'], entrance: ['door', 'gate'],
  exit: ['door', 'leave'], key: ['unlock', 'locked'], locked: ['key', 'unlock'],
  unlock: ['key', 'locked'], heal: ['recover', 'restore', 'hp'],
  recover: ['heal', 'restore'], save: ['checkpoint', 'record'],
  checkpoint: ['save'], battle: ['fight', 'combat', 'enemy'],
  fight: ['battle', 'combat'], enemy: ['battle', 'monster'],
  monster: ['enemy'], menu: ['inventory', 'items'], item: ['inventory'],
  map: ['location', 'area', 'room'], room: ['map', 'area'],
  text: ['dialogue', 'encoding', 'string'], encoding: ['text', 'tile'],
  tile: ['text', 'sprite'], sprite: ['entity', 'oam'], entity: ['sprite'],
  offset: ['address', 'pointer'], address: ['offset', 'pointer'],
  pointer: ['address', 'offset'], stuck: ['dead-end', 'blocked'],
  blocked: ['stuck'], warp: ['teleport', 'transition'],
  transition: ['warp', 'scene'], scene: ['transition', 'screen'],
};

function stem(word) {
  return word.replace(/(ing|edly|edly|ed|es|s)$/, (m, _g, offset, whole) =>
    (whole.length - m.length >= 3 ? '' : m));
}

export function tokenize(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

// deterministic local embedding: sparse bag of words + synonyms +
// character trigrams, exact tokens (no hash collisions). labeled
// lexical, not a learned model; pass a real embedder to FieldGuide
// to replace it (dense arrays also accepted by cosine).
export function embedText(text) {
  const vec = new Map();
  const add = (token, weight) => vec.set(token, (vec.get(token) ?? 0) + weight);
  for (const token of tokenize(text)) {
    add(token, 1);
    for (const syn of SYNONYMS[token] ?? []) add(stem(syn), 0.6);
    for (let i = 0; i + 3 <= token.length; i++) add(`#${token.slice(i, i + 3)}`, 0.15);
  }
  const norm = Math.hypot(...vec.values()) || 1;
  for (const [k, v] of vec) vec.set(k, v / norm);
  return vec;
}

export function cosine(a, b) {
  if (a instanceof Map && b instanceof Map) {
    let dot = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [k, v] of small) dot += v * (big.get(k) ?? 0);
    return dot;
  }
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i];
  return dot;
}

export class FieldGuide {
  constructor({ scope = 'per-game', gameId = null, embedder = null, minScore = DEFAULT_MIN_SCORE } = {}) {
    if (!['per-game', 'overarching'].includes(scope)) {
      throw fgError('bad-scope', `unknown guide scope: ${scope}`);
    }
    if (scope === 'per-game' && !gameId) throw fgError('bad-scope', 'per-game guide needs gameId');
    this.scope = scope;
    this.gameId = gameId;
    this.embedder = embedder ?? ((text) => embedText(text));
    this.embeddingKind = embedder ? 'provided-embedder' : 'local-lexical';
    this.minScore = minScore;
    this.entries = new Map();
    this.counter = 0;
  }

  add(entry = {}) {
    custodyScan(entry, 'entry');
    const kind = entry.kind ?? 'note';
    if (!GUIDE_ENTRY_KINDS.includes(kind)) throw fgError('bad-kind', `unknown guide entry kind: ${kind}`);
    if (!entry.title && !entry.text) throw fgError('bad-entry', 'guide entry needs title or text');
    if (entry.confidence != null && (entry.confidence < 0 || entry.confidence > 1)) {
      throw fgError('bad-entry', 'confidence must be 0..1');
    }
    const id = entry.id ?? `${kind}-${++this.counter}`;
    if (this.entries.has(id)) throw fgError('duplicate', `guide entry exists: ${id}`);
    const stored = {
      id, kind,
      title: entry.title ?? id,
      // text is holder-local working memory; summary is exportable.
      text: entry.text ?? '',
      summary: entry.summary ?? entry.title ?? id,
      provenance: entry.provenance ?? 'operator',
      confidence: entry.confidence ?? null,
      claimType: entry.claimType ?? 'guide',
      atlasRef: entry.atlasRef ?? null,
      entryState: entry.entryState ?? null,
      attempts: entry.attempts ?? [],
      scope: this.scope, gameId: this.gameId,
    };
    stored.embedding = this.embedder(`${stored.title} ${stored.summary} ${stored.text}`);
    this.entries.set(id, stored);
    return { id, kind, scope: this.scope };
  }

  get(id) { return this.entries.get(id) ?? null; }
  names() { return [...this.entries.keys()]; }

  // context rotated out of a callback payload lands here instead of
  // being dropped; searchable afterwards.
  rotateContext(chunks = [], { source = 'callback-rotation' } = {}) {
    const ids = [];
    for (const chunk of chunks) {
      const text = typeof chunk === 'string' ? chunk : JSON.stringify(chunk);
      ids.push(this.add({
        kind: 'rotated-context',
        title: `rotated context ${this.counter + 1}`,
        text, summary: 'rotated callback context (holder-local text)',
        provenance: source,
      }).id);
    }
    return { rotated: ids };
  }

  // atlas candidates recorded with entry state; guide never promotes.
  recordAtlasCandidate({ id, summary, entryState = 'unverified', attempts = [], provenance = 'run' } = {}) {
    if (!ATLAS_ENTRY_STATES.includes(entryState)) {
      throw fgError('bad-state', `unknown atlas entry state: ${entryState}`);
    }
    return this.add({
      id: `atlas:${id}`, kind: 'hypothesis', title: `atlas candidate ${id}`,
      summary, provenance, claimType: 'atlas-candidate',
      atlasRef: id, entryState, attempts,
    });
  }

  search(query, { limit = 5, minScore = this.minScore } = {}) {
    if (!this.entries.size) {
      return { results: [], empty: true, label: 'empty guide: no entries to search, not padded' };
    }
    const q = this.embedder(query);
    const ranked = [...this.entries.values()]
      .map((e) => ({
        id: e.id, kind: e.kind, title: e.title, scope: e.scope,
        gameId: e.gameId, claimType: e.claimType, entryState: e.entryState,
        provenance: e.provenance, confidence: e.confidence,
        score: Number(cosine(q, e.embedding).toFixed(4)),
      }))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    if (!ranked.length) {
      return { results: [], empty: true, label: `no-match above ${minScore} for query, not padded` };
    }
    return { results: ranked, empty: false, embeddingKind: this.embeddingKind };
  }

  exportGuide() {
    const exported = {
      kind: 'corebump.field-guide', scope: this.scope, gameId: this.gameId,
      embeddingKind: this.embeddingKind,
      entries: [...this.entries.values()].map((e) => ({
        id: e.id, kind: e.kind, title: e.title, summary: e.summary,
        provenance: e.provenance, confidence: e.confidence,
        claimType: e.claimType, atlasRef: e.atlasRef,
        entryState: e.entryState, attempts: e.attempts,
        text: '[holder-local, not exported]',
      })),
    };
    custodyScan(exported, 'export');
    return exported;
  }
}

export class GuideSet {
  constructor({ embedder = null } = {}) {
    this.embedder = embedder;
    this.overarching = new FieldGuide({ scope: 'overarching', embedder });
    this.perGame = new Map();
  }

  gameGuide(gameId) {
    if (!this.perGame.has(gameId)) {
      this.perGame.set(gameId, new FieldGuide({ scope: 'per-game', gameId, embedder: this.embedder }));
    }
    return this.perGame.get(gameId);
  }

  search(query, { gameId = null, limit = 5 } = {}) {
    const guides = [this.overarching, ...(gameId ? [this.gameGuide(gameId)] : [...this.perGame.values()])];
    const results = guides.flatMap((g) => g.search(query, { limit }).results)
      .sort((a, b) => b.score - a.score).slice(0, limit);
    if (!results.length) {
      return { results: [], empty: true, label: 'no-match across guides, not padded' };
    }
    return { results, empty: false };
  }

  // learnings sync game guide -> overarching in decomp-skill shape:
  // provenance/confidence labeled, process lesson, not an atlas fact.
  syncBack(gameId, entryId, { lesson = null } = {}) {
    const source = this.gameGuide(gameId).get(entryId);
    if (!source) throw fgError('no-entry', `no guide entry ${entryId} for ${gameId}`);
    const synced = this.overarching.add({
      kind: 'process-lesson',
      title: lesson ? `lesson: ${source.title}` : source.title,
      summary: lesson ?? source.summary,
      provenance: {
        syncedFrom: { scope: 'per-game', gameId, entryId },
        sourceProvenance: source.provenance,
        sourceClaimType: source.claimType,
      },
      confidence: source.confidence,
      claimType: 'process-lesson',
      atlasRef: source.atlasRef,
      entryState: source.entryState,
    });
    const entry = this.overarching.get(synced.id);
    entry.atlasFact = false;
    return { ...synced, atlasFact: false, provenance: entry.provenance };
  }

  exportGuides() {
    return {
      kind: 'corebump.field-guides',
      overarching: this.overarching.exportGuide(),
      perGame: [...this.perGame.values()].map((g) => g.exportGuide()),
    };
  }
}
