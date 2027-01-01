# game boy (dmg) link cable / serial behavioral spec amendment

spec version: 1
status: reader-side behavioral spec amendment for corebump slice 2
system: Nintendo Game Boy, original model (DMG) only
eventual implementation language: javascript (this document is not code)
amends: `docs/gameboy-behavioral-spec.md` section "serial port (no link
partner)" and its out-of-scope declaration of the link cable

## purpose and scope

this amendment describes the observable behavior of the DMG serial
port when two machines are coupled by a link cable, completely enough
to implement that coupling deterministically from this document plus
the slice 1 behavioral spec, without consulting any existing emulator
implementation. it replaces the slice 1 statement that the link cable
is absent, for cores that declare the link capability defined below.
everything else in the slice 1 spec stands unchanged: cpu, memory
map, timing model and quantum, interrupt dispatch, boot state, and
the unconnected serial behavior, which this amendment preserves
exactly as the behavior of an endpoint with no partner.

in scope:

- the two serial registers `SB` and `SC` on each endpoint, internal
  and external clock selection, transfer start, bit shifting,
  transfer completion, and the serial interrupt.
- the coupled cases: one internal clock and one external clock (the
  normal master/slave exchange), both endpoints on internal clock,
  neither endpoint on internal clock, a partner that is connected
  but not participating, a partner that arms late, and mid-transfer
  writes to `SC` and `SB`.
- determinism requirements for coupling two machines: what must be
  exchanged between the endpoints, at what granularity and in what
  logical-time order, and what link state a snapshot must carry.
- the declared capability shape by which a core offers link play,
  and observable acceptance tests an implementer can build from
  hand-authored rom fixtures.

out of scope, and a core must declare these absences rather than
silently approximating them:

- Game Boy Color behavior: no fast serial clock (the color model's
  high-speed bit), no infrared port. `SC` bit 1 remains part of the
  read-back mask exactly as in slice 1.
- more than two endpoints. the four-player adapter and any other
  multi-drop arrangement are absent.
- non-machine link devices: the printer, camera link modes, and
  other accessories are absent. the capability below couples two
  machine endpoints; a device endpoint would be a separate declared
  capability with its own spec.
- electrical detail: clock and data line levels, rise and fall
  times, contention currents when both endpoints drive the clock,
  and cable insertion transients are not modeled. where the
  electrical reality is not program-observable in a way games can
  rely on, this amendment declares a deterministic model in place
  and says so.
- session policy: matchmaking, accounts, relay hosting, and who may
  join a session are shell concerns from the roadmap, not core
  behavior. this amendment specifies what the coupling must
  guarantee, not how peers find each other.

conventions inherited from slice 1: one T-cycle is one system clock
cycle at 4,194,304 cycles per second; four T-cycles make one
M-cycle; one quantum is one video frame of 70,224 T-cycles; an
instruction's reads and writes are visible to the rest of the
machine as of the end of the instruction, and subsystem events
inside the instruction's span are applied in T-cycle order before
the next instruction begins. register names (`SB`, `SC`, `IF`, `IE`)
and interrupt handler addresses are names, not prose.

## the two endpoints

a coupled pair is two complete machines, called endpoint a and
endpoint b in this amendment. the a/b designation is assigned when
the session is established, is part of the session state, and exists
for exactly one purpose: a deterministic tie-break in the
both-internal-clock case below. it confers no other priority. either
endpoint may be the clock source for any given transfer; the roles
"master" (the endpoint whose internal clock drives a transfer) and
"slave" (the endpoint clocked externally for that transfer) are
per-transfer roles chosen by the programs through `SC`, not fixed
properties of the machines. a program that wants to receive first
arms as slave; a program that wants to send first arms as master;
real link protocols negotiate this in software, and the hardware
imposes nothing beyond the clock rules below.

each endpoint has its own cartridge, input frames, and machine
state. the two cartridges need not be the same image. nothing about
coupling changes either machine's behavior outside the serial port:
each cpu, picture processor, timer, and audio processor runs
exactly as specified in slice 1, driven by that endpoint's own
input frames.

## registers

### `SB` — serial transfer data, `0xff01`

`SB` is an 8-bit shift register, readable and writable at all times.

