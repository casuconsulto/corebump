# game boy link cable session

slice 2. capability `link-cable` version 1 in the game boy core
(`src/gameboy-core.js`), coupling session in `src/link.js`, tests
`tests/link.test.mjs`. built from the reader-side amendment
`docs/gameboy-link-spec.md` version 1 (commit `3272946`) under the
two-team clean-room process; the implementer saw the spec, not any
existing emulator.

## capability

the core declares, in its manifest-facing declaration
(`declaration().linkCable`, also a `link-cable` entry in
`capabilities.provided`):

- id `link-cable`, version 1. the version bumps whenever observable
  link behavior changes, including the declared models below.
- DMG, exactly two machine endpoints, either may master any
  transfer, a/b assignment fixed at session establishment (the
  both-internal tie-break, nothing else).
- internal clock 8,192 pulses per second (512 t-cycles per pulse,
  eight pulses per transfer) and external clock; no color fast
  clock; bits most-significant first, simultaneous exchange: both
  outgoing bits are sampled before either shift register moves.
- unconnected behavior identical to slice 1: internal completes
  receiving `0xff`, external waits pending forever, cancel is
  silent. single-player never constructs a session or transport.
- absences declared alongside: no infrared, no multi-drop adapter,
  no printer/camera or other accessory endpoint.

declared models where the spec declares rather than measures:
both-internal contention (first internal armer clocks, the second
is clocked by it, endpoint a wins a same-instant tie, takeover on
cancel/switch/completion restarts the schedule), start-relative
clock phase (pulses 512…4,096 t-cycles after the arming instruction
ends, not divider-aligned), not-ready partner (shifts in 1 bits,
partner `SB` untouched, no interrupt), mid-transfer `SB` writes
replace the shift register, and the slice 1 stop model interaction.
mid-transfer `SC` writes follow the spec: same-selection rewrite is
a no-op, clock-role switch preserves bits-remaining, bit 7 clear
cancels silently.

## coupling model

paired simulation, the same transport concept as netplay
(`docs/netplay.md`): each peer simulates both endpoints and only the
two input-frame sequences cross the transport. link pulse events
are derived identically on each peer and never transmitted; the
session records them locally (`pulseEvents`: quantum, elapsed
m-cycles, source endpoint, both bits, participation, completion)
as drill-down evidence.

interleaving is at pulse granularity, never quantum-boundary byte
swap. the core exposes a declared cooperative advance
(`core.cooperative-advance`): `beginQuantum()` plus
`advanceQuantum(maxMCycles)`, which pauses with `pulseDue` at the
exact m-cycle a clock pulse falls due. the session advances both
endpoints in lockstep one m-cycle at a time, samples both outgoing
bits, applies the pulse to both, and only then lets either machine
execute further — so completion interrupts, reply bytes, and
further transfers inside the same quantum behave as specified. a
coupled core refuses `runQuantum`, and the runtime refuses `step`
on a coupled endpoint, so no endpoint can run past an unresolved
pulse or complete one with a substituted bit. the mandatory runtime
contract is unchanged; the cooperative halves
(`runtime.beginQuantum` / `completeQuantum`) record the same
event-log entry `step` would have.

handshake pins, per endpoint: rom hash, core id and version,
input-manifest hash, state-schema version, link capability id and
version. mismatch refuses with the field named
(`handshake mismatch: b.romHash`) and runs nothing. coupling
machines at different quantum indices is refused by name rather
than silently aligned. a core without the capability refuses by
name. in transport mode each peer claims one endpoint
(`localEndpoint`), supplies its input frames via `submitInput`, and
the pair steps only when both frames are confirmed (delay mode);
pair hashes are exchanged after each quantum and a mismatch ends
the session with a desync artifact (reason, quantum, pins, both
hashes, pulse events).

snapshots: `snapshotPair()` is atomic at a quantum boundary — both
lone snapshots (state schema v2 carries per-endpoint serial active,
bits-remaining, phase, and clock-source flag) plus link state
(connected, a/b assignment, current clock source, canonically empty
pending pulse events). restoring a pair snapshot as a lone machine
is a named error, and restoring a lone snapshot into a session is
refused; a lone restore of one endpoint continues under unconnected
rules (internal completes on 1 bits, external stays pending).
disconnect/connect are boundary session events that reset nothing:
after disconnect the clocking endpoint completes on 1 bits and a
waiting slave stays armed.

## acceptance, honestly

pass: spec tests 1, 2, 3, 4, 6, 7, 8, 9, 13, 15.
partial: 5 (pulse spacing/completion pulse, not mid-transfer `SB`
partial read), 12 (same-selection rewrite only), 14 (local vs
transport paired-simulation hash equality; split simulation and
latency/rollback absent).
not tested: 10 (cancellation compositions), 11 (late-arming
composition) — both run through the same pulse rules in code, but
no fixture pins their composed bytes yet. the serial accuracy area
is therefore `self-reported` with these named as known failures;
see `docs/accuracy.md`.

## declared limits

- paired simulation only. split simulation (one machine per peer,
  pulse events on the wire) is absent, as is prediction/rollback
  for link transport; delay mode is the transport shape.
- lockstep advance is one m-cycle at a time: simple and exact, not
  fast. a chunked advance to the next pulse is future work and must
  prove identical results before replacing it.
- no shell surface yet: the offline bundle carries `LinkSession`
  in its api, but two-instance play in the shell ui is not built.
- a faulted endpoint does not participate in pulses (frozen machine
  per the fault model); the partner shifts in 1 bits.
