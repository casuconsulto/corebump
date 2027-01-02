// tools substrate: hooks, conditions, actions, bindings, poke, log
// sinks, trace/rewind/branch, and the dev console core (slice 3).
//
// settled shape (design spec, tools/gdb): hooks are where, conditions
// are immutable predicates (namespaced machine.*/atlas.*/session.*,
// composition all/any/not, js fallback with declared reads), actions
// mutate with declared effects, binding = hook x condition -> action,
// breakpoint = a binding whose action is pause-and-surface. predicates
// are authored with a javascript builder dsl compiling to a
// declarative ast; a raw js callback is the escape hatch and is
// labeled untranslatable, never given a fake declarative form.
//
// timing: mutating actions apply at the quantum boundary by default
// and are recorded in the event log (determinism label
// 'quantum-boundary'). immediate-at-hook is observational only
// (pause/log); a mutating immediate action is refused by name, because
// mid-quantum mutation is not replayable from the event log. finer
// than quantum stepping and instruction hooks are cooperative-only:
// they work only on cores declaring the capability, and no first-party
// core declares it yet, so they refuse labeled rather than fake it.
//
// session truth stays the runtime event log. tool events (bindings
// fired, pokes, logs, pauses) are an append-only overlay log; trace is
// the merged log filtered, rewind is checkpoint restore + replay,
// branch is a forked runtime replayed to the fork quantum. snapshots
// are checkpoints, never the record.

import { readAtlasEntryLive, resolveStateSchemaPath } from './atlas.js';
import { Runtime, inputRepeat, sliceEventLog } from './runtime.js';

export const TOOLS_API_VERSION = 1;

