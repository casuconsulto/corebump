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
| cpu-timing | self-reported | instruction m-cycle totals and the 70224 t-cycle quantum tested; operands resolve at fetch and effects land in the final m-cycle (mooneye add_sp/call timing pass); exact bus-cycle placement not modeled and boundary-straddling instructions defer whole with idle fill |
| interrupts | test-verified | priority, dispatch, ei/di/reti, halt and stop wake tested |
| timers | test-verified | rates, falling-edge increments, overflow reload cycle a/b write behavior tested; mooneye div_write and tima_write_reloading pass |
| serial | self-reported | unconnected completion/stall plus link-cable capability v1 (docs/link-cable.md): acceptance 1, 2, 3, 4, 6, 7, 8, 9, 13, 15 pass; 5, 12, 14 partial; 10, 11 not tested; both-internal and clock phase are declared models, split simulation absent |
| joypad | test-verified | group reads, interrupt edges, declared-fields-only frames tested; quantum-sampled by design |
| picture-rendering | self-reported | per-scanline background/window/sprites/priority/10-sprite limit tested; mode-3 register writes re-render the line tail (palette/window splits), fetcher-exact within-line behavior not modeled, mealybug references still differ |
| picture-timing | self-reported | ly/mode/stat/vblank/access blocks tested; mode 3 sprite-fetch extension and sub-line stat timing approximate |
| dma | test-verified | contents, duration, two-cycle startup, source-bus conflict reads, oam ff reads, restart tested; mooneye oam_dma_timing passes |
| audio-registers | test-verified | read masks, power/dac/nr52, length/envelope/sweep schedules tested |
| audio-output | self-reported | tone frequency, duty fraction, panning, volume, silence tested; behavioral point sampling, not sample-exact analog, no dc/high-pass |
| cartridge | test-verified | mbc1 modes, mbc2 bit-8 decode/nibbles/mirroring, mbc3+rtc, mbc5 9-bit/128kb/rumble, masking, ram banks, persistent handshake, named rejections tested (mbc2/mbc3 declared choices cap those claims) |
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

## game boy color core areas, slice 8

