# chip-8 behavioral spec

spec version: 1
status: reader-side behavioral spec for corebump slice zero
system: CHIP-8 (classic, as on the COSMAC VIP)
eventual implementation language: javascript (this document is not code)

## purpose and scope

this document describes the observable behavior of a classic CHIP-8
machine completely enough to implement a deterministic core from this
document plus the corebump platform spec, without consulting any
existing emulator implementation. it describes registers, memory,
timing, input, display, sound, edge cases, and the complete machine
state a snapshot must carry. it does not describe code structure.

in scope:

- the classic 35-opcode instruction set listed in the opcode table.
- 64 by 32 monochrome display, 16-key hexadecimal keypad, two timers,
  one tone output.
- one declared quirk profile (recommended below), deterministic
  execution, deterministic random numbers, snapshot/restore state.

out of scope, and the core must declare these absences rather than
silently approximating them:

- SUPER-CHIP and XO-CHIP extensions: no high-resolution mode, no
  16 by 16 sprites, no scrolling, no extra registers, no exit or
  flag-register opcodes. byte patterns that only have meaning in those
  extensions are handled by the invalid-opcode and `0nnn` rules below.
- the ETI-660 load-address variant (programs loaded at `0x600`). slice
  zero loads at `0x200` only.
- machine-code subroutine calls through `0nnn` (see that opcode).
- persistent storage: classic CHIP-8 hardware has none. the core
  declares no persistent-storage capability; the platform handshake for
  persistent bytes does not apply to this core.
- cycle-accurate timing of the original interpreter. timing here is a
  declared instruction-count model (see timing and quantum). the
  accuracy declaration must say so.

## notation

- all prose values are decimal unless prefixed with `0x`, in which case
  they are hexadecimal.
- an instruction is 16 bits, stored as two bytes, most significant byte
  first. instruction patterns are written as four hexadecimal digits or
  field letters:
  - `nnn`: the low 12 bits, an address from `0x000` to `0xfff`.
  - `nn`: the low 8 bits, a byte from 0 to 255.
  - `n`: the low 4 bits, from 0 to 15.
  - `x`: bits 8 to 11, a register index from 0 to 15.
  - `y`: bits 4 to 7, a register index from 0 to 15.
- `v0` to `vf` are the sixteen 8-bit general registers. `vx` and `vy`
  mean the registers selected by the `x` and `y` fields. `vf` doubles
  as the flag register for the instructions that say so.
- `i` is the index register. `pc` is the program counter. `sp` depth
  means the number of return addresses currently on the stack.
- arithmetic on registers wraps modulo 256. address arithmetic wraps as
  specified per case in the edge-case section; the general rule is that
  memory addresses are 12 bits and wrap modulo 4096.
- unless an opcode says otherwise, it advances `pc` to the next
  instruction, which is `pc + 2` modulo 4096. a taken skip advances
  `pc` by 4 modulo 4096 from the skip instruction itself. a skipped
  instruction has no effects at all: no register, memory, timer,
  display, random-state, or waiting-state change, and it does not count
  against the instruction budget.
- operand order rule, applying everywhere: an instruction reads all of
  its operand values from the state as it was before the instruction,
  computes its result, writes the destination register, and writes the
  flag `vf` last when the instruction defines a flag. the observable
  consequence is that when `x` is `f` (the destination is `vf` itself)
  and the instruction also sets a flag, the flag value is the final
  value of `vf`, not the arithmetic result. when `y` is `f`, the
  operand is the value `vf` held before the instruction. specific
  opcodes below restate this where it is easy to get wrong.

## machine model

### memory

- 4096 bytes of read/write memory, addresses `0x000` to `0xfff`.
- memory is unified: program bytes, data, font sprites, and sprite
  data all live in the same space. self-modifying code works:
  instruction fetch always reads current memory, with no cached copy
  observable to the program.
- memory map at power-on:

  | range | contents at power-on |
  | --- | --- |
  | `0x000` to `0x04f` | zero; reserved area below the font |
  | `0x050` to `0x09f` | the sixteen font sprites, 80 bytes total |
  | `0x0a0` to `0x1ff` | zero; reserved area above the font |
  | `0x200` to `0xfff` | program image loaded at `0x200`, zero after it |

- on the original hardware the region below `0x200` held the
  interpreter. in this core the whole 4096 bytes are writable ram, and
  writes below `0x200` are observable: a program can overwrite the font
  sprites, and later font-address or sprite reads see the overwritten
  bytes. this is a declared simplification, recorded in the manifest
  declarations list below. snapshots carry all 4096 bytes, so an
  overwritten font restores exactly.
- there is no memory protection, no banking, and no separate video
  memory. the display is separate state (below), not memory-mapped.

### program load

- load address is `0x200`. `pc` starts at `0x200`.
- a program image is 1 to 3584 bytes (`0xe00` bytes maximum, filling
  `0x200` to `0xfff`). an empty image and an image larger than 3584
  bytes are rejected at load time.
- loading resets the machine to the power-on state first, then copies
  the image in at `0x200`. a rejected load leaves the previous machine
  state completely untouched; validation happens before any mutation.
  the shape of the rejection error is implementer choice, must declare
  in manifest documentation, but the no-mutation behavior is fixed.
- the quirk profile, the random seed, and the instruction budget are
  session configuration chosen at load time and immutable for the
  session. they are recorded in the session/replay header and in every
  snapshot header. the core must not switch profile based on the
  program image (for example by hash lookup) in slice zero; if a shell
  offers per-program profile selection, the selected profile is chosen
  before load and recorded the same way, so replay needs no lookup.

### registers

- `v0` to `vf`: sixteen 8-bit registers, zero at power-on. `vf` is an
  ordinary register for instructions that do not define a flag effect,
  and the flag for those that do.
- `i`: the index register. it holds a 16-bit unsigned value, zero at
  power-on, wrapping modulo 65536 when arithmetic exceeds that.
  memory accesses through `i` use the low 12 bits of `i` (plus offset,
  see edge cases). keeping the full 16 bits matters because `fx1e` can
  push `i` past `0xfff` and a snapshot must restore the exact value.
