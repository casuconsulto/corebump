// speed + keyboard remapping model (oz 2027-01-01 spec): speed is
// a shell scheduler concern, cores never know the rate; rate is
// session-only and resets to 1 on load. keyboard mappings persist
// global + per-system override, physical event.code positions,
// devtools reserved keys stay reserved. pure model, shell wires it.

export const SPEED_RATES = [0.25, 0.5, 1, 2, 4, 8];
export const AUDIO_AT_SPEED_MODES = ['pitch', 'drop', 'mute'];
// reversible implementation choice until oz rules: pitch keeps
// audio present at every rate, slow-motion included.
export const DEFAULT_AUDIO_AT_SPEED = 'pitch';
export const SPEED_INPUT_STORAGE_KEY = 'corebump.speed-input.v1';
export const RESERVED_CODES = new Set([
  'Backquote', 'F8', 'F10', 'Escape',
]);

export function normalizeRate(rate) {
  return SPEED_RATES.includes(rate) ? rate : 1;
}

// session state: rate lives here only, never persisted. a fresh
// session (page load, new game) always starts at 1.
export function createSpeedSession({ audioMode = DEFAULT_AUDIO_AT_SPEED } = {}) {
  return {
    rate: 1,
    audioMode: AUDIO_AT_SPEED_MODES.includes(audioMode) ? audioMode : DEFAULT_AUDIO_AT_SPEED,
    holdFastForward: false,
    toggleFastForward: false,
    baseRate: 1,
  };
}

export function effectiveRate(session) {
  if (session.holdFastForward || session.toggleFastForward) return 4;
  return normalizeRate(session.rate);
}

// netplay: never unilateral. without session agreement a local
// rate change is refused by name; with agreement the agreed rate
// is the rate.
export function speedChangePlan({ requestedRate, netplayActive = false, agreedRate = null } = {}) {
  const rate = normalizeRate(requestedRate);
  if (!netplayActive) return { allowed: true, rate, reason: null };
  if (agreedRate !== null && normalizeRate(agreedRate) === rate) {
    return { allowed: true, rate, reason: 'session agreement' };
  }
  return {
    allowed: false,
    rate: agreedRate !== null ? normalizeRate(agreedRate) : 1,
    reason: 'netplay speed follows session agreement; local rate change refused',
  };
}

// quanta due for a wall interval at a rate. grouping only: the
// same total quanta run regardless of rate, so replay hashes are
// rate-independent.
export function quantaForWallInterval({ wallMs, quantumMs, rate }) {
  return Math.floor((wallMs * normalizeRate(rate)) / quantumMs + 1e-9);
}

export function maxQuantaForRate(rate, baseMax = 5) {
  return Math.max(baseMax, Math.ceil(baseMax * normalizeRate(rate)));
}

// audio plan per quantum at speed. pitch: playbackRate follows
// rate (slow-motion stretches, named not accidental). drop: play
// one quantum in ceil(rate) at realtime pitch, drop the rest.
// mute: schedule nothing away from 1x. advanceFactor keeps the
// audio timeline synced to wall clock in every mode.
export function audioAtSpeedPlan({ mode, rate, quantumIndex = 0 } = {}) {
  const r = normalizeRate(rate);
  const m = AUDIO_AT_SPEED_MODES.includes(mode) ? mode : DEFAULT_AUDIO_AT_SPEED;
  if (r === 1) return { play: true, playbackRate: 1, advanceFactor: 1, mode: m, fallback: null };
  if (m === 'mute') return { play: false, playbackRate: 1, advanceFactor: 1 / r, mode: m, fallback: null };
  if (m === 'drop') {
    if (r < 1) {
      // dropping below realtime would gap; named fallback to pitch.
      return { play: true, playbackRate: r, advanceFactor: 1 / r, mode: m, fallback: 'drop below 1x falls back to pitch' };
    }
    const stride = Math.ceil(r);
    return {
      play: quantumIndex % stride === 0,
      playbackRate: 1,
      advanceFactor: 1 / r,
      mode: m,
      fallback: null,
    };
  }
  return { play: true, playbackRate: r, advanceFactor: 1 / r, mode: m, fallback: null };
}

// ---- keyboard remapping -------------------------------------------
// canonical action strips the port prefix so a global binding for
// dpad.up applies to gb dpad.up and nes port1.dpad.up alike.
export function canonicalAction(field) {
  return String(field).replace(/^port\d+\./, '');
}

export function defaultBindings(descriptorKeyboard = {}) {
  const bindings = {};
  for (const [code, field] of Object.entries(descriptorKeyboard)) {
    const action = canonicalAction(field);
    if (!bindings[action]) bindings[action] = [];
    bindings[action].push(code);
  }
  return bindings;
}

