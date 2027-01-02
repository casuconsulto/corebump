// pokemon inspection atlas: first candidate packs (oz call
// 2027-01-01, atlas pokemon first). every entry is an unverified
// candidate claim with provenance, never a bundled fact: the
// holder runs observe + poke verification locally against their
// own rom/save (tools/pokemon-atlas.mjs, runner bridge), and
// only evidence naming the exact rom hash promotes an entry.
// labels are ours; source symbols are recorded as provenance
// only. no rom or save bytes live here or cross any wire.

import { readAtlasEntryLive } from './atlas.js';
import { ingestAtlasClaim } from './atlas-layers.js';

export const POKEMON_ATLAS_API_VERSION = 1;

function wramPath(generation, address) {
  if (address < 0xd000) return `wram[${address - 0xc000}]`;
  // gen2 color core: wram is 8 banks; d000-dfff entries name bank 1
  // explicitly so the state-schema path is bank-exact.
  return generation === 2
    ? `wram[${4096 + (address - 0xd000)}]`
    : `wram[${address - 0xc000}]`;
}

function candidate(generation, {
  id, label, address, claim, sourceKind, source, sourceLabel, confidence, observe, poke,
}) {
  return Object.freeze({
    id,
    label,
    machineAddress: address,
    machineBank: generation === 2 && address >= 0xd000 ? 1 : null,
    stateSchemaPath: wramPath(generation, address),
    type: 'byte',
    claim,
    aliases: [],
    pokeable: true,
    provenance: {
      layer: 'registry',
      source,
      sourceKind,
      detail: { sourceLabel, confidence, candidate: true },
    },
    verification: {
      status: 'unverified',
      observe,
      poke,
      fidelity: 'candidate: dual pointer (machine address + state-schema path); '
        + 'region cores name the same byte through both, so agreement is by '
        + 'construction — transitions and poke read-back are the evidence',
    },
  });
}

const GEN1_SOURCE = 'pret pokered disassembly symbol claims, cross-checked in search; '
  + 'address is the fact, label rewritten';
const GEN2_SOURCE = 'pret pokegold disassembly symbol claims, cross-checked in search; '
  + 'address is the fact, label rewritten';
const GEN2_MAP_SOURCE = 'symbol-name hypothesis with model-memory address; '
  + 'differential movement run is the discriminator — if this byte stays '
  + 'silent while a neighbor in d400-d4ff moves, the claim is wrong and '
  + 'the moved neighbor replaces it';

function partyEntries(generation, countAddress, speciesAddress, source) {
  const entries = [candidate(generation, {
    id: `pokemon.gen${generation}.party.count`,
    label: 'party size',
    address: countAddress,
    claim: 'number of pokemon currently in the party, 0-6',
    sourceKind: 'disassembly-label',
    source,
    sourceLabel: 'wPartyCount',
    confidence: 'high',
    observe: 'party screen open: value equals visible party size; catching/releasing moves it by one',
    poke: 'throwaway session: poke a different count 0-6, read back before opening any menu; never save after',
  })];
  for (let slot = 0; slot < 6; slot += 1) {
    entries.push(candidate(generation, {
      id: `pokemon.gen${generation}.party.species.${slot + 1}`,
      label: `party slot ${slot + 1} species id`,
      address: speciesAddress + slot,
      claim: `internal species id in party slot ${slot + 1}; 0xff or 0 beyond party size`,
      sourceKind: 'disassembly-label',
      source,
      sourceLabel: `wPartySpecies[${slot}]`,
      confidence: 'high',
      observe: 'party screen open: slots below party size hold nonzero species ids, slots at/after it do not',
      poke: 'throwaway session: poke a species id, read back; never save after',
    }));
  }
  return entries;
}

const GEN1_PACK = Object.freeze({
  id: 'corebump.atlas.pokemon.gen1-candidates',
  version: 1,
  generation: 1,
  coreId: 'corebump.gameboy',
  titles: ['POKEMON RED', 'POKEMON BLUE', 'POKEMON YELLOW'],
  tier: 'registry',
  romHash: null,
  entries: Object.freeze([
    candidate(1, {
      id: 'pokemon.gen1.player.map',
      label: 'current map id',
      address: 0xd35e,
      claim: 'id of the map the player is currently on',
      sourceKind: 'disassembly-label',
      source: GEN1_SOURCE,
      sourceLabel: 'wCurMap',
      confidence: 'high',
      observe: 'walk through a doorway/connection: value changes exactly at the warp, stable while walking one map',
      poke: 'throwaway session: poke another map id, read back before moving; never save after',
    }),
    candidate(1, {
      id: 'pokemon.gen1.player.y',
      label: 'player y position (tiles)',
      address: 0xd361,
      claim: 'player tile y coordinate on the current map',
      sourceKind: 'disassembly-label',
      source: GEN1_SOURCE,
      sourceLabel: 'wYCoord',
      confidence: 'high',
      observe: 'walk one tile south/north in the overworld: value moves +1/-1 per tile, x unchanged',
      poke: 'throwaway session: poke y+1, read back before moving; never save after',
    }),
    candidate(1, {
      id: 'pokemon.gen1.player.x',
      label: 'player x position (tiles)',
      address: 0xd362,
      claim: 'player tile x coordinate on the current map',
      sourceKind: 'disassembly-label',
      source: GEN1_SOURCE,
      sourceLabel: 'wXCoord',
      confidence: 'high',
      observe: 'walk one tile east/west in the overworld: value moves +1/-1 per tile, y unchanged',
      poke: 'throwaway session: poke x+1, read back before moving; never save after',
    }),
    candidate(1, {
      id: 'pokemon.gen1.badges',
      label: 'gym badges bitmask',
      address: 0xd356,
      claim: 'bitmask of obtained gym badges, one bit per badge',
      sourceKind: 'disassembly-label',
      source: GEN1_SOURCE,
      sourceLabel: 'wObtainedBadges',
      confidence: 'high',
      observe: 'trainer card open: set bits equal visible badges; winning a badge sets exactly one new bit',
      poke: 'throwaway session: poke a badge bitmask, read back; never save after',
    }),
    ...partyEntries(1, 0xd163, 0xd164, GEN1_SOURCE),
  ]),
});

