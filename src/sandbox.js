// sandbox permissions (slice 5): default-deny, enforced at the
// facade a plugin actually receives. a plugin never gets the
// runtime/component/storage objects; it gets exactly the capability
// methods its granted permissions unlock, and every other method
// exists only to refuse by name (so a denial is diagnosable, not a
// missing-function mystery). grants come from the assembly manifest
// (first-party pre-granted exactly their declared permissions via
// the default profile — same public path, no privileged lane) or
// from a host/registry decision for contributed plugins.
//
// permission vocabulary:
//   memory.read / memory.write   machine memory via declared paths
//   rom.read                     inspect rom (hash, size, byte reads)
//   rom.export                   whole rom bytes out (separate grant)
//   input.inject                 inject input values
//   network                      fetch, declared hosts only
//   storage                      namespaced storage adapter access
//   files.save                   save a file through the host saver
//
// honesty limit: this is a capability facade in the same realm, not
// a vm/worker isolate. it enforces the api surface a plugin is
// handed; hostile code with ambient globals (fetch, localStorage)
// in a browser page is a worker/iframe isolation question, labeled
// in docs, not claimed solved here.

import { base64ToBytes } from './hash.js';
import { storageKeyForMedia } from './storage.js';

export const SANDBOX_API_VERSION = 1;
export const PLUGIN_PERMISSIONS = Object.freeze([
  'memory.read',
  'memory.write',
  'rom.read',
  'rom.export',
  'input.inject',
  'network',
  'storage',
  'files.save',
]);

function sandboxError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function validatePermissionDeclaration(declared = [], networkHosts = []) {
  for (const permission of declared) {
    if (!PLUGIN_PERMISSIONS.includes(permission)) {
      throw sandboxError('unknown-permission', `unknown plugin permission: ${permission}`);
    }
  }
  if (declared.includes('network') && networkHosts.length === 0) {
    throw sandboxError(
      'network-hosts-required',
      'network permission requires declared hosts; undeclared-host network is refused',
    );
  }
  for (const host of networkHosts) {
    if (typeof host !== 'string' || !/^[a-z0-9.-]+(:\d+)?$/.test(host)) {
      throw sandboxError('bad-network-host', `declared network host must be a bare host[:port]: ${host}`);
    }
  }
  return { permissions: [...declared], networkHosts: [...networkHosts] };
}

// grants for a component from a resolved assembly: exactly the
// manifest-declared permissions, nothing added for first-party.
export function grantsFromAssembly(resolvedAssembly, componentId) {
  const grants = resolvedAssembly?.grants?.[componentId];
  if (!grants) {
    throw sandboxError('unknown-component', `assembly has no enabled component: ${componentId}`);
  }
  return [...grants];
}

