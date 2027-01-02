# runner bridge — atlas building for games only the user holds

oz call 2027-01-01: an llm should be able to do atlas building.
the runner bridge is how, without the rom ever moving.

## custody model, plainly

- the runner is a process on the user's machine. it is the only
  side that holds rom bytes. they enter through the local cli
  (`--rom <path>`) and no protocol message returns them.
- the client (an llm, a human, a script) sends language in:
  scenario suites (constrained plain or ast), differential input
  scripts, label proposals, verification requests.
- the runner sends language out: observation diffs, scenario
  verdicts with evidence, differential candidates, verification
  evidence, atlas entries.
- rom identity crosses as a sha-256 hash pin only. machine state
  crosses as labeled snapshot ids (`runner-snapshot-<n>`) that
  resolve runner-locally as suite seeds; the snapshot bytes stay.
- custody is enforced in the protocol (`assertCustodyClean` in
  `src/runner-bridge.js`), both directions, any nesting depth:
  rom/state/memory payload keys, raw byte views, long base64
  blobs, and long byte arrays are refused by name
  (`custody-violation`). snapshot ids and hash pins are the
  labeled exceptions.
- possessing/running is not distributing: the atlas ships maps
  keyed by rom hash plus evidence. the runner never uploads,
  serves, or exports the game.

## custody amendment (oz, 2027-01-01)

analysis crosses as a structured report (`docs/analyzer.md`),
not bytes. bytes are a fallthrough the client must explicitly
request, two ways, both logged in the export `custodyLog`:

- `analyze` returns the static analyzer report (identity /
  structure / code with xref + call graphs / strings /
  unknowns, claims tagged observed/inferred).
- `run-script` (primary fallthrough): client script executes
  runner-locally against the rom; only the capped (64 kb),
  encoding-scanned result returns. no fs/network/process
  globals bound; 2 s timeout; node vm is a convenience boundary,
  not a security boundary — labeled as such.
- `request-bytes`: named range + reason required, 4096-byte
  per-request cap, 65536-byte session budget, whole-rom
  refused. granted replies are the one labeled exception to the
  byte-array refusal.

default unchanged: unrequested bytes refused both directions.

## running it

```
node tools/atlas-runner.mjs --rom <path> --core <core-id> [--port n] [--token t]
```

prints json: http url, ws url, core id, rom hash pin, pairing
token. give the client the hash pin + token, never the rom.
binds 127.0.0.1 only. every request needs the pairing token
(`x-corebump-pairing` header; ws also accepts `?token=`).
`GET /health` returns core id + hash pin only, no session.

transports carry the same json protocol: http `POST /message`,
websocket text frames on `/ws`.

## session protocol

| message | in | out |
|---|---|---|
| `open` | core id, rom hash pin | opened + custody line; wrong pin refused by name |
| `run-suite` | `suitePlain` (constrained plain) or `suite` (ast) | verdict: pass, per-assertion evidence, observations, failures; replay reduced to a runner-local reference + final state hash |
| `differential` | baseline + variant input scripts | candidate locations whose values moved |
| `snapshot` | input script, label | snapshot id + quantum + state hash |
| `propose-label` | entry fields | entry landed unverified, `llm-label` provenance, proposal-only |
| `ingest-claims` | pack metadata + candidate claims | claims landed unverified with provenance tiers; pack rides the export |
| `observe-entries` | input script, optional entry ids | candidate values + transitions from the save seed; state stays local |
| `verify` | entry id, observe/poke scripts + values | observe+poke evidence executed locally, earned status |
| `analyze` | — | static analyzer report json (gb/nes v1) |
| `run-script` | script body, reason | capped scanned result + log lines; bytes stay |
| `request-bytes` | offset, length, reason | granted range + grant record; caps/budget enforced |
| `export` | — | atlas export pack: entries + evidence + custody log, rom hash pin |
| `close` | — | closed |

client helper: `createRunnerClient(transport)` in
`src/runner-bridge.js` — transport is any message->reply function
(http fetch, websocket, in-process for tests).

## import path

`importRunnerExport(pack)` lands entries in a registry atlas
layer at their earned status. bundled import still gates on
observe-and-poke at layer construction, so an unverified export
cannot launder itself into the bundled snapshot; verification
evidence travels in the pack for the receiving side to re-check.

## proof

`tests/runner-bridge.test.mjs`: custody refusals both directions;
open pinning; the full loop headless on the hand-authored fixture
(suite -> verdict, differential finds the moved register, label
proposed unverified, observe+poke verification passes, export
imports and resolves with provenance, verified entry may bundle,
unverified may not); snapshot-id suite seeds; http + ws
transports with pairing-token gate; wire frames asserted free of
rom bytes in any encoding.