const GEN2_PACK = Object.freeze({
  id: 'corebump.atlas.pokemon.gen2-gold-silver-candidates',
  version: 1,
  generation: 2,
  coreId: 'corebump.gameboy-color',
  titles: ['POKEMON_GLDAAUE', 'POKEMON_SLVAAXE', 'POKEMON GOLD', 'POKEMON SILVER'],
  tier: 'registry',
  romHash: null,
  entries: Object.freeze([
    candidate(2, {
      id: 'pokemon.gen2.player.map-group',
      label: 'current map group',
      address: 0xd42a,
      claim: 'group id of the map the player is currently on (low-confidence address)',
      sourceKind: 'llm-label',
      source: GEN2_MAP_SOURCE,
      sourceLabel: 'wMapGroup',
      confidence: 'low',
      observe: 'walk through a doorway/connection: value changes at warps between regions, stable on one map; differential run must nominate this byte',
      poke: 'throwaway session only after observe passes: poke, read back before moving; never save after',
    }),
    candidate(2, {
      id: 'pokemon.gen2.player.map-number',
      label: 'current map number',
      address: 0xd42b,
      claim: 'map number within the current map group (low-confidence address)',
      sourceKind: 'llm-label',
      source: GEN2_MAP_SOURCE,
      sourceLabel: 'wMapNumber',
      confidence: 'low',
      observe: 'walk through a doorway: value changes exactly at the warp; differential run must nominate this byte',
      poke: 'throwaway session only after observe passes: poke, read back before moving; never save after',
    }),
    candidate(2, {
      id: 'pokemon.gen2.player.y',
      label: 'player y position (tiles)',
      address: 0xd42c,
      claim: 'player tile y coordinate on the current map (low-confidence address)',
      sourceKind: 'llm-label',
      source: GEN2_MAP_SOURCE,
      sourceLabel: 'wYCoord',
      confidence: 'low',
      observe: 'walk one tile south/north: value moves +1/-1 per tile; differential idle-vs-walk must nominate this byte',
      poke: 'throwaway session only after observe passes: poke y+1, read back; never save after',
    }),
    candidate(2, {
      id: 'pokemon.gen2.player.x',
      label: 'player x position (tiles)',
      address: 0xd42d,
      claim: 'player tile x coordinate on the current map (low-confidence address)',
      sourceKind: 'llm-label',
      source: GEN2_MAP_SOURCE,
      sourceLabel: 'wXCoord',
      confidence: 'low',
      observe: 'walk one tile east/west: value moves +1/-1 per tile; differential idle-vs-walk must nominate this byte',
      poke: 'throwaway session only after observe passes: poke x+1, read back; never save after',
    }),
    candidate(2, {
      id: 'pokemon.gen2.badges.johto',
      label: 'johto badges bitmask',
      address: 0xd57c,
      claim: 'bitmask of obtained johto gym badges, one bit per badge',
      sourceKind: 'disassembly-label',
      source: GEN2_SOURCE,
      sourceLabel: 'wJohtoBadges',
      confidence: 'high',
      observe: 'trainer card open: set bits equal visible johto badges',
      poke: 'throwaway session: poke a badge bitmask, read back; never save after',
    }),
    candidate(2, {
      id: 'pokemon.gen2.badges.kanto',
      label: 'kanto badges bitmask',
      address: 0xd57d,
      claim: 'bitmask of obtained kanto gym badges, one bit per badge',
      sourceKind: 'disassembly-label',
      source: GEN2_SOURCE,
      sourceLabel: 'wKantoBadges',
      confidence: 'high',
      observe: 'trainer card open: set bits equal visible kanto badges (0 before kanto)',
      poke: 'throwaway session: poke a badge bitmask, read back; never save after',
    }),
    ...partyEntries(2, 0xd9e8, 0xd9e9, GEN2_SOURCE),
  ]),
});

