import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { canonicalHashHex } from '../src/hash.js';
import { CHIP8_INPUT_MANIFEST, GAMEBOY_FIELDS, GAMEBOY_INPUT_MANIFEST, KEYPAD_FIELDS } from '../src/input.js';
import {
  buildManifest,
  checkManifest,
  crossCheckPermissions,
  scanSourceForPermissions,
} from '../src/manifest.js';
import { checkManifestText, generateGameboyManifest, generateManifest, generateManifests, manifestText } from '../tools/manifest.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

test('manifest generation carries every required field', () => {
  const manifest = generateManifest(rootDir);
  assert.equal(manifest.identity.id, 'corebump.chip8');
  assert.equal(manifest.kind, 'core');
  assert.equal(manifest.version, '0.1.0');
  assert.equal(manifest.contentHash.length, 64);
  assert.ok(manifest.contentFiles.includes('src/chip8-core.js'));
  assert.equal(manifest.system, 'CHIP-8');
  assert.ok(manifest.capabilities.provided.length >= 8);
  assert.ok(manifest.capabilities.provided.every((capability) => typeof capability.apiVersion === 'number'));
  assert.deepEqual(manifest.capabilities.required, []);
  assert.deepEqual(manifest.inputSubset.fields, KEYPAD_FIELDS);
  assert.equal(manifest.inputSubset.manifestHash, CHIP8_INPUT_MANIFEST.hash);
  assert.equal(manifest.stateSchema.version, 1);
  assert.equal(manifest.stateSchema.completeness, 'complete');
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.ok(manifest.accuracy.areas.length >= 8);
  assert.ok(manifest.license.declared.includes('mpl-2.0'));
  assert.deepEqual(manifest.dependencies, []);
  assert.equal(manifest.registry.reviewState, 'unreviewed');
  assert.equal(manifest.quirks.profile, 'vip');
  assert.equal(manifest.quirks.values.sprite_edges, 'wrap');
});

test('manifest provenance log: regime, spec version, exclusions, model disclosure, tests', () => {
  const { provenance } = generateManifest(rootDir);
  assert.equal(provenance.regime, 'formal two-team clean-room');
  assert.equal(provenance.behavioralSpec.version, 1);
  assert.equal(provenance.behavioralSpec.commit, '0c325a8');
  assert.ok(provenance.sources.length >= 2);
  assert.ok(provenance.exclusions.some((entry) => entry.includes('no existing chip-8')));
  assert.ok(provenance.modelInvolvement.includes('llm'));
  assert.ok(provenance.modelInvolvement.includes('not provably uninfluenced'));
  assert.equal(provenance.testResults.command, 'node --test');
  assert.ok(provenance.testResults.tests > 0);
  assert.equal(provenance.testResults.fail, 0);
  assert.equal(provenance.logHash.length, 64);
});

test('manifest signature is an honest content-hash signature and verifies', () => {
  const manifest = generateManifest(rootDir);
  assert.ok(manifest.signature.mechanism.includes('content-hash'));
  assert.ok(manifest.signature.mechanism.includes('not producer identity'));
  const { signature, ...unsigned } = manifest;
  assert.equal(signature.value, canonicalHashHex(unsigned));
});

test('permissions are explicit and cross-checked against observed behavior', () => {
  const manifest = generateManifest(rootDir);
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  // scanner sees capability-bearing apis
  assert.deepEqual(
    scanSourceForPermissions([{ path: 'x.js', text: 'await fetch(url); localStorage.setItem(a, b);' }]),
    ['network', 'storage'],
  );
  // declared-but-unused is flagged, not fatal
  const flagged = crossCheckPermissions(['storage'], []);
  assert.deepEqual(flagged.unusedDeclared, ['storage']);
  assert.equal(flagged.ok, true);
  // used-but-undeclared fails generation
  const seed = JSON.parse(readFileSync(join(rootDir, 'manifest.seed.json'), 'utf8'));
  assert.throws(
    () => buildManifest({
      seed,
      contentFiles: [{ path: 'src/chip8-core.js', text: 'fetch(somewhere);' }],
    }),
    /used but not declared: network/,
  );
});

test('manifest check mode passes on the committed manifest', () => {
  const committedText = readFileSync(join(rootDir, 'manifest.json'), 'utf8');
  const result = checkManifestText(rootDir, committedText);
  assert.deepEqual(result, { ok: true, differences: [] });
  assert.equal(committedText, manifestText(generateManifest(rootDir)));
});

