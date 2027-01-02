// scenario language (slice 4): declare observe / route / assert up
// front, the harness runs the route deterministically and returns a
// verdict with evidence + replay. an llm (or a human) expresses
// conditions and orchestrates inputs in language instead of driving
// bytes; direct control stays available through the tools substrate,
// the scenario is for testing a claim.
//
// one ast, two front ends: the js builder is the reference, the
// constrained plain language is the default. equal expressiveness is
// proven by the round-trip conformance corpus in tests (builder ->
// plain -> ast and plain -> ast -> plain -> ast). the js escape
// hatch (js steps, pred.js conditions) is labeled js-only and
// untranslatable: rendering it to plain refuses by name, suite-pack
// import refuses it, never a fake declarative form.
//
// llm freeform pipeline: freeform -> constrained plain -> ast, never
// llm straight to ast. the constrained text is the artifact a human
// reads, edits, and confirms before anything runs.
//
// suites are shareable as declarative data packs (decided in slice 4
// under the roadmap open question; recorded in docs/scenario.md):
// declarative scenarios travel, js entries are labeled in the pack
// and refused on import, exactly like predicate modules. a shared
// route is a tas-style route by construction — inputs, conditions,
// and assertions, no rom bytes.

import { sha256Hex } from './hash.js';
import { observeMachine } from './observation.js';
import { Runtime, runtimeAssemblyForCore } from './runtime.js';
import { ToolSession, act, evaluateCondition, isTranslatable } from './tools.js';

export const SCENARIO_API_VERSION = 1;

function scenarioError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const STEP_KINDS = ['press', 'wait', 'wait-until', 'poke-atlas', 'poke-register', 'poke-memory', 'poke-state-path', 'peek-atlas', 'checkpoint', 'rewind', 'assert', 'observe', 'js'];
const MANIPULATION_STEPS = ['poke-atlas', 'poke-register', 'poke-memory', 'poke-state-path', 'checkpoint', 'rewind', 'js'];
const ASSERTION_MODES = ['within', 'invariant', 'at-end'];

// ---- ast normalization ------------------------------------------------

export function normalizeScenario(input) {
  if (!input || typeof input !== 'object') {
    throw scenarioError('bad-scenario', 'scenario must be an object');
  }
  const apparatus = input.apparatus ?? {};
  const ast = {
    kind: 'scenario',
    version: SCENARIO_API_VERSION,
    goal: input.goal ?? '',
    apparatus: {
      coreId: apparatus.coreId ?? 'corebump.chip8',
      romHash: apparatus.romHash ?? null,
      atlasLayers: [...(apparatus.atlasLayers ?? ['bundled'])],
      seedSnapshot: apparatus.seedSnapshot ?? null,
      bindings: (apparatus.bindings ?? []).map((binding) => ({
        hook: binding.hook ?? 'quantum-boundary',
        condition: binding.condition,
        action: binding.action,
      })),
      observationPoints: [...(apparatus.observationPoints ?? [])],
      manipulation: apparatus.manipulation ?? 'allowed',
    },
    budget: { maxQuanta: input.budget?.maxQuanta ?? 1000 },
    route: (input.route ?? []).map((step) => ({ ...step })),
    assertions: (input.assertions ?? []).map((assertion) => ({
      condition: assertion.condition,
      mode: assertion.mode ?? 'at-end',
      withinQuanta: assertion.withinQuanta ?? null,
    })),
  };
  if (!ast.goal) throw scenarioError('bad-scenario', 'scenario needs a goal');
  if (!Number.isInteger(ast.budget.maxQuanta) || ast.budget.maxQuanta <= 0) {
    throw scenarioError('bad-scenario', 'budget.maxQuanta must be a positive integer');
  }
  if (!['allowed', 'none'].includes(ast.apparatus.manipulation)) {
    throw scenarioError('bad-scenario', `manipulation must be allowed|none, got ${ast.apparatus.manipulation}`);
  }
  for (const step of ast.route) {
    if (!STEP_KINDS.includes(step.kind)) {
      throw scenarioError('bad-scenario', `unknown route step kind: ${step.kind}`);
    }
    // tas distinction: manipulation none = inputs/peek/assert only.
    // poke/checkpoint/rewind/js refuse at declaration, not mid-run.
    if (ast.apparatus.manipulation === 'none' && MANIPULATION_STEPS.includes(step.kind)) {
      throw scenarioError('manipulation-forbidden', `tas scenario (manipulation: none) cannot contain ${step.kind} step`);
    }
  }
  if (ast.apparatus.manipulation === 'none' && ast.apparatus.bindings.length > 0) {
    throw scenarioError('manipulation-forbidden', 'tas scenario (manipulation: none) cannot contain bindings');
  }
  for (const assertion of ast.assertions) {
    if (!ASSERTION_MODES.includes(assertion.mode)) {
      throw scenarioError('bad-scenario', `unknown assertion mode: ${assertion.mode}`);
    }
    if (assertion.mode === 'within' && !Number.isInteger(assertion.withinQuanta)) {
      throw scenarioError('bad-scenario', 'within assertion needs withinQuanta');
    }
  }
  return ast;
}

