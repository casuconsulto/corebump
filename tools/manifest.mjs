// manifest tool: generates manifest.json from manifest.seed.json plus
// the core sources and declarations, with check mode that fails on
// drift between the committed and generated manifest.
//
// run: node tools/manifest.mjs --write   (generate manifest.json)
//      node tools/manifest.mjs --check   (fail if manifest.json drifted)

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

export function generateManifest(rootDir) {
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.seed.json'), 'utf8'));
  const contentFiles = MANIFEST_CONTENT_FILES.map((path) => ({
    path,
    text: readFileSync(join(rootDir, path), 'utf8'),
  }));
  return buildManifest({ seed, contentFiles });
}

export function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function checkManifestText(rootDir, committedText) {
  const generated = generateManifest(rootDir);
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
    const committedText = readFileSync(join(rootDir, 'manifest.json'), 'utf8');
    const result = checkManifestText(rootDir, committedText);
    if (!result.ok) {
      console.error(`manifest check failed: drift in ${result.differences.join(', ')}; run node tools/manifest.mjs --write`);
      process.exit(1);
    }
    console.log('manifest check passed: manifest.json matches the generated manifest');
  } else if (process.argv.includes('--write')) {
    const manifest = generateManifest(rootDir);
    writeFileSync(join(rootDir, 'manifest.json'), manifestText(manifest));
    console.log(`manifest written: ${manifest.identity.id} v${manifest.version}, content hash ${manifest.contentHash.slice(0, 12)}…, derived accuracy tier ${manifest.accuracy.derivedTier}`);
  } else {
    console.error('usage: node tools/manifest.mjs --write | --check');
    process.exit(2);
  }
}
