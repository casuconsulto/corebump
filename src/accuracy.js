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

// per-area declaration for the nes (ntsc) core, areas as named in the
// reader behavioral spec (docs/nes-behavioral-spec.md, accuracy
// areas: 21 areas). labels follow the spec's cap table: areas whose
// behavior is a declared simplification of hardware stay
// self-reported however well the declared model is tested, and the
// known-failures list names the simplification so the derivation cap
// is mechanical, not editorial. the derived tier is therefore
// self-reported, as the spec expects for slice 6.
export const NES_ACCURACY_AREAS = [
  {
    id: 'cpu-semantics',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs executes every official opcode at least once and checks flag corners (adc/sbc overflow, bit, cmp), addressing wraps (zero-page indexed, izx, izy pointer), the jmp indirect page bug, stack order, brk vs irq pushed b bit, and binary adc after sed, against hand-authored programs. unofficial opcodes fault deterministically by declaration and open-bus reads return 0, so the area is capped self-reported per the spec.',
    knownFailures: ['unofficial opcodes fault instead of executing', 'open-bus reads return declared 0', 'read-modify-write performs one write, no hardware dummy write'],
  },
  {
    id: 'cpu-timing',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks page-cross cycle addition for indexed loads, no addition for stores and read-modify-write, branch taken/not-taken/page-cross counts, and the 513/514-cycle oam dma halt by parity, via the cycle counter. bus effects land at instruction boundaries, not on their hardware cycle, so the area is self-reported.',
    knownFailures: ['instruction-boundary ordering of bus effects vs ppu/apu time', 'dmc fetch stall is a fixed 4 cycles at an instruction boundary', 'oam dma source reads apply side effects before halt-cycle events'],
  },
  {
    id: 'interrupts',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks nmi on vblank with enable on and off, nmi asserted by enabling during vblank, frame-counter irq with inhibit on and off and $4015 read clearing, mmc3 irq, dmc irq, nmi-over-irq priority at a boundary, and the i flag masking irq but not nmi. polling is at instruction boundaries only, so the area is self-reported.',
    knownFailures: ['interrupt polling at instruction boundaries; no cli/sei/plp/rti one-instruction delay', 'no nmi hijack of brk/irq dispatch', 'no vblank-set race windows'],
  },
  {
    id: 'ppu-rendering',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs asserts pixel-exact background tile/attribute/palette composition, backdrop through transparent pixels, scroll set in vblank, horizontal wrap into the adjacent nametable, vertical scroll across the 29/30-tile boundary, a mid-frame $2006 split, greyscale masking, and left-column clipping on hand-authored fixtures. rendering is scanline-granular and color emphasis is stored but not applied to emitted indices, so the area is self-reported.',
    knownFailures: ['scanline-granularity rendering; within-line scroll/palette changes unmodeled', 'color emphasis stored, not applied to emitted palette indices', 'rendering-disabled picture is always backdrop $3f00', '$2007 access during rendering does only the declared increment'],
  },
  {
    id: 'ppu-timing',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks vblank set/clear scanlines, nmi timing relative to the frame, the odd-frame dot skip with background enabled and disabled, and quantum dot totals with carried phase. events apply at instruction boundaries and sprite flags set per scanline, so the area is self-reported.',
    knownFailures: ['ppu events applied at instruction boundaries', 'sprite 0 hit and overflow set at scanline render, not at the hit dot'],
  },
  {
    id: 'sprites',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks 8x8 and 8x16 sprites, flips, priority bit both ways, lower-index wins, 9th-sprite overflow and not-drawn, and sprite 0 hit set plus its non-set cases (x=255, left-clipped, one layer disabled, transparent overlap). the hardware overflow diagonal bug is not modeled, so the area is self-reported.',
    knownFailures: ['sprite overflow uses the correct count, not the hardware diagonal-fetch bug', 'oam read/write during rendering is plain, not corrupted', 'sprite evaluation always starts at sprite 0 regardless of oam address (spec gap)'],
  },
  {
    id: 'apu-channels',
    label: 'test-verified',
    evidence: 'tests/nes-core.test.mjs programs each channel and checks duty alternation, envelope decay, constant volume, length-counter expiry silencing, sweep up/down with the pulse1/pulse2 negate difference and sweep muting, triangle linear counter and held output level, noise lfsr spot values in both modes, dmc playback from a known sample with loop, irq at end, direct load, and $4015 read bits and clearing rules, against the behavioral spec.',
    knownFailures: [],
  },
  {
    id: 'apu-timing',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks frame-counter quarter/half effects on envelopes and length counters, 5-step immediate clocks and no irq, and deterministic sample-block length per quantum. sequence offsets are the spec declared model values and the $4017 write reset applies immediately, so the area is self-reported.',
    knownFailures: ['frame-counter sequence offsets are declared model values, cycle-exactness unverified (spec gap)', '$4017 write reset has no 3-4 cycle hardware delay', 'dmc stall fixed at 4 cycles at a boundary'],
  },
  {
    id: 'apu-output',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks nonzero/silent channel output under register programming, silence at the declared dc value, and deterministic 48 khz mono int16 sample blocks. mixing is the declared nonlinear approximation with point sampling and no analog filtering, so the area is self-reported by declaration.',
    knownFailures: ['declared nonlinear dac approximation, point sampling, no high/low-pass filtering', 'unipolar int16 output; dc offsets pass through', 'ultrasonic triangle periods point-sampled and can alias'],
  },
  {
    id: 'mapper-0-nrom',
    label: 'test-verified',
    evidence: 'tests/nes-core.test.mjs checks 16 kb prg mirroring, 32 kb straight mapping, fixed chr, header mirroring, and named refusal of other prg/chr sizes on hand-authored images.',
    knownFailures: [],
  },
  {
    id: 'mapper-1-mmc1',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks serial loading including bit-7 reset mid-sequence, all prg modes, both chr modes, single-screen mirroring select, and the prg ram disable bit. consecutive-write suppression and large-prg variants are unmodeled, so the area is self-reported.',
    knownFailures: ['mmc1 consecutive-write suppression unmodeled', 'large-prg variants (surom/sxrom) and boards where prg bank bit 4 is not prg-ram-disable unmodeled (spec gap)'],
  },
  {
    id: 'mapper-2-uxrom',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks bank switching at $8000 with the last bank fixed at $c000 and bank masking modulo the image. bus conflicts are unmodeled, so the area is self-reported.',
    knownFailures: ['bus conflicts unmodeled; written value taken as-is'],
  },
  {
    id: 'mapper-3-cnrom',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks 8 kb chr bank switching over fixed prg and bank masking modulo the image. bus conflicts are unmodeled, so the area is self-reported.',
    knownFailures: ['bus conflicts unmodeled; written value taken as-is'],
  },
  {
    id: 'mapper-4-mmc3',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks both prg modes, chr inversion both ways with 1 kb and 2 kb banks, mirroring write, prg ram enable/protect, and irq latch counts (n, 0, reload request) with rendering on and off. the irq counter is clocked once per rendered scanline by declaration, not by a12 edges, so the area is self-reported.',
    knownFailures: ['mmc3 irq clocked once per rendered scanline; a12 edge detail, $2007-driven edges, and low-time filter unmodeled', 'mmc3 irq revision differences unverified (spec gap)'],
  },
  {
    id: 'mapper-7-aorom',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks 32 kb bank switching and single-screen page select. bus conflicts are unmodeled, so the area is self-reported.',
    knownFailures: ['bus conflicts unmodeled; written value taken as-is'],
  },
  {
    id: 'cartridge-format',
    label: 'test-verified',
    evidence: 'tests/nes-core.test.mjs checks header validation and every named refusal (bad magic, truncated, trailing bytes, nes 2.0, vs. system, playchoice-10, pal-only, unsupported mapper by number, oversized prg ram), archaic-header cleanup, trainer load address, battery prg ram round-trip through the persistent handshake, and volatile prg ram zeroed at power-on.',
    knownFailures: [],
  },
  {
    id: 'input',
    label: 'test-verified',
    evidence: 'tests/nes-core.test.mjs and tests/nes-runtime.test.mjs check the full 8-button shift sequence on both ports in declared order, 1s after 8 reads, strobe-high reads returning a repeatedly, re-strobe mid-sequence, opposite directions passed through, frames carrying only the sixteen declared fields with undeclared fields refused, and extra base-pad buttons unserved. controller upper read bits are declared 0 with no four-player signature bits, per the spec simplification that keeps this area test-verified for the declared behavior.',
    knownFailures: [],
  },
  {
    id: 'boot-state',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks declared power-on register/ram values, first frame parity, and reset preserving ram and mapper state while clearing the named registers. zeroed ram and the other declared choices are not hardware claims, and ppu register write suppression after power-on/reset is unmodeled, so the area is self-reported.',
    knownFailures: ['power-on ram zeroed by declared choice', 'ppu register write suppression after power-on/reset unmodeled', 'apu frame counter power-on state and reset mode-bit behavior are declared choices (spec gap)', 'vblank flag state across reset unchanged by declared choice (spec gap)'],
  },
  {
    id: 'snapshot-state',
    label: 'test-verified',
    evidence: 'tests/nes-runtime.test.mjs verifies snapshot/restore round-trip byte equality, restore-continue hash-equal against a never-stopped run, tampered and non-canonical snapshots rejected without mutation, wrong-rom-hash snapshots refused, and no unlabeled private extension in the schema.',
    knownFailures: [],
  },
  {
    id: 'determinism-replay',
    label: 'test-verified',
    evidence: 'tests/nes-runtime.test.mjs verifies hash-identical state at every quantum across two runs of the fixture input script and bit-exact replay from rom plus input log including a mutator event and a reset event, with a wrong rom rejected.',
    knownFailures: [],
  },
  {
    id: 'known-absences',
    label: 'self-reported',
    evidence: 'declared absences, each named and refusal/fault tested in tests/nes-core.test.mjs: unofficial opcodes (deterministic fault), pal/dendy timing, mappers outside {0, 1, 2, 3, 4, 7}, expansion audio, fds and coprocessors, zapper/light gun and other specialized peripherals, vs. system and playchoice-10, nes 2.0 headers, bus conflicts, open-bus reads. the absence list itself is a declaration, so the area is self-reported.',
    knownFailures: ['unofficial opcodes, pal, unsupported mappers, expansion audio, specialized peripherals, and nes 2.0 are absent by declaration'],
  },
];

export const NES_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture roms in fixtures/ (one per mapper in the named set) run, draw background and sprites, sound a tone, bank, write battery prg ram, and respond to both controllers under the deterministic input script in tests, including in the offline bundle headless. real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
};

export function nesAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(NES_ACCURACY_AREAS, NES_PLAYABILITY);
}
