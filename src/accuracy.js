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
    evidence: 'tests/core.test.mjs spot-tests arithmetic flags, shift source, load/store index increment, jump offset, logic flag, index-add flag, font address, decimal store, key skips, and the invalid-opcode patterns against the behavioral spec. spot coverage, not an exhaustive conformance rom. the bundled timendus chip-8 test suite roms (corax+, flags, quirks; pack/homebrew-pack.json) run to their result screens headless with frame hashes pinned in tests/homebrew-pack.test.mjs.',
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
    evidence: 'tests/gameboy-core.test.mjs exercises flag corners (daa after add and subtract, add sp e8 low-byte flags, pop af masking), cb group operations, halt bug, ei delay, and the invalid-opcode fault against hand-authored fixture programs. spot coverage of the instruction set, not an exhaustive conformance rom. mooneye acceptance bits/reg_f and instr/daa pass under the register-fibonacci protocol in tests/homebrew-pack.test.mjs.',
    knownFailures: [],
  },
  {
    id: 'cpu-timing',
    label: 'self-reported',
    evidence: 'per-instruction m-cycle totals and the 70224 t-cycle quantum are tested in tests/gameboy-core.test.mjs. operand bytes resolve as of the fetch span and instruction effects land in the final m-cycle; mooneye acceptance add_sp_e_timing and call_timing pass in tests/homebrew-pack.test.mjs. exact per-access bus-cycle placement within the span is not modeled, and an instruction that would straddle the quantum boundary is deferred whole to the next quantum with idle m-cycles filling the boundary, so cpu timing as a whole is self-reported.',
    knownFailures: ['exact sub-instruction bus-cycle placement not modeled', 'quantum-boundary straddle inserts up to 5 idle m-cycles'],
  },
  {
    id: 'interrupts',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies priority order, dispatch clearing only the winning if bit, ei one-instruction delay, di cancellation, reti immediate re-enable, halt wake with ime set and clear, ei;halt with a pending interrupt returning to the halt (tobu freeze regression), and stop wake at a quantum boundary. mooneye acceptance ei_timing, intr_timing, and halt_ime1_timing pass in tests/homebrew-pack.test.mjs.',
    knownFailures: [],
  },
  {
    id: 'timers',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies divider rate, all four tima rates, falling-edge increments on div and tac writes, and the overflow reload window: a tima write in cycle a cancels reload and interrupt, in cycle b it is ignored. mooneye acceptance timer/div_write and timer/tima_write_reloading pass in tests/homebrew-pack.test.mjs.',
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
    evidence: 'tests/gameboy-core.test.mjs verifies per-scanline background, window, sprite priority, palettes, 8x16 sprites, flips, and the 10-sprite-per-line limit on hand-authored fixtures. a picture register write during mode 3 re-renders the not-yet-output tail of the line, reproducing palette and window splits; fetcher-exact within-line behavior is not modeled, so the area is self-reported. dmg-acid2 renders pixel-perfect against the author reference image; mealybug m3_bgp_change and m3_window_timing still differ from their dmg_blob references (tests/homebrew-pack.test.mjs).',
    knownFailures: ['fetcher-exact within-line raster effects not reproduced', 'mealybug tearoom m3_bgp_change and m3_window_timing fail reference comparison'],
  },
  {
    id: 'picture-timing',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies ly progression, mode sequence, vblank and stat interrupts, coincidence, lcd off/on, and vram/oam access blocks; mooneye acceptance ppu/intr_2_mode0_timing and ppu/stat_lyc_onoff pass in tests/homebrew-pack.test.mjs. mode 3 length omits sprite-fetch extension and sub-line stat assertion timing is approximate, so the area is self-reported.',
    knownFailures: ['mode 3 sprite-fetch extension not modeled', 'sub-line stat timing approximate'],
  },
  {
    id: 'dma',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies transfer contents from rom and work ram, 160 m-cycle duration, and restart on rewrite. the transfer starts two m-cycles after the write; cpu reads on the source bus return the byte being transferred and oam reads return ff while it runs. mooneye acceptance oam_dma_timing, add_sp_e_timing, and call_timing pass in tests/homebrew-pack.test.mjs.',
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
    evidence: 'tests/gameboy-core.test.mjs verifies a triggered square tone frequency within one percent, duty high fraction, panning and master volume scaling, and silence when powered off. output is interval-averaged (box-filtered) over each sample interval with a declared centered mapping, not sample-exact analog reproduction; no dc or high-pass modeling. tests/gameboy-apu-alias.test.mjs verifies ultrasonic square/wave/noise no longer alias to a full-amplitude whine and dac-off/length-expired emit no tone.',
    knownFailures: ['not sample-exact analog audio', 'no dc offset or high-pass filter modeled'],
  },
  {
    id: 'cartridge',
    label: 'test-verified',
    evidence: 'tests/gameboy-core.test.mjs verifies rom-only and mbc1 banking modes, unreachable banks 0x20/0x40/0x60 in the switchable area, bank masking, ram enable and banks, persistent bytes plus dirty handshake, and named load rejections for other controllers, color-only, bad checksum, and size mismatches with no mutation. tests/gameboy-mbc3.test.mjs verifies mbc3 types 0x0f-0x13 on both descriptors: 7-bit rom banking, ram banks, enable gating, window select, rtc latch/halt/day-carry/write-masking, deterministic dot-derived ticking (59 vs 60 quanta), persistent ram-plus-clock handshake, and snapshot restore-continue. tests/gameboy-mbc2.test.mjs verifies mbc2 types 0x05/0x06 on both descriptors (address-bit-8 decode, nibble semantics, mirroring, enable, 512-byte handshake, snapshot canonicalization) and mbc5 on the dmg core (9-bit banking to 8 megabytes, 128-kilobyte ram, rumble, snapshot round-trip). declared clock choices (select/latch decode, phase reset on seconds write, nominal crystal rate, no wall-clock off-time) cap the clock claim per spec amendment 1, and the mbc2 declared choices (low-nibble enable, four-bit bank store, full-range bit-8 decode, full-window mirroring, header ram-code strictness) cap the mbc2 claim per spec amendment 2.',
    knownFailures: [],
  },
  {
    id: 'boot-state',
    label: 'self-reported',
    evidence: 'tests/gameboy-core.test.mjs verifies the declared post-boot register and io read-back values at 0x0100; mooneye acceptance boot_regs-dmgABC and boot_hwio-dmgABCmgb pass in tests/homebrew-pack.test.mjs. boot rom code, logo scroll, vram/wave residue, and the boot chime are declared not reproduced, so the area is self-reported.',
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
  evidence: 'the hand-authored fixture rom in fixtures/ runs, draws background/window/sprites, sounds a tone, banks, writes cartridge ram, and responds to joypad input under the deterministic input script in tests, including in the offline bundle headless. bundled homebrew (pack/homebrew-pack.json): libbet and the magic floor, 2048, and tobu tobu girl run and respond to input headless; tobu attract demo runs without crashing and start,start,a enters gameplay (tests/homebrew-pack.test.mjs). real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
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

// per-area declaration for the game boy color core, the 18 areas of
// docs/gameboy-color-behavioral-spec.md. the family core shares the
// dmg cpu/audio/link machinery; labels are capped by the color spec's
// declared simplifications (fixed switch stall, grayscale compat
// palettes, hdma block placement, uncoupled infrared, within-line
// rendering), so the derived tier is self-reported however well the
// declared model itself is tested.
export const GAMEBOY_COLOR_ACCURACY_AREAS = [
  {
    id: 'cpu-semantics', label: 'test-verified',
    evidence: 'shared family cpu; tests/gameboy-color-core.test.mjs runs the flag matrix in both modes and the dmg fixture program in compat mode, and the dmg suite covers flag corners, cb operations, halt bug, and ei delay. mode does not change instruction semantics.',
    knownFailures: [],
  },
  {
    id: 'cpu-timing', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs counts loop iterations and div advance per quantum at both speeds (twice as many in double speed) and measures the declared 8192-dot switch stall by ly progression. sub-instruction bus timing is not modeled and the stall duration is a declared fixed value, not hardware-verified.',
    knownFailures: ['sub-instruction bus timing not modeled', 'speed-switch stall fixed at a declared 8192 dots', 'quantum-boundary straddle inserts idle m-cycles'],
  },
  {
    id: 'interrupts', label: 'test-verified',
    evidence: 'family interrupt machinery verified by the dmg suite; tests/gameboy-color-core.test.mjs verifies timer interrupt counts doubling in double speed and pending dispatch after a speed-switch stall and gdma halt.',
    knownFailures: [],
  },
  {
    id: 'timers', label: 'test-verified',
    evidence: 'tests/gameboy-color-core.test.mjs verifies divider and tima rates doubling in double speed and divider reset on the speed switch; falling-edge and overflow-window behavior is the family model verified by the dmg suite.',
    knownFailures: [],
  },
  {
    id: 'serial', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies uncoupled completion at normal and fast clock in both speeds and compat equivalence; tests/gameboy-color-runtime.test.mjs verifies coupled link transfers at normal and fast clock with mismatched endpoint speeds and pair snapshot continuation. mid-transfer speed/clock change applies at the next bit by declaration; both-internal contention and start-relative phase are declared family models.',
    knownFailures: ['mid-transfer speed change is the declared next-bit rule', 'both-internal contention and clock phase are declared models, not hardware-measured'],
  },
  {
    id: 'joypad', label: 'test-verified',
    evidence: 'same eight-field subset and quantum sampling as the dmg core; tests/gameboy-color-runtime.test.mjs verifies undeclared input fields are refused and frames carry only the declared fields.',
    knownFailures: [],
  },
  {
    id: 'picture-rendering', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs asserts exact bgr555 pixels for palette select, tile bank 1 data, x/y flips, the full cgb priority table, oam-order sprite priority vs compat x-priority, and the compat grayscale path. tests/gameboy-color-visual.test.mjs renders window-split/attribute/sprite-priority scenes across frames and the window y condition (mid-frame wy below ly cannot summon the window; gbc lcdc bit5 clear resets it). rendering is scanline-granular; within-line effects are not reproduced and compat colors are grayscale by declaration, not hardware colorization.',
    knownFailures: ['within-line raster effects not reproduced', 'compat palettes are grayscale for every game; no checksum table or boot button combinations'],
  },
  {
    id: 'picture-timing', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies ly/mode progression identical at both speeds and the palette-data mode 3 access block. mode 3 length omits sprite/window fetch extension, as the dmg core declares.',
    knownFailures: ['mode 3 sprite/window fetch extension not modeled', 'sub-line stat timing approximate'],
  },
  {
    id: 'oam-dma', label: 'test-verified',
    evidence: 'family oam dma verified by the dmg suite; duration halves in dots in double speed because the transfer is 160 m-cycles at either speed, exercised in tests/gameboy-color-core.test.mjs snapshot-continue runs.',
    knownFailures: [],
  },
  {
    id: 'vram-dma', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies gdma contents into both vram banks, hdma one-block-per-visible-line pacing, cancel read-back, vbk redirection between blocks, ignored writes while active, lcd-off arming copying exactly one block, hblank arming copying the first block same line, and no transfer while the cpu is halted (tests/gameboy-color-visual.test.mjs). block placement within mode 0 is a declared simplification; out-of-range sources follow the memory map by declaration.',
    knownFailures: ['hdma block lands at the declared mode-0 placement, not hardware-verified', 'gdma/hdma out-of-range sources and address wraps are declared, not hardware-verified', 'vram dma vs oam dma bus contention not modeled beyond each halt rule'],
  },
  {
    id: 'double-speed', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies key1 read/write surface, switch toggling both ways, cpu/divider/timer doubling, picture and audio invariance, and stop with and without prepare. the clock table is exact as specified; the 8192-dot stall is declared, which caps the area.',
    knownFailures: ['switch stall duration declared, not hardware-verified', 'held-button switch behavior defined as switch anyway'],
  },
  {
    id: 'audio-registers', label: 'test-verified',
    evidence: 'family audio registers verified by the dmg suite; tests/gameboy-color-core.test.mjs verifies pcm12/pcm34 amplitudes while channels sound and zero when silent, and sequencer-rate invariance across a speed switch.',
    knownFailures: [],
  },
  {
    id: 'audio-output', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies sample-block hash invariance across a speed switch before a trigger. output is interval-averaged (box-filtered) with the declared centered mapping, not sample-exact analog reproduction; alias regression in tests/gameboy-apu-alias.test.mjs.',
    knownFailures: ['not sample-exact analog audio', 'no dc offset or high-pass filter modeled'],
  },
  {
    id: 'cartridge', label: 'test-verified',
    evidence: 'tests/gameboy-color-core.test.mjs verifies mbc5 rom banking including bank 0 in the switchable area and the ninth bit (banks 256/511 markers), 128-kilobyte ram across 16 banks with persistence round-trip and dirty signal, rumble bit vs ram bank 8 by type, mbc1, mbc3 (including rtc, tests/gameboy-mbc3.test.mjs), and rom-only carried over in both modes, and named load rejection for mbc6, mbc7, huc1, huc3, mmm01, pocket camera, rom-plus-ram, tama5, and unassigned types. tests/gameboy-mbc2.test.mjs verifies mbc2 in compat and cgb modes (identical decode/banking/nibble behavior, gdma window source, snapshot round-trip in both modes, mode-independent load rejections). rumble is a recorded boolean output with no physical claim; mbc2 declared choices cap that claim per spec amendment 2.',
    knownFailures: [],
  },
  {
    id: 'boot-state', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs asserts the per-mode register and io boot table byte-for-byte and grayscale palette defaults in all 16 palettes. boot residue, chime, checksum palettes, and button-combination palettes are declared not reproduced.',
    knownFailures: ['boot residue and boot chime not reproduced', 'compat checksum/button palettes not reproduced', 'boot stat/sc/divider read-backs fixed by declaration'],
  },
  {
    id: 'compat-mode', label: 'test-verified',
    evidence: 'tests/gameboy-color-core.test.mjs verifies dmg roms running in compat mode, locked cgb registers reading 0xff before and after writes, dmg sprite priority and lcdc bit 0 blanking, normal speed only, and 0xc0 refused by name on the dmg core while 0x80 runs on both. the grayscale color difference from hardware is declared under picture-rendering and boot-state.',
    knownFailures: [],
  },
  {
    id: 'snapshot-state', label: 'test-verified',
    evidence: 'tests/gameboy-color-runtime.test.mjs verifies schema v3 round-trip byte equality, restore-continue hash equality in both modes and speeds including snapshots during gdma and speed-switch stalls, tamper rejection without mutation, v2 snapshots refused by name, determinism hash-identical every quantum across two runs, and bit-exact replay including mutator and persistent pickup with wrong rom/input-manifest refused.',
    knownFailures: [],
  },
  {
    id: 'infrared', label: 'self-reported',
    evidence: 'tests/gameboy-color-core.test.mjs verifies the rp register surface: boot 0x3f in cgb mode, emitter/enable writes read back, sensor bit always 1, 0xff in compat mode. the peer is absent by declaration (uncoupled); no signal ever arrives.',
    knownFailures: ['infrared peer absent; register surface only, dark sensor'],
  },
];

export const GAMEBOY_COLOR_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored color fixture (tools/make-gameboy-color-fixture.mjs) exercises palettes, attributes, double speed, hdma, and mbc5 with 128-kilobyte ram and runs headless including in the offline bundle save/reopen/resume test. sqrxz and mooneye cgb roms are excluded by name in docs/gameboy-color.md (archive terms unverified in-repo; no cgb roms in the pack). real-browser eyeball is named residue, not yet claimed.',
};

