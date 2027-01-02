# atlas: layer stack, ingestion, verification (slice 4)

implemented in `src/atlas-layers.js` over the slice-zero dual-pointer
entries (`src/atlas.js`), tested in `tests/atlas-layers.test.mjs`.
no new core code, so no new similarity obligation; tiers unchanged.

## layer stack

bundled verified snapshot -> registry updates -> user superset.
`resolveAtlasLayers([...])` takes layers in any order, tier decides:
local (user) wins per canonical entry id, and the resolved entry
carries `layer`, provenance (source + source kind), verification
status, and `shadowed` — what it replaced, per layer — so provenance
is visible at the point of use (`resolved.provenanceOf(id)`).

user aliases are sugar over canonical ids (`resolved.resolveId`).
shared artifacts store canonical ids only (scenario canonicalization
enforces it), so they resolve on machines where the alias does not
exist. alias collisions with canonical ids or with another entry's
alias refuse by name.

## verification gates, never auto-promotion

statuses: `unverified`, `read-verified`, `observe-and-poke`.

- the bundled layer refuses anything below observe-and-poke at
  construction (`createAtlasLayer` tier `bundled`), by name.
- observe-only entries live labeled `read-verified` in registry/user
  layers. read-only/derived values (`pokeable: false`) cap at
  read-verified and the evidence says why.
- promotion is one road: `verifyAtlasEntry` runs observe (replay an
  input script, transitions + final value + dual-pointer agreement)
  and poke (poke through the state-schema path or machine address,
  settle, read back) against a real machine and returns evidence;
  `promoteAtlasEntry` applies evidence naming that entry. failed
  observe promotes nothing. there is no ingestion parameter that
  sets status.

## ingestion, provenance-tiered

every source lands unverified via `ingestAtlasClaim`:

- `differential`: `differentialWatch` runs baseline vs variant input
  scripts on fresh runtimes and returns candidate memory/register
  locations that moved with the variant. candidates are observations;
  a claim plus verification decides the rest.
- `community-map` / `disassembly-label`: addresses are facts, labels
  are rewritten — `ourLabel` is required, a verbatim copy of
  `sourceLabel` refuses, the source label stays in provenance.
- `user-superset`: `exportUserSuperset` / `importAtlasSuperset`
  share a user layer upstream as registry-tier claims. status travels
  as labeling; the receiving side still gates bundled on its own
  observe+poke run. sharing never launders status upward.
- `llm-label`: proposal-only by flag in provenance, unverified like
  everything else, same verification road up.

stretch status: community map import and llm labeling landed as the
ingestion sources above (claims only, never auto-promoted — that part
is a blocker-shaped invariant, not stretch).

## pokemon candidate packs

first real-game lane: `docs/pokemon-atlas.md` — gen1/gen2 player
position/map, badges, party candidates with provenance and
confidence, holder-local observe+poke verification, map+evidence
export only. byte-region state paths (`wram[n]`) are bank-exact
dual pointers; differential watching nominates moved region bytes.
