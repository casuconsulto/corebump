# snes (ntsc) behavioral spec

spec version: 1
status: reader-side behavioral spec for corebump slice 7
system: Super Nintendo Entertainment System, ntsc model only
eventual implementation language: javascript (this document is not code)

## purpose and scope

this document describes the observable behavior of an ntsc snes
completely enough to implement a deterministic core from this document
plus the corebump platform spec (`~/workspace/specs/corebump.md`),
without consulting any existing emulator implementation. it describes
the main cpu, the picture processor, dma and hdma, the audio subsystem
(spc700 cpu plus s-dsp), the memory map, cartridge header formats and
detection, persistent sram, joypads, timing, boot/reset state, the
complete machine state a snapshot must carry, accuracy areas, and
fixture requirements. it does not describe code structure.

where this spec gives a table, a constant, or a rule, that table,
constant, or rule is normative for slice 7: two implementers of this
spec build the same machine, and the acceptance tests assert against
this spec. where the reader's knowledge of the hardware is uncertain,
the item is marked a spec gap or a declared choice and the accuracy
area it caps is named. a disagreement between this spec and real
hardware is a spec bug, fixed here first, never silently patched in
code.

in scope, base machine first:

- the main cpu: the 65c816 (65816) in both native and emulation
  modes, full official opcode set, all addressing modes, 8/16-bit
  register width switching, interrupts (nmi, irq, reset, brk, cop,
  abort declared absent), stack, block moves, wait/stop.
- the ppu: registers `$2100`-`$213f`, vram, oam, cgram, background
  modes 0-7 at the declared fidelity below, sprites, windows, color
  math, mosaic, hires and interlace at declared fidelity, scroll and
  mode 7 affine transform.
- dma on 8 channels (general dma and hdma, direct and indirect).
- the audio subsystem: spc700 cpu executing uploaded code, its timers
  and i/o ports, and the s-dsp (8 voices, brr samples, adsr/gain
  envelopes, echo, noise, pitch modulation) at declared fidelity.
  the boot rom (ipl) is not reproduced as bytes; its observable
  upload protocol is reproduced behaviorally (see audio).
- the memory map: 128 kb wram, cartridge rom in lorom, hirom, and
  exhirom mappings, cartridge sram with the platform
  persistent-storage handshake, memory-mapped registers, access-speed
  timing classes.
- cartridge internal-header parsing and detection for lorom / hirom /
  exhirom, with unsupported or ambiguous headers refused by name.
- two standard joypads: auto-read and manual serial read.
- one declared timing model, deterministic execution, snapshot state,
  input declaration, accuracy areas, and a hand-authored fixture path.

out of scope, and the core must declare these absences rather than
silently approximating them:

- pal timing and every non-ntsc variant. a cartridge whose header
  declares a pal region is refused by name (see cartridge format);
  there is no pal mode to fall back to.
- every cartridge enhancement chip, as optional capabilities declared
  absent until a later slice makes one real: super fx (gsu-1/gsu-2),
  sa-1, dsp-1/dsp-2/dsp-3/dsp-4, cx4, s-dd1, spc7110, obc1,
  st010/st011/st018, s-rtc, and any other coprocessor a header
  declares. a cartridge declaring one is refused at load by chip
  name (see cartridge format); it is never run as if the chip were
  absent or as if it were a plain rom.
- bs-x / satellaview, sufami turbo, super game boy, super scope,
  mouse, multitap, justifier and other specialized peripherals, and
  the expansion port. two standard joypads only.
- cycle-level bus behavior inside an instruction: the exact master
  cycle on which each read or write lands, open-bus decay and
  last-value behavior, ppu register access corruption during active
  display beyond the declared rules, cpu/ppu/dma bus contention
  detail, and analogous electrical detail. the timing model below
  states what is claimed instead, and the accuracy declaration must
  repeat the limit.
- analog video and audio behavior: ntsc encoding, exact rgb output
  levels, dac nonlinearity, and analog filter response. the core
  emits 15-bit color values expanded by a declared rule and
  declared-approximation samples (see ppu output and audio output).
- the spc700 ipl boot rom as bytes, and any behavior that depends on
  executing it as code (see audio for the behavioral substitute and
  its cap).

## notation and timing units

- prose values are decimal unless prefixed with `$` (hexadecimal,
  the snes convention) or `0x`. cpu addresses are written
  `$bb:aaaa` style: bank byte, colon, 16-bit offset; a bare `$aaaa`
  means an offset in a bank the context names. bit numbering is
  bit 7 = most significant in a byte, bit 15 in a word. `a:b` after a
  register means bits a down to b inclusive.
- register names (`A`, `X`, `Y`, `S`, `D`, `P`, `PC`, `PBR`, `DBR`),
  flag names (`N`, `V`, `M`, `X`, `D`, `I`, `Z`, `C`, `E`),
  instruction mnemonics (`LDA`, `JML`), and chip/mapper names are
  proper names and keep their conventional casing; everything else
  in this document is lowercase.
- the ntsc master clock is 21.477272 mhz. one master cycle is the
  smallest timing unit in this spec. the ppu produces 262 scanlines
  per frame, 1,364 master cycles per scanline, for a frame of
  357,368 master cycles (about 60.1 frames per second). visible
  lines are 0-223 (224 lines), or 0-238 (239 lines) with overscan
  set; the remaining lines are vertical blank. the exact line on
  which vblank starts is therefore 224 or 239, selected by the
  overscan bit (see ppu registers).
- cpu memory accesses cost master cycles by access-speed class:
  fast = 6, slow = 8, extra-slow = 12 (see memory map for which
  addresses are which class). a cpu cycle in instruction timing
  tables is one access; most accesses are slow, so the cpu runs at
  roughly 2.68 mhz against slow memory and 3.58 mhz against fast
  rom. instruction cycle counts in this spec are access counts;
  master-cycle cost is the sum over the instruction's accesses of
  each access's class. the declared simplification is that an
  instruction's accesses are charged as: opcode fetch at the speed
  of the program bank address, operand and data accesses at the
  speed of their effective addresses, internal cycles (no access)
  at slow (8). where an instruction's accesses cannot be separated
  that way from the tables given, all its cycles are charged at the
  opcode-fetch speed. this is a model, and it caps cpu-timing.
- the spc700 clock is 1.024 mhz (master / 21, approximately; the
  declared ratio is exactly 21 master cycles per spc700 cycle, and
  no part of this spec depends on the decimal). the s-dsp produces
  one stereo sample pair per 32 spc700 cycles, a 32 khz sample rate
  under the declared ratio.
- arithmetic wraps modulo the register width unless a flag rule says
  what was carried out. `PC` wraps modulo 65,536 inside its bank;
  incrementing past `$ffff` does not carry into `PBR` except where an
  instruction definition says so.

## timing model and quantum

recommendation, stated as the definition for slice 7:

- one quantum is one video frame: 262 scanlines, 357,368 master
  cycles, from the start of scanline 0 through the end of scanline
  261. the core advances logical time only when the shell runs a
  quantum; it never reads a wall clock. host pacing, speed
  multipliers, and pause are shell concerns.
- execution is instruction-granular against a master-cycle counter:
  the core executes whole units — a cpu instruction, an interrupt
  dispatch, a dma transfer, an hdma transfer burst, an auto-joypad
  read — each advancing master time by its declared cost, until the
  frame's master-cycle total is reached or passed. a unit that
  straddles the quantum boundary completes whole; the overshoot
  master cycles are carried into the next quantum as a starting
  phase offset. the snapshot state therefore includes scanline,
  master cycle within the scanline, and the carried phase, and a
  quantum boundary sits within one unit's cost of scanline 0, not
  necessarily exactly on it. this is the declared model; it is
  deterministic and replay-exact.
- within a quantum, observable ordering is at unit boundaries: a
  unit's reads and writes take effect as a unit at the start of its
  master-cycle span, then time advances by the unit's cost, applying
  every scheduled event whose time falls inside the span, in
  scheduled order. scheduled events are: scanline transitions (with
  hdma transfer for the ending line, sprite range/time-over flag
  finalization, and rendering of the line that just became fixed —
  see ppu), vblank start (nmi assertion if enabled, auto-joypad
  read start), vblank end, h/v irq assertion points, spc700 timer
  ticks, and s-dsp sample production. a register write therefore
  lands up to one instruction earlier, relative to scanline
  position, than on hardware. this is the central declared
  simplification of the timing model; it caps the cpu-timing,
  ppu-timing, dma-timing, and interrupt areas.
- the spc700 runs interleaved with the main cpu at the declared
  ratio: as master time advances, spc700 instructions execute whole
  whenever accumulated master time covers their cost (21 master
  cycles per spc700 cycle, carried remainder in state). port writes
  between the cpus take effect at unit boundaries in scheduled
  order; there is no finer interleave. this caps audio timing areas
  and the cpu/audio synchronization behavior games use for upload
  handshakes — the handshake still works because both sides poll,
  but exact poll counts differ from hardware.
- input is sampled once per quantum: each quantum receives one input
  frame (the declared subset below), held constant for the whole
  quantum. a press present in no input frame is never observed.
  auto-read and manual serial reads within the quantum operate
  normally against that held frame.
- the video frame emitted for a quantum is the image rendered during
  that quantum (see ppu for exactly when each scanline's pixels are
  fixed, and for the width/height rules). the audio emitted is the
  sample block for that quantum at 32 khz stereo (see audio).
- determinism statement: given the same cartridge image, the same
  initial persistent bytes, the same declared configuration, and the
  same sequence of input frames, the machine state at every quantum
  boundary, every emitted frame, and every emitted sample block are
  identical across runs and across hosts. no wall clock, no unseeded
  randomness, no host floating-point dependence in state evolution:
  mixing arithmetic that feeds only emitted samples may use floating
  point if the sample values are quantized deterministically (see
  audio), but no float result may feed back into machine state.
- reset is an input where the platform requires it, not a core
  operation outside the quantum stream: a reset event takes effect
  at a quantum boundary and is recorded in the input/event log like
  any other input, so replay reproduces it. power-on is construction
  of a fresh machine from the declared power-on state. the snes
  reset button resets the main cpu and ppu registers as specified
  below; it does not reset the spc700 (see reset state).

## cpu: 65816

### registers, flags, and modes

- `A`: accumulator, 16 bits. with the `M` flag set, accumulator and
  memory operations are 8-bit and operate on the low byte; the high
  byte (sometimes called `B`) is preserved by 8-bit operations
  except `XBA`, which swaps the bytes. with `M` clear, operations
  are 16-bit.
- `X`, `Y`: index registers, 16 bits. with the `X` flag set they are
  8-bit: the high bytes are forced to zero when the flag is set
  (by `SEP`, `PLP`, `RTI`, or entering emulation mode) and stay zero
  while it is set.
- `S`: stack pointer, 16 bits in native mode. in emulation mode the
  high byte is forced to `$01` and stack operations wrap inside
  page 1.
- `D`: direct page register, 16 bits. direct-page addressing adds
  the operand byte to `D` (in bank 0). in emulation mode with
  `D` low byte zero, direct-page accesses wrap inside the page;
  otherwise they carry into the next page. in native mode they
  always carry.
- `PBR`: program bank register (8 bits); instruction fetches are
  from `PBR:PC`. `DBR`: data bank register (8 bits); most data
  accesses are from `DBR` plus the effective offset, except
  direct-page and stack accesses (bank 0), long addressing (bank
  from the operand or pointer), and the exceptions named per
  instruction.
- `PC`: 16-bit program counter within `PBR`.
- `P`: status flags `N V M X D I Z C` (bits 7-0). `M` and `X` are
  the width flags above; in emulation mode bits 5 and 4 read as the
  6502 `B` and unused bits when pushed (see interrupts), and the
  width flags are forced set. `D` selects decimal arithmetic for
  `ADC`/`SBC` (real decimal mode, unlike the nes). `I` masks irq.
- `E`: emulation flag, not part of `P`, exchanged with `C` by `XCE`.
  power-on and reset set `E` = 1. setting `E` forces `M` = `X` = 1,
  `S` high byte `$01`, and zeroes `X`/`Y` high bytes. clearing `E`
  (native mode) leaves widths as they are until `REP`/`SEP` change
  them; the usual sequence is `CLC` then `XCE`, then `REP` to widen.

### addressing modes

operand sizes: immediate operands are 1 byte when the relevant width
flag is set, 2 bytes when clear (for `REP`/`SEP`/`PEA`/`PER` and
branch-long always as stated). modes, with effective-address rules:

- implied / accumulator: no operand, or `A` itself.
- immediate `#`: operand bytes follow the opcode in `PBR`.
- direct page `d`: address `$00:(D + operand)`, wrap rule above.
- direct page indexed `d,x` / `d,y`: `$00:(D + operand + index)`,
  same wrap rule; index is the full register in native mode with
  `X` flag clear, else its low byte.
- absolute `a`: address `DBR:operand16`, except jumps/branches use
  `PBR`. absolute indexed `a,x` / `a,y`: offset plus index, wraps
  inside the bank (no carry into bank).
- absolute long `al`: 24-bit operand address. long indexed `al,x`:
  24-bit address plus `X`, carries across banks.
- direct indirect `(d)`: 16-bit pointer read from `$00:(D+operand)`
  (and the next byte, with the direct-page wrap rule), data at
  `DBR:pointer`.
- direct indexed indirect `(d,x)`: pointer read from
  `$00:(D+operand+X)`, data at `DBR:pointer`.
- direct indirect indexed `(d),y`: pointer as `(d)`, data at
  `DBR:(pointer+Y)`, offset wraps inside the bank.
- direct indirect long `[d]`: 24-bit pointer from direct page, data
  at that 24-bit address. `[d],y`: pointer plus `Y` as a 24-bit sum,
  carries across banks.
- stack relative `sr`: address `$00:(S + operand)`, no wrap (16-bit
  sum in bank 0). stack relative indirect indexed `(sr),y`: 16-bit
  pointer from `$00:(S+operand)`, data at `DBR:(pointer+Y)`.
