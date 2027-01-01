// visual frame-check harness (oz acceptance ruling 2027-01-01):
// tests render actual screens headless, several frames at a time,
// and check across them -- frame hashes, blank/alternating
// corruption signatures, region (hud/text) stability -- instead of
// asserting single-frame non-blankness. reference hashes recorded
// in the test files carry provenance (rom id, quantum index, input
// script, core version); a hash change is a rendering change to
// explain, not a number to blindly re-record.

import { createHash } from 'node:crypto';

export function frameHash(pixels) {
  return createHash('sha256').update(pixels).digest('hex');
}

export function regionHash(pixels, width, x0, y0, x1, y1) {
  const hash = createHash('sha256');
  for (let y = y0; y < y1; y += 1) {
    hash.update(pixels.subarray(y * width + x0, y * width + x1));
  }
  return hash.digest('hex');
}

// run `quanta` quanta, returning every emitted frame's pixels.
export function captureFrames(core, quanta, inputAt = () => ({})) {
  const frames = [];
  for (let q = 0; q < quanta; q += 1) {
    core.setInputs('controller-1', inputAt(q));
    core.setInputs('controller-2', {});
    const frame = core.runQuantum();
    if (frame.fault !== null) {
      throw new Error(`fault at quantum ${q}: ${JSON.stringify(frame.fault)}`);
    }
    frames.push(frame.video.pixels);
  }
  return frames;
}

export function analyzeFrames(frames, { width, warmup = 0 } = {}) {
  const hashes = frames.map(frameHash);
  const blank = [];
  frames.forEach((pixels, index) => {
    if (index >= warmup && new Set(pixels).size <= 1) blank.push(index);
  });
  // alternating corruption signature: A B A B with A != B over at
  // least 6 consecutive frames after warmup.
  const alternating = [];
  for (let start = warmup; start + 5 < hashes.length; start += 1) {
    const [a, b] = [hashes[start], hashes[start + 1]];
    if (a === b) continue;
    let run = 2;
    while (start + run < hashes.length
      && hashes[start + run] === (run % 2 === 0 ? a : b)) run += 1;
    if (run >= 6) {
      alternating.push({ start, run });
      start += run - 1;
    }
  }
  let repeats = 0;
  for (let index = Math.max(1, warmup); index < hashes.length; index += 1) {
    if (hashes[index] === hashes[index - 1]) repeats += 1;
  }
  return {
    hashes,
    blank,
    alternating,
    repeats,
    unique: new Set(hashes.slice(warmup)).size,
    // hud/text region: top 32 rows, hashed per frame.
    hudHashes: frames.map((pixels) => regionHash(pixels, width, 0, 0, width, 32)),
  };
}
