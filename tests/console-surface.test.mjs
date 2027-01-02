import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import {
  CONSOLE_VIEWS,
  attachEnterSubmit,
  isEnterSubmitEvent,
  consolePanels,
  coreShouldRun,
  createConsoleSurfaceState,
  devtoolsSessionSyncAction,
  devtoolsStatusText,
  formatTraceEvent,
} from '../src/console-surface.js';
import { Runtime } from '../src/runtime.js';
import { ToolSession, act, createDevConsole, pred } from '../src/tools.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';

function fixtureSession() {
  const runtime = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  const session = new ToolSession(runtime, {
    atlasPack: FIXTURE_ATLAS_PACK,
    permissions: ['log.stream'],
    sinks: { 'log.stream': () => {} },
  });
  return { runtime, session };
}

test('console surface: drawer over play, own tab, placement derived', () => {
  assert.deepEqual([...CONSOLE_VIEWS], ['play', 'console']);
  const state = createConsoleSurfaceState();
  assert.equal(state.snapshot().placement, 'hidden');
  assert.equal(state.openDrawer().placement, 'drawer');
  // full tab wins over drawer; drawer state is remembered for play
  assert.equal(state.showConsole().placement, 'tab');
  assert.equal(state.showPlay().placement, 'drawer');
  assert.equal(state.closeDrawer().placement, 'hidden');
  assert.equal(state.toggleDrawer().placement, 'drawer');
  assert.equal(state.toggleDrawer().placement, 'hidden');
  // toggling from the tab returns to play with the drawer open
  state.showConsole();
  assert.equal(state.toggleDrawer().placement, 'drawer');
});

test('running rule: console tab keeps game running, hidden document pauses', () => {
  // view is not an input: in-shell tab switch never gates the core
  assert.equal(coreShouldRun({ running: true, documentHidden: false }), true);
  assert.equal(coreShouldRun({ running: true, documentHidden: true }), false);
  assert.equal(coreShouldRun({ running: false, documentHidden: false }), false);
  assert.equal(coreShouldRun({ running: false, documentHidden: true }), false);
});

test('console panels: watch, breakpoints, actions, trace from live session', () => {
  const { session } = fixtureSession();
  const devConsole = createDevConsole(session);
  session.breakpoint(pred.session('quantum').gte(3), { label: 'q3 break' });
  session.bind({
    hook: 'quantum-boundary',
    condition: pred.always(),
    action: act.log('log.stream', 'tick'),
    label: 'tick logger',
  });
  session.defineAction('shout', { label: 'shout action', action: act.log('log.stream', 'hi') });
  for (let index = 0; index < 6 && !session.paused; index += 1) {
    session.step({});
  }
  assert.equal(session.paused, true);

  const panels = consolePanels(session);
  const watchLabels = panels.watch.map((row) => row.label);
  assert.ok(watchLabels.includes('quantum'));
  assert.ok(watchLabels.includes('state hash'));
  assert.ok(!watchLabels.some((label) => label.includes('sprite x')), 'watch curated, atlas rows not duplicated');
  assert.ok(panels.atlas.some((row) => row.label.includes('sprite x')));
  assert.ok(panels.machine.some((row) => row.group && /registers/.test(row.label)));
  assert.ok(panels.machine.some((row) => row.group && /memory regions/.test(row.label)));
  assert.ok(panels.machine.some((row) => row.group && /atlas pointers/.test(row.label)));
  assert.ok(panels.machine.some((row) => row.group && /input/.test(row.label)));
  assert.ok(panels.machine.some((row) => row.group && /session/.test(row.label)));
  assert.ok(panels.watch.every((row) => row.snippet));

  assert.ok(panels.breakpoints.some((row) => row.label === 'q3 break'));
  assert.ok(panels.breakpoints.some((row) => row.label.includes('surfaced')));
  assert.ok(panels.breakpoints.some((row) => row.snippet === 'machine.resume()'));

  assert.ok(panels.actions.some((row) => row.label === 'tick logger'));
  assert.ok(panels.actions.some((row) => row.label === 'shout'
    && row.snippet.includes("action: 'shout'")));

  assert.ok(panels.trace.length > 0);
  assert.ok(panels.trace[0].label.startsWith('q'));
  // registry chips and panel snippets are repl dsl, one syntax:
  // every snippet evaluates in the dev console without error
  const snippets = [
    ...panels.watch.map((row) => row.snippet),
    ...devConsole.registryPane().map((row) => row.snippet),
  ];
  for (const snippet of snippets) {
    const result = devConsole.evalLine(snippet);
    // the cooperative-only instruction hook snippet refuses by
    // name when run — labeled refusal, not a broken snippet.
    assert.ok(result.ok || /cooperative-only/.test(result.text), `${snippet}: ${result.text}`);
  }
});

