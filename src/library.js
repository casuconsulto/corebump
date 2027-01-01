// library (slice 5): registry + bookkeeping, optional. the library
// resolves assembly manifests and registry ids into the resolved
// assembly the public runtime accepts; it is a convenient resolver,
// never a gatekeeper. resolveAssemblyManifest below is a plain
// function anyone can call (or skip: hand Runtime a resolved
// assembly directly, as slices 0-4 already do). nothing in the
// runtime or component imports this module.
//
// assembly manifest is canonical: attrs and registry ids are sugar
// that expand to a pinned manifest at resolve time, and the pinned
// manifest (plus its content hash) is what gets recorded. per-
// capability api versions are pinned in the manifest; a pin below
// the security-fix floor is refused even when the provided version
// matches it, so a security fix cannot be pinned away.

import { DEFAULT_ASSEMBLY_PROFILE } from './assembly.js';
import { coreDescriptor } from './cores.js';
import { canonicalHashHex, canonicalStringify } from './hash.js';

export const LIBRARY_API_VERSION = 1;
export const ASSEMBLY_MANIFEST_KIND = 'corebump.assembly';
export const ASSEMBLY_MANIFEST_VERSION = 1;

// capability apis this build provides, by capability id. versions are
// per-capability: bumping one never forces a pin change on another.
export const PROVIDED_CAPABILITY_APIS = Object.freeze({
  'corebump.runtime': 1,
  'corebump.component': 1,
  'corebump.library': 1,
  'corebump.registry': 1,
  'corebump.sandbox': 1,
  'corebump.storage': 1,
  'corebump.governance': 1,
  'corebump.tools': 1,
  'corebump.atlas': 1,
  'corebump.observation': 1,
  'corebump.scenario': 1,
  'corebump.netplay': 1,
  'corebump.link': 1,
  'corebump.input': 1,
});

// security-fix floor: pins below these versions are refused by name.
// raising a floor is how a security fix becomes non-optional.
export const CAPABILITY_SECURITY_FLOOR = Object.freeze({
  'corebump.sandbox': 1,
  'corebump.storage': 1,
  'corebump.registry': 1,
  'corebump.runtime': 1,
});

function libraryError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// check manifest api pins against provided versions + floor.
// returns the checked pins; throws named refusals.
export function checkApiPins(pins = {}, provided = PROVIDED_CAPABILITY_APIS, floor = CAPABILITY_SECURITY_FLOOR) {
  for (const [capability, version] of Object.entries(pins)) {
    if (!Number.isInteger(version) || version < 1) {
      throw libraryError('bad-api-pin', `api pin for ${capability} must be a positive integer version, got: ${version}`);
    }
    const minimum = floor[capability];
    if (minimum !== undefined && version < minimum) {
      throw libraryError(
        'api-pin-below-security-floor',
        `api pin ${capability}@${version} is below the security-fix floor ${minimum}; upgrade the pin`,
      );
    }
    const available = provided[capability];
    if (available === undefined) {
      throw libraryError('unknown-capability-api', `no provided api for capability: ${capability}`);
    }
    if (available !== version) {
      throw libraryError(
        'api-pin-mismatch',
        `assembly pins ${capability}@${version}, this build provides ${available}`,
      );
    }
  }
  return { ...pins };
}

function canonicalComponent(component) {
  return {
    id: component.id,
    kind: component.kind,
    version: component.version,
    permissions: [...(component.permissions ?? [])].sort(),
    shipped: component.shipped !== false,
    included: component.included !== false,
    enabled: component.enabled !== false,
    ...(component.note ? { note: component.note } : {}),
  };
}