function conditionHasJs(condition) {
  return !isTranslatable(condition);
}

export function scenarioTranslatable(ast) {
  const normalized = normalizeScenario(ast);
  if (normalized.route.some((step) => step.kind === 'js')) return false;
  if (normalized.assertions.some((assertion) => conditionHasJs(assertion.condition))) return false;
  if (normalized.apparatus.bindings.some((binding) => conditionHasJs(binding.condition))) return false;
  if (normalized.route.some((step) => (step.kind === 'wait-until' || step.kind === 'assert') && conditionHasJs(step.condition))) return false;
  return true;
}

// rewrite atlas aliases to canonical ids everywhere they can appear,
// so a shared artifact resolves where the alias does not exist.
export function canonicalizeScenario(ast, atlas) {
  const normalized = normalizeScenario(ast);
  const rewriteCondition = (condition) => {
    if (!condition || typeof condition !== 'object') return condition;
    if (condition.kind === 'compare' || condition.kind === 'changed') {
      return condition.namespace === 'atlas'
        ? { ...condition, path: atlas.resolveId(condition.path) }
        : condition;
    }
    if (condition.kind === 'all' || condition.kind === 'any') {
      return { ...condition, children: condition.children.map(rewriteCondition) };
    }
    if (condition.kind === 'not') return { ...condition, child: rewriteCondition(condition.child) };
    return condition;
  };
  normalized.apparatus.observationPoints = normalized.apparatus.observationPoints
    .map((point) => (point.startsWith('machine:') ? point : atlas.resolveId(point)));
  normalized.apparatus.bindings = normalized.apparatus.bindings.map((binding) => ({
    ...binding, condition: rewriteCondition(binding.condition),
  }));
  normalized.route = normalized.route.map((step) => {
    if (step.kind === 'poke-atlas' || step.kind === 'peek-atlas') return { ...step, entryId: atlas.resolveId(step.entryId) };
    if (step.kind === 'assert') return { ...step, condition: rewriteCondition(step.condition) };
    if (step.kind === 'wait-until') return { ...step, condition: rewriteCondition(step.condition) };
    return step;
  });
  normalized.assertions = normalized.assertions.map((assertion) => ({
    ...assertion, condition: rewriteCondition(assertion.condition),
  }));
  return normalized;
}

// ---- js builder dsl (reference front end) ------------------------------

