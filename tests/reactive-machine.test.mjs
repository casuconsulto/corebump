import test from 'node:test';
import assert from 'node:assert/strict';
import { ReactiveMachine } from '../src/reactive-machine.js';
import { pred } from '../src/tools.js';

test('empty start falls to default sentinel wait', () => {
  const m = new ReactiveMachine();
  const r = m.tick({ quantum: 1, humanMs: 16 });
  assert.equal(r.kind, 'sentinel');
  assert.ok(m.log.some((e) => e.kind === 'sentinel-wait'));
});

test('seeded start inherits atlas entry state, unverified labeled', () => {
  const m = new ReactiveMachine();
  const n = m.seedFromAtlas([
    { id: 'map', state: 'provisional', confidence: 0.6 },
    { id: 'y', state: 'unverified' },
  ]);
  assert.equal(n, 2);
  const image = m.exportImage();
  assert.equal(image.definitions[0].entryState, 'provisional');
  assert.match(image.definitions[1].label, /unverified/);
});

test('priority work > thinking, specificity tie-break, conflict logged', () => {
  const actions = [];
  const m = new ReactiveMachine({ onAction: (a) => actions.push(a) });
  m.commitDefinition({ name: 'think', kind: 'thinking', condition: pred.always(), effects: ['thinking.callback'] });
  m.commitDefinition({ name: 'work-a', kind: 'work', condition: pred.always(), action: 'a' });
  m.commitDefinition({ name: 'work-b', kind: 'work', condition: pred.always(), action: 'b' });
  const r = m.tick({ quantum: 1, humanMs: 1 });
  assert.equal(r.kind, 'work');
  assert.ok(m.log.some((e) => e.kind === 'conflict'));
});

test('cooldowns quanta and human time', () => {
  const m = new ReactiveMachine();
  m.commitDefinition({ name: 'w', kind: 'work', condition: pred.always(), action: 'x', cooldownQuanta: 5 });
  assert.equal(m.tick({ quantum: 1, humanMs: 1 }).fired, 'w');
  assert.equal(m.tick({ quantum: 2, humanMs: 2 }).kind, 'sentinel');
  assert.equal(m.tick({ quantum: 6, humanMs: 3 }).fired, 'w');
});

test('dual clock recorded, budget pause named, remaining visible', () => {
  const m = new ReactiveMachine({ budgets: { maxHookFires: 1 } });
  m.commitDefinition({ name: 'w', kind: 'work', condition: pred.always(), action: 'x' });
  m.tick({ quantum: 10, humanMs: 5000 });
  const r = m.tick({ quantum: 11, humanMs: 6000 });
  assert.match(r.paused, /budget-exhausted:hookFires/);
  assert.equal(r.clock.humanMs, 6000);
  assert.ok('thinkingTokens' in m.remainingBudget());
});

test('no-progress thinking callback', () => {
  const thoughts = [];
  const m = new ReactiveMachine({ budgets: { noProgressQuanta: 3 }, onThinking: (t) => thoughts.push(t) });
  for (let q = 1; q <= 5; q++) m.tick({ quantum: q, humanMs: q, progressKey: 'same' });
  assert.ok(thoughts.some((t) => t.reason === 'no-progress'));
});

test('test-before-commit and rollback', () => {
  const m = new ReactiveMachine();
  const verdict = m.testDefinition(
    { name: 'w', kind: 'work', condition: pred.atlas('map').eq(1), reads: ['atlas.map'] },
    { atlasValues: { map: 1 } },
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.matched, true);
  assert.equal(m.definitions.size, 0);
  m.commitDefinition({ name: 'w', kind: 'work', condition: pred.always(), action: 'x' });
  assert.equal(m.version, 1);
  m.rollback();
  assert.equal(m.version, 0);
  assert.equal(m.definitions.size, 0);
});

test('sandbox refusals named and logged, declared access works', () => {
  const seen = [];
  const m = new ReactiveMachine({ onAction: (a) => seen.push(a) });
  m.commitDefinition({
    name: 'ok', kind: 'work', reads: ['atlas.map'], effects: ['log'],
    when: (api) => api.read('atlas.map') === 1,
    run: (api) => api.effect('log', 'hi'),
  });
  assert.equal(m.tick({ quantum: 1, humanMs: 1, atlasValues: { map: 1 } }).fired, 'ok');
  assert.equal(seen.length, 1);

  const refusals = [
    (api) => api.read('atlas.secret'),
    (api) => api.effect('input.inject'),
    (api) => api.network.fetch('https://example.com'),
    (api) => api.files.read('/etc/passwd'),
    (api) => api.files.write('/tmp/x'),
  ];
  refusals.forEach((run, i) => {
    const mm = new ReactiveMachine();
    mm.commitDefinition({ name: `bad${i}`, kind: 'work', condition: pred.always(), run });
    const r = mm.tick({ quantum: 1, humanMs: 1 });
    assert.equal(r.refused, true);
    assert.ok(mm.log.some((e) => e.kind === 'sandbox-refusal'));
  });
});

test('custody export/import round trip, raw bytes refused', () => {
  const m = new ReactiveMachine({ gameId: 'synthetic' });
  m.commitDefinition({ name: 'w', kind: 'work', condition: pred.always(), action: 'x' });
  const image = m.exportImage();
  const restored = ReactiveMachine.importImage(image);
  assert.equal(restored.definitions.size, 1);
  assert.throws(
    () => ReactiveMachine.importImage({ format: 'corebump-reactive-machine', definitions: [{ name: 'x', kind: 'work', romBytes: [1, 2] }] }),
    /custody/,
  );
});
