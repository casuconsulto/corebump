import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OutputContract, TagRegistry, deriveTag, validateOutput,
  safetySentinelDefinition,
} from '../src/reactive-output.js';
import { ReactiveMachine } from '../src/reactive-machine.js';
import { createObservableSession } from '../src/reactive-session.js';
import { validateOperatorActions } from '../tools/reactive-operator.mjs';

const complete = {
  tag: 'llm:door-opened',
  statement: 'the door opened after pressing a',
  effect: 'walk through the doorway',
  evidence: { tile: 'door', quantum: 120 },
  thinking: 'door tile changed, likely passable now',
};

test('complete output recorded plain with thinking visible', () => {
  const c = new OutputContract();
  let ran = false;
  const r = c.trigger({ hook: 'watch-door', draft: complete, run: () => { ran = true; } });
  assert.equal(ran, true);
  assert.equal(r.violation, null);
  assert.match(r.entry.label, /\[llm:door-opened\] the door opened/);
  assert.match(r.entry.label, /effect: walk through/);
  assert.match(r.entry.label, /💭 door tile changed/);
  assert.deepEqual(c.atlasCandidates().map((a) => [a.id, a.entryState]),
    [['llm:door-opened', 'unverified']]);
});

test('each missing required field named, thinking optional', () => {
  for (const field of ['tag', 'statement', 'effect', 'evidence']) {
    const draft = { ...complete }; delete draft[field];
    assert.deepEqual(validateOutput(draft).missing, [field]);
  }
  const { thinking, ...noThinking } = complete;
  assert.equal(validateOutput(noThinking).ok, true);
  assert.deepEqual(validateOutput({}).missing,
    ['tag', 'statement', 'effect', 'evidence']);
});

test('tags: llm name, derived fallback, namespace, collision versioned', () => {
  const tags = new TagRegistry();
  assert.equal(tags.claim({ name: 'Door Opened!', author: 'llm', ownerKey: 'a' }),
    'llm:door-opened');
  assert.equal(tags.claim({ name: 'door-opened', author: 'llm', ownerKey: 'a' }),
    'llm:door-opened'); // same owner stable
  assert.equal(tags.claim({ name: 'door-opened', author: 'llm', ownerKey: 'b' }),
    'llm:door-opened.v2'); // collision versioned, never reused
  assert.equal(tags.claim({ name: 'door-opened', author: 'tacitus', ownerKey: 'c' }),
    'tacitus:door-opened');
  assert.equal(deriveTag({ condition: { kind: 'changed', namespace: 'atlas', path: 'map-id' } }),
    'changed-atlas-map-id');
  assert.equal(tags.claim({ author: 'llm', def: { name: 'h', reads: ['session.quantum'] } }),
    'llm:reads-session-quantum');
});

test('violation cascade: pause+invite, log+run+notify, block until fixed', () => {
  const c = new OutputContract();
  const bad = { statement: 'something happened' }; // missing tag/effect/evidence
  let runs = 0;
  const run = () => { runs += 1; };

  const first = c.trigger({ hook: 'h', draft: bad, run });
  assert.equal(first.paused, true);
  assert.equal(runs, 0); // effect held
  assert.equal(first.violation.stage, 'pause-invite-human');
  assert.deepEqual(first.violation.missing, ['tag', 'effect', 'evidence']);
  assert.equal(c.awaitingHuman.hook, 'h');

  const abstain = c.humanDecide('abstain');
  assert.equal(abstain.decided, true);
  assert.equal(runs, 0);
  assert.equal(c.awaitingHuman, null);

  const second = c.trigger({ hook: 'h', draft: bad, run });
  assert.equal(second.ran, true);
  assert.equal(runs, 1);
  assert.equal(second.violation.stage, 'log-run-notify-llm');
  const notices = c.drainLlmNotices();
  assert.equal(notices.length, 1);
  assert.match(notices[0].note, /missing tag, effect, evidence/);

  const third = c.trigger({ hook: 'h', draft: bad, run });
  assert.equal(third.blocked, true);
  assert.equal(runs, 1); // blocked: did not run
  assert.equal(c.isBlocked('h'), true);

  const stillBlocked = c.trigger({ hook: 'h', draft: complete, run });
  assert.equal(stillBlocked.blocked, true);
  assert.equal(runs, 1);

  // incomplete fix refused, complete fix unblocks
  assert.equal(c.fixHook('h', bad).fixed, false);
  assert.equal(c.isBlocked('h'), true);
  assert.equal(c.fixHook('h', complete).fixed, true);
  assert.equal(c.isBlocked('h'), false);
  assert.equal(c.violationCount('h'), 0);
  const after = c.trigger({ hook: 'h', draft: complete, run });
  assert.equal(after.ran, true);
  assert.equal(runs, 2);
});