test('manifest check mode fails on deliberate drift', () => {
  const generated = generateManifest(rootDir);
  const drifted = JSON.parse(manifestText(generated));
  drifted.version = '9.9.9';
  drifted.accuracy.derivedTier = 'cycle-verified';
  const result = checkManifest(drifted, generated);
  assert.equal(result.ok, false);
  assert.deepEqual(result.differences, ['accuracy', 'version']);
  const textResult = checkManifestText(rootDir, JSON.stringify(drifted));
  assert.equal(textResult.ok, false);
  assert.ok(textResult.differences.includes('version'));
  assert.equal(checkManifestText(rootDir, 'not json').ok, false);
});

test('game boy manifest generation carries every required field', () => {
  const manifest = generateGameboyManifest(rootDir);
  assert.equal(manifest.identity.id, 'corebump.gameboy');
  assert.equal(manifest.kind, 'core');
  assert.equal(manifest.system, 'Game Boy (DMG)');
  assert.ok(manifest.contentFiles.includes('src/gameboy-core.js'));
  assert.deepEqual(manifest.inputSubset.fields, GAMEBOY_FIELDS);
  assert.equal(manifest.inputSubset.manifestHash, GAMEBOY_INPUT_MANIFEST.hash);
  assert.equal(manifest.stateSchema.id, 'corebump.gameboy.state');
  assert.equal(manifest.stateSchema.completeness, 'complete');
  assert.equal(manifest.accuracy.derivedTier, 'self-reported');
  assert.ok(manifest.accuracy.areas.length >= 13);
  assert.equal(manifest.quantum.tCycles, 70224);
  assert.equal(manifest.video.width, 160);
  assert.equal(manifest.video.height, 144);
  assert.equal(manifest.audio.sampleRate, 48000);
  assert.equal(manifest.audio.channels, 2);
  assert.equal(manifest.persistentStorage.present, true);
  assert.ok(manifest.mediaFormats[0].absentCartridgeTypes.includes('MBC6'));
  assert.ok(manifest.mediaFormats[0].supportedCartridgeTypes.some((t) => t.includes('MBC5')));
  assert.ok(manifest.mediaFormats[0].supportedCartridgeTypes.some((t) => t.includes('MBC2')));
  assert.ok(manifest.declarations.audioMapping.includes('centered-unipolar-v1'));
  assert.deepEqual(manifest.permissions.declared, []);
  assert.deepEqual(manifest.permissions.observed, []);
  assert.equal(manifest.permissions.ok, true);
  const { signature, ...unsigned } = manifest;
  assert.equal(signature.value, canonicalHashHex(unsigned));
});

test('game boy manifest provenance: two-team, spec commit, similarity done', () => {
  const { provenance } = generateGameboyManifest(rootDir);
  assert.equal(provenance.regime, 'formal two-team clean-room');
  assert.equal(provenance.behavioralSpec.version, 1);
  assert.equal(provenance.behavioralSpec.commit, '9aa2bbe');
  assert.ok(provenance.exclusions.some((entry) => entry.includes('no existing game boy')));
  assert.ok(provenance.exclusions.some((entry) => entry.includes('no boot rom')));
  assert.ok(provenance.modelInvolvement.includes('llm'));
  assert.ok(provenance.modelInvolvement.includes('not provably uninfluenced'));
  assert.equal(provenance.similarityCheck.status, 'done');
  assert.equal(provenance.similarityCheck.run, '2027-01-01');
  assert.equal(provenance.similarityCheck.doc, 'docs/provenance-similarity.md');
  assert.equal(provenance.similarityCheck.references.length, 4);
  assert.ok(provenance.similarityCheck.result.includes('no concerning matches'));
  assert.equal(provenance.testResults.command, 'node --test');
  assert.equal(provenance.testResults.fail, 0);
  assert.equal(provenance.logHash.length, 64);
});

test('manifest check mode passes on all committed manifests', () => {
  for (const { path, manifest } of generateManifests(rootDir)) {
    const committedText = readFileSync(join(rootDir, path), 'utf8');
    assert.deepEqual(checkManifestText(rootDir, committedText, manifest), {
      ok: true,
      differences: [],
    }, path);
    assert.equal(committedText, manifestText(manifest), path);
  }
});
