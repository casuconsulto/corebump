import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTilemapText,
  compareDecodedExpectation,
  textDecodeAtlasCandidates,
  exportTextDecodeReport,
  UNKNOWN_TILE_PLACEHOLDER,
} from '../src/analyzer-text.js';

// synthetic font: tile 0 blank, 1..26 a..z, 27 space, 28 '>'
const entries = { 0: ' ', 27: ' ', 28: '>' };
for (let i = 0; i < 26; i += 1) entries[i + 1] = String.fromCharCode(97 + i);
const mapping = {
  id: 'synthetic-font',
  encoding: 'synthetic-a-z',
  entries,
  source: 'strings-prior',
  entryState: 'provisional',
  confidence: 'provisional',
};
const encode = (text) => [...text].map((ch) => (ch === ' ' ? 27 : ch === '>' ? 28 : ch.charCodeAt(0) - 96));

test('tilemap decode reads displayed text with claim metadata', () => {
  const tiles = [...encode('>fight'), ...encode(' bag  ')];
  const decoded = decodeTilemapText({ tiles, width: 6, mapping, quantum: 42 });
  assert.equal(decoded.text, '>fight\n bag  ');
  assert.equal(decoded.source, 'tilemap');
  assert.equal(decoded.scope, 'displayed');
  assert.equal(decoded.freshness, 'live');
  assert.equal(decoded.confidence, 'provisional');
  assert.equal(decoded.coverage.ratio, 1);
  assert.equal(decoded.mapping.entryState, 'provisional');
});

test('dynamically built menu decodes after tilemap changes', () => {
  const width = 8;
  const tiles = new Array(width * 2).fill(0);
  const writeRow = (row, text) => encode(text.padEnd(width)).forEach((tile, col) => { tiles[row * width + col] = tile; });
  writeRow(0, '>attack');
  writeRow(1, ' item');
  assert.equal(decodeTilemapText({ tiles, width, mapping }).text, '>attack \n item   ');
  // menu rebuilds in place: cursor moves, labels swap
  writeRow(0, ' attack');
  writeRow(1, '>run');
  const decoded = decodeTilemapText({ tiles, width, mapping });
  assert.equal(decoded.text, ' attack \n>run    ');
  assert.equal(decoded.unknownTiles.length, 0);
});

test('unknown tiles are labeled with location, never guessed', () => {
  const tiles = [...encode('ab'), 200, 201];
  const decoded = decodeTilemapText({ tiles, width: 4, mapping });
  assert.equal(decoded.text, `ab${UNKNOWN_TILE_PLACEHOLDER}${UNKNOWN_TILE_PLACEHOLDER}`);
  assert.deepEqual(
    decoded.unknownTiles.map(({ index, x, y, tile, label }) => ({ index, x, y, tile, label })),
    [
      { index: 2, x: 2, y: 0, tile: 200, label: 'unknown-tile' },
      { index: 3, x: 3, y: 0, tile: 201, label: 'unknown-tile' },
    ],
  );
  assert.equal(decoded.coverage.unknown, 2);
});

test('no mapping is unknown confidence, all tiles unknown', () => {
  const decoded = decodeTilemapText({ tiles: [1, 2, 3], width: 3 });
  assert.equal(decoded.confidence, 'unknown');
  assert.equal(decoded.coverage.decoded, 0);
  assert.equal(decoded.unknownTiles.length, 3);
});

test('agreement and mismatch are labeled signals with candidates', () => {
  const decoded = decodeTilemapText({ tiles: encode('>fight'), width: 6, mapping });
  assert.equal(compareDecodedExpectation(decoded, '>fight').label, 'agreement');
  const mismatch = compareDecodedExpectation(decoded, '>fight the wild thing');
  assert.equal(mismatch.label, 'mismatch');
  assert.ok(mismatch.candidates.includes('dynamic-text'));
  assert.ok(mismatch.candidates.includes('compression'));
  const withUnknown = decodeTilemapText({ tiles: [1, 222], width: 2, mapping });
  assert.ok(compareDecodedExpectation(withUnknown, 'ab').candidates.includes('custom-encoding'));
  assert.equal(compareDecodedExpectation(decoded, null).label, 'no-expectation');
});

test('atlas candidates start unverified with empty attempt ledger', () => {
  const decoded = decodeTilemapText({ tiles: [1, 222], width: 2, mapping });
  const comparison = compareDecodedExpectation(decoded, 'ab');
  const candidates = textDecodeAtlasCandidates(decoded, comparison);
  assert.equal(candidates.length, 2);
  for (const candidate of candidates) {
    assert.equal(candidate.entryState, 'unverified');
    assert.deepEqual(candidate.attempts, []);
  }
});

test('custody: export carries no decoded text, bytes, or long base64', () => {
  const decoded = decodeTilemapText({ tiles: encode('secret dialogue'), width: 15, mapping });
  const exported = exportTextDecodeReport(decoded, compareDecodedExpectation(decoded, 'other'));
  const json = JSON.stringify(exported);
  assert.ok(!json.includes('secret'));
  assert.ok(!json.includes('dialogue'));
  assert.ok(!/[A-Za-z0-9+/]{64,}={0,2}/.test(json));
  assert.equal(exported.mapping.encoding, 'synthetic-a-z');
  assert.equal(exported.lines[0].length, 15);
});