- `pc`: 12-bit program counter, `0x200` at power-on, always in the
  range `0x000` to `0xfff` because every advance, jump, call, and
  return wraps modulo 4096.
- stack: sixteen return-address slots, each a 12-bit address, separate
  from memory (not memory-mapped; programs cannot read or write it
  except through call and return). stack depth is 0 at power-on and
  ranges from 0 to 16. slots above the current depth are not machine
  state; in a snapshot they are canonically zero.

### timers

- delay timer: 8-bit, zero at power-on. counts down at 60 per nominal
  second (once per quantum, see timing), stopping at zero. programs
  read it with `fx07` and set it with `fx15`.
- sound timer: 8-bit, zero at power-on. counts down the same way. set
  with `fx18`; there is no opcode to read it. while it is above zero
  the tone output is active for that quantum (see sound).
- neither timer wraps below zero, and neither is affected by anything
  except its set opcode and the per-quantum tick. in particular, the
  key-wait and display-wait stalls do not pause the timers; time
  passes during a stall. a faulted machine is the one exception: its
  timers freeze (see faults).

### display

- 64 pixels wide, 32 pixels tall, monochrome: each pixel is on or
  off. origin is the top-left corner; x increases to the right, y
  increases downward. all pixels are off at power-on.
- the core emits one video frame per quantum: the 64 by 32 pixel
  state after that quantum's instructions have executed. colors,
  scaling, and any persistence or ghosting effect are shell rendering
  choices, not core state, and must not feed back into execution.
- drawing is exclusive-or: drawing a set sprite bit over an on pixel
  turns it off, and that 1-to-0 transition is the collision signal
  reported in `vf` by the draw opcode. drawing over an off pixel
  turns it on. sprite bits that are zero never change a pixel.

### keypad and input

- sixteen keys, values `0x0` to `0xf`, in this physical layout:

  | | | | |
  | --- | --- | --- | --- |
  | `1` | `2` | `3` | `c` |
  | `4` | `5` | `6` | `d` |
  | `7` | `8` | `9` | `e` |
  | `a` | `0` | `b` | `f` |

- the core's declared input subset is exactly these sixteen keys, one
  down/up bit each. mapping physical controls (base pad, keyboard,
  touch) onto key values is the shell/control-surface layer's job,
  done before the input frame exists, so replay and netplay carry
  key-value frames only.
- input is sampled once per quantum: each quantum receives one input
  frame, a 16-bit mask of which keys are down, and that mask is held
  constant for the whole quantum. a key press that is present in no
  input frame is never observed by the machine. presenting held state
  faithfully per quantum is the shell's responsibility; the input
  stream (one mask per quantum, in order, plus the session header) is
  the complete input record for replay.

### sound

- one tone output. it is active for a quantum exactly when the sound
  timer is above zero after that quantum's instructions execute and
  the machine is not faulted. setting the sound timer to 1 therefore
  sounds for one quantum; setting it to 0 silences the tone from that
  quantum onward.
- waveform, frequency, sample rate, and amplitude are implementer
  choice, must declare in manifest. the choice must not introduce
  hidden state: either the emitted samples for a quantum are a
  deterministic function of declared configuration, the tone-active
  flag, and the quantum index, or any oscillator phase that persists
  across quanta is added to the snapshot state under a bumped state
  schema version. the recommendation is the first option: no audio
  phase in machine state.

### power-on state

a fresh instance, and equivalently a power cycle (the shell recreates
the instance; reset is not a core operation and there is no reset
opcode or reset input on this machine), has:

- memory zero except the font sprites at `0x050` and, after load, the
  program image at `0x200`.
- `v0` to `vf` all zero, `i` zero, `pc` equal to `0x200`, stack depth
  0 with all slots zero.
- delay and sound timers zero, display all off.
- no key-wait in progress, no fault, last input mask zero.
- random state equal to the session seed (see random numbers).
- quantum index 0, meaning zero quanta completed.
- registers and memory are never randomized at power-on. some
  interpreters randomize them; this core declares the deterministic
  zero state, because replay from program plus input stream must be
  exact.

## font sprites

- sixteen sprites, one per hexadecimal digit `0` to `f`, each 4 pixels
  wide and 5 rows tall, one byte per row, most significant bit
  leftmost. the four used bits are the high nibble of each byte; the
  low nibble is zero.
- the font base address is `0x050`, so digit `d` occupies the five
  bytes starting at `0x050 + 5 * d`, ending at `0x09f` for digit `f`.
  the font base is a declared constant: programs are expected to use
  `fx29` rather than hard-coding it, but a program that reads memory
  directly can observe it, so it is part of the declared configuration
  and of snapshot validation.
- the sprite bytes, row by row, digit by digit:

  | digit | row bytes |
  | --- | --- |
  | `0` | `0xf0 0x90 0x90 0x90 0xf0` |
  | `1` | `0x20 0x60 0x20 0x20 0x70` |
  | `2` | `0xf0 0x10 0xf0 0x80 0xf0` |
  | `3` | `0xf0 0x10 0xf0 0x10 0xf0` |
  | `4` | `0x90 0x90 0xf0 0x10 0x10` |
  | `5` | `0xf0 0x80 0xf0 0x10 0xf0` |
  | `6` | `0xf0 0x80 0xf0 0x90 0xf0` |
  | `7` | `0xf0 0x10 0x20 0x40 0x40` |
  | `8` | `0xf0 0x90 0xf0 0x90 0xf0` |
  | `9` | `0xf0 0x90 0xf0 0x10 0xf0` |
  | `a` | `0xf0 0x90 0xf0 0x90 0x90` |
  | `b` | `0xe0 0x90 0xe0 0x90 0xe0` |
  | `c` | `0xf0 0x80 0x80 0x80 0xf0` |
  | `d` | `0xe0 0x90 0x90 0x90 0xe0` |
  | `e` | `0xf0 0x80 0xf0 0x80 0xf0` |
  | `f` | `0xf0 0x80 0xf0 0x80 0x80` |