export function gameboyColorAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(GAMEBOY_COLOR_ACCURACY_AREAS, GAMEBOY_COLOR_PLAYABILITY);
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
    evidence: 'tests/nes-core.test.mjs checks 16 kb prg mirroring, 32 kb straight mapping, fixed chr, header mirroring, and named refusal of other prg/chr sizes on hand-authored images. real mapper-0 homebrew (thwaite, concentration room, rhde) runs deterministically and responds to input in tests/homebrew-pack.test.mjs.',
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
    evidence: 'tests/nes-core.test.mjs checks bank switching at $8000 with the last bank fixed at $c000 and bank masking modulo the image; the 240p test suite (mapper 2) menu runs and responds to input in tests/homebrew-pack.test.mjs. bus conflicts are unmodeled, so the area is self-reported.',
    knownFailures: ['bus conflicts unmodeled; written value taken as-is'],
  },
  {
    id: 'mapper-3-cnrom',
    label: 'self-reported',
    evidence: 'tests/nes-core.test.mjs checks 8 kb chr bank switching over fixed prg and bank masking modulo the image; solar wars (mapper 3) runs and responds to input in tests/homebrew-pack.test.mjs. bus conflicts are unmodeled, so the area is self-reported.',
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
  {id:'mapper-6-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier functions absent, prg write-protect inert']},
  {id:'mapper-11-color-dreams',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-15-multicart',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, mapper-hack images not accommodated']},
  {id:'mapper-17-super-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier and mmc4 latch absent']},
  {id:'mapper-34-bnrom-nina',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bnrom bus conflicts unmodeled, variant heuristic without submapper']},
  {id:'mapper-66-gxrom',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-71-camerica',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['variant heuristic without submapper']},
  {id:'mapper-79-nina-03-06',label:'test-verified',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:[]},
  {id:'mapper-113-hes-ntd8',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['hardwired-mirroring images mirror wrong']},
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
    evidence: 'declared absences, each named and refusal/fault tested in tests/nes-core.test.mjs: unofficial opcodes (deterministic fault), pal/dendy timing, mappers outside {0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113}, expansion audio, fds and coprocessors, zapper/light gun and other specialized peripherals, vs. system and playchoice-10, nes 2.0 headers, bus conflicts, open-bus reads. the absence list itself is a declaration, so the area is self-reported.',
    knownFailures: ['unofficial opcodes, pal, unsupported mappers, expansion audio, specialized peripherals, and nes 2.0 are absent by declaration'],
  },
];

