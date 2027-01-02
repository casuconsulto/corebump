#!/usr/bin/env node
// pokemon atlas local pipeline: the holder runs this against a
// rom (and optionally a save) on their own machine. map +
// evidence json comes out; rom/save/snapshot bytes never do.
//
//   node tools/pokemon-atlas.mjs plan --generation 2
//   node tools/pokemon-atlas.mjs probe --rom <path> [--save <path>]
//        [--core corebump.gameboy-color] [--quanta n]
//        [--script inputs.json] [--out export.json]
//   node tools/pokemon-atlas.mjs differential --rom <path>
//        [--save <path>] --direction right [--quanta n] [--out f]
//   node tools/pokemon-atlas.mjs verify --rom <path> [--save <path>]
//        --entry pokemon.gen2.player.x --poke 9
//        [--script inputs.json] [--expect n] [--out export.json]
//
// input script json: array of frames, each either an input object
// ({"dpad.right":1}) or {"repeat":16,"input":{"dpad.right":1}}.
// checkpoints matter: boot/title values prove nothing. seed with
// a save at an overworld checkpoint, or script the walk there.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { analyzeRom } from '../src/analyzer.js';
import {
  POKEMON_ATLAS_PACKS,
  pokemonAtlasPackFor,
  pokemonAtlasPlan,
  renderPokemonAtlasPlan,
} from '../src/pokemon-atlas.js';
import { AtlasRunner, assertCustodyClean } from '../src/runner-bridge.js';
import { Runtime, runtimeAssemblyForCore } from '../src/runtime.js';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    } else {
      args._.push(argv[i]);
    }
  }
  return args;
}

export function expandInputScript(script) {
  const frames = [];
  for (const step of script ?? []) {
    if (step && Number.isInteger(step.repeat)) {
      for (let i = 0; i < step.repeat; i += 1) frames.push(step.input ?? {});
    } else {
      frames.push(step ?? {});
    }
  }
  return frames;
}

function readScript(args) {
  const frames = args.script
    ? expandInputScript(JSON.parse(readFileSync(args.script, 'utf8')))
    : [];
  const quanta = Number(args.quanta ?? 0);
  while (frames.length < quanta) frames.push({});
  return frames;
}

function loadHolder(args) {
  if (!args.rom) throw new Error('needs --rom <path> (your local copy; it never leaves this machine)');
  const romBytes = readFileSync(args.rom);
  const coreId = args.core
    ?? (args.rom.toLowerCase().endsWith('.gbc') ? 'corebump.gameboy-color' : 'corebump.gameboy');
  const probe = new Runtime(runtimeAssemblyForCore(coreId));
  const title = probe.inspectMedia(romBytes).cartridge?.title ?? '';
  const pack = pokemonAtlasPackFor({ coreId, title });
  if (!pack) {
    throw new Error(
      `no pokemon candidate pack for title "${title}" on ${coreId}; `
      + `known titles: ${POKEMON_ATLAS_PACKS.flatMap((entry) => entry.titles).join(', ')}`,
    );
  }
  const persistentBytes = args.save ? readFileSync(args.save) : undefined;
  const runner = new AtlasRunner({ coreId, romBytes, persistentBytes });
  runner.handle({ type: 'open', coreId, romHash: runner.romHash });
  runner.handle({
    type: 'ingest-claims',
    pack: { id: pack.id, generation: pack.generation, titles: pack.titles },
    claims: pack.entries,
  });
  return { runner, pack, coreId, title, romBytes };
}

function analyzerSummary(coreId, romBytes) {
  try {
    const report = analyzeRom(coreId, romBytes);
    return {
      kind: report.kind,
      version: report.version,
      identity: report.identity,
      structure: {
        banks: report.structure?.banks?.length ?? null,
        entryPoints: report.structure?.entryPoints?.length ?? null,
      },
      code: {
        functions: report.code?.callGraph?.functions?.length ?? null,
        xrefTargets: report.code?.xrefGraph ? Object.keys(report.code.xrefGraph).length : null,
      },
      unknowns: report.unknowns?.length ?? null,
      note: 'summary only; full report stays local unless requested through the runner bridge analyze message',
    };
  } catch (error) {
    return { unavailable: error.message };
  }
}

