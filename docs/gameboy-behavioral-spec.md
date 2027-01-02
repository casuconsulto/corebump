# game boy (dmg) behavioral spec

spec version: 1
status: reader-side behavioral spec for corebump slice 1
system: Nintendo Game Boy, original model (DMG) only
eventual implementation language: javascript (this document is not code)

## purpose and scope

this document describes the observable behavior of a DMG Game Boy
completely enough to implement a deterministic core from this document
plus the corebump platform spec, without consulting any existing
emulator implementation. it describes the cpu, memory map, cartridge
controllers in scope, timers, serial registers, joypad, picture
processing, dma, audio processing, boot state, edge cases, and the
complete machine state a snapshot must carry. it does not describe
code structure.

in scope:

- the SM83 cpu: full documented instruction set, flag semantics, and
  per-instruction cycle counts.
- the DMG memory map, including echo ram, oam, io registers, and
  high ram.
- cartridge types: rom-only and MBC1 (with or without cartridge ram,
  with or without battery). cartridge ram is exposed through the
  platform persistent-storage handshake.
- timers (divider, programmable timer), serial registers with no
  link partner, joypad input, the lcd picture processor at
  scanline/mode granularity with per-scanline rendering, oam dma,
  and the four-channel audio processor at register/behavioral level.
- one declared timing model (below), deterministic execution,
  snapshot/restore state, and a hand-authored fixture path.

out of scope, and the core must declare these absences rather than
silently approximating them:

- Game Boy Color and Super Game Boy behavior: no color palettes, no
  double-speed mode, no extra vram/wram banks, no infrared, no
  SGB commands. a cartridge header declaring color-only operation is
  rejected at load (see cartridge header); a color-compatible
  cartridge runs in DMG mode.
- every memory bank controller other than MBC1: MBC2, MBC3 (including
  its real-time clock), MBC5, MBC6, MBC7, HuC1, HuC3, MMM01, the
  camera, and all others are absent. a cartridge whose header declares
  one of these types is rejected at load with a named reason; it is
  never run as if it were MBC1 or rom-only.
- the link cable: no second machine, no external serial clock, no
  byte exchange. the serial registers behave as specified for an
  unconnected port. link play is a later slice and a declared
  capability when it exists.
- the boot rom: its code and its logo-scroll behavior are not
  reproduced and no boot rom bytes are embedded. execution starts at
  the documented post-boot state (see boot state).
- sub-instruction bus timing: the exact T-cycle within an instruction
  at which each memory access lands, open-bus behavior on
  unmapped reads beyond the declared fill value, and analogous
  electrical detail. the timing model below states what is claimed
  instead, and the accuracy declaration must repeat the limit.
- the printer, infrared, rumble, tilt, and other peripherals.

## notation and timing units

- all prose values are decimal unless prefixed with `0x`, in which
  case they are hexadecimal. addresses and register values in tables
  are hexadecimal, written `0x` style in prose and bare in dense
  tables where the column says so.
- the system clock is 4,194,304 cycles per second. one such cycle is
  a T-cycle (also called a dot in picture timing). four T-cycles make
  one M-cycle, the cpu's smallest step; instruction durations are
  given in M-cycles, with T-cycles always exactly four times that.
- one video frame is 154 scanlines of 456 T-cycles: 70,224 T-cycles,
  17,556 M-cycles, about 59.7275 frames per nominal second.
- registers are written with their conventional uppercase names
  (`A`, `F`, `B`, `C`, `D`, `E`, `H`, `L`, `SP`, `PC`) and
  instruction mnemonics likewise (`LD`, `JP`, `CALL`); these are
  names, not prose. flag names are `Z`, `N`, `H`, `C` for zero,
  subtract, half-carry, and carry.
- `d8` is an immediate byte, `d16` an immediate 16-bit value stored
  low byte first, `a8` an 8-bit address offset in the `0xff00` page,
  `a16` a 16-bit address stored low byte first, and `e8` a signed
  8-bit offset stored as its two's-complement byte.
- arithmetic wraps modulo the register width unless a flag rule says
  what was carried out. `PC` and `SP` wrap modulo 65,536.

## timing model and quantum

recommendation, stated as the definition for slice 1:

- one quantum is one video frame: 70,224 T-cycles, beginning at the
  start of scanline 0 with the lcd in mode 2 (or, if the lcd is off,
  at the equivalent phase point defined under picture processing).
  the core advances logical time only when the shell runs a quantum;
  it never reads a wall clock. host pacing, speed multipliers, and
  pause are shell concerns outside the core.
- input is sampled once per quantum: each quantum receives one input
  frame (the declared subset below), held constant for the whole
  quantum. a press present in no input frame is never observed.
  joypad interrupt edges therefore occur only at quantum boundaries;
  this is a declared consequence, recorded in the accuracy
  declaration.
- inside a quantum, time advances in M-cycle steps driven by cpu
  execution (including interrupt dispatch, halt, and stop states).
  every subsystem — divider and timer, serial shift, picture modes
  and scanlines, dma, audio frame sequencer and channel timers —
  is a deterministic function of elapsed T-cycles, so an implementer
  may advance them in any internal granularity that produces the
  same observable state at every instruction boundary and at the
  quantum boundary. observable state means: register and memory
  contents a program can read, interrupt flags raised, pixels
  emitted for the frame, and audio samples emitted for the quantum.
