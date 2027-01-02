# speed and keyboard inventory

inventory before implementation for
`specs/corebump/pending/devtools-input-and-reactive-atlas/speed-and-keyboard-input.md`,
against corebump `e749aa3` (devtools workspace done, loop pass 1).

## existing controls

| control | surface | state |
| --- | --- | --- |
| pause/resume | controls row button; devtools F8 resume; repl quick action `machine.resume()` | passing, incl. tool-paused one-click resume invariant |
| step one quantum | controls row button; cockpit ⏭ step; devtools F10; repl `machine.step({})` | passing |
| rewind 60q | cockpit ⏪ button only | partial: not in controls row where play happens; pre-click run state + pause invariant already fixed (`rewindResumePlan`), retention refusal named in status |
| checkpoint / rewind named | repl `machine.checkpoint/rewind`, scenario dsl | passing, tool surface |
| retention horizon | devtools trace/status rows, `machine.retention()` | passing, named refusal before horizon |
| speed rate / fast-forward / slow-motion | none | missing: scheduler runs realtime only (`planQuanta` accumulator) |
| audio at speed | none | missing: `playAudio` schedules realtime buffers with cushion |
| keyboard maps | hardcoded per-core descriptor data (`src/cores.js`), physical `event.code`, stage-focus capture (`gameKeyCapture`) | partial: physical positions + focus routing passing; no remapping, no settings panel, no persistence |
| devtools reserved keys | backquote toggle, ctrl+backquote console, ctrl+shift+d anchor, F8 resume, F10 step, escape close | passing, must stay reserved in remap |
| netplay speed agreement | netplay session/lobby exist; no local speed control to refuse yet | missing guard once speed exists |

## delta to build

- shell scheduler speed rates 0.25/0.5/1/2/4/8, hold + toggle
  fast-forward, session-only rate resetting to 1 on load.
- audio-at-speed mode pitch/drop/mute, persisted, default pitch
  (reversible implementation choice, labeled in settings).
- rewind surfaced in controls row reusing cockpit handler logic.
- settings panel keyboard remapping: global + per-system override
  with inheritance, physical codes, reset per scope, conflict
  warn with swap default / explicit clear, reserved keys refused.
- netplay guard: local rate change refused named without session
  agreement.
- gamepad remapping waits, per spec.