test('console panels: no session is empty panels, trace format is labeled', () => {
  const empty = consolePanels(null);
  assert.deepEqual(
    [empty.watch, empty.breakpoints, empty.actions, empty.trace, empty.registry, empty.atlas, empty.machine, empty.pokes],
    [[], [], [], [], [], [], [], []],
  );
  assert.match(empty.summary[0].detail, /no rom loaded/);
  assert.equal(
    formatTraceEvent({ quantum: 7, source: 'tool', type: 'binding-fired', bindingId: 2, hook: 'frame' }),
    'q7 · tool · binding-fired · binding 2 · frame',
  );
});

test('devtools session sync: loaded runtime never reads as no rom', () => {
  const { runtime, session } = fixtureSession();
  const devConsole = createDevConsole(session);
  // only a missing runtime is no rom
  assert.equal(devtoolsSessionSyncAction({}), 'no-rom');
  assert.equal(devtoolsSessionSyncAction({ runtime: null, toolSession: session, devConsole }), 'no-rom');
  // gold-in-play screenshot shape: rom running, session missing
  assert.equal(devtoolsSessionSyncAction({ runtime }), 'attach');
  assert.equal(devtoolsSessionSyncAction({ runtime, toolSession: session }), 'attach');
  // stale session from a previous rom reattaches
  const other = new Runtime(runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE));
  other.loadMedia(FIXTURE_ROM_BYTES);
  assert.equal(devtoolsSessionSyncAction({ runtime: other, toolSession: session, devConsole }), 'reattach');
  assert.equal(devtoolsSessionSyncAction({ runtime, toolSession: session, devConsole }), 'ok');
  // status text: no-rom only without a session; running otherwise
  assert.match(devtoolsStatusText(null), /no rom loaded/);
  session.step({});
  const status = devtoolsStatusText(session, { system: 'chip-8', stateHash: runtime.stateHash() });
  assert.match(status, /▶ running · q1 · chip-8 · media [0-9a-f]{12} · 0 bindings · hash [0-9a-f]{12} · ◎/);
  assert.doesNotMatch(status, /no rom/);
});

test('devtools anchors: bottom default, right/left/undocked switchable, remembered prefs', async () => {
  const {
    DEVTOOLS_ANCHORS, DEVTOOLS_TABS, createConsoleSurfaceState: create,
    loadDevtoolsPrefs, saveDevtoolsPrefs, parseDevtoolsPrefs,
  } = await import('../src/console-surface.js');
  assert.deepEqual([...DEVTOOLS_ANCHORS], ['bottom', 'right', 'left', 'undocked']);
  assert.deepEqual([...DEVTOOLS_TABS], ['atlas', 'console', 'watch', 'spectate', 'machine', 'registry', 'trace', 'analyzer']);
  const state = create();
  assert.equal(state.snapshot().anchor, 'bottom');
  assert.equal(state.openDrawer().placement, 'drawer');
  assert.equal(state.setAnchor('right').placement, 'right');
  assert.equal(state.setAnchor('left').placement, 'left');
  assert.equal(state.setAnchor('undocked').placement, 'undocked');
  assert.equal(state.cycleAnchor().anchor, 'bottom');
  state.setTab('trace'); state.setHeightPct(60); state.setWidthPct(50);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  saveDevtoolsPrefs(storage, state.prefs);
  const restored = create(loadDevtoolsPrefs(storage));
  assert.deepEqual(
    [restored.snapshot().tab, restored.snapshot().heightPct, restored.snapshot().widthPct],
    ['trace', 60, 50],
  );
  assert.equal(parseDevtoolsPrefs('garbage').anchor, 'bottom');
  assert.equal(parseDevtoolsPrefs('{"anchor":"nope","heightPct":999}').heightPct, 90);
});