export const POKEMON_ATLAS_PACKS = Object.freeze([GEN1_PACK, GEN2_PACK]);

function titleSkeleton(title) {
  return String(title ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function pokemonAtlasPackFor({ coreId = null, title = '', romHash = null } = {}) {
  const skeleton = titleSkeleton(title);
  if (!skeleton) return null;
  const pack = POKEMON_ATLAS_PACKS.find((entry) => (
    (!coreId || entry.coreId === coreId)
    && entry.titles.some((known) => titleSkeleton(known) === skeleton)
  ));
  if (!pack) return null;
  return romHash ? { ...pack, romHash } : pack;
}

// claims as the ingestion layer makes them: unverified, provenance
// tiered, labels ours. bundled construction refuses these until
// observe + poke evidence exists.
export function pokemonAtlasClaims(pack) {
  return pack.entries.map((entry) => {
    const claim = ingestAtlasClaim({
      source: entry.provenance.sourceKind,
      id: entry.id,
      ourLabel: entry.label,
      sourceLabel: entry.provenance.detail.sourceLabel,
      sourceDetail: entry.provenance.source,
      machineAddress: entry.machineAddress,
      machineBank: entry.machineBank,
      stateSchemaPath: entry.stateSchemaPath,
      type: entry.type,
      claim: entry.claim,
      aliases: [...entry.aliases],
      confidence: entry.provenance.detail.confidence,
      pokeable: entry.pokeable,
    });
    return {
      ...claim,
      provenance: { ...entry.provenance, layer: 'registry' },
      verification: { ...entry.verification },
    };
  });
}

export function pokemonAtlasPlan(pack) {
  return {
    packId: pack.id,
    generation: pack.generation,
    coreId: pack.coreId,
    titles: [...pack.titles],
    custody: 'rom and save stay on the holder machine; only this plan, '
      + 'candidate values, transitions, and evidence cross',
    checkpoints: [
      'overworld, able to walk one tile in each direction without a warp or ledge',
      'trainer card open (badges) and party screen open (party count/species)',
      'a doorway or map connection for the map-identity transition',
    ],
    steps: [
      { kind: 'probe', text: 'read every candidate at a checkpoint; values must be plausible (party 0-6, badges bitmask, coordinates inside the map)' },
      { kind: 'observe', text: 'walk one tile each direction and through one warp; coordinate/map transitions must match each entry observe text exactly' },
      { kind: 'differential', text: 'baseline idle vs one-direction walk from the same seed; the moved candidate addresses must be nominated, and no candidate may stay silent while a neighbor moves instead' },
      { kind: 'poke', text: 'throwaway session only, one entry at a time, read back before the next step; never save after a poke' },
      { kind: 'export', text: 'map + evidence json (rom hash pin, entries, transitions, custody log); rom/save/snapshot bytes never export' },
    ],
    promotion: 'observe pass earns read-verified; observe + poke pass earns '
      + 'observe-and-poke; bundled still requires observe-and-poke evidence '
      + 'naming the exact rom hash',
    entries: pack.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      machineAddress: entry.machineAddress,
      machineBank: entry.machineBank,
      stateSchemaPath: entry.stateSchemaPath,
      status: entry.verification.status,
      confidence: entry.provenance.detail.confidence,
      sourceKind: entry.provenance.sourceKind,
      sourceLabel: entry.provenance.detail.sourceLabel,
    })),
  };
}

export function renderPokemonAtlasPlan(plan) {
  const lines = [
    `pokemon atlas plan: ${plan.packId} (gen ${plan.generation}, ${plan.coreId})`,
    plan.custody,
    'checkpoints:',
    ...plan.checkpoints.map((checkpoint) => `  - ${checkpoint}`),
    'steps:',
    ...plan.steps.map((step, index) => `  ${index + 1}. ${step.kind}: ${step.text}`),
    `promotion: ${plan.promotion}`,
    'candidates (all unverified):',
    ...plan.entries.map((entry) => (
      `  ${entry.id} — ${entry.label}: 0x${entry.machineAddress.toString(16)}`
      + `${entry.machineBank ? ` bank ${entry.machineBank}` : ''} (${entry.stateSchemaPath})`
      + ` [${entry.status}, ${entry.confidence} confidence, ${entry.sourceKind}, source symbol ${entry.sourceLabel}]`
    )),
  ];
  return lines.join('\n');
}

export function probePokemonAtlas(runtime, pack) {
  return {
    packId: pack.id,
    generation: pack.generation,
    coreId: pack.coreId,
    romHash: runtime.romHash ?? pack.romHash ?? null,
    quantum: runtime.quantumIndex(),
    values: pack.entries.map((entry) => {
      const live = readAtlasEntryLive(runtime, entry);
      return {
        id: entry.id,
        label: entry.label,
        value: live.stateSchemaValue,
        machineValue: live.machineValue,
        pointersAgree: live.machineValue === live.stateSchemaValue,
        status: entry.verification.status,
        confidence: entry.provenance.detail.confidence,
      };
    }),
  };
}