- absolute indirect `(a)`: only for jumps; 16-bit pointer from bank
  0 at operand (not `PBR`), target offset in `PBR` — except
  `JML [a]`, whose 24-bit pointer is in bank 0 and sets `PBR` too.
  absolute indexed indirect `(a,x)`: pointer from `PBR:(operand+X)`.
- relative `r`: signed 8-bit branch offset from the next instruction,
  same bank. relative long `rl`: signed 16-bit, same bank.
- block move: two operand bytes, destination bank then source bank
  (operand order in the instruction stream is destination first).

16-bit memory operands are little-endian: low byte at the effective
address, high byte at effective address + 1, where +1 carries across
a bank boundary only for long addressing modes; for bank-relative
modes the high byte wraps to offset `$0000` of the same bank. this
wrap rule is declared; the hardware behavior at bank edges for some
modes is a spec gap (see spec gaps) and the rule above is what the
implementer builds.

### instruction semantics

the full official opcode set is in scope; there are no unofficial
opcodes to fault on (every byte value is a defined instruction,
including `WDM`, which is a two-byte nop: opcode plus one operand
byte, no other effect). semantics by group; flag effects are the
65816 conventions, stated here where they are not obvious from the
mnemonic:

- loads/stores/transfers: `LDA LDX LDY STA STX STY STZ`, transfers
  `TAX TAY TXA TYA TSX TXS TXY TYX TCD TDC TCS TSC`. loads and
  register transfers set `N`/`Z` by the width moved, except transfers
  to `S` (`TXS`, `TCS`) which set no flags. `TDC`/`TSC` always move
  16 bits and set `N`/`Z` on the 16-bit value. `STZ` stores zero at
  accumulator width.
- arithmetic: `ADC SBC` honor `D` (decimal) and width, set
  `N V Z C`; in decimal mode the result and `C` are decimal-correct,
  `N`/`V`/`Z` follow the 65c02-family rules (declared: computed from
  the pre-adjust binary result for `V`, from the adjusted result for
  `N`/`Z`; exact decimal flag corners are a spec gap). `CMP CPX CPY`
  subtract without borrow-in, set `N Z C`. `INC DEC INX INY DEX DEY`
  set `N Z`. `BIT` sets `Z` from `A AND operand`, and for memory
  forms `N`/`V` from operand bits 7/6 (8-bit) or 15/14 (16-bit);
  immediate `BIT` sets only `Z`.
- logic/shifts: `AND ORA EOR` set `N Z`. `ASL LSR ROL ROR` set
  `N Z C` at the operand width. `TRB`/`TSB` test `A AND memory` for
  `Z`, then clear/set the memory bits that are set in `A`.
- branches: `BPL BMI BVC BVS BCC BCS BNE BEQ BRA BRL`. taken branch
  adds the offset; no flag effects.
- jumps/calls: `JMP` (absolute, `(a)`, `(a,x)`), `JML` (long,
  `[a]`), `JSR` (absolute, `(a,x)`), `JSL` (long), `RTS`, `RTL`,
  `RTI`. `JSR` pushes the address of its last operand byte (return
  minus one); `JSL` pushes `PBR` then that address; `RTL` pulls
  address then `PBR` and adds one; `RTS` pulls and adds one.
- stack: `PHA PHX PHY PHP PHB PHD PHK PLA PLX PLY PLP PLB PLD`.
  pushes/pulls are at register width except `PHP`/`PLP` (one byte),
  `PHB`/`PLB` (one byte, `DBR`), `PHK` (one byte, `PBR`), `PHD`/`PLD`
  (two bytes, `D`; `PLD` sets `N Z`). `PLP` restores flags; in
  emulation mode `M`/`X` stay forced set. pulls set `N Z` (except
  `PLP`, `PLB` sets `N Z` on the byte).
- flag/control: `CLC SEC CLI SEI CLD SED CLV`, `REP`/`SEP` (clear/set
  `P` bits from an 8-bit immediate; in emulation mode `M`/`X` bits
  are ignored), `XCE` (exchange `C` and `E`, with the mode-entry
  effects above), `XBA` (swap `A` bytes, set `N Z` on the new low
  byte), `NOP`, `WDM`, `WAI` (halt until an interrupt is pending:
  execution stops advancing instructions but time, ppu, dma, and
  audio continue; an nmi or an irq — even with `I` set — wakes it;
  if `I` is clear the interrupt is then taken, else execution
  resumes at the next instruction), `STP` (halt until reset; time
  and ppu continue, no interrupt wakes it).
- block moves `MVN`/`MVP`: copy `A + 1` bytes from source bank:`X`
  to destination bank:`Y`, incrementing (`MVN`) or decrementing
  (`MVP`) `X`/`Y` and decrementing `A` per byte, `DBR` set to the
  destination bank. the instruction is interruptible between bytes
  on hardware; declared model: the whole move is one unit (see
  declared simplifications), costing 7 cycles per byte moved.
- `PEA` pushes a 16-bit immediate; `PEI` pushes the 16-bit word at a
  direct-page address; `PER` pushes `PC` after the instruction plus
  the signed 16-bit operand.
- `BRK` and `COP`: software interrupts, see below. each has a
  signature byte after the opcode that is skipped (return address
  is opcode + 2).

### opcode table

rows are the high nibble, columns the low nibble. mode abbreviations
as above; `#` immediate width follows the relevant flag.

```
     x0       x1        x2        x3         x4       x5        x6        x7        x8      x9        xa       xb       xc        xd        xe        xf
0x   BRK      ORA d,x   COP       ORA sr    TSB d    ORA d     ASL d     ORA [d]   PHP     ORA #     ASL A     PHD      TSB a     ORA a     ASL a     ORA al
1x   BPL r    ORA (d),y ORA (d)   ORA (sr),y TRB d   ORA d,x   ASL d,x   ORA [d],y CLC     ORA a,y   INC A     TCS      TRB a     ORA a,x   ASL a,x   ORA al,x
2x   JSR a    AND (d,x) JSR al    AND sr    BIT d    AND d     ROL d     AND [d]   PLP     AND #     ROL A     PLD      BIT a     AND a     ROL a     AND al
3x   BMI r    AND (d),y AND (d)   AND (sr),y BIT d,x AND d,x   ROL d,x   AND [d],y SEC     AND a,y   DEC A     TSC      BIT a,x   AND a,x   ROL a,x   AND al,x
4x   RTI      EOR (d,x) WDM       EOR sr    MVP      EOR d     LSR d     EOR [d]   PHA     EOR #     LSR A     PHK      JMP a     EOR a     LSR a     EOR al
5x   BVC r    EOR (d),y EOR (d)   EOR (sr),y MVN     EOR d,x   LSR d,x   EOR [d],y CLI     EOR a,y   PHY      TCD      JMP al    EOR a,x   LSR a,x   EOR al,x
6x   RTS      ADC (d,x) PER       ADC sr    STZ d    ADC d     ROR d     ADC [d]   PLA     ADC #     ROR A     RTL      JMP (a)   ADC a     ROR a     ADC al
7x   BVS r    ADC (d),y ADC (d)   ADC (sr),y STZ d,x ADC d,x   ROR d,x   ADC [d],y SEI     ADC a,y   PLY      TDC      JMP (a,x) ADC a,x   ROR a,x   ADC al,x
8x   BRA r    STA (d,x) BRL rl    STA sr    STY d    STA d     STX d     STA [d]   DEY     BIT #     TXA       PHB      STY a     STA a     STX a     STA al
9x   BCC r    STA (d),y STA (d)   STA (sr),y STY d,x STA d,x   STX d,y   STA [d],y TYA     STA a,y   TXS       TXY      STZ a     STA a,x   STZ a,x   STA al,x
ax   LDY #    LDA (d,x) LDX #     LDA sr    LDY d    LDA d     LDX d     LDA [d]   TAY     LDA #     TAX       PLB      LDY a     LDA a     LDX a     LDA al
bx   BCS r    LDA (d),y LDA (d)   LDA (sr),y LDY d,x LDA d,x   LDX d,y   LDA [d],y CLV     LDA a,y   TSX       TYX      LDY a,x   LDA a,x   LDX a,y   LDA al,x
cx   CPY #    CMP (d,x) REP #     CMP sr    CPY d    CMP d     DEC d     CMP [d]   INY     CMP #     DEX       WAI      CPY a     CMP a     DEC a     CMP al
dx   BNE r    CMP (d),y CMP (d)   CMP (sr),y PEI d   CMP d,x   DEC d,x   CMP [d],y CLD     CMP a,y   PHX       STP      JML [a]   CMP a,x   DEC a,x   CMP al,x
ex   CPX #    SBC (d,x) SEP #     SBC sr    CPX d    SBC d     INC d     SBC [d]   INX     SBC #     NOP       XBA       CPX a     SBC a     INC a     SBC al
fx   BEQ r    SBC (d),y SBC (d)   SBC (sr),y PEA #16  SBC d,x   INC d,x   SBC [d],y SED     SBC a,y   PLX       XCE       JSR (a,x) SBC a,x   INC a,x   SBC al,x
```

note `JSR al` (opcode `$22`) is `JSL`, and `JMP al` (opcode `$5c`)
is `JML`; the table spells the mode, the semantics above spell the
long forms. `PEA #16` always takes a 16-bit immediate.

### cycle counts (declared model)

base access counts by mode for read-type instructions (`LDA`, logic,
`ADC`, `CMP`, `BIT` memory forms) at 8-bit width; adjustments follow.
this table is normative for slice 7 even where a specific opcode's
hardware count differs by a cycle; those differences are known
failures of cpu-timing, listed there, not implementer discretion.

- immediate 2; direct 3; direct indexed 4; absolute 4; absolute
  indexed 4 (+1 if the index crosses a page); absolute long 5;
  long indexed 5; `(d)` 5; `(d,x)` 6; `(d),y` 5 (+1 page cross);
  `[d]` 6; `[d],y` 6 (+1 page cross of the 24-bit sum);
  `sr` 4; `(sr),y` 7.
- 16-bit width (`M` clear for accumulator ops, `X` clear for index
  ops) adds 1 access for the second byte on memory and immediate
  forms. direct-page modes add 1 if `D` low byte is nonzero.
  emulation mode with `D` low byte zero uses the wrap rule and no
  extra access.
- stores: same base as reads, except absolute indexed and `(d),y`
  and `[d],y` always take the +1 (no page-cross condition), and
  `STA sr` 4, `STA (sr),y` 7. read-modify-write (`ASL` etc. memory
  forms, `INC`/`DEC` memory, `TRB`/`TSB`): direct 5, direct indexed
  6, absolute 6, absolute indexed 7, plus width and `D` adjustments.
- branches: 2, +1 if taken, +1 more if taken across a page in
  emulation mode only. `BRA` 3 (+ page rule in emulation). `BRL` 4.
- implied/transfer/flag ops: 2. `XBA` 3. `REP`/`SEP` 3. `WAI`/`STP`
  3 plus halted time. pushes: `PHA`/`PHX`/`PHY` 3 (+1 if 16-bit),
  `PHP`/`PHB`/`PHK` 3, `PHD` 4, `PEA`/`PER` 5, `PEI` 6 (+1 if `D`
  low nonzero). pulls: `PLA`/`PLX`/`PLY` 4 (+1 if 16-bit), `PLP`/
  `PLB` 4, `PLD` 5.
- jumps/calls/returns: `JMP a` 3, `JMP al`/`JML` 4, `JMP (a)` 5,
  `JMP (a,x)` 6, `JML [a]` 6, `JSR a` 6, `JSR (a,x)` 8, `JSL` 8,
  `RTS` 6, `RTL` 6, `RTI` 6 native / 6 emulation, `BRK`/`COP` 7
  native / 7 emulation (declared; hardware differs by mode by a
  cycle in some references — spec gap).
- block moves: 7 per byte. interrupt dispatch (nmi/irq): 7 accesses
  charged as internal cycles at slow speed, plus vector fetch.
  reset sequence: 7 accesses, charged into the quantum in which the
  reset event lands (power-on charges none).

### interrupts and vectors

vectors are 16-bit offsets in bank 0; dispatch sets `PBR` = 0.

- native mode: cop `$ffe4`, brk `$ffe6`, abort `$ffe8` (absent),
  nmi `$ffea`, irq `$ffee`.
- emulation mode: cop `$fff4`, abort `$fff8` (absent), nmi `$fffa`,
  reset `$fffc`, irq/brk `$fffe`.
- nmi: edge-triggered from vblank start when enabled in `$4200`
  bit 7; enabling nmi while already in vblank asserts it
  immediately (declared rule, matching the usual documented
  behavior). reading `$4210` clears the nmi-pending flag (see cpu
  registers). nmi is not maskable by `I`.
- irq: level-triggered from the h/v timer (`$4200` bits 5-4) and,
  in later slices only, enhancement chips (absent here, so the
  timer is the only irq source). masked by `I`. reading `$4211`
  acknowledges the timer irq.
- dispatch: native mode pushes `PBR`, `PC` high, `PC` low, `P`;
  emulation mode pushes `PC` high, `PC` low, `P` with bit 5 set and
  bit 4 set for `BRK`, clear for irq/nmi. then `I` = 1, `D` = 0,
  `PC` from the vector, `PBR` = 0. `BRK`/`COP` push the address
  after the signature byte. polling is at instruction boundaries
  only: an interrupt pending at a boundary is taken before the next
  instruction; nmi wins over irq at the same boundary. the
  one-instruction delays after `CLI`/`SEI`/`PLP`/`RTI` and interrupt
  hijacking of `BRK` are not modeled (declared simplification).
- reset: `E` = 1 (with mode-entry effects), `I` = 1, `D` = 0,
  `PBR` = `DBR` = 0, `PC` from the emulation reset vector, `S`
  decremented by 3 in page 1 (declared; the pushed bytes are not
  written). other registers unchanged by reset (see reset state for
  the full machine rule). abort does not exist: no source asserts
  it, and its vector is never taken.

## memory map

the cpu address space is 256 banks of 64 kb. wram is 128 kb at
banks `$7e`-`$7f`. the map below is for the base machine; cartridge
rom/sram placement depends on the mapping (lorom/hirom/exhirom, see
cartridge format), and enhancement-chip address ranges do not exist
because those cartridges are refused.