- the video frame emitted for a quantum is the 160 by 144 shade
  image rendered during that quantum (see picture processing for
  exactly when each scanline's pixels are fixed). the audio emitted
  is the sample block for that quantum's 70,224 T-cycles at the
  declared sample rate (see audio).
- determinism statement: given the same cartridge image, the same
  initial persistent bytes, the same declared configuration, and the
  same sequence of input frames, the machine state at every quantum
  boundary, every emitted frame, and every emitted sample block are
  identical across runs and across snapshot/restore. nothing else is
  an input: no wall clock, no host randomness, no rendering state,
  no audio device state.
- snapshots are taken and restored at quantum boundaries only in
  slice 1. supporting mid-quantum snapshots is implementer choice,
  must declare in manifest; if supported, the phase state enumerated
  in the state section must be carried.

## cpu

### registers and flags

- eight 8-bit registers: `A` (accumulator), `F` (flags), `B`, `C`,
  `D`, `E`, `H`, `L`. they pair as 16-bit registers `AF`, `BC`,
  `DE`, `HL`, high register first: `HL` equal to `0x1234` means `H`
  is `0x12` and `L` is `0x34`.
- `SP` is the 16-bit stack pointer; `PC` is the 16-bit program
  counter. the stack grows downward in ordinary memory: pushing a
  16-bit value decrements `SP` by 1, stores the high byte at the new
  `SP`, decrements `SP` by 1 again, and stores the low byte there.
  popping reads the low byte at `SP`, then the high byte at
  `SP + 1`, and leaves `SP` increased by 2. stack accesses go
  through the same memory map as any other access, including io
  side effects if `SP` points into the io page and ignored writes
  if it points into rom.
- `F` holds four flags in its high nibble: bit 7 `Z` (zero), bit 6
  `N` (subtract), bit 5 `H` (half-carry), bit 4 `C` (carry). the low
  nibble of `F` is always zero: any operation that would write `F`
  (including `POP AF`) masks the low nibble to zero, and reading
  `AF` always yields zero there.
- flag rules per instruction family are given with the instruction
  set. the general meanings: `Z` is set when an 8-bit result is
  zero; `N` records whether the last arithmetic operation was a
  subtraction (used by `DAA`); `H` records a carry or borrow between
  bit 3 and bit 4 of an 8-bit operation, or between bit 11 and bit
  12 of the 16-bit `ADD HL` operations; `C` records a carry or
  borrow out of the most significant bit.
- two pieces of cpu state are not registers: `IME`, the master
  interrupt enable flag, and the pending-`EI` state described under
  interrupts. halt and stop states are also cpu state.

### instruction encoding

instructions are 1 to 3 bytes. the first byte is the opcode. opcode
`0xcb` is a prefix: a second byte follows and selects from the
bit-operation set. operand bytes follow the opcode (and prefix),
low byte first for 16-bit values.

the encoding is largely systematic. three operand codes recur:

- `r`, an 8-bit operand selected by a 3-bit field: 0 `B`, 1 `C`,
  2 `D`, 3 `E`, 4 `H`, 5 `L`, 6 `(HL)` (the memory byte at address
  `HL`), 7 `A`.
- `rp`, a 16-bit pair selected by a 2-bit field: 0 `BC`, 1 `DE`,
  2 `HL`, 3 `SP`.
- `rp2`, a 16-bit pair for push/pop: 0 `BC`, 1 `DE`, 2 `HL`, 3 `AF`.
- `cc`, a condition selected by a 2-bit field: 0 `NZ` (`Z` clear),
  1 `Z` (`Z` set), 2 `NC` (`C` clear), 3 `C` (`C` set).

### base instruction set

durations are M-cycles. where a conditional instruction lists two
durations, the first is taken, the second not taken. anything not
mentioned as changing does not change, flags included.

loads and stores:

| pattern | instruction | duration | behavior |
| --- | --- | --- | --- |
| `0x06 + 8*r` | `LD r, d8` | 2, or 3 if `r` is `(HL)` | `r` becomes the immediate byte. flags unchanged. |
| `0x40 + 8*dst + src` | `LD dst, src` | 1, or 2 if either side is `(HL)` | copy byte. flags unchanged. the pattern where both sides are `(HL)` is `0x76`, which is `HALT`, not a load. |
| `0x01 + 16*rp` | `LD rp, d16` | 3 | pair becomes the immediate 16-bit value. flags unchanged. |
| `0x02` / `0x12` | `LD (BC), A` / `LD (DE), A` | 2 | store `A` at the address in the pair. |
| `0x0a` / `0x1a` | `LD A, (BC)` / `LD A, (DE)` | 2 | load `A` from the address in the pair. |
| `0x22` / `0x32` | `LD (HL+), A` / `LD (HL-), A` | 2 | store `A` at `HL`, then increment (`0x22`) or decrement (`0x32`) `HL` by 1, wrapping. |
| `0x2a` / `0x3a` | `LD A, (HL+)` / `LD A, (HL-)` | 2 | load `A` from `HL`, then increment or decrement `HL`. |
| `0x08` | `LD (a16), SP` | 5 | store `SP` low byte at `a16`, high byte at `a16 + 1` (wrapping). |
| `0xea` | `LD (a16), A` | 4 | store `A` at `a16`. |
| `0xfa` | `LD A, (a16)` | 4 | load `A` from `a16`. |
| `0xe0` | `LDH (a8), A` | 3 | store `A` at `0xff00 + a8`. |
| `0xf0` | `LDH A, (a8)` | 3 | load `A` from `0xff00 + a8`. |
| `0xe2` | `LD (C), A` | 2 | store `A` at `0xff00 + C`. |
| `0xf2` | `LD A, (C)` | 2 | load `A` from `0xff00 + C`. |
| `0xf8` | `LD HL, SP+e8` | 3 | `HL` becomes `SP` plus the signed offset. flags: `Z` 0, `N` 0, `H` and `C` from the unsigned addition of the low byte of `SP` and the offset byte (carry out of bit 3 and bit 7 of that byte addition). |
| `0xf9` | `LD SP, HL` | 2 | `SP` becomes `HL`. flags unchanged. |
| `0xc5 + 16*rp2` | `PUSH rp2` | 4 | push the pair as defined above. |
| `0xc1 + 16*rp2` | `POP rp2` | 3 | pop into the pair. `POP AF` masks the low nibble of `F` to zero. |

8-bit arithmetic and logic. the operand forms are `r` (opcodes
`0x80` to `0xbf`: eight operations in blocks of eight `r` codes) and
`d8` (the immediate forms listed). durations: 1 M-cycle for register
operands, 2 if the operand is `(HL)`, 2 for immediate forms.

| block | immediate opcode | instruction | flag behavior |
| --- | --- | --- | --- |
| `0x80` | `0xc6` | `ADD A, operand` | `A` becomes the sum modulo 256. `Z` if result zero, `N` 0, `H` if carry from bit 3, `C` if carry from bit 7. |
| `0x88` | `0xce` | `ADC A, operand` | as `ADD`, but the incoming `C` flag is added as well, and `H`/`C` account for it. |
| `0x90` | `0xd6` | `SUB operand` | `A` becomes `A` minus operand modulo 256. `Z` if zero, `N` 1, `H` if borrow from bit 4 (low nibble of `A` smaller than low nibble of operand), `C` if borrow (operand larger than `A`). |
| `0x98` | `0xde` | `SBC A, operand` | as `SUB`, but the incoming `C` flag is subtracted as well, and `H`/`C` account for it. |
| `0xa0` | `0xe6` | `AND operand` | `A` becomes bitwise and. `Z` if zero, `N` 0, `H` 1, `C` 0. |
| `0xa8` | `0xee` | `XOR operand` | `A` becomes bitwise exclusive-or. `Z` if zero, `N` 0, `H` 0, `C` 0. |
| `0xb0` | `0xf6` | `OR operand` | `A` becomes bitwise or. `Z` if zero, `N` 0, `H` 0, `C` 0. |
| `0xb8` | `0xfe` | `CP operand` | flags exactly as `SUB operand`, but `A` is unchanged. |

increment, decrement, and 16-bit arithmetic:

| pattern | instruction | duration | behavior |
| --- | --- | --- | --- |
| `0x04 + 8*r` | `INC r` | 1, or 3 if `r` is `(HL)` | `r` increases by 1 modulo 256. `Z` if result zero, `N` 0, `H` if the low nibble wrapped from `0xf` to `0x0`, `C` unchanged. |
| `0x05 + 8*r` | `DEC r` | 1, or 3 if `r` is `(HL)` | `r` decreases by 1 modulo 256. `Z` if result zero, `N` 1, `H` if the low nibble borrowed (was `0x0`, becomes `0xf`), `C` unchanged. |
| `0x03 + 16*rp` | `INC rp` | 2 | pair increases by 1 modulo 65,536. flags unchanged. |
| `0x0b + 16*rp` | `DEC rp` | 2 | pair decreases by 1 modulo 65,536. flags unchanged. |
| `0x09 + 16*rp` | `ADD HL, rp` | 2 | `HL` becomes `HL` plus the pair, modulo 65,536. `Z` unchanged, `N` 0, `H` if carry from bit 11, `C` if carry from bit 15. |
| `0xe8` | `ADD SP, e8` | 4 | `SP` becomes `SP` plus the signed offset. flags exactly as `LD HL, SP+e8`: `Z` 0, `N` 0, `H`/`C` from the low-byte addition. |

accumulator rotates and flag operations, all 1 M-cycle:

| opcode | instruction | behavior |
| --- | --- | --- |
| `0x07` | `RLCA` | rotate `A` left; the bit leaving bit 7 enters bit 0 and `C`. `Z` 0, `N` 0, `H` 0. |
| `0x0f` | `RRCA` | rotate `A` right; the bit leaving bit 0 enters bit 7 and `C`. `Z` 0, `N` 0, `H` 0. |
| `0x17` | `RLA` | rotate `A` left through carry: old `C` enters bit 0, old bit 7 becomes `C`. `Z` 0, `N` 0, `H` 0. |
| `0x1f` | `RRA` | rotate `A` right through carry: old `C` enters bit 7, old bit 0 becomes `C`. `Z` 0, `N` 0, `H` 0. |
| `0x27` | `DAA` | decimal-adjust `A` after an addition or subtraction of packed decimal digits. if `N` is 0 (last operation addition): if `C` is set or `A` is above `0x99`, add `0x60` and set `C`; then if `H` is set or the low nibble of the (possibly adjusted) `A` is above 9, add `0x06`. if `N` is 1 (last operation subtraction): if `C` is set, subtract `0x60`; if `H` is set, subtract `0x06`; `C` is unchanged. in both cases the result is modulo 256, `Z` is set if the result is zero, `N` is unchanged, and `H` becomes 0. the order of the two addition adjustments and the test against the adjusted value are part of the behavior: for example `A` equal to `0x9a` with `N`, `H`, `C` clear becomes `0x00` with `Z` and `C` set. |
| `0x2f` | `CPL` | `A` becomes its bitwise complement. `N` 1, `H` 1, `Z` and `C` unchanged. |
| `0x37` | `SCF` | `C` becomes 1. `N` 0, `H` 0, `Z` unchanged. |
| `0x3f` | `CCF` | `C` flips. `N` 0, `H` 0, `Z` unchanged. |

control flow:

| pattern | instruction | duration | behavior |
| --- | --- | --- | --- |
| `0x00` | `NOP` | 1 | nothing changes except `PC` advancing by 1. |
| `0xc3` | `JP a16` | 4 | `PC` becomes `a16`. |
| `0xc2 + 8*cc` | `JP cc, a16` | 4 taken, 3 not | if the condition holds, `PC` becomes `a16`; else execution continues after the instruction. |
| `0xe9` | `JP HL` | 1 | `PC` becomes `HL`. (the mnemonic is sometimes written `JP (HL)`; no memory read occurs.) |
| `0x18` | `JR e8` | 3 | `PC` becomes the address after this instruction plus the signed offset. |
| `0x20 + 8*cc` | `JR cc, e8` | 3 taken, 2 not | as `JR` if the condition holds. |
| `0xcd` | `CALL a16` | 6 | push the address after this instruction, then `PC` becomes `a16`. |
| `0xc4 + 8*cc` | `CALL cc, a16` | 6 taken, 3 not | as `CALL` if the condition holds; if not, nothing is pushed. |
| `0xc9` | `RET` | 4 | pop `PC`. |
| `0xc0 + 8*cc` | `RET cc` | 5 taken, 2 not | pop `PC` if the condition holds. |
| `0xd9` | `RETI` | 4 | pop `PC` and set `IME` to 1 immediately, so a pending enabled interrupt can dispatch before the next instruction executes. |
| `0xc7 + 8*n` for `n` 0 to 7 | `RST n` | 4 | push the address after this instruction, then `PC` becomes `8*n` (`0x00`, `0x08`, ..., `0x38`). |
| `0xf3` | `DI` | 1 | `IME` becomes 0 immediately and any pending `EI` effect is cancelled. |
| `0xfb` | `EI` | 1 | `IME` becomes 1 after the instruction following this one completes. executing `DI` in that following slot cancels the pending enable. executing `EI` again in that slot restarts the same one-instruction delay. |
| `0x76` | `HALT` | 1 | suspend instruction execution until an enabled interrupt is pending; full semantics under interrupts. |
| `0x10` | `STOP` | 2 bytes, see below | stop the system clock; full semantics under interrupts. the byte after the opcode is consumed and ignored (conventionally `0x00`). |

eleven opcode bytes are not instructions: `0xd3`, `0xdb`, `0xdd`,
`0xe3`, `0xe4`, `0xeb`, `0xec`, `0xed`, `0xf4`, `0xfc`, `0xfd`. on
hardware, executing one locks the cpu up permanently. in this core
it is a fault (see faults): a declared, inspectable equivalent of
the lockup, not a silent skip.

### CB-prefixed instruction set

the byte after `0xcb` divides into three fields: the top two bits
select the group, the middle three bits select an operation or bit
index, and the low three bits select `r` as above. durations: 2
M-cycles, except when `r` is `(HL)`, which takes 4, except `BIT`
on `(HL)`, which takes 3.

group 0 (top bits `00`), rotate and shift operations on `r`, middle
field selecting:

| middle | instruction | behavior |
| --- | --- | --- |
| 0 | `RLC r` | rotate left; bit leaving bit 7 enters bit 0 and `C`. |
| 1 | `RRC r` | rotate right; bit leaving bit 0 enters bit 7 and `C`. |
| 2 | `RL r` | rotate left through carry. |
| 3 | `RR r` | rotate right through carry. |
| 4 | `SLA r` | shift left; zero enters bit 0, old bit 7 becomes `C`. |
| 5 | `SRA r` | shift right; old bit 7 is preserved (sign extension), old bit 0 becomes `C`. |
| 6 | `SWAP r` | exchange the two nibbles. `C` becomes 0. |
| 7 | `SRL r` | shift right; zero enters bit 7, old bit 0 becomes `C`. |

for all group 0 operations: the result is stored back to `r`
(including memory when `r` is `(HL)`), `Z` is set if the result is
zero, `N` 0, `H` 0, and `C` is the shifted-out bit (0 for `SWAP`).
this `Z` behavior differs from the accumulator rotates, which
always clear `Z`.

group 1 (top bits `01`), `BIT b, r` where `b` is the middle field:
test bit `b` of `r`. `Z` is set if the bit is 0, `N` 0, `H` 1, `C`
unchanged. `r` is not modified.

group 2 (top bits `10`), `RES b, r`: clear bit `b` of `r`, store
back. flags unchanged.

group 3 (top bits `11`), `SET b, r`: set bit `b` of `r`, store
back. flags unchanged.

### instruction timing summary

every instruction's duration is fixed by the tables above, with the
conditional and `(HL)` variations stated. interrupt dispatch takes
5 M-cycles (see interrupts). there are no wait states and no
instruction takes longer because of where its operands live; dma
contention (below) changes what memory reads return, not how long
instructions take. the accuracy declaration must state the limit of
this model: total M-cycles per instruction are exact, but the
T-cycle at which an individual read or write lands inside the
instruction is not modeled, so programs that race a register change
against a picture or timer event at sub-instruction precision can
observe a difference of up to one instruction's duration in when
their write takes effect relative to that event. the declared
convention is that an instruction's reads and writes are visible to
the rest of the machine as of the end of the instruction, and
subsystem events (timer increments, mode changes, interrupt flags)
scheduled inside the instruction's span are applied in T-cycle
order before the next instruction begins.

## interrupts

five interrupt sources, each with a bit in the interrupt flag
register `IF` (`0xff0f`) and the interrupt enable register `IE`
(`0xffff`), and a fixed handler address:

| bit | source | handler |
| --- | --- | --- |
| 0 | vertical blank (picture processor entering line 144) | `0x0040` |
| 1 | lcd status (picture processor, see its section) | `0x0048` |
| 2 | timer overflow | `0x0050` |
| 3 | serial transfer complete | `0x0058` |
| 4 | joypad line falling edge | `0x0060` |

- `IF` bits are set by hardware events regardless of `IE` and
  `IME`. a program may also write `IF` directly: writing sets or
  clears the low five bits as written (the high three bits read
  back as 1). writing `IE` stores the low five bits (the high
  three bits read back as 0). clearing a bit in `IF` by hand
  withdraws that request.
- dispatch rule: between instructions, if `IME` is 1 and
  `IE` bitwise-and `IF` is nonzero, the lowest-numbered set bit
  wins (vertical blank highest priority, joypad lowest). dispatch
  takes 5 M-cycles, during which time advances for all subsystems;
  it clears the winning bit in `IF`, sets `IME` to 0, pushes `PC`
  (the address of the next instruction that would have executed),
  and sets `PC` to the handler address. flags and other registers
  are untouched; saving them is the handler's job.
- `EI` delay and `DI` cancellation are as specified in the
  instruction table. `RETI` sets `IME` immediately. there is no
  other way to change `IME`; it is not memory-mapped.
- `HALT` semantics:
  - if `IME` is 1 and an enabled interrupt is already pending when
    `HALT` would execute, the interrupt dispatches instead and
    `HALT` never suspends; execution resumes after the handler
    returns, at the instruction following `HALT`.
  - otherwise the cpu suspends: `PC` points at the instruction after
    `HALT`, and time advances one M-cycle at a time (all subsystems
    run) until `IE` and `IF` share a set bit. if `IME` is 1, that
    interrupt then dispatches normally. if `IME` is 0, execution
    simply resumes at the instruction after `HALT` with `IF`
    unchanged.
  - the halt bug: if `IME` is 0 and an enabled interrupt is already
    pending at the moment `HALT` executes, the cpu does not suspend
    at all, and the next opcode fetch fails to advance `PC`, so the
    byte after `HALT` is read as an opcode twice in effect: a
    one-byte instruction there executes twice, and a multi-byte
    instruction reads its first operand byte as the repeated opcode
    fetch, shifting its operand stream by one. this is documented
    hardware behavior and is required behavior in this core; it is
    measurable with a fixture. the bug state (one fetch that does
    not advance `PC`) is machine state if a snapshot could ever be
    taken between `HALT` and that fetch, which the quantum-boundary
    rule prevents; it is still enumerated in the state section for
    completeness.
    amendment (2027-01-01, tobu freeze): the `EI;HALT` composition
    was unspecified. if `EI` immediately precedes `HALT` and an
    enabled interrupt is already pending, `IME` takes effect after
    `HALT`, the interrupt dispatches normally (the handler's first
    fetch is not duplicated), and the pushed return address is the
    `HALT` itself — the failed `PC` increment — so `RETI` returns
    to `HALT`, which runs again and waits for the next interrupt.
- `STOP` semantics: executing `STOP` resets the divider counter to
  zero (as a write to `DIV` does, including the possible timer
  increment side effect described under timers), then suspends the
  cpu and, on hardware, the system clock, until a joypad line that
  is currently selected in the joypad register goes low (a selected
  button is pressed). in this core the declared model is: subsystem
  time continues to advance during stop (picture, timers after the
  reset, audio), the cpu executes nothing, and execution resumes at
  the instruction after the two-byte `STOP` at the first quantum
  boundary whose input frame has a pressed button in a selected
  joypad group; if a selected button is already pressed in the
  current quantum's input frame, `STOP` does not suspend at all.
  the difference from hardware (where the clock, and therefore the
  picture and timers, freeze) is a declared inaccuracy, capped in
  the audio and timing accuracy areas; programs using `STOP` only
  as a wait-for-button behave the same. `STOP` never raises the
  joypad interrupt by itself; the falling edge that wakes it is an
  ordinary joypad edge and sets `IF` bit 4 as usual.

## memory map

the cpu sees a flat 64-kilobyte address space. what backs each
region, and what reads and writes do:

| range | region | behavior |
| --- | --- | --- |
| `0x0000`–`0x3fff` | cartridge rom, fixed area | reads return rom bytes (which bank depends on the controller, below). writes are controller register writes, never rom changes. |
| `0x4000`–`0x7fff` | cartridge rom, switchable area | reads return the currently selected rom bank. writes are controller register writes. |
| `0x8000`–`0x9fff` | video ram, 8 kilobytes | tile data and tile maps for the picture processor. cpu access is blocked while the picture processor is drawing (mode 3, lcd on): reads return `0xff`, writes are ignored. at all other times, including lcd off, access is normal. |
| `0xa000`–`0xbfff` | cartridge ram window | reads and writes reach the selected cartridge ram bank when the cartridge has ram and it is enabled; otherwise reads return `0xff` and writes are ignored. |
| `0xc000`–`0xcfff` | work ram, first 4 kilobytes | ordinary ram. |
| `0xd000`–`0xdfff` | work ram, second 4 kilobytes | ordinary ram. (no banking on DMG.) |
| `0xe000`–`0xfdff` | echo ram | a mirror of `0xc000`–`0xddff`: reading or writing an echo address accesses the corresponding work ram byte, 0x2000 lower. there is no separate echo storage and no separate state. |
| `0xfe00`–`0xfe9f` | object attribute memory (oam), 160 bytes | sprite attributes. cpu access is blocked during picture modes 2 and 3 with the lcd on (reads `0xff`, writes ignored), and during an active oam dma transfer (see dma). |
| `0xfea0`–`0xfeff` | unusable area | reads return `0xff`, writes are ignored. declared simplification: real hardware returns varying values here depending on model and mode; no program can rely on them, and the accuracy declaration names this. |
| `0xff00`–`0xff7f` | io registers | each address behaves as specified in its subsystem section. addresses with no assigned register read `0xff` and ignore writes. unused bits of assigned registers read back as specified per register; where a section does not say, unused bits read as 1. |
| `0xff80`–`0xfffe` | high ram, 127 bytes | ordinary ram. always accessible, including during dma; this is where dma wait loops must live. |
| `0xffff` | interrupt enable register | see interrupts. |

general rules:

- there is no memory protection beyond the access blocks above and
  no address faults. every read returns some byte; every write
  either lands, is ignored, or triggers the specified register
  behavior.
- instruction fetch uses the same map and the same access rules as
  data reads, including the video ram and oam blocks and dma
  contention: executing code from a blocked region fetches `0xff`
  bytes (which decode as `RST 0x38`). self-modifying code in ram
  works; fetch always reads current memory.
- the cartridge rom image is immutable machine-external data: it is
  identified by hash in snapshot headers, never carried in snapshot
  bodies, and never modified by execution.

## cartridge controllers

### rom-only

header type `0x00`. the image is exactly 32 kilobytes, mapped
directly: `0x0000`–`0x3fff` is the first half, `0x4000`–`0x7fff`
the second. there is no cartridge ram and no banking; writes to
`0x0000`–`0x7fff` are ignored. the persistent-storage handshake does
not apply: the core declares no persistent bytes for this cartridge.

### MBC1

header types `0x01` (MBC1), `0x02` (MBC1 plus ram), `0x03` (MBC1
plus ram plus battery). the controller has four write-only registers,
selected by address range; the value written is what matters, not
the address within the range:

| write range | register | behavior |
| --- | --- | --- |
| `0x0000`–`0x1fff` | ram enable | cartridge ram is enabled exactly when the low nibble of the written value is `0x0a`. any other low nibble disables it. |
| `0x2000`–`0x3fff` | rom bank, low five bits | selects the low five bits of the rom bank shown at `0x4000`–`0x7fff`. writing zero selects bank 1 in those bits: the low five bits can never be zero, so banks `0x20`, `0x40`, and `0x60` cannot be shown in the switchable area (they appear there as `0x21`, `0x41`, `0x61`). |
| `0x4000`–`0x5fff` | bank high bits | two bits (the low two of the written value) that serve as the high bits of the rom bank number and, depending on mode, as the cartridge ram bank number or the fixed-area rom bank. |
| `0x6000`–`0x7fff` | banking mode | bit 0 of the written value: 0 is rom banking mode, 1 is ram banking mode. |

bank resolution, exactly:

- the switchable area `0x4000`–`0x7fff` shows rom bank
  `(high bits shifted left 5) or low five bits`, with the low five
  bits never zero as above, and the whole bank number masked to the
  image size: bank numbers wrap modulo the number of 16-kilobyte
  banks in the image (image sizes are powers of two, so masking and
  wrapping agree).
- in mode 0, the fixed area `0x0000`–`0x3fff` shows rom bank 0, and
  the cartridge ram window shows ram bank 0.
- in mode 1, the fixed area shows rom bank `high bits shifted
  left 5` (masked to the image size; this is the only way banks
  `0x20`, `0x40`, `0x60` are reachable, in the fixed area), and the
  cartridge ram window shows ram bank equal to the high bits
  (masked to the number of ram banks present).
- cartridge ram sizes: 2 kilobytes (header code 1) occupies
  `0xa000`–`0xa7ff` and is mirrored across the rest of the window in
  2-kilobyte repeats — declared choice, as hardware leaves the
  upper part partially decoded and programs must not rely on it;
  8 kilobytes (code 2) fills the window, one bank; 32 kilobytes
  (code 3) is four 8-kilobyte banks selected as above. header ram
  codes other than these, or a ram size declared on a type without
  ram, are load rejections (see header).
- when ram is disabled or absent, window reads return `0xff` and
  writes are ignored; the stored bytes are preserved across
  disable/enable cycles.
- power-on controller state: ram disabled, low bank bits 1, high
  bits 0, mode 0. so the switchable area initially shows bank 1 and
  the fixed area bank 0, matching a plain 32-kilobyte image.

### persistent storage

for cartridges with ram, the core exposes the full cartridge ram
contents (2, 8, or 32 kilobytes as declared) as persistent bytes
plus a dirty signal, per the platform handshake. the shell owns
storage; the core never writes files. rules:

- at load, the shell may supply initial persistent bytes of exactly
  the declared size; if it supplies none, ram starts as all zeros.
  a wrong-sized supply is a load rejection. all-zero initial ram is
  a declared deterministic choice; hardware ram powers on with
  arbitrary contents.
- any cpu write that lands in cartridge ram sets the dirty signal.
  the shell reads the bytes and clears the signal on its own
  schedule; the core does not decide when saving happens.
- battery versus no battery (type `0x03` versus `0x02`) is declared
  in the manifest-facing cartridge description so the shell can
  present it honestly, but the byte handshake is identical: the
  core offers the bytes either way and the shell decides whether
  they survive.
- snapshots carry the cartridge ram contents in the snapshot body
  (restore-continue must not depend on shell storage), but restoring
  a snapshot does not by itself mark persistent bytes dirty; the
  first subsequent cpu write does. this is declared so save
  behavior is predictable.

## cartridge header and load validation

every image carries a header in its first bank. fields the core
reads, by address:

| address | field | use in this core |
| --- | --- | --- |
| `0x0100`–`0x0103` | entry point | not interpreted; execution starts at `0x0100` and whatever bytes are there execute (conventionally a `NOP` and a jump). |
| `0x0104`–`0x0133` | logo area | not checked and never embedded by the core. on real hardware the boot rom refuses cartridges whose logo bytes are wrong; this core declares that it does not verify the logo, so hand-authored fixtures may leave the area zeroed (see fixture guidance). |
| `0x0134`–`0x0143` | title | informational; may be surfaced to the shell as the cartridge title. bytes after the first zero byte are ignored for display. |
| `0x0143` | color flag | `0xc0` (color only) is a load rejection. `0x80` (color compatible) and any other value run as DMG. note this address is also the last title byte on older cartridges; the rejection applies only to the exact value `0xc0`. |
| `0x0147` | cartridge type | `0x00` rom-only, `0x01`/`0x02`/`0x03` MBC1 variants. every other value is a load rejection naming the unsupported controller. |
| `0x0148` | rom size code | image size is 32 kilobytes shifted left by the code, for codes 0 to 8 (32 kilobytes to 8 megabytes). this core accepts at most 2 megabytes (code 6, 128 banks), the MBC1 addressing limit; larger codes, and the special codes `0x52`–`0x54`, are load rejections. the code must agree with the actual image size. |
| `0x0149` | ram size code | 0 none, 1 = 2 kilobytes, 2 = 8 kilobytes, 3 = 32 kilobytes. codes 4 and 5 (128 and 64 kilobytes, belonging to other controllers) are load rejections. consistency: type `0x00` and `0x01` require code 0; types `0x02` and `0x03` require code 1, 2, or 3. |
| `0x014d` | header checksum | must equal the value computed as: start with 0, and for each byte from `0x0134` to `0x014c` inclusive, subtract the byte and subtract 1, all modulo 256. a mismatch is a load rejection. |
| `0x014e`–`0x014f` | global checksum | the sum of all image bytes except these two, high byte first. not verified by hardware and not verified by this core; fixtures may leave it zero. |

other header bytes (manufacturer code, licensee codes, Super Game
Boy flag, destination, version) are not interpreted.

load validation, all before any mutation of the current machine —
a rejected load leaves the previous machine state completely
untouched, and the rejection names its reason:

- image size is a power of two between 32 kilobytes and 2 megabytes
  inclusive, and agrees with the rom size code.
- cartridge type is one of the four supported values; color-only
  flag absent; ram size code supported and consistent with type.
- header checksum matches.
- initial persistent bytes, if supplied, match the declared ram
  size exactly.

the shape of the rejection error is implementer choice, must
declare in manifest documentation; the no-mutation behavior and the
named-reason requirement are fixed.

## boot state

execution starts where the boot rom would have handed over, at
`PC` equal to `0x0100`, with no boot rom executed. the declared
post-boot state:

- registers: `A` `0x01`, `F` `0xb0` (so `Z`, `H`, `C` set, `N`
  clear), `B` `0x00`, `C` `0x13`, `D` `0x00`, `E` `0xd8`,
  `H` `0x01`, `L` `0x4d`, `SP` `0xfffe`, `PC` `0x0100`.
- `IME` 0, no pending `EI`, not halted, not stopped. `IE` is 0.
  `IF` low five bits are 1 (vertical blank request pending from the
  boot sequence, harmless while `IE` is 0; it reads back as
  `0xe1`).
- io registers hold the values in the table below. these are
  read-back values including unused bits; the subsystem sections
  define the stored bits and read masks that produce them.
- video ram, work ram, oam, and high ram are all zero. cartridge
  ram is as supplied or zero (see persistent storage). audio wave
  ram is zero. declared deviation: the real boot sequence leaves
  logo tile data in video ram, a nonzero wave pattern, and other
  residue; programs are expected to initialize what they use, and
  the accuracy declaration names boot residue as not reproduced.
- the picture processor is at scanline 0, dot 0, mode 2, lcd on,
  window line counter 0, no stat interrupt line asserted.
- the internal divider counter is `0xab00`, so `DIV` reads `0xab`.
  declared choice: the real divider phase at handover depends on
  boot duration; fixing it makes replay exact, and programs that
  read `DIV` for entropy get a deterministic sequence.
- the audio frame sequencer is at step 0 and its divider phase is
  aligned to the divider counter above. all four audio channels
  are inactive; the audio registers hold the table values. declared
  deviation: hardware hands over with channel 1 still sounding the
  boot chime and `NR52` reading `0xf1`; this core starts silent
  with `NR52` reading `0xf0`.
- quantum index 0, last input frame all buttons released, no fault.
- registers and memory are never randomized at power-on. power
  cycle is the shell recreating the instance; there is no reset
  operation and no reset input on this machine.

post-boot io read-back values (addresses not listed read `0xff`):

| address | register | value | | address | register | value |
| --- | --- | --- | --- | --- | --- | --- |
| `0xff00` | joypad | `0xcf` | | `0xff24` | `NR50` | `0x77` |
| `0xff01` | serial data | `0x00` | | `0xff25` | `NR51` | `0xf3` |
| `0xff02` | serial control | `0x7e` | | `0xff26` | `NR52` | `0xf0` |
| `0xff04` | divider | `0xab` | | `0xff30`–`0xff3f` | wave ram | `0x00` |
| `0xff05` | timer counter | `0x00` | | `0xff40` | lcd control | `0x91` |
| `0xff06` | timer modulo | `0x00` | | `0xff41` | lcd status | `0x86` |
| `0xff07` | timer control | `0xf8` | | `0xff42` | scroll y | `0x00` |
| `0xff0f` | interrupt flag | `0xe1` | | `0xff43` | scroll x | `0x00` |
| `0xff10` | `NR10` | `0x80` | | `0xff44` | current line | `0x00` |
| `0xff11` | `NR11` | `0xbf` | | `0xff45` | line compare | `0x00` |
| `0xff12` | `NR12` | `0xf3` | | `0xff46` | dma | `0xff` |
| `0xff13` | `NR13` | `0xff` | | `0xff47` | bg palette | `0xfc` |
| `0xff14` | `NR14` | `0xbf` | | `0xff48` | object palette 0 | `0xff` |
| `0xff16` | `NR21` | `0x3f` | | `0xff49` | object palette 1 | `0xff` |
| `0xff17` | `NR22` | `0x00` | | `0xff4a` | window y | `0x00` |
| `0xff18` | `NR23` | `0xff` | | `0xff4b` | window x | `0x00` |
| `0xff19` | `NR24` | `0xbf` | | `0xffff` | interrupt enable | `0x00` |
| `0xff1a` | `NR30` | `0x7f` | | | | |
| `0xff1b` | `NR31` | `0xff` | | | | |
| `0xff1c` | `NR32` | `0x9f` | | | | |
| `0xff1d` | `NR33` | `0xff` | | | | |
| `0xff1e` | `NR34` | `0xbf` | | | | |
| `0xff20` | `NR41` | `0xff` | | | | |
| `0xff21` | `NR42` | `0x00` | | | | |
| `0xff22` | `NR43` | `0x00` | | | | |
| `0xff23` | `NR44` | `0xbf` | | | | |

## timers

one free-running 16-bit divider counter increments every T-cycle.
several visible behaviors are taps on this counter, which is why
the counter itself, not just its visible byte, is machine state.

- `DIV` (`0xff04`) reads the high byte of the counter, so it
  increments at 16,384 per second (every 256 T-cycles). writing any
  value to `DIV` resets the whole counter to zero. `STOP` also
  resets it, as specified earlier.
- the programmable timer: `TIMA` (`0xff05`) is the counter, `TMA`
  (`0xff06`) the reload value, `TAC` (`0xff07`) the control: bit 2
  enables the timer, bits 1–0 select which divider counter bit
  drives it. `TAC` reads back with the high five bits set
  (`0xf8` or-ed with the stored three bits).
- drive rule: `TIMA` increments on the falling edge of the signal
  formed by (timer enabled) and (selected divider bit). the
  selected bit and resulting rate:

  | `TAC` bits 1–0 | divider bit | `TIMA` rate |
  | --- | --- | --- |
  | `00` | bit 9 | 4,096 per second |
  | `01` | bit 3 | 262,144 per second |
  | `10` | bit 5 | 65,536 per second |
  | `11` | bit 7 | 16,384 per second |

- falling-edge consequences, all required behavior: writing `DIV`
  (or executing `STOP`) while the selected bit is high and the
  timer is enabled causes an immediate `TIMA` increment, because
  the signal falls. writing `TAC` to disable the timer, or to
  select a bit that is currently low while the previously selected
  signal was high, likewise causes an immediate increment. an
  implementation that models the signal and its edges gets these
  for free; one that schedules increments by period must reproduce
  them explicitly, and fixtures will check.
- overflow: when `TIMA` increments past `0xff`, it becomes `0x00`
  and stays there for 4 T-cycles; then it is reloaded from `TMA`
  and interrupt flag bit 2 is set. during those 4 T-cycles,
  `TIMA` reads `0x00`. writing `TIMA` during that window cancels
  the pending reload and interrupt (the written value stands).
  writing `TMA` during that window changes the value about to be
  reloaded. the pending-overflow state and its remaining delay are
  machine state.
- `TIMA` and `TMA` are ordinary read/write bytes outside the
  overflow window. writing `TIMA` at other times simply sets it;
  the divider phase is unaffected, so the next increment arrives on
  the divider's schedule, not a fixed delay after the write.

## serial port (no link partner)

- `SB` (`0xff01`) is the transfer byte. `SC` (`0xff02`) is control:
  bit 7 starts a transfer when written as 1, bit 0 selects the
  clock (1 internal, 0 external). bits 6–1 read back as 1, so `SC`
  reads `0x7e` or-ed with bits 7 and 0 as stored.
- with the internal clock selected and bit 7 written as 1, a
  transfer runs at 8,192 bits per second: one bit every 512
  T-cycles, eight bits total, 4,096 T-cycles. bits shift out of
  `SB` most-significant first; with nothing connected, ones shift
  in, so at completion `SB` is `0xff`, bit 7 of `SC` clears, and
  interrupt flag bit 3 is set. reading `SB` mid-transfer returns
  the partially shifted value as of the last completed bit; the
  shift progress and bit phase are machine state.
- with the external clock selected, no clock ever arrives in this
  slice: the transfer never completes, bit 7 stays set, `SB` is
  unchanged, and no interrupt is raised. writing bit 7 as 0
  cancels a pending or running transfer without an interrupt.
- writing `SB` during a transfer replaces the byte being shifted;
  the remaining bits shift from the new value. declared
  simplification of a behavior programs must not rely on.
- the core declares no link capability in this slice. when link
  play arrives it is a new declared capability with its own
  transport semantics, not a silent change to this section.

## joypad

- the declared input subset is exactly: d-pad up, down, left,
  right; buttons `A`, `B`, `start`, `select`. one down/up bit each,
  eight bits per input frame, one frame per quantum. mapping the
  platform base pad onto these (d-pad to d-pad, two of the eight
  face buttons to `A` and `B`, start to start, select to select,
  the other six face buttons unserved) is the shell/control-surface
  layer's job, done before the input frame exists, so replay and
  netplay carry only these eight bits.
- opposite d-pad directions may both be down in a frame; the core
  reports them as supplied and does not sanitize. whether the shell
  prevents it is a shell choice, declared there.
- the joypad register (`0xff00`): bits 5 and 4 are group selects
  written by the program, active low: bit 5 clear selects the
  button group, bit 4 clear selects the d-pad group. bits 3–0 read
  the selected group's lines, active low (0 means pressed): for the
  d-pad group, bit 3 down, bit 2 up, bit 1 left, bit 0 right; for
  the button group, bit 3 start, bit 2 select, bit 1 `B`, bit 0
  `A`. if both groups are selected, bits 3–0 are the bitwise and of
  the two groups' lines. if neither is selected, bits 3–0 read all
  ones. bits 7–6 read as 1. writes affect only bits 5–4.
- interrupt: when any of bits 3–0 as read transitions from 1 to 0 —
  because a button in a selected group was pressed, or because the
  program selected a group in which a button is already pressed —
  interrupt flag bit 4 is set. the previous read value of bits 3–0
  is machine state for edge detection.
- because input changes only at quantum boundaries, a press edge is
  observed at the first boundary where the new frame applies,
  against whatever group selection the program has in effect then.

## picture processor

the display is 160 pixels wide and 144 tall, four shades. the core
emits shade indices 0 (lightest) to 3 (darkest) after palette
mapping; actual colors, scaling, and any persistence effect are
shell rendering choices and must not feed back into execution.
origin is top-left, x rightward, y downward.

### registers

- `LCDC` (`0xff40`), lcd control, read/write, all bits stored:
  - bit 7: lcd enable. see lcd off below.
  - bit 6: window tile map select: 0 means `0x9800`, 1 means
    `0x9c00`.
  - bit 5: window enable.
  - bit 4: background/window tile data select: 1 means tile data
    at `0x8000` with unsigned tile indices; 0 means tile data at
    `0x8800` with signed tile indices (index byte read as a signed
    value from -128 to 127, tile 0 at `0x9000`).
  - bit 3: background tile map select: 0 means `0x9800`, 1 means
    `0x9c00`.
  - bit 2: sprite size: 0 means 8 by 8, 1 means 8 by 16.
  - bit 1: sprite enable.
  - bit 0: background/window enable. on DMG, clearing it forces the
    background and window to shade 0 (white) and disables the
    window regardless of bit 5; sprites are unaffected.
- `STAT` (`0xff41`), lcd status: bits 6–3 are interrupt enables
  (bit 6 line-compare, bit 5 mode 2, bit 4 mode 1, bit 3 mode 0),
  written by the program; bit 2 is the line-compare coincidence
  flag (current line equals `LYC`), read-only; bits 1–0 are the
  current mode, read-only; bit 7 reads as 1. writes affect only
  bits 6–3.
- `SCY` (`0xff42`) and `SCX` (`0xff43`): background scroll offsets.
  the background is a 256 by 256 pixel wrapping plane; screen pixel
  (x, y) shows background pixel ((x + `SCX`) modulo 256,
  (y + `SCY`) modulo 256) before window and sprite overlay.
- `LY` (`0xff44`): current scanline, 0 to 153, read-only; writes
  are ignored. lines 0–143 are visible, 144–153 are vertical blank.
- `LYC` (`0xff45`): line compare value, read/write.
- `BGP` (`0xff47`), `OBP0` (`0xff48`), `OBP1` (`0xff49`): palettes.
  each maps the four 2-bit color indices to shades: bits 1–0 for
  color 0, bits 3–2 for color 1, bits 5–4 for color 2, bits 7–6
  for color 3. `BGP` applies to background and window; `OBP0` and
  `OBP1` apply to sprites by their attribute bit. sprite color 0 is
  transparent regardless of palette. all palette registers are
  readable and writable at any time, including mid-frame; a write
  affects scanlines rendered after it (see rendering timing).
- `WY` (`0xff4a`) and `WX` (`0xff4b`): window position. the window
  is a second background-like plane drawn over the background,
  starting at screen position (`WX` minus 7, `WY`). see window
  rules below.

### modes and timing

with the lcd on, each scanline takes 456 T-cycles and the frame is
154 lines:

- visible lines (0–143): mode 2 (oam scan) for the first 80
  T-cycles, then mode 3 (drawing) for 172 plus (`SCX` modulo 8)
  T-cycles, then mode 0 (horizontal blank) for the remainder of
  the 456. the `SCX` term is the fine-scroll discard: the first
  `SCX` modulo 8 background pixels are fetched and thrown away,
  lengthening drawing. declared simplification: on hardware,
  sprites fetched during drawing and window activation also
  lengthen mode 3 by amounts that depend on sprite positions and
  fetch alignment; this core does not model those extensions, so
  mode 3 can end, and mode 0 begin, earlier than hardware on
  sprite-heavy lines. the accuracy declaration caps picture timing
  accordingly. the total line length is always 456 regardless.
- vertical blank lines (144–153): mode 1 for the whole line.
  entering line 144 sets interrupt flag bit 0 (vertical blank).
- `LY` increments at each line boundary and wraps from 153 to 0.
  the coincidence flag (`STAT` bit 2) is set exactly when `LY`
  equals `LYC`, evaluated whenever either changes.
- stat interrupt: an internal stat line is the or of four enabled
  conditions: (mode 0 and `STAT` bit 3), (mode 1 and bit 4),
  (mode 2 and bit 5), (coincidence and bit 6). when the stat line
  transitions from low to high, interrupt flag bit 1 is set.
  because it is one combined line, a condition that becomes true
  while another enabled condition already holds the line high does
  not raise a new interrupt (the so-called stat blocking behavior,
  which falls out of the combined-line model). the previous stat
  line level is machine state. declared simplification: the exact
  T-cycle at which mode conditions assert and release relative to
  `LY` changes has hardware quirks (mode 2 condition asserting
  slightly before the line increments, coincidence evaluation
  glitches when `LYC` is written mid-line, and similar); this core
  evaluates the line from the mode, `LY`, and `LYC` values as
  defined here at each subsystem step, and the accuracy declaration
  names sub-line stat timing as approximate.
- cpu access blocks follow the mode: video ram is blocked in mode
  3, oam in modes 2 and 3, as stated in the memory map. palette,
  scroll, and control registers are never blocked.

### lcd off and on

- writing `LCDC` with bit 7 clear turns the lcd off: `LY` becomes
  0, the mode becomes 0, the coincidence flag is re-evaluated
  against `LY` 0, video ram and oam become fully accessible, and
  the emitted frame is uniformly shade 0. picture timing stops
  advancing lines; the quantum still elapses its full 70,224
  T-cycles for every other subsystem, and the quantum boundary is
  where it would have been had the lcd stayed on, so toggling the
  lcd does not change quantum alignment. declared simplification:
  hardware requires the lcd be turned off only during vertical
  blank and can be damaged otherwise; this core accepts the write
  at any time with the behavior above.
- writing bit 7 set turns the lcd back on starting at line 0,
  mode 2, dot 0 of a fresh frame, with the window line counter
  reset. if this happens mid-quantum, lines advance from there and
  the quantum boundary still falls at its fixed point, so the
  first frame after re-enable may be partial at the quantum edge;
  the emitted frame for that quantum contains whatever lines were
  rendered, with unrendered lines shade 0. programs that toggle
  the lcd per frame must synchronize to vertical blank themselves,
  as on hardware.
- while the lcd is off, no vertical blank or stat mode interrupts
  are generated by picture timing (the coincidence condition can
  still hold the stat line if enabled, since `LY` is 0).

### rendering a scanline

the pixels of a visible scanline are fixed at the moment mode 3 for
that line begins, using the register, video ram, oam, and palette
values as of that moment. declared simplification: hardware fetches
tiles and sprites progressively across the line, so mid-line
register writes (a common raster effect) take effect partway across
the line; here a write during mode 3 of a line affects the next
line, and a write during mode 0 or 2 affects the upcoming line.
per-line effects (scroll splits, palette splits between lines)
therefore work; within-line splits do not. the accuracy
declaration names this.

background and window pixels:

- tile maps are 32 by 32 tile indices, one byte each, row-major,
  at `0x9800` or `0x9c00` per the select bits. each tile is 8 by 8
  pixels, 16 bytes: for each of the 8 rows, a low bitplane byte
  then a high bitplane byte; pixel color index is (high bit shifted
  left 1) or low bit, most significant bit leftmost.
- background: for screen line y, background row is (y + `SCY`)
  modulo 256; the tile row is that divided by 8, the row within
  the tile is that modulo 8; columns likewise with `SCX`. tile
  indices come from the background map; tile data addressing
  follows `LCDC` bit 4.
- window: if `LCDC` bits 5 and 0 are both set, `WY` is at most the
  current line, and `WX` is at most 166, then screen pixels with
  x at least (`WX` minus 7) show the window plane instead of the
  background. `WX` values 0 to 6 place the window's left edge off
  screen, so the window covers the whole line but its first
  (7 minus `WX`) pixel columns are cut off. declared
  simplification: `WX` equal to 0 has additional hardware glitches;
  here it behaves as the plain rule above. window pixels come from
  the window tile map with the same tile data addressing as the
  background, scrolled by neither `SCX` nor `SCY`: the window row
  shown is the internal window line counter, which starts at 0 each
  frame and increments by 1 after each line on which the window
  was actually drawn (any pixel). if the window is disabled for
  some lines mid-frame and re-enabled, the counter resumes where
  it left off, it does not restart. the window column for screen
  x is x minus (`WX` minus 7).
- if `LCDC` bit 0 is clear, background and window pixels are color
  index 0 before palette mapping, which through `BGP` is whatever
  shade `BGP` assigns to color 0 — on hardware the forced shade is
  white regardless of `BGP` bits 1–0. declared rule for this core:
  the forced pixel is shade 0 directly, bypassing `BGP`. sprite
  priority comparison below treats the background color index as 0
  in this case.

sprites (objects):

- oam holds 40 entries of 4 bytes: y position, x position, tile
  index, attributes. screen position is (x minus 8, y minus 16) for
  the sprite's top-left pixel. a sprite with x equal to 0 or at
  least 168, or y equal to 0 or at least 160, is off screen
  (in 8 by 16 mode y equal to 0 hides both halves, since the
  sprite spans screen rows -16 to -1); partially off-screen sprites are
  clipped per pixel.
- attributes: bit 7 priority (0 sprite over background, 1 sprite
  behind background colors 1–3), bit 6 vertical flip, bit 5
  horizontal flip, bit 4 palette select (`OBP0` or `OBP1`). bits
  3–0 are unused on DMG and stored as written.
- tile data for sprites always comes from `0x8000` with unsigned
  indices, regardless of `LCDC` bit 4. in 8 by 16 mode the tile
  index's low bit is ignored: the top half is tile (index and
  `0xfe`), the bottom half is that plus 1, and vertical flip
  exchanges the halves as well as flipping rows within them.
