import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { NetplaySession, createTransportPair } from '../src/netplay.js';
import {
  RoomLobby,
  pinRows,
  roomViewMode,
} from '../src/netplay-surface.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import { createViewHookRegistry } from '../src/view-hooks.js';

function fixturePins(mutators = []) {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  const pair = createTransportPair();
  return new NetplaySession({ runtime, transport: pair.a, mutators }).pins();
}

test('view hooks: absent provider is labeled empty, never a crash', () => {
  const registry = createViewHookRegistry();
  const states = registry.slotStates('netplay-room');
  assert.deepEqual(states.map((s) => s.slot), ['social', 'chat', 'voice']);
  assert.ok(states.every((s) => s.empty && s.emptyLabel.includes('side channel')));
  const element = { textContent: '' };
  const dispose = registry.mount('netplay-room', { chat: element }, {});
  assert.match(element.textContent, /chat: no side channel injected/);
  dispose();
  assert.equal(element.textContent, '');
});

test('view hooks: side channel injects, conflicts and unknown slots refuse by name', () => {
  const registry = createViewHookRegistry();
  const unprovide = registry.provide('netplay-room', 'chat', {
    id: 'example-social.chat',
    label: 'example chat',
    mount(element, context) {
      element.textContent = `chat for ${context.room.code}`;
      return () => { element.textContent = ''; };
    },
  });
  const element = { textContent: '' };
  const dispose = registry.mount('netplay-room', { chat: element }, { room: { code: 'room-0001' } });
  assert.equal(element.textContent, 'chat for room-0001');
  dispose();
  assert.equal(element.textContent, '');
  assert.throws(
    () => registry.provide('netplay-room', 'chat', { id: 'other.chat', mount() {} }),
    /slot-occupied|already provided/,
  );
  assert.throws(
    () => registry.provide('netplay-room', 'nope', { id: 'x', mount() {} }),
    /no slot nope/,
  );
  unprovide();
  assert.equal(registry.slotStates('netplay-room').find((s) => s.slot === 'chat').empty, true);
});

test('lobby: create, list open rooms, join player + spectator', () => {
  const lobby = new RoomLobby();
  assert.match(lobby.scopeLabel, /local\/direct/);
  const room = lobby.createRoom({
    name: 'fixture co-op', hostName: 'oz', pins: fixturePins(),
  });
  const open = lobby.openRooms();
  assert.equal(open.length, 1);
  assert.equal(open[0].code, room.code);
  assert.equal(open[0].playerSlots, '1/2');
  assert.equal(open[0].viewMode, 'single-shared-frame');

  const guest = lobby.joinRoom(room.code, { name: 'guest', role: 'player' });
  assert.deepEqual(guest.controlSurface, { readOnly: false, delayed: false });
  assert.throws(
    () => lobby.joinRoom(room.code, { name: 'third', role: 'player' }),
    /player slots full/,
  );
  const spectator = lobby.joinRoom(room.code, { name: 'watcher', role: 'spectator' });
  assert.deepEqual(spectator.controlSurface, { readOnly: true, delayed: true });
  lobby.endRoom(room.code);
  assert.equal(lobby.openRooms().length, 0);
});

test('mutator agreement gates start; pins render named rows', () => {
  const lobby = new RoomLobby();
  const pins = fixturePins(['poke-memory']);
  const room = lobby.createRoom({
    name: 'mutator room', hostName: 'oz', pins, mutators: ['poke-memory'],
  });
  lobby.joinRoom(room.code, { name: 'guest', role: 'player' });
  assert.equal(lobby.mutatorAgreement(room.code).complete, false);
  assert.throws(() => lobby.startRoom(room.code), /mutator agreement incomplete/);
  assert.equal(lobby.agreeMutators(room.code, 'oz', []), false);
  assert.equal(lobby.agreeMutators(room.code, 'oz', ['poke-memory']), true);
  lobby.agreeMutators(room.code, 'guest', ['poke-memory']);
  assert.equal(lobby.startRoom(room.code).state, 'running');

  const rows = pinRows(pins);
  const byLabel = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  assert.match(byLabel['rom hash'], /…$/);
  assert.equal(byLabel['mutators agreed'], 'poke-memory');
  assert.equal(byLabel.mode, 'rollback');
});

