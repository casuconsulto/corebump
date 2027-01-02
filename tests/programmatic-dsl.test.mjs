import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { FIXTURE_ATLAS_PACK } from '../src/atlas.js';
import { bundledAtlasLayer, resolveAtlasLayers } from '../src/atlas-layers.js';
import { Runtime, defaultRuntimeAssembly } from '../src/runtime.js';
import {
  parseScenarioPlain, renderScenarioPlain, runScenario, scenario,
} from '../src/scenario.js';
import { ToolSession, createDevConsole, pred } from '../src/tools.js';

function fixtureSession() {
  const runtime = new Runtime(defaultRuntimeAssembly());
  runtime.loadMedia(FIXTURE_ROM_BYTES);
  return new ToolSession(runtime, { atlasPack: FIXTURE_ATLAS_PACK });
}

test('repl: checkpoint before stupid shit, poke crash, rewind, press', () => {
  const session = fixtureSession();
  const devConsole = createDevConsole(session);
  devConsole.evalLine("machine.press('key.6', 3)");
  const before = devConsole.evalLine("machine.checkpoint('before-stupid')").value;
  assert.equal(before.name, 'before-stupid');
  const peeked = devConsole.evalLine("machine.peekAtlas('fixture.sprite-x')").value;
  assert.equal(typeof peeked.value, 'number');
  devConsole.evalLine("machine.pokeAtlas('fixture.sprite-x', 3)");
  devConsole.evalLine("machine.press('key.2', 10)");
  const rewound = devConsole.evalLine("machine.rewind('before-stupid')").value;
  assert.equal(rewound.stateHash, before.stateHash);
  assert.equal(session.peekAtlas('fixture.sprite-x').value, peeked.value);
  // press resumes after rewind-pause
  const pressed = devConsole.evalLine("machine.press(['key.6'], 2)").value;
  assert.equal(pressed.quantum, before.quantum + 2);
  assert.throws(() => session.press('up', 1), /not declared/);
  assert.throws(() => session.rewind('nope'), /no checkpoint named/);
  assert.deepEqual(session.listCheckpoints().map((entry) => entry.name), ['before-stupid']);
});

test('scenario plain/js: checkpoint peek poke assert rewind round-trip + run', () => {
  const ast = scenario('exploit proof')
    .budget(100)
    .press('key.6', 3)
    .checkpoint('before-stupid')
    .peekAtlas('fixture.sprite-x')
    .pokeAtlas('fixture.sprite-x', 3)
    .assert(pred.atlas('fixture.sprite-x').eq(3))
    .press('key.2', 5)
    .rewind('before-stupid')
    .peekAtlas('fixture.sprite-x')
    .assertAtEnd(pred.session('quantum').gte(3))
    .build();
  const plain = renderScenarioPlain(ast);
  assert.match(plain, /checkpoint before-stupid/);
  assert.match(plain, /peek atlas fixture\.sprite-x/);
  assert.match(plain, /assert atlas fixture\.sprite-x == 3/);
  assert.match(plain, /rewind before-stupid/);
  assert.deepEqual(parseScenarioPlain(plain), ast);
  const atlas = resolveAtlasLayers([bundledAtlasLayer(FIXTURE_ATLAS_PACK)]);
  const verdict = runScenario(ast, { romBytes: FIXTURE_ROM_BYTES, atlas });
  assert.equal(verdict.pass, true, verdict.failures.join('; '));
  assert.equal(verdict.peeks.length, 2);
  assert.equal(verdict.checkpoints.length, 2);
  assert.equal(verdict.manipulation, 'allowed');
});

test('tas flag: manipulation none allows press/peek/assert, refuses poke/checkpoint', () => {
  const ast = scenario('tas route')
    .tas()
    .budget(100)
    .press('key.6', 3)
    .peekAtlas('fixture.sprite-x')
    .assert(pred.atlas('fixture.sprite-x').gte(0))
    .build();
  assert.match(renderScenarioPlain(ast), /manipulation: none/);
  assert.deepEqual(parseScenarioPlain(renderScenarioPlain(ast)), ast);
  assert.throws(
    () => scenario('cheat').tas().pokeAtlas('fixture.sprite-x', 3).build(),
    /manipulation-forbidden|tas scenario/,
  );
  assert.throws(
    () => parseScenarioPlain('goal: cheat\nmanipulation: none\nroute:\n  checkpoint x'),
    /tas scenario/,
  );
});
