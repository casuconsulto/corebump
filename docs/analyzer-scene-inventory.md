# analyzer scene classification inventory

against origin/main 46b2be8, spec
`corebump/pending/devtools-input-and-reactive-atlas/analyzer/scene-classification.md`.

## passing (dependencies, reused)

- text decode (`src/analyzer-text.js`): displayed lines/text,
  coverage, unknown tiles, source/scope/freshness/confidence,
  atlas candidates, custody export without decoded text.
- entities (`src/analyzer-entities.js`): snapshot visible/hidden/
  offscreen entities, atlas identity priors by entry state,
  custody-validated export.
- changed regions (`src/changed-regions.js`): action-window diffs,
  starter taxonomy classifications, unchanged vs unobserved,
  atlas candidates, custody export.
- atlas entry states unverified/provisional/verified/refuted/stale
  used by dependency modules; attempt ledger shape `attempts: []`.

## partial

- scene-adjacent words exist only as fixture labels and accuracy
  evidence prose; no classification, evidence citation, conflict
  handling, transition events, or scene atlas candidates.

## missing (delta built)

- `src/analyzer-scene.js`: extensible scene taxonomy registry,
  evidence-scored classification over text/entity/changed reports
  plus atlas scene-tell priors, unknown preferred, conflicting
  evidence reported as unknown with candidates, transition events
  with changed evidence, scene-tell atlas candidates, custody
  export without decoded text or raw bytes.
- synthetic cross-seam fixtures using the real dependency modules.
