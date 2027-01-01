// default assembly profile: the curated, versioned manifest of
// first-party components bundled for offline and enabled out of the
// box. shipped in package, included in the bundle, and enabled in the
// active profile are three distinct states; the default profile has
// all three true for every component. the profile is inspectable as a
// list (the shell displays it) and assembly is reproducible from it.
// first-party components use the same public api as everyone else and
// are pre-granted exactly their declared permissions here.

import { FIXTURE_ATLAS_PACK } from './atlas.js';
import { CHIP8_CORE_ID, CHIP8_CORE_VERSION, CHIP8_DEFAULT_SEED } from './chip8-core.js';
import { CHIP8_INPUT_MANIFEST } from './input.js';
import { RUNTIME_API_VERSION } from './runtime.js';

export const DEFAULT_ASSEMBLY_PROFILE = {
  id: 'corebump.default',
  version: 1,
  kind: 'assembly-profile',
  core: {
    id: CHIP8_CORE_ID,
    version: CHIP8_CORE_VERSION,
    profile: 'vip',
    seed: CHIP8_DEFAULT_SEED,
  },
  inputManifest: {
    port: CHIP8_INPUT_MANIFEST.port,
    extension: CHIP8_INPUT_MANIFEST.extension,
    fields: [...CHIP8_INPUT_MANIFEST.fields],
    hash: CHIP8_INPUT_MANIFEST.hash,
  },
  components: [
    {
      id: CHIP8_CORE_ID,
      kind: 'core',
      version: CHIP8_CORE_VERSION,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.runtime',
      kind: 'runtime',
      version: RUNTIME_API_VERSION,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.shell',
      kind: 'shell',
      version: 1,
      permissions: ['storage'],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.control-surface.touch-keypad',
      kind: 'control-surface',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.control-surface.keyboard-keypad',
      kind: 'control-surface',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: FIXTURE_ATLAS_PACK.id,
      kind: 'data-pack',
      version: FIXTURE_ATLAS_PACK.version,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.fixture.chip8',
      kind: 'media',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'hand-authored fixture rom, rights clean, bundled so the offline file plays before any rom is dragged in',
    },
  ],
};

// resolve an assembly profile into the resolved assembly the runtime
// accepts. the runtime itself knows nothing about profiles or
// registries beyond this object.
export function runtimeAssemblyFromProfile(profile, seedOverride) {
  return {
    coreId: profile.core.id,
    coreVersion: profile.core.version,
    profile: profile.core.profile,
    seed: seedOverride ?? profile.core.seed,
    inputManifest: CHIP8_INPUT_MANIFEST,
  };
}
