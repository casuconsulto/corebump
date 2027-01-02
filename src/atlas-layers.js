// atlas layer stack + ingestion + verification gates (slice 4).
//
// layer stack, lowest to highest: bundled verified snapshot ->
// registry updates -> user superset. local (user) wins per canonical
// entry id; every resolved entry carries which layer it came from and
// what it shadowed, so provenance is visible at the point of use,
// never reconstructed after the fact. user aliases are sugar over
// canonical ids: shared artifacts (scenarios, predicate modules,
// logs) store canonical ids, so they resolve on a machine where the
// alias does not exist.
//
// ingestion is provenance-tiered and never auto-promotes. every
// source lands as an unverified claim: differential watching,
// community maps / disassembly labels (addresses are facts, labels
// are rewritten in our words, source recorded), user supersets
// shared upstream, llm labeling (proposal-only). promotion is a
// separate act gated on verification evidence: observe + poke both
// for the bundled layer, observe-only labeled read-verified, and
// read-only/derived values cap at read-verified and say so.

import { readAtlasEntryLive, resolveStateSchemaPath } from './atlas.js';
import { base64ToBytes } from './hash.js';

export const ATLAS_LAYERS_API_VERSION = 1;

export const ATLAS_LAYER_ORDER = Object.freeze(['bundled', 'registry', 'user']);

export const ATLAS_VERIFICATION_STATUSES = Object.freeze([
  'unverified',
  'read-verified',
  'observe-and-poke',
]);

export const ATLAS_INGESTION_SOURCES = Object.freeze([
  'differential',
  'community-map',
  'disassembly-label',
  'user-superset',
  'llm-label',
]);

function atlasLayerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// normalize any pack entry (including the slice-zero fixture pack,
// whose verification is prose) into the layered entry shape. prose
// observe+poke on a bundled pack counts as observe-and-poke only
// because the fixture pack's verification replay test backs it;
// ingested claims never get status from prose, only from evidence
// objects produced by verifyAtlasEntry below.
export function normalizeAtlasEntry(entry, layer) {
  if (!entry || typeof entry.id !== 'string' || entry.id.length === 0) {
    throw atlasLayerError('bad-atlas-entry', 'atlas entry needs a canonical id');
  }
  const verification = entry.verification ?? {};
  let status = verification.status ?? null;
  if (status === null) {
    status = verification.observe && verification.poke
      ? 'observe-and-poke'
      : verification.observe
        ? 'read-verified'
        : 'unverified';
  }
  if (!ATLAS_VERIFICATION_STATUSES.includes(status)) {
    throw atlasLayerError('bad-atlas-entry', `unknown verification status: ${status}`);
  }
  return {
    id: entry.id,
    label: entry.label ?? entry.id,
    machineAddress: entry.machineAddress ?? null,
    machineBank: entry.machineBank ?? null,
    stateSchemaPath: entry.stateSchemaPath ?? null,
    type: entry.type ?? 'byte',
    claim: entry.claim ?? '',
    aliases: [...(entry.aliases ?? [])],
    pokeable: entry.pokeable !== false,
    provenance: {
      layer,
      source: entry.provenance?.source ?? layer,
      sourceKind: entry.provenance?.sourceKind ?? layer,
      ...(entry.provenance?.detail ? { detail: entry.provenance.detail } : {}),
    },
    verification: {
      status,
      ...(verification.observe ? { observe: verification.observe } : {}),
      ...(verification.poke ? { poke: verification.poke } : {}),
      ...(verification.fidelity ? { fidelity: verification.fidelity } : {}),
      ...(verification.evidence ? { evidence: verification.evidence } : {}),
    },
  };
}

// one layer of the stack: a named pack of entries at a tier. the
// bundled gate is enforced at construction: bundled entries must be
// observe-and-poke, anything weaker is refused by name rather than
// silently downgraded or promoted.
export function createAtlasLayer({ tier, id, version = 1, entries = [], romHash = null }) {
  if (!ATLAS_LAYER_ORDER.includes(tier)) {
    throw atlasLayerError('bad-atlas-layer', `unknown atlas layer tier: ${tier}`);
  }
  const normalized = entries.map((entry) => normalizeAtlasEntry(entry, tier));
  const seen = new Set();
  for (const entry of normalized) {
    if (seen.has(entry.id)) {
      throw atlasLayerError('bad-atlas-layer', `duplicate canonical id in ${tier} layer: ${entry.id}`);
    }
    seen.add(entry.id);
    if (tier === 'bundled' && entry.verification.status !== 'observe-and-poke') {
      throw atlasLayerError(
        'bundled-gate',
        `bundled atlas entry ${entry.id} is ${entry.verification.status}; bundled requires observe + poke both. observe-only entries ship labeled read-verified in registry/user layers, never bundled.`,
      );
    }
  }
  return Object.freeze({
    tier,
    id: id ?? `corebump.atlas.${tier}`,
    version,
    romHash,
    entries: Object.freeze(normalized),
  });
}

