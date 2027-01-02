// analyzer text decode: displayed tilemap text through a supplied
// font/encoding mapping. mapping discovery is out of scope (strings
// spec owns inducing candidate encodings); this module applies and
// verifies mappings, labels mismatch, and never guesses unknown tiles.

export const TEXT_DECODE_KIND = 'corebump.analyzer-text-decode';
export const TEXT_DECODE_VERSION = 1;
export const UNKNOWN_TILE_PLACEHOLDER = '�';

function mappingEntries(mapping) {
  if (!mapping) return new Map();
  const entries = mapping.entries ?? mapping;
  if (entries instanceof Map) return entries;
  return new Map(Object.entries(entries).map(([tile, text]) => [Number(tile), text]));
}

function claimMeta({ source, scope, freshness, confidence }) {
  return {
    source: source ?? 'tilemap',
    scope: scope ?? 'displayed',
    freshness: freshness ?? 'live',
    confidence: confidence ?? 'unknown',
  };
}

// tiles: array-like of tile indices, row-major, width tiles per row.
// mapping: { id, encoding, entries, source, entryState, confidence }
// as an atlas/strings prior, or a plain tile->text object/Map.
export function decodeTilemapText({
  tiles,
  width,
  mapping = null,
  source = 'tilemap',
  scope = 'displayed',
  freshness = 'live',
  quantum = null,
} = {}) {
  if (!tiles || typeof tiles.length !== 'number') throw new Error('decodeTilemapText: tiles required');
  if (!Number.isInteger(width) || width <= 0) throw new Error('decodeTilemapText: positive integer width required');
  const entries = mappingEntries(mapping);
  const meta = claimMeta({
    source,
    scope,
    freshness,
    confidence: mapping?.confidence ?? (entries.size ? 'provisional' : 'unknown'),
  });
  const lines = [];
  const unknownTiles = [];
  let decodedTiles = 0;
  for (let start = 0; start < tiles.length; start += width) {
    const row = Math.floor(start / width);
    let text = '';
    for (let col = 0; col < width && start + col < tiles.length; col += 1) {
      const index = start + col;
      const tile = tiles[index];
      if (entries.has(tile)) {
        text += entries.get(tile);
        decodedTiles += 1;
      } else {
        text += UNKNOWN_TILE_PLACEHOLDER;
        unknownTiles.push({ index, x: col, y: row, tile, label: 'unknown-tile', ...meta });
      }
    }
    lines.push({ y: row, text, ...meta });
  }
  return {
    kind: TEXT_DECODE_KIND,
    version: TEXT_DECODE_VERSION,
    ...meta,
    quantum,
    width,
    height: lines.length,
    mapping: mapping
      ? {
          id: mapping.id ?? null,
          encoding: mapping.encoding ?? null,
          source: mapping.source ?? 'supplied',
          entryState: mapping.entryState ?? 'unverified',
          confidence: mapping.confidence ?? 'unknown',
          entries: entries.size,
        }
      : null,
    lines,
    text: lines.map((line) => line.text).join('\n'),
    unknownTiles,
    coverage: {
      tiles: tiles.length,
      decoded: decodedTiles,
      unknown: unknownTiles.length,
      ratio: tiles.length ? decodedTiles / tiles.length : 0,
    },
  };
}

// agreement/mismatch between displayed decode and a string-derived
// expectation is a labeled signal, never a verdict about which side
// is wrong. candidate causes stay candidates.
export function compareDecodedExpectation(decoded, expectation) {
  const expectedText = typeof expectation === 'string' ? expectation : expectation?.text;
  const meta = claimMeta({
    source: 'tilemap-vs-string-derived',
    scope: decoded?.scope ?? 'displayed',
    freshness: decoded?.freshness ?? 'live',
    confidence: 'provisional',
  });
  if (typeof expectedText !== 'string') {
    return { label: 'no-expectation', signal: 'unknown', candidates: [], ...meta };
  }
  const displayed = (decoded?.text ?? '').replace(/\s+$/gm, '');
  const expected = expectedText.replace(/\s+$/gm, '');
  if (displayed === expected) {
    return { label: 'agreement', signal: 'mapping-consistent', candidates: [], ...meta };
  }
  const candidates = ['dynamic-text'];
  if (decoded?.unknownTiles?.length) candidates.push('custom-encoding');
  if (expected.length > displayed.replaceAll(UNKNOWN_TILE_PLACEHOLDER, '').length) {
    candidates.push('compression');
  }
  return {
    label: 'mismatch',
    signal: 'displayed-differs-from-string-derived',
    candidates,
    unknownTiles: decoded?.unknownTiles?.length ?? 0,
    ...meta,
  };
}

// atlas loop contribution: mapping/mismatch claims as candidates.
// entry state starts unverified; attempts accrue elsewhere, this
// module never promotes.
export function textDecodeAtlasCandidates(decoded, comparison = null) {
  const candidates = [];
  if (decoded?.mapping) {
    candidates.push({
      kind: 'text-mapping',
      label: decoded.mapping.encoding ?? decoded.mapping.id ?? 'supplied mapping',
      entryState: 'unverified',
      attempts: [],
      evidence: {
        coverage: decoded.coverage,
        unknownTiles: decoded.unknownTiles.map(({ index, x, y, tile }) => ({ index, x, y, tile })),
      },
      source: decoded.source,
      scope: decoded.scope,
      freshness: decoded.freshness,
      confidence: decoded.confidence,
    });
  }
  if (comparison && comparison.label !== 'agreement') {
    candidates.push({
      kind: 'text-mismatch',
      label: comparison.signal,
      entryState: 'unverified',
      attempts: [],
      evidence: { candidates: comparison.candidates, unknownTiles: comparison.unknownTiles ?? 0 },
      source: comparison.source,
      scope: comparison.scope,
      freshness: comparison.freshness,
      confidence: comparison.confidence,
    });
  }
  return candidates;
}

// export shape: locations, encoding, labels, evidence. decoded text
// is holder-local and never exported; no rom/save bytes, no base64.
export function exportTextDecodeReport(decoded, comparison = null) {
  return {
    kind: TEXT_DECODE_KIND,
    version: TEXT_DECODE_VERSION,
    source: decoded.source,
    scope: decoded.scope,
    freshness: decoded.freshness,
    confidence: decoded.confidence,
    quantum: decoded.quantum,
    width: decoded.width,
    height: decoded.height,
    mapping: decoded.mapping,
    coverage: decoded.coverage,
    lines: decoded.lines.map((line) => ({ y: line.y, length: line.text.length })),
    unknownTiles: decoded.unknownTiles.map(({ index, x, y, tile, label }) => ({ index, x, y, tile, label })),
    comparison: comparison
      ? { label: comparison.label, signal: comparison.signal, candidates: comparison.candidates }
      : null,
    atlasCandidates: textDecodeAtlasCandidates(decoded, comparison),
  };
}
