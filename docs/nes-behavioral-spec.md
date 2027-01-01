# nes (ntsc) behavioral spec

spec version: 1
status: reader-side behavioral spec for corebump slice 6
system: Nintendo Entertainment System, ntsc model only
eventual implementation language: javascript (this document is not code)

## purpose and scope

this document describes the observable behavior of an ntsc nes
completely enough to implement a deterministic core from this document
plus the corebump platform spec (`~/workspace/specs/corebump.md`),
without consulting any existing emulator implementation. it describes
the cpu, memory map, picture processor, audio processor, controllers,
cartridge format, the named first mapper set, timing, boot/reset
state, the complete machine state a snapshot must carry, accuracy
areas, and fixture requirements. it does not describe code structure.

in scope:

- the cpu: the 6502-family core inside the Ricoh 2A03, with decimal
  mode absent. full official opcode set, addressing modes, cycle
  counts, page-cross and branch penalties, interrupts, stack, dma
  halt, controller ports, and the apu frame-counter interrupt basics
  that live on the cpu bus.
- the ppu (Ricoh 2C02 class): registers `$2000`-`$2007` and `$4014`,
  nametables and mirroring, pattern tables, palette, oam and sprites,
  background rendering at scanline granularity, vblank/nmi timing,
  status flags, loopy `v`/`t`/`x`/`w` behavior, and scrolling.
- the apu: two pulse channels, triangle, noise, and dmc, at register
  and behavioral level, with a declared mixing approximation and a
  declared sample-output contract.
- cartridges in iNES format with mappers 0 (nrom), 1 (mmc1), 2
  (uxrom), 3 (cnrom), 4 (mmc3), and 7 (aorom), each with real
  banking/mirroring/irq behavior as specified below. battery-backed
  prg ram through the platform persistent-storage handshake.
- one declared timing model, deterministic execution, snapshot state,
  input declaration, accuracy areas, and a hand-authored fixture path.

out of scope, and the core must declare these absences rather than
silently approximating them:

- pal and dendy timing, and every non-ntsc variant. a cartridge whose
  header declares pal-only operation is refused by name (see cartridge
  format); there is no pal mode to fall back to.
- every mapper outside the named first set, all expansion audio
  (mmc5, vrc6, namco 163, sunsoft 5b, fds, and the rest), the fds
  itself, and cartridge coprocessors. an unsupported mapper is refused
  at load by number; it is never run as if it were a supported one.
- unofficial (undocumented) cpu opcodes. executing one is a
  deterministic fault (see cpu), never a silent nop and never an
  approximation of the unofficial semantics.
- the zapper/light gun, four-player adapters, power pad, keyboard,
  and every specialized peripheral. two standard controllers only;
  specialized input is a later declared capability.
- vs. system and playchoice-10 hardware: refused at load by name.
- cycle-level bus behavior inside an instruction: the exact cpu cycle
  on which each read or write lands, open-bus decay, sprite evaluation
  corruption, ppu register write suppression during the first frames,
  and analogous electrical detail. the timing model below states what
  is claimed instead, and the accuracy declaration must repeat the
  limit.
- analog video and audio behavior: ntsc artifacting, composite
  encoding, exact master-palette rgb values, and analog filter
  response. the core emits palette indices and declared-approximation
  samples (see ppu output and apu mixing).

## notation and timing units

- prose values are decimal unless prefixed with `$` (hexadecimal,
  the nes convention) or `0x`. addresses are written `$8000` style.
  bit numbering is bit 7 = most significant. `a:b` after a register
  means bits a down to b inclusive.
- register names (`A`, `X`, `Y`, `SP`, `PC`, `P`), flag names (`N`,
  `V`, `B`, `D`, `I`, `Z`, `C`), instruction mnemonics (`LDA`, `JMP`),
  and chip/mapper names are proper names and keep their conventional
  casing; everything else in this document is lowercase.
- the ntsc master clock is 21.477272 mhz. the cpu clock is master/12
  = 1,789,773 hz (approximately; the exact fraction is master/12 and
  no part of this spec depends on the decimal). the ppu clock is
  master/4 = 5,369,318 hz. one ppu clock is one dot. the cpu:ppu
  ratio is exactly 1 cpu cycle = 3 ppu dots.
- one scanline is 341 dots. one frame is 262 scanlines: visible
  0-239, post-render 240, vertical blank 241-260, pre-render 261.
  a full frame is 341 x 262 = 89,342 dots = 29,780.67 cpu cycles.
  on odd frames with background rendering enabled, the pre-render
  scanline is one dot shorter (340 dots), making the frame 89,341
  dots. frame parity and the dot phase within the cpu cycle are
  therefore real machine state, not rounding error to be discarded.
- arithmetic wraps modulo the register width unless a flag rule says
  what was carried out. `PC` wraps modulo 65,536. zero-page address
  arithmetic wraps inside page zero where stated.

## timing model and quantum

recommendation, stated as the definition for slice 6:

- one quantum is one video frame: from scanline 0, dot 0 through the
  end of the pre-render scanline (261), 89,342 dots, or 89,341 on an
  odd frame with background rendering enabled (the odd-frame dot
  skip). the core advances logical time only when the shell runs a
  quantum; it never reads a wall clock. host pacing, speed
  multipliers, and pause are shell concerns.
- because a frame is not a whole number of cpu cycles, execution is
  instruction-granular against a dot counter: the core executes whole
  instructions (or interrupt dispatches, or dma halts), each advancing
  ppu time by exactly 3 dots per cpu cycle and apu time by its rules,
  until the frame's dot total is reached or passed. an instruction
  that straddles the quantum boundary completes whole; the overshoot
  dots (0, 1, or 2 dots past the boundary, plus the fractional phase
  the odd-frame skip introduces) are carried into the next quantum as
  the starting dot phase. the snapshot state therefore includes
  scanline, dot, and frame parity, and a quantum boundary is not
  required to sit at dot 0 of scanline 0 in the carried phase — it
  sits within the first instruction's worth of dots of it. this is
  the declared model; it is deterministic and replay-exact.
- within a quantum, observable ordering is at instruction boundaries:
  an instruction's reads and writes take effect as a unit at the start
  of its cycle span, then ppu/apu time advances by the instruction's
  cycle count, applying every ppu event (scanline transitions, vblank
  set, nmi assertion, loopy transfers, sprite-0/overflow evaluation
  points, mmc3 irq clocks) and apu event (frame-counter steps,
  channel timers, dmc fetches) whose scheduled dot/cycle falls inside
  the span, in scheduled order. a register write therefore lands up
  to one instruction earlier, relative to ppu dots, than on hardware.
  this is the central declared simplification of the timing model; it
  caps the cpu-timing, ppu-timing, and mapper-4 areas (see declared
  simplifications).
- input is sampled once per quantum: each quantum receives one input
  frame (the declared subset below), held constant for the whole
  quantum. a press present in no input frame is never observed.
  controller strobe/shift behavior within the quantum still operates
  normally against that held frame.
- the video frame emitted for a quantum is the 256x240 image rendered
  during that quantum (see ppu for exactly when each scanline's
  pixels are fixed). the audio emitted is the sample block for that
  quantum at the declared sample rate (see apu).
- determinism statement: given the same cartridge image, the same
  initial persistent bytes, the same declared configuration, and the
  same sequence of input frames, the machine state at every quantum
  boundary, every emitted frame, and every emitted sample block are
  identical across runs and across hosts. no wall clock, no unseeded
  randomness, no host floating-point dependence in state evolution:
  mixing arithmetic that feeds only emitted samples may use floating
  point if the sample values are quantized deterministically (see
  apu), but no float result may feed back into machine state.
- reset is an input where the platform requires it, not a core
  operation outside the quantum stream: a reset event takes effect at
  a quantum boundary and is recorded in the input/event log like any
  other input, so replay reproduces it. power-on is construction of
  a fresh machine from the declared power-on state.

## cpu

the cpu is the 6502 core of the 2A03: an 8-bit processor with a
16-bit address bus and no decimal mode. `SED`/`CLD` set and clear the
`D` flag, but `ADC` and `SBC` always operate in binary. there is no
decimal adjust of any kind.

### registers and flags

- `A`, `X`, `Y`: 8-bit accumulator and index registers.
- `SP`: 8-bit stack pointer. the stack occupies page `$0100`-`$01FF`;
  the effective stack address is `$0100 + SP`. push writes at
  `$0100 + SP` then decrements `SP`; pull increments `SP` then reads.
  `SP` wraps modulo 256.
- `PC`: 16-bit program counter.
- `P`: status flags, bit layout `N V - B D I Z C` (bits 7-0). bit 5
  has no flag and always reads as 1 in pushed copies. bit 4 (`B`) has
  no physical register: it exists only in pushed copies of `P`, where
  it is 1 when pushed by `PHP` or `BRK` and 0 when pushed by a
  hardware interrupt (nmi/irq/reset sequence). internally the core
  stores `P` normalized with bit 5 = 1 and bit 4 = 0; `PLP` and `RTI`
  ignore bits 4 and 5 of the pulled value. snapshot state carries the
  normalized byte.
- flag meanings: `N` = bit 7 of the last flag-setting result; `V` =
  signed overflow (set by `ADC`/`SBC`, loaded from operand bit 6 by
  `BIT`, cleared by `CLV`); `D` = decimal flag (stored, no arithmetic
  effect); `I` = interrupt disable (masks irq, not nmi); `Z` = last
  flag-setting result was zero; `C` = carry out / no borrow / shifted
  out bit, per instruction.
- unless an instruction below says otherwise, loads, transfers
  (except `TXS`), increments/decrements of registers, logic ops, and
  shifts set `N` and `Z` from the result and leave other flags alone.
  stores, jumps, branches, `TXS`, and flag set/clear instructions set
  no flags beyond their named flag.

### addressing modes

mode abbreviations used in the opcode table:

- `imp` implied: no operand. 1 byte.
- `acc` accumulator: operand is `A`. 1 byte.
- `imm` immediate: operand byte follows the opcode. 2 bytes.
- `zp` zero page: operand byte is an address in `$0000`-`$00FF`.
  2 bytes.
- `zpx` / `zpy` zero page indexed: `(operand + X) mod 256` (or `Y`),
  wrapping inside page zero. 2 bytes.
- `abs` absolute: 16-bit address, low byte first. 3 bytes.
- `abx` / `aby` absolute indexed: 16-bit base + `X` (or `Y`), full
  16-bit wrap. a page cross occurs when base and effective address
  differ in the high byte. 3 bytes.
- `izx` indexed indirect: pointer address `(operand + X) mod 256` in
  page zero; effective address is the 16-bit value read from that
  zero-page location and the next, wrapping inside page zero
  (pointer at `$FF` reads its high byte from `$0000`). 2 bytes.
- `izy` indirect indexed: pointer at zero-page operand (high byte
  from operand+1, wrapping inside page zero), effective address is
  pointer + `Y` with full 16-bit wrap; page cross as for `aby`.
  2 bytes.
- `rel` relative: signed 8-bit offset from the address of the next
  instruction. 2 bytes.
- `ind` indirect, `JMP` only: effective address is the 16-bit value
  at the operand address, with the hardware page bug: if the operand
  address ends in `$FF`, the high byte is read from the start of the
  same page (`$xx00`), not the next page. this bug is required
  behavior, not a simplification candidate. 3 bytes.

### instruction semantics

- loads/stores: `LDA`/`LDX`/`LDY` load and set `N`,`Z`. `STA`/`STX`/
  `STY` store, no flags. `TAX`/`TAY`/`TXA`/`TYA`/`TSX` transfer and
  set `N`,`Z`; `TXS` transfers without flags.
- arithmetic: `ADC`: `A + M + C` -> `A`; `C` = carry out of bit 7;
  `V` = signed overflow (signs of `A` and `M` equal, sign of result
  differs); `N`,`Z` from result. binary only, always. `SBC`:
  `A - M - (1 - C)` -> `A`; `C` = no borrow (result did not underflow
  unsigned); `V` = signed overflow (signs of `A` and `M` differ, sign
  of result differs from `A`); `N`,`Z` from result. `CMP`/`CPX`/`CPY`:
  compute register - `M`; `C` = register >= `M` unsigned; `Z` =
  register == `M`; `N` = bit 7 of the difference; the register is
  unchanged. `BIT`: `Z` = (`A` AND `M`) == 0; `N` = bit 7 of `M`;
  `V` = bit 6 of `M`; `A` unchanged.
