# view hooks — slot contract for side channels

oz steering + correction 2027-01-01: views hook into other things
and include them; social/chat/voice is built into social side
channels, not core corebump concern. corebump provides view
hooks/slots + room lobby only. no chat/voice stub implementations
in core — this document is the interface contract side channels
inject against.

## mechanism

`src/view-hooks.js`, `ViewHookRegistry`:

- a view declares slots: `declareView(viewId, [{id, label, emptyLabel}])`.
  redeclaring the identical set is a no-op; changing a declared
  set is refused (`view-redeclared`).
- a side channel injects: `provide(viewId, slotId, provider)` →
  returns an unprovide function. unknown view/slot and occupied
  slot refuse by name (`unknown-view`, `unknown-slot`,
  `slot-occupied`); composition conflicts are visible, never
  silent replacement.
- absent provider = empty slot, labeled (`emptyLabel`), rendered
  as a placeholder. never a crash, never a fake filled state.
- `slotStates(viewId)` is the headless-readable composition:
  every declared slot with provider id/label or empty label.
- `mount(viewId, elementsBySlot, context)` mounts providers into
  host elements, placeholders into empty slots, returns
  `dispose()` (provider cleanup first).

## provider contract

```js
{
  id: 'your-side-channel.chat',   // stable, namespaced
  label: 'chat',                  // shown in composition state
  mount(element, context) {       // render into element
    return () => { /* cleanup */ };
  },
}
```

provider owns everything inside its element: transport, identity,
moderation, webrtc for voice, all of it. corebump does not proxy,
store, or inspect side-channel traffic.

## declared slots

- `netplay-room`: `social`, `chat`, `voice`
- `netplay-lobby`: `social`

## room context

`mount` context for `netplay-room` is `RoomLobby.slotContext()`:

```js
{
  room: { code, name, kind, state, coreId, romHash, players,
          playerSlots, spectators, mutators, viewMode },
  participants: [{ name, role }],   // role: player | spectator
  viewer: { name, role } | null,
  pins: { /* handshake pins, see docs/netplay.md */ },
}
```

these fields are the promise; side channels must not require
fields corebump does not promise. no chat/voice handles are in
the context — those belong to the side channel. rom bytes are
never in the context and never cross to spectators (branch
requires a local hash-matched copy; see docs/netplay-surface.md).