- a program loads the byte it wants to send by writing `SB`, and
  reads the byte it received from `SB` after completion. loading
  `SB` before arming the transfer is the normal order, but `SB` is
  the live shift register, not a holding buffer: whatever value
  `SB` holds at each clock pulse is what shifts, so a write after
  arming but before the first pulse changes the byte sent, and a
  write mid-transfer changes the bits not yet sent (see mid-transfer
  writes).
- reading `SB` mid-transfer returns the partially shifted value as
  of the last completed clock pulse, as in slice 1.

### `SC` — serial transfer control, `0xff02`

- bit 7: transfer start / active. writing 1 arms a transfer;
  writing 0 cancels a pending or running transfer (see mid-transfer
  writes). the bit reads back as 1 while a transfer is armed or
  running on this endpoint, and hardware clears it when this
  endpoint's transfer completes. it is per-endpoint state: each
  side's bit 7 describes that side's own progress, and the two
  sides complete independently (see late arming and cancellation
  for cases where they do not complete together).
- bit 0: clock select. 1 selects the internal clock: this endpoint
  generates clock pulses while its transfer is active. 0 selects
  the external clock: this endpoint shifts only when the partner
  generates pulses.
- bits 6–1 read back as 1 and ignore writes, exactly as in slice 1,
  so `SC` reads `0x7e` or-ed with bits 7 and 0 as stored. bit 1 is
  the color model's fast-clock select on later hardware; on DMG it
  does nothing and is not a capability.
- post-boot read-back values are unchanged from slice 1: `SB` reads
  `0x00`, `SC` reads `0x7e`. coupling two machines does not alter
  boot state; a freshly coupled endpoint with no transfer armed is
  indistinguishable from an unconnected one until a program arms a
  transfer.

## clock pulses and bit shifting

the unit of serial activity is the clock pulse. one pulse shifts
both participating endpoints by one bit, simultaneously:

- each participating endpoint's outgoing bit is the current bit 7
  of its `SB`, sampled before either endpoint shifts. sampling both
  bits before shifting either register is part of the behavior:
  there is no order in which one side's new bit 0 could leak into
  the other side's outgoing bit within the same pulse.
- each endpoint then shifts `SB` left by one, and the partner's
  outgoing bit enters at bit 0. bits therefore travel
  most-significant first in both directions at once: the link is a
  simultaneous exchange, never a one-way send. a master that "sends"
  a byte always receives whatever byte the slave had in `SB` over
  the same eight pulses, and a slave that wants to reply in the next
  transfer loads the reply into `SB` before that transfer's pulses
  arrive.
- after k pulses of a transfer, an endpoint's `SB` holds
  `((initial << k) | received) & 0xff`, where `received` is the k
  bits that arrived from the partner, first-arrived in the highest
  of the low k positions. after eight pulses `SB` holds exactly
  the partner's initial byte. this formula is the whole shifting
  behavior; partial-transfer cases below are all instances of it.
- an endpoint participates in a pulse only while its own bit 7 is
  set. a connected partner whose bit 7 is clear does not shift,
  does not lose the contents of its `SB`, and does not complete or
  interrupt; the clocking endpoint shifts in 1 bits for pulses the
  partner does not participate in, exactly as if unconnected for
  those pulses. this is a declared model of the not-ready partner:
  the idle partner's data line is treated as pulled high, and its
  shift register is treated as untouched. programs must not rely
  on a not-ready partner observing a transfer it did not arm for.

### internal clock timing

- with the internal clock selected and bit 7 written as 1, the
  endpoint generates pulses at 8,192 pulses per second: one pulse
  every 512 T-cycles, eight pulses, 4,096 T-cycles (1,024 M-cycles)
  from arming to completion if it participates in all eight.
- the pulse schedule is relative to the arming write: pulses land
  at 512, 1,024, …, 4,096 T-cycles after the end of the instruction
  that wrote bit 7 as 1 with the internal clock selected. this
  start-relative phase is a declared model, continuous with the
  slice 1 timing statement; the phase is not aligned to the divider
  counter, and writing `DIV` does not shift an in-flight pulse
  schedule. the accuracy declaration must name serial clock phase
  as start-relative rather than divider-aligned.
- a slave armed on the external clock has no schedule of its own.
  its pulses arrive on the master's schedule, whenever the master
  arms, including quanta later. waiting costs the slave nothing and
  times out never: there is no hardware timeout on either side.

