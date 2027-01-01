// console surface model (oz steering 2027-01-01): the console is
// an overlay drawer over play and also its own tab. the split
// direction: the repl is the primary console control surface in
// both placements; the full tab adds registry panels (watch,
// breakpoints, actions, trace) around the same repl. one substrate
// (src/tools.js) — this module only models placement and derives
// panel rows from a tool session, so it is testable headless and
// the shell only renders.
//
// placement is derived, never stored twice: view 'console' places
// the surface in the full tab; view 'play' with the drawer open
// places it in the overlay drawer; otherwise it is hidden. the
// same dom node moves between hosts, so repl output, input, and
// session state survive every switch.
//
// running rule, reconciled with the background-throttle rule: the
// core runs while the shell asks it to and the document is
// visible. switching to the console tab inside the shell is not
// hiding the document, so the game keeps running there; a hidden
// document (background tab/window) pauses. view never gates run.

import { readAtlasEntryLive } from './atlas.js';

export const CONSOLE_VIEWS = Object.freeze(['play', 'console']);

export function createConsoleSurfaceState() {
  let view = 'play';
  let drawerOpen = false;
  const state = {
    get view() { return view; },
    get drawerOpen() { return drawerOpen; },
    get placement() {
      if (view === 'console') return 'tab';
      return drawerOpen ? 'drawer' : 'hidden';
    },
    showPlay() { view = 'play'; return state.snapshot(); },
    showConsole() { view = 'console'; return state.snapshot(); },
    openDrawer() { view = 'play'; drawerOpen = true; return state.snapshot(); },
    closeDrawer() { drawerOpen = false; return state.snapshot(); },
    toggleDrawer() {
      if (view === 'console') return state.openDrawer();
      drawerOpen = !drawerOpen;
      return state.snapshot();
    },
    snapshot() {
      return { view, drawerOpen, placement: state.placement };
    },
  };
  return state;
}

// the one running predicate the shell scheduler consults. view is
// deliberately absent: console tab != hidden document.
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

// panel rows for the full console tab, derived from the live tool
// session. every row that can act carries a repl snippet: panels
// insert dsl into the repl, never a second syntax.
export function consolePanels(session, { traceLimit = 50 } = {}) {
  if (!session) {
    return { watch: [], breakpoints: [], actions: [], trace: [], registry: [] };
  }
  const watch = [
    { label: 'quantum', detail: String(session.quantum()), snippet: 'machine.quantum' },
    { label: 'paused', detail: session.paused ? '■ paused' : '▶ running', snippet: 'machine.paused' },
    { label: 'binding fires', detail: String(session.bindingFires), snippet: 'machine.trace({ types: [\'binding-fired\'] })' },
    { label: 'state hash', detail: session.runtime.stateHash().slice(0, 16), snippet: 'machine.hash' },
  ];
  if (session.atlasPack) {
    for (const entry of session.atlasPack.entries) {
      const live = readAtlasEntryLive(session.runtime, entry);
      watch.push({
        label: entry.label,
        detail: `machine 0x${entry.machineAddress.toString(16)} = ${live.machineValue} · ${entry.stateSchemaPath} = ${live.stateSchemaValue}`,
        snippet: `machine.pokeAtlas('${entry.id}', ${live.stateSchemaValue})`,
      });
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
      detail: `at quantum ${surfaced.quantum} — machine.resume() to continue`,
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
  const trace = session.trace().slice(-traceLimit).reverse()
    .map((event) => ({ label: formatTraceEvent(event), detail: event.source }));
  return { watch, breakpoints, actions, trace };
}
