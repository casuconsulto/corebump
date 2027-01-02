// analyzer strings: string locations/encodings holder-local, mapping
// discovery by inducing candidate encodings from the string corpus.
// decoded text is holder-local evidence only; exports carry
// locations, encodings, labels, evidence — never text or raw bytes.
import { compareDecodedExpectation } from './analyzer-text.js';

export const STRINGS_KIND = 'corebump.analyzer-strings';
export const STRINGS_VERSION = 1;

const meta = (confidence) => ({
  source: 'rom-strings', scope: 'holder-local', freshness: 'static', confidence,
});

// a candidate encoding is a byte->char shift: char = byte + shift.
// ascii is shift 0. custom charmaps often are a contiguous alphabet
// at some base, which a shift captures; non-contiguous charmaps stay
// unknown here and are labeled as such, never guessed.
function runsForShift(bytes, shift, minLength) {
  const runs = [];
  let start = -1;
  const flush = (end) => {
    if (start >= 0 && end - start >= minLength) {
      let text = '';
      let letters = 0;
      for (let i = start; i < end; i += 1) {
        const ch = String.fromCharCode(bytes[i] + shift);
        text += ch;
        if (/[a-zA-Z]/.test(ch)) letters += 1;
      }
      // require mostly letters/spaces so random data at some shift
      // does not become a string claim
      if (letters / (end - start) >= 0.6) {
        runs.push({ offset: start, length: end - start, text });
      }
    }
    start = -1;
  };
  for (let i = 0; i < bytes.length; i += 1) {
    const code = bytes[i] + shift;
    if (code >= 0x20 && code <= 0x7e) {
      if (start < 0) start = i;
    } else flush(i);
  }
  flush(bytes.length);
  return runs;
}

export function analyzeStrings(bytes, { minLength = 4, limit = 200, maxCandidates = 8 } = {}) {
  if (!bytes || typeof bytes.length !== 'number') throw new Error('analyzeStrings: bytes required');
  const candidates = [];
  for (let shift = -160; shift <= 160; shift += 1) {
    const runs = runsForShift(bytes, shift, minLength);
    if (!runs.length) continue;
    const totalLength = runs.reduce((sum, run) => sum + run.length, 0);
    // ascii needs one run; shifted candidates need corroboration so
    // a single accidental run is not an encoding claim
    if (shift !== 0 && runs.length < 2 && totalLength < 12) continue;
    const entries = {};
    for (const run of runs) {
      for (let i = 0; i < run.length; i += 1) entries[bytes[run.offset + i]] = run.text[i];
    }
    candidates.push({
      id: shift === 0 ? 'ascii' : `shifted-ascii:${shift > 0 ? '+' : ''}${shift}`,
      encoding: shift === 0 ? 'ascii' : 'shifted-ascii',
      shift,
      entryState: 'unverified',
      attempts: [],
      entries,
      strings: runs.slice(0, limit).map((run) => ({
        offset: run.offset, length: run.length, text: run.text,
        encoding: shift === 0 ? 'ascii' : 'shifted-ascii',
        ...meta(shift === 0 ? 'provisional' : 'unknown'),
      })),
      evidence: { runs: runs.length, totalLength, distinctBytes: Object.keys(entries).length },
      ...meta(shift === 0 ? 'provisional' : runs.length >= 3 ? 'provisional' : 'unknown'),
    });
  }
  candidates.sort((a, b) => b.evidence.totalLength - a.evidence.totalLength);
  // ascii is the observed baseline, never crowded out by shifted
  // variants of the same corpus
  const ascii = candidates.filter((c) => c.shift === 0);
  const shifted = candidates.filter((c) => c.shift !== 0);
  const kept = [...ascii, ...shifted].slice(0, Math.max(maxCandidates, ascii.length));
  return {
    kind: STRINGS_KIND, version: STRINGS_VERSION,
    ...meta(kept.length ? 'provisional' : 'unknown'),
    candidates: kept,
    note: kept.length
      ? 'candidate encodings produced; discovery is candidates with confidence, not guaranteed cold-start decode'
      : 'no string corpus found; encoding unknown, not guessed',
  };
}

// verify a candidate against displayed text decode: holder-local
// expectation text in, labeled agreement/mismatch signal out.
export function verifyCandidateAgainstDisplayed(candidate, decoded, expectationText) {
  const comparison = compareDecodedExpectation(decoded, expectationText);
  return {
    candidateId: candidate?.id ?? null,
    encoding: candidate?.encoding ?? null,
    ...comparison,
    attempt: {
      method: 'displayed-text-verification',
      outcome: comparison.label === 'agreement' ? 'success'
        : comparison.label === 'mismatch' ? 'failure' : 'inconclusive',
      signal: comparison.signal,
      candidates: comparison.candidates,
    },
  };
}

export function stringsAtlasCandidates(report) {
  return (report?.candidates ?? []).flatMap((candidate) => [
    {
      kind: 'string-encoding', label: candidate.id, entryState: 'unverified', attempts: [],
      evidence: candidate.evidence,
      source: candidate.source, scope: candidate.scope,
      freshness: candidate.freshness, confidence: candidate.confidence,
    },
    ...candidate.strings.map((entry) => ({
      kind: 'string-location', label: candidate.id, entryState: 'unverified', attempts: [],
      evidence: { offset: entry.offset, length: entry.length, encoding: entry.encoding },
      source: entry.source, scope: entry.scope,
      freshness: entry.freshness, confidence: entry.confidence,
    })),
  ]);
}

// export: locations/encodings/evidence only. no decoded text, no
// mapping entries with text values beyond encoding identity, no bytes.
export function exportStringsReport(report) {
  return {
    kind: STRINGS_KIND, version: STRINGS_VERSION,
    source: report.source, scope: report.scope,
    freshness: report.freshness, confidence: report.confidence,
    note: report.note,
    candidates: report.candidates.map((candidate) => ({
      id: candidate.id, encoding: candidate.encoding, shift: candidate.shift,
      entryState: candidate.entryState, confidence: candidate.confidence,
      evidence: candidate.evidence,
      strings: candidate.strings.map(({ offset, length, encoding }) => ({ offset, length, encoding })),
    })),
    atlasCandidates: stringsAtlasCandidates(report),
  };
}