- minor font-shape variants exist between interpreters (for example
  the digit `1` or `4` drawn differently). the table above is the
  declared set for this core; changing it is a configuration change
  that must be declared and versioned, because snapshots and hashes
  depend on memory contents.

## instruction fetch

- the instruction at `pc` is the two bytes at `pc` and at
  `(pc + 1)` modulo 4096, first byte most significant. fetch at
  `pc` equal to `0xfff` therefore wraps: the second byte comes from
  `0x000`.
- `pc` need not be even. jumping or falling through to an odd address
  is legal and fetches the unaligned pair there. there is no alignment
  fault.
- fetch reads current memory every time, so an instruction overwritten
  by an earlier store executes in its new form.

## opcode table

35 classic opcodes. for each: the pattern, a short name, and the
complete observable behavior, including flag effects and `pc` effects.
"next" means `pc + 2` modulo 4096 and "skip" means `pc + 4` modulo
4096, both measured from the instruction itself. anything not
mentioned as changing does not change.

| pattern | name | behavior |
| --- | --- | --- |
| `0nnn` | machine call | no operation in this core, except the two patterns below which take precedence. `pc` moves to next. no register, memory, flag, timer, or display change. on the original hardware this called interpreter machine code; that is out of scope and declared. |
| `00e0` | clear display | all 2048 pixels off. `vf` unchanged. `pc` moves to next. does not trigger display wait. |
| `00ee` | return | if stack depth is 0, fault (stack underflow, see faults). otherwise depth decreases by 1 and `pc` becomes the popped return address. |
| `1nnn` | jump | `pc` becomes `nnn`. |
| `2nnn` | call | if stack depth is 16, fault (stack overflow). otherwise the return address (next) is pushed, depth increases by 1, and `pc` becomes `nnn`. |
| `3xnn` | skip if equal to byte | skip if `vx` equals `nn`, else next. |
| `4xnn` | skip if not equal to byte | skip if `vx` does not equal `nn`, else next. |
| `5xy0` | skip if registers equal | skip if `vx` equals `vy`, else next. |
| `6xnn` | load byte | `vx` becomes `nn`. `vf` changes only if `x` is `f`, as the destination. next. |
| `7xnn` | add byte | `vx` becomes `(vx + nn)` modulo 256. no flag: `vf` is unchanged unless `x` is `f`, in which case it receives the sum like any destination. next. |
| `8xy0` | copy register | `vx` becomes the pre-instruction value of `vy`. next. |
| `8xy1` | or | `vx` becomes `vx` bitwise-or `vy`. flag behavior is quirk 5: under the recommended profile `vf` becomes 0 after the result is written (so if `x` is `f`, the final value is 0). next. |
| `8xy2` | and | `vx` becomes `vx` bitwise-and `vy`. flag as `8xy1`. next. |
| `8xy3` | xor | `vx` becomes `vx` bitwise-xor `vy`. flag as `8xy1`. next. |
| `8xy4` | add registers | sum is `vx + vy` from pre-instruction values. `vx` becomes sum modulo 256, then `vf` becomes 1 if the sum exceeded 255, else 0. if `x` is `f`, the carry is the final value. next. |
| `8xy5` | subtract | difference is `vx - vy` from pre-instruction values. `vx` becomes difference modulo 256, then `vf` becomes 1 if `vx` was greater than or equal to `vy` (no borrow), else 0. equality gives result 0 and `vf` 1. if `x` is `f`, the flag is the final value. next. |
| `8xy6` | shift right | quirk 1. recommended profile: the source is `vy`. `vx` becomes `vy` divided by 2 (logical shift right, zero into the top bit), then `vf` becomes the bit shifted out, the old least significant bit of `vy`. `vy` itself is unchanged unless `x` equals `y`, in which case the result lands in it; if `x` is `f`, the shifted-out bit is the final value. next. |
| `8xy7` | subtract reversed | difference is `vy - vx` from pre-instruction values. `vx` becomes difference modulo 256, then `vf` becomes 1 if `vy` was greater than or equal to `vx` (no borrow), else 0. if `x` is `f`, the flag is the final value. next. |
| `8xye` | shift left | quirk 1. recommended profile: the source is `vy`. `vx` becomes `(vy * 2)` modulo 256, then `vf` becomes the bit shifted out, the old most significant bit of `vy`. `vy` unchanged unless `x` equals `y`; if `x` is `f`, the shifted-out bit is the final value. next. |
| `9xy0` | skip if registers differ | skip if `vx` does not equal `vy`, else next. |
| `annn` | load index | `i` becomes `nnn` (zero-extended to 16 bits). next. |
| `bnnn` | jump with offset | quirk 3. recommended profile: `pc` becomes `(nnn + v0)` modulo 4096, using the pre-instruction `v0`. |
| `cxnn` | random | the random generator advances exactly once (see random numbers), producing a random byte. `vx` becomes that byte bitwise-and `nn`. the generator advances even when `nn` is 0, so a masked-to-zero random still changes later random values. if `x` is `f`, `vf` receives the masked result; there is no flag. next. |
| `dxyn` | draw sprite | draw the `n`-row sprite whose bytes are in memory starting at `i` (each row byte read from `(i + row)` modulo 4096 in the low-12-bit sense of the edge cases), at starting position (`vx` modulo 64, `vy` modulo 32), coordinates read before any flag write. each row byte is 8 pixels, most significant bit leftmost. set bits toggle pixels by exclusive-or. `vf` becomes 1 if any toggled pixel went from on to off, else 0, written after drawing, so if `x` or `y` is `f` the coordinate still uses the old `vf` and the collision flag is the final value. edge behavior is quirk 4; timing is quirk 6. `n` equal to 0 draws nothing and sets `vf` to 0 (the 16-row meaning belongs to SUPER-CHIP and is out of scope). next, subject to display wait. |
| `ex9e` | skip if key down | the key value is `vx` modulo 16 (low nibble; declared choice, see edge cases). skip if that key is down in the current quantum's input mask, else next. |
| `exa1` | skip if key up | the key value is `vx` modulo 16. skip if that key is not down in the current input mask, else next. |
| `fx07` | read delay timer | `vx` becomes the current delay timer value. next. |
| `fx0a` | wait for key | blocking; full semantics in the key-wait section. on completion `vx` becomes the captured key value `0x0` to `0xf` and `pc` moves to next. |
| `fx15` | set delay timer | delay timer becomes `vx`. next. |
| `fx18` | set sound timer | sound timer becomes `vx`. next. |
| `fx1e` | add to index | `i` becomes `(i + vx)` modulo 65536. `vf` is unchanged, including when the sum passes `0xfff` (declared choice; some interpreters set `vf` on overflow past `0xfff`, this core does not). if `x` is `f`, the operand is the pre-instruction `vf` and `vf` itself does not change. next. |
| `fx29` | font address | `i` becomes `0x050 + 5 * (vx modulo 16)`. the low nibble of `vx` selects the digit. next. |
| `fx33` | store decimal | the decimal representation of `vx` as three digits: hundreds digit at address `i`, tens at `i + 1`, ones at `i + 2`, each address taken modulo 4096 in the low-12-bit sense. example: `vx` equal to 237 stores 2, then 3, then 7. `i` itself is unchanged. next. |
| `fx55` | store registers | store `v0` through `vx` inclusive, in order, to memory starting at `i`: `v0` at `i`, `v1` at `i + 1`, and so on, each address modulo 4096 in the low-12-bit sense. when `x` is `f`, `vf` is stored like any register. index behavior afterward is quirk 2. next. |
| `fx65` | load registers | load `v0` through `vx` inclusive, in order, from memory starting at `i`, each address modulo 4096 in the low-12-bit sense. when `x` is `f`, `vf` receives the loaded byte. index behavior afterward is quirk 2. next. |

