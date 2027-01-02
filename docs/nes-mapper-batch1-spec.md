# nes mapper batch 1 behavioral spec amendment

spec version: 1
status: reader-side behavioral spec amendment to
`docs/nes-behavioral-spec.md` v1
mappers added: 6, 11, 15, 17, 34, 66, 71, 79, 113
eventual implementation language: javascript (this document is not code)

## purpose, scope, and provenance

this amendment extends the cartridge section of the base nes spec
with nine more iNES mapper numbers. everything in the base spec
that this amendment does not explicitly change still holds: the
cpu, ppu, apu, timing model, instruction-boundary ordering, open-bus
reads returning declared 0, the read-modify-write single-write
simplification, bank numbers reduced modulo the number of banks of
that size actually present, refusal by name with no silent fallback
and no mutation of the machine on a rejected load, and snapshot
canonical-form rules.

this document was written from hardware knowledge and public
hardware documentation, in the author's own words. no existing
emulator implementation was consulted, and no cartridge image or
program title is used anywhere in it: every acceptance test below
is synthetic and hand-authored.

in scope: the register, banking, mirroring, ram, irq, power-on,
reset, header-variant, snapshot-state, accuracy, and fixture
behavior of the nine mappers, at the same declared-model level as
the base spec's mapper sections.

out of scope, declared as absences rather than approximated:

- nes 2.0 headers remain refused by name (`nes-2.0-header`), even
  though several mappers in this batch have nes 2.0 submapper
  assignments that would disambiguate board variants. where a
  variant cannot be told apart in an iNES 1.0 header, this
  amendment pins one declared default or one declared heuristic
  and names the resulting known failure. submapper support is a
  later capability that would supersede those defaults.
- expansion audio: none of these nine mappers has any. the audio
  output contract is unchanged; no mapper in this batch adds a
  channel, a dac, or a mixing term.
- irq sources: only mappers 6 and 17 generate irq. mappers 11, 15,
  34, 66, 71, 79, and 113 never assert the cpu irq line; their
  sections repeat this so the absence is tested, not assumed.
- the copier functions behind mappers 6 and 17 (disk/parallel
  loading, gui mode, pass-through mode, realtime save/restore,
  floppy controller) are not modeled. only the play-mode banking
  subset defined below exists. mode bits that would enter the
  unmodeled functions are stored and inert, as specified, and the
  mapper-6/17 accuracy areas carry the cap.
- bus conflicts are not modeled, extending the base spec's rule:
  where a register sits in prg rom space and the board would AND
  the written value with the rom byte at that address, this model
  takes the written value as-is. the affected mappers are 11, 15,
  34 in its bnrom variant, and 66. the other mappers in this batch
  have their registers outside rom space or behind an asic latch
  and have no bus conflict to model.
- lockout-defeat circuitry (charge pumps, cic stun latches,
  microcontrollers) has no observable behavior in this core and is
  not modeled. register bits that exist only to drive it are
  dropped, not stored, where a section says so.

## common rules for this batch

### header handling

the base spec's header parsing, archaic-header cleanup, and
refusals apply unchanged, with these batch-specific consequences
and additions:

- archaic cleanup (any of bytes 12-15 nonzero) discards the mapper
  number's high nibble before the mapper is identified. mappers
  17, 34, 66, 71, 79, and 113 all have a nonzero high nibble, so
  an archaic header can never load as one of them: it loads as the
  low-nibble mapper (1, 2, 6, 7, 15, and 1 respectively) or is
  refused under that number's rules. this is the base rule
  operating as written, stated here because it is testable.
  mappers 6, 11, and 15 have a zero high nibble and can load from
  an archaic header; byte 8 and byte 9 are then ignored as the
  base spec states.
- pal-only, vs. system, and playchoice refusals apply to all nine
  mappers exactly as in the base spec.
- size refusals: each mapper section states a prg capacity, a chr
  capacity, and a minimum/window granularity. an image outside
  those bounds is refused by name as `mapper-<n>-prg-size` or
  `mapper-<n>-chr-size`, naming the declared size. oversize is
  refused rather than truncated because the latch bits physically
  cannot reach the extra banks; silently unreachable rom is a
  mislabeled image, not a banking choice. within capacity, a
  non-power-of-two bank count follows the base modulo rule.
- chr ram versus chr rom: byte 5 = 0 means chr ram. on mappers
  whose boards carry chr rom (11, 34, 66, 79, 113), chr ram is
  8 kb, banked by the same register with the bank number reduced
  modulo 1, and writable through `$2007`. on mappers whose boards
  carry chr ram (15, 71), a chr rom section of at most 8 kb is
  mapped read-only in place of the ram, extending the base spec's
  uxrom/aorom choice; chr rom above 8 kb on those mappers is a
  `mapper-<n>-chr-size` refusal. mappers 6 and 17 are special:
  their chr memory is always ram of a fixed capacity, initialized
  from the chr section (see their section).