// the bundled layer for a pack in the slice-zero shape.
export function bundledAtlasLayer(pack) {
  return createAtlasLayer({
    tier: 'bundled',
    id: pack.id,
    version: pack.version,
    romHash: pack.romHash ?? null,
    entries: pack.entries,
  });
}

// resolve the stack into one view. layers may be handed in any
// order; tier order decides. later tier wins per canonical id, the
// loser stays visible in `shadowed`. aliases from every layer point
// at canonical ids; an alias colliding with a canonical id or with
// another alias for a different entry is refused.
export function resolveAtlasLayers(layers) {
  const ordered = [...layers].sort(
    (a, b) => ATLAS_LAYER_ORDER.indexOf(a.tier) - ATLAS_LAYER_ORDER.indexOf(b.tier),
  );
  const byId = new Map();
  for (const layer of ordered) {
    for (const entry of layer.entries) {
      const previous = byId.get(entry.id);
      byId.set(entry.id, {
        ...entry,
        layer: layer.tier,
        layerId: layer.id,
        shadowed: previous
          ? [...previous.shadowed, { layer: previous.layer, label: previous.label, status: previous.verification.status }]
          : [],
      });
    }
  }
  const aliases = new Map();
  for (const layer of ordered) {
    for (const entry of layer.entries) {
      for (const alias of entry.aliases) {
        if (byId.has(alias)) {
          throw atlasLayerError('alias-collision', `alias ${alias} collides with a canonical atlas id`);
        }
        const existing = aliases.get(alias);
        if (existing && existing !== entry.id) {
          throw atlasLayerError('alias-collision', `alias ${alias} points at both ${existing} and ${entry.id}`);
        }
        aliases.set(alias, entry.id);
      }
    }
  }
  const entries = [...byId.values()];
  return {
    kind: 'corebump.atlas-resolved',
    version: ATLAS_LAYERS_API_VERSION,
    layers: ordered.map((layer) => ({ tier: layer.tier, id: layer.id, version: layer.version })),
    entries,
    aliases: Object.fromEntries(aliases),
    // canonical id for an id-or-alias; shared artifacts store the
    // canonical form this returns.
    resolveId(idOrAlias) {
      if (byId.has(idOrAlias)) return idOrAlias;
      const canonical = aliases.get(idOrAlias);
      if (canonical) return canonical;
      throw atlasLayerError('unknown-atlas-entry', `no atlas entry or alias: ${idOrAlias}`);
    },
    get(idOrAlias) {
      return byId.get(this.resolveId(idOrAlias));
    },
    // provenance line for display at the point of use.
    provenanceOf(idOrAlias) {
      const entry = this.get(idOrAlias);
      return {
        id: entry.id,
        layer: entry.layer,
        source: entry.provenance.source,
        sourceKind: entry.provenance.sourceKind,
        status: entry.verification.status,
        shadowed: entry.shadowed,
      };
    },
  };
}

// ---- ingestion: every source lands unverified ----------------------

// a claim from any ingestion source. status is always unverified at
// birth; there is no parameter that changes that. community and
// disassembly sources must supply ourLabel rewritten in our words —
// the source label is recorded as provenance, never adopted, and a
// verbatim copy is refused. llm labels are proposal-only by flag.
export function ingestAtlasClaim({
  source,
  id,
  label,
  ourLabel = null,
  sourceLabel = null,
  sourceDetail = '',
  machineAddress = null,
  stateSchemaPath = null,
  type = 'byte',
  claim = '',
  pokeable = true,
  machineBank = null,
  aliases = [],
  confidence = null,
}) {
  if (!ATLAS_INGESTION_SOURCES.includes(source)) {
    throw atlasLayerError('bad-ingestion-source', `unknown ingestion source: ${source}`);
  }
  let finalLabel = label ?? ourLabel;
  if (source === 'community-map' || source === 'disassembly-label') {
    if (!ourLabel) {
      throw atlasLayerError(
        'label-not-rewritten',
        `${source} ingestion needs ourLabel rewritten in our words; the address is a fact, the label is not adopted`,
      );
    }
    if (sourceLabel && ourLabel === sourceLabel) {
      throw atlasLayerError(
        'label-not-rewritten',
        `${source} label copied verbatim from source; rewrite it in our words (source label stays in provenance)`,
      );
    }
    finalLabel = ourLabel;
  }
  if (!finalLabel) {
    throw atlasLayerError('bad-atlas-entry', 'ingested claim needs a label');
  }
  return normalizeAtlasEntry({
    id,
    label: finalLabel,
    machineAddress,
    machineBank,
    stateSchemaPath,
    type,
    claim,
    aliases,
    pokeable,
    provenance: {
      source: sourceDetail || source,
      sourceKind: source,
      detail: {
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(confidence ? { confidence, candidate: true } : {}),
        ...(source === 'llm-label' ? { proposalOnly: true } : {}),
      },
    },
    verification: { status: 'unverified' },
  }, 'registry');
}

