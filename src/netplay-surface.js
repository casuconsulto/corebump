// netplay room lobby surface model (oz steering 2027-01-01): room
// lobby is the netplay home. it demonstrates open rooms, inside a
// room renders the game in its current state, participants get a
// control surface over it. social/chat/voice are NOT core: the
// room view declares slots (src/view-hooks.js) and side channels
// inject; absent injection renders labeled-empty slots.
//
// transport reality, labeled: slice 2 netplay is local/direct
// (loopback pair) with a relay seam. the room directory below is
// that seam at lobby level — LocalRoomDirectory is in-page only,
// a relay directory is another implementation of the same
// interface. nothing here fakes a hosted service.
//
// view shape (oz addendum 2027-01-01): most multiplayer is the
// same frame both sides, so the default room view is a single
// shared frame. link-cable sessions are the exception: each
// endpoint has its own screen, and spectating e.g. a pokemon
// trade requires both screens at once — spectator view is
// dual-screen with custom logic, labeled as such. participants in
// a link room see their own screen, partner screen behind a
// toggle.

function surfaceError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

let roomCounter = 0;
function nextRoomCode() {
  roomCounter += 1;
  return `room-${roomCounter.toString(36).padStart(4, '0')}`;
}

// directory seam: list/publish/withdraw open rooms. the local
// implementation is honest about scope — rooms exist in this page
// only. a relay-backed directory implements the same three verbs.
export class LocalRoomDirectory {
  constructor() {
    this.scope = 'local/direct (this page only; relay directory is a seam, not built)';
    this.rooms = new Map();
  }

  publish(room) {
    this.rooms.set(room.code, room);
    return room;
  }

  withdraw(code) {
    return this.rooms.delete(code);
  }

  list() {
    return [...this.rooms.values()].filter((room) => room.state === 'open');
  }
}

// handshake pins as ui rows: named, truncated hashes, mutator set
// spelled out. pins come from NetplaySession.pins() /
// linkEndpointPins(); the lobby displays, the session enforces.
export function pinRows(pins) {
  if (!pins) return [{ label: 'handshake pins', value: 'none yet — load a rom and create or join a room' }];
  const short = (value) => (typeof value === 'string' && value.length > 16
    ? `${value.slice(0, 12)}…`
    : String(value ?? 'none'));
  const rows = [
    ['rom hash', short(pins.romHash)],
    ['core', `${pins.coreId ?? '?'} v${pins.coreVersion ?? '?'}`],
    ['input manifest', short(pins.inputManifestHash)],
    ['state schema', `v${pins.stateSchemaVersion ?? '?'}`],
    ['mode', pins.mode ?? 'link-cable'],
  ];
  if (pins.inputDelay !== undefined) rows.push(['input delay', `${pins.inputDelay} quanta`]);
  if (pins.merge) rows.push(['merge', pins.merge]);
  rows.push(['mutators agreed', pins.mutators?.length ? pins.mutators.join(', ') : 'none']);
  if (pins.linkCapability) rows.push(['link capability', pins.linkCapability]);
  return rows.map(([label, value]) => ({ label, value }));
}

// room view mode derivation. kind: 'shared' (netplay session, one
// frame both sides) | 'link' (link-cable, one screen per endpoint).
export function roomViewMode(room, viewerRole) {
  if (room.kind === 'link') {
    if (viewerRole === 'spectator') {
      return {
        mode: 'dual-screen',
        screens: ['endpoint-a', 'endpoint-b'],
        customLogic: 'link spectator: both endpoints rendered side by side (e.g. pokemon trade needs both screens at once); each screen is its own machine, inputs are read-only',
        controlSurface: { readOnly: true, delayed: true },
      };
    }
    return {
      mode: 'own-screen',
      screens: ['own'],
      partnerToggle: true,
      customLogic: null,
      controlSurface: { readOnly: false, delayed: false },
    };
  }
  return {
    mode: 'single-shared-frame',
    screens: ['shared'],
    partnerToggle: false,
    customLogic: null,
    controlSurface: viewerRole === 'spectator'
      ? { readOnly: true, delayed: true }
      : { readOnly: false, delayed: false },
  };
}

