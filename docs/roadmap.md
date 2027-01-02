# corebump roadmap — slices, blockers, autonomy

status: ratified by oz, 2027-01-01. autonomy contract in force. design spec:
casuconsulto/specs `corebump.md`. slice zero landed `a0722e3`; slice 1 game boy landed `2c81437`;
slice 2 netplay + link cable landed `eb1a8b3` (99/99 tests);
slice 3 tools/console landed (see docs/tools.md);
slice 4 atlas ingestion + llm scenario landed (see docs/atlas.md,
docs/scenario.md);
slice 5 library/registry/governance landed (see
docs/library-registry-governance.md);
slice 6 nes landed (194/194 tests, derived tier self-reported,
mappers 0/1/2/3/4/7; see docs/nes.md);
slice 8 game boy color landed (290/290 tests, derived tier
self-reported, family extension not fork; see
docs/gameboy-color.md).

## how slices work

- a slice is done when its blockers pass with evidence (test
  command + result, live check, or named device eyeball), not
  when it feels done. stretch items never block and are never
  reported as done unless they are.
- every core slice repeats the slice-zero blocker set for that
  core: two-team provenance log, exact mandatory subset,
  universal state schema with round-trip + restore-continue
  hash equality, determinism across two runs, offline bare-html
  play/save/resume, declared input subset with no unused frame
  fields, bit-exact replay, granular accuracy with derived
  tier, generated manifest with check mode. below, "core
  blockers" means that set; only additions are spelled out.
- accuracy tiers stay honest: a core ships at whatever tier its
  evidence earns. inflating a tier is a blocker failure.
- no copyrighted roms in repo, tests, or bundles, ever.
  hand-authored fixtures and rights-clean material only.
- spec amendments as the build teaches are allowed and labeled;
  changing a settled oz ruling is not an amendment, it is a
  question back to oz.
- after every major build, oz tests and surfaces issues; the next
  build starts by opening a new proposed feature spec with a semantic
  slug and working through it in dependency order before
  implementation. specs are discrete, not monolithic: the project
  directory in casuconsulto/specs has `proposed/`, `pending/`, and
  `done/` lifecycle directories, one overarching main spec
  summarizing and indexing all three states, and discrete section
  specs with expectations, dependencies, and acceptance criteria.
  proposed is not build authorization; ratified moves to pending;
  implemented with acceptance evidence moves to done.

## autonomy contract (ratified)

tacitus may, without asking per step:

- work slice to slice in order once oz ratifies this roadmap,
  delegating reader/implementer separation per core
- commit and push to casuconsulto/corebump and the specs repo,
  per feature set, secret-scanned
- deploy to the corebump property channel=dev at any time
  without oz approval (oz, 2027-01-01: one property,
  dev/preview/prod channels inherent; promotion = channel=prod,
  when oz call; dev live corebump.dev.casuconsulto.click),
  run tests, fix verified defects, amend
  spec edges the build exposes (labeled)
- decide reversible implementation detail inside a slice;
  record the decision in the manifest/docs where it lands

oz-only gates, always ask:

- prod/canonical flip, subdomain, public announcement, any
  message sent on oz's behalf
- final license text adoption (lawyer read owed first),
  spending money, new external accounts/services
- changing roster order, settled rulings, or this contract
- anything destructive or hard to reverse

reporting: one digest per slice completion or blocker hit, in
this chat. no tiny-update stream. every slice runs in a casu tx session and maintains a
casu progress record (casu progress report, class agent, id
corebump-slice-<n>) updated at each phase change with meter
against blockers, so status is queried from that record, not
agent liveness (oz, 2027-01-01). stop means stop, no relaunch
without fresh go-ahead.

## slice 0 — chip-8 vertical (landed)

done: spec + provenance pushed, behavioral spec reader-side,
core/runtime/shell/manifest/offline bundle in repo, 46/46
tests, atlas + touch stretch both landed.

owed closeout (slice 0.5, before any release claim):