// differential watching: run a baseline input script and a variant
// script on fresh runtimes, diff the resulting machine state, and
// return candidate locations whose values moved with the variant.
// candidates are observations, not entries — ingestAtlasClaim turns
// one into an unverified claim, verification decides the rest.
// scripts are arrays of input value objects (runtime.step frames).
export function differentialWatch({ makeRuntime, romBytes, baselineScript, variantScript, persistentBytes = undefined }) {
  const run = (script) => {
    const runtime = makeRuntime();
    runtime.loadMedia(romBytes, { persistentBytes });
    for (const frame of script) runtime.step(frame);
    return runtime.getState();
  };
  const baseline = run(baselineScript);
  const variant = run(variantScript);
  const candidates = [];
  if (baseline.memory && variant.memory) {
    const baselineBytes = base64ToBytes(baseline.memory);
    const variantBytes = base64ToBytes(variant.memory);
    for (let address = 0; address < baselineBytes.length; address += 1) {
      if (baselineBytes[address] !== variantBytes[address]) {
        candidates.push({
          kind: 'memory',
          machineAddress: address,
          stateSchemaPath: `memory[${address}]`,
          baselineValue: baselineBytes[address],
          variantValue: variantBytes[address],
        });
      }
    }
  }
  for (const region of ['wram', 'hram', 'vram', 'oam', 'cartridgeRam']) {
    if (typeof baseline[region] !== 'string' || typeof variant[region] !== 'string') continue;
    const baselineBytes = base64ToBytes(baseline[region]);
    const variantBytes = base64ToBytes(variant[region]);
    const length = Math.min(baselineBytes.length, variantBytes.length);
    for (let index = 0; index < length; index += 1) {
      if (baselineBytes[index] !== variantBytes[index]) {
        candidates.push({
          kind: region,
          machineAddress: null,
          stateSchemaPath: `${region}[${index}]`,
          baselineValue: baselineBytes[index],
          variantValue: variantBytes[index],
        });
      }
    }
  }
  if (Array.isArray(baseline.registers) && Array.isArray(variant.registers)) {
    baseline.registers.forEach((value, index) => {
      if (value !== variant.registers[index]) {
        candidates.push({
          kind: 'register',
          machineAddress: null,
          stateSchemaPath: `registers[${index}]`,
          baselineValue: value,
          variantValue: variant.registers[index],
        });
      }
    });
  }
  return {
    baselineQuantum: baseline.quantumIndex,
    variantQuantum: variant.quantumIndex,
    candidates,
  };
}

// ---- verification: the only road up --------------------------------

