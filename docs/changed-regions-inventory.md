# changed regions inventory

against origin/main `e749aa3`, spec
`pending/devtools-input-and-reactive-atlas/analyzer/changed-regions.md`.

## passing

- candidate extraction: `differentialWatch` in `src/atlas-layers.js`
  diffs baseline vs variant state over memory, wram, hram, vram, oam,
  cartridgeRam, registers; candidates carry state-schema path and
  before/after values. proven by atlas-layers, runner-bridge, and
  pokemon-atlas tests.
- unverified ingestion: differential candidates ingest as unverified
  atlas claims; verification decides promotion.
- custody shape: candidates carry locations and byte values, never
  rom/save bytes.

## partial

- action windows: differentialWatch compares two end states only; no
  press-to-settle checkpoint series, transition counts, or aggregation
  bounds.
- atlas loop: candidates can ingest, but no classification, entry
  state, attempt-ledger shape, or known-region watch priors.

## missing

- starter taxonomy classification with unknown preferred.
- unchanged vs unobserved distinction.
- bounded diff output with labeled truncation.
- repeated-manipulation candidate narrowing over a diff sequence.
- source/scope/freshness/confidence on every claim.
- export custody validation.

delta built in `src/changed-regions.js`, reusing the differential
candidate shape; differentialWatch itself unchanged.
