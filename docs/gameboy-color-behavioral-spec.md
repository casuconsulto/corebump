# game boy color (cgb) behavioral spec

spec version: 1
status: reader-side behavioral spec for corebump slice 8
system: Nintendo Game Boy Color (CGB), as an extension of the
DMG Game Boy family in `docs/gameboy-behavioral-spec.md`
eventual implementation language: javascript (this document is not code)

## purpose, scope, and relationship to the dmg spec

this document describes the observable behavior a Game Boy Color
core must add to, or change from, the DMG core specified in
`docs/gameboy-behavioral-spec.md` (spec version 1) and the state
schema in `docs/gameboy-state-schema.md` (schema version 2). it is
a delta spec with the changed behavior stated in full: where this
document is silent, the DMG spec governs unchanged (cpu instruction
set and flag semantics, interrupts, joypad, audio channel behavior,
oam dma contents, fault model, quantum-boundary snapshots, and the
declared choices recorded in `docs/gameboy.md`). where this
document speaks, it overrides the DMG text for the CGB core. the
roadmap goal governs the shape: one family, declared capability
differences, not a fork with silently divergent DMG behavior.

in scope, as blockers for slice 8:

- the CGB cartridge flag and the two machine modes it selects:
  CGB mode and DMG compatibility mode (below, "compat mode").
- color palettes: background and object palette ram, its index
  registers with auto-increment, and 15-bit color values.
- tile attributes from video ram bank 1, sprite attributes in CGB
  form, and the CGB priority rules.
- video ram bank register, work ram banks.
- double-speed mode: the speed register, the `STOP` switch, and
  exactly which subsystem clocks double and which do not.
- vram dma: general-purpose (gdma) and hblank (hdma) transfers.
- MBC5 in full, including 128-kilobyte cartridge ram and the
  rumble bit as a declared output.
- MBC1 and rom-only cartridges carried over from the DMG core,
  running in either machine mode as the header flag dictates.
- dmg roms running on the CGB core in compat mode, tested; and
  CGB-only roms refused by name on the DMG core (already DMG-spec
  behavior, restated here as the family contract).
- the link cable capability carried over, with the CGB serial
  clock options stated.
- a versioned state-schema extension enumerating every new field.
- honest per-area accuracy declaration, capped by the
  simplifications declared in this document.

declared real-or-absent, never silently half-run: MBC2, MBC3
(including its real-time clock), MBC6, MBC7, HuC1, HuC3, MMM01,
the Pocket Camera, and the infrared port. this spec gives a
behavior summary for each controller sufficient to declare it
absent by name at load (the default for slice 8) or to scope a
later real implementation; where a summary is not sufficient to
implement from, it says so, and implementing that controller then
requires a logged reader revision first. the implementer declares
each one real or absent in the manifest; absent means load
rejection naming the controller, exactly as the DMG spec requires
for unsupported types. a controller declared real must pass the
acceptance tests named for it in this document.

out of scope, declared absent rather than approximated:

- Game Boy Advance behavior of any kind, including the AGB boot
  register variant (a CGB-mode program must not be able to detect
  an AGB from this core; see boot state).
- Super Game Boy behavior: no SGB commands, borders, palettes, or
  multiplayer. the SGB header flag is not interpreted; an
  SGB-enhanced cartridge runs as its CGB flag dictates and SGB
  command packets written to the joypad register have only their
  ordinary joypad effect.
- the boot rom: no boot rom bytes, no logo verification, no
  boot-time palette-selection button combinations, and no
  title-checksum palette table for compat mode. execution starts
  at the declared post-boot state per mode (see boot state), with
  the deviations declared there.
- sub-instruction bus timing, open-bus values beyond the declared
  fill values, and analog lcd behavior (color correction,
  persistence, viewing-angle effects). the core emits raw 15-bit
  color values; any correction toward the physical panel is a
  shell rendering choice, declared there, and must not feed back
  into execution or state hashing.
- printer and other link-port peripherals beyond the link cable
  capability; tilt/gyro/camera sensors except as the absent
  declarations above.

## notation and timing units

the DMG spec's notation carries over, with one unit made explicit
because double-speed mode splits two clocks the DMG spec could
treat as one:

- a **dot** is one cycle of the 4,194,304-hertz picture clock.
  the picture processor always runs at this rate, in both speed
  modes: 456 dots per scanline, 154 scanlines, 70,224 dots per
  frame, about 59.7275 frames per nominal second. one quantum is
  one frame: 70,224 dots, beginning at scanline 0 dot 0, in both
  modes and both speeds. quantum alignment never changes.
- a **cpu t-cycle** is one cycle of the cpu clock: 4,194,304
  hertz in normal speed (one t-cycle per dot) and 8,388,608 hertz
  in double speed (two t-cycles per dot). one cpu m-cycle is four
  cpu t-cycles: four dots in normal speed, two dots in double
  speed. instruction durations from the DMG spec are in m-cycles
  and do not change; what changes is how many dots an m-cycle
  spans. a double-speed frame therefore contains twice as many
  cpu m-cycles (35,112) as a normal-speed frame (17,556), and the
  same number of dots.
- where the DMG spec says "t-cycle" for a subsystem, this document
  states per subsystem whether that subsystem follows the cpu
  clock (doubling in double speed) or the dot clock (unchanged).
  the summary table is under double-speed mode; the subsystem
  sections are normative.
- color values are 15-bit: bits 4–0 red, bits 9–5 green, bits
  14–10 blue (bgr555 packing in a 16-bit word, bit 15 unused).
  each channel is 0 (darkest) to 31 (brightest). the emitted
  frame is 160 by 144 such values, row-major from the top-left.
  in compat mode the emitted values are still 15-bit colors,
  produced through the compat palettes; there is no separate
  shade-index output on the CGB core.
- addresses, register names, and flag names follow the DMG spec.
  new registers: `KEY0` (`0xff4c`), `KEY1` (`0xff4d`), `VBK`
  (`0xff4f`), `HDMA1`–`HDMA5` (`0xff51`–`0xff55`), `RP`
  (`0xff56`), `BCPS`/`BCPD` (`0xff68`/`0xff69`),
  `OCPS`/`OCPD` (`0xff6a`/`0xff6b`), `OPRI` (`0xff6c`), `SVBK`
  (`0xff70`), and the undocumented registers `0xff72`–`0xff77`.

## machine modes and the cgb flag

the header byte at `0x0143` is the CGB flag. on CGB-era
cartridges the title field shrinks to `0x0134`–`0x0142` (with
`0x013f`–`0x0142` conventionally a manufacturer code) and `0x0143`
is the flag; on older cartridges `0x0143` is the last title byte.
the core reads it as the flag in all cases, with exactly these
semantics:

| `0x0143` value | meaning | on CGB core | on DMG core |
| --- | --- | --- | --- |
| `0x80` | CGB-enhanced: runs on DMG and CGB | CGB mode | DMG mode (DMG spec) |
| `0xc0` | CGB-only | CGB mode | load rejection naming color-only |
| any other value | DMG cartridge (including a title byte that happens to sit there) | compat mode | DMG mode |

rules:

- the mode is decided once, at load, from the flag, before any
  execution. it is fixed for the life of the loaded cartridge:
  no register write changes it (`KEY0` below is read-only after
  boot), and it is part of the snapshot configuration, validated
  on restore. a snapshot taken in one mode never restores into
  the other.
- only the exact values `0x80` and `0xc0` select CGB mode. values
  with bit 7 set other than those two (for example `0x81` or
  `0xff` as a title byte) are DMG cartridges and run in compat
  mode. this matches the DMG spec's rule that only exact `0xc0`
  is rejected there, so the same image loads on both cores
  whenever the flag is not `0xc0`, in the mode each core declares.
- a program detects CGB mode the documented way: register `A`
  holds `0x11` at entry in CGB mode and `0x01` in compat mode
  (see boot state). there is no other sanctioned detection, and
  the core must not leak mode through any other boot difference
  than the ones enumerated in the boot section.
- `KEY0` (`0xff4c`) is the mode register the boot rom uses to
  lock the mode. after boot it is read-only in this core: bit 2
  reads 1 in compat mode and 0 in CGB mode, all other bits read
  0, and writes are ignored in both modes. declared
  simplification: the exact read-back of the unused bits is a
  boot-rom-locked undocumented behavior; bit 2 is the documented
  observable and the rest is declared here so tests can check it.

### compat mode behavior

compat mode is a DMG machine wearing CGB color hardware it cannot
reach. a DMG program running in compat mode must observe DMG
behavior in every register it can touch, with color appearing
only through the boot-assigned palettes:

- the cpu runs at normal speed always. `KEY1` reads `0xff` and
  writes are ignored; `STOP` never switches speed and keeps the
  DMG spec's declared stop model.
- video ram is one 8-kilobyte bank (bank 0). `VBK` reads `0xff`,
  writes are ignored, and bank 1 is unreachable by cpu, picture
  processor attribute fetch, and dma alike: tile attributes do
  not exist in compat mode and rendering follows the DMG rules,
  including DMG sprite priority (smallest x wins, oam order
  breaks ties) and `LCDC` bit 0 disabling background and window.
- work ram is the DMG 8 kilobytes: `0xc000`–`0xcfff` is bank 0,
  `0xd000`–`0xdfff` is bank 1, fixed. `SVBK` reads `0xff`,
  writes are ignored, and banks 2–7 are unreachable.
- palette ram is locked. `BCPS`, `BCPD`, `OCPS`, `OCPD` read
  `0xff` and writes are ignored. color comes from the
  boot-assigned compat palettes (boot state) combined with the
  DMG palette registers `BGP`, `OBP0`, `OBP1`, which work exactly
  as the DMG spec states: a pixel's 2-bit color index maps
  through `BGP`/`OBP0`/`OBP1` to a shade 0–3, and the shade maps
  through the assigned palette to a 15-bit color. background and
  window use the assigned background palette; sprites use
  assigned object palette 0 or 1 by oam attribute bit 4, with
  sprite color 0 transparent as always. the forced-white rule
  for `LCDC` bit 0 clear emits white (`0x7fff`) directly,
  bypassing both `BGP` and the assigned palette, matching the
  DMG spec's declared shade-0-direct rule carried into color.
  declared here so the test can check it.
- vram dma does not exist: `HDMA1`–`HDMA5` read `0xff`, writes
  are ignored, no transfer ever runs.
- the infrared register `RP` reads `0xff`, writes are ignored.
- `OPRI` reads `0xff` (bit 0 set: DMG object priority, other bits
  read 1) and writes are ignored.
- the undocumented registers behave as their section states for
  compat mode (`0xff74` in particular is unreachable).
- serial clock-speed bit (`SC` bit 1) does not exist: it reads 1
  and writes to it are ignored, so `SC` reads exactly as the DMG
  spec states (`0x7e` or-ed with bits 7 and 0).
- everything else — timers, audio, joypad, oam dma, interrupts,
  MBC1/rom-only/MBC5 banking, echo ram, access blocks — is the
  DMG behavior, at normal speed, with the boot-state differences
  enumerated later. MBC5 cartridges with a DMG flag run in compat
  mode with full MBC5 banking; controller and mode are
  independent axes.

### cgb mode behavior, in one paragraph

in CGB mode the color hardware is reachable: palette ram and
index registers work, tile attributes come from vram bank 1,
`VBK` and `SVBK` bank their memories, `KEY1` plus `STOP` switch
cpu speed, vram dma runs, sprite priority is oam-order with
attribute priority, `LCDC` bit 0 becomes a priority control
instead of a background disable, and the DMG palette registers
`BGP`/`OBP0`/`OBP1` (`0xff47`–`0xff49`) are unreachable: they
read `0xff`, writes are ignored, and their stored DMG-spec fields
are canonically held at boot values in snapshots. each of these
is specified in its own section below.

## color palettes

palette ram is two separate 64-byte stores, reachable only in CGB
mode, only through the index/data register pairs:

- background palettes: 8 palettes of 4 colors, 2 bytes per color,
  64 bytes total. object palettes: the same shape, separate
  store. a color is a 15-bit bgr555 value stored low byte first:
  the low byte holds red in bits 4–0 and the low three bits of
  green in bits 7–5; the high byte holds the high two bits of
  green in bits 1–0 and blue in bits 6–2. bit 7 of the high byte
  is unused: writes to it are ignored and it reads back 0.
  declared canonicalization: palette ram therefore holds exactly
  the 15-bit values, and snapshots carry the 64 bytes with every
  odd byte's bit 7 zero.
- `BCPS` (`0xff68`, background palette index): bits 5–0 are the
  byte index into background palette ram (0–63), bit 7 is the
  auto-increment flag, bit 6 reads 1 and writes to it are
  ignored. `OCPS` (`0xff6a`) is the identical register for object
  palette ram. both are readable and writable at any time,
  including during mode 3.
- `BCPD` (`0xff69`, background palette data): a read returns the
  palette-ram byte at the `BCPS` index; a write stores to that
  byte (with the bit-7-of-odd-byte rule above). after either a
  read or a write, if the auto-increment flag is set, the index
  increments by one, wrapping from 63 to 0; the flag itself is
  unchanged. with the flag clear, the index does not move, so
  repeated accesses hit the same byte. `OCPD` (`0xff6b`) is the
  identical register for object palette ram through `OCPS`.
- access block: while the picture processor is drawing (mode 3,
  lcd on), `BCPD` and `OCPD` reads return `0xff` and writes are
  ignored, and a blocked access does not auto-increment the
  index. the index registers themselves are never blocked. at
  all other times, including lcd off, access is normal. this is
  the palette-ram analogue of the vram mode-3 block and exists
  for the same reason: the picture processor is reading palette
  ram while drawing.