export class RoomLobby {
  constructor({ directory = new LocalRoomDirectory() } = {}) {
    this.directory = directory;
    this.rooms = new Map();
  }

  get scopeLabel() {
    return this.directory.scope ?? 'directory scope undeclared';
  }

  // create a room around a loaded game. pins are the handshake
  // pins the session will enforce; mutators is the proposed agreed
  // set every player must accept before start (oz: netplay
  // requires agreement on mutators).
  createRoom({ name, hostName, kind = 'shared', pins = null, mutators = [], maxPlayers = 2 } = {}) {
    if (!name) throw surfaceError('bad-room', 'room needs a name');
    if (!['shared', 'link'].includes(kind)) {
      throw surfaceError('bad-room-kind', `room kind must be shared|link, got ${kind}`);
    }
    const room = {
      code: nextRoomCode(),
      name,
      kind,
      state: 'open', // open | running | ended
      pins,
      mutators: [...mutators].sort(),
      maxPlayers,
      participants: [],
      createdBy: hostName ?? 'host',
    };
    this.rooms.set(room.code, room);
    this.directory.publish(room);
    if (hostName) this.joinRoom(room.code, { name: hostName, role: 'player' });
    return room;
  }

  openRooms() {
    return this.directory.list().map((room) => this.roomSummary(room));
  }

  roomSummary(room) {
    const players = room.participants.filter((p) => p.role === 'player');
    const spectators = room.participants.filter((p) => p.role === 'spectator');
    return {
      code: room.code,
      name: room.name,
      kind: room.kind,
      state: room.state,
      coreId: room.pins?.coreId ?? null,
      romHash: room.pins?.romHash ?? null,
      players: players.map((p) => p.name),
      playerSlots: `${players.length}/${room.maxPlayers}`,
      spectators: spectators.length,
      mutators: room.mutators,
      viewMode: roomViewMode(room, 'spectator').mode,
    };
  }

  getRoom(code) {
    const room = this.rooms.get(code);
    if (!room) throw surfaceError('unknown-room', `no room with code ${code}`);
    return room;
  }

  // join as player (control surface writable) or spectator
  // (control surface read-only + delayed; link rooms dual-screen).
  joinRoom(code, { name, role = 'player', spectateTransport = 'frame-delta' } = {}) {
    const room = this.getRoom(code);
    if (!name) throw surfaceError('bad-participant', 'participant needs a name');
    if (!['player', 'spectator'].includes(role)) {
      throw surfaceError('bad-role', `role must be player|spectator, got ${role}`);
    }
    if (room.participants.some((p) => p.name === name)) {
      throw surfaceError('duplicate-participant', `${name} is already in ${code}`);
    }
    if (role === 'player'
      && room.participants.filter((p) => p.role === 'player').length >= room.maxPlayers) {
      throw surfaceError('room-full', `${code} player slots full (${room.maxPlayers}); join as spectator`);
    }
    const view = roomViewMode(room, role);
    if (role === 'spectator' && !['frame-delta', 'input-stream'].includes(spectateTransport)) {
      throw surfaceError('bad-spectate-transport', `spectate transport must be frame-delta|input-stream, got ${spectateTransport}`);
    }
    const participant = {
      name,
      role,
      // frame-delta: watch without owning a copy (oz ruling,
      // preferred over webrtc video for lag). input-stream: copy
      // owners only, machine runs locally. branch hash-gated either way.
      spectateTransport: role === 'spectator' ? spectateTransport : null,
      controlSurface: view.controlSurface,
      viewMode: view.mode,
      mutatorsAgreed: room.mutators.length === 0,
    };
    room.participants.push(participant);
    return participant;
  }

  leaveRoom(code, name) {
    const room = this.getRoom(code);
    const before = room.participants.length;
    room.participants = room.participants.filter((p) => p.name !== name);
    return room.participants.length !== before;
  }

  // mutator agreement: every player accepts the exact proposed set
  // or the room does not start. agreement is per-participant state,
  // visible in the ui, not assumed.
  agreeMutators(code, name, mutators) {
    const room = this.getRoom(code);
    const participant = room.participants.find((p) => p.name === name);
    if (!participant) throw surfaceError('unknown-participant', `${name} is not in ${code}`);
    const offered = [...(mutators ?? [])].sort();
    participant.mutatorsAgreed = JSON.stringify(offered) === JSON.stringify(room.mutators);
    return participant.mutatorsAgreed;
  }