- blockers: real-browser offline eyeball (drag rom in, play,
  save, reopen, resume) automated where possible with the
  device-bound residue named; clean-room similarity check
  against reference implementations, result logged in
  provenance; license draft text matching the settled
  construction (mpl-2.0 base + network clause + copyleft-list
  ratchet), marked draft pending lawyer read.
- stretch: bundled fixture picker in shell so first run needs
  no rom hunt.
- not in slice: prod deploy, canonical instance.

## slice 1 — game boy core

goal: second core proves the platform is system-agnostic.
depends: slice 0.5 similarity process exists (reuse it).

- blockers: core blockers for game boy (dmg first); reader
  behavioral spec published before implementer starts;
  persistent-storage handshake real (cartridge ram bytes +
  dirty signal, shell-owned storage); base pad subset declared
  (dpad, a/b, start/select — extra face buttons unserved);
  shell runs chip-8 and game boy with zero per-system shell
  code paths (presentation via manifest/data only); mbc1 at
  minimum, other mbcs declared absent honestly.
- stretch: game boy color, mbc2/3/5, pokemon-shaped touch
  control surface mapping (core x game), atlas pack for one
  fixture.
- not in slice: link cable (slice 2), gbc accuracy claims
  beyond evidence.

## slice 2 — netplay + link cable

goal: rollback session bundle ratified in design, running.
depends: slice 1 (two machines worth linking), determinism
already proven per core.

- blockers: input-frames-only exchange; handshake pins rom
  hash, core id/version, input-manifest hash, state-schema
  version, agreed mutator set — mismatch refuses with named
  reason; rollback predict/snapshot/re-simulate tested under
  simulated latency/loss; state hash every n quanta, mismatch
  ends session and emits replay/bug artifact; delay-based mode
  selectable, rollback default; spectating via input-stream
  subscription; game boy link cable as declared capability
  over the same transport; backend relay optional — local/
  direct transport works with no server, single-player never
  touches network.
- stretch: inter-core session (allowed, advised against,
  hash-verified, divergence ends session), rooms/lobby.
- not in slice: accounts, matchmaking, hosted canonical relay
  (oz flip), anti-cheat beyond desync honesty.

## slice 3 — tools: hooks, conditions, actions, console

goal: gdb-like machine interaction as designed.
depends: slice 1 (a machine worth inspecting); atlas basics
exist from slice 0.

- blockers: hook/condition/action registries with bindings;
  predicates immutable, declarative ast + js-builder dsl +
  labeled js escape hatch; actions mutate at quantum boundary
  by default, recorded in event log; poke first-class and
  frictionless at the surface, ephemeral mutator event
  underneath; log.* namespace (console/file/stream) with
  structured entries and sink permissions; dev console: js
  repl with machine api bound + registry pane inserting dsl,
  session export as predicate module; quantum step mandatory,
  finer stepping cooperative-only and labeled; trace = event
  log filtered, rewind = checkpoint + replay, branch = fork.
- stretch: instruction breakpoints on cores that declare the
  hook, fuzzing/modding action namespaces, immediate-at-hook
  lane investigation labeled by determinism.
- not in slice: visual debugger chrome beyond console panes.

## slice 4 — atlas ingestion + llm scenario language

goal: byte-to-language bridge, machines and humans both.
depends: slice 3 (bindings/predicates are the substrate).

- blockers: atlas layer stack (bundled verified snapshot,
  registry updates, user superset + aliases, local wins,
  provenance per layer); ingestion from differential watching
  with verification replay; bundled entries require observe +
  poke, observe-only labeled read-verified; observation
  language (semantic state/diffs, budgeted, bytes on
  drill-down); scenario dsl: declare observe/route/assert up
  front, harness runs route, verdict with evidence + replay;
  constrained plain language default, js-builder reference,
  equal expressiveness proven by round-trip conformance corpus
  (builder -> plain -> ast and back); llm freeform pipeline is
  freeform -> constrained plain -> ast, never straight to ast.