## transfer lifecycle

### start

a transfer on an endpoint starts when the program writes `SC` with
bit 7 as 1 while bit 7 was clear. at that moment the endpoint's
bits-remaining count is set to 8 and, if the internal clock is
selected, its pulse schedule begins as above. writing `SB` is not
part of starting; the byte sent is whatever `SB` holds at each
pulse.

the normal exchange, and the only sequence programs should rely on:

1. the slave loads its byte into `SB` and writes `SC` as `0x80`
   (bit 7 set, external clock). it is now armed and waiting; nothing
   observable happens on either machine yet.
2. the master loads its byte into `SB` and writes `SC` as `0x81`
   (bit 7 set, internal clock). pulses begin 512 T-cycles later.
3. eight pulses exchange the bytes. each side's bit 7 clears and
   each side raises its serial interrupt (below) at the eighth
   pulse.
4. each program reads its received byte from `SB`. for a further
   exchange the slave re-arms with `0x80` and the master starts
   again with `0x81`; back-to-back transfers are separate transfers,
   with at least the re-arming writes between them. there is no
   continuous-streaming mode: eight pulses always end a transfer,
   and the clock stops until a program arms another.

### completion and interrupt

- when an endpoint has participated in its eighth pulse, its
  transfer completes at that pulse: bit 7 of its `SC` clears, and
  bit 3 of its `IF` register (`0xff0f`) is set. the handler address
  is `0x0058`, per the slice 1 interrupt table.
- `IF` bit 3 is set regardless of `IE` and `IME`, as with every
  interrupt source in slice 1. dispatch follows the slice 1 rules
  unchanged: `IE` bit 3 and `IME` gate dispatch, priority among
  pending sources is by bit order, and a program may poll `SC`
  bit 7 or `IF` bit 3 instead of taking the interrupt. completion
  is observable three ways — `SC` bit 7 clear, `IF` bit 3 set,
  `SB` holding the received byte — and all three become true at
  the same pulse.
- in the normal exchange both endpoints complete at the same pulse
  and both raise the interrupt. cases below where the endpoints
  participate in different numbers of pulses complete at different
  pulses, or one side completes and the other remains armed; each
  side's completion and interrupt follow its own count, never the
  partner's.

### unconnected behavior, preserved

an endpoint with no partner behaves exactly as slice 1 specifies,
and coupling must not change this when no session is established:

- internal clock: the transfer runs on schedule, 1 bits shift in,
  `SB` is `0xff` at completion, bit 7 clears, `IF` bit 3 is set.
- external clock: no pulse ever arrives, bit 7 stays set, `SB` is
  unchanged, no interrupt. writing bit 7 as 0 cancels silently.
- a single-player session never touches the network or any
  transport, and a core running uncoupled must not require link
  state, link input, or a partner snapshot to run, snapshot, or
  restore.

the same 1-bits-shift-in rule covers individual pulses a connected
partner does not participate in, and pulses after a mid-transfer
disconnect (see determinism): from the clocking endpoint's side,
"partner absent", "partner idle", and "partner gone" are one
observable behavior. the converse is not true and is a hard rule
for implementations: "partner state not yet known to the transport"
is never observable as absence. an implementation that has not yet
received the partner's bit for a pulse must stall or roll back; it
must not complete the pulse with a substituted 1 bit unless the
session has declared the endpoint disconnected.

## the clock-selection cases

### one internal, one external (normal)

covered above: the internal endpoint is master, the external
endpoint is slave, eight pulses exchange the bytes, both complete
together. this is the only case with a hardware behavior programs
may rely on in full.

### neither endpoint internal (both external)

both programs write `SC` as `0x80`. no endpoint generates pulses, so
nothing shifts, nothing completes, and no interrupt fires on either
side, for as many quanta as the programs leave it that way. both
`SB` registers keep their loaded bytes and both bit 7s stay set.
this is a stable waiting state, not an error: the moment either
program rewrites `SC` as `0x81`, that endpoint becomes master, its
pulse schedule starts at that write, and the exchange proceeds with
the other endpoint as the already-armed slave. either side may also
cancel with bit 7 written as 0 and walk away. a core must not
invent a timeout, a default master, or an error completion for this
case.

### both endpoints internal

