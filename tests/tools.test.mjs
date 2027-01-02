import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_INPUT_SCRIPT } from '../fixtures/input-script.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import {
  ToolSession, act, conditionReads, createDevConsole, declarativeForm,
  evaluateCondition, isTranslatable, pred,
} from '../src/tools.js';

function fixtureSession(options = {}) {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  return new ToolSession(runtime, { atlasPack: FIXTURE_ATLAS_PACK, ...options });
}

function stepScript(session, count) {
  let frame = null;
  for (let index = 0; index < count; index += 1) {
    frame = session.step(FIXTURE_INPUT_SCRIPT[index % FIXTURE_INPUT_SCRIPT.length]);
  }
  return frame;
}

test('predicate builder compiles to immutable declarative ast with declared reads', () => {
  const condition = pred.all(
    pred.machine('registers[0]').gte(20),
    pred.not(pred.atlas('fixture.key-counter').eq(0)),
    pred.session('quantum').lt(100),
  );
  assert.equal(isTranslatable(condition), true);
  assert.deepEqual(conditionReads(condition).sort(), [
    'atlas.fixture.key-counter', 'machine.registers[0]', 'session.quantum',
  ]);
  assert.throws(() => { condition.children.push(pred.always()); }, TypeError);
  assert.deepEqual(declarativeForm(condition), JSON.parse(JSON.stringify(condition)));
});

test('js escape hatch is labeled untranslatable with declared reads, never faked', () => {
  const condition = pred.js(({ read }) => read('machine.registers[0]') > 5, {
    label: 'x past five', reads: ['machine.registers[0]'],
  });
  assert.equal(isTranslatable(condition), false);
  assert.equal(declarativeForm(condition), null);
  assert.equal(isTranslatable(pred.all(condition, pred.always())), false);
  assert.throws(() => pred.js(() => true, { reads: ['registers[0]'] }), /namespaced/);
});

test('conditions evaluate over machine, atlas, and session namespaces', () => {
  const session = fixtureSession();
  stepScript(session, 30);
  const context = session.context(null);
  assert.equal(evaluateCondition(pred.session('quantum').eq(30), context), true);
  assert.equal(evaluateCondition(pred.machine('registers[0]').gte(0), context), true);
  assert.equal(
    evaluateCondition(pred.atlas('fixture.sprite-x').eq(context.atlasValues['fixture.sprite-x']), context),
    true,
  );
  assert.equal(evaluateCondition(pred.any(pred.never(), pred.always()), context), true);
  assert.throws(
    () => evaluateCondition(pred.atlas('nope').eq(1), context),
    /no atlas value/,
  );
});

test('registries are immutable and bindings validate hook, timing, permissions', () => {
  const session = fixtureSession();
  session.defineCondition('x-big', { label: 'x big', condition: pred.machine('registers[0]').gt(30) });
  assert.throws(
    () => session.defineCondition('x-big', { label: 'again', condition: pred.always() }),
    /immutable/,
  );
  assert.throws(() => session.bind({ hook: 'nope', action: act.pause() }), /no hook/);
  assert.throws(
    () => session.bind({ condition: 'missing', action: act.pause() }),
    /no condition/,
  );
  // mutating immediate-at-hook refused: not replayable
  assert.throws(
    () => session.bind({ action: act.pokeRegister(0, 1), timing: 'immediate-at-hook' }),
    /not replayable/,
  );
  // log sink default-deny
  assert.throws(
    () => session.bind({ action: act.log('log.stream', 'hi') }),
    /default-deny/,
  );
  const binding = session.bind({ condition: 'x-big', action: act.pause(), label: 'watch x' });
  assert.equal(binding.determinism, 'deterministic');
  assert.deepEqual([...binding.reads], ['machine.registers[0]']);
});

test('instruction hook and finer stepping are cooperative-only, refused labeled', () => {
  const session = fixtureSession();
  assert.throws(
    () => session.bind({ hook: 'instruction', action: act.pause() }),
    /cooperative-only.*hook\.instruction/,
  );
  assert.throws(() => session.stepFiner('instruction'), /cooperative-only.*quantum step is the mandatory/);
});

test('breakpoint pauses and surfaces; resume continues', () => {
  const session = fixtureSession();
  session.breakpoint(pred.session('quantum').gte(5), { label: 'at five' });
  stepScript(session, 10);
  assert.equal(session.paused, true);
  assert.equal(session.surfaced.length, 1);
  assert.equal(session.surfaced[0].label, 'at five');
  assert.equal(session.step({}), null);
  session.unbind([...session.bindings.keys()][0]);
  session.resume();
  assert.notEqual(session.step({}), null);
});

