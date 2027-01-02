# thinking and watching — inventory

against `874132c` (field guide head), spec
`corebump/pending/devtools-input-and-reactive-atlas/reactive/thinking-watching.md`.

## passing

- thinking hooks distinct from work/sentinel hooks, priority
  work > thinking > sentinel (`src/reactive-machine.js`).
- degree allowances glance 200 / reflect 1000 / deep 4000 tokens,
  thinking budget tracked in remaining budget.
- machine log bounded 4096 entries; callback session log records
  yields, branches, inputs, procedures, rewinds.
- field guide stores hypotheses/notes with provenance; callback
  proposals carry attempt records.
- custody scans on machine image and callback log exports.

## partial

- degree recorded on thinking-callback log entry, but `tokens` is
  the allowance itself; spent tokens not recorded distinctly, so
  degree effect is not checkable from entries.
- no prompt conditioning surface per degree; allowance numbers only.
- retention bound exists but eviction is silent: no dropped count,
  no honest horizon on machine/callback logs.
- watch panel in devtools shows watched values, not a recorded
  reactive run.

## missing

- compressed (caveman-ultra) stored thinking as working memory.
- expanded narration as derived timestamped artifact, distinct from
  stored thinking.
- watchable recorded run: game, definitions changing, hooks firing,
  hypotheses, verdicts, thinking notions, screen verification, in
  order within retention bounds.
- thinking recorded on hook changes and hypotheses, not only
  thinking callbacks.

delta built in `src/thinking-watching.js`; machine thinking record
gains distinct allowance/spent fields. live spectator surface is
the separate spectator-feedback spec, not this lane.
