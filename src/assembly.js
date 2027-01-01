// default assembly profile: the curated, versioned manifest of
// first-party components bundled for offline and enabled out of the
// box. shipped in package, included in the bundle, and enabled in the
// active profile are three distinct states; the default profile has
// all three true for every component. the profile is inspectable as a
// list (the shell displays it) and assembly is reproducible from it.
// first-party components use the same public api as everyone else and
// are pre-granted exactly their declared permissions here.
//
// slice 1: the profile carries every registered core. the shell picks
// a core by media extension, fixture, or saved session header, all
// from registry data; profile.core and profile.inputManifest remain
// the slice-zero default (chip-8) for compatibility.

import { FIXTURE_ATLAS_PACK } from './atlas.js';
import { CHIP8_CORE_ID, CHIP8_CORE_VERSION, CHIP8_DEFAULT_SEED } from './chip8-core.js';
import { CORE_REGISTRY, coreDescriptor } from './cores.js';
import { CHIP8_INPUT_MANIFEST } from './input.js';
import { RUNTIME_API_VERSION } from './runtime.js';

export const DEFAULT_ASSEMBLY_PROFILE = {
  id: 'corebump.default',
  version: 7,
  kind: 'assembly-profile',
  core: {
    id: CHIP8_CORE_ID,
    version: CHIP8_CORE_VERSION,
    profile: 'vip',
    seed: CHIP8_DEFAULT_SEED,
  },
  cores: CORE_REGISTRY.map((descriptor) => ({
    id: descriptor.id,
    version: descriptor.version,
    system: descriptor.system,
    mediaExtensions: [...descriptor.mediaExtensions],
    fixtureId: descriptor.fixtureId,
    inputManifest: {
      port: descriptor.inputManifest.port,
      extension: descriptor.inputManifest.extension,
      fields: [...descriptor.inputManifest.fields],
      hash: descriptor.inputManifest.hash,
    },
  })),
  inputManifest: {
    port: CHIP8_INPUT_MANIFEST.port,
    extension: CHIP8_INPUT_MANIFEST.extension,
    fields: [...CHIP8_INPUT_MANIFEST.fields],
    hash: CHIP8_INPUT_MANIFEST.hash,
  },
  components: [
    ...CORE_REGISTRY.map((descriptor) => ({
      id: descriptor.id,
      kind: 'core',
      version: descriptor.version,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
    })),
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
      version: 3,
      permissions: ['storage'],
      shipped: true,
      included: true,
      enabled: true,
    },
    {
      id: 'corebump.control-surface.touch',
      kind: 'control-surface',
      version: 2,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'touch layout is per-core descriptor data; one generic surface renders it',
    },
    {
      id: 'corebump.control-surface.keyboard',
      kind: 'control-surface',
      version: 2,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'keyboard mapping is per-core descriptor data; one generic surface applies it',
    },
    {
      id: 'corebump.atlas-layers',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'atlas layer stack, ingestion claims, verification gates',
    },
    {
      id: 'corebump.observation',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'semantic observation language, diffs, budgeted drill-down',
    },
    {
      id: 'corebump.scenario',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'scenario dsl: js builder + constrained plain language, harness, suite packs',
    },
    {
      id: 'corebump.library',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'registry + bookkeeping resolver; optional, never gatekeeper',
    },
    {
      id: 'corebump.component',
      kind: 'component',
      version: 1,
      permissions: ['storage'],
      shipped: true,
      included: true,
      enabled: true,
      note: 'host methods + events wrapping the runtime; iframe transport same shape',
    },
    {
      id: 'corebump.storage',
      kind: 'library',
      version: 1,
      permissions: ['storage'],
      shipped: true,
      included: true,
      enabled: true,
      note: 'storage adapter, local default, namespaced by media hash',
    },
    {
      id: 'corebump.registry',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'listing immediate unreviewed; llm triage flags only; human decides',
    },
    {
      id: 'corebump.sandbox',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'default-deny permission facade for plugins; first-party same public api',
    },
    {
      id: 'corebump.governance',
      kind: 'library',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'published rules, public decision log, precedent by evidence',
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
    {
      id: 'corebump.fixture.gameboy',
      kind: 'media',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'hand-authored fixture rom, rights clean, bundled so the offline file plays before any rom is dragged in',
    },
    {
      id: 'corebump.fixture.snes',
      kind: 'media',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'hand-authored fixture rom, rights clean, bundled so the offline file plays before any rom is dragged in',
    },
    {
      id: 'corebump.fixture.gba',
      kind: 'media',
      version: 1,
      permissions: [],
      shipped: true,
      included: true,
      enabled: true,
      note: 'hand-authored fixture rom, rights clean, bundled so the offline file plays before any rom is dragged in',
    },
    {
      id: 'corebump.fixture.nes',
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
// registries beyond this object. options is either a legacy seed
// number (chip-8 default core) or { coreId, seed, config }.
export function runtimeAssemblyFromProfile(profile, options) {
  const resolved = typeof options === 'object' && options !== null
    ? options
    : { seed: options };
  const coreId = resolved.coreId ?? profile.core.id;
  const descriptor = coreDescriptor(coreId);
  if (descriptor === null) {
    throw new Error(`assembly profile has no core: ${coreId}`);
  }
  const config = {
    ...descriptor.defaultConfig,
    ...(coreId === profile.core.id
      ? { profile: profile.core.profile, seed: resolved.seed ?? profile.core.seed }
      : {}),
    ...(resolved.config ?? {}),
  };
  if (resolved.seed !== undefined && coreId === profile.core.id) {
    config.seed = resolved.seed;
  }
  return {
    coreId: descriptor.id,
    coreVersion: descriptor.version,
    config,
    profile: config.profile,
    seed: config.seed,
    inputManifest: descriptor.inputManifest,
  };
}
