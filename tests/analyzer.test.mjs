import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import {
  ANALYZER_CORE_IDS,
  analyzeRom,
  renderAnalyzerReportText,
  validateAnalyzerReport,
} from '../src/analyzer.js';
import { sha256Hex } from '../src/hash.js';
import {
  BYTES_PER_REQUEST_CAP,
  AtlasRunner,
  assertCustodyClean,
  createRunnerClient,
} from '../src/runner-bridge.js';

const packRom = (name) => readFileSync(new URL(`../pack/roms/${name}`, import.meta.url));

test('analyzer: libbet (gb) report deterministic, schema-valid, graphs present', () => {
  const bytes = packRom('libbet.gb');
  const first = analyzeRom('corebump.gameboy', bytes);
  const second = analyzeRom('corebump.gameboy', bytes);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(validateAnalyzerReport(first), []);
  assert.equal(first.identity.title.value, 'LIBBET');
  assert.equal(first.identity.headerChecksumValid.value, true);
  assert.equal(first.identity.romHash.value, sha256Hex(bytes));
  for (const section of ['identity', 'structure', 'code', 'strings', 'unknowns']) {
    assert.ok(first[section], `section ${section}`);
  }
  assert.ok(first.code.xrefGraph.totalTargets > 0);
  assert.ok(first.code.xrefGraph.totalReferences >= first.code.xrefGraph.totalTargets);
  assert.ok(first.code.callGraph.totalFunctions > 1);
  assert.ok(first.code.callGraph.totalEdges > 0);
  const kinds = new Set(first.code.xrefGraph.targets.flatMap((xref) => xref.kinds));
  assert.ok(kinds.has('call') && kinds.has('jump'));
  // every claim tagged; spot-check the fidelity discipline.
  assert.equal(first.identity.title.fidelity, 'observed');
  assert.equal(first.structure.banks[0].classification.fidelity, 'inferred');
  assert.ok(first.unknowns.some((unknown) => unknown.item === 'bank switching'));
  const text = renderAnalyzerReportText(first);
  assert.match(text, /xref graph:/);
  assert.match(text, /call graph:/);
  assert.match(text, /unknowns:/);
});

test('analyzer: solar wars (nes) header, vectors, xref + call graph', () => {
  const bytes = packRom('solar-wars.nes');
  const report = analyzeRom('corebump.nes', bytes);
  assert.deepEqual(validateAnalyzerReport(report), []);
  assert.equal(report.identity.format.value, 'ines');
  assert.equal(report.identity.mapper.value, 3);
  assert.equal(report.identity.sizeMatchesHeader.value, true);
  assert.deepEqual(
    report.structure.entryPoints.map((entry) => entry.name),
    ['nmi', 'reset', 'irq/brk'],
  );
  assert.ok(report.structure.extraRegions.some((region) => region.name === 'chr rom'));
  assert.ok(report.code.callGraph.totalFunctions > 1);
  assert.ok(report.code.summary.instructionsReached.value > 100);
});

test('analyzer: core without analyzer refused by name', () => {
  assert.throws(() => analyzeRom('corebump.chip8', new Uint8Array(16)), /no static analyzer/);
  assert.ok(ANALYZER_CORE_IDS.includes('corebump.gameboy'));
  assert.ok(ANALYZER_CORE_IDS.includes('corebump.nes'));
});

function makeGbClient() {
  const runner = new AtlasRunner({
    coreId: 'corebump.gameboy',
    romBytes: GAMEBOY_FIXTURE_ROM_BYTES,
  });
  const wire = [];
  const client = createRunnerClient(async (message) => {
    wire.push(JSON.stringify(message));
    const reply = runner.handle(JSON.parse(JSON.stringify(message)));
    wire.push(JSON.stringify(reply));
    return reply;
  });
  return { runner, client, wire };
}

