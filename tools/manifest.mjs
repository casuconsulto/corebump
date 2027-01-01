// manifest tool: generates one manifest per core (manifest.json for
// chip-8, manifest.gameboy.json for game boy) from each core's seed
// file plus its sources and declarations, with check mode that fails
// on drift between committed and generated manifests.
//
// run: node tools/manifest.mjs --write   (generate manifest.json)
//      node tools/manifest.mjs --check   (fail if manifest.json drifted)

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { gameboyColorDeclaration, gameboyDeclaration } from '../src/gameboy-core.js';
import { GAMEBOY_STATE_SCHEMA } from '../src/gameboy-state-schema.js';
import { GAMEBOY_COLOR_STATE_SCHEMA } from '../src/gameboy-color-state-schema.js';
import { nesDeclaration } from '../src/nes-core.js';
import { snesDeclaration } from '../src/snes-core.js';
import { gbaDeclaration } from '../src/gba-core.js';
import { GBA_STATE_SCHEMA } from '../src/gba-state-schema.js';
import { NES_STATE_SCHEMA } from '../src/nes-state-schema.js';
import { SNES_STATE_SCHEMA } from '../src/snes-state-schema.js';
import { buildManifest, checkManifest } from '../src/manifest.js';

// the core component's content files: what the content hash covers
// and what the permissions scan observes. shell/runtime/atlas are
// separate components in the assembly profile with their own declared
// permissions.
export const MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/state-schema.js',
  'src/chip8-core.js',
];

export const GAMEBOY_MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/gameboy-state-schema.js',
  'src/gameboy-color-state-schema.js',
  'src/gameboy-core.js',
  'src/link.js',
];

export const GAMEBOY_COLOR_MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/gameboy-state-schema.js',
  'src/gameboy-color-state-schema.js',
  'src/gameboy-core.js',
  'src/link.js',
];

export const NES_MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/nes-state-schema.js',
  'src/nes-core.js',
];

export const SNES_MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/snes-state-schema.js',
  'src/snes-core.js',
];

export const GBA_MANIFEST_CONTENT_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/gba-state-schema.js',
  'src/gba-core.js',
];

export const MANIFEST_SETS = [
  {
    coreId: 'corebump.chip8',
    seedPath: 'manifest.seed.json',
    manifestPath: 'manifest.json',
    contentFiles: MANIFEST_CONTENT_FILES,
  },
  {
    coreId: 'corebump.gameboy',
    seedPath: 'manifest.gameboy.seed.json',
    manifestPath: 'manifest.gameboy.json',
    contentFiles: GAMEBOY_MANIFEST_CONTENT_FILES,
  },
  {
    coreId: 'corebump.gameboy-color',
    seedPath: 'manifest.gameboy-color.seed.json',
    manifestPath: 'manifest.gameboy-color.json',
    contentFiles: GAMEBOY_COLOR_MANIFEST_CONTENT_FILES,
  },
  {
    coreId: 'corebump.nes',
    seedPath: 'manifest.nes.seed.json',
    manifestPath: 'manifest.nes.json',
    contentFiles: NES_MANIFEST_CONTENT_FILES,
  },
  {
    coreId: 'corebump.snes',
    seedPath: 'manifest.snes.seed.json',
    manifestPath: 'manifest.snes.json',
    contentFiles: SNES_MANIFEST_CONTENT_FILES,
  },
  {
    coreId: 'corebump.gba',
    seedPath: 'manifest.gba.seed.json',
    manifestPath: 'manifest.gba.json',
    contentFiles: GBA_MANIFEST_CONTENT_FILES,
  },
];

function readContentFiles(rootDir, paths) {
  return paths.map((path) => ({
    path,
    text: readFileSync(join(rootDir, path), 'utf8'),
  }));
}

export function generateManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, MANIFEST_CONTENT_FILES),
  });
}

export function generateGameboyManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.gameboy.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, GAMEBOY_MANIFEST_CONTENT_FILES),
    declaration: gameboyDeclaration(),
    stateSchema: GAMEBOY_STATE_SCHEMA,
    stateSchemaPublishedAt: 'docs/gameboy-state-schema.md and src/gameboy-state-schema.js',
  });
}

export function generateGameboyColorManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.gameboy-color.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, GAMEBOY_COLOR_MANIFEST_CONTENT_FILES),
    declaration: gameboyColorDeclaration(),
    stateSchema: GAMEBOY_COLOR_STATE_SCHEMA,
    stateSchemaPublishedAt: 'docs/gameboy-color.md and src/gameboy-color-state-schema.js',
  });
}

export function generateNesManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.nes.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, NES_MANIFEST_CONTENT_FILES),
    declaration: nesDeclaration(),
    stateSchema: NES_STATE_SCHEMA,
    stateSchemaPublishedAt: 'docs/nes-state-schema.md and src/nes-state-schema.js',
  });
}

export function generateSnesManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.snes.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, SNES_MANIFEST_CONTENT_FILES),
    declaration: snesDeclaration(),
    stateSchema: SNES_STATE_SCHEMA,
    stateSchemaPublishedAt: 'docs/snes-state-schema.md and src/snes-state-schema.js',
  });
}

export function generateGbaManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.gba.seed.json'), 'utf8'));
  return buildManifest({
    seed,
    contentFiles: readContentFiles(rootDir, GBA_MANIFEST_CONTENT_FILES),
    declaration: gbaDeclaration(),
    stateSchema: GBA_STATE_SCHEMA,
    stateSchemaPublishedAt: 'docs/gba-state-schema.md and src/gba-state-schema.js',
  });
}

export function generateManifests(rootDir) {
  return [
    { path: 'manifest.json', manifest: generateManifest(rootDir) },
    { path: 'manifest.gameboy.json', manifest: generateGameboyManifest(rootDir) },
    { path: 'manifest.gameboy-color.json', manifest: generateGameboyColorManifest(rootDir) },
    { path: 'manifest.nes.json', manifest: generateNesManifest(rootDir) },
    { path: 'manifest.snes.json', manifest: generateSnesManifest(rootDir) },
    { path: 'manifest.gba.json', manifest: generateGbaManifest(rootDir) },
  ];
}

export function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function checkManifestText(rootDir, committedText, generatedManifest) {
  const generated = generatedManifest ?? generateManifest(rootDir);
  let committed;
  try {
    committed = JSON.parse(committedText);
  } catch {
    return { ok: false, differences: ['<unparseable manifest.json>'] };
  }
  return checkManifest(committed, generated);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--check')) {
    let failed = false;
    for (const { path, manifest } of generateManifests(rootDir)) {
      const committedText = readFileSync(join(rootDir, path), 'utf8');
      const result = checkManifestText(rootDir, committedText, manifest);
      if (!result.ok) {
        console.error(`manifest check failed: ${path} drift in ${result.differences.join(', ')}; run node tools/manifest.mjs --write`);
        failed = true;
      }
    }
    if (failed) process.exit(1);
    console.log('manifest check passed: manifest.json, manifest.gameboy.json, manifest.gameboy-color.json, manifest.nes.json, manifest.snes.json, and manifest.gba.json match the generated manifests');
  } else if (process.argv.includes('--write')) {
    for (const { path, manifest } of generateManifests(rootDir)) {
      writeFileSync(join(rootDir, path), manifestText(manifest));
      console.log(`manifest written: ${path} ${manifest.identity.id} v${manifest.version}, content hash ${manifest.contentHash.slice(0, 12)}…, derived accuracy tier ${manifest.accuracy.derivedTier}`);
    }
  } else {
    console.error('usage: node tools/manifest.mjs --write | --check');
    process.exit(2);
  }
}
