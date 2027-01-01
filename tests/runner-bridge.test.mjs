import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ADDRESSES, FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { resolveAtlasLayers } from '../src/atlas-layers.js';
import { sha256Hex } from '../src/hash.js';
import {
  AtlasRunner,
  assertCustodyClean,
  createRunnerClient,
  importRunnerExport,
} from '../src/runner-bridge.js';
import { createRunnerServer } from '../tools/atlas-runner.mjs';

const ROM_HASH = sha256Hex(FIXTURE_ROM_BYTES);
const press = (field, quanta) => Array.from({ length: quanta }, () => ({ [field]: 1 }));
const wait = (quanta) => Array.from({ length: quanta }, () => ({}));
const pressCycle = (field) => [...press(field, 3), ...wait(8)];

function makeClient() {
  const runner = new AtlasRunner({ coreId: 'corebump.chip8', romBytes: FIXTURE_ROM_BYTES });
  const wire = [];
  const client = createRunnerClient(async (message) => {
    wire.push(JSON.stringify(message));
    const reply = runner.handle(JSON.parse(JSON.stringify(message)));
    wire.push(JSON.stringify(reply));
    return reply;
  });
  return { runner, client, wire };
}

test('custody: rom/state payloads refused in either direction, snapshot ids allowed', () => {
  assert.throws(
    () => assertCustodyClean({ type: 'open', romBytes: [1, 2, 3] }),
    /custody-violation|never cross/,
  );
  assert.throws(
    () => assertCustodyClean({ nested: { state: { memory: 'AAAA' } } }),
    /never cross/,
  );
  assert.throws(
    () => assertCustodyClean({ blob: 'A'.repeat(300) }),
    /base64 byte payload/,
  );
  assert.throws(
    () => assertCustodyClean({ bytes: Array.from({ length: 600 }, () => 7) }),
    /byte array/,
  );
  // labeled exception + hash pins + plain suites stay legal.
  assertCustodyClean({ snapshotId: 'runner-snapshot-1', romHash: ROM_HASH });
  assertCustodyClean({ suitePlain: 'goal: move right\nroute:\n  press key.6 for 3 quanta' });
});

test('session: open pins core + rom hash, wrong pin refused by name', async () => {
  const { client } = makeClient();
  await assert.rejects(() => client.runSuite('goal: x\nroute:\n  wait 1 quanta'), /not open/);
  await assert.rejects(() => client.open('corebump.gameboy', ROM_HASH), /core-mismatch|holds core/);
  await assert.rejects(() => client.open('corebump.chip8', '0'.repeat(64)), /rom hash pin/);
  const opened = await client.open('corebump.chip8', ROM_HASH);
  assert.equal(opened.type, 'opened');
  assert.equal(opened.romHash, ROM_HASH);
});

test('loop: suite in, verdict out, differential finds the moved value, label + verify + export', async () => {
  const { client, wire } = makeClient();
  await client.open('corebump.chip8', ROM_HASH);

  // llm-side client writes a plain-language suite; runner executes.
  const verdictReply = await client.runSuite([
    'goal: sprite moves right',
    'core: corebump.chip8',
    `rom-hash: ${ROM_HASH}`,
    'budget: 200 quanta',
    'route:',
    '  press key.6 for 3 quanta',
    '  wait 20 quanta',
    'assert at end: machine registers[0] > 10',
  ].join('\n'));
  assert.equal(verdictReply.verdict.pass, true, JSON.stringify(verdictReply.verdict.failures));
  assert.equal(verdictReply.verdict.replay.kind, 'corebump.runner-replay-reference');

  // differential watching: baseline idles, variant presses right.
  const diff = await client.differential(wait(30), [...pressCycle('key.6'), ...wait(19)]);
  const moved = diff.candidates.find((candidate) => candidate.stateSchemaPath === 'registers[0]');
  assert.ok(moved, `registers[0] among candidates: ${JSON.stringify(diff.candidates)}`);
  assert.ok(moved.variantValue > moved.baselineValue);

  // label proposal lands unverified, proposal-only.
  const proposed = await client.proposeLabel({
    id: 'fixture.sprite-x',
    label: 'fixture sprite x position',
    machineAddress: FIXTURE_ADDRESSES.xStorage,
    stateSchemaPath: 'registers[0]',
    claim: 'x coordinate; key 6 moves it right by 2 per press cycle',
  });
  assert.equal(proposed.entry.verification.status, 'unverified');
  assert.equal(proposed.entry.provenance.sourceKind, 'llm-label');
  assert.equal(proposed.entry.provenance.detail.proposalOnly, true);

  // observe + poke verification runs runner-local.
  const verification = await client.verify({
    entryId: 'fixture.sprite-x',
    observeScript: [...pressCycle('key.6'), ...pressCycle('key.6'), ...wait(10)],
    expectedFinalValue: 14,
    pokeValue: 42,
  });
  assert.equal(verification.evidence.observe.pass, true, JSON.stringify(verification.evidence));
  assert.equal(verification.evidence.poke.pass, true);
  assert.equal(verification.status, 'observe-and-poke');

  // export imports into the layer stack; verified entry may bundle,
  // and the resolved atlas reads it with provenance.
  const exported = await client.exportPack();
  assert.equal(exported.pack.romHash, ROM_HASH);
  const registryLayer = importRunnerExport(exported.pack);
  const resolved = resolveAtlasLayers([registryLayer]);
  assert.equal(resolved.get('fixture.sprite-x').verification.status, 'observe-and-poke');
  const bundledLayer = importRunnerExport(exported.pack, { tier: 'bundled' });
  assert.equal(bundledLayer.tier, 'bundled');

  // nothing on the wire carried rom bytes in any encoding.
  const romBase64 = Buffer.from(FIXTURE_ROM_BYTES).toString('base64');
  for (const frame of wire) {
    assert.ok(!frame.includes(romBase64), 'rom base64 never crosses');
    assert.ok(!frame.includes('"romBytes"'), 'romBytes key never crosses');
  }
});