patterns not in the table are invalid opcodes (see faults), namely:

- `5xyn` with `n` not 0.
- `8xyn` with `n` one of `8`, `9`, `a`, `b`, `c`, `d`, `f`.
- `9xyn` with `n` not 0.
- `exnn` with `nn` neither `0x9e` nor `0xa1`.
- `fxnn` with `nn` not one of `0x07`, `0x0a`, `0x15`, `0x18`, `0x1e`,
  `0x29`, `0x33`, `0x55`, `0x65`.

every other 16-bit pattern is a valid instruction, including `0nnn`
patterns other than `00e0` and `00ee`, which are no-operations as
specified, and `dxyn` with `n` equal to 0.

## key wait semantics

`fx0a` is the one blocking instruction. its behavior is defined in
terms of quanta and input masks, because input only changes at quantum
boundaries.

- the machine has a key-wait state with three phases: not waiting,
  waiting for a press, and waiting for a release. the state also
  remembers the destination register index `x` and, in the release
  phase, the captured key value.
- when `fx0a` executes and no key is down in the current input mask:
  the machine enters waiting-for-press with destination `x`, `pc`
  stays on the `fx0a` instruction, and the rest of the current
  quantum's instruction budget is discarded (time still passes: timers
  tick, the frame is emitted). the executing `fx0a` counts as one
  executed instruction in that quantum.
- when `fx0a` executes and at least one key is down: the lowest-valued
  down key is captured, the machine enters waiting-for-release with
  destination `x` and the captured key, `pc` stays on the `fx0a`, and
  the rest of the budget is discarded the same way.
- at the start of each later quantum while waiting for a press: if no
  key is down in that quantum's mask, the whole quantum is consumed
  waiting (no instructions execute; timers tick; frame emitted). if a
  key is down, the lowest-valued down key is captured, the phase
  becomes waiting-for-release, and the whole quantum is consumed.
- at the start of each later quantum while waiting for a release: if
  the captured key is still down, the whole quantum is consumed
  waiting. other keys going up or down do not matter. if the captured
  key is up, the wait completes before any instruction executes that
  quantum: `vx` (the remembered destination) becomes the captured key
  value, the wait state clears, `pc` moves to the instruction after
  the `fx0a`, and the quantum then executes its full instruction
  budget normally. completion itself does not consume budget.
- consequences worth declaring: a key already held when `fx0a`
  executes is accepted as the press (it is captured immediately), but
  the program does not resume until that key is released and a new
  quantum begins. holding a key therefore cannot retrigger a second
  `fx0a` by itself; the second wait needs the key to be down in a
  later quantum after release, or a different key. the lowest-key rule
  for simultaneous keys is a declared deterministic choice.
- this press-then-release behavior is quirk 8 in the quirks section.
  the alternative, completing on press alone, changes both timing and
  retrigger behavior and must be declared if ever used.

## timing and quantum

recommendation, stated as the definition for slice zero:

- one quantum is one nominal 60-per-second frame period. the core
  advances logical time only when the shell runs a quantum; it never
  reads a wall clock. host pacing, speed multipliers, and pause are
  shell concerns outside the core.
- each quantum has a fixed instruction budget of 12 instructions,
  which is 720 instructions per nominal second. every executed
  instruction costs exactly 1 against the budget, regardless of type.
  this uniform cost is the declared timing model; it is not a claim
  about original interpreter cycle counts, and the accuracy
  declaration must label timing as an instruction-count model.
  changing the budget is a configuration change: it is recorded in the
  manifest, the session header, and every snapshot header, and a
  replay or snapshot restore with a different budget is a different
  timing configuration, not a silent variation.
