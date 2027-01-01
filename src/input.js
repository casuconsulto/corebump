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

// the nes core consumes two standard controllers. each port declares
// exactly the same eight fields (d-pad, a, b, start, select); the
// runtime frame carries both ports, field names prefixed by port so
// one packed frame (two bytes) covers the whole declaration and no
// undeclared field can ride along. base pad translation (face.1 to
// button.a, face.2 to button.b, the other six face buttons and every
// stick/bumper/trigger/home field unserved) happens before a frame
// exists, per port.
export const NES_CONTROLLER_FIELDS = [
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'button.a', 'button.b', 'start', 'select',
];

export const NES_PORT_IDS = ['controller-1', 'controller-2'];

export const NES_FIELDS = [
  ...NES_CONTROLLER_FIELDS.map((field) => `port1.${field}`),
  ...NES_CONTROLLER_FIELDS.map((field) => `port2.${field}`),
];

export const NES_INPUT_MANIFEST = createInputManifest({
  port: 'controllers',
  extension: null,
  fields: NES_FIELDS,
});

// per-port manifests: the declaration each physical port carries. the
// combined manifest above is what the runtime packs; its hash covers
// both ports, so a replay recorded against a different subset or a
// single port is refused, not reinterpreted.
export const NES_PORT_MANIFESTS = NES_PORT_IDS.map((portId) => createInputManifest({
  port: portId,
  extension: null,
  fields: NES_CONTROLLER_FIELDS,
}));

export const NES_BASE_PAD_TO_CONTROLLER = {
  'dpad.up': 'dpad.up',
  'dpad.down': 'dpad.down',
  'dpad.left': 'dpad.left',
  'dpad.right': 'dpad.right',
  'face.1': 'button.a',
  'face.2': 'button.b',
  start: 'start',
  select: 'select',
};

// translate one base pad state into one port's worth of frame fields
// (port is 1 or 2). unserved base pad fields never enter the result.
export function translateBasePadToNesValues(basePadState, port = 1) {
  if (port !== 1 && port !== 2) {
    throw new Error(`nes base pad translation port must be 1 or 2, got ${port}`);
  }
  const values = {};
  for (const field of NES_CONTROLLER_FIELDS) values[`port${port}.${field}`] = 0;
  for (const [baseField, controllerField] of Object.entries(NES_BASE_PAD_TO_CONTROLLER)) {
    if (basePadState[baseField]) values[`port${port}.${controllerField}`] = 1;
  }
  return values;
}

// shift-register order per port is a, b, select, start, up, down,
// left, right (behavioral spec, controllers). a port mask packs that
// order into bits 0-7; the core latches masks, frames carry fields.
export const NES_SHIFT_ORDER = [
  'button.a', 'button.b', 'select', 'start',
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
];