// bounded result text: budget applied during serialization, never
// stringify the whole value then truncate the dump (oz freeze:
// trace result dumped entire array before inspector budget).
export function formatEvalValue(value, { maxChars = 4000, maxItems = 32, maxDepth = 3 } = {}) {
  if (value === undefined) return 'undefined';
  const seen = new WeakSet();
  const bound = (node, depth) => {
    if (typeof node === 'string') return node.length > 200 ? `${node.slice(0, 197)}…` : node;
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node)) return '↺ circular';
    if (depth >= maxDepth) return Array.isArray(node) ? `array[${node.length}] …` : '{…}';
    seen.add(node);
    if (Array.isArray(node) || ArrayBuffer.isView(node)) {
      const shown = [];
      const limit = Math.min(node.length, maxItems);
      for (let index = 0; index < limit; index += 1) shown.push(bound(node[index], depth + 1));
      if (node.length > limit) shown.push(`… ${node.length - limit} more (${node.length} total, truncated)`);
      return shown;
    }
    const out = {};
    let count = 0;
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      if (count >= maxItems) { out['…'] = 'more entries not shown (truncated)'; break; }
      out[key] = bound(node[key], depth + 1);
      count += 1;
    }
    return out;
  };
  let text;
  try { text = JSON.stringify(bound(value, 0), null, 2) ?? String(value); }
  catch { text = String(value); }
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… truncated at ${maxChars} chars` : text;
}

export const HOOKS = Object.freeze([
  { id: 'quantum-boundary', label: 'quantum boundary (before step)', cooperative: false },
  { id: 'frame', label: 'frame emitted (after step)', cooperative: false },
  { id: 'watchpoint', label: 'watchpoint value changed (after step)', cooperative: false },
  { id: 'instruction', label: 'instruction (cooperative cores only)', cooperative: true, capability: 'hook.instruction' },
]);

export const TRACE_RETENTION_CAPS = Object.freeze({
  maxTraceQuanta: 21600, // ~6 min at 60 quanta/s retained in memory
  maxCheckpoints: 32,
  maxToolEvents: 4096,
});

export const LOG_SINKS = Object.freeze(['log.console', 'log.file', 'log.stream']);

function toolError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

// ---- predicate builder dsl -> declarative ast ----------------------

const COMPARATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'];

function comparison(namespace, path, op, value) {
  if (!COMPARATORS.includes(op)) throw toolError('bad-predicate', `unknown comparator: ${op}`);
  return deepFreeze({ kind: 'compare', namespace, path, op, value });
}

function reader(namespace, path) {
  const builder = {};
  for (const op of COMPARATORS) builder[op] = (value) => comparison(namespace, path, op, value);
  builder.changed = () => deepFreeze({ kind: 'changed', namespace, path });
  return builder;
}

export const pred = Object.freeze({
  // machine.<state-schema path>, e.g. pred.machine('registers[0]').eq(20)
  machine: (path) => reader('machine', path),
  // atlas.<entry id>, resolved through the pack handed to the session
  atlas: (entryId) => reader('atlas', entryId),
  // session.<field>: quantum, paused, bindingFires
  session: (field) => reader('session', field),
  all: (...children) => deepFreeze({ kind: 'all', children }),
  any: (...children) => deepFreeze({ kind: 'any', children }),
  not: (child) => deepFreeze({ kind: 'not', child }),
  always: () => deepFreeze({ kind: 'always' }),
  never: () => deepFreeze({ kind: 'never' }),
  // raw js escape hatch: labeled untranslatable, reads declared.
  js: (callback, { label = 'js predicate', reads = [] } = {}) => {
    if (typeof callback !== 'function') throw toolError('bad-predicate', 'pred.js needs a callback');
    for (const read of reads) validateRead(read);
    return Object.freeze({
      kind: 'js', label, reads: Object.freeze([...reads]), callback, translatable: false,
    });
  },
});

const READ_PATTERN = /^(machine|atlas|session)\..+/;

export function validateRead(read) {
  if (typeof read !== 'string' || !READ_PATTERN.test(read)) {
    throw toolError('bad-read', `declared read must be namespaced machine.*/atlas.*/session.*: ${read}`);
  }
  return read;
}

// reads an ast declares, derived from its leaves (js leaves declare).
export function conditionReads(ast) {
  switch (ast.kind) {
    case 'compare':
    case 'changed': return [`${ast.namespace}.${ast.path}`];
    case 'all':
    case 'any': return [...new Set(ast.children.flatMap(conditionReads))];
    case 'not': return conditionReads(ast.child);
    case 'js': return [...ast.reads];
    case 'always':
    case 'never': return [];
    default: throw toolError('bad-predicate', `unknown condition kind: ${ast.kind}`);
  }
}

export function isTranslatable(ast) {
  switch (ast.kind) {
    case 'js': return false;
    case 'all':
    case 'any': return ast.children.every(isTranslatable);
    case 'not': return isTranslatable(ast.child);
    default: return true;
  }
}

// declarative form, or null when any leaf is js (no fake translation).
export function declarativeForm(ast) {
  if (!isTranslatable(ast)) return null;
  return JSON.parse(JSON.stringify(ast));
}

function compareValues(op, actual, expected) {
  switch (op) {
    case 'eq': return actual === expected;
    case 'ne': return actual !== expected;
    case 'gt': return actual > expected;
    case 'gte': return actual >= expected;
    case 'lt': return actual < expected;
    case 'lte': return actual <= expected;
    default: throw toolError('bad-predicate', `unknown comparator: ${op}`);
  }
}

// context: { machineState, atlasValues: {id: value}, session: {...},
// previous: same shape or null, read(namespace,path) optional override }
export function evaluateCondition(ast, context) {
  const read = (namespace, path, previous = false) => {
    const ctx = previous ? context.previous : context;
    if (!ctx) return undefined;
    if (namespace === 'machine') return resolveStateSchemaPath(ctx.machineState, path);
    if (namespace === 'atlas') {
      if (!(path in (ctx.atlasValues ?? {}))) {
        throw toolError('unknown-atlas-entry', `no atlas value for entry: ${path}`);
      }
      return ctx.atlasValues[path];
    }
    return ctx.session?.[path];
  };
  switch (ast.kind) {
    case 'always': return true;
    case 'never': return false;
    case 'compare': return compareValues(ast.op, read(ast.namespace, ast.path), ast.value);
    case 'changed': return context.previous !== null
      && read(ast.namespace, ast.path) !== read(ast.namespace, ast.path, true);
    case 'all': return ast.children.every((child) => evaluateCondition(child, context));
    case 'any': return ast.children.some((child) => evaluateCondition(child, context));
    case 'not': return !evaluateCondition(ast.child, context);
    case 'js': return Boolean(ast.callback({
      read: (namespaced) => {
        validateRead(namespaced);
        const dot = namespaced.indexOf('.');
        return read(namespaced.slice(0, dot), namespaced.slice(dot + 1));
      },
      quantum: context.session?.quantum,
    }));
    default: throw toolError('bad-predicate', `unknown condition kind: ${ast.kind}`);
  }
}

// ---- actions --------------------------------------------------------

const EFFECTS = ['machine.poke-register', 'machine.poke-memory', 'machine.poke-state-path', 'session.pause', ...LOG_SINKS];

export const act = Object.freeze({
  pokeRegister: (index, value) => deepFreeze({
    kind: 'poke-register', index, value, effects: ['machine.poke-register'], mutating: true,
  }),
  pokeMemory: (address, value) => deepFreeze({
    kind: 'poke-memory', address, value, effects: ['machine.poke-memory'], mutating: true,
  }),
  pokeStatePath: (path, value) => deepFreeze({
    kind: 'poke-state-path', path, value, effects: ['machine.poke-state-path'], mutating: true,
  }),
  pause: () => deepFreeze({ kind: 'pause', effects: ['session.pause'], mutating: false }),
  log: (sink, message, data = null) => {
    if (!LOG_SINKS.includes(sink)) throw toolError('bad-action', `unknown log sink: ${sink}`);
    return deepFreeze({ kind: 'log', sink, message, data, effects: [sink], mutating: false });
  },
  // raw js action: effects must be declared up front and are validated
  // against the known effect vocabulary; undeclared mutation through
  // the api object is refused at run time.
  js: (callback, { label = 'js action', effects = [] } = {}) => {
    if (typeof callback !== 'function') throw toolError('bad-action', 'act.js needs a callback');
    for (const effect of effects) {
      if (!EFFECTS.includes(effect)) throw toolError('bad-effect', `unknown declared effect: ${effect}`);
    }
    return Object.freeze({
      kind: 'js', label, effects: Object.freeze([...effects]), callback,
      mutating: effects.some((effect) => effect.startsWith('machine.')),
      translatable: false,
    });
  },
});

// ---- registries ------------------------------------------------------

export class Registry {
  constructor(kind) {
    this.kind = kind;
    this.entries = new Map();
  }

  define(name, entry) {
    if (this.entries.has(name)) {
      throw toolError('registry-duplicate', `${this.kind} already defined: ${name} (entries are immutable; use the local overlay to shadow)`);
    }
    const frozen = Object.freeze({ name, ...entry });
    this.entries.set(name, frozen);
    return frozen;
  }

  get(name) { return this.entries.get(name) ?? null; }
  has(name) { return this.entries.has(name); }
  list() { return [...this.entries.values()]; }
}

// predicate module: name -> { label, description, callback,
// declarative }. callback is the live evaluator; declarative is the
// ast or null when untranslatable (labeled, never faked).
export function predicateModuleEntry({ label, description = '', condition }) {
  if (!condition || typeof condition !== 'object' || !condition.kind) {
    throw toolError('bad-predicate', 'predicate module entry needs a condition ast');
  }
  return Object.freeze({
    label: label ?? 'unlabeled predicate',
    description,
    condition,
    declarative: declarativeForm(condition),
    translatable: isTranslatable(condition),
    reads: Object.freeze(conditionReads(condition)),
    callback: (context) => evaluateCondition(condition, context),
  });
}

// ---- tool session ----------------------------------------------------

export class ToolSession {
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.atlasPack = options.atlasPack ?? null;
    this.permissions = new Set(options.permissions ?? []);
    this.sinks = {
      'log.console': options.sinks?.['log.console'] ?? [],
      'log.file': options.sinks?.['log.file'] ?? null, // writer(entry) or array
      'log.stream': options.sinks?.['log.stream'] ?? null,
    };
    this.checkpointInterval = options.checkpointInterval ?? 60;
    this.retention = options.retention === false ? null : { ...TRACE_RETENTION_CAPS, ...(options.retention ?? {}) };
    this.traceArchive = options.traceArchive ?? null;
    this.horizonQuantum = runtime.traceBase?.quantum ?? 0;
    this.archivedSegments = 0;
    this.archiveError = null;
    this.hooks = new Registry('hook');
    for (const hook of HOOKS) this.hooks.define(hook.id, { ...hook });
    this.conditions = new Registry('condition');
    this.actions = new Registry('action');
    this.bindings = new Map();
    this.overlay = new Map(); // local condition definitions, shadow registry
    this.toolEvents = [];
    this.surfaced = [];
    this.paused = false;
    this.bindingFires = 0;
    this.pendingActions = [];
    this.checkpoints = new Map();
    this.namedCheckpoints = new Map();
    this.nextCheckpointId = 1;
    this.nextBindingId = 1;
    this.nextEventId = 1;
    if (runtime.romBytes !== null) this.checkpoint();
  }

  quantum() { return this.runtime.quantumIndex(); }

  coreCapabilities() {
    return this.runtime.declaration().capabilities.provided.map((cap) => cap.id);
  }

  context(previous = null, { eagerMachineState = false } = {}) {
    const atlasValues = {};
    if (this.atlasPack) {
      for (const entry of this.atlasPack.entries) {
        atlasValues[entry.id] = readAtlasEntryLive(this.runtime, entry).stateSchemaValue;
      }
    }
    // machineState is a full state encode; evaluate lazily, only
    // when a binding condition actually reads it (previous-context
    // is eager: it must capture pre-step state). encoding
    // unconditionally per hook per quantum starved the shell
    // audio scheduler on gb+nes (oz 2027-01-01 underrun).
    let machineState = eagerMachineState ? this.runtime.getState() : null;
    const runtime = this.runtime;
    return {
      get machineState() {
        if (machineState === null) machineState = runtime.getState();
        return machineState;
      },
      atlasValues,
      session: { quantum: this.quantum(), paused: this.paused, bindingFires: this.bindingFires },
      previous,
    };
  }

  record(type, detail = {}) {
    const event = { id: this.nextEventId, type, quantum: this.quantum(), ...detail };
    this.nextEventId += 1;
    this.toolEvents.push(event);
    if (this.retention && this.toolEvents.length > this.retention.maxToolEvents) {
      this.toolEvents.splice(0, this.toolEvents.length - this.retention.maxToolEvents);
    }
    return event;
  }

  // -- definitions -----------------------------------------------------

  defineCondition(name, entry) {
    return this.conditions.define(name, predicateModuleEntry(entry));
  }

  defineAction(name, { label, description = '', action }) {
    return this.actions.define(name, { label: label ?? name, description, action });
  }

  resolveCondition(condition) {
    if (typeof condition === 'string') {
      const entry = this.overlay.get(condition) ?? this.conditions.get(condition);
      if (!entry) throw toolError('unknown-condition', `no condition named: ${condition}`);
      return entry.condition;
    }
    return condition;
  }

  resolveAction(action) {
    if (typeof action === 'string') {
      const entry = this.actions.get(action);
      if (!entry) throw toolError('unknown-action', `no action named: ${action}`);
      return entry.action;
    }
    return action;
  }

  validateAction(action, timing) {
    for (const effect of action.effects) {
      if (LOG_SINKS.includes(effect)) {
        if (!this.permissions.has(effect)) {
          throw toolError('permission-denied', `log sink ${effect} needs the ${effect} permission (default-deny)`);
        }
        if (this.sinks[effect] === null) {
          throw toolError('sink-unconfigured', `log sink ${effect} has no writer configured in this session`);
        }
      }
    }
    if (timing === 'immediate-at-hook' && action.mutating) {
      throw toolError(
        'timing-refused',
        'mutating actions cannot run immediate-at-hook: mid-quantum mutation is not replayable from the event log. use quantum-boundary (deterministic) timing.',
      );
    }
  }

  // binding = hook x condition -> action. timing defaults to
  // quantum-boundary, labeled by determinism on the binding itself.
  bind({ hook = 'quantum-boundary', condition = pred.always(), action, timing = 'quantum-boundary', label = null }) {
    const hookEntry = this.hooks.get(hook);
    if (!hookEntry) throw toolError('unknown-hook', `no hook named: ${hook}`);
    if (hookEntry.cooperative && !this.coreCapabilities().includes(hookEntry.capability)) {
      throw toolError(
        'cooperative-only',
        `hook ${hook} is cooperative-only: this core does not declare ${hookEntry.capability}, so the binding is refused rather than faked`,
      );
    }
    const resolvedCondition = this.resolveCondition(condition);
    const resolvedAction = this.resolveAction(action);
    this.validateAction(resolvedAction, timing);
    const binding = Object.freeze({
      id: this.nextBindingId,
      hook,
      condition: resolvedCondition,
      action: resolvedAction,
      timing,
      determinism: timing === 'quantum-boundary' ? 'deterministic' : 'observational',
      label: label ?? `binding ${this.nextBindingId}`,
      reads: Object.freeze(conditionReads(resolvedCondition)),
    });
    this.nextBindingId += 1;
    this.bindings.set(binding.id, binding);
    this.record('binding-created', { bindingId: binding.id, hook, timing });
    return binding;
  }

  // breakpoint = pause-and-surface binding.
  breakpoint(condition, { hook = 'frame', label = 'breakpoint' } = {}) {
    return this.bind({ hook, condition, action: act.pause(), timing: 'immediate-at-hook', label });
  }

  unbind(bindingId) {
    const existed = this.bindings.delete(bindingId);
    if (existed) this.record('binding-removed', { bindingId });
    return existed;
  }

  // -- poke: frictionless surface, ephemeral mutator underneath --------

  pokeRegister(index, value) {
    this.runtime.applyMutator({ type: 'poke-register', index, value });
    return this.record('poke', { ephemeral: true, mutator: { type: 'poke-register', index, value } });
  }

  pokeMemory(address, value) {
    this.runtime.applyMutator({ type: 'poke-memory', address, value });
    return this.record('poke', { ephemeral: true, mutator: { type: 'poke-memory', address, value } });
  }

  pokeStatePath(path, value) {
    this.runtime.applyMutator({ type: 'poke-state-path', path, value });
    return this.record('poke', { ephemeral: true, mutator: { type: 'poke-state-path', path, value } });
  }

  // poke through an atlas entry: registers[n] pokes the register,
  // byte-region paths (wram[n]) poke bank-exact through the state
  // schema, otherwise the machine address is poked and labeled.
  pokeAtlas(entryId, value) {
    const entry = this.atlasPack?.entries.find((candidate) => candidate.id === entryId);
    if (!entry) throw toolError('unknown-atlas-entry', `no atlas entry: ${entryId}`);
    const before = readAtlasEntryLive(this.runtime, entry);
    const registerMatch = /^registers\[(\d+)\]$/.exec(entry.stateSchemaPath ?? '');
    const event = registerMatch
      ? this.pokeRegister(Number(registerMatch[1]), value)
      : /^[a-zA-Z]+\[\d+\]$/.test(entry.stateSchemaPath ?? '')
        ? this.pokeStatePath(entry.stateSchemaPath, value)
        : this.pokeMemory(entry.machineAddress, value);
    const after = readAtlasEntryLive(this.runtime, entry);
    // immediate read-back proof: mutation landed in machine state.
    // durability in-game is separate — the program may overwrite or
    // cache this byte; atlas row value after quanta is the check.
    event.proof = {
      entryId, requested: value,
      before: before.stateSchemaValue,
      after: after.stateSchemaValue,
      machineAfter: after.machineValue,
      landed: after.stateSchemaValue === value,
      note: 'landed in state now; if atlas value reverts after quanta, game overwrote/cached it or candidate address is wrong',
    };
    return event;
  }

  // promote a recorded ephemeral poke to a named binding.
  promotePoke(eventId, { hook = 'quantum-boundary', condition = pred.always(), label = null } = {}) {
    const event = this.toolEvents.find((candidate) => candidate.id === eventId && candidate.type === 'poke');
    if (!event) throw toolError('unknown-poke', `no poke event with id ${eventId}`);
    const action = event.mutator.type === 'poke-register'
      ? act.pokeRegister(event.mutator.index, event.mutator.value)
      : event.mutator.type === 'poke-state-path'
        ? act.pokeStatePath(event.mutator.path, event.mutator.value)
        : act.pokeMemory(event.mutator.address, event.mutator.value);
    const binding = this.bind({ hook, condition, action, label: label ?? `promoted poke ${eventId}` });
    this.record('poke-promoted', { pokeEventId: eventId, bindingId: binding.id });
    return binding;
  }

  // -- peek / press: programmatic observation + input -------------------

  peekAtlas(entryId) {
    const entry = this.atlasPack?.entries.find((candidate) => candidate.id === entryId);
    if (!entry) throw toolError('unknown-atlas-entry', `no atlas entry: ${entryId}`);
    const reading = readAtlasEntryLive(this.runtime, entry);
    return {
      entryId, label: entry.label, value: reading.stateSchemaValue,
      machineValue: reading.machineValue, quantum: this.quantum(),
      stateSchemaPath: entry.stateSchemaPath, machineAddress: entry.machineAddress,
    };
  }

  peek(entryId) { return this.peekAtlas(entryId); }

  // press declared input fields for n quanta. fields: 'up',
  // ['up','a'], or { up: 1 }. undeclared fields refuse by name.
  // resumes a paused session: programmatic input is an explicit act.
  press(fields, quanta = 1) {
    const values = Array.isArray(fields)
      ? Object.fromEntries(fields.map((field) => [field, 1]))
      : typeof fields === 'string' ? { [fields]: 1 } : { ...(fields ?? {}) };
    const declared = new Set(this.runtime.assembly.inputManifest.fields);
    for (const field of Object.keys(values)) {
      if (!declared.has(field)) {
        throw toolError('undeclared-input', `input field not declared by this core: ${field} (declared: ${[...declared].join(', ')})`);
      }
    }
    if (!Number.isInteger(quanta) || quanta <= 0 || quanta > 100000) {
      throw toolError('bad-press', `press quanta must be an integer 1..100000, got ${quanta}`);
    }
    if (this.paused) this.resume();
    let output = null;
    for (let count = 0; count < quanta; count += 1) {
      output = this.step(values);
      if (output === null && this.paused) { this.resume(); output = this.step(values); }
    }
    const result = {
      fields: Object.keys(values), quanta, quantum: this.quantum(),
      stateHash: this.runtime.stateHash(),
    };
    this.record('press', result);
    return result;
  }

  // -- execution ---------------------------------------------------------

  // checkpoint() keeps the numeric rewind cache; checkpoint('name')
  // is the programmatic save point before doing something stupid:
  // machine.checkpoint('before-stupid'); ...; machine.rewind('before-stupid')
  checkpoint(name = null) {
    const quantum = this.quantum();
    const snapshot = this.runtime.snapshot();
    this.checkpoints.set(quantum, snapshot);
    this.compactTrace();
    if (name === null || name === undefined) return quantum;
    if (typeof name !== 'string' || !/^[\w][\w.-]*$/.test(name)) {
      throw toolError('bad-checkpoint', `checkpoint name must match [\\w][\\w.-]*, got ${name}`);
    }
    const entry = { name, quantum, snapshot, stateHash: this.runtime.stateHash() };
    this.namedCheckpoints.set(name, entry);
    while (this.namedCheckpoints.size > 64) {
      this.namedCheckpoints.delete(this.namedCheckpoints.keys().next().value);
    }
    this.record('checkpoint', { name, quantum, stateHash: entry.stateHash });
    return { name, quantum, stateHash: entry.stateHash };
  }

  listCheckpoints() {
    return [...this.namedCheckpoints.values()]
      .map(({ name, quantum, stateHash }) => ({ name, quantum, stateHash }));
  }

  // bounded retention (oz 2027-01-01 long-run memory): ring of
  // checkpoints + trace window in memory; older segment rotates to
  // the archive sink (IndexedDB in shell) before pruning. horizon
  // is honest: rewind/branch before it refuse by name, trace()
  // carries a horizon marker, export carries traceBase snapshot so
  // retained-window replay stays bit-exact.
  compactTrace() {
    if (!this.retention) return null;
    const quanta = [...this.checkpoints.keys()].sort((a, b) => a - b);
    if (!quanta.length) return null;
    let horizon = this.horizonQuantum;
    const windowFloor = this.quantum() - this.retention.maxTraceQuanta;
    const atOrBefore = quanta.filter((q) => q <= windowFloor);
    if (atOrBefore.length) horizon = Math.max(horizon, atOrBefore[atOrBefore.length - 1]);
    if (quanta.length > this.retention.maxCheckpoints) {
      horizon = Math.max(horizon, quanta[quanta.length - this.retention.maxCheckpoints]);
    }
    if (horizon <= this.horizonQuantum || !this.checkpoints.has(horizon)) return null;
    const segment = {
      kind: 'corebump.trace-segment', version: 1,
      romHash: this.runtime.romHash, coreId: this.runtime.assembly.coreId,
      fromQuantum: this.horizonQuantum, toQuantum: horizon,
      events: sliceEventLog(this.runtime.eventLog, 0, horizon),
      toolEvents: this.toolEvents.filter((e) => e.quantum < horizon),
      checkpoints: quanta.filter((q) => q < horizon)
        .map((q) => ({ quantum: q, snapshot: this.checkpoints.get(q) })),
      baseCheckpoint: { quantum: horizon, snapshot: this.checkpoints.get(horizon) },
    };
    if (this.traceArchive) {
      this.archivedSegments += 1;
      Promise.resolve()
        .then(() => this.traceArchive.put(segment))
        .catch((error) => { this.archiveError = String(error?.message ?? error); });
    }
    this.runtime.eventLog = sliceEventLog(this.runtime.eventLog, horizon);
    this.toolEvents = this.toolEvents.filter((e) => e.quantum >= horizon);
    for (const q of quanta) if (q < horizon) this.checkpoints.delete(q);
    this.horizonQuantum = horizon;
    this.runtime.traceBase = { quantum: horizon, snapshot: this.checkpoints.get(horizon) };
    return segment;
  }

  retentionStatus() {
    return {
      horizonQuantum: this.horizonQuantum,
      rewindHorizon: this.horizonQuantum,
      currentQuantum: this.quantum(),
      retainedQuanta: this.quantum() - this.horizonQuantum,
      caps: this.retention ? { ...this.retention } : null,
      checkpoints: this.checkpoints.size,
      namedCheckpoints: this.namedCheckpoints?.size ?? 0,
      runtimeEvents: this.runtime.eventLog.length,
      toolEvents: this.toolEvents.length,
      archivedSegments: this.archivedSegments,
      archiveKind: this.traceArchive?.kind ?? 'none-pruned',
      archiveCaps: this.traceArchive?.caps ?? null,
      archiveError: this.archiveError,
    };
  }

  applyAction(action, binding) {
    if (action.kind === 'poke-register') {
      this.runtime.applyMutator({ type: 'poke-register', index: action.index, value: action.value });
    } else if (action.kind === 'poke-memory') {
      this.runtime.applyMutator({ type: 'poke-memory', address: action.address, value: action.value });
    } else if (action.kind === 'poke-state-path') {
      this.runtime.applyMutator({ type: 'poke-state-path', path: action.path, value: action.value });
    } else if (action.kind === 'pause') {
      this.paused = true;
      const surfaced = {
        bindingId: binding?.id ?? null, label: binding?.label ?? 'pause', quantum: this.quantum(),
      };
      this.surfaced.push(surfaced);
      this.record('surfaced', surfaced);
      return;
    } else if (action.kind === 'log') {
      this.emitLog(action.sink, action.message, action.data);
      return;
    } else if (action.kind === 'js') {
      const declared = new Set(action.effects);
      const guard = (effect) => {
        if (!declared.has(effect)) {
          throw toolError('undeclared-effect', `js action attempted ${effect} without declaring it`);
        }
      };
      action.callback({
        pokeRegister: (index, value) => { guard('machine.poke-register'); this.pokeRegister(index, value); },
        pokeMemory: (address, value) => { guard('machine.poke-memory'); this.pokeMemory(address, value); },
        pokeStatePath: (path, value) => { guard('machine.poke-state-path'); this.pokeStatePath(path, value); },
        pause: () => { guard('session.pause'); this.applyAction(act.pause(), binding); },
        log: (sink, message, data) => { guard(sink); this.emitLog(sink, message, data); },
        quantum: this.quantum(),
      });
      return;
    } else {
      throw toolError('bad-action', `unknown action kind: ${action.kind}`);
    }
    this.record('action-applied', { bindingId: binding?.id ?? null, action: action.kind });
  }

  emitLog(sink, message, data = null) {
    this.validateAction(act.log(sink, message), 'immediate-at-hook');
    const entry = {
      quantum: this.quantum(), sink, level: 'info', message, data,
    };
    const target = this.sinks[sink];
    if (Array.isArray(target)) target.push(entry);
    else target(entry);
    this.record('log', { sink, message });
    return entry;
  }

  fireHook(hook, previousContext) {
    // no bindings on this hook: no context, no state encode.
    let any = false;
    for (const binding of this.bindings.values()) {
      if (binding.hook === hook) { any = true; break; }
    }
    if (!any) return;
    const context = this.context(previousContext);
    for (const binding of this.bindings.values()) {
      if (binding.hook !== hook) continue;
      if (!evaluateCondition(binding.condition, context)) continue;
      this.bindingFires += 1;
      this.record('binding-fired', { bindingId: binding.id, hook, timing: binding.timing });
      if (binding.timing === 'immediate-at-hook' || hook === 'quantum-boundary') {
        this.applyAction(binding.action, binding);
      } else {
        // mutating action fired after the step: queue for the next
        // quantum boundary, where it is recorded deterministically.
        this.pendingActions.push({ action: binding.action, binding });
      }
    }
  }

  // quantum step is the mandatory unit. returns the frame, or null
  // when paused (breakpoint surfaced; call resume() to continue).
  step(frame) {
    if (this.paused) return null;
    // queued mutating actions land at this boundary, before the step.
    const pending = this.pendingActions;
    this.pendingActions = [];
    for (const { action, binding } of pending) this.applyAction(action, binding);
    this.fireHook('quantum-boundary', null);
    if (this.paused) return null;
    const needsPrevious = [...this.bindings.values()]
      .some((binding) => binding.hook === 'frame' || binding.hook === 'watchpoint');
    const previous = needsPrevious ? this.context(null, { eagerMachineState: true }) : null;
    const output = this.runtime.step(frame);
    this.fireHook('frame', previous);
    this.fireHook('watchpoint', previous);
    if (this.quantum() % this.checkpointInterval === 0) this.checkpoint();
    return output;
  }

  resume() {
    this.paused = false;
    this.record('resumed', {});
  }

  // finer stepping is cooperative-only and labeled; refused by name on
  // cores that do not declare it.
  stepFiner(unit = 'instruction') {
    const capability = `step.${unit}`;
    if (!this.coreCapabilities().includes(capability)) {
      throw toolError(
        'cooperative-only',
        `finer stepping (${unit}) is cooperative-only: this core does not declare ${capability}. quantum step is the mandatory unit.`,
      );
    }
    throw toolError('cooperative-only', `core declares ${capability} but no finer-step driver is wired yet`);
  }

  // -- trace / rewind / branch -------------------------------------------

  // trace = merged event log filtered. runtime events are session
  // truth; tool events are the overlay. filter: { types, fromQuantum,
  // toQuantum, source: 'runtime'|'tool'|'all' }
  trace(filter = {}) {
    const runtimeEvents = sliceEventLog(
      this.runtime.eventLog,
      filter.fromQuantum ?? 0,
      filter.toQuantum === undefined ? Infinity : filter.toQuantum + 1,
    ).map((event) => ({ source: 'runtime', ...event }));
    const toolEvents = this.toolEvents.map((event) => ({ source: 'tool', ...event }));
    let events = filter.source === 'runtime' ? runtimeEvents
      : filter.source === 'tool' ? toolEvents
        : [...runtimeEvents, ...toolEvents];
    if (filter.types) events = events.filter((event) => filter.types.includes(event.type));
    if (filter.fromQuantum !== undefined) {
      events = events.filter((e) => e.quantum + (e.type === 'input' ? inputRepeat(e) - 1 : 0) >= filter.fromQuantum);
    }
    if (filter.toQuantum !== undefined) events = events.filter((e) => e.quantum <= filter.toQuantum);
    if (this.horizonQuantum > 0 && filter.source !== 'runtime'
      && (!filter.types || filter.types.includes('trace-horizon'))) {
      events.push({
        source: 'tool', type: 'trace-horizon', quantum: this.horizonQuantum,
        detail: `older trace rotated to ${this.traceArchive?.kind ?? 'pruned (no archive)'}; rewind horizon q${this.horizonQuantum}`,
      });
    }
    events = events
      .map((event, index) => ({ event, index }))
      .sort((a, b) => (a.event.quantum - b.event.quantum) || (a.index - b.index))
      .map(({ event }) => event);
    // bounded by default: a trace query never returns (or renders)
    // the whole log. page with {limit, cursor}; {latest:true} takes
    // the newest window. truncation is a labeled marker row with
    // total/shown/nextCursor, never silent omission.
    const limit = filter.limit === undefined ? 200 : filter.limit;
    if (!Number.isInteger(limit) || limit < 1) {
      throw toolError('bad-trace-limit', `trace limit must be a positive integer, got ${filter.limit}`);
    }
    const total = events.length;
    const cursor = filter.cursor === undefined
      ? (filter.latest ? Math.max(0, total - limit) : 0)
      : filter.cursor;
    if (!Number.isInteger(cursor) || cursor < 0) {
      throw toolError('bad-trace-cursor', `trace cursor must be a non-negative integer, got ${filter.cursor}`);
    }
    const page = events.slice(cursor, cursor + limit);
    if (total > page.length) {
      const nextCursor = cursor + page.length < total ? cursor + page.length : null;
      page.push({
        source: 'tool', type: 'trace-truncated',
        quantum: page.length ? page[page.length - 1].quantum : cursor,
        detail: `trace truncated: showing ${page.length} of ${total} events`
          + (nextCursor !== null ? `; next page machine.trace({ limit: ${limit}, cursor: ${nextCursor} })` : '; earlier events exist, page with cursor'),
        total, shown: page.length, truncated: true, cursor, nextCursor,
      });
    }
    return page;
  }

  replayPrefix(runtime, events, targetQuantum) {
    for (const event of sliceEventLog(events, 0, targetQuantum)) {
      if (event.type === 'input') {
        const frame = Uint8Array.from(
          event.frame.match(/../g).map((pair) => parseInt(pair, 16)),
        );
        for (let i = 0; i < inputRepeat(event); i += 1) runtime.step(frame);
      } else if (event.type === 'mutator') runtime.applyMutator(event.action);
      else if (event.type === 'persistent-pickup') runtime.pickupPersistentStorage();
    }
  }

  // rewind = checkpoint restore + replay to the target boundary.
  // events at or after the target are truncated: the log forks here.
  rewind(target) {
    if (typeof target === 'string') {
      const entry = this.namedCheckpoints.get(target);
      if (!entry) {
        throw toolError('unknown-checkpoint', `no checkpoint named: ${target} (have: ${[...this.namedCheckpoints.keys()].join(', ') || 'none'})`);
      }
      this.runtime.restore(entry.snapshot);
      this.runtime.eventLog = sliceEventLog(this.runtime.eventLog, 0, entry.quantum);
      for (const quantum of [...this.checkpoints.keys()]) {
        if (quantum > entry.quantum) this.checkpoints.delete(quantum);
      }
      for (const [name, candidate] of [...this.namedCheckpoints]) {
        if (candidate.quantum > entry.quantum) this.namedCheckpoints.delete(name);
      }
      this.pendingActions = [];
      this.paused = true;
      this.record('rewound', { checkpoint: target, toQuantum: entry.quantum });
      return {
        checkpoint: target, quantum: this.quantum(), stateHash: this.runtime.stateHash(),
      };
    }
    const targetQuantum = target;
    if (targetQuantum < 0 || targetQuantum > this.quantum()) {
      throw toolError('bad-rewind', `cannot rewind to quantum ${targetQuantum} from ${this.quantum()}`);
    }
    if (targetQuantum < this.horizonQuantum) {
      throw toolError('bad-rewind', `quantum ${targetQuantum} is before the rewind horizon q${this.horizonQuantum}; older trace rotated out of memory (${this.traceArchive?.kind ?? 'pruned'})`);
    }
    const events = this.runtime.eventLog.map((event) => JSON.parse(JSON.stringify(event)));
    const checkpointQuanta = [...this.checkpoints.keys()]
      .filter((quantum) => quantum <= targetQuantum)
      .sort((a, b) => b - a);
    if (checkpointQuanta.length === 0) {
      throw toolError('bad-rewind', 'no checkpoint at or before the target quantum');
    }
    const from = checkpointQuanta[0];
    this.runtime.restore(this.checkpoints.get(from));
    this.runtime.eventLog = sliceEventLog(events, 0, from);
    this.replayPrefix(this.runtime, sliceEventLog(events, from, targetQuantum), targetQuantum);
    for (const quantum of [...this.checkpoints.keys()]) {
      if (quantum > targetQuantum) this.checkpoints.delete(quantum);
    }
    this.pendingActions = [];
    this.paused = true;
    this.record('rewound', { fromCheckpoint: from, toQuantum: targetQuantum });
    return { fromCheckpoint: from, quantum: this.quantum(), stateHash: this.runtime.stateHash() };
  }

  // branch = fork the log at a quantum into a fresh runtime + session;
  // the original is untouched.
  branch(targetQuantum) {
    if (targetQuantum < 0 || targetQuantum > this.quantum()) {
      throw toolError('bad-branch', `cannot branch at quantum ${targetQuantum} from ${this.quantum()}`);
    }
    if (targetQuantum < this.horizonQuantum) {
      throw toolError('bad-branch', `quantum ${targetQuantum} is before the rewind horizon q${this.horizonQuantum}`);
    }
    const header = this.runtime.sessionHeader();
    const fork = new Runtime({
      coreId: header.coreId,
      coreVersion: header.coreVersion,
      config: this.runtime.assembly.config,
      inputManifest: this.runtime.assembly.inputManifest,
    });
    fork.loadMedia(this.runtime.romBytes, {
      persistentBytes: this.runtime.initialPersistentBytes ?? undefined,
    });
    if (this.runtime.traceBase) {
      fork.restore(this.runtime.traceBase.snapshot);
      fork.traceBase = this.runtime.traceBase;
    }
    this.replayPrefix(fork, this.runtime.eventLog, targetQuantum);
    const session = new ToolSession(fork, {
      atlasPack: this.atlasPack,
      permissions: [...this.permissions],
      sinks: this.sinks,
      checkpointInterval: this.checkpointInterval,
      retention: this.retention,
      traceArchive: this.traceArchive,
    });
    for (const entry of this.conditions.list()) {
      session.conditions.define(entry.name, {
        label: entry.label, description: entry.description, condition: entry.condition,
        declarative: entry.declarative, translatable: entry.translatable,
        reads: entry.reads, callback: entry.callback,
      });
    }
    for (const binding of this.bindings.values()) {
      session.bind({
        hook: binding.hook, condition: binding.condition, action: binding.action,
        timing: binding.timing, label: binding.label,
      });
    }
    session.record('branched', { fromQuantum: this.quantum(), atQuantum: targetQuantum });
    this.record('branch-created', { atQuantum: targetQuantum });
    return session;
  }

  // -- predicate module export / import ----------------------------------

  exportPredicateModule() {
    const entries = {};
    const all = new Map();
    for (const entry of this.conditions.list()) all.set(entry.name, entry);
    for (const [name, entry] of this.overlay) all.set(name, entry);
    for (const [name, entry] of all) {
      entries[name] = {
        label: entry.label,
        description: entry.description,
        declarative: entry.declarative,
        translatable: entry.translatable,
        reads: [...entry.reads],
        ...(entry.translatable ? {} : { note: 'js escape hatch: untranslatable, callback source not exported as declarative' }),
      };
    }
    return { kind: 'corebump.predicate-module', version: 1, entries };
  }

  importPredicateModule(module, { overlay = true } = {}) {
    if (module?.kind !== 'corebump.predicate-module') {
      throw toolError('bad-module', 'not a corebump predicate module');
    }
    const imported = [];
    for (const [name, entry] of Object.entries(module.entries)) {
      if (!entry.translatable || !entry.declarative) {
        throw toolError('untranslatable-entry', `entry ${name} is js-only/untranslatable and cannot be imported as declarative`);
      }
      const defined = predicateModuleEntry({
        label: entry.label, description: entry.description, condition: deepFreeze(entry.declarative),
      });
      if (overlay) this.overlay.set(name, Object.freeze({ name, ...defined }));
      else this.conditions.define(name, defined);
      imported.push(name);
    }
    return imported;
  }
}

// ---- dev console core --------------------------------------------------
// one substrate, two panes: the repl evaluates js with the machine api
// bound; the registry pane lists entries and produces dsl snippets
// that insert into the repl (never a second syntax). repl definitions
// enter the session local overlay; session export is a predicate
// module. headless here; the shell renders the panes.

export function createDevConsole(session) {
  const output = [];
  const print = (...values) => {
    const line = values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(' ');
    output.push(line);
    return line;
  };
  const machine = {
    get quantum() { return session.quantum(); },
    get state() { return session.runtime.getState(); },
    get hash() { return session.runtime.stateHash(); },
    get paused() { return session.paused; },
    pokeRegister: (index, value) => session.pokeRegister(index, value),
    pokeMemory: (address, value) => session.pokeMemory(address, value),
    pokeStatePath: (path, value) => session.pokeStatePath(path, value),
    pokeAtlas: (entryId, value) => session.pokeAtlas(entryId, value),
    promotePoke: (eventId, options) => session.promotePoke(eventId, options),
    peekAtlas: (entryId) => session.peekAtlas(entryId),
    peek: (entryId) => session.peek(entryId),
    press: (fields, quanta) => session.press(fields, quanta),
    checkpoint: (name) => session.checkpoint(name),
    checkpoints: () => session.listCheckpoints(),
    step: (frame) => session.step(frame),
    resume: () => session.resume(),
    rewind: (target) => session.rewind(target),
    branch: (quantum) => session.branch(quantum),
    trace: (filter) => session.trace(filter),
    retention: () => session.retentionStatus(),
  };
  const api = {
    machine,
    pred,
    act,
    print,
    bind: (spec) => session.bind(spec),
    breakpoint: (condition, options) => session.breakpoint(condition, options),
    // repl definitions enter the local overlay, shadowing the registry
    define: (name, label, condition, description = '') => {
      const entry = predicateModuleEntry({ label, description, condition });
      session.overlay.set(name, Object.freeze({ name, ...entry }));
      session.record('overlay-defined', { name });
      return entry;
    },
    exportModule: () => session.exportPredicateModule(),
  };

  function registryPane() {
    const rows = [];
    for (const hook of session.hooks.list()) {
      rows.push({ kind: 'hook', name: hook.name, label: hook.label, snippet: `bind({ hook: '${hook.name}', condition: pred.always(), action: act.pause() })` });
    }
    const conditionRows = new Map();
    for (const entry of session.conditions.list()) conditionRows.set(entry.name, { entry, overlay: false });
    for (const [name, entry] of session.overlay) conditionRows.set(name, { entry, overlay: true });
    for (const [name, { entry, overlay }] of conditionRows) {
      rows.push({
        kind: 'condition', name, label: entry.label, overlay,
        translatable: entry.translatable,
        snippet: `breakpoint('${name}')`,
      });
    }
    for (const entry of session.actions.list()) {
      rows.push({ kind: 'action', name: entry.name, label: entry.label, snippet: `bind({ condition: pred.always(), action: '${entry.name}' })` });
    }
    for (const binding of session.bindings.values()) {
      rows.push({
        kind: 'binding', name: String(binding.id), label: binding.label,
        hook: binding.hook, timing: binding.timing, determinism: binding.determinism,
        snippet: `machine.trace({ types: ['binding-fired'] })`,
      });
    }
    return rows;
  }

  function evalLine(code) {
    const names = Object.keys(api);
    // dev console is the user's own repl over their own machine; the
    // sandbox/permission tier for shared plugins is slice 5.
    try {
      let fn;
      try {
        fn = new Function(...names, `"use strict"; return (${code});`);
      } catch {
        fn = new Function(...names, `"use strict"; ${code}`);
      }
      const value = fn(...names.map((name) => api[name]));
      const text = formatEvalValue(value);
      output.push(`> ${code}`, text);
      session.record('console-eval', { code });
      return { ok: true, value, text };
    } catch (error) {
      output.push(`> ${code}`, `error: ${error.message}`);
      return { ok: false, error: error.message, text: `error: ${error.message}` };
    }
  }

  return { api, machine, output, evalLine, registryPane, print };
}
