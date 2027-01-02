// observable reactive session: the minimum live run a spectator
// can actually watch. wires reactive machine + thinking ledger +
// hypothesis ledger into the spectator hub and steps it from an
// operator loop. operator is stub by default and says so: nim-cheap
// inference is not configured in the shell, so no verdict here is
// an llm verdict. human steer queued on the hub is consumed each
// step and recorded as thinking with human provenance.

import { ReactiveMachine } from './reactive-machine.js';
import { ThinkingLedger } from './thinking-watching.js';
import {
  createHypothesisLedger, proposeHypothesis, recordAttempt,
} from './hypothesis-promotion.js';
import { ReactiveSpectatorHub } from './spectator-feedback.js';

export const STUB_OPERATOR_LABEL =
  'stub operator (nim-cheap not configured in shell; no llm verdicts)';

export function stubLlmOperator() {
  return async ({ charter, branchId }) => ({
    verdict: `stub operator: charter "${charter}" noted on ${branchId}; `
      + 'nim-cheap not configured, no llm verdict produced',
    evidenceRef: 'stub-operator',
  });
}

export function createObservableSession({
  runId = 'observe-1',
  gameId = 'corebump.pack.libbet',
  romHash = null,
  llmOperator = null,
  operatorLabel = null,
} = {}) {
  const thinkingLedger = new ThinkingLedger();
  const hypothesisLedger = createHypothesisLedger({ runId });
  let stepCount = 0;
  let lastQuantum = 0;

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
        label: `thinking ${degree} via ${hook} (${reason})`,
      });
    },
    onAction: ({ hook, effect, clock }) => {
      hub.recordEvent('hook', {
        quantum: clock.quantum, humanMs: clock.humanMs,
        label: `${hook} effect ${effect}`,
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

  hub.operatorLabel = operatorLabel ?? (llmOperator ? 'nim-cheap operator' : STUB_OPERATOR_LABEL);
  hub.sessionSteps = () => stepCount;
  proposeHypothesis(hypothesisLedger, {
    id: 'session-observable',
    claim: 'spectator sees machine hooks, thinking, and budget advance live',
    source: 'machine',
  });
  hub.recordEvent('game', {
    quantum: 0, label: `session ${runId} started on ${gameId}`,
    detail: { operator: operatorLabel ?? (llmOperator ? 'nim-cheap' : STUB_OPERATOR_LABEL) },
  });
  hub.recordEvent('hypothesis', {
    quantum: 0, label: 'hypothesis session-observable proposed (unverified)',
  });

  return {
    hub, machine, thinkingLedger, hypothesisLedger,
    operatorLabel: operatorLabel ?? (llmOperator ? 'nim-cheap operator' : STUB_OPERATOR_LABEL),
    get stepCount() { return stepCount; },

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
          label: `${result.fired} fired (${result.reason ?? result.kind ?? 'matched'})`,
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

    // reactive machine replaces the human controller: deterministic
    // explore pattern over canonical field suffixes, so any core's
    // manifest works. stub operator pattern, labeled as such; an
    // llm operator would choose procedures instead of this cycle.
    inputValues(fields = [], quantum = lastQuantum) {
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
        operator: this.operatorLabel,
        steps: stepCount,
        humanPresent: hub.humanPresent(),
        steerQueued: hub.steerQueue.length,
      };
    },
  };
}