- order of events inside one quantum, exactly:
  1. the shell supplies one input mask for the quantum. it becomes the
     machine's last input mask and is held constant all quantum.
  2. if the machine is faulted: no instructions execute, timers do not
     tick, the tone is inactive, the emitted frame is the frozen
     display, and the quantum index still increments by 1. input is
     recorded in the stream by the shell but ignored by the machine.
  3. if a key wait is in progress, the wait rules above are applied
     first. a quantum consumed by waiting executes no instructions. a
     wait that completes at this step falls through to execution with
     the full budget.
  4. instructions execute one at a time until the budget of 12 is
     spent, or until a display-wait stall, a key-wait entry, or a
     fault stops execution early. unspent budget is discarded, never
     carried into the next quantum.
  5. the video frame for the quantum is the display state after
     execution. the tone is active for the quantum exactly when the
     sound timer is above zero at this point and the machine is not
     faulted.
  6. if the machine is not faulted, each timer that is above zero
     decreases by 1. this includes quanta consumed by key wait or cut
     short by display wait. a fault stops the tick for the quantum in
     which the fault occurred and all later quanta.
  7. the quantum index increments by 1. the machine is now at a
     quantum boundary, which is where snapshots are taken.
- timer consequences of this order: a delay timer set to 1 during a
  quantum reads as 1 for the rest of that quantum and becomes 0 at its
  end, so a polling loop sees the wait end in the next quantum. a
  sound timer set to 1 sounds for exactly that quantum. a timer value
  read by `fx07` is always the value as of the last tick or set,
  never a mid-quantum partial decrement; there is no sub-quantum timer
  phase in machine state.
- display wait (quirk 6) under this model: executing `dxyn` draws
  immediately, so the sprite is in the frame emitted for that quantum,
  and then execution stalls for the rest of the quantum. the next
  instruction executes in the next quantum. a program that draws a
  sprite and then redraws it to erase it therefore shows the sprite
  for at least one full frame, which is the behavior original
  programs relied on to avoid flicker. `dxyn` triggers the stall even
  when `n` is 0 or every pixel is clipped or wrapped off a visible
  change; the stall is a property of executing the opcode, declared
  as such. if `dxyn` is the twelfth instruction of the budget, the
  stall has no additional effect.
- determinism statement: given the same program image, the same
  session configuration (profile, budget, seed), and the same sequence
  of input masks, the machine state at every quantum boundary is
  identical across runs and across snapshot/restore. nothing else is
  an input: no wall clock, no host randomness, no rendering state.

## random numbers

the `cxnn` opcode needs a random byte, and hardware entropy would
break determinism and replay. the core therefore uses a seeded
deterministic generator whose entire state is machine state.

- generator: a 32-bit xorshift generator, declared by the algorithm
  identifier `xorshift32-13-17-5-msb-v1`. its state is one unsigned
  32-bit nonzero integer.
- advancing the generator once means, with all arithmetic modulo
  2 to the 32nd power: exclusive-or the state with the state shifted
  left by 13; then exclusive-or the result with itself shifted right
  by 17; then exclusive-or the result with itself shifted left by 5.
  the random byte produced by that advance is the most significant
  8 bits of the new state.
- `cxnn` advances the generator exactly once per execution and stores
  the produced byte bitwise-and `nn`, as specified in the opcode
  table. no other opcode, timer tick, input event, or quantum boundary
  advances it.
- seeding: the session configuration carries a 32-bit seed, recorded
  in the session/replay header. the default seed, when the shell
  supplies none, is `0x9e3779b9`. a supplied seed of 0 is remapped to
  `0x9e3779b9`, because zero is a fixed point of the generator. the
  initial generator state is the (remapped) seed.
- snapshots carry the current generator state, not merely the seed, so
  restoring mid-session continues the sequence exactly. the algorithm
  identifier is part of snapshot validation: a snapshot taken under a
  different generator algorithm must not restore silently.
- this is a declared substitution for hardware randomness. the
  accuracy declaration must name it: random values are deterministic
  and reproducible, not hardware-entropy faithful.

## quirks and variants

behavior diverges between the original COSMAC VIP interpreter and
common later interpreters (the SUPER-CHIP lineage and the many
interpreters modeled on it) in the areas below. the core must be
deterministic and must declare its choices individually in the
manifest, not only by profile name, because profiles are shorthand and
individual declarations are what a reader or a test can check.

recommendation for slice zero: declare and implement the original
hardware behavior in every quirk below, as one named default profile,
`vip`. rationale: slice zero is the reference core for the platform's
accuracy and provenance claims, and a profile that matches the
original machine makes the accuracy declaration simple and honest.
the cost is also declared: programs written for later interpreters
that assume the modern variant of a quirk can misbehave under `vip`,
in the specific ways each quirk describes. supporting additional
selectable profiles later is a configuration feature, not a behavior
change: whether slice zero ships only `vip` or also a modern profile
is implementer choice, must declare in manifest (supported profiles
and the default), and the active profile is recorded in the session
header and every snapshot. a snapshot must not restore under a
different active profile than the one it was taken under.

the quirks:

1. shift source (`8xy6`, `8xye`).
   - original: `vy` is the source. `vx` receives `vy` shifted, `vf`
     receives the bit shifted out of `vy`, `vy` is unchanged (unless
     `x` equals `y`).
   - modern variant: `vx` is shifted in place and `vy` is ignored.
   - recommendation: original, `vy` source. declare as
     `shift_source: vy`.
2. load/store index increment (`fx55`, `fx65`).
   - original: after the transfer, `i` increases by `x + 1` (modulo
     65536), so it points just past the transferred block. this
     happens for both store and load, including when `x` is 0, where
     `i` increases by 1.
   - modern variant: `i` is unchanged by the transfer.
   - recommendation: original, increment by `x + 1`. declare as
     `load_store_index: increment`.
3. jump offset register (`bnnn`).
   - original: target is `nnn + v0`, modulo 4096.
   - modern variant: the instruction is read as `bxnn`, where `x` is
     the high nibble of `nnn`, and the target is `xnn + vx`, modulo
     4096.
   - recommendation: original, `v0` offset. declare as
     `jump_offset: v0`.
