// pokemon atlas pipeline, synthetic only: hand-authored fixtures
// retitled in-memory. no commercial rom is fetched, held, or needed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { GAMEBOY_COLOR_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-color-fixture-rom.js';
import {
  createAtlasLayer,
  differentialWatch,
  promoteAtlasEntry,
  verifyAtlasEntry,
} from '../src/atlas-layers.js';
import {
  POKEMON_ATLAS_PACKS,
  pokemonAtlasClaims,
  pokemonAtlasPackFor,
  pokemonAtlasPlan,
  probePokemonAtlas,
  renderPokemonAtlasPlan,
} from '../src/pokemon-atlas.js';
import {
  AtlasRunner,
  assertCustodyClean,
  importRunnerExport,
} from '../src/runner-bridge.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';
import { expandInputScript, runPokemonAtlasCli } from '../tools/pokemon-atlas.mjs';

function retitled(bytes, title) {
  const rom = Uint8Array.from(bytes);
  for (let address = 0x0134; address <= 0x0143; address += 1) rom[address] = 0;
  for (let index = 0; index < title.length; index += 1) {
    rom[0x0134 + index] = title.charCodeAt(index);
  }
  let checksum = 0;
  for (let address = 0x0134; address <= 0x014c; address += 1) {
    checksum = (checksum - rom[address] - 1) & 0xff;
  }
  rom[0x014d] = checksum;
  return rom;
}

const GEN1_ROM = retitled(GAMEBOY_FIXTURE_ROM_BYTES, 'POKEMON RED');
const GEN2_ROM = retitled(GAMEBOY_COLOR_FIXTURE_ROM_BYTES, 'POKEMON_GLDAAUE');

test('candidate packs: selection by title+core, all unverified, provenance labeled', () => {
  const gen1 = pokemonAtlasPackFor({ coreId: 'corebump.gameboy', title: 'POKEMON RED' });
  const gen2 = pokemonAtlasPackFor({ coreId: 'corebump.gameboy-color', title: 'POKEMON_GLDAAUE' });
  assert.equal(gen1.generation, 1);
  assert.equal(gen2.generation, 2);
  assert.equal(pokemonAtlasPackFor({ coreId: 'corebump.gameboy', title: 'POKEMON_GLDAAUE' }), null);
  assert.equal(pokemonAtlasPackFor({ title: 'COREBUMP GB' }), null);
  for (const pack of POKEMON_ATLAS_PACKS) {
    assert.equal(pack.tier, 'registry');
    for (const entry of pack.entries) {
      assert.equal(entry.verification.status, 'unverified', entry.id);
      assert.ok(entry.provenance.sourceKind, entry.id);
      assert.ok(entry.provenance.detail.confidence, entry.id);
      assert.ok(entry.verification.observe && entry.verification.poke, entry.id);
    }
    const ids = pack.entries.map((entry) => entry.id);
    assert.ok(ids.some((id) => id.endsWith('.player.x')));
    assert.ok(ids.some((id) => id.includes('badges')));
    assert.ok(ids.some((id) => id.endsWith('.party.count')));
  }
  // gen2 map/coords are the low-confidence hypothesis, said out loud
  const gen2x = gen2.entries.find((entry) => entry.id === 'pokemon.gen2.player.x');
  assert.equal(gen2x.provenance.detail.confidence, 'low');
  assert.equal(gen2x.provenance.sourceKind, 'llm-label');
  assert.equal(gen2x.machineBank, 1);
  assert.equal(gen2x.stateSchemaPath, 'wram[5165]');
  const plan = renderPokemonAtlasPlan(pokemonAtlasPlan(gen2));
  assert.match(plan, /low confidence/);
  assert.match(plan, /never save after a poke/);
});