- prg ram: except where a section says the board carries ram
  (34 nina variant, 6, 17), prg ram at `$6000`-`$7FFF` exists only
  when the header declares it (battery bit, byte 8 size, or
  trainer), at 8 kb, volatile unless the battery bit makes it
  persistent through the base handshake. byte 8 declaring more
  than 8 kb is refused by name as in the base spec, except on
  mappers 6 and 17, where byte 8 is ignored (their work ram is a
  fixed 32 kb and the archaic field cannot describe it).
- battery bit on a board with no prg ram creates the 8 kb
  persistent prg ram, per the base rule. the exception is mappers
  6 and 17: the hardware has no battery saving, so the battery bit
  is ignored there, no persistent storage is declared, and
  supplied persistent bytes are refused as for any non-battery
  cartridge.
- trainer: the base rule (512 bytes loaded at `$7000`-`$71FF` at
  power-on, after persistent bytes, prg ram treated as present)
  applies to mappers 11, 15, 34, 66, 71, 79, and 113, and trainer
  code is not executed by the core. mappers 6 and 17 override the
  execution part; see their section.
- four-screen bit: nametable mirroring is four-screen regardless
  of mapper control, extending the base rule, with one exception:
  on mappers 6 and 17, chr-memory nametable mode (below) wins over
  the four-screen bit, because the nametables then come from chr
  ram and there is no ciram arrangement to override. mapper
  mirroring registers still latch their values while four-screen
  is in effect; they are inert, not frozen.
- header mirroring bit (byte 6 bit 0): used as the fixed mirroring
  on mappers 11, 34, 66, and 79; used as the initial mirroring on
  mappers 6, 17, and 71; ignored on mappers 15 and 113, whose
  latch power-on value decides the initial mirroring. each
  section states which.

### power-on and reset

- power-on register values are declared deterministic choices
  where the hardware latch state is unspecified. for the discrete
  latch mappers (11, 34, 66, 71, 79, 113) the declared power-on
  latch is 0, so the reset vector is fetched from prg bank 0 (or
  the fixed last bank where the geometry has one). hardware may
  power up in another bank; images that need a different boot bank
  are a known failure of the boot-state and per-mapper areas, and
  the fixture pins the declared choice.