test('unverified export cannot launder into bundled', async () => {
  const { client } = makeClient();
  await client.open('corebump.chip8', ROM_HASH);
  await client.proposeLabel({
    id: 'fixture.guess',
    label: 'unverified guess',
    stateSchemaPath: 'registers[1]',
  });
  const exported = await client.exportPack();
  assert.throws(() => importRunnerExport(exported.pack, { tier: 'bundled' }), /bundled requires observe \+ poke/);
  const registryLayer = importRunnerExport(exported.pack);
  assert.equal(registryLayer.entries[0].verification.status, 'unverified');
});

test('snapshot ids resolve runner-locally as suite seeds', async () => {
  const { client } = makeClient();
  await client.open('corebump.chip8', ROM_HASH);
  const snap = await client.snapshot([...pressCycle('key.6'), ...wait(10)], 'after one right press');
  assert.match(snap.snapshotId, /^runner-snapshot-/);
  assert.ok(snap.stateHash);
  const verdictReply = await client.runSuite([
    'goal: seeded sprite already moved',
    'core: corebump.chip8',
    `seed-snapshot: ${snap.snapshotId}`,
    'budget: 50 quanta',
    'route:',
    '  wait 5 quanta',
    'assert at end: machine registers[0] == 12',
  ].join('\n'));
  assert.equal(verdictReply.verdict.pass, true, JSON.stringify(verdictReply.verdict.failures));
  await assert.rejects(
    () => client.runSuite('goal: bad seed\nseed-snapshot: runner-snapshot-99\nroute:\n  wait 1 quanta'),
    /snapshot id not held/,
  );
});

test('http + ws transports: pairing token gates, protocol identical', async () => {
  const runner = new AtlasRunner({ coreId: 'corebump.chip8', romBytes: FIXTURE_ROM_BYTES });
  const server = createRunnerServer({ runner, token: 'test-pairing-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
    assert.equal(health.romHash, ROM_HASH);

    const unauthorized = await fetch(`http://127.0.0.1:${port}/message`, {
      method: 'POST',
      body: JSON.stringify({ type: 'open', coreId: 'corebump.chip8', romHash: ROM_HASH }),
    });
    assert.equal(unauthorized.status, 401);

    const client = createRunnerClient(async (message) => {
      const response = await fetch(`http://127.0.0.1:${port}/message`, {
        method: 'POST',
        headers: { 'x-corebump-pairing': 'test-pairing-token', 'content-type': 'application/json' },
        body: JSON.stringify(message),
      });
      return response.json();
    });
    const opened = await client.open('corebump.chip8', ROM_HASH);
    assert.equal(opened.type, 'opened');

    // websocket carries the same json protocol.
    const wsReply = await new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=test-pairing-token`);
      socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'export' })));
      socket.addEventListener('message', (event) => {
        socket.close();
        resolve(JSON.parse(event.data));
      });
      socket.addEventListener('error', reject);
    });
    assert.equal(wsReply.type, 'atlas-export');
    assert.equal(wsReply.pack.romHash, ROM_HASH);
  } finally {
    server.close();
  }
});
