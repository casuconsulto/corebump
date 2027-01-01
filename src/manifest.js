// manifest generation logic: expands the tiny seed file into the full
// core manifest, cross-checks declared permissions against observed
// source behavior, and signs with a content-hash signature.
//
// signing honesty: slice zero signing is a content-hash signature
// field (sha-256 over the canonical manifest without the signature),
// declared as such. it proves the manifest matches its contents, not
// who produced it. cryptographic identity signing is future work and
// is not claimed here.
//
// permissions cross-check: declared permissions come from the seed's
// explicit author declaration. observed permissions come from scanning
// the core source files for capability-bearing apis. used-but-
// undeclared fails generation; declared-but-unused is flagged in the
// manifest cross-check section.

import { chip8Declaration } from './chip8-core.js';
import { canonicalHashHex, canonicalStringify, sha256Hex } from './hash.js';
import { STATE_SCHEMA } from './state-schema.js';

export const PERMISSION_SCAN_PATTERNS = [
  { permission: 'network', patterns: ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource'] },
  { permission: 'storage', patterns: ['localStorage', 'sessionStorage', 'indexedDB'] },
  { permission: 'files.save', patterns: ['showSaveFilePicker', 'showOpenFilePicker'] },
];

export function scanSourceForPermissions(files) {
  const observed = new Set();
  for (const file of files) {
    for (const { permission, patterns } of PERMISSION_SCAN_PATTERNS) {
      if (patterns.some((pattern) => file.text.includes(pattern))) {
        observed.add(permission);
      }
    }
  }
  return [...observed].sort();
}

export function crossCheckPermissions(declared, observed) {
  const unusedDeclared = declared.filter((permission) => !observed.includes(permission));
  const undeclaredUsed = observed.filter((permission) => !declared.includes(permission));
  return {
    declared: [...declared],
    observed: [...observed],
    unusedDeclared,
    undeclaredUsed,
    ok: undeclaredUsed.length === 0,
  };
}

export function buildManifest({
  seed,
  contentFiles,
  declaration = chip8Declaration(),
  stateSchema = STATE_SCHEMA,
  stateSchemaPublishedAt = 'docs/state-schema.md and src/state-schema.js',
}) {
  if (seed.identity.id !== declaration.identity.id) {
    throw new Error(`manifest seed identity ${seed.identity.id} does not match core ${declaration.identity.id}`);
  }
  if (seed.version !== declaration.identity.version) {
    throw new Error(`manifest seed version ${seed.version} does not match core version ${declaration.identity.version}`);
  }
  const observed = scanSourceForPermissions(contentFiles);
  const permissions = crossCheckPermissions(seed.permissions.declared, observed);
  if (!permissions.ok) {
    throw new Error(
      `manifest generation failed: permissions used but not declared: ${permissions.undeclaredUsed.join(', ')}`,
    );
  }
  const contentHash = canonicalHashHex(contentFiles.map((file) => ({
    path: file.path,
    sha256: sha256Hex(file.text),
  })));
  const provenance = {
    ...seed.provenance,
    logHash: canonicalHashHex(seed.provenance),
  };
  const manifest = {
    identity: declaration.identity,
    kind: 'core',
    version: declaration.identity.version,
    contentHash,
    contentFiles: contentFiles.map((file) => file.path),
    system: declaration.system,
    behavioralSpecVersion: declaration.behavioralSpecVersion,
    mediaFormats: declaration.mediaFormats,
    capabilities: declaration.capabilities,
    linkCable: declaration.linkCable ?? null,
    permissions,
    inputSubset: {
      port: declaration.inputPorts[0].id,
      extension: declaration.inputPorts[0].extension,
      fields: declaration.inputPorts[0].fields,
      manifestHash: declaration.inputPorts[0].manifestHash,
      sampling: declaration.inputPorts[0].sampling,
      frameRule: 'frames encode only the declared fields, packed bits in canonical declaration order; no unused fields are carried',
      ...(declaration.inputPorts.length > 1
        ? {
          ports: declaration.inputPorts.map((port) => ({
            id: port.id,
            extension: port.extension,
            fields: port.fields,
            manifestHash: port.manifestHash,
            frameFieldPrefix: port.frameFieldPrefix ?? null,
            sampling: port.sampling,
          })),
          frame: declaration.inputFrame ?? null,
        }
        : {}),
    },
    stateSchema: {
      id: stateSchema.id,
      version: stateSchema.version,
      format: stateSchema.encoding,
      hashAlgorithm: stateSchema.hashAlgorithm,
      completeness: stateSchema.completeness,
      privateExtension: stateSchema.privateExtension,
      snapshotPhase: stateSchema.snapshotPhase,
      publishedAt: stateSchemaPublishedAt,
    },
    quantum: declaration.quantum,
    video: declaration.video,
    audio: declaration.audio,
    persistentStorage: declaration.persistentStorage,
    quirks: declaration.quirks ?? null,
    declarations: declaration.declarations,
    accuracy: declaration.accuracy,
    determinism: declaration.determinism,
    provenance,
    license: seed.license,
    dependencies: seed.dependencies,
    registry: { reviewState: seed.registryReviewState },
  };
  manifest.signature = {
    mechanism: 'content-hash signature (slice zero; proves manifest matches its contents, not producer identity; cryptographic identity signing not claimed)',
    algorithm: 'sha256-canonical-json-v1',
    value: canonicalHashHex(manifest),
  };
  return manifest;
}

// check mode: a committed manifest is current exactly when it equals
// a freshly generated one. differences are reported by top-level key.
export function checkManifest(committed, generated) {
  const differences = [];
  const keys = new Set([...Object.keys(committed ?? {}), ...Object.keys(generated ?? {})]);
  for (const key of keys) {
    if (canonicalStringify(committed?.[key]) !== canonicalStringify(generated?.[key])) {
      differences.push(key);
    }
  }
  return { ok: differences.length === 0, differences: differences.sort() };
}