test('mutating action fired on frame applies at next quantum boundary, recorded', () => {
  const session = fixtureSession();
  session.bind({
    hook: 'frame',
    condition: pred.session('quantum').eq(3),
    action: act.pokeRegister(5, 0xab),
    label: 'poke at three',
  });
  stepScript(session, 3);
  assert.notEqual(session.runtime.getState().registers[5], 0xab);
  session.step({});
  assert.equal(session.runtime.getState().registers[5], 0xab);
  const mutators = session.runtime.eventLog.filter((event) => event.type === 'mutator');
  assert.equal(mutators.length, 1);
  assert.equal(mutators[0].quantum, 3);
  // replay from rom + header + event log is bit-exact with the poke
  const exported = session.runtime.exportSession();
  const replayed = Runtime.replay({
    rom: FIXTURE_ROM_BYTES, header: exported.header, events: exported.events,
  });
  assert.equal(replayed.finalStateHash, exported.finalStateHash);
});

test('poke is frictionless, recorded ephemeral, promotable to binding', () => {
  const session = fixtureSession();
  stepScript(session, 5);
  const event = session.pokeAtlas('fixture.sprite-x', 42);
  assert.equal(event.ephemeral, true);
  assert.equal(session.runtime.getState().registers[0], 42);
  assert.equal(event.proof.landed, true);
  assert.equal(event.proof.after, 42);
  assert.match(event.proof.note, /overwrote\/cached/);
  const binding = session.promotePoke(event.id, { label: 'keep x at 42' });
  assert.equal(binding.action.kind, 'poke-register');
  session.pokeRegister(0, 7);
  session.step({});
  assert.equal(session.runtime.getState().registers[0], 42);
  assert.throws(() => session.pokeAtlas('nope', 1), /no atlas entry/);
});

test('log sinks: structured entries, permissions, configured writers', () => {
  const fileEntries = [];
  const streamEntries = [];
  const session = fixtureSession({
    permissions: ['log.console', 'log.file', 'log.stream'],
    sinks: { 'log.file': fileEntries, 'log.stream': (entry) => streamEntries.push(entry) },
  });
  session.bind({
    hook: 'frame',
    condition: pred.session('quantum').eq(2),
    action: act.log('log.file', 'reached two', { note: 'structured' }),
    timing: 'immediate-at-hook',
  });
  stepScript(session, 3);
  assert.equal(fileEntries.length, 1);
  assert.deepEqual(
    { quantum: fileEntries[0].quantum, sink: fileEntries[0].sink, message: fileEntries[0].message },
    { quantum: 2, sink: 'log.file', message: 'reached two' },
  );
  session.emitLog('log.console', 'hello console');
  session.emitLog('log.stream', 'hello stream');
  assert.equal(session.sinks['log.console'].length, 1);
  assert.equal(streamEntries.length, 1);
  const denied = fixtureSession();
  assert.throws(() => denied.emitLog('log.file', 'x'), /default-deny/);
  const unconfigured = fixtureSession({ permissions: ['log.file'] });
  assert.throws(() => unconfigured.emitLog('log.file', 'x'), /no writer configured/);
});

test('js action effects are declared and enforced', () => {
  const session = fixtureSession();
  assert.throws(() => act.js(() => {}, { effects: ['machine.explode'] }), /unknown declared effect/);
  session.bind({
    condition: pred.session('quantum').eq(1),
    action: act.js((api) => api.pokeMemory(0x300, 9), { effects: ['session.pause'] }),
  });
  stepScript(session, 1);
  assert.throws(() => session.step({}), /without declaring/);
});

test('watchpoint fires on change only', () => {
  const session = fixtureSession({ permissions: ['log.console'] });
  const logs = [];
  session.bind({
    hook: 'watchpoint',
    condition: pred.machine('registers[0]').changed(),
    action: act.js((api) => api.log('log.console', 'counter changed'), { effects: ['log.console'] }),
    timing: 'immediate-at-hook',
  });
  stepScript(session, 120);
  logs.push(...session.sinks['log.console']);
  assert.ok(logs.length >= 1);
  assert.ok(logs.length < 120);
});

test('trace is merged event log filtered', () => {
  const session = fixtureSession();
  session.pokeRegister(1, 3);
  stepScript(session, 4);
  const all = session.trace();
  assert.ok(all.some((event) => event.source === 'runtime' && event.type === 'input'));
  assert.ok(all.some((event) => event.source === 'tool' && event.type === 'poke'));
  const pokes = session.trace({ types: ['poke', 'mutator'] });
  assert.equal(pokes.length, 2);
  const ranged = session.trace({ source: 'runtime', fromQuantum: 2, toQuantum: 3 });
  assert.ok(ranged.every((event) => event.quantum >= 2 && event.quantum <= 3));
});