export function scenario(goal) {
  const draft = {
    goal,
    apparatus: { bindings: [], observationPoints: [] },
    budget: {},
    route: [],
    assertions: [],
  };
  const builder = {
    core(coreId) { draft.apparatus.coreId = coreId; return builder; },
    romHash(hash) { draft.apparatus.romHash = hash; return builder; },
    atlasLayers(layers) { draft.apparatus.atlasLayers = [...layers]; return builder; },
    seedSnapshot(id) { draft.apparatus.seedSnapshot = id === null ? null : { id }; return builder; },
    observationPoints(points) { draft.apparatus.observationPoints = [...points]; return builder; },
    manipulation(mode) { draft.apparatus.manipulation = mode; return builder; },
    tas() { draft.apparatus.manipulation = 'none'; return builder; },
    binding(binding) { draft.apparatus.bindings.push(binding); return builder; },
    budget(maxQuanta) { draft.budget.maxQuanta = maxQuanta; return builder; },
    press(fields, quanta = 1) {
      draft.route.push({ kind: 'press', fields: Array.isArray(fields) ? [...fields] : [fields], quanta });
      return builder;
    },
    wait(quanta) { draft.route.push({ kind: 'wait', quanta }); return builder; },
    waitUntil(condition, withinQuanta) {
      draft.route.push({ kind: 'wait-until', condition, withinQuanta });
      return builder;
    },
    pokeAtlas(entryId, value) { draft.route.push({ kind: 'poke-atlas', entryId, value }); return builder; },
    pokeRegister(index, value) { draft.route.push({ kind: 'poke-register', index, value }); return builder; },
    pokeMemory(address, value) { draft.route.push({ kind: 'poke-memory', address, value }); return builder; },
    pokeStatePath(path, value) { draft.route.push({ kind: 'poke-state-path', path, value }); return builder; },
    peekAtlas(entryId) { draft.route.push({ kind: 'peek-atlas', entryId }); return builder; },
    checkpoint(name) { draft.route.push({ kind: 'checkpoint', name }); return builder; },
    rewind(name) { draft.route.push({ kind: 'rewind', name }); return builder; },
    assert(condition) { draft.route.push({ kind: 'assert', condition }); return builder; },
    observe(label) { draft.route.push({ kind: 'observe', label }); return builder; },
    // js escape hatch: labeled js-only, untranslatable, refused on
    // suite-pack import. never rendered as plain language.
    jsStep(label, callback) {
      if (typeof callback !== 'function') {
        throw scenarioError('bad-scenario', 'jsStep needs a callback');
      }
      draft.route.push({ kind: 'js', label, callback, translatable: false });
      return builder;
    },
    assertWithin(condition, withinQuanta) {
      draft.assertions.push({ condition, mode: 'within', withinQuanta });
      return builder;
    },
    assertAtEnd(condition) {
      draft.assertions.push({ condition, mode: 'at-end', withinQuanta: null });
      return builder;
    },
    invariant(condition) {
      draft.assertions.push({ condition, mode: 'invariant', withinQuanta: null });
      return builder;
    },
    build() { return normalizeScenario(draft); },
  };
  return builder;
}

// ---- constrained plain language (default front end) --------------------