- stretch: community map import as claims (addresses as
  facts, labels rewritten, source recorded), llm labeling as
  proposal-only, tas-style route sharing.
- open question carried: suites shareable as data packs vs
  local-only — decided in slice: shareable declarative data packs,
  js entries labeled and refused on import (docs/scenario.md).
- not in slice: auto-promotion of unverified entries, ever.

## slice 5 — library, registry, governance

goal: other people can build on it without asking us.
depends: slices 1-4 shapes stable enough to version.

- blockers: library = registry + bookkeeping, optional;
  runtime public, assembly manifest canonical with attrs and
  registry-id sugar; component independent from library,
  iframe as transport; host methods + events, same shape
  component and iframe; storage adapter, local default;
  registry listing immediate labeled unreviewed, llm triage
  flags only, heuristics + high-severity hold, human decides;
  default-deny permissions enforced in sandbox (memory,
  rom.read vs rom.export, input.inject, declared network
  hosts, storage, files.save); per-capability api version
  pinning with security-fix floor; governance rules published:
  rules decide, humans on appeal, precedent binding with
  reproducible evidence, every decision publicly logged;
  default profile = versioned assembly manifest, reproducible,
  forkable.
- stretch: hosted registry instance (preview only; canonical
  is oz flip), embed dev-mode machine-api opt-in.
- not in slice: payments, accounts beyond what registry
  listing needs, plugin monetization.

## slice 6 — nes core (landed)

landed 2027-01-01: reader spec `b4e1c75`, implementer core with
mappers 0 nrom, 1 mmc1, 2 uxrom, 3 cnrom, 4 mmc3 (scanline irq),
7 aorom as declared capabilities, two input ports, battery prg
ram handshake, 194/194 tests (151 baseline + 43 nes), derived
accuracy tier self-reported (21 areas, six test-verified).
details, declared simplifications, and spec defects found:
`docs/nes.md`. owed residue: real-browser eyeball. stretch (light
gun, atlas pack, accuracy push) not attempted.

depends: slice 5 not required; can parallel-track after
slice 2 if capacity allows, roster order still nes before snes.

- blockers: core blockers for nes; reader spec first; mapper
  architecture as declared capabilities (nrom + a named first
  set), unsupported mappers refused honestly; two input ports
  declared, frame carries only declared fields.
- stretch: light gun / specialized input extension, atlas
  pack, accuracy push toward test-verified.
- not in slice: every mapper ever made; order by verification.

## slice 7 — snes core (landed)

landed 2027-01-01: reader spec `eb2d45d`, implementer core with
65816, ppu bg modes 0-7/sprites/windows/color math, dma/hdma,
spc700 + s-dsp, lorom/hirom/exhirom, enhancement chips and pal
refused by name, two input ports served from the eight-button
base pad by name, battery sram handshake, 241/241 tests (194
baseline + snes core/runtime + concurrent pack/runner suites),
derived accuracy tier self-reported (27 areas, five
test-verified), similarity check vs four public javascript snes
implementations recorded in `docs/provenance-similarity.md`.
details, declared simplifications, and spec defects found:
`docs/snes.md`. owed residue: real-browser eyeball. stretch
(enhancement chip, spc700 depth) not attempted.

- blockers: core blockers for snes, base machine first;
  enhancement chips as later optional capabilities, declared
  absent until real; eight-face-button base pad finally earns
  its keep — subset declaration tested against it.
- stretch: super fx / sa-1 / dsp capabilities, spc700 depth.
- not in slice: cycle-verified claims without cycle evidence.

## slice 8 — game boy color core (landed)