both programs write `SC` as `0x81`. on electrical hardware both
endpoints drive the clock line and the result is contention that
programs cannot rely on; this amendment declares a deterministic
model in its place, and the accuracy declaration must name it as
declared rather than hardware-measured:

- the first endpoint to arm with the internal clock is the clock
  source for the transfer; the second endpoint, although its `SC`
  bit 0 reads back as 1, is clocked by the first endpoint's pulses
  for as long as both transfers are active. its own pulse schedule
  does not run and does not add pulses.
- if both endpoints arm at the same logical instant — the same
  T-cycle timestamp in the coupled timeline — endpoint a is the
  clock source. this tie-break is the sole use of the a/b
  designation.
- the observable result is otherwise the normal exchange: eight
  pulses on the source's schedule (4,096 T-cycles from the source's
  arming write), bytes swapped, both bit 7s clear, both interrupts
  fire, exactly once each. there is no double-rate shifting and no
  garbled byte.
- if the clock source cancels mid-transfer (bit 7 written as 0),
  the remaining endpoint's internal clock takes over from the
  cancellation write: its pulse schedule starts then, and it clocks
  the remaining pulses, shifting in 1 bits because the cancelled
  partner no longer participates, until its own count completes.
  if the non-source endpoint cancels, the source simply continues
  its schedule, shifting in 1 bits for the remaining pulses.

### partner connected but not armed

- master arms internal, partner's bit 7 is clear: the master
  completes on schedule receiving `0xff` (or 1 bits for the pulses
  before the partner arms, if it arms late), with its interrupt.
  the partner observes nothing: `SB` unchanged, no interrupt, bit 7
  still clear. there is no "byte waiting" indication on the partner
  side; a program that was not armed has missed the transfer.
- slave arms external, partner never arms internal: the slave waits
  indefinitely, as in the neither-internal case from its side.
- partner arms internal while this endpoint is idle: symmetric to
  the first case; this endpoint observes nothing.

### late arming

an endpoint that arms after pulses have already occurred
participates only in the pulses that follow its arming write. the
partial formula above gives both resulting bytes exactly:

- a slave arming after the master has already clocked k pulses
  (0 < k < 8) receives only the master's last 8 − k bits, in the
  low 8 − k positions of its `SB`, above which sit the low k bits
  of the byte it loaded, shifted up into the top k positions (its
  top 8 − k loaded bits are what it sends during the pulses it
  participates in). the master receives 1 bits for
  the first k pulses and the slave's top 8 − k bits for the rest.
- the master completes at its eighth pulse with its interrupt. the
  slave has participated in only 8 − k pulses, so it does not
  complete: its bit 7 stays set with k pulses still owed. the next
  transfer the master clocks supplies those pulses first — the
  slave completes, interrupts, and clears bit 7 partway through the
  master's next byte, having received the tail of one byte and the
  head of the next composed into one `SB` value by the shift
  formula. programs that arm late get exactly this composition;
  there is no resynchronization to byte boundaries, because the
  hardware has no notion of the partner's byte boundary beyond its
  own pulse count.

## mid-transfer writes

writes during an armed or running transfer are where link programs
that poll and rewrite registers live, so each is defined:

- writing `SC` with bit 7 as 0 cancels this endpoint's transfer
  immediately: no completion, no interrupt, bits-remaining and any
  pulse schedule discarded, `SB` keeps its partially shifted value.
  the partner is affected only through pulses: if the cancelling
  endpoint was the clock source, pulses stop, and an armed partner
  stays armed with its partial count, waiting for future pulses
  from any later transfer (the late-arming composition applies in
  reverse). if the cancelling endpoint was the slave, the master
  keeps clocking and shifts in 1 bits for the remaining pulses.
  cancellation is silent on the partner side in both cases.
- writing `SC` with bit 7 as 1 and the same clock selection while
  already armed is a no-op: the transfer does not restart, the
  pulse schedule and bits-remaining are preserved, and completion
  lands where it would have landed. polling loops that rewrite
  `0x81` or `0x80` while waiting are therefore harmless.