- palette selection at render time: a background or window pixel
  with color index 0–3 takes its color from the background
  palette named by its tile attribute (bits 2–0), entry equal to
  the color index. a sprite pixel takes its color from the
  object palette named by its oam attribute (bits 2–0), entry
  equal to the color index, except sprite color index 0, which
  is transparent regardless of the stored color. background
  color index 0 is a real color and is drawn; it is also the
  value sprite-priority comparison treats as "no background"
  (see priority).
- palette writes take effect for scanlines rendered after the
  write, under the same per-scanline rendering rule the DMG spec
  declares (pixels fixed when mode 3 for the line begins).
  within-line palette effects are not reproduced, same declared
  simplification as DMG, same accuracy cap.
- in compat mode all four registers read `0xff` and ignore
  writes, and palette ram holds the boot-assigned compat
  palettes (boot state). the stores still exist as machine state
  (see state enumeration) because rendering reads them; they are
  simply unreachable by the program.

## tile attributes and rendering in cgb mode

video ram is 16 kilobytes in two 8-kilobyte banks. bank 0 is the
DMG vram. bank 1 has the same layout: tile data at the
`0x8000`/`0x8800` areas and tile maps at `0x9800` and `0x9c00`.
in CGB mode the bank-1 tile maps are not tile indices: each byte
is the attribute for the tile-map cell at the same address in
bank 0. the picture processor fetches the index from bank 0 and
the attribute from bank 1 for every background and window cell,
regardless of the cpu's `VBK` selection. attribute bits:

| bits | meaning |
| --- | --- |
| 2–0 | background palette number, 0–7 |
| 3 | tile data bank: 0 = vram bank 0, 1 = vram bank 1 |
| 4 | unused; stored as written, no effect |
| 5 | horizontal flip of the tile |
| 6 | vertical flip of the tile |
| 7 | background priority: 1 = background colors 1–3 draw over sprites (subject to `LCDC` bit 0, see priority) |

rendering rules that change from the DMG spec in CGB mode:

- background and window tile data comes from the bank named by
  the cell's attribute bit 3, at the address the DMG addressing
  rules give (`LCDC` bit 4 unsigned `0x8000` mode or signed
  `0x8800` mode, same index arithmetic in either bank).
- flips apply per cell: horizontal flip mirrors the tile's pixel
  columns, vertical flip mirrors its rows, both before palette
  mapping. scroll, window position, window line counter, and
  tile-map selection are unchanged from the DMG spec.
- window cells take attributes from the window tile map's bank-1
  twin, exactly as background cells do from the background map.
- the window is drawn when `LCDC` bit 5 is set and the DMG
  position conditions hold (`WY` at most the current line, `WX`
  at most 166). in CGB mode window display does not additionally
  require `LCDC` bit 0; bit 0 is priority-only (below).
- `LCDC` bit 0 in CGB mode is the background/window master
  priority control. it never blanks the background: background
  and window pixels are always drawn. bit 0 clear means sprites
  always draw over background and window, ignoring both priority
  bits. bit 0 set means the priority bits decide, per the table
  under priority.
- sprites: oam entries are the DMG 4 bytes, with CGB attribute
  bits: bits 2–0 object palette number 0–7, bit 3 tile data bank
  (sprite tile data always uses unsigned `0x8000` addressing, in
  the named bank), bit 4 unused in CGB mode (stored as written;
  it is the DMG palette select in compat mode), bit 5 horizontal
  flip, bit 6 vertical flip, bit 7 sprite priority (1 = sprite
  behind background colors 1–3). 8-by-16 mode, the 10-sprites-
  per-line limit in oam order, clipping, and transparency are
  unchanged.
- sprite-versus-sprite priority in CGB mode is oam order only:
  among drawn sprites covering a pixel with a non-transparent
  pixel, the earliest oam entry wins, regardless of x position.
  this is the documented CGB difference from DMG x-priority, and
  `OPRI` exists because compat mode needs the DMG rule: `OPRI`
  (`0xff6c`) bit 0 reads 0 in CGB mode (oam-order priority) and
  the register reads `0xff` in compat mode (DMG priority). writes
  are ignored in both modes in this core; the priority rule is a
  function of machine mode, fixed at load. declared
  simplification: on hardware the boot rom sets `OPRI` and the
  register is writable in at least some mode; no program can
  portably rely on changing it after boot, and the accuracy
  declaration names this.
- background-versus-sprite priority, per pixel, in CGB mode.
  let the background/window pixel have color index `bg` (before
  palette) and attribute priority bit `bgprio`, and the winning
  sprite pixel have priority bit `objprio`:

  | `LCDC` bit 0 | `bg` | `bgprio` | `objprio` | drawn |
  | --- | --- | --- | --- | --- |
  | 0 | any | any | any | sprite |
  | 1 | 0 | any | any | sprite |
  | 1 | 1–3 | 1 | any | background |
  | 1 | 1–3 | 0 | 1 | background |
  | 1 | 1–3 | 0 | 0 | sprite |

  in compat mode the DMG rule applies unchanged (`LCDC` bit 0
  clear blanks background and window to white and sprites draw
  over it; otherwise sprite priority bit 7 against background
  colors 1–3).
- lcd off: the emitted frame is uniformly white (`0x7fff`) in
  both modes. mode timing, `LY` behavior, access unblocking, and
  the quantum-alignment rules are the DMG spec's, with dots as
  the unit: toggling the lcd never changes quantum alignment,
  and double speed does not change line or frame dot counts.
- mode durations are the DMG spec's in dots: mode 2 for 80 dots,
  mode 3 for 172 plus (`SCX` modulo 8) dots, mode 0 for the
  remainder of 456, mode 1 for vblank lines. the declared DMG
  simplification (no sprite-fetch or window-activation mode-3
  extension) carries over unchanged and caps picture timing the
  same way; CGB attribute fetch does not lengthen mode 3 in this
  model. access blocks follow the mode exactly as DMG: vram
  (both banks) blocked in mode 3, oam blocked in modes 2 and 3,
  palette data blocked in mode 3, all with `0xff` reads and
  ignored writes.

## vram bank register

`VBK` (`0xff4f`), CGB mode only: bit 0 selects which vram bank
the cpu sees at `0x8000`–`0x9fff`; bits 7–1 read 1 and writes to
them are ignored, so the register reads `0xfe` or `0xff`. the
selection applies to cpu reads and writes, instruction fetch,
and the source reads of oam dma and vram dma when they read the
vram window; it does not affect the picture processor, which
always fetches indices from bank 0, attributes from bank 1, and
tile data from the bank each attribute names. the mode-3 access
block applies to whichever bank is selected. in compat mode
`VBK` reads `0xff`, writes are ignored, and the cpu always sees
bank 0. boot value: bank 0 selected.

## work ram banks

work ram is 32 kilobytes in eight 4-kilobyte banks. `0xc000`–
`0xcfff` always shows bank 0. `0xd000`–`0xdfff` shows the bank
selected by `SVBK` (`0xff70`, CGB mode only): bits 2–0 are the
bank number, bits 7–3 read 1 and writes to them are ignored, so
the register reads `0xf8` or-ed with the stored three bits.
writing bank 0 selects bank 1: the stored value is what was
written (and reads back as written, including 0), but the
effective bank for `0xd000`–`0xdfff` is the stored value with 0
treated as 1. bank 0 is therefore reachable only at
`0xc000`–`0xcfff`, never duplicated into the upper window.

echo ram mirrors the current mapping: `0xe000`–`0xfdff` mirrors
`0xc000`–`0xddff` as currently banked, so echo reads and writes
in `0xf000`–`0xfdff` reach whichever bank `SVBK` currently
selects for the upper window. echo is still a mirror, not state.

in compat mode `SVBK` reads `0xff`, writes are ignored, the
upper window permanently shows bank 1, and banks 2–7 are
unreachable (their contents are still enumerated in snapshots
for schema uniformity, canonically zero in compat mode; see
state enumeration). boot value in CGB mode: stored bank 1, so
`SVBK` reads `0xf9` and the upper window shows bank 1, matching
the DMG layout a CGB program starts from.

## double-speed mode

`KEY1` (`0xff4d`), CGB mode only, is the speed register: bit 7
reads the current speed (0 normal, 1 double) and is read-only;
bit 0 is the prepare-switch flag, readable and writable; bits
6–1 read 1 and writes to them are ignored. so `KEY1` reads
`0x7e` or-ed with bit 7 (current speed) and bit 0 (prepare).
writing bit 0 as 1 arms a switch; writing it as 0 disarms.
arming alone changes nothing observable except the read-back.

the switch: executing `STOP` (the two-byte instruction, operand
byte consumed and ignored as always) with the prepare flag set
toggles the cpu speed between normal and double, clears the
prepare flag, resets the divider counter to zero (with the same
possible timer falling-edge increment a `DIV` write causes, per
the DMG timer rules), and resumes execution at the instruction
after `STOP`. it does not suspend waiting for a joypad press,
regardless of input state. declared timing model: the switch
stalls the cpu for 8,192 dots (about 1.95 milliseconds) during
which the picture processor, timers (after the divider reset),
serial, audio, and dma continue to advance on their clocks
below, no instructions execute, and interrupts raised during
the stall are pending when execution resumes and dispatch under
the ordinary rules. the new speed is in effect from the first
instruction after the stall. declared simplification: the exact
hardware stall duration and the behavior when a selected joypad
button is held during the switch are undocumented corners
programs are told not to rely on; 8,192 dots is this core's
fixed, testable value and the accuracy declaration caps
speed-switch timing accordingly. a snapshot at a quantum
boundary can catch the stall in flight, so the remaining stall
is machine state (see state enumeration).

executing `STOP` with the prepare flag clear is the ordinary
stop: the DMG spec's declared model applies unchanged in both
modes and both speeds (divider reset, subsystem time continues,
resume at the first quantum boundary whose input frame presses
a selected joypad button, no suspend if one is already
pressed). in compat mode `KEY1` reads `0xff`, writes are
ignored, the prepare flag does not exist, and `STOP` is always
the ordinary stop. boot state is always normal speed, prepare
clear, in both modes.

### which clocks double, stated precisely

the cpu clock doubles; the picture dot clock does not. every
subsystem follows one or the other, and this table is normative.
"rate" means events per nominal second; dot counts per frame
never change.

| subsystem | clock | in double speed |
| --- | --- | --- |
| cpu instruction execution, interrupt dispatch (5 m-cycles), halt wake latency | cpu | twice as many m-cycles per frame; an m-cycle is 2 dots instead of 4 |
| divider counter and `DIV` | cpu | increments twice per dot; `DIV` byte rate doubles to 32,768 per second |
| programmable timer `TIMA` | cpu (divider tap) | all four `TAC` rates double; falling-edge rules unchanged, evaluated on the faster counter |
| timer overflow reload delay | cpu | still 4 cpu t-cycles, which is 2 dots instead of 4 |
| picture processor: modes, `LY`, stat and vblank interrupts, access blocks | dot | unchanged: 456 dots per line, 70,224 per frame, mode boundaries at the same dots |
| audio channel timers, wave playback, noise, sample generation | dot (real time) | unchanged: pitches, duty, and emitted samples per quantum are speed-independent |
| audio frame sequencer (512 hertz) | divider tap, shifted | unchanged rate: the sequencer taps divider bit 4 in normal speed and bit 5 in double speed, so length/envelope/sweep schedules are speed-independent. the step state carries across a switch; the divider reset on `STOP` re-phases it exactly as a `DIV` write does in the DMG model |
| serial internal clock | cpu | bit period halves in dots: normal clock 512 dots per bit at normal speed, 256 in double; fast clock (below) 16 dots per bit, 8 in double |
| oam dma | cpu | still 160 m-cycles, one byte per m-cycle: 640 dots at normal speed, 320 in double. cpu contention window shrinks accordingly |
| vram dma (gdma/hdma block transfer) | dot | block transfer time in dots is speed-independent (32 dots per 16-byte block, below); the cpu is halted for more of its own cycles in double speed |
| joypad sampling and interrupt edges | quantum | unchanged: one input frame per quantum, edges at quantum boundaries |
| cartridge controllers, banking, ram access | cpu access | no timing of their own; bank switches take effect for the next cpu access, at either speed |
| infrared, undocumented registers | none | no clock; register behavior only |

consequences an implementer must get right, because fixtures
will check them:

- a delay loop calibrated in m-cycles takes half as many dots in
  double speed; a program polling `LY` sees the same line
  progression per quantum but executes twice as many instructions
  per line.
- `DIV`-based entropy and timer interrupts arrive twice as often
  per frame in double speed. a timer interrupt handler's 5-m-cycle
  dispatch also completes in half the dots.
- audio must not change pitch or tempo across a speed switch. an
  implementation that advances audio per cpu t-cycle without
  compensating is wrong in a way a fixture can hear and a sample
  hash can catch.
- the quantum-boundary rule from `docs/gameboy.md` (an instruction
  or dispatch that would straddle the 70,224-dot boundary is
  deferred whole, idle cycles fill the boundary) applies in dots
  at either speed: idle fill is in cpu m-cycles of the current
  speed, and since both m-cycle lengths (4 and 2 dots) divide
  the frame, the boundary is always reachable exactly. a speed
  switch stall or dma transfer crossing the boundary is carried
  in state, not truncated.
- switching speed mid-frame is legal and common; nothing about
  the picture resets. only the divider resets, as stated.

### serial clock options in cgb mode

