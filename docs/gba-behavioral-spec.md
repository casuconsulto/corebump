# gba behavioral spec

status: reader-team clean-room spec for corebump slice 9. this document is the
sole behavioral source the builder team implements from. it describes observable
hardware behavior of the game boy advance (gba) as publicly documented hardware
facts and known test-rom behavior. it contains no emulator code, no bios bytes,
no rom bytes, and no text copied from any documentation source.

conventions used below:

- all addresses are 32-bit byte addresses on the cpu bus unless stated.
- `0x` prefix is hexadecimal. register names in capitals are hardware names.
- "cycle" means one cpu clock cycle at 16.777216 mhz (2^24 hz) unless stated.
- a requirement marked **[exact]** is expected to be bit/cycle exact.
  **[approx]** may deviate within the stated bound. **[simplify-ok]** names a
  candidate simplification from section 15; taking it must be recorded in the
  accuracy notes, not silently absorbed.
- undefined/undocumented behavior is labeled as such. where real hardware is
  known to be deterministic but the value is not confidently known to the
  reader, the item is labeled **[uncertain]** and listed again in section 17.
  the builder must not invent a value for an [uncertain] item without flagging
  it; a placeholder that is visibly wrong in tests beats a plausible guess.

## 1. system overview

- cpu: ARM7TDMI, 32-bit risc, arm (32-bit) and thumb (16-bit) instruction
  sets, 3-stage pipeline (fetch/decode/execute), little-endian memory system
  (the gba fixes the endian configuration; there is no big-endian mode).
- clock: 16.777216 mhz cpu. one video frame is 280896 cpu cycles
  (section 4.1), giving 59.7275 frames/second.
- display: 240x160 pixels, 15-bit color (bgr555), tile and bitmap background
  modes, 128 sprites (objs).
- memory: 256 kib external work ram (ewram), 32 kib internal work ram
  (iwram), 96 kib video ram (vram), 1 kib palette ram, 1 kib object
  attribute memory (oam), cartridge rom up to 32 mib, cartridge backup
  (sram/flash/eeprom) where present.
- audio: four programmable sound generator (psg) channels inherited from the
  game boy line, plus two direct-sound fifo channels fed by dma.
- input: 10 buttons (a, b, select, start, d-pad, l, r).
- no mmu, no cache, no floating point, no coprocessor. address decoding is
  fixed-function; unmapped space produces open-bus reads (section 3.5).

## 2. cpu: ARM7TDMI

### 2.1 registers and modes

- 16 visible general registers r0-r15. r13 is the stack pointer (sp) by
  convention, r14 the link register (lr), r15 the program counter (pc).
  hardware enforces none of these conventions except pc.
- CPSR (current program status register): bits 31-28 = N Z C V flags,
  bit 7 = I (irq mask), bit 6 = F (fiq mask), bit 5 = T (thumb state),
  bits 4-0 = mode. bits 27-8 read as zero on this core (no Q flag, no
  endianness bit; those are later arm revisions) **[exact]**.
- modes: usr 0x10, fiq 0x11, irq 0x12, svc 0x13, abt 0x17, und 0x1b,
  sys 0x1f. usr and sys share the same register bank; sys is privileged,
  usr is not.
- banked registers: r8-r12 have fiq-only copies. r13 and r14 have separate
  copies in fiq, irq, svc, abt, und. each privileged mode except sys has an
  SPSR (saved CPSR). usr/sys have no SPSR; reading SPSR in usr/sys is
  unpredictable on hardware **[uncertain]** and no sane code does it.
- writing CPSR mode bits (via MSR or exception return) switches banks
  atomically with the write.

### 2.2 pipeline-visible pc values **[exact]**

because of the 3-stage pipeline, reading pc as an operand yields the address
of the current instruction + 8 in arm state, + 4 in thumb state. exceptions:

- storing pc (STR r15, or STM including r15): the stored value is the
  instruction address + 12 in arm state.
- a branch target computed from pc uses the +8/+4 rule above.
- after a taken branch or any write to pc, the pipeline refills; the next
  instruction executed is at the new pc, and its pc-read value follows the
  same rule. there is no delay slot.

### 2.3 exceptions

| exception | vector | mode entered | lr holds | masks set |
|---|---|---|---|---|
| reset | 0x00000000 | svc | undefined | I and F |
| undefined instruction | 0x00000004 | und | next instruction addr | I |
| software interrupt (SWI) | 0x00000008 | svc | next instruction addr | I |
| prefetch abort | 0x0000000c | abt | faulting addr + 4 | I |
| data abort | 0x00000010 | abt | faulting addr + 8 | I |
| (reserved) | 0x00000014 | - | - | - |
| irq | 0x00000018 | irq | next instruction addr + 4 | I |
| fiq | 0x0000001c | fiq | next instruction addr + 4 | I and F |

- on entry: SPSR of the new mode = old CPSR, lr of the new mode per table,
  CPSR mode = new mode, T bit cleared (exceptions always enter arm state),
  pc = vector. vectors live in the bios rom region (section 11); with no
  bios bytes available the implementation intercepts vector entry as
  described there.
- return idioms the implementation must support exactly: `MOVS pc, lr`
  (restores CPSR from SPSR), `SUBS pc, lr, #4` for irq/fiq, `LDMFD sp!, {...,pc}^`
  with the S bit and pc in the list (restores CPSR from SPSR).
- the gba has no mmu and no bus fault generation in normal operation:
  prefetch/data aborts are not expected to fire from any cartridge access
  pattern **[approx]**. fiq is not driven by gba hardware (no fiq source);
  only irq is used. both vectors still exist in the state model.
- irq is level-sensitive from the interrupt controller (section 8): if the
  source is still asserted and unmasked when the handler returns, irq
  re-enters immediately.

### 2.4 condition codes (arm state)

every arm instruction carries a 4-bit condition field (bits 31-28) evaluated
against N Z C V before execution; a failed condition makes the instruction a
no-op that still consumes its fetch cycle(s) and does not change flags,
registers, or memory **[exact]**.

| code | mnemonic | meaning |
|---|---|---|
| 0x0 | EQ | Z set |
| 0x1 | NE | Z clear |
| 0x2 | CS/HS | C set |
| 0x3 | CC/LO | C clear |
| 0x4 | MI | N set |
| 0x5 | PL | N clear |
| 0x6 | VS | V set |
| 0x7 | VC | V clear |
| 0x8 | HI | C set and Z clear |
| 0x9 | LS | C clear or Z set |
| 0xa | GE | N == V |
| 0xb | LT | N != V |
| 0xc | GT | Z clear and N == V |
| 0xd | LE | Z set or N != V |
| 0xe | AL | always |
| 0xf | NV | never on ARM7TDMI (reserved; do not execute) |

condition 0xf encodings are not "always" on this core; treat as undefined
**[exact]**.

### 2.5 arm data processing

encoding class: bits 27-26 = 00, bit 25 = immediate-operand flag,
bits 24-21 = opcode, bit 20 = S (set flags), bits 19-16 = Rn,
bits 15-12 = Rd, bits 11-0 = operand2.

opcodes: 0 AND, 1 EOR, 2 SUB, 3 RSB (Rn - op2 reversed: op2 - Rn),
4 ADD, 5 ADC (add with carry), 6 SBC (subtract with carry: Rn - op2 - !C),
7 RSC (op2 - Rn - !C), 8 TST (AND, flags only), 9 TEQ (EOR, flags only),
10 CMP (SUB, flags only), 11 CMN (ADD, flags only), 12 ORR, 13 MOV
(op2 only), 14 BIC (Rn AND NOT op2), 15 MVN (NOT op2).

- operand2 immediate: 8-bit value rotated right by an even amount 0-30
  (bits 11-8 hold half the rotation). shifter carry-out = bit 31 of the
  result when rotation is nonzero, else the old C flag.
- operand2 register: Rm (bits 3-0) shifted by LSL/LSR/ASR/ROR (bits 6-5),
  amount either immediate (bits 11-7) or from Rs low byte (bits 11-8,
  bit 4 = 1, bit 7 = 0). register-specified shift adds one internal cycle
  and pc reads as +12 for Rn/Rm in that form **[exact]** (test roms check
  this).
- shift edge cases **[exact]**:
  - LSL #0: value unchanged, carry unchanged.
  - LSR #0 (immediate form): means shift by 32, result 0, carry = old bit 31.
  - ASR #0 (immediate form): means shift by 32, result = sign fill,
    carry = old bit 31.
  - ROR #0 (immediate form): RRX, rotate right through carry by 1;
    carry = old bit 0.
  - register shift amount 0: value and carry unchanged (all shift types).
  - register shift amount 32: LSL/LSR result 0, carry = bit 0 / bit 31
    respectively; ASR result sign fill, carry = bit 31; ROR = unchanged
    value, carry = bit 31.
  - register shift amount > 32: LSL/LSR result 0 carry 0; ASR sign fill
    carry = sign bit; ROR amount taken modulo 32.
- flags when S = 1 (or opcode is TST/TEQ/CMP/CMN, where S is implied):
  N = bit 31 of result, Z = result == 0. for logical ops (AND EOR TST TEQ
  ORR MOV BIC MVN): C = shifter carry-out, V unchanged. for arithmetic ops:
  C = carry out of bit 31 (for subtraction, C = NOT borrow), V = signed
  overflow.
- Rd = pc with S = 1: CPSR is restored from SPSR of current mode (exception
  return), in addition to the branch. Rd = pc with S = 0: plain branch,
  flags unchanged. in usr/sys mode Rd = pc with S = 1 does not restore
  anything (no SPSR) **[approx]**.
- TST/TEQ/CMP/CMN with S = 0 are not data processing; those encodings are
  the MRS/MSR/undefined space (section 2.10).

### 2.6 arm multiply

- MUL/MLA: bits 27-22 = 000000, bit 21 = accumulate flag, bit 20 = S,
  bits 19-16 = Rd, bits 15-12 = Rn (accumulate), bits 11-8 = Rs,
  bits 7-4 = 1001, bits 3-0 = Rm. result = Rm * Rs (+ Rn). flags if S:
  N, Z from result; C is destroyed (unpredictable on hardware; test roms
  do not rely on a specific value **[uncertain]**, pick 0 and record it);
  V unchanged. Rd must not equal Rm on hardware (result unpredictable);
  implementation may compute the mathematical result **[simplify-ok]**.
