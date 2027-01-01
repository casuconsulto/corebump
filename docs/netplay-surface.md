# netplay room lobby surface

oz steering 2027-01-01: room lobby chosen as the netplay home,
hooking into social aspects built separately. views hook into
other things and include them: the lobby demonstrates open rooms,
inside a room renders the game in its current state, participants
get a control surface over it. social/chat/voice inject via slots
(docs/view-hooks.md); core ships no chat/voice implementation.

`src/netplay-surface.js` (model) + shell panel in `src/shell.js`;
tests `tests/netplay-surface.test.mjs`. session mechanics stay in
slice 2 (`src/netplay.js`, `src/link.js`, docs/netplay.md).

## shape

- open rooms list from a room directory. transport reality
  labeled in ui and model: `LocalRoomDirectory` is local/direct,
  this page only. the directory interface (`list/publish/withdraw`)
  is the relay seam; a relay directory is another implementation,
  not built here and not faked.
- create room from the loaded rom: handshake pins computed from
  the real session (`NetplaySession.pins()`), displayed as named
  rows (rom hash, core, input manifest, state schema, mode, input
  delay, merge, mutators agreed). the session enforces; the lobby
  displays.
- join as player (control surface writable) or spectator
  (read-only + delayed). player slots capped; full room refuses
  by name and suggests spectating.
- mutator agreement: proposed set named at creation, every player
  agrees explicitly, agreement state (agreed/pending names)
  visible, start refused until complete. netplay requires
  agreement on mutators (oz).
- inside a room the stage renders the game in its current state;
  participants hold their control surfaces over it.

## view modes

most multiplayer is the same frame both sides (oz addendum):

- shared room: single shared frame for everyone; spectator
  control surface read-only + delayed.
- link-cable room: each endpoint has its own screen. spectator
  view is dual-screen, both endpoints side by side, custom logic
  labeled (a pokemon trade needs both screens at once).
  participants see their own screen, partner screen behind a
  toggle. partner screen rendering in the shell panel is a named
  placeholder until a live link session is attached in-page;
  the model (`roomViewMode`) is the contract.

## spectator branch-from-here

oz 2027-01-01: spectator drops into the same game at the same
point. the catch: viewer and spectator need the same game,
otherwise how would it know. so:

- branch requires rom hash match against the spectator's local
  library (`planSpectatorBranch`).
- found: branch locally from snapshot at the branch quantum
  (`executeSpectatorBranch` on a fresh runtime; shell loads the
  local copy and restores). branch is a local fork; the original
  session is untouched.
- not found: named refusal (`rom-not-in-library`) showing
  required hash + title. reference-only library entry refuses as
  `rom-reference-only` with the re-pick remedy.
- the rom is never transferred from host to spectator. custody
  stays with whoever holds a copy.

## declared limits

- rooms are local/direct in-page; no relay, no hosted directory,
  no cross-page join yet. join codes are local identifiers.
- one shared input port union merge inherited from slice 2.
- partner-screen live rendering and dual-screen spectator
  rendering of two live endpoints are model + labeled shell
  placeholders; wiring two live link endpoints into the stage is
  follow-up work, named here rather than faked.
- real-browser eyeball owed (lobby flow, slots, branch).

## frame-delta spectate (no copy needed)

oz ruling 2027-01-01: spectate without owning a copy via
framebuffer deltas, preferred over webrtc video to minimize lag.
`src/frame-delta.js`: host streams framebuffer deltas + audio
chunks, spectator reconstructs exact pixels, runs no core, holds
no rom. input-stream spectate (slice 2) remains for copy owners.
branch-from-here stays hash-gated: watching is free, playing
requires your own copy.

wire: header (dimensions, format, element bytes, palette, audio
rate/channels/encoding), then per-quantum deltas — changed spans
vs previous frame (small gaps merged), raw pixel elements base64;
audio int16 pcm or int16-delta-varint per chunk, smaller wins,
silent chunks elided. pixels exact; audio quantized from float,
labeled. lost delta → spectator flags gap and refuses guessed
pixels until host keyframe.

measured headless 2027-01-01 (json wire bytes, exact pixels
asserted every frame):

| stream | quanta | bytes/frame | video | audio | kbit/s @60 | raw video/frame |
|---|---|---|---|---|---|---|
| chip-8 fixture, scripted movement | 600 | 113 | 81 | 32 | 54 | 2,048 |
| gb Libbet (pack), scripted input | 600 | 3,488 | 1,298 | 2,190 | 1,674 | 23,040 |
| gb Tobu Tobu Girl attract (pack) | 900 | 2,160 | 333 | 1,827 | 1,037 | 23,040 |

video deltas are 18–69x under raw framebuffer; audio dominates
the wire on gb (stereo music). further audio compression
(opus via webaudio) is a labeled future option, not silently
assumed. latency shape: one quantum of encode, no video codec
pipeline — the lag argument for deltas over webrtc video.
