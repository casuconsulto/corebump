import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHypothesisLedger, proposeHypothesis, recordAttempt,
  confidenceScore, priorWeight, reviewPromotion, exportHypothesisLedger,
} from '../src/hypothesis-promotion.js';

test('one confirming test provisional, absent from atlas until review', () => {
  const l = createHypothesisLedger({ runId: 'r1' });
  const h = proposeHypothesis(l, { id: 'h1', claim: 'wram[0x10] is hp' });
  assert.equal(h.state, 'unverified');
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'confirm', evidenceRef: 'ev1' });
  assert.equal(h.state, 'provisional');
  assert.equal(h.inAtlas, false);
});

test('confidence accretes across different tests not repetition, failures remain', () => {
  const l = createHypothesisLedger({ runId: 'r1' });
  proposeHypothesis(l, { id: 'h1', claim: 'x' });
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'confirm' });
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'confirm' });
  assert.equal(confidenceScore(l.hypotheses.h1), 1);
  recordAttempt(l, 'h1', { method: 'poke', outcome: 'confirm' });
  assert.equal(confidenceScore(l.hypotheses.h1), 4);
  recordAttempt(l, 'h1', { method: 'decisive', outcome: 'inconclusive' });
  assert.equal(confidenceScore(l.hypotheses.h1), 4);
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'fail' });
  assert.equal(l.hypotheses.h1.attempts.length, 5);
  assert.equal(confidenceScore(l.hypotheses.h1), 3);
});

test('promotion record reviewer gates evidence promoted and refused', () => {
  const l = createHypothesisLedger({ runId: 'r1' });
  proposeHypothesis(l, { id: 'h1', claim: 'x' });
  recordAttempt(l, 'h1', { method: 'poke', outcome: 'confirm', evidenceRef: 'ev-poke' });
  const refused = reviewPromotion(l, 'h1', { reviewer: 'tacitus', targetLayer: 'bundled', observeEvidence: { pass: true } });
  assert.equal(refused.promoted, false);
  assert.equal(refused.reviewer, 'tacitus');
  assert.ok(refused.gateChecks.some((g) => g.gate === 'poke-for-bundled' && !g.pass));
  assert.ok(refused.evidenceCited.attempts.length);
  const promoted = reviewPromotion(l, 'h1', {
    reviewer: 'oz', targetLayer: 'bundled',
    observeEvidence: { pass: true }, pokeEvidence: { pass: true },
  });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.status, 'observe-and-poke');
  assert.equal(promoted.appealable, true);
  assert.equal(l.hypotheses.h1.inAtlas, true);
  assert.throws(() => reviewPromotion(l, 'h1', {}), /reviewer/);
});

test('observe-only promotes read-verified registry, priors weighted', () => {
  const l = createHypothesisLedger({ runId: 'r1' });
  proposeHypothesis(l, { id: 'h1', claim: 'x', source: 'analyzer' });
  assert.equal(priorWeight(l.hypotheses.h1), 0);
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'confirm' });
  assert.equal(priorWeight(l.hypotheses.h1, 'analyzer'), 1);
  assert.equal(priorWeight(l.hypotheses.h1, 'procedure'), 0);
  const rec = reviewPromotion(l, 'h1', { reviewer: 'tacitus', observeEvidence: { pass: true } });
  assert.equal(rec.status, 'read-verified');
});

test('branch-local evidence labeled, log append-only, custody export', () => {
  const l = createHypothesisLedger({ runId: 'r1', branchId: 'main' });
  proposeHypothesis(l, { id: 'h1', claim: 'x', branchId: 'branch-a' });
  recordAttempt(l, 'h1', { method: 'correlation', outcome: 'fail', branchId: 'branch-a' });
  const out = exportHypothesisLedger(l);
  assert.equal(out.hypotheses[0].branchId, 'branch-a');
  assert.equal(out.hypotheses[0].attempts[0].outcome, 'fail');
  assert.ok(out.log.length >= 2);
  assert.ok(!/[A-Za-z0-9+/]{200,}/.test(JSON.stringify(out)));
});
