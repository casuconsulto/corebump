# observation + scenario language (slice 4)

implemented in `src/observation.js` and `src/scenario.js`, tested in
`tests/observation.test.mjs` and `tests/scenario.test.mjs`
(conformance corpus included). no new core code; tiers unchanged.

## observation language

`observeMachine(runtime, resolvedAtlas, { points, budget })` reads
semantic state: atlas canonical id, label, value, layer, verification
status, pointer disagreement surfaced when the two pointers differ.
structured data plus rendered text (the text is what an llm
consumes). budgets (`maxEntries`, `maxChars`) truncate labeled, never
silently. `diffObservations` reports only what changed, same
language. bytes are drill-down only: `drillDownBytes` by address
range or state-schema path, capped and labeled.

## scenario dsl

declare up front: goal, apparatus (core, rom-hash pin, atlas layers,
seed snapshot by id, bindings, observation points), budget
(maxQuanta, hard stop), route, assertions. route steps: press fields
for n quanta, wait, wait-until condition within n, poke
atlas/register/memory, observe label, js step (escape hatch).
assertions: within deadline, invariant every quantum, at end.
conditions are the tools predicate ast (`pred.atlas/machine/session`,
all/any/not, changed).

`runScenario(ast, { romBytes, atlas, seedSnapshots, permissions })`
runs deterministically through a tool session and returns a verdict:
pass, quanta run, per-assertion evidence (first-held / first-violated
quantum), observations taken on the route, failures by name, binding
fires, final state hash, and the replay (session header + event log)
that reproduces the run bit-exactly. aliases canonicalize before the
run. a binding pause surfaces as evidence and the harness resumes
deterministically.

## one ast, two front ends

js builder (`scenario(goal).press(...).assertWithin(...)`) is the
reference; constrained plain language is the default:

```
goal: move right
core: corebump.chip8
budget: 100 quanta
atlas-layers: bundled
route:
  press key.6 for 3 quanta
  wait 8 quanta
assert at end: atlas fixture.sprite-x == 12
```

`renderScenarioPlain` / `parseScenarioPlain`; the conformance corpus
in tests proves builder -> plain -> ast and plain -> ast -> plain ->
ast exact round-trips across bindings, composites, seed snapshots,
rom pins, poke/wait-until/observe steps, and all assertion modes.
plain carries numeric comparisons only; anything else refuses by name.

js escape hatch (js steps, `pred.js` conditions) is labeled js-only
and untranslatable: plain rendering refuses, plain parsing refuses
js lines, no fake declarative form.

## llm freeform pipeline

`freeformToConstrained(freeformText, translator)`: freeform ->
constrained plain -> ast, never llm straight to ast. the translator
(llm adapter in production, stub in tests) must return constrained
text; returning an object refuses by name. the constrained text is
the confirmable artifact a human reads/edits/confirms; the ast is
parsed from it and only from it. invalid constrained text fails
validation with line numbers, no ast produced. no network call lives
in this module — the translator is injected, so the pipeline shape is
enforced regardless of which model fills it.

## suites shareable as data packs — decision

roadmap open question, decided in slice 4 (reversible, does not
change the trust surface): suites are shareable declarative data
packs. `exportSuitePack` canonicalizes atlas ids, carries no rom
bytes, and labels js-containing scenarios in `jsEntries` with
`declarative: null`; `importSuitePack` refuses packs containing them
by name, exactly like predicate modules. a shared route is a
tas-style route by construction (inputs + conditions + assertions),
which lands the tas-route-sharing stretch item in the same shape.

declared limits: plain grammar is line-based and numeric-only;
seed snapshots travel by id, resolved by the importing side, not
embedded; freeform translation quality is the injected translator's
problem — the pipeline guarantees shape and confirmability, not
translation correctness.

## task / exploit scripts + tas flag (2027-01-01)

route steps also: `checkpoint <name>`, `rewind <name>`,
`peek atlas <entry>`, `poke state <path> = <value>`, and route
`assert <condition>` (immediate, stops route on failure). js builder
mirrors: `.checkpoint(name).peekAtlas(id).pokeAtlas(id, v).assert(cond)
.press(fields, n).rewind(name)`. verdict carries `peeks`,
`checkpoints`, and `manipulation`. repeatable proof shape:

```
goal: y underflow crash
manipulation: allowed
route:
  checkpoint before-stupid
  peek atlas pokemon.gen2.player-y
  poke atlas pokemon.gen2.player-y = 3
  press up for 5 quanta
  assert atlas pokemon.gen2.player-y == 254
  rewind before-stupid
```

`manipulation: none` (builder `.tas()`) is the tas distinction:
press/wait/peek/assert only; poke/checkpoint/rewind/js/bindings
refuse at declaration by name, in builder and plain alike.