export const NES_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture roms in fixtures/ (one per mapper in the named set) run, draw background and sprites, sound a tone, bank, write battery prg ram, and respond to both controllers under the deterministic input script in tests, including in the offline bundle headless. five rights-clean nes pack roms (solar wars, thwaite, concentration room, rhde, 240p test suite) also run 240 quanta deterministically and respond to input headless (tests/homebrew-pack.test.mjs). real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
};

export function nesAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(NES_ACCURACY_AREAS, NES_PLAYABILITY);
}

// per-area declaration for the snes (ntsc) core, areas as named in
// the reader behavioral spec (docs/snes-behavioral-spec.md, accuracy
// areas: 27 areas). labels follow the spec's cap table: areas whose
// behavior is a declared simplification of hardware stay
// self-reported however well the declared model is tested, and the
// known-failures list names the simplification so the derivation cap
// is mechanical, not editorial. the derived tier is therefore
// self-reported, as the spec expects for slice 7. spec defects found
// by the implementer (audio samples-per-frame arithmetic, hdma/render
// ordering sentence, state enumeration omissions) are recorded in
// docs/snes.md and in the areas they cap.
export const SNES_ACCURACY_AREAS = [
  {
    id: 'cpu-semantics',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs executes every one of the 256 opcodes at least once and checks native/emulation mode entry, rep/sep width switching with hidden-byte preservation, 16-bit arithmetic and addressing, direct page with nonzero d and the emulation wrap rule, stack-relative and long addressing, block moves mvn/mvp, decimal adc/sbc results, xba, trb/tsb, pea/pei/per, and bank-edge operand wrap, against hand-authored programs.',
    knownFailures: ['open-bus reads return declared 0; programs reading open bus deliberately misbehave', 'bank-edge 16-bit operand wrap is the declared rule, hardware per-mode behavior is a spec gap', 'decimal-mode n/v/z flag corners follow the declared rule, exact corners are a spec gap'],
  },
  {
    id: 'cpu-timing',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks the declared access-count table through loop throughput, fastrom speedup in the fast banks after $420d, extra-slow joypad-range accesses, branch taken/page rules, multiply/divide busy windows returning the previous result, and quantum master-cycle accounting with carried phase.',
    knownFailures: ['instruction-boundary ordering of bus effects vs scanline and audio time', 'cycle table and access-speed charging are declared models; per-opcode hardware deviations are not reproduced', 'banks $40-$7d are slow regardless of fastrom (declared speed-map simplification)', 'block moves are one uninterruptible unit'],
  },
  {
    id: 'interrupts',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks nmi at vblank with enable on and off, nmi asserted by enabling during vblank, $4210 read clearing the pending flag, h/v/hv timer irq with $4211 acknowledge, i masking irq but not nmi, brk/cop vectors and pushed status in both modes, wai wake by nmi and by masked irq, stp halt until reset, and reset preserving memory while clearing the named registers.',
    knownFailures: ['interrupt polling at unit boundaries only; no cli/sei/plp/rti one-instruction delays', 'no interrupt hijacking of brk', 'abort does not exist and its vector is never taken'],
  },
  {
    id: 'memory-map',
    label: 'test-verified',
    evidence: 'tests/snes-core.test.mjs checks wram mirrors in the low banks against banks $7e/$7f, the $2180 wram access port with auto-increment and wrap, unmapped and write-only reads returning 0, rom writes ignored, register decode ranges, and lorom/hirom/exhirom rom and sram windows including alias windows seeing the same sram bytes, against the reader spec memory map.',
    knownFailures: [],
  },
  {
    id: 'dma',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks general dma wram-to-vram in mode 1, dma to cgram and oam, transfer modes 0-7 byte patterns, direction bit, increment/decrement/fixed cpu-side step, das=0 as 65536, multi-channel ascending order, and the 8-master-cycle-per-byte halt cost through quantum phase.',
    knownFailures: ['unit-boundary ordering: transfer effects land before the halt span events', 'per-channel overhead is the declared 8 master cycles', 'general dma on an hdma channel does not corrupt hdma state (spec gap)'],
  },
  {
    id: 'hdma',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks hdma rewriting scroll and brightness per line in direct and indirect modes, repeat and non-repeat entries, table end, a table in wram modified mid-frame being read live, mid-frame $420c writes applying next frame, and no hdma during vblank.',
    knownFailures: ['line-boundary schedule; hdma cost is charged as master time at the boundary', 'mid-frame hdma enable writes apply at the next frame start (declared simplification)'],
  },
  {
    id: 'ppu-registers',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks vram port increment amounts and after-high/after-low selection, prefetch refill on vmadd write and increment-triggering read, oam pair-latch writes and deferred address reload, cgram latch commit and increment, the shared scroll/mode-7 write latch reset by $213f reads, ophct/opvct latching via $2137, mpy product reads, stat77/stat78 version and flag bits, and tests/snes-visual.test.mjs stat78 region bit reading ntsc (0) with a synthetic region-branch program painting the ntsc backdrop across frames, pal headers refused by name, plus a synthetic boot sequence (dma tile/tilemap/cgram upload, nmi, auto-joy, spc ipl signature) rendering stable frames. real-cartridge boot remains unproven beyond fixture/synthetic evidence (oz report 2027-01-01).',
    knownFailures: ['vram/oam/cgram writes during active display are accepted and apply next line; hardware corruption/blocking unmodeled', 'vmain address remapping modes 1-3 are declared unimplemented: the bits are stored and ignored, recorded here rather than silently (spec gap)', 'counter latch model and hblank position are declared model values'],
  },
  {
    id: 'bg-modes-0-1',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs asserts pixel-exact mode 1 scene (4bpp bg1, 2bpp bg3, bg3 priority bit both ways against obj), mode 0 four-layer 2bpp scene with per-layer palette bases, scroll wrap at tilemap edges, 16x16 tiles, tile flips, mosaic sampling, and brightness/forced-blank output rules on hand-authored fixtures.',
    knownFailures: ['scanline-granular rendering; within-line register changes take effect next line', 'priority ordering tables are the declared model'],
  },
  {
    id: 'bg-modes-2-4',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs asserts mode 3 8bpp bg1 with direct palette indexing and 4bpp bg2, mode 4 8bpp plus 2bpp, and mode 2 offset-per-tile horizontal and vertical column offsets under the declared entry-bit model.',
    knownFailures: ['offset-per-tile bit assignment is the declared model; hardware-accurate opt is a spec gap', 'scanline-granular rendering'],
  },
  {
    id: 'bg-modes-5-6',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs asserts mode 5 hires width metadata (512) and pixel composition from both tile halves, mode 6 hires with offset-per-tile, pseudo-hires alternating main/sub columns at 512 width, overscan height 239, and interlace field parity toggling without doubled height.',
    knownFailures: ['hires width is per-frame, not per-line; 256-wide lines in a 512 frame are pixel-doubled', 'interlace does not double emitted height; obj interlace is stored with no effect beyond parity'],
  },
  {
    id: 'bg-mode-7',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs asserts a mode 7 identity plane, a rotated/scaled plane against the declared fixed-point transform, m7sel flips, outside-tilemap behaviors (wrap, transparent, tile 0), and extbg bg2 priority bit behavior.',
    knownFailures: ['transform rounding is the declared floor rule', 'm7sel outside modes 0 and 1 are merged (hardware mirroring distinction unmodeled)'],
  },
  {
    id: 'sprites',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks multiple obsel size pairs, flips, per-sprite priority against bg layers, palette and name-table selection, a sprite partly off the left edge, the 33rd sprite on a line dropped with the range flag set, tile-limit time flag, oam pair-latch behavior, and priority rotation; tests/snes-sprite-dsp.test.mjs checks obsel name base (16kb units) x name select x name-table bit exact pixels, all eight size pairs incl rectangular 6/7 exact dimensions, priority classes obj-only across bg modes 0-7, obj2 vs bg1 priority compose, oam reset at vblank / forced-blank suppression and exit transition, high-table word addressing wrap, and rotation first-sprite from the internal oam address.',
    knownFailures: ['per-line limits are the declared 32 sprites / 34 tiles in index order', 'priority rotation oddity when the internal address lands on a sprite record last byte is unmodeled', 'large-sprite tile-number wrap is the declared 16x16 grid rule'],
  },
  {
    id: 'windows-color-math',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks window masking a layer region on main and sub screens, invert and or/and/xor/xnor combination logic, color math add and subtract with and without half, fixed-color math, sub-screen math, clip-to-black and math-prevention window gating, and direct color under the declared expansion.',
    knownFailures: ['direct-color pixel expansion is the declared approximation (spec gap)', 'color-math half rule when the sub pixel is backdrop is the declared model rule', 'window behavior in hires beyond coordinate doubling is unmodeled'],
  },
  {
    id: 'ppu-timing',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks 262-scanline frame structure through quantum phase across consecutive quanta, vblank start at line 224 and 239 with overscan, hvbjoy vblank/hblank/auto-read bits, h/v irq assertion points under the declared dot model, and audio block lengths following the declared sample accumulator.',
    knownFailures: ['events apply at unit boundaries, not on their hardware master cycle', 'hblank position, h-irq dot conversion, and ophct dot scale are declared model values', 'the reader spec samples-per-frame figure (11,364.9) contradicts its own declared ratio; the ratio (one sample per 672 master cycles, about 532 per frame) is implemented and the figure is a spec defect'],
  },
  {
    id: 'spc-cpu-semantics',
    label: 'test-verified',
    evidence: 'tests/snes-core.test.mjs uploads hand-authored spc700 programs through the ipl protocol and checks arithmetic and flags, word ops, bit ops, branches including cbne/dbnz, call/ret/tcall/pcall, mul/div, daa/das, xcn, direct-page selection, timers 0/1/2 targets and counter read-clear, and port latches in both directions, against the reader spec instruction table.',
    knownFailures: [],
  },
  {
    id: 'spc-cpu-timing',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks spc700 progress against main-cpu time at the declared 21:1 ratio through port counter advancement over quanta and timer tick counts.',
    knownFailures: ['spc700 cycle table is a declared model; per-opcode hardware deviations unmodeled', 'port visibility at unit boundaries; upload handshake poll counts differ from hardware'],
  },
  {
    id: 'audio-boot',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs performs the full upload protocol: ready signature $aa/$bb, two transfer blocks with index echo, jump into uploaded code, a second block after restart rules, and ipl re-entry by jumping to $ffc0 with the rom window enabled.',
    knownFailures: ['ipl boot is a behavioral state machine, not rom bytes; reads of the ipl window return 0 and programs reading boot bytes as data misbehave', 'exact handshake timing differs from hardware'],
  },
  {
    id: 'dsp-voices',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs keys on a hand-authored brr sample and asserts nonzero stereo output at the expected rough pitch, adsr attack/decay/sustain progression through envx reads, gain-mode levels, key-off release to silence, endx on sample end, loop continuation, and pitch change audibly shifting zero-crossing rate.',
    knownFailures: ['gaussian interpolation coefficients are a declared approximation of the hardware table', 'envelope rate table and attack indexing are declared approximations', 'brr shift values 13-15 are declared as 12; envx/outx scaling is the declared rule'],
  },
  {
    id: 'dsp-echo-noise',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks echo output appearing after the programmed delay with feedback, echo write-disable, noise voice output from the lfsr, and pitch modulation changing the modulated voice output against the declared formula.',
    knownFailures: ['echo fir scaling, buffer sample layout, noise clocking, and pitch-modulation formula are declared approximations'],
  },
  {
    id: 'audio-output',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks 32 khz stereo int16 blocks, deterministic block lengths from the master-cycle accumulator, exact silence when muted or keyed off, master volume scaling, and sample-identical output across two runs.',
    knownFailures: ['mixing is the declared integer approximation; no analog filter or dac nonlinearity', 'sample count follows the declared ratio, not the reader spec arithmetic figure (spec defect, see ppu-timing)'],
  },
  {id:'mapper-6-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier functions absent, prg write-protect inert']},
  {id:'mapper-11-color-dreams',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-15-multicart',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, mapper-hack images not accommodated']},
  {id:'mapper-17-super-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier and mmc4 latch absent']},
  {id:'mapper-34-bnrom-nina',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bnrom bus conflicts unmodeled, variant heuristic without submapper']},
  {id:'mapper-66-gxrom',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-71-camerica',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['variant heuristic without submapper']},
  {id:'mapper-79-nina-03-06',label:'test-verified',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:[]},
  {id:'mapper-113-hes-ntd8',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['hardwired-mirroring images mirror wrong']},
  {
    id: 'cartridge-format',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks lorom and hirom boot, exhirom detection on a synthetic image, copier-header stripping with the rom hash over the stripped image, ambiguous and missing headers refused by name, pal region refused by name, truncated and out-of-range images refused by name, and one refusal per named enhancement-chip family with the chip named in the error.',
    knownFailures: ['detection is the declared scoring algorithm; zeroed-header homebrew is refused by declaration', 'chip identification from header bytes alone is best-effort taxonomy; refusal names can be wrong for shared type bytes', 'rom mirroring is chunk modulo, not the hardware mirror tree; lorom banks $40-$7d lower-half rule is the declared model (spec gap)'],
  },
  {
    id: 'sram-persistence',
    label: 'test-verified',
    evidence: 'tests/snes-core.test.mjs and tests/snes-runtime.test.mjs check battery sram write pattern, dirty signal set on write and cleared on shell pickup, fresh machine supplied with persistent bytes reading the pattern back through both alias windows, volatile sram zeroed at power-on, sram surviving reset, and snapshot sram agreeing with persistent bytes at quantum boundaries, namespaced by rom hash in shell storage.',
    knownFailures: [],
  },
  {
    id: 'input',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs and tests/snes-runtime.test.mjs check auto-read register values for scripted frames on both ports, auto-read busy window returning previous values, manual serial read sequence including the four zero bits and 1s tail, strobe-high repeated b reads, opposite directions passing through, undeclared-field frames rejected, and the twenty-four-field three-byte frame carrying no unused weight.',
    knownFailures: ['manual and auto joypad reads are independent; hardware auto-read disturbance of manual shift state unmodeled', 'joypad signature bits read 0 (open-bus substitute)'],
  },
  {
    id: 'boot-state',
    label: 'self-reported',
    evidence: 'tests/snes-core.test.mjs checks the declared power-on values (emulation mode, registers, inidisp $8f, zeroed memories, ipl ready signature, dsp flg $e0) and the reset event rule (cpu reset sequence, inidisp forced blank, $4200/$420c cleared, everything else including audio preserved, frame not restarted).',
    knownFailures: ['power-on ram zeroed by declared choice; hardware power-up pattern unmodeled', 'register power-on values beyond the declared set are choices, not hardware claims'],
  },
  {
    id: 'snapshot-state',
    label: 'test-verified',
    evidence: 'tests/snes-runtime.test.mjs verifies snapshot/restore round-trip byte equality, restore-continue hash-equal against a never-stopped run including a snapshot with a dsp voice sounding and hdma active, tampered and non-canonical snapshots rejected without mutation, wrong-rom-hash snapshots refused, and no unlabeled private extension in the schema.',
    knownFailures: [],
  },
  {
    id: 'determinism-replay',
    label: 'test-verified',
    evidence: 'tests/snes-runtime.test.mjs verifies hash-identical state at every quantum across two runs of the fixture input script and bit-exact replay from rom plus input log including mutator poke, persistent pickup, and reset events, with a wrong rom rejected.',
    knownFailures: [],
  },
  {
    id: 'known-absences',
    label: 'self-reported',
    evidence: 'declared absences, each named in the manifest and refusal-tested in tests/snes-core.test.mjs: super fx, sa-1, dsp-1/2/3/4, cx4, s-dd1, spc7110, obc1, st010/st011/st018, s-rtc and unknown coprocessors (refused at load by chip name), pal timing (refused by name), multitap, mouse, super scope, justifier, bs-x/satellaview, sufami turbo, super game boy, expansion port, ipl rom bytes, open-bus reads. the absence list itself is a declaration, so the area is self-reported.',
    knownFailures: ['enhancement chips, pal, specialized peripherals, and ipl rom bytes are absent by declaration'],
  },
];

export const SNES_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture rom in fixtures/ runs, draws a mode 1 scene with sprites, uploads an spc700 program that sounds a dsp voice, writes battery sram, and responds to both joypads under the deterministic input script in tests, including in the offline bundle headless. real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
};