4. sprite edges (`dxyn`).
   - both variants agree the starting position is (`vx` modulo 64,
     `vy` modulo 32).
   - original: sprite pixels that fall past the right or bottom edge
     wrap around to the opposite edge. a wrapped pixel toggles and
     can collide exactly like an unwrapped one.
   - modern variant: pixels past the right or bottom edge are
     clipped: not drawn, not toggled, and never counted as collision.
   - recommendation: original, wrap. declare as
     `sprite_edges: wrap`. note the interaction with the starting
     position rule: a sprite starting at x equal to 60 with width 8
     draws its last four columns at x equal to 0 to 3 under wrap, and
     does not draw them under clip.
5. logic-operation flag (`8xy1`, `8xy2`, `8xy3`).
   - original: `vf` becomes 0 after the operation, written after the
     result, so with `x` equal to `f` the final value is 0.
   - modern variant: `vf` is left unchanged (except as destination
     when `x` is `f`).
   - recommendation: original, reset to 0. declare as
     `logic_flag: reset`.
6. display wait (`dxyn`).
   - original: drawing is synchronized to the display refresh, so at
     most one draw completes per frame period and execution stalls
     until the next period after a draw.
   - modern variant: no wait; any number of draws execute as fast as
     the instruction budget allows.
   - recommendation: original, modeled at quantum granularity as
     defined in timing: `dxyn` draws, then the rest of the quantum's
     budget is discarded. declare as `display_wait: quantum`. the
     accuracy declaration must note the granularity: this reproduces
     the one-draw-per-frame observable, not the sub-frame phase of
     the original refresh interrupt.
7. index-add flag (`fx1e`).
   - variants: some interpreters set `vf` to 1 when `i + vx` passes
     `0xfff` and 0 otherwise; others leave `vf` unchanged. the
     original behavior is the unchanged flag.
   - recommendation: `vf` unchanged. declare as
     `index_add_flag: unchanged`.
8. key wait release (`fx0a`).
   - original: the wait completes only after the captured key is
     released, as specified in the key-wait section.
   - modern variant: the wait completes as soon as a key is down, and
     a held key can immediately satisfy a following wait.
   - recommendation: original, wait for release. declare as
     `key_wait: press_and_release`.

further declared choices that are sometimes mistaken for quirks, each
of which the manifest must also carry:

- font base `0x050` and the font byte table in this spec.
- load address `0x200`; ETI-660 variant unsupported.
- `0nnn` is a no-operation; machine-code calls unsupported.
- `dxyn` with `n` equal to 0 draws nothing, sets `vf` to 0, and still
  triggers display wait.
- key value for `ex9e`/`exa1` is `vx` modulo 16, and digit for
  `fx29` is `vx` modulo 16.
- simultaneous keys in `fx0a` resolve to the lowest key value.
- memory addresses wrap modulo 4096 (edge cases), rather than
  faulting.
- power-on registers and memory are zero, never randomized.
- instruction budget 12 per quantum, timers tick at quantum end.
- random generator algorithm and default seed as specified.

## edge cases and faults

### faults

three conditions fault the machine: stack overflow, stack underflow,
and invalid opcode. fault behavior is identical in shape for all
three, and is a declared design choice of this core (the original
hardware had no such clean fault state; programs that trigger these
conditions are buggy or written for another variant, and the core's
job is to fail deterministically and inspectably rather than wrap
silently):

- the faulting instruction has no partial effects. validation happens
  before mutation: an overflowing call pushes nothing and does not
  jump; an underflowing return does not change `pc`; an invalid opcode
  changes nothing.
- `pc` remains pointing at the faulting instruction. the machine
  records a fault code (`stack_overflow`, `stack_underflow`, or
  `invalid_opcode`), the faulting `pc`, and the fetched 16-bit opcode
  word.
- from then on the machine is frozen: quanta still advance the quantum
  index and emit the frozen frame with tone inactive, but no
  instructions execute and timers do not tick, including in the
  quantum where the fault occurred.
- the only exits from the faulted state are power cycle (new instance
  or reload) and restoring a snapshot taken before the fault.
- fault code encoding in the snapshot is implementer choice, must
  declare in the state schema, but the three-way distinction, the
  faulting `pc`, and the opcode word are required state.

### stack boundaries

- call at depth 16 faults with stack overflow; return at depth 0
  faults with stack underflow. depth never wraps and slots are never
  silently reused.
- the return address pushed by call is the address of the next
  instruction, `(pc + 2)` modulo 4096, including when the call sits at
  `0xffe` or `0xfff` and the return address wraps to `0x000` or
  `0x001`.

### memory boundaries

- every memory access address is computed modulo 4096. concretely:
  instruction fetch wraps its second byte; sprite row reads for
  `dxyn` wrap from `0xfff` to `0x000`; `fx33` digit stores wrap;
  `fx55` and `fx65` transfers wrap mid-block, so storing `v0` to `vf`
  starting at `0xff8` writes the last eight registers to
  `0x000` to `0x007`. no memory access faults.
- because `i` is 16 bits, accesses use `(i + offset)` modulo 4096,
  which is the low 12 bits of the sum. an `i` of `0x1234` therefore
  accesses memory starting at `0x234`. `annn` and `fx29` always leave
  `i` inside the 12-bit range; only `fx1e` and the load/store
  increment can push it beyond, and both wrap `i` itself modulo 65536.
- jump and call targets are already 12-bit; the offset jump wraps its
  sum modulo 4096. skip and next-instruction advances wrap modulo
  4096, so a taken skip at `0xffe` lands at `0x002`.

### register and flag corners

- the operand order rule governs all `x` equal to `f` and `y` equal
  to `f` cases; the opcode table states the outcome per opcode. two
  cases deserve emphasis because implementations diverge: arithmetic
  with `x` equal to `f` leaves the flag, not the result, in `vf`; and
  logic operations with `x` equal to `f` under the recommended profile
  leave 0 in `vf`, because the flag reset is written last.
- `7xnn` and `fx1e` never touch `vf` as a flag. `6xnn`, `cxnn`,
  `fx07`, `fx0a`, and `fx65` write `vf` only as an ordinary
  destination when `x` is `f`.
- subtraction flags are not-borrow: `vf` is 1 exactly when no borrow
  occurred, including the equality case. addition flag is carry-out.
  shift flags are the single bit shifted out.
