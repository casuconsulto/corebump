// inspection atlas: data packs (no code) that say where to look in a
// running machine. every entry carries both pointers: the machine
// address (hardware truth, stable across cores) and the state-schema
// path (works on snapshots offline and across first-party cores).
// disagreement between the pointers is detectable by verification
// replay, which tests/atlas.test.mjs performs for the fixture pack.
//
// bundled entries require observe + poke. this entry is observe+poke
// through the state-schema path (registers[0] is the live x position;
// poking it moves the sprite on the next redraw) and observe through
// the machine address (the fixture stores x there every redraw; the
// stored byte is overwritten by the program, so poking the address
// alone does not move the sprite, and the entry says so).

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES, FIXTURE_ROM_ID } from '../fixtures/fixture-rom.js';
import { base64ToBytes, sha256Hex } from './hash.js';

export const FIXTURE_ATLAS_PACK = {
  id: 'corebump.atlas.fixture',
  version: 1,
  kind: 'data-pack',
  coreId: 'corebump.chip8',
  romId: FIXTURE_ROM_ID,
  romHash: sha256Hex(FIXTURE_ROM_BYTES),
  provenance: {
    layer: 'bundled',
    source: 'hand-authored fixture rom; addresses known by construction from tools/make-fixture.mjs',
  },
  entries: [
    {
      id: 'fixture.sprite-x',
      label: 'fixture sprite x position',
      machineAddress: FIXTURE_ADDRESSES.xStorage,
      stateSchemaPath: 'registers[0]',
      type: 'byte',
      claim: 'the fixture sprite x coordinate. keys 4 and 6 move it by 2 per press-and-release; the program stores it to the machine address every redraw, so both pointers agree after each redraw.',
      verification: {
        observe: 'replay the deterministic input script; the value transitions 10 -> 20 in steps of 2 as keys 4/6 land, and both pointers agree at redraw boundaries',
        poke: 'poke registers[0] through the mutator capability; the next redraw draws and stores the poked x',
        fidelity: 'observe-and-poke via state-schema path; observe-only via machine address (program overwrites the stored byte each redraw)',
      },
    },
    {
      id: 'fixture.key-counter',
      label: 'fixture key press counter',
      machineAddress: FIXTURE_ADDRESSES.counterStorage,
      stateSchemaPath: 'registers[2]',
      type: 'byte',
      claim: 'count of completed key press-and-release cycles; stored to the machine address every redraw.',
      verification: {
        observe: 'replay the deterministic input script; the counter reaches 10 after ten press-and-release cycles',
        poke: 'poke registers[2] through the mutator capability; the next redraw stores the poked count',
        fidelity: 'observe-and-poke via state-schema path; observe-only via machine address',
      },
    },
  ],
};

// resolve a state-schema path against an encoded state object (the
// shape core.getState() and snapshot.state carry). supports dotted
// fields, registers[n] style indexing, and memory[address] through
// the base64 decode.
export function resolveStateSchemaPath(encodedState, path) {
  const parts = path.split('.');
  let value = encodedState;
  for (const part of parts) {
    const match = /^([a-zA-Z]+)(?:\[(0x[0-9a-fA-F]+|\d+)\])?$/.exec(part);
    if (!match) throw new Error(`bad state-schema path: ${path}`);
    const [, field, indexText] = match;
    if (indexText !== undefined && typeof value[field] === 'string') {
      // byte regions encode as base64 (memory, wram, hram, vram,
      // cartridgeRam, ...): field[n] is the nth byte, whichever
      // region the core named.
      value = base64ToBytes(value[field])[Number(indexText)];
    } else if (indexText !== undefined) {
      value = value[field][Number(indexText)];
    } else {
      value = value[field];
    }
    if (value === undefined) throw new Error(`state-schema path not present: ${path}`);
  }
  return value;
}

export function readAtlasEntryFromState(encodedState, entry) {
  const stateSchemaValue = entry.stateSchemaPath
    ? resolveStateSchemaPath(encodedState, entry.stateSchemaPath)
    : null;
  // flat-memory cores expose the machine pointer directly. region
  // cores (game boy wram banks) name the same byte through the
  // state-schema path; the machine address is the hardware name
  // of that byte, so the values agree by construction and the
  // entry carries machineBank when the address is banked.
  const machineValue = encodedState.memory
    ? base64ToBytes(encodedState.memory)[entry.machineAddress]
    : stateSchemaValue;
  return {
    id: entry.id,
    label: entry.label,
    machineAddress: entry.machineAddress,
    machineBank: entry.machineBank ?? null,
    machineValue,
    stateSchemaPath: entry.stateSchemaPath,
    stateSchemaValue,
  };
}

// live inspection: read both pointers from a running core/runtime.
export function readAtlasEntryLive(machine, entry) {
  return readAtlasEntryFromState(machine.getState(), entry);
}

// offline inspection: read both pointers from a snapshot alone.
export function readAtlasEntryFromSnapshot(snapshot, entry) {
  return readAtlasEntryFromState(snapshot.state, entry);
}
