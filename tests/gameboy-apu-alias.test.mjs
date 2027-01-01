// apu aliasing regression (oz 2027-01-01: crystalis gbc constant
// persistent high-pitched noise, same note, triggering in time with
// the other voices). point sampling aliased ultrasonic channel
// content to a full-amplitude whine; sampling is now integrated
// over each sample interval. synthetic programs only, no roms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameboyCore } from '../src/gameboy-core.js';
import { makeGameboyImage } from '../tools/make-gameboy-fixture.mjs';

const write = (value, register) => [0x3e, value, 0xe0, register];
// power on, master volume full, all channels routed both sides.
const BASE = [...write(0x80, 0x26), ...write(0x77, 0x24), ...write(0xff, 0x25)];

function leftSamples(code, quanta = 30) {
  const core = new GameboyCore({ system: 'cgb' });
  core.loadMedia(makeGameboyImage({
    romSize: 32768, type: 0x00, title: 'APU', colorFlag: 0xc0,
    code: [...code, 0x18, 0xfe],
  }));
  const samples = [];
  for (let quantum = 0; quantum < quanta; quantum += 1) {
    const frame = core.runQuantum();
    if (quantum >= 5) {
      samples.push(...frame.audio.samples.filter((_, index) => index % 2 === 0));
    }
  }
  return samples;
}

function acRms(samples) {
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return Math.sqrt(
    samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length,
  );
}

test('ultrasonic square/wave/noise do not alias to a full-amplitude whine', () => {
  // ch2 frequency register 2047 = 131072hz; point sampling gave
  // ac rms 0.25 at ~12.9khz, interval averaging leaves the mean.
  const square = leftSamples([
    ...BASE, ...write(0x80, 0x16), ...write(0xf0, 0x17),
    ...write(0xff, 0x18), ...write(0x87, 0x19),
  ]);
  assert.ok(acRms(square) < 0.06, `ultrasonic square ac rms ${acRms(square)}`);

  // ch3 frequency register 2047 = 65536hz wave.
  const waveLoad = [0x21, 0x30, 0xff,
    ...Array.from({ length: 16 }, (_, i) => [0x36, i < 8 ? 0xff : 0x00, 0x23]).flat()];
  const wave = leftSamples([
    ...BASE, ...waveLoad, ...write(0x80, 0x1a), ...write(0x20, 0x1c),
    ...write(0xff, 0x1d), ...write(0x87, 0x1e),
  ]);
  assert.ok(acRms(wave) < 0.08, `ultrasonic wave ac rms ${acRms(wave)}`);

  // ch4 fastest noise clock (nr43 0x00).
  const noise = leftSamples([
    ...BASE, ...write(0xf0, 0x21), ...write(0x00, 0x22), ...write(0x80, 0x23),
  ]);
  assert.ok(acRms(noise) < 0.11, `fast noise ac rms ${acRms(noise)}`);
});

test('audible tones survive interval averaging', () => {
  // ch2 register 1750 = 440hz, duty 2, full volume.
  const tone = leftSamples([
    ...BASE, ...write(0x80, 0x16), ...write(0xf0, 0x17),
    ...write(1750 & 0xff, 0x18), ...write(0x80 | (1750 >> 8), 0x19),
  ]);
  assert.ok(acRms(tone) > 0.2, `440hz ac rms ${acRms(tone)}`);
  const mean = tone.reduce((sum, value) => sum + value, 0) / tone.length;
  let crossings = 0;
  for (let index = 1; index < tone.length; index += 1) {
    if ((tone[index - 1] - mean) * (tone[index] - mean) < 0) crossings += 1;
  }
  const hz = crossings / 2 / (tone.length / 48000);
  assert.ok(Math.abs(hz - 440) / 440 < 0.02, `tone ${hz}hz`);
});

test('dac-off and length-expired channels emit no spurious tone', () => {
  // route ch2 only; boot ch1 dac stays unrouted.
  const routed = [...write(0x80, 0x26), ...write(0x77, 0x24), ...write(0x22, 0x25)];
  const dacOff = leftSamples([
    ...routed, ...write(0x80, 0x16), ...write(0xf0, 0x17),
    ...write(0xd6, 0x18), ...write(0x86, 0x19), ...write(0x00, 0x17),
  ]);
  assert.ok(acRms(dacOff) < 1e-9, `dac-off ac rms ${acRms(dacOff)}`);
  assert.ok(dacOff.every((value) => value === 0));

  const expired = leftSamples([
    ...routed, ...write(0xbf, 0x16), ...write(0xf0, 0x17),
    ...write(0xd6, 0x18), ...write(0xc6, 0x19),
  ]);
  // after expiry the dac is still on: constant dc, no tone.
  const tail = expired.slice(-4800);
  assert.ok(acRms(tail) < 1e-9, `length-expired ac rms ${acRms(tail)}`);
});

test('snapshot carries filter state: restore-continue audio identical', () => {
  const code = [
    ...BASE, ...write(0x80, 0x16), ...write(0xf0, 0x17),
    ...write(0xff, 0x18), ...write(0x87, 0x19),
    ...write(0xf0, 0x21), ...write(0x00, 0x22), ...write(0x80, 0x23),
    0x18, 0xfe,
  ];
  const image = makeGameboyImage({
    romSize: 32768, type: 0x00, title: 'APU', colorFlag: 0xc0, code,
  });
  const original = new GameboyCore({ system: 'cgb' });
  original.loadMedia(image);
  for (let quantum = 0; quantum < 7; quantum += 1) original.runQuantum();
  const snapshot = JSON.parse(JSON.stringify(original.snapshot()));
  const restored = new GameboyCore({ system: 'cgb' });
  restored.loadMedia(image);
  restored.restore(snapshot);
  for (let quantum = 0; quantum < 10; quantum += 1) {
    const expected = original.runQuantum();
    const actual = restored.runQuantum();
    assert.deepEqual([...actual.audio.samples], [...expected.audio.samples]);
    assert.equal(restored.stateHash(), original.stateHash());
  }
});
