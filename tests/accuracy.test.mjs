import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHIP8_ACCURACY_AREAS,
  GAMEBOY_ACCURACY_AREAS,
  chip8AccuracyDeclaration,
  deriveAccuracyTier,
  effectiveAreaLabel,
  gameboyAccuracyDeclaration,
} from '../src/accuracy.js';
import { sha256Hex } from '../src/hash.js';

test('sha256 matches the published test vector', () => {
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
});

test('accuracy derivation is weakest-area', () => {
  assert.equal(deriveAccuracyTier([
    { id: 'a', label: 'cycle-verified', knownFailures: [] },
    { id: 'b', label: 'test-verified', knownFailures: [] },
  ]), 'test-verified');
  assert.equal(deriveAccuracyTier([
    { id: 'a', label: 'test-verified', knownFailures: [] },
    { id: 'b', label: 'untested', knownFailures: [] },
  ]), 'untested');
  assert.equal(deriveAccuracyTier([
    { id: 'a', label: 'cycle-verified', knownFailures: [] },
  ]), 'cycle-verified');
});

test('known failures cap their area at self-reported', () => {
  const area = { id: 'a', label: 'test-verified', knownFailures: ['sprite wrap wrong'] };
  assert.equal(effectiveAreaLabel(area), 'self-reported');
  assert.equal(deriveAccuracyTier([area]), 'self-reported');
  assert.equal(effectiveAreaLabel({ id: 'b', label: 'untested', knownFailures: ['x'] }), 'untested');
});

test('chip-8 declaration derives self-reported honestly', () => {
  const declaration = chip8AccuracyDeclaration();
  assert.equal(declaration.derivedTier, 'self-reported');
  assert.equal(declaration.derivationVersion, 1);
  assert.ok(declaration.areas.length >= 8);
  for (const area of declaration.areas) {
    assert.ok(area.evidence.length > 0, `${area.id} carries evidence`);
    assert.equal(area.effectiveLabel, effectiveAreaLabel(area));
  }
  assert.equal(declaration.playability.label, 'self-reported');
  assert.ok(CHIP8_ACCURACY_AREAS.every((area) => area.label !== 'cycle-verified'));
});

test('game boy declaration derives self-reported honestly', () => {
  const declaration = gameboyAccuracyDeclaration();
  assert.equal(declaration.derivedTier, 'self-reported');
  assert.equal(declaration.derivationVersion, 1);
  const ids = declaration.areas.map((area) => area.id);
  for (const id of [
    'cpu-semantics', 'cpu-timing', 'interrupts', 'timers', 'serial',
    'joypad', 'picture-rendering', 'picture-timing', 'dma',
    'audio-registers', 'audio-output', 'cartridge', 'boot-state',
  ]) {
    assert.ok(ids.includes(id), `area ${id} declared`);
  }
  for (const area of declaration.areas) {
    assert.ok(area.evidence.length > 0, `${area.id} carries evidence`);
    assert.equal(area.effectiveLabel, effectiveAreaLabel(area));
    assert.notEqual(area.label, 'cycle-verified');
  }
  // known failures cap their areas at self-reported
  const capped = declaration.areas.filter((area) => area.knownFailures.length > 0);
  assert.ok(capped.length >= 4);
  for (const area of capped) assert.equal(area.effectiveLabel, 'self-reported');
  assert.equal(declaration.playability.label, 'self-reported');
  assert.ok(GAMEBOY_ACCURACY_AREAS.length >= 13);
});

test('plain-language variant derives from same source, never upgrades', async () => {
  const { plainAccuracyVariant, ACCURACY_TIER_PLAIN_MEANING, gameboyColorAccuracyDeclaration, nesAccuracyDeclaration, snesAccuracyDeclaration, gbaAccuracyDeclaration } = await import('../src/accuracy.js');
  const capped = plainAccuracyVariant({ id: 'sprites', label: 'test-verified', evidence: 'ev', knownFailures: ['wrap wrong'] });
  assert.equal(capped.tier, 'self-reported');
  assert.match(capped.statement, /capped from test-verified by known failures/);
  assert.match(capped.playerMightNotice, /wrap wrong/);
  assert.equal(capped.evidence, 'ev');
  const clean = plainAccuracyVariant({ id: 'dma', label: 'test-verified', evidence: 'ev2', knownFailures: [] });
  assert.equal(clean.tier, 'test-verified');
  assert.equal(clean.knownFailure, 'none recorded');
  for (const decl of [chip8AccuracyDeclaration(), gameboyAccuracyDeclaration(), gameboyColorAccuracyDeclaration(), nesAccuracyDeclaration(), snesAccuracyDeclaration(), gbaAccuracyDeclaration()]) {
    assert.ok(decl.areas.length > 0);
    for (const area of decl.areas) {
      assert.equal(area.plain.area, area.id);
      assert.equal(area.plain.tier, area.effectiveLabel, `${area.id} plain tier equals effective`);
      assert.equal(area.plain.tierMeaning, ACCURACY_TIER_PLAIN_MEANING[area.effectiveLabel]);
      assert.equal(area.plain.evidence, area.evidence);
      if (area.knownFailures.length > 0) {
        assert.ok(area.plain.statement.includes(area.knownFailures[0]), `${area.id} plain names known failure`);
        assert.ok(['untested', 'self-reported'].includes(area.plain.tier), `${area.id} plain capped`);
      }
    }
  }
});