  mutatorAgreement(code) {
    const room = this.getRoom(code);
    const players = room.participants.filter((p) => p.role === 'player');
    return {
      mutators: room.mutators,
      agreed: players.filter((p) => p.mutatorsAgreed).map((p) => p.name),
      pending: players.filter((p) => !p.mutatorsAgreed).map((p) => p.name),
      complete: players.length > 0 && players.every((p) => p.mutatorsAgreed),
    };
  }

  // start gate: at least one player, mutator agreement complete.
  // returns the room in running state; session construction itself
  // stays with netplay/link (transport seam).
  startRoom(code) {
    const room = this.getRoom(code);
    const agreement = this.mutatorAgreement(code);
    if (!agreement.complete) {
      throw surfaceError(
        'mutators-unagreed',
        `mutator agreement incomplete; pending: ${agreement.pending.join(', ') || 'no players'}`,
      );
    }
    room.state = 'running';
    return room;
  }

  endRoom(code) {
    const room = this.getRoom(code);
    room.state = 'ended';
    this.directory.withdraw(code);
    return room;
  }

  // context handed to slot providers (social side channels). this
  // is the contract surface: room identity + participants + pins.
  // no chat/voice handles — those belong to the side channel.
  slotContext(code, viewerName) {
    const room = this.getRoom(code);
    const viewer = room.participants.find((p) => p.name === viewerName) ?? null;
    return {
      room: this.roomSummary(room),
      participants: room.participants.map((p) => ({ name: p.name, role: p.role })),
      viewer: viewer ? { name: viewer.name, role: viewer.role } : null,
      pins: room.pins,
    };
  }
}

// spectator branch-from-here (oz 2027-01-01): a spectator drops
// into the same game at the same point as a local fork. the catch
// oz named: viewer and spectator need the same game, otherwise how
// would it know. so branch requires a rom hash match against the
// spectator's local library. found: branch locally from
// snapshot+inputs. not found: named refusal showing required
// hash/title. the rom is never transferred — no bytes cross from
// host to spectator, ever; custody stays with whoever holds a copy.
export function planSpectatorBranch({ room, snapshot, quantum, localLibrary = [], title = null }) {
  const requiredHash = room?.pins?.romHash ?? null;
  if (!requiredHash) {
    return {
      ok: false,
      code: 'branch-no-pins',
      message: 'branch refused: room has no handshake pins, so there is no rom hash to match against your library.',
    };
  }
  const entry = localLibrary.find((candidate) => candidate.hash === requiredHash) ?? null;
  if (!entry) {
    return {
      ok: false,
      code: 'rom-not-in-library',
      requiredHash,
      title: title ?? room.name,
      message: `branch refused: this room is playing "${title ?? room.name}" (rom hash ${requiredHash.slice(0, 12)}…), which is not in your local library. add your own copy of that rom to branch from here — the rom is never transferred from the host.`,
    };
  }
  if (!entry.bytes && entry.custody === 'reference') {
    return {
      ok: false,
      code: 'rom-reference-only',
      requiredHash,
      title: entry.name ?? title ?? room.name,
      message: `branch refused: "${entry.name}" matches by hash but is reference-only in your library; re-pick its directory (or re-import with store-bytes) so the branch can load your local copy.`,
    };
  }
  return {
    ok: true,
    fork: {
      branchOf: room.code,
      romHash: requiredHash,
      title: entry.name ?? title ?? room.name,
      quantum: quantum ?? null,
      snapshot,
      entry,
    },
  };
}

// execute a planned branch on a fresh local runtime: load the
// spectator's own rom bytes, restore the branch-point snapshot.
// the original session is not touched — this runtime is the fork.
export function executeSpectatorBranch(plan, createRuntime) {
  if (!plan?.ok) {
    throw surfaceError(plan?.code ?? 'branch-refused', plan?.message ?? 'branch refused');
  }
  const runtime = createRuntime(plan.fork.entry);
  runtime.loadMedia(plan.fork.entry.bytes);
  if (plan.fork.snapshot) runtime.restore(plan.fork.snapshot);
  return runtime;
}