function emit(args, payload) {
  assertCustodyClean(payload, 'export');
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  if (args.out) {
    writeFileSync(args.out, text);
    console.log(`wrote ${args.out} (map + evidence only; rom/save bytes never exported)`);
  } else {
    console.log(text);
  }
}

export function runPokemonAtlasCli(argv) {
  const args = parseArgs(argv);
  const command = args._[0] ?? 'plan';

  if (command === 'plan') {
    const generation = Number(args.generation ?? 2);
    const pack = POKEMON_ATLAS_PACKS.find((entry) => entry.generation === generation);
    if (!pack) throw new Error(`no pokemon candidate pack for generation ${generation}`);
    console.log(renderPokemonAtlasPlan(pokemonAtlasPlan(pack)));
    return;
  }

  const { runner, pack, coreId, title, romBytes } = loadHolder(args);

  if (command === 'probe') {
    const observation = runner.handle({ type: 'observe-entries', script: readScript(args) });
    emit(args, {
      kind: 'corebump.pokemon-atlas-export',
      version: 1,
      pack: { id: pack.id, generation: pack.generation, titles: pack.titles },
      coreId,
      title,
      romHash: runner.romHash,
      analyzer: analyzerSummary(coreId, romBytes),
      plan: pokemonAtlasPlan(pack),
      observation,
      export: runner.handle({ type: 'export' }).pack,
    });
    return;
  }

  if (command === 'differential') {
    const direction = args.direction ?? 'right';
    const quanta = Number(args.quanta ?? 240);
    const result = runner.handle({
      type: 'differential',
      baselineScript: expandInputScript([{ repeat: quanta, input: {} }]),
      variantScript: expandInputScript([{ repeat: quanta, input: { [`dpad.${direction}`]: 1 } }]),
    });
    const candidatePaths = new Set(pack.entries.map((entry) => entry.stateSchemaPath));
    const nominated = result.candidates.filter(
      (candidate) => candidatePaths.has(candidate.stateSchemaPath),
    );
    emit(args, {
      kind: 'corebump.pokemon-atlas-differential',
      version: 1,
      pack: { id: pack.id, generation: pack.generation },
      coreId,
      title,
      romHash: runner.romHash,
      direction,
      quanta,
      nominatedCandidates: nominated,
      silentCandidates: pack.entries
        .filter((entry) => !nominated.some(
          (candidate) => candidate.stateSchemaPath === entry.stateSchemaPath,
        ))
        .map((entry) => entry.id),
      movedLocations: result.candidates,
      note: 'a candidate that stays silent while a neighbor moves is a wrong claim; replace it from movedLocations, do not promote it',
    });
    return;
  }

  if (command === 'verify') {
    if (!args.entry) throw new Error('verify needs --entry <canonical id>');
    const script = readScript(args);
    const verification = runner.handle({
      type: 'verify',
      entryId: args.entry,
      observeScript: script,
      expectedFinalValue: args.expect === undefined ? undefined : Number(args.expect),
      pokeSetupScript: script,
      pokeValue: args.poke === undefined ? undefined : Number(args.poke),
      pokeSettleScript: expandInputScript([
        { repeat: Number(args['settle-quanta'] ?? 0), input: {} },
      ]),
    });
    emit(args, {
      kind: 'corebump.pokemon-atlas-export',
      version: 1,
      pack: { id: pack.id, generation: pack.generation, titles: pack.titles },
      coreId,
      title,
      romHash: runner.romHash,
      verification,
      export: runner.handle({ type: 'export' }).pack,
      warning: 'poke verification ran in a throwaway local session; the save file was read, never written',
    });
    return;
  }

  throw new Error(`unknown command: ${command} (plan | probe | differential | verify)`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runPokemonAtlasCli(process.argv.slice(2));
  } catch (error) {
    console.error(`pokemon-atlas: ${error.message}`);
    process.exit(2);
  }
}