- long multiplies UMULL/UMLAL/SMULL/SMLAL: bits 27-23 = 00001,
  bit 22 = signed, bit 21 = accumulate, bit 20 = S, bits 19-16 = RdHi,
  bits 15-12 = RdLo, bits 11-8 = Rs, bits 7-4 = 1001, bits 3-0 = Rm.
  64-bit product of Rm and Rs (sign-extended for signed forms), optionally
  added to the 64-bit RdHi:RdLo pair. flags if S: N = bit 63, Z = whole
  64-bit result zero, C destroyed as above, V unchanged.
- multiply timing depends on operand magnitude (early termination): 1-4
  internal cycles by how many high bytes of Rs are all-zero/all-ones.
  **[approx]**: a fixed worst-case count is a candidate simplification;
  exact early-termination matters to some timing test roms.

### 2.7 arm load/store single

- word/byte: bits 27-26 = 01. bit 25 = register offset, bit 24 = P
  (pre/post indexing), bit 23 = U (add/subtract offset), bit 22 = B (byte),
  bit 21 = W (writeback; in post-indexed form bit 21 is the T bit,
  user-mode translation, which has no effect without an mmu **[approx]**),
  bit 20 = L (load), bits 19-16 = Rn base, bits 15-12 = Rd,
  bits 11-0 = offset (immediate, or Rm shifted by immediate amount with
  bit 4 = 0).
- halfword/signed: bits 27-25 = 000, bit 24 = P, bit 23 = U, bit 22 =
  immediate offset flag, bit 21 = W, bit 20 = L, bits 19-16 = Rn,
  bits 15-12 = Rd, bits 11-8 = high nibble of immediate offset (when
  bit 22 = 1), bits 7-4 = 1SH1 where SH: 01 = halfword, 10 = signed byte,
  11 = signed halfword (SH = 00 with L = 0 is SWP space, section 2.8;
  SH = 00 with L = 1 is undefined), bits 3-0 = Rm or low nibble of offset.
  STRH/LDRH/LDRSB/LDRSH result. register offset form is unshifted Rm.
- addressing: pre-indexed address = Rn +/- offset, optional writeback of
  that address to Rn. post-indexed address = Rn, then Rn = Rn +/- offset
  always written back.
- unaligned behavior **[exact]**:
  - LDR from address not multiple of 4: the aligned word is loaded and
    rotated right by 8 * (address & 3). the data is not faulted.
  - STR to unaligned address: low 2 address bits ignored, aligned word
    written, no rotation.
  - LDRH from odd address: aligned halfword rotated right by 8 (so the
    byte at the address lands in the low byte, the next byte wraps into
    the high byte) — equivalently treat as LDRSB-like rotate; precisely,
    result = ROR(halfword, 8). LDRSH from odd address behaves as LDRSB of
    that byte **[exact]**.
  - STRH to odd address: low bit ignored.
  - byte accesses are always exact.
- load to pc: branch to loaded value; bit 0 of the value is ignored in arm
  state load (does not switch to thumb; only BX and exception return via
  SPSR change T) **[exact]**. (LDM to pc likewise.)
- Rn = pc: base reads as instruction + 8 (pre) with the usual rule.
  writeback to pc as base is unpredictable; do not special-case beyond
  computing the address then branching **[simplify-ok]**.

### 2.8 arm swap

