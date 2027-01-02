// analyzer scene classification: name the current scene from text,
// entity, and changed-region evidence, plus atlas scene-tell priors.
// labels cite evidence; unknown is a valid labeled result and is
// preferred over a forced label; conflicting evidence is reported,
// never averaged into a confident label. transitions are events with
// before/after labels and the evidence that changed.
//
// atlas loop: contributes scene tells as unverified candidates,
// consumes atlas scene evidence as priors weighted by entry state.
// exports carry labels/evidence kinds/counts only: no decoded text
// (holder-local), no rom/save bytes, no long base64.

export const SCENE_REPORT_KIND = 'corebump.analyzer-scene';
export const SCENE_REPORT_VERSION = 1;

export const SCENE_TAXONOMY = Object.freeze([
  'battle', 'overworld', 'menu', 'dialogue', 'title', 'cutscene',
  'shop', 'inventory', 'map', 'loading', 'game-over', 'unknown',
]);

const ENTRY_STATE_WEIGHT = {
  verified: 1, provisional: 0.7, unverified: 0.4, refuted: 0, stale: 0.15,
};

// extensible rule registry: label -> rule(context) returning
// evidence entries [{kind, detail, weight}] or null. genre/game
// packs register labels with evidence; consumers tolerate unknown
// and new labels via normalizeSceneLabel.
const sceneRules = new Map();

export function registerSceneRule(label, rule) {
  if (!label || typeof rule !== 'function') {
    throw new Error('analyzer-scene: rule needs a label and a rule function');
  }
  sceneRules.set(label, rule);
  return label;
}

export function sceneLabels() {
  return [...new Set([...SCENE_TAXONOMY, ...sceneRules.keys()])];
}

export function normalizeSceneLabel(label) {
  const value = label ?? 'unknown';
  return { label: value, recognized: sceneLabels().includes(value) };
}

function textLines(textReport) {
  if (!textReport) return [];
  if (Array.isArray(textReport.lines)) {
    return textReport.lines.map((line) => (typeof line === 'string' ? line : line.text ?? ''));
  }
  return typeof textReport.text === 'string' ? textReport.text.split('\n') : [];
}

function evidence(kind, detail, weight) {
  return { kind, detail, weight };
}

// starter rules over dependency report shapes. each returns cited
// evidence, not a verdict; scoring/conflict handling is central.
const STARTER_RULES = {
  battle(ctx) {
    const out = [];
    if (/\b(hp|mp|fight|attack|flee|run|enemy|wild|turn)\b/.test(ctx.text)) {
      out.push(evidence('text', 'battle vocabulary in displayed text', 2.5));
    }
    if (ctx.visibleEntities >= 2 && ctx.textLines > 0 && ctx.counterChanges > 0) {
      out.push(evidence('changed-regions', 'counter changes with entities and text present', 2));
    }
    return out;
  },
  overworld(ctx) {
    const out = [];
    if (ctx.visibleEntities >= 3) {
      out.push(evidence('entities', `${ctx.visibleEntities} visible entities`, 1.5));
    }
    if (ctx.positionChanges > 0) {
      out.push(evidence('changed-regions', 'position-classified changes in window', 2));
    }
    if (ctx.visibleEntities >= 1 && ctx.textCoverage < 0.2) {
      out.push(evidence('text', 'little displayed text with entities present', 1));
    }
    return out;
  },
  menu(ctx) {
    const out = [];
    if (ctx.cursorLines > 0) {
      out.push(evidence('text', 'cursor-marked option lines', 2.5));
    }
    if (ctx.shortLines >= 2 && ctx.visibleEntities <= 1 && !/\b(hp|fight|enemy)\b/.test(ctx.text)) {
      out.push(evidence('text', 'multiple short option-like lines', 1.5));
    }
    return out;
  },
  dialogue(ctx) {
    const out = [];
    if (ctx.longLines > 0 && ctx.cursorLines === 0) {
      out.push(evidence('text', 'long displayed text lines without menu cursor', 2));
    }
    if (ctx.textTilemapChanges > 0 && ctx.positionChanges === 0 && ctx.longLines > 0) {
      out.push(evidence('changed-regions', 'text-tilemap changes without movement', 1));
    }
    return out;
  },
  title(ctx) {
    return /\b(press start|start|title|new game|continue)\b/.test(ctx.text)
      && ctx.visibleEntities === 0
      ? [evidence('text', 'title/start vocabulary, no entities', 2.5)] : [];
  },
  'game-over'(ctx) {
    return /\bgame over\b/.test(ctx.text)
      ? [evidence('text', 'game over text', 3)] : [];
  },
  loading(ctx) {
    return /\b(loading|please wait|now loading)\b/.test(ctx.text)
      ? [evidence('text', 'loading text', 3)] : [];
  },
  shop(ctx) {
    return /\b(buy|sell|shop|price|gold|gil|coins?)\b/.test(ctx.text)
      ? [evidence('text', 'shop vocabulary in displayed text', 2)] : [];
  },
  inventory(ctx) {
    return /\b(items?|inventory|equipment|equip)\b/.test(ctx.text) && ctx.cursorLines > 0
      ? [evidence('text', 'inventory vocabulary with cursor lines', 2)] : [];
  },
  map(ctx) {
    return /\b(map|world map|area)\b/.test(ctx.text) && ctx.positionChanges > 0
      ? [evidence('text', 'map vocabulary with position changes', 1.5)] : [];
  },
  cutscene(ctx) {
    return ctx.longLines > 0 && ctx.visibleEntities >= 2 && ctx.positionChanges === 0
      && ctx.textTilemapChanges > 0
      ? [evidence('entities', 'entities present, text advancing, no movement', 1.5)] : [];
  },
};

