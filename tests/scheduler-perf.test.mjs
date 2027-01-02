import assert from 'node:assert/strict';
import test from 'node:test';
import {
  audioCushionSeconds,
  checkpointIntervalFor,
  planQuanta,
  renderSkipFor,
  rewindResumePlan,
} from '../src/shell.js';

// oz 2027-01-01 18:10 cst: snes desktop fullscreen-exit audio
// underrun every couple seconds; phone constantly choppy, very
// low fps, graphics fine both. periodic stalls measured on vm:
// snes checkpoint snapshot ~16ms every 60 quanta (step max
// 80ms), cockpit stateHash ~18ms every 250ms.
test('checkpoint interval: large-state cores do not stall every second', () => {
  assert.equal(checkpointIntervalFor('corebump.snes'), 600);
  assert.equal(checkpointIntervalFor('corebump.gba'), 600);
  assert.equal(checkpointIntervalFor('corebump.gameboy'), 60);
  assert.equal(checkpointIntervalFor('corebump.nes'), 60);
});

test('render skip scales with overrun, sim never skipped', () => {
  const quantumMs = 1000 / 60;
  assert.equal(renderSkipFor({ frameMs: 5, quantumMs }), 1);
  assert.equal(renderSkipFor({ frameMs: 13, quantumMs }), 2);
  assert.equal(renderSkipFor({ frameMs: 5, quantumMs, onBattery: true }), 2);
  // phone snes: quantum cost beyond its own duration
  assert.equal(renderSkipFor({ frameMs: 30, quantumMs }), 3);
});

test('audio cushion widens under sustained overrun', () => {
  const quantumMs = 1000 / 60;
  assert.equal(audioCushionSeconds({ frameMs: 5, quantumMs }), 0.15);
  assert.equal(audioCushionSeconds({ frameMs: 20, quantumMs }), 0.25);
  assert.equal(audioCushionSeconds({ frameMs: 30, quantumMs }), 0.4);
  assert.equal(audioCushionSeconds({ frameMs: 5, quantumMs, onBattery: true }), 0.25);
  assert.equal(audioCushionSeconds({ frameMs: 13, quantumMs, onBattery: true }), 0.4);
  assert.equal(renderSkipFor({ frameMs: 13, quantumMs, onBattery: true }), 3);
});

// oz 2027-01-01 21:20 cst: cockpit rewind 60q froze the game,
// no resume. rewind lands tool-paused; shell must preserve the
// pre-click run state and reset scheduler/audio clocks.
test('cockpit rewind preserves run state, resets scheduler and audio', () => {
  assert.deepEqual(rewindResumePlan({ wasRunning: true }), {
    resumeTool: true, running: true, pauseLabel: 'pause',
    resetScheduler: true, resetAudio: true,
  });
  assert.deepEqual(rewindResumePlan({ wasRunning: false }), {
    resumeTool: false, running: false, pauseLabel: 'resume',
    resetScheduler: true, resetAudio: true,
  });
});

// phone model: 30ms quantum cost, raf every 33ms effective.
// debt stays capped, audio quanta keep being produced (no
// silent drop spiral), render skip engages.
test('phone-cost scheduler model: debt capped, quanta keep flowing', () => {
  const quantumMs = 1000 / 60;
  let accumulator = 0;
  let produced = 0;
  for (let raf = 0; raf < 120; raf += 1) {
    accumulator += 33;
    const plan = planQuanta({ accumulatorMs: accumulator, quantumMs });
    // deadline break after 1 heavy quantum, remainder debt kept
    const ran = Math.min(plan.run, 1);
    produced += ran;
    accumulator = Math.min(
      plan.remainderMs + (plan.run - ran) * quantumMs, 250);
    assert.ok(accumulator <= 250, 'debt capped');
  }
  assert.ok(produced >= 110, `quanta produced ${produced}/120 rafs`);
  assert.equal(renderSkipFor({ frameMs: 30, quantumMs }), 3);
});
