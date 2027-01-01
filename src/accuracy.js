// granular per-area accuracy declaration and the published, versioned
// derivation rule for the global tier.
//
// derivation rule, version 1:
// - tier order, weakest first: untested, self-reported, test-verified,
//   cycle-verified.
// - an area with a non-empty knownFailures list is capped at
//   self-reported, whatever label it claims.
// - the derived global tier is the weakest effective area label.
// - playability is a separate declared field and never feeds the tier.
// the rule is recomputable from the per-area declarations alone; the
// derivation version is recorded in the manifest.

export const ACCURACY_DERIVATION_VERSION = 1;

export const ACCURACY_TIERS = ['untested', 'self-reported', 'test-verified', 'cycle-verified'];

export function effectiveAreaLabel(area) {
  if (!ACCURACY_TIERS.includes(area.label)) {
    throw new Error(`unknown accuracy label: ${area.label}`);
  }
  if (Array.isArray(area.knownFailures) && area.knownFailures.length > 0) {
    const cap = ACCURACY_TIERS.indexOf('self-reported');
    return ACCURACY_TIERS[Math.min(ACCURACY_TIERS.indexOf(area.label), cap)];
  }
  return area.label;
}

export function deriveAccuracyTier(areas) {
  if (!Array.isArray(areas) || areas.length === 0) {
    throw new Error('accuracy derivation needs at least one area');
  }
  let weakest = ACCURACY_TIERS.length - 1;
  for (const area of areas) {
    weakest = Math.min(weakest, ACCURACY_TIERS.indexOf(effectiveAreaLabel(area)));
  }
  return ACCURACY_TIERS[weakest];
}

// per-area declaration for the chip-8 core. labels are honest about
// what the test suite actually verifies; areas whose declared behavior
// is a substitution for hardware behavior (random, sound waveform) or
// a declared absence are self-reported, which caps the derived tier.
export const CHIP8_ACCURACY_AREAS = [
  {
    id: 'opcode-semantics',
    label: 'test-verified',
    evidence: 'tests/core.test.mjs spot-tests arithmetic flags, shift source, load/store index increment, jump offset, logic flag, index-add flag, font address, decimal store, key skips, and the invalid-opcode patterns against the behavioral spec. spot coverage, not an exhaustive conformance rom.',
    knownFailures: [],
  },
  {
    id: 'timing',
    label: 'test-verified',
    evidence: 'tests/core.test.mjs verifies the declared model: 12 instructions per 60hz quantum, timers tick once at quantum end, display wait stalls the rest of the quantum. this is an instruction-count model, not cycle-accurate original-interpreter timing.',
    knownFailures: [],
  },
  {
    id: 'display',
    label: 'test-verified',
    evidence: 'tests/core.test.mjs verifies 64 by 32 geometry, xor drawing, collision flag, sprite wrap past the right and bottom edges under the vip profile, and coordinate reduction modulo display size.',
    knownFailures: [],
  },
  {
    id: 'input',
    label: 'test-verified',
    evidence: 'tests/core.test.mjs and tests/runtime.test.mjs verify quantum-sampled 16-key masks, press-and-release key wait with lowest-key resolution, and frames carrying only the declared keypad fields.',
    knownFailures: [],
  },
  {
    id: 'sound',
    label: 'self-reported',
    evidence: 'tone-active per quantum is tested in tests/core.test.mjs. waveform, frequency, sample rate, and amplitude are declared implementer choices, not a hardware claim, so the area as a whole is self-reported.',
    knownFailures: [],
  },
  {
    id: 'random',
    label: 'self-reported',
    evidence: 'seeded xorshift32 determinism is tested in tests/core.test.mjs. the generator is a declared deterministic substitute for hardware randomness, not hardware-entropy faithful, so the area as a whole is self-reported.',
    knownFailures: [],
  },
  {
    id: 'snapshot-state',
    label: 'test-verified',
    evidence: 'tests/runtime.test.mjs verifies snapshot/restore round-trip and restore-continue equals never-stopped by state hash, plus no-mutation rejection of invalid snapshots.',
    knownFailures: [],
  },
  {
    id: 'determinism-replay',
    label: 'test-verified',
    evidence: 'tests/runtime.test.mjs verifies two independent runs hash-identical at every checked quantum and bit-exact replay from rom plus input stream alone.',
    knownFailures: [],
  },
  {
    id: 'known-absences',
    label: 'self-reported',
    evidence: 'declared absences: SUPER-CHIP and XO-CHIP extensions, 0nnn machine-code calls (no-operation), ETI-660 load address, persistent storage. invalid-opcode faulting and the 0nnn no-operation are tested; the absence list itself is a declaration, so the area is self-reported. writable interpreter region below 0x200 is a declared simplification.',
    knownFailures: [],
  },
];

