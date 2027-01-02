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

### bounded retention (oz 2027-01-01 long-run memory)

audit finding: input event every quantum + checkpoint snapshot
every interval + tool events were all unbounded. now capped in
memory (`TRACE_RETENTION_CAPS`): 21,600 quanta trace window
(~6 min at 60/s), 32 checkpoints, 4,096 tool events. compaction
at checkpoint time rotates the older segment (events, tool
events, pruned checkpoint snapshots, base checkpoint) to the
archive sink before pruning — IndexedDB in the shell
(`src/trace-archive.js`, capped 64 segments / 32 MB, oldest
evicted; memory fallback labeled volatile). horizon is honest:
`machine.retention()` reports rewind horizon/caps/archive kind,
trace carries a `trace-horizon` marker, rewind/branch before
the horizon refuse by name, and session export carries
`traceBase` (horizon snapshot) so retained-window replay and
save/resume stay bit-exact. archived segments are for inspection;
rewind does not silently reach into them.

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

## devtools surface (oz 2027-01-01, all anchors switchable)

implemented in `src/console-surface.js` (model) + shell rendering,
tested in `tests/console-surface.test.mjs`:

- **anchors**: bottom drawer (desktop default), right/left
  inspector, undocked standalone window (same dom node moved into
  the popup, same session; popup-blocked falls back to bottom
  with a named status), and the full console tab. anchor,
  height/width percent, tab, and sheet size are remembered in
  local storage (`corebump.devtools.prefs.v1`). resize by
  dragging the panel edge itself (oz 2027-01-01 21:12): generous
  labeled handle on the game-facing edge, pointer capture so
  the drag survives the panel resizing under the pointer,
  arrow keys when the handle is focused; no size slider. drag
  moves apply size only — no panel re-render or state hash
  until release. side anchors floor at `min(21rem, 92vw)` wide,
  drawer/sheet at `min(15rem, …)` / `min(14rem, 92dvh)` tall,
  so the panel wraps instead of crunching. ctrl+shift+d cycles
  anchors, backquote toggles,
  ctrl+backquote opens the console tab focused, escape closes,
  f8 resume / f10 step while devtools is open.
- **tabs**: console (repl primary) / registry / watch (watch +
  breakpoints + poke→promote) / trace / atlas / analyzer. atlas
  and analyzer panels live in their tabs now, same nodes.
- **phone bottom sheet**: narrow/coarse viewports get a sheet
  (peek 28dvh / half 55dvh / full 92dvh, tap ⇕ to cycle),
  **registry-first** — tap a chip to load its dsl into the repl,
  tap ▶ run to execute it, minimal typing; the repl is one tab
  away. shape+label on every control, never color alone.
- **breakpoint raises devtools** at the remembered anchor (sheet
  on phone) on the console tab; resume is a tap chip in watch.
- **poke → promote inline**: recent pokes list in watch with a
  `machine.promotePoke(<id>)` chip/run button, turning the
  ephemeral poke into a named binding without typing.
- **the game keeps running in every anchor/tab.** running is
  gated only by the shell run flag and document visibility
  (`coreShouldRun`); a hidden browser tab pauses, devtools
  placement never does.

## devtools scaffolding (oz 2027-01-01 20:51)

beyond anchors, the panels are functional surfaces, skinned by a
style node that travels with the panel into every anchor and the
undocked window (shape+label, never color alone; coarse-pointer
touch targets):

- **status line** under the heading: run state, quantum, system,
  binding count, state-hash prefix; tab labels carry live counts
  (registry/watch/trace/atlas).
- **console**: structured entries (input/result/error/log), object
  results get an expandable inspection tree (`inspectValue`,
  budgeted depth/rows, circular labeled, truncation named), quick
  action chips (resume/step/state/hash/trace/break), clear output.
  repl history on ↑/↓ with draft preserved; tab completion +
  completion chips from the api surface and registry names
  (`completeReplInput`); input has autocorrect/autocapitalize/
  autocomplete/spellcheck off — autocorrect is the enemy of code.
- **registry**: grouped by kind (⚓ hook / ◇ condition / ⚡ action /
  ⛓ binding) with counts and a filter box; actions section below.
  phone stays registry-first, tap chip / tap ▶, minimal typing.
- **watch**: session summary section (core/quantum/run state/
  bindings/pokes/trace/atlas) above watch/breakpoints/poke→promote.
- **trace**: source filter chips (all/runtime/tool/binding-fired/
  poke) + text filter; rows carry a trace-filter snippet chip.
- **atlas**: pack status line, per-entry poke chips with pointer
  agreement ✓/✕; no-pack state named with the runner/analyzer path.
- **analyzer**: status line, analyze + download-report actions in
  the tab itself, not only in play controls.

model functions are pure in `src/console-surface.js`
(`inspectValue`, `createReplHistory`, `completeReplInput`,
`replCompletionCandidates`, `groupRegistryRows`, `filterPanelRows`,
`devtoolsSummary`), tested in `tests/console-surface.test.mjs`.

## programmatic checkpoint / press / peek (2027-01-01)

repl machine api: `machine.checkpoint('before-stupid')` named save
point (hash returned), `machine.checkpoints()` list,
`machine.rewind('before-stupid')` restore + truncate future, lands
paused; `machine.press('up', 3)` / `press(['up','a'], 2)` declared
fields only, undeclared refuse by name, resumes paused session;
`machine.peekAtlas(entryId)` / `machine.peek(entryId)` value +
machine value + quantum. numeric `rewind(quantum)` unchanged.