test('link room: spectator dual-screen custom logic, participant own screen + partner toggle', () => {
  const lobby = new RoomLobby();
  const room = lobby.createRoom({ name: 'trade room', hostName: 'oz', kind: 'link' });
  const spectatorView = roomViewMode(room, 'spectator');
  assert.equal(spectatorView.mode, 'dual-screen');
  assert.deepEqual(spectatorView.screens, ['endpoint-a', 'endpoint-b']);
  assert.match(spectatorView.customLogic, /both screens/);
  assert.deepEqual(spectatorView.controlSurface, { readOnly: true, delayed: true });

  const playerView = roomViewMode(room, 'player');
  assert.equal(playerView.mode, 'own-screen');
  assert.equal(playerView.partnerToggle, true);

  const watcher = lobby.joinRoom(room.code, { name: 'watcher', role: 'spectator' });
  assert.equal(watcher.viewMode, 'dual-screen');
  assert.equal(lobby.roomSummary(room).viewMode, 'dual-screen');
});

test('slot context is the side-channel contract: room, participants, viewer, pins', () => {
  const lobby = new RoomLobby();
  const room = lobby.createRoom({ name: 'ctx', hostName: 'oz', pins: fixturePins() });
  const context = lobby.slotContext(room.code, 'oz');
  assert.equal(context.room.code, room.code);
  assert.deepEqual(context.participants, [{ name: 'oz', role: 'player' }]);
  assert.deepEqual(context.viewer, { name: 'oz', role: 'player' });
  assert.ok(context.pins.romHash);
  assert.equal('chat' in context, false);
});

import { planSpectatorBranch, executeSpectatorBranch } from '../src/netplay-surface.js';
import { sha256Hex } from '../src/hash.js';

test('spectator branch: hash match forks locally, original untouched; no match refuses named, no transfer', () => {
  const lobby = new RoomLobby();
  const room = lobby.createRoom({ name: 'branch room', hostName: 'oz', pins: fixturePins() });
  lobby.joinRoom(room.code, { name: 'watcher', role: 'spectator' });

  // spectator machine at branch point
  const spectator = new Runtime(defaultRuntimeAssembly());
  spectator.loadMedia(FIXTURE_ROM_BYTES);
  for (let i = 0; i < 30; i += 1) spectator.step({});
  const snapshot = spectator.snapshot();
  const quantum = spectator.getState().quantumIndex;
  const hashAtBranch = spectator.stateHash();

  const refused = planSpectatorBranch({
    room, snapshot, quantum, localLibrary: [], title: 'fixture.ch8',
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'rom-not-in-library');
  assert.equal(refused.requiredHash, sha256Hex(FIXTURE_ROM_BYTES));
  assert.match(refused.message, /never transferred/);

  const plan = planSpectatorBranch({
    room,
    snapshot,
    quantum,
    localLibrary: [{ hash: sha256Hex(FIXTURE_ROM_BYTES), name: 'fixture.ch8', bytes: FIXTURE_ROM_BYTES }],
  });
  assert.equal(plan.ok, true);
  const fork = executeSpectatorBranch(plan, () => new Runtime(defaultRuntimeAssembly()));
  assert.equal(fork.stateHash(), hashAtBranch);
  // fork diverges with its own inputs; spectator original untouched
  for (let i = 0; i < 10; i += 1) fork.step({ 'key.4': true });
  assert.equal(spectator.stateHash(), hashAtBranch);
  assert.notEqual(fork.stateHash(), hashAtBranch);
});