landed 2027-01-01: reader spec `afeca4e`, implementer sibling
descriptor over the shared gb family core (not a fork), color
palettes/attributes, double-speed, vram bank 1, wram banks,
hdma/gdma, mbc5 with 128kb sram, mbc1 carried, rom-only;
mbc2/mbc3/mbc6/mbc7/huc1/huc3/mmm01/pocket camera absent by
name, refused at load. dmg compat mode on the color core,
0xc0 refused by name on dmg, link cable carried over incl.
fast clock. state schema v3 family extension, cross-version
restore refused by name. 290/290 tests (26 new gbc
core/runtime), derived accuracy tier self-reported (18 areas,
nine test-verified). details, declared simplifications, and
spec defects found: `docs/gameboy-color.md`. owed residue:
real-browser eyeball, coordinator similarity check. stretch
(infrared coupling, gbc atlas pack, accuracy push) not
attempted.

oz ruling 2027-01-01: gbc and gba are early citizens, queued
ahead of classics-by-verification, after snes under the autonomy
contract. roadmap only at ruling time; build starts when its
turn comes, no separate ask needed.

goal: color machine as extension of the game boy core family,
not a fork — one family, declared capability differences.
depends: slice 1 (dmg core, link cable), slice 7 landed or
explicitly reordered by oz.

- blockers: core blockers for gbc; reader behavioral spec
  first (two-team); declared capabilities for color palettes/
  attributes, double-speed mode, vram bank 1, wram banks,
  hdma/gdma, and mbc5 (plus mbc2/3/6/7/huc/camera each declared
  real or absent by name, never silently half-run); dmg
  compatibility mode declared and tested (dmg roms on gbc core,
  gbc-only roms refused by name on dmg core); state schema
  versioned extension of the gb schema with round-trip +
  restore-continue hash equality; link cable capability carried
  over or declared absent honestly; honest granular tier —
  color/double-speed/hdma areas capped at whatever evidence
  earns.
- stretch: infrared port, gbc atlas pack, accuracy push.
- not in slice: gba, super game boy, cycle-verified claims
  without cycle evidence.

## slice 9 — game boy advance core

landed 2027-01-01: arm7tdmi arm+thumb, ppu modes 0-5 real,
dma/timers/psg+direct sound, backup sram/flash64/flash128/eeprom
declared capabilities with shell-owned handshake, skip-boot hle
(no bios bytes), ten-field input subset, hand-authored fixture,
derived tier self-reported (23 areas, 4 test-verified). details
and owed residue (browser eyeball, similarity check) in
`docs/gba.md`. rights-clean pack candidates excluded by name:
gba bench 0 clean-with-evidence, terms unverified.

oz ruling 2027-01-01: early citizen, immediately after gbc.

goal: own core, arm7tdmi machine, same mandatory subset.
depends: slice 8 landed or explicitly reordered by oz.

- blockers: core blockers for gba; reader behavioral spec
  first (two-team); arm + thumb instruction sets declared with
  per-area accuracy; ppu modes 0-5 declared real or absent by
  name; dma channels, timers, sound (psg + direct sound)
  declared per area; backup types (sram, flash 64k/128k,
  eeprom) as declared capabilities with persistent-storage
  handshake shell-owned, unsupported backup refused by name;
  input subset declared against the eight-button base pad
  (dpad, a/b, l/r, start/select — extra face buttons unserved);
  bios/boot behavior declared (no copyrighted bios bytes, ever;
  skip-boot state documented as simplification if taken);
  honest granular tier.
- stretch: link/multiplayer serial, solar/gyro/tilt cartridge
  sensors as input extensions, gba atlas pack.
- not in slice: ds, enhancement-chip-style add-ons beyond
  declared cartridge hardware, cycle-verified claims without
  cycle evidence.

## slice 10+ — classics by verification

c64, ataris, intellivision, sega systems, and whatever else,
open-ended, ordered by verification quality: whichever system
has the documentation/test-rom surface to earn an honest tier
soonest goes next. each repeats core blockers. multiple cores
per system welcome; user chooses by design philosophy;
inter-core compatibility data accretes from netplay outcomes.

## standing owed, any slice

- license lawyer read before license text governs a release
- similarity checks per first-party core before release claim
- offline acceptance never regresses: airplane mode, drag in,
  play, save, reopen, resume — breaking it blocks any slice
- built-but-undeployed work surfaced in slice digests, never
  silently parked