// build the plugin facade. host supplies the real capabilities:
// { component, storage, mediaHash, fetchImpl, saveFileImpl,
//   readMemory(address), writeMemory(address, value), romBytes() }
// missing host capability + granted permission = named refusal at
// call time, never a silent no-op.
export function createPluginFacade({
  pluginId,
  declared = [],
  granted = [],
  networkHosts = [],
  host = {},
}) {
  validatePermissionDeclaration(declared, networkHosts);
  for (const permission of granted) {
    if (!declared.includes(permission)) {
      throw sandboxError(
        'grant-exceeds-declaration',
        `plugin ${pluginId} granted ${permission} it did not declare; grants cannot exceed declaration`,
      );
    }
  }
  const grantSet = new Set(granted);
  const attempts = [];
  function guard(permission) {
    const allowed = grantSet.has(permission);
    attempts.push({ permission, allowed });
    if (!allowed) {
      throw sandboxError(
        'permission-denied',
        `plugin ${pluginId} needs the ${permission} permission (default-deny; declared: ${declared.join(', ') || 'none'}, granted: ${granted.join(', ') || 'none'})`,
      );
    }
  }
  function needHost(name, capability) {
    if (typeof host[name] !== 'function') {
      throw sandboxError('host-capability-missing', `host provides no ${capability} capability for plugin ${pluginId}`);
    }
    return host[name];
  }

  const facade = {
    pluginId,
    declaredPermissions: Object.freeze([...declared]),
    grantedPermissions: Object.freeze([...granted]),
    declaredNetworkHosts: Object.freeze([...networkHosts]),
    attempts,

    memory: Object.freeze({
      read(address) {
        guard('memory.read');
        return needHost('readMemory', 'memory.read')(address);
      },
      write(address, value) {
        guard('memory.write');
        return needHost('writeMemory', 'memory.write')(address, value);
      },
    }),

    rom: Object.freeze({
      // inspect without exfiltrating: hash/size/single bytes.
      inspect() {
        guard('rom.read');
        const bytes = needHost('romBytes', 'rom.read')();
        return { size: bytes.length, mediaHash: host.mediaHash ?? null };
      },
      readByte(offset) {
        guard('rom.read');
        const bytes = needHost('romBytes', 'rom.read')();
        if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
          throw sandboxError('rom-read-out-of-range', `rom byte offset out of range: ${offset}`);
        }
        return bytes[offset];
      },
      // whole bytes out is its own grant; rom.read does not imply it.
      export() {
        guard('rom.export');
        return Uint8Array.from(needHost('romBytes', 'rom.export')());
      },
    }),

    input: Object.freeze({
      inject(values) {
        guard('input.inject');
        if (!host.component) throw sandboxError('host-capability-missing', 'host provides no component for input.inject');
        return host.component.injectInput(values);
      },
    }),

    network: Object.freeze({
      async fetch(url, init) {
        guard('network');
        let parsed;
        try { parsed = new URL(url); } catch {
          throw sandboxError('bad-network-url', `network fetch needs an absolute url: ${url}`);
        }
        if (!networkHosts.includes(parsed.host)) {
          throw sandboxError(
            'network-host-denied',
            `plugin ${pluginId} declared hosts [${networkHosts.join(', ')}]; fetch to ${parsed.host} refused`,
          );
        }
        return needHost('fetchImpl', 'network')(url, init);
      },
    }),

    storage: Object.freeze({
      async get(slot) {
        guard('storage');
        if (!host.storage || !host.mediaHash) {
          throw sandboxError('host-capability-missing', 'host provides no namespaced storage for this plugin');
        }
        return host.storage.get(storageKeyForMedia(host.mediaHash, `plugin.${pluginId}.${slot}`.replace(/[^a-z0-9._-]/gi, '-').toLowerCase()));
      },
      async set(slot, value) {
        guard('storage');
        if (!host.storage || !host.mediaHash) {
          throw sandboxError('host-capability-missing', 'host provides no namespaced storage for this plugin');
        }
        return host.storage.set(
          storageKeyForMedia(host.mediaHash, `plugin.${pluginId}.${slot}`.replace(/[^a-z0-9._-]/gi, '-').toLowerCase()),
          String(value),
        );
      },
    }),

    files: Object.freeze({
      async save(name, contents) {
        guard('files.save');
        return needHost('saveFileImpl', 'files.save')(name, contents);
      },
    }),
  };
  return Object.freeze(facade);
}

// host capabilities backed by a component: memory via the tools
// poke path (recorded mutator) and state reads, rom bytes from the
// loaded media. used for first-party plugins through the same facade
// contributed plugins get.
export function hostCapabilitiesFromComponent(component, extras = {}) {
  return {
    component,
    storage: component.storage,
    get mediaHash() { return component.mediaHash; },
    romBytes: () => {
      if (!component.romBytes) throw sandboxError('no-media', 'no rom loaded');
      return component.romBytes;
    },
    readMemory: (address) => {
      const state = component.runtime.getState();
      if (state.memory instanceof Uint8Array) return state.memory[address];
      if (typeof state.memory === 'string') return base64ToBytes(state.memory)[address];
      if (Array.isArray(state.memory)) return state.memory[address];
      throw sandboxError(
        'memory-read-undeclared',
        'this core does not expose flat memory in state; use atlas/state-schema paths',
      );
    },
    writeMemory: (address, value) => {
      if (!component.tools) throw sandboxError('no-media', 'load media before memory.write');
      return component.tools.pokeMemory(address, value);
    },
    ...extras,
  };
}
