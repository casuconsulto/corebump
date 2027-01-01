// component (slice 5): wraps the runtime for presentation/hosts.
// running is frontend-agnostic (src/runtime.js, no dom); the
// component adds host methods + events, input injection, storage
// save/resume, and pacing. the component is independent from the
// library: construct it from a resolved assembly or a manifest
// directly; a library instance is only needed to expand registry-id
// sugar, and only when the host chooses that sugar.
//
// host shape is identical for the component and the iframe
// transport: methods play/pause/step/snapshot/restore/injectInput
// (+ loadMedia/save/loadSaved), events ready/frame/binding-fired/
// desync/save-dirty. iframe methods return promises (postMessage);
// component methods return values. names, arguments, event payloads
// are the same. embed dev-mode (machine api) is opt-in only.

import { assemblyManifestFromAttrs, resolveAssemblyManifest } from './library.js';
import { Runtime } from './runtime.js';
import {
  assertStorageAdapter,
  defaultStorageAdapter,
  storageKeyForMedia,
} from './storage.js';
import { ToolSession } from './tools.js';
import { base64ToBytes, bytesToBase64 } from './hash.js';

export const COMPONENT_API_VERSION = 1;
export const HOST_METHODS = Object.freeze([
  'play', 'pause', 'step', 'snapshot', 'restore', 'injectInput',
  'loadMedia', 'save', 'loadSaved', 'stateHash',
]);
export const HOST_EVENTS = Object.freeze([
  'ready', 'frame', 'binding-fired', 'desync', 'save-dirty',
]);

function componentError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function frameForHost(frame, quantum) {
  return {
    quantum,
    video: {
      width: frame.video.width,
      height: frame.video.height,
      pixels: Array.from(frame.video.pixels),
    },
    audio: frame.audio
      ? {
        sampleRate: frame.audio.sampleRate,
        channels: frame.audio.channels,
        samples: Array.from(frame.audio.samples),
      }
      : null,
    fault: frame.fault ?? null,
  };
}

export class CorebumpComponent {
  // options: { assembly } resolved assembly, or { manifest }, or
  // { attrs, library? }; { storage } adapter (local default);
  // { devMode } opt-in machine api; { scheduler } {set,clear} for
  // play pacing (tests inject a manual scheduler).
  constructor(options = {}) {
    let resolved;
    if (options.assembly) resolved = options.assembly;
    else if (options.manifest) resolved = resolveAssemblyManifest(options.manifest);
    else resolved = resolveAssemblyManifest(
      assemblyManifestFromAttrs(options.attrs ?? {}, options.library ?? null),
    );
    this.resolvedAssembly = resolved;
    this.runtime = new Runtime(resolved);
    this.tools = null;
    this.storage = assertStorageAdapter(options.storage ?? defaultStorageAdapter());
    this.devMode = options.devMode === true;
    this.scheduler = options.scheduler ?? {
      set: (fn, ms) => setInterval(fn, ms),
      clear: (handle) => clearInterval(handle),
    };
    this.listeners = new Map(HOST_EVENTS.map((event) => [event, new Set()]));
    this.inputValues = {};
    this.playing = false;
    this.timer = null;
    this.mediaHash = null;
    this.romBytes = null;
    this.seenToolEvents = 0;
    this.readyPayload = {
      coreId: resolved.coreId,
      coreVersion: resolved.coreVersion,
      manifestHash: resolved.manifestHash ?? null,
      storageKind: this.storage.kind,
      devMode: this.devMode,
    };
  }

  on(event, listener) {
    if (!this.listeners.has(event)) {
      throw componentError('unknown-event', `unknown host event: ${event} (known: ${HOST_EVENTS.join(', ')})`);
    }
    this.listeners.get(event).add(listener);
    if (event === 'ready') listener({ ...this.readyPayload });
    return () => this.listeners.get(event).delete(listener);
  }