const PLAIN_OPS = { eq: '==', ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const PLAIN_OP_TO_AST = Object.fromEntries(
  Object.entries(PLAIN_OPS).map(([ast, plain]) => [plain, ast]),
);

export function renderConditionPlain(condition) {
  switch (condition.kind) {
    case 'always': return 'always';
    case 'never': return 'never';
    case 'compare': {
      if (typeof condition.value !== 'number') {
        throw scenarioError('untranslatable-value', `plain language carries numeric comparisons only, got ${typeof condition.value}`);
      }
      return `${condition.namespace} ${condition.path} ${PLAIN_OPS[condition.op]} ${condition.value}`;
    }
    case 'changed': return `${condition.namespace} ${condition.path} changed`;
    case 'all':
    case 'any':
      return `${condition.kind}(${condition.children.map(renderConditionPlain).join('; ')})`;
    case 'not': return `not(${renderConditionPlain(condition.child)})`;
    case 'js':
      throw scenarioError('js-only', `js condition "${condition.label}" is untranslatable; no fake plain form`);
    default:
      throw scenarioError('bad-condition', `unknown condition kind: ${condition.kind}`);
  }
}

function parseConditionPlain(text) {
  const trimmed = text.trim();
  if (trimmed === 'always') return { kind: 'always' };
  if (trimmed === 'never') return { kind: 'never' };
  const composite = /^(all|any|not)\((.*)\)$/.exec(trimmed);
  if (composite) {
    const [, kind, inner] = composite;
    if (kind === 'not') return { kind: 'not', child: parseConditionPlain(inner) };
    return { kind, children: splitPlainConditions(inner).map(parseConditionPlain) };
  }
  const changed = /^(atlas|machine|session) (\S+) changed$/.exec(trimmed);
  if (changed) return { kind: 'changed', namespace: changed[1], path: changed[2] };
  const compare = /^(atlas|machine|session) (\S+) (==|!=|>=|<=|>|<) (-?\d+)$/.exec(trimmed);
  if (compare) {
    return {
      kind: 'compare',
      namespace: compare[1],
      path: compare[2],
      op: PLAIN_OP_TO_AST[compare[3]],
      value: Number(compare[4]),
    };
  }
  throw scenarioError('bad-plain-condition', `cannot parse condition: ${text}`);
}

// split on top-level semicolons (paren depth zero)
function splitPlainConditions(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ';' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function renderActionPlain(action) {
  switch (action.kind) {
    case 'pause': return 'pause';
    case 'poke-register': return `poke register ${action.index} = ${action.value}`;
    case 'poke-memory': return `poke memory ${action.address} = ${action.value}`;
    case 'log': return `log ${action.sink} ${action.message}`;
    default:
      throw scenarioError('js-only', `action kind ${action.kind} has no plain form`);
  }
}

function parseActionPlain(text) {
  const trimmed = text.trim();
  if (trimmed === 'pause') return { kind: 'pause' };
  let match = /^poke register (\d+) = (-?\d+)$/.exec(trimmed);
  if (match) return { kind: 'poke-register', index: Number(match[1]), value: Number(match[2]) };
  match = /^poke memory (\d+) = (-?\d+)$/.exec(trimmed);
  if (match) return { kind: 'poke-memory', address: Number(match[1]), value: Number(match[2]) };
  match = /^log (log\.console|log\.file|log\.stream) (.+)$/.exec(trimmed);
  if (match) return { kind: 'log', sink: match[1], message: match[2] };
  throw scenarioError('bad-plain-action', `cannot parse action: ${text}`);
}

function renderStepPlain(step) {
  switch (step.kind) {
    case 'press': return `press ${step.fields.join('+')} for ${step.quanta} quanta`;
    case 'wait': return `wait ${step.quanta} quanta`;
    case 'wait-until':
      return `wait until ${renderConditionPlain(step.condition)} within ${step.withinQuanta} quanta`;
    case 'poke-atlas': return `poke atlas ${step.entryId} = ${step.value}`;
    case 'poke-register': return `poke register ${step.index} = ${step.value}`;
    case 'poke-memory': return `poke memory ${step.address} = ${step.value}`;
    case 'poke-state-path': return `poke state ${step.path} = ${step.value}`;
    case 'peek-atlas': return `peek atlas ${step.entryId}`;
    case 'checkpoint': return `checkpoint ${step.name}`;
    case 'rewind': return `rewind ${step.name}`;
    case 'assert': return `assert ${renderConditionPlain(step.condition)}`;
    case 'observe': return `observe ${step.label}`;
    case 'js':
      throw scenarioError('js-only', `js step "${step.label}" is untranslatable; no fake plain form`);
    default:
      throw scenarioError('bad-scenario', `unknown route step kind: ${step.kind}`);
  }
}

export function renderScenarioPlain(ast) {
  const normalized = normalizeScenario(ast);
  const lines = [`goal: ${normalized.goal}`];
  lines.push(`core: ${normalized.apparatus.coreId}`);
  if (normalized.apparatus.romHash) lines.push(`rom-hash: ${normalized.apparatus.romHash}`);
  lines.push(`budget: ${normalized.budget.maxQuanta} quanta`);
  if (normalized.apparatus.manipulation === 'none') lines.push('manipulation: none');
  if (normalized.apparatus.atlasLayers.length > 0) {
    lines.push(`atlas-layers: ${normalized.apparatus.atlasLayers.join(', ')}`);
  }
  if (normalized.apparatus.seedSnapshot) {
    lines.push(`seed-snapshot: ${normalized.apparatus.seedSnapshot.id}`);
  }
  if (normalized.apparatus.observationPoints.length > 0) {
    lines.push(`observation-points: ${normalized.apparatus.observationPoints.join(', ')}`);
  }
  for (const binding of normalized.apparatus.bindings) {
    lines.push(`binding: on ${binding.hook} when ${renderConditionPlain(binding.condition)} do ${renderActionPlain(binding.action)}`);
  }
  lines.push('route:');
  for (const step of normalized.route) lines.push(`  ${renderStepPlain(step)}`);
  for (const assertion of normalized.assertions) {
    if (assertion.mode === 'within') {
      lines.push(`assert: ${renderConditionPlain(assertion.condition)} within ${assertion.withinQuanta} quanta`);
    } else if (assertion.mode === 'invariant') {
      lines.push(`invariant: ${renderConditionPlain(assertion.condition)}`);
    } else {
      lines.push(`assert at end: ${renderConditionPlain(assertion.condition)}`);
    }
  }
  return lines.join('\n');
}

export function parseScenarioPlain(text) {
  if (typeof text !== 'string') {
    throw scenarioError('bad-plain', 'constrained plain language is text');
  }
  const draft = {
    goal: '',
    apparatus: { bindings: [], observationPoints: [], atlasLayers: [] },
    budget: {},
    route: [],
    assertions: [],
  };
  let inRoute = false;
  const lines = text.split('\n');
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    const fail = (message) => {
      throw scenarioError('bad-plain', `line ${index + 1}: ${message}`);
    };
    if (line === '' || line.startsWith('#')) return;
    if (line === 'route:') { inRoute = true; return; }
    if (inRoute && rawLine.startsWith('  ')) {
      try {
        draft.route.push(parseStepPlain(line));
      } catch (error) {
        fail(error.message);
      }
      return;
    }
    inRoute = false;
    let match;
    if ((match = /^goal: (.+)$/.exec(line))) draft.goal = match[1];
    else if ((match = /^core: (\S+)$/.exec(line))) draft.apparatus.coreId = match[1];
    else if ((match = /^rom-hash: (\S+)$/.exec(line))) draft.apparatus.romHash = match[1];
    else if ((match = /^budget: (\d+) quanta$/.exec(line))) draft.budget.maxQuanta = Number(match[1]);
    else if ((match = /^manipulation: (allowed|none)$/.exec(line))) draft.apparatus.manipulation = match[1];
    else if ((match = /^atlas-layers: (.+)$/.exec(line))) {
      draft.apparatus.atlasLayers = match[1].split(',').map((part) => part.trim());
    } else if ((match = /^seed-snapshot: (\S+)$/.exec(line))) {
      draft.apparatus.seedSnapshot = { id: match[1] };
    } else if ((match = /^observation-points: (.+)$/.exec(line))) {
      draft.apparatus.observationPoints = match[1].split(',').map((part) => part.trim());
    } else if ((match = /^binding: on (\S+) when (.+) do (.+)$/.exec(line))) {
      try {
        draft.apparatus.bindings.push({
          hook: match[1],
          condition: parseConditionPlain(match[2]),
          action: parseActionPlain(match[3]),
        });
      } catch (error) { fail(error.message); }
    } else if ((match = /^assert at end: (.+)$/.exec(line))) {
      try {
        draft.assertions.push({ condition: parseConditionPlain(match[1]), mode: 'at-end', withinQuanta: null });
      } catch (error) { fail(error.message); }
    } else if ((match = /^assert: (.+) within (\d+) quanta$/.exec(line))) {
      try {
        draft.assertions.push({
          condition: parseConditionPlain(match[1]), mode: 'within', withinQuanta: Number(match[2]),
        });
      } catch (error) { fail(error.message); }
    } else if ((match = /^invariant: (.+)$/.exec(line))) {
      try {
        draft.assertions.push({ condition: parseConditionPlain(match[1]), mode: 'invariant', withinQuanta: null });
      } catch (error) { fail(error.message); }
    } else if (line.startsWith('js:')) {
      fail('js entries are js-only and untranslatable; they cannot enter through plain language');
    } else {
      fail(`unrecognized line: ${line}`);
    }
  });
  if (draft.apparatus.atlasLayers.length === 0) draft.apparatus.atlasLayers = ['bundled'];
  return normalizeScenario(draft);
}