- `fx55` stores the current `vf` when `x` is `f`; `fx65` overwrites
  `vf` with the loaded byte when `x` is `f`. neither treats `vf`
  specially.

### display corners

- starting coordinates are reduced modulo the display size before
  drawing, so `vx` equal to 200 starts at x equal to 8. this is
  separate from quirk 4, which governs pixels past the edge after the
  start.
- sprite bytes of zero toggle nothing and cannot collide. collision
  is reported if and only if at least one pixel actually toggled from
  on to off during this draw, counting wrapped pixels under the
  recommended profile.
- clearing the display does not change `vf`, and drawing does not
  change any register except `vf` (and `vx`/`vy` only in the sense
  that `vf` may be one of them, per the operand order rule).

### key corners

- `ex9e` and `exa1` test the key `vx` modulo 16 against the current
  quantum's mask. a `vx` of `0x1a` therefore tests key `a`. this
  masking is a declared choice; the alternative, treating values
  above `0xf` as no key, is not this core's behavior.
- key state has no memory across quanta except the key-wait state and
  the recorded last input mask. there is no key-release event queue
  and no auto-repeat in the core; both, if a shell wants them, are
  expressed through the masks it supplies.

### timer and sound corners

- setting a timer to 0 stops it immediately: the delay timer reads 0
  from that instruction onward, and the tone is inactive for that
  quantum and later ones until set again.
- reading the delay timer in the same quantum it was set returns the
  set value, because the tick happens at quantum end.
- the sound timer cannot be read; its only observable is tone
  activity per quantum.

### random corners

- `cxnn` with `nn` equal to 0 stores 0 and still advances the
  generator. a skipped `cxnn` does not advance it. a `cxnn` in a
  quantum consumed by key wait or display wait does not execute and
  does not advance it.

## complete machine state

this enumeration is the input to the universal state schema: the
schema is this list made machine-readable, versioned together with
this spec. a snapshot is complete for slice zero when restoring it
into a core with the same declared configuration and continuing
produces exactly the state sequence of never having stopped, checked
by state hash at quantum boundaries. the recommendation is that slice
zero needs no core-private extension section: everything below is the
whole state, and the completeness declaration says so. if an
implementer adds private state anyway, the snapshot header must
declare it and declare that inter-core restore may lose fidelity.

### snapshot header and configuration (validated on restore)

these fields travel with the snapshot and must match the restoring
core's configuration, or restore is rejected without mutating the
current machine:

- state schema version.
- this behavioral spec version (1).
- quirk profile name and each individual quirk declaration from the
  quirks section.
- instruction budget per quantum (12).
- font base address (`0x050`) and load address (`0x200`).
- random generator algorithm identifier
  (`xorshift32-13-17-5-msb-v1`) and the session seed.
- program image hash and program image size, so a snapshot cannot
  silently restore against a different program. the hash algorithm is
  implementer choice, must declare in the state schema.
- input-manifest hash, identifying the declared input subset (the
  sixteen keys) the session was recorded with.
- core identity and version, and a completeness declaration (complete,
  or complete plus labeled private extension).
- timestamp. informational only: excluded from state equality and
  from the state hash, and never an input to execution.

### mutable machine state (the snapshot body)

every field below is required. ranges are part of the schema; a
snapshot with an out-of-range field is rejected without mutation.

| field | range / shape | notes |
| --- | --- | --- |
| loaded flag | boolean | whether a program image has been loaded into this instance |
| memory | 4096 bytes | the whole address space, including font area and any overwrites |
| registers `v0` to `vf` | 16 bytes | in register order |
| index register `i` | 0 to 65535 | full 16 bits, not masked |
| program counter `pc` | 0 to 4095 | points at the next instruction to execute, or at the faulting or waiting instruction in those states |
| stack slots | 16 addresses, each 0 to 4095 | slots at or above the depth are canonically zero |
| stack depth | 0 to 16 | |
| delay timer | 0 to 255 | value as of the last tick or set |
| sound timer | 0 to 255 | |
| display | 64 by 32 pixels, each on or off | row-major from the top-left is the recommended schema order; padding bits, if the encoding packs pixels, are canonically zero |
| random state | unsigned 32-bit, nonzero | current generator state, not the seed |
| quantum index | unsigned 64-bit count | quanta completed; increments even while faulted or waiting |
| key-wait phase | not waiting / waiting for press / waiting for release | |
| key-wait destination | register index 0 to 15 | canonically 0 when not waiting |
| key-wait captured key | key value 0 to 15 | meaningful only in waiting-for-release; canonically 0 otherwise |
| last input mask | 16 bits | the mask supplied for the most recently completed quantum; zero before the first quantum |
| fault flag and code | not faulted, or one of the three fault codes | |
| fault `pc` and opcode | address 0 to 4095, 16-bit word | meaningful only when faulted; canonically 0 otherwise |
| execution phase | at quantum boundary, plus remaining budget and stall flags if mid-quantum snapshots are supported | see below |

on execution phase: the recommendation for slice zero is that
snapshots are taken and restored only at quantum boundaries, so the
phase field carries the single canonical boundary value and remaining
budget is canonically the full budget. supporting snapshot or restore
mid-quantum (for example alongside an instruction-step capability) is
implementer choice, must declare in manifest; if supported, the phase
must additionally carry the instructions remaining in the current
quantum, whether a display-wait stall is in effect, the current
quantum's input mask, and whether the end-of-quantum timer tick is
still pending, because all four affect continuation. a core that does
not support mid-quantum snapshots must reject a snapshot whose phase
is not the boundary value.

### derived and host state (explicitly not machine state)

- tone-active for a quantum: derived from the sound timer and fault
  flag. audio waveform phase: absent under the recommended sound
  model; if an implementation introduces it, it becomes required
  state under a bumped schema version, as stated in the sound
  section.
- display-dirty or frame-changed flags: derived by comparing frames;
  not state.
- wall-clock time, host pacing, rendering colors and scale, physical
  control mapping, and shell library data: host state, never in the
  snapshot body and never an input to execution.