test('devtools phone sheet: registry-first, peek/half/full, breakpoint raises console', async () => {
  const { createConsoleSurfaceState: create, isPhoneDevtools, defaultDevtoolsTab } =
    await import('../src/console-surface.js');
  assert.equal(isPhoneDevtools({ width: 390, coarsePointer: true }), true);
  assert.equal(isPhoneDevtools({ width: 1440, coarsePointer: false }), false);
  assert.equal(defaultDevtoolsTab({ phone: true }), 'registry');
  const state = create({ anchor: 'right', tab: 'watch' });
  state.setPhone(true);
  const open = state.openDrawer();
  assert.equal(open.placement, 'sheet');
  assert.equal(state.cycleSheet().sheet, 'full');
  assert.equal(state.cycleSheet().sheet, 'peek');
  state.closeDrawer();
  const raised = state.raiseForBreakpoint();
  assert.equal(raised.placement, 'sheet');
  assert.equal(raised.tab, 'console');
  state.setPhone(false);
  assert.equal(state.snapshot().placement, 'right');
});

test('devtools drag-edge resize: pointer travel maps per placement, clamped, no edge no resize', async () => {
  const { devtoolsResizePct, createConsoleSurfaceState: create } =
    await import('../src/console-surface.js');
  // drawer: drag top edge up grows height % of stage
  assert.equal(devtoolsResizePct({
    placement: 'drawer', startPct: 45, startY: 500, y: 400, stageHeight: 1000,
  }), 55);
  assert.equal(devtoolsResizePct({
    placement: 'drawer', startPct: 45, startY: 500, y: 900, stageHeight: 1000,
  }), 20);
  // sheet: drag up grows dvh, ceiling 92
  assert.equal(devtoolsResizePct({
    placement: 'sheet', startPct: 55, startY: 600, y: 200, viewportHeight: 800,
  }), 92);
  // right anchor: drag left edge left grows width; left anchor mirrored
  assert.equal(devtoolsResizePct({
    placement: 'right', startPct: 38, startX: 900, x: 700, viewportWidth: 1000,
  }), 58);
  assert.equal(devtoolsResizePct({
    placement: 'left', startPct: 38, startX: 300, x: 500, viewportWidth: 1000,
  }), 58);
  assert.equal(devtoolsResizePct({
    placement: 'left', startPct: 38, startX: 300, x: 0, viewportWidth: 1000,
  }), 20);
  // tab/undocked/hidden have no edge; missing geometry refuses
  for (const placement of ['tab', 'undocked', 'hidden']) {
    assert.equal(devtoolsResizePct({ placement, startPct: 45, startY: 1, y: 0, stageHeight: 100 }), null);
  }
  assert.equal(devtoolsResizePct({ placement: 'drawer', startPct: 45, startY: 1, y: 0 }), null);
  // continuous sheet height persists; cycle presets reset it
  const state = create();
  state.setSheetHeightPct(63);
  assert.equal(state.snapshot().sheetHeightPct, 63);
  assert.equal(state.cycleSheet().sheetHeightPct, 92);
  assert.equal(create({ sheet: 'peek' }).snapshot().sheetHeightPct, 28);
  assert.equal(create({ sheetHeightPct: 999 }).snapshot().sheetHeightPct, 92);
});

test('poke promote inline: poke row snippet promotes to binding via repl', () => {
  const { session } = fixtureSession();
  const devConsole = createDevConsole(session);
  session.pokeRegister(0, 42);
  const panels = consolePanels(session);
  assert.equal(panels.pokes.length, 1);
  assert.match(panels.pokes[0].snippet, /^machine\.promotePoke\(\d+\)$/);
  const result = devConsole.evalLine(panels.pokes[0].snippet);
  assert.equal(result.ok, true, result.text);
  assert.ok([...session.bindings.values()].some((b) => b.label.includes('promoted poke')));
  assert.ok(panels.atlas.length > 0);
});