export function snesAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(SNES_ACCURACY_AREAS, SNES_PLAYABILITY);
}

// per-area declaration for the gba core, areas following the reader
// behavioral spec (docs/gba-behavioral-spec.md sections 14-15, 17).
// labels follow the house rule: an area whose behavior is a declared
// simplification of hardware stays self-reported however well the
// declared model is tested, and knownFailures names the simplification
// so the derivation cap is mechanical. derived tier: self-reported.
export const GBA_ACCURACY_AREAS = [
  {
    id: 'arm-semantics', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs executes hand-authored arm programs covering data-processing opcodes, shift edge cases (amount 0/32/>32, rrx, register-shift pc+12), flag outcomes, multiply and long multiply, load/store unaligned rotation and signed forms, ldm/stm including empty list and base-in-list, bx interworking, and all fifteen condition codes with failed-condition no-op.',
    knownFailures: ['multiply c flag pinned to 0 (spec section 17 uncertain)', 'base-in-list stm stored value follows the spec baseline rule, fine detail uncertain', 'spsr read in usr/sys returns cpsr (declared benign)', 'invalid mode writes are masked to sys (declared benign)', 'msr t-bit writes masked out (declared simplification)'],
  },
  {
    id: 'thumb-semantics', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs executes hand-authored thumb programs covering immediate ops, alu register ops, hi-register bx, pc-relative literal load, push/pop, and the two-halfword bl intermediate lr state; remaining format groups are implemented from the spec tables without dedicated vectors.',
    knownFailures: ['thumb undefined encodings fault the machine (declared fatal trap, no bios handler)'],
  },
  {
    id: 'cpu-timing', label: 'self-reported',
    evidence: 'quantum cycle accounting is exercised indirectly: fixture and program tests run whole 280896-cycle quanta with halt pacing, vblank irq timing, and dma/timer completion inside the declared cost model. no cycle-exact timing vectors.',
    knownFailures: ['no game pak prefetch buffer; waitstate timing only (spec section 15)', 'multiply early-termination timing not modeled; fixed worst case', 'unit-granular bus effects: an instruction straddling the quantum boundary lands its effects before the boundary and carries cycle debt', 'exact per-access sequential/nonsequential classification is the declared model'],
  },
  {
    id: 'exceptions-interrupts', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks swi hle return, undefined-instruction fault, irq entry through the hle dispatcher (sys mode handler, irq stack, bx lr return, register restore), ie/if/ime gating, ack-by-write-1, halt wake including ime=0, and keypad irq any/all conditions.',
    knownFailures: ['irq dispatcher stack layout is the declared model, not byte-identical bios layout', 'fiq never driven (no hardware source); vector exists in the state model only', 'prefetch/data aborts never fire (no mmu)'],
  },
  {
    id: 'memory-map', label: 'test-verified',
    evidence: 'tests/gba-core.test.mjs checks ewram mirroring, vram fold mirror, palette and vram byte-write duplication, oam byte-write ignore, and bios region reads from cartridge code.',
    knownFailures: [],
  },
  {
    id: 'ppu-modes-0-2', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs renders known scenes pixel-exact for mode 0 text background, mode 1 affine identity, and mode 2 affine scale; 8bpp, scroll/flips, rotation, and wrap are implemented from the spec without dedicated scenes.',
    knownFailures: ['scanline-granular rendering; mid-scanline register writes take effect from the next line boundary event', 'affine fixed-point rounding is the declared floor rule', 'mosaic vertical phase is the declared line-modulo model'],
  },
  {
    id: 'ppu-modes-3-5', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs renders mode 3 15bpp, mode 4 8bpp with both frame selects, and mode 5 160x128 with backdrop remainder, pixel-exact against hand-authored framebuffers.',
    knownFailures: ['mode 5 border is backdrop (spec approx)', 'bitmap affine transform uses the declared floor rounding', 'scanline-granular rendering'],
  },
  {
    id: 'sprites', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks an obj drawn over a background at priority 0 and the fixture sprite moving under input; sizes, flips, mapping modes, affine/double-size, semi-transparent, obj window, and wraparound are implemented from the spec without dedicated scenes.',
    knownFailures: ['per-scanline obj rendering budget ignored; all 128 objs always drawn (spec section 15)', '2d mapping 8bpp stride follows the declared tile-number rule (spec approx)'],
  },
  {
    id: 'windows-blending', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks win0 layer gating against outside, forced blank white, and backdrop brighten; alpha/darken/mosaic/obj-window are implemented from the spec without dedicated scenes.',
    knownFailures: ['inverted window coordinates are empty (declared baseline, spec uncertain)', 'window vertical latching not modeled; registers evaluate per line', 'green-swap register stored, effect ignored'],
  },
  {
    id: 'ppu-timing', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks vblank irq through the hle dispatcher and frame-boundary state (line 0) after whole quanta; dispstat flag details are implemented from the spec without dedicated vectors.',
    knownFailures: ['hblank/vcount flag exact cycle offsets are the declared model (hblank at cycle 960 of the line)', 'no vram/palette/oam access contention cycles; oam hblank access always allowed'],
  },
  {
    id: 'dma', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks immediate dma0/dma3 word copies and completion irq, plus fixture dma tile copy and direct-sound fifo refill; vblank/hblank/special timing, repeat, capture, and priority are implemented from the spec without dedicated vectors.',
    knownFailures: ['dma address masks follow the spec table, flagged uncertain in section 17', 'transfers run to completion in priority order; no mid-burst preemption', 'immediate-dma start delay is the declared 2 cycles', 'burst effects land as a unit before the stall span events'],
  },
  {
    id: 'timers', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks timer overflow irq, cascade counting, halt wake on timer irq, and timer-driven direct-sound ticks; prescaler table is implemented from the spec.',
    knownFailures: ['prescaler phase alignment to the enabling write is the declared model', 'cascade and irq same-cycle ordering is the declared order'],
  },
  {
    id: 'input', label: 'test-verified',
    evidence: 'tests/gba-core.test.mjs and tests/gba-runtime.test.mjs check keyinput active-low bits for all ten buttons, keycnt any/all irq conditions, the ten-field two-byte frame carrying no undeclared fields, and base-pad translation serving dpad/a/b/l/r/start/select with face.3-face.8, sticks, triggers, and home unserved.',
    knownFailures: [],
  },
  {
    id: 'psg-sound', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks square channel trigger producing nonzero samples and staying active, plus fixture psg; sweep/wave/noise/envelope/length/dac rules are implemented from the spec without dedicated vectors.',
    knownFailures: ['length-reload-at-trigger and sweep negate edge cases follow the declared mainstream model (spec approx)', 'wave ram cpu-visible bank is the non-playing bank (declared rule, direction uncertain in spec)', 'mixing is float with clamp; no analog dac modeling'],
  },
  {
    id: 'direct-sound', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks fifo word pushes with timer tick producing nonzero routed samples, plus fixture dma refill; width/order/reset details are implemented from the spec.',
    knownFailures: ['empty fifo holds the last sample (declared baseline, spec uncertain)', 'fifo dma request routing follows the declared per-fifo model'],
  },
  {
    id: 'backup-sram-flash', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks sram write persistence through the shell handshake, flash id mode and byte program, and detection-string scan for each type; erase/bank/128k are implemented from the spec without dedicated vectors.',
    knownFailures: ['flash program/erase complete instantly; no toggle-bit polling model', 'flash id pairs are the declared sanyo 0x62/0x13 (64k) and macronix 0xc2/0x09 (128k), flagged for test-rom verification', 'fresh-save fill pinned: sram 0x00, flash 0xff, eeprom 0xff'],
  },
  {
    id: 'backup-eeprom', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks eeprom 8 kib write/read block protocol through dma halfword bitstream accesses; 512-byte size, ready bit, and inference are implemented from the spec without dedicated vectors.',
    knownFailures: ['eeprom write completes instantly; ready bit always 1', 'size inference from first transfer length is the declared heuristic', 'eeprom window always decoded at 0x0d000000 regardless of rom size (spec uncertain)'],
  },
  {
    id: 'boot-bios-hle', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks skip-boot register/stack/io state, div/sqrt/arctan/arctan2 vectors, cpuset fill, lz77/rl/diff decompressors on crafted streams, halt wake, and the irq dispatcher contract. no bios bytes are embedded.',
    knownFailures: ['skip-boot: no logo, no boot delay; cpsr mask bits and r0-r12/lr zeroing are declared baselines flagged in spec section 17', 'hle swi cycle costs are the declared proportional model', 'bios sound driver services are no-op stubs; a game using them is silent', 'division by zero returns zeros instead of hanging', 'arctan fixed-point formats are test-pinned declared values', 'huffman decompression follows the declared format model'],
  },
  {
    id: 'serial-link', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks unconnected serial transfer completion raising serial irq without hanging.',
    knownFailures: ['link/multiplayer/uart/joy-bus peer absent by declaration; register surface only'],
  },
  {id:'mapper-6-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier functions absent, prg write-protect inert']},
  {id:'mapper-11-color-dreams',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-15-multicart',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, mapper-hack images not accommodated']},
  {id:'mapper-17-super-magic-card',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['play-mode subset only; copier and mmc4 latch absent']},
  {id:'mapper-34-bnrom-nina',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bnrom bus conflicts unmodeled, variant heuristic without submapper']},
  {id:'mapper-66-gxrom',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['bus conflicts unmodeled, power-on latch declared']},
  {id:'mapper-71-camerica',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['variant heuristic without submapper']},
  {id:'mapper-79-nina-03-06',label:'test-verified',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:[]},
  {id:'mapper-113-hes-ntd8',label:'self-reported',evidence:'tests/nes-mapper-batch1.test.mjs synthetic signature-bank images per docs/nes-mapper-batch1-spec.md.',knownFailures:['hardwired-mirroring images mirror wrong']},
  {
    id: 'cartridge-format', label: 'self-reported',
    evidence: 'tests/gba-core.test.mjs checks header title, fixed-byte and complement refusals, truncated image refusal, backup detection-string scan, and unsupported backup override refused by name.',
    knownFailures: ['rom mirroring beyond rom size is power-of-two mirroring (declared simplification)', 'logo bytes are neither required nor embedded; complement check failure is refused by name'],
  },
  {
    id: 'snapshot-state', label: 'test-verified',
    evidence: 'tests/gba-runtime.test.mjs verifies snapshot/restore round-trip byte equality, restore-continue hash-equal against a never-stopped run, tampered and non-canonical snapshots rejected without mutation, wrong-rom snapshots refused, and no unlabeled private extension in the schema.',
    knownFailures: [],
  },
  {
    id: 'determinism-replay', label: 'test-verified',
    evidence: 'tests/gba-runtime.test.mjs verifies hash-identical state at every quantum across two runs of the fixture input script, 600-quanta determinism across snapshot/restore, and bit-exact replay from rom plus input log including mutator poke, persistent pickup, and reset events, with a wrong rom rejected.',
    knownFailures: [],
  },
  {
    id: 'known-absences', label: 'self-reported',
    evidence: 'declared absences, each named in the manifest: bios rom bytes, link/multiplayer serial peer, solar/gyro/tilt cartridge sensors, game pak prefetch buffer, bios sound driver, stop-mode clock gating (halt plus blank), fiq source, ds compatibility. unsupported backup types are refused by name at load.',
    knownFailures: ['bios bytes, serial peer, cartridge sensors, and prefetch are absent by declaration'],
  },
];

export const GBA_PLAYABILITY = {
  label: 'self-reported',
  evidence: 'the hand-authored fixture rom in fixtures/ runs arm and thumb code, draws a mode 0 scene with a sprite, plays psg and direct sound, writes sram backup, and responds to the joypad under the deterministic input script in tests, including in the offline bundle headless. rights-clean pack candidates from docs/pd-rom-scout.md are excluded by name in docs/gba.md (gba bench: 0 clean-with-evidence, candidate terms unverified). real-browser drag/play/save/reopen/resume eyeball is named residue, not yet claimed.',
};

export function gbaAccuracyDeclaration() {
  return accuracyDeclarationFromAreas(GBA_ACCURACY_AREAS, GBA_PLAYABILITY);
}
