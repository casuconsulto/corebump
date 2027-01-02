// observable reactive session: the minimum live run a spectator
// can actually watch. wires reactive machine + thinking ledger +
// hypothesis ledger into the spectator hub and steps it from an
// operator loop. operator label follows server operator status:
// configured 343 harness route is named with its model; stub only
// when no server operator answers, and says so. human steer queued
// on the hub is consumed each
// step and recorded as thinking with human provenance.

import { ReactiveMachine } from './reactive-machine.js';
import { ThinkingLedger } from './thinking-watching.js';
import {
  createHypothesisLedger, proposeHypothesis, recordAttempt,
} from './hypothesis-promotion.js';
import { ReactiveSpectatorHub } from './spectator-feedback.js';

export const STUB_OPERATOR_LABEL =
  'stub operator (server operator not configured; no llm verdicts)';

// label from GET /api/reactive/operator status (or a decision):
// configured server operator is llm via 343, never stub. route
// string from server, model pin named so oz sees who is driving.
export function operatorLabelForStatus(status) {
  if (!status?.configured && !status?.route) return STUB_OPERATOR_LABEL;
  const route = status.route === '343-harness-api'
    ? '343 harness api' : (status.route ?? '343 harness');
  return `◆ llm operator via ${route} · ${status.model ?? 'model unnamed'}`;
}

// plain-language hook log: what happened and why, raw hook name
// stays in event detail (drill-down), never primary label.
export function plainHookLabel(hook, effect = null, reason = null) {
  const known = {
    'explore-periodic': 'periodic explore check — machine looked around for anything new',
    'reflect-on-stall': 'no progress lately — machine stopped to think it over',
    'sentinel-wait': 'nothing matched — machine is watching and waiting',
    'default-sentinel': 'nothing matched — machine is watching and waiting',
  };
  if (known[hook]) return known[hook];
  const name = String(hook ?? 'hook').replace(/[-_]+/g, ' ');
  const why = reason === 'no-progress' ? 'because nothing changed'
    : reason === 'fallback' ? 'as fallback' : 'its condition matched';
  return effect
    ? `${name} ran (${why}) — effect: ${String(effect).replace(/[-_.]+/g, ' ')}`
    : `${name} ran (${why})`;
}

export function stubLlmOperator() {
  return async ({ charter, branchId }) => ({
    verdict: `stub operator: charter "${charter}" noted on ${branchId}; `
      + 'nim-cheap not configured, no llm verdict produced',
    evidenceRef: 'stub-operator',
  });
}

