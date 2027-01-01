// shared test helpers: hand-assemble tiny programs from opcode words
// written directly from the behavioral spec's opcode table.

import { Chip8Core } from '../src/chip8-core.js';
import { keypadMaskToValues } from '../src/input.js';
import { base64ToBytes } from '../src/hash.js';
import { unpackDisplayPixels } from '../src/state-schema.js';

export function wordsToBytes(words) {
  const bytes = new Uint8Array(words.length * 2);
  words.forEach((word, index) => {
    bytes[index * 2] = (word >> 8) & 0xff;
    bytes[index * 2 + 1] = word & 0xff;
  });
  return bytes;
}

// program from words, with a jump-to-self appended so execution parks
// instead of falling into zero memory (which would run 0nnn no-ops).
export function programBytes(words) {
  const parkAddress = 0x200 + words.length * 2;
  return wordsToBytes([...words, 0x1000 | parkAddress]);
}

export function coreWith(words, config) {
  const core = new Chip8Core(config);
  core.loadMedia(programBytes(words));
  return core;
}

export function coreWithBytes(bytes, config) {
  const core = new Chip8Core(config);
  core.loadMedia(bytes);
  return core;
}

export function stepMask(core, mask) {
  core.setInputs('keypad', keypadMaskToValues(mask));
  return core.runQuantum();
}

export function stepMasks(core, masks) {
  let frame = null;
  for (const mask of masks) frame = stepMask(core, mask);
  return frame;
}

export function registers(core) {
  return core.getState().registers;
}

export function memoryByte(core, address) {
  return base64ToBytes(core.getState().memory)[address];
}

export function pixels(core) {
  return unpackDisplayPixels(base64ToBytes(core.getState().display));
}

export function pixelAt(core, x, y) {
  return pixels(core)[y * 64 + x];
}
