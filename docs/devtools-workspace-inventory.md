# devtools workspace inventory

spec: `specs/corebump/pending/devtools-input-and-reactive-atlas/devtools-workspace.md`
inventoried 2027-01-01 against origin/main `ba98a4d` before implementation.
scope built is the partial/missing delta only.

| criterion | state | evidence |
|---|---|---|
| session truth, missing/stale session reattach, only missing runtime no-rom | passing | `devtoolsSessionSyncAction` + shell render sync; session-sync test in `tests/console-surface.test.mjs`; fix landed `a823acd` |
| panel failure named, attach failure does not abort load, retry next render | passing | shell `renderConsolePanels` status-before-rows + named panel error; `attachToolSessionOrNote` |
| tabs one row never wrap, desktop overflow menu, drag reorder persists, active visible, mobile horizontal scroll | missing | tab bar `flexWrap: 'wrap'`, no overflow menu, no reorder, no persisted tab order |
| panel inventory/order atlas, console, watch, machine, registry, trace, analyzer | partial | tabs console/registry/watch/trace/atlas/analyzer; no machine tab/panel |
| watch curated distinct from atlas | partial | watch duplicates every atlas row |
| machine state tree registers/memory/atlas pointers/input/session, poke/watch/break actions | missing | summary section in watch only; no machine sections |
| default tab atlas with pack, machine/console without, no-pack/unverified named | partial | default console, phone registry; atlas panel names no-pack/unverified, default does not follow pack |
| sticky status run state/quantum/system/media hash/atlas headline | partial | status has run state/quantum/system/bindings/state hash; no media hash or atlas headline; status not sticky |
| floors side 30rem, bottom 15rem, phone 14rem, overlay not crunch | partial | bottom 15rem and phone 14rem present; side floor 21rem; hosts overlay but size pct can crunch below floor |
| density by panel/pointer, coarse targets, quick-action toolbar, chips tap-to-insert | passing | devtools style coarse-pointer block, quick actions, registry chips |
| phone sheet peek/half/full, registry-first, horizontal tabs, autocorrect off, completion aids | partial | sheet/registry/autocorrect/completion present; tab row wraps instead of scrolling |
| undock same session, remembers tab/anchor/size, blocked popup named fallback | partial | same node moves, blocked fallback named, tab/anchor persisted; undock window size fixed 720x640, not persisted |
| shortcuts backquote global, console/anchor/resume/step, focus-scoped, game keys stage-only, focus visible | passing | shell keydown handler, focus badge, keyboard-focus tests |
| persisted tab order/active/anchor/sizes/undock/phone; session never stale-persisted | partial | active/anchor/sizes/sheet persisted; tab order and undock size missing; session derived |