function parseStepPlain(line) {
  let match;
  if ((match = /^press (\S+) for (\d+) quanta$/.exec(line))) {
    return { kind: 'press', fields: match[1].split('+'), quanta: Number(match[2]) };
  }
  if ((match = /^wait until (.+) within (\d+) quanta$/.exec(line))) {
    return { kind: 'wait-until', condition: parseConditionPlain(match[1]), withinQuanta: Number(match[2]) };
  }
  if ((match = /^wait (\d+) quanta$/.exec(line))) {
    return { kind: 'wait', quanta: Number(match[1]) };
  }
  if ((match = /^poke atlas (\S+) = (-?\d+)$/.exec(line))) {
    return { kind: 'poke-atlas', entryId: match[1], value: Number(match[2]) };
  }
  if ((match = /^poke register (\d+) = (-?\d+)$/.exec(line))) {
    return { kind: 'poke-register', index: Number(match[1]), value: Number(match[2]) };
  }
  if ((match = /^poke memory (\d+) = (-?\d+)$/.exec(line))) {
    return { kind: 'poke-memory', address: Number(match[1]), value: Number(match[2]) };
  }
  if ((match = /^poke state (\S+) = (-?\d+)$/.exec(line))) {
    return { kind: 'poke-state-path', path: match[1], value: Number(match[2]) };
  }
  if ((match = /^peek atlas (\S+)$/.exec(line))) {
    return { kind: 'peek-atlas', entryId: match[1] };
  }
  if ((match = /^checkpoint ([\w][\w.-]*)$/.exec(line))) {
    return { kind: 'checkpoint', name: match[1] };
  }
  if ((match = /^rewind ([\w][\w.-]*)$/.exec(line))) {
    return { kind: 'rewind', name: match[1] };
  }
  if ((match = /^assert (.+)$/.exec(line))) {
    return { kind: 'assert', condition: parseConditionPlain(match[1]) };
  }
  if ((match = /^observe (\S+)$/.exec(line))) {
    return { kind: 'observe', label: match[1] };
  }
  if (line.startsWith('js:')) {
    throw scenarioError('js-only', 'js steps are js-only and untranslatable');
  }
  throw scenarioError('bad-plain-step', `cannot parse route step: ${line}`);
}

