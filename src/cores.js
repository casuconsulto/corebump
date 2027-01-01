// core registry: the data the generic runtime, assembly profile, and
// shell run every core from. adding a core is adding a descriptor
// here; presentation, input, media routing, and control surfaces are
// descriptor data, never per-system shell code paths.

import {
  CHIP8_CORE_ID,
  CHIP8_CORE_VERSION,
  Chip8Core,
  chip8Declaration,
} from './chip8-core.js';
import {
  GAMEBOY_CORE_ID,
  GAMEBOY_CORE_VERSION,
  GameboyCore,
  gameboyDeclaration,
} from './gameboy-core.js';
import {
  NES_CORE_ID,
  NES_CORE_VERSION,
  NesCore,
  nesDeclaration,
} from './nes-core.js';
import {
  SNES_CORE_ID,
  SNES_CORE_VERSION,
  SnesCore,
  snesDeclaration,
} from './snes-core.js';
import {
  CHIP8_INPUT_MANIFEST,
  GAMEBOY_INPUT_MANIFEST,
  NES_INPUT_MANIFEST,
  SNES_INPUT_MANIFEST,
} from './input.js';

const CHIP8_KEYBOARD = {
  Digit1: 'key.1', Digit2: 'key.2', Digit3: 'key.3', Digit4: 'key.c',
  KeyQ: 'key.4', KeyW: 'key.5', KeyE: 'key.6', KeyR: 'key.d',
  KeyA: 'key.7', KeyS: 'key.8', KeyD: 'key.9', KeyF: 'key.e',
  KeyZ: 'key.a', KeyX: 'key.0', KeyC: 'key.b', KeyV: 'key.f',
};

const CHIP8_TOUCH_LAYOUT = [
  ['1', '2', '3', 'c'],
  ['4', '5', '6', 'd'],
  ['7', '8', '9', 'e'],
  ['a', '0', 'b', 'f'],
].map((row) => row.map((key) => ({ field: `key.${key}`, label: key })));

const GAMEBOY_KEYBOARD = {
  ArrowUp: 'dpad.up',
  ArrowDown: 'dpad.down',
  ArrowLeft: 'dpad.left',
  ArrowRight: 'dpad.right',
  KeyW: 'dpad.up',
  KeyS: 'dpad.down',
  KeyA: 'dpad.left',
  KeyD: 'dpad.right',
  KeyX: 'button.a',
  KeyK: 'button.a',
  KeyZ: 'button.b',
  KeyJ: 'button.b',
  Enter: 'start',
  ShiftLeft: 'select',
  ShiftRight: 'select',
};

const GAMEBOY_TOUCH_LAYOUT = [
  [{ field: 'dpad.up', label: 'up' }],
  [
    { field: 'dpad.left', label: 'left' },
    { field: 'dpad.right', label: 'right' },
  ],
  [{ field: 'dpad.down', label: 'down' }],
  [
    { field: 'button.b', label: 'b' },
    { field: 'button.a', label: 'a' },
  ],
  [
    { field: 'select', label: 'select' },
    { field: 'start', label: 'start' },
  ],
];

const NES_KEYBOARD = {
  ArrowUp: 'port1.dpad.up',
  ArrowDown: 'port1.dpad.down',
  ArrowLeft: 'port1.dpad.left',
  ArrowRight: 'port1.dpad.right',
  KeyW: 'port1.dpad.up',
  KeyS: 'port1.dpad.down',
  KeyA: 'port1.dpad.left',
  KeyD: 'port1.dpad.right',
  KeyX: 'port1.button.a',
  KeyK: 'port1.button.a',
  KeyZ: 'port1.button.b',
  KeyJ: 'port1.button.b',
  Enter: 'port1.start',
  ShiftLeft: 'port1.select',
  ShiftRight: 'port1.select',
};

const NES_TOUCH_LAYOUT = [
  [{ field: 'port1.dpad.up', label: 'up' }],
  [
    { field: 'port1.dpad.left', label: 'left' },
    { field: 'port1.dpad.right', label: 'right' },
  ],
  [{ field: 'port1.dpad.down', label: 'down' }],
  [
    { field: 'port1.button.b', label: 'b' },
    { field: 'port1.button.a', label: 'a' },
  ],
  [
    { field: 'port1.select', label: 'select' },
    { field: 'port1.start', label: 'start' },
  ],
];

const SNES_KEYBOARD = {
  ArrowUp: 'port1.dpad.up',
  ArrowDown: 'port1.dpad.down',
  ArrowLeft: 'port1.dpad.left',
  ArrowRight: 'port1.dpad.right',
  KeyW: 'port1.dpad.up',
  KeyS: 'port1.dpad.down',
  KeyA: 'port1.dpad.left',
  KeyD: 'port1.dpad.right',
  KeyX: 'port1.button.a',
  KeyK: 'port1.button.a',
  KeyZ: 'port1.button.b',
  KeyJ: 'port1.button.b',
  KeyC: 'port1.button.x',
  KeyV: 'port1.button.y',
  KeyQ: 'port1.bumper.l',
  KeyE: 'port1.bumper.r',
  Enter: 'port1.start',
  ShiftLeft: 'port1.select',
  ShiftRight: 'port1.select',
};