- banks `$00`-`$3f` and `$80`-`$bf`, offsets:
  - `$0000`-`$1fff`: wram mirror (first 8 kb of wram). slow.
  - `$2000`-`$20ff`: unmapped. reads return 0, writes ignored
    (declared open-bus substitute). slow.
  - `$2100`-`$213f`: ppu registers (see ppu). slow.
  - `$2140`-`$2143`: audio ports apuio0-3 (see audio). slow.
  - `$2144`-`$217f`: unmapped, as above.
  - `$2180`-`$2183`: wram access port: `$2180` reads/writes wram at
    the 17-bit address in `$2181`-`$2183` (low, mid, high bit 0),
    auto-incrementing after each `$2180` access, wrapping at
    128 kb. writes to `$2181`-`$2183` set the address bytes; reads
    of `$2181`-`$2183` return 0 (declared). slow.
  - `$2184`-`$3fff`: unmapped.
  - `$4000`-`$4015`: unmapped except `$4016`/`$4017` joypad serial
    (see joypads). extra-slow (12 master cycles) for the whole
    `$4000`-`$41ff` range.
  - `$4200`-`$421f`: cpu registers (see below). slow.
  - `$4220`-`$42ff`: unmapped.
  - `$4300`-`$437f`: dma channel registers, 8 channels x 16 bytes
    (see dma). slow.
  - `$4380`-`$5fff`: unmapped.
  - `$6000`-`$7fff`: cartridge area: sram in lorom mapping (see
    cartridge format), expansion area otherwise. slow.
  - `$8000`-`$ffff`: cartridge rom. speed: slow in banks
    `$00`-`$3f`; in banks `$80`-`$bf`, fast if the fastrom bit
    (`$420d` bit 0) is set, else slow.
- banks `$40`-`$7d`: cartridge rom across the full 64 kb in hirom
  mapping; in lorom mapping, rom in the upper half mirrors and sram
  may appear in the lower half of some banks (see cartridge
  format). slow in `$40`-`$7d` regardless of fastrom (declared
  simplification of the speed map; known failure).
- banks `$7e`-`$7f`: wram, full 64 kb each. slow.
- banks `$c0`-`$ff`: cartridge rom, full 64 kb. fast if fastrom bit
  set, else slow.
- writes to rom space are ignored (no mapper registers exist in the
  base machine; a write that would reach an enhancement chip never
  happens because those cartridges are refused). reads of write-only
  registers return 0. reads of unmapped space return 0. this
  zero-instead-of-open-bus rule is a declared simplification capping
  cpu-semantics; programs that read open bus deliberately (a known
  copy-protection and timing trick) will misbehave, and that is a
  named known failure, not a surprise.

### cpu registers `$4200`-`$421f`

write-only unless stated:

- `$4200` nmitimen: bit 7 nmi enable, bit 5 v-irq enable, bit 4
  h-irq enable (both set = hv-irq), bit 0 auto-joypad-read enable.
  other bits ignored.
- `$4201` wrio: programmable i/o port output latch. stored; bit 7
  is the joypad port 2 latch line on hardware — declared: stored
  only, no peripheral effect (no latch-sensitive device exists in
  slice 7). read back via `$4213`.
- `$4202` wrmpya: multiplicand. `$4203` wrmpyb: multiplier; writing
  it starts an 8x8 unsigned multiply, result in `$4216`/`$4217`
  (low/high) after 8 cpu cycles. declared model: the result is
  computed at write time but reads of `$4216`/`$4217` return the
  previous result until 8 slow accesses' worth of master time has
  passed; the busy deadline is machine state.
- `$4204`/`$4205` wrdivl/h: 16-bit dividend. `$4206` wrdivb:
  divisor; writing starts a 16/8 unsigned divide: quotient in
  `$4214`/`$4215`, remainder in `$4216`/`$4217`, ready after 16 cpu
  cycles (same declared busy model). division by zero: quotient
  `$ffff`, remainder = dividend (declared; matches documented
  behavior).
- `$4207`/`$4208` htime low/high: h-irq position, 9 bits, in dots
  (0-339 declared range; values above 339 never fire — declared
  model of the dot counter, see ppu timing). `$4209`/`$420a` vtime:
  v-irq line, 9 bits.
- `$420b` mdmaen: write starts general dma on channels whose bits
  are set, lowest channel first (see dma). reads return 0.
- `$420c` hdmaen: hdma channel enable bits, latched for the frame
  (see dma).
- `$420d` memsel: bit 0 fastrom enable.
- `$4210` rdnmi (read): bit 7 = nmi pending flag (set at vblank
  start regardless of enable; cleared by reading `$4210` and at
  vblank end — declared rule), bits 3-0 = cpu version, declared
  value 2. bits 6-4 read 0.
- `$4211` timeup (read): bit 7 = timer irq flag; reading clears it.
- `$4212` hvbjoy (read): bit 7 = in vblank, bit 6 = in hblank
  (declared: hblank is master-cycle position >= 1092 within the
  scanline, i.e. the last fifth of the line — a model value, spec
  gap), bit 0 = auto-joypad read in progress.
- `$4213` rdio (read): the `$4201` latch value.
- `$4214`/`$4215` rddivl/h, `$4216`/`$4217` rdmpyl/h: divide /
  multiply results as above. note `$4216`/`$4217` are shared:
  multiply and divide both write the product/remainder there, and
  starting one operation clobbers the other's pending result on the
  declared busy schedule.
- `$4218`-`$421f` joy1l/h, joy2l/h, joy3l/h, joy4l/h (read):
  auto-read joypad results. joy3/joy4 (multitap) read 0 always;
  multitap is a declared absence.

### h/v irq timing (declared model)

- v-irq fires at the start of the scanline named by vtime, if
  enabled. h-irq fires once per scanline at dot htime (master
  position htime x 4 within the line; declared conversion), if
  enabled. hv-irq (both bits) fires only at the htime position on
  the vtime line. firing sets the `$4211` flag and asserts the irq
  line until `$4211` is read. changing htime/vtime or the enable
  bits mid-frame takes effect for the next scheduled point after
  the write's unit boundary. exact dot semantics are a spec gap;
  the model above is what the implementer builds and what tests
  assert.

## dma and hdma

8 channels. per-channel registers at `$4300 + 16*n` (n = 0-7);
offsets within the channel:

- `+0` dmap: bit 7 direction (0 = cpu bus to ppu bus, i.e. write to
  a ppu-side register; 1 = ppu bus to cpu bus), bit 6 hdma indirect
  addressing, bit 4 hdma addressing mode bit (with bit 3: cpu
  address step: 00 increment, 10 decrement, x1 fixed — declared
  decode: bits 4-3 = 00 increment, 10 decrement, 01 or 11 fixed),
  bits 2-0 transfer mode (byte pattern against the ppu-side
  register address, see below).
- `+1` bbad: ppu-side register low byte; the ppu-side address is
  `$2100 + bbad` in bank 0 (so `$2140`-`$2143` audio ports and
  `$2180` wram port are reachable; values that land on unmapped or
  cpu-register space behave as the memory map says — declared: dma
  accesses go through the same bus decode as cpu accesses, with the
  ppu-side address in bank `$00`).
- `+2`/`+3` a1tl/a1th, `+4` a1b: cpu-side 24-bit address.
- `+5`/`+6` dasl/dash: general dma byte count (0 means 65,536);
  in hdma indirect mode, the indirect data address low/high.
- `+7` dasb: hdma indirect data bank.
- `+8`/`+9` a2al/a2ah: hdma table current address (low/high; bank
  is a1b).
- `+a` ntrl: hdma line counter and repeat flag (bit 7 = repeat,
  bits 6-0 = lines remaining in this entry).
- `+b`: unused; reads return the last value written to it
  (declared; on hardware this byte is a mirror of an internal
  register — spec gap, declared choice: plain storage).
  `+c`-`+f`: unmapped, reads 0, writes ignored.

transfer modes (pattern of ppu-side register offsets, repeating):
mode 0: [0]; 1: [0,1]; 2: [0,0]; 3: [0,0,1,1]; 4: [0,1,2,3];
5: [0,1,0,1]; 6: [0,0]; 7: [0,0,1,1]. modes 6/7 are hdma-relevant
aliases of 2/3 (declared: identical patterns).

### general dma

- writing `$420b` with channel bits set runs those channels in
  ascending order as one unit per channel: the cpu is halted for
  the transfer; each byte costs 8 master cycles, plus a declared
  8 master cycles overhead per channel. bytes move between the
  cpu-side address (stepping per dmap bits 4-3, carrying across
  bank boundaries for increment/decrement) and the ppu-side
  register pattern. after the transfer, a1t holds the final cpu
  address and das holds 0 (declared; hardware leaves das at 0 and
  a1t advanced — same). a channel bit set in `$420b` for a channel
  also enabled for hdma still runs as general dma (declared;
  hardware interaction is a spec gap).
- dma reading from or writing to the ppu registers has the same
  side effects as cpu accesses (vram port auto-increment, oam
  address advance, cgram latch, audio ports, wram port). dma from
  rom, wram, and sram reads current contents. dma to rom space
  writes are ignored per the memory map.
- an interrupt pending during dma is taken after the dma unit
  completes (unit-boundary rule). nmi during dma is not lost: the
  pending flag persists.

### hdma

- channels enabled in `$420c` perform hdma for the frame. declared
  schedule: at the start of scanline 0 (frame start), each enabled
  channel initializes: a2a = a1t, then reads its first table entry.
  a table entry is one count byte: 0 ends the channel for the
  frame; bits 6-0 = line count (1-127), bit 7 = repeat flag. in
  direct mode the entry's data bytes follow the count byte in the
  table (bank a1b); in indirect mode a 16-bit pointer follows, and
  data is read from dasb:pointer. data byte count per line is the
  transfer-mode pattern length (1, 2, or 4 bytes).
- at the end of each visible scanline (lines 0 through the last
  visible line), each active hdma channel transfers its data bytes
  to/from the ppu-side register pattern, in ascending channel
  order, as part of that scanline's scheduled events — so the
  transfer affects rendering from the next scanline. repeat entries
  transfer every line; non-repeat entries transfer only on the
  first line of the entry and idle for the rest. after the entry's
  lines expire, the next entry is read. cpu halt cost is charged
  as master time at the scanline boundary: declared 8 master
  cycles per byte plus 8 per channel per line, taken from the
  following line's time (the cpu simply gets that much less time;
  in the unit model this is charged as an event cost when time
  advances across the boundary).
- hdma table reads during the frame read current bus contents
  (a table in wram can be rewritten mid-frame and the new bytes
  are used — declared, and tested). writing `$420c` mid-frame
  takes effect at the next frame start (declared simplification).
  general dma on a channel mid-frame does not disturb its hdma
  state in this model (spec gap; hardware corrupts it).
- hdma does not run during vblank lines. a channel whose table
  ends stays ended until the next frame.

## ppu

declared fidelity, stated once and binding throughout: rendering is
scanline-granular. each visible scanline's pixels are fixed as a
unit at the end of that scanline, from the register state as of the
last unit boundary before that moment, after that line's hdma
transfer has been applied to registers for the next line (hdma at
end of line n affects line n+1, never line n). within-line changes
(mid-line scroll splits, per-dot window edges finer than the
declared window model, raster effects timed inside a line) are not
reproduced; per-scanline changes (the common hdma-driven effects:
scroll, mode, palette, window position per line) are. this caps
ppu-rendering and ppu-timing at self-reported.

memory: vram 64 kb, word-addressed by the cpu port (32,768 words);
oam 544 bytes; cgram 512 bytes holding 256 colors of 15 bits
(`0bbbbbgggggrrrrr`). the emitted frame is 15-bit color values
expanded to 8 bits per channel by `(v << 3) | (v >> 2)` per 5-bit
channel (declared expansion), packed as rgb888 or the platform's
declared equivalent; the manifest names the packing.

output dimensions: width 256, or 512 when the frame used a hires
background mode (5 or 6) or pseudo-hires (setini bit 3) on any
visible line (declared rule: per-frame, not per-line; lines rendered
at 256 in a 512 frame are pixel-doubled). height 224, or 239 with
overscan. interlace (setini bit 0) is declared simplified: field
parity toggles each frame and is machine state, sprite/bg vertical
positions use the parity as a half-line offset in mode 5/6 only,
and emitted height does not double. interlaced output fidelity is
a named known failure.

### registers `$2100`-`$213f`

write-only unless stated. unlisted bits are ignored on write and
read 0 where readable.

- `$2100` inidisp: bit 7 forced blank (screen off, output black —
  declared: black, not backdrop color), bits 3-0 brightness 0-15
  (output scaled by brightness/15 per channel, declared linear
  model; brightness 0 is black).
- `$2101` obsel: bits 7-5 sprite size pair select, bits 4-3 sprite
  name select (second name table sits (name+1) 8 kb units past
  the base), bits 2-0 sprite name base address (in 16 kb units
  in vram; word address ((base<<13) + (tile<<4)
  + (n ? ((name+1)<<12) : 0)) & 0x7fff — reader defect amended
  2027-01-01, was 8 kb units, sprites fetched at half address).
  size pairs (small, large) width x height: 0: 8x8/16x16,
  1: 8x8/32x32, 2: 8x8/64x64, 3: 16x16/32x32, 4: 16x16/64x64,
  5: 32x32/64x64, 6: 16x32/32x64, 7: 16x32/32x32 (6/7
  undocumented rectangular pairs). sprite tile addressing:
  tiles are 8x8, 4bpp; a sprite's tile number selects within
  the table chosen by its name-table bit, plus the obsel
  offsets. large sprites are composed of 8x8 tiles in row-major
  order with tile numbers wrapping inside the 16x16 tile grid of
  the half (declared wrap rule).