the machine-readable declaration is `GAMEBOY_COLOR_ACCURACY_AREAS`
in `src/accuracy.js` (18 areas, the color spec's table); the shell
and `manifest.gameboy-color.json` display it with the derived
tier. details and declared simplifications: `docs/gameboy-color.md`.

| area | label | why |
| --- | --- | --- |
| cpu-semantics | test-verified | shared family cpu; flag matrix both modes, dmg fixture in compat |
| cpu-timing | self-reported | loop/divider doubling measured; sub-instruction timing not modeled, 8192-dot stall declared |
| interrupts | test-verified | timer counts double; pending dispatch after stall/gdma |
| timers | test-verified | divider/tima doubling, switch reset |
| serial | self-reported | normal/fast periods both speeds, coupled fast link mismatched speeds; declared phase/contention models |
| joypad | test-verified | eight-field subset, undeclared refused |
| picture-rendering | self-reported | exact bgr555 attribute/priority/flips; within-line effects absent, compat grayscale by declaration |
| picture-timing | self-reported | ly/mode identical both speeds, palette mode 3 block; mode 3 extension absent |
| oam-dma | test-verified | family dma; duration halves in dots in double speed |
| vram-dma | self-reported | gdma/hdma contents, pacing, cancel, vbk redirect tested; placement/lcd-off declared |
| double-speed | self-reported | key1 surface, clock table, audio invariance; stall duration declared |
| audio-registers | test-verified | family registers plus pcm12/pcm34, sequencer invariance |
| audio-output | self-reported | sample-block hash invariance across speeds; behavioral point sampling |
| cartridge | test-verified | mbc5 ninth bit, 128kb ram persistence, rumble, mbc2 both modes + gdma window, mbc1/mbc3 carried, absent controllers named |
| boot-state | self-reported | per-mode boot table exact; residue/chime/checksum palettes absent |
| compat-mode | test-verified | lockout, dmg priority/blanking, 0xc0 refused on dmg, 0x80 runs both |
| snapshot-state | test-verified | v3 round-trip, restore-continue both modes/straddles, tamper and v2 refusal, determinism/replay |
| infrared | self-reported | rp surface exact uncoupled; peer absent, dark sensor |

derived tier for slice 8: `self-reported`, weakest area wins. no
area claims `cycle-verified`. sqrxz and mooneye cgb roms are
excluded by name (terms/roms unverified in-repo); evidence is the
hand-authored fixture plus program/header tests. real-browser
eyeball and the coordinator similarity check are named residue.

## nes (ntsc) core areas, slice 6

the machine-readable declaration is `NES_ACCURACY_AREAS` in
`src/accuracy.js`; the shell and `manifest.nes.json` display it
with per-area labels next to the derived tier. areas follow the
reader behavioral spec's accuracy table, which lists 21 areas
(the slice brief said 20; the spec table wins, declared in
`docs/nes.md`). any area with a non-empty known-failures list is
capped at `self-reported` by derivation rule v1.

| area | label | why |
| --- | --- | --- |
| cpu-semantics | self-reported | every official opcode executed once, flag corners, wraps, jmp page bug tested; unofficial opcodes fault by declaration, open-bus reads 0, no dummy write |
| cpu-timing | self-reported | page-cross/branch counts and dma 513/514 parity tested; bus effects land at instruction boundaries |
| interrupts | self-reported | nmi/frame/mmc3/dmc irq, priority, i masking tested; boundary polling only, no delay/hijack/race windows |
| ppu-rendering | self-reported | pixel-exact background/scroll/clipping/greyscale tested; scanline-granular, emphasis stored not applied |
| ppu-timing | self-reported | vblank, odd-frame skip, carried phase tested; events at boundaries, sprite flags per scanline |
| sprites | self-reported | 8x8/8x16, flips, priority, overflow, sprite-0 set/non-set tested; no diagonal overflow bug |
| apu-channels | test-verified | duty, envelope, length, sweep incl. negate difference and muting, triangle linear/held, noise lfsr both modes, dmc playback/loop/irq/direct load, $4015 rules tested |
| apu-timing | self-reported | quarter/half effects and 5-step behavior tested; sequence offsets are declared model values, $4017 reset immediate |
| apu-output | self-reported | deterministic 48 khz blocks and silence dc tested; declared nonlinear approximation, point sampling, no filtering |
| mapper-0-nrom | test-verified | 16 kb mirror, 32 kb straight, size refusals tested |
| mapper-1-mmc1 | self-reported | serial incl. bit-7 reset, prg/chr modes, mirroring, prg ram disable tested; consecutive-write suppression and large-prg variants unmodeled |
| mapper-2-uxrom | self-reported | bank switch, fixed last, masking tested; bus conflicts unmodeled |
| mapper-3-cnrom | self-reported | chr bank switch, masking tested; bus conflicts unmodeled |
| mapper-4-mmc3 | self-reported | prg modes, chr inversion, mirroring, prg ram protect, irq latch counts tested; irq clocked per scanline, not a12 |
| mapper-7-aorom | self-reported | 32 kb bank switch and page select tested; bus conflicts unmodeled |
| cartridge-format | test-verified | every named refusal, archaic cleanup, trainer, battery round-trip, volatile ram tested |
| input | test-verified | both ports' shift sequences, strobe behavior, declared-fields-only frames, unserved extra buttons tested |
| boot-state | self-reported | declared power-on/reset values tested; zeroed ram is a declared choice, write suppression unmodeled |
| snapshot-state | test-verified | round-trip byte equality, restore-continue hash equality, tamper rejection without mutation tested |
| determinism-replay | test-verified | two-run hash equality every quantum, replay with mutator and reset events, wrong rom rejected |
| known-absences | self-reported | absences declared and refusal/fault tested; the list itself is a declaration |

derived tier for slice 6: `self-reported`, because most areas are
capped by the spec's own declared simplifications and the weakest
area wins. six areas are `test-verified` (apu-channels,
mapper-0-nrom, cartridge-format, input, snapshot-state,
determinism-replay). no area claims `cycle-verified`.

playability, separately: `self-reported`. the hand-authored
fixture roms (one per mapper) run, draw, sound, bank, write
battery ram, and respond to both controllers under the
deterministic input script in tests, including in the offline
bundle headless. real-browser drag/play/save/reopen/resume
eyeball is named residue.

## snes (ntsc) core areas, slice 7

the machine-readable declaration is the snes areas in
`src/accuracy.js`; the shell and `manifest.snes.json` display it
with per-area labels next to the derived tier. areas follow the
reader behavioral spec's accuracy table (27 areas). any area
with a non-empty known-failures list is capped at
`self-reported` by derivation rule v1. declared simplifications
and spec defects are in `docs/snes.md`.

| area | label | why |
| --- | --- | --- |
| cpu-semantics | self-reported | all 256 opcodes executed, modes/widths/wraps/block move/decimal tested; declared flag models in corners |
| cpu-timing | self-reported | access speeds and busy windows tested; unit-granular bus effects |
| interrupts | self-reported | nmi, h/v irq, wai/stp, reset tested; boundary polling only |
| memory-map | test-verified | mirrors, wram port, rom-write ignore, unmapped zero tested |
| dma | self-reported | modes/direction/step/multi-channel tested; poke-path cost declared uncharged |
| hdma | self-reported | direct/indirect/repeat/non-repeat/mid-frame enable tested; frame-wrap init declared |
| ppu-registers | self-reported | oam/cgram latches, vram prefetch, counters, stat tested; vmain remap declared unimplemented |
| bg-modes-0-1 | self-reported | palettes, scroll wrap, 16x16, flips, mosaic tested; scanline-granular |
| bg-modes-2-4 | self-reported | offset-per-tile declared model, 8bpp tested |
| bg-modes-5-6 | self-reported | hires width and rendering tested; declared models |
| bg-mode-7 | self-reported | identity affine and extbg priority model tested |
| sprites | self-reported | sizes/flips/priority/left-edge/limits/stat77 tested; rotation declared model |
| windows-color-math | self-reported | mask logic, invert, add/sub/half, fixed, prevent tested |
| ppu-timing | self-reported | vblank/nmi/auto-joy/overscan/interlace parity tested; scanline events |
| spc-cpu-semantics | test-verified | opcode table complete, uploaded program arithmetic/timers/ports tested |
| spc-cpu-timing | self-reported | 21-cycle interleave with remainder debt; instruction-granular |
| audio-boot | self-reported | ipl two-block upload and jump tested; protocol state machine, no boot bytes |
| dsp-voices | self-reported | tone/adsr/loop/endx/mute tested; declared envelope rates |
| dsp-echo-noise | self-reported | echo/noise bounded nonzero tested; declared layout/approximations |
| audio-output | self-reported | 32 khz stereo blocks, exact silence tested; declared mapping |
| cartridge-format | self-reported | lorom/hirom/exhirom, copier header, named refusals incl. chip families tested |
| sram-persistence | test-verified | battery handshake, aliases, volatile, dirty pickup tested |
| input | self-reported | auto/manual serial, strobe, tail, undeclared refused tested |
| boot-state | self-reported | declared power-on values tested |
| snapshot-state | test-verified | round-trip, restore-continue hash equality, tamper rejection without mutation tested |
| determinism-replay | test-verified | two-run hash equality every quantum, replay with mutator/reset/pickup, copier-header replay, wrong rom rejected |
| known-absences | self-reported | chips/pal/peripherals declared absent and refusal tested; the list itself is a declaration |

derived tier for slice 7: `self-reported`, because most areas
are capped by declared simplifications and the weakest area
wins. five areas are `test-verified` (memory-map,
spc-cpu-semantics, sram-persistence, snapshot-state,
determinism-replay). no area claims `cycle-verified`.

playability, separately: `self-reported`. the hand-authored
fixture rom runs, draws, sounds, writes battery sram, and
responds to both controllers under the deterministic input
script in tests, including in the offline bundle headless.
real-browser eyeball is named residue.