function buildContext({ text, entities, changed }) {
  const lines = textLines(text).map((line) => line.trim()).filter(Boolean);
  const changedEntries = changed?.changed ?? [];
  const byClass = (label) => changedEntries.filter(
    (entry) => (entry.classification?.label ?? entry.classification) === label,
  ).length;
  return {
    text: lines.join('\n').toLowerCase(),
    textLines: lines.length,
    shortLines: lines.filter((line) => line.replace(/^>\s*/, '').length <= 12).length,
    longLines: lines.filter((line) => line.length >= 18).length,
    cursorLines: lines.filter((line) => line.startsWith('>') || line.startsWith('▶')).length,
    textCoverage: text?.coverage?.ratio ?? (lines.length ? 0.5 : 0),
    visibleEntities: (entities?.entities ?? []).filter((e) => e.state === 'visible').length,
    totalEntities: (entities?.entities ?? []).length,
    positionChanges: byClass('position'),
    counterChanges: byClass('counter'),
    textTilemapChanges: byClass('text-tilemap'),
    changedCount: changedEntries.length,
  };
}

// atlas scene-tell priors: [{label, entryState, source, keywords?,
// entityLabels?, classifications?}]. matched tells add weighted
// evidence; refuted tells add none and are reported as ignored.
function priorEvidence(priors, ctx, entities, changed) {
  const out = [];
  const ignored = [];
  for (const prior of priors ?? []) {
    const label = prior.label ?? 'unknown';
    const weight = ENTRY_STATE_WEIGHT[prior.entryState ?? 'unverified'] ?? 0.4;
    const matches = [];
    for (const keyword of prior.keywords ?? []) {
      if (ctx.text.includes(String(keyword).toLowerCase())) matches.push('keyword');
    }
    const entityLabels = new Set((entities?.entities ?? [])
      .map((e) => e.identity?.label).filter(Boolean));
    for (const name of prior.entityLabels ?? []) {
      if (entityLabels.has(name)) matches.push('entity-label');
    }
    const classes = new Set((changed?.changed ?? [])
      .map((e) => e.classification?.label ?? e.classification));
    for (const cls of prior.classifications ?? []) {
      if (classes.has(cls)) matches.push('classification');
    }
    if (!matches.length) continue;
    if (weight === 0) {
      ignored.push({ label, entryState: prior.entryState, reason: 'refuted-prior' });
      continue;
    }
    out.push({
      label,
      entry: evidence('atlas-prior',
        `scene tell matched (${[...new Set(matches)].join(', ')})`,
        2 * weight),
      entryState: prior.entryState ?? 'unverified',
      source: prior.source ?? 'atlas',
    });
  }
  return { evidence: out, ignored };
}

