// oz 2027-01-01: dkc nintendo logo briefly changed the window
// aspect. hires (512 wide) / overscan (239 tall) frames must not
// resize the stage; presentation aspect is the declared display.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stablePresentationAspect } from '../src/shell.js';
import { SNES_VIDEO } from '../src/snes-core.js';

test('snes declared display aspect is stable across frame dims', () => {
  assert.equal(SNES_VIDEO.displayWidth, 256);
  assert.equal(SNES_VIDEO.displayHeight, 224);
  const normal = stablePresentationAspect(SNES_VIDEO);
  // frame dims are not an input: hires/overscan cannot move it
  assert.deepEqual(normal, { width: 256, height: 224, ratio: 256 / 224 });
  assert.notEqual(normal.ratio, 512 / 224);
  assert.notEqual(normal.ratio, 256 / 239);
});

test('cores without display dims fall back to declared video dims', () => {
  assert.deepEqual(
    stablePresentationAspect({ width: 160, height: 144 }),
    { width: 160, height: 144, ratio: 160 / 144 },
  );
});