`SC` (`0xff02`) gains bit 1 in CGB mode: the clock-speed select.
bit 7 start, bit 1 speed (0 normal, 1 fast), bit 0 clock source
(1 internal, 0 external), bits 6–2 read 1. so `SC` reads `0x7c`
or-ed with bits 7, 1, and 0 as stored. internal-clock bit
periods, in dots:

| `SC` bit 1 | normal speed | double speed | nominal rate at normal speed |
| --- | --- | --- | --- |
| 0 | 512 dots/bit | 256 dots/bit | 8,192 bits/second |
| 1 | 16 dots/bit | 8 dots/bit | 262,144 bits/second |

transfer semantics are otherwise the DMG spec's and the link
spec's: eight bits, most-significant first, completion clears
bit 7 and sets interrupt flag bit 3, external clock with no
partner stalls, writing bit 7 as 0 cancels. with the link cable
capability coupled, the clock-source rules of
`docs/gameboy-link-spec.md` govern which endpoint generates
pulses; the pulse period is the generating endpoint's period
from the table above, using its speed mode and its `SC` bit 1.
declared simplification: if either endpoint switches cpu speed
or rewrites `SC` bit 1 mid-transfer, the new period applies from
the next bit boundary; the phase within the current bit is
counted in dots and is not rescaled. serial phase state is
therefore denominated in dots in the schema extension, at both
speeds. in compat mode bit 1 reads 1, writes to it are ignored,
and only the normal period exists, so an uncoupled compat
transfer is bit-for-bit the DMG behavior. the fast clock with no
partner still completes internally, shifting in ones, exactly
like the normal clock, only faster.

## vram dma: gdma and hdma

vram dma copies from cartridge/work ram space into vram under
hardware control, CGB mode only. registers, all write-only
except `HDMA5`:

| register | address | meaning |
| --- | --- | --- |
| `HDMA1` | `0xff51` | source address high byte |
| `HDMA2` | `0xff52` | source address low byte; low four bits ignored (source is 16-byte aligned) |
| `HDMA3` | `0xff53` | destination address high byte; only bits 4–0 stored, destination is `0x8000` or-ed with the stored bits shifted left 8 |
| `HDMA4` | `0xff54` | destination address low byte; low four bits ignored (16-byte aligned) |
| `HDMA5` | `0xff55` | control/status, below |

`HDMA1`–`HDMA4` read `0xff`. the stored source is the 16-bit
value with low four bits zeroed; the stored destination is in
`0x8000`–`0x9ff0` by construction. valid source ranges are
`0x0000`–`0x7ff0` (rom) and `0xa000`–`0xdff0` (cartridge ram and
work ram). a source in `0x8000`–`0x9ff0` or `0xe000`–`0xfff0` is
outside the documented ranges: declared behavior is that the
transfer still runs and each byte read follows the ordinary
memory map for that address (including `VBK` selection for the
vram window and echo mirroring), because a defined behavior
beats an undefined one and no program can portably rely on
either. the accuracy declaration names out-of-range sources as
declared, not hardware-verified.

writing `HDMA5` starts, cancels, or is ignored, by state:

- no transfer active, bit 7 clear: **general-purpose dma
  (gdma)**. bits 6–0 plus one is the block count (1–128 blocks
  of 16 bytes, 16–2,048 bytes). the whole transfer runs
  immediately: the cpu is halted for the duration (no
  instructions execute, interrupts raised meanwhile dispatch
  after), and each 16-byte block takes 32 dots, so the halt is
  32 times the block count in dots, at either cpu speed. when
  it completes, `HDMA5` reads `0xff`.
- no transfer active, bit 7 set: **hblank dma (hdma)**. bits 6–0
  plus one is the block count. one 16-byte block transfers
  during each horizontal blank (mode 0) of a visible line,
  halting the cpu for 32 dots per block; between blocks the cpu
  runs normally. the first block transfers at the first mode-0
  period that begins after the `HDMA5` write; if the write
  happens during mode 0, the first block waits for the next
  line's mode 0. no blocks transfer during vblank lines. if the
  lcd is off, no mode 0 occurs and the transfer simply waits,
  block count intact, until the lcd is on and a mode 0 begins.
  declared simplification: hardware behavior for hdma armed
  with the lcd off, and for the exact dot within mode 0 at
  which a block lands, are corners programs are told to avoid;
  this core transfers the block at the start of mode 0 (the cpu
  halt occupies the first 32 dots of mode 0) and waits with the
  lcd off, and the accuracy declaration caps hdma timing
  accordingly. when the last block transfers, the transfer
  completes and `HDMA5` reads `0xff`.
- hdma active, bit 7 clear (any bits 6–0): **cancel**. the
  remaining blocks do not transfer. `HDMA5` then reads bit 7 set
  with bits 6–0 equal to remaining blocks minus one, where
  "remaining" counts blocks not yet transferred at the cancel
  write. a later `HDMA5` write starts a fresh transfer from the
  then-current `HDMA1`–`HDMA4` values; cancel does not resume.
- hdma active, bit 7 set: the write is ignored; the active
  transfer continues with its original block count.
- gdma cannot be cancelled or observed mid-transfer by the cpu,
  because the cpu is halted for its whole duration; a snapshot
  at a quantum boundary can still catch it in flight (below).

reading `HDMA5`: bit 7 is 0 while an hdma transfer is active
and 1 otherwise (idle, completed, or cancelled); bits 6–0 are
remaining blocks minus one while active or after a cancel, and
all ones (`0xff` total) when idle or completed. after a cancel,
the remaining count stays readable until the next `HDMA5`
write. the source and destination registers advance by 16 per
block transferred, so after a partial hdma the program can read
progress only through `HDMA5`; `HDMA1`–`HDMA4` themselves stay
write-only and their internal advancing values are machine
state, not readable registers. address advance wraps within
each address's own space: the destination wraps from `0x9ff0`
back to `0x8000` (bit 13 of the destination is not carried
out), and the source wraps modulo 65,536. declared behavior for
the wrap cases, which documented programs do not exercise.

transfer data path rules:

- destination writes go to the vram bank currently selected by
  `VBK` at the moment each block transfers. changing `VBK`
  between hdma blocks therefore redirects later blocks; this is
  documented behavior programs use, and fixtures will check it.