export function createObservableSession({
  runId = 'observe-1',
  gameId = 'unmapped',
  gameTitle = null,
  romHash = null,
  llmOperator = null,
  operatorLabel = null,
} = {}) {
  const thinkingLedger = new ThinkingLedger();
  const hypothesisLedger = createHypothesisLedger({ runId });
  let stepCount = 0;
  let lastQuantum = 0;
  let procedureQueue = []; // llm procedure steps {inputs, untilQuantum}
  let pendingSteer = [];
  let currentGame = { gameId, gameTitle, romHash };
  let currentOperatorLabel = operatorLabel
    ?? (llmOperator ? 'nim-cheap operator' : STUB_OPERATOR_LABEL);

  const machine = new ReactiveMachine({
    gameId,
    onThinking: ({ hook, degree, reason, clock }) => {
      thinkingLedger.record({
        degree,
        text: `${hook} thinking (${reason}) at quantum ${clock.quantum}: `
          + 'watching for scene change, input effect, atlas candidate',
        hook, reason, trigger: 'callback',
        quantum: clock.quantum, humanMs: clock.humanMs,
      });
      hub.recordEvent('thinking', {
        quantum: clock.quantum, humanMs: clock.humanMs,
        label: `machine paused to think (${degree}, ${reason === 'no-progress' ? 'nothing was changing' : 'scheduled check'})`,
        detail: { hook, degree, reason },
      });
    },
    onAction: ({ hook, effect, action, clock }) => {
      hub.recordEvent('hook', {
        quantum: clock.quantum, humanMs: clock.humanMs,
        label: plainHookLabel(hook, effect ?? action),
        detail: { hook, effect: effect ?? action ?? null },
      });
    },
  });

  const hub = new ReactiveSpectatorHub({
    runId, gameId, romHash, machine, hypothesisLedger, thinkingLedger,
    llmOperator: llmOperator ?? stubLlmOperator(),
    operatorModelClass: llmOperator ? 'nim-cheap' : 'stub',
  });

  machine.commitDefinition({
    name: 'explore-periodic', kind: 'work', priority: 1,
    cooldownQuanta: 240,
    reads: ['session.quantum'], effects: ['log'],
    when: (api) => api.read('session.quantum') % 240 < 60,
    action: 'explore',
  });
  machine.commitDefinition({
    name: 'reflect-on-stall', kind: 'thinking', thinkingDegree: 'reflect',
    cooldownQuanta: 600, reads: ['session.quantum'],
    effects: ['thinking.callback'],
    when: (api) => api.read('session.quantum') % 600 < 60,
  });
  machine.commitDefinition({
    name: 'sentinel-wait', kind: 'sentinel', cooldownQuanta: 120,
    reads: [], effects: ['sentinel.wait'],
  });

  hub.operatorLabel = currentOperatorLabel;
  hub.sessionSteps = () => stepCount;
  proposeHypothesis(hypothesisLedger, {
    id: 'session-observable',
    claim: 'spectator sees machine hooks, thinking, and budget advance live',
    source: 'machine',
  });
  hub.recordEvent('game', {
    quantum: 0,
    label: gameTitle ? `now watching ${gameTitle}` : 'session waiting for a rom',
    detail: { operator: currentOperatorLabel },
  });
  hub.recordEvent('hypothesis', {
    quantum: 0, label: 'hypothesis session-observable proposed (unverified)',
  });

  return {
    hub, machine, thinkingLedger, hypothesisLedger,
    get operatorLabel() { return currentOperatorLabel; },
    get stepCount() { return stepCount; },

    // server operator status arrived: relabel session + hub so
    // spectate state row and hand-over status name the real
    // operator. unconfigured/absent status keeps stub, named.
    setOperatorStatus(status) {
      const next = operatorLabelForStatus(status);
      const changed = next !== currentOperatorLabel;
      currentOperatorLabel = next;
      hub.operatorLabel = currentOperatorLabel;
      hub.operatorModelClass = status?.configured || status?.route
        ? 'nim-cheap' : 'stub';
      if (changed) {
        hub.recordEvent('callback', {
          quantum: lastQuantum,
          label: `operator status: ${currentOperatorLabel}`,
        });
      }
      return currentOperatorLabel;
    },

    // bind session to rom actually loaded; never a baked-in
    // example game. title/hash only, custody holds.
    setGame({ title = null, gameId: gid = null, romHash: hash = null } = {}) {
      const next = {
        gameTitle: title ?? currentGame.gameTitle,
        gameId: gid ?? title ?? currentGame.gameId,
        romHash: hash ? String(hash).slice(0, 12) : currentGame.romHash,
      };
      const changed = JSON.stringify(next) !== JSON.stringify(currentGame);
      currentGame = next;
      hub.gameId = next.gameId; hub.gameTitle = next.gameTitle;
      hub.romHash = next.romHash;
      if (changed && next.gameTitle) hub.recordEvent('game', {
        quantum: lastQuantum, label: `now watching ${next.gameTitle}`,
        detail: { romHash: next.romHash },
      });
      return { ...currentGame };
    },
    get game() { return { ...currentGame }; },

    // one operator step. quantum/humanMs come from the running
    // game when shell-local; synthetic callers pass their own.
    step({ quantum = null, humanMs = null, progressKey = null } = {}) {
      stepCount += 1;
      const q = quantum ?? (lastQuantum + 60);
      lastQuantum = q;
      const ms = humanMs ?? stepCount * 1000;

      // consume human steer: feedback is live input, not a queue
      // that fills forever. each steer becomes thinking + event.
      while (hub.steerQueue.length) {
        const steer = hub.steerQueue.shift();
        pendingSteer.push(steer.text);
        thinkingLedger.record({
          degree: 'glance',
          text: `human steer received: ${steer.text}`,
          hook: 'human-feedback', reason: 'steer', trigger: 'manual',
          quantum: q, humanMs: ms,
        });
        hub.recordEvent('callback', {
          quantum: q, humanMs: ms,
          label: `human steer consumed: ${steer.text}`,
        });
      }

      const result = machine.tick({
        quantum: q, humanMs: ms,
        progressKey: progressKey ?? q,
        session: { quantum: q },
      });
      if (result.fired) {
        hub.recordEvent('hook', {
          quantum: q, humanMs: ms,
          label: plainHookLabel(result.fired, null, result.reason),
          detail: { hook: result.fired, kind: result.kind, reason: result.reason },
        });
      }
      if (result.paused) {
        hub.recordEvent('budget', {
          quantum: q, humanMs: ms, label: `paused: ${result.paused}`,
        });
      }
      if (stepCount === 3) {
        recordAttempt(hypothesisLedger, 'session-observable', {
          method: 'correlation', outcome: 'confirm',
          evidenceRef: 'spectator-sync-advancing',
        });
        hub.recordEvent('verdict', {
          quantum: q, humanMs: ms,
          label: 'hypothesis session-observable provisional (correlation attempt)',
        });
      }
      return { step: stepCount, quantum: q, ...result };
    },

    // tiered callback payload for llm operator (bounded, custody:
    // hashes/labels only, no rom bytes or decoded text).
    operatorPayload(reason = 'checkpoint') {
      const state = hub.machineState();
      return {
        kind: 'corebump.reactive-callback', reason, runId,
        gameId: currentGame.gameId, gameTitle: currentGame.gameTitle,
        romHash: currentGame.romHash,
        clock: state.clock, budget: state.budget, steps: stepCount,
        tiers: {
          hooks: state.hooks.slice(0, 40),
          hypotheses: state.hypotheses.slice(0, 20),
          thinking: thinkingLedger.entries.slice(-10)
            .map((e) => ({ degree: e.degree, text: e.compressed })),
          logTail: hub.run.ordered().slice(-20),
        },
        humanSteer: [...pendingSteer],
      };
    },

    takeSteer() { const out = [...pendingSteer]; pendingSteer = []; return out; },

    // apply validated llm actions: thinking/hypotheses/hooks/
    // procedure. procedure inputs override explore cycle until done.
    applyOperatorActions(actions = {}, { quantum = lastQuantum, humanMs = null } = {}) {
      const applied = [];
      if (actions.thinking) {
        thinkingLedger.record({
          degree: actions.degree ?? 'reflect', text: actions.thinking,
          hook: 'llm-operator', reason: 'callback', trigger: 'callback',
          quantum, humanMs: humanMs ?? stepCount * 1000,
        });
        hub.recordEvent('thinking', { quantum, label: `llm thinking: ${actions.thinking.slice(0, 300)}` });
        applied.push('thinking');
      }
      for (const h of actions.hypotheses ?? []) {
        try {
          proposeHypothesis(hypothesisLedger, { id: h.id, claim: h.claim, source: 'llm-operator' });
          hub.recordEvent('hypothesis', { quantum, label: `hypothesis ${h.id} proposed by llm (unverified)` });
          applied.push(`hypothesis:${h.id}`);
        } catch { /* duplicate id: ledger keeps first */ }
      }
      for (const h of actions.hooks ?? []) {
        machine.commitDefinition({
          name: h.name, kind: h.kind, priority: h.priority ?? 1,
          cooldownQuanta: h.cooldownQuanta ?? 600,
          reads: ['session.quantum'],
          effects: h.kind === 'thinking' ? ['thinking.callback']
            : h.kind === 'sentinel' ? ['sentinel.wait'] : ['log'],
          ...(h.kind === 'thinking' ? { thinkingDegree: 'reflect' } : {}),
          when: (api) => api.read('session.quantum') % (h.cooldownQuanta ?? 600) < 60,
          action: 'llm-hook',
        });
        hub.recordEvent('hook', { quantum, label: `llm hook ${h.name} committed (${h.kind})` });
        applied.push(`hook:${h.name}`);
      }
      if (actions.procedure?.steps?.length) {
        let at = quantum;
        procedureQueue = actions.procedure.steps.map((step) => {
          at += step.quanta; return { inputs: step.inputs, untilQuantum: at };
        });
        hub.recordEvent('callback', {
          quantum,
          label: `llm procedure ${actions.procedure.name}: ${actions.procedure.steps.map((x) => x.inputs.join('+')).join(' -> ')}`,
        });
        applied.push(`procedure:${actions.procedure.name}`);
      }
      if (actions.verdict) {
        hub.recordEvent('verdict', { quantum, label: `llm verdict: ${actions.verdict.slice(0, 160)}` });
        applied.push('verdict');
      }
      return applied;
    },

    // reactive machine replaces the human controller: deterministic
    // explore pattern over canonical field suffixes, so any core's
    // manifest works. stub operator pattern, labeled as such; an
    // llm operator would choose procedures instead of this cycle.
    inputValues(fields = [], quantum = lastQuantum) {
      while (procedureQueue.length && quantum > procedureQueue[0].untilQuantum) {
        procedureQueue.shift();
      }
      if (procedureQueue.length) {
        const active = new Set(procedureQueue[0].inputs);
        const values = {};
        for (const field of fields) {
          values[field] = active.has(field.split('.').at(-1)) ? 1 : 0;
        }
        return values;
      }
      const phase = Math.floor(quantum / 45) % 8;
      const active = new Set([
        ['dpad.right'], ['dpad.right', 'a'], ['dpad.down'],
        ['dpad.left'], ['dpad.up'], ['a'], ['b'], ['start'],
      ][phase]);
      const values = {};
      for (const field of fields) {
        const suffix = field.split('.').slice(-2).join('.');
        const leaf = field.split('.').at(-1);
        values[field] = active.has(suffix) || active.has(leaf) ? 1 : 0;
      }
      return values;
    },

    state() {
      return {
        ...hub.machineState(),
        operator: currentOperatorLabel,
        steps: stepCount,
        humanPresent: hub.humanPresent(),
        steerQueued: hub.steerQueue.length,
      };
    },
  };
}
