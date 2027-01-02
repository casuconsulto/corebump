// devtools surface model (oz steering 2027-01-01): all anchors
// switchable, one session moved not copied. bottom drawer is the
// desktop default; right/left inspector anchors, undocked
// standalone window, and the full console tab host the same node.
// phone gets a bottom sheet (peek/half/full) that is
// registry-first: tap chips/actions, minimal typing, repl still
// available as a tab. anchor/height/width/tab/sheet are
// remembered (persisted by the shell in local storage).
//
// tabs: console / registry / watch / trace / atlas / analyzer.
// breakpoint surfacing raises the devtools (remembered anchor,
// console tab) so pause-and-surface is visible wherever it was.
// poke rows carry a promote snippet inline: poke -> promote to a
// named binding without typing (machine.promotePoke).
//
// running rule: view/anchor never gates the core; only a hidden
// document pauses (coreShouldRun).

import { readAtlasEntryLive } from './atlas.js';

export const CONSOLE_VIEWS = Object.freeze(['play', 'console']);
export const DEVTOOLS_ANCHORS = Object.freeze(['bottom', 'right', 'left', 'undocked']);
export const DEVTOOLS_TABS = Object.freeze(['console', 'registry', 'watch', 'trace', 'atlas', 'analyzer']);
export const DEVTOOLS_SHEETS = Object.freeze(['peek', 'half', 'full']);
export const DEVTOOLS_PREFS_KEY = 'corebump.devtools.prefs.v1';

const clamp = (value, low, high, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(high, Math.max(low, number)) : fallback;
};
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

export function normalizeDevtoolsPrefs(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    anchor: pick(source.anchor, DEVTOOLS_ANCHORS, 'bottom'),
    tab: pick(source.tab, DEVTOOLS_TABS, 'console'),
    heightPct: clamp(source.heightPct, 20, 90, 45),
    widthPct: clamp(source.widthPct, 20, 75, 38),
    sheet: pick(source.sheet, DEVTOOLS_SHEETS, 'half'),
  };
}

export function parseDevtoolsPrefs(text) {
  try { return normalizeDevtoolsPrefs(JSON.parse(text ?? 'null')); }
  catch { return normalizeDevtoolsPrefs(); }
}

export function loadDevtoolsPrefs(storage) {
  try { return parseDevtoolsPrefs(storage?.getItem(DEVTOOLS_PREFS_KEY)); }
  catch { return normalizeDevtoolsPrefs(); }
}

export function saveDevtoolsPrefs(storage, prefs) {
  try { storage?.setItem(DEVTOOLS_PREFS_KEY, JSON.stringify(normalizeDevtoolsPrefs(prefs))); }
  catch { /* storage unavailable: prefs stay session-local */ }
}

// phone = narrow viewport or coarse pointer on a narrow screen.
// registry-first there; desktop keeps the remembered tab.
export function isPhoneDevtools({ width = 1024, coarsePointer = false } = {}) {
  return width <= 640 || (coarsePointer && width <= 820);
}

export function defaultDevtoolsTab({ phone = false, remembered = 'console' } = {}) {
  return phone ? 'registry' : pick(remembered, DEVTOOLS_TABS, 'console');
}

export function createConsoleSurfaceState(initialPrefs = {}) {
  let view = 'play';
  let drawerOpen = false;
  let prefs = normalizeDevtoolsPrefs(initialPrefs);
  let phone = false;
  const state = {
    get view() { return view; },
    get drawerOpen() { return drawerOpen; },
    get anchor() { return prefs.anchor; },
    get tab() { return prefs.tab; },
    get phone() { return phone; },
    get prefs() { return { ...prefs }; },
    get placement() {
      if (view === 'console') return 'tab';
      if (!drawerOpen) return 'hidden';
      if (phone) return 'sheet';
      return prefs.anchor === 'bottom' ? 'drawer' : prefs.anchor;
    },
    showPlay() { view = 'play'; return state.snapshot(); },
    showConsole() { view = 'console'; return state.snapshot(); },
    openDrawer(tab) {
      view = 'play'; drawerOpen = true;
      if (tab) prefs = { ...prefs, tab: pick(tab, DEVTOOLS_TABS, prefs.tab) };
      return state.snapshot();
    },
    closeDrawer() { drawerOpen = false; return state.snapshot(); },
    toggleDrawer() {
      if (view === 'console') return state.openDrawer();
      drawerOpen = !drawerOpen;
      return state.snapshot();
    },
    setAnchor(anchor) {
      prefs = { ...prefs, anchor: pick(anchor, DEVTOOLS_ANCHORS, prefs.anchor) };
      view = 'play'; drawerOpen = true;
      return state.snapshot();
    },
    cycleAnchor() {
      const next = DEVTOOLS_ANCHORS[(DEVTOOLS_ANCHORS.indexOf(prefs.anchor) + 1) % DEVTOOLS_ANCHORS.length];
      return state.setAnchor(next);
    },
    setTab(tab) {
      prefs = { ...prefs, tab: pick(tab, DEVTOOLS_TABS, prefs.tab) };
      return state.snapshot();
    },
    setHeightPct(heightPct) {
      prefs = { ...prefs, heightPct: clamp(heightPct, 20, 90, prefs.heightPct) };
      return state.snapshot();
    },
    setWidthPct(widthPct) {
      prefs = { ...prefs, widthPct: clamp(widthPct, 20, 75, prefs.widthPct) };
      return state.snapshot();
    },
    setSheet(sheet) {
      prefs = { ...prefs, sheet: pick(sheet, DEVTOOLS_SHEETS, prefs.sheet) };
      return state.snapshot();
    },
    cycleSheet() {
      const next = DEVTOOLS_SHEETS[(DEVTOOLS_SHEETS.indexOf(prefs.sheet) + 1) % DEVTOOLS_SHEETS.length];
      return state.setSheet(next);
    },
    // viewport changed: phone sheet takes over placement and the
    // first phone open lands registry-first; leaving phone
    // restores the remembered anchor/tab.
    setPhone(nextPhone) {
      const was = phone;
      phone = Boolean(nextPhone);
      if (phone && !was && drawerOpen) prefs = { ...prefs, tab: 'registry' };
      return state.snapshot();
    },
    // breakpoint pause-and-surface: raise wherever it lives,
    // console tab so resume is one tap away.
    raiseForBreakpoint() {
      view = 'play'; drawerOpen = true;
      prefs = { ...prefs, tab: 'console' };
      return state.snapshot();
    },
    snapshot() {
      return {
        view, drawerOpen, placement: state.placement,
        anchor: prefs.anchor, tab: prefs.tab, phone,
        heightPct: prefs.heightPct, widthPct: prefs.widthPct, sheet: prefs.sheet,
      };
    },
  };
  return state;
}