- destination writes bypass the mode-3 cpu access block (the
  transfer is the picture processor's own bus activity); hdma
  blocks land in mode 0 anyway, gdma blocks land whenever
  written, including mode 3.
- source reads follow the memory map and current banking (rom
  bank, cartridge ram bank and enable, work ram bank by `SVBK`
  for `0xd000`–`0xdfff` sources) at the moment each block
  transfers, and bypass cpu access blocks the way oam dma
  source reads do in the DMG spec. a source in disabled
  cartridge ram reads `0xff` bytes. source reads have no side
  effects.
- vram dma and oam dma are independent; if both are in flight,
  both advance on their clocks. declared simplification: bus
  contention between them is not modeled beyond each transfer's
  own cpu halt/contention rules.
- in compat mode `HDMA1`–`HDMA5` all read `0xff`, writes are
  ignored, and no transfer state exists.

a quantum boundary can fall inside a gdma halt (up to 4,096
dots), inside an hdma block halt, or between hdma blocks with
the transfer armed. all of that is machine state: active flag,
mode, remaining blocks, current source and destination, and
dots remaining in the current block halt. see the state
enumeration.

## memory map delta

the DMG memory map governs, with these CGB changes. everything
not listed here — echo mirroring (as re-banked above), oam,
unusable area `0xfea0`–`0xfeff` reading `0xff`, high ram,
interrupt enable, instruction fetch following the same rules as
data reads — is unchanged in both modes.

| range | CGB mode | compat mode |
| --- | --- | --- |
| `0x0000`–`0x7fff` | cartridge rom and controller registers, per controller section (MBC5 now in scope) | same |
| `0x8000`–`0x9fff` | vram bank selected by `VBK`; mode-3 block applies | vram bank 0; mode-3 block applies |
| `0xa000`–`0xbfff` | cartridge ram window, per controller (MBC5 banks 0–15) | same |
| `0xc000`–`0xcfff` | work ram bank 0 | same |
| `0xd000`–`0xdfff` | work ram bank by `SVBK` (0 treated as 1) | work ram bank 1, fixed |
| `0xff00`–`0xff7f` | io registers: DMG set as modified by this spec, plus `KEY0`, `KEY1`, `VBK`, `HDMA1`–`HDMA5`, `RP`, `BCPS`/`BCPD`, `OCPS`/`OCPD`, `OPRI`, `SVBK`, `0xff72`–`0xff77`; `BGP`/`OBP0`/`OBP1` unreachable | DMG set unchanged; every CGB register reads `0xff` and ignores writes except as the undocumented-register section states |

io addresses with no assigned register in the current mode read
`0xff` and ignore writes, as on DMG. unused bits of assigned
registers read as each register's section states; where a
section does not say, unused bits read as 1 (DMG rule).

## cartridge controllers

rom-only and MBC1 are carried over from the DMG spec unchanged,
in both machine modes, including ram sizes, banking modes, the
unreachable-bank behavior, power-on state, and the
persistent-storage handshake. MBC5 is new and mandatory. the
remaining controllers are declared real or absent per the
summaries below, absent by default.

### MBC5 (mandatory, full)

header types `0x19` (MBC5), `0x1a` (MBC5 plus ram), `0x1b`
(MBC5 plus ram plus battery), `0x1c` (MBC5 plus rumble), `0x1d`
(MBC5 plus rumble plus ram), `0x1e` (MBC5 plus rumble plus ram
plus battery). four write-only register ranges:

| write range | register | behavior |
| --- | --- | --- |
| `0x0000`–`0x1fff` | ram enable | cartridge ram is enabled exactly when the low nibble of the written value is `0x0a`; any other low nibble disables it. same rule as MBC1 |
| `0x2000`–`0x2fff` | rom bank, low eight bits | low eight bits of the 9-bit rom bank shown at `0x4000`–`0x7fff`. bank 0 is selectable here, unlike MBC1: writing zero shows bank 0 in the switchable area |
| `0x3000`–`0x3fff` | rom bank, bit 8 | bit 0 of the written value is the ninth rom-bank bit; other bits ignored. the two rom-bank registers are independent: writing one does not disturb the other |
| `0x4000`–`0x5fff` | ram bank / rumble | bits 3–0 select the cartridge ram bank (0–15) on non-rumble types. on rumble types (`0x1c`–`0x1e`) bit 3 is the rumble motor control instead, and bits 2–0 select the ram bank (0–7) |
| `0x6000`–`0x7fff` | — | no register; writes are ignored |

bank resolution, exactly:

- the fixed area `0x0000`–`0x3fff` always shows rom bank 0. the
  switchable area shows the 9-bit bank number masked modulo the
  number of 16-kilobyte banks in the image (image sizes are
  powers of two). rom size codes 0–8 are accepted for MBC5 (32
  kilobytes to 8 megabytes, 512 banks, the 9-bit limit); the
  code must agree with the image size, as always.
- the cartridge ram window `0xa000`–`0xbfff` shows the selected
  8-kilobyte ram bank, masked modulo the number of ram banks
  present. ram size codes for MBC5: 0 none, 1 = 2 kilobytes
  (mirrored in the window as the DMG spec declares for MBC1),
  2 = 8 kilobytes, 3 = 32 kilobytes, 5 = 64 kilobytes,
  4 = 128 kilobytes (sixteen banks; the size music-tracker
  cartridges such as LSDJ use, and the reason the full 4-bit
  bank select is mandatory rather than decorative). consistency:
  type `0x19` and `0x1c` require code 0; types with ram require
  code 1–5. on rumble types the bank select is three bits, so
  ram above 64 kilobytes is unreachable through it; a rumble
  type declaring code 4 is accepted, banks 8–15 exist in
  persistent storage and snapshots, and only banks 0–7 are
  cpu-reachable. declared here so load validation is testable
  rather than a matter of taste.
- when ram is disabled or absent, window reads return `0xff`
  and writes are ignored; stored bytes survive disable/enable,
  as MBC1.
- rumble: bit 3 of the `0x4000`–`0x5fff` register on rumble
  types is a declared output, not a physical effect. the core
  records the motor state (on when the bit is written as 1),
  exposes it in snapshots, and declares it in the manifest as
  the `rumble` capability so the shell may map it to a host
  vibration device or ignore it; host behavior never feeds back
  into execution. on non-rumble types there is no motor state
  and the field is canonically off. writes to the register
  update ram bank and motor together, as one register.
- power-on controller state: ram disabled, rom bank 1 (low bits
  1, bit 8 clear), ram bank 0, motor off. so the switchable
  area initially shows bank 1, matching MBC1 and a plain
  32-kilobyte image.
- persistent storage is the DMG handshake at the declared size,
  now including 65,536 and 131,072 bytes. snapshots carry the
  full cartridge ram, all banks, at either size.

### other controllers: summaries and declarations

each entry states what the hardware is, enough to reject it by
name honestly and to scope a real implementation. "absent"
below is the slice-8 default declaration; the implementer may
declare one real only with the acceptance tests named for it
passing and the state fields named for it added to the schema
extension. a controller whose summary says a reader revision is
required must not be declared real from this document alone.

- **MBC2** (types `0x05`, `0x06` with battery). rom banking like
  a small MBC1: writes to `0x0000`–`0x3fff` decode on address
  bit 8 — bit 8 clear is the ram enable (`0x0a` low nibble),
  bit 8 set is the rom bank register (low four bits, zero
  selects bank 1; rom at most 256 kilobytes, 16 banks). there
  is no external ram and the header ram code is 0; instead the
  controller carries 512 four-bit cells of internal ram at
  `0xa000`–`0xa1ff`, mirrored across `0xa000`–`0xbfff` (address
  bits above the low nine are ignored). only the low nibble of
  each cell exists: writes store the low nibble, reads return
  it or-ed with `0xf0`. battery types persist the 512 nibbles
  through the handshake as 512 bytes, low nibble significant,
  high nibble canonically zero in storage and snapshots (the
  `0xf0` is a read rule, not stored data). if real: state is
  ram-enabled, rom bank (1–15), and the 512 nibble cells.
  acceptance: enable/bank address-bit-8 decode, nibble
  read/write/mirror, persistence round-trip.
- **MBC3** (types `0x0f` timer plus battery, `0x10` timer plus
  ram plus battery, `0x11`, `0x12` plus ram, `0x13` plus ram
  plus battery). rom bank register at `0x2000`–`0x3fff`, low
  seven bits, zero selects bank 1, rom at most 2 megabytes.
  ram enable at `0x0000`–`0x1fff` as usual, and it also gates
  the real-time clock registers. the select register at
  `0x4000`–`0x5fff` chooses what the `0xa000`–`0xbfff` window
  shows: values 0–3 are 8-kilobyte ram banks (ram at most 32
  kilobytes, codes 0–3 as MBC1), values `0x08`–`0x0c` are clock
  registers — seconds, minutes, hours, day low byte, day high
  bits — and other values show nothing (reads `0xff`, writes
  ignored). clock register ranges: seconds/minutes 0–59, hours
  0–23, day counter 9 bits (low byte plus bit 0 of the high
  register); high register bit 6 halts the clock, bit 7 is the
  day-overflow carry, set when the day counter wraps past 511
  and cleared only by writing it. writing `0x00` then `0x01` to
  `0x6000`–`0x7fff` latches a snapshot of the clock for reading;
  reads return latched values until the next latch, writes go
  to the live registers. the clock ticks once per nominal
  second from its own crystal, independent of cpu speed.
  determinism rule if real: the core never reads a wall clock.
  the clock advances by emulated time (one second per 4,194,304
  dots, speed-independent), starting from an initial clock
  value supplied as declared configuration at load (default all
  zero, day carry clear, running) and recorded in the snapshot
  header and replay, so continuation is exact. persistent
  storage carries ram bytes and, for timer types, the clock
  registers plus halt/carry as a declared second persistent
  region; the shell decides survival as with battery ram. if
  real: state is ram-enabled, rom bank, select value, live
  clock registers, latched clock registers, sub-second dot
  phase, and latch-arm state (whether a `0x00` latch write is
  pending its `0x01`). acceptance: banking, ram/rtc window
  select, latch semantics, halt, day carry, emulated-time
  advance across speed switches and snapshot/restore.
- **MBC6** (type `0x20`). a late controller combining rom
  banking in two 8-kilobyte windows (`0x4000`–`0x5fff` and
  `0x6000`–`0x7fff` banked independently), a ram/flash window
  split into two 4-kilobyte halves at `0xa000` and `0xb000`
  banked independently, and writable flash memory with a
  command protocol, alongside small sram. this summary is
  sufficient to declare it absent; it is not sufficient to
  implement the flash protocol or the exact register decode,
  and declaring MBC6 real requires a reader revision specifying
  both. absent is the expected slice-8 declaration.
- **MBC7** (type `0x22`, sensor plus rumble plus ram plus
  battery). rom banking MBC5-like (7-bit bank at
  `0x2000`–`0x3fff`), plus a tilt accelerometer and a serial
  eeprom (256 bytes) reached through registers in the
  `0xa000`–`0xbfff` window with a chip-select/clock/data
  bit-bang protocol, and a rumble output. the accelerometer is
  an input extension the base pad does not carry; declaring
  MBC7 real requires a declared input subset extension, the
  eeprom protocol specified by reader revision, and eeprom
  persistence. absent is the expected declaration; a tilt
  cartridge must never run with the sensor silently zeroed
  unless that is the declared, manifest-visible behavior, which
  this spec does not grant.
- **HuC1** (type `0xff`, plus ram plus battery). an MBC1-like
  controller (rom bank low five bits with the zero-selects-one
  rule, ram banking) whose `0x4000`–`0x5fff` register additionally
  selects an infrared transceiver mode in place of a ram bank,
  exposing the cartridge's own ir port through the ram window.
  sufficient to declare absent; real requires a reader revision
  for the mode-select values and ir semantics. absent expected.
- **HuC3** (type `0xfe`). rom/ram banking with a real-time clock
  and infrared port, mode-selected through the ram window with
  a command protocol distinct from MBC3's. sufficient to
  declare absent; real requires a reader revision. absent
  expected.
- **MMM01** (types `0x0b`, `0x0c` plus ram, `0x0d` plus ram plus
  battery). a multicart mapper: bank-mask and base-bank
  registers relocate a smaller game's rom and ram windows inside
  a larger image, with a menu program in the first banks that
  programs the mapper and then locks it. sufficient to declare
  absent; real requires a reader revision for the mask/base
  register semantics. absent expected.
- **Pocket Camera** (type `0xfc`). MBC5-like rom banking (6-bit
  bank), 128 kilobytes of ram in 16 banks selected at
  `0x4000`–`0x5fff` with values `0x10` and above instead
  selecting image-sensor registers in the ram window: exposure,
  gain, edge enhancement, and a capture trigger that digitizes
  a 128-by-112 grayscale image into ram. the sensor is an input
  the platform does not have; declaring the camera real
  requires a declared image-input capability and a reader
  revision for the sensor register semantics. absent expected,
  and a camera cartridge must never run with captures silently
  producing blank images unless declared, which this spec does
  not grant.
- **rom plus ram, no controller** (types `0x08`, `0x09` with
  battery). 32-kilobyte rom with 8 kilobytes of always-mapped
  ram at `0xa000`–`0xbfff`, no banking, no enable register.
  this one is small enough to implement from this paragraph:
  if declared real, state is just the ram contents and the
  handshake applies. absent by default, as slice 1 left it;
  either declaration is honest if named.
- **Bandai TAMA5** (type `0xfd`) and every unassigned type value:
  absent, rejected by name or by code. no summary is offered
  because none is needed to refuse honestly.

### cartridge header and load validation delta

the DMG header table governs with these changes:

| address | field | CGB core use |
| --- | --- | --- |
| `0x0134`–`0x0142` | title (and manufacturer code at `0x013f`–`0x0142`) | informational, as DMG |
| `0x0143` | CGB flag | exact `0x80`/`0xc0` select CGB mode; anything else compat mode (above) |
| `0x0146` | SGB flag | not interpreted; SGB absent |
| `0x0147` | cartridge type | per the table below |
| `0x0148` | rom size code | codes 0–8 (32 kilobytes to 8 megabytes), agreeing with image size; per-controller maxima below. special codes `0x52`–`0x54` remain rejections |
| `0x0149` | ram size code | 0 none, 1 = 2 kilobytes, 2 = 8, 3 = 32, 5 = 64, 4 = 128; per-controller consistency below |
| `0x014d` | header checksum | DMG rule, unchanged, rejection on mismatch |

cartridge type codes, complete as this spec knows them. "slice 8"
is the required declaration; "declared" means the implementer
names it real or absent in the manifest under the summaries
above, absent by default.

| code | controller | slice 8 |
| --- | --- | --- |
| `0x00` | rom only | real (carried over) |
| `0x01`–`0x03` | MBC1, plus ram, plus ram and battery | real (carried over) |
| `0x05`–`0x06` | MBC2, plus battery | declared |
| `0x08`–`0x09` | rom plus ram, plus battery | declared |
| `0x0b`–`0x0d` | MMM01 variants | absent expected |
| `0x0f`–`0x13` | MBC3 variants (timer/ram/battery) | declared |
| `0x19`–`0x1e` | MBC5 variants (ram/battery/rumble) | real, mandatory |
| `0x20` | MBC6 | absent expected |
| `0x22` | MBC7 sensor/rumble/ram/battery | absent expected |
| `0xfc` | Pocket Camera | absent expected |
| `0xfd` | Bandai TAMA5 | absent |
| `0xfe` | HuC3 | absent expected |
| `0xff` | HuC1 plus ram plus battery | absent expected |
| other | unassigned or unknown | absent, rejected by code |

load validation, all before any mutation, rejection naming its
reason, DMG rules plus: image size a power of two from 32
kilobytes to 8 megabytes agreeing with the rom size code, and
within the controller's maximum (rom-only 32 kilobytes, MBC1
2 megabytes, MBC2 256 kilobytes if real, MBC3 2 megabytes if
real, MBC5 8 megabytes); ram size code consistent with type
(rom-only and MBC1 as DMG; MBC5 as its section states; MBC2 code
0 if real; MBC3 codes 0–3 matching its ram variants if real);
initial persistent bytes exactly the declared size (now
including 64- and 128-kilobyte ram, and MBC2's 512 bytes or
MBC3's clock region if those are real). the CGB flag never
rejects on this core; it selects the mode. the family contract
in the other direction stands: `0xc0` on the DMG core is a named
rejection, `0x80` there runs as DMG.

## infrared port (stretch)

`RP` (`0xff56`) is the infrared transceiver register, CGB mode
only, stretch for slice 8. documented shape: bit 0 is the
emitter control (written value drives the infrared led; in this
core, writing 0 turns the emitter on and writing 1 turns it
off, active-low as documented), bit 1 is the sensor read (0
while infrared light is being received, 1 when none is), bit 6
is the sensor read enable (written; when clear, the sensor bit
reads 1 regardless), bits 5–2 read 1, bit 7 reads 0. writes
affect bits 6 and 0 only.

the slice-8 default declaration is absent-as-peer: the register
behaves exactly as above with a permanently dark sensor (bit 1
always reads 1), the emitter state is recorded in snapshots and
declared in the manifest as the `infrared` capability in its
uncoupled form, and no signal ever arrives. this is the
infrared analogue of the unconnected serial port in slice 1: the
register surface is real and testable, the peer is absent and
named. declaring a coupled infrared capability later (two
machines exchanging emitter/sensor state, pulse timing) is a
new declared capability with its own transport semantics, like
the link cable was, and needs a reader revision for pulse
timing; it must not silently change the uncoupled behavior. in
compat mode `RP` reads `0xff` and writes are ignored. boot
value in CGB mode: emitter off, sensor enable clear, so `RP`
reads `0x3f`: bits 5–2 set (`0x3c`), bit 1 set (no signal,
`0x02`), bit 0 set (emitter off, `0x01`), bits 7 and 6 clear.

## undocumented registers `0xff72`–`0xff77`

these six addresses have documented-in-the-community behavior
despite being undocumented by the manufacturer, and programs
(including test roms and a few commercial titles) read them.
behavior in this core:

| address | name | CGB mode | compat mode |
| --- | --- | --- | --- |
| `0xff72` | — | plain 8-bit storage: writes store, reads return the stored byte | same storage behavior |
| `0xff73` | — | plain 8-bit storage | same |
| `0xff74` | — | plain 8-bit storage | unreachable: reads `0xff`, writes ignored, stored value canonically zero |
| `0xff75` | — | bits 6–4 are storage; bits 7 and 3–0 read 1. writes affect bits 6–4 only | same |
| `0xff76` | `PCM12` | read-only audio amplitude: low nibble is channel 1's current output amplitude (0–15), high nibble channel 2's. writes ignored | same |
| `0xff77` | `PCM34` | read-only: low nibble channel 3 amplitude, high nibble channel 4. writes ignored | same |

amplitude here means the channel's instantaneous digital output
level before mixing: 0 when the channel is inactive or its dac
is off, otherwise the envelope/wave/noise level the audio
section defines for that channel at the current dot. declared
simplification: the value is point-sampled at the read, at
instruction granularity, consistent with the declared audio
model; sub-instruction amplitude timing is not claimed. `PCM12`
and `PCM34` are derived from audio state, not stored fields.
the storage registers are machine state (boot value zero, so
`0xff75` reads `0x8f` at boot) and are carried in snapshots
with unused bits canonically zero in storage, read masks
applied on read. `KEY0` and `OPRI` above are the other
undocumented-but-observable registers this spec pins down; all
other unassigned io addresses read `0xff` and ignore writes in
both modes, as on DMG.

## boot state

execution starts at `PC` equal to `0x0100`, no boot rom executed,
in whichever mode the flag selected. the DMG boot section governs
except as changed here. registers:

| register | CGB mode | compat mode | DMG core (for contrast) |
| --- | --- | --- | --- |
| `A` | `0x11` | `0x01` | `0x01` |
| `F` | `0x80` (`Z` set) | `0xb0` (`Z`, `H`, `C` set) | `0xb0` |
| `B` | `0x00` | `0x00` | `0x00` |
| `C` | `0x00` | `0x13` | `0x13` |
| `D` | `0xff` | `0x00` | `0x00` |
| `E` | `0x56` | `0xd8` | `0xd8` |
| `H` | `0x00` | `0x01` | `0x01` |
| `L` | `0x0d` | `0x4d` | `0x4d` |
| `SP` | `0xfffe` | `0xfffe` | `0xfffe` |
| `PC` | `0x0100` | `0x0100` | `0x0100` |

`A` equal to `0x11` is the documented CGB detection value.
`B` is `0x00` in CGB mode: the value `0x01` there would
identify a Game Boy Advance running in CGB mode, which this
core is not and must not claim to be. compat mode deliberately
presents the DMG register set, so a DMG program's own hardware
detection reads "DMG", which is the point of compat mode.

common boot state, both modes: `IME` 0, no pending `EI`, not
halted, not stopped, `IE` 0, `IF` low five bits 1 (reads
`0xe1`), normal speed with prepare clear, picture processor at
scanline 0 dot 0 mode 2 lcd on, window line counter 0, quantum
index 0, last input all-released, no fault, audio channels
inactive and silent with `NR52` reading `0xf0` (the DMG spec's
declared silent-boot deviation carries over; hardware hands
over with the boot chime still sounding). video ram (both
banks), work ram (all eight banks), oam, high ram, and wave ram
are all zero; cartridge ram is as supplied or zero. declared
deviation, as DMG: real boot residue (logo tiles, wave pattern,
palette and ram residue from the boot animation) is not
reproduced.

divider: the internal divider counter is `0x1e00` in both modes,
so `DIV` reads `0x1e`. declared choice, parallel to the DMG
spec's fixed `0xab00`: the CGB boot sequence is longer than the
DMG one and hands over at a different divider phase; fixing the
phase makes replay exact. it differs from the DMG core's value
in compat mode too, because the boot rom that ran was the CGB
one; a compat program reading `DIV` for entropy gets the CGB
phase. the audio frame sequencer is at step 0, phased to this
counter, as DMG.

io read-back values at boot. DMG registers not listed hold the
DMG spec's boot values in both modes (joypad `0xcf`, timers,
audio registers, `LCDC` `0x91`, `STAT` `0x86`, scroll and window
zero, `LY` 0, `LYC` 0, dma `0xff`). the differences:

