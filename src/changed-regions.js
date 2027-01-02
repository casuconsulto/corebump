// analyzer changed regions: diff live state over an action window
// (press-to-settle checkpoint series) and classify what moved, in
// the cheat-engine shape. builds on differentialWatch candidates;
// this module aggregates a checkpoint series, classifies with the
// starter taxonomy (extensible, unknown preferred over a forced
// label), distinguishes unchanged from unobserved, bounds output,
// and narrows candidates over repeated manipulation.
//
// every claim carries source, scope, freshness, confidence. exports
// carry locations, classifications, and evidence summaries — never
// rom or save bytes, never long base64. raw values stay holder-local
// drill-down, absent from the default export.

export const CHANGED_REGIONS_KIND = 'corebump.changed-regions';
export const CHANGED_REGIONS_VERSION = 1;

export const CHANGED_REGION_TAXONOMY = Object.freeze([
  'counter',
  'position',
  'flag',
  'timer-phase',
  'pointer-bank',
  'text-tilemap',
  'sprite-oam',
  'unknown',
]);

// extensible classifier registry: label -> rule(context) returning
// confidence 0..1 or null. new labels register with evidence and are
// recorded in the feature index; consumers tolerate unknown and new
// labels via normalizeClassification.
const classifierRules = new Map();

export function registerChangedRegionClassifier(label, rule) {
  if (!label || typeof rule !== 'function') {
    throw new Error('changed-regions: classifier needs a label and a rule function');
  }
  classifierRules.set(label, rule);
  return label;
}

export function changedRegionLabels() {
  return [...new Set([...CHANGED_REGION_TAXONOMY, ...classifierRules.keys()])];
}

// consumers tolerate labels they do not know: preserve the label,
// flag whether this build recognizes it, never crash or coerce.
export function normalizeClassification(classification) {
  const label = classification?.label ?? 'unknown';
  return {
    label,
    recognized: changedRegionLabels().includes(label),
    confidence: classification?.confidence ?? 0,
  };
}

function hintText(context) {
  return `${context.region} ${context.path} ${context.knownLabel ?? ''}`.toLowerCase();
}

function distinct(values) {
  return [...new Set(values)];
}

function deltas(values) {
  const out = [];
  for (let i = 1; i < values.length; i += 1) out.push(values[i] - values[i - 1]);
  return out;
}

// starter taxonomy rules, ordered by specificity. each returns a
// confidence or null; unknown is the fallback, never forced.
const starterRules = [
  ['sprite-oam', (c) => (c.region === 'oam' || /sprite|oam/.test(hintText(c)) ? 0.9 : null)],
  ['text-tilemap', (c) => (c.region === 'vram' || /tilemap|text|font|menu/.test(hintText(c)) ? 0.85 : null)],
  ['pointer-bank', (c) => {
    if (/bank|pointer|page|ptr/.test(hintText(c))) return 0.85;
    const jumps = deltas(c.values).filter((d) => d !== 0);
    if (jumps.length && jumps.every((d) => Math.abs(d) >= 16 && d % 16 === 0)) return 0.88;
    return null;
  }],
  ['flag', (c) => {
    const seen = distinct(c.values);
    if (seen.every((v) => v === 0 || v === 1)) return 0.9;
    if (seen.length <= 3 && c.transitions >= 2 && seen.length < c.values.length) return 0.55;
    return null;
  }],
  ['timer-phase', (c) => {
    const d = deltas(c.values).filter((x) => x !== 0);
    if (d.length < 3) return null;
    const wraps = d.filter((x) => Math.abs(x) > 64).length;
    const steps = distinct(d.filter((x) => Math.abs(x) <= 64));
    if (wraps >= 1 && steps.length >= 1 && steps.length <= 2) return 0.8;
    if (/timer|phase|frame.?count|anim/.test(hintText(c))) return 0.7;
    return null;
  }],
  ['position', (c) => {
    if (/(^|[^a-z])[xy]([^a-z]|$)|position|coord|scroll/.test(hintText(c))) return 0.92;
    const d = deltas(c.values).filter((x) => x !== 0);
    if (c.actionDirection && d.length >= 2 && d.every((x) => Math.sign(x) === c.actionDirection && Math.abs(x) <= 8)) return 0.65;
    return null;
  }],
  ['counter', (c) => {
    const d = deltas(c.values).filter((x) => x !== 0);
    if (d.length < 2) return null;
    const monotonic = d.every((x) => x > 0) || d.every((x) => x < 0);
    if (monotonic) return distinct(d).length === 1 ? 0.85 : 0.7;
    return null;
  }],
];
for (const [label, rule] of starterRules) classifierRules.set(label, rule);

export function classifyChangedRegion(context) {
  let best = null;
  for (const [label, rule] of classifierRules) {
    let confidence = null;
    try { confidence = rule(context); } catch { confidence = null; }
    if (confidence == null) continue;
    // known-region priors raise earned confidence slightly, capped.
    const boosted = Math.min(0.95, confidence + (context.knownLabel ? 0.05 : 0));
    if (!best || boosted > best.confidence) best = { label, confidence: boosted };
  }
  if (!best) return { label: 'unknown', confidence: 0.3 };
  return best;
}

function regionBytes(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null; // base64 state strings are drill-down, not default input
}