### canonical form, equality, and hashing

- canonicalization rules above (zeroed unused stack slots, zeroed
  wait and fault fields when inactive, zeroed display padding) exist
  so that two snapshots of the same machine state are byte-identical
  under a given schema encoding, and state equality is field-by-field
  equality of the mutable state under the same configuration.
- the state hash is computed over the canonical encoding of the
  schema version, the quirk declarations, the instruction budget, the
  random algorithm identifier, and the full mutable state. it excludes
  the timestamp and the core identity/version, so that a second core
  restoring the same snapshot can be checked for identical
  continuation by hash. the hash algorithm and the snapshot binary
  encoding (field order, integer widths and byte order, pixel packing)
  are implementer choice, must declare in the published state schema,
  and changing either is a schema version bump.
- restore validation, all before any mutation: schema version
  supported, configuration fields match the restoring core, program
  hash matches the loaded program, every field in range, random state
  nonzero, stack depth at most 16, wait and fault fields consistent
  with their phases. any failure rejects the restore and leaves the
  current machine untouched. how errors are surfaced is implementer
  choice, must declare in manifest documentation; the no-mutation
  behavior is fixed.

## manifest declarations this spec requires

the core manifest must declare, at minimum, the following values from
this spec, so that the behavior is checkable without reading code:

- system CHIP-8, classic instruction set, program load address
  `0x200`, maximum program size 3584 bytes, no persistent storage.
- input subset: sixteen keys, values `0x0` to `0xf`, one mask per
  quantum. video output 64 by 32 monochrome. audio output: tone
  active/inactive per quantum, with waveform, frequency, sample rate,
  and amplitude as chosen.
- quantum definition: one nominal 60-per-second frame, instruction
  budget 12, timers tick once at quantum end, input sampled per
  quantum.
- quirk profile name and every individual quirk value from the quirks
  section, plus the further declared choices listed there.
- random generator algorithm identifier and default seed; seed is
  session configuration recorded in headers.
- fault model: the three fault codes, frozen machine, no partial
  effects.
- state schema version, snapshot completeness, hash algorithm, and
  whether mid-quantum snapshots are supported.
- accuracy declaration, per area, with evidence, naming at least:
  opcode semantics under the declared profile; timing as an
  instruction-count model with quantum-granular display wait, not
  cycle-accurate; display geometry and sprite edge behavior; input as
  quantum-sampled masks with press-and-release key wait; sound as
  tone-active only; random as a deterministic seeded substitute;
  known absences (SUPER-CHIP and XO-CHIP extensions, `0nnn` machine
  calls, ETI-660 load address, writable interpreter region as a
  declared simplification). the derived tier follows the platform
  spec's weakest-area rule; this spec does not assign the tier.

## open choices left to the implementer

each item below is marked implementer choice, must declare in
manifest (or in the published state schema, where noted). everything
not listed here is fixed by this spec; an implementer question about
anything else is a spec defect to be returned through the reader as a
logged spec revision.

1. implementer choice, must declare in manifest: ship only the
   recommended `vip` profile, or additional selectable profiles (for
   example a modern profile flipping some or all quirk values). the
   default profile and the supported set are declared either way, and
   the active profile is recorded per session and per snapshot.
2. implementer choice, must declare in manifest: audio waveform,
   frequency, sample rate, and amplitude, under the no-hidden-state
   constraint in the sound section.
3. implementer choice, must declare in the state schema: snapshot
   binary encoding, field order, pixel packing, fault code encoding,
   program hash algorithm, and state hash algorithm.
4. implementer choice, must declare in manifest: how the shell
   supplies the random seed (fixed default, per-session value, or
   user-visible option), provided the seed used is recorded in the
   session header and the default and zero-remap rules hold when none
   is supplied.
5. implementer choice, must declare in manifest: boundary-only
   snapshots (recommended) or mid-quantum snapshot support with the
   additional phase state enumerated in the state section.
6. implementer choice, must declare in manifest documentation: the
   error surface for rejected loads and rejected restores, under the
   fixed no-mutation behavior.

## sources

- from model knowledge of public hardware documentation: the classic
  CHIP-8 machine description originating with the COSMAC VIP
  interpreter, and the public opcode-reference tradition documenting
  the 35 classic opcodes, the font sprites, the keypad layout, and the
  known behavioral divergences between the original interpreter and
  later SUPER-CHIP-lineage interpreters.
- no web sources were consulted for this version, and no existing
  CHIP-8 emulator implementation, in any language, was fetched, read,
  or consulted. no code, pseudocode, or code structure from any
  implementation is reproduced; the opcode semantics are stated as
  observable behavior in the reader team's own words.
- the xorshift generator family is a published public-domain algorithm
  family; the specific parameters, output byte choice, seeding rules,
  and algorithm identifier in this spec are the reader team's
  determinism design for this core, not a hardware behavior claim.
- platform-level requirements referenced here (quantum execution,
  snapshot/restore, determinism, manifest, accuracy declaration) come
  from the corebump platform spec, `~/workspace/specs/corebump.md`,
  which the implementer also receives.

## attestation

- role: reader team in the formal two-team clean-room process for
  corebump slice zero. this document is the reader-side behavioral
  spec.
- sources: public hardware documentation knowledge as listed in the
  sources section, plus the corebump platform spec for platform
  requirements. no other sources.
- exclusions: no reference emulator code was consulted, fetched, or
  read. no existing implementation's code structure, pseudocode, or
  wording is carried into this document. behavioral facts only:
  registers, memory, timing, edge cases, observable behavior.
- honesty note, per the platform spec: two-team separation is process
  separation, not memory separation. the reader is a language model
  whose training may include emulator code; this spec was written from
  hardware-documentation knowledge in the reader's own words under
  that disclosed constraint, and the truthful claim is a formal
  clean-room process with disclosed tooling, not provable absence of
  influence. similarity checks before release remain part of the
  process.
- spec version: 1. implementer questions return through the reader as
  logged revisions to this document, bumping the version.