| address | register | CGB mode | compat mode |
| --- | --- | --- | --- |
| `0xff02` | `SC` | `0x7c` (stored bits 7/1/0 clear) | `0x7e` (DMG value) |
| `0xff04` | `DIV` | `0x1e` | `0x1e` |
| `0xff47` | `BGP` | `0xff` (unreachable) | `0xfc` |
| `0xff48` | `OBP0` | `0xff` (unreachable) | `0xff` |
| `0xff49` | `OBP1` | `0xff` (unreachable) | `0xff` |
| `0xff4c` | `KEY0` | `0x00` | `0x04` |
| `0xff4d` | `KEY1` | `0x7e` (normal, disarmed) | `0xff` |
| `0xff4f` | `VBK` | `0xfe` (bank 0) | `0xff` |
| `0xff51`–`0xff54` | `HDMA1`–`HDMA4` | `0xff` (write-only) | `0xff` |
| `0xff55` | `HDMA5` | `0xff` (idle) | `0xff` |
| `0xff56` | `RP` | `0x3f` (emitter off, sensor dark) | `0xff` |
| `0xff68` | `BCPS` | `0x40` (index 0, no auto-increment) | `0xff` |
| `0xff69` | `BCPD` | palette byte at index 0 (below) | `0xff` |
| `0xff6a` | `OCPS` | `0x40` | `0xff` |
| `0xff6b` | `OCPD` | palette byte at index 0 | `0xff` |
| `0xff6c` | `OPRI` | `0xfe` (oam-order priority) | `0xff` (DMG priority) |
| `0xff70` | `SVBK` | `0xf9` (bank 1) | `0xff` |
| `0xff72` | undocumented | `0x00` | `0x00` |
| `0xff73` | undocumented | `0x00` | `0x00` |
| `0xff74` | undocumented | `0x00` | `0xff` |
| `0xff75` | undocumented | `0x8f` | `0x8f` |
| `0xff76` | `PCM12` | `0x00` (silent) | `0x00` |
| `0xff77` | `PCM34` | `0x00` | `0x00` |

declared deviations in this table, named so the accuracy
declaration can cap boot state honestly: `STAT` reads `0x86`
(mode 2 plus coincidence at line 0 dot 0) in both modes for
quantum-boundary consistency, where hardware handover timing
can present a different mode; `SC` stored bits are clear where
hardware boot residue may leave the internal-clock bit set; the
divider phase is fixed as declared above. none of these is
observable to a program that initializes what it uses, which is
the contract the DMG spec already declares.

palette defaults at boot. the grayscale ramp used below is
shade 0 white `0x7fff`, shade 1 light gray `0x56b5` (21,21,21),
shade 2 dark gray `0x294a` (10,10,10), shade 3 black `0x0000`,
each stored low byte first.

- CGB mode: every background palette (0–7) and every object
  palette (0–7) is initialized to the grayscale ramp, entries
  0–3 in shade order. `BCPS`/`OCPS` index 0, auto-increment
  clear, so `BCPD` and `OCPD` both read `0xff` (low byte of
  white) at boot. declared deviation: hardware palette ram at
  handover holds boot-animation colors in at least palette 0;
  programs set their own palettes before enabling the lcd in
  any case, and a defined ramp beats residue.
- compat mode: the assigned palettes are background palette 0
  and object palettes 0 and 1, each the grayscale ramp; the
  remaining palette-ram entries hold the same ramp for schema
  uniformity and are unreachable. `BGP` `0xfc`, `OBP0`/`OBP1`
  `0xff` as DMG. declared deviations, and they are the largest
  boot-visible ones in this spec: hardware compat mode assigns
  colorized palettes chosen by a title/licensee checksum table
  for known DMG games (and a green/red/blue default scheme for
  unknown ones), selectable further by button combinations held
  during boot. this core reproduces none of that: every DMG
  game gets the grayscale ramp, in both object palettes. the
  table is boot-rom data this project does not embed, the
  button-combination selection is boot input this core does not
  sample, and the accuracy declaration caps compat color
  accordingly. a DMG program's logic cannot observe the
  difference (palette ram is locked); only the emitted colors
  differ from hardware.

## complete machine state: delta against gb schema v2

this enumeration is the input to the schema extension. the
recommendation is a family schema version 3 (`corebump.gameboy.state`
version 3, behavioral spec versions DMG 1 and CGB 1) covering
both cores, rather than a separate CGB schema id: one family,
one schema, mode as configuration. changing the encoding of any
existing field is still a version bump, as the DMG schema
declares. a version-2 snapshot does not restore into the CGB
core and a version-3 snapshot does not restore into the DMG
core, unless a migration is separately declared and tested;
silent cross-version restore is forbidden. snapshot timing is
unchanged: quantum boundaries only (scanline 0, dot 0), one
quantum is 70,224 dots at either speed, lone and pair (link)
snapshot kinds as schema v2 defines them.

### snapshot header and configuration delta

in addition to the schema-v2 header fields (schema and spec
versions, cartridge hash and size, cartridge type, declared ram
size, battery, input-manifest hash, audio rate and mapping,
core identity and version, completeness, timestamp, snapshot
phase and kind), validated on restore with no mutation on
mismatch:

| field | meaning |
| --- | --- |
| machine mode | `cgb` or `dmg-compat`, from the header flag at load; must match the loaded cartridge's mode |
| CGB flag raw byte | the `0x0143` value, so `0x80` and `0xc0` cartridges are distinguishable in provenance even though both run CGB mode |
| controller kind | rom-only, MBC1, MBC5 (with rumble present or not), or a declared-real optional controller by name |
| declared ram size | now including 65,536 and 131,072 bytes (and 512 for MBC2, clock region for MBC3, if real) |
| infrared declaration | uncoupled (slice-8 default) or a later coupled capability version |
| optional-controller declarations | which of MBC2/MBC3/etc. the producing core declared real, so a snapshot needing one is refused by name on a core that declares it absent |
| initial clock configuration | MBC3 only if real: the declared starting clock value the session was loaded with |

### mutable machine state delta

every schema-v2 body field carries over, with the widenings and
reinterpretations noted, plus the new fields. ranges are part
of the schema; out-of-range or non-canonical fields reject the
restore without mutation, as v2.

carried over unchanged: cpu registers and flags, `SP`, `PC`,
`IME`, pending `EI`, halted, halt-bug fetch pending, stopped,
`IE`/`IF` stored bits, oam, high ram, joypad selects and
previous lines, last input frame, timer `TMA`/`TAC`, `TIMA`,
divider counter (16 bits; its increment rate is speed-dependent
but the field is the same), timer overflow pending and
remaining cpu t-cycles, lcd registers (`LCDC`, `STAT` enables,
`SCY`, `SCX`, `LYC`, `WY`, `WX`), `LY`, dot, mode, window line
counter and drawn-this-line, stat line previous, oam dma
(active, source base, next index, start delay in m-cycles),
audio power, frame sequencer step, wave ram, per-channel state,
sample phase numerator (denominated against the dot clock:
samples per quantum are speed-independent, and the accumulator
arithmetic from schema v2 uses the 4,194,304 dot rate in both
speeds), quantum index, fault fields, persistent dirty signal,
execution phase, loaded flag.

widened or reinterpreted:

| field | v2 | v3 |
| --- | --- | --- |
| video ram | 8,192 bytes | 16,384 bytes: bank 0 then bank 1. in compat mode bank 1 is canonically all zero |
| work ram | 8,192 bytes | 32,768 bytes: banks 0–7 in order. in compat mode banks 2–7 are canonically all zero; bank 0 and bank 1 are the DMG halves |
| cartridge ram | 0 / 2,048 / 8,192 / 32,768 bytes | additionally 65,536 and 131,072 bytes; full contents, all banks |
| frame pixels | 160 by 144 shade indices 0–3, two bits each | 160 by 144 15-bit color values. packing is implementer choice declared in the schema (two bytes per pixel little-endian with bit 15 canonically zero is the obvious encoding); padding bits canonically zero |
| serial control stored bits | bits 7 and 0 | bits 7, 1, and 0 in CGB mode; bit 1 canonically zero in compat mode (it reads 1 there, applied by the read mask) |
| serial phase | t-cycles toward next pulse | dots toward next pulse, at either speed and either clock select; canonical zero unless this endpoint is the clock source, as v2 |
| stored `BGP`/`OBP0`/`OBP1` | live registers | live in compat mode; in CGB mode canonically held at boot values (`0xfc`, `0xff`, `0xff`) since the registers are unreachable |
| MBC register block | MBC1 fields, rom-only canonical form | a controller-tagged union, below |

new fields, every one required:

| field | range / shape | notes |
| --- | --- | --- |
| current speed | normal or double | canonically normal in compat mode |
| `KEY1` prepare flag | boolean | canonically false in compat mode; may be true at a boundary in CGB mode |
| speed-switch stall remaining | 0–8,192 dots | nonzero only while a switch stall crosses the boundary; canonically zero otherwise. current speed already holds the new speed while the stall runs |
| `VBK` stored bit | 0 or 1 | canonically 0 in compat mode |
| `SVBK` stored bits | 0–7, as written including 0 | effective bank treats 0 as 1; canonically 1 in compat mode |
| background palette ram | 64 bytes | odd bytes' bit 7 canonically zero; in compat mode holds the assigned palettes (boot defaults, unless restored otherwise — see below) |
| object palette ram | 64 bytes | same canonicalization |
| `BCPS` index and auto-increment | index 0–63, boolean | canonically index 0, flag clear, in compat mode |
| `OCPS` index and auto-increment | index 0–63, boolean | same |
| vram dma source | 16-bit, low four bits canonically zero | current (advancing) value, not the last written; canonical rules below |
| vram dma destination | `0x8000`–`0x9ff0`, low four bits zero | current value; bank is not stored here, it is `VBK` at block time |
| vram dma active | boolean | canonically false in compat mode |
| vram dma mode | gdma or hblank | meaningful while active; canonical gdma when inactive |
| vram dma remaining blocks | 0–128 | blocks not yet transferred; while active, 1–128; after a cancel, the readable remainder; 0 when idle/completed |
| vram dma cancelled remainder readable | boolean | distinguishes "cancelled with N remaining" (`HDMA5` reads `0x80` or-ed with N−1) from idle (`0xff`) when remaining is nonzero but active is false |
| vram dma block halt remaining | 0–32 dots | dots left in the current block's cpu halt; nonzero at a boundary only mid-gdma or mid-hblank-block |
| `RP` stored bits | emitter bit, sensor-enable bit | canonically emitter-off/enable-clear in compat mode; sensor reading is derived (dark when uncoupled), not stored |
| undocumented storage `0xff72`, `0xff73` | byte each | both modes |
| undocumented storage `0xff74` | byte | canonically zero in compat mode |
| undocumented storage `0xff75` | bits 6–4 | other bits canonically zero in storage |
| MBC5 ram enabled | boolean | union member, below |
| MBC5 rom bank | 0–511, as written (9 bits) | effective bank masks modulo image banks on use; stored unmasked so equal register states encode equally |
| MBC5 ram bank | 0–15 non-rumble, 0–7 rumble | as written, masked to the type's width in storage |
| MBC5 rumble motor | boolean | canonically false on non-rumble types and other controllers |

controller union canonical forms: exactly one member is live,
named by the header controller kind. rom-only: all controller
fields canonical (MBC1 form disabled/1/0/0 as v2, MBC5 form
disabled/1/0/off). MBC1: v2 fields live, MBC5 fields canonical.
MBC5: MBC5 fields live, MBC1 fields canonical. an optional
controller declared real adds its fields from its summary
(MBC2: enabled, bank 1–15, 512 nibble cells; MBC3: enabled, rom
bank, select, live and latched clock registers, sub-second dot
phase, latch-arm flag) and holds the others canonical. a
snapshot whose non-live members are non-canonical is rejected,
not repaired, as v2 requires of all canonical rules.

canonical rules specific to this delta, so equal states encode
byte-identically:

