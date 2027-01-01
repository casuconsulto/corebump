import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { bundledAtlasLayer, createAtlasLayer, resolveAtlasLayers } from '../src/atlas-layers.js';
import { sha256Hex } from '../src/hash.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import {
  canonicalizeScenario,
  exportSuitePack,
  freeformToConstrained,
  importSuitePack,
  normalizeScenario,
  parseScenarioPlain,
  renderScenarioPlain,
  runScenario,
  scenario,
  scenarioTranslatable,
} from '../src/scenario.js';
import { pred } from '../src/tools.js';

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

const pressCycle = (builder, key) => builder.press(`key.${key}`, 3).wait(8);

// ---- conformance corpus: builder -> plain -> ast and back -------------

const corpus = [
  () => pressCycle(scenario('move right twice').budget(200), 6),
  () => {
    let builder = scenario('counter reaches two')
      .core('corebump.chip8')
      .romHash(sha256Hex(FIXTURE_ROM_BYTES))
      .atlasLayers(['bundled', 'user'])
      .observationPoints(['fixture.sprite-x', 'fixture.key-counter'])
      .budget(300);
    builder = pressCycle(builder, 6);
    builder = pressCycle(builder, 6);
    return builder
      .observe('after-two-presses')
      .assertWithin(pred.atlas('fixture.key-counter').gte(2), 60)
      .assertAtEnd(pred.atlas('fixture.sprite-x').eq(14))
      .invariant(pred.machine('registers[0]').lte(63));
  },
  () => scenario('poke and wait')
    .budget(120)
    .wait(5)
    .pokeAtlas('fixture.sprite-x', 40)
    .press('key.5', 3)
    .waitUntil(pred.atlas('fixture.key-counter').gte(1), 30)
    .assertAtEnd(pred.all(
      pred.atlas('fixture.sprite-x').eq(40),
      pred.not(pred.session('quantum').lt(10)),
    )),
  () => scenario('bindings and composites')
    .budget(90)
    .binding({
      hook: 'frame',
      condition: pred.atlas('fixture.sprite-x').gte(12),
      action: { kind: 'log', sink: 'log.console', message: 'x moved' },
    })
    .binding({
      hook: 'quantum-boundary',
      condition: pred.any(pred.machine('registers[2]').changed(), pred.never()),
      action: { kind: 'pause' },
    })
    .seedSnapshot('fixture-start')
    .wait(10)
    .pokeRegister(3, 7)
    .pokeMemory(601, 20)
    .assertAtEnd(pred.always()),
];

test('conformance corpus: builder -> plain -> ast round-trips exactly', () => {
  for (const build of corpus) {
    const ast = build().build();
    const plain = renderScenarioPlain(ast);
    const reparsed = parseScenarioPlain(plain);
    assert.deepEqual(reparsed, normalizeScenario(ast), `round-trip failed for: ${ast.goal}\n${plain}`);
    // and plain -> ast -> plain -> ast is stable too
    const plainAgain = renderScenarioPlain(reparsed);
    assert.equal(plainAgain, plain);
    assert.deepEqual(parseScenarioPlain(plainAgain), reparsed);
  }
});

test('plain language is the readable artifact a human confirms', () => {
  const ast = pressCycle(scenario('move right').budget(100), 6)
    .assertAtEnd(pred.atlas('fixture.sprite-x').eq(12))
    .build();
  assert.equal(renderScenarioPlain(ast), [
    'goal: move right',
    'core: corebump.chip8',
    'budget: 100 quanta',
    'atlas-layers: bundled',
    'route:',
    '  press key.6 for 3 quanta',
    '  wait 8 quanta',
    'assert at end: atlas fixture.sprite-x == 12',
  ].join('\n'));
  assert.throws(() => parseScenarioPlain('goal: x\nroute:\n  frobnicate'), /line 3/);
  assert.throws(() => parseScenarioPlain('goal: x\njs: whatever'), /js-only/);
});