- logic: `AND`/`ORA`/`EOR` operate on `A` with `M`, set `N`,`Z`.
- shifts/rotates (accumulator or memory): `ASL`: `C` = old bit 7,
  value <<= 1, `N`,`Z` from result. `LSR`: `C` = old bit 0, value
  >>= 1 (zero into bit 7), `N` = 0, `Z` from result. `ROL`: rotate
  left through `C` (old `C` into bit 0, old bit 7 into `C`), `N`,`Z`.
  `ROR`: rotate right through `C` (old `C` into bit 7, old bit 0 into
  `C`), `N`,`Z`. memory forms read, modify, and write back the same
  address; the write is a normal bus write (a shift on a mapper
  register address or a ppu register therefore has its bus effect
  exactly once in this model; hardware performs a dummy write of the
  original value first — declared simplification, see below).
- increment/decrement: `INC`/`DEC` memory, `INX`/`INY`/`DEX`/`DEY`
  registers; `N`,`Z` from result; no carry effect.
- stack: `PHA` push `A`; `PHP` push `P` with bits 5 and 4 set;
  `PLA` pull into `A`, set `N`,`Z`; `PLP` pull into `P` (bits 4/5
  ignored, normalized as above).
- control: `JMP` sets `PC`. `JSR` pushes (address of the `JSR`'s last
  operand byte) high byte first, then jumps. `RTS` pulls `PC` and adds
  1. `RTI` pulls `P`, then `PC` (no +1). `BRK`: `PC` advances past a
  padding byte (pushed `PC` = opcode address + 2), pushes `PC` high,
  `PC` low, then `P` with bits 5 and 4 set, sets `I`, and loads `PC`
  from the irq vector `$FFFE`. `NOP` does nothing.
- branches: `BPL` (`N`=0), `BMI` (`N`=1), `BVC` (`V`=0), `BVS` (`V`=1),
  `BCC` (`C`=0), `BCS` (`C`=1), `BNE` (`Z`=0), `BEQ` (`Z`=1). if the
  condition holds, `PC` += signed offset.
- flag ops: `CLC`/`SEC`, `CLI`/`SEI`, `CLD`/`SED`, `CLV` clear/set
  their one flag.

### opcode table

all 151 official opcodes. cell format: mnemonic, mode, base cycles.
`+` after the cycle count means: add 1 cycle if the effective address
crosses a page (for loads and read-type ops in `abx`/`aby`/`izy`
modes). stores and read-modify-write ops in indexed modes have the
page-cross cost already included in their fixed count and never add.
branches (`rel`, base 2): add 1 cycle if taken, add 1 more if the
taken target is on a different page than the instruction following
the branch. a dash is an unofficial opcode: deterministic fault (see
faults). rows are the high nibble, columns the low nibble.

| | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | a | b | c | d | e | f |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | BRK imp 7 | ORA izx 6 | — | — | — | ORA zp 3 | ASL zp 5 | — | PHP imp 3 | ORA imm 2 | ASL acc 2 | — | — | ORA abs 4 | ASL abs 6 | — |
| 1 | BPL rel 2+ | ORA izy 5+ | — | — | — | ORA zpx 4 | ASL zpx 6 | — | CLC imp 2 | ORA aby 4+ | — | — | — | ORA abx 4+ | ASL abx 7 | — |
| 2 | JSR abs 6 | AND izx 6 | — | — | BIT zp 3 | AND zp 3 | ROL zp 5 | — | PLP imp 4 | AND imm 2 | ROL acc 2 | — | BIT abs 4 | AND abs 4 | ROL abs 6 | — |
| 3 | BMI rel 2+ | AND izy 5+ | — | — | — | AND zpx 4 | ROL zpx 6 | — | SEC imp 2 | AND aby 4+ | — | — | — | AND abx 4+ | ROL abx 7 | — |
| 4 | RTI imp 6 | EOR izx 6 | — | — | — | EOR zp 3 | LSR zp 5 | — | PHA imp 3 | EOR imm 2 | LSR acc 2 | — | JMP abs 3 | EOR abs 4 | LSR abs 6 | — |
| 5 | BVC rel 2+ | EOR izy 5+ | — | — | — | EOR zpx 4 | LSR zpx 6 | — | CLI imp 2 | EOR aby 4+ | — | — | — | EOR abx 4+ | LSR abx 7 | — |
| 6 | RTS imp 6 | ADC izx 6 | — | — | — | ADC zp 3 | ROR zp 5 | — | PLA imp 4 | ADC imm 2 | ROR acc 2 | — | JMP ind 5 | ADC abs 4 | ROR abs 6 | — |
| 7 | BVS rel 2+ | ADC izy 5+ | — | — | — | ADC zpx 4 | ROR zpx 6 | — | SEI imp 2 | ADC aby 4+ | — | — | — | ADC abx 4+ | ROR abx 7 | — |
| 8 | — | STA izx 6 | — | — | STY zp 3 | STA zp 3 | STX zp 3 | — | DEY imp 2 | — | TXA imp 2 | — | STY abs 4 | STA abs 4 | STX abs 4 | — |
| 9 | BCC rel 2+ | STA izy 6 | — | — | STY zpx 4 | STA zpx 4 | STX zpy 4 | — | TYA imp 2 | STA aby 5 | TXS imp 2 | — | — | STA abx 5 | — | — |
| a | LDY imm 2 | LDA izx 6 | LDX imm 2 | — | LDY zp 3 | LDA zp 3 | LDX zp 3 | — | TAY imp 2 | LDA imm 2 | TAX imp 2 | — | LDY abs 4 | LDA abs 4 | LDX abs 4 | — |
| b | BCS rel 2+ | LDA izy 5+ | — | — | LDY zpx 4 | LDA zpx 4 | LDX zpy 4 | — | CLV imp 2 | LDA aby 4+ | TSX imp 2 | — | LDY abx 4+ | LDA abx 4+ | LDX aby 4+ | — |
| c | CPY imm 2 | CMP izx 6 | — | — | CPY zp 3 | CMP zp 3 | DEC zp 5 | — | INY imp 2 | CMP imm 2 | DEX imp 2 | — | CPY abs 4 | CMP abs 4 | DEC abs 6 | — |
| d | BNE rel 2+ | CMP izy 5+ | — | — | — | CMP zpx 4 | DEC zpx 6 | — | CLD imp 2 | CMP aby 4+ | — | — | — | CMP abx 4+ | DEC abx 7 | — |
| e | CPX imm 2 | SBC izx 6 | — | — | CPX zp 3 | SBC zp 3 | INC zp 5 | — | INX imp 2 | SBC imm 2 | NOP imp 2 | — | CPX abs 4 | SBC abs 4 | INC abs 6 | — |
| f | BEQ rel 2+ | SBC izy 5+ | — | — | — | SBC zpx 4 | INC zpx 6 | — | SED imp 2 | SBC aby 4+ | — | — | — | SBC abx 4+ | INC abx 7 | — |

### interrupts

- vectors: nmi `$FFFA`-`$FFFB`, reset `$FFFC`-`$FFFD`, irq/brk
  `$FFFE`-`$FFFF`, each low byte first, read through the normal bus
  (so mapper banking applies).
- nmi is edge-triggered from the ppu: the ppu asserts its nmi output
  when the vblank flag is set while nmi enable (`$2000` bit 7) is on,
  and also at the moment nmi enable transitions 0 -> 1 while the
  vblank flag is already set. each assertion latches one pending nmi
  in the cpu. clearing the vblank flag (reading `$2002`) or clearing
  nmi enable does not cancel an already-latched pending nmi in this
  model; hardware races around the exact dot of the vblank set versus
  a `$2002` read or a `$2000` write are a declared simplification
  (see below). nmi ignores the `I` flag.
- irq is level-triggered from three sources, or'd together: apu frame
  counter irq, apu dmc irq, and mapper irq (mmc3 in the named set).
  the line is asserted while any source flag is set. irq is taken
  only when `I` = 0.
- polling simplification, declared: interrupts are recognized only at
  instruction boundaries. after each instruction (including `BRK`'s
  own sequence, which is not preemptible), if a pending nmi exists it
  is dispatched; else if the irq line is asserted and `I` = 0, irq is
  dispatched. nmi wins over irq when both are pending at the same
  boundary. hardware polls during the second-to-last cycle of an
  instruction, which makes `CLI`/`SEI`/`PLP`/`RTI` flag changes take
  effect one instruction late for interrupt recognition and lets a
  late nmi hijack a `BRK`/irq dispatch; none of that is modeled. this
  caps the interrupts area (see declared simplifications).
- dispatch sequence (nmi and irq): 7 cpu cycles. push `PC` high, `PC`
  low, `P` with bit 5 set and bit 4 (`B`) clear; set `I`; load `PC`
  from the vector. the pushed `PC` is the address of the next
  instruction that would have executed. ppu/apu time advances by the
  7 cycles like any instruction.
- reset sequence: on a reset event, `SP` = (`SP` - 3) mod 256 (the
  three pushes are suppressed, no stack writes), `I` = 1, `PC` is
  loaded from the reset vector, and the sequence costs 7 cpu cycles
  of ppu/apu time. `A`, `X`, `Y`, and the other flags are unchanged.
  apu `$4015` is written with `$00` (all channels disabled, dmc irq
  cleared) and the apu frame counter irq is inhibited as if `$4017`
  were written with bit 6 set (mode bit unchanged — spec gap, see
  below). ppu registers keep their values except as the ppu section
  states for reset. ram, prg ram, and mapper registers are unchanged
  by reset except where a mapper section says otherwise (mmc1 shift
  register is not cleared by reset in this model).

### cpu memory map

| range | behavior |
|---|---|
| `$0000`-`$1FFF` | 2 kb internal ram, mirrored every `$0800`: address AND `$07FF` |
| `$2000`-`$3FFF` | ppu registers, mirrored every 8 bytes: `$2000` + (address AND 7) |
| `$4000`-`$4013` | apu channel registers (write; reads are open bus, declared 0) |
| `$4014` | oam dma (write); read is open bus, declared 0 |
| `$4015` | apu status (read) / channel enable (write) |
| `$4016` | controller 1 (read) / controller strobe (write) |
| `$4017` | controller 2 (read) / apu frame counter (write) |
| `$4018`-`$401F` | apu/io test registers, disabled on retail hardware: reads declared 0, writes ignored |
| `$4020`-`$5FFF` | cartridge expansion space: mapper-defined; in the named set, unmapped (reads declared 0, writes ignored) unless a mapper section says otherwise |
| `$6000`-`$7FFF` | cartridge prg ram window, when the cartridge/mapper provides it; otherwise unmapped |
| `$8000`-`$FFFF` | cartridge prg rom banking window; writes go to mapper registers |

- open bus: hardware returns the last value driven on the bus for
  unmapped reads, with per-bit decay. this model declares unmapped
  reads return 0 everywhere (including the unreadable apu registers
  and the low bits of `$2002` and controller reads). declared
  simplification; caps cpu-semantics only where a program reads open
  bus deliberately (see declared simplifications).
- writes to prg rom space are mapper register writes; they never
  modify rom. writes to unmapped space are ignored. reads and writes
  to `$2000`-`$3FFF` hit the ppu register file through the mirror.
- the cpu bus is also the dma bus: oam dma reads and dmc sample
  fetches go through this same map (including mapper banking and ppu
  register read side effects if a dma source page points at them —
  a program that dma's from `$2000` gets whatever `$2002`-class reads
  produce; the model applies read side effects normally).

### oam dma (`$4014`)

- writing a value `n` to `$4014` copies 256 bytes from cpu addresses
  `$n00`-`$nFF` into ppu oam, starting at the current oam address
  (`$2003`) and wrapping the oam address modulo 256 as it goes; the
  oam address register ends where the copy ended (start + 256 mod
  256 = start, so observably unchanged after a full copy, but the
  intermediate wrapping is part of the model if a snapshot could ever
  observe it — it cannot, dma is atomic within the quantum step).
