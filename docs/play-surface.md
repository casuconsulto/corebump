# play surface

oz steering from the shell mockups, 2027-01-01. model in
`src/play-surface.js`, rendering in `src/shell.js`, per-system
layout data in `src/cores.js` (`controls.overlay`). no per-system
shell code paths: a new core is new descriptor data.

## shape

- **minimal is the default.** the stage is the game frame with
  transparent touch controls overlaid; chrome lives in the play bar
  above it. fullscreen button puts the stage (frame + overlay +
  cockpit) fullscreen.
- **cockpit is a toggleable overlay**, persisted per browser
  (`corebump.play.prefs`). compact rows, glyph + label + value,
  never color alone: state, fps, quantum, state hash, audio state,
  save dirty/clean, frame budget as a labeled block bar with
  measured ms against the 8ms main-thread budget from the scheduler
  fix. actions: step one quantum, rewind 60 quanta (checkpoint
  restore + replay), state readout.
- **touch overlay**: shown by default only when the primary
  pointer is coarse; keyboard-first desktop (incl. touchscreen
  laptops reporting touch points) starts hidden
  (oz 2027-01-01: keypad covering the canvas by default is weird).
  play-bar "touch controls" toggle persists the choice
  (`touchOverlay` in `corebump.play.prefs`, tri-state: unset =
  device decides, explicit choice always wins). transparent
  buttons over the frame, positions
  and shapes from descriptor data matching the emulated system
  within reason — game boy dpad left with a/b diagonal, nes rect
  pad, snes diamond with l/r shoulders top, chip-8 keypad grid,
  select/start pills bottom center. labels always text.
- **configurable positions**: "move touch controls" turns on drag
  editing; positions persist per system
  (`corebump.play.layout.<coreId>`), clamped inside the stage.
  reset returns to the system layout.
- **skins**: system (matches hardware styling), ghost (dashed
  outlines), solid (opaque pads). choosing a skin is a session
  choice. a game-specific skin/layout is **never the default**
  unless the user presses "save skin+layout as default for this
  game", which stores it under that rom's hash only
  (`corebump.play.game-default.<romHash>`); other games keep the
  system default. the play bar always names the active skin/layout
  and where it came from (session choice / saved default for this
  game / your saved layout / system layout).

## background behavior

hidden tab (`visibilitychange`) or unfocused window (`blur`)
pauses emulation outright: no quanta run, audio context suspends,
input state clears, status says so plainly. return resumes only if
it was running when backgrounded — a user pause stays paused — with
accumulator and audio timeline reset, so there is no catch-up burst
and background time never ran. acceptance: hidden tab ~zero cpu
(raf stops hidden; the gate also covers visible-but-blurred).
cockpit state/fps read paused/0 while backgrounded.

## proof

`tests/play-surface.test.mjs`: descriptor overlay data for every
core (fields declared, placement sanity), layout persistence +
clamping per system, minimal-default/cockpit persistence,
touch-overlay device default + persisted-choice-wins, game
skin never-default-unless-saved, cockpit row shape. offline bundle
carries the surface; bundle check covers it.

owed: real-browser eyeball — fullscreen, touch drag editing,
cockpit legibility over a running game, skin rendering. headless
evidence only until then.