// persisted shape: { global: {action: code}, systems: {id:
// {action: code}}, audioMode }. speed rate is never in here.
export function loadSpeedInputPrefs(storage) {
  const empty = { global: {}, systems: {}, audioMode: DEFAULT_AUDIO_AT_SPEED };
  if (!storage) return empty;
  try {
    const parsed = JSON.parse(storage.getItem(SPEED_INPUT_STORAGE_KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      global: sanitizeMap(parsed.global),
      systems: Object.fromEntries(
        Object.entries(parsed.systems ?? {}).map(([id, map]) => [id, sanitizeMap(map)]),
      ),
      audioMode: AUDIO_AT_SPEED_MODES.includes(parsed.audioMode)
        ? parsed.audioMode
        : DEFAULT_AUDIO_AT_SPEED,
    };
  } catch {
    return empty;
  }
}

function sanitizeMap(map) {
  if (!map || typeof map !== 'object') return {};
  return Object.fromEntries(
    Object.entries(map).filter(([action, code]) =>
      typeof action === 'string'
      && (code === null || (typeof code === 'string' && !RESERVED_CODES.has(code)))),
  );
}

export function saveSpeedInputPrefs(storage, prefs) {
  if (!storage) return;
  storage.setItem(SPEED_INPUT_STORAGE_KEY, JSON.stringify({
    global: sanitizeMap(prefs.global),
    systems: Object.fromEntries(
      Object.entries(prefs.systems ?? {}).map(([id, map]) => [id, sanitizeMap(map)]),
    ),
    audioMode: AUDIO_AT_SPEED_MODES.includes(prefs.audioMode)
      ? prefs.audioMode
      : DEFAULT_AUDIO_AT_SPEED,
  }));
}

// effective code -> field map for a descriptor: defaults, minus
// codes claimed by a remapped action, plus global then per-system
// primary bindings (override inherits unset actions from global,
// which inherits defaults).
export function effectiveKeyboard({ descriptorKeyboard = {}, prefs, systemId } = {}) {
  const defaults = defaultBindings(descriptorKeyboard);
  const fieldByAction = {};
  for (const field of Object.values(descriptorKeyboard)) {
    fieldByAction[canonicalAction(field)] = field;
  }
  const primary = {};
  for (const [action, codes] of Object.entries(defaults)) primary[action] = codes[0];
  for (const [action, code] of Object.entries(prefs?.global ?? {})) {
    if (action in primary) primary[action] = code;
  }
  for (const [action, code] of Object.entries(prefs?.systems?.[systemId] ?? {})) {
    if (action in primary) primary[action] = code;
  }
  const claimed = new Set(Object.values(primary).filter(Boolean));
  const effective = {};
  // secondary defaults survive unless another action claimed the code.
  for (const [action, codes] of Object.entries(defaults)) {
    for (const code of codes.slice(1)) {
      if (!claimed.has(code)) effective[code] = fieldByAction[action];
    }
  }
  for (const [action, code] of Object.entries(primary)) {
    if (code) effective[code] = fieldByAction[action];
  }
  return effective;
}

export function bindingRows({ descriptorKeyboard = {}, prefs, systemId, scope }) {
  const defaults = defaultBindings(descriptorKeyboard);
  const effective = effectiveKeyboard({ descriptorKeyboard, prefs, systemId });
  const codeByField = {};
  for (const [code, field] of Object.entries(effective)) {
    const action = canonicalAction(field);
    if (!codeByField[action]) codeByField[action] = [];
    codeByField[action].push(code);
  }
  return Object.keys(defaults).sort().map((action) => ({
    action,
    codes: codeByField[action] ?? [],
    scopeValue: scope === 'system'
      ? prefs?.systems?.[systemId]?.[action] ?? null
      : prefs?.global?.[action] ?? null,
    inherited: scope === 'system' && !(action in (prefs?.systems?.[systemId] ?? {})),
  }));
}

// assign a code to an action in a scope. conflict = code already
// primary for another action in the effective map; warn first,
// swap is the default resolution, clear is explicit. reserved
// devtools codes refuse unless devtools is disabled.
export function assignBinding({
  prefs, scope, systemId, action, code, descriptorKeyboard = {},
  resolution = null, devtoolsDisabled = false,
} = {}) {
  if (RESERVED_CODES.has(code) && !devtoolsDisabled) {
    return { ok: false, reason: `${code} is reserved for devtools`, prefs };
  }
  const effective = effectiveKeyboard({ descriptorKeyboard, prefs, systemId });
  const holderField = effective[code];
  const holder = holderField ? canonicalAction(holderField) : null;
  if (holder && holder !== action && !resolution) {
    return {
      ok: false,
      conflict: holder,
      reason: `${code} is already bound to ${holder}; swap (default) or clear it explicitly`,
      prefs,
    };
  }
  const next = structuredClone(prefs);
  const target = scope === 'system'
    ? (next.systems[systemId] ??= {})
    : next.global;
  if (holder && holder !== action && resolution === 'swap') {
    const rows = bindingRows({ descriptorKeyboard, prefs, systemId, scope });
    const mine = rows.find((row) => row.action === action)?.codes[0] ?? null;
    if (mine) target[holder] = mine;
    else delete target[holder];
  } else if (holder && holder !== action && resolution === 'clear') {
    // explicit clear: holder loses the code in this scope; if it
    // was inherited, pin it to its next default-free state by
    // recording the clear in the same scope.
    target[holder] = null;
    delete target[holder];
    if (scope === 'system') {
      // inheritance would resurrect it; record explicit unbind.
      target[holder] = ' unbound';
    }
  }
  target[action] = code;
  return { ok: true, conflict: holder && holder !== action ? holder : null, prefs: next };
}

export function resetBindings({ prefs, scope, systemId }) {
  const next = structuredClone(prefs);
  if (scope === 'system') delete next.systems[systemId];
  else next.global = {};
  return next;
}