- writing `SC` with bit 7 as 1 and the other clock selection
  switches this endpoint's clock role mid-transfer, preserving
  bits-remaining and the partially shifted `SB`:
  - external to internal: this endpoint becomes a clock source; its
    pulse schedule starts at this write, with pulses every 512
    T-cycles for its remaining count. if the partner is also an
    active internal source, the both-internal rule applies from
    this write, with the already-running source keeping the role.
    this is the escape from the neither-internal case and from
    waiting on a partner that never clocks.
  - internal to external: this endpoint stops generating pulses at
    this write and becomes a waiting slave with its remaining
    count. if the partner is armed external, both now wait (the
    neither-internal case, entered mid-transfer); if the partner
    later clocks, the remaining pulses complete both counts as
    their numbers fall. if the partner is an active internal
    non-source under the both-internal rule, it becomes the clock
    source from this write, its schedule starting then, and the
    exchange continues with roles swapped.
- writing `SB` mid-transfer replaces the shift register, as in
  slice 1: bits already sent are gone, the remaining outgoing bits
  are the new value's bits from bit 7 down as shifting proceeds,
  and bits already received into the low positions are overwritten
  by the write like any other part of the register. declared
  simplification of a behavior programs must not rely on, carried
  over from slice 1 unchanged.
- writing `IF` or `IE` mid-transfer has only its slice 1 meaning:
  a program may clear `IF` bit 3 before completion and completion
  will set it again; nothing about the transfer itself changes.
- `HALT` and `STOP` interact only through slice 1 rules: a serial
  completion sets `IF` bit 3 and wakes a halted cpu under the usual
  `IE` conditions. under the slice 1 declared stop model, subsystem
  time continues during `STOP`, so an in-flight transfer keeps
  clocking and can complete and set `IF` bit 3 while stopped; the
  serial interrupt does not by itself end the stop, which ends on
  the joypad condition slice 1 declares. this inherits slice 1's
  declared stop simplification and must be named with it in the
  accuracy declaration.

## determinism requirements for coupling

the slice 1 determinism statement extends to the pair: given the
same two cartridge images, the same initial persistent bytes for
each, the same declared configuration including the link capability
version, the same a/b assignment, and the same two sequences of
input frames, both machine states at every quantum boundary, every
emitted frame and sample block from both endpoints, and the link
state are identical on every run, on every peer that simulates the
pair. wall-clock time, network arrival order, and host speed must
never enter the result.

### logical time and interleaving

- the pair shares one logical timeline measured in T-cycles. both
  endpoints advance through the same quantum indices; at every
  quantum boundary both have completed the same quantum. a session
  that couples machines already at different quantum indices must
  record the offset as session state and define pulse timestamps in
  the common timeline, or refuse the coupling; silently assuming
  alignment is not permitted.
- within a quantum, the endpoints are interleaved at pulse
  granularity: neither endpoint may execute past a clock pulse
  whose incoming bit has not been determined by the partner's state
  at that pulse. running each machine for a whole quantum and
  swapping bytes at the boundary is not a conforming
  implementation, because a transfer is 4,096 T-cycles inside a
  70,224 T-cycle quantum: programs respond to completion interrupts
  mid-frame, load reply bytes, and clock further transfers within
  the same quantum, and polling loops observe `SC` bit 7 clearing
  mid-frame. all of that is observable behavior the coupling must
  preserve.
- the canonical exchange unit between endpoints is therefore the
  clock pulse event: its timestamp in the common timeline, which
  endpoint is the clock source, and each participating endpoint's
  outgoing bit sampled at that pulse. an implementation may use a
  coarser unit — a whole byte, a whole transfer — only where it can
  prove the result identical to pulse-by-pulse exchange, including
  against mid-transfer writes, cancellation, and late arming, which
  in general requires speculation with rollback to the pulse where
  behavior diverged. byte-at-a-time exchange as an unexamined
  shortcut is a spec violation, not an optimization.
- pulse events are totally ordered by timestamp; the only possible
  simultaneity is the both-internal arming tie, broken by the a/b
  designation as specified above. two pulses never share a
  timestamp from different sources, because only one endpoint is
  the clock source at a time under the both-internal rule.

### what crosses the transport

two simulation shapes are conforming, and the roadmap's rollback
session is the first of them:

- both machines simulated on each peer (rollback netplay): only the
  two input-frame sequences cross the transport, per the roadmap's
  input-frames-only exchange. link pulse events are derived
  identically on each peer from the paired simulation and are never
  transmitted. the session handshake pins, per endpoint, the
  cartridge image hash, core id and version, input-manifest hash,
  state-schema version, and the link capability id and version;
  any mismatch refuses the session with a named reason. state
  hashing for desync detection covers both machine states and the
  link state below; a mismatch ends the session and emits the
  replay artifact, per the roadmap, and link state is part of what
  the artifact must reproduce.
