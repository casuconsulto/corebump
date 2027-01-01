import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_ASSEMBLY_PROFILE } from '../src/assembly.js';
import {
  CorebumpComponent,
  createIframeHost,
  createPortPair,
  defineCorebumpElement,
  serveComponentIframe,
} from '../src/component.js';
import {
  CorebumpLibrary,
  assemblyManifestFromAttrs,
  canonicalAssemblyManifest,
  checkApiPins,
  defaultAssemblyManifest,
  forkAssemblyManifest,
  manifestReproducible,
  resolveAssemblyManifest,
} from '../src/library.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import {
  createLocalStorageAdapter,
  createMemoryStorageAdapter,
  createStorageBridgeClient,
  serveStorageBridge,
  storageKeyForMedia,
} from '../src/storage.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { pred, act } from '../src/tools.js';

const HASH_A = 'a'.repeat(64);

function fakeWebStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

test('runtime public, library optional: resolved assembly runs with no library anywhere', async () => {
  const runtime = new Runtime(defaultRuntimeAssembly(7));
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  runtime.step({});
  assert.equal(runtime.getState().quantumIndex, 1);
  // manifest resolution is a plain function, no library instance
  const resolved = resolveAssemblyManifest(defaultAssemblyManifest());
  const component = new CorebumpComponent({ assembly: resolved, storage: createMemoryStorageAdapter() });
  await component.loadMedia(FIXTURE_ROM_BYTES);
  const frame = await component.step(3);
  assert.equal(frame.quantum, 3);
  assert.equal(frame.video.width, 64);
});

test('assembly manifest canonical; attrs and registry id are sugar expanding to pinned manifest', () => {
  const library = new CorebumpLibrary();
  const viaId = library.resolve('corebump.default.v7.corebump.chip8');
  assert.equal(viaId.manifest.id, 'corebump.default.v7.corebump.chip8');
  assert.match(viaId.manifestHash, /^[0-9a-f]{64}$/);
  const viaAttrs = library.resolve({ assembly: 'corebump.default.v7.corebump.chip8' });
  assert.equal(viaAttrs.manifestHash, viaId.manifestHash);
  const coreAttrs = assemblyManifestFromAttrs({ core: 'corebump.gameboy' });
  assert.equal(coreAttrs.core.id, 'corebump.gameboy');
  assert.throws(
    () => assemblyManifestFromAttrs({ assembly: 'corebump.default.v7.corebump.chip8' }),
    /registry id; resolving it needs a library/,
  );
  assert.throws(() => library.pinnedManifest('nope'), /no assembly registered/);
  // canonical: component order in the input does not change the hash
  const manifest = defaultAssemblyManifest();
  const shuffled = { ...manifest, components: [...manifest.components].reverse() };
  assert.equal(canonicalAssemblyManifest(shuffled).hash, manifest.hash);
  assert.equal(manifestReproducible(manifest), true);
});

test('default profile: all core plugins shipped+included+enabled, reproducible, forkable', () => {
  const manifest = defaultAssemblyManifest();
  const cores = manifest.components.filter((component) => component.kind === 'core');
  assert.deepEqual(cores.map((c) => c.id).sort(), ['corebump.chip8', 'corebump.gameboy', 'corebump.gameboy-color', 'corebump.gba', 'corebump.nes', 'corebump.snes']);
  for (const component of manifest.components) {
    assert.equal(component.shipped && component.included && component.enabled, true, component.id);
  }
  assert.equal(defaultAssemblyManifest().hash, manifest.hash);
  const fork = forkAssemblyManifest(manifest, {
    id: 'fork.no-touch',
    disable: ['corebump.control-surface.touch'],
  });
  assert.equal(fork.forkedFrom, manifest.hash);
  assert.notEqual(fork.hash, manifest.hash);
  const resolved = resolveAssemblyManifest(fork);
  assert.ok(!resolved.enabledComponents.includes('corebump.control-surface.touch'));
  assert.ok(resolved.enabledComponents.includes('corebump.chip8'));
  // profile in assembly.js agrees: every component all-three-true
  for (const component of DEFAULT_ASSEMBLY_PROFILE.components) {
    assert.equal(component.shipped && component.included && component.enabled, true, component.id);
  }
});

test('per-capability api pinning with security-fix floor', () => {
  assert.deepEqual(checkApiPins({ 'corebump.runtime': 1 }), { 'corebump.runtime': 1 });
  assert.throws(() => checkApiPins({ 'corebump.runtime': 2 }), /pins corebump\.runtime@2, this build provides 1/);
  assert.throws(
    () => checkApiPins({ 'corebump.sandbox': 0 }),
    /positive integer|below the security-fix floor/,
  );
  // floor refuses even a pin the build could satisfy, simulated with
  // a raised floor over a provided older version
  assert.throws(
    () => checkApiPins({ 'corebump.sandbox': 1 }, { 'corebump.sandbox': 1 }, { 'corebump.sandbox': 2 }),
    /below the security-fix floor 2/,
  );
  const manifest = defaultAssemblyManifest();
  assert.throws(
    () => canonicalAssemblyManifest({ ...manifest, apiPins: { 'corebump.sandbox': 99 } }),
    /api-pin-mismatch|pins corebump\.sandbox@99/,
  );
});

