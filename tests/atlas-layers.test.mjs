import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import {
  bundledAtlasLayer,
  createAtlasLayer,
  differentialWatch,
  exportUserSuperset,
  importAtlasSuperset,
  ingestAtlasClaim,
  promoteAtlasEntry,
  resolveAtlasLayers,
  verifyAtlasEntry,
} from '../src/atlas-layers.js';
import { keypadMaskToValues } from '../src/input.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';

const makeRuntime = () => new Runtime(defaultRuntimeAssembly());
const scriptFrames = FIXTURE_INPUT_SCRIPT.map((mask) => keypadMaskToValues(mask));
const idleFrames = (count) => Array.from({ length: count }, () => keypadMaskToValues(0));
const pressFrames = (key, cycles) => {
  const frames = [];
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    frames.push(keypadMaskToValues(1 << key), keypadMaskToValues(1 << key),
      keypadMaskToValues(1 << key), ...idleFrames(8));
  }
  return frames;
};

test('layer stack: bundled -> registry -> user, local wins, provenance visible', () => {
  const bundled = bundledAtlasLayer(FIXTURE_ATLAS_PACK);
  const registry = createAtlasLayer({
    tier: 'registry',
    id: 'registry.updates',
    entries: [{
      id: 'fixture.sprite-x',
      label: 'sprite x (registry relabel)',
      machineAddress: FIXTURE_ADDRESSES.xStorage,
      stateSchemaPath: 'registers[0]',
      verification: { status: 'read-verified' },
      provenance: { source: 'registry update 7', sourceKind: 'registry' },
    }],
  });
  const user = createAtlasLayer({
    tier: 'user',
    id: 'oz.superset',
    entries: [{
      id: 'fixture.sprite-x',
      label: 'my x',
      aliases: ['x'],
      machineAddress: FIXTURE_ADDRESSES.xStorage,
      stateSchemaPath: 'registers[0]',
      verification: { status: 'unverified' },
      provenance: { source: 'oz local notes', sourceKind: 'user' },
    }],
  });
  // handed in out of order; tier order decides
  const resolved = resolveAtlasLayers([user, bundled, registry]);
  const entry = resolved.get('x'); // alias resolves to canonical
  assert.equal(entry.id, 'fixture.sprite-x');
  assert.equal(entry.label, 'my x');
  assert.equal(entry.layer, 'user');
  assert.equal(resolved.resolveId('x'), 'fixture.sprite-x');
  const provenance = resolved.provenanceOf('fixture.sprite-x');
  assert.equal(provenance.layer, 'user');
  assert.equal(provenance.source, 'oz local notes');
  assert.deepEqual(provenance.shadowed.map((shadow) => shadow.layer), ['bundled', 'registry']);
  // untouched entry still comes from bundled, observe-and-poke
  const counter = resolved.get('fixture.key-counter');
  assert.equal(counter.layer, 'bundled');
  assert.equal(counter.verification.status, 'observe-and-poke');
  assert.throws(() => resolved.get('nope'), /no atlas entry or alias/);
});

test('alias collisions refuse', () => {
  const layer = createAtlasLayer({
    tier: 'user',
    entries: [
      { id: 'a.one', label: 'one', aliases: ['fixture.key-counter'] },
      { id: 'fixture.key-counter', label: 'counter' },
    ],
  });
  assert.throws(() => resolveAtlasLayers([layer]), /collides with a canonical/);
});

test('bundled gate: observe-only and unverified entries refused by name', () => {
  assert.throws(() => createAtlasLayer({
    tier: 'bundled',
    entries: [{ id: 'x.y', label: 'y', verification: { status: 'read-verified' } }],
  }), /bundled requires observe \+ poke/);
  assert.throws(() => createAtlasLayer({
    tier: 'bundled',
    entries: [{ id: 'x.y', label: 'y' }],
  }), /bundled requires observe \+ poke/);
  // the same entries are fine labeled in registry/user layers
  const registry = createAtlasLayer({
    tier: 'registry',
    entries: [{ id: 'x.y', label: 'y', verification: { status: 'read-verified' } }],
  });
  assert.equal(registry.entries[0].verification.status, 'read-verified');
});

test('ingestion: every source lands unverified, labels rewritten, llm proposal-only', () => {
  const community = ingestAtlasClaim({
    source: 'community-map',
    id: 'fixture.sprite-y',
    machineAddress: FIXTURE_ADDRESSES.yStorage,
    stateSchemaPath: 'registers[1]',
    sourceLabel: 'PlayerYPos',
    ourLabel: 'fixture sprite y position',
    sourceDetail: 'community map, fixture page',
  });
  assert.equal(community.verification.status, 'unverified');
  assert.equal(community.label, 'fixture sprite y position');
  assert.equal(community.provenance.detail.sourceLabel, 'PlayerYPos');
  assert.throws(() => ingestAtlasClaim({
    source: 'disassembly-label',
    id: 'fixture.sprite-y',
    sourceLabel: 'PlayerYPos',
    ourLabel: 'PlayerYPos',
  }), /copied verbatim/);
  assert.throws(() => ingestAtlasClaim({
    source: 'community-map',
    id: 'fixture.sprite-y',
    label: 'whatever',
  }), /rewritten in our words/);
  const llm = ingestAtlasClaim({
    source: 'llm-label',
    id: 'fixture.guess',
    label: 'maybe the score',
    machineAddress: FIXTURE_ADDRESSES.counterStorage,
  });
  assert.equal(llm.verification.status, 'unverified');
  assert.equal(llm.provenance.detail.proposalOnly, true);
  assert.throws(() => ingestAtlasClaim({ source: 'vibes', id: 'x', label: 'x' }),
    /unknown ingestion source/);
});