- compat mode pins every CGB-only field to its canonical value
  above (speed normal, prepare clear, `VBK` 0, `SVBK` 1, palette
  indices 0 with auto-increment clear, vram dma inactive with
  zero remaining and no readable remainder, `RP` stored bits at
  boot values, `0xff74` zero, vram bank 1 and wram banks 2–7
  zero). a compat snapshot violating a pin is non-canonical and
  rejected. the one exception is palette ram contents: they are
  rendering state in compat mode, so they are carried as-is and
  a restored compat machine renders with the restored palettes
  even though the program cannot change them. boot sets the
  grayscale defaults; only a crafted snapshot can differ, and
  state equality then honestly reflects the difference.
- vram dma source/destination when inactive: after completion
  they hold their advanced final values; after a cancel, their
  values at the cancel; before any transfer, `0x0000` and
  `0x8000`. they are never reset by completion, because the
  next `HDMA5` write without rewriting `HDMA1`–`HDMA4` continues
  from them on hardware, and a fixture may check exactly that.
- speed-switch stall, gdma/hblank block halt, oam dma, and
  serial phase may all be nonzero at a boundary simultaneously;
  none is canonically zero just because another is active.
- derived, not state, additions: `KEY0` and `OPRI` read-backs
  (functions of machine mode), `PCM12`/`PCM34` (functions of
  audio channel state), the infrared sensor bit when uncoupled
  (constant dark), effective wram bank (function of stored
  `SVBK`), effective rom/ram banks (functions of stored
  registers and image size), and shell color correction.
  everything v2 lists as derived or host state stays derived.

restore validation delta, all before mutation: schema version
3 supported, mode and controller kind match the loaded
cartridge, optional-controller declarations cover the snapshot,
compat pins hold in compat mode, palette odd-byte bit 7 zero,
vram dma remaining/mode/active combination is one of the
reachable states (active implies remaining 1–128 and no readable
remainder flag; readable remainder implies inactive and
remaining 1–128; idle implies remaining 0), MBC5 rom bank
within 0–511 and ram bank within the type's width, frame pixel
values within 15 bits. failure rejects and leaves the machine
untouched, named reason, as always.

## faults and edge cases delta

the DMG fault model is unchanged: invalid opcode only, frozen
machine, named load rejections before execution. additions:

- a speed switch, gdma halt, or hdma block halt is not a fault
  and not a stop: quanta advance, subsystems run, and the cpu
  resumes when the stall or transfer ends. an invalid opcode
  fetched immediately after a switch faults at the new speed,
  with the fault state as DMG.
- writing CGB registers in compat mode, DMG palette registers
  in CGB mode, `KEY0`/`OPRI` in either mode, and `HDMA5` in the
  ignored combinations is never a fault; each is the declared
  ignored write.
- no header flag value faults or rejects on this core. the only
  flag-driven rejection in the family is `0xc0` on the DMG core.

## manifest declarations this spec requires

in addition to the DMG manifest list, updated for the family:

- system Game Boy Color, media cartridge image, machine modes
  CGB and DMG-compat selected by header flag `0x0143`, with the
  DMG-core contract for `0xc0`/`0x80` stated.
- declared capabilities: color palettes and tile attributes,
  vram bank 1, wram banks, double-speed mode, gdma/hdma, MBC5
  (with rumble output declared for rumble types), link cable
  carried over with fast serial clock, infrared uncoupled
  (stretch; or coupled version if a later revision adds it).
- each of MBC2, MBC3 (with clock), MBC6, MBC7, HuC1, HuC3,
  MMM01, Pocket Camera, rom-plus-ram, TAMA5 declared real or
  absent by name; absent means named load rejection.
- video output 160 by 144 raw 15-bit bgr555 values; any shell
  color correction declared in the shell, not the core. audio
  output as DMG, speed-independent.
- quantum: one frame, 70,224 dots, boundary scanline 0 dot 0,
  at either cpu speed; input subset unchanged (eight joypad
  bits).
- persistent storage: cartridge ram at declared sizes including
  64/128 kilobytes, dirty signal as DMG; MBC2 nibble storage and
  MBC3 clock region if those controllers are real.
- boot state per mode as specified, with the declared deviations
  (no boot rom, grayscale compat palettes instead of the
  checksum table, fixed divider phase, silent audio, `STAT`/`SC`
  read-back choices).
- state schema version 3, completeness, hash algorithm, and
  boundary-only snapshots, as the schema declares.
- accuracy declaration per area below, derived tier by the
  weakest-area rule; this spec assigns ceilings, not the tier.

## accuracy areas

the DMG areas carry over with CGB ceilings; new areas are added.
each area is measurable by hand-authored fixtures or observable
assertions, and known failures cap the area.

| area | what is measured | ceiling from this spec |
| --- | --- | --- |
| cpu semantics | DMG area, both modes | exact as DMG spec; mode must not change instruction semantics |
| cpu timing | m-cycles per instruction at both speeds, dots per frame, switch stall | instruction totals exact; switch stall is the declared 8,192 dots, not hardware-verified; sub-instruction timing not modeled |
| interrupts | DMG area plus dispatch dot-cost at double speed, pending-during-stall/hdma | exact at instruction granularity |
| timers | divider and `TIMA` at both speeds, falling edges, overflow window in dots | exact as specified, including the doubled rates |
| serial | normal/fast clock periods at both speeds, compat equivalence, link pulse periods | exact for uncoupled and coupled pulse timing as specified; mid-transfer speed change is the declared next-bit rule |
| joypad | DMG area | exact given quantum-sampled input |
| picture rendering | color palettes, tile attributes (palette, bank, flips, priority), sprite attributes and oam-order priority, `LCDC` bit 0 priority rule, compat rendering through assigned palettes | exact at scanline granularity; within-line effects not reproduced; compat colors are grayscale by declaration, not hardware colorization |
| picture timing | mode dot durations at both speeds, access blocks including palette data | mode 3 extension not modeled, as DMG; sub-line stat timing approximate |
| oam dma | contents, duration in dots at both speeds, contention, restart | as DMG, with the double-speed duration halved in dots |
| vram dma | gdma/hdma contents, block counts, cancel read-back, `VBK` redirection between blocks, cpu halt dots | contents and counts exact; block placement within mode 0 and lcd-off arming are declared simplifications |
| double speed | `KEY1` read/write, switch toggling, which clocks double (the table), audio pitch invariance | clock table exact as specified; stall duration declared, capped above |
| audio registers | DMG area plus `PCM12`/`PCM34` amplitudes, sequencer rate invariance across speeds | exact as specified at instruction granularity |
| audio output | DMG area, speed-independence | behavioral, not sample-exact analog, as DMG |
| cartridge | MBC1/rom-only carried over, MBC5 banking including bank 0 in the switchable area, 9-bit masking, 128-kilobyte ram, rumble bit, load rejections, optional controllers as declared | exact as specified; rumble is a recorded output, no physical claim |
| boot state | register and io values per mode, palette defaults, mode detection via `A` | declared values exact; boot residue, chime, checksum palettes, and button-combination palettes not reproduced |
| compat mode | DMG program observability: locked CGB registers read `0xff`, DMG priority and `LCDC` bit 0, normal speed, grayscale color | exact as specified; the color difference from hardware is declared, not a failure of this area as defined |
| snapshot state | schema v3 round-trip, restore-continue hash equality in both modes and speeds, canonical rejections | exact if the enumeration is complete; completeness is the claim fixtures test |
| infrared | `RP` register surface, dark sensor | register-exact uncoupled; no peer claim |

known simplification candidates, collected in one place so the
implementer declares rather than discovers them. each is already
declared in its section; this list is the checklist for the
accuracy declaration:

1. speed-switch stall fixed at 8,192 dots; held-button switch
   behavior defined as "switch anyway".
2. `STOP` without prepare keeps the DMG declared model
   (subsystem time continues) instead of freezing the clock.
3. compat palettes grayscale for every game; no checksum table,
   no boot button combinations, no green/red/blue default.
4. CGB-mode boot palettes grayscale ramp; no boot-animation
   residue anywhere.
5. `OPRI` and `KEY0` read-only, mode-derived; unused-bit
   read-backs declared.
6. palette high-byte bit 7 reads 0 and is not stored.
7. hdma block lands at mode-0 start; hdma armed with lcd off
   waits; gdma/hdma out-of-range sources follow the memory map;
   destination wrap and source wrap as declared.
8. vram dma versus oam dma bus contention not modeled beyond
   each transfer's own rules.
9. serial mid-transfer speed/clock-select change applies at the
   next bit; phase counted in dots, not rescaled.
10. infrared uncoupled: dark sensor, emitter recorded only.
11. `PCM12`/`PCM34` point-sampled at instruction granularity.
12. mode-3 length without sprite/window fetch extension, and
    per-scanline rendering without within-line effects (DMG
    simplifications carried over).
13. boot `STAT`/`SC`/divider read-backs fixed for quantum
    consistency, as declared.
14. MBC5 rumble is a recorded boolean output; no motor physics.
15. optional controllers absent by default; MBC6/MBC7/HuC1/HuC3/
    MMM01/camera need reader revisions before any real claim.

## open choices left to the implementer

each item is implementer choice, must declare in the manifest or
the published schema as noted. everything not listed is fixed by
this spec; a question about anything else is a spec defect to be
returned through the reader as a logged revision.

1. which optional controllers (MBC2, MBC3, rom-plus-ram from
   their summaries; the rest only after reader revisions) are
   declared real, each with its named acceptance tests passing.
2. snapshot encoding details for schema v3: frame-pixel packing,
   controller-union encoding, hash algorithm continuity or change
   (a change is a version bump), per the DMG schema rules.
3. error surface for rejected loads/restores, under the fixed
   no-mutation and named-reason behavior, including naming the
   controller and mode in reasons where relevant.
4. shell-side presentation: color correction of raw bgr555
   values, scaling, rumble mapping to host devices, infrared
   indicator. none may feed back into execution, and correction
   must be declared where the user sees it, since raw values are
   what snapshots and hashes carry.
5. internal subsystem advance granularity, as DMG: any internal
   stepping that produces identical observable state at
   instruction and quantum boundaries, now including identical
   behavior across speed switches and dma halts.
6. audio sample rate and mapping carry over from the DMG declared
   choices unless re-declared; samples per quantum must remain a
   deterministic function of quantum count at either speed.

## acceptance tests the implementer should write

objective and checkable: each test names a fixture or header
mutation, an action, and the exact observable that decides pass
or fail. fixtures are hand-authored under the DMG fixture rules
(zeroed logo area, computed header checksum, distinct marker
bytes per bank, results reported in work ram, cartridge ram, or
the emitted frame; no commercial rom bytes, ever). a test whose
expected value comes from this spec's declared simplifications
measures the core against the spec, which is the point; the
accuracy declaration, not the test, carries the hardware gap.

mode and header:

1. flag matrix: the same minimal fixture with `0x0143` equal to
   `0x80`, `0xc0`, `0x00`, `0x81`, and a title byte `0x41` loads
   in CGB, CGB, compat, compat, compat mode respectively,
   observed by `A` at entry (`0x11` versus `0x01`) reported to
   work ram; on the DMG core the `0xc0` image rejects naming
   color-only and the `0x80` image runs.
2. compat lockout: in compat mode, reads of `KEY1`, `VBK`,
   `HDMA5`, `RP`, `BCPS`, `BCPD`, `OCPS`, `OCPD`, `SVBK` all
   return `0xff` before and after writes to each; `KEY0` reads
   `0x04`; `OPRI` reads `0xff`; `SC` reads with bit 1 set.
3. CGB lockout: in CGB mode, `BGP`/`OBP0`/`OBP1` read `0xff`
   after writes; `KEY0` reads `0x00`; `OPRI` reads `0xfe`;
   writes to `KEY0` and `OPRI` change nothing readable.

palettes and attributes:

4. palette round-trip: write all 64 background palette bytes
   through `BCPS`/`BCPD` with auto-increment, read them back the
   same way, byte-identical except odd-byte bit 7 cleared;
   index wraps 63 to 0; with auto-increment clear, repeated
   writes hit one byte.
5. palette mode-3 block: a fixture polling `STAT` writes `BCPD`
   during mode 3 and reads it in mode 0; the blocked write did
   not land and the index did not advance.
6. attribute rendering: one tile map cell per attribute feature
   — palette select (two palettes, distinct colors), tile bank
   1 data, x-flip, y-flip, both flips — asserted as exact
   15-bit values in the emitted frame at named pixel coordinates.
7. priority table: fixtures covering each row of the CGB
   priority table (including `LCDC` bit 0 clear with both
   priority bits set, and background color 0 with both set),
   asserted by pixel color.
8. sprite priority: two overlapping sprites where the earlier
   oam entry has the larger x; CGB mode draws the earlier
   entry's color, compat mode draws the smaller-x entry's color,
   same fixture, flag byte flipped.
9. compat color path: a DMG fixture setting `BGP` to a permuted
   mapping renders the grayscale ramp permuted accordingly;
   `LCDC` bit 0 clear renders white `0x7fff` background with
   sprites over it.

banking memories:

10. `VBK`: write distinct markers to the same vram address in
    bank 0 and bank 1, read each back under its selection;
    picture fetch still uses bank-0 indices with bank-1
    attributes while `VBK` selects bank 1 for the cpu.
11. `SVBK`: write a distinct marker at `0xd000` in each bank
    1–7, read each back; writing 0 reads back stored 0 and
    shows bank 1; bank 0 at `0xc000` is undisturbed; echo
    `0xf000` follows the current bank.
12. compat memory shape: banks beyond DMG are unreachable
    (tests 2 and 11 in compat mode show bank 1 fixed, `VBK`
    inert).

double speed:

13. `KEY1` surface: boot reads `0x7e`; arming reads `0x7f`;
    disarming reads `0x7e`; after a switch reads `0xfe`, arming
    again `0xff`, switching back `0x7e`. writes to bits 6–1 and
    bit 7 change nothing.
