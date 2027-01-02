# input, procedures, events — inventory

against `0bf4e3a` (reactive machine core head).

passing:
- `ToolSession.press(fields, quanta)` declared-field refusal, recorded.
- condition substrate `pred`/`evaluateCondition` incl `changed`
  transition leaf, declared reads.
- scenario route steps press/wait/wait-until/assert with quanta.
- reactive machine hooks/budgets/image; speed/keyboard landed.

partial:
- scenario wait-until is a route step, not a reusable event claim;
  no entry state, no attempt ledger.
- press timing is caller-chosen quanta per call; no per-game
  hold/gap profile, no graduation to events.

missing:
- compact raw sequences (`up up leftx3 a`).
- timing profiles atlas-adjacent with recorded timing failures.
- event registry starting from no notion of any event, events as
  atlas-encoded transition predicates unverified → provisional →
  verified with attempt ledger.
- ensure/press/wait procedures with named failure kind
  (timing/predicate/timeout/unknown) and causing state.
- custody-checked export of procedures/timing profiles/events.

delta: `src/input-procedures.js` only, plus bundle list entry.
