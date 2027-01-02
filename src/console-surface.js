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
export const DEVTOOLS_TABS = Object.freeze(['atlas', 'console', 'watch', 'spectate', 'machine', 'registry', 'trace', 'analyzer']);
export const DEVTOOLS_FLOORS_REM = Object.freeze({ side: 30, bottom: 15, phone: 14 });
export const DEVTOOLS_SHEETS = Object.freeze(['peek', 'half', 'full']);
export const DEVTOOLS_PREFS_KEY = 'corebump.devtools.prefs.v1';

const clamp = (value, low, high, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(high, Math.max(low, number)) : fallback;
};
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

export const DEVTOOLS_SHEET_HEIGHTS = Object.freeze({ peek: 28, half: 55, full: 92 });

export function normalizeTabOrder(raw) {
  const seen = new Set();
  const order = [];
  for (const tab of Array.isArray(raw) ? raw : []) {
    if (DEVTOOLS_TABS.includes(tab) && !seen.has(tab)) { seen.add(tab); order.push(tab); }
  }
  for (const tab of DEVTOOLS_TABS) if (!seen.has(tab)) order.push(tab);
  return order;
}

export function normalizeDevtoolsPrefs(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const sheet = pick(source.sheet, DEVTOOLS_SHEETS, 'half');
  return {
    tabOrder: normalizeTabOrder(source.tabOrder),
    undockWidth: clamp(source.undockWidth, 360, 2400, 720),
    undockHeight: clamp(source.undockHeight, 320, 1800, 640),
    anchor: pick(source.anchor, DEVTOOLS_ANCHORS, 'bottom'),
    tab: pick(source.tab, DEVTOOLS_TABS, 'console'),
    heightPct: clamp(source.heightPct, 20, 90, 45),
    widthPct: clamp(source.widthPct, 20, 75, 38),
    sheet,
    // continuous sheet height (dvh) for drag-edge resize; the
    // named sheet stays as the cycle-button preset it came from.
    sheetHeightPct: clamp(source.sheetHeightPct, 20, 92, DEVTOOLS_SHEET_HEIGHTS[sheet]),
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

export function defaultDevtoolsTab({ phone = false, remembered = null, hasAtlasPack = false } = {}) {
  if (phone) return 'registry';
  if (remembered) return pick(remembered, DEVTOOLS_TABS, hasAtlasPack ? 'atlas' : 'machine');
  return hasAtlasPack ? 'atlas' : 'machine';
}

// tab overflow (desktop): one row, never wrap. tabs that do not
// fit go to an overflow menu; the active tab is always visible,
// swapping with the last visible tab when needed. phone scrolls
// horizontally instead: everything visible, no menu.
export function devtoolsTabOverflow({ order = DEVTOOLS_TABS, active = 'atlas', availableWidth = 0, tabWidths = {}, phone = false, menuWidth = 72 } = {}) {
  const tabs = normalizeTabOrder(order);
  if (phone || !(availableWidth > 0)) return { visible: tabs, hidden: [], menu: false, scroll: Boolean(phone) };
  const widthOf = (tab) => Number(tabWidths[tab]) > 0 ? Number(tabWidths[tab]) : 112;
  const total = tabs.reduce((sum, tab) => sum + widthOf(tab), 0);
  if (total <= availableWidth) return { visible: tabs, hidden: [], menu: false, scroll: false };
  const visible = [];
  let used = menuWidth;
  for (const tab of tabs) {
    if (used + widthOf(tab) <= availableWidth) { visible.push(tab); used += widthOf(tab); }
  }
  if (!visible.length) visible.push(tabs[0]);
  if (!visible.includes(active) && tabs.includes(active)) visible[visible.length - 1] = active;
  const hidden = tabs.filter((tab) => !visible.includes(tab));
  return { visible, hidden, menu: hidden.length > 0, scroll: false };
}

export function devtoolsFloor(placement, { viewportWidth = 0, viewportHeight = 0, remPx = 16 } = {}) {
  if (placement === 'right' || placement === 'left') {
    const floorPx = DEVTOOLS_FLOORS_REM.side * remPx;
    return { minRem: DEVTOOLS_FLOORS_REM.side, minPx: floorPx, overlay: viewportWidth > 0 && floorPx > viewportWidth * 0.92 };
  }
  if (placement === 'sheet') {
    const floorPx = DEVTOOLS_FLOORS_REM.phone * remPx;
    return { minRem: DEVTOOLS_FLOORS_REM.phone, minPx: floorPx, overlay: true };
  }
  const floorPx = DEVTOOLS_FLOORS_REM.bottom * remPx;
  return { minRem: DEVTOOLS_FLOORS_REM.bottom, minPx: floorPx, overlay: viewportHeight > 0 && floorPx > viewportHeight * 0.6 };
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
    get tabOrder() { return [...prefs.tabOrder]; },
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
    reorderTab(tab, beforeTab = null) {
      if (!DEVTOOLS_TABS.includes(tab)) return state.snapshot();
      const order = prefs.tabOrder.filter((entry) => entry !== tab);
      const at = beforeTab ? order.indexOf(beforeTab) : -1;
      if (at >= 0) order.splice(at, 0, tab); else order.push(tab);
      prefs = { ...prefs, tabOrder: order };
      return state.snapshot();
    },
    setUndockSize(width, height) {
      prefs = { ...prefs, undockWidth: clamp(width, 360, 2400, prefs.undockWidth), undockHeight: clamp(height, 320, 1800, prefs.undockHeight) };
      return state.snapshot();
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
      const next = pick(sheet, DEVTOOLS_SHEETS, prefs.sheet);
      prefs = { ...prefs, sheet: next, sheetHeightPct: DEVTOOLS_SHEET_HEIGHTS[next] };
      return state.snapshot();
    },
    setSheetHeightPct(sheetHeightPct) {
      prefs = { ...prefs, sheetHeightPct: clamp(sheetHeightPct, 20, 92, prefs.sheetHeightPct) };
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
        sheetHeightPct: prefs.sheetHeightPct, tabOrder: [...prefs.tabOrder],
        undockWidth: prefs.undockWidth, undockHeight: prefs.undockHeight,
      };
    },
  };
  return state;
}