test('differential watching finds the locations that move with input', () => {
  const idle = idleFrames(60);
  const moving = [...idleFrames(5), ...pressFrames(6, 3), ...idleFrames(10)];
  const { candidates } = differentialWatch({
    makeRuntime,
    romBytes: FIXTURE_ROM_BYTES,
    baselineScript: idle,
    variantScript: moving.slice(0, 60),
  });
  const addresses = candidates.filter((c) => c.kind === 'memory').map((c) => c.machineAddress);
  assert.ok(addresses.includes(FIXTURE_ADDRESSES.xStorage), 'x storage moved');
  assert.ok(addresses.includes(FIXTURE_ADDRESSES.counterStorage), 'counter storage moved');
  const register0 = candidates.find((c) => c.stateSchemaPath === 'registers[0]');
  assert.ok(register0, 'registers[0] candidate present');
  assert.equal(register0.variantValue - register0.baselineValue, 6); // 3 presses * 2
});

test('verification gates promotion: observe+poke earns bundled, observe-only caps', () => {
  // a differential candidate ingested as a claim starts unverified
  const claim = ingestAtlasClaim({
    source: 'differential',
    id: 'fixture.sprite-x.claim',
    label: 'sprite x (differential candidate)',
    machineAddress: FIXTURE_ADDRESSES.xStorage,
    stateSchemaPath: 'registers[0]',
  });
  assert.equal(claim.verification.status, 'unverified');
  const evidence = verifyAtlasEntry({
    makeRuntime,
    romBytes: FIXTURE_ROM_BYTES,
    entry: claim,
    observeScript: scriptFrames,
    expectedFinalValue: 20,
    pokeSetupScript: idleFrames(5),
    pokeValue: 40,
    pokeSettleScript: pressFrames(5, 1),
  });
  assert.equal(evidence.observe.pass, true);
  assert.equal(evidence.observe.pointersAgree, true);
  assert.equal(evidence.poke.pass, true);
  assert.equal(evidence.status, 'observe-and-poke');
  const promoted = promoteAtlasEntry(claim, evidence);
  assert.equal(promoted.verification.status, 'observe-and-poke');
  // now the bundled gate accepts it
  const bundled = createAtlasLayer({ tier: 'bundled', entries: [promoted] });
  assert.equal(bundled.entries[0].verification.status, 'observe-and-poke');

  // observe without poke evidence: read-verified, bundled refuses
  const observeOnly = verifyAtlasEntry({
    makeRuntime,
    romBytes: FIXTURE_ROM_BYTES,
    entry: claim,
    observeScript: scriptFrames,
    expectedFinalValue: 20,
  });
  assert.equal(observeOnly.status, 'read-verified');
  const readVerified = promoteAtlasEntry(claim, observeOnly);
  assert.throws(
    () => createAtlasLayer({ tier: 'bundled', entries: [readVerified] }),
    /bundled requires observe \+ poke/,
  );

  // read-only values cap at read-verified even with a poke attempt
  const readOnlyClaim = { ...claim, id: 'fixture.derived', pokeable: false };
  const capped = verifyAtlasEntry({
    makeRuntime,
    romBytes: FIXTURE_ROM_BYTES,
    entry: readOnlyClaim,
    observeScript: scriptFrames,
    expectedFinalValue: 20,
    pokeValue: 40,
    pokeSettleScript: pressFrames(5, 1),
  });
  assert.equal(capped.status, 'read-verified');
  assert.match(capped.poke.capped, /caps at read-verified/);

  // failed observe promotes nothing; wrong-entry evidence throws
  const failed = verifyAtlasEntry({
    makeRuntime,
    romBytes: FIXTURE_ROM_BYTES,
    entry: claim,
    observeScript: idleFrames(10),
    expectedFinalValue: 99,
  });
  assert.equal(failed.status, 'unverified');
  assert.equal(promoteAtlasEntry(claim, failed).verification.status, 'unverified');
  assert.throws(() => promoteAtlasEntry(claim, { entryId: 'other', observe: { pass: true } }),
    /does not name entry/);
});

test('user superset shares upstream as registry claims, status not laundered', () => {
  const user = createAtlasLayer({
    tier: 'user',
    id: 'oz.superset',
    entries: [{
      id: 'fixture.mine',
      label: 'mine',
      aliases: ['mine'],
      machineAddress: FIXTURE_ADDRESSES.yStorage,
      stateSchemaPath: 'registers[1]',
      verification: { status: 'read-verified' },
    }],
  });
  const pack = exportUserSuperset(user);
  assert.equal(pack.kind, 'corebump.atlas-superset');
  const imported = importAtlasSuperset(JSON.parse(JSON.stringify(pack)));
  assert.equal(imported.tier, 'registry');
  assert.equal(imported.entries[0].verification.status, 'read-verified');
  assert.equal(imported.entries[0].provenance.sourceKind, 'user-superset');
  assert.throws(
    () => createAtlasLayer({ tier: 'bundled', entries: imported.entries }),
    /bundled requires observe \+ poke/,
  );
});
