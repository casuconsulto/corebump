import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRawSequence, createTimingProfile, expandSequence,
  createEventRegistry, evaluateEventTransition, procedure,
  runProcedure, exportProcedures,
} from '../src/input-procedures.js';
import { pred } from '../src/tools.js';

// synthetic host: atlas value `screen` flips menu->game 10 quanta
// after `a` is pressed; `x` position moves on direction presses.
function syntheticHost() {
  let quantum = 0;
  let screen = 'menu';
  let flipAt = null;
  let x = 0;
  const pressed = [];
  const advance = (quanta) => {
    for (let i = 0; i < quanta; i += 1) {
      quantum += 1;
      if (flipAt !== null && quantum >= flipAt) screen = 'game';
    }
  };
  return {
    pressed,
    quantum: () => quantum,
    press(fields, quanta) {
      pressed.push({ fields: [...fields], quanta });
      if (fields.includes('a') && flipAt === null) flipAt = quantum + 10;
      if (fields.includes('left')) x -= 1;
      if (fields.includes('right')) x += 1;
      advance(quanta);
    },
    idle(quanta) { advance(quanta); },
    context: () => ({
      machineState: {}, atlasValues: { screen, x }, session: { quantum },
    }),
  };
}

test('raw sequence parses repeats, chords, waits; undeclared refused', () => {
  const tokens = parseRawSequence('up up leftx3 a+b wait:12', {
    declaredFields: ['up', 'left', 'a', 'b'],
  });
  assert.deepEqual(tokens.map((t) => t.kind),
    ['press', 'press', 'press', 'press', 'press', 'press', 'wait']);
  assert.deepEqual(tokens[5].fields, ['a', 'b']);
  assert.equal(tokens[6].quanta, 12);
  assert.throws(() => parseRawSequence('start', { declaredFields: ['a'] }),
    /not declared/);
  assert.throws(() => parseRawSequence('up!!'), /unparseable/);
});

test('hybrid timing: profile hold/gap, wait-until override replaces gap', () => {
  const profile = createTimingProfile({ gameId: 'synthetic', holdQuanta: 4, gapQuanta: 6 });
  const tokens = parseRawSequence('up a');
  assert.deepEqual(expandSequence(tokens, profile).map((s) => s.kind),
    ['press', 'wait', 'press']);
  const overridden = expandSequence(tokens, profile, { waitUntilEvent: 'screen-changed' });
  assert.deepEqual(overridden.map((s) => s.kind), ['press', 'wait-until', 'press']);
  assert.equal(overridden[1].override, 'event');
});

test('events start from none, earn provisional, verified only by gate', () => {
  const events = createEventRegistry();
  assert.equal(events.size(), 0);
  const event = events.propose({
    id: 'entered-game', condition: pred.atlas('screen').eq('game'),
  });
  assert.equal(event.entryState, 'unverified');
  events.recordAttempt('entered-game', { outcome: 'success', method: 'observe' });
  assert.equal(events.get('entered-game').entryState, 'provisional');
  assert.throws(() => events.promote('entered-game', {}), /reviewer and gate/);
  events.promote('entered-game', { reviewer: 'oz', gate: 'post-run' });
  assert.equal(events.get('entered-game').entryState, 'verified');
});

test('event transition is an edge, not a level', () => {
  const events = createEventRegistry();
  const event = events.propose({ id: 'e', condition: pred.atlas('screen').eq('game') });
  const menu = { machineState: {}, atlasValues: { screen: 'menu' }, session: {} };
  const game = { machineState: {}, atlasValues: { screen: 'game' }, session: {} };
  assert.equal(evaluateEventTransition(event, menu, game), true);
  assert.equal(evaluateEventTransition(event, game, game), false);
  assert.equal(evaluateEventTransition(event, menu, menu), false);
});

test('procedure ensure/press/wait-until runs with hybrid timing', () => {
  const host = syntheticHost();
  const events = createEventRegistry();
  events.propose({ id: 'entered-game', condition: pred.atlas('screen').eq('game') });
  const proc = procedure('start-game')
    .ensure(pred.atlas('screen').eq('menu'), 'at menu')
    .press('left left a', { expectEvent: 'entered-game', withinQuanta: 60 })
    .build();
  const result = runProcedure(proc, host, {
    profile: createTimingProfile({ holdQuanta: 2, gapQuanta: 2 }), events,
  });
  assert.equal(result.ok, true);
  assert.equal(result.state.atlasValues.screen, 'game');
  assert.equal(result.state.atlasValues.x, -2);
});

test('ensure failure named predicate with causing state, no silent continue', () => {
  const host = syntheticHost();
  const proc = procedure('bad').ensure(pred.atlas('screen').eq('game')).press('a').build();
  assert.throws(() => runProcedure(proc, host), (error) => {
    assert.equal(error.failureKind, 'predicate');
    assert.equal(error.state.atlasValues.screen, 'menu');
    return true;
  });
  assert.equal(host.pressed.length, 0);
});

test('wait-until timeout named timeout with state', () => {
  const host = syntheticHost();
  const events = createEventRegistry();
  events.propose({ id: 'entered-game', condition: pred.atlas('screen').eq('game') });
  const proc = procedure('waiter').waitUntil('entered-game', 20).build();
  assert.throws(() => runProcedure(proc, host, { events }), (error) => {
    assert.equal(error.failureKind, 'timeout');
    assert.equal(error.eventId, 'entered-game');
    assert.ok(error.state.quantum >= 20);
    return true;
  });
});

test('timing failure records on profile, not on event claim ledger', () => {
  const host = syntheticHost();
  const events = createEventRegistry();
  events.propose({ id: 'entered-game', condition: pred.atlas('screen').eq('game') });
  const profile = createTimingProfile({ holdQuanta: 2, gapQuanta: 2 });
  // flip needs 10 quanta after a; window 3 is a timing miss.
  const proc = procedure('rushed')
    .press('a', { expectEvent: 'entered-game', withinQuanta: 3 }).build();
  assert.throws(() => runProcedure(proc, host, { profile, events }), (error) => {
    assert.equal(error.failureKind, 'timing');
    return true;
  });
  assert.equal(profile.failures.length, 1);
  assert.equal(events.get('entered-game').attempts.length, 0);
  assert.equal(events.get('entered-game').entryState, 'unverified');
});

test('unknown host failure named unknown', () => {
  const host = syntheticHost();
  host.press = () => { throw new Error('boom'); };
  const proc = procedure('x').press('a').build();
  assert.throws(() => runProcedure(proc, host),
    (error) => error.failureKind === 'unknown');
});

test('export custody: procedures/profiles/events clean, payloads refused', () => {
  const events = createEventRegistry();
  events.propose({ id: 'e', condition: pred.atlas('screen').eq('game') });
  const pack = exportProcedures({
    procedures: [procedure('p').press('up a').build()],
    profiles: [createTimingProfile({ gameId: 'synthetic' })],
    events,
  });
  assert.equal(pack.events[0].entryState, 'unverified');
  assert.throws(() => exportProcedures({
    procedures: [{ name: 'evil', steps: [{ kind: 'press', sequence: 'A'.repeat(300) }] }],
  }), /custody/);
  assert.throws(() => exportProcedures({
    profiles: [{ gameId: 'x', romBytes: [1, 2, 3] }],
  }), /custody/);
});