SWP/SWPB: bits 27-23 = 00010, bit 22 = B, bits 21-20 = 00,
bits 19-16 = Rn, bits 15-12 = Rd, bits 11-4 = 00001001, bits 3-0 = Rm.
atomically (from software's view) load word/byte at [Rn] into Rd and store
Rm there. unaligned word swap rotates the loaded value like LDR. rarely
used on gba; must not trap.

### 2.9 arm block transfer (LDM/STM)

- bits 27-25 = 100, bit 24 = P, bit 23 = U, bit 22 = S, bit 21 = W,
  bit 20 = L, bits 19-16 = Rn, bits 15-0 = register list.
- addressing modes from P/U: IA (P=0,U=1), IB (1,1), DA (0,0), DB (1,0).
  registers transfer in ascending register-number order to ascending
  memory addresses regardless of mode **[exact]**. final Rn (if W) =
  Rn +/- 4 * (number of registers).
- empty register list: hardware transfers pc only and adjusts Rn by
  +/- 0x40 **[exact]** (known quirk, test roms check it).
- base Rn in the list with writeback: for STM, the stored value of Rn is
  the original base if Rn is the lowest register in the list, else the
  written-back value **[uncertain]** in fine detail; for LDM, the loaded
  value wins over writeback. implement: LDM loads override writeback;
  STM stores original base when Rn is first in list, else final base.
  flag this in accuracy notes.
- S bit: with pc not in list, transfers use the usr bank registers even in
  privileged mode. with pc in list and L = 1, CPSR restored from SPSR
  (exception return). S bit with STM and pc in list: stores usr bank,
  pc stored as instruction + 12.
- LDM loading pc: branch, bit 0 ignored (stays in arm state unless SPSR
  restore says otherwise).

### 2.10 arm branch, status, misc

- B/BL: bits 27-25 = 101, bit 24 = L (link). signed 24-bit word offset,
  target = pc(+8) + (offset << 2). BL sets lr = address of next instruction.
  there is no BLX on ARM7TDMI; the encoding space later used for BLX
  immediate (condition 0xf, bits 27-25 = 101) is undefined here.
- BX: bits 27-4 = 000100101111111111110001, bits 3-0 = Rm. branch to
  Rm with bit 0 selecting thumb (1) or arm (0) state; target address has
  bit 0 cleared. this is the normal interworking branch.
- MRS: bits 27-23 = 00010, bit 22 = R (0 = CPSR, 1 = SPSR), bits 21-20 = 00,
  bits 19-16 = 1111, bits 15-12 = Rd, bits 11-0 = 0. copies status to Rd.
- MSR register: bits 27-23 = 00010, bit 22 = R, bits 21-20 = 10,
  bits 19-16 = field mask (bit 19 = flags field bits 31-24, bit 18 =
  status field 23-16, bit 17 = extension field 15-8, bit 16 = control
  field 7-0), bits 15-12 = 1111, bits 11-4 = 0, bits 3-0 = Rm.
  MSR immediate: bit 25 = 1 form with rotated immediate operand2.
  in usr mode only the flags field is writable. writing the T bit via MSR
  is unpredictable and must not be relied on; implementation should mask
  T out of MSR writes **[simplify-ok]** (hardware behavior is genuinely
  undefined there). mode bits written must be a valid mode; invalid mode
  values are unpredictable **[uncertain]**.
- SWI: bits 27-24 = 1111, bits 23-0 = comment. on gba the bios call number
  is bits 23-16 of the comment in arm state (section 11). enters svc mode
  via the SWI vector.
- coprocessor instructions (bits 27-26 = 11, and CDP/MRC/MCR/LDC/STC
  space) and any other unallocated encoding: undefined instruction
  exception. BKPT encoding is not implemented on ARM7TDMI; treat as
  undefined **[approx]**.

### 2.11 thumb instruction set

16-bit instructions, pc reads as instruction + 4, most operate on low
registers r0-r7 only. flags N Z C V as in arm. formats (top bits first):

1. `000xx` move shifted register: LSL/LSR/ASR Rd, Rs, #imm5. shift-by-zero
   encodings: LSL #0 is MOV; LSR/ASR #0 mean shift by 32. sets N Z C.
2. `00011` add/subtract: register or 3-bit immediate operand, Rd = Rn +/- op.
   sets N Z C V.
3. `001xx` immediate operations: MOV/CMP/ADD/SUB Rd, #imm8. MOV sets N Z
   (C, V unchanged); CMP/ADD/SUB set N Z C V.
4. `010000` ALU register ops: AND EOR LSL LSR ASR ADC SBC ROR TST NEG CMP
   CMN ORR MUL BIC MVN (4-bit opcode, Rd, Rs). shift amounts from Rs low
   byte with the register-shift edge cases of section 2.5. MUL sets N Z,
   C destroyed. NEG = 0 - Rs with flags as subtraction.
5. `010001` hi-register operations: ADD/CMP/MOV between any of r0-r15
   (H1/H2 bits extend Rd/Rs to r8-r15), and BX (opcode 11) to Rm with
   bit 0 selecting state. ADD/MOV to pc is a branch (bit 0 ignored,
   state unchanged except via BX). only CMP sets flags.
6. `01001` LDR Rd, [pc, #imm8*4]: pc base is (instruction + 4) with bit 1
   forced to 0 (word-aligned) **[exact]**.
7/8. `0101` load/store register offset Rd, [Rn, Ro], operation in
   bits 11-9 **[exact]**: 000 STR, 001 STRH, 010 STRB, 011 LDRSB,
   100 LDR, 101 LDRH, 110 LDRB, 111 LDRSH. (bit 11 = load; the low
   two bits select word/halfword/byte/signed-byte for stores and
   word/halfword/byte/signed-halfword for loads.)
9. `011xx` load/store immediate offset: STR/LDR (imm5*4), STRB/LDRB (imm5).
10. `1000x` halfword immediate: STRH/LDRH Rd, [Rn, #imm5*2].
11. `1001x` SP-relative: STR/LDR Rd, [sp, #imm8*4].
12. `1010x` load address: Rd = pc-aligned + imm8*4, or sp + imm8*4.
    pc form uses (instruction + 4) with bit 1 cleared **[exact]**.
13. `10110000` adjust sp by signed imm7*4.
14. `1011x10` PUSH/POP: register list r0-r7 plus optionally lr (push) /
    pc (pop). pop to pc branches; bit 0 of loaded pc ignored (state
    unchanged). stack is full-descending; sp writeback always.
15. `1100x` multiple load/store: LDMIA/STMIA Rn!, {r0-r7 subset}.
    writeback always; if Rn is in the list, loaded value wins (LDM) /
    original value stored (STM) as the base case of section 2.9.
    empty list: same pc-only quirk as arm **[exact]**.
16. `1101` conditional branch: condition (bits 11-8, 0x0-0xd; 0xe is
    undefined, 0xf is SWI), signed imm8*2 offset from instruction + 4.
17. `11011111` SWI imm8: bios call number is the imm8 in thumb state.
18. `11100` unconditional branch: signed imm11*2 from instruction + 4.
19. `11110` / `11111` long branch with link (BL), two halfwords:
    first halfword sets lr = (instruction + 4) + (sign-extended imm11 << 12);
    second halfword sets pc = lr + (imm11 << 1) and lr = address of the
    instruction after the second halfword, with bit 0 of lr set (thumb
    return). the intermediate lr value between the two halfwords is real
    machine state: an interrupt taken between them sees and must preserve
    it **[exact]**. a second-halfword encoding executed standalone (not
    preceded by the first) still performs its operation on whatever lr
    holds.

- thumb undefined encodings (e.g. condition 0xe branch, `1011` misc space
  other than the allocated forms): undefined instruction exception.
- thumb has no condition field, no S-bit choice (flags almost always set
  as listed), and no direct CPSR access.

### 2.12 cpu timing model

- instruction cost = fetch cycles + data access cycles + internal cycles,
  where memory access cost depends on region, access width vs bus width,
  sequential vs nonsequential, and WAITCNT settings (section 3.4).
- bus widths: iwram/io/oam(?) 32-bit internal bus; ewram 16-bit; rom
  16-bit; sram 8-bit; vram/palette 16-bit. a 32-bit access on a 16-bit bus
  costs two halfword accesses (first nonsequential, second sequential);
  on the 8-bit sram bus, four byte accesses. **[exact]** in structure;
  per-region base wait counts in section 3.4.
- game pak prefetch buffer: when enabled in WAITCNT and executing from rom,
  sequential fetches can be served from an 8-halfword prefetch buffer,
  effectively hiding fetch cost while the cpu does internal/data cycles.
  **[approx]**: exact prefetch behavior is an accuracy area (section 14);
  a no-prefetch model with correct waitstates is the baseline, prefetch is
  the first timing refinement.
- taken branch / pc write: pipeline refill costs the fetch of the target
  (nonsequential) plus one sequential fetch in arm state (two halfword
  fetches in thumb from a 16-bit bus, one word fetch from iwram, etc.).
  model as: branch instruction total = 2S + 1N fetch-equivalents in arm,
  1S + 1N in thumb, adjusted by bus width **[approx]**.
- data-processing register-shift form: +1 internal cycle. multiply:
  section 2.6. load: +1 internal cycle after data access (load-use
  interlock is folded into this). LDM/STM: n sequential accesses + 1
  nonsequential + 1 internal (load) **[approx]**.
- the cpu is halted (no fetch) during dma transfers and in halt/stop
  states (section 8.2); timers, ppu, sound keep running.

## 3. memory map and bus

### 3.1 regions

| start | end (exclusive) | region | size | bus |
|---|---|---|---|---|
| 0x00000000 | 0x00004000 | bios rom | 16 kib | 32 |
| 0x02000000 | 0x02040000 | ewram | 256 kib | 16 |
| 0x03000000 | 0x03008000 | iwram | 32 kib | 32 |
| 0x04000000 | 0x04000400 | i/o registers | 1 kib window | 32 |
| 0x05000000 | 0x05000400 | palette ram | 1 kib | 16 |
| 0x06000000 | 0x06018000 | vram | 96 kib | 16 |
| 0x07000000 | 0x07000400 | oam | 1 kib | 16 |
| 0x08000000 | 0x0a000000 | cartridge rom, waitstate 0 | up to 32 mib | 16 |
| 0x0a000000 | 0x0c000000 | cartridge rom, waitstate 1 (mirror) | | 16 |
| 0x0c000000 | 0x0e000000 | cartridge rom, waitstate 2 (mirror) | | 16 |
| 0x0e000000 | 0x0f000000 | cartridge backup (sram/flash) | 64 kib window | 8 |
| 0x0d000000 | 0x0e000000 | eeprom window (within rom ws2 space, see 10.4) | | 16 |

- regions mirror across their full 16 mib decode slot (top address nibble
  selects the slot; e.g. ewram repeats every 256 kib through
  0x02ffffff, iwram every 32 kib, palette/oam every 1 kib, i/o every
  64 kib with only the low 1 kib decoded) **[exact]** in structure.
  vram mirrors every 128 kib, and within that, 0x06018000-0x0601ffff
  mirrors 0x06010000-0x06017fff (the 96 kib is 64 kib + 32 kib; the top
  32 kib of each 128 kib block folds onto the second 32 kib) **[exact]**.
- rom mirrors: the same cartridge rom appears in all three waitstate
  windows; only access timing differs. rom smaller than the window
  mirrors or reads open bus beyond its size depending on cartridge
  wiring **[uncertain]**; implement mirroring by rom size rounded up to
  a power of two, minimum 32 kib **[simplify-ok]**, and record it.
- bios region: readable only while pc is inside the bios (i.e. during
  bios execution / hle interception). reads from cartridge code return
  open bus (the last value fetched by the bios, in practice a fixed
  opcode word) **[approx]**. writes are ignored.
- unused slots (0x01000000, 0x0f000000 and up, and gaps): open bus reads,
  writes ignored.

### 3.2 cartridge header

rom offset 0x00: arm branch to entry code. 0x04-0x9f: nintendo logo
(required by real bios boot check; the implementation must not require
or embed the logo bytes — skip-boot entry, section 11, does not check
it). 0xa0-0xab: game title, uppercase ascii, zero padded. 0xac-0xaf:
game code (4 chars). 0xb0-0xb1: maker code. 0xb2: fixed value 0x96.
0xb3: main unit code. 0xb4: device type. 0xb5-0xbb: reserved zero.
0xbc: software version. 0xbd: complement check =
-(0x19 + sum of bytes 0xa0..0xbc) mod 256. 0xbe-0xbf: reserved.
entry point for skip-boot is 0x08000000.

### 3.3 access rules by region

- ewram/iwram: full read/write, all widths. iwram is the fast memory
  (1 cycle any width); code commonly runs irq handlers and hot loops
  there. ewram 16-bit bus: word access = 2 halfword accesses.
- palette ram: 16-bit entries, bg palette at +0x000 (256 colors),
  obj palette at +0x200 (256 colors). byte write duplicates the byte
  into both halves of the addressed halfword **[exact]**. byte read
  returns the addressed byte.
- vram: byte write duplicates the byte into both halves **[exact]**
  (this is observable and used by some code as a fill trick). in bitmap
  modes the same rule applies. vram layout by mode in section 4.
- oam: byte writes are ignored **[exact]**. halfword/word writes work.
  reads of the affine-parameter interleaved slots return the stored
  halfwords.
- i/o registers: byte/halfword/word accesses all work; each register
  defines which bits are readable/writable; write-only registers read
  as 0 or open bus per register (noted where known). writes to
  unmapped i/o addresses are ignored, reads return 0 **[approx]**
  (some return open bus on hardware **[uncertain]**).
- rom: writes ignored (except eeprom window and flash command space,
  which is in the backup window). reads at waitstate timing.
- backup window: 8-bit bus; halfword/word accesses are split into byte
  accesses at consecutive addresses on the 8-bit bus: each byte access
  hits address+0..3 and the cartridge backup chip sees the low address
  bits, so a
  word read of sram returns 4 consecutive sram bytes assembled
  little-endian **[approx]**. most code uses byte accesses; test roms
  check byte behavior. flag word-access-to-backup as accuracy area.

### 3.4 waitstates and WAITCNT

WAITCNT (0x04000204, 16-bit): bits 1-0 = sram wait (0-3 maps to
4,3,2,8 cycles), bits 4-2 = rom ws0 first access (4,3,2,8), bit 5 =
ws0 second access (2 or 1), bits 7-6 = ws1 first, bit 8 = ws1 second,
bits 10-9 = ws2 first, bit 11 = ws2 second, bit 14 = game pak prefetch
enable, bit 15 = game pak type (read-only-ish; 0 = gba). bits 13-12 =
phi terminal output, ignore **[simplify-ok]**.

- first-access (nonsequential) wait values by 2-bit/3-bit field:
  0->4, 1->3, 2->2, 3->8 cycles. second-access (sequential): 0->2, 1->1.
  these counts are the total access cycles including the transfer cycle
  in the usual documentation convention; the builder must pick one
  convention and make the timing tests assert totals per instruction,
  not per access, to avoid off-by-one convention drift. **[exact]** for
  the table, convention labeled in code.
- fixed region costs (total cycles per halfword access unless noted):
  iwram 1 (word too), i/o 1, palette 1, vram 1, oam 1, ewram 3 per
  halfword (word = 6) **[approx]** (ewram is 3/3/6 in most tables:
  16-bit access 3, 32-bit 6; byte access 3), bios 1.
- sequential vs nonsequential: consecutive accesses to rom where the
  address increments by the access size are sequential (second-access
  timing); a jump, data access interleaved, or dma burst pattern
  restarts nonsequential. the prefetch buffer (2.12) can hide
  sequential fetch cost entirely.
- dma accesses use the same waitstates; dma reading rom and writing
  ewram etc. pays both sides.

### 3.5 open bus

reads from unmapped space, or from regions that cannot drive the bus
(bios from cartridge code, write-only registers), return the last value
that was on the data bus — in practice the most recently fetched
instruction word/halfword, with the value depending on where the cpu is
executing from (rom vs iwram vs ewram) and arm vs thumb state.
**[approx]**: implement "last fetched opcode, replicated/rotated per
access width and address low bits" as the baseline; exact open-bus
values in each execution region are an accuracy area (section 14) and
some test roms assert specific values. writes to open-bus space do
nothing.

### 3.6 memory protection summary

there is none. any code can write any ram, i/o, palette, vram, oam.
the only enforced boundaries are bios readability (3.1) and the
physical width rules (3.3).

## 4. ppu (video)

### 4.1 timing

- 240 visible pixels + 68 hblank pixels = 308 dots per scanline;
  4 cpu cycles per dot; 1232 cycles per scanline **[exact]**.
- 160 visible lines + 68 vblank lines = 228 lines; 280896 cycles per
  frame **[exact]**.
- DISPSTAT (0x04000004): bit 0 vblank flag (set lines 160-226, cleared
  on line 227 — note: not the whole vblank period **[exact]**),
  bit 1 hblank flag (set during hblank portion of every line including
  vblank lines), bit 2 vcount match flag, bit 3 vblank irq enable,
  bit 4 hblank irq enable, bit 5 vcount irq enable, bits 15-8 vcount
  setting. flags read-only; irq enables and vcount setting writable.
- VCOUNT (0x04000006, read-only): current scanline 0-227.
- hblank flag/irq timing: hblank begins after pixel 240 is drawn
  (cycle 960 of the line) **[approx]**; exact flag set/clear cycle
  offsets within the line are an accuracy area.
- vcount irq fires when VCOUNT becomes equal to the setting, once per
  frame at that line start **[approx]**.

### 4.2 display control

DISPCNT (0x04000000, 16-bit): bits 2-0 bg mode (0-5; 6-7 invalid,
treat as mode 0 **[simplify-ok]**), bit 3 display frame select
(bitmap modes 4/5), bit 4 hblank interval free (oam accessible during
hblank; also reduces obj rendering time budget), bit 5 obj character
mapping (0 = 2d, 1 = 1d), bit 6 forced blank (display white, vram/oam/
palette freely accessible), bit 7 display bg0, bit 8 bg1, bit 9 bg2,
bit 10 bg3, bit 11 display obj, bit 12 display window 0, bit 13
display window 1, bit 14 display obj window.
- undocumented register at 0x04000002 ("green swap"): swapping green
  components of adjacent pixels when bit 0 set. **[simplify-ok]**:
  store the bit, ignore the effect, record it.
- forced blank: output is white regardless of layers; ppu timing and
  interrupts continue.

### 4.3 background modes

| mode | bg0 | bg1 | bg2 | bg3 |
|---|---|---|---|---|
| 0 | text | text | text | text |
| 1 | text | text | affine | - |
| 2 | - | - | affine | affine |
| 3 | - | - | bitmap 240x160 15bpp | - |
| 4 | - | - | bitmap 240x160 8bpp, 2 frames | - |
| 5 | - | - | bitmap 160x128 15bpp, 2 frames | - |

- text bg: tile map (screenblock) of 16-bit entries: bits 9-0 tile
  number, bit 10 horizontal flip, bit 11 vertical flip, bits 15-12
  palette bank (4bpp mode). tiles are 8x8, 4bpp (32 bytes, palette bank
  selects 16 of 256 bg colors) or 8bpp (64 bytes, full 256 colors).
  color index 0 is transparent for every layer including bg0; where all
  layers are transparent the backdrop color (palette entry 0) shows.
- BGxCNT (0x04000008 + 2*x): bits 1-0 priority (0 highest), bits 3-2
  character base block (tile data base = block * 16 kib in vram),
  bit 6 mosaic enable, bit 7 color mode (0 = 4bpp, 1 = 8bpp),
  bits 12-8 screen base block (map base = block * 2 kib),
  bit 13 display area overflow (affine bgs: 0 = transparent outside,
  1 = wraparound), bits 15-14 screen size.
  - text sizes: 0 = 256x256 (32x32 tiles), 1 = 512x256, 2 = 256x512,
    3 = 512x512. maps larger than 256 in a dimension are composed of
    256x256 screenblocks arranged left-to-right then top-to-bottom
    **[exact]**.
  - affine sizes: 0 = 128x128 (16x16 tiles), 1 = 256x256, 2 = 512x512,
    3 = 1024x1024. affine map entries are single bytes (tile number),
    always 8bpp tiles.
- text scroll: BGxHOFS/BGxVOFS (0x04000010 + 4*x, write-only, 9 bits
  used): pixel offset into the map; wraps at map size.
- affine bg (bg2/bg3): BG2PA/PB/PC/PD (0x04000020..0x04000026) and
  BG3PA..PD (0x04000030..), signed 8.8 fixed point rotation/scaling
  matrix; BG2X/BG2Y (0x04000028/0x0400002c), BG3X/BG3Y
  (0x04000038/0x0400003c), signed 28-bit (20.8 fixed point) reference
  point, write-only. internal reference registers are latched from
  BGxX/BGxY at vblank start and after each scanline the internal point
  advances by PB (x) and PD (y); writing BGxX/BGxY mid-frame also
  reloads the internal registers immediately **[exact]** (this is how
  mid-frame affine effects work). per pixel: source =
  ref + PA*dx + PC*dy style transform with dx = screen x, using the
  internal reference for the line start. exact fixed-point rounding of
  the per-pixel accumulation is an accuracy area.
- bitmap modes: mode 3 framebuffer at vram 0x06000000, 240x160 halfwords
  bgr555, one frame. mode 4: 240x160 bytes, palette indices, frames at
  vram +0x0000 and +0xA000 selected by DISPCNT bit 3. mode 5: 160x128
  halfwords, frames at +0x0000 and +0xA000; the 160x128 image is
  displayed in the top-left of the 240x160 screen, remainder backdrop
  **[approx]**. bitmap bg2 uses BG2CNT priority/mosaic bits; affine
  transform registers also apply to bitmap modes on hardware (bg2 is
  an affine layer in modes 3-5) **[exact]** — identity transform is the
  normal case.
- vram layout: tile data and maps share 0x06000000-0x0600ffff (64 kib)
  for bgs; obj tile data at 0x06010000-0x06017fff (32 kib) in tile
  modes. in bitmap modes obj tile data starts at 0x06014000 (only the
  upper 16 kib of obj space is usable) **[exact]**.

### 4.4 sprites (obj)

- 128 objs, oam 1 kib: each obj 8 bytes, but only 6 used: attr0
  (halfword), attr1, attr2, and a 4th halfword slot that interleaves
  affine parameters (32 groups of 4 halfwords PA/PB/PC/PD spread across
  oam at every 8th halfword offset pattern: group n parameters at oam
  halfword indices 4+32n... precisely, parameter k of group n is the
  halfword at byte offset 0x20*n + 8*k + 6) **[exact]**.
- attr0: bits 7-0 y coordinate (top edge; wraps modulo 256, sprite
  partially off top is handled by wraparound arithmetic), bit 8 affine
  enable, bit 9 double-size (affine) / disable (non-affine), bits 11-10
  obj mode (0 normal, 1 semi-transparent, 2 obj window, 3 prohibited),
  bit 12 mosaic, bit 13 color mode (0 4bpp, 1 8bpp), bits 15-14 shape
  (0 square, 1 wide, 2 tall, 3 prohibited).
- attr1: bits 8-0 x coordinate (wraps modulo 512), bits 13-9 affine
  parameter group (if affine) or bit 12 h-flip / bit 13 v-flip
  (non-affine), bits 15-14 size.
- attr2: bits 9-0 tile number, bits 11-10 priority (relative to bgs and
  other objs), bits 15-12 palette bank (4bpp).
- sizes by shape/size: square 8/16/32/64; wide 16x8, 32x8, 32x16, 64x32;
  tall 8x16, 8x32, 16x32, 32x64 (width x height) **[exact]**.
- obj tile mapping: 1d mode tiles laid out sequentially row by row in
  obj vram; 2d mode tile number's low 5 bits are the column, high bits
  the row, with 32 tiles per row (16 in 8bpp... precisely the row
  stride is 32 tiles of 4bpp size regardless; an 8bpp tile consumes
  two tile numbers) **[approx]**. in bitmap modes the first 512 tile
  numbers (0-511) of obj space are unavailable (framebuffer overlap);
  usable obj tiles start at tile 512 **[exact]**.
- rendering order: lower priority value wins; between objs of equal
  priority the lower oam index wins; obj vs bg at equal priority: obj
  wins **[exact]**. transparent pixels (color 0) fall through.
- per-scanline obj rendering budget: hardware can process a limited
  number of obj pixels per line (about 1210 cycles worth, less when
  DISPCNT bit 4 allows oam access in hblank); objs beyond the budget
  are dropped for that line, in oam order. **[approx]** exact budget
  accounting (per-obj overhead, affine cost) is an accuracy area;
  ignoring the limit is a candidate simplification.
- affine objs: the 8.8 matrix transforms screen pixels back to sprite
  space around the sprite center; double-size doubles the bounding box
  (same center) to avoid clipping rotated corners.
- obj window mode objs define the obj window shape instead of drawing.
- semi-transparent objs force alpha blending with the layer below using
  BLDALPHA coefficients regardless of BLDCNT mode **[exact]**.

### 4.5 windows

- WIN0H/WIN1H (0x04000040/0x04000042): bits 15-8 left (x1), bits 7-0
  right (x2), write-only. WIN0V/WIN1V (0x04000044/0x04000046):
  bits 15-8 top (y1), bits 7-0 bottom (y2). coordinates outside the
  screen or x1 > x2 / y1 > y2 produce the hardware's edge behaviors
  (window extending to screen edge, or empty) **[uncertain]** in fine
  detail; baseline: clamp, empty if inverted, and flag it.
- WININ (0x04000048): bits 5-0 = layers enabled inside win0
  (bg0 bg1 bg2 bg3 obj color-special-effect), bits 13-8 = same for
  win1. WINOUT (0x0400004a): bits 5-0 = outside both windows,
  bits 13-8 = inside obj window.
- window precedence: win0 over win1 over obj window over outside.
  a layer disabled by the window at a pixel does not draw there; the
  color-special-effect bit gates blending at that pixel.
- internal window y-state: hardware latches window vertical activity
  per line; changing WINxV mid-frame has line-latched effects
  **[approx]**. baseline evaluates windows per pixel from current
  register values; mid-frame window register changes are an accuracy
  area.

### 4.6 blending and brightness

- BLDCNT (0x04000050): bits 5-0 first target layers (bg0-3, obj,
  backdrop), bits 7-6 effect (0 none, 1 alpha blend, 2 brighten,
  3 darken), bits 13-8 second target layers.
- BLDALPHA (0x04000052): bits 4-0 EVA (first target coefficient, 0-16
  used, values above 16 clamp to 16), bits 12-8 EVB. alpha result per
  channel = min(31, (first*EVA + second*EVB) / 16).
- BLDY (0x04000054): bits 4-0 EVY. brighten: c + (31-c)*EVY/16;
  darken: c - c*EVY/16. coefficients clamp at 16 **[exact]**.
- blending applies between the topmost drawn layer (if it is a first
  target) and the next layer below (if it is a second target); if no
  second target is present below, backdrop counts if enabled as second
  target. semi-transparent objs (4.4) force alpha mode.
- MOSAIC (0x0400004c, write-only): bits 3-0 bg mosaic h size-1,
  bits 7-4 bg v, bits 11-8 obj h, bits 15-12 obj v. mosaic repeats
  pixels in blocks for layers with mosaic enabled. vertical mosaic
  uses a line counter that resets at vblank **[approx]**.

### 4.7 ppu access restrictions

- palette/vram/oam writes during active display are accepted by the
  gba (unlike the game boy) but may contend with ppu fetches, delaying
  the cpu by a cycle in some cases **[approx]**. baseline: no
  contention penalty; record as simplification candidate.
- oam access during hblank is blocked unless DISPCNT bit 4 is set
  **[approx]**; baseline may ignore the block.

## 5. dma

four channels, registers per channel x at 0x040000b0 + 12*x:
DMAxSAD (source, 32-bit), DMAxDAD (destination, 32-bit),
DMAxCNT_L (count, 16-bit), DMAxCNT_H (control, 16-bit).

- CNT_H bits: 6-5 destination adjustment (0 inc, 1 dec, 2 fixed,
  3 inc + reload at repeat), 8-7 source adjustment (0 inc, 1 dec,
  2 fixed, 3 prohibited), bit 9 repeat, bit 10 transfer size
  (0 = 16-bit, 1 = 32-bit), bit 11 game pak DRQ (dma3 only),
  bits 13-12 start timing (0 immediate, 1 vblank, 2 hblank,
  3 special), bit 14 irq on completion, bit 15 enable.
- count: channels 0-2 use 14 bits (0 means 0x4000 units), channel 3
  uses 16 bits (0 means 0x10000) **[exact]**. unit = halfword or word
  per bit 10.
- internal registers: when enable transitions 0->1, source, destination,
  and count are latched into internal registers; the transfer runs from
  the internal copies. at repeat, count reloads and destination reloads
  if adjustment mode 3; source is never reloaded. writing SAD/DAD/CNT
  while enabled does not affect the running transfer **[exact]**.
  clearing enable stops the channel and discards internal state.
- address masks **[exact]** in structure: source/destination internal
  addresses are masked per channel (dma0 source cannot be rom — it is
  internal only; addresses wrap within their region decode). precise
  mask table: SAD masks 0x07ffffff (ch0), 0x0fffffff (ch1/2),
  0x0fffffff (ch3); DAD masks 0x07ffffff (ch0-2), 0x0fffffff (ch3)
  **[uncertain]** — verify against test roms; the observable point is
  dma0 cannot read cartridge rom and only dma3 can write backup space.
- timing modes: immediate starts after a short delay (2 cycles
  **[approx]**) from the enabling write; vblank starts at vblank flag
  set (line 160); hblank starts at each hblank during visible lines
  (not during vblank lines) **[exact]**; special: dma1/dma2 = sound
  fifo refill (section 9.4, fixed 4-word transfers, destination fixed
  behavior forced), dma3 special = video capture: starts at line 2,
  repeats each hblank, stops after line 161 **[approx]**, dma0 special
  is prohibited (never triggers).
- priority: dma0 > dma1 > dma2 > dma3. a higher channel preempts at
  unit granularity? on hardware a running transfer is not preempted
  mid-burst except by fifo dma urgency in practice **[uncertain]**;
  baseline: transfers run to completion in priority order of triggering,
  cpu halted throughout. fifo dma must not starve: it triggers when
  fifo has 16 or fewer bytes and moves 16 bytes.
- cost: per unit, source read + destination write at region waitstates,
  plus 2 cycles overhead per burst **[approx]**. during dma the cpu
  does not execute; interrupts are taken after the transfer (irq flag
  set at completion if enabled).
- dma to/from i/o, palette, vram, oam all work. dma reading open bus /
  writing rom: reads return open bus, writes ignored (except eeprom/
  flash protocols which are driven through dma or cpu accesses).
- eeprom access is normally done by dma3 transfers to/from the eeprom
  window with 16-bit units (section 10.3); the bitstream semantics
  belong to the eeprom, dma just moves halfwords whose bit 0 matters.

## 6. timers

four timers, TMxCNT_L (0x04000100 + 4*x, counter/reload) and
TMxCNT_H (0x04000102 + 4*x, control): bits 1-0 prescaler
(0 = 1, 1 = 64, 2 = 256, 3 = 1024 cycles per tick), bit 2 count-up
(cascade: tick when previous timer overflows; prescaler ignored),
bit 6 irq on overflow, bit 7 enable.

- writing CNT_L sets the reload value, not the live counter (unless the
  timer is stopped, in which case the counter also takes the value at
  next enable **[approx]**). reading CNT_L returns the live counter.
- enable 0->1: counter = reload value, prescaler phase resets
  **[approx]** (phase alignment to the enabling write cycle is an
  accuracy area). overflow: counter reloads from reload value, irq
  flag set if enabled, cascade tick to next timer, and for timers 0/1
  a direct-sound sample tick if selected (section 9.4).
- a timer with prescaler 1 and reload 0 overflows every 65536 cycles.
  cascade chains can build 32/48/64-bit counters.
- timers run during halt (section 8.2), during dma, and during vblank;
  they stop in stop mode (all clocks stop).

## 7. input

- KEYINPUT (0x04000130, read-only): bits 0-9 = a, b, select, start,
  right, left, up, down, r, l; 0 = pressed (active low), 1 = released.
  bits 15-10 read as 1 **[approx]** (value 0x03ff when nothing pressed
  is the observable baseline).
- KEYCNT (0x04000132): bits 9-0 button select, bit 14 irq enable,
  bit 15 irq condition (0 = any selected pressed, 1 = all selected
  pressed). keypad irq source asserts while condition holds
  **[exact]** (level, not edge).

## 8. interrupts and power states

### 8.1 interrupt controller

- IE (0x04000200, 16-bit): enable per source. IF (0x04000202):
  pending flags; writing 1 bits acknowledges (clears) them; writing 0
  has no effect **[exact]**. IME (0x04000208, bit 0): master enable.
- sources: bit 0 vblank, 1 hblank, 2 vcount, 3 timer0, 4 timer1,
  5 timer2, 6 timer3, 7 serial, 8 dma0, 9 dma1, 10 dma2, 11 dma3,
  12 keypad, 13 game pak (cartridge removal / custom hardware).
  bits 14-15 unused.
- irq is requested to the cpu when (IE & IF) != 0 and IME = 1; cpu
  takes it when CPSR I bit is clear, at an instruction boundary.
  the bios irq dispatcher (section 11.3) then calls the user handler
  whose address is stored at 0x03007ffc.
- IF bits are set by hardware events regardless of IE/IME **[exact]**.

### 8.2 halt

HALTCNT (0x04000301, write-only byte): writing 0x00 = halt, 0x80 =
stop. (the register is reached via the bios Halt/Stop SWIs normally;
  direct writes also work.)
- halt: cpu clock stops, everything else runs; wakes when an enabled
  interrupt source (IE & IF != 0) becomes pending, regardless of IME
  and CPSR I **[exact]**. if the condition is already true, halt exits
  immediately (with a few cycles delay **[approx]**).
- stop: all clocks stop including ppu/sound/timers; wakes on keypad
  irq condition, game pak irq, or serial irq. display blanks.
  **[simplify-ok]**: implement stop as halt-with-blanking unless a test
  distinguishes them; record it.

### 8.3 other system registers

- POSTFLG (0x04000300): bit 0 = 0 during bios boot, 1 after. skip-boot
  state sets it to 1. writing it is possible and affects soft reset
  behavior **[approx]**.
- WAITCNT: section 3.4. IME: 8.1. an undocumented internal memory
  control register at 0x04000800 (32-bit) exists; games write it via
  bios RegisterRamReset side effects only. store and ignore
  **[simplify-ok]**.
- serial / link: SIOCNT (0x04000128), SIODATA8/32 (0x0400012a /
  0x04000120), RCNT (0x04000134), JOYCNT/JOY_RECV/JOY_TRANS/JOYSTAT
  (0x04000140..0x04000158). modes: normal 8/32-bit, multiplayer,
  uart, joy bus, general-purpose gpio. with no link partner: transfers
  complete with all-ones received data and serial irq if enabled
  **[approx]**. full link emulation is out of scope for this slice;
  registers must exist, store values, and not hang software that polls
  transfer-complete. RCNT gpio bits read back what was written for
  direction/data in the low bits **[approx]**.

## 9. sound

two subsystems mixed to stereo output: psg channels 1-4 (game boy
derived) and direct sound a/b (8-bit pcm fifos). master control:
SOUNDCNT_X (0x04000084): bit 7 = psg master enable (writing 0 powers
down the psg: all psg registers cleared and channels stop **[exact]**),
bits 3-0 = channel 1-4 active flags (read-only).
SOUNDCNT_H (0x04000082): bits 1-0 psg output ratio (25/50/100%),
bit 2 direct sound a volume (0 = 50%, 1 = 100%), bit 3 direct sound b
volume, bit 8 a enable right, bit 9 a enable left, bit 10 a timer
select (0 = timer0, 1 = timer1), bit 11 a fifo reset (write 1),
bits 12-15 same for b (right, left, timer, reset).
SOUNDCNT_L (0x04000080): bits 2-0 master volume right (psg), bits 6-4
master volume left, bits 11-8 = psg channel enables right (ch1-4),
bits 15-12 = enables left; bits 7 and 3 unused. (bit 8 = ch1 right,
bit 11 = ch4 right, bit 12 = ch1 left, bit 15 = ch4 left **[exact]**.)
SOUNDBIAS (0x04000088): bits 9-0 bias level (default 0x200), bits 15-14
amplitude resolution / sample rate select. bias centers the dac output;
changing it shifts the output level. baseline: apply as dc offset in
mixing, default value at boot.

### 9.1 psg channel 1 (square + sweep) and 2 (square)

registers (gba addresses; gb nrxx equivalents in parentheses):
ch1: SOUND1CNT_L 0x04000060 (nr10 sweep), SOUND1CNT_H 0x04000062
(nr11 duty/length + nr12 envelope), SOUND1CNT_X 0x04000064
(nr13/nr14 frequency + trigger/length-enable).
ch2: SOUND2CNT_L 0x04000068, SOUND2CNT_H 0x0400006c.
ch3: SOUND3CNT_L 0x04000070 (nr30 dac/bank), SOUND3CNT_H 0x04000072
(nr31 length, nr32 volume), SOUND3CNT_X 0x04000074 (nr33/nr34).
ch4: SOUND4CNT_L 0x04000078 (nr41 length, nr42 envelope),
SOUND4CNT_H 0x0400007c (nr43 polynomial, nr44 trigger).
wave ram: 0x04000090-0x0400009f (16 bytes, 32 4-bit samples).

- square wave: duty cycles 12.5/25/50/75% (duty field 0-3), frequency
  f = 131072 / (2048 - x) hz where x is the 11-bit frequency register.
  phase advances at the channel clock; output is volume or 0 by duty.
- length counter: loadable (64 - value for square/noise, 256 - value
  for wave), counts down at 256 hz when length-enable set; reaching 0
  stops the channel. triggering with length 0 reloads full length
  (with the gb-family quirk: if length-enable is set in the same write
  that triggers, the reloaded length is decremented once immediately
  **[approx]** — gb apu edge cases of this kind are an accuracy area;
  implement the mainstream documented behavior and flag deviations).
- envelope: initial volume, direction (up/down), period (step time =
  period / 64 s; period 0 disables). steps at 64 hz frame-sequencer
  ticks. volume clamps 0-15. dac off condition: envelope initial
  volume 0 and direction down disables the channel dac; triggering
  with dac off does not start the channel **[exact]** (gb rule, applies
  to ch1/2/4; ch3 dac is its own enable bit).
- sweep (ch1 only): period (bits 6-4 of SOUND1CNT_L, step time =
  period / 128 s), negate bit 3, shift bits 2-0. on sweep tick,
  frequency += frequency >> shift (or -= if negate). overflow past
  2047 stops the channel. sweep calculation also runs at trigger when
  shift nonzero, and a negate-mode calculation after a previous
  positive calculation stops the channel (gb rule) **[approx]**.
- trigger (bit 15 of CNT_X/H write): restarts channel: length reload
  if zero, envelope volume/period reset, sweep shadow frequency =
  frequency, phase reset (square/noise; wave position reset with the
  gb wave-corruption quirk explicitly **not** required **[simplify-ok]**).

### 9.2 psg channel 3 (wave)

- 32 samples of 4 bits in wave ram, two banks of 16 bytes on gba
  (bank select bit 6 of SOUND3CNT_L, dac enable bit 7, dimension bit 5:
  0 = one bank of 32 samples, 1 = two banks played as 64 samples)
  **[exact]**. cpu accesses wave ram bank opposite to the playing bank
  when dimension = 0... precisely: the cpu-visible bank is selected by
  bit 6 inverted relative to playback **[uncertain]** in direction;
  observable rule to implement and test: writes go to the bank not
  currently playing, or the selected bank when channel is off. flag it.
- frequency f = 2097152 / (2048 - x) hz sample rate (one sample per
  period / 32... i.e. output frequency = 65536 / (2048 - x) hz for the
  full 32-sample cycle) **[exact]**.
- volume codes: 0 = mute, 1 = 100%, 2 = 50%, 3 = 25% (shift right
  0/1/2 of the 4-bit sample).

### 9.3 psg channel 4 (noise)

- lfsr clocked at 524288 / r / 2^(s+1) hz where r = divisor code
  (0 treated as 0.5) and s = shift clock frequency field of
  SOUND4CNT_H. width bit: 0 = 15-bit lfsr, 1 = 7-bit. output =
  NOT lfsr bit 0, gated by envelope volume. polynomial taps are the
  standard gb xor of bits 0 and 1 fed back to the top (and to bit 6
  in 7-bit mode) **[exact]**.
- length and envelope as square channels.

### 9.4 direct sound

- two fifos, 32 bytes each, written via FIFO_A (0x040000a0) and
  FIFO_B (0x040000a4) as bytes/halfwords/words (4 bytes pushed per word
  write, little-endian order). read side: one signed 8-bit sample per
  selected timer (0 or 1) overflow; the sample is held until the next
  overflow (zero-order hold) **[exact]**.
- when fifo occupancy drops to 16 bytes or fewer, a dma request is
  raised to the channel configured for fifo service (dma1 for a,
  dma2 for b in practice; hardware requests whichever of dma1/dma2 is
  in special timing mode with destination = the fifo address — the
  request is per-fifo, and the dma channel whose special mode matches
  services it) **[approx]**. the dma moves 16 bytes (4 words) with
  destination fixed.
- fifo reset bit (SOUNDCNT_H) empties the fifo. empty fifo outputs the
  last sample / 0 **[uncertain]**; baseline: hold last sample, decaying
  to 0 is not hardware behavior — pick hold and flag.
- output routing and volume per SOUNDCNT_H (section 9 header). direct
  sound is not gated by SOUNDCNT_X bit 7 (that is psg only) **[exact]**.

### 9.5 mixing and output

- psg channel sample values 0-15 scaled by master volume (0-7, output
  = value * (volume+1) in gb terms) and output ratio; direct sound
  samples -128..127 scaled by their volume bit. left/right sums are
  independent. clipping: hardware sums into a dac with bias; baseline
  mixes in floating or wide fixed point and clamps to output range
  **[approx]**. exact analog mixing levels are an accuracy area; the
  acceptance bar is correct relative levels, no dc drift, and correct
  channel routing.
- frame sequencer: psg length/sweep/envelope clocks derive from a
  512 hz sequencer (steps: length on even steps, sweep on steps 2/6,
  envelope on step 7, gb pattern) **[exact]** in pattern; its phase
  relative to power-on / SOUNDCNT_X enable is state (section 13).

## 10. cartridge backup

detection: games embed an ascii id string in rom, found by scanning the
rom image: `EEPROM_V`, `SRAM_V`, `FLASH_V` / `FLASH512_V` (64 kib),
`FLASH1M_V` (128 kib), each followed by a 3-digit version. the
implementation scans for these strings to select backup type and size,
with a manual override available **[exact]** as the industry-standard
heuristic; absence of any string = no backup. (some homebrew omits the
string; override covers it.)

### 10.1 sram

32 kib or 64 kib, byte-wide at 0x0e000000, plain read/write, mirrored
across the 64 kib window if 32 kib. waitstates from WAITCNT sram field.
contents persist across power cycles (the save file). fresh sram reads
as 0x00 or 0xff depending on chip **[uncertain]**; baseline 0x00... most
emulator practice is 0xff-filled new saves for flash, 0x00 for sram;
pick sram 0x00, flash 0xff, eeprom 0xff, and flag all three.

### 10.2 flash 64 kib / 128 kib

command protocol on the 8-bit backup bus (addresses are backup-window
offsets):
- unlock: write 0xaa to 0x5555, write 0x55 to 0x2aaa, then command
  byte to 0x5555. commands: 0x90 enter id mode (reads at offset 0/1
  return manufacturer/device ids), 0xf0 exit id mode / reset,
  0x80 erase setup (then unlock again and 0x10 to 0x5555 = chip erase,
  or 0x30 to a sector address = erase that 4 kib sector),
  0xa0 program byte (next write to any address programs that byte;
  bits can only go 1->0 without erase), 0xb0 bank switch (128 kib
  only; next write to offset 0 selects bank 0/1).
- common ids: 64 kib: sanyo 0x62/0x13, panasonic 0x32/0x1b,
  macronix 0xc2/0x1c... **[uncertain]** in exact pairing; 128 kib:
  macronix 0xc2/0x09, sanyo 0x62/0x13... the builder must choose one
  documented id pair per size, games check ids against a known list
  and refuse unknown chips, so the chosen pair must be a real one.
  flag the chosen values in accuracy notes for test-rom verification.
- erase sets bytes to 0xff. program/erase take time on hardware;
  games poll: during program, reading the address toggles bit 6 /
  returns complement of bit 7 until done. baseline: operations
  complete instantly and reads return final data **[simplify-ok]** —
  polling loops exit immediately, which games tolerate. a timed model
  with toggle bits is the accuracy refinement.
- writes that are not part of a valid command sequence are ignored.
  reads outside id mode return stored data (current bank for 128 kib).

### 10.3 eeprom

serial bitstream device in the rom address space at 0x0d000000
(also reachable through waitstate-2 window mirrors). accessed with
16-bit units (usually dma3), only bit 0 of each halfword is data.
sizes: 512 bytes (4 kbit, 6-bit block address) and 8 kib (64 kbit,
14-bit block address); block = 8 bytes. size is detected from the
first access pattern / rom string does not encode size: `EEPROM_V`
alone does not say which. heuristic: games using 8 kib eeprom perform
a read with 14-bit addressing first... the standard approach is to
infer from the dma transfer length of the first eeprom access
(9 halfwords-ish for 512b read command vs 17 for 8k) **[approx]**,
plus manual override. flag detection as an accuracy area.
- protocol: command bits clocked in one per halfword write:
  `11` = read request, `10` = write request, followed by block address
  bits (6 or 14, msb first), then for write: 64 data bits msb first,
  then a terminating 0 bit. for read: after the request, reads return
  4 dummy bits then 64 data bits msb first, one per halfword read.
  after a write, reading returns bit 0 = 1 when ready (write takes
  time; baseline instant-ready **[simplify-ok]**).
- eeprom reads/writes only respond in the 0x0d000000 window when the
  rom is 16 mib or smaller... precisely, the eeprom chip-select is
  decoded from address lines such that for roms larger than 16 mib the
  window moves **[uncertain]**; baseline: always decode 0x0d000000,
  flag it.

### 10.4 persistence semantics

backup contents are part of machine state for save-state purposes but
also persist independently (battery save). writes mark the save dirty;
the host flushes on quantum boundaries / shutdown. a save-state load
must restore backup contents as of the state, and the dirty flag must
reflect divergence from the on-disk save **[exact]** as a corebump
contract, whatever the host policy.

## 11. boot state and bios services (no bios bytes)

the implementation ships no bios rom. two mechanisms replace it:
skip-boot initial state, and high-level emulation (hle) of bios entry
points and SWI services. behavior below is the observable contract.

### 11.1 skip-boot state **[exact]** in the listed items

at cartridge entry (pc = 0x08000000, arm state):
- CPSR = 0x1f (sys mode, irq/fiq unmasked, arm state). **[approx]**:
  some references give 0xdf-style masked variants at the moment of
  handoff; games set up their own stacks and modes immediately, and
  test roms that check boot state check the stack pointers below.
  flag CPSR mask bits as verify-against-test-rom.
- sp (sys/usr) = 0x03007f00, sp_irq = 0x03007fa0, sp_svc = 0x03007fe0.
- lr and r0-r12 = 0 **[approx]** (bios leaves some values in registers
  in reality; zeroing is the baseline, flag it).
- iwram/ewram/vram/palette/oam zeroed except: the irq handler pointer
  at 0x03007ffc = 0, and bios-reserved iwram top area
  (0x03007e00-0x03007fff) zeroed.
- i/o registers at reset values: DISPCNT 0, DISPSTAT 0, BGxCNT 0,
  scroll/affine registers 0 except affine matrix identity
  (PA = PD = 0x0100) **[approx]**, WININ/WINOUT 0, BLDCNT 0,
  SOUNDCNT_L/H 0, SOUNDCNT_X 0, SOUNDBIAS 0x0200, dma control 0,
  timers 0, KEYINPUT 0x03ff, IE/IF/IME 0, WAITCNT 0, POSTFLG 1.
- cycle counter starts at a frame boundary: vcount 0, dot 0, at the
  start of scanline 0. (real bios boot takes ~1-2 seconds of logo;
  skip-boot does not reproduce the delay **[simplify-ok]**, games do
  not depend on it except through POSTFLG and initial register state.)

### 11.2 SWI services (hle)

SWI number: arm state bits 23-16 of the comment field; thumb state the
imm8. arguments/results in r0-r3 (and memory) per service. the
implementation intercepts the SWI vector entry, performs the service,
and returns as if from svc mode (CPSR restored, pc = instruction after
SWI). services to implement:

| # | name | contract |
|---|---|---|
| 0x00 | SoftReset | restart: if byte at 0x03007ffa is 0, entry 0x08000000 (rom), else 0x02000000 (ewram); stacks reset as 11.1, other state per RegisterRamReset defaults **[approx]** |
| 0x01 | RegisterRamReset | r0 flag bits select regions to clear: ewram, iwram (except top 0x200), palette, vram, oam, sio regs, sound regs, other i/o. exact bit assignment: bit0 ewram, bit1 iwram, bit2 palette, bit3 vram, bit4 oam, bit5 sio, bit6 sound, bit7 other **[approx]** |
| 0x02 | Halt | halt until enabled interrupt (8.2) |
| 0x03 | Stop | stop mode (8.2) |
| 0x04 | IntrWait | r0 = discard old flags, r1 = irq mask to wait for; halts until (IE & IF & mask) != 0, acknowledging consumed flags in the bios mirror at 0x03007ff8 **[approx]** in mirror details |
| 0x05 | VBlankIntrWait | IntrWait for vblank |
| 0x06 | Div | r0/r1 signed: r0 = quotient, r1 = remainder, r3 = abs(quotient). division by zero hangs on hardware (bios loops); baseline: return 0s and flag **[simplify-ok]** |
| 0x07 | DivArm | same with r0/r1 swapped as inputs |
| 0x08 | Sqrt | r0 = integer sqrt of r0 (unsigned) |
| 0x09 | ArcTan | r0 = arctan of signed fixed-point ratio, result in 0..0x4000 representing 0..pi/2 scaled **[approx]** exact fixed-point formats to pin in tests |
| 0x0a | ArcTan2 | two-argument arctangent, result 0..0xffff for full circle |
| 0x0b | CpuSet | r0 src, r1 dst, r2 = count (21 bits) + flags: bit 24 fixed source, bit 26 size (0 halfword, 1 word). copies/fills |
| 0x0c | CpuFastSet | word units, count in 8-word blocks, fixed-source flag bit 24 |
| 0x0d | BgAffineSet | computes affine bg parameters from source structs to dest |
| 0x0e | ObjAffineSet | computes obj affine matrices, r2 count, r3 stride |
| 0x0f | BitUnPack | bit-depth expansion unpack |
| 0x10 | LZ77UnCompWram | lz77 decompress to ram (byte writes) |
| 0x11 | LZ77UnCompVram | lz77 decompress (halfword writes, vram-safe) |
| 0x12 | HuffUnComp | huffman decompress |
| 0x13 | RLUnCompWram | run-length decompress |
| 0x14 | RLUnCompVram | run-length, vram-safe |
| 0x15 | Diff8bitUnFilterWram | delta decode 8-bit |
| 0x16 | Diff8bitUnFilterVram | delta decode 8-bit vram |
| 0x17 | Diff16bitUnFilter | delta decode 16-bit |
| 0x18 | SoundBias | r0 0/1: ramp bias down/up (click avoidance) **[approx]** |
| 0x19 | SoundDriverInit | bios sound driver: out of scope, no-op + flag **[simplify-ok]** |
| 0x1a-0x28 | SoundDriver* / midi / wave functions | no-op stubs returning 0 **[simplify-ok]**; a game using the bios sound driver will be silent, recorded as known gap |
| 0x2a | GetBootLogo / custom | not a real service; treat unknown SWI numbers as no-op return **[simplify-ok]** |

decompression formats are the standard gba bios formats (header word:
low byte is the type tag — 0x10 lz77, 0x20 huffman, 0x30 rl,
0x80/0x81 diff; bits 31-8 =
decompressed size). the builder implements from the format facts:
lz77 flag bytes with 8 blocks, back-reference length/offset encoding;
huffman tree table then bitstream; rl flag byte with run/literal;
diff cumulative sums. exact bit layouts are test-pinned (section 16);
if the builder cannot derive a layout confidently it is a spec defect
to report, not to guess silently.

timing of hle services: charge an approximate cycle cost proportional
to work done (e.g. CpuSet per word) **[approx]**; zero-cost hle breaks
games that use SWI duration for pacing rarely, but timing test roms
will see it. record the cost model.

### 11.3 irq dispatch (hle)

when the cpu takes irq, pc goes to vector 0x18 in bios space. hle
contract: save r0-r3, r12, lr_irq on the irq stack (as the real bios
dispatcher does), load handler address from 0x03007ffc, switch to
sys mode with the irq stack, call the user handler with lr pointing
back into bios, and on return
restores registers and returns from exception. observable contract
for games: handler runs in sys mode (so it can use the user bank),
with sp = irq stack area, r0-r3/r12 clobberable, return via `BX lr`.
if the handler pointer is 0, the dispatcher just returns.
**[approx]** in stack layout details; the mode/register contract is
**[exact]** because games depend on it.
undefined-instruction and SWI vectors similarly intercept: SWI per
11.2; undefined instruction with no bios handler is a fatal trap for
the host to surface (games do not recover from it).

## 12. quantum definition

- one quantum = one video frame = 280896 cpu cycles, boundary at
  vcount 0 dot 0 (start of scanline 0). **[exact]**
- input (KEYINPUT state) is latched at quantum start and held constant
  for the whole quantum, unless the host explicitly uses a sub-quantum
  input mode (not this slice).
- the core runs deterministically: same initial state + same input
  sequence per quantum => identical framebuffer, audio samples, and
  end state, on any host. no wall-clock, no unseeded randomness inside
  the core. (the gba has no hardware rng; noise channel lfsr is
  deterministic state.)
- audio output per quantum: a fixed number of stereo samples at the
  host-chosen rate, produced by resampling the internal mix; the
  internal sample generation is cycle-driven (timer overflows, psg
  clocks), the resampler phase is part of machine state if it can
  affect the next quantum's samples.
- save states are only taken at quantum boundaries (section 13); mid-
  quantum state (pipeline, dma burst in flight) is never serialized,
  which is why pipeline registers are excluded from the state schema.
  events scheduled inside the quantum (scanline, timer, dma triggers)
  are processed in cycle order internally; the scheduler's pending
  event queue at a quantum boundary must be empty or derivable from
  serialized state (cycle counter + device state).
- a quantum may end early only on a fatal trap (undefined instruction
  with no handler, host breakpoint). halt/stop do not end the quantum;
  time advances to the next wake event or quantum end.

## 13. complete machine state enumeration

everything below must round-trip through the state schema. sizes are
the hardware sizes; encoding is the builder's schema design.

cpu:
- r0-r12 (current bank view is not enough: all banked copies —
  r8-r12 fiq copies, r13/r14 for fiq/irq/svc/abt/und, r13/r14 usr/sys),
  pc, CPSR, SPSR_fiq/irq/svc/abt/und.
- halt/stop state flag; pending irq line state (derivable from IE/IF/
  IME/CPSR, but serialize if cached).
- open-bus latch value; last-fetch region/state if open bus depends on
  it. prefetch buffer contents/position if prefetch is implemented.

memory:
- ewram 256 kib, iwram 32 kib, palette 1 kib, vram 96 kib, oam 1 kib.
- backup contents (sram/flash/eeprom image) + dirty flag.
- rom identity (hash) — state is invalid for a different rom.

i/o and devices:
- all i/o register values that are readable or affect behavior:
  DISPCNT, DISPSTAT enables + vcount setting, BGxCNT x4, scroll
  registers, affine matrix + reference registers **and** internal
  latched reference points, window registers, WININ/WINOUT, BLDCNT,
  BLDALPHA, BLDY, MOSAIC, green-swap bit.
- ppu position: scanline, dot/cycle within line, vblank/hblank flag
  states if not derivable from position, window vertical latch state,
  mosaic line counters.
- dma x4: SAD/DAD/CNT_L/CNT_H register values **and** internal latched
  source/destination/count, active/triggered state.
- timers x4: reload value, live counter, control, prescaler phase
  (cycles accumulated toward next tick), cascade pending.
- interrupt: IE, IF, IME.
- keypad: KEYCNT; current latched input is host state, but the value
  visible to the game this quantum is serialized if a state can be
  taken mid-quantum by the host (it cannot per section 12; still list
  KEYINPUT latch for completeness).
- WAITCNT, POSTFLG, HALTCNT state, RCNT/SIO registers, JOY registers,
  internal memory control register value.
- sound: SOUNDCNT_L/H/X, SOUNDBIAS; per psg channel: frequency
  register, phase accumulator, length counter + enable, envelope
  volume/period counter/direction, duty position, sweep shadow
  frequency + sweep timer + negate-used flag, wave bank/dimension/
  sample position, wave ram both banks (32 bytes), noise lfsr value,
  channel active/dac flags; frame sequencer step + phase.
- direct sound: fifo a/b contents (32 bytes each) + read/write
  positions + occupancy, current held sample a/b, timer selection is
  in SOUNDCNT_H.
- backup device state: flash mode (ready/id/erase/program/bank),
  current bank, eeprom protocol state (bits received, command/address
  shift register, read bit position, write-in-progress), detected
  backup type/size.
- cycle counter (total cycles, or frame count + position), frame
  counter.
- bios hle state: none persistent except what lives in iwram
  (handler pointer, intrwait mirror) which is already serialized as
  iwram; if hle keeps host-side state it must be listed here by the
  builder or eliminated.

explicitly not state: framebuffer (derivable by rendering; but if the
host displays the last completed frame while paused, that is host
state), audio resampler buffers beyond phase, rom contents.

## 14. accuracy areas

ranked by how likely real software or test roms are to observe them:

1. instruction timing with waitstates + prefetch (2.12, 3.4): games
   with cycle-timed raster effects, timing test roms.
2. mid-scanline register writes: scroll, window, blend, palette, bg
   enable changes partway across a line. a scanline renderer gets
   per-line effects right and per-pixel effects wrong.
3. affine reference-point latching and fixed-point rounding (4.3).
4. dma trigger timing and cpu stall duration; hblank dma effects;
   fifo dma starvation behavior.
5. open-bus values per execution region (3.5).
6. sprite per-line rendering budget and overflow dropping (4.4).
7. sound: envelope/sweep/length edge cases, dac-off rules, mixing
   levels, direct-sound sample timing vs timer phase.
8. eeprom size detection and protocol timing; flash id values and
   program/erase polling behavior.
9. bios hle: SWI cycle costs, IntrWait flag mirror semantics, irq
   dispatcher stack layout, boot register values.
10. timer prescaler phase alignment; cascade + irq same-cycle order.
11. window edge coordinates (x1>x2 etc.), window vertical latching.
12. multiply early-termination timing; register-shift pc+12 rule;
    empty register list quirk; base-in-list writeback cases.
13. vram/palette/oam access contention cycles during display.
14. serial link behavior with no partner; stop mode exactness.

## 15. known simplification candidates

each is acceptable for a first slice only if recorded in accuracy
notes with its observable deviation:

- scanline-granular ppu rendering (no mid-line effects).
- no game pak prefetch buffer; waitstate timing only.
- hle bios with approximate SWI costs; bios sound driver stubbed.
- instant flash program/erase; instant eeprom write-ready.
- sprite line budget ignored (all 128 objs always drawn).
- open bus = last fetched opcode, no per-region tables.
- stop mode implemented as halt + blank.
- serial link stubbed to "no partner" behavior.
- multiply fixed worst-case timing.
- no vram/oam access contention; oam hblank access always allowed.
- green-swap register stored, effect ignored.
- audio mixing in float with clamp; no analog dac modeling.
- rom mirroring by power-of-two size.
- undefined-behavior corners (MSR T-bit, invalid modes, SPSR in usr)
  given benign deterministic behavior.

## 16. acceptance tests

objective, checkable; done means these pass with evidence, not eyeball.

unit/behavioral (written by builder from this spec):
- arm data processing: every opcode, immediate rotation, all shift
  types and edge cases (amount 0/32/>32, RRX), flag outcomes including
  overflow and shifter carry.
- arm load/store: addressing modes, writeback, unaligned LDR/STR/LDRH/
  LDRSH rotation, byte/halfword/signed variants.
- LDM/STM: all four modes, empty list, base in list, S-bit forms,
  pc load.
- multiply/long multiply including accumulate and flag rules.
- thumb: every format, BL two-halfword lr intermediate state, pc-relative
  alignment rule, push/pop pc.
- condition codes: all 15, failed condition is a true no-op.
- exceptions: SWI, undefined, irq entry/return register and mode state.
- memory: mirroring (ewram/iwram/vram fold/palette/oam), byte-write
  duplication in palette/vram, oam byte-write ignore, open bus reads.
- ppu: each bg mode renders a known scene pixel-exact; text bg sizes
  and screenblock composition; affine identity/rotation/scale;
  bitmap modes 3/4/5 incl. frame select; sprites: sizes, flips,
  1d/2d mapping, priority ordering vs bgs and each other, affine and
  double-size, semi-transparent; windows win0/win1/obj/outside
  precedence; blending alpha/brighten/darken with coefficient clamp;
  mosaic.
- ppu timing: vcount sequence, vblank/hblank flags and irq lines,
  DISPSTAT vcount match, frame = 280896 cycles.
- dma: all timing modes, repeat + dest reload, count 0 = max, fifo
  dma refill, irq on completion, priority order, cpu stall cycles.
- timers: prescalers, cascade chain, reload on overflow, irq,
  timer-driven direct sound sample rate.
- interrupts: IE/IF/IME gating, ack-by-write-1, halt wake conditions
  (including IME=0 wake), keypad irq any/all.
- sound psg: square duty/frequency, envelope up/down, sweep up/down/
  overflow stop, wave playback both banks, noise lfsr sequence 15/7
  bit, length counter stop, dac-off rules, master power off clears.
- direct sound: fifo push/pop order, timer sample tick, dma refill
  threshold, routing/volume bits, fifo reset.
- backup: sram read/write persist; flash id mode, sector erase, chip
  erase, program byte, bank switch; eeprom read/write block protocol
  both sizes; detection string scan for each type.
- boot/hle: skip-boot register/stack/io state; each SWI in 11.2
  against known input/output vectors (div, sqrt, arctan, cpuset,
  decompressors on crafted streams); irq dispatcher contract.
- state: serialize at quantum boundary, restore into a fresh instance,
  run N quanta with fixed inputs, framebuffer+audio+state hash equal
  to the uninterrupted run. repeat for states taken in each bg mode,
  mid-dma-repeat, mid-sound-envelope, flash bank 1, eeprom mid-write
  (if representable at boundary).
- determinism: two independent runs, same inputs, identical hashes
  per quantum for 600 quanta.

test-rom / external (where licensing permits running them; results
recorded, roms not shipped):
- known cpu test suites for arm/thumb instruction behavior
  (armwrestler-class, jsmolka gba-tests cpu/memory/save categories,
  fuzz-generated arm/thumb streams with known-good result hashes).
- ppu test roms (mode/window/blend/affine scenes with reference
  screenshots compared pixel-exact).
- timing test roms (waitstate/prefetch/dma/timer measurements).
- the official-style aging/functional test categories: memory, dma,
  timer, sound, backup — as behavior checklists, not copied code.
- homebrew smoke set: several freely-licensed homebrew titles boot to
  interactive state, save/load works where applicable.
- commercial software is not an acceptance input for this slice.

performance acceptance:
- sustained full speed (59.7275 quanta/s) on the target host with
  audio, measured, with headroom reported. no specific host is named
  in this spec; builder records the measurement environment.

## 17. spec defects and uncertainties

labeled [uncertain] inline and collected here for the builder/verifier:

- multiply C flag destroyed value; base-in-list STM stored value when
  base is not lowest; SPSR read in usr/sys; invalid mode writes.
- rom mirroring beyond rom size; i/o unmapped read values; word
  accesses to backup window assembly.
- WAITCNT/dma address mask exact table; dma preemption granularity;
  immediate-dma start delay exact cycles; video-capture dma line range.
- hblank/vcount flag exact cycle offsets; window inverted-coordinate
  behavior; obj 2d mapping 8bpp stride detail; bitmap mode 5 border.
- flash manufacturer/device id pairings per size; fresh-save fill
  values per backup type; eeprom size inference and window decode for
  large roms; wave ram cpu-visible bank direction; empty fifo output.
- skip-boot CPSR mask bits and r0-r12/lr values; affine matrix reset
  identity assumption; RegisterRamReset bit assignment order;
  IntrWait mirror semantics; arctan fixed-point formats;
  decompression format bit layouts (builder derives + test-pins, or
  reports as defect).
- sound: length-reload-at-trigger quirk details, sweep negate rule
  details, mixing levels.

## 18. attestation

- author: reader team, corebump slice 9 two-team clean-room process.
- sources: the author's model knowledge of publicly documented gba
  hardware behavior (gbatek-style hardware facts: register maps, bit
  fields, timing constants, protocols) and general knowledge of what
  publicly known test roms check. no documentation text was copied;
  facts were re-expressed in the author's own structure and wording.
- no code consulted: the author did not open `src/` or any other
  implementation file in this repository, and did not read any existing
  emulator source code anywhere, for this spec. repository interaction
  was limited to confirming the clean tree/head and writing this file.
- model involvement disclosed: this spec was written by an ai model
  (Muse Spark, via the muse agent system) from its training knowledge.
  hardware facts from model memory can be wrong in detail; that is why
  section 17 exists and why acceptance is test-based. the verifier
  team should treat every constant here as a claim to be checked
  against test behavior, not as ground truth.
- no bios bytes, rom bytes, logo bytes, or other copyrighted material
  are included. register names and hardware constants are functional
  facts.
