import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTilemapText } from '../src/analyzer-text.js';
import { extractEntities } from '../src/analyzer-entities.js';
import { analyzeChangedRegions } from '../src/changed-regions.js';
import {
  classifyScene,
  sceneTransitionEvent,
  sceneAtlasCandidates,
  exportSceneReport,
  validateSceneExport,
  registerSceneRule,
  normalizeSceneLabel,
  SCENE_TAXONOMY,
} from '../src/analyzer-scene.js';

// synthetic font like analyzer-text fixtures: 0 blank, 1..26 a..z,
// 27 space, 28 '>'
const entries = { 0: ' ', 27: ' ', 28: '>' };
for (let i = 0; i < 26; i += 1) entries[i + 1] = String.fromCharCode(97 + i);
const mapping = {
  id: 'synthetic-font', encoding: 'synthetic-a-z', entries,
  source: 'strings-prior', entryState: 'provisional', confidence: 'provisional',
};
const encode = (text) => [...text].map(
  (ch) => (ch === ' ' ? 27 : ch === '>' ? 28 : ch.charCodeAt(0) - 96),
);
function textReport(rows, width = 20) {
  const tiles = rows.flatMap((row) => encode(row.padEnd(width).slice(0, width)));
  return decodeTilemapText({ tiles, width, mapping, quantum: 100 });
}
function entitiesReport(visible) {
  const oam = new Uint8Array(160);
  for (let i = 0; i < visible; i += 1) {
    oam.set([32 + i * 8, 24 + i * 8, i + 1, 0], i * 4);
  }
  return extractEntities({ system: 'gameboy', oam, quantum: 100 });
}
function changedReport(classifications) {
  const labels = { counter: 'hp counter', position: 'player x', 'text-tilemap': 'text tilemap' };
  const knownRegions = classifications.map((label, i) => ({
    path: `wram[${i}]`, label: labels[label] ?? label, entryState: 'provisional',
  }));
  const seq = (label) => (label === 'position' ? [10, 11, 12]
    : label === 'counter' ? [10, 9, 8] : [1, 2, 3]);
  const snapshots = [0, 1, 2].map((step) => ({
    quantum: 90 + step * 5,
    regions: { wram: classifications.map((label) => seq(label)[step]) },
  }));
  return analyzeChangedRegions({ snapshots, knownRegions });
}

test('taxonomy is extensible and unknown is always available', () => {
  assert.ok(SCENE_TAXONOMY.includes('unknown'));
  assert.deepEqual(normalizeSceneLabel('battle'), { label: 'battle', recognized: true });
  assert.deepEqual(normalizeSceneLabel('racing'), { label: 'racing', recognized: false });
  registerSceneRule('racing', (ctx) => (ctx.text.includes('lap')
    ? [{ kind: 'text', detail: 'lap vocabulary', weight: 3 }] : []));
  assert.equal(normalizeSceneLabel('racing').recognized, true);
  const report = classifyScene({ text: textReport(['lap 2']) });
  assert.equal(report.label, 'racing');
});

test('battle scene cites text and changed-region evidence', () => {
  const report = classifyScene({
    text: textReport(['wild enemy hp', '>fight run']),
    entities: entitiesReport(2),
    changed: changedReport(['counter']),
  });
  assert.equal(report.label, 'battle');
  assert.ok(report.confidence > 0.4);
  assert.ok(report.evidence.some((e) => e.kind === 'text'));
  assert.equal(report.source, 'analyzer.scene');
  assert.equal(report.quantum, 100);
});

test('overworld scene from entities and position changes', () => {
  const report = classifyScene({
    text: textReport(['']),
    entities: entitiesReport(4),
    changed: changedReport(['position']),
  });
  assert.equal(report.label, 'overworld');
  assert.ok(report.evidence.some((e) => e.kind === 'entities'));
  assert.ok(report.evidence.some((e) => e.kind === 'changed-regions'));
});

test('menu scene from cursor option lines', () => {
  const report = classifyScene({
    text: textReport(['>items', ' save', ' exit']),
    entities: entitiesReport(0),
  });
  assert.equal(report.label, 'menu');
  assert.ok(report.evidence.some((e) => e.detail.includes('cursor')));
});

