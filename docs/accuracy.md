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