export function nesPortValuesToMask(values) {
  const declared = new Set(NES_CONTROLLER_FIELDS);
  let mask = 0;
  for (const [field, value] of Object.entries(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
    if (value) mask |= 1 << NES_SHIFT_ORDER.indexOf(field);
  }
  return mask;
}

export function nesFrameValuesToMasks(values) {
  const declared = new Set(NES_FIELDS);
  for (const field of Object.keys(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
  }
  return [1, 2].map((port) => {
    const portValues = {};
    for (const field of NES_CONTROLLER_FIELDS) {
      portValues[field] = values[`port${port}.${field}`] ? 1 : 0;
    }
    return nesPortValuesToMask(portValues);
  });
}

export function nesMasksToFrameValues(masks) {
  const values = {};
  masks.forEach((mask, portIndex) => {
    NES_SHIFT_ORDER.forEach((field, bit) => {
      values[`port${portIndex + 1}.${field}`] = (mask >> bit) & 1;
    });
  });
  return values;
}

// the snes core consumes two standard joypads. each port declares
// exactly twelve fields: d-pad, the four face buttons a/b/x/y, the
// two bumpers l/r, start, select (reader spec, input declaration:
// the eight-face-button base pad earning its keep — eight non-dpad
// buttons, all served, none synthesized). the runtime frame carries
// both ports, field names prefixed by port, twenty-four declared
// fields packed into three bytes. base pad translation by name:
// face.1..face.4 are a/b/x/y, bumper.left/right are l/r, dpad,
// start, and select are themselves; sticks, triggers, home, and
// face.5..face.8 are unserved. translation happens before a frame
// exists, per port.
export const SNES_CONTROLLER_FIELDS = [
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'button.a', 'button.b', 'button.x', 'button.y',
  'bumper.l', 'bumper.r', 'start', 'select',
];

export const SNES_PORT_IDS = ['controller-1', 'controller-2'];

export const SNES_FIELDS = [
  ...SNES_CONTROLLER_FIELDS.map((field) => `port1.${field}`),
  ...SNES_CONTROLLER_FIELDS.map((field) => `port2.${field}`),
];

export const SNES_INPUT_MANIFEST = createInputManifest({
  port: 'controllers',
  extension: null,
  fields: SNES_FIELDS,
});

export const SNES_PORT_MANIFESTS = SNES_PORT_IDS.map((portId) => createInputManifest({
  port: portId,
  extension: null,
  fields: SNES_CONTROLLER_FIELDS,
}));

export const SNES_BASE_PAD_TO_CONTROLLER = {
  'dpad.up': 'dpad.up',
  'dpad.down': 'dpad.down',
  'dpad.left': 'dpad.left',
  'dpad.right': 'dpad.right',
  'face.1': 'button.a',
  'face.2': 'button.b',
  'face.3': 'button.x',
  'face.4': 'button.y',
  'bumper.left': 'bumper.l',
  'bumper.right': 'bumper.r',
  start: 'start',
  select: 'select',
};

export function translateBasePadToSnesValues(basePadState, port = 1) {
  if (port !== 1 && port !== 2) {
    throw new Error(`snes base pad translation port must be 1 or 2, got ${port}`);
  }
  const values = {};
  for (const field of SNES_CONTROLLER_FIELDS) values[`port${port}.${field}`] = 0;
  for (const [baseField, controllerField] of Object.entries(SNES_BASE_PAD_TO_CONTROLLER)) {
    if (basePadState[baseField]) values[`port${port}.${controllerField}`] = 1;
  }
  return values;
}

// serial order per port is b, y, select, start, up, down, left,
// right, a, x, l, r, then four zero bits, then 1s (reader spec,
// joypads). a port mask packs that order into bits 0-11; the core
// latches masks, frames carry fields.
export const SNES_SERIAL_ORDER = [
  'button.b', 'button.y', 'select', 'start',
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'button.a', 'button.x', 'bumper.l', 'bumper.r',
];

export function snesPortValuesToMask(values) {
  const declared = new Set(SNES_CONTROLLER_FIELDS);
  let mask = 0;
  for (const [field, value] of Object.entries(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
    if (value) mask |= 1 << SNES_SERIAL_ORDER.indexOf(field);
  }
  return mask;
}

export function snesFrameValuesToMasks(values) {
  const declared = new Set(SNES_FIELDS);
  for (const field of Object.keys(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
  }
  return [1, 2].map((port) => {
    const portValues = {};
    for (const field of SNES_CONTROLLER_FIELDS) {
      portValues[field] = values[`port${port}.${field}`] ? 1 : 0;
    }
    return snesPortValuesToMask(portValues);
  });
}

export function snesMasksToFrameValues(masks) {
  const values = {};
  masks.forEach((mask, portIndex) => {
    SNES_SERIAL_ORDER.forEach((field, bit) => {
      values[`port${portIndex + 1}.${field}`] = (mask >> bit) & 1;
    });
  });
  return values;
}

// the gba core consumes exactly ten buttons: d-pad, a, b, l, r,
// start, select (reader spec section 7). the roadmap's eight-button
// base pad subset: dpad, a/b, l/r, start/select served; face.3-face.8,
// sticks, triggers, and home are unserved. translation by name happens
// before a frame exists, so replay carries only these ten fields in
// two packed bytes.
export const GBA_FIELDS = [
  'dpad.up', 'dpad.down', 'dpad.left', 'dpad.right',
  'button.a', 'button.b', 'bumper.l', 'bumper.r', 'start', 'select',
];

export const GBA_INPUT_MANIFEST = createInputManifest({
  port: 'joypad',
  extension: null,
  fields: GBA_FIELDS,
});

export const GBA_BASE_PAD_TO_JOYPAD = {
  'dpad.up': 'dpad.up',
  'dpad.down': 'dpad.down',
  'dpad.left': 'dpad.left',
  'dpad.right': 'dpad.right',
  'face.1': 'button.a',
  'face.2': 'button.b',
  'bumper.left': 'bumper.l',
  'bumper.right': 'bumper.r',
  start: 'start',
  select: 'select',
};

export function translateBasePadToGbaValues(basePadState) {
  const values = {};
  for (const field of GBA_FIELDS) values[field] = 0;
  for (const [baseField, joypadField] of Object.entries(GBA_BASE_PAD_TO_JOYPAD)) {
    if (basePadState[baseField]) values[joypadField] = 1;
  }
  return values;
}

// KEYINPUT bit order (reader spec section 7): a, b, select, start,
// right, left, up, down, r, l. a mask packs pressed=1 in that order;
// the core inverts for the active-low register.
export const GBA_KEYINPUT_ORDER = [
  'button.a', 'button.b', 'select', 'start',
  'dpad.right', 'dpad.left', 'dpad.up', 'dpad.down',
  'bumper.r', 'bumper.l',
];

export function gbaValuesToMask(values) {
  const declared = new Set(GBA_FIELDS);
  let mask = 0;
  for (const [field, value] of Object.entries(values)) {
    if (!declared.has(field)) {
      throw new Error(`undeclared input field in frame: ${field}`);
    }
    if (value) mask |= 1 << GBA_KEYINPUT_ORDER.indexOf(field);
  }
  return mask;
}

export function gbaMaskToValues(mask) {
  const values = {};
  GBA_KEYINPUT_ORDER.forEach((field, bit) => {
    values[field] = (mask >> bit) & 1;
  });
  return values;
}