export const CHIP8_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture rom in fixtures/ runs, draws, and responds to keys under the deterministic input script in tests. real-browser drag/play/resume eyeball is named residue, not yet claimed.',
};

export function chip8AccuracyDeclaration() {
  return {
    derivationVersion: ACCURACY_DERIVATION_VERSION,
    derivationRule: 'weakest-area: derived tier is the weakest effective per-area label; an area with known failures is capped at self-reported; playability is separate and never feeds the tier',
    areas: CHIP8_ACCURACY_AREAS.map((area) => ({
      ...area,
      effectiveLabel: effectiveAreaLabel(area),
    })),
    derivedTier: deriveAccuracyTier(CHIP8_ACCURACY_AREAS),
    playability: CHIP8_PLAYABILITY,
  };
}

// per-area declaration for the game boy (dmg) core, areas as named in
// the reader behavioral spec. labels are capped by the spec's own
// declared simplifications: sub-instruction access timing, within-line
// raster effects, sprite-fetch mode 3 extension, analog audio, and
// boot residue are not reproduced, so those areas stay self-reported
// and the derived tier follows the weakest area.
export const GAMEBOY_ACCURACY_AREAS = [
  {
    id: 'cpu-semantics',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs exercises flag corners (daa after add and subtract, add sp e8 low-byte flags, pop af masking), cb group operations, halt bug, ei delay, and the invalid-opcode fault against hand-authored fixture programs. spot coverage of the instruction set, not an exhaustive conformance rom.',
    knownFailures: [],
  },
  {
    id: 'cpu-timing',
    label: 'self-reported',
    evidence: 'per-instruction m-cycle totals and the 70224 t-cycle quantum are tested in tests/gameboy-core.test.mjs. sub-instruction access timing is not modeled: reads and writes are visible at instruction granularity, and an instruction that would straddle the quantum boundary is deferred whole to the next quantum with idle m-cycles filling the boundary, so cpu timing as a whole is self-reported.',
    knownFailures: ['sub-instruction bus timing not modeled', 'quantum-boundary straddle inserts up to 5 idle m-cycles'],
  },
  {
    id: 'interrupts',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies priority order, dispatch clearing only the winning if bit, ei one-instruction delay, di cancellation, reti immediate re-enable, halt wake with ime set and clear, and stop wake at a quantum boundary.',
    knownFailures: [],
  },
  {
    id: 'timers',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies divider rate, all four tima rates, falling-edge increments on div and tac writes, and the overflow reload window including tima write cancellation.',
    knownFailures: [],
  },
  {
    id: 'serial',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies unconnected internal-clock completion and external-clock stall; tests/link.test.mjs verifies link-spec acceptance tests 1 (unconnected regression), 2 (0xa5<->0x3c swap, both complete with if bit 3), 3 (interrupt exactly once per side), 4 (slave waits, no timeout), 6 (multi-byte computed-reply protocol across a quantum boundary), 7 (neither clock, then master), 8 (both internal, tie and staggered), 9 (partner not armed), 13 (pair snapshot mid-transfer plus lone-restore rules), and 15 (handshake refusal by name, absent capability declared), plus disconnect-at-boundary behavior. partial: 5 (pulse spacing and completion pulse verified, mid-transfer sb partial read not), 12 (same-selection rewrite only), 14 (local vs transport paired simulation hash equality; split simulation and latency rollback absent). not tested: 10 (cancellation compositions) and 11 (late arming composition), although both follow the same pulse rules in code. declared models, not hardware-measured: both-internal contention, start-relative clock phase, not-ready partner, mid-transfer sb writes, stop interaction.',
    knownFailures: [
      'link acceptance tests 10 and 11 not tested; 5, 12, and 14 only partial as named in the evidence',
      'both-internal contention and serial clock phase are declared models, not hardware-measured',
      'split simulation (one machine per peer) absent; paired simulation only',
    ],
  },
  {
    id: 'joypad',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs and tests/gameboy-runtime.test.mjs verify both group reads, both-selected and neither-selected reads, press and select-write interrupt edges, and frames carrying only the eight declared fields. input is sampled once per quantum by design; sub-frame input timing is absent.',
    knownFailures: [],
  },
  {
    id: 'picture-rendering',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies per-scanline background, window, sprite priority, palettes, 8x16 sprites, flips, and the 10-sprite-per-line limit on hand-authored fixtures. within-line raster effects are not reproduced: a scanline is fixed at mode 3 start, so the area is self-reported.',
    knownFailures: ['within-line raster effects not reproduced'],
  },
  {
    id: 'picture-timing',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies ly progression, mode sequence, vblank and stat interrupts, coincidence, lcd off/on, and vram/oam access blocks. mode 3 length omits sprite-fetch extension and sub-line stat assertion timing is approximate, so the area is self-reported.',
    knownFailures: ['mode 3 sprite-fetch extension not modeled', 'sub-line stat timing approximate'],
  },
  {
    id: 'dma',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies transfer contents from rom and work ram, 160 m-cycle duration, cpu contention outside high ram, and restart on rewrite. startup delay and bus-conflict read values are the spec declared simplifications.',
    knownFailures: [],
  },
  {
    id: 'audio-registers',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies read masks, power off clearing and length-load writability, dac rules, nr52 status bits, length and envelope schedules, sweep overflow and negate-clear disable, and wave/noise channel activation.',
    knownFailures: [],
  },
  {
    id: 'audio-output',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies a triggered square tone frequency within one percent, duty high fraction, panning and master volume scaling, and silence when powered off. output is behavioral point sampling at m-cycle granularity with a declared centered mapping, not sample-exact analog reproduction; no dc or high-pass modeling.',
    knownFailures: ['not sample-exact analog audio', 'no dc offset or high-pass filter modeled'],
  },
  {
    id: 'cartridge',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies rom-only and mbc1 banking modes, unreachable banks 0x20/0x40/0x60 in the switchable area, bank masking, ram enable and banks, persistent bytes plus dirty handshake, and named load rejections for other controllers, color-only, bad checksum, and size mismatches with no mutation.',
    knownFailures: [],
  },
  {
    id: 'boot-state',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies the declared post-boot register and io read-back values at 0x0100. boot rom code, logo scroll, vram/wave residue, and the boot chime are declared not reproduced, so the area is self-reported.',
    knownFailures: ['boot residue and boot chime not reproduced', 'logo area not verified by design'],
  },
  {
    id: 'snapshot-state',
    label: 'test-verified',
    evidence: 'tests/gameboy-runtime.test.mjs verifies snapshot/restore round-trip byte equality and restore-continue equals never-stopped by state hash, plus no-mutation rejection of tampered snapshots.',
    knownFailures: [],
  },
  {
    id: 'determinism-replay',
    label: 'test-verified',
    evidence: 'tests/gameboy-runtime.test.mjs verifies two independent runs hash-identical at every quantum and bit-exact replay from rom plus initial persistent bytes plus input and mutator event log.',
    knownFailures: [],
  },
];

export const GAMEBOY_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture rom in fixtures/ runs, draws background/window/sprites, sounds a tone, banks, writes cartridge ram, and responds to joypad input under the deterministic input script in tests, including in the offline bundle headless. real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
};

export function accuracyDeclarationFromAreas(areas, playability) {
  return {
    derivationVersion: ACCURACY_DERIVATION_VERSION,
    derivationRule: 'weakest-area: derived tier is the weakest effective per-area label; an area with known failures is capped at self-reported; playability is separate and never feeds the tier',
    areas: areas.map((area) => ({
      ...area,
      effectiveLabel: effectiveAreaLabel(area),
    })),
    derivedTier: deriveAccuracyTier(areas),
    playability,
  };
}

export function gameboyAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(GAMEBOY_ACCURACY_AREAS, GAMEBOY_PLAYABILITY);
}
