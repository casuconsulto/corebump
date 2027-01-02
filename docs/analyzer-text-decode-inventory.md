# analyzer text decode inventory

against origin/main `e749aa3`, spec
`corebump/pending/devtools-input-and-reactive-atlas/analyzer/text-decode.md`.

- passing: static ascii string runs in `src/analyzer.js`
  (`asciiStrings`, report `strings` section, labeled encoding/fidelity);
  analyzer custody shape (report carries locations/labels, bridge
  bytes fallthrough capped/logged in runner tests).
- partial: analyzer report notes tile-font charmaps are per-game and
  unknown statically; no mapping input surface existed.
- missing: live tilemap decode through supplied mapping, dynamic menu
  decode, unknown-tile labeling with location, displayed-vs-string
  agreement/mismatch signal, atlas candidate contribution, export
  shape without decoded text.

delta built: `src/analyzer-text.js` distinct module (parallel analyzer
lanes keep files separate), synthetic fixtures in
`tests/analyzer-text.test.mjs`. mapping discovery remains strings spec.