export function coreShouldRun({ running, documentHidden }) {
  return Boolean(running) && !documentHidden;
}

function bindingRow(binding) {
  return {
    id: binding.id,
    label: binding.label,
    detail: `${binding.hook} · ${binding.action.kind} · ${binding.timing} (${binding.determinism})`
      + (binding.reads.length ? ` · reads ${binding.reads.join(', ')}` : ''),
    snippet: `machine.trace({ types: ['binding-fired'] })`,
  };
}

export function formatTraceEvent(event) {
  const parts = [`q${event.quantum}`, event.source, event.type];
  if (event.bindingId !== undefined && event.bindingId !== null) parts.push(`binding ${event.bindingId}`);
  if (event.hook) parts.push(event.hook);
  if (event.label) parts.push(event.label);
  if (event.message) parts.push(event.message);
  if (event.code) parts.push(event.code);
  return parts.join(' · ');
}

// panel rows derived from the live tool session. every row that
// can act carries a repl snippet (tap chip inserts it, tap run
// executes it — one syntax, minimal typing). poke events get an
// inline promote row.
export function consolePanels(session, { traceLimit = 50 } = {}) {
  if (!session) {
    return { watch: [], breakpoints: [], actions: [], trace: [], registry: [], atlas: [], pokes: [] };
  }
  const watch = [
    { label: 'quantum', detail: String(session.quantum()), snippet: 'machine.quantum' },
    { label: 'paused', detail: session.paused ? '■ paused' : '▶ running', snippet: 'machine.paused' },
    { label: 'binding fires', detail: String(session.bindingFires), snippet: 'machine.trace({ types: [\'binding-fired\'] })' },
    { label: 'state hash', detail: session.runtime.stateHash().slice(0, 16), snippet: 'machine.hash' },
    { label: 'resume', detail: 'continue after breakpoint', snippet: 'machine.resume()' },
  ];
  const atlas = [];
  if (session.atlasPack) {
    for (const entry of session.atlasPack.entries) {
      const live = readAtlasEntryLive(session.runtime, entry);
      const row = {
        label: entry.label,
        detail: `machine 0x${entry.machineAddress.toString(16)} = ${live.machineValue} · ${entry.stateSchemaPath} = ${live.stateSchemaValue}`,
        snippet: `machine.pokeAtlas('${entry.id}', ${live.stateSchemaValue})`,
      };
      watch.push(row);
      atlas.push(row);
    }
  }
  const bindings = [...session.bindings.values()];
  const breakpoints = bindings
    .filter((binding) => binding.action.kind === 'pause')
    .map(bindingRow);
  for (const surfaced of session.surfaced) {
    breakpoints.push({
      id: `surfaced-${surfaced.bindingId}-${surfaced.quantum}`,
      label: `■ surfaced: ${surfaced.label}`,
      detail: `at quantum ${surfaced.quantum} — tap run to resume`,
      snippet: 'machine.resume()',
    });
  }
  const actions = bindings
    .filter((binding) => binding.action.kind !== 'pause')
    .map(bindingRow);
  for (const entry of session.actions.list()) {
    actions.push({
      id: `action-${entry.name}`,
      label: entry.name,
      detail: entry.label,
      snippet: `bind({ condition: pred.always(), action: '${entry.name}' })`,
    });
  }
  const pokes = session.toolEvents
    .filter((event) => event.type === 'poke')
    .slice(-10).reverse()
    .map((event) => ({
      id: `poke-${event.id}`,
      label: `promote poke ${event.id}`,
      detail: `${event.mutator.type} → named binding, every quantum`,
      snippet: `machine.promotePoke(${event.id})`,
    }));
  const trace = session.trace().slice(-traceLimit).reverse()
    .map((event) => ({ label: formatTraceEvent(event), detail: event.source }));
  return { watch, breakpoints, actions, trace, atlas, pokes };
}