- the cpu is halted for 513 cpu cycles, or 514 if the dma begins on
  an odd cpu cycle. cycle parity is the parity of the total cpu cycle
  counter at the moment the `$4014` write instruction completes;
  even = 513, odd = 514. ppu/apu time advances by the halt cycles.
  the writing instruction's own cycles are in addition.
- dma reads happen through the cpu bus with normal read side effects,
  in address order, as part of the write's effect, before the halt
  cycles' ppu/apu events are applied. hardware interleaves the reads
  with the halt; the difference is observable only through
  side-effecting source pages racing ppu events, and is a declared
  simplification.
- if a dmc sample fetch comes due during the dma halt, its stall is
  absorbed into the halt (no extra cycles) in this model; hardware
  contention between the two dmas is a declared simplification.

### controllers (`$4016` / `$4017`)

- two standard controllers, port 1 read at `$4016`, port 2 at `$4017`.
- writing `$4016` bit 0 = strobe. while strobe is 1, both controllers'
  shift registers are continuously loaded from the current input
  frame, and reads return the current state of button A (bit 0). when
  strobe transitions 1 -> 0, the loaded state is latched and shifting
  begins.
- each read returns the next button in bit 0, in the order: A, B,
  select, start, up, down, left, right. after 8 reads, further reads
  return 1 in bit 0 (the shift register fills with 1s). reads while
  strobe is 1 do not advance the shift register. upper bits of the
  read value are declared 0 (open bus simplification).
- the two ports shift independently but share the strobe. button
  state comes only from the current quantum's input frame; a strobe
  sequence that straddles a quantum boundary sees the old frame's
  latched bits until the next 1 -> 0 strobe transition after the
  boundary. shift state (latched bits, read position, strobe level)
  is machine state.
- opposite dpad directions (up+down, left+right) are passed through
  as the input frame declares them; the core does not sanitize them.
  translation/sanitizing, if any, happens before the input frame
  exists, per the platform input model.

### faults

- executing an unofficial opcode enters a deterministic faulted state:
  the fault records the opcode byte and the `PC` of the opcode, `PC`
  does not advance, and no further cpu execution occurs in that or
  later quanta; ppu/apu time continues to advance to each quantum
  boundary (the picture free-runs on whatever state it was left in,
  vblank still sets, nmi assertions latch but are never dispatched).
  the shell surfaces the
  fault by name (`unofficial-opcode`, with opcode and pc). only
  power-on construction or a reset event clears the fault; reset
  clears it and runs the reset sequence. the fault state is part of
  snapshot state. this is a declared absence, and it caps
  cpu-semantics (see accuracy areas): a core that faults on
  unofficial opcodes cannot claim more than self-reported for
  cpu-semantics until the absence itself is the tested, declared
  behavior — at which point the area label describes the declared
  behavior and the known-failures list still names the absence,
  keeping the cap per the derivation rule.


## ppu

the ppu renders a 256x240 picture, one pixel per dot during dots
1-256 of visible scanlines 0-239 (dot 0 is idle). it has its own
16-bit address space, separate from the cpu bus, reached through the
registers below and through mapper-controlled chr banking.

### ppu memory map

| range | behavior |
|---|---|
| `$0000`-`$1FFF` | pattern tables: chr rom or chr ram, banked by the mapper. two 4 kb tables at `$0000` and `$1000` as selected by `$2000` bits 4 (background) and 3 (sprites, 8x8 only) |
| `$2000`-`$2FFF` | nametables: four logical 1 kb tables at `$2000`, `$2400`, `$2800`, `$2C00`, mapped onto internal ram by the mirroring mode |
| `$3000`-`$3EFF` | mirror of `$2000`-`$2EFF` |
| `$3F00`-`$3F1F` | palette ram, 32 entries of 6 bits |
| `$3F20`-`$3FFF` | mirrors of palette ram every 32 bytes |

- nametable mirroring modes, selected by the cartridge/mapper:
  - vertical: `$2000`=`$2800` (page A), `$2400`=`$2C00` (page B).
    horizontal scrolling across two distinct tables.
  - horizontal: `$2000`=`$2400` (page A), `$2800`=`$2C00` (page B).
  - single-screen low: all four tables are page A.
  - single-screen high: all four tables are page B.
  - four-screen: the cartridge provides 2 kb extra ram; each table
    is its own page (A, B, C, D). internal state carries 4 kb of
    nametable ram regardless; in two-page modes pages C and D are
    unused and stay zero.
- each nametable is 32x30 tile indices (960 bytes) followed by a
  64-byte attribute table at offset `$3C0`. each attribute byte covers
  a 4x4-tile (32x32 pixel) area and holds four 2-bit palette selects,
  one per 2x2-tile quadrant: bits 1:0 top-left, 3:2 top-right, 5:4
  bottom-left, 7:6 bottom-right. the bottom attribute row covers only
  the top half of its area (the nametable is 30 tiles tall, not 32);
  the unused bits are stored but never rendered.
- a pattern tile is 16 bytes: 8 bytes of low bitplane (one per row,
  bit 7 = leftmost pixel), then 8 bytes of high bitplane. a pixel's
  2-bit pattern value is (high bit << 1) | low bit. value 0 is
  transparent for sprites and selects the backdrop entry for
  background.
- palette layout: `$3F00` universal backdrop; `$3F01`-`$3F03`
  background palette 0; `$3F05`-`$3F07` background palette 1;
  `$3F09`-`$3F0B` palette 2; `$3F0D`-`$3F0F` palette 3;
  `$3F11`-`$3F13` sprite palette 0; `$3F15`-`$3F17`, `$3F19`-`$3F1B`,
  `$3F1D`-`$3F1F` sprite palettes 1-3. the sprite transparent
  entries `$3F10`, `$3F14`, `$3F18`, `$3F1C` mirror `$3F00`, `$3F04`,
  `$3F08`, `$3F0C` respectively for both reads and writes, so palette
  storage has 28 distinct entries. rendering reads only `$3F00` of
  that mirrored set (the backdrop); `$3F04`/`$3F08`/`$3F0C` are
  storage a program can use but the picture never shows. palette
  entries store 6 bits; writes mask to
  `$3F`, reads return the stored 6 bits (upper bits declared 0, not
  open bus). greyscale mode (`$2001` bit 0) masks the emitted color
  index with `$30` at render time; it does not alter stored palette.
- chr ram, when the cartridge has it instead of chr rom, is writable
  through `$2007` and is machine state. chr rom writes through
  `$2007` are ignored. which is present, and its size/banking, is a
  mapper property (see cartridge).

### registers

write-only unless stated. reads of write-only registers return
declared 0 (open-bus simplification). all registers are mirrored
through `$2008`-`$3FFF` on the cpu bus.

- `$2000` ppu control (write): bit 7 nmi enable; bit 6 master/slave
  select (stored, no effect — no external ppu exists); bit 5 sprite
  size (0 = 8x8, 1 = 8x16); bit 4 background pattern table
  (`$0000`/`$1000`); bit 3 sprite pattern table for 8x8 sprites
  (ignored for 8x16, where tile bit 0 selects); bit 2 vram address
  increment per `$2007` access (0 = +1, 1 = +32); bits 1:0 base
  nametable select, written into loopy `t` bits 11:10. a 0 -> 1
  transition of bit 7 while the vblank flag is set asserts nmi (see
  cpu interrupts).
- `$2001` ppu mask (write): bits 7:5 color emphasis (blue, green,
  red on ntsc); bit 4 sprite rendering enable; bit 3 background
  rendering enable; bit 2 show sprites in leftmost 8 pixels; bit 1
  show background in leftmost 8 pixels; bit 0 greyscale. rendering
  is enabled when bit 3 or bit 4 is set; several behaviors below key
  off rendering-enabled versus each layer separately, as stated.
- `$2002` ppu status (read): bit 7 vblank flag; bit 6 sprite 0 hit;
  bit 5 sprite overflow; bits 4:0 declared 0. reading clears the
  vblank flag and resets the write toggle `w` to 0. sprite 0 hit and
  overflow are cleared when the pre-render scanline begins (scanline
  261, dot 1 in hardware; in this model, at the transition into
  scanline 261), not by reading. the vblank flag is set at scanline
  241, dot 1, and cleared at the transition into scanline 261 if not
  already cleared by a read.
- `$2003` oam address (write): sets the oam byte address (0-255).
- `$2004` oam data (read/write): write stores at the oam address and
  increments it modulo 256. read returns the byte at the oam address
  without incrementing. hardware restricts/corrupts oam access during
  rendering; this model applies plain read/write at all times and
  declares the difference (see declared simplifications). the
  attribute byte's bits 4:2 are unimplemented on hardware and read
  back 0; this model stores the full byte but masks bits 4:2 to 0 on
  read and ignores them in rendering — stated so state canonical form
  is defined: stored oam attribute bytes are kept masked with `$E3`
  at write time.
- `$2005` scroll (write, two writes via `w`): first write sets fine
  x = value AND 7 and loopy `t` coarse x = value >> 3; second write
  sets `t` fine y = value AND 7 and `t` coarse y = value >> 3. `w`
  toggles after each write.
- `$2006` ppu address (write, two writes via `w`): first write sets
  `t` = (`t` AND `$00FF`) OR ((value AND `$3F`) << 8); second write
  sets `t` = (`t` AND `$FF00`) OR value, then `v` = `t`. `w` toggles
  after each write. the address is effectively 14 bits for memory
  access (`v` AND `$3FFF`); `v` itself is 15 bits of loopy state.
- `$2007` ppu data (read/write): accesses ppu memory at `v` AND
  `$3FFF`, then increments `v` by 1 or 32 per `$2000` bit 2 (15-bit
  wrap). writes store immediately (palette and chr ram and nametable
  ram as mapped). reads are buffered: a read returns the previous
  contents of an internal read buffer, and the buffer is refilled
  from the addressed location — except palette reads (`$3F00`-
  `$3FFF`), which return the palette value immediately and refill
  the buffer from the nametable address underneath (`v` - `$1000`).
  the read buffer is machine state. accesses during rendering on
  hardware also perturb loopy `v` with the rendering increments; this
  model performs only the declared +1/+32 increment at all times
  (declared simplification).
- `$4014` oam dma: see cpu section.

### loopy registers and scrolling

the ppu's internal address/scroll state is the loopy register set:

- `v`: 15-bit current vram address / scroll position, bit layout
  `yyy NN YYYYY XXXXX`: bits 14:12 fine y, bits 11:10 nametable
  select, bits 9:5 coarse y, bits 4:0 coarse x.
- `t`: 15-bit temporary register, same layout; the scroll/address
  target written through `$2000`/`$2005`/`$2006`.
- `x`: 3-bit fine x scroll.
- `w`: 1-bit first/second write toggle shared by `$2005` and `$2006`.

register writes update `t`/`x`/`w` exactly as stated under registers
above; `$2002` read clears `w`. during rendering (background or
sprite rendering enabled), the model applies these transfers at
scanline granularity:

- at the end of each visible scanline and the pre-render scanline,
  coarse x has conceptually advanced across the line and wrapped into
  the horizontally adjacent nametable; the observable rule the
  implementer must reproduce is: horizontal scroll for the next line
  comes from `t` (see next rule), so intra-line coarse x evolution is
  not separately observable in this model except through a mid-line
  `$2007`/`$2006` interaction, which is declared unmodeled.
- horizontal bits copy: at the start of each visible scanline and the
  pre-render scanline (hardware: dot 257), if rendering is enabled,
  `v` bits for coarse x and horizontal nametable (`v` AND NOT `$041F`)
  OR (`t` AND `$041F`).
- vertical bits copy: during the pre-render scanline (hardware: dots
  280-304), if rendering is enabled, `v` = (`v` AND NOT `$7BE0`) OR
  (`t` AND `$7BE0`) (fine y, vertical nametable, coarse y). in this
  model the copy is applied at the transition into scanline 261,
  after the status flags clear, and only once per frame.