- per line, at most 10 sprites are drawn: the first 10 entries in
  oam order whose vertical span covers the line, whether or not
  they are horizontally on screen. the rest are skipped for that
  line.
- among drawn sprites covering a pixel with a non-transparent
  (nonzero color index) pixel, the winner is the one with the
  smallest x position value; ties go to the earlier oam entry.
  declared note: this x-priority rule is DMG behavior; color
  hardware uses oam order only, which is one more reason color
  claims are out of scope.
- the winning sprite pixel replaces the background pixel unless
  its priority bit is set and the background color index (before
  palette) is 1, 2, or 3, in which case the background shows.
  background color 0 never covers a sprite. the sprite pixel's
  shade comes from its palette; the background pixel's shade from
  `BGP`.
- if `LCDC` bit 1 is clear, no sprites are drawn. sprite drawing
  does not affect the window line counter or any register.

## oam dma

- writing a value `v` to the dma register (`0xff46`) starts a
  transfer copying 160 bytes from addresses `v` shifted left 8
  through that plus 159 into oam (`0xfe00`–`0xfe9f`), one byte per
  M-cycle, 160 M-cycles (640 T-cycles) total. the register reads
  back the last value written.
- during the transfer, the cpu can access only high ram
  (`0xff80`–`0xfffe`) and the interrupt enable register; reads from
  anywhere else return `0xff`, writes anywhere else are ignored,
  including further dma register writes being the one exception
  below. instruction fetch is subject to the same rule, which is
  why wait loops live in high ram. declared simplification:
  hardware has a one-to-two M-cycle startup delay and bus-conflict
  values on some reads; here the transfer starts with the M-cycle
  after the write completes, byte i lands in oam at the end of
  M-cycle i of the transfer, and blocked reads are uniformly
  `0xff`.