- `$2102`/`$2103` oamaddl/oamaddh: oam address, 9 bits plus bit 7
  of oamaddh = priority rotation enable. the address is a word
  address: bit 8 selects the high table, where only the low 4
  bits index (32 bytes = 16 words). writing either register
  resets the internal oam address to the last written value.
  oam reset also reloads the internal address from oamaddr at
  the beginning of vblank when forced blank is off, and on the
  forced-blank 1->0 transition of `$2100` bit 7 (amended
  2027-01-01: the earlier deferred-reload model missed the
  automatic vblank reset games rely on when dma-ing oam in nmi
  without rewriting oamaddr — sprites garbled frame after frame).
  priority rotation first sprite derives from the current
  internal oam word address, refreshed on oam writes and oam
  reset: `((word & 0xfe) >> 1) & 0x7f`.
- `$2104` oamdata: write appends to oam at the internal address and
  increments it, wrapping at 544; writes to the low table
  (`$000`-`$1ff`) are buffered in pairs on hardware (even address
  latched, odd address commits both) — declared model: same
  pair-latch behavior, latch byte is machine state. `$2138`
  oamdataread reads oam at the internal address and increments.
- `$2105` bgmode: bits 2-0 mode 0-7, bit 3 bg3 priority (mode 1),
  bits 7-4 tile size per bg (bit 4 = bg1 ... bit 7 = bg4; 0 = 8x8,
  1 = 16x16; in modes 5/6 bg tiles are 16 wide x 8 tall when the
  size bit is set — declared).
- `$2106` mosaic: bits 7-4 mosaic size (block = size+1 pixels),
  bits 3-0 enable per bg. declared model: mosaic samples the bg
  layer at block granularity horizontally and vertically using the
  top-left pixel of each block, with the vertical block phase
  counted from line 0 each frame (hardware phase resets are a spec
  gap).
- `$2107`-`$210a` bg1sc-bg4sc: bits 7-2 tilemap base (vram word
  address = value << 10), bits 1-0 tilemap size: 0 = 32x32,
  1 = 64x32, 2 = 32x64, 3 = 64x64 tiles.
- `$210b` bg12nba: bg1 char base low nibble, bg2 high nibble, each
  in 8 kb units (vram word address = nibble << 12). `$210c`
  bg34nba: same for bg3/bg4.
- `$210d`-`$2114` bg scroll: bg1hofs, bg1vofs, bg2hofs, bg2vofs,
  bg3hofs, bg3vofs, bg4hofs, bg4vofs, each written as two bytes
  (low then high) through a shared write latch per register pair —
  declared model: one latch shared by all eight scroll registers
  and the mode 7 registers below, as on hardware; first write is
  the low byte, second the high 2 bits (value is 10 bits). the
  latch is machine state. bg1hofs/bg2hofs writes also feed the
  mode 7 scroll registers m7hofs/m7vofs (same addresses `$210d`/
  `$210e` double as m7hofs/m7vofs) — declared: one stored value
  serves both.
- `$2115` vmain: bits 1-0 increment amount (1, 32, 128, 128 words),
  bit 7 increment after high-byte access instead of low (reader
  defect corrected 2027-01-01: originally bit 2, bit 7 unused —
  that corrupted every dma vram upload using the standard $80
  setting), bits 3-2
  address remapping mode (declared simplified: remapping modes
  1-3, the bitplane-interleave translations, are implemented as
  the documented bit rotations of the vram address — if the
  implementer cannot verify the rotation from this spec, that is a
  spec gap to record, not a silent omission; the declared rotations
  are: mode 1 rotates address bits [7:0] left by 3 within the low
  byte pattern `aaaaaaaaRRRbbbbb`... see spec gaps: this is the
  reader's weakest area and the fixture must pin whatever is
  built).
- `$2116`/`$2117` vmaddl/vmaddh: vram word address, 15 bits.
  writing either sets the address and refills the read prefetch
  buffer (see `$2139`).
- `$2118`/`$2119` vmdatal/vmdatah: write low/high byte of the vram
  word at vmadd; increment per vmain after the selected byte.
  `$2139`/`$213a` vmdatalread/vmdatahread: read the prefetch
  buffer bytes; reading the increment-selected byte refills the
  buffer from vmadd and increments. declared model: prefetch
  buffer is two bytes of machine state, refilled exactly on vmadd
  write and on the increment-triggering read.
- `$211a` m7sel: bit 7 screen flip vertical, bit 6 flip horizontal
  (whole mode 7 plane), bits 1-0 outside-tilemap behavior:
  0 = wrap (tilemap repeats), 1 = wrap (declared same), 2 =
  transparent outside 128x128 tile area, 3 = tile 0 repeated
  outside. (hardware distinguishes 0/1 by mirroring; declared
  simplification, known failure.)
- `$211b`-`$2120` m7a, m7b, m7c, m7d, m7x, m7y: 16-bit signed
  values written low byte then high through the shared latch.
  m7a-m7d are the affine matrix in 8.8 fixed point; m7x/m7y the
  center of rotation, 13-bit signed (declared: stored 16-bit,
  sign-extended from bit 12 when used).
- `$2121` cgadd: cgram word address (color index 0-255).
  `$2122` cgdata: write low byte then high byte through a latch;
  the color commits on the high-byte write and cgadd increments.
  `$213b` cgdataread: read low then high through the same latch
  discipline (declared: read latch separate from write latch; both
  are machine state), cgadd increments after the high read.
- `$2123` w12sel, `$2124` w34sel, `$2125` wobjsel: window enable
  and inversion per layer: two bits per layer (bg1/bg2 in w12sel
  low/high nibble; bg3/bg4 in w34sel; obj and color-math window in
  wobjsel): bit 0 of each pair = invert window 1, bit 1 = enable
  window 1... precisely, per layer nibble: bit 0 invert w1, bit 1
  enable w1, bit 2 invert w2, bit 3 enable w2.
- `$2126`-`$2129` wh0-wh3: window 1 left/right, window 2
  left/right x coordinates (0-255; in hires frames the coordinate
  is doubled — declared).
- `$212a` wbglog, `$212b` wobjlog: 2 bits per layer (bg1-4, obj,
  color) selecting window combination logic: 0 or, 1 and, 2 xor,
  3 xnor.
- `$212c` tm (main screen enable), `$212d` ts (sub screen enable):
  bits 0-3 bg1-bg4, bit 4 obj. `$212e` tmw, `$212f` tsw: window
  mask enable per layer, same bit layout.
- `$2130` cgwsel: bits 7-6 clip main screen to black (0 never,
  1 outside color window, 2 inside, 3 always), bits 5-4 prevent
  color math (same encoding), bit 1 sub screen enable for math
  (0 = fixed color, 1 = sub screen pixel), bit 0 direct color mode
  (8bpp bg pixels encode color directly: `bbbggrrr` expanded with
  palette bits — declared expansion: r = (pixel & 7) << 2 |
  (palette & 1) << 1... see spec gaps; direct color is
  implemented at declared-approximation fidelity).
- `$2131` cgadsub: bit 7 subtract instead of add, bit 6 half
  result, bits 5-0 enable math per layer (bg1-bg4, obj, backdrop).
- `$2132` coldata: fixed color: bits 7-5 channel select (blue,
  green, red), bits 4-0 intensity; writing sets the selected
  channels of the fixed color register.
- `$2133` setini: bit 7 external sync (ignored, stored), bit 6
  mode 7 extbg (bg2 in mode 7), bit 3 pseudo-hires, bit 2 overscan
  (239 lines), bit 1 obj interlace (declared: stored, no effect
  beyond field parity), bit 0 screen interlace.
- `$213c` ophct, `$213d` opvct (read): latched h/v counters, read
  low byte then high bit through a latch, latched when `$4201`
  bit 7 transitions... declared model: reading `$2137` (slhv)
  latches the counters; ophct = dot position (master position / 4,
  0-340), opvct = scanline (0-261). latch state is machine state.
- `$213e` stat77 (read): bits 7-6 sprite range-over / time-over
  flags for the last rendered line (declared: range = more than 32
  sprites on a line, time = more than 34 sprite tiles — model
  counts, see sprites), bits 3-0 ppu1 version, declared value 1.
- `$213f` stat78 (read): bit 7 interlace field parity, bit 6
  external latch flag (declared 0), bit 4 region (0 = ntsc,
  1 = pal; this core is ntsc-only so it reads 0 — reader defect
  corrected 2027-01-01, originally inverted), bits 3-0 ppu2
  version, declared value 3. reading `$213f` resets the scroll/
  mode7 write latch and the counter read latches (declared rule).
- `$2134`-`$2136` mpyl/mpym/mpyh (read): signed 24-bit product of
  m7a (16-bit) and the low byte of m7b, computed on read from
  current register values (declared; no separate state).
- `$2137` slhv (read): latches ophct/opvct; read value 0 declared.
- reads of write-only ppu registers return 0 (open-bus substitute).
  ppu register access during active display: vram/oam/cgram writes
  during visible lines with rendering on are accepted in this model
  and take effect for the next scanline (declared simplification;
  hardware corrupts or blocks some of these — known failure).
  forced blank makes all accesses clean, as on hardware.

### background rendering

tilemap entries are 16-bit words: bits 9-0 tile number, bits 12-10
palette, bit 13 priority, bit 14 flip x, bit 15 flip y. character
data is planar: 2bpp = 2 planes interleaved by row (16 bytes per
8x8 tile), 4bpp = 32 bytes (planes 0/1 then 2/3), 8bpp = 64 bytes.
pixel value 0 is transparent for every bg layer. palette selection:
2bpp layers use palettes of 4 colors starting at palette*4 (mode 0:
bg1 palettes 0-7, bg2 8-15... declared standard offsets: mode 0
bg n palette base = (n-1)*32 colors; other modes 2bpp bg3 uses
palette*4 within colors 0-31; 4bpp uses palette*16; 8bpp uses the
pixel value directly as color index, or direct color if enabled).
exact palette-base offsets per mode are pinned by fixture; where
this paragraph and the fixture disagree, the spec is amended, not
the code silently changed.

modes (bg depths; a bg not listed does not exist in the mode and its
enable bits are ignored):

- mode 0: bg1-bg4 all 2bpp.
- mode 1: bg1 4bpp, bg2 4bpp, bg3 2bpp. bgmode bit 3 promotes
  priority-1 bg3 tiles above obj priority 1 (see priority).
- mode 2: bg1 4bpp, bg2 4bpp, offset-per-tile: bg3 tilemap (first
  row entries) supplies per-column horizontal/vertical scroll
  offsets for bg1/bg2. declared model: offset entries are read
  from bg3's tilemap at the column being rendered; bit 15 of an
  entry enables vertical offset for bg2... the full opt bit
  assignment is a spec gap; declared model: entry bit 13 = apply
  to bg1, bit 14 = apply to bg2, bit 15 = vertical (else
  horizontal), low 10 bits = offset value replacing the scroll
  for that column. fixture pins this; hardware-accurate opt is
  known-failure territory.
- mode 3: bg1 8bpp, bg2 4bpp.
- mode 4: bg1 8bpp, bg2 2bpp, offset-per-tile as mode 2.
- mode 5: bg1 4bpp hires (512 wide; tile is 16 pixels wide from
  two 8-pixel halves: even columns from the tile, odd columns from
  tile+1 — declared composition), bg2 2bpp hires. scroll values
  are in hires pixels.
- mode 6: bg1 4bpp hires, offset-per-tile (bg3 tilemap), no bg2.
- mode 7: bg1 8bpp affine (below); bg2 exists only with extbg
  (setini bit 6), sharing the affine transform, pixel bit 7 is
  bg2 priority, low 7 bits color index.

scroll: each bg has 10-bit h/v scroll; the visible window wraps
inside the tilemap size. 16x16 tiles use tile numbers with low bits
selecting quadrants (tile, tile+1, tile+16, tile+17 — declared).
fine scroll is pixel-exact in this model (no 8-pixel scroll
quantization artifacts).

mode 7 affine: for screen pixel (x, y), with center (m7x, m7y),
scroll (m7hofs, m7vofs), matrix [[m7a, m7b], [m7c, m7d]] in 8.8
fixed point: source = center + scroll + matrix * (screen - center)
computed in fixed point and floored (declared rounding). m7sel
flips mirror the screen coordinates before the transform. the
source space is 1024x1024 pixels: tilemap is 128x128 tiles in the
low bytes of vram words 0-16383, character data in the high bytes
of the same words (interleaved layout — this is the one place vram
byte layout matters and it is specified exactly). outside behavior
per m7sel bits 1-0.

### sprites

128 sprites. oam low table: 4 bytes per sprite — x low byte, y,
tile number, attributes (bit 7 flip y, bit 6 flip x, bits 5-4
priority 0-3, bits 3-1 palette (colors 128 + palette*16), bit 0
name table select). oam high table (32 bytes): 2 bits per sprite —
x bit 8 and size select (small/large per obsel pair). x is 9-bit
signed (values 256-511 place the sprite partly/fully off the left
edge as x-512). y is the top line minus 1 (sprite appears on lines
y+1 .. y+size). per scanline, sprites are evaluated in index order
(or rotated order if priority rotation is on); at most 32 sprites
and 34 8-pixel tiles are drawn per line (declared limits); excess
sets the stat77 range/time flags for that line and the excess
sprites are not drawn. sprite pixels with value 0 are transparent.
obj layer participates in windows, color math, and main/sub screen
like a bg layer, with per-sprite priority.

### windows, priority, color math

per pixel, per layer: the window mask is computed from window 1/2
inside/outside tests with per-layer enable/invert, combined by the
layer's logic op; if the layer's tmw/tsw bit is set and the mask is
active, the layer is hidden on that screen. the color-math window
(wobjsel high nibble, wobjlog color bits) similarly gates clipping
and math prevention per cgwsel.

priority, front to back, declared ordering tables (normative model;
hardware ordering in obscure combinations is a spec gap). within a
layer, priority-1 tiles are in front of priority-0 tiles of the
same layer. obj priority classes are 3, 2, 1, 0 front to back.

- mode 0: obj3, bg1p1, bg2p1, obj2, bg3p1, bg4p1, obj1, bg1p0,
  bg2p0, obj0, bg3p0, bg4p0.