// ---- llm freeform pipeline ---------------------------------------------
// freeform -> constrained plain -> ast. the translator (an llm
// adapter in production, a stub in tests) must return constrained
// text; returning an ast/object is refused by name, because that is
// exactly the straight-to-ast path this pipeline exists to prevent.
// the constrained text is returned as the confirmable artifact: a
// human reads/edits/confirms it before runScenario ever sees the ast.
export async function freeformToConstrained(freeformText, translator) {
  if (typeof translator !== 'function') {
    throw scenarioError('bad-pipeline', 'freeform pipeline needs a translator function (llm adapter)');
  }
  const constrainedText = await translator(freeformText);
  if (typeof constrainedText !== 'string') {
    throw scenarioError(
      'llm-straight-to-ast',
      'translator returned a non-text artifact; the pipeline is freeform -> constrained plain -> ast, never llm straight to ast',
    );
  }
  const ast = parseScenarioPlain(constrainedText); // validates the constrained form
  return {
    kind: 'corebump.freeform-translation',
    artifact: 'constrained-plain-language',
    confirmable: true,
    freeformText,
    constrainedText,
    ast,
  };
}

// ---- harness ------------------------------------------------------------

function declarativeActionToTools(action) {
  switch (action.kind) {
    case 'pause': return act.pause();
    case 'poke-register': return act.pokeRegister(action.index, action.value);
    case 'poke-memory': return act.pokeMemory(action.address, action.value);
    case 'log': return act.log(action.sink, action.message);
    default:
      throw scenarioError('bad-action', `unknown declarative action kind: ${action.kind}`);
  }
}

