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
  GAMEBOY_COLOR_CORE_ID,
  GAMEBOY_COLOR_CORE_VERSION,
  GAMEBOY_CORE_ID,
  GAMEBOY_CORE_VERSION,
  GameboyCore,
  gameboyColorDeclaration,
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
  GBA_CORE_ID,
  GBA_CORE_VERSION,
  GbaCore,
  gbaDeclaration,
} from './gba-core.js';
import {
  CHIP8_INPUT_MANIFEST,
  GAMEBOY_INPUT_MANIFEST,
  GBA_INPUT_MANIFEST,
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

const GAMEBOY_OVERLAY = {
  style: 'handheld',
  controls: [
    { field: 'dpad.up', label: '▲ up', shape: 'dpad', x: 13, y: 62, size: 11 },
    { field: 'dpad.left', label: '◀ left', shape: 'dpad', x: 6, y: 74, size: 11 },
    { field: 'dpad.right', label: 'right ▶', shape: 'dpad', x: 20, y: 74, size: 11 },
    { field: 'dpad.down', label: '▼ down', shape: 'dpad', x: 13, y: 86, size: 11 },
    { field: 'button.b', label: 'b', shape: 'round', x: 80, y: 80, size: 12 },
    { field: 'button.a', label: 'a', shape: 'round', x: 91, y: 70, size: 12 },
    { field: 'select', label: 'select', shape: 'pill', x: 42, y: 93, size: 12 },
    { field: 'start', label: 'start', shape: 'pill', x: 58, y: 93, size: 12 },
  ],
};

const CHIP8_OVERLAY = {
  style: 'keypad-grid',
  controls: CHIP8_TOUCH_LAYOUT.flatMap((row, r) => row.map((entry, c) => ({
    ...entry, shape: 'key', x: 62 + c * 11, y: 52 + r * 13, size: 10,
  }))),
};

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

const NES_OVERLAY = {
  style: 'rect-pad',
  controls: [
    { field: 'port1.dpad.up', label: '▲ up', shape: 'dpad', x: 13, y: 62, size: 11 },
    { field: 'port1.dpad.left', label: '◀ left', shape: 'dpad', x: 6, y: 74, size: 11 },
    { field: 'port1.dpad.right', label: 'right ▶', shape: 'dpad', x: 20, y: 74, size: 11 },
    { field: 'port1.dpad.down', label: '▼ down', shape: 'dpad', x: 13, y: 86, size: 11 },
    { field: 'port1.button.b', label: 'b', shape: 'round', x: 80, y: 76, size: 12 },
    { field: 'port1.button.a', label: 'a', shape: 'round', x: 92, y: 76, size: 12 },
    { field: 'port1.select', label: 'select', shape: 'pill', x: 42, y: 93, size: 12 },
    { field: 'port1.start', label: 'start', shape: 'pill', x: 58, y: 93, size: 12 },
  ],
};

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

const SNES_OVERLAY = {
  style: 'diamond-pad',
  controls: [
    { field: 'port1.bumper.l', label: 'l', shape: 'pill', x: 9, y: 8, size: 13 },
    { field: 'port1.bumper.r', label: 'r', shape: 'pill', x: 91, y: 8, size: 13 },
    { field: 'port1.dpad.up', label: '▲ up', shape: 'dpad', x: 13, y: 62, size: 11 },
    { field: 'port1.dpad.left', label: '◀ left', shape: 'dpad', x: 6, y: 74, size: 11 },
    { field: 'port1.dpad.right', label: 'right ▶', shape: 'dpad', x: 20, y: 74, size: 11 },
    { field: 'port1.dpad.down', label: '▼ down', shape: 'dpad', x: 13, y: 86, size: 11 },
    { field: 'port1.button.x', label: 'x', shape: 'round', x: 86, y: 58, size: 11 },
    { field: 'port1.button.y', label: 'y', shape: 'round', x: 75, y: 70, size: 11 },
    { field: 'port1.button.a', label: 'a', shape: 'round', x: 95, y: 70, size: 11 },
    { field: 'port1.button.b', label: 'b', shape: 'round', x: 86, y: 82, size: 11 },
    { field: 'port1.select', label: 'select', shape: 'pill', x: 42, y: 93, size: 12 },
    { field: 'port1.start', label: 'start', shape: 'pill', x: 58, y: 93, size: 12 },
  ],
};

const GBA_KEYBOARD = {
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
  KeyQ: 'bumper.l',
  KeyE: 'bumper.r',
  Enter: 'start',
  ShiftLeft: 'select',
  ShiftRight: 'select',
};

const GBA_TOUCH_LAYOUT = [
  [{ field: 'dpad.up', label: 'up' }],
  [
    { field: 'dpad.left', label: 'left' },
    { field: 'dpad.right', label: 'right' },
  ],
  [{ field: 'dpad.down', label: 'down' }],
  [
    { field: 'bumper.l', label: 'l' },
    { field: 'bumper.r', label: 'r' },
  ],
  [
    { field: 'button.b', label: 'b' },
    { field: 'button.a', label: 'a' },
  ],
  [
    { field: 'select', label: 'select' },
    { field: 'start', label: 'start' },
  ],
];

const GBA_OVERLAY = {
  style: 'handheld',
  controls: [
    { field: 'bumper.l', label: 'l', shape: 'pill', x: 9, y: 8, size: 13 },
    { field: 'bumper.r', label: 'r', shape: 'pill', x: 91, y: 8, size: 13 },
    { field: 'dpad.up', label: '▲ up', shape: 'dpad', x: 13, y: 62, size: 11 },
    { field: 'dpad.left', label: '◀ left', shape: 'dpad', x: 6, y: 74, size: 11 },
    { field: 'dpad.right', label: 'right ▶', shape: 'dpad', x: 20, y: 74, size: 11 },
    { field: 'dpad.down', label: '▼ down', shape: 'dpad', x: 13, y: 86, size: 11 },
    { field: 'button.b', label: 'b', shape: 'round', x: 80, y: 80, size: 12 },
    { field: 'button.a', label: 'a', shape: 'round', x: 91, y: 70, size: 12 },
    { field: 'select', label: 'select', shape: 'pill', x: 42, y: 93, size: 12 },
    { field: 'start', label: 'start', shape: 'pill', x: 58, y: 93, size: 12 },
  ],
};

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
      overlay: CHIP8_OVERLAY,
      hint: 'keyboard keypad rows: 1234 / qwer / asdf / zxcv map to 123c / 456d / 789e / a0bf. fixture rom: 4/6 move x, 2/8 move y, any key counts.',
    },
  },
  {
    id: GAMEBOY_CORE_ID,
    version: GAMEBOY_CORE_VERSION,
    name: 'corebump game boy core',
    system: 'Game Boy (DMG)',
    inputManifest: GAMEBOY_INPUT_MANIFEST,
    mediaExtensions: ['.gb'],
    fixtureId: 'corebump.fixture.gameboy',
    declaration: gameboyDeclaration,
    create: () => new GameboyCore(),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: GAMEBOY_KEYBOARD,
      touchLayout: GAMEBOY_TOUCH_LAYOUT,
      overlay: GAMEBOY_OVERLAY,
      hint: 'keyboard: arrows or wasd for the d-pad, x for a, z for b, enter for start, shift for select. fixture rom: right/left move the sprite, a counts presses.',
    },
  },
  {
    id: GAMEBOY_COLOR_CORE_ID,
    version: GAMEBOY_COLOR_CORE_VERSION,
    name: 'corebump game boy color core',
    system: 'Game Boy Color',
    inputManifest: GAMEBOY_INPUT_MANIFEST,
    mediaExtensions: ['.gbc'],
    fixtureId: 'corebump.fixture.gameboy-color',
    declaration: gameboyColorDeclaration,
    create: () => new GameboyCore({ system: 'cgb' }),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: GAMEBOY_KEYBOARD,
      touchLayout: GAMEBOY_TOUCH_LAYOUT,
      overlay: GAMEBOY_OVERLAY,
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
      overlay: NES_OVERLAY,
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
      overlay: SNES_OVERLAY,
      hint: 'keyboard (port 1): arrows or wasd for the d-pad, x/z/c/v for a/b/x/y, q/e for l/r, enter for start, shift for select. fixture rom: right/left move the sprite.',
    },
  },
  {
    id: GBA_CORE_ID,
    version: GBA_CORE_VERSION,
    name: 'corebump gba core',
    system: 'Game Boy Advance',
    inputManifest: GBA_INPUT_MANIFEST,
    mediaExtensions: ['.gba'],
    fixtureId: 'corebump.fixture.gba',
    declaration: gbaDeclaration,
    create: (config = {}) => new GbaCore({ backup: config.backup ?? null }),
    defaultConfig: {},
    configFromSessionHeader: () => ({}),
    controls: {
      keyboard: GBA_KEYBOARD,
      touchLayout: GBA_TOUCH_LAYOUT,
      overlay: GBA_OVERLAY,
      hint: 'keyboard: arrows or wasd for the d-pad, x for a, z for b, q/e for l/r, enter for start, shift for select. fixture rom: right/left move the sprite, a counts presses.',
    },
  },
];

