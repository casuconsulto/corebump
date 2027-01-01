import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { bundledAtlasLayer, createAtlasLayer, resolveAtlasLayers } from '../src/atlas-layers.js';
import { keypadMaskToValues } from '../src/input.js';
import { diffObservations, drillDownBytes, observeMachine } from '../src/observation.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';

function fixtureAtlas() {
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
    }],
  });
  return resolveAtlasLayers([bundledAtlasLayer(FIXTURE_ATLAS_PACK), user]);
}

function pressCycle(runtime, key) {
  for (let count = 0; count < 3; count += 1) runtime.step(keypadMaskToValues(1 << key));
  for (let count = 0; count < 8; count += 1) runtime.step(keypadMaskToValues(0));
}

test('observation: semantic names, values, provenance, status — no bytes by default', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  for (let count = 0; count < 5; count += 1) runtime.step(keypadMaskToValues(0));
  const atlas = fixtureAtlas();
  const observation = observeMachine(runtime, atlas, { points: ['x', 'fixture.key-counter'] });
  assert.equal(observation.values[0].id, 'fixture.sprite-x'); // canonical, alias resolved
  assert.equal(observation.values[0].value, 10);
  assert.equal(observation.values[0].layer, 'user');
  assert.match(observation.text, /fixture\.sprite-x \(my x\) = 10 \[user, unverified\]/);
  assert.match(observation.text, /fixture\.key-counter .* = 0 \[bundled, observe-and-poke\]/);
  assert.doesNotMatch(observation.text, /memory\[/);
});

test('observation diff: only what changed, in language', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  for (let count = 0; count < 5; count += 1) runtime.step(keypadMaskToValues(0));
  const atlas = fixtureAtlas();
  const before = observeMachine(runtime, atlas);
  pressCycle(runtime, 6);
  const after = observeMachine(runtime, atlas);
  const diff = diffObservations(before, after);
  const byId = Object.fromEntries(diff.changes.map((change) => [change.id, change]));
  assert.deepEqual(
    { from: byId['fixture.sprite-x'].from, to: byId['fixture.sprite-x'].to },
    { from: 10, to: 12 },
  );
  assert.deepEqual(
    { from: byId['fixture.key-counter'].from, to: byId['fixture.key-counter'].to },
    { from: 0, to: 1 },
  );
  assert.match(diff.text, /fixture\.sprite-x \(my x\): 10 -> 12/);
  const noChange = diffObservations(after, observeMachine(runtime, atlas));
  assert.equal(noChange.changes.length, 0);
  assert.match(noChange.text, /no semantic change/);
});

test('observation budget truncates labeled, never silently', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  runtime.step(keypadMaskToValues(0));
  const atlas = fixtureAtlas();
  const observation = observeMachine(runtime, atlas, { budget: { maxEntries: 1 } });
  assert.equal(observation.values.length, 1);
  assert.equal(observation.truncatedEntries, 1);
  assert.match(observation.text, /1 more entries truncated by budget/);
  const charBudget = observeMachine(runtime, atlas, { budget: { maxChars: 40 } });
  assert.match(charBudget.text, /truncated by char budget/);
});

test('drill-down: bytes on explicit request, budgeted', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  for (let count = 0; count < 5; count += 1) runtime.step(keypadMaskToValues(0));
  pressCycle(runtime, 6); // redraw stores x/y/counter to the storage bytes
  const drill = drillDownBytes(runtime, { address: FIXTURE_ADDRESSES.storage, length: 3 });
  assert.deepEqual(drill.bytes, [12, 8, 1]); // x=12, y=8, counter=1 stored at redraw
  assert.match(drill.text, /memory\[0x259\.\.\+3\] = 0c 08 01/);
  const capped = drillDownBytes(runtime, { address: 0x200, length: 9999 }, { maxBytes: 8 });
  assert.equal(capped.bytes.length, 8);
  assert.equal(capped.truncated, true);
  assert.match(capped.text, /truncated by budget/);
  const path = drillDownBytes(runtime, { statePath: 'registers[0]' });
  assert.equal(path.value, 12);
  assert.throws(() => drillDownBytes(runtime, { address: 99999, length: 4 }), /outside memory/);
});
