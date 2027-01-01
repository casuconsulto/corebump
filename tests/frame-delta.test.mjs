import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FrameDeltaEncoder, FrameDeltaSpectator } from '../src/frame-delta.js';
import { HOMEBREW_PACK } from '../src/homebrew-pack.js';
import { Runtime, defaultRuntimeAssembly, runtimeAssemblyForCore } from '../src/runtime.js';

function runDelta(runtime, rom, quanta, input) {
  runtime.loadMedia(rom);
  const encoder = new FrameDeltaEncoder();
  const spectator = new FrameDeltaSpectator();
  let lastFrame = null;
  let lastOut = null;
  for (let q = 0; q < quanta; q += 1) {
    lastFrame = runtime.step(input(q));
    for (const message of encoder.encode(lastFrame)) {
      const out = spectator.receive(message);
      if (out?.video) lastOut = out;
    }
    assert.deepEqual([...lastOut.video.pixels], [...lastFrame.video.pixels], `exact pixels q${q}`);
  }
  return { encoder, spectator, lastFrame, lastOut };
}

test('frame-delta spectate: exact pixels, no rom, chip-8 fixture', () => {
  const { encoder, spectator } = runDelta(
    new Runtime(defaultRuntimeAssembly()), FIXTURE_ROM_BYTES, 300,
    (q) => ({ 'key.6': q % 120 < 60, 'key.4': q % 120 >= 60 }),
  );
  assert.equal(spectator.header.width, 64);
  assert.ok(encoder.stats.wireBytes / 300 < 512, 'delta wire well under raw frame');
  assert.ok(spectator.audioChunks.length > 0);
});

test('frame-delta spectate: gb pack rom exact, delta << raw framebuffer', () => {
  const libbet = HOMEBREW_PACK.find((e) => e.id === 'corebump.pack.libbet');
  const { encoder } = runDelta(
    new Runtime(runtimeAssemblyForCore('corebump.gameboy')), libbet.bytes, 300,
    (q) => ({ 'dpad.right': q % 180 < 90, 'button.a': q % 90 < 10 }),
  );
  const videoPerFrame = encoder.stats.videoWireBytes / 300;
  assert.ok(videoPerFrame < 23040 / 4, `video delta ${videoPerFrame}B/frame vs 23040 raw`);
});

test('frame-delta gap refuses guessed pixels until keyframe', () => {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  const encoder = new FrameDeltaEncoder();
  const spectator = new FrameDeltaSpectator();
  const first = encoder.encode(runtime.step({}));
  for (const message of first) spectator.receive(message);
  // drop a delta, then send the next: spectator must flag gap
  encoder.encode(runtime.step({ 'key.6': true }));
  const third = encoder.encode(runtime.step({ 'key.6': true }));
  // simulate fresh spectator that got header+keyframe, missed one,
  // by resetting needsKeyframe through a new header-less path:
  spectator.needsKeyframe = true;
  const out = spectator.receive(third[third.length - 1]);
  assert.equal(out.gap, true);
  encoder.requestKeyframe();
  const key = encoder.encode(runtime.step({}));
  const recovered = spectator.receive(key[key.length - 1]);
  assert.equal(recovered.keyframe, true);
  assert.ok(recovered.video.pixels.length === 64 * 32);
});