// validate + canonicalize an assembly manifest. canonical form:
// components sorted by id, permissions sorted, api pins as given.
// two manifests that mean the same assembly canonicalize identically,
// so the content hash is a reproducibility check, not a formatting one.
export function canonicalAssemblyManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw libraryError('bad-assembly-manifest', 'assembly manifest must be an object');
  }
  if (manifest.kind !== ASSEMBLY_MANIFEST_KIND) {
    throw libraryError('bad-assembly-manifest', `assembly manifest kind must be ${ASSEMBLY_MANIFEST_KIND}, got: ${manifest.kind}`);
  }
  if (manifest.version !== ASSEMBLY_MANIFEST_VERSION) {
    throw libraryError('bad-assembly-manifest', `unsupported assembly manifest version: ${manifest.version}`);
  }
  if (typeof manifest.id !== 'string' || manifest.id.length === 0) {
    throw libraryError('bad-assembly-manifest', 'assembly manifest needs an id');
  }
  if (!manifest.core || typeof manifest.core.id !== 'string') {
    throw libraryError('bad-assembly-manifest', 'assembly manifest needs core.id');
  }
  const descriptor = coreDescriptor(manifest.core.id);
  if (descriptor === null) {
    throw libraryError('unknown-core', `assembly manifest names unknown core: ${manifest.core.id}`);
  }
  if (manifest.core.version !== descriptor.version) {
    throw libraryError(
      'core-version-mismatch',
      `assembly pins core ${manifest.core.id}@${manifest.core.version}, this build carries ${descriptor.version}`,
    );
  }
  const components = (manifest.components ?? []).map(canonicalComponent)
    .sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set();
  for (const component of components) {
    if (seen.has(component.id)) {
      throw libraryError('bad-assembly-manifest', `duplicate component in assembly manifest: ${component.id}`);
    }
    seen.add(component.id);
  }
  const canonical = {
    kind: ASSEMBLY_MANIFEST_KIND,
    version: ASSEMBLY_MANIFEST_VERSION,
    id: manifest.id,
    core: {
      id: manifest.core.id,
      version: manifest.core.version,
      config: { ...(manifest.core.config ?? {}) },
    },
    components,
    apiPins: checkApiPins(manifest.apiPins ?? {}),
    storage: { adapter: manifest.storage?.adapter ?? 'local' },
    ...(manifest.forkedFrom ? { forkedFrom: manifest.forkedFrom } : {}),
  };
  canonical.hash = canonicalHashHex({ ...canonical });
  return canonical;
}

export function assemblyManifestHash(manifest) {
  return canonicalAssemblyManifest(manifest).hash;
}

// resolve a canonical assembly manifest into the resolved assembly
// the runtime accepts, plus bookkeeping (pinned manifest + hash).
// no library instance needed: this is the library-optional path.
export function resolveAssemblyManifest(manifest) {
  const pinned = canonicalAssemblyManifest(manifest);
  const descriptor = coreDescriptor(pinned.core.id);
  const enabled = pinned.components.filter(
    (component) => component.shipped && component.included && component.enabled,
  );
  const coreComponent = pinned.components.find((component) => component.id === pinned.core.id);
  if (coreComponent && !(coreComponent.shipped && coreComponent.included && coreComponent.enabled)) {
    throw libraryError(
      'core-not-enabled',
      `assembly ${pinned.id} does not ship+include+enable its core ${pinned.core.id}`,
    );
  }
  return {
    coreId: descriptor.id,
    coreVersion: descriptor.version,
    config: { ...descriptor.defaultConfig, ...pinned.core.config },
    inputManifest: descriptor.inputManifest,
    manifest: pinned,
    manifestHash: pinned.hash,
    enabledComponents: enabled.map((component) => component.id),
    // pre-granted permissions per enabled component, exactly as
    // declared in the manifest (first-party default profile uses
    // this same path; there is no privileged grant lane).
    grants: Object.fromEntries(enabled.map(
      (component) => [component.id, [...component.permissions]],
    )),
  };
}

// attrs sugar: { assembly: '<registry id>' } or
// { core: '<core id>', seed, profile, storage } expand to a manifest.
// sugar never reaches the runtime; the expanded manifest is recorded.
export function assemblyManifestFromAttrs(attrs = {}, library = null) {
  if (attrs.assembly) {
    if (!library) {
      throw libraryError('library-required-for-registry-id', `attrs assembly=${attrs.assembly} is a registry id; resolving it needs a library (or pass the manifest itself)`);
    }
    return library.pinnedManifest(attrs.assembly);
  }
  const coreId = attrs.core ?? DEFAULT_ASSEMBLY_PROFILE.core.id;
  const descriptor = coreDescriptor(coreId);
  if (descriptor === null) {
    throw libraryError('unknown-core', `attrs name unknown core: ${coreId}`);
  }
  const config = { ...descriptor.defaultConfig };
  if (attrs.profile !== undefined) config.profile = attrs.profile;
  if (attrs.seed !== undefined) config.seed = attrs.seed;
  return canonicalAssemblyManifest({
    kind: ASSEMBLY_MANIFEST_KIND,
    version: ASSEMBLY_MANIFEST_VERSION,
    id: attrs.id ?? `attrs.${coreId}`,
    core: { id: descriptor.id, version: descriptor.version, config },
    components: defaultAssemblyManifest().components,
    apiPins: { ...PROVIDED_CAPABILITY_APIS },
    storage: { adapter: attrs.storage ?? 'local' },
  });
}

