# accuracy declaration and derivation rule

## derivation rule, version 1

published here and implemented in `src/accuracy.js`
(`deriveAccuracyTier`, `effectiveAreaLabel`). the derivation version
is recorded in the core manifest.

- tier labels, weakest first: `untested`, `self-reported`,
  `test-verified`, `cycle-verified`.
- accuracy is declared per area, each area carrying a label, evidence,
  and a known-failures list.
- an area with a non-empty known-failures list is capped at
  `self-reported`, whatever label it claims. known failures cap their
  area; they cannot be averaged away.
- the derived global tier is the weakest effective area label.
  weakest-area, never an average.
- playability is a separate declared field with its own evidence and
  never feeds the tier.
- the tier is recomputable from the per-area declarations plus
  evidence alone, by anyone, without running the core.

## chip-8 core areas, slice zero

the machine-readable declaration is `CHIP8_ACCURACY_AREAS` in
`src/accuracy.js`; the shell and the manifest display it with
per-area labels next to the derived tier.

| area | label | why |
| --- | --- | --- |
| opcode-semantics | test-verified | spot tests against the behavioral spec; not an exhaustive conformance rom, and the evidence says so |
| timing | test-verified | the declared instruction-count model is tested as declared; it is not cycle-accurate and does not claim to be |
| display | test-verified | geometry, xor, collision, vip wrap tested |
| input | test-verified | quantum-sampled masks, press-and-release wait, declared-fields-only frames tested |
| sound | self-reported | tone-active logic is tested; waveform/frequency/rate/amplitude are declared choices, not hardware claims |
| random | self-reported | seeded determinism is tested; the generator is a declared substitute for hardware randomness |
| snapshot-state | test-verified | round-trip and restore-continue-by-hash tested |
| determinism-replay | test-verified | two-run hash equality and bit-exact replay tested |
| known-absences | self-reported | SUPER-CHIP/XO-CHIP, `0nnn` machine calls, ETI-660 load address, persistent storage: declared absences, partly tested, declaration as a whole self-reported |

derived tier for slice zero: `self-reported`, because sound, random,
and known-absences are self-reported and the weakest area wins. that
is the honest label for a first core whose substitutions are declared
rather than hardware-faithful. no area claims `cycle-verified`;
nothing in slice zero measures original-interpreter cycle counts.

playability, separately: `self-reported`. the hand-authored fixture
rom runs, draws, and responds to keys under the deterministic input
script in tests. real-browser drag/play/resume eyeball is named
residue.

## game boy (dmg) core areas, slice 1

the machine-readable declaration is `GAMEBOY_ACCURACY_AREAS` in
`src/accuracy.js`; the shell and `manifest.gameboy.json` display it
with per-area labels next to the derived tier. areas follow the
reader behavioral spec's accuracy table.

| area | label | why |
| --- | --- | --- |
| cpu-semantics | test-verified | flag corners, cb operations, halt bug, ei delay, invalid-opcode fault on hand-authored fixtures; spot coverage, not an exhaustive conformance rom |
| cpu-timing | self-reported | instruction m-cycle totals and the 70224 t-cycle quantum tested; sub-instruction access timing not modeled and boundary-straddling instructions defer whole with idle fill |
| interrupts | test-verified | priority, dispatch, ei/di/reti, halt and stop wake tested |
| timers | test-verified | rates, falling-edge increments, overflow window tested |
| serial | self-reported | unconnected completion/stall plus link-cable capability v1 (docs/link-cable.md): acceptance 1, 2, 3, 4, 6, 7, 8, 9, 13, 15 pass; 5, 12, 14 partial; 10, 11 not tested; both-internal and clock phase are declared models, split simulation absent |
| joypad | test-verified | group reads, interrupt edges, declared-fields-only frames tested; quantum-sampled by design |
| picture-rendering | self-reported | per-scanline background/window/sprites/priority/10-sprite limit tested; within-line raster effects not reproduced |
| picture-timing | self-reported | ly/mode/stat/vblank/access blocks tested; mode 3 sprite-fetch extension and sub-line stat timing approximate |
| dma | test-verified | contents, duration, contention, restart tested |
| audio-registers | test-verified | read masks, power/dac/nr52, length/envelope/sweep schedules tested |
| audio-output | self-reported | tone frequency, duty fraction, panning, volume, silence tested; behavioral point sampling, not sample-exact analog, no dc/high-pass |
| cartridge | test-verified | mbc1 modes, unreachable banks, masking, ram banks, persistent handshake, named rejections tested |
| boot-state | self-reported | declared post-boot values tested; boot residue and chime not reproduced, logo not verified |
| snapshot-state | test-verified | round-trip and restore-continue-by-hash tested |
| determinism-replay | test-verified | two-run hash equality and bit-exact replay tested |

the serial area dropped from test-verified to self-reported when
the link capability landed in slice 2: claiming the capability with
acceptance tests 10 and 11 untested and 5, 12, 14 partial is a
partial claim, declared in the area's known-failures list rather
than averaged away. the minimum bar (tests 2, 3, 6) passes.

derived tier for slice 1: `self-reported`, because cpu-timing,
picture-rendering, picture-timing, audio-output, and boot-state are
self-reported under the spec's own declared simplifications and the
weakest area wins. no area claims `cycle-verified`.

playability, separately: `self-reported`. the hand-authored fixture
rom runs, draws, sounds a tone, banks, writes cartridge ram, and
responds to joypad input under the deterministic input script in
tests, including in the offline bundle headless. real-browser
drag/play/save/reopen/resume eyeball is named residue.
