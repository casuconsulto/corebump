import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeStrings, verifyCandidateAgainstDisplayed,
  stringsAtlasCandidates, exportStringsReport,
} from '../src/analyzer-strings.js';
import { decodeTilemapText } from '../src/analyzer-text.js';

// synthetic rom: ascii string + custom shifted alphabet strings
// (byte = char + 0x40, so shift -64 recovers text), 0x00 separators
const shiftEncode = (text, delta) => [...text].map((ch) => ch.charCodeAt(0) + delta);
const bytes = new Uint8Array([
  0, 0, ...shiftEncode('HELLO WORLD', 0), 0, 0,
  ...shiftEncode('fight bag run', 0x40), 0,
  ...shiftEncode('potion ether', 0x40), 0,
  ...shiftEncode('save game now', 0x40), 0, 0,
]);

test('string locations and encodings reported with claim metadata', () => {
  const report = analyzeStrings(bytes);
  const ascii = report.candidates.find((c) => c.id === 'ascii');
  assert.ok(ascii);
  assert.equal(ascii.strings[0].offset, 2);
  assert.equal(ascii.strings[0].text, 'HELLO WORLD');
  assert.equal(ascii.source, 'rom-strings');
  assert.equal(ascii.scope, 'holder-local');
});

test('mapping discovery induces candidate encoding with confidence and evidence', () => {
  const report = analyzeStrings(bytes);
  const custom = report.candidates.find((c) => c.shift === -64);
  assert.ok(custom, 'shifted candidate induced');
  assert.equal(custom.entryState, 'unverified');
  assert.equal(custom.evidence.runs, 3);
  assert.ok(custom.strings.some((s) => s.text === 'fight bag run'));
  assert.equal(custom.entries[0x40 + 'f'.charCodeAt(0)], 'f');
  assert.match(report.note, /candidates/);
});

test('encoding claim verifies against displayed decode; mismatch labeled', () => {
  const report = analyzeStrings(bytes);
  const custom = report.candidates.find((c) => c.shift === -64);
  const entries = { 0: ' ' };
  for (let i = 0; i < 26; i += 1) entries[i + 1] = String.fromCharCode(97 + i);
  const encode = (text) => [...text].map((ch) => (ch === ' ' ? 0 : ch.charCodeAt(0) - 96));
  const decoded = decodeTilemapText({
    tiles: encode('fight bag run'), width: 13,
    mapping: { id: 'synthetic', encoding: 'a-z', entries, confidence: 'provisional' },
  });
  const agree = verifyCandidateAgainstDisplayed(custom, decoded, 'fight bag run');
  assert.equal(agree.label, 'agreement');
  assert.equal(agree.attempt.outcome, 'success');
  const mismatch = verifyCandidateAgainstDisplayed(custom, decoded, 'fight bag walk away now');
  assert.equal(mismatch.label, 'mismatch');
  assert.equal(mismatch.attempt.outcome, 'failure');
  assert.ok(mismatch.candidates.includes('dynamic-text'));
  assert.ok(mismatch.candidates.includes('compression'));
});

test('unknown tiles in displayed decode signal custom-encoding candidate', () => {
  const entries = { 0: ' ' };
  const decoded = decodeTilemapText({
    tiles: [1, 2, 3, 4], width: 4,
    mapping: { id: 'sparse', encoding: 'sparse', entries, confidence: 'unknown' },
  });
  const result = verifyCandidateAgainstDisplayed({ id: 'x', encoding: 'shifted-ascii' }, decoded, 'abcd');
  assert.equal(result.label, 'mismatch');
  assert.ok(result.candidates.includes('custom-encoding'));
});

test('atlas candidates carry locations/encodings unverified', () => {
  const candidates = stringsAtlasCandidates(analyzeStrings(bytes));
  assert.ok(candidates.some((c) => c.kind === 'string-encoding'));
  assert.ok(candidates.some((c) => c.kind === 'string-location' && c.evidence.offset === 2));
  assert.ok(candidates.every((c) => c.entryState === 'unverified' && Array.isArray(c.attempts)));
});

test('custody: export has no decoded text, bytes, or long base64', () => {
  const exported = JSON.stringify(exportStringsReport(analyzeStrings(bytes)));
  for (const text of ['HELLO WORLD', 'fight bag run', 'potion ether', 'save game']) {
    assert.ok(!exported.includes(text), `export leaked ${text}`);
  }
  assert.ok(!/[A-Za-z0-9+/]{40,}={0,2}/.test(exported));
  assert.ok(exported.includes('string-location'));
});

test('empty corpus is unknown, not guessed', () => {
  const report = analyzeStrings(new Uint8Array([0, 1, 2, 3, 255, 254]));
  assert.equal(report.confidence, 'unknown');
  assert.match(report.note, /unknown/);
});