// run observe + poke evidence for one entry against a real machine.
// observe: replay observeScript, collect value transitions, check
// the final value and (when both pointers exist) pointer agreement.
// poke: fresh machine, run pokeSetupScript, poke pokeValue through
// the state-schema path when it is registers[n] else the machine
// address, run pokeSettleScript, check the value reads back.
// read-only entries (pokeable false) cap at read-verified and the
// evidence says why. returns evidence; promoteAtlasEntry applies it.
export function verifyAtlasEntry({
  makeRuntime,
  romBytes,
  entry,
  observeScript = [],
  expectedFinalValue = undefined,
  pokeSetupScript = [],
  pokeValue = undefined,
  pokeSettleScript = [],
  persistentBytes = undefined,
}) {
  const readValue = (runtime) => {
    if (entry.stateSchemaPath) {
      return resolveStateSchemaPath(runtime.getState(), entry.stateSchemaPath);
    }
    const state = runtime.getState();
    return state.memory
      ? base64ToBytes(state.memory)[entry.machineAddress]
      : null;
  };

  const observeRuntime = makeRuntime();
  observeRuntime.loadMedia(romBytes, { persistentBytes });
  const transitions = [];
  let last = readValue(observeRuntime);
  transitions.push(last);
  for (const frame of observeScript) {
    observeRuntime.step(frame);
    const value = readValue(observeRuntime);
    if (value !== last) {
      transitions.push(value);
      last = value;
    }
  }
  let pointersAgree = null;
  if (entry.machineAddress !== null && entry.machineAddress !== undefined && entry.stateSchemaPath) {
    const both = readAtlasEntryLive(observeRuntime, entry);
    pointersAgree = both.machineValue === both.stateSchemaValue;
  }
  const observePass = (expectedFinalValue === undefined || last === expectedFinalValue)
    && pointersAgree !== false;

  let poke = null;
  if (entry.pokeable === false) {
    poke = { pass: false, capped: 'read-only/derived value: caps at read-verified' };
  } else if (pokeValue !== undefined) {
    const pokeRuntime = makeRuntime();
    pokeRuntime.loadMedia(romBytes, { persistentBytes });
    for (const frame of pokeSetupScript) pokeRuntime.step(frame);
    const registerMatch = entry.stateSchemaPath
      ? /^registers\[(\d+)\]$/.exec(entry.stateSchemaPath)
      : null;
    const regionMatch = entry.stateSchemaPath
      ? /^([a-zA-Z]+)\[(\d+)\]$/.exec(entry.stateSchemaPath)
      : null;
    if (registerMatch) {
      pokeRuntime.applyMutator({ type: 'poke-register', index: Number(registerMatch[1]), value: pokeValue });
    } else if (regionMatch && typeof pokeRuntime.getState()[regionMatch[1]] === 'string') {
      // byte-region state path (e.g. game boy wram[n], bank named
      // by the index): poke bank-exact through the recorded
      // poke-state-path mutator, whatever the live bank selection.
      pokeRuntime.applyMutator({ type: 'poke-state-path', path: entry.stateSchemaPath, value: pokeValue });
    } else if (entry.machineAddress !== null && entry.machineAddress !== undefined) {
      pokeRuntime.applyMutator({ type: 'poke-memory', address: entry.machineAddress, value: pokeValue });
    } else {
      throw atlasLayerError('bad-atlas-entry', `entry ${entry.id} has no pokeable pointer`);
    }
    for (const frame of pokeSettleScript) pokeRuntime.step(frame);
    const readBack = readValue(pokeRuntime);
    poke = { pass: readBack === pokeValue, pokedValue: pokeValue, readBack };
  }

  const status = !observePass
    ? 'unverified'
    : poke && poke.pass
      ? 'observe-and-poke'
      : 'read-verified';
  return {
    entryId: entry.id,
    status,
    observe: {
      pass: observePass,
      transitions,
      finalValue: last,
      ...(expectedFinalValue !== undefined ? { expectedFinalValue } : {}),
      pointersAgree,
      quanta: observeScript.length,
    },
    poke,
  };
}

// apply verification evidence to an entry, producing a new entry at
// the earned status. evidence for a different entry, or evidence
// that does not pass observe, promotes nothing. there is deliberately
// no path from ingestion to bundled that skips this function.
export function promoteAtlasEntry(entry, evidence) {
  if (!evidence || evidence.entryId !== entry.id) {
    throw atlasLayerError('bad-evidence', `verification evidence does not name entry ${entry.id}`);
  }
  if (!evidence.observe?.pass) {
    return normalizeAtlasEntry({
      ...entry,
      verification: { status: 'unverified', evidence },
    }, entry.provenance?.layer ?? 'registry');
  }
  return normalizeAtlasEntry({
    ...entry,
    verification: { status: evidence.status, evidence },
  }, entry.provenance?.layer ?? 'registry');
}

// a user superset shared upstream becomes registry-tier claims.
// verification status travels with the entry as evidence-backed
// labeling, but the receiving side still gates bundled on its own
// observe+poke run; sharing never launders status upward.
export function exportUserSuperset(userLayer) {
  if (userLayer.tier !== 'user') {
    throw atlasLayerError('bad-atlas-layer', 'only a user layer exports as a superset');
  }
  return {
    kind: 'corebump.atlas-superset',
    version: ATLAS_LAYERS_API_VERSION,
    fromLayer: userLayer.id,
    entries: userLayer.entries.map((entry) => ({
      ...entry,
      provenance: {
        ...entry.provenance,
        sourceKind: 'user-superset',
        detail: { ...(entry.provenance.detail ?? {}), sharedFrom: userLayer.id },
      },
    })),
  };
}

export function importAtlasSuperset(pack) {
  if (pack?.kind !== 'corebump.atlas-superset') {
    throw atlasLayerError('bad-atlas-pack', 'not a corebump atlas superset pack');
  }
  return createAtlasLayer({
    tier: 'registry',
    id: `${pack.fromLayer}.shared`,
    entries: pack.entries,
  });
}