- y increment: at the end of each visible scanline (hardware: dot
  256), if rendering is enabled, `v`'s y increments as: if fine y < 7,
  fine y += 1; else fine y = 0 and coarse y increments: if coarse y
  == 29, coarse y = 0 and the vertical nametable bit (`v` bit 11)
  toggles; else if coarse y == 31, coarse y = 0 without toggling
  (attribute-space scroll); else coarse y += 1.
- if rendering is disabled, none of the transfers or increments
  happen; `v` is whatever `$2006`/`$2007` left in it, and the picture
  is the backdrop color (see rendering).

scrolling as a program sees it: writing `$2005` twice and `$2000`
nametable bits during vblank sets the scroll for the next frame via
`t`, the pre-render vertical copy, and per-line horizontal copies.
mid-frame scroll splits (writing `$2005`/`$2006` during hblank, the
classic sprite-0-hit split) work in this model at scanline
granularity: a `$2006` second write sets `v` directly and takes
effect from the next scanline rendered after the write instruction;
a `$2005` pair updates `t` and takes effect through the next
horizontal copy, with vertical bits only re-copied at pre-render —
so a pure `$2005` mid-frame write changes horizontal scroll only,
matching hardware. within-scanline scroll changes (per-dot effects,
mid-line `$2005` writes racing the beam) are not reproduced; the
scanline's pixels are fixed as a unit (see rendering). declared
simplification; caps ppu-rendering.

### scanline timing and status events

- scanlines 0-239 visible: pixels emitted. scanline 240: idle
  post-render line, no flags change. scanlines 241-260: vblank.
  scanline 261: pre-render.
- at scanline 241, dot 1: vblank flag sets; if nmi enable is on, nmi
  is asserted (latched pending in the cpu). in this model the event
  is applied when ppu time crosses that dot during an instruction's
  cycle span; the cpu sees the pending nmi at the next instruction
  boundary. a program polling `$2002` therefore observes vblank set
  from the first instruction boundary after the crossing.
- at the transition into scanline 261: vblank, sprite 0 hit, and
  overflow flags clear; vertical loopy copy applies (if rendering
  enabled). on odd frames with background rendering enabled the
  pre-render line is 340 dots (one dot skipped at its end); the skip
  depends on background enable at that time, and frame parity toggles
  every frame regardless.
- sprite 0 hit and overflow are evaluated per scanline when that
  scanline is rendered (below) and set then; they are never cleared
  mid-frame except by the pre-render transition. their intra-line
  timing (the dot at which hit sets) is not modeled: a program
  polling `$2002` in a tight loop sees the hit from the first
  instruction boundary after the scanline containing the hit has been
  rendered. declared simplification; caps ppu-timing and sprites.
  this still supports the standard wait-for-sprite-0-then-split
  pattern, with the split landing on a scanline boundary.

### rendering a scanline

when ppu time crosses the end of a visible scanline (dot 341 of that
line, in model terms the transition to the next scanline), that
scanline's 256 pixels are fixed, using register, scroll, oam,
palette, nametable, and chr state as of the instruction boundary at
which the crossing is applied. writes from instructions that complete
after the crossing affect later scanlines only. this is the
scanline-granularity contract; everything below describes how one
line is composed.

background layer (if `$2001` bit 3 set; else every background pixel
is transparent/backdrop):

- the line's vertical position within the nametable space comes from
  `v` at the start of the line (after the horizontal copy): fine y
  selects the tile row within the 8-pixel tile, coarse y the tile
  row, nametable bits the base table.
- for pixel columns 0-255: the effective coarse x starts at `v`
  coarse x and advances every 8 pixels, wrapping 31 -> 0 and toggling
  the horizontal nametable bit; fine x shifts the first tile's pixels
  (the first `8 - x` columns come from the first tile's columns
  `x`-7, and so on — equivalently, pixel column `c` samples tile
  column `coarse x + (c + x) / 8` at in-tile column `(c + x) mod 8`).
- tile index from the nametable at (coarse y, coarse x); pattern row
  from the background pattern table (`$2000` bit 4) at tile index,
  row = fine y; palette select from the attribute byte quadrant
  covering that tile.
- pattern value 0 -> backdrop entry `$3F00`; values 1-3 -> background
  palette entry `palette * 4 + value` (i.e. `$3F01`-`$3F0F` range).
- if `$2001` bit 1 is clear, columns 0-7 are forced to backdrop
  (background hidden in the leftmost 8 pixels).

sprite layer (if `$2001` bit 4 set; else no sprite pixels):

- oam holds 64 sprites, 4 bytes each: byte 0 = y position minus 1
  (the sprite's top row is byte 0 + 1; a sprite with byte 0 in
  `$F0`-`$FF` is offscreen for all visible lines in practice because
  its rows fall below 239 or wrap — the model computes rows
  arithmetically: sprite covers scanline `s` if
  `0 <= s - (byte0 + 1) < height`, height 8 or 16; no wraparound),
  byte 1 = tile index, byte 2 = attributes (bits 1:0 palette, bit 5
  priority: 0 = in front of background, 1 = behind opaque background;
  bit 6 flip horizontally, bit 7 flip vertically; bits 4:2 ignored),
  byte 3 = x position of the left edge.
- evaluation: sprites are considered in oam order 0-63; the first 8
  sprites covering the scanline are drawn; if a 9th sprite also
  covers the scanline, the overflow flag (`$2002` bit 5) sets. the
  hardware overflow evaluation has a diagonal-fetch bug that both
  misses real overflows and reports false ones; this model implements
  the correct count and declares the bug unmodeled. sprites beyond
  the first 8 on the line are not drawn, even where earlier sprites
  are transparent.
- 8x8 sprites: pattern table from `$2000` bit 3, tile = byte 1, row
  = scanline - top, flipped vertically if attribute bit 7.
- 8x16 sprites (`$2000` bit 5): pattern table = byte 1 bit 0
  (`$0000` if 0, `$1000` if 1); top half tile = byte 1 AND `$FE`,
  bottom half tile = top + 1; vertical flip swaps the halves and
  flips each row. `$2000` bit 3 is ignored.
- sprite pixel: pattern value 0 is transparent; values 1-3 select
  sprite palette entry `16 + palette * 4 + value` (`$3F11`-`$3F1F`
  range). horizontal flip mirrors in-tile columns. a sprite pixel at
  column 255 is drawn (sprites are clipped at the right edge, not
  wrapped). if `$2001` bit 2 is clear, sprite pixels in columns 0-7
  are hidden.
- priority among sprites: lower oam index wins where opaque sprite
  pixels overlap. sprite versus background: if the background pixel
  is transparent (pattern 0 or background disabled or left-clipped),
  the sprite pixel shows; if both are opaque, the sprite shows only
  if its priority bit is 0; if the sprite pixel is transparent, the
  background shows. final fallback is the backdrop entry.

sprite 0 hit: sets when an opaque pixel of sprite 0 and an opaque
background pixel overlap at the same column, provided background and
sprite rendering are both enabled, the column is not 255, and the
overlap is not in the leftmost 8 columns while either left-clipping
bit (`$2001` bits 1 and 2) hides that layer there (precisely: if
either layer is left-clipped, hits in columns 0-7 do not count).
priority bit does not affect the hit. the hit is recorded when the
scanline is rendered, per the timing simplification above.

rendering disabled (both `$2001` bits 3 and 4 clear): every pixel is
the backdrop color. hardware instead shows the palette entry at the
current vram address when `v` points into palette space; this model
always shows `$3F00` and declares the difference. with only one layer
enabled, the other layer is transparent everywhere and the backdrop
shows through; sprite 0 hit and overflow do not set unless the
relevant conditions above are met (overflow evaluation still runs
when sprite rendering is enabled even if background is disabled;
sprite 0 hit requires both).

output contract: the emitted frame is 256x240 pixels, row-major from
scanline 0, each pixel a 6-bit nes master-palette color index (the
palette entry value after greyscale masking). mapping indices to rgb
is a shell concern; the core does not emit rgb and does not claim any
particular master palette. color emphasis (`$2001` bits 7:5) is
stored and is machine state, but does not alter emitted indices in
this model; declared simplification capping ppu-rendering. a shell
that wants emphasis must read it as declared core metadata, not from
pixels.

### ppu reset behavior

reset does not clear oam, palette, nametable ram, or chr ram. `$2000`
and `$2001` are cleared to 0 (nmi disabled, rendering disabled),
`w` = 0; `v`, `t`, `x`, oam address, and the read buffer keep their
values in this model. hardware also suppresses `$2000`/`$2001`/
`$2005`/`$2006` writes for roughly the first frame after power-on and
reset; that suppression is not modeled (declared simplification,
caps boot-state). vblank flag state across reset: unchanged in this
model; spec gap noted below.

## apu

the apu has five channels: pulse 1, pulse 2, triangle, noise, and
dmc (delta modulation). registers are write-only except `$4015`;
reads of `$4000`-`$4013` return declared 0. channel timers for pulse
and noise clock once per two cpu cycles (the apu cycle); the triangle
timer clocks every cpu cycle; the dmc rate is in cpu cycles. in this
model timers advance as a deterministic function of elapsed cpu
cycles, evaluated at instruction boundaries like everything else; the
phase of the two-cycle apu clock relative to cpu cycles is machine
state (it is the parity of the total cpu cycle counter, and needs no
separate field if that counter is carried).

### shared units: length counter and envelope

- length counter: loaded from a 5-bit index into this table when the
  channel's length-load register is written and the channel is enabled
  in `$4015` (writing the load register while disabled leaves the
  counter at 0 but still performs the register's other effects, e.g.
  envelope restart and phase reset):
  index: 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23
  24 25 26 27 28 29 30 31
  value: 10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26,
  14, 12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32,
  30.
  on each half-frame clock, if the counter is nonzero and the halt
  flag is clear, it decrements. a channel whose length counter is 0
  is silent (triangle additionally requires its linear counter
  nonzero; dmc has no length counter in this sense). clearing a
  channel's `$4015` enable bit forces its length counter to 0
  immediately.
- envelope (pulse and noise): registers give a loop/halt flag, a
  constant-volume flag, and a 4-bit volume/divider period `V`. state:
  start flag, divider counter, decay level (0-15). writing the
  channel's length-load register sets the start flag. on each
  quarter-frame clock: if start flag set, clear it, decay = 15,
  divider = `V`; else clock the divider: when the divider reaches 0
  it reloads to `V` and decay decrements if nonzero, or reloads to 15
  if decay is 0 and the loop flag is set. output volume is `V` if
  constant-volume is set, else the decay level.
- the halt flag for the length counter and the envelope loop flag are
  the same register bit on pulse/noise (bit 5 of `$4000`/`$4004`/
  `$400C`); on triangle, bit 7 of `$4008` is both length halt and
  linear-counter control.

### pulse channels (`$4000`-`$4003`, `$4004`-`$4007`)

- `$4000`/`$4004`: bits 7:6 duty cycle select; bit 5 length halt /
  envelope loop; bit 4 constant volume; bits 3:0 volume / envelope
  period.
- `$4001`/`$4005` sweep: bit 7 enable; bits 6:4 divider period `P`;
  bit 3 negate; bits 2:0 shift count.
- `$4002`/`$4006`: timer period low 8 bits.
- `$4003`/`$4007`: bits 7:3 length index; bits 2:0 timer period high
  3 bits. writing loads the length counter (if enabled), restarts
  the envelope, and resets the duty phase to the start of the
  sequence.
- duty sequences (8 steps, output 1 = high): duty 0: `01000000`
  (12.5%); duty 1: `01100000` (25%); duty 2: `01111000` (50%);
  duty 3: `10011111` (75%, the inverse of 25%). the timer counts down
  from the 11-bit period `T` at the apu-cycle rate; each timer expiry
  advances the duty step and reloads. output frequency is
  cpu_clock / (16 x (`T` + 1)).
- channel output is the envelope volume when the duty step is high,
  the length counter is nonzero, and the sweep unit is not muting;
  else 0.