- writing the dma register during an active transfer restarts the
  transfer from the new source with a full 160 bytes. declared
  simplification of the hardware restart timing.
- source addresses go through the memory map as reads: a source in
  rom, ram, echo, or io copies whatever those reads return at the
  moment each byte is transferred, including io side effects being
  absent (reads of io registers during dma return their values;
  the dma engine's reads do not trigger the cpu access blocks for
  video ram and oam — declared simplification, as source regions
  in video ram during mode 3 are a corner programs must not rely
  on). a source value above `0xdf` wraps into the echo/work ram
  mirror behavior of its address range as ordinary reads would;
  the conventional sources are rom and work ram.
- dma state — active flag, source base, next byte index — is
  machine state. a snapshot at a quantum boundary can legitimately
  catch a transfer in flight, since 640 T-cycles need not align
  with the boundary.

## audio processor

four channels mixed to stereo: channel 1 square wave with frequency
sweep, channel 2 square wave, channel 3 programmable wave, channel
4 noise. this section specifies register behavior and channel
behavior completely, and sample generation expectations; it does
not claim sample-exact analog reproduction, and the accuracy
declaration must say so.

### register map and read masks

registers live at `0xff10`–`0xff26`, wave ram at `0xff30`–`0xff3f`.
several registers are write-only or partially readable; the read
mask column gives the bits that read as stored, with all other bits
reading as 1. writing a register stores the full byte for the
fields it controls, regardless of the read mask.

| address | name | channel | read mask | fields |
| --- | --- | --- | --- | --- |
| `0xff10` | `NR10` | 1 | `0x80` | sweep: bits 6–4 period, bit 3 negate, bits 2–0 shift |
| `0xff11` | `NR11` | 1 | `0xc0` | bits 7–6 duty, bits 5–0 length load |
| `0xff12` | `NR12` | 1 | `0xff` | bits 7–4 initial volume, bit 3 envelope direction (1 up), bits 2–0 envelope period |
| `0xff13` | `NR13` | 1 | `0x00` | frequency low 8 bits (write-only) |
| `0xff14` | `NR14` | 1 | `0x40` | bit 7 trigger, bit 6 length enable, bits 2–0 frequency high 3 bits |
| `0xff16` | `NR21` | 2 | `0xc0` | as `NR11` |
| `0xff17` | `NR22` | 2 | `0xff` | as `NR12` |
| `0xff18` | `NR23` | 2 | `0x00` | frequency low (write-only) |
| `0xff19` | `NR24` | 2 | `0x40` | as `NR14` |
| `0xff1a` | `NR30` | 3 | `0x80` | bit 7 dac enable |
| `0xff1b` | `NR31` | 3 | `0x00` | length load, 8 bits (write-only) |
| `0xff1c` | `NR32` | 3 | `0x60` | bits 6–5 output level |
| `0xff1d` | `NR33` | 3 | `0x00` | frequency low (write-only) |
| `0xff1e` | `NR34` | 3 | `0x40` | as `NR14` |
| `0xff20` | `NR41` | 4 | `0x00` | bits 5–0 length load (write-only) |
| `0xff21` | `NR42` | 4 | `0xff` | as `NR12` |
| `0xff22` | `NR43` | 4 | `0xff` | bits 7–4 clock shift, bit 3 width mode, bits 2–0 divisor code |
| `0xff23` | `NR44` | 4 | `0x40` | bit 7 trigger, bit 6 length enable |
| `0xff24` | `NR50` | master | `0xff` | bit 7 vin left, bits 6–4 left volume, bit 3 vin right, bits 2–0 right volume |
| `0xff25` | `NR51` | master | `0xff` | bits 7–4 channel 4–1 to left, bits 3–0 channel 4–1 to right |
| `0xff26` | `NR52` | master | special | bit 7 power, bits 3–0 channel active status (read-only), bits 6–4 read as 1 |

addresses `0xff15`, `0xff1f`, and `0xff27`–`0xff2f` are unassigned:
read `0xff`, writes ignored.

### power and dac rules

- writing `NR52` bit 7 as 0 powers the audio processor off: all
  channels become inactive, and all registers `NR10`–`NR51` are
  cleared to zero and ignore writes while powered off, except
  length load fields (`NR11`, `NR21`, `NR31`, `NR41` length bits),
  which remain writable on DMG. wave ram remains readable and
  writable. writing bit 7 as 1 powers on with registers as they
  stand (cleared, plus any length loads written while off) and the
  frame sequencer reset to step 0. declared simplification:
  hardware length-counter behavior across power-off has further
  quirks; here length counters keep their values across power
  cycling but channels stay inactive until triggered.
- each channel has a dac. for channels 1, 2, and 4 the dac is on
  exactly when the top five bits of the envelope register
  (`NR12`/`NR22`/`NR42`) are nonzero. for channel 3 the dac is
  `NR30` bit 7. turning a channel's dac off immediately makes the
  channel inactive. triggering a channel whose dac is off does not
  activate it.
- `NR52` bits 3–0 read 1 exactly for channels that are currently
  active (triggered, dac on, length counter not expired, not
  disabled by sweep overflow). this is the main program-visible
  audio state and fixtures will check it.

### frame sequencer

a 512-per-second sequencer, driven from bit 4 of the divider
counter (falling edge), cycles through 8 steps. because it taps
the divider, writing `DIV` shifts its phase, as on hardware.
step actions:

- steps 0, 2, 4, 6: clock length counters (256 per second).
- steps 2 and 6: also clock channel 1 sweep (128 per second).
- step 7: clock volume envelopes (64 per second).
- steps 1, 3, 5: nothing.

declared simplification: the exact step the sequencer is on
relative to a trigger, and the extra length clock that hardware
produces when a length-enable bit is set during the half of the
sequencer cycle where length is not clocked, are modeled only as
follows: enabling length (writing `NRx4` with bit 6 set where it
was clear) while the next sequencer step is an odd step clocks
that channel's length counter once immediately. other
trigger/sequencer phase interactions are not modeled and are
capped in the accuracy declaration.

### length counters and envelopes

- each channel has a length counter. writing the length load field
  sets the counter to (64 minus the loaded value) for channels 1,
  2, 4, or (256 minus the loaded value) for channel 3. the load
  takes effect immediately, triggered or not.
- when length is enabled (`NRx4` bit 6) and the sequencer clocks
  length, the counter decrements if above zero; reaching zero
  makes the channel inactive. with length disabled, the counter
  does not decrement and the channel plays indefinitely.
- trigger (writing `NRx4` with bit 7 set): if the length counter
  is zero it is reloaded to the maximum (64 or 256), reduced by
  one if length is enabled and the next sequencer step is odd, per
  the simplification above. the channel becomes active if its dac
  is on. channel-specific trigger effects are below.
- envelopes (channels 1, 2, 4): the channel has a current volume
  (0–15) and an envelope timer. on trigger, current volume becomes
  the initial volume from the envelope register and the timer is
  loaded with the envelope period (period 0 behaves as 8 for the
  timer, but an envelope period of 0 disables envelope changes).
  at each envelope clock, if the period is nonzero, the timer
  decrements; on reaching zero it reloads with the period and the
  volume steps by 1 in the direction bit's sense, clamped to
  0–15 (stepping past either end leaves it at the end value).

### channel 1: square with sweep

- waveform: a square wave with duty cycle from `NR11` bits 7–6:
  0 = 12.5 percent, 1 = 25 percent, 2 = 50 percent, 3 = 75
  percent. the duty patterns over an 8-step cycle, 1 meaning high:
  duty 0: `00000001`; duty 1: `10000001`; duty 2: `10000111`;
  duty 3: `01111110`. the phase position within the 8 steps is
  machine state; triggering does not reset it (declared rule;
  hardware does not reset it either).
- frequency: an 11-bit value `f` from `NR13` and `NR14` bits 2–0.
  the channel timer period is (2048 minus `f`) times 4 T-cycles,
  at whose expiry the duty position advances by one step. the
  audible frequency is 131,072 divided by (2048 minus `f`) hertz.
  writing the frequency registers changes the period from the next
  timer reload; the current countdown is not restarted. declared
  simplification of the hardware timer reload behavior.
- output amplitude is the current envelope volume when the duty
  step is high, else 0, when the channel is active and its dac is
  on; otherwise 0.
- sweep: on trigger, a shadow copy of the frequency is loaded, the
  sweep timer is loaded with the sweep period (0 behaves as 8),
  and sweeping is enabled if the period or the shift is nonzero;
  if the shift is nonzero, one sweep calculation is performed
  immediately (for the overflow check below) without writing the
  result back. at each sweep clock, if sweeping is enabled and
  the period is nonzero, the timer decrements; on reaching zero
  it reloads with the period and, if the shift is nonzero, a new
  frequency is calculated: shadow plus or minus (shadow shifted
  right by the shift amount), minus when the negate bit is set.
  if the result exceeds 2047, the channel becomes inactive.
  otherwise, if the shift is nonzero, the result becomes both the
  shadow and the channel frequency (visible in the period, and in
  the frequency registers' stored value though they are not
  readable), and the calculation is performed once more purely as
  an overflow check, disabling the channel if that exceeds 2047.
- sweep corner, required: if a calculation with the negate bit set
  has ever been performed since the last trigger, then clearing
  the negate bit by writing `NR10` immediately makes the channel
  inactive. the "negate used" flag is machine state, cleared on
  trigger.

### channel 2: square

identical to channel 1 without sweep: duty, frequency, envelope,
length, dac, and trigger behave as above, using `NR21`–`NR24`.

### channel 3: wave

- wave ram (`0xff30`–`0xff3f`) holds 32 samples of 4 bits each,
  high nibble first: sample 0 is the high nibble of `0xff30`,
  sample 31 the low nibble of `0xff3f`. wave ram is readable and
  writable at any time in this core. declared simplification:
  hardware restricts access while channel 3 is playing and can
  corrupt wave ram on retrigger; neither is modeled.
- the channel steps through the 32 samples in order, one step
  every (2048 minus `f`) times 2 T-cycles, where `f` is the 11-bit
  frequency from `NR33`/`NR34`. audible frequency is 65,536
  divided by (2048 minus `f`) hertz. the sample position is
  machine state; on trigger it resets so the next step outputs
  sample 0. declared simplification of the hardware trigger
  position behavior.
- output level from `NR32` bits 6–5: 0 mutes the channel (output
  0), 1 outputs the sample as-is, 2 outputs the sample shifted
  right by 1, 3 outputs it shifted right by 2. output is 0 when
  the channel is inactive or its dac is off.

### channel 4: noise

- a linear feedback shift register (lfsr) of 15 bits, all ones on
  trigger. the channel timer period is the divisor times 2 raised
  to the clock shift (`NR43` bits 7–4), in T-cycles, where the
  divisor comes from `NR43` bits 2–0: codes 0–7 give 8, 16, 32,
  48, 64, 80, 96, 112. at each timer expiry the lfsr shifts right
  by one and the exclusive-or of the two bits shifted out (old
  bits 0 and 1) enters at bit 14; in width mode (`NR43` bit 3
  set) that same result also enters at bit 6, making the sequence
  effectively 7 bits long.
- output amplitude is the current envelope volume when bit 0 of
  the lfsr is 0, else 0, when active with dac on; otherwise 0.
  envelope, length, dac, and trigger behave as channel 2, using
  `NR41`, `NR42`, `NR44`. clock shift values 14 and 15 produce
  periods so long the channel is effectively silent or stuck;
  they are accepted as written, with the period formula above.

### mixing and sample generation expectations

- each channel produces an amplitude from 0 to 15. a channel whose
  dac is off contributes 0 and is inactive. a channel whose dac is
  on but which is inactive (length expired, sweep disabled)
  contributes 0 in this core. declared simplification: hardware
  dacs hold a dc level; no dc offset, high-pass filtering, or
  analog behavior is modeled unless the implementer declares a
  filter, in which case the filter state joins the snapshot state
  under a bumped schema version.
- panning and master volume: `NR51` routes each channel to the
  left output, the right output, both, or neither. each side sums
  its routed channel amplitudes (maximum 60), scales by
  (side volume plus 1) divided by 8, where side volume is the
  `NR50` field for that side, and normalizes to the range -1 to 1
  by dividing by 60 and mapping amplitude 0 to -1 only if the
  implementer declares a bipolar mapping; the recommended mapping
  is unipolar-to-bipolar centered: sample equals (sum divided by
  60, times volume scale) times 2 minus 1 when any routed dac is
  on, and exactly 0 when no dac on that side is on or power is
  off. the vin bits of `NR50` have no source on DMG and are
  ignored. whatever mapping is chosen is implementer choice, must
  declare in manifest, must be a deterministic function of channel
  amplitudes and registers, and must produce silence (all-zero
  samples) when power is off.
- sample rate is implementer choice, must declare in manifest as
  output metadata; the recommendation is 48,000 samples per second
  stereo. one quantum is 70,224 T-cycles, which is not a whole
  number of samples at any standard rate, so the core carries a
  fractional sample accumulator: samples are emitted for the
  quantum at the declared rate with the remainder carried to the
  next quantum, the accumulator is machine state, and the total
  samples emitted over any number of quanta is the floor of
  (quanta times 70,224 times rate divided by 4,194,304), within
  one sample of any equivalent deterministic scheme the implementer
  declares. channel amplitudes are sampled at the T-cycle each
  output sample falls on; no interpolation is required, and any
  resampling filter beyond point sampling is implementer choice,
  must declare, with its state in the snapshot.