test('rewind is checkpoint + replay, hash-equal to first arrival', () => {
  const session = fixtureSession({ checkpointInterval: 10 });
  const hashes = new Map();
  for (let index = 0; index < 35; index += 1) {
    session.step(FIXTURE_INPUT_SCRIPT[index]);
    hashes.set(session.quantum(), session.runtime.stateHash());
  }
  const result = session.rewind(23);
  assert.equal(result.fromCheckpoint, 20);
  assert.equal(session.quantum(), 23);
  assert.equal(session.runtime.stateHash(), hashes.get(23));
  assert.equal(session.paused, true);
  session.resume();
  session.step(FIXTURE_INPUT_SCRIPT[23]);
  assert.equal(session.runtime.stateHash(), hashes.get(24));
  assert.throws(() => session.rewind(999), /cannot rewind/);
});

test('branch forks the log; original untouched, fork diverges independently', () => {
  const session = fixtureSession();
  stepScript(session, 20);
  const originalHash = session.runtime.stateHash();
  const fork = session.branch(10);
  assert.equal(fork.quantum(), 10);
  fork.pokeRegister(0, 99);
  fork.step({});
  assert.equal(session.quantum(), 20);
  assert.equal(session.runtime.stateHash(), originalHash);
  assert.notEqual(fork.runtime.stateHash(), session.runtime.stateHash());
  assert.throws(() => session.branch(21), /cannot branch/);
});

test('dev console: repl machine api, overlay definitions, registry pane, export', () => {
  const session = fixtureSession();
  session.defineCondition('x-big', { label: 'x big', condition: pred.machine('registers[0]').gt(30) });
  const devConsole = createDevConsole(session);
  stepScript(session, 3);
  assert.equal(devConsole.evalLine('machine.quantum').value, 3);
  assert.equal(devConsole.evalLine('machine.pokeRegister(4, 17).type').value, 'poke');
  assert.equal(session.runtime.getState().registers[4], 17);
  assert.equal(devConsole.evalLine('nope(').ok, false);
  devConsole.evalLine("define('counter-done', 'counter done', pred.atlas('fixture.key-counter').gte(10))");
  assert.ok(session.overlay.has('counter-done'));
  const pane = devConsole.registryPane();
  assert.ok(pane.some((row) => row.kind === 'hook' && row.name === 'quantum-boundary'));
  assert.ok(pane.some((row) => row.kind === 'condition' && row.name === 'counter-done' && row.overlay));
  assert.ok(pane.every((row) => typeof row.snippet === 'string'));
  // snippet from the pane is valid repl dsl, one substrate
  const snippet = pane.find((row) => row.name === 'x-big').snippet;
  assert.equal(devConsole.evalLine(snippet).ok, true);
  const module = devConsole.evalLine('exportModule()').value;
  assert.equal(module.kind, 'corebump.predicate-module');
  assert.equal(module.entries['counter-done'].translatable, true);
  assert.deepEqual(module.entries['x-big'].reads, ['machine.registers[0]']);
});

test('predicate module round-trips; js entries export labeled, import refused', () => {
  const session = fixtureSession();
  session.defineCondition('declarative-one', {
    label: 'd', condition: pred.machine('registers[1]').eq(2),
  });
  session.defineCondition('js-one', {
    label: 'j',
    condition: pred.js(({ read }) => read('session.quantum') > 1, { reads: ['session.quantum'] }),
  });
  const module = session.exportPredicateModule();
  assert.equal(module.entries['js-one'].translatable, false);
  assert.equal(module.entries['js-one'].declarative, null);
  assert.match(module.entries['js-one'].note, /untranslatable/);
  const other = fixtureSession();
  assert.throws(() => other.importPredicateModule(module), /untranslatable/);
  delete module.entries['js-one'];
  assert.deepEqual(other.importPredicateModule(module), ['declarative-one']);
  assert.ok(other.overlay.has('declarative-one'));
});

test('step with no bindings never encodes full state (audio underrun regression)', () => {
  const session = fixtureSession();
  let encodes = 0;
  const original = session.runtime.getState.bind(session.runtime);
  session.runtime.getState = () => { encodes += 1; return original(); };
  stepScript(session, 30);
  assert.equal(encodes, 0);
  assert.equal(session.quantum(), 30);
  session.bind({
    hook: 'frame',
    condition: pred.machine('quantumIndex').gte(31),
    action: act.pause(),
  });
  stepScript(session, 5);
  assert.ok(encodes > 0);
});