export function coreShouldRun({ running, documentHidden }) {
  return Boolean(running) && !documentHidden;
}

// drag-edge resize (oz 2027-01-01 21:12): the panel edge itself
// is the handle — generous touch target, pointer capture in the
// shell — replacing the size slider, whose input handler
// re-rendered placement (re-appending the panel node, dropping
// focus mid-drag) and recomputed panels + state hash per event.
// pure math here: given placement and pointer travel, the new
// size percent. drawer height is % of stage, sheet height dvh,
// side anchors width vw. returns null where no edge exists
// (tab/undocked/hidden).
export function devtoolsResizePct({
  placement, startPct, startX = 0, startY = 0, x = 0, y = 0,
  viewportWidth = 0, viewportHeight = 0, stageHeight = 0,
} = {}) {
  const start = Number(startPct);
  if (!Number.isFinite(start)) return null;
  if (placement === 'drawer') {
    if (!(stageHeight > 0)) return null;
    return clamp(start + ((startY - y) / stageHeight) * 100, 20, 90, start);
  }
  if (placement === 'sheet') {
    if (!(viewportHeight > 0)) return null;
    return clamp(start + ((startY - y) / viewportHeight) * 100, 20, 92, start);
  }
  if (placement === 'right') {
    if (!(viewportWidth > 0)) return null;
    return clamp(start + ((startX - x) / viewportWidth) * 100, 20, 75, start);
  }
  if (placement === 'left') {
    if (!(viewportWidth > 0)) return null;
    return clamp(start + ((x - startX) / viewportWidth) * 100, 20, 75, start);
  }
  return null;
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
  if (event.type === 'input' && event.repeat > 1) parts.push(`held ×${event.repeat} frame ${event.frame}`);
  if (event.detail && event.type.startsWith('trace-')) parts.push(event.detail);
  return parts.join(' · ');
}

