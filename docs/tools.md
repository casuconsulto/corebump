# tools: hooks, conditions, actions, console (slice 3)

implemented in `src/tools.js`, rendered by the shell console panes,
tested in `tests/tools.test.mjs`. no new core code, so no new
similarity obligation; tiers unchanged.

## shape

- **hooks** (`quantum-boundary`, `frame`, `watchpoint`,
  `instruction`): where a binding can fire. `instruction` is
  cooperative-only — it needs the core to declare `hook.instruction`;
  neither first-party core does, so binding to it refuses by name
  rather than faking sub-quantum observation.
- **conditions**: immutable predicates. authored with the js builder
  dsl (`pred.machine('registers[0]').gte(20)`,
  `pred.atlas('fixture.sprite-x')`, `pred.session('quantum')`,
  composed with `pred.all/any/not`), compiling to a declarative ast
  with declared reads (`machine.*` / `atlas.*` / `session.*`).
  `pred.js(callback, { reads })` is the raw escape hatch: labeled
  untranslatable, `declarativeForm` returns null for any ast
  containing it — never a fake declarative form.
- **actions**: mutate with declared effects (`act.pokeRegister`,
  `act.pokeMemory`, `act.pause`, `act.log(sink, …)`,
  `act.js(callback, { effects })`). js actions are guarded at run
  time: attempting an undeclared effect throws.
- **binding** = hook × condition → action. **breakpoint** =
  pause-and-surface binding (`session.breakpoint(condition)`).
- **registries**: hooks/conditions/actions are immutable registries;
  redefining a name throws. the dev console's local overlay shadows
  registry conditions without mutating them.
- **predicate modules**: name → { label, description, callback,
  declarative }. export is json (`corebump.predicate-module` v1);
  js entries export labeled untranslatable with `declarative: null`,
  and import refuses them rather than pretending. declarative
  entries round-trip.

## timing, labeled by determinism

- mutating actions default to **quantum-boundary** timing
  (determinism label `deterministic`): a binding fired on `frame`
  queues its mutation for the next boundary, where the runtime
  records it in the event log, so replay stays bit-exact.
- **immediate-at-hook** (label `observational`) is for pause/log
  only. a mutating immediate action is refused at bind time:
  mid-quantum mutation is not replayable from the event log. this is
  the slice-3 investigation result for the immediate lane.
- quantum step is the mandatory unit (`session.step(frame)`);
  `session.stepFiner('instruction')` is cooperative-only and refuses
  labeled on cores without `step.instruction`.

## poke

`pokeRegister` / `pokeMemory` / `pokeAtlas(entryId, value)` are
frictionless at the surface; underneath each is an ephemeral mutator
event in the runtime log (replay/netplay honesty survives poking).
`promotePoke(eventId, { hook, condition })` turns a recorded poke
into a named binding.

## log namespace

`log.console` / `log.file` / `log.stream`, structured entries
`{ quantum, sink, level, message, data }`. sinks are default-deny:
binding or emitting needs the matching permission in the session and
a configured writer (array or function). the shell grants its own
console all three, collects `log.file` entries for download, and
streams `log.stream` into the console output pane. log actions sit
outside netplay mutator agreement; a stream sink is a declared
external effect via its permission.

## trace / rewind / branch

session truth remains the runtime event log; tool events (bindings,
pokes, logs, pauses, console evals) are an append-only overlay.

- **trace** = merged log filtered by type/quantum range/source.
- **rewind(q)** = restore nearest checkpoint at or before q, replay
  recorded events to q, truncate the future. checkpoints are taken
  at session start and every `checkpointInterval` quanta (default
  60), or explicitly via `checkpoint()`. lands paused.
- **branch(q)** = fork a fresh runtime, replay the log prefix to q,
  copy condition definitions and bindings into a new tool session;
  the original is untouched.

## dev console

one substrate, two panes. `createDevConsole(session)` is headless:
`evalLine(code)` runs js with `machine`, `pred`, `act`, `bind`,
`breakpoint`, `define`, `exportModule`, `print` bound;
`registryPane()` returns hook/condition/action/binding rows whose
snippets are valid repl dsl (inserted into the input by the shell,
never a second syntax). repl `define(...)` enters the local overlay;
session export is a predicate module. the shell renders output,
input, registry list, and export/download buttons in the offline
bundle.

declared limit: the console is the user's own repl over their own
machine (unsandboxed `Function` evaluation). sandboxing shared
plugins with enforced permissions is slice 5; nothing here claims
otherwise.

## stretch status

- instruction breakpoints: refused labeled (no core declares the
  cooperative hook) — investigation result, not a silent gap.
- immediate-at-hook lane: investigated; observational only, mutating
  refused with the determinism reason above.
- fuzzing/modding action namespaces: not attempted this slice.