test('devtools scaffolding: history, completion, inspection, grouping, filter, summary', async () => {
  const {
    completeReplInput, createReplHistory, devtoolsSummary, filterPanelRows,
    groupRegistryRows, inspectValue, replCompletionCandidates,
  } = await import('../src/console-surface.js');
  const history = createReplHistory(3);
  history.push('machine.quantum'); history.push('machine.quantum'); history.push('machine.hash');
  assert.deepEqual(history.entries, ['machine.quantum', 'machine.hash']);
  assert.equal(history.prev('draft'), 'machine.hash');
  assert.equal(history.prev(), 'machine.quantum');
  assert.equal(history.next(), 'machine.hash');
  assert.equal(history.next(), 'draft');

  const candidates = replCompletionCandidates([
    { kind: 'condition', name: 'x-big', snippet: "breakpoint('x-big')" },
  ]);
  const completion = completeReplInput('machine.po', candidates);
  assert.ok(completion.matches.includes('machine.pokeRegister('));
  assert.equal(completion.extension, 'ke');
  assert.ok(completeReplInput('breakpoint(\'x', candidates).matches.length >= 1);

  const circular = { a: 1, nested: { list: [1, 2, 3] } };
  circular.self = circular;
  const rows = inspectValue(circular, { maxDepth: 3 });
  assert.ok(rows.some((row) => row.label === 'nested' && row.expandable));
  assert.ok(rows.some((row) => /circular/.test(row.detail)));
  const deep = inspectValue({ a: { b: { c: { d: 1 } } } }, { maxDepth: 1 });
  assert.ok(deep.some((row) => row.truncated));

  const groups = groupRegistryRows([
    { kind: 'action', name: 'pause' }, { kind: 'hook', name: 'frame' },
    { kind: 'condition', name: 'x-big' }, { kind: 'hook', name: 'watchpoint' },
  ]);
  assert.deepEqual(groups.map((g) => [g.kind, g.count]), [['hook', 2], ['condition', 1], ['action', 1]]);
  assert.equal(filterPanelRows([{ label: 'frame hook', detail: 'x' }, { label: 'pause', detail: 'y' }], 'frame').length, 1);

  const { session } = fixtureSession();
  session.pokeRegister(0, 7);
  const panels = consolePanels(session);
  assert.ok(panels.summary.some((row) => row.label === 'core'));
  assert.ok(panels.trace.every((row) => row.snippet && row.kind));
  assert.ok(devtoolsSummary(session, panels).some((row) => /atlas/.test(row.label)));
  assert.ok(panels.atlas.every((row) => row.kind === 'atlas' && row.id));
  assert.ok(panels.atlas.every((row) => row.prefillOnly === true && row.selectValue === true));
  assert.ok(panels.atlas.every((row) => /edit poke value/.test(row.detail)));
});