- modes 2, 3, 4, 5: obj3, bg1p1, obj2, bg2p1, obj1, bg1p0,
  obj0, bg2p0. mode 6: obj3, bg1p1, obj2, obj1, bg1p0, obj0.
- mode 1 without bg3 priority bit: obj3, bg1p1, bg2p1, obj2,
  bg1p0, bg2p0, obj1, bg3p1, obj0, bg3p0.
  (amended 2027-01-01: the v1 tables put obj0 ahead of bg3p1 in
  mode 1 and bg1p0/bg2p0 ahead of bg3p1/bg4p1 in mode 0 —
  reader defect, sprites vanished behind bg layers in dkc.)
- mode 1 with bg3 priority bit: bg3p1, obj3, bg1p1, bg2p1, obj2,
  bg1p0, bg2p0, obj1, obj0, bg3p0.
- mode 7: obj3, bg1p1, obj2, bg1p0, obj1, obj0 (extbg priority
  bit splits bg1; amended 2027-01-01 with the tables above).

the main screen pixel is the frontmost opaque layer pixel enabled
in tm and not window-masked, else the backdrop (cgram color 0).
the sub screen pixel likewise from ts. color math, when enabled
for the main pixel's layer (cgadsub; sprite pixels only from
palettes 4-7, palettes 0-3 exempt — amended 2027-01-01, dkc
blue sprite edges) and not prevented by the
color window: result = main +/- (sub screen pixel if cgwsel bit 1
and sub pixel is not backdrop-transparent... declared: sub backdrop
counts as its color; else fixed color), clamped per channel to
0-31, halved if cgadsub bit 6 (declared: halving applies after
clamp, and not when the sub pixel was backdrop in sub-screen mode —
model rule). clip-to-black per cgwsel applies before math.
pseudo-hires: main and sub pixels alternate per output column
(even column main, odd column sub — declared) at 512 width, and
color math is disabled. brightness scaling and forced blank apply
last.

## audio: spc700 and s-dsp

declared fidelity: the spc700 cpu executes real uploaded code with
the full official instruction set at instruction granularity; the
s-dsp renders 8 voices with brr decoding, envelopes, echo, noise,
and pitch modulation at sample granularity under declared integer
approximations. exact dsp arithmetic (gaussian interpolation table,
envelope rate table, echo clamp behavior) is approximated by the
declared rules below; this caps audio-output at self-reported.
audio-register and spc-cpu-semantics areas can still earn
test-verified against this spec.

### spc700 cpu

registers: `A`, `X`, `Y` (8-bit), `YA` as a 16-bit pair (Y high,
A low) for word ops, `SP` (stack in page 1, `$0100`-`$01ff`), `PC`
16-bit, `PSW` flags `N V P B H I Z C` (bits 7-0; `P` selects the
direct page: 0 = `$0000`, 1 = `$0100`; `B` break, `H` half-carry,
`I` interrupt enable — interrupts do not exist in the audio
subsystem, `EI`/`DI` only move the flag). memory: 64 kb ram shared
with the dsp; the top 64 bytes (`$ffc0`-`$ffff`) are the ipl rom
window when enabled (see below), otherwise ram. i/o registers:
`$f0` test (declared: stored, no effect), `$f1` control, `$f2` dsp
address, `$f3` dsp data, `$f4`-`$f7` cpu ports 0-3 (read: values
written by the main cpu to `$2140`-`$2143`; write: values the main
cpu reads from `$2140`-`$2143` — separate latches per direction),
`$f8`/`$f9` aux (declared plain storage), `$fa`/`$fb`/`$fc` timer
targets 0/1/2, `$fd`/`$fe`/`$ff` timer counters (read clears).
direct-page addressing is `$00xx` or `$01xx` per `P`.

control register `$f1`: bits 0-2 timer enables, bits 4-5 clear
input ports 0/1 and 2/3 respectively (write 1 to clear the latch
to 0), bit 7 ipl rom enable. timers: timer 0 and 1 tick at 8 khz,
timer 2 at 64 khz (declared ratios against the spc700 clock:
one tick per 128 spc cycles for timers 0/1, per 16 for timer 2);
each tick increments an internal counter; when it reaches the
target (target 0 counts as 256), the 4-bit output counter
increments (wrapping at 16) and the internal counter resets.
disabling a timer resets its internal and output counters
(declared). reading `$fd`-`$ff` returns the output counter low
nibble and clears it.

instruction set: the full official set. addressing modes: immediate
`#`, direct `d` (in the `P` page), direct indexed `d+x` / `d+y`,
absolute `!a`, absolute indexed `!a+x` / `!a+y`, `(x)`, `(y)`,
`(x)+` (post-increment), `[d+x]`, `[d]+y`, direct bit `d.b` and
memory bit `m.b` (13-bit address plus 3-bit bit number, encoded in
a 16-bit operand), relative `r`, and direct-to-direct `dd,ds`.
semantics are the documented ones: `MOV`, `ADC`, `SBC`, `CMP`,
`AND`, `OR`, `EOR`, `INC`, `DEC`, shifts/rotates, `XCN` (swap
nibbles), `DAA`/`DAS` decimal adjust, `MUL YA` (Y*A into YA),
`DIV YA,X` (quotient in A, remainder in Y, flags per documented
rules — overflow corner declared: if Y >= X the documented
partial behavior is a spec gap; model: perform the division anyway
with 8-bit wrap), word ops `MOVW`, `INCW`, `DECW`, `ADDW`, `SUBW`,
`CMPW` on direct-page word pairs, bit ops `SET1`, `CLR1`, `BBS`,
`BBC`, `MOV1`, `AND1`, `OR1`, `EOR1`, `NOT1` (carry is the bit
accumulator), branches on flags and on `CBNE`/`DBNZ` (compare/
decrement and branch), `CALL`, `PCALL` (call into page `$ff00` +
operand), `TCALL n` (vector from `$ffc0 + 2*(15-n)` in the ipl
window — declared: vectors read from ram if ipl disabled),
`JMP !a`, `JMP [!a+x]`, `RET`, `RETI`, `BRK` (push PC and PSW, set
B, clear I, jump through `$ffde`), `PUSH`/`POP`, flag ops, `NOP`,
`SLEEP`/`STOP` (declared: halt until reset of the audio subsystem;
time continues).

opcode map (rows high nibble; `d` direct, `!a` absolute, `#`
immediate, `r` relative; tcalls and bit ops follow the pattern in
the first rows):

```
     x0       x1        x2        x3        x4        x5        x6       x7        x8        x9         xa         xb        xc        xd        xe        xf
0x   NOP      TCALL 0   SET1 d.0  BBS d.0,r OR A,d    OR A,!a   OR A,(x) OR A,[d+x] OR A,#   OR dd,ds   OR1 C,m.b  ASL d     ASL !a    PUSH PSW  TSET1 !a  BRK
1x   BPL r    TCALL 1   CLR1 d.0  BBC d.0,r OR A,d+x  OR A,!a+x OR A,!a+y OR A,[d]+y OR d,#   OR (x),(y) DECW d     ASL d+x   ASL A     DEC X     CMP X,!a  JMP [!a+x]
2x   CLRP     TCALL 2   SET1 d.1  BBS d.1,r AND A,d   AND A,!a  AND A,(x) AND A,[d+x] AND A,# AND dd,ds  OR1 C,/m.b ROL d     ROL !a    PUSH A    CBNE d,r  BRA r
3x   BMI r    TCALL 3   CLR1 d.1  BBC d.1,r AND A,d+x AND A,!a+x AND A,!a+y AND A,[d]+y AND d,# AND (x),(y) INCW d   ROL d+x   ROL A     INC X     CMP X,d   CALL !a
4x   SETP     TCALL 4   SET1 d.2  BBS d.2,r EOR A,d   EOR A,!a  EOR A,(x) EOR A,[d+x] EOR A,# EOR dd,ds  AND1 C,m.b LSR d     LSR !a    PUSH X    TCLR1 !a  PCALL
5x   BVC r    TCALL 5   CLR1 d.2  BBC d.2,r EOR A,d+x EOR A,!a+x EOR A,!a+y EOR A,[d]+y EOR d,# EOR (x),(y) CMPW YA,d LSR d+x   LSR A     MOV X,A   CMP Y,!a  JMP !a
6x   CLRC     TCALL 6   SET1 d.3  BBS d.3,r CMP A,d   CMP A,!a  CMP A,(x) CMP A,[d+x] CMP A,# CMP dd,ds  AND1 C,/m.b ROR d    ROR !a    PUSH Y    DBNZ d,r  RET
7x   BVS r    TCALL 7   CLR1 d.3  BBC d.3,r CMP d+x   CMP A,!a+x CMP A,!a+y CMP A,[d]+y CMP d,# CMP (x),(y) ADDW YA,d ROR d+x  ROR A     MOV A,X   CMP Y,d   RETI
8x   SETC     TCALL 8   SET1 d.4  BBS d.4,r ADC A,d   ADC A,!a  ADC A,(x) ADC A,[d+x] ADC A,# ADC dd,ds  EOR1 C,m.b DEC d     DEC !a    MOV Y,#   POP PSW   MOV d,#
9x   BCC r    TCALL 9   CLR1 d.4  BBC d.4,r ADC A,d+x ADC A,!a+x ADC A,!a+y ADC A,[d]+y ADC d,# ADC (x),(y) SUBW YA,d DEC d+x  DEC A     MOV X,SP  DIV YA,X  XCN A
ax   EI       TCALL 10  SET1 d.5  BBS d.5,r SBC A,d   SBC A,!a  SBC A,(x) SBC A,[d+x] SBC A,# SBC dd,ds  MOV1 C,m.b INC d     INC !a    CMP Y,#   POP A     MOV (x)+,A
bx   BCS r    TCALL 11  CLR1 d.5  BBC d.5,r SBC A,d+x SBC A,!a+x SBC A,!a+y SBC A,[d]+y SBC d,# SBC (x),(y) MOVW YA,d INC d+x  INC A     MOV SP,X  DAS A     MOV A,(x)+
cx   DI       TCALL 12  SET1 d.6  BBS d.6,r MOV d,A   MOV !a,A  MOV (x),A MOV [d+x],A CMP X,# MOV !a,X   MOV1 m.b,C MOV d,Y   MOV !a,Y  MOV X,#   POP X     MUL YA
dx   BNE r    TCALL 13  CLR1 d.6  BBC d.6,r MOV d+x,A MOV !a+x,A MOV !a+y,A MOV [d]+y,A MOV d,X MOV d+y,X  MOVW d,YA  MOV d+x,Y DEC Y     MOV A,Y   CBNE d+x,r DAA A
ex   CLRV     TCALL 14  SET1 d.7  BBS d.7,r MOV A,d   MOV A,!a  MOV A,(x) MOV A,[d+x] MOV A,# MOV X,!a   NOT1 m.b   MOV Y,d   MOV Y,!a  NOTC      POP Y     SLEEP
fx   BEQ r    TCALL 15  CLR1 d.7  BBC d.7,r MOV A,d+x MOV A,!a+x MOV A,!a+y MOV A,[d]+y MOV X,d MOV X,d+y  MOV dd,ds  MOV Y,d+x INC Y     MOV Y,A   DBNZ Y,r  STOP
```

cycle counts (declared model, spc700 cycles): immediate and
register ops 2; direct read 3; direct write 4; direct indexed read
4, write 5; absolute read 4, write 5; absolute indexed read 5,
write 6; `(x)` read 3 write 4; `[d+x]` read 6 write 7; `[d]+y`
read 6 write 7; direct-to-direct 5; `d,#` 5; `(x),(y)` 5; word
ops 4-5 (`MOVW` 5, `INCW`/`DECW` 6, `ADDW`/`SUBW`/`CMPW` 5);
branches 2, +2 taken; `CBNE`/`DBNZ` 5, +2 taken; `CALL` 8,
`PCALL`/`TCALL` 8, `JMP` 3 (`[!a+x]` 6), `RET` 5, `RETI` 6,
`BRK` 8; push 4, pop 4; bit ops: `SET1`/`CLR1` 4, `BBS`/`BBC` 5
(+2 taken), `MOV1`/`AND1`/`OR1`/`EOR1`/`NOT1` 4-5; `MUL` 9,
`DIV` 12; `TSET1`/`TCLR1` 6. this table is normative for slice 7;
per-opcode hardware deviations are known failures of
spc-cpu-timing.

### ipl boot protocol (behavioral substitute)

no boot rom bytes exist in the core. at audio power-on the spc700
is in the declared ipl state, which reproduces the documented
upload handshake as a state machine:

- the main cpu reads apuio0 = `$aa`, apuio1 = `$bb` (ready
  signature), apuio2/3 = 0.
- to start an upload, the main cpu writes the destination address
  to apuio2/apuio3 (low/high), writes a nonzero command byte to
  apuio1, and writes `$cc` to apuio0. the ipl state echoes `$cc` on
  apuio0 (readable by the main cpu) and enters transfer state with
  index 0.
- in transfer state, for each byte: the main cpu writes the data
  byte to apuio1 and the index (low byte, incrementing) to apuio0;
  the ipl state stores the byte at destination+index and echoes
  the index on apuio0. an index that does not equal the expected
  next index (mod 256, with the documented restart rules) ends the
  transfer: if the main cpu instead writes a new destination to
  apuio2/3, a command byte with the high bit pattern for jump vs
  continue in apuio1 (declared decode: apuio1 = 0 means jump to the
  address in apuio2/3, nonzero means begin another transfer block),
  and an apuio0 value at least 2 greater than the last echoed index,
  the ipl state either jumps (spc700 begins executing at that
  address with the register state below) or starts the next block.
- declared register state at jump: `A` = `X` = `Y` = 0, `SP` =
  `$ef`, `PSW` = 0 (direct page 0), ipl rom window enabled in
  `$f1` bit 7 until the program clears it. ports retain their last
  written values in both directions.
- the state machine advances at spc700 instruction granularity
  against main-cpu port writes at unit boundaries: an echo is
  visible to the main cpu after the next spc700 step boundary.
  exact handshake timing (poll counts) differs from hardware;
  correctness of the protocol does not. this caps audio-boot.
