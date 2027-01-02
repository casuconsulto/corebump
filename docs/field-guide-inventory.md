# reactive field guide inventory

against `0047883` (callbacks + input procedures landed), 2027-01-02.

passing:
- callback guide substrate: holder-local name->text map, guide tier
  in payload (keys only, bounded), guideRead/guideWrite/guideSearch
  harness tools.
- atlas proposals in callbacks carry entry state + attempt ledger;
  nothing enters atlas during a run.
- machine image versioning; analyzer custody exports.

partial:
- guide is one flat map: no per-game vs overarching scope, no entry
  kinds, no provenance/confidence labels.
- guideSearch is substring match, not embedding search; no relevance
  ranking, no empty/no-match labeling.
- context rotated out of callbacks is dropped, not archived for
  later search.

missing:
- field guide module: hypotheses, dead ends, procedures, encoding
  notes, scene tells, memory sections, offsets, locations as typed
  entries.
- embeddings search over guide + rotated context with relevance
  fixture.
- provenance-labeled sync-back from per-game guide to overarching
  process guide; process lesson distinct from atlas fact.
- guide knowledge vs atlas claims kept distinct in one record.
- custody export: no rom/save bytes, long base64, or decoded
  dialogue; decoded text holder-local only.

delta: `src/field-guide.js` plus callback guide-tool wiring to accept
a field guide; machine core untouched.
