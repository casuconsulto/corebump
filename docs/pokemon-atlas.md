# pokemon atlas: first candidate packs + local verification pipeline

oz call 2027-01-01: atlas pokemon first. this is the first real-game
atlas lane: candidate entries for player position/map, badges, and
party, labeled with provenance, verified locally by the holder.
tacitus never fetches or holds the rom or save; the map and the
evidence are what cross.

implemented in `src/pokemon-atlas.js` (packs, plan, probe),
`tools/pokemon-atlas.mjs` (holder cli), runner-bridge
`ingest-claims` / `observe-entries` messages, and the shell atlas
tab (candidate pack auto-selected by cartridge title + core when a
pokemon rom loads; values live while playing, marked `? unverified`
with confidence). tested synthetic-only in
`tests/pokemon-atlas.test.mjs` (hand-authored fixtures retitled
in-memory; no commercial rom anywhere in the pipeline).

## candidates, honestly labeled

every entry is `unverified`, registry tier. bundled construction
refuses them until observe + poke evidence names the exact rom hash.

gen 1 (red/blue/yellow, dmg core) — high confidence, disassembly
symbol claims (pret pokered), labels rewritten:

| id | address | claim |
| --- | --- | --- |
| pokemon.gen1.player.map | 0xd35e | current map id |
| pokemon.gen1.player.y / .x | 0xd361 / 0xd362 | player tile y/x |
| pokemon.gen1.badges | 0xd356 | gym badges bitmask |
| pokemon.gen1.party.count | 0xd163 | party size 0-6 |
| pokemon.gen1.party.species.1..6 | 0xd164..0xd169 | species ids |

gen 2 (gold/silver, color core; crystal not covered yet — its
addresses differ):

| id | address | confidence |
| --- | --- | --- |
| pokemon.gen2.player.map-group / .map-number | 0xd42a / 0xd42b bank 1 | **low** |
| pokemon.gen2.player.y / .x | 0xd42c / 0xd42d bank 1 | **low** |
| pokemon.gen2.badges.johto / .kanto | 0xd57c / 0xd57d bank 1 | high |
| pokemon.gen2.party.count | 0xd9e8 bank 1 | high |
| pokemon.gen2.party.species.1..6 | 0xd9e9..0xd9ee bank 1 | high |

the gen2 map/coordinate addresses are a symbol-name hypothesis with
model-memory addresses, provenance `llm-label`. the differential
run is the discriminator: if a candidate byte stays silent while a
neighbor in d400-d4ff moves with the walk, the claim is wrong and
the moved neighbor replaces it. nothing promotes on a guess.

dual pointer per entry: machine address (+ bank) and state-schema
path (`wram[n]`, bank-exact). region cores name the same byte
through both pointers, so agreement is by construction — the
evidence that counts is transitions under movement and poke
read-back, and the entry fidelity text says so.

## run it locally (holder instructions)

from a corebump checkout, with your own rom (and save) paths:

```sh
# the plan + candidate table, no rom needed
node tools/pokemon-atlas.mjs plan --generation 2

# probe every candidate at a checkpoint seeded by your save
node tools/pokemon-atlas.mjs probe \
  --rom /path/to/your.gbc --save /path/to/your.sav \
  --quanta 60 --out pokemon-probe.json

# differential: idle vs walk-right from the same save seed.
# nominatedCandidates = candidate bytes that moved;
# silentCandidates = claims the walk did not move (suspect).
node tools/pokemon-atlas.mjs differential \
  --rom /path/to/your.gbc --save /path/to/your.sav \
  --direction right --quanta 240 --out pokemon-differential.json

# verify one entry: observe (script + expected final) + poke
# read-back, throwaway session; the save is read, never written.
node tools/pokemon-atlas.mjs verify \
  --rom /path/to/your.gbc --save /path/to/your.sav \
  --entry pokemon.gen2.party.count --expect 3 --poke 2 \
  --out pokemon-verify-party-count.json
```

windows: same commands in powershell or wsl with your paths, e.g.
`node tools/pokemon-atlas.mjs probe --rom C:\users\oz\roms\gbc\your.gbc --save C:\users\oz\roms\gbc\your.sav --out pokemon-probe.json`.
never upload or send the rom/save; send the export json.

input scripts (`--script inputs.json`) are arrays of frames:
`{"dpad.right":1}` or `{"repeat":16,"input":{"dpad.right":1}}`.
checkpoints matter — boot/title values prove nothing. seed with a
save at an overworld checkpoint (walkable one tile each direction),
trainer card / party screen for badges/party, and a doorway for the
map transition; or script the walk there from boot.

in the shell: load the rom on dev, open devtools atlas tab — the
candidate pack is selected by title, values update live while you
play, `?` marks unverified. poke from a row chip only in a
throwaway session; never save after a poke.

## promotion

observe pass earns `read-verified`; observe + poke pass earns
`observe-and-poke`; bundled still requires observe-and-poke
evidence naming the exact rom hash. exports carry pack id, rom
hash, entries with provenance, transitions/evidence, analyzer
summary (identity/structure/code counts; full report stays local
unless requested through the runner bridge), and the custody log.
rom/save/snapshot bytes never export — custody scan runs on every
export payload.

## runner bridge shape

`ingest-claims {pack, claims}` lands candidate claims unverified
with their provenance tiers; `observe-entries {script, entryIds}`
returns values + transitions; `verify` runs observe+poke locally;
`export` returns map + evidence + custody log. the runner takes an
optional holder-local save (`tools/atlas-runner.mjs --save <path>`)
that seeds every fresh runtime and never crosses the wire.
