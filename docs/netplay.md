# netplay session bundle

slice 2. `src/netplay.js`, tests `tests/netplay.test.mjs`.

## shape

- peers exchange input frames only: hello/hello-ack/refuse, input
  (windowed last 8 frames, redundancy is the loss recovery), hash,
  and mutator messages for the agreed set. no state, no rom bytes on
  the wire (test-asserted).
- handshake pins: protocol, rom hash, core id/version,
  input-manifest hash, state-schema version, agreed mutator set,
  mode, input delay, hash interval, merge rule, initial persistent
  bytes hash. mismatch refuses with the field named.
- merge rule: both peers drive the same declared input port, frames
  merge by union. quanta before the input delay are empty on both
  sides by construction.
- rollback (default): predict remote as last actual frame, snapshot
  before every quantum, on correction restore + truncate event log +
  re-simulate. tested under simulated latency 3 + 25% loss with a
  seeded rng; converges to the offline merged-input replay hash.
- delay mode: never steps past confirmed inputs; no rollback.
- state hash every n confirmed quanta, attached redundantly to
  input messages as well as sent standalone. mismatch is a desync
  fault: session ends, artifact carries reason, quantum, session
  header, confirmed event log, both hashes; replayable from rom +
  artifact alone.
- mutators: only the agreed set, applied at a quantum boundary on
  both peers, recorded in the event log; unagreed refused locally,
  unagreed from peer is a desync fault.
- spectating: subscription to the confirmed merged input stream
  behind a delay buffer; spectator runs the machine locally and
  matches host hash. host never streams quanta it has not stepped.
- transport is an interface (`send`/`onMessage`). the loopback pair
  is local/direct with simulated latency/loss, no server. a relay is
  another transport implementation; hosted canonical relay is not
  in slice (oz flip). single-player never constructs a session.

## declared limits

- two peers, one declared input port, union merge. multi-port
  sessions arrive with a core that declares two ports (nes slice).
- snapshots retained for the whole session (memory grows with
  session length); a retention window with honest refusal beyond it
  is future work, rollback beyond retained snapshots already faults
  honestly instead of faking.
- inter-core sessions and rooms are stretch, not built here.
