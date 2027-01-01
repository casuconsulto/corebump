# static analyzer — rom in, structured report out

oz call 2027-01-01: per-core static analyzer, drop a rom in and
get told everything the analyzer knows in an interface, so an llm
building atlas entries or debugging starts from structure, not
raw bytes. bytes stay a fallthrough the llm must explicitly
request (runner bridge custody amendment below).

## report shape

`analyzeRom(coreId, bytes)` in `src/analyzer.js` returns the
canonical json report (`corebump.analyzer-report` v1).
`renderAnalyzerReportText(report)` renders the same report as
plain text; the shell analyzer panel shows that rendering, the
runner bridge carries the json. `validateAnalyzerReport(report)`
returns schema problems; empty means valid.

five sections:

- **identity** — hash, size, header decode (title, cartridge/
  mapper type, declared sizes, checksums valid/invalid, format
  flags). observed: read straight out of the image.
- **structure** — bank map with per-bank entropy (observed) and
  region classification (inferred heuristic: code / data /
  mixed / sparse / compressed-or-encrypted / empty), entry
  points and vectors (observed), extra regions (nes chr rom).
- **code** — recursive-descent traversal from entry points:
  instruction index sample + counts, coverage, **xref graph**
  (who references each address: jump/call/data/pointer kinds,
  referrers, ambiguous bank fan-out tagged), **call graph**
  (function nodes from vectors and call targets, call edges,
  called-by counts), **dead-code candidates** (unreached ranges;
  data tables live there too, candidates never verdicts),
  indirect jump sites, invalid opcode sites. all inferred:
  boundaries are where traversal entered, not symbols.
- **strings** — ascii runs with offsets (observed). tile-font
  charmaps are per-game and unknown statically; text drawn as
  tiles does not appear, and the report says so.
- **unknowns** — named, always present: indirect control flow,
  bank switching ambiguity, compressed data, dead-code-vs-data,
  function boundaries.

every claim carries `fidelity: observed | inferred` plus an
evidence pointer (header byte, offset, traversal seed) so a
reader can re-check it. synthetic-and-declared is honest;
synthetic-and-silent is the lie.

v1 cores: game boy (+ color, same analyzer), nes. other cores
refuse by name (`no-analyzer`). analyzers are a registry keyed
by core id; a new core adds an entry, not a shell code path.

## custody rules, plainly

default: no bytes cross the runner bridge. the report crosses.
two fallthroughs, both explicit, both logged in the export
pack's `custodyLog`:

1. **script-to-bytes (primary).** `run-script` sends a js
   function body; the runner executes it locally with `rom`
   (a copy), `report`, and `log(...)` bound — no fs, network,
   process, or require globals. only the result returns, capped
   at 64 kb serialized and scanned: base64 blobs and byte arrays
   in the result are refused as smuggling. 2 s timeout. honest
   limit: node `vm` in-process is a convenience boundary, not a
   security boundary against a hostile script; the pairing token
   decides who may ask, the cap + scan decides what may leave.
2. **bytes-to-client (fallthrough).** `request-bytes` needs a
   named range and a reason. per-request cap 4096 bytes, session
   budget 65536 bytes, whole-rom refused, out-of-range refused.
   every grant (and every script run, success or refusal) is in
   the custody log with its reason.

targeted ranges are debugging; bulk is distribution. the caps
are the line, and unrequested bytes are refused exactly as
before the amendment (`custody-violation`, both directions).

## proof

`tests/analyzer.test.mjs`: libbet (gb) and solar wars (nes)
reports deterministic + schema-valid with xref/call graphs;
no-analyzer refusal by name; bridge loop headless
analyze -> run-script -> request-bytes -> export with custody
log in order; unrequested bytes, over-cap, whole-rom, and
missing-reason refusals; script smuggling (byte array, hex
string), host-global access, and infinite loop all refused.
