import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractEntities, renderEntitiesText, validateEntitiesExport,
} from '../src/analyzer-entities.js';

function gbOam(sprites) {
  const bytes = new Uint8Array(160);
  sprites.forEach((sprite, i) => bytes.set(sprite, i * 4));
  return bytes;
}

test('game boy synthetic sprites: positions, hidden, offscreen, confidence', () => {
  const report = extractEntities({
    system: 'gameboy', quantum: 42,
    oam: gbOam([[32, 24, 0x10, 0x00], [0, 24, 0x11, 0], [32, 0, 0x12, 0], [200, 24, 0x13, 0]]),
    atlasNames: [{ tile: 0x10, label: 'hero', entryState: 'provisional', source: 'atlas-pack' }],
  });
  assert.equal(report.snapshotOnly, true);
  assert.equal(report.stableWithinScene, 'aspiration-not-claimed');
  assert.deepEqual(report.entities[0].position, { x: 16, y: 16 });
  assert.equal(report.entities[0].state, 'visible');
  assert.equal(report.entities[1].state, 'hidden');
  assert.equal(report.entities[2].state, 'offscreen');
  assert.equal(report.entities[3].state, 'hidden');
  assert.equal(report.entities[0].identity.kind, 'atlas');
  assert.equal(report.entities[0].identity.confidence, 'atlas-provisional');
  assert.equal(report.entities[1].identity.kind, 'unknown');
  assert.equal(report.entities[0].claim.freshnessQuantum, 42);
});

test('atlas-named and unnamed render distinctly by provenance', () => {
  const report = extractEntities({
    system: 'gameboy', quantum: 1,
    oam: gbOam([[32, 24, 0x10, 0], [48, 24, 0x99, 0]]),
    atlasNames: [{ tile: 0x10, label: 'hero', entryState: 'verified' }],
  });
  const text = renderEntitiesText(report);
  assert.match(text, /\[atlas:verified\] hero/);
  assert.match(text, /tile 0x99 unknown/);
});

test('game boy scanline overflow labeled, not dropped', () => {
  const sprites = Array.from({ length: 12 }, (_, i) => [32, 16 + i * 8, i, 0]);
  const report = extractEntities({ system: 'gameboy', oam: gbOam(sprites) });
  assert.equal(report.counts.overflow, 2);
  assert.equal(report.entities.length, 40);
});

test('nes hidden and overflow states', () => {
  const bytes = new Uint8Array(256).fill(0xf8);
  bytes.set([20, 0x05, 0x40, 30], 0);
  const report = extractEntities({ system: 'nes', oam: bytes, overflowFlag: true });
  assert.deepEqual(report.entities[0].position, { x: 30, y: 21 });
  assert.equal(report.entities[0].attributes.flipX, true);
  assert.equal(report.entities[1].state, 'hidden');
});

test('unknown system is a labeled unknown, not invented entities', () => {
  const report = extractEntities({ system: 'chip8', oam: new Uint8Array(0) });
  assert.equal(report.entities.length, 0);
  assert.match(report.unknown, /no oam extractor/);
});

test('custody: export has no rom/save bytes or long base64', () => {
  const report = extractEntities({
    system: 'gameboy', oam: gbOam([[32, 24, 0x10, 0]]),
    atlasNames: [{ tile: 0x10, label: 'hero', entryState: 'unverified' }],
  });
  assert.equal(validateEntitiesExport(report), true);
  assert.throws(
    () => validateEntitiesExport({ payload: 'A'.repeat(200) }),
    /long base64/,
  );
  assert.equal(report.atlasCandidates[0].entryState, 'unverified');
});