  emit(event, payload) {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }

  declaration() { return this.runtime.declaration(); }
  stateHash() { return this.runtime.stateHash(); }
  quantum() { return this.runtime.getState().quantumIndex; }

  async loadMedia(bytes, { persistentBytes } = {}) {
    const inspected = this.runtime.inspectMedia(bytes);
    let stored = persistentBytes;
    if (stored === undefined && inspected.persistentBytesLength > 0) {
      const text = await this.storage.get(
        storageKeyForMedia(inspected.romHash, 'persistent'),
      );
      if (text) {
        const decoded = base64ToBytes(text);
        if (decoded.length === inspected.persistentBytesLength) stored = decoded;
      }
    }
    const result = this.runtime.loadMedia(bytes, { persistentBytes: stored });
    this.mediaHash = result.romHash;
    this.romBytes = Uint8Array.from(bytes);
    this.tools = new ToolSession(this.runtime, {
      permissions: ['log.console', 'log.file', 'log.stream'],
      sinks: { 'log.file': [], 'log.stream': () => {} },
    });
    this.seenToolEvents = 0;
    this.emit('ready', { ...this.readyPayload, mediaHash: this.mediaHash });
    return { romHash: result.romHash, romSize: result.romSize };
  }

  injectInput(values = {}) {
    this.inputValues = { ...this.inputValues, ...values };
    return { ...this.inputValues };
  }

  drainBindingEvents() {
    if (!this.tools) return;
    for (const event of this.tools.toolEvents.slice(this.seenToolEvents)) {
      if (event.type === 'binding-fired') {
        this.emit('binding-fired', {
          bindingId: event.bindingId, hook: event.hook, quantum: event.quantum,
        });
      }
    }
    this.seenToolEvents = this.tools.toolEvents.length;
  }

  async pickupPersistent() {
    const handshake = this.runtime.pickupPersistentStorage();
    if (handshake.present && handshake.dirty) {
      this.emit('save-dirty', { mediaHash: this.mediaHash, quantum: this.quantum(), reason: 'persistent-storage' });
      await this.storage.set(
        storageKeyForMedia(this.mediaHash, 'persistent'),
        bytesToBase64(handshake.bytes),
      );
    }
    return handshake;
  }

  async step(count = 1, values) {
    if (values) this.injectInput(values);
    let frame = null;
    for (let index = 0; index < count; index += 1) {
      const output = this.tools
        ? this.tools.step({ ...this.inputValues })
        : this.runtime.step({ ...this.inputValues });
      this.drainBindingEvents();
      if (output === null) { // breakpoint surfaced
        this.pause();
        return null;
      }
      frame = frameForHost(output, this.quantum());
      this.emit('frame', frame);
      await this.pickupPersistent();
    }
    return frame;
  }

  play() {
    if (this.playing) return { playing: true };
    this.playing = true;
    const hz = this.declaration().quantum?.hz ?? 60;
    this.timer = this.scheduler.set(() => { void this.step(1); }, Math.round(1000 / hz));
    this.timer?.unref?.();
    return { playing: true };
  }

  pause() {
    this.playing = false;
    if (this.timer !== null) this.scheduler.clear(this.timer);
    this.timer = null;
    return { playing: false };
  }

  snapshot() { return this.runtime.snapshot(); }

  restore(snapshot) {
    this.runtime.restore(snapshot);
    return { quantum: this.quantum(), stateHash: this.stateHash() };
  }

  // desync surface: a host/peer hash that does not match ends honest
  // play (pause + desync event), matching the netplay bundle.
  verifyStateHash(expectedHash, quantum = this.quantum()) {
    const actualHash = this.stateHash();
    if (actualHash !== expectedHash) {
      this.pause();
      const payload = { quantum, expectedHash, actualHash };
      this.emit('desync', payload);
      return { ok: false, ...payload };
    }
    return { ok: true, quantum, actualHash };
  }