- measurable expectations, which fixtures and accuracy evidence
  check: a triggered square channel at a known frequency produces
  a periodic sample block at that frequency within one percent;
  duty settings produce the declared high fractions; envelope and
  length behavior change amplitude and `NR52` status on the
  sequencer schedule; panning and master volume scale the two
  sides independently; power off yields silence and cleared
  registers.

## faults and edge cases

- the only execution fault is executing one of the eleven invalid
  opcode bytes. fault behavior: the faulting instruction has no
  effects, `PC` remains pointing at it, the machine records the
  fault code `invalid_opcode`, the faulting `PC`, and the opcode
  byte, and from then on the machine is frozen: quanta still
  advance the quantum index and emit the frozen frame with silent
  audio, but no instructions execute and no subsystem time passes,
  including in the quantum where the fault occurred (time up to the
  faulting instruction within that quantum has passed normally).
  the only exits are power cycle (new instance or reload) and
  restoring a snapshot taken before the fault. this mirrors the
  hardware lockup in an inspectable form and is a declared design
  choice.
- nothing else faults. stack overflow and underflow do not exist:
  `SP` arithmetic wraps modulo 65,536 and stack accesses land
  wherever `SP` points, including rom (writes ignored), io
  (side effects happen), and the interrupt enable register.
  jumps, calls, and returns to any address execute whatever bytes
  are there. reading unmapped or blocked regions returns the
  declared fill values; writing them is ignored or triggers the
  declared register behavior.
- load rejections (unsupported controller, color-only, bad header
  checksum, size mismatch, inconsistent ram declaration, wrong
  persistent-byte size) are not faults: they happen before
  execution, name their reason, and leave any previous machine
  untouched.
- arithmetic corners are as specified per instruction. two worth
  restating because implementations diverge: `POP AF` masks the
  low nibble of `F`; and the half-carry and carry of
  `ADD SP, e8` / `LD HL, SP+e8` come from the unsigned low-byte
  addition, not from the signed result, so adding -1 to a stack
  pointer ending in `0x00` sets both flags while the 16-bit result
  decreases.
- interrupt corners: an interrupt whose bit is set in `IF` but
  clear in `IE` never dispatches and does not wake `HALT`. dispatch
  clears only the winning `IF` bit. an interrupt raised during
  dispatch itself (for example a timer overflow inside the 5
  M-cycles) is pending when the handler starts and dispatches
  after the handler's first instruction if `IME` is re-enabled by
  then, per the ordinary rules.

## complete machine state

this enumeration is the input to the universal state schema: the
schema is this list made machine-readable, versioned together with
this spec. a snapshot is complete for slice 1 when restoring it
into a core with the same declared configuration and continuing
produces exactly the state sequence of never having stopped,
checked by state hash at quantum boundaries. the recommendation is
that slice 1 needs no core-private extension section: everything
below is the whole state, and the completeness declaration says so.
if an implementer adds private state anyway, the snapshot header
must declare it and declare that inter-core restore may lose
fidelity.

### snapshot header and configuration (validated on restore)

these fields travel with the snapshot and must match the restoring
core's configuration, or restore is rejected without mutating the
current machine:

- state schema version, and this behavioral spec version (1).
- cartridge image hash and image size, cartridge type, declared
  ram size, so a snapshot cannot silently restore against a
  different cartridge. the hash algorithm is implementer choice,
  must declare in the state schema.
- input-manifest hash, identifying the declared input subset (the
  eight joypad bits) the session was recorded with.
- declared audio sample rate and sample mapping identifier, since
  emitted samples are part of continuation equality.
- core identity and version, and a completeness declaration
  (complete, or complete plus labeled private extension).
- timestamp. informational only: excluded from state equality and
  from the state hash, and never an input to execution.

### mutable machine state (the snapshot body)

every field below is required. ranges are part of the schema; a
snapshot with an out-of-range field is rejected without mutation.
unused bits of stored register values are canonically zero unless a
field says otherwise, so equal states encode byte-identically.

cpu and interrupts:

| field | range / shape | notes |
| --- | --- | --- |
| loaded flag | boolean | whether a cartridge image has been loaded |
| registers `A`, `B`, `C`, `D`, `E`, `H`, `L` | 7 bytes | `F` separate, below |
| flags `Z`, `N`, `H`, `C` | 4 bits | the whole of `F`; low nibble canonically zero |
| `SP`, `PC` | 0 to 65,535 each | |
| `IME` | boolean | |
| pending `EI` | boolean | `IME` rises after the next instruction |
| halted | boolean | cpu suspended in `HALT` |
| halt-bug fetch pending | boolean | canonically false at quantum boundaries; carried for schema completeness |
| stopped | boolean | cpu suspended in `STOP` |
| `IE` stored bits | 5 bits | high bits canonically zero |
| `IF` stored bits | 5 bits | high bits canonically zero; read-back adds `0xe0` |

memory and cartridge:

| field | range / shape | notes |
| --- | --- | --- |
| video ram | 8,192 bytes | |
| work ram | 8,192 bytes | both halves; echo ram is a mirror, not state |
| oam | 160 bytes | |
| high ram | 127 bytes | |
| cartridge ram | 0, 2,048, 8,192, or 32,768 bytes | full contents, all banks; size from header configuration |
| MBC1 ram enabled | boolean | rom-only: canonically false |
| MBC1 low bank bits | 1 to 31 | never zero, per the register rule |
| MBC1 high bank bits | 0 to 3 | |
| MBC1 mode | 0 or 1 | |
| io register stored values | per register | every stored field named in the subsystem sections: joypad selects, serial byte and control bits, timer `TMA`/`TAC` fields, lcd registers, palettes, scroll, window position, dma last value, audio registers; read masks are applied on read, not stored |

timers, serial, joypad:

| field | range / shape | notes |
| --- | --- | --- |
| divider counter | 0 to 65,535 | full counter, not just `DIV`; drives timer edges and the audio sequencer |
| `TIMA` | 0 to 255 | |
| timer overflow pending | boolean plus 0–3 T-cycles remaining | the reload/interrupt delay window |
| serial shift state | active flag, bits remaining 0–8, T-cycle phase within the current bit | canonically inactive with zero bits at rest |
| joypad previous lines | 4 bits | bits 3–0 as last read, for interrupt edges |
| last input frame | 8 bits | the frame supplied for the most recently completed quantum; all-released before the first |

picture and dma:

| field | range / shape | notes |
| --- | --- | --- |
| lcd on | boolean | |
| current line `LY` | 0 to 153 | 0 while lcd off |
| dot within line | 0 to 455 | position in the 456-cycle line; while lcd off, the phase the line would have had, so quantum alignment survives toggling |
| mode | 0 to 3 | derivable from line and dot while lcd on, stored anyway for canonical validation; 0 while off |
| window line counter | 0 to 143 | |
| window drawn this line | boolean | whether the counter increments at line end |
| stat line previous level | boolean | for interrupt edges |
| current frame pixels | 160 by 144 shade indices 0–3 | the frame being built; required because a quantum boundary can fall mid-frame after an lcd toggle, and because the frozen fault frame must restore. packing is implementer choice, must declare in the state schema; padding bits canonically zero |
| dma active | boolean | |
| dma source base | 0 to 255 | the value written to `0xff46` |
| dma next byte index | 0 to 159 | meaningful only while active; canonically 0 otherwise |

audio:

| field | range / shape | notes |
| --- | --- | --- |
| power | boolean | `NR52` bit 7 |
| frame sequencer step | 0 to 7 | phase within the divider is in the divider counter |
| wave ram | 32 samples, 4 bits each | or 16 bytes as stored |
| per channel 1/2: active, dac on (derivable, stored for validation), duty position 0–7, timer countdown in T-cycles, length counter, envelope volume, envelope timer | as ranged in the audio section | frequency and duty and envelope fields are in the stored registers |
| channel 1 additionally: sweep shadow frequency 0–2047, sweep timer, sweep enabled, negate-used flag | | |
| channel 3: active, sample position 0–31, timer countdown, length counter | | |
| channel 4: active, lfsr 15 bits, timer countdown, length counter, envelope volume, envelope timer | | |
| fractional sample accumulator | rational remainder | exact representation implementer choice, must declare; must make emitted sample counts a deterministic function of quantum count |

session and fault:

| field | range / shape | notes |
| --- | --- | --- |
| quantum index | unsigned 64-bit count | quanta completed; increments even while halted, stopped, or faulted |
| fault flag and code | not faulted, or `invalid_opcode` | |
| fault `PC` and opcode | 0 to 65,535, one byte | meaningful only when faulted; canonically 0 otherwise |
| persistent dirty signal | boolean | whether cartridge ram writes await shell pickup; part of continuation because the shell observes it |

execution phase: snapshots are at quantum boundaries, so no
mid-quantum phase field is required in slice 1. a core that
supports mid-quantum snapshots (implementer choice, must declare)
must additionally carry: T-cycles elapsed in the current quantum,
the current input frame, and any in-flight instruction state its
implementation has. a boundary-only core must reject a snapshot
whose phase is not the boundary value if the schema carries one.

### derived and host state (explicitly not machine state)

- the emitted shade frame for a completed quantum, once handed to
  the shell, and shell colors/scaling: host state. (the frame
  being built is machine state, above.)
- audio device buffers, resampling done by the shell, volume
  controls: host state, never fed back into execution.
- wall-clock time, host pacing, physical control mapping, shell
  library data, and where persistent bytes are stored: host state.
- cartridge rom bytes: identified by hash, not state.

### canonical form, equality, and hashing

- canonicalization rules above (zeroed unused bits, zeroed inactive
  fields, zeroed pixel padding) exist so two snapshots of the same
  machine state are byte-identical under a given schema encoding,
  and state equality is field-by-field equality of the mutable
  state under the same configuration.
- the state hash is computed over the canonical encoding of the
  schema version, the cartridge configuration, and the full
  mutable state. it excludes the timestamp and the core
  identity/version, so a second core restoring the same snapshot
  can be checked for identical continuation by hash. the hash
  algorithm and the snapshot binary encoding (field order, integer
  widths and byte order, pixel packing, accumulator representation)
  are implementer choice, must declare in the published state
  schema, and changing either is a schema version bump.
- restore validation, all before any mutation: schema version
  supported, configuration fields match the restoring core and the
  loaded cartridge, every field in range, MBC1 low bank bits
  nonzero, mode consistent with line and dot while the lcd is on.
  any failure rejects the restore and leaves the current machine
  untouched. how errors are surfaced is implementer choice, must
  declare in manifest documentation; the no-mutation behavior is
  fixed.

## manifest declarations this spec requires

the core manifest must declare, at minimum, the following values
from this spec, so behavior is checkable without reading code:

- system Game Boy (DMG), media format cartridge image, supported
  cartridge types `0x00`–`0x03` (rom-only and MBC1), all other
  controllers declared absent, color and Super Game Boy declared
  absent, link cable declared absent in this slice.
- input subset: d-pad, `A`, `B`, `start`, `select`, one 8-bit frame
  per quantum. video output 160 by 144, four shades. audio output
  stereo at the declared sample rate with the declared mapping.
- quantum definition: one frame, 70,224 T-cycles, input sampled
  per quantum, boundary at scanline 0 dot 0.
- persistent-storage handshake present for ram cartridges (bytes
  plus dirty signal), absent for rom-only.
- boot state as specified, with the declared deviations (no boot
  rom, zeroed ram residue, fixed divider phase, silent audio).
- fault model: invalid opcode only, frozen machine, no partial
  effects.
- state schema version, snapshot completeness, hash algorithm, and
  whether mid-quantum snapshots are supported.
- accuracy declaration, per area, with evidence, per the next
  section. the derived tier follows the platform spec's
  weakest-area rule; this spec does not assign the tier.

## accuracy areas

each area below is measurable: a hand-authored fixture or an
observable assertion can check it, and known failures cap the area.
the implementer declares per area what the evidence shows; this
spec defines the areas and the ceilings the declared
simplifications impose.

| area | what is measured | ceiling from this spec |
| --- | --- | --- |
| cpu semantics | register, flag, memory, and `PC` outcomes of every instruction, including `DAA`, the halt bug, `EI` delay, and invalid-opcode fault | exact as specified; no ceiling below test-verified if fixtures cover the set |
| cpu timing | M-cycles per instruction, interrupt dispatch, frame total | totals exact; sub-instruction access timing not modeled, so cycle-verified claims must be scoped to instruction totals |
| interrupts | priority, dispatch, `IF`/`IE` behavior, halt/stop wake | exact at instruction granularity |
| timers | divider, `TIMA` rates, falling-edge increments, overflow window | exact as specified, including edge cases |
| serial | internal-clock transfer timing and result, external-clock stall | exact for the unconnected port; link behavior absent, declared |
| joypad | register reads for both groups, interrupt edges | exact given quantum-sampled input; sub-frame input timing absent by design |
| picture rendering | per-scanline pixels for background, window, sprites, palettes, priority, the 10-sprite limit | exact at scanline granularity; within-line raster effects not reproduced |
| picture timing | mode durations, `LY` progression, stat and vertical blank interrupts, access blocks | mode 3 length approximate on sprite-heavy lines (no sprite fetch extension); sub-line stat assertion timing approximate |
| dma | transfer contents, duration, cpu contention, restart | contents and duration exact; startup delay and bus-conflict values simplified |
| audio registers | read masks, power behavior, dac rules, `NR52` status, length/envelope/sweep schedules | exact as specified except the named sequencer-phase simplifications |
| audio output | frequencies, duty fractions, panning, master volume, silence when off | behavioral, not sample-exact analog; no dc/high-pass modeling unless declared |
| cartridge | MBC1 banking modes, bank masking, ram enable/banks, persistent handshake, load rejections | exact as specified; 2-kilobyte ram mirroring is a declared choice |
| boot state | register and io values at `0x0100`, first frame | declared values exact; boot residue and chime not reproduced |

## open choices left to the implementer

each item below is marked implementer choice, must declare in
manifest (or in the published state schema, where noted).
everything not listed here is fixed by this spec; an implementer
question about anything else is a spec defect to be returned
through the reader as a logged spec revision.

1. implementer choice, must declare in manifest: audio sample rate
   (48,000 recommended), the amplitude-to-sample mapping within
   the constraints in the audio section, and any resampling filter
   beyond point sampling, with filter state added to the snapshot.
2. implementer choice, must declare in the state schema: snapshot
   binary encoding, field order, pixel packing, fault code
   encoding, cartridge hash algorithm, state hash algorithm, and
   the fractional sample accumulator representation.
3. implementer choice, must declare in manifest: boundary-only
   snapshots (recommended) or mid-quantum snapshot support with
   the additional phase state enumerated in the state section.
4. implementer choice, must declare in manifest documentation: the
   error surface for rejected loads and rejected restores, under
   the fixed no-mutation and named-reason behavior.
5. implementer choice, must declare in manifest: whether the shell
   offers per-cartridge title display from the header title field
   and how non-printable bytes are rendered; core behavior does not
   depend on it.
6. implementer choice, must declare in manifest: internal
   subsystem advance granularity (per T-cycle, per M-cycle, or
   event-scheduled), provided observable state at instruction and
   quantum boundaries matches this spec exactly. this is the one
   structural freedom the spec grants, and it is granted because
   it is unobservable when the contract holds.

## fixture rom guidance

fixtures are hand-authored: written by the team for this project,
assembled or byte-constructed by tools the team controls, with no
bytes taken from any commercial cartridge. no copyrighted roms in
the repo, tests, or bundles, ever.

building a minimal fixture image:

- start from a zero-filled image of the chosen size: 32 kilobytes
  for rom-only or small MBC1 fixtures, 64 kilobytes or more when
  the fixture must observe bank switching (put a distinct marker
  byte at the start of each 16-kilobyte bank so a read from
  `0x4000` identifies the selected bank; likewise distinct markers
  per cartridge ram bank).
- at `0x0100`, place the entry: a `NOP` (`0x00`) followed by a jump
  to the fixture's code, conventionally at `0x0150` or wherever the
  header ends. code and data must not overlap the header fields
  the core reads (`0x0134`–`0x014f`).
- leave the logo area `0x0104`–`0x0133` zeroed. the core does not
  verify it (declared above); the fixture therefore will not boot
  on real hardware, which is acceptable for core fixtures and must
  be noted wherever a fixture is described as hardware-runnable —
  it is not. do not copy the logo bytes from any source.
- fill the header: title at `0x0134` (uppercase ascii, zero-padded;
  keep `0x0143` zero unless testing the color flag), cartridge
  type at `0x0147`, rom size code at `0x0148` agreeing with the
  image size, ram size code at `0x0149` consistent with the type,
  and the header checksum at `0x014d` computed by the rule in the
  header section (start 0; for `0x0134`–`0x014c`, subtract each
  byte and subtract 1, modulo 256). the global checksum may stay
  zero. a fixture generator should compute the header checksum
  mechanically and a test should verify that corrupting it makes
  load reject.
- fixture code should report results observably: write result bytes
  to work ram or cartridge ram, draw them as tiles, or both, so a
  test can assert on memory or on the emitted frame without
  inspecting core internals. a fixture that finishes should loop
  in place (`JR` to itself) or `HALT` with interrupts disabled, so
  the end state is stable at any later quantum boundary.
- suggested fixture coverage, mapped to the accuracy areas: an
  instruction-semantics fixture exercising flag corners (`DAA`
  after addition and subtraction, `ADD SP, e8` flags, `POP AF`
  masking, halt bug); a timer fixture checking rates, the
  falling-edge increments on `DIV`/`TAC` writes, and the overflow
  window; an interrupt fixture checking priority and `EI` delay; a
  picture fixture drawing background, window, and more than 10
  sprites on one line; a dma fixture copying from rom and work ram
  with the wait loop in high ram; an audio fixture triggering each
  channel and reading `NR52` status over time; an MBC1 fixture
  checking both banking modes, the unreachable banks, ram
  enable/disable, and persistence dirty signaling; and load
  rejection fixtures (bad checksum, unsupported type, color-only,
  size mismatch), which are header mutations of a valid fixture
  rather than separate programs.
