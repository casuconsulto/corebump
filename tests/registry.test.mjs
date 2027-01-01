import assert from 'node:assert/strict';
import test from 'node:test';

import { CorebumpComponent } from '../src/component.js';
import {
  GOVERNANCE_RULES,
  MAINTAINER_COUNCIL,
  assertJurisdiction,
  decideAppeal,
  precedentBinds,
  precedentStrength,
} from '../src/governance.js';
import { defaultAssemblyManifest, resolveAssemblyManifest } from '../src/library.js';
import { PluginRegistry } from '../src/registry.js';
import {
  createPluginFacade,
  grantsFromAssembly,
  hostCapabilitiesFromComponent,
  validatePermissionDeclaration,
} from '../src/sandbox.js';
import { createMemoryStorageAdapter } from '../src/storage.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';

function submission(overrides = {}) {
  return {
    id: 'example.plugin',
    kind: 'plugin',
    version: 1,
    contentHash: 'b'.repeat(64),
    permissions: { declared: ['memory.read'] },
    networkHosts: [],
    apiPins: { 'corebump.sandbox': 1 },
    provenance: { regime: 'self-attested' },
    license: 'mpl-2.0',
    ...overrides,
  };
}

test('registry: lists immediately unreviewed, no queue delay', () => {
  const registry = new PluginRegistry();
  const view = registry.submit(submission());
  assert.equal(view.state, 'unreviewed');
  assert.equal(view.label, 'unreviewed');
  assert.deepEqual(registry.listed().map((entry) => entry.id), ['example.plugin']);
});

test('registry: scary combos and permission escalation hold for manual review', () => {
  const registry = new PluginRegistry();
  const scary = registry.submit(submission({
    id: 'example.scary',
    permissions: { declared: ['rom.export', 'network'] },
    networkHosts: ['example.com'],
  }));
  assert.equal(scary.state, 'held');
  assert.ok(scary.flags.some((flag) => /exfiltrate/.test(flag.reason)));
  assert.equal(registry.listed().length, 0);

  registry.submit(submission());
  const escalated = registry.submit(submission({
    version: 2,
    permissions: { declared: ['memory.read', 'memory.write'] },
  }));
  assert.equal(escalated.state, 'held');
  assert.ok(escalated.flags.some((flag) => /escalation/.test(flag.reason)));
  // human releases / approves; rules and llm cannot
  assert.throws(
    () => registry.decide('example.plugin', 2, { actor: 'llm-triage', decision: 'approve' }),
    /human/,
  );
  const approved = registry.decide('example.plugin', 2, { actor: 'oz', decision: 'approve' });
  assert.equal(approved.state, 'approved');
});

test('registry: llm triage flags only, high severity holds, approval ignored', async () => {
  const registry = new PluginRegistry({
    triage: async () => ({
      approve: true,
      flags: [{ severity: 'high', reason: 'looks like a rom dumper' }],
    }),
  });
  registry.submit(submission());
  const view = await registry.runTriage('example.plugin', 1);
  assert.equal(view.state, 'held');
  assert.notEqual(view.state, 'approved');
  const log = registry.log.exportPublicLog();
  assert.ok(log.decisions.some((entry) => /attempted approval; ignored/.test(entry.note ?? '')));

  const calm = new PluginRegistry({ triage: async () => [{ severity: 'low', reason: 'fine' }] });
  calm.submit(submission());
  const calmView = await calm.runTriage('example.plugin', 1);
  assert.equal(calmView.state, 'unreviewed'); // flags recorded, still not approved
});

test('registry: declaration gates refuse by name (unknown permission, hosts, api floor)', () => {
  const registry = new PluginRegistry();
  assert.throws(
    () => registry.submit(submission({ permissions: { declared: ['root'] } })),
    /unknown plugin permission/,
  );
  assert.throws(
    () => registry.submit(submission({ permissions: { declared: ['network'] } })),
    /declared hosts/,
  );
  assert.throws(
    () => registry.submit(submission({ apiPins: { 'corebump.sandbox': 99 } })),
    /pins corebump\.sandbox@99/,
  );
  assert.throws(
    () => validatePermissionDeclaration(['network'], ['https://example.com/path']),
    /bare host/,
  );
});