export function classifyScene({
  text = null,
  entities = null,
  changed = null,
  atlasPriors = [],
  quantum = null,
  source = 'analyzer.scene',
  scope = 'live',
  freshness = 'live',
} = {}) {
  const ctx = buildContext({ text, entities, changed });
  const scores = new Map();
  const add = (label, entry) => {
    if (!scores.has(label)) scores.set(label, { label, score: 0, evidence: [] });
    const bucket = scores.get(label);
    bucket.score += entry.weight;
    bucket.evidence.push(entry);
  };
  for (const [label, rule] of Object.entries(STARTER_RULES)) {
    for (const entry of rule(ctx) ?? []) add(label, entry);
  }
  for (const [label, rule] of sceneRules) {
    let entries = null;
    try { entries = rule(ctx); } catch { entries = null; }
    for (const entry of entries ?? []) {
      add(label, evidence(entry.kind ?? 'custom-rule', entry.detail ?? label, entry.weight ?? 1));
    }
  }
  const priors = priorEvidence(atlasPriors, ctx, entities, changed);
  for (const item of priors.evidence) {
    add(item.label, { ...item.entry, entryState: item.entryState, priorSource: item.source });
  }

  const ranked = [...scores.values()]
    .filter((bucket) => bucket.score > 0)
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  const top = ranked[0] ?? null;
  const second = ranked[1] ?? null;
  // conflict: runner-up within 25% of top (and meaningfully scored)
  // is reported, not averaged into a confident label.
  const conflict = Boolean(top && second && second.score >= 2
    && second.score >= top.score * 0.75);
  const label = !top || conflict ? 'unknown' : top.label;
  const confidence = !top ? 0
    : conflict ? Math.min(0.4, top.score / (top.score + second.score) / 2)
      : Math.min(0.95, 0.45 + (top.score - (second?.score ?? 0)) / 8);

  return {
    kind: SCENE_REPORT_KIND,
    version: SCENE_REPORT_VERSION,
    label,
    recognized: sceneLabels().includes(label),
    confidence: Number(confidence.toFixed(3)),
    source,
    scope,
    freshness,
    quantum: quantum ?? text?.quantum ?? entities?.quantum ?? changed?.freshness ?? null,
    evidence: top && !conflict ? top.evidence : [],
    candidates: ranked.map((bucket) => ({
      label: bucket.label,
      recognized: sceneLabels().includes(bucket.label),
      score: Number(bucket.score.toFixed(3)),
      evidence: bucket.evidence,
    })),
    conflict: conflict
      ? {
          labels: [top.label, second.label],
          detail: 'conflicting evidence; unknown preferred over forced label',
        }
      : null,
    ignoredPriors: priors.ignored,
    context: {
      textLines: ctx.textLines,
      visibleEntities: ctx.visibleEntities,
      changedCount: ctx.changedCount,
    },
  };
}

function evidenceKeys(report) {
  const keys = new Set();
  for (const candidate of report?.candidates ?? []) {
    for (const entry of candidate.evidence ?? []) {
      keys.add(`${candidate.label}:${entry.kind}:${entry.detail}`);
    }
  }
  return keys;
}

// transition event, or null when label is unchanged. evidence that
// changed = candidate evidence present after and not before (and
// the reverse), cited by kind/detail, never raw text.
export function sceneTransitionEvent(before, after) {
  if (!before || !after || before.label === after.label) return null;
  const beforeKeys = evidenceKeys(before);
  const afterKeys = evidenceKeys(after);
  return {
    kind: 'corebump.analyzer-scene-transition',
    version: SCENE_REPORT_VERSION,
    from: before.label,
    to: after.label,
    quantum: after.quantum ?? null,
    confidence: after.confidence,
    evidenceChanged: {
      appeared: [...afterKeys].filter((key) => !beforeKeys.has(key)),
      disappeared: [...beforeKeys].filter((key) => !afterKeys.has(key)),
    },
    conflict: after.conflict ?? null,
    source: after.source,
    scope: after.scope,
    freshness: after.freshness,
  };
}

// atlas loop contribution: scene tell candidate, unverified, empty
// attempt ledger; promotion is a separate post-run gate. unknown
// and conflicted reports contribute no tell.
export function sceneAtlasCandidates(report) {
  if (!report || report.label === 'unknown' || report.conflict) return [];
  return [{
    kind: 'scene-tell',
    label: report.label,
    entryState: 'unverified',
    attempts: [],
    evidence: report.evidence.map(({ kind, detail, weight }) => ({ kind, detail, weight })),
    source: report.source,
    scope: report.scope,
    freshness: report.freshness,
    confidence: report.confidence,
  }];
}

// custody export: labels, scores, evidence kinds/details (rule
// descriptions, not decoded text), counts. no text lines, no bytes.
export function exportSceneReport(report) {
  const cleanEvidence = (entries) => (entries ?? []).map(
    ({ kind, detail, weight, entryState }) => ({
      kind, detail, weight, ...(entryState ? { entryState } : {}),
    }),
  );
  return {
    kind: report.kind,
    version: report.version,
    label: report.label,
    recognized: report.recognized,
    confidence: report.confidence,
    source: report.source,
    scope: report.scope,
    freshness: report.freshness,
    quantum: report.quantum,
    evidence: cleanEvidence(report.evidence),
    candidates: (report.candidates ?? []).map((candidate) => ({
      label: candidate.label,
      recognized: candidate.recognized,
      score: candidate.score,
      evidence: cleanEvidence(candidate.evidence),
    })),
    conflict: report.conflict,
    ignoredPriors: report.ignoredPriors ?? [],
    context: report.context,
    atlasCandidates: sceneAtlasCandidates(report),
  };
}

export function validateSceneExport(exported) {
  const serialized = JSON.stringify(exported);
  if (/[A-Za-z0-9+/]{120,}={0,2}/.test(serialized)) {
    throw new Error('analyzer-scene: export contains long base64-like payload');
  }
  if (exported.text || exported.lines || exported.bytes || exported.rom) {
    throw new Error('analyzer-scene: export contains holder-local material');
  }
  return true;
}
