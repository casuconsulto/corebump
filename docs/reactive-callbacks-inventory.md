# reactive callbacks inventory

against `0bf4e3a` (machine core landed), 2027-01-02.

passing:
- machine core thinking callback (`onThinking`) with degree, reason,
  clock, budget; callback budget interval accounting.
- scenario checkpoints/assertions/observe steps; observation diff
  (`diffObservations`) and bounded render.
- analyzer reports (text/entities/changed/scene/strings) with
  source/scope/freshness/confidence and custody exports.
- machine test/commit/rollback definitions, image custody scan.

partial:
- callback payload is hook/degree/reason/budget only; no diff,
  analyzer, atlas, hooks/hypotheses, recent inputs tiers.
- yield reasons implicit (matched/no-progress), not
  event/checkpoint/assertion/budget/surprise/ask.

missing:
- tiered bounded payload with labeled truncation + drill-down paths.
- harness tools inside callback (guide, atlas propose/verify,
  analyzer drill-down, machine edit, input/procedure,
  checkpoint/rewind, screen verification).
- branch decision + payload scope in run log; custody export of
  payload/log.

delta: `src/reactive-callbacks.js` only; machine core untouched.