test('dialogue scene from long text without cursor', () => {
  const report = classifyScene({
    text: textReport(['the old bridge keeper', 'warns of deep water']),
    entities: entitiesReport(1),
    changed: changedReport(['text-tilemap']),
  });
  assert.equal(report.label, 'dialogue');
});

test('unknown is a valid labeled result with no evidence', () => {
  const report = classifyScene({});
  assert.equal(report.label, 'unknown');
  assert.equal(report.confidence, 0);
  assert.deepEqual(report.evidence, []);
  assert.equal(report.conflict, null);
  assert.deepEqual(sceneAtlasCandidates(report), []);
});

test('conflicting evidence is reported, not averaged confident', () => {
  // battle vocabulary + cursor menu + counter: battle and menu both
  // score strongly; result must be unknown with conflict named.
  const report = classifyScene({
    text: textReport(['>fight', ' enemy hp']),
    entities: entitiesReport(2),
    changed: changedReport(['counter']),
    atlasPriors: [{
      label: 'menu', entryState: 'verified', source: 'atlas',
      keywords: ['fight'],
    }],
  });
  assert.equal(report.label, 'unknown');
  assert.ok(report.conflict);
  assert.ok(report.conflict.labels.includes('battle'));
  assert.ok(report.candidates.length >= 2);
  assert.ok(report.confidence <= 0.4);
});

test('atlas priors weigh by entry state, refuted ignored', () => {
  const base = { text: textReport(['quiet room']), entities: entitiesReport(1) };
  const provisional = classifyScene({
    ...base,
    atlasPriors: [{
      label: 'overworld', entryState: 'provisional', source: 'atlas',
      keywords: ['quiet'],
    }],
  });
  assert.equal(provisional.label, 'overworld');
  assert.ok(provisional.evidence.some((e) => e.kind === 'atlas-prior'));
  const refuted = classifyScene({
    ...base,
    atlasPriors: [{
      label: 'overworld', entryState: 'refuted', source: 'atlas',
      keywords: ['quiet'],
    }],
  });
  assert.notEqual(refuted.label, 'overworld');
  assert.equal(refuted.ignoredPriors.length, 1);
});

test('transition fixtures emit before/after events with changed evidence', () => {
  const before = classifyScene({
    text: textReport(['']), entities: entitiesReport(4),
    changed: changedReport(['position']),
  });
  const after = classifyScene({
    text: textReport(['wild enemy hp', '>fight run']),
    entities: entitiesReport(2), changed: changedReport(['counter']),
  });
  const event = sceneTransitionEvent(before, after);
  assert.equal(event.from, 'overworld');
  assert.equal(event.to, 'battle');
  assert.ok(event.evidenceChanged.appeared.length > 0);
  assert.ok(event.evidenceChanged.disappeared.length > 0);
  assert.equal(sceneTransitionEvent(after, after), null);
});

test('scene tell atlas candidate is unverified with empty ledger', () => {
  const report = classifyScene({
    text: textReport(['>items', ' save', ' exit']),
    entities: entitiesReport(0),
  });
  const [candidate] = sceneAtlasCandidates(report);
  assert.equal(candidate.kind, 'scene-tell');
  assert.equal(candidate.label, 'menu');
  assert.equal(candidate.entryState, 'unverified');
  assert.deepEqual(candidate.attempts, []);
});

test('custody: export has no decoded text, rom/save bytes, long base64', () => {
  const report = classifyScene({
    text: textReport(['wild enemy hp', '>fight run']),
    entities: entitiesReport(2),
    changed: changedReport(['counter']),
  });
  const exported = exportSceneReport(report);
  assert.equal(validateSceneExport(exported), true);
  const serialized = JSON.stringify(exported);
  assert.ok(!serialized.includes('wild enemy'));
  assert.ok(!/[A-Za-z0-9+/]{120,}={0,2}/.test(serialized));
  assert.equal(exported.label, 'battle');
});