// panel rows derived from the live tool session. every row that
// can act carries a repl snippet (tap chip inserts it, tap run
// executes it — one syntax, minimal typing). poke events get an
// inline promote row.
export function consolePanels(session, { traceLimit = 50, stateHash = null } = {}) {
  if (!session) {
    return { watch: [], breakpoints: [], actions: [], trace: [], registry: [], atlas: [], machine: [], pokes: [], summary: devtoolsSummary(null) };
  }
  const watch = [
    { label: 'quantum', detail: String(session.quantum()), snippet: 'machine.quantum' },
    { label: 'paused', detail: session.paused ? '■ paused' : '▶ running', snippet: 'machine.paused' },
    { label: 'binding fires', detail: String(session.bindingFires), snippet: 'machine.trace({ types: [\'binding-fired\'] })' },
    { label: 'state hash', detail: (stateHash ?? session.runtime.stateHash()).slice(0, 16), snippet: 'machine.hash' },
    { label: 'resume', detail: 'continue after breakpoint', snippet: 'machine.resume()' },
  ];
  const atlas = [];
  if (session.atlasPack) {
    for (const entry of session.atlasPack.entries) {
      const live = readAtlasEntryLive(session.runtime, entry);
      const status = entry.verification?.status ?? 'bundled';
      const confidence = entry.provenance?.detail?.confidence
        ? ` · ${entry.provenance.detail.confidence} confidence`
        : '';
      const bank = entry.machineBank ? ` bank ${entry.machineBank}` : '';
      const row = {
        id: entry.id, kind: 'atlas',
        label: `${status === 'unverified' ? '? ' : ''}${entry.label}`,
        detail: `machine 0x${entry.machineAddress.toString(16)}${bank} = ${live.machineValue} · ${entry.stateSchemaPath} = ${live.stateSchemaValue} · ${status}${confidence} · ✎ tap to edit poke value in repl`,
        snippet: `machine.pokeAtlas('${entry.id}', ${live.stateSchemaValue})`,
        prefillOnly: true,
        selectValue: true,
      };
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
  const trace = session.trace({ limit: traceLimit, latest: true }).reverse()
    .map((event) => ({
      label: formatTraceEvent(event),
      detail: `${event.source} · ${event.type} · tap chip loads trace filter`,
      kind: event.type, quantum: event.quantum, source: event.source,
      snippet: `machine.trace({ types: ['${event.type}'] })`,
    }));
  const machine = machinePanelRows(session, atlas);
  const panels = { watch, breakpoints, actions, trace, registry: [], atlas, machine, pokes };
  panels.summary = devtoolsSummary(session, panels);
  return panels;
}

// machine panel: state-tree sections registers / memory regions /
// atlas pointers / input / session, generic over core state shape.
export function machinePanelRows(session, atlasRows = []) {
  if (!session) return [];
  const rows = [];
  const state = session.runtime.getState?.() ?? {};
  const group = (label, detail) => rows.push({ label, detail, group: true, snippet: null });
  group('▦ registers', 'live cpu/register state');
  const registerSource = state.registers ?? state.cpu ?? state;
  let registerCount = 0;
  for (const [key, value] of Object.entries(registerSource ?? {})) {
    if (typeof value === 'number' || typeof value === 'bigint') {
      rows.push({ label: key, detail: String(value), snippet: `machine.state` });
      registerCount += 1;
      if (registerCount >= 24) break;
    }
  }
  if (!registerCount) rows.push({ label: 'registers', detail: 'no scalar registers exposed; inspect machine.state', snippet: 'machine.state' });
  group('▦ memory regions', 'named state regions, sizes only');
  let regionCount = 0;
  for (const [key, value] of Object.entries(state ?? {})) {
    const size = ArrayBuffer.isView(value) ? value.length
      : Array.isArray(value) ? value.length
      : typeof value === 'string' && value.length > 64 ? value.length : null;
    if (size !== null) {
      rows.push({ label: key, detail: `${size} entries/bytes`, snippet: 'machine.state' });
      regionCount += 1;
      if (regionCount >= 24) break;
    }
  }
  if (!regionCount) rows.push({ label: 'memory', detail: 'no named regions exposed', snippet: 'machine.state' });
  group('◎ atlas pointers', session.atlasPack ? session.atlasPack.id : '○ no atlas pack for this rom');
  if (atlasRows.length) rows.push(...atlasRows);
  else rows.push({ label: 'atlas', detail: '○ no pack — machine state is the inspection surface', snippet: null });
  group('🎮 input', 'declared input ports');
  const ports = session.runtime.descriptor?.inputPorts ?? session.runtime.assembly?.inputPorts ?? [];
  if (Array.isArray(ports) && ports.length) {
    for (const port of ports.slice(0, 8)) rows.push({ label: String(port.id ?? port), detail: String(port.kind ?? 'input port'), snippet: "machine.press('up', 3)" });
  } else rows.push({ label: 'input', detail: 'press via repl or stage keys', snippet: "machine.press('up', 3)" });
  group('▦ session', 'tool session');
  rows.push(...devtoolsSummary(session, { atlas: atlasRows, pokes: [], trace: [] }));
  rows.push({ label: 'break at q+600', detail: 'pause-and-surface breakpoint', snippet: "breakpoint(pred.session('quantum').gte(machine.quantum + 600))" });
  return rows;
}

// ---- devtools scaffolding (oz 2027-01-01 20:51) -------------------
// functional panels beyond anchors: object inspection tree, repl
// history + completion, registry grouping/filtering, session
// summary. pure model here; shell renders. mobile stays
// registry-first: every action is a tap chip, typing optional.

export const REPL_BASE_COMPLETIONS = Object.freeze([
  'machine.quantum', 'machine.state', 'machine.hash', 'machine.paused',
  'machine.pokeRegister(', 'machine.pokeMemory(', 'machine.pokeAtlas(',
  'machine.promotePoke(', 'machine.peekAtlas(', 'machine.press(', 'machine.checkpoint(', 'machine.checkpoints()', 'machine.step(', 'machine.resume()',
  'machine.rewind(', 'machine.branch(', 'machine.trace(', 'machine.retention()',
  'pred.always()', 'pred.never()', 'pred.machine(', 'pred.atlas(',
  'pred.session(', 'pred.all(', 'pred.any(', 'pred.not(', 'pred.js(',
  'act.pause()', 'act.pokeRegister(', 'act.pokeMemory(', 'act.log(',
  'act.js(', 'bind(', 'breakpoint(', 'define(', 'exportModule()', 'print(',
]);

// enter submits a single-line devtools input (console repl,
// spectator feedback). key or code, numpad included; ime
// composition enter confirms the composition, never submits.
// shift+enter is left alone for future multiline editors.
export function isEnterSubmitEvent(event) {
  if (!event || event.isComposing || event.shiftKey) return false;
  return event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter';
}

export function attachEnterSubmit(input, submit) {
  const handler = (event) => {
    if (!isEnterSubmitEvent(event)) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    submit();
    return true;
  };
  input.addEventListener('keydown', handler);
  return handler;
}

export function replCompletionCandidates(registryRows = []) {
  const names = new Set(REPL_BASE_COMPLETIONS);
  for (const row of registryRows) {
    if (row?.name) names.add(row.kind === 'condition' ? `breakpoint('${row.name}')` : row.name);
    if (row?.snippet) names.add(row.snippet);
  }
  return [...names].sort();
}

// completion over the trailing identifier/path token. returns the
// token being completed, matching candidates, and the longest
// common extension (tab applies it; chips apply one candidate).
export function completeReplInput(input, candidates = REPL_BASE_COMPLETIONS) {
  const text = String(input ?? '');
  const match = /[A-Za-z_$][\w$.'"(-]*$/.exec(text);
  const token = match ? match[0] : '';
  if (!token) return { token, prefix: text, matches: [], extension: '' };
  const matches = candidates.filter((c) => c.startsWith(token) && c !== token);
  let extension = '';
  if (matches.length) {
    let common = matches[0];
    for (const candidate of matches.slice(1)) {
      while (!candidate.startsWith(common)) common = common.slice(0, -1);
    }
    extension = common.slice(token.length);
  }
  return { token, prefix: text.slice(0, text.length - token.length), matches, extension };
}

export function createReplHistory(limit = 100) {
  const entries = [];
  let cursor = null;
  let draft = '';
  return {
    get entries() { return [...entries]; },
    get cursor() { return cursor; },
    push(line) {
      const text = String(line ?? '').trim();
      cursor = null; draft = '';
      if (!text || entries[entries.length - 1] === text) return entries.length;
      entries.push(text);
      while (entries.length > limit) entries.shift();
      return entries.length;
    },
    prev(current = '') {
      if (!entries.length) return current;
      if (cursor === null) { draft = String(current ?? ''); cursor = entries.length - 1; }
      else cursor = Math.max(0, cursor - 1);
      return entries[cursor];
    },
    next() {
      if (cursor === null) return draft;
      cursor += 1;
      if (cursor >= entries.length) { cursor = null; return draft; }
      return entries[cursor];
    },
  };
}

function inspectType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `array[${value.length}]`;
  if (ArrayBuffer.isView(value)) return `${value.constructor.name}[${value.length}]`;
  return typeof value;
}

function inspectPreview(value) {
  if (typeof value === 'string') return JSON.stringify(value.length > 80 ? `${value.slice(0, 77)}…` : value);
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'function') return `ƒ ${value.name || 'anonymous'}()`;
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const head = [...value.slice(0, 8)].join(', ');
    return `[${head}${value.length > 8 ? ', …' : ''}]`;
  }
  const keys = [];
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    keys.push(key);
    if (keys.length > 6) break;
  }
  return `{${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', …' : ''}}`;
}