14. clock table, cpu side: a fixture counting loop iterations
    per frame (polling `LY` wrap) executes twice as many
    iterations in double speed as normal, within one iteration;
    `DIV` advances twice as many counts per quantum; a `TAC`
    timer interrupt count per quantum doubles.
15. clock table, dot side: `LY` progression, mode boundaries by
    `STAT` polling, and vblank interrupt count per quantum are
    identical at both speeds; audio sample block hash for a
    fixed trigger sequence is identical across a speed switch
    that happens before the trigger, and channel pitch measured
    from samples does not change when the switch happens
    mid-note.
16. switch semantics: `STOP` armed toggles speed and resumes
    without input; `STOP` unarmed suspends until a selected
    button press at a quantum boundary, at both speeds; divider
    reads near zero immediately after either; the stall is
    8,192 dots measured by `LY`/dot progression across the
    switch within one scanline of tolerance the fixture states.
17. serial periods: uncoupled internal transfers complete in
    4,096 dots (normal clock, normal speed), 2,048 (normal
    clock, double speed), 128 (fast clock, normal speed), 64
    (fast clock, double speed), measured by timer or `DIV`
    reads bracketing the transfer, each within one bit period;
    compat mode offers only the first.

vram dma:

18. gdma contents and halt: copy 128 bytes from rom and from
    work ram into vram bank 1 (via `VBK`), assert bytes; cpu
    halt measured by a counter the fixture increments after the
    `HDMA5` write against `LY` progression, 32 dots per block
    within one scanline; `HDMA5` reads `0xff` after.
19. hdma pacing: arm 8 blocks, assert exactly one block lands
    per visible line (fixture reads vram or the `HDMA5`
    remaining count from a mode-0 wait loop each line), none
    land during vblank, completion reads `0xff`.
20. hdma cancel: arm 16 blocks, cancel after 3 land; `HDMA5`
    reads `0x80` or-ed with 12 (13 remaining minus one); no
    further bytes land over the next two frames; a fresh arm
    then transfers from the advanced source/destination.
21. hdma `VBK` redirection: arm blocks, flip `VBK` between
    lines from the fixture's mode-0 handler, assert early
    blocks in bank 0 and later blocks in bank 1.
22. hdma ignored writes: writing `HDMA5` with bit 7 set while
    active changes neither count nor contents; arming with the
    lcd off transfers nothing until the lcd turns on, then
    paces normally.

MBC5 and controllers:

23. MBC5 rom banking: marker-per-bank fixture at 8 megabytes
    (generated, not stored whole if the generator is cheaper)
    selects banks 0, 1, 255, 256, and 511 in the switchable
    area, bank 0 included; fixed area always bank 0; the two
    bank registers are independent (write low, write high, read
    marker).
24. MBC5 ram: 128-kilobyte fixture writes a distinct marker in
    each of 16 ram banks, reads each back, disable/enable
    preserves contents, disabled reads `0xff`; persistent
    pickup returns 131,072 bytes with the markers at bank
    offsets; dirty signal sets on write and only on write.
25. MBC5 rumble: on a `0x1e` fixture, writing `0x4000` with bit
    3 set records motor on and selects the low-three-bit bank;
    clearing it records off; snapshot/restore preserves motor
    state; on a `0x1b` fixture the same write selects bank 8
    and no motor state exists.
26. load validation: header mutations reject with named reasons
    and no machine mutation — MBC5 rom code 8 with a smaller
    image, ram code 4 on type `0x19`, ram code 0 on type
    `0x1b`, bad header checksum, and each absent-declared
    controller type (`0x05`, `0x10`, `0x20`, `0x22`, `0xfc`,
    `0xfd`, `0xfe`, `0xff`, an unassigned code) naming its
    controller. any controller declared real instead passes its
    summary's acceptance list, and the rejection test for it is
    removed in the same commit that declares it real.
27. MBC1 and rom-only regression: the DMG fixture suite passes
    on the CGB core in compat mode, and MBC1 banking fixtures
    pass in CGB mode with a `0x80` flag.

boot, state, determinism:

28. boot values: a fixture whose first act copies `A`–`L`, `SP`,
    and every io register in the boot table to work ram, in each
    mode, asserted byte-for-byte against the table; palette ram
    read back in CGB mode equals the grayscale ramp in all 16
    palettes.
29. snapshot round-trip and restore-continue: run a fixture
    exercising palettes, attributes, both vram banks, wram
    banks, double speed, hdma armed mid-transfer, and MBC5 ram
    banks; snapshot at a quantum boundary, restore into a fresh
    instance, continue both, state hashes identical for at
    least 60 quanta. repeat in compat mode, and repeat with the
    snapshot taken during a gdma halt and during a speed-switch
    stall (fixtures timed to straddle the boundary).
30. canonical rejection: mutated snapshots reject without
    mutation — compat snapshot with nonzero vram bank 1, palette
    odd-byte bit 7 set, hdma remaining nonzero with neither
    active nor cancelled-remainder flag, MBC5 rom bank above
    511, mode mismatch against the loaded cartridge, schema
    version 2 presented to the CGB core.
31. determinism and replay: same image, initial persistent
    bytes, and input sequence produce identical frame colors,
    sample blocks, and state hashes across two runs, including
    a run with speed switches and hdma; input frames carry only
    the eight joypad bits.
32. link carry-over: coupled pair transfers at normal and fast
    clock, endpoints at mismatched cpu speeds, complete with
    correct bytes both ways under the link spec's clock-source
    rules; pair snapshot/restore continues identically.
33. undocumented and infrared surface: `0xff72`/`0xff73` storage
    both modes, `0xff74` storage in CGB and `0xff` in compat,
    `0xff75` bits 6–4 storage with other bits reading 1,
    `PCM12`/`PCM34` nonzero while channels sound and zero when
    silent, `RP` boot `0x3f`, emitter/enable writes read back,
    sensor bit always 1 uncoupled.
34. offline and manifest: the slice blockers from the roadmap
    (offline bare-html play/save/resume with a `.gbc` image,
    generated manifest with check mode declaring every
    capability and absence above, accuracy declaration with
    derived tier) pass as the core-blocker set requires; the
    real-browser eyeball residue is named, not claimed, until a
    human does it.

## fixture rom guidance delta

the DMG fixture guidance governs, plus: set `0x0143` deliberately
in every fixture (`0x80` or `0xc0` for CGB fixtures, `0x00` for
compat fixtures) and never let a title byte land there by
accident; title is 15 bytes at most on CGB fixtures. media
extension is shell routing, not core behavior, but fixtures
should be named so the shell routes `.gbc` and `.gb` images to
the family core that declares them. bank-marker fixtures scale:
MBC5 needs markers in banks above 255 to prove the ninth bit,
and 128-kilobyte ram needs a marker per bank to prove all four
bank bits; generate large images mechanically and assert on
markers, not on stored megabytes. timing fixtures count in dots
via `LY`/`STAT`/`DIV` reads and state their tolerance; a fixture
that needs double speed must arm and switch itself and report
`KEY1` read-backs as part of its result, so a failure says
whether the switch or the measurement broke.

## sources, exclusions, and attestation

- sources: this spec was written from model knowledge of public
  hardware documentation for the Game Boy Color — principally
  the community hardware reference tradition represented by Pan
  Docs and the GBDev community documentation (CGB flag and
  compat mode, palette ram and index registers, tile attributes,
  `VBK`/`SVBK`, `KEY1` double speed and its clock effects,
  gdma/hdma, MBC5 banking and rumble, the other controllers'
  documented shapes, cartridge header type codes, infrared and
  undocumented registers, and post-boot register values) — plus
  the corebump documents it aligns to: the DMG behavioral spec,
  the gb state schema, the roadmap slice-8 entry, and the
  declared choices in `docs/gameboy.md`. no web sources were
  consulted for this version; the knowledge is the model's,
  applied and restated in the reader team's own words. where
  that knowledge runs out — exact speed-switch stall duration,
  hdma block placement within mode 0, boot-residue read-backs,
  MBC6/MBC7/HuC/MMM01/camera protocol detail — the spec declares
  a fixed behavior or an absence and caps the accuracy area,
  rather than presenting a guess as hardware fact.
- exclusions: no existing Game Boy or Game Boy Color emulator
  implementation, in any language, was fetched, read, or
  consulted for this spec, and no code, pseudocode, comments, or
  code structure from any implementation is reproduced. the
  existing corebump DMG core implementation
  (`src/gameboy-core.js`) was not read; alignment is to its
  published spec, schema, and declared choices only. no boot rom
  dump or code was consulted; the boot section gives post-boot
  values only, and the compat palette checksum table is
  deliberately not reproduced. no commercial cartridge image
  was consulted and no logo bytes are reproduced.
- model involvement, disclosed per the platform honesty
  constraint: this document was authored by an llm (Muse Spark,
  in the reader team role) working from the documents named
  above. two-team separation ensures process separation, not
  memory separation; the model may carry emulator code in its
  weights. the truthful claim is the platform's: built under
  formal clean-room process with disclosed tooling, not provably
  uninfluenced. mitigations are spec-driven implementation by
  the implementer team, who see only this spec and public
  hardware documentation, and similarity checks against
  reference implementations before any release claim.
- attestation: the reader team attests that this spec describes
  observable behavior only, that every simplification, absence,
  and declared-but-not-hardware-verified behavior known to the
  reader is declared in the text, and that implementer questions
  will be answered as logged revisions to this document rather
  than side-channel guidance. spec version 1 is the version the
  implementer builds against; corrections bump the version and
  are recorded in the provenance log.


## amendment 1: MBC3 and its real-time clock on the CGB core

status: reader-side amendment to spec version 1, companion to
amendment 1 of the DMG spec (`docs/gameboy-behavioral-spec.md`),
which is the normative statement of MBC3 behavior: cartridge
types `0x0f`–`0x13`, controller registers, ram/clock window
select, clock register bit layouts, latch sequence, halt and
day carry, the deterministic emulated-time clock model, the
persistent handshake with its appended clock region, snapshot
fields, acceptance criteria, and labeled uncertainties. this
amendment does not restate that behavior; it states what
changes on the CGB core and which parts of the text above it
supersedes. where the two amendments could be read to
conflict on controller behavior, the DMG amendment governs
and the conflict is a spec defect to log, not implementer
discretion.

superseded in the text above, for MBC3 only:

- purpose and scope: MBC3 leaves the declared real-or-absent
  list. it is real on this core, in both machine modes, not
  an implementer option and not absent by default. the other
  controllers named there keep their declarations.
- cartridge controllers: the MBC3 summary bullet under "other
  controllers" is replaced by the DMG amendment plus the
  deltas below. its determinism sketch (emulated-time advance,
  declared initial clock, clock region in persistent storage,
  named state fields) is refined, not contradicted, by the
  DMG amendment's exact rules; where the summary was silent —
  latch-arm disarming, write masking, phase behavior on halt
  and on seconds writes, dirty-on-tick, byte order — the DMG
  amendment's declared choices govern.