- one machine simulated per peer (split simulation, including a
  local two-instance session): pulse events, or information
  provably equivalent to them, must cross the transport and must be
  applied at their timestamps. latency is absorbed by stalling the
  receiving endpoint before the pulse or by predicting and rolling
  back; it is never absorbed by substituting 1 bits, delaying a
  pulse to a later timestamp, or completing a transfer early. the
  maximum logical skew between endpoints is a declared session
  parameter, and an endpoint must not run ahead past a pulse it
  cannot yet resolve.
- in both shapes, connect and disconnect are session events with
  logical timestamps, applied at quantum boundaries unless the
  session declares finer placement. a disconnect mid-transfer takes
  effect from its timestamp: the clocking endpoint shifts in 1 bits
  for subsequent pulses and completes normally; a waiting slave
  stays armed and pending, exactly as if the partner had gone
  silent. a connect mid-transfer makes the partner participate in
  subsequent pulses only if it arms; connection alone shifts
  nothing. neither event resets `SB`, `SC`, or pulse counts on
  either side.

### snapshot state

a snapshot of a coupled pair is atomic: both machine states and the
link state, taken at the same logical instant, which under the
slice 1 quantum rule is a quantum boundary. a transfer can be in
flight across a quantum boundary — armed late in one quantum,
completing in the next — so the following link state is snapshot
state, in addition to everything slice 1 already enumerates
(which includes `SB`, `SC`, and `IF` per endpoint):

- per endpoint: transfer active flag, bits-remaining count (1–8
  while active), clock selection as stored in `SC`, and, for an
  endpoint that is the current clock source, T-cycles until its
  next pulse. an active external endpoint and an active
  both-internal non-source endpoint have no pulse schedule; their
  phase field is canonically zero.
- which endpoint, if either, is the current clock source, when that
  is not derivable from the two `SC` values alone — the
  both-internal case, where both read internal but only one
  clocks. equivalently, a per-endpoint "is clock source" flag.
- session state: connected or disconnected, the a/b assignment,
  the common quantum index (and any recorded endpoint offset), and
  any pulse events determined but not yet applied, with their
  timestamps and bits, in split simulation. in paired simulation
  there are no undelivered events at a quantum boundary by
  construction, and the field is canonically empty.
- canonical form follows the state-schema rules: inactive transfer
  fields are zeroed (bits-remaining, phase, source flag), so two
  snapshots of the same pair state are byte-identical and hash
  identically. restoring a pair snapshot and continuing must be
  indistinguishable from never having stopped, including a
  transfer completing in the following quantum on its original
  schedule.
- restoring one endpoint's snapshot alone into a coupled session is
  not defined and must be refused or re-handshaken as a new
  session; it must never silently pair a restored machine against
  a partner whose timeline it no longer shares. restoring a lone
  endpoint snapshot outside any session is defined: the endpoint
  restores disconnected, and an in-flight transfer continues under
  unconnected rules from the restore point — internal clock
  completes receiving 1 bits for the remaining pulses, external
  clock waits pending. the snapshot format must say which of these
  it is; a pair snapshot restored as a lone machine, or the
  reverse, without that declaration is a named error, not a
  best-effort load.

## declared capability shape

link play is a declared capability, not a silent behavior change,
per the slice 1 reservation. a core offering it declares, in its
manifest-facing capability description:

- capability id and version: a stable identifier for DMG link
  coupling (for example `link-cable`) and a version that bumps
  whenever any behavior in this amendment changes observably,
  including the declared models for both-internal and clock phase.
  peers with different capability versions refuse to couple, with
  the mismatch named.
- system and endpoints: DMG, exactly two machine endpoints, either
  endpoint may master any transfer, a/b assignment made at session
  establishment.
- clock modes: internal at 8,192 pulses per second (512 T-cycles
  per pulse, eight pulses per transfer) and external; no fast
  clock; bits most-significant first, simultaneous exchange.
- coupling granularity: pulse-event exchange in a common logical
  timeline, quantum-boundary alignment of both endpoints, and the
  stall-or-rollback rule for unknown partner bits. a core that can
  only exchange at quantum granularity does not declare this
  capability; it declares its absence.
