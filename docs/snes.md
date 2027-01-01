# snes core (slice 7)

core `corebump.snes` v0.1.0, system snes (ntsc only), media
`.sfc` / `.smc` raw rom dumps. built by the implementer team from
the reader behavioral spec `docs/snes-behavioral-spec.md` v1
(commit `eb2d45d`) and the platform spec only, under the formal
two-team clean-room process. provenance, exclusions, model
disclosure, and similarity status live in `manifest.snes.json`
and `docs/provenance-similarity.md`. state schema:
`docs/snes-state-schema.md`. accuracy areas: `docs/accuracy.md`
and `src/accuracy.js`.

## declared shape

- quantum: one ntsc frame, 262 scanlines x 1364 master cycles =
  357,368 master cycles. the unit straddling the boundary
  completes whole; overshoot phase (`framePhase`) is machine
  state carried into the next quantum.
- video: rgb888. width 256, or 512 in bg modes 5/6 and
  pseudo-hires; height 224, or 239 with overscan. brightness
  scaling and forced blank applied in the core; the emitted
  pixels are the output, no palette presentation step.
- audio: 32 khz stereo int16, mapping
  `snes-dsp-declared-approx-stereo-int16-v1`, one stereo pair per
  672 master cycles (about 532 pairs per quantum). silence is
  exact zero.
- input: two ports (`controller-1`, `controller-2`), each exactly
  dpad + a/b/x/y + l/r bumpers + start + select. one runtime
  frame carries both ports: twenty-four declared fields, three
  packed bytes, sampled once per quantum and held. served from
  the universal eight-button pad by name (`face.1..4` -> a/b/x/y,
  `bumper.left/right` -> l/r); sticks, triggers, home, and
  face.5-8 are unserved. undeclared fields are refused. shell
  keyboard/touch drive port 1.
- persistent storage: battery sram through the standard
  handshake — bytes plus dirty signal, shell-owned, namespaced
  by rom hash (hash of the stripped image; a 512-byte copier
  header is stripped before hashing and loading). volatile sram
  is snapshot state only.
- reset is a recorded mutator event (`{type: 'reset'}`) applying
  at the quantum boundary: memory and audio state preserved,
  forced blank set, `$4200`/`$420c` cleared, 56 master cycles
  charged, frame phase not restarted. power is shell instance
  recreation, as with the prior cores.
- mappings as declared capabilities: lorom, hirom, exhirom by
  internal-header scoring. every enhancement chip is declared
  absent and refused by name at load: super fx, sa-1, dsp-1..4,
  cx4, s-dd1, spc7110, obc1, st010/st011/st018, s-rtc, and
  unknown coprocessors. pal-region, ambiguous-header,
  no-header, truncated/padded, and out-of-size images are
  refused by name. rejected loads do not mutate the machine.
- base machine real: 65816 (native + emulation), ppu bg modes
  0-7, sprites, windows, color math, dma/hdma, spc700 with ipl
  upload protocol (no boot rom bytes; a behavioral state
  machine), s-dsp voices/envelopes/echo/noise.

## timing model (declared)

unit-granular against the master counter. a unit's bus effects
land first, then master time advances applying scheduled events
(scanline transitions, hdma, nmi, auto-joy, multiply/divide
busy windows, h/v irq). rendering is scanline-granular: a line
renders whole at its end transition from current registers,
then that line's hdma transfers apply to the next line. spc700
interleaves at 21 master cycles per spc cycle with remainder
debt carried in state; dsp emits one stereo pair per 672
master cycles. general dma runs inside the writing unit and
charges `8 + 8*bytes` master cycles; hdma cost is charged at
the line boundary. access speeds: extra-slow `$4000-$41ff`,
fastrom banks when memsel enables them, slow otherwise.

## simplifications and known failures

these cap their accuracy areas at self-reported; the derived
tier is `self-reported` and playability is `self-reported`
separately. the list follows the reader spec's declared
simplifications and gaps, as implemented:

- scanline-granularity rendering: within-line register changes
  (mid-line scroll/palette/window effects) are unmodeled.
- vmain address remapping modes 1-3 are declared unimplemented
  (register stored, no rotation applied); the spec's rotations
  were not verifiable from the spec text.
- offset-per-tile (modes 2/4/6), direct color expansion, mosaic
  phase, sprite priority rotation, obsel size pairs 6/7, and
  tilemap arrangement for 64-wide/tall maps follow declared
  models where the spec is silent.
- mode 7 extbg: pixel high bit is bg1 priority, low 7 bits
  color (declared model, not a separate bg2 layer).
- interlace toggles field parity only; no doubled height.
- open-bus and write-only register reads return declared 0.
- decimal adc/sbc flag behavior follows the declared model.
- dsp envelope rates, echo layout in audio ram, pitch
  modulation, and mixing use the declared integer approximations;
  no analog filtering. floating point is confined to sample
  quantization and never feeds machine state.
- hdma initializes at frame wrap; mid-frame `$420c` writes apply
  next frame. general dma triggered through the mutator poke
  path charges no cost (declared).
- chip identification from the header alone cannot distinguish
  some families (dsp-1..4, cx4/spc7110/s-rtc, super-fx variant /
  st01x); refusals name the family and the type byte.
- multitap, mouse, super scope, justifier, bs-x, sufami turbo,
  super game boy, expansion port, and pal timing are declared
  absent.

## spec defects found (declared, not silently resolved)

- audio samples-per-frame: the spec's figure contradicts its own
  declared ratio. implemented the ratio (one pair per 672 master
  cycles, about 532 pairs/frame).
- hdma/render ordering: one sentence implies render after hdma,
  another says hdma at end of line n affects n+1, never n.
  implemented render line n first, then hdma.
- state enumeration omits fields the text requires; the schema
  declares the extensions (`cpu.nmiAsserted`, auto-joy pending
  split, multiply/divide pending state, `dma.hdmaenFrame`,
  per-channel hdma data, `inputMasks`, `resetPendingMaster`,
  `audio.timerPhase`, in-progress frame fields).
- vmain remapping rotations unverifiable from the spec;
  declared unimplemented above.

## fixture

`fixtures/fixture.sfc` is hand-authored and generated by
`tools/make-snes-fixture.mjs` (no copyrighted roms, no boot
bytes): lorom battery image, mode 1 scene with bg3 priority
band and a sprite, dma tile/palette uploads, spc700 upload of a
program plus sample data through the ipl protocol, dsp tone,
battery sram boot counter, joypad-driven sprite. the input
script is `fixtures/snes-input-script.js`. regenerate with
`npm run fixture:snes`; tests assert the generator matches the
committed bytes.

## owed

- real-browser eyeball of the snes fixture in the shell (render
  path is format-driven rgb888; headless bundle tests pass, a
  human has not looked at it yet).
- cycle-level evidence before any area claims above
  self-reported/test-verified as labeled.
