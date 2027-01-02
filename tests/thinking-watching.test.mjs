import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THINKING_DEGREES, ThinkingLedger, WatchableRun, compressThinking,
} from '../src/thinking-watching.js';
import { ReactiveMachine } from '../src/reactive-machine.js';

test('degree entries record distinct allowances and spent tokens', () => {
  const ledger = new ThinkingLedger();
  const g = ledger.record({ degree: 'glance', text: 'door locked, key elsewhere', spentTokens: 90, quantum: 10 });
  const r = ledger.record({ degree: 'reflect', text: 'badge count gates route, test guard dialogue', spentTokens: 640, quantum: 20, trigger: 'hypothesis' });
  const d = ledger.record({ degree: 'deep', text: 'scene model wrong, enumerate claims', spentTokens: 3100, quantum: 30, trigger: 'hook-change' });
  assert.deepEqual([g.allowance, r.allowance, d.allowance], [200, 1000, 4000]);
  assert.deepEqual([g.spentTokens, r.spentTokens, d.spentTokens], [90, 640, 3100]);
  assert.ok(g.prompt !== r.prompt && r.prompt !== d.prompt);
  assert.equal(ledger.byDegree().reflect.spentTokens, 640);
  const over = ledger.record({ degree: 'glance', text: 'too much', spentTokens: 999 });
  assert.equal(over.overAllowance, true);
  assert.throws(() => ledger.record({ degree: 'stare', text: 'x' }), /unknown thinking degree/);
});

test('stored thinking is caveman-ultra compressed, narration derived not stored', () => {
  assert.equal(compressThinking('I think the door is probably locked and the key is elsewhere'),
    'door locked key elsewhere');
  const ledger = new ThinkingLedger();
  ledger.record({ degree: 'glance', text: 'The guard is blocking the bridge', quantum: 5, hook: 'guard' });
  const [line] = ledger.narration();
  assert.equal(line.derived, true);
  assert.match(line.text, /\[q5\] glance thinking/);
  const exported = ledger.export();
  assert.equal(exported.entries[0].compressed, 'guard blocking bridge');
  assert.ok(!JSON.stringify(exported).includes('derived'));
  assert.ok(!('narration' in exported));
});

test('thinking retention bounded with honest horizon', () => {
  const ledger = new ThinkingLedger({ cap: 3 });
  for (let i = 1; i <= 5; i += 1) {
    ledger.record({ degree: 'glance', text: `notion ${i}`, quantum: i * 10 });
  }
  const horizon = ledger.horizon();
  assert.equal(horizon.retained, 3);
  assert.equal(horizon.dropped, 2);
  assert.equal(horizon.earliestQuantum, 30);
  assert.match(horizon.honest, /evicted/);
});

test('recorded run renders events hooks hypotheses verdicts thinking in order', () => {
  const machine = new ReactiveMachine({ gameId: 'synthetic' });
  machine.commitDefinition({
    name: 'think-door', kind: 'thinking', thinkingDegree: 'reflect',
    condition: { kind: 'always' }, effects: ['thinking.callback'],
  });
  machine.tick({ quantum: 10, humanMs: 100 });
  const ledger = new ThinkingLedger();
  ledger.record({
    degree: 'reflect', text: 'door needs key, search east', spentTokens: 500,
    quantum: 12, trigger: 'hypothesis',
  });
  const run = new WatchableRun({ gameId: 'synthetic', cap: 100 });
  run.record('game', { quantum: 1, label: 'entered town' });
  run.ingestMachineLog(machine.log);
  run.record('hypothesis', { quantum: 11, label: 'key east of town' });
  run.ingestThinking(ledger);
  run.record('verdict', { quantum: 40, label: 'key east confirmed provisional' });
  run.record('screen-verification', { quantum: 41, label: 'menu shows key item' });
  const rendered = run.render();
  const order = ['definition-committed', 'entered town', 'hook-fired',
    'thinking reflect', 'key east of town', 'reflect 500/1000',
    'verdict', 'screen-verification'];
  let at = -1;
  for (const marker of order) {
    const next = rendered.indexOf(marker);
    assert.ok(next > at, `${marker} out of order in:\n${rendered}`);
    at = next;
  }
  assert.match(rendered, /full run retained/);
});

test('watch retention horizon and custody export', () => {
  const run = new WatchableRun({ cap: 2 });
  run.record('game', { quantum: 1, label: 'a' });
  run.record('game', { quantum: 2, label: 'b' });
  run.record('game', { quantum: 3, label: 'c' });
  assert.equal(run.horizon().dropped, 1);
  assert.match(run.render(), /evicted \(1 events\)/);
  const bad = new WatchableRun();
  bad.record('game', { label: 'x', detail: { romBytes: [1, 2] } });
  assert.throws(() => bad.export(), /custody/);
  const ledger = new ThinkingLedger();
  ledger.record({ degree: 'glance', compressed: 'A'.repeat(240) });
  assert.throws(() => ledger.export(), /custody/);
});

test('machine thinking record carries degree allowance and spent distinctly', () => {
  const seen = [];
  const machine = new ReactiveMachine({ onThinking: (e) => seen.push(e) });
  for (const degree of Object.keys(THINKING_DEGREES)) {
    machine.commitDefinition({
      name: `think-${degree}`, kind: 'thinking', thinkingDegree: degree,
      condition: { kind: 'always' }, effects: ['thinking.callback'],
      cooldownQuanta: 1000,
    });
  }
  machine.tick({ quantum: 1 });
  assert.equal(seen.length, 1);
  assert.ok('allowance' in seen[0] && 'spentTokens' in seen[0] && 'degree' in seen[0]);
  const entry = machine.log.find((e) => e.kind === 'thinking-callback');
  assert.equal(entry.allowance, THINKING_DEGREES[entry.degree].allowance);
  assert.equal(entry.spentTokens, entry.allowance);
});
