// input model: the universal base pad declaration, the keypad
// platform-standard extension, and frame encoding generated from a
// declared consumed subset. frames carry only declared fields, packed
// as bits in canonical declaration order (field i is byte i>>3,
// bit i&7, least significant bit first within each byte).

import { canonicalHashHex } from './hash.js';

export const BASE_PAD_FIELDS = [
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'stick.left.x', 'stick.left.y', 'stick.left.click',
  'stick.right.x', 'stick.right.y', 'stick.right.click',
  'face.1', 'face.2', 'face.3', 'face.4',
  'face.5', 'face.6', 'face.7', 'face.8',
  'bumper.left', 'bumper.right',
  'trigger.left', 'trigger.right',
  'start', 'select', 'home',
];

export const BASE_PAD_DECLARATION = {
  id: 'corebump.base-pad',
  version: 1,
  fields: BASE_PAD_FIELDS,
  note: 'universal gamepad schema. cores declare the subset they consume; only that subset is served and only that subset appears in frames.',
};

// the chip-8 core consumes the keypad extension, not base pad fields.
// physical controls (keyboard, touch, base pad) are translated into
// keypad values by the shell/control surface before a frame exists,
// so replay and netplay carry key-value frames only.
export const KEYPAD_FIELDS = [
  'key.0', 'key.1', 'key.2', 'key.3',
  'key.4', 'key.5', 'key.6', 'key.7',
  'key.8', 'key.9', 'key.a', 'key.b',
  'key.c', 'key.d', 'key.e', 'key.f',
];

export function createInputManifest({ port, fields, extension = null }) {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error('input manifest needs at least one declared field');
  }
  if (new Set(fields).size !== fields.length) {
    throw new Error('input manifest fields must be unique');
  }
  const manifest = {
    port,
    extension,
    fields: [...fields],
    encoding: 'packed-bits-canonical-order-v1',
    frameByteLength: Math.ceil(fields.length / 8),
  };
  manifest.hash = canonicalHashHex({
    port: manifest.port,
    extension: manifest.extension,
    fields: manifest.fields,
    encoding: manifest.encoding,
  });
  return manifest;
}

export const CHIP8_INPUT_MANIFEST = createInputManifest({
  port: 'keypad',
  extension: 'corebump.keypad-extension',
  fields: KEYPAD_FIELDS,
});

export function encodeInputFrame(manifest, values) {
  const declared = new Set(manifest.fields);
  for (const field of Object.keys(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
  }
  const bytes = new Uint8Array(manifest.frameByteLength);
  manifest.fields.forEach((field, index) => {
    if (values[field]) bytes[index >> 3] |= 1 << (index & 7);
  });
  return bytes;
}

export function decodeInputFrame(manifest, bytes) {
  if (bytes.length !== manifest.frameByteLength) {
    throw new Error(`input frame must be ${manifest.frameByteLength} bytes, got ${bytes.length}`);
  }
  const values = {};
  manifest.fields.forEach((field, index) => {
    values[field] = (bytes[index >> 3] >> (index & 7)) & 1;
  });
  return values;
}

export function keypadMaskToValues(mask) {
  const values = {};
  KEYPAD_FIELDS.forEach((field, key) => {
    values[field] = (mask >> key) & 1;
  });
  return values;
}

export function keypadValuesToMask(values) {
  const declared = new Set(KEYPAD_FIELDS);
  let mask = 0;
  for (const [field, value] of Object.entries(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
    if (value) mask |= 1 << KEYPAD_FIELDS.indexOf(field);
  }
  return mask;
}

// the game boy core consumes exactly eight joypad bits: d-pad, a, b,
// start, select. base pad translation (face.1 to button.a, face.2 to
// button.b, the other six face buttons unserved) is a shell control
// surface job done before a frame exists, so replay and netplay carry
// only these eight fields in one byte.
export const GAMEBOY_FIELDS = [
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'button.a', 'button.b', 'start', 'select',
];

export const GAMEBOY_INPUT_MANIFEST = createInputManifest({
  port: 'joypad',
  extension: null,
  fields: GAMEBOY_FIELDS,
});

export const GAMEBOY_BASE_PAD_TO_JOYPAD = {
  'dpad.up': 'dpad.up',
  'dpad.down': 'dpad.down',
  'dpad.left': 'dpad.left',
  'dpad.right': 'dpad.right',
  'face.1': 'button.a',
  'face.2': 'button.b',
  start: 'start',
  select: 'select',
};

export function gameboyMaskToValues(mask) {
  const values = {};
  GAMEBOY_FIELDS.forEach((field, index) => {
    values[field] = (mask >> index) & 1;
  });
  return values;
}

export function gameboyValuesToMask(values) {
  const declared = new Set(GAMEBOY_FIELDS);
  let mask = 0;
  for (const [field, value] of Object.entries(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
    if (value) mask |= 1 << GAMEBOY_FIELDS.indexOf(field);
  }
  return mask;
}

export function translateBasePadToGameboyValues(basePadState) {
  const values = {};
  for (const field of GAMEBOY_FIELDS) values[field] = 0;
  for (const [baseField, joypadField] of Object.entries(GAMEBOY_BASE_PAD_TO_JOYPAD)) {
    if (basePadState[baseField]) values[joypadField] = 1;
  }
  return values;
}