- timing fixtures should count in quanta and in `LY`/`DIV` reads,
  not in host time. a fixture that needs sub-frame timing polls
  `STAT` or `LY`; the expected values in the test must come from
  this spec's timing model, including its declared simplifications,
  so the test measures the core against the spec rather than
  against folklore.

## sources, exclusions, and attestation

- sources: this spec was written from model knowledge of public
  hardware documentation for the DMG Game Boy — principally the
  community hardware reference tradition represented by Pan Docs
  and the GBDev community documentation (cpu instruction set and
  timings, memory map, picture processor modes and registers,
  audio registers and channel behavior, timer and serial behavior,
  MBC1 banking, cartridge header layout, and post-boot register
  values). no web sources were consulted for this version; the
  knowledge is the model's, applied and restated in the reader
  team's own words.
- exclusions: no existing Game Boy emulator implementation, in any
  language, was fetched, read, or consulted for this spec, and no
  code, pseudocode, comments, or code structure from any
  implementation is reproduced. no boot rom dump or boot rom code
  was consulted; the boot section gives only post-boot register
  and io values. no commercial cartridge image was consulted, and
  no logo bytes are reproduced. where hardware behavior is known
  to have quirks this spec does not model, the simplification is
  declared in place rather than silently approximated.
- model involvement, disclosed per the platform honesty constraint:
  this document was authored by an llm (Muse Spark, in the reader
  team role) working from the platform spec, the slice 1 roadmap
  entry, and the chip-8 behavioral spec's format. two-team
  separation ensures process separation, not memory separation;
  the model may carry emulator code in its weights. the truthful
  claim is the platform's: built under formal clean-room process
  with disclosed tooling, not provably uninfluenced. mitigations
  are spec-driven implementation by the implementer team, who see
  only this spec and public hardware documentation, and similarity
  checks against reference implementations before any release
  claim.
- attestation: the reader team attests that this spec describes
  observable behavior only, that every simplification and absence
  known to the reader is declared in the text, and that
  implementer questions will be answered as logged revisions to
  this document rather than side-channel guidance. spec version 1
  is the version the implementer builds against; corrections bump
  the version and are recorded in the provenance log.


## amendment 1: MBC3 and its real-time clock

status: reader-side amendment to spec version 1, written from
public hardware documentation knowledge only (see the provenance
subsection at the end of this amendment). MBC3 is real in this
core from this amendment on; it is not declared absent, and a
cartridge declaring an MBC3 type must not be rejected as an
unsupported controller or run as MBC1 or rom-only.

this amendment supersedes exactly these parts of the text above,
for MBC3 cartridges only; everything else in this spec governs
unchanged:

- purpose and scope: MBC3 (with and without its real-time clock)
  moves from the absent list to in scope. the other controllers
  named there stay absent.
- the memory map row for `0xa000`–`0xbfff`: on MBC3 the window
  can show a clock register instead of cartridge ram, per the
  select register below.
- cartridge header and load validation: the cartridge-type,
  rom-size, and ram-size rows and the load-validation list gain
  the MBC3 values and consistency rules below.
- persistent storage: the byte count and the dirty-signal rules
  gain the clock region below, for timer types.
- complete machine state: the memory-and-cartridge fields and
  the persistent dirty signal gain the MBC3 fields below. adding
  them is a state-schema version bump; a snapshot for an MBC3
  cartridge must carry them, and a core declaring MBC3 absent
  must refuse such a snapshot by name rather than restore it
  without the controller state.
- manifest declarations and accuracy areas: the supported-type
  list, the persistent-storage declaration, and the cartridge
  accuracy row gain MBC3 as stated below.

### cartridge types and header consistency

| type | controller | clock | ram | battery |
| --- | --- | --- | --- | --- |
| `0x0f` | MBC3 | timer | no | yes |
| `0x10` | MBC3 | timer | yes | yes |
| `0x11` | MBC3 | no | no | no |
| `0x12` | MBC3 | no | yes | no |
| `0x13` | MBC3 | no | yes | yes |

"timer" means the cartridge carries the real-time clock
described below. timer types always carry a battery in the
header taxonomy; there is no timer type without one, and the
clock exists exactly on types `0x0f` and `0x10`. on types
`0x11`–`0x13` there is no clock hardware: the clock select
values show nothing, as specified under the window below.

header consistency for MBC3, all checked at load before any
mutation, rejection naming its reason as elsewhere in this spec:

- rom size code `0x0148`: codes 0–6 accepted (32 kilobytes to
  2 megabytes, 2 to 128 banks of 16 kilobytes), agreeing with
  the actual image size. 2 megabytes is the MBC3 limit: the
  7-bit rom bank register addresses at most 128 banks. codes
  7 and 8 (4 and 8 megabytes) and the special codes
  `0x52`–`0x54` are load rejections on MBC3, even though the
  family header table defines them for other controllers.
- ram size code `0x0149`: code 0 none, 1 = 2 kilobytes,
  2 = 8 kilobytes, 3 = 32 kilobytes. 32 kilobytes (four
  8-kilobyte banks) is the MBC3 maximum: the ram bank select
  is two bits wide. codes 5 (64 kilobytes) and 4 (128
  kilobytes) are real header codes, but they belong to
  controllers with a wider ram bank select (MBC5 in the color
  spec); on an MBC3 type they are load rejections naming the
  unsupported ram size, never silently truncated to 32
  kilobytes. uncertainty, labeled: community documentation
  describes a 64-kilobyte MBC3-family variant (sometimes
  called MBC30) in at least one commercial cartridge. that
  variant is not in scope here; declaring it real requires a
  reader revision specifying its wider bank select, and until
  then a 64-kilobyte declaration on an MBC3 type rejects.
- type/ram consistency: types `0x0f` and `0x11` require ram
  code 0; types `0x10`, `0x12`, and `0x13` require code 1, 2,
  or 3.
- initial persistent bytes, if supplied, match the declared
  persistent size exactly, including the clock region on timer
  types (below). there is no legacy-size acceptance: a
  ram-only byte string supplied for a timer type is the wrong
  size and rejects; appending the clock bytes is the shell's
  migration job, done before load, not the core's guess.

### controller registers

four write-only registers, selected by address range; the value
written is what matters, not the address within the range. the
fixed area `0x0000`–`0x3fff` always shows rom bank 0 on MBC3;
there is no banking mode register and no way to move the fixed
area.

| write range | register | behavior |
| --- | --- | --- |
| `0x0000`–`0x1fff` | ram and timer enable | the `0xa000`–`0xbfff` window is enabled exactly when the low nibble of the written value is `0x0a`; any other low nibble disables it. the same enable gates cartridge ram and the clock registers. |
| `0x2000`–`0x3fff` | rom bank | low seven bits of the written value select the rom bank shown at `0x4000`–`0x7fff`. writing zero in those bits selects bank 1: the stored bank is never zero, so bank 0 cannot be shown in the switchable area. |
| `0x4000`–`0x5fff` | ram bank / clock register select | low four bits of the written value select what the window shows: `0x00`–`0x03` a cartridge ram bank, `0x08`–`0x0c` a clock register, anything else nothing. |
| `0x6000`–`0x7fff` | clock latch | writing `0x00` then `0x01` latches the clock for reading; exact sequence rules below. timer types only; on other MBC3 types writes here are ignored. |

bank resolution, exactly:

- the stored rom bank is 1–127 (a written zero is normalized to
  1 at write time; bits above the low seven are discarded).
  the switchable area shows the stored bank masked modulo the
  number of 16-kilobyte banks in the image, so on a small
  image a large stored bank wraps, and the wrap can land on
  bank 0 in the switchable area even though bank 0 is not
  directly selectable. the stored value itself is not masked;
  snapshots carry it unmasked so equal register states encode
  equally.
- the stored select value is the low four bits as written,
  0–15. for ram selects the effective ram bank is the select
  value masked modulo the number of 8-kilobyte ram banks
  present, counting a 2-kilobyte ram as one bank: on 32
  kilobytes selects 0–3 are the four banks, on 8 or 2
  kilobytes every ram select shows the one bank. a 2-kilobyte
  ram occupies `0xa000`–`0xa7ff` and is mirrored across the
  window in 2-kilobyte repeats, the same declared choice as
  MBC1.
- controller register writes land regardless of the enable
  state: disabling the window does not freeze the rom bank,
  the select value, or the latch sequence. the enable gates
  only the window itself.
- power-on controller state: window disabled, rom bank 1,
  select 0, latch disarmed, clock as supplied or defaulted
  below, latched clock equal to the live clock, sub-second
  phase 0. so the switchable area initially shows bank 1 and
  the fixed area bank 0, matching a plain 32-kilobyte image.

### the ram/clock window

reads and writes at `0xa000`–`0xbfff` resolve by enable state,
select value, and cartridge type, in this order:

- window disabled, whatever the select value: reads return
  `0xff`, writes are ignored. this covers the clock registers
  as much as ram. stored ram bytes and the live clock are
  preserved across disable/enable cycles, and the clock keeps
  ticking while disabled (below); the enable gates access,
  not time.
- enabled, select `0x00`–`0x03`, ram present: the selected ram
  bank, read and written as ordinary ram. a write that lands
  sets the persistent dirty signal.
- enabled, select `0x00`–`0x03`, no ram (types `0x0f`,
  `0x11`): reads `0xff`, writes ignored. there is no ram to
  reach and the select value does not fall through to the
  clock.
- enabled, select `0x08`–`0x0c`, timer type: the selected
  clock register. the register occupies the whole window:
  every address in `0xa000`–`0xbfff` reads the same byte and a
  write to any of them writes the register. reads return the
  latched value, writes go to the live register; the latch
  section states the split exactly.
- enabled, select `0x08`–`0x0c`, non-timer type: reads `0xff`,
  writes ignored. no clock exists to select.
- enabled, select `0x04`–`0x07` or `0x0d`–`0x0f`: reads
  `0xff`, writes ignored, on every MBC3 type. these select
  values map nothing.

dma reads from the window follow the same read rules as cpu
reads (latched clock byte, ram byte, or `0xff`) and have no
side effects: reading never latches, never ticks, and never
sets the dirty signal. instruction fetch from the window
likewise reads whatever the window currently shows.

### clock registers

five live registers, selected by the values above. the day
counter is nine bits, split across the last two registers.

| select | register | stored bits | counting range |
| --- | --- | --- | --- |
| `0x08` | seconds | low 6 bits | 0–59 |
| `0x09` | minutes | low 6 bits | 0–59 |
| `0x0a` | hours | low 5 bits | 0–23 |
| `0x0b` | day counter, low byte | all 8 bits | day bits 7–0 |
| `0x0c` | day counter, high bits and control | bits 7, 6, and 0 | see below |

the high register (`0x0c`, called DH in hardware documentation)
bit layout:

- bit 0: day counter bit 8, the ninth day bit. the day counter
  value is `(bit 0 shifted left 8) or day low byte`, 0–511.
- bit 6: halt. while set, the clock does not count (below).
- bit 7: day carry. set by hardware when the day counter wraps
  past 511; cleared only by software writing this register
  with bit 7 clear. reading, latching, and further wraps do
  not clear it.
- bits 5–1: unused. they read as 0 and writes to them are
  ignored.

write behavior, exactly:

- a write lands in the live register, never the latched copy,
  and sets the persistent dirty signal, even if the value
  written equals the value already there (the same rule as a
  ram write that lands).
- the written value is masked to the stored bits in the table:
  seconds and minutes keep the low 6 bits, hours the low 5,
  day low keeps all 8, DH keeps bits 7, 6, and 0. masked-off
  bits are discarded, not stored, and read back (after a
  latch) as 0. so writing `0xff` to seconds stores 63, and
  writing `0xff` to DH stores `0xc1` — carry set, halt set,
  day bit 8 set.
- out-of-range stored values are possible through masking
  (seconds or minutes 60–63, hours 24–31) and are not clamped
  or rejected. how they count is specified under ticking and
  labeled there as a declared choice.
- writing DH sets halt, carry, and day bit 8 from the written
  bits as one register: writing bit 7 as 1 sets the carry by
  software action, writing it as 0 clears a hardware-set
  carry, and likewise for halt. there is no separate clear
  operation.
- writing the day counter is two writes (low byte, then DH
  bit 0) and the intermediate value is real state: a latch
  between the two writes copies the half-written counter.
  the core does not interlock the pair.
- writes land whether or not the clock is halted. halting
  first, writing the registers, then clearing halt is the
  documented way to set the time, and this core requires no
  particular order; a write to a running clock simply races
  the next tick, and the ticking rules below state which
  lands first.
- writing the seconds register resets the sub-second phase to
  0, so the next tick is a full emulated second after the
  write (or after halt clears, if halted). no other register
  write touches the phase. labeled declared choice below.

### latch

programs read the clock through a latched copy, so a multi-
register read cannot tear across a tick:

- writing `0x00` to `0x6000`–`0x7fff` arms the latch. writing
  `0x01` while armed copies all five live registers into the
  latched copy as one atomic step and disarms. that copy is
  the only way the latched values change after load.
- writing `0x01` while not armed does nothing. writing any
  value other than `0x00` or `0x01` disarms without latching.
  writing `0x00` while already armed stays armed. the full
  written byte is compared, not just bit 0; labeled declared
  choice below.
- reads of clock registers return the latched copy, however
  stale: ticks and live-register writes after a latch are
  invisible to reads until the next latch sequence. in
  particular, setting the time and reading it back without
  latching reads the old latched values, by design.
- the latch sequence works while the window is disabled and
  while the clock is halted; neither state gates it. latching
  does not set the persistent dirty signal, does not tick the
  clock, and does not clear the day carry.
- at load, before any latch sequence, the latched copy equals
  the initial live clock (supplied or defaulted). a program
  that reads the clock without ever latching therefore reads
  the load-time values, frozen, until it latches. labeled
  declared choice below.
- on non-timer types there is no latch: writes to
  `0x6000`–`0x7fff` are ignored and the latch state is
  canonically disarmed in snapshots.

### ticking: the deterministic clock model

the hardware clock runs from its own crystal, independent of
the cpu, and keeps time while the machine is off. this core
models the counting, not the crystal and not the off-time:

- the core never reads a wall clock. the clock advances by
  emulated time only: one clock second per 4,194,304 dots
  (the nominal system-clock rate from the notation section;
  on this DMG core dots and T-cycles are the same count). a
  sub-second phase, 0 to 4,194,303 dots, accumulates the dots
  the machine executes; each time the accumulation reaches
  4,194,304 it wraps by subtracting that amount and ticks the
  live registers once. one quantum is 70,224 dots, so a tick
  falls every 59–60 quanta and the phase remainder carries
  across quanta exactly; nothing rounds to whole quanta or
  whole frames.
- phase and ticking are accounted at instruction granularity,
  like the other subsystems: the dots an instruction consumes
  are applied to the phase as that instruction's time passes,
  before any controller-register write that instruction makes
  takes effect. so a latch write in the instruction during
  which the phase wraps copies the post-tick values, and a
  seconds write in that instruction first lets the tick land
  and then overwrites the seconds and resets the phase. sub-
  instruction ordering finer than this is not modeled, the
  same declared limit as the rest of the timing model.
- ticking happens whenever subsystem time passes, whatever
  the cpu is doing: running, halted in `HALT`, suspended in
  `STOP` under this spec's declared stop model (subsystem
  time continues there), lcd off, window disabled, any select
  value. the one exception is the fault state: a faulted
  machine passes no subsystem time, so its clock does not
  tick either — a declared consequence of the frozen-machine
  fault model, and a deviation from hardware, where the
  crystal would keep counting.
- halt: while DH bit 6 is set, the phase does not accumulate
  and no tick occurs; the phase value is frozen, not cleared,
  and counting resumes from the frozen phase when halt
  clears. the dots of the instruction that sets halt still
  count (time passes before the write lands, per the ordering
  rule); the dots of the instruction that clears halt do not,
  because the clock was halted while they passed. latching,
  register writes, and day-carry clearing all work while
  halted.
- one tick, exactly: increment seconds; if the result is 60
  or more, seconds becomes 0 and minutes increments; if
  minutes reaches 60 or more, minutes becomes 0 and hours
  increments; if hours reaches 24 or more, hours becomes 0
  and the day counter increments. the day counter is nine
  bits: incrementing 511 wraps it to 0 and sets the day carry
  bit. a carry already set stays set through further wraps.
  halt and carry bits are otherwise untouched by ticking.
  the "60 or more" form also defines the out-of-range stored
  values masking can produce: a seconds value of 60–63 lasts
  until the next tick, which resets it to 0 and carries into
  minutes, and likewise for minutes 60–63 and hours 24–31.
  labeled declared choice below; in-range counting is the
  documented hardware behavior.
- a tick that changes any live register sets the persistent
  dirty signal, so a shell that picks up persistent bytes
  only on dirty still saves a clock that was never written
  by the program. the shell decides its pickup schedule and
  may throttle; the core does not decide when saving happens,
  as with ram.