// expandable inspection tree rows, budgeted: depth + row caps are
// named truncation rows, never silent omission. circular refs are
// labeled, typed arrays previewed without dumping every byte.
export function inspectValue(value, { maxDepth = 3, maxRows = 120, rootLabel = 'result' } = {}) {
  const rows = [];
  const seen = new WeakSet();
  let budgetTruncated = false;
  const walk = (node, label, path, depth) => {
    if (rows.length >= maxRows) return;
    const expandable = node !== null && typeof node === 'object';
    const circular = expandable && seen.has(node);
    rows.push({
      path, label, depth, type: inspectType(node),
      detail: circular ? '↺ circular reference' : inspectPreview(node),
      expandable: expandable && !circular && depth < maxDepth,
      truncated: expandable && !circular && depth >= maxDepth,
    });
    if (!expandable || circular) return;
    seen.add(node);
    if (depth >= maxDepth) return;
    // budget before populate: never materialize every entry of a
    // huge value just to slice 32 off the front (oz freeze).
    const entries = [];
    let hasMore = false;
    if (Array.isArray(node) || ArrayBuffer.isView(node)) {
      const shown = Math.min(node.length, 32);
      for (let index = 0; index < shown; index += 1) entries.push([index, node[index]]);
      hasMore = node.length > shown;
    } else {
      for (const key in node) {
        if (!Object.hasOwn(node, key)) continue;
        if (entries.length >= 32) { hasMore = true; break; }
        entries.push([key, node[key]]);
      }
    }
    for (const [key, child] of entries) {
      const childPath = Array.isArray(node) || ArrayBuffer.isView(node)
        ? `${path}[${key}]` : `${path}.${key}`;
      walk(child, String(key), childPath, depth + 1);
      // reserve slots for truncation labels: budget row + total
      // row must fit inside budget, not after it.
      if (rows.length >= maxRows - 2) { budgetTruncated = true; break; }
    }
    if (hasMore && rows.length < maxRows) {
      const total = Array.isArray(node) || ArrayBuffer.isView(node) ? node.length : null;
      rows.push({
        path: `${path}.…`, label: '…', depth: depth + 1, type: 'truncated',
        detail: total !== null
          ? `${total - entries.length} more entries not shown (budget, ${total} total)`
          : 'more entries not shown (budget)',
        expandable: false, truncated: true,
      });
    }
  };
  walk(value, rootLabel, rootLabel, 0);
  if (budgetTruncated || rows.length >= maxRows) {
    rows.push({
      path: '…', label: '…', depth: 0, type: 'truncated',
      detail: `row budget ${maxRows} reached — truncated, drill into a narrower path`, expandable: false, truncated: true,
    });
  }
  return rows;
}