- snapshot participation: pair snapshots carry the link state
  enumerated above, under the state-schema version the handshake
  pins; lone restore semantics as specified.
- unconnected behavior: identical to slice 1 when no session is
  established, with no transport requirement for single-player.
- absences declared alongside: no color fast clock, no infrared,
  no multi-drop adapter, no accessory devices, both-internal and
  clock-phase behavior declared models rather than
  hardware-measured, stop interaction inherited from the slice 1
  declared stop model.

the capability is not part of the joypad input subset and adds no
fields to the input frame. coupling is a session property the shell
establishes between two core instances; the core exposes the
endpoint behavior, the shell owns transport, and neither may
smuggle the other's job into the input stream.

## observable acceptance tests

each test is a pair of hand-authored rom fixtures (or one fixture
run on both endpoints with an endpoint-role byte in cartridge ram
or a header-distinguished build), reporting result bytes to work
ram or cartridge ram and then looping in place, per the slice 1
fixture guidance. the harness runs the coupled pair for a stated
number of quanta and asserts on both endpoints' reported bytes,
`SC`/`IF` observations the fixtures record, and pair state hashes.
no test inspects core internals. expected values come from this
amendment's formulas and schedules, computed by hand in the fixture
design.

1. unconnected regression: one endpoint alone, internal transfer of
   a known byte completes receiving `0xff` with `IF` bit 3 set;
   external transfer stays pending across several quanta with `SB`
   unchanged and no interrupt, then cancels cleanly on bit 7
   written as 0. this is the slice 1 behavior, unchanged.
2. master sends, slave receives, exchange both ways: slave preloads
   `0x3c`, arms `0x80`; master preloads `0xa5`, arms `0x81`. after
   completion the slave's `SB` reads `0xa5`, the master's reads
   `0x3c`, both `SC` bit 7s are clear, and both fixtures recorded
   `IF` bit 3 set. one test, both directions, because the exchange
   is simultaneous.
3. interrupt fires exactly once per side: `IE` bit 3 set and
   interrupts enabled on both endpoints; the handler at `0x0058`
   increments a counter, records `SB`, and returns. after one
   exchange both counters read 1 and the recorded bytes are the
   swapped pair. a polling variant with `IE` bit 3 clear records
   `IF` bit 3 set and `SC` bit 7 clear with the counter still 0.
4. slave waits for master: slave arms external and the master does
   nothing for several quanta; the slave records bit 7 still set,
   `SB` unchanged, no interrupt. the master then arms internal and
   the exchange completes as in test 2. no timeout fires in
   between.
5. completion timing: the master arms internal and polls `SC` bit 7
   in a counted loop (or records `DIV`/`LY` at arming and at
   completion); completion is observed at 4,096 T-cycles after the
   arming write, within one polling-loop iteration of tolerance,
   and not before the eighth pulse. the slave, polling likewise,
   observes completion at the same pulse. a mid-transfer read of
   `SB` after a counted delay returns the partial value the shift
   formula predicts for the pulses elapsed.
6. multi-byte protocol within and across quanta: the pair exchanges
   a sequence of at least four bytes back to back, the slave
   replying to each byte with a computed value (for example the
   received byte plus one) loaded before the next transfer, the
   master verifying each reply. the sequence starts late enough in
   a quantum that later transfers complete in the next quantum.
   all bytes verify on both sides; this is the test a
   quantum-granularity byte swap fails.
7. neither clock: both endpoints arm `0x80` with distinct bytes
   loaded and run several quanta; both record bit 7 set, `SB`
   unchanged, no interrupt. one endpoint then rewrites `0x81` and
   the exchange completes with bytes swapped and one interrupt
   each.
8. both internal: both endpoints arm `0x81`, once staggered by a
   counted delay and once armed to land in the same quantum with
   no deliberate stagger. in both runs the bytes swap, each side
   interrupts exactly once, and completion lands 4,096 T-cycles
   after the first arming write (after the shared arming instant in
   the unstaggered run), never at double rate.
9. partner not armed: master arms internal against a connected but
   idle partner; the master completes receiving `0xff` with its
   interrupt, and the partner records `SB` unchanged, bit 7 clear,
   no interrupt. symmetric run with roles swapped.