test('sandbox: default-deny facade, rom.read separate from rom.export, declared hosts only', async () => {
  const component = new CorebumpComponent({
    manifest: defaultAssemblyManifest(),
    storage: createMemoryStorageAdapter(),
  });
  await component.loadMedia(FIXTURE_ROM_BYTES);
  const host = hostCapabilitiesFromComponent(component, {
    fetchImpl: async (url) => ({ ok: true, url }),
    saveFileImpl: async (name) => ({ saved: name }),
  });
  const facade = createPluginFacade({
    pluginId: 'example.plugin',
    declared: ['rom.read', 'network', 'input.inject'],
    granted: ['rom.read', 'network'],
    networkHosts: ['example.com'],
    host,
  });
  assert.equal(facade.rom.inspect().size, FIXTURE_ROM_BYTES.length);
  assert.equal(facade.rom.readByte(0), FIXTURE_ROM_BYTES[0]);
  assert.throws(() => facade.rom.export(), /rom\.export.*default-deny/);
  assert.throws(() => facade.memory.write(0x200, 1), /memory\.write/);
  assert.throws(() => facade.input.inject({ 'key.4': 1 }), /input\.inject/);
  await assert.rejects(() => facade.files.save('x', 'y'), /files\.save/);
  const response = await facade.network.fetch('https://example.com/data');
  assert.equal(response.ok, true);
  await assert.rejects(
    () => facade.network.fetch('https://evil.example/data'),
    /declared hosts/,
  );
  assert.ok(facade.attempts.some((attempt) => attempt.permission === 'rom.export' && !attempt.allowed));
  // grants cannot exceed declaration
  assert.throws(
    () => createPluginFacade({
      pluginId: 'x', declared: [], granted: ['storage'], host,
    }),
    /did not declare/,
  );
});

test('sandbox: granted memory.write pokes through recorded mutator; storage namespaced', async () => {
  const component = new CorebumpComponent({
    manifest: defaultAssemblyManifest(),
    storage: createMemoryStorageAdapter(),
  });
  await component.loadMedia(FIXTURE_ROM_BYTES);
  const facade = createPluginFacade({
    pluginId: 'example.writer',
    declared: ['memory.read', 'memory.write', 'storage'],
    granted: ['memory.read', 'memory.write', 'storage'],
    host: hostCapabilitiesFromComponent(component),
  });
  facade.memory.write(0x300, 42);
  assert.equal(facade.memory.read(0x300), 42);
  assert.ok(component.runtime.eventLog.some((event) => event.type === 'mutator'));
  await facade.storage.set('note', 'hi');
  assert.equal(await facade.storage.get('note'), 'hi');
  const keys = await component.storage.keys();
  assert.ok(keys.every((key) => key.startsWith(`corebump.v1.${component.mediaHash}.`)));
});

test('first-party same public api: grants are exactly manifest-declared permissions', () => {
  const resolved = resolveAssemblyManifest(defaultAssemblyManifest());
  assert.deepEqual(grantsFromAssembly(resolved, 'corebump.component'), ['storage']);
  assert.deepEqual(grantsFromAssembly(resolved, 'corebump.chip8'), []);
  assert.throws(() => grantsFromAssembly(resolved, 'corebump.nope'), /no enabled component/);
});

test('governance: rules published, council, precedent by evidence, public log, jurisdiction', () => {
  assert.deepEqual([...MAINTAINER_COUNCIL], ['oz', 'tacitus']);
  assert.ok(GOVERNANCE_RULES.length >= 8);
  const registry = new PluginRegistry();
  registry.submit(submission());
  const binding = decideAppeal(registry.log, {
    subject: 'example.plugin@1',
    appellant: 'example-author',
    decider: 'oz',
    decision: 'listing stands',
    evidence: { reproducible: true, artifact: 'scenario:example.plugin/repro-1' },
  });
  assert.equal(binding.precedent, 'binding');
  assert.equal(precedentBinds(binding.entry, { rule: 'appeal.precedent' }), true);
  assert.equal(precedentBinds(binding.entry, { rule: 'appeal.precedent', distinguished: true }), false);
  const persuasive = decideAppeal(registry.log, {
    subject: 'example.other@1',
    appellant: 'someone',
    decider: 'tacitus',
    decision: 'held',
    evidence: null,
  });
  assert.equal(persuasive.precedent, 'persuasive');
  assert.equal(precedentStrength(persuasive.entry), 'persuasive');
  assert.throws(
    () => decideAppeal(registry.log, {
      subject: 'x', appellant: 'y', decider: 'random-human', decision: 'approve',
    }),
    /maintainer council/,
  );
  const publicLog = registry.log.exportPublicLog();
  assert.equal(publicLog.jurisdiction, 'corebump.canonical-registry');
  assert.ok(publicLog.decisions.length >= 3);
  assert.ok(publicLog.rules.some((rule) => rule.id === 'triage.flags-only'));
  assert.throws(() => assertJurisdiction('some.fork'), /another jurisdiction/);
});