export function filterPanelRows(rows, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => [row.label, row.detail, row.kind, row.name, row.snippet]
    .filter(Boolean).join(' ').toLowerCase().includes(needle));
}

export const REGISTRY_KIND_ORDER = Object.freeze(['hook', 'condition', 'action', 'binding']);
export const REGISTRY_KIND_MARKS = Object.freeze({
  hook: '⚓ hook', condition: '◇ condition', action: '⚡ action', binding: '⛓ binding',
});

export function groupRegistryRows(rows) {
  const groups = new Map(REGISTRY_KIND_ORDER.map((kind) => [kind, []]));
  for (const row of rows) {
    if (!groups.has(row.kind)) groups.set(row.kind, []);
    groups.get(row.kind).push(row);
  }
  return [...groups.entries()]
    .filter(([, grouped]) => grouped.length)
    .map(([kind, grouped]) => ({
      kind, label: REGISTRY_KIND_MARKS[kind] ?? kind, count: grouped.length, rows: grouped,
    }));
}

// session sync (oz 2027-01-01 21:28 screenshot: gold running in
// play, devtools status claimed no rom loaded). panels must
// derive truth from the runtime, not from whether an attach
// event happened to land: a loaded runtime with a missing or
// stale (previous-rom) tool session reattaches on next render
// instead of reporting no rom. only a missing runtime is no rom.
export function devtoolsSessionSyncAction({ runtime = null, toolSession = null, devConsole = null } = {}) {
  if (!runtime) return 'no-rom';
  if (!toolSession || !devConsole) return 'attach';
  if (toolSession.runtime !== runtime) return 'reattach';
  return 'ok';
}