// run a scenario deterministically. options: { romBytes, atlas
// (resolved layers), seedSnapshots: { id: snapshot }, permissions }.
// verdict carries per-assertion evidence, observations taken on the
// route, failures by name, and the replay (session header + event
// log) so any verdict can be re-run bit-exactly.
export function runScenario(ast, options) {
  const { romBytes, atlas, seedSnapshots = {}, permissions = [], persistentBytes = undefined } = options;
  let normalized = normalizeScenario(ast);
  if (atlas) normalized = canonicalizeScenario(normalized, atlas);
  if (normalized.apparatus.romHash && sha256Hex(romBytes) !== normalized.apparatus.romHash) {
    throw scenarioError('rom-mismatch', 'rom hash does not match scenario apparatus pin');
  }
  const runtime = new Runtime(runtimeAssemblyForCore(normalized.apparatus.coreId));
  runtime.loadMedia(romBytes, { persistentBytes });
  if (normalized.apparatus.seedSnapshot) {
    const snapshot = seedSnapshots[normalized.apparatus.seedSnapshot.id];
    if (!snapshot) {
      throw scenarioError(
        'unknown-seed-snapshot',
        `seed snapshot not supplied: ${normalized.apparatus.seedSnapshot.id}`,
      );
    }
    runtime.restore(snapshot);
  }
  const logConsole = [];
  const session = new ToolSession(runtime, {
    atlasPack: atlas ? { entries: atlas.entries } : null,
    permissions,
    sinks: { 'log.console': logConsole },
  });
  for (const binding of normalized.apparatus.bindings) {
    session.bind({
      hook: binding.hook,
      condition: binding.condition,
      action: declarativeActionToTools(binding.action),
      label: 'scenario binding',
    });
  }

  const failures = [];
  const observations = [];
  const peeks = [];
  const checkpoints = [];
  const assertionState = normalized.assertions.map((assertion) => ({
    ...assertion,
    satisfiedAtQuantum: null,
    violatedAtQuantum: null,
  }));
  let previousContext = null;
  let quantaRun = 0;
  let budgetExceeded = false;
  let stopped = false;

  const checkAssertions = () => {
    const context = session.context(previousContext);
    for (const assertion of assertionState) {
      const holds = evaluateCondition(assertion.condition, context);
      if (assertion.mode === 'within' && holds && assertion.satisfiedAtQuantum === null) {
        assertion.satisfiedAtQuantum = session.quantum();
      }
      if (assertion.mode === 'invariant' && !holds && assertion.violatedAtQuantum === null) {
        assertion.violatedAtQuantum = session.quantum();
      }
    }
    previousContext = context;
  };

  const stepOnce = (values) => {
    if (quantaRun >= normalized.budget.maxQuanta) {
      budgetExceeded = true;
      stopped = true;
      return false;
    }
    const output = session.step(values);
    if (output === null && session.paused) {
      // a binding paused-and-surfaced: evidence, then the harness
      // resumes deterministically. the pause is in the tool log.
      session.resume();
      return stepOnce(values);
    }
    quantaRun += 1;
    checkAssertions();
    return true;
  };

  checkAssertions();
  for (const step of normalized.route) {
    if (stopped) break;
    if (step.kind === 'press') {
      const values = {};
      for (const field of step.fields) values[field] = 1;
      for (let count = 0; count < step.quanta && !stopped; count += 1) stepOnce(values);
    } else if (step.kind === 'wait') {
      for (let count = 0; count < step.quanta && !stopped; count += 1) stepOnce({});
    } else if (step.kind === 'wait-until') {
      let waited = 0;
      const holdsNow = () => evaluateCondition(step.condition, session.context(previousContext));
      while (!holdsNow()) {
        if (waited >= step.withinQuanta) {
          failures.push(
            `wait-until timed out after ${step.withinQuanta} quanta at q=${session.quantum()}: ${renderConditionPlain(step.condition)}`,
          );
          stopped = true;
          break;
        }
        if (!stepOnce({})) break;
        waited += 1;
      }
    } else if (step.kind === 'poke-atlas') {
      session.pokeAtlas(step.entryId, step.value);
      checkAssertions();
    } else if (step.kind === 'poke-register') {
      session.pokeRegister(step.index, step.value);
      checkAssertions();
    } else if (step.kind === 'poke-memory') {
      session.pokeMemory(step.address, step.value);
      checkAssertions();
    } else if (step.kind === 'poke-state-path') {
      session.pokeStatePath(step.path, step.value);
      checkAssertions();
    } else if (step.kind === 'peek-atlas') {
      peeks.push(session.peekAtlas(step.entryId));
    } else if (step.kind === 'checkpoint') {
      checkpoints.push(session.checkpoint(step.name));
    } else if (step.kind === 'rewind') {
      checkpoints.push(session.rewind(step.name));
      session.resume();
      previousContext = null;
      checkAssertions();
    } else if (step.kind === 'assert') {
      const holds = evaluateCondition(step.condition, session.context(previousContext));
      if (!holds) {
        failures.push(`route assertion failed at q=${session.quantum()}: ${renderConditionPlain(step.condition)}`);
        stopped = true;
      }
    } else if (step.kind === 'observe') {
      if (!atlas) throw scenarioError('no-atlas', 'observe step needs a resolved atlas');
      observations.push({
        label: step.label,
        observation: observeMachine(runtime, atlas, {
          points: normalized.apparatus.observationPoints.length > 0
            ? normalized.apparatus.observationPoints
            : undefined,
        }),
      });
    } else if (step.kind === 'js') {
      step.callback({ session, runtime });
      checkAssertions();
    }
  }

  const endContext = session.context(previousContext);
  const assertionResults = assertionState.map((assertion) => {
    let pass;
    let evidence;
    if (assertion.mode === 'within') {
      pass = assertion.satisfiedAtQuantum !== null
        && assertion.satisfiedAtQuantum <= assertion.withinQuanta;
      evidence = assertion.satisfiedAtQuantum === null
        ? `never held within ${assertion.withinQuanta} quanta`
        : `first held at q=${assertion.satisfiedAtQuantum} (deadline ${assertion.withinQuanta})`;
    } else if (assertion.mode === 'invariant') {
      pass = assertion.violatedAtQuantum === null;
      evidence = pass
        ? `held every quantum through q=${session.quantum()}`
        : `first violated at q=${assertion.violatedAtQuantum}`;
    } else {
      pass = evaluateCondition(assertion.condition, endContext);
      evidence = pass ? `holds at end q=${session.quantum()}` : `does not hold at end q=${session.quantum()}`;
    }
    let conditionText;
    try {
      conditionText = renderConditionPlain(assertion.condition);
    } catch {
      conditionText = `js condition "${assertion.condition.label ?? 'unlabeled'}" (js-only)`;
    }
    return {
      mode: assertion.mode,
      withinQuanta: assertion.withinQuanta,
      conditionText,
      pass,
      evidence,
      satisfiedAtQuantum: assertion.satisfiedAtQuantum,
      violatedAtQuantum: assertion.violatedAtQuantum,
    };
  });
  if (budgetExceeded) {
    failures.push(`budget exceeded: stopped at ${normalized.budget.maxQuanta} quanta`);
  }
  for (const result of assertionResults) {
    if (!result.pass) failures.push(`assertion failed (${result.mode}): ${result.conditionText} — ${result.evidence}`);
  }

  return {
    kind: 'corebump.scenario-verdict',
    version: SCENARIO_API_VERSION,
    goal: normalized.goal,
    pass: failures.length === 0,
    quantaRun,
    budget: { maxQuanta: normalized.budget.maxQuanta, exceeded: budgetExceeded },
    assertions: assertionResults,
    manipulation: normalized.apparatus.manipulation,
    observations,
    peeks,
    checkpoints,
    failures,
    bindingFires: session.bindingFires,
    logConsole,
    finalStateHash: runtime.stateHash(),
    replay: runtime.exportSession(),
  };
}