const SNES_TOUCH_LAYOUT = [
  [{ field: 'port1.dpad.up', label: 'up' }],
  [
    { field: 'port1.dpad.left', label: 'left' },
    { field: 'port1.dpad.right', label: 'right' },
  ],
  [{ field: 'port1.dpad.down', label: 'down' }],
  [
    { field: 'port1.bumper.l', label: 'l' },
    { field: 'port1.bumper.r', label: 'r' },
  ],
  [
    { field: 'port1.button.y', label: 'y' },
    { field: 'port1.button.x', label: 'x' },
  ],
  [
    { field: 'port1.button.b', label: 'b' },
    { field: 'port1.button.a', label: 'a' },
  ],
  [
    { field: 'port1.select', label: 'select' },
    { field: 'port1.start', label: 'start' },
  ],
];

export const CORE_REGISTRY = [
  {
    id: CHIP8_CORE_ID,
    version: CHIP8_CORE_VERSION,
    name: 'corebump chip-8 core',
    system: 'CHIP-8',
    inputManifest: CHIP8_INPUT_MANIFEST,
    mediaExtensions: ['.ch8'],
    fixtureId: 'corebump.fixture.chip8',
    declaration: chip8Declaration,
    create: (config = {}) => new Chip8Core({
      profile: config.profile ?? 'vip',
      seed: config.seed,
    }),
    defaultConfig: { profile: 'vip' },
    configFromSessionHeader: (header) => ({ profile: header.profile, seed: header.seed }),
    controls: {
      keyboard: CHIP8_KEYBOARD,
      touchLayout: CHIP8_TOUCH_LAYOUT,
      hint: 'keyboard keypad rows: 1234 / qwer / asdf / zxcv map to 123c / 456d / 789e / a0bf. fixture rom: 4/6 move x, 2/8 move y, any key counts.',
    },
  },
  {
    id: GAMEBOY_CORE_ID,
    version: GAMEBOY_CORE_VERSION,
    name: 'corebump game boy core',
    system: 'Game Boy (DMG)',
    inputManifest: GAMEBOY_INPUT_MANIFEST,
    mediaExtensions: ['.gb', '.gbc'],
    fixtureId: 'corebump.fixture.gameboy',
    declaration: gameboyDeclaration,
    create: () => new GameboyCore(),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: GAMEBOY_KEYBOARD,
      touchLayout: GAMEBOY_TOUCH_LAYOUT,
      hint: 'keyboard: arrows or wasd for the d-pad, x for a, z for b, enter for start, shift for select. fixture rom: right/left move the sprite, a counts presses.',
    },
  },
  {
    id: NES_CORE_ID,
    version: NES_CORE_VERSION,
    name: 'corebump nes core',
    system: 'NES (NTSC)',
    inputManifest: NES_INPUT_MANIFEST,
    mediaExtensions: ['.nes'],
    fixtureId: 'corebump.fixture.nes',
    declaration: nesDeclaration,
    create: () => new NesCore(),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: NES_KEYBOARD,
      touchLayout: NES_TOUCH_LAYOUT,
      hint: 'keyboard (port 1): arrows or wasd for the d-pad, x for a, z for b, enter for start, shift for select. fixture rom: right/left move the sprite, a counts presses.',
    },
  },
  {
    id: SNES_CORE_ID,
    version: SNES_CORE_VERSION,
    name: 'corebump snes core',
    system: 'SNES (NTSC)',
    inputManifest: SNES_INPUT_MANIFEST,
    mediaExtensions: ['.sfc', '.smc'],
    fixtureId: 'corebump.fixture.snes',
    declaration: snesDeclaration,
    create: () => new SnesCore(),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: SNES_KEYBOARD,
      touchLayout: SNES_TOUCH_LAYOUT,
      hint: 'keyboard (port 1): arrows or wasd for the d-pad, x/z/c/v for a/b/x/y, q/e for l/r, enter for start, shift for select. fixture rom: right/left move the sprite.',
    },
  },
];

export function coreDescriptor(coreId) {
  return CORE_REGISTRY.find((descriptor) => descriptor.id === coreId) ?? null;
}

export function coreDescriptorForMediaName(name) {
  const lower = String(name ?? '').toLowerCase();
  return CORE_REGISTRY.find(
    (descriptor) => descriptor.mediaExtensions.some((extension) => lower.endsWith(extension)),
  ) ?? null;
}

export function coreDescriptorForFixture(fixtureId) {
  return CORE_REGISTRY.find((descriptor) => descriptor.fixtureId === fixtureId) ?? null;
}
