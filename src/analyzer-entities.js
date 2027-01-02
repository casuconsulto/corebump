// analyzer entities: snapshot-only live entity extraction from
// sprite/oam state. identity persistence across time is not claimed;
// stable-within-scene handles are an aspiration, recorded as such,
// never silently upgraded. atlas names are priors labeled by entry
// state; observed tile facts stay distinct from atlas-derived names.
// exports carry labels/locations/evidence only, never rom/save bytes.

import { base64ToBytes } from './hash.js';

export const ENTITIES_REPORT_KIND = 'corebump.analyzer-entities';
export const ENTITIES_REPORT_VERSION = 1;

const ENTRY_STATES = new Set(['unverified', 'provisional', 'verified', 'refuted', 'stale']);

function entityError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function oamBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (Array.isArray(input)) return Uint8Array.from(input);
  if (typeof input === 'string') return base64ToBytes(input);
  throw entityError('bad-oam', 'oam must be bytes, byte array, or base64 state-schema value');
}

function atlasNameFor(tile, names) {
  return names.find((name) => name.tile === tile) ?? null;
}

function identity(tile, names) {
  const named = atlasNameFor(tile, names);
  if (!named) {
    return {
      kind: 'unknown', label: null, entryState: null,
      confidence: 'observed-tile-only', source: 'oam',
    };
  }
  const entryState = ENTRY_STATES.has(named.entryState) ? named.entryState : 'unverified';
  return {
    kind: 'atlas', label: named.label, entryState,
    confidence: entryState === 'verified' ? 'atlas-verified'
      : entryState === 'provisional' ? 'atlas-provisional' : 'atlas-unverified',
    source: named.source ?? 'atlas',
  };
}

function baseEntity(index, system, x, y, tile, state, attributes, names, quantum) {
  return {
    index, system,
    position: { x, y },
    tile,
    state,
    attributes,
    identity: identity(tile, names),
    claim: {
      source: 'oam', scope: 'snapshot', freshnessQuantum: quantum ?? null,
      confidence: state === 'visible' ? 'observed' : 'observed-state',
    },
  };
}

function extractGameBoy(bytes, names, quantum) {
  if (bytes.length < 160) throw entityError('short-oam', 'game boy oam needs 160 bytes');
  const entities = [];
  const perScanline = new Map();
  for (let i = 0; i < 40; i += 1) {
    const [rawY, rawX, tile, attr] = bytes.slice(i * 4, i * 4 + 4);
    const y = rawY - 16;
    const x = rawX - 8;
    let state = 'visible';
    if (rawY === 0 || rawY >= 160) state = 'hidden';
    else if (rawX === 0 || rawX >= 168) state = 'offscreen';
    if (state === 'visible') {
      const count = (perScanline.get(y) ?? 0) + 1;
      perScanline.set(y, count);
      if (count > 10) state = 'overflow';
    }
    entities.push(baseEntity(i, 'gameboy', x, y, tile, state, {
      priority: Boolean(attr & 0x80), flipY: Boolean(attr & 0x40),
      flipX: Boolean(attr & 0x20), palette: (attr >> 4) & 1,
    }, names, quantum));
  }
  return entities;
}

function extractNes(bytes, names, quantum, overflowFlag) {
  if (bytes.length < 256) throw entityError('short-oam', 'nes oam needs 256 bytes');
  const entities = [];
  for (let i = 0; i < 64; i += 1) {
    const [rawY, tile, attr, x] = bytes.slice(i * 4, i * 4 + 4);
    const y = rawY + 1;
    let state = rawY >= 0xef ? 'hidden' : 'visible';
    if (state === 'visible' && overflowFlag && i >= 8) state = 'overflow';
    entities.push(baseEntity(i, 'nes', x, y, tile, state, {
      palette: attr & 3, priority: Boolean(attr & 0x20),
      flipX: Boolean(attr & 0x40), flipY: Boolean(attr & 0x80),
    }, names, quantum));
  }
  return entities;
}

function extractSnes(bytes, names, quantum) {
  if (bytes.length < 544) throw entityError('short-oam', 'snes oam needs 544 bytes');
  const entities = [];
  for (let i = 0; i < 128; i += 1) {
    const [rawX, y, tileLow, attr] = bytes.slice(i * 4, i * 4 + 4);
    const high = bytes[512 + (i >> 2)] >> ((i & 3) * 2);
    const x = (high & 1) ? rawX - 256 : rawX;
    const tile = tileLow | ((attr & 1) << 8);
    const state = y >= 224 && y < 240 ? 'hidden' : (x < -16 || x >= 256 ? 'offscreen' : 'visible');
    entities.push(baseEntity(i, 'snes', x, y, tile, state, {
      palette: (attr >> 1) & 7, priority: (attr >> 4) & 3,
      flipX: Boolean(attr & 0x40), flipY: Boolean(attr & 0x80),
      sizeBit: Boolean(high & 2),
    }, names, quantum));
  }
  return entities;
}