  bind(binding) {
    if (!this.tools) throw componentError('no-media', 'load media before binding');
    return this.tools.bind(binding);
  }

  async save(slot = 'save') {
    if (!this.mediaHash) throw componentError('no-media', 'load media before saving');
    const handshake = await this.pickupPersistent();
    const record = {
      version: 1,
      mediaHash: this.mediaHash,
      coreId: this.resolvedAssembly.coreId,
      romBase64: bytesToBase64(this.romBytes),
      snapshot: this.runtime.snapshot(),
      session: this.runtime.exportSession(),
      persistentPresent: Boolean(handshake.present),
    };
    await this.storage.set(
      storageKeyForMedia(this.mediaHash, slot),
      JSON.stringify(record),
    );
    return { mediaHash: this.mediaHash, slot, quantum: this.quantum() };
  }

  async loadSaved(slot = 'save', mediaHash = this.mediaHash) {
    if (!mediaHash) throw componentError('no-media', 'loadSaved needs a media hash');
    const text = await this.storage.get(storageKeyForMedia(mediaHash, slot));
    if (!text) return null;
    const record = JSON.parse(text);
    await this.loadMedia(base64ToBytes(record.romBase64));
    this.runtime.restore(record.snapshot);
    this.runtime.importEventLog(record.session.events);
    return { mediaHash, slot, quantum: this.quantum(), stateHash: this.stateHash() };
  }

  // stretch, opt-in: full machine api only when the host enabled
  // dev mode at construction. default hosts get methods+events only.
  machineApi() {
    if (!this.devMode) {
      throw componentError('dev-mode-required', 'machine api is embed dev-mode opt-in; construct with devMode: true');
    }
    return { runtime: this.runtime, tools: this.tools, component: this };
  }
}

// ---- iframe transport ------------------------------------------------
// same host shape over postMessage. port: { postMessage, addEventListener }
// (an iframe contentWindow / window pair in a browser, a fake pair in
// tests). origin pinning: when allowedOrigins is given, messages from
// any other origin are ignored; the server never trusts a method name
// outside HOST_METHODS (+ machine only in dev mode).

let nextIframeCallId = 1;

function listenOnComponentPort(port, handler) {
  if (typeof port.addEventListener === 'function') {
    port.addEventListener('message', handler);
    return () => port.removeEventListener?.('message', handler);
  }
  const previous = port.onmessage;
  port.onmessage = (event) => { previous?.(event); handler(event); };
  return () => { port.onmessage = previous; };
}

export function serveComponentIframe(port, component, { allowedOrigins = null } = {}) {
  const offs = HOST_EVENTS.map((event) => component.on(event, (payload) => {
    port.postMessage({ corebumpHost: 'event', event, payload });
  }));
  const offMessage = listenOnComponentPort(port, async (event) => {
    if (allowedOrigins && event.origin !== undefined && !allowedOrigins.includes(event.origin)) return;
    const message = event.data ?? event;
    if (!message || message.corebumpHost !== 'call') return;
    const reply = (fields) => port.postMessage({ corebumpHost: 'result', id: message.id, ...fields });
    try {
      if (!HOST_METHODS.includes(message.method)) {
        throw componentError('unknown-method', `unknown host method: ${message.method}`);
      }
      const args = (message.args ?? []).map((arg) => (
        arg && arg.__corebumpBytes ? base64ToBytes(arg.__corebumpBytes) : arg
      ));
      const value = await component[message.method](...args);
      reply({ value: value ?? null });
    } catch (error) {
      reply({ error: { code: error.code ?? 'host-call-failed', message: error.message } });
    }
  });
  return () => { offs.forEach((off) => off()); offMessage(); };
}

