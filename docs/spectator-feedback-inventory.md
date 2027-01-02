# spectator + human feedback — inventory

against `7973980` (thinking-watching head), spec
`corebump/pending/devtools-input-and-reactive-atlas/reactive/spectator-feedback.md`.
auth checked live 2027-01-02: `casu auth status` ok,
auth.casuconsulto.click healthz 200, discovery issuer match, jwks
es256, invite signup. unified-auth spec: oidc-lite redirect,
properties are registered clients (client_id, exact redirect uris,
allowed scopes, per-environment clients), property mints host-only
session from verified claims, scope checks never identity checks,
admin role `*:*`, grants mutate only from oz web tap.

## passing

- frame-delta spectate substrate: exact pixels + audio, no rom on
  wire, gap refuses guessed pixels (`src/frame-delta.js`).
- netplay spectate input-stream + room spectator role, read-only
  view modes (`src/netplay.js`, `src/netplay-surface.js`).
- spectator branch-from-here plan/execute against spectator's own
  local library by rom hash; rom never transferred
  (`planSpectatorBranch`).
- recorded watchable run: bounded retention, honest horizon, game /
  hook / hypothesis / verdict / thinking events
  (`src/thinking-watching.js`).
- machine hooks/budgets/dual clock, callback ask reason, hypothesis
  ledger attempt weights + reviewer promotion record.

## partial

- watch is recorded, not live: no join-mid-run sync (machine state
  + log tail) and no stream to spectators; thinking-watching header
  names live streaming as this spec.
- branch is local-library only: no server-baseline branch session,
  no hypothesis charter, no branch-off-llm, no evidence return to
  parent, no branch tree record.
- callback `ask` yields to the llm handler; no human presence
  detection, elicited ask, steer queue, approval gate, pause/inject.

## missing

- permission grants: watch / feedback / branch / spawn-llm are not
  separate anywhere; room role is player|spectator only.
- casuconsulto auth integration in corebump: no registered oidc
  client, no redirect/callback, no host session minting, no scope
  guard, no authenticated principal shape. shell and server carry
  no auth code. client registration + scope grants are oz web-tap
  actions (`casu auth grants` needs read token or web ui), so live
  identity cannot be completed from this lane.
- shell reactive spectator view (game + machine state side by side).

delta built in `src/spectator-feedback.js`: live hub over the
frame-delta substrate + watchable run, separate scope grants with
named refusals, authenticated-principal validation against the
casuconsulto issuer/scope shape (claimed name alone refused),
branch sessions with charter + evidence-only return, branch-off-llm
through an injected operator (nim-class default label, named
refusal when unconfigured), human feedback layer with presence
detection (no human = no elicitation, never blocks), custody export.
live oidc client registration/session remains the named blocker for
done; acceptance identity tests use synthetic verified-claims
principals and do not claim a live login.
