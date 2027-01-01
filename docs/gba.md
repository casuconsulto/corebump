# gba core (slice 9)

status: landed 2027-01-01. reader spec `docs/gba-behavioral-spec.md`
(commit `bb7b9ce`), implementer core built from that spec, the
roadmap slice 9 blockers, and existing platform patterns in `src/`
only (descriptors, runtime, shell, manifest/bundle tools, prior core
structure as platform shape). no other core's hardware logic was
copied; gba logic comes from the reader spec. javascript only.

## what is real

- arm7tdmi: arm and thumb instruction sets, banked registers and
  spsrs, condition codes, data processing with all shift edge cases,
  multiply and long multiply, load/store with unaligned rotation,
  block transfer including the empty-list quirk, bx interworking,
  mrs/msr, swap, exceptions through the hle dispatcher.
- ppu modes 0-5 all real: text backgrounds (4bpp/8bpp, all sizes,
  screenblock composition), affine backgrounds with reference-point
  latching, bitmap modes 3/4/5 with frame select, 128 objs
  (sizes, flips, 1d/2d mapping, affine and double-size,
  semi-transparent, obj window), windows win0/win1/obj/outside,
  alpha/brighten/darken blending with coefficient clamp, mosaic,
  forced blank. scanline-granular rendering.
- dma: four channels, immediate/vblank/hblank/special timing,
  repeat with destination reload, count 0 as maximum, fifo refill,
  video capture, irq on completion, priority order, cpu stall as
  cycle debt.
- timers: four, prescalers, cascade, reload, irq, direct-sound
  sample ticks.
- sound: psg channels 1-4 (sweep, envelope, length, wave both
  banks, noise lfsr 15/7-bit, dac-off rules, master power-off)
  plus direct sound a/b fifos with dma refill, routing and volume.
- backup as declared capabilities: sram (32 kib, 64 kib by
  override), flash 64 kib, flash 128 kib (id mode, sector/chip
  erase, byte program, bank switch), eeprom (512 byte and 8 kib
  bitstream protocol, size inferred from first transfer length,
  override available). detection-string scan; unsupported backup
  named in an override is refused by name at load. persistent
  storage is shell-owned through the handshake.
- input: ten declared fields (dpad, a/b, l/r, start/select) in two
  packed bytes; the eight-button base pad subset serves exactly
  those, face.3-face.8/sticks/triggers/home unserved.
- bios: no bios bytes, no logo bytes. skip-boot state documented
  in the declaration; swi services hle (soft reset, register ram
  reset, halt/stop, intrwait, div, sqrt, arctan, cpuset,
  cpufastset, bg/obj affine set, bitunpack, lz77, huffman, rl,
  diff), irq dispatcher contract (sys-mode handler on the irq
  stack, bx lr return).
- state schema v1 complete (`docs/gba-state-schema.md`), quantum =
  one frame (280896 cycles), determinism and bit-exact replay
  through the generic runtime, zero per-system shell paths
  (descriptor data only), generated manifest with drift check,
  offline bundle carries all six cores.

## declared simplifications (spec section 15, all recorded)

scanline-granular ppu (mid-scanline writes land next line); no game
pak prefetch buffer (waitstate timing only); multiply fixed
worst-case timing; sprite per-line budget ignored; open bus is the
last fetched opcode; stop is halt plus blank; serial peer absent
(register surface, unconnected transfers complete all-ones);
green-swap stored and ignored; float mixing with clamp; rom
power-of-two mirroring; instant flash program/erase and eeprom
write-ready; bios sound driver no-op stubs; division by zero
returns zeros; undefined instructions latch a fatal fault instead
of entering a bios handler.

## spec section 17 uncertainties: pinned or declared

- multiply c flag pinned 0; base-in-list stm follows the spec
  baseline (original base when lowest, else final base); spsr read
  in usr/sys returns cpsr; invalid mode writes masked to sys; msr
  t-bit masked.
- rom mirroring power-of-two; unmapped i/o reads 0; backup window
  word accesses assemble consecutive bytes.
- dma address masks per the spec table; no mid-burst preemption
  (priority order at shared triggers); immediate dma delay 2
  cycles; video capture lines 2-161.
- hblank at cycle 960 of the line; inverted windows empty; obj 2d
  8bpp stride by tile-number rule; mode 5 remainder is backdrop.
- flash ids: sanyo 0x62/0x13 (64 kib), macronix 0xc2/0x09
  (128 kib), flagged for test-rom verification. fresh fill: sram
  0x00, flash/eeprom 0xff. eeprom window always at 0x0d000000;
  size inferred from exact first transfer length (9/73 halfwords
  = 512 byte, else 8 kib) unless overridden. wave ram cpu bank is
  the non-playing bank. empty fifo holds the last sample.
- skip-boot cpsr 0x1f, r0-r12/lr zero, affine reset identity.
  register-ram-reset bits per spec order. intrwait mirror at
  0x03007ff8 acked on wake when the irq is not taken; when taken,
  the handler runs first. arctan input signed 1.14, result
  0x4000 per pi/2; arctan2 r0=x r1=y, result 0..0xffff per turn.
  decompression layouts test-pinned on crafted streams.
- sound length-reload and sweep-negate edge cases follow the
  declared mainstream model; mixing levels are the declared scale.

## accuracy

derived tier self-reported (weakest area), 23 areas, four
test-verified (memory-map, input, snapshot-state,
determinism-replay). per-area evidence and known failures live in
`src/accuracy.js` and the generated `manifest.gba.json`, and are
shown in the shell from declaration data.

## rights-clean pack

excluded by name this slice: `docs/pd-rom-scout.md` lists the gba
bench at 74 listings with 0 clean-with-evidence and ~35 candidates
whose redistribution terms are unverified (source-included demos,
uranus series, and others). the bar is author plus redistribution
terms in hand; none meet it yet, so no pack rom ships. the bundled
fixture is hand-authored (`tools/make-gba-fixture.mjs`): arm +
thumb code, mode 0 scene, sprite, dma tile copy, psg + direct
sound, sram counter, vblank irq handler, d-pad sprite movement.

## owed residue

- real-browser eyeball: drag a `.gba` in, play, save, reopen,
  resume (headless bundle save/reopen/resume is tested).
- coordinator similarity check before any release claim.
- performance measured headless in the build vm (shared cpu):
  about 9-13 ms per quantum on the fixture (halt-paced); busy
  code costs more. recorded, not a full-speed claim on named
  hardware.
