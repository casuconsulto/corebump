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