test('claims ingest unverified and the bundled gate refuses them', () => {
  const pack = POKEMON_ATLAS_PACKS[1];
  const claims = pokemonAtlasClaims(pack);
  assert.equal(claims.length, pack.entries.length);
  for (const claim of claims) {
    assert.equal(claim.verification.status, 'unverified');
    assert.equal(claim.provenance.layer, 'registry');
  }
  assert.throws(
    () => createAtlasLayer({ tier: 'bundled', id: pack.id, entries: claims }),
    /bundled requires observe \+ poke/,
  );
  const registry = createAtlasLayer({ tier: 'registry', id: pack.id, entries: claims });
  assert.equal(registry.entries.length, claims.length);
});

test('probe reads wram candidates bank-exact on synthetic gen1/gen2', () => {
  for (const [coreId, rom, pack] of [
    ['corebump.gameboy', GEN1_ROM, POKEMON_ATLAS_PACKS[0]],
    ['corebump.gameboy-color', GEN2_ROM, POKEMON_ATLAS_PACKS[1]],
  ]) {
    const runtime = new Runtime(runtimeAssemblyForCore(coreId));
    runtime.loadMedia(rom);
    const x = pack.entries.find((entry) => entry.id.endsWith('.player.x'));
    runtime.applyMutator({ type: 'poke-state-path', path: x.stateSchemaPath, value: 9 });
    const probe = probePokemonAtlas(runtime, pack);
    const reading = probe.values.find((value) => value.id === x.id);
    assert.equal(reading.value, 9);
    assert.equal(reading.machineValue, 9);
    assert.equal(reading.status, 'unverified');
    assert.ok(probe.romHash);
  }
});

test('differential nominates moved wram locations; verify observe+poke promotes', () => {
  const makeRuntime = () => new Runtime(runtimeAssemblyForCore('corebump.gameboy'));
  const result = differentialWatch({
    makeRuntime,
    romBytes: GEN1_ROM,
    baselineScript: expandInputScript([{ repeat: 120, input: {} }]),
    variantScript: expandInputScript([{ repeat: 120, input: { 'dpad.right': 1 } }]),
  });
  assert.ok(
    result.candidates.some((candidate) => candidate.kind === 'wram'),
    'moved wram bytes are nominated by state-schema path',
  );

  const pack = POKEMON_ATLAS_PACKS[0];
  const entry = pokemonAtlasClaims(pack)
    .find((claim) => claim.id === 'pokemon.gen1.player.x');
  const evidence = verifyAtlasEntry({
    makeRuntime,
    romBytes: GEN1_ROM,
    entry,
    observeScript: expandInputScript([{ repeat: 10, input: {} }]),
    expectedFinalValue: 0,
    pokeValue: 7,
  });
  assert.equal(evidence.observe.pass, true);
  assert.equal(evidence.poke.pass, true);
  assert.equal(promoteAtlasEntry(entry, evidence).verification.status, 'observe-and-poke');

  const failed = verifyAtlasEntry({
    makeRuntime,
    romBytes: GEN1_ROM,
    entry,
    observeScript: [],
    expectedFinalValue: 42,
    pokeValue: 7,
  });
  assert.equal(failed.observe.pass, false);
  assert.equal(promoteAtlasEntry(entry, failed).verification.status, 'unverified');
});

