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
  createHypothesisLedger, proposeHypothesis,
} from './hypothesis-promotion.js';
import { ReactiveSpectatorHub } from './spectator-feedback.js';
import { OutputContract, safetySentinelDefinition } from './reactive-output.js';
import { FieldGuide } from './field-guide.js';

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
    'safety-sentinel': 'safety sentinel (tacitus): machine paused itself before wasting budget or spinning',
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
      + 'server operator not configured, no llm verdict produced',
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
    ?? (llmOperator ? 'llm operator' : STUB_OPERATOR_LABEL);

  const fieldGuide = new FieldGuide({ scope: 'per-game', gameId });
  let hub = null;
  const outputContract = new OutputContract({
    onOutput: (entry) => {
      // spectate log plain + thinking visible; raw entry is
      // drill-down detail. stored in field guide; evidence-bearing
      // outputs become atlas candidates, unverified.
      hub?.recordEvent(entry.violation ? 'verdict' : 'hook', {
        quantum: entry.quantum, humanMs: entry.humanMs,
        label: entry.label, detail: { output: entry },
      });
      try {
        fieldGuide.add({
          id: `output-${entry.seq}`, kind: 'note',
          title: entry.tag, summary: entry.statement,
          text: entry.label, provenance: `reactive-output:${entry.author}`,
        });
      } catch { /* duplicate seq on replay: guide keeps first */ }
      if (entry.evidence && !entry.violation && !entry.blocked) {
        try {
          fieldGuide.recordAtlasCandidate({
            id: entry.tag, summary: entry.statement,
            entryState: 'unverified', provenance: `reactive-output:${entry.author}`,
          });
        } catch { /* candidate already recorded for this tag */ }
      }
    },
  });
  const machine = new ReactiveMachine({
    gameId, outputContract,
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
        label: `💭 machine thinking (${degree}): watching for scene change, input effect, atlas candidate`, 
        detail: { hook, degree, reason },
      });
    },
    onAction: ({ hook, effect, action, clock }) => {
      // contract output is the spectate record; no duplicate raw
      // hook event alongside it.
      if (outputContract) return;
      hub.recordEvent('hook', {
        quantum: clock.quantum, humanMs: clock.humanMs,
        label: plainHookLabel(hook, effect ?? action),
        detail: { hook, effect: effect ?? action ?? null },
      });
    },
  });

  hub = new ReactiveSpectatorHub({
    runId, gameId, romHash, machine, hypothesisLedger, thinkingLedger,
    llmOperator: llmOperator ?? stubLlmOperator(),
    operatorModelClass: llmOperator ? 'llm' : 'stub',
  });

  // only tacitus-authored behavior: safety sentinel, labeled.
  // llm authors every other hook/procedure/output; until its
  // first verdict the machine waits and says so plainly.
  machine.commitDefinition(safetySentinelDefinition());

  hub.operatorLabel = currentOperatorLabel;
  hub.sessionSteps = () => stepCount;
  hub.recordEvent('game', {
    quantum: 0,
    label: gameTitle
      ? `now watching ${gameTitle} — waiting for llm to author hooks and outputs`
      : 'session waiting for a rom — llm authors hooks and outputs once loaded',
    detail: { operator: currentOperatorLabel },
  });

  return {
    hub, machine, thinkingLedger, hypothesisLedger, outputContract, fieldGuide,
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
        ? 'llm' : 'stub';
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
      if (result.fired && !result.output) {
        hub.recordEvent('hook', {
          quantum: q, humanMs: ms,
          label: plainHookLabel(result.fired, null, result.reason),
          detail: { hook: result.fired, kind: result.kind, reason: result.reason },
        });
      }
      if (result.waiting && stepCount === 1) {
        hub.recordEvent('callback', { quantum: q, humanMs: ms, label: result.waiting });
      }
      if (result.paused) {
        hub.recordEvent('budget', {
          quantum: q, humanMs: ms, label: `paused: ${result.paused}`,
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
          outputs: outputContract.outputs.slice(-20),
          contractNotices: outputContract.drainLlmNotices(),
          blockedHooks: [...outputContract.blocked],
          awaitingHuman: outputContract.awaitingHuman
            ? { hook: outputContract.awaitingHuman.hook,
                missing: outputContract.awaitingHuman.missing }
            : null,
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
          name: h.name, kind: h.kind, author: 'llm',
          output: h.output ?? null,
          priority: h.priority ?? 1,
          cooldownQuanta: h.cooldownQuanta ?? 600,
          reads: ['session.quantum'],
          effects: h.kind === 'thinking' ? ['thinking.callback']
            : h.kind === 'sentinel' ? ['sentinel.wait'] : ['log'],
          ...(h.kind === 'thinking' ? { thinkingDegree: 'reflect' } : {}),
          when: (api) => api.read('session.quantum') % (h.cooldownQuanta ?? 600) < 60,
          action: 'llm-hook',
        });
        hub.recordEvent('hook', { quantum, label: `llm hook ${h.name} committed (${h.kind})${h.output ? ` · output [${h.output.tag ?? 'derived tag'}] ${h.output.statement ?? ''}` : ' · ⚠ no output contract declared'}` });
        applied.push(`hook:${h.name}`);
      }
      if (actions.procedure?.steps?.length) {
        let at = quantum;
        procedureQueue = actions.procedure.steps.map((step) => {
          at += step.quanta; return { inputs: step.inputs, untilQuantum: at };
        });
        outputContract.trigger({
          hook: `procedure:${actions.procedure.name}`, author: 'llm', quantum,
          draft: {
            tag: outputContract.tags.claim({ name: actions.procedure.name, author: 'llm', ownerKey: `procedure:${actions.procedure.name}` }),
            statement: actions.procedure.statement
              || `llm procedure ${actions.procedure.name} drives the controller`,
            effect: actions.procedure.steps.map((x) => x.inputs.join('+')).join(' -> '),
            evidence: actions.procedure.evidence
              || { steps: actions.procedure.steps.length },
            thinking: actions.thinking ?? null,
          },
        });
        applied.push(`procedure:${actions.procedure.name}`);
      }
      if (actions.verdict) {
        outputContract.trigger({
          hook: 'llm-verdict', author: 'llm', quantum,
          draft: {
            tag: outputContract.tags.claim({ name: 'verdict', author: 'llm', ownerKey: 'llm-verdict' }),
            statement: actions.verdict.slice(0, 500),
            effect: 'verdict recorded for spectator and field guide',
            evidence: { source: 'llm-operator' },
            thinking: actions.thinking ?? null,
          },
        });
        applied.push('verdict');
      }
      return applied;
    },

    // reactive machine replaces the human controller only with
    // llm-authored procedures. no tacitus explore cycle: with no
    // procedure queued, inputs are neutral and machine waits.
    inputValues(fields = [], quantum = lastQuantum) {
      while (procedureQueue.length && quantum > procedureQueue[0].untilQuantum) {
        procedureQueue.shift();
      }
      const active = procedureQueue.length
        ? new Set(procedureQueue[0].inputs) : new Set();
      const values = {};
      for (const field of fields) {
        values[field] = active.has(field.split('.').at(-1)) ? 1 : 0;
      }
      return values;
    },

    // human answers a contract violation pause/block.
    humanDecideViolation(decision, text = null) {
      const result = outputContract.humanDecide(decision, {
        text, quantum: lastQuantum, humanMs: stepCount * 1000,
      });
      if (result.decided && machine.paused?.startsWith('output-contract:')) {
        machine.resume();
      }
      return result;
    },

    state() {
      return {
        ...hub.machineState(),
        operator: currentOperatorLabel,
        steps: stepCount,
        humanPresent: hub.humanPresent(),
        steerQueued: hub.steerQueue.length,
        outputs: outputContract.outputs.slice(-10),
        blockedHooks: [...outputContract.blocked],
        awaitingHuman: outputContract.awaitingHuman
          ? { hook: outputContract.awaitingHuman.hook,
              missing: outputContract.awaitingHuman.missing }
          : null,
        fieldGuideEntries: fieldGuide.names().length,
      };
    },
  };
}
