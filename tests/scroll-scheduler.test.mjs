import assert from 'node:assert/strict';
import test from 'node:test';
import { planQuanta } from '../src/shell.js';

// oz 2027-01-01: scrolling page while nes fixture open briefly
// interrupts upon scroll end. timing model: scroll-end layout
// stall delays raf 200ms; due quanta must catch up across
// following rafs (render last only), never silently drop —
// dropped quanta are dropped audio.
test('scroll-end stall: debt preserved, catch-up within frame budget', () => {
  const quantumMs = 1000 / 60;
  let accumulator = 200; // stall
  let totalRun = 0;
  let rafs = 0;
  while (accumulator >= quantumMs && rafs < 10) {
    const plan = planQuanta({ accumulatorMs: accumulator, quantumMs });
    assert.ok(plan.run <= 5, 'per-raf run cap = frame budget');
    assert.equal(plan.droppedMs, 0, 'no debt dropped under cap');
    totalRun += plan.run;
    accumulator = plan.remainderMs;
    rafs += 1;
    accumulator += 16.7; // next raf arrives on time
    if (rafs > 3) break;
  }
  // 200ms stall + 3 on-time rafs ≈ 15 quanta due; catch-up runs
  // at least the stalled 12 within 3 rafs.
  assert.ok(totalRun >= 12, `caught up ${totalRun} quanta`);
});

test('planQuanta normal frame and extreme stall cap', () => {
  const quantumMs = 1000 / 60;
  assert.deepEqual(
    planQuanta({ accumulatorMs: quantumMs, quantumMs }).run, 1);
  const extreme = planQuanta({ accumulatorMs: 5000, quantumMs });
  assert.equal(extreme.run, 5);
  assert.equal(extreme.remainderMs, 250);
  assert.ok(extreme.droppedMs > 0, 'beyond cap drops named, not silent');
});
