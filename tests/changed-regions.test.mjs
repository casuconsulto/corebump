import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeChangedRegions,
  changedRegionsToAtlasCandidates,
  classifyChangedRegion,
  exportChangedRegionReport,
  narrowChangedCandidates,
  normalizeClassification,
  registerChangedRegionClassifier,
} from '../src/changed-regions.js';

function snapshots(seriesByRegion, quanta = [0, 10, 20, 30]) {
  return quanta.map((quantum, i) => ({
    quantum,
    regions: Object.fromEntries(
      Object.entries(seriesByRegion).map(([region, columns]) => [
        region,
        columns.map((values) => values[i]),
      ]),
    ),
  }));
}

test('taxonomy fixtures cover each starter label plus unknown', () => {
  const report = analyzeChangedRegions({
    snapshots: snapshots({
      wram: [
        [0, 1, 2, 3], // counter
        [10, 11, 12, 13], // position via known label
        [0, 1, 1, 0], // flag
        [250, 251, 252, 3], // timer-phase wrap
        [0, 16, 32, 48], // pointer-bank aligned jumps
        [5, 90, 12, 200], // unknown
        [7, 7, 7, 7], // unchanged
      ],
      vram: [[1, 2, 3, 4]], // text-tilemap
      oam: [[9, 10, 11, 12]], // sprite-oam
    }),
    knownRegions: [{ path: 'wram[1]', label: 'player x', entryState: 'provisional' }],
    expectedRegions: ['wram', 'vram', 'oam', 'hram'],
  });
  const byPath = new Map(report.changed.map((e) => [e.path, e]));
  assert.equal(byPath.get('wram[0]').classification.label, 'counter');
  assert.equal(byPath.get('wram[1]').classification.label, 'position');
  assert.equal(byPath.get('wram[1]').known.entryState, 'provisional');
  assert.equal(byPath.get('wram[2]').classification.label, 'flag');
  assert.equal(byPath.get('wram[3]').classification.label, 'timer-phase');
  assert.equal(byPath.get('wram[4]').classification.label, 'pointer-bank');
  assert.equal(byPath.get('wram[5]').classification.label, 'unknown');
  assert.equal(byPath.get('vram[0]').classification.label, 'text-tilemap');
  assert.equal(byPath.get('oam[0]').classification.label, 'sprite-oam');
  for (const entry of report.changed) {
    assert.ok(entry.source && entry.scope && entry.freshness === 30);
    assert.ok(entry.confidence > 0 && entry.confidence <= 0.95);
  }
  assert.equal(report.unchanged.count, 1);
  assert.deepEqual(report.unobserved, ['hram']);
  assert.equal(report.window.aggregation, 'checkpoint-series');
  assert.equal(report.window.checkpoints, 4);
});

test('aggregation bounds label truncation', () => {
  const columns = Array.from({ length: 20 }, (_, i) => [i, i + 1, i + 2, i + 3]);
  const report = analyzeChangedRegions({
    snapshots: snapshots({ wram: columns }),
    maxRegions: 5,
  });
  assert.equal(report.changed.length, 5);
  assert.equal(report.truncated, 15);
  assert.equal(report.truncationLabeled, true);
});

test('repeated manipulation narrows candidates', () => {
  const make = (extra) => analyzeChangedRegions({
    snapshots: snapshots({ wram: [[0, 1, 2, 3], extra, [7, 7, 7, 7]] }),
  });
  const narrowed = narrowChangedCandidates([
    make([0, 5, 9, 2]),
    make([3, 3, 3, 3]),
    make([1, 1, 1, 1]),
  ]);
  assert.equal(narrowed[0].path, 'wram[0]');
  assert.equal(narrowed[0].survivesAll, true);
  assert.equal(narrowed.find((n) => n.path === 'wram[1]').survivesAll, false);
});

test('new labels register and consumers tolerate unknown labels', () => {
  registerChangedRegionClassifier('health-bar', (c) => (/health/.test(c.knownLabel ?? '') ? 0.88 : null));
  const classified = classifyChangedRegion({
    region: 'wram', path: 'wram[9]', values: [100, 90, 80], transitions: 2, knownLabel: 'health',
  });
  assert.equal(classified.label, 'health-bar');
  assert.deepEqual(normalizeClassification({ label: 'future-label', confidence: 0.5 }), {
    label: 'future-label', recognized: false, confidence: 0.5,
  });
  assert.equal(normalizeClassification(null).label, 'unknown');
});

test('atlas candidates unverified; export custody clean', () => {
  const report = analyzeChangedRegions({
    snapshots: snapshots({ wram: [[0, 1, 2, 3]], oam: [[1, 2, 3, 4]] }),
  });
  const candidates = changedRegionsToAtlasCandidates(report);
  assert.ok(candidates.every((c) => c.entryState === 'unverified' && c.attempts.length === 0));
  const exported = exportChangedRegionReport(report);
  const text = JSON.stringify(exported);
  assert.ok(!/[A-Za-z0-9+/=]{65,}/.test(text), 'no long base64');
  assert.ok(!('before' in exported.changed[0]) && !('after' in exported.changed[0]));
  assert.ok(exported.changed.every((e) => e.path && e.classification.label));
});