// the default profile as a canonical assembly manifest: versioned,
// reproducible (same profile -> same hash), forkable (below).
export function defaultAssemblyManifest(coreId = DEFAULT_ASSEMBLY_PROFILE.core.id) {
  const descriptor = coreDescriptor(coreId);
  if (descriptor === null) throw libraryError('unknown-core', `unknown core: ${coreId}`);
  const config = { ...descriptor.defaultConfig };
  if (coreId === DEFAULT_ASSEMBLY_PROFILE.core.id) {
    config.profile = DEFAULT_ASSEMBLY_PROFILE.core.profile;
    config.seed = DEFAULT_ASSEMBLY_PROFILE.core.seed;
  }
  return canonicalAssemblyManifest({
    kind: ASSEMBLY_MANIFEST_KIND,
    version: ASSEMBLY_MANIFEST_VERSION,
    id: `${DEFAULT_ASSEMBLY_PROFILE.id}.v${DEFAULT_ASSEMBLY_PROFILE.version}.${descriptor.id}`,
    core: { id: descriptor.id, version: descriptor.version, config },
    components: DEFAULT_ASSEMBLY_PROFILE.components,
    apiPins: { ...PROVIDED_CAPABILITY_APIS },
    storage: { adapter: 'local' },
  });
}

// fork a manifest: new id, forkedFrom records the parent hash,
// enable/disable flips component states. the fork is itself a
// canonical manifest; reproducibility is hash equality.
export function forkAssemblyManifest(manifest, { id, disable = [], enable = [], core } = {}) {
  const parent = canonicalAssemblyManifest(manifest);
  if (!id) throw libraryError('bad-fork', 'forking an assembly manifest needs a new id');
  const components = parent.components.map((component) => ({
    ...component,
    enabled: disable.includes(component.id)
      ? false
      : enable.includes(component.id) ? true : component.enabled,
  }));
  return canonicalAssemblyManifest({
    kind: ASSEMBLY_MANIFEST_KIND,
    version: ASSEMBLY_MANIFEST_VERSION,
    id,
    core: core ?? parent.core,
    components,
    apiPins: parent.apiPins,
    storage: parent.storage,
    forkedFrom: parent.hash,
  });
}

// the library: registry + bookkeeping over assembly manifests.
// registering pins the canonical manifest; resolving a registry id
// expands to that pinned manifest (never a floating latest).
export class CorebumpLibrary {
  constructor() {
    this.assemblies = new Map();
    this.registerAssembly(defaultAssemblyManifest());
    for (const entry of DEFAULT_ASSEMBLY_PROFILE.cores) {
      if (entry.id !== DEFAULT_ASSEMBLY_PROFILE.core.id) {
        this.registerAssembly(defaultAssemblyManifest(entry.id));
      }
    }
  }

  registerAssembly(manifest) {
    const pinned = canonicalAssemblyManifest(manifest);
    const existing = this.assemblies.get(pinned.id);
    if (existing && existing.hash !== pinned.hash) {
      throw libraryError(
        'assembly-id-conflict',
        `assembly id ${pinned.id} already pinned to hash ${existing.hash}; a changed manifest needs a new id/version`,
      );
    }
    this.assemblies.set(pinned.id, pinned);
    return pinned;
  }

  pinnedManifest(registryId) {
    const pinned = this.assemblies.get(registryId);
    if (!pinned) {
      throw libraryError('unknown-registry-id', `no assembly registered under id: ${registryId}`);
    }
    return JSON.parse(JSON.stringify(pinned));
  }

  listAssemblies() {
    return [...this.assemblies.values()].map((manifest) => ({
      id: manifest.id, hash: manifest.hash, core: manifest.core.id,
    }));
  }

  // resolve registry id | attrs | manifest -> resolved assembly with
  // the pinned manifest recorded. all three roads end at the same
  // canonical manifest shape.
  resolve(input) {
    if (typeof input === 'string') return resolveAssemblyManifest(this.pinnedManifest(input));
    if (input && input.kind === ASSEMBLY_MANIFEST_KIND) return resolveAssemblyManifest(input);
    return resolveAssemblyManifest(assemblyManifestFromAttrs(input ?? {}, this));
  }
}

export function manifestReproducible(manifest) {
  const once = canonicalAssemblyManifest(manifest);
  const twice = canonicalAssemblyManifest(JSON.parse(canonicalStringify(once)));
  return once.hash === twice.hash;
}
