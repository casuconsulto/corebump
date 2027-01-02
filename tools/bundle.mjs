// offline bundle builder: produces dist/corebump.html, a single bare
// html file with everything inline, playable offline with no server:
// drag a rom in, play, save to local storage, reopen, resume.
//
// the source modules are plain javascript with single-line named
// imports and inline named exports, so bundling is concatenation in
// dependency order with import lines dropped and export prefixes
// stripped. no build dependency, no network, deterministic output.
// the builder refuses to emit a bundle containing external urls or
// leftover module syntax.
//
// run: node tools/bundle.mjs          (write dist/corebump.html)
//      node tools/bundle.mjs --check  (fail if dist is stale)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUNDLE_FILES = [
  'src/hash.js',
  'src/input.js',
  'src/accuracy.js',
  'src/state-schema.js',
  'src/chip8-core.js',
  'src/gameboy-state-schema.js',
  'src/gameboy-color-state-schema.js',
  'src/gameboy-core.js',
  'src/nes-state-schema.js',
  'src/nes-core.js',
  'src/snes-state-schema.js',
  'src/snes-core.js',
  'src/gba-state-schema.js',
  'src/gba-core.js',
  'src/cores.js',
  'src/runtime.js',
  'src/netplay.js',
  'src/link.js',
  'fixtures/fixture-rom.js',
  'fixtures/gameboy-fixture-rom.js',
  'fixtures/gameboy-color-fixture-rom.js',
  'fixtures/nes-fixture-rom.js',
  'fixtures/snes-fixture-rom.js',
  'fixtures/gba-fixture-rom.js',
  'src/atlas.js',
  'src/atlas-layers.js',
  'src/pokemon-atlas.js',
  'src/assembly.js',
  'src/tools.js',
  'src/console-surface.js',
  'src/observation.js',
  'src/scenario.js',
  'src/storage.js',
  'src/library.js',
  'src/sandbox.js',
  'src/governance.js',
  'src/registry.js',
  'src/component.js',
  'src/homebrew-pack.js',
  'src/zip-ingest.js',
  'src/dir-library.js',
  'src/server-library.js',
  'src/rom-url.js',
  'src/analyzer.js',
  'src/analyzer-entities.js',
  'src/changed-regions.js',
  'src/analyzer-text.js',
  'src/analyzer-strings.js',
  'src/analyzer-scene.js',
  'src/play-surface.js',
  'src/frame-delta.js',
  'src/view-hooks.js',
  'src/netplay-surface.js',
  'src/trace-archive.js',
  'src/speed-input.js',
  'src/reactive-output.js',
  'src/reactive-machine.js',
  'src/reactive-callbacks.js',
  'src/field-guide.js',
  'src/hypothesis-promotion.js',
  'src/thinking-watching.js',
  'src/input-procedures.js',
  'src/spectator-feedback.js',
  'src/spectator-view.js',
  'src/reactive-session.js',
  'src/auth-client.js',
  'src/auth-renew.js',
  'src/shell.js',
];

function stripModuleSyntax(source, path) {
  const withoutImports = source.replace(/^import[\s\S]*?;\n/gm, '');
  const stripped = withoutImports
    .split('\n')
    .map((line) => line.replace(/^export\s+/, ''))
    .join('\n');
  if (/^(import|export)\s/m.test(stripped)) {
    throw new Error(`bundle: leftover module syntax in ${path}`);
  }
  return stripped;
}

// every relative import of a bundled file must itself be bundled:
// concatenation drops import lines, so a missing module becomes an
// undefined symbol at runtime (trace-archive, 2027-01-01). refuse
// to emit that bundle instead of shipping the landmine.
export function assertBundleImportsCovered(rootDir, files = BUNDLE_FILES) {
  const included = new Set(files);
  for (const path of files) {
    const source = readFileSync(join(rootDir, path), 'utf8');
    for (const match of source.matchAll(/from\s+'(\.[^']+)'/g)) {
      const target = posix.normalize(posix.join(posix.dirname(path), match[1]));
      if (!included.has(target)) {
        throw new Error(`bundle: ${path} imports ${target}, which is not in BUNDLE_FILES`);
      }
    }
  }
}