function extractGba(bytes, names, quantum) {
  if (bytes.length < 1024) throw entityError('short-oam', 'gba oam needs 1024 bytes');
  const entities = [];
  for (let i = 0; i < 128; i += 1) {
    const o = i * 8;
    const attr0 = bytes[o] | (bytes[o + 1] << 8);
    const attr1 = bytes[o + 2] | (bytes[o + 3] << 8);
    const attr2 = bytes[o + 4] | (bytes[o + 5] << 8);
    const y = attr0 & 0xff;
    const rawX = attr1 & 0x1ff;
    const x = rawX >= 256 ? rawX - 512 : rawX;
    const disabled = Boolean(attr0 & 0x0200) && !(attr0 & 0x0100);
    const state = disabled ? 'hidden' : (y >= 160 && y < 192 ? 'offscreen' : 'visible');
    entities.push(baseEntity(i, 'gba', x, y, attr2 & 0x3ff, state, {
      palette: (attr2 >> 12) & 0xf, priority: (attr2 >> 10) & 3,
      flipX: Boolean(attr1 & 0x1000), flipY: Boolean(attr1 & 0x2000),
      shape: (attr0 >> 14) & 3, size: (attr1 >> 14) & 3,
    }, names, quantum));
  }
  return entities;
}

const EXTRACTORS = {
  gameboy: extractGameBoy, 'gameboy-color': extractGameBoy,
  nes: extractNes, snes: extractSnes, gba: extractGba,
};

// options: { system, oam, quantum, atlasNames: [{tile,label,
// entryState,source}], overflowFlag }. snapshot only.
export function extractEntities(options = {}) {
  const extractor = EXTRACTORS[options.system];
  if (!extractor) {
    return {
      kind: ENTITIES_REPORT_KIND, version: ENTITIES_REPORT_VERSION,
      system: options.system ?? null, quantum: options.quantum ?? null,
      entities: [], atlasCandidates: [],
      unknown: `no oam extractor for system ${options.system ?? 'unknown'}`,
      claim: { source: 'oam', scope: 'snapshot', freshnessQuantum: options.quantum ?? null, confidence: 'unknown' },
    };
  }
  const bytes = oamBytes(options.oam);
  const names = options.atlasNames ?? [];
  const entities = options.system === 'nes'
    ? extractor(bytes, names, options.quantum, options.overflowFlag)
    : extractor(bytes, names, options.quantum);
  const atlasCandidates = entities
    .filter((entity) => entity.state === 'visible')
    .map((entity) => ({
      claim: 'entity-identity', system: entity.system, tile: entity.tile,
      label: entity.identity.label, entryState: entity.identity.entryState ?? 'unverified',
      evidence: { position: entity.position, quantum: options.quantum ?? null },
    }));
  return {
    kind: ENTITIES_REPORT_KIND, version: ENTITIES_REPORT_VERSION,
    system: options.system, quantum: options.quantum ?? null,
    snapshotOnly: true,
    stableWithinScene: 'aspiration-not-claimed',
    entities, atlasCandidates,
    counts: {
      total: entities.length,
      visible: entities.filter((e) => e.state === 'visible').length,
      hidden: entities.filter((e) => e.state === 'hidden').length,
      offscreen: entities.filter((e) => e.state === 'offscreen').length,
      overflow: entities.filter((e) => e.state === 'overflow').length,
    },
  };
}

export function renderEntitiesText(report) {
  const lines = [`entities ${report.system ?? 'unknown'} quantum ${report.quantum ?? '?'} snapshot-only`];
  if (report.unknown) lines.push(`unknown: ${report.unknown}`);
  for (const entity of report.entities) {
    const name = entity.identity.kind === 'atlas'
      ? `[atlas:${entity.identity.entryState}] ${entity.identity.label}`
      : `tile 0x${entity.tile.toString(16)} unknown`;
    lines.push(`#${entity.index} ${entity.state} (${entity.position.x},${entity.position.y}) ${name} confidence=${entity.identity.confidence}`);
  }
  return lines.join('\n');
}

export function validateEntitiesExport(report) {
  const text = JSON.stringify(report);
  if (/[A-Za-z0-9+/]{128,}={0,2}/.test(text)) {
    throw entityError('custody', 'exported entities contain a long base64 payload');
  }
  if (/"(romBytes|saveBytes|oamBytes)"/.test(text)) {
    throw entityError('custody', 'exported entities contain raw byte fields');
  }
  return true;
}