// ---- suite packs: shareable declarative data ---------------------------

export function exportSuitePack(scenarios, options = {}) {
  const declarative = [];
  const jsEntries = [];
  for (const ast of scenarios) {
    let normalized = normalizeScenario(ast);
    if (options.atlas) normalized = canonicalizeScenario(normalized, options.atlas);
    if (scenarioTranslatable(normalized)) {
      declarative.push(JSON.parse(JSON.stringify(normalized)));
    } else {
      jsEntries.push({
        goal: normalized.goal,
        declarative: null,
        translatable: false,
        note: 'contains js escape-hatch entries: labeled js-only, refused on import',
      });
    }
  }
  return {
    kind: 'corebump.scenario-suite',
    version: SCENARIO_API_VERSION,
    scenarios: declarative,
    jsEntries,
  };
}

export function importSuitePack(pack) {
  if (pack?.kind !== 'corebump.scenario-suite') {
    throw scenarioError('bad-suite-pack', 'not a corebump scenario suite pack');
  }
  if ((pack.jsEntries ?? []).length > 0) {
    const goals = pack.jsEntries.map((entry) => entry.goal).join(', ');
    throw scenarioError(
      'js-only-entry',
      `suite pack contains js-only scenarios (${goals}); refused on import rather than pretending they are declarative`,
    );
  }
  return pack.scenarios.map((ast) => normalizeScenario(ast));
}