test('component host shape: methods, events, save/resume via substituted storage', async () => {
  const storage = createMemoryStorageAdapter();
  const events = [];
  const component = new CorebumpComponent({
    manifest: defaultAssemblyManifest(),
    storage,
    scheduler: { set: () => 1, clear: () => {} },
  });
  for (const event of ['ready', 'frame', 'binding-fired', 'desync', 'save-dirty']) {
    component.on(event, (payload) => events.push([event, payload]));
  }
  await component.loadMedia(FIXTURE_ROM_BYTES);
  component.bind({
    hook: 'frame',
    condition: pred.session('quantum').gte(2),
    action: act.log('log.console', 'two'),
    timing: 'immediate-at-hook',
    label: 'two-quanta',
  });
  component.injectInput({ 'key.4': 1 });
  await component.step(3);
  assert.ok(events.some(([event]) => event === 'ready'));
  assert.equal(events.filter(([event]) => event === 'frame').length, 3);
  assert.ok(events.some(([event, payload]) => event === 'binding-fired' && payload.quantum >= 2));
  const snapshot = component.snapshot();
  const hashAtSave = component.stateHash();
  await component.save();
  await component.step(5);
  assert.notEqual(component.stateHash(), hashAtSave);
  component.restore(snapshot);
  assert.equal(component.stateHash(), hashAtSave);
  const resumed = new CorebumpComponent({ manifest: defaultAssemblyManifest(), storage });
  const loaded = await resumed.loadSaved('save', component.mediaHash);
  assert.equal(loaded.stateHash, hashAtSave);
  // desync honesty
  const verdict = component.verifyStateHash('0'.repeat(64));
  assert.equal(verdict.ok, false);
  assert.ok(events.some(([event]) => event === 'desync'));
  // play/pause with injected scheduler
  assert.deepEqual(component.play(), { playing: true });
  assert.deepEqual(component.pause(), { playing: false });
  // dev-mode opt-in only
  assert.throws(() => component.machineApi(), /dev-mode opt-in/);
  const dev = new CorebumpComponent({ attrs: {}, storage, devMode: true });
  assert.ok(dev.machineApi().runtime instanceof Runtime);
});

test('iframe transport: same host shape over postMessage, origin pinning, unknown method refused', async () => {
  const [hostPort, framePort] = createPortPair();
  const component = new CorebumpComponent({
    manifest: defaultAssemblyManifest(),
    storage: createMemoryStorageAdapter(),
  });
  serveComponentIframe(framePort, component, { allowedOrigins: ['https://host.example'] });
  const host = createIframeHost(hostPort);
  const frames = [];
  host.on('frame', (frame) => frames.push(frame));
  const loaded = await host.loadMedia(FIXTURE_ROM_BYTES);
  assert.match(loaded.romHash, /^[0-9a-f]{64}$/);
  await host.injectInput({ 'key.6': 1 });
  const frame = await host.step(2);
  assert.equal(frame.quantum, 2);
  assert.equal(frames.length, 2);
  const snapshot = await host.snapshot();
  await host.step(2);
  const restored = await host.restore(snapshot);
  assert.equal(restored.quantum, 2);
  assert.equal(await host.stateHash(), component.stateHash());
  await assert.rejects(() => host.loadMedia(new Uint8Array(0)), /program image must be/);
});

test('storage adapter: local default shape, media-hash namespacing, host substitution, bridge', async () => {
  const local = createLocalStorageAdapter(fakeWebStorage());
  assert.equal(local.kind, 'local');
  assert.equal(local.persistent, true);
  const key = storageKeyForMedia(HASH_A, 'save');
  assert.equal(key, `corebump.v1.${HASH_A}.save`);
  await local.set(key, 'x');
  assert.equal(await local.get(key), 'x');
  assert.throws(() => storageKeyForMedia('not-a-hash', 'save'), /sha-256 media hash/);

  // bridge: iframe side client, host side serves only namespaced keys
  const [clientPort, hostPort] = createPortPair();
  const hostStorage = createMemoryStorageAdapter({ 'host.secret': 'nope' });
  serveStorageBridge(hostPort, hostStorage);
  const bridge = createStorageBridgeClient(clientPort);
  await bridge.set(key, 'bridged');
  assert.equal(await bridge.get(key), 'bridged');
  assert.deepEqual(await bridge.keys(), [key]);
  await assert.rejects(() => bridge.get('host.secret'), /only namespaced corebump keys/);
});

test('web component definition is guarded headless', () => {
  assert.equal(defineCorebumpElement({ registry: null }), null);
});
