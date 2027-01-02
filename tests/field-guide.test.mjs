import test from 'node:test';
import assert from 'node:assert/strict';
import { FieldGuide, GuideSet, GUIDE_ENTRY_KINDS } from '../src/field-guide.js';
import { ReactiveMachine } from '../src/reactive-machine.js';
import { CallbackSession } from '../src/reactive-callbacks.js';

function fixtureGuide() {
  const g = new FieldGuide({ gameId: 'synthetic-quest' });
  g.add({ id: 'locked-door', kind: 'procedure', title: 'locked door needs brass key',
    text: 'the north door is locked; brass key from the cellar chest unlocks the entrance',
    provenance: 'run-1', confidence: 0.9 });
  g.add({ id: 'heal-spring', kind: 'location', title: 'healing spring restores hp',
    text: 'spring in the east room heals the party and restores health',
    provenance: 'run-1', confidence: 0.8 });
  g.add({ id: 'palette', kind: 'scene-tell', title: 'palette shift marks night',
    text: 'background palette darkens when night falls over the town',
    provenance: 'run-2', confidence: 0.7 });
  g.add({ id: 'audio', kind: 'dead-end', title: 'audio register not tempo',
    text: 'poking the sound register changes volume, not music tempo; dead end',
    provenance: 'run-2', confidence: 0.6 });
  return g;
}

test('relevance fixture: related entries rank above unrelated', () => {
  const g = fixtureGuide();
  const door = g.search('how do i unlock the locked entrance');
  assert.equal(door.results[0].id, 'locked-door');
  const heal = g.search('where can the party recover health');
  assert.equal(heal.results[0].id, 'heal-spring');
  const doorIds = door.results.map((r) => r.id);
  assert.ok(!doorIds.includes('audio') || doorIds.indexOf('locked-door') < doorIds.indexOf('audio'));
});

test('empty and no-match search labeled, not padded', () => {
  const empty = new FieldGuide({ gameId: 'x' }).search('door');
  assert.equal(empty.empty, true);
  assert.match(empty.label, /empty guide/);
  const none = fixtureGuide().search('quantum chromodynamics lattice');
  assert.equal(none.empty, true);
  assert.match(none.label, /no-match/);
  assert.equal(none.results.length, 0);
});

test('per-game and overarching guides, provenance sync-back not atlas fact', () => {
  const set = new GuideSet();
  const game = set.gameGuide('synthetic-quest');
  game.add({ id: 'encoding-note', kind: 'encoding', title: 'tile text encoding offset',
    text: 'dialogue tiles use an offset encoding table', provenance: 'run-3', confidence: 0.75 });
  const synced = set.syncBack('synthetic-quest', 'encoding-note',
    { lesson: 'check tile encoding offsets before assuming compression' });
  assert.equal(synced.atlasFact, false);
  assert.equal(synced.provenance.syncedFrom.gameId, 'synthetic-quest');
  assert.equal(synced.provenance.syncedFrom.entryId, 'encoding-note');
  const found = set.search('tile encoding compression', { gameId: 'synthetic-quest' });
  assert.ok(found.results.some((r) => r.scope === 'overarching'));
  assert.ok(found.results.some((r) => r.scope === 'per-game'));
});

test('rotated context archived and searchable; atlas candidate distinct', () => {
  const g = fixtureGuide();
  g.rotateContext(['checkpoint before the bridge troll battle; party low on hp']);
  const found = g.search('bridge troll fight checkpoint');
  assert.equal(found.results[0].kind, 'rotated-context');
  g.recordAtlasCandidate({ id: 'map-id', summary: 'map id at offset candidate',
    entryState: 'provisional', attempts: [{ method: 'observe', outcome: 'success' }] });
  const cand = g.get('atlas:map-id');
  assert.equal(cand.claimType, 'atlas-candidate');
  assert.equal(cand.entryState, 'provisional');
  assert.equal(g.get('locked-door').claimType, 'guide');
});

test('custody: export has no holder-local text, raw bytes, long base64, decoded dialogue', () => {
  const g = fixtureGuide();
  const exported = JSON.stringify(g.exportGuide());
  assert.ok(!exported.includes('brass key from the cellar'));
  assert.match(exported, /holder-local, not exported/);
  assert.throws(() => g.add({ title: 'x', decodedDialogue: 'hello hero' }), /custody/);
  assert.throws(() => g.add({ title: 'x', text: 'A'.repeat(240) }), /custody/);
  assert.throws(() => g.add({ title: 'x', text: new Uint8Array([1, 2]) }), /custody/);
  assert.throws(() => g.add({ kind: 'bogus', title: 'x' }), /unknown guide entry kind/);
  assert.ok(GUIDE_ENTRY_KINDS.includes('dead-end'));
});

test('callback tools use field guide when provided', async () => {
  const machine = new ReactiveMachine({ gameId: 'synthetic-quest' });
  const guide = fixtureGuide();
  const session = new CallbackSession({
    machine, guide,
    handler: async (payload, tools) => {
      assert.ok(payload.tiers.guide.items.includes('locked-door'));
      assert.equal(tools.guideSearch('unlock locked door')[0], 'locked-door');
      tools.guideWrite('bridge-note', 'bridge troll blocks the road');
      assert.match(tools.guideRead('bridge-note'), /troll/);
      return { branch: 'continue' };
    },
  });
  const r = await session.yieldCallback('ask', {});
  assert.equal(r.branch, 'continue');
});