export function coreDescriptor(coreId) {
  return CORE_REGISTRY.find((descriptor) => descriptor.id === coreId) ?? null;
}

export function coreDescriptorForMediaName(name, descriptors = CORE_REGISTRY) {
  const lower = String(name ?? '').toLowerCase();
  return descriptors.find(
    (descriptor) => descriptor.mediaExtensions.some((extension) => lower.endsWith(extension)),
  ) ?? null;
}

// header routing for the game boy family: a .gb/.gbc image whose
// header declares color support (0x0143 = 0x80 gb-compatible or
// 0xc0 color-only) or an mbc5 cartridge type (0x0147 in
// 0x19-0x1e) routes to the color core
// regardless of extension; anything else routes by extension. if
// the preferred core refuses the image at inspect, the sibling
// game boy core is tried; when both refuse, the result keeps the
// preferred core and its named refusal reason, so a refused entry
// names why its preferred core said no. non-game-boy media route
// by extension exactly as before. returns null when no descriptor
// claims the name, else { descriptor, preferredDescriptor,
// routedBy: 'header' | 'extension' | 'sibling-fallback',
// inspected, reason } where inspected/reason come from the
// preferred (or fallback-accepting) core's inspectMedia.
export function routeCoreForMedia(name, bytes, descriptors = CORE_REGISTRY) {
  const extensionDescriptor = coreDescriptorForMediaName(name, descriptors);
  if (extensionDescriptor === null) return null;
  const dmgDescriptor = descriptors.find(
    (descriptor) => descriptor.mediaExtensions.includes('.gb')
      && !descriptor.mediaExtensions.includes('.gbc'),
  ) ?? null;
  const colorDescriptor = descriptors.find(
    (descriptor) => descriptor.mediaExtensions.includes('.gbc'),
  ) ?? null;
  const isGameboyFamily = extensionDescriptor === dmgDescriptor
    || extensionDescriptor === colorDescriptor;
  let preferred = extensionDescriptor;
  let routedBy = 'extension';
  if (isGameboyFamily && colorDescriptor !== null
    && bytes instanceof Uint8Array && bytes.length > 0x0147) {
    const colorHeader = bytes[0x0143] === 0x80 || bytes[0x0143] === 0xc0;
    const mbc5Type = bytes[0x0147] >= 0x19 && bytes[0x0147] <= 0x1e;
    if (colorHeader || mbc5Type) {
      preferred = colorDescriptor;
      routedBy = preferred === extensionDescriptor ? 'extension' : 'header';
    }
  }
  const inspect = (descriptor) => {
    if (typeof descriptor.create !== 'function') return { inspected: null, reason: null };
    const core = descriptor.create();
    if (typeof core.inspectMedia !== 'function') return { inspected: null, reason: null };
    try {
      return { inspected: core.inspectMedia(bytes), reason: null };
    } catch (error) {
      return { inspected: null, reason: error.message };
    }
  };
  const preferredResult = inspect(preferred);
  if (preferredResult.reason === null) {
    return {
      descriptor: preferred,
      preferredDescriptor: preferred,
      routedBy,
      inspected: preferredResult.inspected,
      reason: null,
    };
  }
  if (isGameboyFamily) {
    const sibling = preferred === colorDescriptor ? dmgDescriptor : colorDescriptor;
    if (sibling !== null && sibling !== preferred) {
      const siblingResult = inspect(sibling);
      if (siblingResult.reason === null) {
        return {
          descriptor: sibling,
          preferredDescriptor: preferred,
          routedBy: 'sibling-fallback',
          inspected: siblingResult.inspected,
          reason: null,
        };
      }
    }
  }
  return {
    descriptor: preferred,
    preferredDescriptor: preferred,
    routedBy,
    inspected: null,
    reason: preferredResult.reason,
  };
}

export function coreDescriptorForFixture(fixtureId) {
  return CORE_REGISTRY.find((descriptor) => descriptor.fixtureId === fixtureId) ?? null;
}