test('runner bridge: ingest pack, observe, verify, export map+evidence only', () => {
  const pack = POKEMON_ATLAS_PACKS[1];
  const runner = new AtlasRunner({ coreId: pack.coreId, romBytes: GEN2_ROM });
  runner.handle({ type: 'open', coreId: pack.coreId, romHash: runner.romHash });
  const ingested = runner.handle({
    type: 'ingest-claims',
    pack: { id: pack.id, generation: pack.generation, titles: pack.titles },
    claims: pack.entries,
  });
  assert.equal(ingested.entries.length, pack.entries.length);
  assert.ok(ingested.entries.every((entry) => entry.verification.status === 'unverified'));

  const observation = runner.handle({
    type: 'observe-entries',
    script: expandInputScript([{ repeat: 30, input: {} }]),
  });
  assert.equal(observation.values.length, pack.entries.length);
  assert.ok(observation.values.every((value) => value.status === 'unverified'));

  const verification = runner.handle({
    type: 'verify',
    entryId: 'pokemon.gen2.party.count',
    observeScript: [],
    expectedFinalValue: 0,
    pokeValue: 3,
  });
  assert.equal(verification.status, 'observe-and-poke');

  const exported = runner.handle({ type: 'export' }).pack;
  assert.equal(exported.pack.id, pack.id);
  assert.equal(exported.romHash, runner.romHash);
  assertCustodyClean(exported, 'export');
  const wire = JSON.stringify(exported);
  assert.ok(!wire.includes('romBytes'));
  assert.ok(!/[A-Za-z0-9+/]{200,}={0,2}/.test(wire), 'no long base64 payload crosses');

  const registry = importRunnerExport(exported, { tier: 'registry' });
  assert.equal(registry.entries.length, pack.entries.length);
  assert.throws(() => importRunnerExport(exported, { tier: 'bundled' }), /bundled/);
});

test('cli probe/differential/verify on a local synthetic rom export evidence only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corebump-pokemon-atlas-'));
  const romPath = join(dir, 'synthetic.gbc');
  writeFileSync(romPath, GEN2_ROM);

  const probeOut = join(dir, 'probe.json');
  runPokemonAtlasCli(['probe', '--rom', romPath, '--quanta', '30', '--out', probeOut]);
  const probe = JSON.parse(readFileSync(probeOut, 'utf8'));
  assert.equal(probe.kind, 'corebump.pokemon-atlas-export');
  assert.equal(probe.title, 'POKEMON_GLDAAUE');
  assert.equal(probe.observation.values.length, POKEMON_ATLAS_PACKS[1].entries.length);
  assert.ok(probe.analyzer.identity.romHash.value === probe.romHash);
  assertCustodyClean(probe, 'export');

  const diffOut = join(dir, 'differential.json');
  runPokemonAtlasCli([
    'differential', '--rom', romPath, '--direction', 'right', '--quanta', '60', '--out', diffOut,
  ]);
  const differential = JSON.parse(readFileSync(diffOut, 'utf8'));
  assert.equal(differential.kind, 'corebump.pokemon-atlas-differential');
  assert.ok(Array.isArray(differential.silentCandidates));

  const verifyOut = join(dir, 'verify.json');
  runPokemonAtlasCli([
    'verify', '--rom', romPath, '--entry', 'pokemon.gen2.badges.johto',
    '--expect', '0', '--poke', '5', '--out', verifyOut,
  ]);
  const verified = JSON.parse(readFileSync(verifyOut, 'utf8'));
  assert.equal(verified.verification.status, 'observe-and-poke');
  assert.match(verified.warning, /never written/);
});

test('poke-state-path mutation is durable across quanta and snapshot/restore (synthetic)', () => {
  const pack = POKEMON_ATLAS_PACKS[1];
  const x = pack.entries.find((entry) => entry.id === 'pokemon.gen2.player.x');
  const runtime = new Runtime(runtimeAssemblyForCore('corebump.gameboy-color'));
  runtime.loadMedia(GEN2_ROM);
  for (let i = 0; i < 30; i += 1) runtime.step({});
  runtime.applyMutator({ type: 'poke-state-path', path: x.stateSchemaPath, value: 17 });
  assert.equal(probePokemonAtlas(runtime, pack).values.find((v) => v.id === x.id).value, 17);
  for (let i = 0; i < 120; i += 1) runtime.step({});
  assert.equal(probePokemonAtlas(runtime, pack).values.find((v) => v.id === x.id).value, 17,
    'synthetic program does not overwrite wram candidate; a real-game revert means game overwrite/cache or wrong candidate');
  const snapshot = runtime.snapshot();
  runtime.applyMutator({ type: 'poke-state-path', path: x.stateSchemaPath, value: 3 });
  runtime.restore(snapshot);
  assert.equal(probePokemonAtlas(runtime, pack).values.find((v) => v.id === x.id).value, 17);
});