- initial clock: the live registers at load come from the
  supplied persistent bytes if the shell supplies them, else
  all zero — seconds, minutes, hours, and day counter 0, halt
  clear, carry clear, clock running. the phase starts at 0
  either way, and the latched copy starts equal to the live
  registers. the core does not seed the clock from host time
  and does not advance it for time spent unloaded, paused, or
  between sessions: a shell that wants real-world time to
  have passed computes the elapsed time itself and supplies
  updated clock bytes at load, as ordinary initial persistent
  bytes. that supply is then part of the session's recorded
  initial state, so replay from the same initial bytes and
  the same input frames reproduces the same clock exactly.
  host pacing and speed multipliers are shell concerns: run
  quanta faster and the clock runs faster in wall time,
  because it counts emulated time.
- determinism statement, extended: given the same cartridge
  image, the same initial persistent bytes (ram and clock
  region together), the same declared configuration, and the
  same sequence of input frames, the live and latched clock
  registers and the phase at every quantum boundary are
  identical across runs and across snapshot/restore. the
  clock adds no new input to the machine.

### persistent storage handshake

the DMG handshake governs, with the clock region appended:

- persistent size: the declared ram size, plus 5 clock bytes
  on timer types, plus nothing on non-timer types. so type
  `0x0f` (timer, no ram) declares 5 persistent bytes, type
  `0x10` with 32-kilobyte ram declares 32,773, type `0x11`
  declares none and the handshake does not apply, and types
  `0x12`/`0x13` declare exactly their ram size, as MBC1.
- byte order: the ram bytes first, in bank order as before,
  then the five live clock registers in select order —
  seconds, minutes, hours, day low, DH. the latched copy and
  the sub-second phase are not persistent bytes. a shell
  pickup therefore reads the live clock as of the pickup
  moment, and a reload from picked-up bytes restarts the
  phase at 0: up to one emulated second of phase is lost
  across a persistent save/reload, by declaration. exact
  continuation, phase included, is what snapshots are for.
- canonical form: clock bytes the core hands out have unused
  bits zero (seconds/minutes below 64, hours below 32, DH
  only bits 7, 6, 0). clock bytes supplied at load are masked
  to the stored bits the same way rather than rejected, so a
  hand-edited or foreign save still loads with its in-range
  meaning intact; wrong total size still rejects, as above.
- dirty signal: set by a cpu write landing in cartridge ram,
  by a cpu write landing in a live clock register, and by a
  tick changing the live registers. not set by latching, by
  bank/select/enable writes, by reads, or by snapshot
  restore itself (the existing restore rule; the first tick
  or write after a restore sets it). the signal is one
  signal for the whole persistent byte string, ram and clock
  together; the shell reads the whole string and clears it.
- battery versus no battery is declared in the manifest-
  facing cartridge description as before, and the handshake
  is identical either way. timer types always declare a
  battery; whether the clock bytes survive between sessions
  is the shell's decision, exactly as with battery ram, and
  a shell that drops them gets the all-zero default clock at
  next load, running.

### snapshot state

the MBC3 fields below join the mutable machine state. ranges
are part of the schema; out-of-range or non-canonical fields
reject the restore without mutation, as elsewhere.

| field | range / shape | notes |
| --- | --- | --- |
| MBC3 window enabled | boolean | |
| MBC3 rom bank | 1 to 127 | stored unmasked, never zero |
| MBC3 select value | 0 to 15 | low four bits as written |
| live clock registers | seconds 0–63, minutes 0–63, hours 0–31, day low 0–255, DH bits 7/6/0 only | timer types; canonical all-zero on non-timer types |
| latched clock registers | same ranges | timer types; canonical all-zero on non-timer types |
| sub-second phase | 0 to 4,194,303 dots | timer types; canonical 0 on non-timer types |
| latch armed | boolean | timer types; canonical false on non-timer types |

- cartridge ram in snapshots is the declared size as before
  (0, 2,048, 8,192, or 32,768 bytes for MBC3), full contents,
  all banks. the clock fields above are separate from the ram
  bytes; the persistent byte string's appended clock region
  is a handshake format, not the snapshot encoding.
- the snapshot header's cartridge configuration (type,
  declared ram size) already distinguishes timer from
  non-timer and fixes the persistent size; no separate clock
  configuration field is required for restore, because the
  live registers and phase in the body are the whole clock
  state and continuation does not depend on how the clock was
  initially supplied. the initial clock bytes belong to the
  session/replay record, alongside the initial persistent
  bytes generally. a header may carry them as provenance, in
  which case they are excluded from state equality, from the
  state hash, and from restore matching, like the timestamp.
- canonical form: on non-timer types every clock field holds
  its canonical zero/false value above, and a snapshot
  violating that is rejected, not repaired. on timer types
  the latched copy may differ from the live registers and the
  latch may be armed; both are ordinary reachable states and
  must round-trip, as must a halted clock, a set day carry,
  out-of-range stored field values within the table ranges,
  and a nonzero phase. restore-continue across a tick
  boundary must be hash-identical to never having stopped,
  which is the check that the phase is really carried.
- other controllers' snapshot fields hold their canonical
  forms on an MBC3 cartridge, and the MBC3 fields hold theirs
  (disabled, bank 1, select 0, clock fields zero) on other
  cartridges, following the controller-union canonicalization
  the color spec states for its schema.

### manifest and accuracy declarations

in addition to the manifest list above, updated for MBC3:

- supported cartridge types now include `0x0f`–`0x13` (MBC3,
  with timer on `0x0f`/`0x10`); MBC3 is declared real, not
  absent. the remaining controllers stay declared absent.
- the clock model is declared by name: deterministic
  emulated-time clock, one second per 4,194,304 dots, no wall
  clock, no off-time passage, initial clock from supplied
  persistent bytes or all-zero default. a shell seeding real-
  world time does so by supplying bytes, declared in the
  shell, never by the core reading host time.
- persistent storage: declared size is ram size plus 5 clock
  bytes on timer types, byte order and dirty rules as above.
- accuracy: the cartridge area now measures MBC1 and MBC3
  banking, ram/clock window select, enable behavior, latch
  semantics, and the persistent handshake including the clock
  region; a clock area measures tick period in dots, halt,
  day wrap and carry, latch staleness, and snapshot phase
  continuation. ceiling from this amendment: banking, select,
  latch, halt, and carry are exact as specified; the tick
  rate is the nominal crystal rate exactly, with real crystal
  drift, temperature effects, and off-time passage not
  modeled; and the declared choices in the next subsection
  cap the clock area below hardware-verified wherever they
  apply.

### acceptance criteria

objective and checkable; done means these pass with evidence,
by hand-authored fixtures and core-level assertions, not by
inspection of internals. fixtures follow the fixture guidance
above (distinct marker byte per rom bank and per ram bank,
header checksum computed, no commercial bytes).

1. load matrix: each type `0x0f`–`0x13` loads with each
   consistent ram code and rom codes 0–6; inconsistent
   type/ram pairs, ram codes 4 and 5, rom codes 7 and 8, and
   wrong persistent sizes (including ram-only bytes for a
   timer type) reject by name and leave the previous machine
   untouched.
2. rom banking: on a 2-megabyte fixture, writing bank `0x7f`
   shows bank `0x7f`'s marker at `0x4000` and bank 0's marker
   at `0x0000`; writing 0 shows bank 1; on a 64-kilobyte
   fixture, writing bank 5 wraps to bank 1 (5 modulo 4).
3. enable: with the window disabled, ram and clock selects
   read `0xff` and writes change nothing observable after re-
   enabling; writing a value whose low nibble is `0x0a`
   enables, any other low nibble disables; ram contents and
   live clock survive disable/enable, and the clock ticks
   while disabled.
4. window select: on 32-kilobyte ram, selects 0–3 show four
   distinct ram banks; selects `0x04`–`0x07` and `0x0d`–`0x0f`
   read `0xff` and ignore writes; on a non-timer type selects
   `0x08`–`0x0c` read `0xff`; on a timer type with no ram,
   selects 0–3 read `0xff` while clock selects work.
5. latch: reading the clock before any latch returns the
   load-time values; after live registers change (by write or
   tick), reads stay stale until a `0x00` then `0x01`
   sequence, then return the new values; `0x01` alone does
   not latch; `0x00`, then `0x02`, then `0x01` does not
   latch; the sequence works while the window is disabled.
6. tick period: with initial seconds 59 supplied, after 59
   quanta (4,143,216 dots) a latch reads seconds 59, and
   after one more quantum (4,213,440 dots total, past
   4,194,304) a latch reads seconds 0 and minutes incremented
   by one. the same counts hold with the lcd off and while
   the cpu sits in `HALT`.
7. halt: with halt set, 120 quanta pass with no register
   change; clearing halt resumes counting from the frozen
   phase, so a clock halted half a second into its phase
   ticks half a second of dots after resuming, not a full
   second and not immediately.
8. day wrap and carry: supplied day 511, hours 23, minutes
   59, seconds 59; one tick of dots later a latch reads day
   0 with DH bit 7 set; the carry survives further ticks and
   latches; writing DH with bit 7 clear and latching reads
   it clear.
9. write masking: writing `0xff` to each clock register and
   latching reads back seconds 63, minutes 63, hours 31, day
   low 255, DH `0xc1`; writing seconds resets the phase, so
   the next tick lands a full 4,194,304 dots after the write.
10. persistent handshake: declared sizes match the formula
    for all five types; dirty is set by a ram write, by a
    clock register write, and by a tick with no program
    writes at all, and is not set by latching or by snapshot
    restore; picked-up bytes are ram-then-clock in select
    order, and reloading from them restores the live clock
    with phase 0.
11. snapshot: round-trip and restore-continue hash equality
    with latched different from live, latch armed, clock
    halted, carry set, and phase nonzero, continuing across
    a tick boundary; a non-timer snapshot with nonzero clock
    fields rejects without mutation.
12. determinism: two runs from the same image, same initial
    persistent bytes, and same input frames produce identical
    clock registers, phase, and state hash at every quantum
    boundary checked, including across a snapshot/restore in
    one of them.

### uncertainties and declared choices

hardware behavior this amendment fixes by declaration rather
than by verified knowledge. each is a place a hardware test
could prove the core wrong; none affects a program that
follows the documented protocol (enable with `0x0a`, select
documented values, latch with `0x00` then `0x01`, write in-
range clock values, halt before setting the time).

- enable decode: only the low nibble is compared, following
  this spec's MBC1 rule. documentation states the enabling
  value as `0x0a`; whether the hardware compares more bits
  is not verified here.
- select decode: only the low four bits are stored, so
  writing `0x18` selects the seconds register. documentation
  gives select values as bytes `0x00`–`0x0c`; the register
  width on hardware is not verified here.
- latch decode: the full byte is compared, so `0x02` then
  `0x03` does not latch and a stray value disarms. hardware
  may decode only bit 0, in which case those sequences would
  latch there and not here.
- initial latched values equal the initial live clock, and
  the initial phase is 0. hardware power-on latched values
  and crystal phase are not documented well enough to claim;
  both are fixed here for determinism.
- writing seconds resets the phase, and halt freezes the
  phase rather than clearing it. real divider behavior on
  register writes and halt transitions is not verified here.
- out-of-range counting (seconds/minutes 60–63, hours 24–31)
  follows the "at or past the modulus resets and carries"
  rule. the stored widths are documented; the counting
  behavior of out-of-range presets is not verified here.
- the 64-kilobyte MBC3-family variant noted under header
  consistency is excluded, not modeled; its bank-select
  behavior is not specified here.
- crystal rate is taken as exactly the nominal system rate.
  real cartridges drift; no drift, aging, or temperature
  behavior is claimed, and no time passes while unloaded,
  paused, or faulted, where hardware time would.

### provenance of this amendment

- sources: model knowledge of public hardware documentation
  for the Game Boy cartridge controllers — the community
  hardware reference tradition represented by Pan Docs and
  the GBDev community documentation (MBC3 register ranges,
  cartridge type codes, clock register select values and bit
  layouts, latch protocol, day counter and carry, header rom
  and ram size codes) — restated in the reader team's own
  words, plus this spec's own timing, persistent-storage, and
  snapshot rules, which the deterministic clock model is
  built to fit. no web sources were consulted for this
  amendment.
- exclusions: no existing Game Boy emulator implementation,
  in any language, was fetched, read, or consulted for this
  amendment, and no code, pseudocode, comments, or code
  structure from any implementation is reproduced. no
  commercial cartridge image was consulted. where the
  documentation knowledge runs out, the amendment declares a
  fixed behavior and labels it above rather than presenting
  a guess as hardware fact.
- model involvement and attestation: as in the sources
  section above, this amendment was authored by an llm
  (Muse Spark, in the reader team role) under the two-team
  clean-room process, with the same disclosed limits. the
  reader team attests that the amendment describes observable
  behavior only, that every simplification and uncertainty
  known to the reader is declared in the text, and that
  implementer questions will be answered as logged revisions
  rather than side-channel guidance.

## amendment 2: MBC2 and its internal ram

status: reader-side amendment to spec version 1, written from
public hardware documentation knowledge only (see the provenance
subsection at the end of this amendment). MBC2 is real in this
core from this amendment on; it is not declared absent, and a
cartridge declaring an MBC2 type must not be rejected as an
unsupported controller or run as MBC1 or rom-only. the companion
amendment 2 of the color spec (`docs/gameboy-color-behavioral-spec.md`)
carries MBC2 onto the CGB core; this amendment is the normative
statement of controller behavior.

MBC2 in one paragraph: a small banking controller with no
external cartridge ram at all. instead the controller chip
itself carries 512 four-bit memory cells — 512 nibbles, 256
bytes' worth of information — reached through the cartridge
ram window. it banks at most 256 kilobytes of rom (16 banks)
with a four-bit bank register. its two registers share one
write range and are told apart by a single address bit, which
is the controller's one real quirk and the thing fixtures must
pin down.

this amendment supersedes exactly these parts of the text above,
for MBC2 cartridges only; everything else in this spec governs
unchanged, including amendment 1 (MBC3):

- purpose and scope: MBC2 moves from the absent list to in
  scope. the other controllers named there stay absent.
- the memory map row for `0xa000`–`0xbfff`: on MBC2 the window
  shows the internal nibble ram, mirrored, per the window
  section below, not a selected external ram bank.
- cartridge header and load validation: the cartridge-type,
  rom-size, and ram-size rows and the load-validation list gain
  the MBC2 values and consistency rules below.
- persistent storage: the byte count is 512 for both MBC2
  types, in the one-nibble-per-byte shape below.
- complete machine state: the memory-and-cartridge fields gain
  the MBC2 fields below. adding them is a state-schema version
  bump; a snapshot for an MBC2 cartridge must carry them, and a
  core declaring MBC2 absent must refuse such a snapshot by
  name rather than restore it without the controller state.
- manifest declarations and accuracy areas: the supported-type
  list, the persistent-storage declaration, and the cartridge
  accuracy row gain MBC2 as stated below.

### cartridge types and header consistency

| type | controller | internal ram | battery |
| --- | --- | --- | --- |
| `0x05` | MBC2 | 512 nibbles | no |
| `0x06` | MBC2 | 512 nibbles | yes |

there is no MBC2 variant without the internal ram and no
variant with external ram: the 512 nibble cells exist on both
types, and the battery is the only difference between them.
battery versus no battery is declared in the manifest-facing
cartridge description so the shell can present it honestly,
and the persistent-storage handshake is identical either way,
exactly as type `0x03` versus `0x02` on MBC1: the core offers
the bytes either way and the shell decides whether they
survive.

header consistency for MBC2, all checked at load before any
mutation, rejection naming its reason as elsewhere in this
spec:

- rom size code `0x0148`: codes 0–3 accepted (32, 64, 128,
  and 256 kilobytes; 2, 4, 8, and 16 banks of 16 kilobytes),
  agreeing with the actual image size. 256 kilobytes is the
  MBC2 limit: the four-bit rom bank register addresses at
  most 16 banks. codes 4–8 (512 kilobytes to 8 megabytes)
  and the special codes `0x52`–`0x54` are load rejections on
  MBC2, even though the family header table defines them for
  other controllers. a 32-kilobyte image (code 0, two banks)
  is legal and banks between its two halves.
- ram size code `0x0149`: code 0, and only code 0, on both
  types. the header ram code counts external cartridge ram,
  and MBC2 has none; the internal nibble ram is part of the
  controller and is never declared in the header. any nonzero
  code — including code 1, whose 2 kilobytes might look like
  a rounding of the internal ram — is a load rejection naming
  the inconsistent ram size, never silently ignored and never
  treated as external ram bolted onto the window. this
  strictness is a declared choice, labeled in the
  uncertainties below: documentation describes the code as 0
  for MBC2, and this spec follows the family rule that a
  header disagreeing with the type rejects rather than being
  repaired.
- the declared ram size the core reports for an MBC2
  cartridge — in the manifest-facing description, the
  snapshot header configuration, and the persistent-storage
  handshake — is 512 bytes, the storage shape below, even
  though the header code is 0. the two numbers answer
  different questions (external ram declared in the header
  versus bytes the handshake carries) and a fixture or shell
  must not conflate them.
- initial persistent bytes, if supplied, are exactly 512 or
  the load rejects, as with every controller.

### controller registers: the address-bit-8 decode

MBC2 has two write-only registers, and they share one write
range. writes to `0x0000`–`0x3fff` are decoded on address bit
8 — the least significant bit of the high address byte — and
on nothing else in the address:

| write condition | register | behavior |
| --- | --- | --- |
| `0x0000`–`0x3fff`, address bit 8 clear | ram enable | the internal ram window is enabled exactly when the low nibble of the written value is `0x0a`; any other low nibble disables it. |
| `0x0000`–`0x3fff`, address bit 8 set | rom bank | low four bits of the written value select the rom bank shown at `0x4000`–`0x7fff`. writing zero in those bits selects bank 1: the stored bank is never zero, so bank 0 cannot be shown in the switchable area. |
| `0x4000`–`0x7fff` | — | no register; writes are ignored. there is no banking mode register and no ram bank register. |