- reset does not change mapper registers, extending the base rule,
  with one exception: mapper 15's latch is cleared by reset as
  well as by power-on (that is the board's documented behavior),
  so a reset event returns it to its power-on banking and
  mirroring before the reset vector is fetched. on mappers 6 and
  17 a reset event does not re-run trainer initialization; that
  happens at power-on only, and the difference from a hardware
  hard reset is a named known failure.
- a register write takes effect at the writing instruction's
  boundary, per the base timing model. in particular, a write that
  banks out the currently executing window affects the next
  instruction fetch, never the writing instruction itself. there
  is no write delay on any mapper in this batch.

### snapshot state

the base state schema's mapper union gains one tagged variant per
mapper below. each section lists its fields; fields for other
mappers are absent, not zeroed filler. stored register bytes are
kept in canonical masked form: bits a section calls ignored or
dropped are stored as 0, so two encodings of one state cannot
differ in dead bits. derived window mappings are not state.
chr ram and prg ram bytes are state at their declared sizes; on
mappers 6 and 17 that means the full chr ram capacity and the
32 kb work ram plus 4 kb scratch ram, which the schema must size
per mapper rather than assuming the base 8 kb.

### accuracy areas

one new area per mapper, following the base derivation rule (a
non-empty known-failures list caps its area at self-reported):

| area | covers | cap from declared simplifications |
|---|---|---|
| mapper-6-magic-card | latch modes, mirroring, work/scratch ram, irq counter, trainer entry | self-reported: play-mode subset only, copier functions absent, prg write-protect inert |
| mapper-11-color-dreams | prg/chr latch | self-reported: bus conflicts unmodeled, power-on latch declared |
| mapper-15-multicart | address/data latch, four banking modes, mirroring, chr ram protect | self-reported: bus conflicts unmodeled, mapper-hack images not accommodated |
| mapper-17-super-magic-card | 4m prg banking, 1 kb chr banking, mirroring, irq counter, trainer entry | self-reported: play-mode subset only, copier functions and mmc4 latch mode absent |
| mapper-34-bnrom-nina | both variants and the selection rule between them | self-reported: bus conflicts unmodeled on bnrom, variant heuristic without submapper |
| mapper-66-gxrom | prg/chr latch | self-reported: bus conflicts unmodeled, power-on latch declared |
| mapper-71-camerica | prg bank select, single-screen mirroring variant | self-reported: variant heuristic without submapper |
| mapper-79-nina-03-06 | expansion-space latch | test-verified reachable |
| mapper-113-hes-ntd8 | expansion-space latch with mirroring bit | self-reported: hardwired-mirroring images under this number mirror wrong |

the manifest capability list gains these nine mapper numbers with
their board names, and the known-absences declaration updates to
name the copier functions and the submapper defaults. the derived
tier remains self-reported by weakest-area derivation.

## mappers 6 and 17: magic card play-mode subset

these two numbers do not denote ordinary boards. they denote
images extracted from disk images for a ram cartridge: mapper 6
for the earlier 1m/2m models, mapper 17 for the later super model.
the cartridge held the program and character data in ram, loaded
from disk, and the numbers record the register state the loader
left behind. this amendment models that play-mode register state
and the banking hardware behind it, as one shared machine with two
different initial states and capacities. it does not model the
loader.

capacities and memory:

- prg memory: mapper 6, 256 kb; mapper 17, 512 kb. the image's prg
  section initializes the low end of it; the rest is zero at
  power-on. a prg section larger than the capacity is a
  `mapper-<n>-prg-size` refusal; mapper 17 additionally refuses a
  prg section under 32 kb, because its initial bank registers are
  defined relative to the image's last banks. prg memory is
  read-only in this subset (see write-protect below), so its
  contents are not snapshot state: they are re-derived from the
  image, whose hash the snapshot already checks.
- chr memory: ram, always. mapper 6, 32 kb; mapper 17, 256 kb. the
  image's chr section (possibly empty) initializes the low end;
  the rest is zero. a chr section larger than the capacity is a
  `mapper-<n>-chr-size` refusal. the full capacity is snapshot
  state. bank numbers wrap within the capacity, not within the
  image size: selecting a chr bank the image never filled reads
  zeroes (or whatever the program wrote there), it does not alias
  a filled bank. prg bank numbers likewise address the full
  capacity, zero-filled past the image.
- work ram: 32 kb, seen as an 8 kb window at cpu `$6000`-`$7FFF`,
  bank selected by register `$4500` bits 5:4. volatile, zeroed at
  power-on, snapshot state. the battery bit is ignored (see
  common rules).
- scratch ram: 4 kb at cpu `$5000`-`$5FFF`, plain read/write,
  zeroed at power-on, snapshot state. on hardware some scratch
  locations are continuously overwritten with cached register
  values for the realtime-save function; that caching is not
  modeled, and scratch ram here is never written by anything but
  the program. named known failure.
- expansion space otherwise: reads of `$4020`-`$4FFF` return
  declared 0 except the register reads named below; writes there
  are ignored except the registers named below. in particular the
  disk-adapter irq registers at `$4024`/`$4025`, which some images
  abuse for frame timing because the early models had no irq
  counter of their own, do nothing here: no irq is generated and
  no acknowledgement happens. named known failure.

registers (all write-only except where a read is named; reads of
write-only registers return declared 0, including the hardware
state registers at `$4500`/`$4501`, whose button/parallel-port
bits have no meaning in this core):

- latch (`$8000`-`$FFFF`, write): an 8-bit latch, bus-conflict-free.
  its meaning depends on the latch banking mode (below). every
  write to rom space updates the latch, in every mode, including
  when the 2m/4m banking below is active; the same write also
  updates the corresponding 2m bank register and the shared chr
  bank bits, because the registers overlap on hardware. this is
  observable: a rom-space write while 4m banking is active changes
  the chr bank (through the shared bits) even though it does not
  change prg banking.
- 1m mode register (`$42FC`-`$42FF`, write): the address and data
  together carry three fields. address bit 1 is the prg
  write-protect/latch-enable bit. address bit 0 is the high bit of
  the mirroring type; data bit 4 is the low bit: type 0 =
  single-screen low page, 1 = single-screen high page, 2 =
  vertical, 3 = horizontal. data bits 7:5 select the latch banking
  mode (0-7, table below). data bits 3:0 are ignored. so a write
  to `$42FF` sets protect on and mirroring type 2 or 3 by data
  bit 4, and a write to `$42FE` sets protect on and type 0 or 1.
- 2m/4m mode register (`$43FC`-`$43FF`, write): address bit 0 = 1
  disables 2m/4m banking (the latch mode governs prg banking);
  address bit 0 = 0 enables it, and address bit 1 then selects
  4m (0) or 2m (1) register interface. data bits 1:0 write the
  shared 8 kb chr bank bits, mirroring the latch's low bits.
  other data bits are ignored.
- mode register (`$4500`, write): bit 7 pass-through and bit 6
  play/gui are stored and inert (the machine is always in play
  mode; writing them changes nothing observable). bits 5:4 select
  the work ram bank. bit 3 selects the irq counter clock source
  (0 = cpu cycle, 1 = ppu address line a12 rise). bit 2 disables
  the mmc4-style chr latch mode when set; clearing it does not
  enable that mode here (declared absence: the 1 kb chr registers
  keep their plain meaning, and ppu reads of the latch trigger
  tiles have no banking side effect). bit 1 selects nametable
  source (1 = internal ciram under the mirroring type, 0 = chr
  memory through the nametable chr registers). bit 0 selects chr
  banking granularity (0 = one 8 kb bank, 1 = eight 1 kb banks).
- irq disable (`$4501`, write): acknowledges a pending mapper irq
  and stops the counter. the written value is ignored.
- irq counter low/high (`$4502`/`$4503`, write): the counter is a
  16-bit up-counter. writing `$4502` sets its low byte; writing
  `$4503` sets its high byte and enables counting. writing either
  acknowledges a pending mapper irq. when counting carries the
  counter from `$FFFF` to `$0000`, the irq flag sets and asserts
  the cpu irq line until acknowledged; counting continues past
  the wrap. the clock source is `$4500` bit 3: cpu-cycle source
  adds one per cpu cycle; a12 source is modeled at scanline
  granularity as eight clocks per visible or pre-render scanline
  in which rendering is enabled, applied at the scanline
  transition, matching the base spec's scanline-granular ppu.
  bulk advancement across an instruction or scanline that crosses
  the wrap sets the flag exactly once observably (it stays set
  until acknowledged); the within-span timing of the assertion is
  the base instruction-boundary model. named simplification.
- prg bank registers (`$4504`-`$4507`, write): four registers, one
  per 8 kb cpu window `$8000`, `$A000`, `$C000`, `$E000`. when 4m
  banking is enabled, bits 5:0 select the 8 kb prg bank for that
  window and the chr bank is unaffected. otherwise these
  addresses mirror the 2m registers: bits 7:2 select the window's
  8 kb prg bank and bits 1:0 write the shared chr bank bits.
  the registers accept writes in every mode; they govern prg
  banking only while 2m/4m banking is enabled.
- chr bank registers (`$4510`-`$4517`, write): eight registers,
  one per 1 kb ppu window `$0000`, `$0400`, ..., `$1C00`, used
  when `$4500` bit 0 selects 1 kb granularity. the full byte is
  the 1 kb bank number, wrapping within the chr capacity.
- nametable chr registers (`$4518`-`$451B`, write): four
  registers, one per 1 kb nametable window `$2000`, `$2400`,
  `$2800`, `$2C00`, used when `$4500` bit 1 selects chr-memory
  nametables. the full byte is the 1 kb chr bank number. the
  `$3000`-`$3EFF` mirror reads through the same registers, per
  the base ppu map. palette space is unaffected.
- writes to `$4508`-`$450F` (parallel port / floppy controller)
  and `$451C`-`$4FFF` are ignored; reads return declared 0.

prg banking, in priority order:

1. if 2m/4m banking is enabled: four 8 kb windows from the prg
   bank registers. the 2m and 4m interfaces differ only in how
   the registers are written (above), not in the resulting map.
2. otherwise the latch mode governs, interpreting the latch byte
   `L` as follows. chr bank in this table is the 8 kb chr bank
   when 1 kb granularity is off; 1 kb granularity overrides it
   entirely. chr write protection is decided by the latch mode in
   all cases, including under 2m/4m banking and 1 kb granularity:
   modes 0-3 leave chr ram writable through `$2007`, modes 4-7
   write-protect it (writes ignored, reads normal).

   | mode | cpu `$8000`-`$BFFF` | cpu `$C000`-`$FFFF` | 8 kb chr bank |
   |---|---|---|---|
   | 0 | 16 kb bank `L` bits 2:0 | 16 kb bank 7 | 0 |
   | 1 | 16 kb bank `L` bits 5:2 | 16 kb bank 7 | `L` bits 1:0 |
   | 2 | 16 kb bank `L` bits 3:0 | 16 kb bank 15 | 0 |
   | 3 | 16 kb bank 15 | 16 kb bank `L` bits 3:0 | `L` bits 5:4 |
   | 4 | 32 kb bank `L` bits 5:4 (whole window) | — | `L` bits 1:0 |
   | 5 | 32 kb bank 3 (whole window) | — | `L` bits 1:0 |
   | 6 | 32 kb bank 3 (whole window) | — | `L` bit 0 |
   | 7 | 32 kb bank 3 (whole window) | — | 0 |

   fixed bank numbers address the zero-filled capacity: on a
   small image, bank 7 or 15 or 3 may be zeroes, and the reset
   vector comes from there. that is the declared behavior, not a
   load refusal. the shared chr bank bits (written through the
   latch low bits, `$43FC`-`$43FF`, or the 2m mirror registers)
   are the chr bank whenever 2m/4m banking is enabled and 1 kb
   granularity is off; in latch modes that name their own chr
   selection the table wins, but the shared bits still update on
   every relevant write and take effect when the mode changes.

mirroring: ciram mirroring type from the 1m mode register (single
low, single high, vertical, horizontal), inert under the header
four-screen bit; chr-memory nametables (`$4500` bit 1 = 0) win
over both. nametable writes in chr-memory mode write chr ram,
subject to the latch-mode chr write protection.

write-protect simplification, declared: on hardware, clearing
the protect bit (writing `$42FC`/`$42FD`) disables the latch and
makes prg memory writable. here the bit is stored, but prg memory
stays read-only and the latch stays active regardless. programs
that patch their own prg memory will not work; the mapper-6/17
areas carry this as a known failure. the bit is still snapshot
state so the stored value round-trips.

initial state (the whole point of the two numbers):

- mapper 6: `$4500` = `$42` (play mode, work ram bank 0, cpu-cycle
  irq source, mmc4 latch mode enabled on hardware but absent
  here, ciram nametables, 8 kb chr granularity); 1m mode register
  as if `$42FF` written with latch mode 1, protect on, mirroring
  type from the header bit (vertical if set, horizontal if
  clear); 2m/4m banking disabled; latch = 0, so `$8000` shows
  16 kb bank 0, `$C000` shows bank 7, chr bank 0.
- mapper 17: `$4500` = `$47` (play mode, work ram bank 0,
  cpu-cycle irq source, mmc4 latch mode disabled, ciram
  nametables, 1 kb chr granularity); 1m mode register as if
  `$42FF` written with latch mode 1, protect on, mirroring type
  from the header bit; 4m banking enabled; prg bank registers =
  the image's last four 8 kb banks in order, so the top 32 kb of
  the image is mapped at `$8000`-`$FFFF` and the reset vector
  comes from the image's last bank.
- both: shared chr bank bits 0; chr bank registers `$4510`-`$4517`
  = 0-7 in order and nametable chr registers = 8-11 (declared
  identity choice; hardware loader state here is not recorded in
  the image); prg bank registers on mapper 6 = the image's last
  four 8 kb banks in order, computed as bank count minus 4 through
  bank count minus 1 modulo the 64-bank capacity, so enabling
  2m/4m banking before writing them maps the image top even on an
  image under 32 kb (the low windows then show zero-filled
  capacity); irq counter 0,
  counting disabled, irq flag clear; work and scratch ram zero
  except the trainer overlay.

trainer entry, overriding the base trainer rule: when the header
trainer bit is set, the 512 trainer bytes load at `$7000`-`$71FF`
in work ram bank 0 (writable, and they stay writable), and
power-on execution starts in the trainer instead of at the reset
vector. on mapper 6 the entry is a call: the machine starts with
`PC` = `$7003` and the reset vector address minus one pushed on
the stack (`SP` = `$FB`, return bytes at `$01FC`-`$01FD` in the
usual push order), so a trainer subroutine that ends in `RTS`
lands on the reset vector. on mapper 17 the entry is a jump:
`PC` = `$7000`, stack untouched (`SP` = `$FD`), and the trainer
is responsible for reaching the reset vector itself. the trainer
load address is always `$7000` here; the alternate load addresses
a nes 2.0 submapper would select are part of the nes 2.0 absence.
a reset event after power-on goes to the reset vector and does
not re-enter the trainer.

snapshot state: latch byte; 1m mode fields (latch mode, protect
bit, mirroring type); 2m/4m state (disabled, 2m, or 4m); `$4500`
byte as written; four prg bank registers (6 bits each); shared
chr bank bits (2 bits); eight chr bank registers; four nametable
chr registers; irq counter (16 bits), counting-enabled flag, irq
flag; work ram 32 kb; scratch ram 4 kb; chr ram at capacity.

irq/audio: irq as specified; no expansion audio.

## mapper 11: color dreams

one latch at `$8000`-`$FFFF` (write). bits 1:0 select the 32 kb
prg bank at cpu `$8000`-`$FFFF`; bits 7:4 select the 8 kb chr
bank at ppu `$0000`-`$1FFF`; bits 3:2 drive only the lockout
circuit and are dropped. prg capacity 128 kb, chr capacity
128 kb; prg under 32 kb or not a multiple of 32 kb is refused.
mirroring is fixed from the header (four-screen overrides). prg
ram only if the header declares it. no irq, no expansion audio.
power-on latch 0. bus conflicts unmodeled (declared). snapshot
state: prg bank (2 bits), chr bank (4 bits).

## mapper 15: multicart address/data latch

one latch written at any cpu address `$8000`-`$FFFF`. both the
address and the data are latched: address bits 1:0 are the banking
mode `SS`; data bits 5:0 are prg address lines a19-a14 in the
combinations below; data bit 6 is mirroring (0 = vertical, 1 =
horizontal); data bit 7 is prg address line a13 in mode 2 and is
otherwise ignored. prg capacity 1 mb, in multiples of 32 kb, at
least 32 kb. chr is 8 kb chr ram, unbanked, or an 8 kb chr rom
section mapped read-only; chr rom above 8 kb is refused. prg ram
only if the header declares it: the board itself has none, and
images hacked to expect prg ram here, or to expect chr ram writes
in the protected modes below, are a named known failure — this
spec follows the board, not the hacks. no irq, no expansion
audio. bus conflicts on the data byte are unmodeled (declared);
the address bits are not subject to conflict.

banking modes (`D` = data byte; bank numbers then reduce modulo
the number of banks of that size present):

- mode 0: 32 kb prg bank `(D >> 1) AND $1F` across `$8000`-`$FFFF`;
  data bit 0 ignored. chr ram write-protected.
- mode 1: 16 kb prg bank `D AND $3F` at `$8000`-`$BFFF`; the
  `$C000`-`$FFFF` window is fixed to 16 kb bank `(D AND $38) OR
  $07` — the last bank of the same 128 kb outer chunk the data
  byte selects, not necessarily the last bank of the image.
  chr ram writable.
- mode 2: one 8 kb prg bank, `((D AND $3F) << 1) OR (D >> 7)`,
  repeated in all four 8 kb windows `$8000`, `$A000`, `$C000`,
  `$E000`. chr ram writable.
- mode 3: 16 kb prg bank `D AND $3F`, mirrored at both
  `$8000`-`$BFFF` and `$C000`-`$FFFF`. chr ram write-protected.

chr ram write protection applies to `$2007` writes into pattern
space; reads are unaffected. with chr rom present the protection
is moot and writes are ignored as for any chr rom. mirroring
follows data bit 6 in every mode, inert under four-screen.
power-on and reset both clear the latch entirely: mode 0, data 0,
so 32 kb bank 0, vertical mirroring, chr ram protected, and the
reset vector comes from bank 0. this is the one mapper in the
batch whose registers reset clears. snapshot state: mode
(2 bits), data byte masked to bits 7:0 as written (bit 7 is kept
even outside mode 2, because a later mode-2 write reinterprets
the stored byte only if the program rewrites it — the stored
byte is state regardless, and canonical form keeps it whole).

## mapper 34: bnrom and nina-001/002

one number, two unrelated boards, and an iNES 1.0 header cannot
say which. declared selection rule: chr rom larger than 8 kb
means the nina variant; chr rom of 8 kb or less, or chr ram,
means the bnrom variant. an image built for the nina board with
8 kb or less of chr rom will be run as bnrom and bank wrong; that
is the named known failure the nes 2.0 submapper absence creates.
the variant is derived from the header on load and on restore
(the rom hash check makes re-derivation safe); it is not separate
snapshot state. mirroring is fixed from the header on both
variants (four-screen overrides). no irq, no expansion audio on
either variant. power-on banks are 0 on both (declared choice).

bnrom variant: one latch at `$8000`-`$FFFF` (write); bits 1:0
select the 32 kb prg bank at `$8000`-`$FFFF`; other bits dropped.
prg capacity 128 kb, multiple of 32 kb, at least 32 kb; chr at
most 8 kb rom or 8 kb ram, fixed. prg ram only if the header
declares it; if it does, `$7FFD`-`$7FFF` are plain ram bytes —
the nina registers do not exist in this variant, and the fixture
must prove a write there banks nothing. bus conflicts unmodeled
(declared). snapshot state: prg bank (2 bits).

nina variant: the board carries 8 kb prg ram at `$6000`-`$7FFF`
whether or not the header declares it; the battery bit decides
persistence through the base handshake, and byte 8 declaring more
than 8 kb is refused as in the base spec. three registers sit on
top of the top three ram bytes: a write to one of these addresses
writes both the register and the ram byte, and reading the
address returns the ram byte, which is therefore also the last
value written to the register.

- `$7FFD`: bit 0 selects the 32 kb prg bank at `$8000`-`$FFFF`;
  other bits dropped from the register (but kept in the ram byte).
- `$7FFE`: bits 3:0 select the 4 kb chr bank at ppu
  `$0000`-`$0FFF`.
- `$7FFF`: bits 3:0 select the 4 kb chr bank at ppu
  `$1000`-`$1FFF`.
- `$7FFC` is plain ram; there is no fourth register.

prg capacity 64 kb (32 kb or 64 kb); chr capacity 64 kb, and by
the selection rule chr rom is 16-64 kb in this variant. no bus
conflicts (registers are in ram space). snapshot state: prg bank
(1 bit), two chr banks (4 bits each), plus the prg ram bytes,
whose top three bytes must agree with the last register writes
only in the sense above — the register fields are the banking
state, the ram bytes are memory, and a snapshot that restores
both restores the machine; no cross-check between them is
required or performed.

## mapper 66: gxrom

one latch at `$8000`-`$FFFF` (write). bits 5:4 select the 32 kb
prg bank at cpu `$8000`-`$FFFF`; bits 1:0 select the 8 kb chr
bank at ppu `$0000`-`$1FFF`; bits 7:6 and 3:2 are dropped. prg
capacity 128 kb, chr capacity 32 kb; prg under 32 kb or not a
multiple of 32 kb is refused. larger theoretical variants of this
board with a wider latch are not this mapper: oversize images are
refused, not banked with extra bits. mirroring fixed from the
header (four-screen overrides). prg ram only if the header
declares it. no irq, no expansion audio. power-on latch 0. bus
conflicts unmodeled (declared). snapshot state: prg bank (2 bits),
chr bank (2 bits).

## mapper 71: camerica/codemasters

prg geometry is uxrom-like: 16 kb switchable bank at
`$8000`-`$BFFF`, last 16 kb bank fixed at `$C000`-`$FFFF`. chr is
8 kb chr ram, or an 8 kb chr rom section read-only; chr above
8 kb is refused. prg capacity 256 kb, any multiple of 16 kb. prg
ram only if the header declares it. no irq, no expansion audio,
no bus conflicts (asic latch).

registers:

- bank select (`$C000`-`$FFFF`, write): bits 3:0 select the 16 kb
  prg bank at `$8000`-`$BFFF`; other bits dropped. chip variants
  wire fewer than four bits; this model takes all four and
  reduces modulo the bank count, so a smaller image behaves as
  the narrower chip would. writes to `$E000`-`$FFFF` also reach
  this register (the lockout-stun bit that shares that range is
  dropped with the rest of the lockout circuitry).
- mirroring (variant): most boards have hardwired horizontal or
  vertical mirroring from the header. one board variant instead
  has a single-screen mirroring register at `$8000`-`$9FFF`, bit 4
  selecting the ciram page (0 = low page, 1 = high page, all four
  nametables). an iNES 1.0 header cannot distinguish the variants,
  so the declared heuristic is: the machine starts in header
  mirroring; writes to `$8000`-`$8FFF` and `$A000`-`$BFFF` do
  nothing; the first write to `$9000`-`$9FFF` activates
  single-screen mode with the page from bit 4, and later writes
  to `$9000`-`$9FFF` update the page. there is no way back to
  header mirroring. this matches how the single-screen variant's
  software actually writes the register (at `$9000`) while
  ignoring the startup write other software makes at `$8000`, at
  the cost of two named known failures: a single-screen program
  that writes the register only below `$9000` never activates it,
  and a hardwired-mirroring program that writes `$9000`-`$9FFF`
  for some other purpose gets single-screen mirroring it did not
  ask for. four-screen overrides both mirroring sources, but the
  activation flag still latches.

power-on: prg bank 0, header mirroring, single-screen not
activated. snapshot state: prg bank (4 bits), single-screen
activated flag, single-screen page bit.

## mapper 79: nina-03/06

one latch in expansion space. it is written at any address
matching `010x xxx1 xxxx xxxx` — that is, `(address AND $E100) =
$4100`: `$4100`-`$41FF`, `$4300`-`$43FF`, `$4500`-`$45FF`, and so
on through `$5F00`-`$5FFF`. writes to other expansion addresses
are ignored, reads of expansion space return declared 0, and
writes to rom space do nothing (there is no cnrom-style register
at `$8000`-`$FFFF`; images mislabeled from mapper 3 are not
accommodated). bits 2:0 select the 8 kb chr bank at ppu
`$0000`-`$1FFF`; bit 3 selects the 32 kb prg bank at cpu
`$8000`-`$FFFF`; bits 7:4 dropped. prg capacity 64 kb (32 kb or
64 kb), chr capacity 64 kb. mirroring fixed from the header
(four-screen overrides). prg ram only if the header declares it.
no irq, no expansion audio, no bus conflicts (register outside
rom space). power-on latch 0. snapshot state: prg bank (1 bit),
chr bank (3 bits).

## mapper 113: hes ntd-8

the mapper 79 latch widened for multicarts, at the same expansion
addresses (`(address AND $E100) = $4100`, same ranges, same
ignored-elsewhere rule, no rom-space register). the byte is
`MCPP PCCC`: bit 7 is mirroring (0 = horizontal, 1 = vertical);
bit 6 is the high bit of the chr bank; bits 5:3 select the 32 kb
prg bank at cpu `$8000`-`$FFFF`; bits 2:0 are the low bits of the
8 kb chr bank at ppu `$0000`-`$1FFF`, so chr bank =
`((value >> 3) AND 8) OR (value AND 7)`. prg capacity 256 kb,
multiple of 32 kb, at least 32 kb; chr capacity 128 kb. prg ram
only if the header declares it. no irq, no expansion audio, no
bus conflicts.

mirroring is mapper-controlled from bit 7, inert under
four-screen, and the header mirroring bit is ignored: power-on
latch 0 means prg bank 0, chr bank 0, horizontal mirroring,
whatever the header says, until the first latch write. some
images assigned this number were built for boards with hardwired
mirroring and break when bit 7 is honored; without a submapper
there is no way to tell, this spec honors the documented board,
and those images mirroring wrong is the named known failure.
snapshot state: the latch fields (mirroring bit, prg bank 3 bits,
chr bank 4 bits).

## acceptance tests (synthetic)

no copyrighted images, no boot bytes, ever, extending the base
fixture rule. the fixture generator builds each image
programmatically: every prg bank carries a signature byte naming
its bank index at a fixed offset in each window it can occupy,
every chr bank carries a signature tile, and a small hand-authored
program in the boot bank performs register writes and records
observed bytes (bank signatures read back through the cpu bus,
chr signatures read through `$2007` or rendered, nametable
aliasing probed through `$2006`/`$2007`) into internal ram for the
test to assert. tests assert on machine state, not screenshots
alone. at minimum:

common to all nine:

- load acceptance at the stated capacities and refusal by name
  one step past each capacity and below each minimum, with the
  machine unmutated after each refusal; non-power-of-two bank
  counts within capacity bank by the modulo rule.
- header variants: nes 2.0 refused; pal-only refused; vs. and
  playchoice refused; archaic header loads as the low-nibble
  mapper for 17/34/66/71/79/113 and as itself for 6/11/15;
  four-screen overrides mapper mirroring where a section says it
  does; battery bit creates persistent prg ram except on 6/17
  where it is ignored and supplied persistent bytes are refused;
  trainer overlay at `$7000` (and trainer entry on 6/17, below).
- chr ram form (byte 5 = 0) and chr rom form where both are
  legal, including chr ram writability through `$2007` in the
  selected bank and read-only behavior of chr rom.
- ignored/dropped register bits: writing all-ones versus writing
  only the used bits produces identical banking and identical
  canonical snapshot bytes.
- negative decode: writes just outside each register range bank
  nothing (for 79/113, every expansion address class: matching,
  bit-8-clear, and rom-space writes; for 71, `$8000`-`$BFFF`
  writes bank no prg; for 34 nina, `$7FFC` banks nothing).
- mirroring aliasing probed by writing distinct bytes to
  `$2000`/`$2400`/`$2800`/`$2C00` and reading them back, for every
  mirroring mode the mapper can select, including single-screen
  pages and four-screen.
- no-irq/no-audio absence: for 11/15/34/66/71/79/113, a full
  quantum with rendering enabled and every register exercised
  asserts no mapper irq, and the manifest declares no expansion
  audio for any of the nine.
- snapshot round-trip: set every register to a non-default value,
  snapshot, restore into a fresh machine, and continue both for
  several quanta with identical state hashes; tampered
  non-canonical encodings (dead bits set) are rejected.
- reset behavior: registers unchanged across a reset event except
  mapper 15's latch, which clears; reset vector fetched through
  the post-reset banking.
- bus-conflict absence pinned where declared: on 11/15/34-bnrom/66,
  a register write whose value differs from the rom byte at the
  write address banks by the written value, proving the declared
  simplification rather than hardware behavior.

per mapper:

- 6: boot in latch mode 1 (bank 0 low, bank 7 high, chr bank 0,
  header mirroring both ways); each latch mode 0-7 banked and
  probed, including mode 3's reversed windows and modes 5-7's
  fixed banks reading zero-filled capacity on a small image; chr
  write protection in modes 4-7 versus writable in modes 0-3;
  mirroring types 0-3 through `$42FE`/`$42FF` address/data bit
  combinations; protect bit stored but inert (latch still banks,
  prg still read-only after `$42FC`); 2m banking enabled through
  `$43FE` and written both through rom-space ranges and through
  the `$4504`-`$4507` mirrors, chr bits following the shared
  bits; 4m banking through `$43FC` with `$4504`-`$4507` leaving
  chr alone, and a rom-space write in 4m mode changing chr but
  not prg; disabling through `$43FF` returning to latch banking;
  work ram banks 0-3 at `$6000` holding distinct bytes; scratch
  ram at `$5000` plain and never cache-overwritten; 1 kb chr
  granularity switched on through `$4500` with eight distinct
  banks, and chr-memory nametables through `$4518`-`$451B`
  winning over four-screen; irq counter on cpu-cycle source
  wrapping at a programmed count, acknowledgement by `$4501`,
  `$4502`, and `$4503` writes, disable stopping the count, a12
  source clocking only while rendering is enabled; `$4025` write
  generating no irq; trainer image entering at `$7003`, marking
  ram, and returning through the pushed address to the reset
  vector; trainerless image booting at the reset vector; battery
  bit ignored.
- 17: boot with the image's last 32 kb mapped, 1 kb chr identity
  banks, header mirroring; `$4504`-`$4507` rebasing each 8 kb
  window independently across the full 512 kb capacity; chr
  banks past the image size reading zero-filled ram and accepting
  writes; nametable chr registers; mmc4 latch mode staying absent
  (ppu reads of trigger tiles bank nothing, with `$4500` bit 2
  clear or set); gui/pass-through bits inert; irq counter as for
  mapper 6; trainer image entering at `$7000` with untouched
  stack and reaching the reset vector by its own jump; prg under
  32 kb refused.
- 11: all four prg banks and a spread of chr banks including the
  top bank; lockout bits dropped; oversize prg/chr refused.
- 15: each mode 0-3 with data bytes that distinguish the outer
  bits, including mode 1's fixed window following the outer chunk
  rather than the image end, mode 2's repeated 8 kb bank and
  data bit 7 as address line a13, mode 0 ignoring data bit 0;
  mirroring bit in every mode; chr ram protection in modes 0/3
  and writability in modes 1/2; address bits above bit 1 not
  affecting the mode; reset clearing the latch to mode 0 bank 0
  vertical; a 1 mb image's top bank reachable.
- 34: variant selection at the boundary (chr rom 8 kb loads as
  bnrom, 16 kb as nina, chr ram as bnrom); bnrom banking, dropped
  bits, and `$7FFD`-`$7FFF` writes banking nothing when prg ram is
  header-declared; nina prg/chr banking, register writes also
  landing in ram and reading back, `$7FFC` inert, prg ram present
  without header declaration and persistent only with the battery
  bit; oversize for each variant refused.
- 66: prg/chr field independence (writing one field's bits does
  not disturb the other bank), dropped bits, capacity refusals.
- 71: bank select through `$C000` and through `$E000`; writes to
  `$8000`-`$BFFF` banking no prg; header mirroring at boot both
  ways; `$8000` write not activating single-screen; `$9000` write
  activating it with each page bit; no return to header mirroring;
  four-screen overriding an activated single-screen while the
  activation flag still snapshots.
- 79: latch writes at several matching expansion addresses
  (`$4100`, `$4500`, `$5F00`) and non-matching ones banking
  nothing; rom-space writes banking nothing; prg bit and chr
  field independence.
- 113: prg/chr/mirroring fields including chr bank high bit from
  bit 6 (chr banks 8-15 reachable and distinct from 0-7);
  power-on horizontal mirroring under a vertical header;
  mirroring bit honored on every write; expansion decode as for
  mapper 79.

a mapper is done when its synthetic tests pass and its accuracy
area declaration lists exactly the known failures named in its
section — no more silently, and no fewer.