- a program may also re-enter the ipl state by jumping to `$ffc0`
  with the rom window enabled: declared behavior — jumping to
  `$ffc0` while `$f1` bit 7 is set re-enters the ipl state machine
  (ready signature restored). reads of `$ffc0`-`$ffff` with the
  window enabled return 0 (declared; the bytes do not exist), and
  `TCALL` vectors in that window read 0. programs that read ipl
  rom bytes as data are a named known failure.

### s-dsp

registers are addressed through `$f2` (address) / `$f3` (data).
addresses `$00`-`$7f` are registers; `$80`-`$ff` mirror
`$00`-`$7f` for reads of voice registers (declared: writes to
`$80`-`$ff` are ignored). per voice v (0-7), base `v*16`:
`+0` voll, `+1` volr (signed 8-bit), `+2` pitchl, `+3` pitchh
(14-bit pitch), `+4` srcn (sample directory index), `+5` adsr1
(bit 7 adsr enable, bits 6-4 decay rate, bits 3-0 attack rate),
`+6` adsr2 (bits 7-5 sustain level, bits 4-0 sustain rate), `+7`
gain (envelope control when adsr disabled), `+8` envx (read:
current envelope >> 4), `+9` outx (read: current voice output
>> 8, declared). globals: `$0c` mvoll, `$1c` mvolr, `$2c` evoll,
`$3c` evolr (signed), `$4c` kon (key on, write triggers), `$5c`
koff (key off), `$6c` flg (bit 7 soft reset, bit 6 mute, bit 5
echo write disable, bits 4-0 noise clock rate), `$7c` endx (read:
voices ended; writing clears), `$0d` efb (echo feedback, signed),
`$2d` pmon (pitch modulation enable per voice), `$3d` non (noise
enable per voice), `$4d` eon (echo enable per voice), `$5d` dir
(sample directory page: directory at `dir << 8` in audio ram, each
entry 4 bytes: start address, loop address), `$6d` esa (echo
buffer start page), `$7d` edl (echo delay, low 4 bits; buffer size
= edl * 2048 bytes, 0 = 4 bytes declared minimum), `$0f`,`$1f`,
...,`$7f` fir coefficients (signed 8-bit, 8 taps).

voice playback: key-on (kon bit set while koff clear) starts the
voice at its directory start address, envelope in attack, brr
decoder reset. brr blocks are 9 bytes: header byte (bits 7-4
shift, bits 3-2 filter, bit 1 loop flag, bit 0 end flag) and 8
bytes of 4-bit samples, high nibble first, 16 samples per block.
sample decode: nibble sign-extended, shifted left by shift (shift
values 13-15 declared as 12 — model rule), then filtered:
filter 0: out = s; filter 1: out = s + prev*15/16; filter 2:
out = s + prev*61/32 - prev2*15/16; filter 3: out = s +
prev*115/64 - prev2*13/16; integer arithmetic with truncation
toward zero, clamped to 16-bit. at block end with end flag: if
loop flag, continue at loop address, else voice ends (endx bit
set, envelope forced to 0). pitch: the voice advances through
decoded samples at pitch/4096 samples per output sample (pitch
`$1000` = native rate), with 4-tap gaussian interpolation across decoded samples
(amended 2027-01-01: linear interpolation left bitcrush images
on high-pitch voices; coefficient table is a declared
approximation of the hardware gaussian).
pitch modulation: voice v (v > 0) with pmon bit set scales its
pitch by voice v-1's output (declared formula: pitch * (1 +
prev_out/32768), clamped to 14 bits... model rule).

envelope: 11-bit level 0-2047. adsr mode: attack raises level by
32 per envelope tick until 2047, then decay lowers toward sustain
level ((sustain+1)*256 - 1 declared) at decay rate, then sustain
lowers slowly at sustain rate; key-off enters release (level -= 8
per sample, declared) to 0. gain mode: direct level (bits 6-0
<< 4) or programmed ramps per gain bits 7-5 (linear/exponential
decrease, linear/bent increase — declared approximations with the
same rate table). envelope tick rates come from a declared
32-entry rate table indexed by the 5-bit rate fields (attack rate
is doubled-plus-one indexing — declared): periods in output
samples: rate 0 = never, then 2048, 1536, 1280, 1024, 768, 640,
512, 384, 320, 256, 192, 160, 128, 96, 80, 64, 48, 40, 32, 24,
20, 16, 12, 10, 8, 6, 5, 4, 3, 2, 1 for rates 1-31. this table is
normative for slice 7 and a known approximation of the hardware
table.

noise: a 15-bit lfsr clocked at the flg noise rate (declared:
period from the same rate table indexed by flg bits 4-0); voices
with non bit set output the lfsr sign bit scaled by envelope
instead of brr. echo: voices with eon set sum into the echo input;
the echo buffer in audio ram (esa page, edl size) is read through
the 8-tap fir, scaled by efb feedback and added back, written
unless flg echo-write-disable; echo output scaled by evoll/evolr.
declared simplifications: fir sum is computed per sample with
8-bit coefficients >> 7 scaling, echo buffer samples are 16-bit
stereo pairs stored little-endian (declared layout), and buffer
wraparound is exact modulo buffer size.

mixing and output: per sample, voice output = interpolated sample
* envelope/2048, panned by voll/volr (signed, /128), summed over
voices, plus echo, scaled by mvoll/mvolr (/128), clamped to int16,
zeroed if flg mute or soft reset. soft reset (flg bit 7) also
keys off all voices and clears endx (declared). output is 32 khz
stereo int16; samples per quantum are produced by the master-cycle
accumulator (357,368 master cycles = 11,364.9 samples at the
declared ratio — the fractional remainder is machine state, so
block lengths alternate deterministically). silence is exactly 0.

## cartridge format and detection

cartridge images are raw rom dumps (`.sfc`/`.smc` shape). if the
file size modulo 1024 is exactly 512, a 512-byte copier header is
present and is stripped before all further processing (declared
rule); the rom hash in snapshots is over the stripped image. any
other size that is not a multiple of 32 kb is refused by name
(`truncated-or-padded-image`) unless it is at least 32 kb and the
header detection below succeeds on a power-of-two prefix... declared
simpler: non-multiple-of-32-kb images are refused by name, full
stop. images smaller than 32 kb or larger than 6 mb are refused by
name (`image-size-out-of-range`).

### internal header

the internal header sits at a mapping-dependent file offset:
lorom `$7fc0`, hirom `$ffc0`, exhirom `$40ffc0`. fields (offsets
from header start):

- `+$00` title, 21 bytes, space-padded ascii.
- `+$15` map mode: `$20` lorom, `$21` hirom, `$22` lorom with
  enhancement chip (declared: treated as chip-declaring, see
  refusals), `$23` sa-1 lorom, `$25` exhirom, `$30` lorom fastrom,
  `$31` hirom fastrom, `$35` exhirom fastrom. other values are
  not a valid header at that offset.
- `+$16` cartridge type: low nibble 0 = rom only, 1 = rom+ram,
  2 = rom+ram+battery, 3 = rom+coprocessor, 4 = rom+coprocessor+
  ram, 5 = rom+coprocessor+ram+battery, 6 = rom+coprocessor+
  battery (declared decode). high nibble identifies the
  coprocessor family where present (see refusals).
- `+$17` rom size: rom bytes = 1024 << value (value 8 = 256 kb,
  9 = 512 kb, 10 = 1 mb, 11 = 2 mb, 12 = 4 mb, 13 = 8 mb declared
  cap; a declared size larger than the image is a detection
  negative, not a refusal by itself).
- `+$18` sram size: 0 = none, else sram bytes = 1024 << value
  (1 = 2 kb, 2 = 4 kb, 3 = 8 kb, 4 = 16 kb, 5 = 32 kb, 6 = 64 kb,
  7 = 128 kb).
- `+$19` region: 0 japan, 1 north america, 2 europe, 3 scandinavia,
  4 finland, 5 denmark, 6 france, 7 holland, 8 spain, 9 germany,
  10 italy, 11 china, 12 indonesia, 13 korea, 14 common,
  15 canada, 16 brazil, 17 australia (declared table). regions
  2-17 except 1, 14, 15 are pal regions for this spec's refusal
  rule (declared simplification: region is a header claim, and the
  core is ntsc-only).
- `+$1a` licensee code, `+$1b` version: informational, ignored.
- `+$1c` checksum complement (16-bit), `+$1e` checksum (16-bit):
  valid when complement XOR checksum = `$ffff`. the checksum
  itself is the 16-bit sum of all rom bytes with the standard
  mirroring rule for non-power-of-two sizes; detection uses only
  the complement relation and, as a weaker signal, the sum.
- `+$20`..`+$3f` vectors: native cop/brk/abort/nmi/irq at
  `+$24`/`+$26`/`+$28`/`+$2a`/`+$2e` (declared offsets from the
  vector table base at header+$20: reserved 4 bytes, then cop,
  brk, abort, nmi, reserved, irq), emulation cop/abort/nmi/reset/
  irq at `+$34`/`+$38`/`+$3a`/`+$3c`/`+$3e`. the reset vector is
  header+$3c.

### detection algorithm (declared, normative)

score each candidate offset that lies inside the image (lorom,
hirom, exhirom):

- +4 if map mode byte matches the candidate mapping (including
  fastrom and chip variants of that mapping).
- +4 if checksum complement relation holds.
- +2 if the checksum sum matches the image bytes under that
  mapping's mirroring.