export function createIframeHost(port, { timeoutMs = 10000 } = {}) {
  const pending = new Map();
  const listeners = new Map(HOST_EVENTS.map((event) => [event, new Set()]));
  listenOnComponentPort(port, (event) => {
    const message = event.data ?? event;
    if (!message) return;
    if (message.corebumpHost === 'event') {
      for (const listener of listeners.get(message.event) ?? []) listener(message.payload);
    } else if (message.corebumpHost === 'result') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) {
        const error = componentError(message.error.code, message.error.message);
        entry.reject(error);
      } else entry.resolve(message.value);
    }
  });
  function call(method, args) {
    const id = nextIframeCallId;
    nextIframeCallId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(componentError('iframe-host-timeout', `iframe host ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      port.postMessage({
        corebumpHost: 'call',
        id,
        method,
        args: args.map((arg) => (arg instanceof Uint8Array
          ? { __corebumpBytes: bytesToBase64(arg) } : arg)),
      });
    });
  }
  const host = {
    on(event, listener) {
      if (!listeners.has(event)) {
        throw componentError('unknown-event', `unknown host event: ${event}`);
      }
      listeners.get(event).add(listener);
      return () => listeners.get(event).delete(listener);
    },
  };
  for (const method of HOST_METHODS) {
    host[method] = (...args) => call(method, args);
  }
  return host;
}

// fake port pair for tests/headless hosts: two ends, async delivery,
// structured-clone-shaped (json round trip) so tests cross the real
// serialization seam instead of sharing object references.
export function createPortPair() {
  const ends = [{ listeners: new Set() }, { listeners: new Set() }];
  function makeEnd(index) {
    return {
      postMessage(message) {
        const copy = JSON.parse(JSON.stringify(message));
        const other = ends[1 - index];
        queueMicrotask(() => {
          for (const listener of other.listeners) listener({ data: copy });
        });
      },
      addEventListener(type, listener) {
        if (type === 'message') ends[index].listeners.add(listener);
      },
      removeEventListener(type, listener) {
        if (type === 'message') ends[index].listeners.delete(listener);
      },
    };
  }
  return [makeEnd(0), makeEnd(1)];
}

// web component registration, guarded: in a browser this defines
// <corebump-player core="corebump.chip8" storage="local" dev-mode>;
// headless it is a labeled no-op returning null. attrs are sugar:
// they expand to a manifest through the same path as everywhere else.
export function defineCorebumpElement({ registry, library = null, storage } = {}) {
  const target = registry ?? (typeof customElements !== 'undefined' ? customElements : null);
  if (!target || typeof HTMLElement === 'undefined') return null;
  if (target.get('corebump-player')) return target.get('corebump-player');
  class CorebumpPlayerElement extends HTMLElement {
    connectedCallback() {
      const attrs = {
        assembly: this.getAttribute('assembly') ?? undefined,
        core: this.getAttribute('core') ?? undefined,
        storage: this.getAttribute('storage') ?? undefined,
      };
      this.component = new CorebumpComponent({
        attrs,
        library,
        storage,
        devMode: this.hasAttribute('dev-mode'),
      });
      const canvas = document.createElement('canvas');
      this.append(canvas);
      this.component.on('frame', (frame) => {
        canvas.width = frame.video.width;
        canvas.height = frame.video.height;
        const context = canvas.getContext('2d');
        const image = context.createImageData(frame.video.width, frame.video.height);
        frame.video.pixels.forEach((shade, index) => {
          const value = Math.min(255, shade * 85);
          image.data[index * 4] = value;
          image.data[index * 4 + 1] = value;
          image.data[index * 4 + 2] = value;
          image.data[index * 4 + 3] = 255;
        });
        context.putImageData(image, 0, 0);
      });
      for (const method of HOST_METHODS) {
        this[method] = (...args) => this.component[method](...args);
      }
      this.on = (event, listener) => this.component.on(event, listener);
    }

    disconnectedCallback() {
      this.component?.pause();
    }
  }
  target.define('corebump-player', CorebumpPlayerElement);
  return CorebumpPlayerElement;
}