export function buildBundleText(rootDir) {
  assertBundleImportsCovered(rootDir);
  const parts = BUNDLE_FILES.map((path) => {
    const source = readFileSync(join(rootDir, path), 'utf8');
    return `// ----- ${path} -----\n${stripModuleSyntax(source, path)}`;
  });
  const boot = `
// ----- bundle boot -----
globalThis.corebump = {
  Chip8Core,
  GameboyCore,
  NesCore,
  SnesCore,
  GbaCore,
  Runtime,
  NetplaySession,
  LinkSession,
  linkEndpointPins,
  SpectatorSession,
  createTransportPair,
  createShell,
  ToolSession,
  createDevConsole,
  createConsoleSurfaceState,
  consolePanels,
  coreShouldRun,
  CONSOLE_VIEWS,
  pred,
  act,
  createAtlasLayer,
  bundledAtlasLayer,
  resolveAtlasLayers,
  ingestAtlasClaim,
  differentialWatch,
  verifyAtlasEntry,
  promoteAtlasEntry,
  observeMachine,
  diffObservations,
  drillDownBytes,
  scenario,
  parseScenarioPlain,
  renderScenarioPlain,
  runScenario,
  freeformToConstrained,
  exportSuitePack,
  importSuitePack,
  chip8Declaration,
  gameboyDeclaration,
  gameboyColorDeclaration,
  nesDeclaration,
  snesDeclaration,
  gbaDeclaration,
  CORE_REGISTRY,
  DEFAULT_ASSEMBLY_PROFILE,
  BUNDLED_FIXTURES,
  BUNDLED_LIBRARY,
  HOMEBREW_PACK,
  ingestZip,
  scanDirectoryFiles,
  collectDirectoryHandleFiles,
  groupLibraryBySystem,
  LIBRARY_VIEWS,
  listZipEntries,
  looksLikeZip,
  ZIP_INGEST_LIMITS,
  analyzeRom,
  validateAnalyzerReport,
  renderAnalyzerReportText,
  ANALYZER_CORE_IDS,
  PLAY_SKINS,
  resolveOverlayLayout,
  resolvePlaySkin,
  resolvePlayLayout,
  cockpitRows,
  createBackgroundGate,
  FrameDeltaEncoder,
  FrameDeltaSpectator,
  ViewHookRegistry,
  createViewHookRegistry,
  COREBUMP_VIEWS,
  RoomLobby,
  LocalRoomDirectory,
  pinRows,
  roomViewMode,
  planSpectatorBranch,
  executeSpectatorBranch,
  loadPlayPrefs,
  saveGameDefault,
  loadGameDefault,
  FIXTURE_ROM_BYTES,
  GAMEBOY_FIXTURE_ROM_BYTES,
  GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
  NES_FIXTURE_ROM_BYTES,
  SNES_FIXTURE_ROM_BYTES,
  GBA_FIXTURE_ROM_BYTES,
  NES_MAPPER_FIXTURE_BYTES,
  FIXTURE_ATLAS_PACK,
  POKEMON_ATLAS_PACKS,
  pokemonAtlasPackFor,
  pokemonAtlasPlan,
  renderPokemonAtlasPlan,
  probePokemonAtlas,
  saveSessionToStorage,
  loadSessionFromStorage,
  savePersistentBytes,
  loadPersistentBytes,
  CorebumpLibrary,
  resolveAssemblyManifest,
  defaultAssemblyManifest,
  forkAssemblyManifest,
  assemblyManifestFromAttrs,
  checkApiPins,
  CorebumpComponent,
  createIframeHost,
  serveComponentIframe,
  createPortPair,
  defineCorebumpElement,
  createMemoryStorageAdapter,
  createLocalStorageAdapter,
  defaultStorageAdapter,
  createStorageBridgeClient,
  serveStorageBridge,
  storageKeyForMedia,
  PluginRegistry,
  createPluginFacade,
  grantsFromAssembly,
  hostCapabilitiesFromComponent,
  DecisionLog,
  GOVERNANCE_RULES,
  decideAppeal,
  precedentStrength,
};
if (typeof document !== 'undefined') {
  const corebumpRoot = document.getElementById('corebump-root');
  if (corebumpRoot) createShell(corebumpRoot);
}
`;
  const script = `${parts.join('\n')}\n${boot}`;
  if (script.includes('</script')) {
    throw new Error('bundle: script contains a closing script tag sequence');
  }
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>corebump — chip-8, game boy, game boy color, nes, snes, and gba</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { max-width: 100%; overflow-x: clip; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 1rem; background: #161a1f; color: #e8f0e8; }
  #corebump-root { max-width: 72rem; margin: 0 auto; min-width: 0; }
  #corebump-root :is(p, li, h1, h2, span, label) { overflow-wrap: anywhere; }
  .corebump-stage { position: relative; width: min(100%, 900px); max-width: 100%; background: #000; }
  .corebump-stage:focus { outline: 3px solid #e8f0e8; outline-offset: 2px; }
  .corebump-stage[data-keyboard-focus="focused"] { outline: 3px solid #e8f0e8; outline-offset: 2px; }
  .corebump-focus-badge { max-width: 100%; margin: 0.25rem 0; padding: 0.2rem 0.45rem; font-size: 0.75rem; border: 1px solid #e8f0e8; display: inline-block; }
  .corebump-stage:fullscreen, .corebump-stage:-webkit-full-screen, .corebump-stage-pseudo-fullscreen { width: 100vw !important; height: 100dvh !important; display: flex; align-items: center; justify-content: center; background: #000; }
  .corebump-stage-pseudo-fullscreen { position: fixed; inset: 0; z-index: 9999; }
  .corebump-stage:fullscreen .corebump-canvas, .corebump-stage:-webkit-full-screen .corebump-canvas, .corebump-stage-pseudo-fullscreen .corebump-canvas { width: min(100vw, calc(100dvh * var(--corebump-frame-ratio, 1))) !important; height: auto; max-width: 100vw; max-height: 100dvh; }
  .corebump-stage:fullscreen .corebump-touch-overlay, .corebump-stage:-webkit-full-screen .corebump-touch-overlay, .corebump-stage-pseudo-fullscreen .corebump-touch-overlay { inset: auto; width: min(100vw, calc(100dvh * var(--corebump-frame-ratio, 1))); aspect-ratio: var(--corebump-frame-ratio, 1); }
  .corebump-canvas { width: 100%; height: auto; max-width: 100%; aspect-ratio: 2 / 1; image-rendering: pixelated; background: #101418; display: block; }
  .corebump-controls { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0; align-items: center; max-width: 100%; }
  .corebump-controls > * { max-width: 100%; min-width: 0; }
  .corebump-controls select { flex: 1 1 12rem; text-overflow: ellipsis; }
  .corebump-controls input[type="file"] { flex: 0 1 16rem; }
  .corebump-touch-overlay { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
  .corebump-touch-key { position: absolute; transform: translate(-50%, -50%); pointer-events: auto; touch-action: none; background: rgba(16,20,24,0.32); color: #e8f0e8; border: 2px solid rgba(232,240,232,0.75); font-size: clamp(0.65rem, 2vw, 1rem); padding: 0; }
  .corebump-touch-round { border-radius: 50%; }
  .corebump-touch-pill { border-radius: 999px; }
  .corebump-touch-key { border-radius: 12%; }
  .corebump-touch-dpad { border-radius: 18%; }
  .corebump-stage[data-skin="ghost"] .corebump-touch-key { background: transparent; border-style: dashed; }
  .corebump-stage[data-skin="solid"] .corebump-touch-key { background: rgba(16,20,24,0.88); }
  .corebump-stage[data-overlay-style="handheld"] .corebump-touch-round { border-width: 3px; }
  .corebump-stage[data-overlay-style="diamond-pad"] .corebump-touch-round { border-style: double; border-width: 4px; }
  .corebump-touch-down { outline: 3px solid #e8f0e8; background: rgba(232,240,232,0.45); }
  .corebump-cockpit { position: absolute; top: 0.5rem; left: 0.5rem; max-width: calc(100% - 1rem); max-height: calc(100% - 1rem); overflow: auto; background: rgba(10,13,16,0.82); border: 1px solid #e8f0e8; padding: 0.4rem 0.6rem; font-family: ui-monospace, monospace; font-size: 0.8rem; pointer-events: auto; }
  .corebump-cockpit-rows { list-style: none; margin: 0; padding: 0; }
  .corebump-cockpit-actions { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.4rem; }
  .corebump-panel { max-width: 100%; min-width: 0; }
  .corebump-library-list { max-width: 100%; }
  .corebump-library-list button { max-width: 100%; overflow-wrap: anywhere; }
  .corebump-console-output { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 16rem; overflow: auto; background: #101418; padding: 0.5rem; max-width: 100%; }
  .corebump-console-input { flex: 1 1 16rem; width: auto; }
  .corebump-tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0; max-width: 100%; }
  .corebump-console-drawer { position: absolute; left: 0; right: 0; bottom: 0; max-height: 75%; overflow: auto; background: rgba(16,20,24,0.94); border-top: 2px solid #e8f0e8; padding: 0.5rem; }
  .corebump-console-panels details { margin: 0.5rem 0; max-width: 100%; }
  .corebump-console-panels summary { cursor: pointer; font-weight: 600; }
  .corebump-console-panels ul { max-height: 14rem; overflow: auto; }
  .corebump-devtools { max-width: 100%; min-width: 0; }
  .corebump-devtools-tabs { display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .corebump-repl-entries { max-height: 18rem; overflow: auto; }
  .corebump-devtools-search { width: 100%; max-width: 100%; }
  @media (max-width: 480px) { body { padding: 0.5rem; } .corebump-controls > button, .corebump-controls > select { flex: 1 1 auto; } }
  button { cursor: pointer; }
</style>
</head>
<body>
<div id="corebump-root"></div>
<script>
${script}
</script>
</body>
</html>
`;
  if (/https?:\/\//.test(html) || /<script[^>]+src=/.test(html) || /<link[^>]+href=/.test(html)) {
    throw new Error('bundle: external reference found; the offline bundle must be self-contained');
  }
  return html;
}

export function writeBundle(rootDir) {
  const html = buildBundleText(rootDir);
  mkdirSync(join(rootDir, 'dist'), { recursive: true });
  writeFileSync(join(rootDir, 'dist', 'corebump.html'), html);
  return html;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--check')) {
    const current = readFileSync(join(rootDir, 'dist', 'corebump.html'), 'utf8');
    if (current !== buildBundleText(rootDir)) {
      console.error('bundle check failed: dist/corebump.html is stale; run node tools/bundle.mjs');
      process.exit(1);
    }
    console.log('bundle check passed: dist/corebump.html matches the sources');
  } else {
    const html = writeBundle(rootDir);
    console.log(`bundle written: dist/corebump.html (${html.length} bytes, self-contained)`);
  }
}