test('devtools workspace: overflow menu, reorder persists, floors, default tab', async () => {
  const {
    DEVTOOLS_FLOORS_REM, createConsoleSurfaceState: create, defaultDevtoolsTab,
    devtoolsFloor, devtoolsTabOverflow, loadDevtoolsPrefs, saveDevtoolsPrefs,
  } = await import('../src/console-surface.js');
  // side minimum width: tabs overflow to menu, never wrap, active visible
  const widths = Object.fromEntries(['atlas','console','watch','spectate','machine','registry','trace','analyzer'].map((t) => [t, 112]));
  const overflow = devtoolsTabOverflow({ active: 'analyzer', availableWidth: 480, tabWidths: widths });
  assert.equal(overflow.menu, true);
  assert.ok(overflow.visible.includes('analyzer'), 'active tab remains visible');
  assert.deepEqual([...overflow.visible, ...overflow.hidden].sort(), Object.keys(widths).sort());
  const wide = devtoolsTabOverflow({ active: 'atlas', availableWidth: 2000, tabWidths: widths });
  assert.equal(wide.menu, false);
  assert.equal(wide.hidden.length, 0);
  // mobile scrolls horizontally, no menu
  const mobile = devtoolsTabOverflow({ active: 'atlas', availableWidth: 320, tabWidths: widths, phone: true });
  assert.equal(mobile.scroll, true);
  assert.equal(mobile.menu, false);
  assert.equal(mobile.visible.length, 8);
  // reorder persists across reload via prefs
  const state = create();
  state.reorderTab('analyzer', 'atlas');
  state.setUndockSize(900, 700);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  saveDevtoolsPrefs(storage, state.prefs);
  const restored = create(loadDevtoolsPrefs(storage));
  assert.equal(restored.snapshot().tabOrder[0], 'analyzer');
  assert.deepEqual([restored.snapshot().undockWidth, restored.snapshot().undockHeight], [900, 700]);
  // floors + overlay instead of crunch
  assert.deepEqual({ ...DEVTOOLS_FLOORS_REM }, { side: 30, bottom: 15, phone: 14 });
  assert.equal(devtoolsFloor('right', { viewportWidth: 1440 }).overlay, false);
  assert.equal(devtoolsFloor('right', { viewportWidth: 480 }).overlay, true);
  assert.equal(devtoolsFloor('drawer', { viewportHeight: 900 }).minRem, 15);
  assert.equal(devtoolsFloor('sheet', {}).minRem, 14);
  // default tab follows pack presence; phone registry-first
  assert.equal(defaultDevtoolsTab({ hasAtlasPack: true }), 'atlas');
  assert.equal(defaultDevtoolsTab({ hasAtlasPack: false }), 'machine');
  assert.equal(defaultDevtoolsTab({ phone: true, hasAtlasPack: true }), 'registry');
});

test('inspector budget before populate: huge value bounded rows + text', async () => {
  const { inspectValue } = await import('../src/console-surface.js');
  const { formatEvalValue } = await import('../src/tools.js');
  const huge = Array.from({ length: 100000 }, (_, i) => ({ source: 'runtime', type: 'input', quantum: i, frame: '00' }));
  const rows = inspectValue(huge);
  assert.ok(rows.length <= 121, `rows ${rows.length} within budget+truncation`);
  assert.ok(rows.some((row) => /row budget 120 reached/.test(row.detail)));
  assert.ok(rows.some((row) => /100000 total/.test(row.detail)));
  const text = formatEvalValue(huge);
  assert.ok(text.length <= 4100, `text ${text.length} bounded`);
  assert.match(text, /more \(100000 total, truncated\)/);
  const wide = {};
  for (let i = 0; i < 50000; i += 1) wide[`k${i}`] = i;
  assert.ok(inspectValue(wide).length <= 121);
  assert.ok(formatEvalValue(wide).length <= 4100);
});

test('enter submits devtools single-line inputs (console + spectate feedback)', () => {
  assert.equal(isEnterSubmitEvent({ key: 'Enter' }), true);
  assert.equal(isEnterSubmitEvent({ code: 'NumpadEnter' }), true);
  assert.equal(isEnterSubmitEvent({ key: 'Enter', isComposing: true }), false);
  assert.equal(isEnterSubmitEvent({ key: 'Enter', shiftKey: true }), false);
  assert.equal(isEnterSubmitEvent({ key: 'a', code: 'KeyA' }), false);
  // handler wiring: enter sends once, other keys never send,
  // default + propagation stopped so game keys cannot also fire
  const listeners = {};
  const input = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  let sent = 0;
  attachEnterSubmit(input, () => { sent += 1; });
  let prevented = 0; let stopped = 0;
  const ev = (fields) => ({ preventDefault: () => { prevented += 1; }, stopPropagation: () => { stopped += 1; }, ...fields });
  assert.equal(listeners.keydown(ev({ key: 'x', code: 'KeyX' })), false);
  assert.equal(sent, 0);
  assert.equal(listeners.keydown(ev({ key: 'Enter', code: 'Enter' })), true);
  assert.equal(sent, 1);
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
});