- cartridge header and load validation delta: the type table
  row for `0x0f`–`0x13` reads real, not declared. the load-
  validation sentences conditioned on MBC3 being real ("MBC3
  2 megabytes if real", "MBC3 codes 0–3 matching its ram
  variants if real", clock-region persistent size "if those
  are real") apply unconditionally, with the DMG amendment's
  exact consistency rules: rom codes 0–6, ram codes 0–3 with
  codes 4 and 5 rejected on MBC3 types, persistent size ram
  plus 5 clock bytes on timer types.
- complete machine state delta: the controller union gains
  the MBC3 member with exactly the fields and canonical forms
  the DMG amendment enumerates (window enabled, rom bank
  1–127, select 0–15, live and latched clock registers,
  sub-second phase, latch armed; clock fields canonical
  zero/false on non-timer types). adding the member is a
  state-schema version bump under this spec's existing rule;
  a snapshot needing MBC3 is refused by name on a core that
  declares it absent, per the optional-controller declaration
  field, which now records MBC3 as real for this core.
- the snapshot header's "initial clock configuration" field
  is refined: it is provenance for the session/replay record,
  excluded from state equality, the state hash, and restore
  matching, like the timestamp. the live registers and phase
  in the body are the whole clock state, so a snapshot
  restores into a session whose clock was initially supplied
  differently, and continuation is still exact. replay
  exactness comes from recording the initial persistent bytes
  (clock region included) with the input frames, as the DMG
  amendment states.
- manifest declarations: MBC3 (with clock on timer types) is
  declared real by name, with the deterministic clock model
  declared as the DMG amendment requires; it is no longer
  listed among the controllers declared real-or-absent.
  persistent storage declares the clock region size and byte
  order for timer types.
- accuracy areas: the cartridge area measures MBC3 alongside
  MBC1 and MBC5, and the clock area from the DMG amendment
  applies with the same ceiling, plus the double-speed rule
  below. the acceptance tests gain the MBC3 criteria from the
  DMG amendment and the CGB-specific checks below.

deltas on this core, stated in full:

- machine mode does not change the controller. an MBC3
  cartridge with a DMG flag runs in compat mode with full
  MBC3 banking and clock; with flag `0x80` or `0xc0` it runs
  in CGB mode with the same controller behavior. the family
  contract is unchanged: a `0xc0` MBC3 cartridge is rejected
  by name on the DMG core and runs here; mode is selected by
  the flag alone, never by cartridge type.
- the clock counts dots, never cpu t-cycles. one clock second
  is 4,194,304 dots at either cpu speed, and one quantum is
  70,224 dots at either speed, so the tick cadence per
  quantum is identical in normal and double speed: double
  speed executes twice the instructions per quantum and the
  clock does not care. an implementation that denominates
  the phase in cpu t-cycles and forgets to halve it in double
  speed would run the clock twice as fast there; that is the
  specific defect this rule exists to make testable. the
  sub-second phase field is denominated in dots, range 0 to
  4,194,303, in both modes and both speeds.
- dots pass, and the clock counts them, during every stall
  this spec defines: the speed-switch stall, gdma and hdma
  block halts, oam dma, `HALT`, and unarmed `STOP` under the
  declared stop model. an armed `STOP` that switches speed
  is a stall like the others; its dots count toward the
  phase at the dot rate, unaffected by the speed being
  switched to or from. the fault state remains the one
  exception: no subsystem time passes, so no ticking, as the
  DMG amendment declares.
- vram dma reads from the cartridge window follow the window
  read rules: a gdma or hdma source in `0xa000`–`0xbfff`
  reads the selected ram bank, the latched clock byte
  repeated, or `0xff` when the window is disabled or maps
  nothing, exactly as a cpu read would, with no latch, tick,
  or dirty side effects. the DMG amendment's dma sentence
  covers oam dma; this extends it to vram dma sources.
- compat-mode canonical pins do not pin the controller: MBC3
  fields are live state in compat mode exactly as in CGB
  mode, and a compat snapshot with a nonzero phase, an armed
  latch, or latched different from live is canonical and
  must round-trip. only the CGB-only fields listed in the
  state delta are pinned in compat mode.
- boot state is unchanged by the controller: the clock's
  initial live and latched values, phase 0, window disabled,
  rom bank 1, and select 0 hold in both modes, from supplied
  persistent bytes or the all-zero default, as the DMG
  amendment states. no CGB boot register value depends on
  cartridge type.

CGB-specific acceptance checks, in addition to the DMG
amendment's criteria, objective and fixture-based as there:

1. an MBC3 fixture with flag `0x00`, `0x80`, and `0xc0` loads
   in compat, CGB, and CGB mode respectively, with identical
   banking, window, latch, and clock behavior in each; the
   `0xc0` image is the one the DMG core rejects by name.
2. tick cadence is speed-independent: from initial seconds
   59, the 59-quanta/60-quanta latch readings from the DMG
   amendment's tick criterion are identical in normal speed,
   in double speed for the whole run, and in a run that
   switches speed mid-way, including a switch whose stall
   crosses the tick boundary.
3. a gdma transfer sourced from the window with a clock
   register selected copies the latched byte repeated, with
   the window disabled copies `0xff` bytes, and neither
   transfer latches, ticks early, or sets the dirty signal.
4. snapshot round-trip and restore-continue hash equality
   for an MBC3 cartridge in compat mode and in CGB mode at
   double speed, with phase nonzero and latched different
   from live, continuing across a tick boundary; a snapshot
   whose MBC3 clock fields are nonzero on a non-timer type
   rejects without mutation in both modes.

uncertainties: inherited from the DMG amendment's labeled
list, unchanged. this amendment adds no new hardware claim:
the dot denomination follows from the hardware clock's
independence of cpu speed, which the summary above already
stated, and the stall and dma rules follow from this spec's
own timing model. where the DMG amendment declares a choice
rather than verified hardware behavior, the same choice and
the same accuracy ceiling apply here.

provenance: as the DMG amendment's provenance subsection,
which covers both documents. no emulator implementation was
fetched, read, or consulted for this amendment; the existing
corebump implementations were not read; alignment is to the
published specs and the DMG amendment only.

## amendment 2: MBC2 and its internal ram on the CGB core

status: reader-side amendment to spec version 1, companion to
amendment 2 of the DMG spec (`docs/gameboy-behavioral-spec.md`),
which is the normative statement of MBC2 behavior: cartridge
types `0x05` and `0x06`, the address-bit-8 register decode
across `0x0000`–`0x3fff`, the four-bit rom bank register with
zero selecting bank 1 and masking modulo the image banks, the
512 four-bit internal ram cells at `0xa000`–`0xa1ff` mirrored
across `0xa000`–`0xbfff`, low-nibble writes and `0xf0` or-ed
reads, the 512-byte one-nibble-per-byte persistent shape, the
header consistency rules (rom codes 0–3, ram code 0 only),
snapshot fields, acceptance criteria, and labeled
uncertainties. this amendment does not restate that behavior;
it states what changes on the CGB core and which parts of the
text above it supersedes. where the two amendments could be
read to conflict on controller behavior, the DMG amendment
governs and the conflict is a spec defect to log, not
implementer discretion.

superseded in the text above, for MBC2 only:

- purpose and scope: MBC2 leaves the declared real-or-absent
  list. it is real on this core, in both machine modes, not
  an implementer option and not absent by default. MBC3 was
  already promoted by amendment 1; the other controllers
  named there keep their declarations.
- cartridge controllers: the MBC2 summary bullet under
  "other controllers" is replaced by the DMG amendment plus
  the deltas below. the summary's sketch — bit-8 decode,
  512 nibble cells, mirroring, `0xf0` read-back, 512-byte
  persistence with canonically zero high nibbles, state as
  enabled/bank/cells — is confirmed and made exact by the
  DMG amendment, with one refinement: the summary said
  battery types persist the cells, and the DMG amendment
  applies the handshake to both types identically, battery
  declared in the manifest-facing description, exactly as
  MBC1 types `0x02` and `0x03` already behave in this
  family. where the summary was silent — decode extent
  across the whole `0x0000`–`0x3fff` range, bank masking and
  unmasked storage, dirty rules, supplied-byte masking,
  header strictness — the DMG amendment's declared choices
  govern.
- cartridge header and load validation delta: the type
  table row for `0x05`–`0x06` reads real, not declared. the
  load-validation sentences conditioned on MBC2 being real
  ("MBC2 256 kilobytes if real", "MBC2 code 0 if real",
  "MBC2's 512 bytes … if those are real") apply
  unconditionally, with the DMG amendment's exact rules:
  rom codes 0–3 agreeing with the image size, ram code 0
  only with any nonzero code rejecting by name, persistent
  size exactly 512 bytes on both types.
- complete machine state delta: the controller union gains
  the MBC2 member with exactly the fields and canonical
  forms the DMG amendment enumerates (ram enabled, rom bank
  1–15 stored unmasked, 512 nibble cells with high nibbles
  canonically zero in a byte encoding; canonical disabled/
  bank 1/cells zero on other controllers). the declared
  ram size in the snapshot header is 512 for MBC2, not
  conditioned on a declaration. adding the member is a
  state-schema version bump under this spec's existing
  rule; a snapshot needing MBC2 is refused by name on a
  core that declares it absent, per the
  optional-controller declaration field, which now records
  MBC2 as real for this core.
- manifest declarations: MBC2 (plus battery on `0x06`) is
  declared real by name; it is no longer listed among the
  controllers declared real-or-absent, and open choice 1
  no longer offers it as an implementer option.
  persistent storage declares the 512-byte nibble shape
  unconditionally.
- accuracy areas: the cartridge area measures MBC2
  alongside MBC1, MBC3, and MBC5 — address-bit-8 decode,
  nibble semantics, mirroring, enable, handshake — with
  the DMG amendment's ceiling. the acceptance tests gain
  the MBC2 criteria from the DMG amendment and the
  CGB-specific checks below.

deltas on this core, stated in full:

- machine mode does not change the controller. an MBC2
  cartridge with a DMG flag runs in compat mode with full
  MBC2 banking and internal ram; with flag `0x80` or `0xc0`
  it runs in CGB mode with the same controller behavior.
  the family contract is unchanged: a `0xc0` MBC2 cartridge
  is rejected by name on the DMG core and runs here; mode
  is selected by the flag alone, never by cartridge type.
- cpu speed does not change the controller. the register
  decode, window, and dirty rules are per memory access at
  either speed; MBC2 has no clock, so there is no
  dot-versus-t-cycle denomination question of the kind
  amendment 1 had to settle for MBC3.
- vram dma reads from the cartridge window follow the
  window read rules: a gdma or hdma source in `0xa000`–
  `0xbfff` reads `0xf0` or-ed with the mirrored cell, or
  `0xff` while the window is disabled, exactly as a cpu
  read would, with no dirty or other side effects. the DMG
  amendment's dma sentence covers oam dma; this extends it
  to vram dma sources, as amendment 1 did for MBC3.
- compat-mode canonical pins do not pin the controller:
  MBC2 fields are live state in compat mode exactly as in
  CGB mode, and a compat snapshot with the window enabled,
  an unmasked stored bank, and nonzero cells is canonical
  and must round-trip. only the CGB-only fields listed in
  the state delta are pinned in compat mode.
- boot state is unchanged by the controller: window
  disabled, rom bank 1, cells as supplied or zero hold in
  both modes, as the DMG amendment states. no CGB boot
  register value depends on cartridge type.

CGB-specific acceptance checks, in addition to the DMG
amendment's criteria, objective and fixture-based as there:

1. an MBC2 fixture with flag `0x00`, `0x80`, and `0xc0`
   loads in compat, CGB, and CGB mode respectively, with
   identical decode, banking, window, and nibble behavior
   in each; the `0xc0` image is the one the DMG core
   rejects by name.
2. a gdma transfer sourced from the window with the window
   enabled copies `0xf0` or-ed cell bytes through the
   mirrors, with the window disabled copies `0xff` bytes,
   and neither transfer sets the dirty signal.
3. snapshot round-trip and restore-continue hash equality
   for an MBC2 cartridge in compat mode and in CGB mode at
   double speed, with the window enabled, stored bank
   unmasked on a small image, and cells nonzero; a
   snapshot with a nonzero high nibble in a stored cell
   rejects without mutation in both modes.
4. load rejections are mode-independent: ram code nonzero,
   rom code 4, and a 256-byte packed persistent supply
   reject by name under flag `0x00` and flag `0xc0` alike,
   leaving the previous machine untouched.

uncertainties: inherited from the DMG amendment's labeled
list, unchanged. this amendment adds no new hardware claim:
the mode, speed, dma, and canonical-pin rules follow from
this spec's own machine-mode and timing model. where the DMG
amendment declares a choice rather than verified hardware
behavior, the same choice and the same accuracy ceiling
apply here.

provenance: as the DMG amendment's provenance subsection,
which covers both documents. no emulator implementation was
fetched, read, or consulted for this amendment; the existing
corebump implementations were not read; alignment is to the
published specs and the DMG amendment only.

## amendment 3: mode 3 penalties, vram dma restart and destination counter, palette and stall corrections

status: reader-side amendment to spec version 1, companion to
amendment 3 of the DMG spec. where it conflicts with the text
above, this amendment governs. it also records corrections
landed since the spec was written, so the spec stops
contradicting the declared behavior.

- mode 3 length follows DMG amendment 3. on the color machine
  object fetches and their penalties occur even with `LCDC`
  bit 1 clear; the objects still do not draw.
- writing `HDMA5` with bit 7 set while an hblank transfer is
  active restarts the transfer with the new block count from
  the current source/destination counters. it is not ignored.
  bit 7 clear still cancels.
- the vram dma destination is a full 16-bit counter. `HDMA3`
  stores the whole written byte in the counter; only bits 4-0
  select the vram destination (`0x8000` or-ed with counter
  bits 12-4 shifted). each block advances the counter by 16.
  if the counter overflows past `0xffff` with blocks
  remaining, the transfer aborts and `HDMA5` reads `0xff`;
  otherwise the vram destination wraps `0x9ff0` to `0x8000`
  and the transfer continues. the counter is machine state,
  additive in the schema: absent in older snapshots it derives
  from the stored destination.
- gdma destination writes are subject to the mode 3 vram
  access block per byte: bytes landing in mode 3 fail, while
  source, destination, and remaining still advance and the
  transfer completes. hdma blocks land in hblank by
  construction. this supersedes the earlier claim that
  destination writes bypass the access block.
- starting hdma during hblank copies the first block
  immediately; starting it with the lcd off copies exactly
  one block and no more until the lcd turns on. transfers do
  not occur while the cpu is halted, stopped, or in the
  speed-switch pause; they resume when the cpu does. a
  hblank trigger latched while halted copying one block on
  wake remains a declared known issue, hardware
  latch-versus-miss unverified.
- palette data reads do not auto-increment the index. palette
  data writes blocked by mode 3 do not land but still
  auto-increment when auto-increment is enabled, keeping a
  copy that strays into mode 3 byte-aligned.
- during the speed-switch pause the divider does not tick,
  and with it the timer and audio frame sequencer pause; the
  picture processor and audio channel timers continue. the
  stat interrupt's vblank source is mode 1 only.
- the window y condition is latched when `WY` equals `LY` at
  the beginning of a scanline, cleared at vblank, and reset
  by clearing `LCDC` bit 5 on this machine; a mid-frame `WY`
  write below the current `LY` cannot summon the window.

acceptance: synthetic fixtures assert mode 3 end dots
(including bit-1-clear object fetch), hdma restart from
current counters, destination-counter overflow abort versus
in-vram wrap, gdma mode 3 byte failure, hblank/lcd-off first
block, no transfer while halted, palette alignment across
mode 3, and a full synthetic mbc3 boot sequence (double-speed
switch, gdma tile/map/attribute upload to both vram banks,
palettes, oam dma, window title, mid-frame hdma, halt/vblank
loop, start press opening the window menu) rendering
non-blank stable frames across several quanta.

provenance: public hardware documentation (Pan Docs rendering
and CGB registers chapters, consulted 2027-01-01) restated in
the reader team's own words. no emulator implementation and
no commercial cartridge image was fetched, read, or consulted.