// snapshots: [{ quantum, regions: { wram: Uint8Array|number[], ... },
// registers?: number[], actionDirection?: -1|1 }]
// knownRegions: [{ path, label?, entryState? }] watch priors.
// expectedRegions: region names the caller expected to observe.
export function analyzeChangedRegions({
  snapshots,
  knownRegions = [],
  expectedRegions = [],
  maxRegions = 128,
  source = 'analyzer.changed-regions',
} = {}) {
  if (!Array.isArray(snapshots) || snapshots.length < 2) {
    throw new Error('changed-regions: need at least two snapshots in the action window');
  }
  const knownByPath = new Map(knownRegions.map((k) => [k.path, k]));
  const observedRegions = new Set();
  const series = new Map(); // path -> { region, values: [] }
  const collect = (path, region, value, index) => {
    if (!series.has(path)) series.set(path, { region, values: new Array(snapshots.length).fill(null) });
    series.get(path).values[index] = value;
  };
  snapshots.forEach((snapshot, index) => {
    for (const [region, raw] of Object.entries(snapshot.regions ?? {})) {
      const bytes = regionBytes(raw);
      if (!bytes) continue;
      observedRegions.add(region);
      bytes.forEach((value, i) => collect(`${region}[${i}]`, region, value, index));
    }
    if (Array.isArray(snapshot.registers)) {
      observedRegions.add('registers');
      snapshot.registers.forEach((value, i) => collect(`registers[${i}]`, 'registers', value, index));
    }
  });
  const actionDirection = snapshots.find((s) => s.actionDirection)?.actionDirection ?? null;
  const changed = [];
  const unchangedPaths = [];
  for (const [path, entry] of series) {
    const values = entry.values.filter((v) => v != null);
    if (values.length < 2) continue;
    const transitions = deltas(entry.values.map((v) => v ?? values[0])).filter((d) => d !== 0).length;
    if (transitions === 0) {
      unchangedPaths.push(path);
      continue;
    }
    const known = knownByPath.get(path);
    const classification = classifyChangedRegion({
      region: entry.region,
      path,
      values,
      transitions,
      knownLabel: known?.label ?? null,
      actionDirection,
    });
    changed.push({
      path,
      region: entry.region,
      before: values[0],
      after: values[values.length - 1],
      transitions,
      classification,
      known: known ? { label: known.label ?? null, entryState: known.entryState ?? 'unverified' } : null,
      source,
      scope: 'action-window',
      freshness: snapshots[snapshots.length - 1].quantum ?? null,
      confidence: classification.confidence,
    });
  }
  changed.sort((a, b) => b.confidence - a.confidence || a.path.localeCompare(b.path));
  const truncated = Math.max(0, changed.length - maxRegions);
  const unobservedRegions = expectedRegions.filter((r) => !observedRegions.has(r));
  return {
    kind: CHANGED_REGIONS_KIND,
    version: CHANGED_REGIONS_VERSION,
    source,
    scope: 'action-window',
    freshness: snapshots[snapshots.length - 1].quantum ?? null,
    window: {
      checkpoints: snapshots.length,
      fromQuantum: snapshots[0].quantum ?? null,
      toQuantum: snapshots[snapshots.length - 1].quantum ?? null,
      aggregation: 'checkpoint-series',
    },
    changed: changed.slice(0, maxRegions),
    truncated,
    truncationLabeled: truncated > 0,
    unchanged: { count: unchangedPaths.length, sample: unchangedPaths.slice(0, 16) },
    unobserved: unobservedRegions,
    observedRegions: [...observedRegions].sort(),
  };
}

// repeated manipulation narrows candidates: paths changed in every
// diff of the sequence survive; score by appearances otherwise.
export function narrowChangedCandidates(reports) {
  if (!Array.isArray(reports) || reports.length === 0) return [];
  const counts = new Map();
  for (const report of reports) {
    for (const entry of report.changed ?? []) {
      counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([path, appearances]) => ({
      path,
      appearances,
      of: reports.length,
      survivesAll: appearances === reports.length,
    }))
    .sort((a, b) => b.appearances - a.appearances || a.path.localeCompare(b.path));
}

// atlas loop contribution: classifications as unverified candidates
// with an empty attempt ledger; promotion is a separate gate.
export function changedRegionsToAtlasCandidates(report) {
  return (report.changed ?? []).map((entry) => ({
    path: entry.path,
    label: `${entry.classification.label} candidate (${entry.path})`,
    classification: entry.classification,
    entryState: 'unverified',
    attempts: [],
    provenance: { source: 'differential', detail: report.source },
    confidence: entry.confidence,
  }));
}

// default export: locations/classifications/evidence summaries only.
// no raw byte arrays, no long base64, before/after values dropped.
export function exportChangedRegionReport(report) {
  const exported = {
    kind: report.kind,
    version: report.version,
    source: report.source,
    scope: report.scope,
    freshness: report.freshness,
    window: report.window,
    changed: (report.changed ?? []).map((entry) => ({
      path: entry.path,
      region: entry.region,
      transitions: entry.transitions,
      classification: entry.classification,
      known: entry.known,
      confidence: entry.confidence,
    })),
    truncated: report.truncated,
    unchanged: report.unchanged,
    unobserved: report.unobserved,
    observedRegions: report.observedRegions,
  };
  const text = JSON.stringify(exported);
  if (/[A-Za-z0-9+/=]{65,}/.test(text)) {
    throw new Error('changed-regions: export custody violation, long base64-like payload');
  }
  return exported;
}