test('bridge: analyze -> run-script -> request-bytes -> export with custody log', async () => {
  const { client } = makeGbClient();
  await client.open('corebump.gameboy', sha256Hex(GAMEBOY_FIXTURE_ROM_BYTES));

  const analyzed = await client.analyze();
  assert.equal(analyzed.type, 'analyzer-report');
  assert.deepEqual(validateAnalyzerReport(analyzed.report), []);
  assert.ok(analyzed.report.code.callGraph.totalFunctions >= 1);

  // script-to-bytes: computation travels, bytes stay.
  const scripted = await client.runScript(
    'let sum = 0; for (const byte of rom) sum = (sum + byte) & 0xffff;'
    + ' log("scanned", rom.length);'
    + ' return { checksum: sum, title: report.identity.title.value,'
    + ' functions: report.code.callGraph.totalFunctions };',
    'checksum + title without moving bytes',
  );
  assert.equal(scripted.type, 'script-result');
  assert.equal(typeof scripted.result.checksum, 'number');
  assert.ok(scripted.log[0].includes('scanned'));

  // bytes fallthrough: named range + reason, capped, logged.
  const granted = await client.requestBytes(0x100, 16, 'inspect entry point bytes');
  assert.equal(granted.type, 'bytes-granted');
  assert.deepEqual(granted.bytes, [...GAMEBOY_FIXTURE_ROM_BYTES.slice(0x100, 0x110)]);
  assert.equal(granted.grant.sessionGrantedTotal, 16);

  const exported = await client.exportPack();
  const kinds = exported.pack.custodyLog.map((entry) => entry.kind);
  assert.deepEqual(kinds, ['analyze', 'run-script', 'request-bytes']);
  assert.equal(exported.pack.bytesGrantedTotal, 16);
  assert.equal(exported.pack.custodyLog[2].reason, 'inspect entry point bytes');
});

test('bridge custody: unrequested bytes refused, caps and budget enforced', async () => {
  const { client } = makeGbClient();
  await client.open('corebump.gameboy', sha256Hex(GAMEBOY_FIXTURE_ROM_BYTES));

  // default still no bytes: payload keys and byte arrays refused.
  assert.throws(() => assertCustodyClean({ bytes: Array.from({ length: 600 }, () => 1) }), /unrequested/);
  assert.throws(() => assertCustodyClean({ romBytes: [1] }), /never cross/);

  await assert.rejects(() => client.requestBytes(0, 16, ''), /named reason/);
  await assert.rejects(
    () => client.requestBytes(0, BYTES_PER_REQUEST_CAP + 1, 'too much'),
    /per-request cap/,
  );
  await assert.rejects(
    () => client.requestBytes(0, GAMEBOY_FIXTURE_ROM_BYTES.length, 'all of it'),
    /whole-rom|per-request cap/,
  );
  await assert.rejects(() => client.requestBytes(10 ** 9, 16, 'past end'), /past end/);
});

test('bridge custody: script results cannot smuggle bulk bytes', async () => {
  const { client } = makeGbClient();
  await client.open('corebump.gameboy', sha256Hex(GAMEBOY_FIXTURE_ROM_BYTES));

  await assert.rejects(
    () => client.runScript('return [...rom];', 'smuggle attempt'),
    /cap|custody|byte array/,
  );
  await assert.rejects(
    () => client.runScript(
      'let out = ""; for (const byte of rom) out += byte.toString(16).padStart(2, "0"); return out;',
      'hex smuggle attempt',
    ),
    /cap|custody/,
  );
  await assert.rejects(
    () => client.runScript('return process.cwd();', 'no host globals'),
    /script failed locally/,
  );
  await assert.rejects(
    () => client.runScript('while (true) {}', 'timeout'),
    /script failed locally/,
  );
  const exported = await client.exportPack();
  assert.equal(exported.pack.custodyLog.length, 4);
  assert.ok(exported.pack.custodyLog.every((entry) => entry.kind === 'run-script'));
});