10. cancellation: (a) master cancels after a counted number of
    pulses; the master records no interrupt and its partial `SB`,
    the slave records bit 7 still set with its partial `SB`; the
    master then clocks a fresh byte and the slave completes
    partway through it with the composed value the shift formula
    predicts, interrupting then and only then. (b) slave cancels
    mid-transfer; the master completes on schedule with 1 bits in
    the remaining positions and its interrupt, the slave records
    no interrupt.
11. late arming: master starts clocking a known byte; slave arms
    external after a counted k pulses. the master's received byte
    is 1 bits in the top k positions over the slave's top 8 − k
    bits; the slave does not complete with the master, then
    completes during the master's next byte with the composed
    value, exactly as the shift formula predicts for the chosen k
    and bytes.
12. mid-transfer `SC` writes: (a) master rewrites `0x81` repeatedly
    while polling; completion still lands 4,096 T-cycles after the
    first arming write. (b) slave armed external rewrites `0x81`
    against an idle partner and completes as master receiving
    `0xff`. (c) master rewrites `0x80` mid-transfer against an
    external slave; both stall pending with partial bytes, then
    either side rewrites `0x81` and the remaining pulses complete
    both counts.
13. snapshot mid-transfer: a pair snapshot is taken at a quantum
    boundary with a transfer in flight across it, restored, and
    run to completion; received bytes, interrupt counts, and the
    pair state hash match an uninterrupted run of the same
    fixtures and inputs. a lone restore of one endpoint from the
    same snapshot continues under unconnected rules as specified.
14. determinism and transport equivalence: the multi-byte protocol
    of test 6, run (a) co-located, (b) as paired simulation from
    exchanged input frames only, and (c) as split simulation under
    simulated latency with stall or rollback, produces identical
    reported bytes and identical pair state hashes at every quantum
    boundary in all three runs. no run completes a pulse with a
    substituted bit.
15. capability and handshake honesty: coupling peers with
    mismatched link capability versions, state-schema versions, or
    pinned cartridge hashes refuses with a named reason and runs
    nothing; a core without the capability declares its absence and
    its serial port behaves as in test 1 even when a session is
    requested.

tests 2, 3, and 6 are the minimum bar for claiming the capability;
the rest are the bar for claiming this amendment in full. a core
that passes 2, 3, and 6 but not the remainder declares the
capability with the failing areas named in its accuracy
declaration, not silently.

## sources, exclusions, and attestation

- sources: this amendment was written from model knowledge of
  public hardware documentation for the DMG Game Boy — principally
  the community hardware reference tradition represented by Pan
  Docs and the GBDev community documentation (serial registers,
  clock selection and rate, transfer completion and interrupt) —
  plus the slice 1 behavioral spec's serial section and the slice 2
  roadmap entry, which are this project's own documents. no web
  sources were consulted for this version; the knowledge is the
  model's, applied and restated in the reader team's own words.
  where this amendment declares a model instead of describing
  measured hardware — both-internal clock contention, start-relative
  clock phase, the not-ready partner, mid-transfer `SB` writes, the
  stop interaction — the declaration is made in place.
- exclusions: no existing Game Boy emulator implementation, in any
  language, was fetched, read, or consulted for this amendment, and
  no code, pseudocode, comments, or code structure from any
  implementation is reproduced. the project's own slice 1 game boy
  implementation was likewise not read; only its spec documents
  were. no boot rom dump or code and no commercial cartridge image
  was consulted.
- model involvement, disclosed per the platform honesty constraint:
  this document was authored by an llm (Muse Spark, in the reader
  team role) working from the slice 1 spec's serial sections and
  the slice 2 roadmap entry. two-team separation ensures process
  separation, not memory separation; the model may carry emulator
  code in its weights. the truthful claim is the platform's: built
  under formal clean-room process with disclosed tooling, not
  provably uninfluenced. mitigations are spec-driven implementation
  by the implementer team, who see only this spec and public
  hardware documentation, and similarity checks against reference
  implementations before any release claim.
- attestation: the reader team attests that this amendment
  describes observable behavior only, that every simplification and
  absence known to the reader is declared in the text, and that
  implementer questions will be answered as logged revisions to
  this document rather than side-channel guidance. spec version 1
  is the version the implementer builds against; corrections bump
  the version and are recorded in the provenance log.
