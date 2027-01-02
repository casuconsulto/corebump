# analyzer strings inventory

against spec acceptance, origin/main before this lane.

- passing: static analyzer ascii string runs with offset/length/
  encoding/fidelity (`src/analyzer.js` asciiStrings, report strings
  section); text decode applies/verifies supplied mappings and labels
  agreement/mismatch with compression/custom-encoding/dynamic-text
  candidates (`src/analyzer-text.js` compareDecodedExpectation).
- partial: decoded text present in static report strings.found —
  holder-local analysis, but no text-free export shape; claim
  metadata source/scope/freshness/confidence not on string entries.
- missing: mapping discovery (candidate encodings induced from
  corpus with confidence/evidence), strings atlas candidates
  (locations/encodings, unverified, attempt ledger), verification
  attempt records against displayed decode, custody export with no
  decoded dialogue text.

delta built: `src/analyzer-strings.js` candidate shift-encoding
induction with corroboration threshold, verification attempts,
atlas candidates, text-free export. non-contiguous charmaps remain
unknown, labeled, not guessed.
