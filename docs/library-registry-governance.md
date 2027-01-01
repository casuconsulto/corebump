# library, registry, governance (slice 5)

goal: other people can build on corebump without asking us.
status: landed; blockers below with evidence in
`tests/embed.test.mjs` + `tests/registry.test.mjs`. hosted/canonical
registry is not in this slice (canonical flip is oz's); the registry
here is the logic, runnable locally or in a preview instance.

## runtime / component / library split

- **runtime** (`src/runtime.js`): public, frontend-agnostic, no dom,
  no registry knowledge beyond the resolved assembly handed to it.
  anyone can hand it a resolved assembly directly.
- **component** (`src/component.js`): wraps the runtime for hosts —
  presentation-facing host methods + events, input injection,
  storage save/resume, pacing. independent from the library:
  construct from a resolved assembly or a manifest; a library
  instance is needed only to expand registry-id sugar, when the
  host chooses that sugar.
- **library** (`src/library.js`): registry + bookkeeping. optional
  convenient resolver, never gatekeeper. `resolveAssemblyManifest`
  is a plain function; skipping the library entirely is a tested
  path, not a degraded one.
- **iframe is transport**: `serveComponentIframe` /
  `createIframeHost` carry the identical host shape over
  postMessage, with optional origin pinning. unknown methods refuse
  by name. `<corebump-player>` web component registration is guarded
  (headless no-op); attrs are sugar.

## host shape (component and iframe, same names/args/payloads)

methods: `play pause step snapshot restore injectInput loadMedia
save loadSaved stateHash` (iframe returns promises; component
returns values).
events: `ready frame binding-fired desync save-dirty`.
desync: `verifyStateHash` mismatch pauses and emits `desync`,
matching the netplay bundle's honest-end rule.
embed dev-mode machine api is opt-in only (`devMode: true`);
default hosts get methods + events only.

## assembly manifest canonical

`corebump.assembly` v1 manifest is the recorded form. attrs
(`core=`, `storage=`, seed/profile) and registry ids
(`assembly=<id>`) are sugar expanding to a pinned manifest at
resolve time; the pinned manifest + content hash are what get
recorded. canonicalization sorts components/permissions, so hash
equality is a reproducibility check. default profile
(`corebump.default` v3) is a versioned assembly manifest: every
component — all core plugins included — shipped + included +
enabled; forkable via `forkAssemblyManifest` (parent hash recorded
as `forkedFrom`, enable/disable flips states).

per-capability api versions pin in the manifest (`apiPins`);
`checkApiPins` refuses unknown capabilities, version mismatch, and
any pin below the security-fix floor — even a pin the build could
satisfy — so a security fix cannot be pinned away.

## storage adapter

`src/storage.js`: adapter shape `get/set/remove/keys`, local
default (web storage where present, labeled memory fallback
headless), host-substitutable, every key namespaced by media
sha-256 (`corebump.v1.<hash>.<slot>`). iframe default is its own
origin storage; a host may bridge storage over postMessage
(`createStorageBridgeClient` / `serveStorageBridge`), and the
bridge serves only namespaced corebump keys — never general host
storage.

## registry moderation

`src/registry.js`: submission lists **immediately labeled
unreviewed**, no queue delay. deterministic heuristics hold for
manual review before listing: scary permission combos
(rom.export+network, memory.write+network, rom.export+files.save,
input.inject+network), permission escalation on update, core with
missing/unknown provenance regime. llm triage runs behind the
listing, **flags only, never approves** — an approval-shaped triage
return is ignored and recorded in the decision log; a
high-severity flag holds a listed item. approve/reject/hold/release
are human decisions; `llm-triage` and `registry-rules` actors are
refused as deciders. declaration validity (unknown permission,
network without declared hosts, api pin below floor/mismatch)
refuses the submission itself by name.

## sandbox permissions

`src/sandbox.js`: default-deny capability facade — a plugin
receives exactly the methods its grants unlock; everything else
refuses by name with declared/granted sets in the message, and
attempts are recorded. vocabulary: `memory.read`, `memory.write`
(through the recorded mutator path), `rom.read` (inspect/byte
reads) **separate from** `rom.export` (whole bytes out),
`input.inject`, `network` (declared hosts only, bare host[:port]),
`storage` (media-hash namespaced, per-plugin slot), `files.save`
(host saver). grants never exceed declaration. first-party
components get grants from the same manifest path
(`grantsFromAssembly`): pre-granted exactly their declared
permissions via the default profile, no privileged lane.

honesty limit: the facade is same-realm capability enforcement,
not a vm/worker isolate. hostile code with ambient browser globals
is a worker/iframe isolation question, not claimed solved here.

## governance

`src/governance.js` + rules published in code (`GOVERNANCE_RULES`
v1): rules decide, humans only on appeal, appeals act as precedent
— **binding with reproducible evidence, persuasive without**
(computed by `precedentStrength`, facts distinguished when not
followed). maintainer council starts as oz + tacitus; non-council
humans bring appeals, they do not decide them. every registry and
governance decision lands in the append-only public decision log
(`exportPublicLog`: rules, council, decisions with rule/actor/
evidence). jurisdiction is the canonical registry only; forks are
other jurisdictions, artifacts portable, exit is the check.

## stretch / not in slice

- embed dev-mode machine-api opt-in: done (above).
- hosted registry preview instance: not attempted; no dev property
  exists yet and creating one is promotion-shaped. registry logic
  is hostable as-is when oz flips a preview/canonical instance.
- not in slice: payments, plugin monetization, accounts beyond
  listing, prod/canonical registry, subdomain, announcement.
