# analyzer entities inventory

against spec acceptance, at `e749aa3`:

- passing: oam bytes exposed in state schemas (game boy/gbc 160,
  nes 256, snes 544, gba 1024); atlas entry verification status and
  observation provenance labels exist; custody conventions in
  analyzer/observation exports.
- partial: atlas names exist as entries, but nothing consumed them
  as entity identity priors labeled by entry state.
- missing: live entity extraction itself — static analyzer is
  rom-only, no sprite/oam entity report, no hidden/offscreen/
  overflow labeling, no atlas candidate contribution.

delta built: `src/analyzer-entities.js` snapshot-only extraction
for gameboy/gbc/nes/snes/gba oam, atlas-name priors by entry state,
unknown identity labeled, atlas identity candidates contributed as
unverified/provisional claims, custody-validated export.
stable-within-scene handles remain aspiration, not claimed.