test('human override runs held trigger and unblocks', () => {
  const c = new OutputContract();
  let runs = 0;
  c.trigger({ hook: 'h', draft: {}, run: () => { runs += 1; } });
  const r = c.humanDecide('override', { text: 'run it anyway' });
  assert.equal(r.decided, true);
  assert.equal(r.ran, true);
  assert.equal(runs, 1);
  assert.match(r.entry.label, /\[human:violation-override\]/);
});

test('machine: llm hook output gated, safety sentinel labeled tacitus', () => {
  const contract = new OutputContract();
  const m = new ReactiveMachine({ gameId: 'g', outputContract: contract });
  m.commitDefinition(safetySentinelDefinition());
  m.commitDefinition({
    name: 'watch-door', kind: 'work', author: 'llm', priority: 1,
    reads: ['session.quantum'], effects: ['log'],
    when: () => true, action: 'note-door',
    output: { tag: 'door-watch', statement: 'watching the door tile',
      effect: 'note any change', evidence: { read: 'session.quantum' },
      thinking: 'doors usually gate progress' },
  });
  const r = m.tick({ quantum: 60, humanMs: 1000, session: { quantum: 60 } });
  assert.equal(r.fired, 'watch-door');
  assert.equal(r.output.tag, 'llm:door-watch');
  assert.match(r.output.label, /💭 doors usually gate progress/);
  // nothing matched: waits plainly, no default sentinel spam
  const m2 = new ReactiveMachine({ gameId: 'g', outputContract: new OutputContract() });
  m2.commitDefinition(safetySentinelDefinition());
  const waiting = m2.tick({ quantum: 60, humanMs: 1000, session: { quantum: 60 } });
  assert.equal(waiting.fired, null);
  assert.match(waiting.waiting, /waiting for llm direction/);
});

test('machine: incomplete llm output pauses, human abstain resumes', () => {
  const contract = new OutputContract();
  const m = new ReactiveMachine({ gameId: 'g', outputContract: contract });
  m.commitDefinition({
    name: 'sloppy', kind: 'work', author: 'llm',
    reads: [], effects: ['log'], when: () => true, action: 'x',
    output: { statement: 'did a thing' },
  });
  const r = m.tick({ quantum: 60, humanMs: 1000, session: { quantum: 60 } });
  assert.match(r.paused, /output-contract:sloppy/);
  assert.deepEqual(r.violation.missing, ['effect', 'evidence']);
  assert.equal(m.tick({ quantum: 120, humanMs: 2000 }).paused, 'output-contract:sloppy');
  contract.humanDecide('abstain');
  m.resume();
  const second = m.tick({ quantum: 180, humanMs: 3000, session: { quantum: 180 } });
  assert.equal(second.violation.stage, 'log-run-notify-llm');
});

test('session: llm output reaches spectate log, field guide, atlas candidate', () => {
  const s = createObservableSession({ gameId: 'corebump.pack.libbet', romHash: 'abc' });
  s.applyOperatorActions({
    thinking: 'door looks gated',
    hooks: [{
      name: 'watch-door', kind: 'work', priority: 1, cooldownQuanta: 60,
      output: { tag: 'door-watch', statement: 'watching the door',
        effect: 'note changes', evidence: { read: 'session.quantum' },
        thinking: 'door looks gated' },
    }],
    verdict: 'door is the likely gate',
  }, { quantum: 0 });
  s.step({ quantum: 60, humanMs: 1000 });
  const labels = s.hub.run.ordered().map((e) => e.label).join('\n');
  assert.match(labels, /\[llm:door-watch\] watching the door/);
  assert.match(labels, /💭 door looks gated/);
  assert.match(labels, /\[llm:verdict\] door is the likely gate/);
  assert.doesNotMatch(labels, /undefined|fallback|explore-periodic/);
  assert.ok(s.fieldGuide.names().length >= 2);
  const candidates = s.outputContract.atlasCandidates();
  assert.ok(candidates.every((a) => a.entryState === 'unverified'));
  assert.ok(s.state().outputs.length >= 2);
  // payload carries notices/outputs for next operator call
  const payload = s.operatorPayload();
  assert.ok(payload.tiers.outputs.length >= 2);
  assert.deepEqual(payload.tiers.blockedHooks, []);
});

test('operator schema: hook output carried, absence never fabricated', () => {
  const actions = validateOperatorActions({
    hooks: [
      { name: 'a', kind: 'work', output: { tag: 't', statement: 's', effect: 'e', evidence: { x: 1 }, thinking: 'th' } },
      { name: 'b', kind: 'work' },
      { name: 'c', kind: 'work', output: { statement: 'only this' } },
    ],
  });
  assert.deepEqual(actions.hooks[0].output,
    { tag: 't', statement: 's', effect: 'e', evidence: { x: 1 }, thinking: 'th' });
  assert.equal(actions.hooks[1].output, null);
  assert.deepEqual(actions.hooks[2].output, { statement: 'only this' });
});