- +2 if the reset vector points into rom space for that mapping
  (lorom: `$8000`-`$ffff`; hirom/exhirom: `$8000`-`$ffff` in bank 0
  view) and the byte at the reset target is a plausible first
  opcode (declared set: `$78` sei, `$18` clc, `$38` sec, `$c2` rep,
  `$e2` sep, `$4c`/`$5c` jmp, `$a9` lda #, `$9c` stz, `$80` bra).
- +1 if the title is printable ascii and space-padded.
- +1 if declared rom size equals the image size rounded up to a
  power of two.
- -4 if map mode byte names a different mapping than the candidate.

the highest-scoring candidate wins if its score is at least 6 and
strictly greater than every other candidate's. otherwise the image
is refused by name: `ambiguous-cartridge-header` (tie or near-tie
within 1 point — declared) or `no-cartridge-header` (best score
below 6). homebrew images with zeroed headers are therefore
refused; that is a declared consequence, named in known absences,
not a bug to work around silently. the implementer must not add
filename-extension or size heuristics beyond this algorithm.

### mapping rules

- lorom: rom is mapped in 32 kb chunks at `$8000`-`$ffff` of banks
  `$00`-`$7d` and `$80`-`$ff` (bank index modulo chunk count, with
  non-power-of-two chunk counts mirrored by modulo — declared).
  banks `$40`-`$7d` lower halves (`$0000`-`$7fff`) mirror the same
  chunk's lower... declared: in lorom, banks `$40`-`$7d` map the
  full 64 kb as two consecutive 32 kb chunks (chunk 2*(bank-$40)
  in the lower half is not standard; the declared rule is: lower
  half of bank b in `$40`-`$7d` shows chunk (b mod chunkcount)
  bytes `$0000`-`$7fff` of the 64 kb window formed by chunks
  2*(b-$40) and 2*(b-$40)+1 when those exist, else mirrors by
  modulo). this corner is a spec gap; the fixture pins the rule as
  written and games that depend on the exact hardware behavior
  here are a known failure. sram in lorom: banks `$70`-`$7d` (and
  mirror `$f0`-`$ff`) at `$0000`-`$7fff`, 32 kb window per bank,
  sram offset = ((bank - $70) * 32 kb + offset) modulo sram size.
  sram also appears at `$6000`-`$7fff` of banks `$00`-`$3f`/`$80`-
  `$bf` for sram sizes up to 8 kb (declared: offset modulo sram
  size) — both windows alias the same bytes.
- hirom: rom mapped in 64 kb chunks at banks `$40`-`$7d` and
  `$c0`-`$ff` full range, and at `$8000`-`$ffff` of banks
  `$00`-`$3f`/`$80`-`$bf` showing the upper half of the chunk for
  bank+$40... declared: bank b in `$00`-`$3f` upper half = chunk b
  bytes `$8000`-`$ffff`; bank b in `$40`-`$7d` = chunk (b-$40)
  full; bank b in `$80`-`$bf` upper half = chunk (b-$80) upper
  half; bank b in `$c0`-`$ff` = chunk (b-$c0) full; chunk index
  modulo chunk count. sram in hirom: `$6000`-`$7fff` of banks
  `$00`-`$3f`/`$80`-`$bf`, offset = ((bank mod 32) * 8 kb +
  (offset - $6000)) modulo sram size (declared).
- exhirom: like hirom, but the first 4 mb and the remainder swap:
  banks `$00`-`$3f`/`$80`-`$bf` upper halves and `$40`-`$7d` show
  chunks from the second half of the image (offset +4 mb), banks
  `$c0`-`$ff` show the first half (declared rule). sram as hirom.
- rom mirroring for non-power-of-two images is by chunk modulo in
  all mappings (declared simplification of the hardware mirror
  tree; known failure for images whose size is not a power of two
  and that read mirrored regions expecting the hardware pattern).
- fastrom map modes (`$30`/`$31`/`$35`) do not by themselves enable
  fast access; the game sets `$420d`. the header bit is
  informational (declared).

### enhancement chips: declared absent, refused by name

if the cartridge type low nibble indicates a coprocessor (3-6), or
the map mode is `$22`/`$23`, the cartridge is refused at load. the
refusal names the chip when identifiable from the type high nibble
and map mode (declared identification table):

- map mode `$23`: `sa-1`.
- type high nibble `$1` with map mode `$20`/`$30`: `super-fx`
  (gsu). (super fx headers also commonly declare lorom with type
  `$13`-`$15`.)
- type `$03`-`$06` (high nibble 0, coprocessor present): `dsp-1`
  family, refused as `dsp-1/dsp-2/dsp-3/dsp-4` — the header alone
  does not distinguish them, and the refusal says so.
- type high nibble `$2`: `obc1` (declared identification; some
  `$2x` types are other hardware — the refusal names obc1 and the
  type byte, so a misidentification is visible, not silent).
- type high nibble `$3`: `sa-1` (when map mode is not already
  `$23`).
- type high nibble `$4`: `s-dd1`.
- type high nibble `$e`: `super-fx` variant / `st018` family,
  refused as `st010/st011/st018` when the low nibble and title do
  not indicate super fx (declared: refuse as
  `enhancement-chip-type-$ex` with both names in the message).
- type high nibble `$f`: `cx4` or `spc7110` or `srtc` family,
  refused as `cx4/spc7110/srtc (type $fx)` — again, the header
  does not fully distinguish them and the refusal says so.
- any other coprocessor-declaring type: refused as
  `unknown-enhancement-chip (cartridge type $xx)`.

the refusal is a load-time error naming the chip and the header
bytes that identified it. the core never runs such an image with
the chip ignored, and the manifest lists every chip above as a
declared-absent optional capability. this identification table is
known-imperfect (spec gap): its job is honest refusal, not perfect
taxonomy, and a wrong name in a refusal is a spec bug to fix here.

other refusals by name: pal region (`pal-region-cartridge`),
ambiguous/no header (above), size problems (above), sram size
declared but type says no ram (declared: sram is still provided
volatile, battery only if type says battery — not a refusal),
rom size field zero (detection negative only).

### sram and the persistent-storage handshake

- sram size comes from the header size byte; if the type byte says
  ram present but the size byte is 0, declared size is 8 kb. if
  the size byte is nonzero but the type says rom-only, sram is
  provided at the declared size, volatile.
- battery-backed (type low nibble 2, 5, or 6 — 5/6 never reach
  here because coprocessor cartridges are refused): sram bytes are
  the persistent-storage content. at power-on the shell supplies
  initial bytes (or none, meaning zeroes); the core exposes the
  bytes plus a dirty signal that sets on any sram write and clears
  when the shell acknowledges a flush, per the platform handshake.
  snapshot sram bytes and persistent bytes must agree at any
  quantum boundary.
- volatile sram powers on zeroed and is still part of snapshot
  state. sram contents survive reset. sram writes through any
  alias window dirty the same bytes.

## joypads

two standard pads. each pad's buttons, in serial order: b, y,
select, start, up, down, left, right, a, x, l, r, then four zero
bits, then 1s forever (declared tail).

- auto-read: when `$4200` bit 0 is set, at vblank start the core
  latches both pads and fills `$4218`/`$4219` (joy1: high byte =
  b y select start up down left right in bits 7-0, low byte =
  a x l r 0 0 0 0 in bits 7-4) and `$421a`/`$421b` for joy2.
  `$4212` bit 0 reads 1 for a declared 4,224 master cycles after
  vblank start (the auto-read duration model), then 0; the joy
  registers update at the end of that window (declared; reads
  during the window return the previous frame's values).
- manual read: writing 1 then 0 to `$4016` bit 0 latches both pads;
  while the strobe bit is 1, reads return the b button repeatedly.
  each read of `$4016` returns joy1's next serial bit in bit 0
  (bits 7-1 read 0 — declared open-bus substitute; the hardware
  signature bits are a known failure) and shifts; `$4017` does the
  same for joy2. `$4016`/`$4017` are in the extra-slow range.
  auto-read and manual reads are independent in this model
  (declared simplification; hardware auto-read disturbs manual
  shift state — known failure).
- opposite directions (up+down, left+right) pass through as given;
  the core does not sanitize them.

## input declaration

- two ports. each port's declared subset of the platform base pad
  is exactly: dpad up, down, left, right; face buttons a, b, x, y;
  bumpers l, r; start, select. twelve boolean fields per port,
  twenty-four per frame. this is the eight-face-button base pad
  earning its keep: a/b/x/y plus l/r plus start/select are eight
  non-dpad buttons, all served, none synthesized. no analog
  sticks, triggers, home, or specialized fields in slice 7.
- mapping to the universal pad is by name: snes a/b/x/y are the
  universal face buttons a/b/x/y, snes l/r are the universal
  bumpers, dpad/start/select are themselves. translation from
  richer devices happens before the frame exists.
- an input frame carries only these declared fields; the core must
  reject or ignore-by-construction any frame carrying undeclared
  fields, per the platform input model. the input-manifest hash in
  snapshot/replay headers covers this declaration.
- both ports are always present; an absent second player is a
  frame of all-false for port 2, not a missing port.
- reset is not an input-frame field; it is a recorded event at a
  quantum boundary (see timing model).

## power-on and reset state

power-on is construction of a fresh machine. every value below is a
declared deterministic choice; where hardware is unspecified or
varies by unit, the choice is named as a choice and the boot-state
accuracy area carries it.

- cpu: emulation mode (`E` = 1, `M` = `X` = 1), `I` = 1, `D` = 0,
  `A` = `X` = `Y` = 0, `S` = `$01ff`, `D` = 0, `PBR` = `DBR` = 0,
  `PC` from the reset vector. the reset sequence's cycles are not
  charged at power-on. master-cycle counter and carried phase = 0,
  scanline 0.
- wram 128 kb all zero (hardware powers up with a pattern; zero is
  the declared choice and caps boot-state). sram per the handshake
  (persistent bytes if battery, else zero). vram, oam, cgram all
  zero. audio ram zero except the ipl state machine's port latches
  (apuio read signature `$aa`/`$bb`).
- ppu registers all zero except: inidisp = `$8f` (forced blank,
  full brightness — declared, matching the usual documented
  power-on), stat77/stat78 version bits as declared, field parity
  0. scroll/mode7 latch = low-byte-next, cgram latch = low,
  oam pair latch clear.
- cpu registers `$4200`-`$421f` zero (nmi off, auto-read off,
  fastrom off), multiply/divide results zero and not busy, joy
  registers zero, nmi-pending and timer-irq flags clear.
- dma channel registers zero; hdma disabled, no channel active.
- joypad shift state: latched bits all zero, strobe 0.
- audio: spc700 in ipl state (above), dsp registers zero, flg =
  `$e0` (soft reset + mute + echo write disable — declared
  power-on), voices keyed off, envelope levels 0, endx 0, timers
  disabled with counters 0, sample accumulator 0, noise lfsr = 1
  (declared seed; all-zero would lock up).
- fault state: none. there is no cpu fault state in this core —
  every opcode is defined; `STP` halt is machine state, not a
  fault.

reset (event at a quantum boundary, recorded in the log): main cpu
reset sequence as specified in the cpu section (7 accesses charged
into the new quantum), ppu inidisp forced blank set (`$2100` bit 7
= 1, brightness preserved — declared), nmi enable and auto-read
enable cleared (`$4200` = 0), hdma disabled (`$420c` = 0; declared),
timer irq flag cleared. everything else is unchanged: wram, sram,
vram, oam, cgram, ppu registers other than inidisp, dma registers,
scanline/phase counters, joypad state, and the entire audio
subsystem (the spc700 keeps running its program across a main-cpu
reset; games that re-upload after reset rely on the ipl re-entry
rule or on their audio driver still listening — both are modeled).
a reset does not restart the frame.

## complete machine state (state schema enumeration)

this enumeration is the universal per-system state schema for the
snes: every piece of state a snapshot must carry so that restore +
same inputs = same future, bit-exact. no core-private extension is
permitted unless labeled as one in the schema and excluded from
cross-core state-hash comparison. derived values (rendered pixels,
mixed samples, bank window contents) are not state; the inputs they
derive from are.

### snapshot header and configuration (validated on restore)

- core identity and version, rom hash (of the stripped cartridge
  image bytes), state-schema version, input-manifest hash, quantum
  index, completeness marker, per the platform spec. a snapshot
  whose rom hash or schema version does not match is refused, not
  adapted.
- cartridge configuration derived at load, carried or re-derived
  identically: mapping (lorom/hirom/exhirom), rom size, sram size,
  battery flag, region, map mode and type bytes. if re-derived
  from the rom on restore, the rom hash check is what makes that
  safe; the schema must say which.

### mutable machine state (the snapshot body)

- timing: master-cycle phase within the frame (scanline 0-261 and
  master cycle within scanline 0-1363, or the equivalent single
  counter), carried overshoot phase, quantum index (one canonical
  copy), interlace field parity, spc700 cycle remainder (master
  cycles accumulated toward the next spc cycle), dsp sample
  accumulator remainder.
- main cpu: `A` (full 16 bits including the hidden high byte),
  `X`, `Y`, `S`, `D`, `PC`, `PBR`, `DBR`, `P`, `E`, halted state
  (running / wai / stp), nmi-pending flag, timer-irq flag.
- cpu registers: nmitimen, wrio latch, wrmpya, wrdiv dividend and
  divisor latches, multiply/divide result registers and busy
  deadline (master cycles remaining, or absolute deadline in frame
  phase terms — schema picks one), htime, vtime, memsel, joy1/joy2
  auto-read registers, auto-read busy deadline.
- memory: wram 131,072 bytes; sram at declared size (also the
  persistent-storage content when battery-backed); wram port
  address (17 bits).
- ppu registers: inidisp, obsel, oamadd (9 bits + rotation bit +
  deferred-reload pending value/flag), oam internal address, oam
  pair latch byte + pending flag, bgmode, mosaic, bg1sc-bg4sc,
  bg12nba, bg34nba, eight scroll values (10 bits each), shared
  scroll/mode7 write latch phase, vmain, vmadd (15 bits), vram
  prefetch buffer (2 bytes), m7sel, m7a-m7d, m7x, m7y (16 bits
  each), cgadd, cgram write latch byte + phase, cgram read latch
  phase, w12sel, w34sel, wobjsel, wh0-wh3, wbglog, wobjlog, tm,
  ts, tmw, tsw, cgwsel, cgadsub, fixed color (15 bits), setini,
  latched ophct/opvct values + read latch phases, stat77
  range/time flags.
- ppu memory: vram 65,536 bytes, oam 544 bytes, cgram 512 bytes.
- dma, per channel (x8): dmap, bbad, a1t (16 bits), a1b, das
  (16 bits), dasb, a2a (16 bits), ntrl, the `+b` storage byte,
  hdma active flag, hdma lines-remaining-in-entry and repeat flag
  (or ntrl as the canonical copy — schema picks one), hdma
  ended flag. plus hdmaen latch.
- joypads: strobe level, per-port latched button bits (12) and
  manual read position (saturating).
- audio cpu: `A`, `X`, `Y`, `SP`, `PC`, `PSW`, halted state,
  ipl state machine state (idle/transfer, destination, index,
  last echoed value) or running flag, control register `$f1`,
  dsp address latch `$f2`, port latches both directions (8 bytes),
  aux storage `$f8`/`$f9`, timer targets, timer internal counters,
  timer output counters, timer enables (or `$f1` as canonical).
- audio memory: 65,536 bytes (including the ipl window area as ram
  bytes, whatever the window enable says).
- dsp: all registers `$00`-`$7f` as written (voice voll/volr/
  pitch/srcn/adsr1/adsr2/gain, globals, fir coefficients), plus
  per-voice runtime state: brr block address, sample position
  within block, decoded sample history (prev, prev2), interpolation
  phase, envelope level and phase (attack/decay/sustain/release/
  gain), envelope tick counter, key-on pending flag, ended flag;
  endx; noise lfsr and tick counter; echo buffer position. echo
  buffer contents live in audio ram and are already carried there.
- irq/nmi line states are derived from the flags above and are not
  stored separately.

### derived and host state (explicitly not machine state)

- emitted frame pixels and audio samples, bank window mappings
  (derived from mapping + rom), persistent-storage dirty flag and
  flush bookkeeping (platform state; the bytes are machine state),
  shell pacing, rendering caches, decoded-tile caches.

### canonical form, equality, and hashing

- one canonical byte encoding: fixed field order, fixed widths,
  little-endian integers, arrays at declared lengths, booleans as
  0/1 bytes, masked canonical forms (10-bit scrolls stored as
  16-bit with high bits zero, 15-bit colors with bit 15 zero,
  `P` with `M`/`X` forced when `E` is set — or the schema stores
  raw and validates; it picks one and says so). two machines are
  in the same state iff their canonical encodings are byte-equal;
  the state hash is a hash of the canonical encoding. restore must
  reject non-canonical encodings (out-of-range fields, unmasked
  bits) rather than silently accepting two encodings of one state.

## manifest declarations this spec requires

- system: snes-ntsc. media: raw rom images, lorom/hirom/exhirom
  mappings as named capabilities, copier-header stripping declared.
  input: two ports, declared subset above. quantum: one frame as
  defined. output: 256/512 x 224/239 rgb frame (dimensions in
  output metadata per quantum), 32 khz stereo int16 audio block.
  persistent storage: battery sram handshake. accuracy: per-area
  declaration below. known absences: every enhancement chip named
  in the cartridge section, pal, multitap and specialized
  peripherals, bs-x/sufami/super-game-boy, ipl rom bytes,
  open-bus reads — each named in the manifest, not buried in prose.

## accuracy areas

derivation follows docs/accuracy.md: per-area label + evidence +
known-failures list; a non-empty known-failures list caps its area
at self-reported; the derived tier is the weakest effective area.
tier evidence meanings for this core:

- untested: implemented from this spec, no fixture assertion covers
  it yet.
- self-reported: the implementer's declaration, with spot checks at
  most; or the area's behavior is a declared simplification/choice
  rather than a hardware claim, however well tested the choice is.
- test-verified: hand-authored fixture assertions (see fixture
  requirements) cover the area's specified behavior including its
  edge cases named in this spec, and pass. spot coverage that skips
  named edge cases does not earn this label.
- cycle-verified: evidence against hardware cycle behavior showing
  cycle counts and event timing match hardware, not just this
  spec's declared model. nothing in slice 7 is expected to earn
  this; the roadmap forbids cycle-verified claims without cycle
  evidence, and the timing model itself is instruction-granular.

areas (granular; bg modes and chips are separate areas so one weak
mode cannot hide inside a strong average):

| area | covers | cap from declared simplifications |
|---|---|---|
| cpu-semantics | opcode semantics, widths, modes, decimal, stack, block moves | self-reported: open-bus reads 0, bank-edge wrap rule declared, decimal flag corners gapped |
| cpu-timing | access counts, speed classes, branch/page rules | self-reported: instruction-boundary ordering, cycle table is a model, speed map simplified |
| interrupts | nmi/irq/reset/brk/cop vectors, priority, wai wake | self-reported: boundary polling, no delay/hijack quirks |
| memory-map | wram mirrors, register decode, unmapped, wram port | test-verified reachable |
| dma | general dma modes, direction, step, halt cost | self-reported: unit-boundary ordering, overhead model |
| hdma | table walk, direct/indirect, repeat, per-line schedule | self-reported: line-boundary schedule, mid-frame enable deferred |
| ppu-registers | register latches, vram/oam/cgram ports, counters | self-reported: access-during-display accepted, counter model |
| bg-modes-0-1 | 2bpp/4bpp layers, tilemaps, scroll, priority | self-reported: scanline granularity |
| bg-modes-2-4 | 8bpp, offset-per-tile | self-reported: opt bit model gapped, scanline granularity |
| bg-modes-5-6 | hires layers, pseudo-hires | self-reported: per-frame width rule, interlace simplified |
| bg-mode-7 | affine transform, extbg, outside behavior | self-reported: rounding declared, m7sel 0/1 merged |
| sprites | oam, sizes, limits, flips, priority, rotation | self-reported: limit counts are model values, rotation model |
| windows-color-math | window logic, masking, add/sub/half, clip, fixed color, direct color | self-reported: direct-color expansion approximated |
| ppu-timing | scanline structure, vblank, overscan, h/v irq points | self-reported: events at unit boundaries, hblank model value |
| spc-cpu-semantics | spc700 instruction set, timers, ports | test-verified reachable |
| spc-cpu-timing | spc cycle counts, interleave ratio | self-reported: cycle table is a model, unit-boundary ports |
| audio-boot | ipl upload protocol substitute | self-reported: behavioral substitute, no rom bytes, poll counts differ |
| dsp-voices | brr decode, pitch, envelopes, key on/off, endx | self-reported: interpolation and rate table approximated |
| dsp-echo-noise | echo fir/feedback, noise lfsr, pitch modulation | self-reported: declared formulas |
| audio-output | mixing, sample rate/block contract | self-reported: approximation by declaration |
| cartridge-format | header detection, mappings, refusals by name | self-reported: detection scoring is a declared algorithm, chip taxonomy imperfect, mirror modulo |
| sram-persistence | battery handshake, aliases, volatile sram | test-verified reachable |
| input | auto-read, manual serial, declared-fields-only frames | self-reported: manual/auto independence, signature bits 0 |
| boot-state | power-on/reset values as declared | self-reported: zeroed ram and declared choices |
| snapshot-state | schema completeness, round-trip, restore-continue-by-hash | test-verified reachable |
| determinism-replay | two-run hash equality, bit-exact replay incl. reset events | test-verified reachable |
| known-absences | enhancement chips, pal, peripherals, ipl bytes | self-reported as a declaration; each absence named and refusal tested |

expected derived tier for slice 7: self-reported, by weakest-area
derivation over the capped areas. playability is declared
separately with its own evidence and never feeds the tier.

## fixture requirements

no copyrighted roms, no boot bytes, ever. fixtures are
hand-authored assembly (or a generator emitting equivalent bytes)
in the repo, assembled by a small in-repo assembler or emitted by a
generator script whose output is checked in or reproducibly built.
at minimum: one lorom fixture image, one hirom fixture image, one
exhirom-shaped header image for detection (may reuse hirom code),
and header-variant images for refusal tests. each fixture program
writes results to known wram locations (or drives observable ppu/
dsp state) so tests assert on machine state, not screenshots alone.
the fixture must exercise, at minimum:

- cpu modes: reset into emulation mode, `CLC`/`XCE` to native,
  `REP`/`SEP` width switching with hidden-byte preservation,
  16-bit arithmetic and addressing, direct page with nonzero `D`,
  stack-relative and long addressing, block move `MVN`/`MVP`,
  decimal `ADC`/`SBC`, `BRK`/`COP` vectors, `WAI` wake by nmi,
  interrupt dispatch/return in both modes.
- memory and dma: wram mirrors, wram port, general dma wram->vram
  (mode 1), dma to cgram and oam, hdma rewriting scroll and
  brightness per line (direct and indirect, repeat and non-repeat
  entries), hdma table in wram modified mid-frame.
- bg rendering: mode 1 scene (4bpp bg1 + 2bpp bg3 with priority
  bit both ways), mode 0 four-layer scene, mode 3 8bpp scene,
  mode 7 rotated/scaled plane, mode 5 hires scene (width metadata
  asserted), window masking a layer region, color math add and
  subtract with half, mosaic on one layer, scroll wrap at tilemap
  edges, 16x16 tiles, flips.
- sprites: multiple sizes, flips, priorities against bg, 33rd
  sprite on a line dropped with range flag set, sprite partly off
  the left edge, oam pair-latch write behavior.
- joypad: auto-read values for a scripted input frame on both
  ports, manual serial read sequence, strobe-high repeated reads,
  undeclared-field frame rejected.
- sram: write pattern, snapshot, fresh machine with supplied
  persistent bytes, read back; volatile sram zeroed at power-on;
  alias windows see the same bytes.
- spc upload/tone: main-cpu side performs the full ipl upload
  protocol (two blocks, then jump) uploading a hand-authored
  spc700 program that sets up one dsp voice with a hand-authored
  brr sample, keys it on, and echoes a counter through the ports;
  test asserts nonzero audio samples at the expected rough pitch,
  port counter advancing, timer counter reads, and key-off silence.
- cartridge: lorom and hirom boot, exhirom detection, copier
  header stripped, ambiguous header refused, pal region refused,
  one refusal per named enhancement chip family (synthetic headers
  with the identifying type/map bytes), truncated image refused.
- state/determinism: snapshot round-trip at a quantum boundary,
  restore-continue hash equals uninterrupted hash (including a
  snapshot taken mid-hdma-frame and one with a dsp voice sounding),
  two-run equality, replay from rom + input log including a reset
  event, non-canonical snapshot rejected, wrong-rom-hash snapshot
  refused.

## acceptance tests (objective)

the implementer must pass, with evidence (test command + result),
at least:

1. every fixture assertion above, in the repo test suite.
2. core blockers for snes per docs/roadmap.md: two-team provenance
   log present, exact mandatory subset declared, universal state
   schema with round-trip + restore-continue hash equality,
   determinism across two runs, offline bare-html play/save/resume,
   declared input subset with no unused frame fields, bit-exact
   replay, granular accuracy with derived tier recomputed from the
   declaration, generated manifest with check mode.
3. refusal tests: each named refusal in the cartridge section
   produces a load error naming the chip/reason, and no refused
   image runs.
4. quantum accounting: one quantum advances exactly one frame of
   master time plus carried overshoot, asserted via scanline/phase
   state across consecutive quanta; audio block lengths follow the
   declared accumulator sequence.
5. accuracy declaration matches the area table above, every capped
   area carries its known-failures list, derived tier is the
   weakest effective area, and no area claims cycle-verified.
6. similarity check against reference implementations run and
   logged in provenance before any release claim (standing owed
   item; not a slice-7 build blocker, but named here so it is not
   lost).

## declared simplifications

each simplification the implementer is allowed — indeed, required,
so that two implementers of this spec build the same machine — with
the accuracy cap it imposes. anything not listed here and not
specified above is a spec gap (next section), not implementer
discretion. silent simplifications are forbidden: if the
implementer finds behavior this spec does not cover, the choices
are amend the spec (labeled) or record a known failure; quietly
picking something is the one forbidden move.

1. instruction/unit-boundary ordering of bus effects vs scanline
   and audio time. caps cpu-timing, ppu-timing, dma, hdma,
   interrupts.
2. interrupt polling at unit boundaries only; no one-instruction
   delays, no hijack. caps interrupts.
3. open-bus reads return 0 (unmapped, write-only registers,
   joypad signature bits, ipl window bytes). caps cpu-semantics,
   input, audio-boot.
4. scanline-granular rendering; within-line register changes take
   effect next line. caps all bg/sprite/window areas.
5. cpu cycle table and access-speed charging are declared models.
   caps cpu-timing.
6. block moves are one uninterruptible unit. caps cpu-timing,
   interrupts.
7. ppu memory writes during active display are accepted and apply
   next line. caps ppu-registers, bg areas.
8. sprite per-line limits are 32 sprites / 34 tiles in index
   order; a sprite crossing the tile budget draws its fetched
   columns partial (amended 2027-01-01). caps sprites.
9. priority ordering tables are the declared model. caps bg areas,
   sprites, windows-color-math.
10. mode 7 rounding, m7sel outside-mode merge, direct-color
    expansion, offset-per-tile bit model: declared approximations.
    caps bg-mode-7, bg-modes-2-4, windows-color-math.
11. hires width is per-frame; interlace does not double height.
    caps bg-modes-5-6.
12. hdma schedule at line boundaries; mid-frame hdmaen writes apply
    next frame; general dma does not corrupt hdma state. caps
    hdma.
13. ipl boot is a behavioral state machine, not rom bytes. caps
    audio-boot.
14. dsp gaussian coefficients are approximated, envelope rate
    table is declared,
    echo/noise/pitch-modulation formulas are declared. caps
    dsp-voices, dsp-echo-noise, audio-output.
15. spc700 cycle table and 21:1 interleave are declared models;
    port visibility at unit boundaries. caps spc-cpu-timing.
16. cartridge detection is the declared scoring algorithm; rom
    mirroring is chunk modulo; chip identification table is
    best-effort. caps cartridge-format.
17. pal, enhancement chips, peripherals refused by name. caps the
    claim scope of cartridge-format and known-absences (the
    refusals themselves are testable behavior).
18. power-on ram zeroed, register choices declared. caps
    boot-state.
19. multiply/divide busy windows and auto-joypad duration are
    declared master-cycle models. caps cpu-timing, input.
20. manual and auto joypad reads are independent. caps input.

## spec gaps

marked honestly rather than invented silently. the implementer
builds the declared model where one is given and records the gap in
the relevant area's known-failures list; closing a gap requires
amending this spec first, not implementer discretion.

- vmain address remapping modes 1-3: the exact bit rotations are
  the reader's weakest recollection. the spec declares the modes
  exist; the implementer must either pin a rotation by fixture and
  record it as a spec amendment, or declare remapping modes
  unimplemented in ppu-registers known failures. silently ignoring
  the bits is forbidden.
- offset-per-tile bit assignment (modes 2/4/6) and mode 6 specifics.
- direct-color pixel expansion formula.
- decimal-mode flag corners (`N`/`V`/`Z` in decimal `ADC`/`SBC`)
  and `BRK`/`COP`/`RTI` exact cycle counts by mode.
- 16-bit operand wrap at bank boundaries per addressing mode.
- lorom banks `$40`-`$7d` lower-half mapping and hirom sram bank
  modulo details; exhirom swap boundary for images between 4 mb
  and 6 mb.
- enhancement-chip identification from header bytes alone (several
  chips share type bytes; the refusal names are best-effort).
- hblank position, h-irq dot conversion, ophct dot scale, and the
  exact vblank-start line interaction with overscan toggling
  mid-frame.
- sprite priority rotation exact rule; obsel size pairs 6/7;
  sprite tile-number wrap for large sprites at name-table edges.
- mosaic vertical phase reset rules; window behavior in hires
  beyond coordinate doubling; color-math half rule when sub pixel
  is backdrop.
- spc700 `DIV` overflow behavior, `TCALL` vectors with ipl window
  disabled, timer target-0 and enable-edge behavior.
- dsp envelope rate table exact values, attack-rate indexing,
  gain-mode ramp shapes, pitch-modulation formula, echo buffer
  sample layout and fir scaling, brr shift 13-15 behavior,
  envx/outx read scaling.
- multiply/divide interaction when both are started back to back,
  and result-register reads during the busy window beyond the
  declared previous-value rule.
- whether region byte alone should refuse pal cartridges that
  would run acceptably at ntsc timing; declared rule refuses, and
  revisiting it is a spec amendment, not a code tweak.

## sources, exclusions, and attestation

- sources class: public hardware documentation knowledge — the
  documented behavior of the 65816 and spc700 cpus, the snes ppu,
  dma/hdma, cpu-register, joypad, and s-dsp register interfaces,
  the cartridge internal-header format and lorom/hirom/exhirom
  mappings, and the enhancement-chip roster, as carried in the
  reader's model knowledge of those public hardware documents. no
  web browsing was used for this spec.
- no emulator source code was read, cloned, fetched, or consulted,
  in any form, for this document. no existing emulator
  implementation informed any behavior, table, or constant above.
  the opcode tables, register maps, and constants are hardware
  documentation facts reproduced from that knowledge; where that
  knowledge was uncertain, the item is marked a spec gap or a
  declared choice rather than presented as verified hardware fact.
- platform documents consulted, as permitted: the corebump platform
  spec (`~/workspace/specs/corebump.md`), `docs/roadmap.md` slice 7
  plus core blockers and autonomy contract, `docs/accuracy.md`, and
  the prior reader specs (`docs/nes-behavioral-spec.md`,
  `docs/gameboy-behavioral-spec.md`, `docs/chip8-behavioral-spec.md`)
  as format examples only. no core implementation source was read;
  in particular nothing under `src/` was opened.
- model involvement disclosed: this spec was written by a language
  model (Muse, acting as the reader team for slice 7) from the
  sources class above. the implementer team works from this spec
  plus the platform spec only; implementer questions return through
  the reader as logged spec revisions. the truthful claim is built
  under formal clean-room process with disclosed tooling, not
  provably uninfluenced.
- copyrighted material: none included. no rom images, no boot code
  or boot bytes, no proprietary documentation text. register
  names, mnemonics, and chip names are factual identifiers.