consequences of the decode, stated exactly because they are
where an implementation written from the MBC1 shape goes
wrong:

- the enable and bank registers alternate every 256 bytes
  across the whole `0x0000`–`0x3fff` range. `0x0000` and
  `0x0200` are enable writes; `0x0100` and `0x0300` are bank
  writes; `0x1f00` is a bank write even though it sits in
  what is the enable range on MBC1, and `0x2000` is an enable
  write even though it sits in what is the bank range on
  MBC1. neither the low address byte nor address bits 9–13
  participate. a program that writes the conventional
  addresses (`0x0000` to enable, `0x2100`-style addresses
  with bit 8 set to bank) works; a program that writes
  `0x2000` expecting a bank change has instead written the
  enable register, and this core reproduces that, it does
  not helpfully reinterpret it.
- one write hits exactly one register. there is no address
  that sets enable and bank together, and a bank write never
  disturbs the enable state, nor an enable write the bank.
- the fixed area `0x0000`–`0x3fff` always shows rom bank 0.
  there is no mode in which it moves.
- the stored rom bank is 1–15 (a written zero is normalized
  to 1 at write time; bits above the low four are discarded).
  the switchable area shows the stored bank masked modulo
  the number of 16-kilobyte banks in the image, so on a
  small image a large stored bank wraps, and the wrap can
  land on bank 0 in the switchable area even though bank 0
  is not directly selectable — on a 32-kilobyte image, stored
  banks 2, 4, 6, … all show bank 0 there. the stored value
  itself is not masked; snapshots carry it unmasked so equal
  register states encode equally. this is the same masking
  rule as MBC1 and MBC3, with a four-bit stored value.
- controller register writes land regardless of the enable
  state: disabling the window does not freeze the rom bank.
  the enable gates only the window itself.
- power-on controller state: window disabled, rom bank 1.
  so the switchable area initially shows bank 1 and the
  fixed area bank 0, matching a plain 32-kilobyte image. the
  internal ram cells hold the supplied persistent nibbles,
  or zero if none were supplied (see persistent storage);
  all-zero power-on contents are the same declared
  deterministic choice as external ram elsewhere in this
  spec, hardware contents being arbitrary.

### the internal ram window

reads and writes at `0xa000`–`0xbfff` reach the 512 nibble
cells, resolved as follows:

- only the low nine address bits are decoded. cell index is
  the address modulo 512, so the cells occupy `0xa000`–
  `0xa1ff` directly and are mirrored in 512-byte repeats
  across the whole window: `0xa200`, `0xa400`, …, `0xbe00`
  all reach the same cell as `0xa000`, sixteen mirrors in
  all, and likewise for every other offset. there is no
  address in the window that maps nothing while the window
  is enabled, and no bank select that changes what the
  window shows.
- each cell holds four bits. a write stores the low nibble
  of the written value and discards the high nibble; the
  high nibble of the written byte is not stored anywhere
  and cannot be read back. a read returns the stored nibble
  in the low four bits with the high four bits all set:
  `0xf0` or-ed with the cell. so writing `0x3c` and reading
  back yields `0xfc`, and writing `0xfc` also yields `0xfc`;
  the two writes are indistinguishable afterward, in the
  window, in persistent bytes, and in snapshots.
- window disabled: reads return `0xff` and writes are
  ignored, exactly as a disabled external ram window
  elsewhere in this spec. note the disabled read value
  `0xff` is also what an enabled cell holding `0x0f` reads
  as; the two states are distinguishable only by writing
  and re-reading, which is hardware's ambiguity, reproduced
  rather than resolved. stored nibbles are preserved across
  disable/enable cycles.
- a write that lands — window enabled, any mirror address —
  sets the persistent dirty signal, including a write of
  the nibble the cell already holds, following the family
  rule that any cpu write landing in cartridge ram sets it.
  a write to a disabled window sets nothing.
- dma reads from the window follow the same read rules as
  cpu reads (`0xf0` or-ed with the cell, or `0xff` while
  disabled) and have no side effects. instruction fetch
  from the window likewise reads whatever the window
  currently shows, high nibbles and all.

### persistent storage handshake

the DMG handshake governs, at a fixed size and in a fixed
shape:

- persistent size: 512 bytes on both types, `0x05` and
  `0x06`. the handshake always applies to an MBC2 cartridge;
  there is no MBC2 type that declares no persistent bytes,
  because the internal ram always exists. battery (`0x06`)
  versus no battery (`0x05`) changes only the manifest-
  facing declaration, never the byte count or the rules.
- shape, recommended and hereby fixed: one nibble per byte,
  512 bytes, byte *i* holding cell *i* in window address
  order (`0xa000` first), low nibble significant, high
  nibble canonically zero in every byte string the core
  hands out. the alternative — packing two cells per byte
  into 256 bytes — is rejected for this family: it saves
  256 bytes and buys a nibble-order question (which cell of
  the pair is the high nibble) that every shell, fixture,
  and save editor would have to answer identically forever,
  plus read-modify-write on any partial pickup. one byte
  per cell makes the persistent string addressable exactly
  like the window's first mirror, makes canonicalization a
  per-byte mask, and matches the 512-byte shape the color
  spec's MBC2 summary already stated. an implementer must
  not substitute the packed shape; a shell that wants
  packed storage on disk packs after pickup and unpacks
  before supply, outside the core.
- the `0xf0` high nibble is a read rule, not stored data:
  it never appears in persistent bytes or snapshots. bytes
  supplied at load are masked to their low nibble rather
  than rejected, so a save written by a tool that stored
  the read-back form (`0xf0` or-ed cells) still loads with
  its meaning intact; wrong total size still rejects. this
  mirrors amendment 1's masking of supplied clock bytes.
- at load, supplied bytes seed the cells; no supply means
  all-zero cells. the dirty signal starts clear, is set by
  a landing window write as above, and is not set by
  enable or bank writes, by reads, or by snapshot restore
  itself (the existing restore rule; the first landing
  write after a restore sets it). the shell reads the 512
  bytes and clears the signal on its own schedule.

### snapshot state

the MBC2 fields below join the mutable machine state. ranges
are part of the schema; out-of-range or non-canonical fields
reject the restore without mutation, as elsewhere.

| field | range / shape | notes |
| --- | --- | --- |
| MBC2 ram enabled | boolean | |
| MBC2 rom bank | 1 to 15 | stored unmasked, never zero |
| MBC2 internal ram | 512 nibble cells | each 0–15; in a byte encoding, one byte per cell, high nibble canonically zero — the same shape as the persistent bytes |

- cartridge ram in snapshots is the 512 cells above for
  MBC2; there is no additional external ram field. the
  snapshot header's cartridge configuration (type, declared
  ram size 512) distinguishes MBC2 from a 2-kilobyte MBC1
  cartridge and from rom-only, so a snapshot cannot restore
  against the wrong controller shape.
- canonical form: on other controllers the MBC2 fields hold
  their canonical values (disabled, bank 1, cells zero),
  and on an MBC2 cartridge the other controllers' fields
  hold theirs, following the controller-union
  canonicalization the color spec states for its schema and
  amendment 1 follows for MBC3. a snapshot whose non-live
  members are non-canonical, or whose live cells carry a
  nonzero high nibble in a byte encoding, is rejected, not
  repaired.
- restore-continue must be exact across enable toggles and
  bank writes: the enabled flag and the unmasked stored
  bank are state, not derived from the window contents, and
  a snapshot taken while disabled with stored bank 14 on a
  64-kilobyte image restores to exactly that, wrap and all.

### manifest and accuracy declarations

in addition to the manifest list above, updated for MBC2:

- supported cartridge types now include `0x05` and `0x06`
  (MBC2, and MBC2 plus battery); MBC2 is declared real, not
  absent. the remaining controllers stay declared absent.
- persistent storage: 512 bytes for both MBC2 types, one
  nibble per byte, low nibble significant, high nibble
  canonically zero, dirty rules as above; battery declared
  per type.
- accuracy: the cartridge area now measures MBC1, MBC2, and
  MBC3 banking, the MBC2 address-bit-8 register decode,
  nibble read/write/mirror behavior, enable behavior, and
  the persistent handshake at each controller's size.
  ceiling from this amendment: banking, decode, mirroring,
  and nibble semantics are exact as specified; the declared
  choices in the next subsection cap the area below
  hardware-verified wherever they apply.

### acceptance criteria

objective and checkable; done means these pass with evidence,
by hand-authored fixtures and core-level assertions, not by
inspection of internals. fixtures follow the fixture guidance
above (distinct marker byte per rom bank, header checksum
computed, no commercial bytes).

1. load matrix: types `0x05` and `0x06` load with ram code
   0 and each rom code 0–3; ram codes 1–5, rom codes 4–8
   and `0x52`–`0x54`, and persistent supplies of any size
   other than 512 (including 256, the packed shape) reject
   by name and leave the previous machine untouched.
2. rom banking: on a 256-kilobyte fixture, writing bank
   `0x0f` at a bit-8-set address shows bank 15's marker at
   `0x4000` and bank 0's marker at `0x0000`; writing 0
   shows bank 1; writing `0x1f` and `0xf3` show banks 15
   and 3 (bits above the low four discarded). on a
   64-kilobyte fixture, writing bank 6 shows bank 2 (6
   modulo 4) and writing bank 4 shows bank 0 in the
   switchable area.
3. address-bit-8 decode: with a value whose low nibble is
   `0x0a`, writes at `0x0000` and `0x0200` and `0x2000`
   enable the window and do not change the bank; writes at
   `0x0100`, `0x1f00`, and `0x2100` change the bank and do
   not change the enable state, proven by enabling, banking
   via `0x1f00`, and reading the window still enabled, and
   by disabling via `0x2000` while the bank marker at
   `0x4000` stays put. writes at `0x4000` and `0x7fff`
   change neither.
4. enable: before any enable write the window reads `0xff`
   and writes land nowhere, proven after enabling; writing
   `0x0a`, `0x1a`, and `0xfa` enables (low nibble compared,
   high nibble ignored); writing `0x00`, `0x0b`, and `0xa0`
   disables. contents survive disable/enable cycles.
5. nibble semantics: writing `0x3c` to a cell reads back
   `0xfc`; writing `0x00` reads `0xf0`; writing `0xff`
   reads `0xff`; every enabled read has its high nibble
   `0xf`. two cells written with values differing only in
   the high nibble read identically and produce identical
   persistent bytes.
6. mirroring: a nibble written at `0xa000` reads back at
   `0xa200`, `0xa400`, and `0xbe00`; a nibble written at
   `0xb1ff` reads back at `0xa1ff`; writing through one
   mirror and reading through another observes the write;
   all 512 cells hold distinct values simultaneously
   (written and read back through the first mirror), so no
   two offsets within `0xa000`–`0xa1ff` alias.
7. persistent handshake: declared size is 512 for both
   types; dirty is set by a landing window write (including
   through a mirror and including rewriting the same
   nibble), and is not set by enable writes, bank writes,
   disabled window writes, reads, or snapshot restore;
   picked-up bytes are one nibble per byte in cell order
   with high nibbles zero; reloading from picked-up bytes
   restores the cells exactly; supplying bytes with high
   nibbles set (`0xf0` or-ed form) loads masked to the same
   cells; supplying no bytes starts from zero cells.
8. battery declaration: the manifest-facing description
   distinguishes `0x05` from `0x06` while the handshake
   bytes and rules are identical for both.
9. snapshot: round-trip and restore-continue hash equality
   with the window disabled, stored bank unmasked on a
   small image, and cells nonzero; a snapshot with a
   nonzero high nibble in a stored cell, bank 0, or bank
   above 15 rejects without mutation; an MBC2 snapshot
   refused by name on a core declaring MBC2 absent.
10. determinism: two runs from the same image, same initial
    persistent bytes, and same input frames produce
    identical cells, bank, enable state, and state hash at
    every quantum boundary checked, including across a
    snapshot/restore in one of them.

### uncertainties and declared choices

hardware behavior this amendment fixes by declaration rather
than by verified knowledge. each is a place a hardware test
could prove the core wrong; none affects a program that
follows the documented protocol (enable by writing `0x0a` at
a bit-8-clear address, bank by writing 1–15 at a bit-8-set
address, treat the window as 512 nibbles at `0xa000`–
`0xa1ff`).

- enable decode: only the low nibble is compared, following
  this spec's MBC1 rule. documentation states the enabling
  value as `0x0a` in the low nibble; whether the hardware
  compares more bits is not verified here.
- bank register width: only the low four bits are stored,
  so writing `0x1f` selects bank 15. documentation gives a
  four-bit register; whether higher written bits are truly
  discarded on hardware, rather than ignored only because
  no cartridge wires them to anything, is not verified
  here, and on a 16-bank image the two readings agree.
- register decode extent: the bit-8 decode is applied
  across the whole `0x0000`–`0x3fff` range, as
  documentation describes the decode. a narrower reading —
  enable only in `0x0000`–`0x1fff`, bank only in `0x2000`–
  `0x3fff`, each still split by bit 8 — would differ only
  for writes like an enable at `0x2000` or a bank write at
  `0x1f00`, which documented-protocol programs do not make;
  criterion 3 pins this spec's reading so the choice is
  testable rather than folklore.
- mirror extent: the cells are mirrored across the full
  `0xa000`–`0xbfff` window by decoding only the low nine
  address bits, as documentation describes. whether every
  mirror is equally real on hardware, versus the upper
  mirrors being partially decoded, is not verified here;
  programs using only `0xa000`–`0xa1ff` cannot tell.
- header strictness: a nonzero ram size code on an MBC2
  type rejects. documentation describes the code as 0 for
  MBC2; if a real cartridge were found declaring otherwise,
  this rule would need a logged revision, and until then
  the family consistency rule governs.
- power-on contents are zero when no persistent bytes are
  supplied, and the window starts disabled with bank 1.
  hardware cell contents at power-on are arbitrary; the
  enable and bank power-on values follow the family
  convention stated for MBC1 and MBC3.

### provenance of this amendment

- sources: model knowledge of public hardware documentation
  for the Game Boy cartridge controllers — the community
  hardware reference tradition represented by Pan Docs and
  the GBDev community documentation (MBC2 cartridge type
  codes `0x05`/`0x06`, the address-bit-8 register decode,
  the four-bit rom bank register and 256-kilobyte limit,
  the 512 four-bit internal ram cells at `0xa000`–`0xa1ff`
  with mirroring and `0xf0` read-back, header rom and ram
  size codes) — restated in the reader team's own words,
  plus this spec's own persistent-storage, snapshot, and
  load-validation rules, which the 512-byte shape is chosen
  to fit. no web sources were consulted for this amendment.
- exclusions: no existing Game Boy emulator implementation,
  in any language, was fetched, read, or consulted for this
  amendment, and no code, pseudocode, comments, or code
  structure from any implementation is reproduced. the
  existing corebump implementations were not read. no
  commercial cartridge image was consulted. where the
  documentation knowledge runs out, the amendment declares
  a fixed behavior and labels it above rather than
  presenting a guess as hardware fact.
- model involvement and attestation: as in the sources
  section above, this amendment was authored by an llm
  (Muse Spark, in the reader team role) under the two-team
  clean-room process, with the same disclosed limits. the
  reader team attests that the amendment describes
  observable behavior only, that every simplification and
  uncertainty known to the reader is declared in the text,
  and that implementer questions will be answered as logged
  revisions rather than side-channel guidance.

## amendment 3: mode 3 fetch penalties

status: reader-side amendment to spec version 1. where it
conflicts with the modes-and-timing section above, this
amendment governs. it supersedes the declared simplification
that mode 3 length omits sprite-fetch and window-activation
extension.

- mode 3 length is 172 + (`SCX` modulo 8) + 6 if the window
  activates on the line + 6..11 per object fetched on the
  line. the window activates when the background/window plane
  is enabled, `LCDC` bit 5 is set, the window y condition
  holds, and `WX` is at most 166.
- only the first 10 objects overlapping the line (oam order)
  are fetched. fetched objects are considered leftmost first,
  oam order breaking ties. an object wholly right of the
  screen (`OAM` x at least 168) is never fetched and costs
  nothing. an object at x = 0 costs 11 dots for the first such
  object and the flat 6 thereafter.
- otherwise the cost is a flat 6-dot fetch plus, for the first
  object whose leftmost pixel falls in a given background or
  window tile, a wait of max(0, pixels of that tile strictly
  right of the leftmost pixel, minus 2). later objects in the
  same tile pay only the flat 6.
- the captured mode 3 end dot and first-pixel dot
  (92 + (`SCX` modulo 8)) are machine state. the first-pixel
  field is additive in the state schema: absent in older
  snapshots it derives as end dot minus 160, which is exact
  for snapshots written before fetch penalties existed.
- fetcher-exact stall placement within the line (which pixel
  each stall delays) remains unmodeled and caps picture
  timing; the mode 0 start dot is the modeled quantity.

acceptance: synthetic scenes assert the end dot for no
penalty, fine scroll alone, window alone, one object, two
objects in one tile, two objects in two tiles, x = 0 objects,
an offscreen-right object, and the stacked combination;
snapshot round-trip carries the captured end/first-pixel dots.

provenance: public hardware documentation (Pan Docs rendering
chapter, consulted 2027-01-01) restated in the reader team's
own words. no emulator implementation and no commercial
cartridge image was fetched, read, or consulted.
