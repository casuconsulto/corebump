import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import {
  CONSOLE_VIEWS,
  consolePanels,
  coreShouldRun,
  createConsoleSurfaceState,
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
  assert.deepEqual(state.snapshot(), { view: 'play', drawerOpen: false, placement: 'hidden' });
  assert.deepEqual(state.openDrawer(), { view: 'play', drawerOpen: true, placement: 'drawer' });
  // full tab wins over drawer; drawer state is remembered for play
  assert.deepEqual(state.showConsole(), { view: 'console', drawerOpen: true, placement: 'tab' });
  assert.deepEqual(state.showPlay(), { view: 'play', drawerOpen: true, placement: 'drawer' });
  assert.deepEqual(state.closeDrawer(), { view: 'play', drawerOpen: false, placement: 'hidden' });
  assert.equal(state.toggleDrawer().placement, 'drawer');
  assert.equal(state.toggleDrawer().placement, 'hidden');
  // toggling from the tab returns to play with the drawer open
  state.showConsole();
  assert.deepEqual(state.toggleDrawer(), { view: 'play', drawerOpen: true, placement: 'drawer' });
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
  assert.ok(watchLabels.some((label) => label.includes('sprite x')));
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
  assert.deepEqual(consolePanels(null), {
    watch: [], breakpoints: [], actions: [], trace: [], registry: [],
  });
  assert.equal(
    formatTraceEvent({ quantum: 7, source: 'tool', type: 'binding-fired', bindingId: 2, hook: 'frame' }),
    'q7 · tool · binding-fired · binding 2 · frame',
  );
});