test('js escape hatch is labeled untranslatable everywhere', () => {
  const ast = scenario('js step')
    .jsStep('custom poke', ({ session }) => session.pokeRegister(0, 33))
    .build();
  assert.equal(scenarioTranslatable(ast), false);
  assert.throws(() => renderScenarioPlain(ast), /untranslatable/);
  const jsCondition = scenario('js condition')
    .assertAtEnd(pred.js(() => true, { label: 'always-ish', reads: ['session.quantum'] }))
    .build();
  assert.equal(scenarioTranslatable(jsCondition), false);
  assert.throws(() => renderScenarioPlain(jsCondition), /untranslatable/);
});

// ---- harness ------------------------------------------------------------

test('harness: deterministic verdict with evidence and bit-exact replay', () => {
  let builder = scenario('counter reaches two, x moves')
    .romHash(sha256Hex(FIXTURE_ROM_BYTES))
    .observationPoints(['x', 'fixture.key-counter']) // alias in, canonical stored
    .budget(200);
  builder = pressCycle(builder, 6);
  builder = pressCycle(builder, 6);
  const ast = builder
    .observe('end-state')
    .assertWithin(pred.atlas('fixture.key-counter').gte(2), 60)
    .assertAtEnd(pred.atlas('x').eq(14))
    .invariant(pred.machine('registers[0]').lte(63))
    .build();
  const atlas = fixtureAtlas();
  const verdict = runScenario(ast, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(verdict.pass, true, verdict.failures.join('; '));
  assert.equal(verdict.quantaRun, 22);
  const within = verdict.assertions.find((entry) => entry.mode === 'within');
  assert.match(within.evidence, /first held at q=/);
  assert.equal(verdict.observations[0].observation.values[0].id, 'fixture.sprite-x');
  assert.equal(verdict.observations[0].observation.values[0].value, 14);
  // replay reproduces the run bit-exactly
  const replay = Runtime.replay({
    rom: FIXTURE_ROM_BYTES,
    header: verdict.replay.header,
    events: verdict.replay.events,
  });
  assert.equal(replay.finalStateHash, verdict.finalStateHash);
  // same scenario, same verdict (determinism)
  const again = runScenario(ast, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(again.finalStateHash, verdict.finalStateHash);
  assert.deepEqual(again.assertions, verdict.assertions);
});

test('harness: failures are named with evidence, budget is a hard stop', () => {
  const atlas = fixtureAtlas();
  const failing = scenario('impossible')
    .budget(50)
    .wait(10)
    .assertAtEnd(pred.atlas('fixture.sprite-x').eq(99))
    .invariant(pred.machine('registers[0]').gte(50))
    .build();
  const verdict = runScenario(failing, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(verdict.pass, false);
  assert.ok(verdict.failures.some((failure) => failure.includes('does not hold at end')));
  assert.ok(verdict.failures.some((failure) => failure.includes('first violated at q=')));

  const overBudget = scenario('too long').budget(10).wait(50).build();
  const budgetVerdict = runScenario(overBudget, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(budgetVerdict.pass, false);
  assert.equal(budgetVerdict.quantaRun, 10);
  assert.equal(budgetVerdict.budget.exceeded, true);

  const timeout = scenario('never happens')
    .budget(100)
    .waitUntil(pred.atlas('fixture.key-counter').gte(5), 20)
    .build();
  const timeoutVerdict = runScenario(timeout, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(timeoutVerdict.pass, false);
  assert.ok(timeoutVerdict.failures[0].includes('wait-until timed out'));

  const wrongRom = scenario('pinned').romHash('0'.repeat(64)).wait(1).build();
  assert.throws(
    () => runScenario(wrongRom, { romBytes: FIXTURE_ROM_BYTES, atlas }),
    /rom hash does not match/,
  );
});

test('harness: apparatus bindings, seed snapshot, poke steps', () => {
  const atlas = fixtureAtlas();
  const seedRuntime = new Runtime(defaultRuntimeAssembly());
  seedRuntime.loadMedia(FIXTURE_ROM_BYTES);
  for (let count = 0; count < 5; count += 1) seedRuntime.step({});
  const ast = scenario('seeded poke')
    .seedSnapshot('fixture-start')
    .budget(60)
    .binding({
      hook: 'frame',
      condition: pred.atlas('fixture.key-counter').gte(1),
      action: { kind: 'log', sink: 'log.console', message: 'counted' },
    })
    .pokeAtlas('x', 40)
    .press('key.5', 3)
    .wait(8)
    .assertAtEnd(pred.atlas('fixture.sprite-x').eq(40))
    .build();
  const verdict = runScenario(ast, {
    romBytes: FIXTURE_ROM_BYTES,
    atlas,
    seedSnapshots: { 'fixture-start': seedRuntime.snapshot() },
    permissions: ['log.console'],
  });
  assert.equal(verdict.pass, true, verdict.failures.join('; '));
  assert.ok(verdict.bindingFires >= 1);
  assert.ok(verdict.logConsole.some((entry) => entry.message === 'counted'));
  assert.throws(
    () => runScenario(ast, { romBytes: FIXTURE_ROM_BYTES, atlas }),
    /seed snapshot not supplied/,
  );
});

test('canonicalization: aliases become canonical ids in shared artifacts', () => {
  const atlas = fixtureAtlas();
  const ast = scenario('alias user')
    .observationPoints(['x'])
    .pokeAtlas('x', 20)
    .assertAtEnd(pred.atlas('x').eq(20))
    .build();
  const canonical = canonicalizeScenario(ast, atlas);
  assert.deepEqual(canonical.apparatus.observationPoints, ['fixture.sprite-x']);
  assert.equal(canonical.route[0].entryId, 'fixture.sprite-x');
  assert.equal(canonical.assertions[0].condition.path, 'fixture.sprite-x');
  assert.doesNotMatch(renderScenarioPlain(canonical), /atlas x /);
});

// ---- freeform pipeline ----------------------------------------------------

test('freeform pipeline: constrained text is the artifact, never straight to ast', async () => {
  const stubTranslator = async (freeform) => {
    assert.match(freeform, /move the sprite right/);
    return [
      'goal: move the sprite right once',
      'core: corebump.chip8',
      'budget: 100 quanta',
      'atlas-layers: bundled',
      'route:',
      '  press key.6 for 3 quanta',
      '  wait 8 quanta',
      'assert at end: atlas fixture.sprite-x == 12',
    ].join('\n');
  };
  const translation = await freeformToConstrained(
    'move the sprite right once and check it moved',
    stubTranslator,
  );
  assert.equal(translation.artifact, 'constrained-plain-language');
  assert.equal(translation.confirmable, true);
  assert.match(translation.constrainedText, /press key\.6/);
  // the ast came from parsing the constrained text, and runs
  const verdict = runScenario(translation.ast, {
    romBytes: FIXTURE_ROM_BYTES,
    atlas: fixtureAtlas(),
  });
  assert.equal(verdict.pass, true, verdict.failures.join('; '));

  // a translator returning an ast object is refused by name
  await assert.rejects(
    freeformToConstrained('whatever', async () => ({ kind: 'scenario' })),
    /never llm straight to ast/,
  );
  // invalid constrained text fails validation, no ast produced
  await assert.rejects(
    freeformToConstrained('whatever', async () => 'goal: x\nroute:\n  dance'),
    /line 3/,
  );
});

// ---- suite packs -----------------------------------------------------------

test('suite packs: declarative travels, js labeled and refused on import', () => {
  const atlas = fixtureAtlas();
  const good = pressCycle(scenario('shared route').budget(100), 6)
    .assertAtEnd(pred.atlas('x').eq(12))
    .build();
  const pack = exportSuitePack([good], { atlas });
  assert.equal(pack.kind, 'corebump.scenario-suite');
  assert.equal(pack.jsEntries.length, 0);
  // canonical ids in the pack, no alias dependence, no rom bytes
  const packText = JSON.stringify(pack);
  assert.match(packText, /fixture\.sprite-x/);
  assert.doesNotMatch(packText, /"path":"x"/);
  const imported = importSuitePack(JSON.parse(packText));
  const verdict = runScenario(imported[0], { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(verdict.pass, true, verdict.failures.join('; '));

  const withJs = exportSuitePack([
    good,
    scenario('js one').jsStep('custom', () => {}).build(),
  ], { atlas });
  assert.equal(withJs.scenarios.length, 1);
  assert.equal(withJs.jsEntries.length, 1);
  assert.equal(withJs.jsEntries[0].declarative, null);
  assert.throws(() => importSuitePack(withJs), /refused on import/);
});