export function devtoolsStatusText(session, { system = 'unknown system', stateHash = '', mediaHash = '', atlasHeadline = '' } = {}) {
  if (!session) return '○ no rom loaded — load one in play, panels light up here.';
  const media = mediaHash || session.runtime.romHash || '';
  const headline = atlasHeadline ? ` · ◎ ${atlasHeadline}` : (session.atlasPack ? ` · ◎ ${session.atlasPack.id}` : ' · ○ no atlas pack');
  return `${session.paused ? '■ paused' : '▶ running'} · q${session.quantum()} · ${system} · media ${String(media).slice(0, 12)} · ${session.bindings.size} bindings · hash ${String(stateHash).slice(0, 12)}${headline}`;
}

export function devtoolsSummary(session, panels = null) {
  if (!session) {
    return [{ label: 'session', detail: '○ no rom loaded', snippet: null }];
  }
  const resolved = panels ?? consolePanels(session);
  return [
    { label: 'core', detail: session.runtime.assembly?.coreId ?? 'unknown core', snippet: 'machine.state' },
    { label: 'quantum', detail: `q${session.quantum()}`, snippet: 'machine.quantum' },
    { label: 'run state', detail: session.paused ? '■ paused' : '▶ running', snippet: 'machine.paused' },
    { label: 'bindings', detail: `${session.bindings.size} bound · ${session.bindingFires} fires`, snippet: "machine.trace({ types: ['binding-fired'] })" },
    { label: 'pokes', detail: `${resolved.pokes.length} recent · promote in watch`, snippet: null },
    { label: 'trace', detail: `${resolved.trace.length} shown`, snippet: 'machine.trace()' },
    ...(session.retentionStatus ? [{
      label: 'retention',
      detail: `rewind horizon q${session.retentionStatus().horizonQuantum} · ${session.retentionStatus().checkpoints}/${session.retentionStatus().caps.maxCheckpoints} checkpoints · archive ${session.retentionStatus().archiveKind}`,
      snippet: 'machine.retention()',
    }] : []),
    { label: 'atlas', detail: session.atlasPack ? `${resolved.atlas.length} entries · ${session.atlasPack.id}` : '○ no atlas pack for this rom', snippet: null },
  ];
}