- sweep unit: state is a divider counter and a reload flag (set by
  writing the sweep register). on each half-frame clock: compute the
  target period: change = `T` >> shift; if negate, target =
  `T` - change - 1 for pulse 1 (ones' complement) and `T` - change
  for pulse 2 (twos' complement); else target = `T` + change. if the
  divider is 0, sweep is enabled, shift is nonzero, and the target is
  in range (see muting), `T` becomes the target. then if the divider
  is 0 or the reload flag is set, divider = `P` and reload clears;
  else divider decrements. muting: the channel is silent while
  `T` < 8 or the target period exceeds `$7FF`, regardless of sweep
  enable.
- writing the timer-low or sweep registers does not reset duty phase;
  only the length-load write does.

### triangle (`$4008`, `$400A`, `$400B`)

- `$4008`: bit 7 length halt / linear control; bits 6:0 linear
  counter reload value.
- `$400A`: timer period low. `$400B`: bits 7:3 length index, bits
  2:0 timer high; writing loads length (if enabled), sets the linear
  counter reload flag, and does not reset the waveform step.
- waveform: 32 steps: 15, 14, 13, ..., 1, 0, 0, 1, 2, ..., 14, 15
  (down then up). the timer counts down from the 11-bit period at the
  cpu-cycle rate; each expiry advances the step if both length and
  linear counters are nonzero. output frequency is
  cpu_clock / (32 x (`T` + 1)). output value is the current step
  (0-15) at all times — when the counters stop the timer, the output
  holds its last step value rather than dropping to 0, which matters
  for the mixer's dc level.
- linear counter: state is the counter and a reload flag. on each
  quarter-frame clock: if reload flag set, counter = reload value;
  else if counter nonzero, counter decrements. if the control flag
  (`$4008` bit 7) is clear, the reload flag is cleared after the
  clock.
- ultrasonic periods (`T` < 2) produce output above audibility on
  hardware and are effectively averaged by the analog path; this
  model point-samples them like any other period, which can alias.
  declared simplification, caps apu-output. (a period of 0 or 1 with
  the counters running is the classic way programs silence the
  triangle at a chosen dc level; point sampling preserves the level
  only approximately — the fixture must not assert sample-exactness
  here.)

### noise (`$400C`, `$400E`, `$400F`)

- `$400C`: bit 5 length halt / envelope loop; bit 4 constant volume;
  bits 3:0 volume / envelope period (bits 7:6 unused).
- `$400E`: bit 7 mode (short/looped sequence); bits 3:0 period index
  into the ntsc noise period table, in cpu cycles: 4, 8, 16, 32, 64,
  96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068.
- `$400F`: bits 7:3 length index; writing loads length (if enabled)
  and restarts the envelope.
- the noise source is a 15-bit linear feedback shift register, seeded
  to 1 at power-on. at each timer expiry (timer counts down the
  table period in cpu cycles; equivalently period/2 apu cycles): the
  feedback bit is bit 0 XOR bit 1 (mode 0) or bit 0 XOR bit 6
  (mode 1); the register shifts right by 1 and the feedback enters at
  bit 14. output is the envelope volume when bit 0 of the register is
  0 and the length counter is nonzero; else 0.

### dmc (`$4010`-`$4013`)

- `$4010`: bit 7 irq enable; bit 6 loop; bits 3:0 rate index into
  the ntsc dmc rate table, in cpu cycles per output bit: 428, 380,
  340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54.
- `$4011`: bits 6:0 direct load: sets the output level (0-127)
  immediately.
- `$4012`: sample address: start address = `$C000` + 64 x value.
- `$4013`: sample length: length in bytes = 16 x value + 1.
- playback: a sample buffer holds one fetched byte; an output unit
  shifts bits out LSB-first, one bit per rate period. when the
  output unit empties and the buffer is full, the buffer moves to the
  output unit (8 bits remaining) and a new byte fetch is scheduled if
  bytes remain. each output bit: if the bit is 1 and level <= 125,
  level += 2; if the bit is 0 and level >= 2, level -= 2. when the
  output unit is empty and no buffer byte is available, the level
  holds (silence is a held level, not 0).
- fetching: bytes are read through the cpu bus from the current
  address, which increments and wraps `$FFFF` -> `$8000`; a remaining-
  bytes counter decrements per fetch. when it reaches 0: if loop is
  set, address and counter reload from `$4012`/`$4013` values and
  playback continues; else playback stops after the buffer drains,
  and if irq enable is set, the dmc irq flag sets. clearing irq
  enable in `$4010` clears the dmc irq flag.
- cpu stall: each fetch stalls the cpu for 4 cycles in this model,
  applied at the next instruction boundary after the fetch comes due
  (the fetch itself reads the bus at that boundary, before the next
  instruction executes). hardware steals 1-4 cycles depending on what
  the cpu is doing; the fixed-4-at-boundary rule is a declared
  simplification capping apu-timing and cpu-timing. a fetch due
  during an oam dma halt is absorbed by the halt (see oam dma).
- `$4015` interaction: writing bit 4 = 1 starts playback if the
  remaining-bytes counter is 0 (reload address/counter, schedule a
  fetch); if bytes remain, playback continues undisturbed. writing
  bit 4 = 0 sets the remaining-bytes counter to 0 (playback stops
  after the buffer/output drain; the level holds). any `$4015` write
  clears the dmc irq flag.

### status/control (`$4015`) and frame counter (`$4017`)

- `$4015` write: bits 4:0 enable dmc, noise, triangle, pulse 2,
  pulse 1 (bit 4 = dmc ... bit 0 = pulse 1). disabling a
  length-counter channel zeroes its length counter. dmc bit as above.
  clears dmc irq flag.
- `$4015` read: bit 7 dmc irq flag; bit 6 frame counter irq flag;
  bit 4 dmc bytes remaining > 0; bits 3:0 length counter nonzero for
  noise, triangle, pulse 2, pulse 1. reading clears the frame
  counter irq flag (not the dmc flag). bit 5 is declared 0.
- `$4017` write (frame counter control): bit 7 mode (0 = 4-step,
  1 = 5-step); bit 6 irq inhibit: when set, the frame irq flag is
  cleared and no further frame irqs are generated; when clear, the
  flag sets at the sequence point below. writing resets the sequence
  to its start; if mode is 5-step, a quarter-frame and half-frame
  clock are generated immediately as part of the write. hardware
  delays the reset by 3-4 cpu cycles depending on cycle parity; this
  model applies it at the write instruction boundary (declared
  simplification).
- sequence timing, in cpu cycles from sequence start (declared model
  values; exact hardware offsets within a few cycles are a spec gap,
  see below): 4-step mode, period 29,830 cycles: quarter-frame clock
  at 7,457; quarter+half at 14,913; quarter at 22,371; quarter+half
  and frame irq flag set (if not inhibited) at 29,829; sequence
  restarts at 29,830. 5-step mode, period 37,282 cycles: quarter at
  7,457; quarter+half at 14,913; quarter at 22,371; no clock at
  29,829; quarter+half at 37,281; restart at 37,282; no frame irq is
  ever generated in 5-step mode. quarter-frame clocks drive envelopes
  and the triangle linear counter; half-frame clocks drive length
  counters and sweep units. the frame counter's position within the
  sequence is machine state.
- the frame irq flag, while set and not inhibited, asserts the cpu
  irq line. it is cleared by reading `$4015` or by writing `$4017`
  with bit 6 set.

### mixing and sample output

- channel outputs at any instant: pulse1, pulse2, noise each 0-15;
  triangle 0-15 (held step value); dmc 0-127 (held level).
- declared mixing approximation (the standard nonlinear dac
  approximation from hardware documentation): pulse output =
  95.88 / (8128 / (pulse1 + pulse2) + 100), defined as 0 when both
  pulses are 0. tnd output = 159.79 / (1 / (triangle/8227 +
  noise/12241 + dmc/22638) + 100), defined as 0 when the inner sum
  is 0. sample value = pulse output + tnd output, a nominal 0.0-1.0
  range. no high-pass or low-pass filtering is applied; dc offsets
  from held triangle/dmc levels pass through. declared
  simplification; caps apu-output.
- sample rate: 48,000 hz, mono. samples are point samples of the
  mixed value at sample instants spaced cpu_clock/48000 cpu cycles
  apart, driven by a phase accumulator carried in machine state so
  the sample count per quantum is deterministic (about 800-801
  samples per frame; the exact count sequence follows from the
  accumulator, never from a wall clock). emitted samples are
  quantized to signed 16-bit integers as int16 =
  round(clamp(value, 0, 1) x 32767): a unipolar signal in
  [0, 32767], because the mix itself is unipolar. a shell may
  dc-block for playback; the core's emitted
  block is as declared. floating-point use is confined to this
  quantization; identical channel states must yield identical int16
  values on any host, so the implementer must use arithmetic whose
  rounding is host-independent at this precision (ieee double
  division and round-half-away-from-zero, or fixed-point equivalent).
- channel state evolution (timers, envelopes, counters, lfsr, dmc
  level) is exact integer behavior per the rules above; only the
  final mix is approximate. sample instants falling inside an
  instruction's cycle span use channel state as of the last
  instruction boundary plus timer advancement across the span —
  equivalently, the implementer may advance channel timers cycle by
  cycle within the span for sampling purposes, provided the state at
  instruction boundaries matches the integer rules. aliasing from
  point sampling is accepted and declared.

## cartridge format (iNES) and mappers

### header parsing and validation

the cartridge image is a 16-byte header, an optional 512-byte
trainer, prg rom, then chr rom. header layout:

- bytes 0-3: magic `4E 45 53 1A` ("NES" + `$1A`). anything else is
  refused as not-an-ines-image.
- byte 4: prg rom size in 16 kb units. must be nonzero.
- byte 5: chr rom size in 8 kb units. zero means the board has 8 kb
  chr ram instead.
- byte 6: bits 7:4 mapper number low nibble; bit 3 four-screen
  mirroring; bit 2 trainer present; bit 1 battery-backed prg ram;
  bit 0 mirroring (0 = horizontal, 1 = vertical) when four-screen is
  clear.
- byte 7: bits 7:4 mapper number high nibble; bits 3:2 format
  indicator; bit 1 playchoice-10; bit 0 vs. system.
- byte 8: prg ram size in 8 kb units (archaic field; 0 means 8 kb
  when prg ram is present).
- byte 9: bit 0 tv system (0 = ntsc, 1 = pal).
- bytes 10-15: archaic/unused.

validation and refusal rules, each refusal named with the offending
value, never a silent fallback:

- bad magic, zero prg size, or a file shorter than header + trainer +
  declared prg + declared chr: refused as malformed. trailing bytes
  beyond the declared layout: refused as malformed (a core that
  guesses at layout guesses wrong silently).
- nes 2.0 headers: if byte 7 bits 3:2 == `10` binary, the image is
  refused by name (`nes-2.0-header`) in slice 6. this is the declared
  accept-or-refuse rule: refuse. nes 2.0 submapper, extended sizes,
  and ram-size fields are a later capability; refusing honestly caps
  the cartridge area and is preferable to misreading sizes. (many
  nes 2.0 images would run if read as ines; the refusal is still the
  rule, because the header is claiming semantics this core does not
  implement.)
- vs. system (byte 7 bit 0) or playchoice (bit 1): refused by name.
- pal (byte 9 bit 0 set, in a clean header per the archaic rule
  below): refused by name as pal-only; this is an ntsc core.
- archaic-header cleanup: if any of bytes 12-15 is nonzero, the
  header predates the byte 7/8/9 fields; in that case the mapper
  number's high nibble, byte 8, and byte 9 are ignored (mapper =
  low nibble only, prg ram = 8 kb if present, tv = ntsc assumed).
  this rule is required for real-world old dumps and is part of the
  format behavior, not a heuristic.
- mapper number (after cleanup) not in {0, 1, 2, 3, 4, 7}: refused by
  number (`unsupported-mapper-<n>`). the refusal names the number so
  the shell can say exactly what is missing.
- four-screen bit set: nametable mirroring is four-screen regardless
  of mapper (mmc1/mmc3/aorom mirroring control is then inert), and
  the extra 2 kb nametable ram is cartridge state (in snapshot state
  as pages c/d).

prg ram presence and size: prg ram exists at `$6000`-`$7FFF` when the
battery bit is set, or byte 8 declares a size, or the mapper section
below says the board carries it (mmc1 and mmc3 boards in the named
set are treated as carrying 8 kb prg ram unless the header says
otherwise — declared choice, because ines cannot express "mmc3
without ram" versus "with ram" reliably; the fixture must pin the
choice). size is byte 8 x 8 kb when byte 8 is nonzero, else 8 kb;
sizes above 8 kb are banked only where a mapper defines banking —
none in the named set does, so a declared size above 8 kb is refused
by name rather than truncated. chr ram is 8 kb when byte 5 is zero;
chr rom sizes that are not a power-of-two multiple of the mapper's
chr bank size are handled by modulo bank masking (below), not
refusal, except chr rom present on a mapper whose section declares
chr ram only (uxrom/aorom): there, chr rom is mapped read-only in
place of chr ram — declared choice, stated so behavior is defined
for every loadable image.

bank masking: every bank number a mapper register selects is reduced
modulo the number of banks of that size actually present (for power-
of-two counts this is the usual AND mask; for non-power-of-two it is
a true modulo). no bank selection ever reads outside the image.

### persistent storage handshake (battery prg ram)

- when the battery bit is set, prg ram contents are persistent: the
  platform supplies initial bytes (exactly the prg ram size; a
  missing/short supply is zero-filled by the platform handshake, not
  by the core guessing) at construction, and the core exposes the
  current bytes for the platform to persist. the core marks
  persistent state dirty when a write changes prg ram; when the
  platform chooses to flush is a platform concern, but the bytes the
  core would hand back at any quantum boundary are defined.
- battery bit clear but prg ram present: prg ram is volatile, starts
  zeroed at power-on, and is still snapshot state.
- trainer: when present, the 512 trainer bytes are loaded into prg
  ram at `$7000`-`$71FF` at power-on (after persistent bytes are
  supplied — trainer wins in its range) and prg ram is treated as
  present (8 kb) even if no other field declares it. trainer code is
  never executed by the core itself; it runs only if the program
  jumps there. declared; the fixture covers presence, not trainer
  semantics beyond the load address.

### mapper architecture as declared capabilities

each mapper is a declared capability in the core manifest, named by
number and board name, with its own accuracy area (see accuracy
areas). a mapper capability declares: prg banking geometry, chr
banking geometry, mirroring control (fixed from header, or
register-controlled, and which modes it can select), prg ram
presence/enable/protect behavior, irq source (none, or scanline
counter), and any bus-conflict behavior. the core loads an image only
if the declared capability set covers its mapper number. adding a
mapper later is adding a capability plus its accuracy area; it never
changes the meaning of existing declarations.

bus conflicts: on uxrom, cnrom, and aorom boards, a write to rom
space ANDs the written value with the rom byte at that address. this
model does not implement bus conflicts: the written value is taken
as-is. declared simplification, capping each affected mapper area.
programs that rely on conflicts (writing from a rom location whose
byte differs from the intended value) will bank wrong; programs that
write a value equal to the rom byte there (the common defensive
pattern) work.

### mapper 0: nrom

- prg: 16 kb images are mirrored at `$8000`-`$BFFF` and `$C000`-
  `$FFFF`; 32 kb images map straight through. prg sizes other than
  16/32 kb on mapper 0 are refused by name (nrom boards do not exist
  in other sizes; a larger image claiming mapper 0 is mislabeled).
- chr: 8 kb rom or ram fixed at ppu `$0000`-`$1FFF`. chr sizes other
  than 0 (ram) or 8 kb refused by name, same reasoning.
- mirroring: from header (horizontal/vertical/four-screen), fixed.
- prg ram: only if header declares it (battery/size); the "family
  basic" 2/4 kb variants are not distinguished — declared 8 kb window
  behavior. no registers, no irq.

### mapper 1: mmc1

registers are written serially: each write to `$8000`-`$FFFF` with
bit 7 clear shifts bit 0 into a 5-bit shift register; on the fifth
write, the accumulated value (first write = bit 0 ... fifth = bit 4)
loads into the internal register selected by address bits 14:13 of
the fifth write, and the shift register clears. a write with bit 7
set clears the shift register and sets the control register's prg
mode bits to `11` (control = control OR `$0C`), whatever the address.
hardware ignores the second of two writes on consecutive cpu cycles
(the read-modify-write double-write); this model counts every write
(declared simplification, caps mapper-1; it interacts with the
read-modify-write dummy-write simplification in the cpu section —
together they mean `INC $8000`-class mmc1 programming does not behave
as on hardware, and programs do not do that).

internal registers:

- control (`$8000`-`$9FFF`): bits 1:0 mirroring (0 = single-screen
  low, 1 = single-screen high, 2 = vertical, 3 = horizontal);
  bits 3:2 prg mode; bit 4 chr mode.
- chr bank 0 (`$A000`-`$BFFF`), chr bank 1 (`$C000`-`$DFFF`),
  prg bank (`$E000`-`$FFFF`): 5-bit values.
- prg modes: 0 and 1: 32 kb bank at `$8000` selected by prg bank
  bits 3:1 (bit 0 ignored). 2: first 16 kb bank fixed at `$8000`,
  selected 16 kb bank at `$C000`. 3: selected 16 kb bank at `$8000`,
  last 16 kb bank fixed at `$C000`.
- chr modes: 0: one 8 kb bank selected by chr bank 0 bits 4:1.
  1: two 4 kb banks, chr bank 0 at ppu `$0000`, chr bank 1 at
  `$1000`. with chr ram, the same selection applies over the ram
  (banks beyond the ram size mask modulo, per the general rule).
- prg ram: present (8 kb) per the general rule; prg bank bit 4 = 1
  disables prg ram (reads declared 0, writes ignored); bit 4 = 0
  enables it. (on some boards this bit instead selects a chr/prg
  variant; the disable behavior is the declared model. spec gap:
  large-prg mmc1 variants — surom/sxrom 512 kb prg with the bank bit
  in chr registers — are not modeled; images needing them will bank
  wrong in the high bits, and the mapper-1 known-failures list must
  say so.)
- power-on: control = `$0C` (prg mode 3, horizontal mirroring bits
  `00`... stated precisely: control `$0C` means mirroring bits `00`
  = single-screen low until the program sets control; hardware
  power-on mirroring is likewise not the header value. the header
  mirroring bits are ignored for mmc1), chr banks 0, prg bank 0,
  shift register empty. so at reset-vector fetch, the last 16 kb bank
  is at `$C000`, which is what makes boot work.

### mapper 2: uxrom

- write to `$8000`-`$FFFF`: bits 3:0 select the 16 kb prg bank at
  `$8000`-`$BFFF`; the last 16 kb bank is fixed at `$C000`-`$FFFF`.
  (boards with more banks use more bits; the model takes the full
  written byte modulo the bank count, so larger images work and
  4-bit boards are the common case — declared choice.)
- chr: 8 kb chr ram fixed (or chr rom read-only if the header
  supplies it, per the general rule).
- mirroring from header, fixed. prg ram only if header declares it.
  no irq. bus conflicts not modeled (see above).
- power-on bank at `$8000` is bank 0 in this model; hardware is
  unspecified, and programs must not rely on it because the fixed
  last bank holds the reset code. declared choice.

### mapper 3: cnrom

- prg fixed like nrom (16 kb mirrored or 32 kb; other sizes refused
  by name).
- write to `$8000`-`$FFFF`: bits 1:0 select the 8 kb chr bank at ppu
  `$0000`-`$1FFF` (full byte modulo bank count, same declared choice
  as uxrom).
- mirroring from header, fixed. prg ram only if header declares it.
  no irq. bus conflicts not modeled.
- power-on chr bank 0, declared choice.

### mapper 4: mmc3

register pairs selected by address bit 0 (even/odd) within ranges:

- `$8000` even: bank select. bits 2:0 select which bank register
  (r0-r7) the next `$8001` write loads; bit 6 prg mode; bit 7 chr
  inversion.
- `$8001` odd: bank data: loads the selected bank register.
- `$A000` even: mirroring: bit 0 = 0 vertical, 1 horizontal (inert
  under four-screen).
- `$A001` odd: prg ram control: bit 7 = prg ram enable; bit 6 =
  write protect (1 = writes ignored, reads still work). when bit 7
  is 0, prg ram reads declared 0 and writes are ignored.
- `$C000` even: irq latch value.
- `$C001` odd: irq reload request: sets the reload flag; the counter
  reloads from the latch at the next irq clock.
- `$E000` even: irq disable and acknowledge: clears the irq flag and
  disables further irq assertion.
- `$E001` odd: irq enable.

banking:

- prg: four 8 kb windows. prg mode 0: `$8000` = r6, `$A000` = r7,
  `$C000` = second-to-last bank, `$E000` = last bank. prg mode 1:
  `$8000` = second-to-last, `$A000` = r7, `$C000` = r6, `$E000` =
  last. r6/r7 values are taken modulo the 8 kb bank count.
- chr: r0 and r1 select 2 kb banks (bit 0 ignored), r2-r5 select
  1 kb banks. chr inversion 0: ppu `$0000`-`$07FF` = r0 (2 kb),
  `$0800`-`$0FFF` = r1 (2 kb), `$1000`-`$13FF` = r2, `$1400`-`$17FF`
  = r3, `$1800`-`$1BFF` = r4, `$1C00`-`$1FFF` = r5. inversion 1 swaps
  the halves: r2-r5 (1 kb each) at `$0000`-`$0FFF`, r0 at
  `$1000`-`$17FF`, r1 at `$1800`-`$1FFF`.
- prg ram: present (8 kb) per the general rule, gated by `$A001`.
  power-on `$A001` state in this model: prg ram enabled, write-
  enabled (declared choice; hardware varies and programs set it
  explicitly).
- power-on: bank select 0, r0-r7 = 0, mirroring = vertical
  (declared choice; header mirroring ignored for mmc3), irq latch 0,
  counter 0, reload flag clear, irq disabled, irq flag clear. the
  fixed last bank at `$E000` holds the reset vector regardless.

scanline irq counter behavior (the declared model):

- the counter is clocked by rising edges of ppu address line a12,
  which on hardware occur when the ppu fetches pattern data from the
  `$1000` half after fetching from the `$0000` half — in practice,
  once per scanline when rendering is enabled and background/sprite
  pattern tables straddle the halves in the usual configuration,
  plus during sprite fetches and `$2007` accesses.
- declared model for slice 6: the counter is clocked once per
  scanline, at the transition into each visible scanline (0-239) and
  the pre-render scanline (261), if background or sprite rendering
  is enabled at that moment. `$2007`-driven a12 edges, mid-line
  pattern-table straddle configurations (both layers in the same
  half, 8x16 sprites crossing halves twice per line), and the
  a12 low-time filter are not modeled. declared simplification;
  caps mapper-4 and ppu-timing. the standard configuration (bg in one
  half, sprites in the other, or 8x16 sprites) gets exactly one clock
  per rendered line, which is what games program against.
- counter rule at each clock: if the counter is 0 or the reload flag
  is set, counter = irq latch and the reload flag clears; otherwise
  counter decrements by 1. after this update, if the counter is 0
  and irq is enabled, the irq flag sets (asserting the cpu irq line
  until acknowledged by an `$E000` write). consequences the
  implementer must preserve: a latch of `n` produces an irq every
  `n + 1` clocks; a latch of 0 produces an irq at every clock while
  enabled; writing `$C001` forces a reload at the next clock
  regardless of the count. revision differences (mmc3 vs mmc6 vs
  later mmc3 irq behavior when the latch is 0 or on reload timing)
  are a spec gap; the rule above is the declared model and the
  mapper-4 known-failures list must name the variant risk.

### mapper 7: aorom

- write to `$8000`-`$FFFF`: bits 2:0 select the 32 kb prg bank at
  `$8000`-`$FFFF` (full byte's low bits modulo bank count; larger
  boards use bit 3 — the model takes bits 3:0 modulo, declared
  choice); bit 4 selects single-screen mirroring page (0 = low page
  a, 1 = high page b).
- chr: 8 kb chr ram fixed (or chr rom read-only per the general
  rule). prg ram only if header declares it. no irq. bus conflicts
  not modeled.
- power-on: bank 0, mirroring page a, declared choices.

## power-on and reset state

power-on is construction of a fresh machine. every value below is a
declared deterministic choice; where hardware is unspecified or
varies by unit, the choice is named as a choice and the boot-state
accuracy area carries it.

- cpu: `A` = `X` = `Y` = 0, `SP` = `$FD`, `P` = `$34` (bits 5 and 4
  normalized per the cpu section: stored `$24` with `I` set — stated
  precisely, the normalized stored byte is `$24`; `$34` is the value
  as a pushed copy would show it), `PC` from the reset vector. the
  reset sequence's 7 cycles are not charged at power-on; execution
  begins at the first instruction. total cpu cycle counter = 0
  (even parity).
- ram: internal 2 kb ram all zero. hardware ram powers up with a
  pattern that varies by unit; zero is the declared deterministic
  choice, and it caps boot-state. prg ram: persistent bytes if
  battery-backed, else zero; trainer overlay after that (see
  cartridge). chr ram zero. nametable ram (all 4 kb) zero. palette
  ram zero. oam zero.
- ppu: `$2000` = `$2001` = 0 (nmi off, rendering off), status flags
  clear, oam address 0, loopy `v` = `t` = 0, `x` = 0, `w` = 0, read
  buffer 0. scanline 0, dot 0, frame parity even (the first frame is
  frame 0 and takes no odd-frame skip), quantum index 0.
- apu: all channel registers 0, all length counters 0, envelopes at
  decay 0 with start flags clear, sweep dividers 0, duty phases 0,
  triangle step 0, noise lfsr = 1, dmc level 0, no bytes remaining,
  dmc irq flag clear, frame counter at sequence start in 4-step mode
  with irq inhibit set (declared choice; spec gap below), frame irq
  flag clear, sample phase accumulator 0.
- controllers: strobe 0, shift registers loaded from the first input
  frame when first strobed; before any strobe, latched bits are all
  0 (reads return a=0, b=0, ... then 1s). declared choice.
- mapper: per-mapper power-on values in the mapper sections.
- fault state: none.

reset (event at a quantum boundary, recorded in the log): cpu reset
sequence as specified in the cpu section (`SP` -= 3, `I` = 1, `PC`
from vector, 7 cycles charged into the new quantum's time), apu
`$4015` written 0 and frame irq inhibited, ppu `$2000`/`$2001`
cleared and `w` = 0. everything else — ram, prg ram, chr ram,
nametable, palette, oam, loopy `v`/`t`/`x`, mapper registers,
controller shift state, scanline/dot/frame parity, cycle counters —
is unchanged. a reset does not restart the frame; the picture
continues from the current scanline with rendering now disabled
until the program re-enables it.

## input declaration

- two ports. each port's declared subset of the platform base pad is
  exactly: dpad up, down, left, right; buttons a, b, start, select.
  eight boolean fields per port, sixteen per frame. no analog sticks,
  no other buttons, no light-gun or specialized fields in slice 6.
- an input frame carries only these declared fields; the core must
  reject or ignore-by-construction any frame carrying undeclared
  fields, per the platform input model — translation from richer
  devices happens before the frame exists. the input-manifest hash in
  snapshot/replay headers covers this declaration, so a replay
  recorded against a different subset is refused, not reinterpreted.
- field-to-shift-register order per port is a, b, select, start, up,
  down, left, right (see controllers). both ports are always present;
  an absent second player is a frame of all-false for port 2, not a
  missing port.
- reset is not an input-frame field; it is a recorded event at a
  quantum boundary (see timing model).

## complete machine state (state schema enumeration)

this enumeration is the universal per-system state schema for the
nes: every piece of state a snapshot must carry so that restore +
same inputs = same future, bit-exact. no core-private extension is
permitted unless labeled as one in the schema and excluded from
cross-core state-hash comparison. derived values (bank window
contents, rendered pixels, mixed samples) are not state; the inputs
they derive from are.

### snapshot header and configuration (validated on restore)

- core identity and version, rom hash (of the exact cartridge image
  bytes), state-schema version, input-manifest hash, quantum index,
  completeness marker, per the platform spec. a snapshot whose rom
  hash or schema version does not match is refused, not adapted.
- cartridge configuration derived from the header, carried or
  re-derived identically: mapper number, prg/chr sizes, chr ram vs
  rom, prg ram size, battery flag, four-screen flag, header mirroring
  where the mapper uses it. if re-derived from the rom on restore,
  the rom hash check is what makes that safe; the schema must say
  which.

### mutable machine state (the snapshot body)

- cpu: `A`, `X`, `Y`, `SP`, `PC`, normalized `P`; pending nmi latch;
  fault state (none, or opcode + pc). irq line state is derived from
  its source flags below and is not stored separately.
- cpu bus memory: internal ram 2,048 bytes. prg ram bytes at their
  declared size (also the persistent-storage content; snapshot and
  persistent bytes must agree at any quantum boundary).
- timing counters: total cpu cycles (64-bit; parity and apu phase
  derive from it), scanline (0-261), dot within scanline (0-340),
  frame parity, quantum index (also in header; one canonical copy),
  apu sample phase accumulator.
- ppu registers: `$2000` control byte, `$2001` mask byte, status
  flags (vblank, sprite 0 hit, overflow as three booleans), oam
  address, loopy `v` (15 bits), `t` (15 bits), `x` (3 bits), `w`,
  `$2007` read buffer byte.
- ppu memory: oam 256 bytes (attribute bytes in masked canonical
  form), palette ram 32 bytes in mirrored canonical form (mirror
  entries equal their sources), nametable ram 4,096 bytes (pages c/d
  zero unless four-screen), chr ram bytes when present (8,192).
- apu, per pulse channel (x2): duty select, halt/loop, constant
  volume, volume/period, sweep enable/period/negate/shift, timer
  period (11 bits), timer counter, duty step (0-7), length counter,
  envelope start flag, envelope divider, envelope decay.
- apu triangle: control flag, linear reload value, linear counter,
  linear reload flag, timer period, timer counter, waveform step
  (0-31), length counter.
- apu noise: halt/loop, constant volume, volume/period, mode, period
  index, timer counter, lfsr (15 bits), length counter, envelope
  start/divider/decay.
- apu dmc: irq enable, loop, rate index, output level (0-127),
  sample address register, sample length register, current address,
  bytes remaining, sample buffer byte + buffer-full flag, output
  shift register + bits remaining, rate timer counter, irq flag,
  fetch-due/stall-pending flag if the implementation carries one
  across a boundary (it must, if a fetch can be pending at a quantum
  boundary).
- apu frame counter: mode, irq inhibit, position within sequence
  (cycles since sequence start), frame irq flag. channel enable bits
  are derivable from length counters plus dmc bytes-remaining only
  for `$4015` read purposes; the enable state itself is not separate
  state because disabling acts immediately on the counters — except
  dmc enable, whose effect is fully captured by bytes-remaining.
  the schema must state this derivation rather than storing a
  redundant enable byte that can disagree.
- controllers: strobe level, per-port latched button bits (8) and
  read position (0-8+, saturating), for both ports.
- mapper state, per mapper (the schema carries the union, tagged by
  mapper number; fields for other mappers are absent, not zeroed
  filler):
  - nrom/cnrom: cnrom chr bank; nrom nothing.
  - mmc1: shift register contents + count of bits shifted (0-4),
    control, chr bank 0, chr bank 1, prg bank.
  - uxrom: selected prg bank. aorom: selected prg bank + mirroring
    page.
  - mmc3: bank select byte, r0-r7, mirroring bit, prg ram control
    bits, irq latch, irq counter, reload flag, irq enable, irq flag.

### derived and host state (explicitly not machine state)

- the emitted frame pixels and audio samples (outputs, reproducible
  from state + inputs), bank window mappings (derived from mapper
  registers + rom), irq line level (derived from source flags),
  persistent-storage dirty flag and flush bookkeeping (platform
  state; the bytes themselves are machine state above), shell
  pacing, and any rendering caches.

### canonical form, equality, and hashing

- the schema defines one canonical byte encoding: fixed field order,
  fixed widths, little-endian integers, arrays at declared lengths,
  booleans as 0/1 bytes, masked/mirrored canonical forms as noted
  (palette mirrors, oam attribute masks, normalized `P`). two
  machines are in the same state iff their canonical encodings are
  byte-equal; the state hash is a hash of the canonical encoding.
  restore must reject non-canonical encodings (out-of-range fields,
  unmasked bits) or normalize them by a stated rule — silently
  accepting two encodings of one state breaks hash equality across
  cores, so the schema picks rejection.

## manifest declarations this spec requires

- system: nes-ntsc. media: ines images, mappers {0, 1, 2, 3, 4, 7}
  as named capabilities, nes 2.0 refused. input: two ports, declared
  subset above. quantum: one frame as defined. output: 256x240
  palette-index frame, 48 khz mono int16 audio block. persistent
  storage: battery prg ram handshake. accuracy: per-area declaration
  below. known absences: unofficial opcodes, pal, unsupported
  mappers, expansion audio, specialized peripherals, bus conflicts,
  open-bus reads — each named in the manifest, not buried in prose.

## accuracy areas

derivation follows docs/accuracy.md: per-area label + evidence +
known-failures list; a non-empty known-failures list caps its area at
self-reported; the derived tier is the weakest effective area.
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
- cycle-verified: evidence against hardware cycle behavior (test
  roms with known hardware results, or logic-analyzer-grade timing
  references) showing cycle counts and event timing match hardware,
  not just this spec's declared model. nothing in slice 6 is expected
  to earn this; claiming it requires evidence this spec does not
  provide, because the timing model itself is instruction-granular.

areas (granular; mapper areas are per mapper so one weak mapper
cannot hide inside a strong average — and per derivation, cannot be
averaged away anyway):

| area | covers | cap from declared simplifications |
|---|---|---|
| cpu-semantics | opcode semantics, flags, addressing, stack, decimal absence | self-reported while unofficial opcodes fault (known absence) and open-bus reads return 0 |
| cpu-timing | cycle counts, page-cross/branch penalties, dma halt, dmc stall | self-reported: instruction-boundary ordering, fixed dmc stall |
| interrupts | nmi/irq/reset vectors, priority, dispatch, frame/mapper/dmc sources | self-reported: boundary polling, no hijack/delay quirks |
| ppu-rendering | background, attributes, palette, scrolling, left clipping, greyscale | self-reported: scanline granularity, emphasis unapplied, backdrop-when-disabled |
| ppu-timing | scanline/dot structure, vblank/nmi timing, odd-frame skip, status flag timing | self-reported: events applied at instruction boundaries, sprite flag timing per scanline |
| sprites | evaluation, 8-per-line, priority, flips, 8x16, sprite 0 hit, overflow | self-reported: overflow bug unmodeled, hit timing per scanline, oam access during rendering unmodeled |
| apu-channels | pulse/triangle/noise/dmc register behavior, envelopes, sweep, length, linear, lfsr, dmc playback | test-verified reachable on fixture evidence |
| apu-timing | frame counter sequence, quarter/half clocks, irq timing, timer rates | self-reported: sequence offsets are declared model values, write-reset delay unmodeled |
| apu-output | mixing approximation, sample rate/quantization contract | self-reported: approximation + point sampling + no filtering, by declaration |
| mapper-0-nrom | mirroring of 16 kb prg, fixed chr | test-verified reachable |
| mapper-1-mmc1 | serial protocol, modes, mirroring control, prg ram disable | self-reported: double-write suppression and large-prg variants unmodeled |
| mapper-2-uxrom | bank select, fixed last bank | self-reported: bus conflicts unmodeled |
| mapper-3-cnrom | chr bank select | self-reported: bus conflicts unmodeled |
| mapper-4-mmc3 | bank registers, chr inversion, mirroring, prg ram protect, scanline irq | self-reported: a12 clock model, irq revision variants |
| mapper-7-aorom | 32 kb bank, single-screen page select | self-reported: bus conflicts unmodeled |
| cartridge-format | header parse/validation, refusals by name, trainer, battery handshake | test-verified reachable |
| input | two-port shift protocol, strobe, declared-fields-only frames | test-verified reachable |
| boot-state | power-on/reset values as declared | self-reported: zeroed ram and declared choices, write suppression unmodeled |
| snapshot-state | schema completeness, round-trip, restore-continue-by-hash | test-verified reachable |
| determinism-replay | two-run hash equality, bit-exact replay incl. reset events | test-verified reachable |
| known-absences | unofficial opcodes, pal, other mappers, expansion audio, peripherals, nes 2.0 | self-reported as a declaration; each absence named and refusal/fault tested |

expected derived tier for slice 6: self-reported, by weakest-area
derivation over the capped areas. playability is declared separately
with its own evidence and never feeds the tier.

## fixture requirements

no copyrighted roms, no boot bytes, ever. the fixture is hand-
authored assembly (or a generator emitting equivalent bytes) in the
repo, assembled by a small in-repo assembler or emitted by a
generator script whose output is checked in or reproducibly built.
one fixture image per mapper in the named set, plus header-variant
images for refusal tests. each fixture program writes results to a
known ram location (or drives observable ppu/apu state) so tests
assert on machine state, not on screenshots alone. assertions the
implementer must cover, at minimum:

- cpu: every official opcode executed at least once with flag checks
  on the flag-setting ones; `ADC`/`SBC` overflow corners; `BIT`
  flags; page-cross cycle counts for a load in each indexed mode and
  the no-add case for stores/rmw; branch taken/not-taken/page-cross
  cycle counts; `JMP` indirect page bug; zero-page wrap for `zpx`,
  `izx`, `izy` pointer; stack push/pull order; `BRK` pushed `B` bit
  vs irq pushed `B` bit; `SED` then `ADC` proving binary arithmetic;
  unofficial opcode fault (named, pc recorded, picture free-runs,
  reset recovers).
- interrupts: nmi on vblank with enable on/off; nmi asserted by
  enabling during vblank; `$2002` read clearing vblank; irq from
  frame counter (4-step, inhibit on/off, `$4015` read clearing);
  mmc3 irq; dmc irq; nmi-over-irq priority at a boundary; `I` flag
  masking irq but not nmi.
- memory map: ram mirroring, ppu register mirroring, unmapped reads
  returning declared 0, writes to rom space reaching the mapper.
- dma: oam contents after `$4014` copy, wrap at oam address boundary,
  513 vs 514 cycle halt by parity (asserted via cycle counter /
  scanline position), cpu resumes at the right instruction.
- controllers: full 8-button read sequence both ports in declared
  order, 1s after 8 reads, strobe-high reads returning a repeatedly,
  re-strobe mid-sequence, input frame with undeclared field rejected,
  opposite directions passed through.
- ppu registers/loopy: `$2005`/`$2006` write pairs and `w` reset by
  `$2002` read; `$2007` buffered reads, palette immediate read +
  buffer refill from underneath, +1/+32 increments; scroll set in
  vblank producing the expected first scanline; horizontal scroll
  wrap into the adjacent nametable; vertical scroll across the
  29/30-tile boundary with nametable toggle; mid-frame `$2006` split
  changing scroll from the next scanline; mirroring modes (all five)
  write/read aliasing; palette mirror aliasing (`$3F10` = `$3F00`);
  greyscale masking; left-column clipping bits.
- rendering: background tile/attribute/palette composition asserted
  pixel-exact on a known pattern; backdrop through transparent
  pixels; sprites: 8x8 and 8x16, flips, priority bit both ways,
  lower-index wins, 9th sprite overflow + not drawn, sprite 0 hit
  set and its non-set cases (x=255, left-clipped, one layer disabled,
  transparent overlap), rendering disabled = backdrop, one layer
  only.
- ppu timing: vblank flag set/clear scanlines, nmi timing relative to
  frame, odd-frame dot skip changing frame dot total with background
  enabled and not with it disabled, quantum dot totals and carried
  phase across quanta, state hash continuity across the boundary.
- apu: each channel producing expected nonzero/silent output under
  register programming; duty sequences; envelope decay and loop;
  constant volume; length counter expiry silencing; sweep up/down,
  pulse1 vs pulse2 negate difference, sweep muting; triangle linear
  counter and held output level; noise lfsr sequence spot values in
  both modes; dmc playback from a known sample, loop, irq at end,
  direct load `$4011`, `$4015` read bits and clearing rules; frame
  counter quarter/half effects (envelope/length stepping), 5-step
  mode immediate clocks and no irq; sample block length per quantum
  deterministic across runs, silence = declared dc value.
- mappers: nrom 16 kb mirror + 32 kb; mmc1 serial loading (including
  bit-7 reset mid-sequence), all prg modes, both chr modes, all four
  mirroring modes, prg ram disable bit; uxrom bank switch + fixed
  last; cnrom chr switch; mmc3 prg modes, chr inversion both ways,
  1 kb/2 kb chr banks, mirroring write, prg ram protect/enable, irq
  latch counts (n, 0, reload request) with rendering on/off; aorom
  bank + single-screen page; bank masking modulo; unsupported mapper
  refused by number; each refusal in the cartridge section by name.
- cartridge: trainer load address, battery prg ram round-trip through
  the persistent handshake (write, snapshot, fresh machine with
  supplied bytes, read back), volatile prg ram zeroed at power-on,
  archaic-header cleanup case, nes 2.0 refusal, pal refusal,
  malformed/truncated/trailing-bytes refusals.
- state/determinism: snapshot round-trip at a quantum boundary,
  restore-continue hash equals uninterrupted hash, two-run equality,
  replay from rom + input log (including a reset event) bit-exact,
  non-canonical snapshot rejected, wrong-rom-hash snapshot refused.
- boot: power-on register/ram values as declared, reset preserving
  ram/mapper state while clearing the named registers, first frame
  parity.

## declared simplifications

each simplification the implementer is allowed — indeed, required, so
that two implementers of this spec build the same machine — with the
accuracy cap it imposes. anything not listed here and not specified
above is a spec gap (next section), not implementer discretion.

1. instruction-boundary ordering of bus effects vs ppu/apu time.
   caps cpu-timing, ppu-timing, mapper-4 at self-reported.
2. interrupt polling at instruction boundaries only; no one-
   instruction delay for `CLI`/`SEI`/`PLP`/`RTI`, no nmi hijack of
   `BRK`/irq, no vblank race windows. caps interrupts.
3. open-bus reads return 0 (unmapped space, write-only registers,
   `$2002`/controller upper bits, disabled prg ram). caps
   cpu-semantics where programs read open bus deliberately.
4. read-modify-write instructions perform one write, not the hardware
   dummy write of the original value. caps cpu-semantics (mapper
   register double-effects) jointly with 5.
5. mmc1 consecutive-write suppression unmodeled. caps mapper-1.
6. bus conflicts on uxrom/cnrom/aorom unmodeled. caps mapper-2/3/7.
7. scanline-granularity rendering: pixels fixed per scanline as a
   unit; within-line scroll/palette/pattern changes, per-dot sprite
   timing, and mid-line register races unmodeled. caps
   ppu-rendering, ppu-timing, sprites.
8. sprite overflow uses the correct count, not the hardware diagonal
   bug. oam read/write during rendering is plain, not corrupted.
   caps sprites.
9. sprite 0 hit/overflow set at scanline render, not at the hit dot.
   caps sprites, ppu-timing.
10. `$2007` access during rendering does only the declared increment,
    no loopy corruption. caps ppu-rendering.
11. rendering-disabled picture is always backdrop `$3F00`, never the
    palette entry at `v`. color emphasis stored, not applied to
    emitted indices. caps ppu-rendering.
12. apu frame-counter sequence offsets are declared model values;
    `$4017` write reset applies immediately, no 3-4 cycle delay.
    caps apu-timing.
13. dmc fetch stall is a fixed 4 cycles at the next instruction
    boundary; absorbed by oam dma halt. caps apu-timing, cpu-timing.
14. mixing is the declared nonlinear approximation with point
    sampling, no analog filtering, unipolar int16 output. caps
    apu-output.
15. mmc3 irq clocked once per rendered scanline (visible + pre-
    render) when rendering is enabled; a12 edge detail unmodeled.
    caps mapper-4.
16. power-on ram zeroed, register choices declared; ppu register
    write suppression after power-on/reset unmodeled. caps
    boot-state.
17. unofficial opcodes fault deterministically. caps cpu-semantics.
18. nes 2.0, pal, vs./playchoice, and unsupported mappers refused by
    name. caps cartridge-format's claim scope (the refusals
    themselves are testable behavior; the cap is on what the core
    claims to run).
19. oam dma source reads apply side effects before halt-cycle events,
    not interleaved. caps cpu-timing.
20. controller upper read bits 0; no four-player signature bits.
    caps input only if a program reads them (declared; area can
    still be test-verified for the declared behavior, with the
    absence in known-failures).

## spec gaps

marked honestly rather than invented silently. the implementer builds
the declared model where one is given and records the gap in the
relevant area's known-failures list; closing a gap requires amending
this spec first, not implementer discretion.

- exact apu frame-counter step offsets and the frame-irq set window
  (hardware sets the flag across the last three cycles of the 4-step
  sequence, and reading `$4015` in that window has race behavior).
  declared model values are given; their cycle-exactness is
  unverified.
- apu frame counter state at power-on and the mode bit's behavior
  across reset (this spec declares inhibit-set at power-on and
  mode-unchanged on reset; both are choices, not verified hardware
  facts).
- mmc3 irq revision differences: latch-0 and reload-edge behavior
  differ between mmc3 revisions and mmc6; which revision the declared
  counter rule matches exactly is unverified.
- mmc1 large-prg variants (surom/sxrom) and boards where prg bank
  bit 4 is not prg-ram-disable: unmodeled, named in mapper-1
  known-failures.
- ppu vblank flag state across reset, and exact `$2002` read timing
  races at the vblank set dot.
- dmc fetch timing interaction with oam dma beyond the declared
  absorption rule, and dmc stall cycle counts by cpu instruction
  phase.
- whether prg ram presence defaults (mmc1/mmc3 always carrying 8 kb)
  match the boards behind real images whose headers are ambiguous;
  the declared choice is pinned by fixture, not by survey evidence.
- master-palette rgb values and emphasis effect on rgb: out of scope
  by the output contract, listed here so nobody mistakes the index
  output for a color claim.
- sprite evaluation behavior when oam address is nonzero at line
  start (hardware starts evaluation from the oam address); this model
  always evaluates from sprite 0. declared here as a gap because the
  interaction with `$2003` writes during rendering is only partly
  understood by the reader; the model rule (always from 0) is what
  the implementer builds.

## sources, exclusions, and attestation

- sources class: public hardware documentation knowledge — the
  documented behavior of the 6502 cpu, the nes cpu/ppu/apu register
  interfaces, the ines file format, and the named mapper boards, as
  carried in the reader's model knowledge of those public hardware
  documents. no web browsing was used for this spec.
- no emulator source code was read, cloned, fetched, or consulted, in
  any form, for this document. no existing emulator implementation
  informed any behavior, table, or constant above. the opcode table,
  length/noise/dmc tables, and mixing constants are hardware
  documentation facts reproduced from that knowledge.
- platform documents consulted, as permitted: the corebump platform
  spec (`~/workspace/specs/corebump.md`), `docs/roadmap.md` slice 6,
  `docs/accuracy.md`, and `docs/gameboy-behavioral-spec.md` as a
  format example only. no other core's implementation was read; in
  particular `src/gameboy-core.js` and `src/chip8-core.js` were not
  opened.
- model involvement disclosed: this spec was written by a language
  model (Muse, acting as the reader team for slice 6) from the
  sources class above. where model knowledge was uncertain, the item
  is marked as a spec gap or a declared choice rather than presented
  as verified hardware fact. the implementer team works from this
  spec plus the platform spec only; disagreements between this spec
  and hardware are spec bugs, to be fixed here first.
- copyrighted material: none included. no rom images, no boot code,
  no proprietary documentation text. register names, mnemonics, and
  board names are factual identifiers.
