// plain dom shell wrapping the runtime: canvas rendering, keyboard
// and touch control surfaces translating into declared input frames,
// drag and drop rom loading, localstorage save/resume and persistent
// storage pickup, accuracy and atlas inspection panels. the shell
// owns storage and pacing; cores and runtime know nothing about the
// dom.
//
// the shell is generic over cores: media routing by header then extension,
// fixture picker, presentation (dimensions, palette, quantum rate,
// audio channels), control surfaces (keyboard map, touch layout,
// hint), accuracy display, and persistent-storage handling all come
// from core descriptor and declaration data (src/cores.js). there
// are no per-system shell code paths; a new core is a new descriptor.
//
// save/resume honesty note: the shell save is rom bytes + snapshot +
// session event log in local storage, namespaced by rom hash, plus
// the persistent-storage handshake bytes when the cartridge has ram.
// cores without persistent storage declare that absence and the save
// is labeled as a shell library feature built on snapshots.

import { FIXTURE_ATLAS_PACK, readAtlasEntryFromSnapshot, readAtlasEntryLive } from './atlas.js';
import { pokemonAtlasPackFor } from './pokemon-atlas.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from './assembly.js';
import {
  CORE_REGISTRY,
  coreDescriptor,
  coreDescriptorForFixture,
  coreDescriptorForMediaName,
  routeCoreForMedia,
} from './cores.js';
import { base64ToBytes, bytesToBase64, sha256Hex } from './hash.js';
import { Runtime } from './runtime.js';
import { ToolSession, createDevConsole } from './tools.js';
import { createIndexedDbTraceArchive } from './trace-archive.js';
import { createObservableSession } from './reactive-session.js';
import { spectatorViewState } from './spectator-view.js';
import { authLoginPath, authNeedsRenew, authRenewDelayMs, newAuthState, validateAuthMessage } from './auth-renew.js';
import { DEVTOOLS_ANCHORS, DEVTOOLS_TABS, attachEnterSubmit, completeReplInput, consolePanels, coreShouldRun, createConsoleSurfaceState, createReplHistory, devtoolsResizePct, defaultDevtoolsTab, devtoolsSessionSyncAction, devtoolsStatusText, devtoolsTabOverflow, filterPanelRows, groupRegistryRows, inspectValue, isEnterSubmitEvent, isPhoneDevtools, loadDevtoolsPrefs, replCompletionCandidates, saveDevtoolsPrefs } from './console-surface.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';
import { GAMEBOY_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-fixture-rom.js';
import { GAMEBOY_COLOR_FIXTURE_ROM_BYTES } from '../fixtures/gameboy-color-fixture-rom.js';
import { NES_FIXTURE_ROM_BYTES } from '../fixtures/nes-fixture-rom.js';
import { SNES_FIXTURE_ROM_BYTES } from '../fixtures/snes-fixture-rom.js';
import { GBA_FIXTURE_ROM_BYTES } from '../fixtures/gba-fixture-rom.js';
import { HOMEBREW_PACK } from './homebrew-pack.js';
import { ingestZip, looksLikeZip } from './zip-ingest.js';
import {
  LIBRARY_VIEWS,
  collectDirectoryHandleFiles,
  directoryPickerAvailable,
  filesFromWebkitDirectory,
  groupLibraryBySystem,
  loadLibraryFromStorage,
  mergeLibraryEntries,
  saveLibraryToStorage,
  scanDirectoryFiles,
} from './dir-library.js';
import { ANALYZER_CORE_IDS, analyzeRom, renderAnalyzerReportText } from './analyzer.js';
import {
  fetchServerCatalog,
  fetchServerRom,
  layerLibraryEntries,
  libraryLayerMark,
} from './server-library.js';
import {
  PLAY_SKINS,
  clearGameDefault,
  clearLayoutOverrides,
  cockpitRows,
  createBackgroundGate,
  loadGameDefault,
  loadLayoutOverrides,
  loadPlayPrefs,
  resolvePlayLayout,
  resolvePlaySkin,
  resolveTouchOverlayVisible,
  saveGameDefault,
  saveLayoutOverrides,
  savePlayPrefs,
} from './play-surface.js';
import { NetplaySession, createTransportPair } from './netplay.js';
import {
  AUDIO_AT_SPEED_MODES, SPEED_RATES, assignBinding, audioAtSpeedPlan,
  bindingRows, createSpeedSession, effectiveKeyboard, effectiveRate,
  loadSpeedInputPrefs, maxQuantaForRate, resetBindings,
  saveSpeedInputPrefs, speedChangePlan,
} from './speed-input.js';
import { RoomLobby, pinRows, planSpectatorBranch, roomViewMode } from './netplay-surface.js';
import { createViewHookRegistry } from './view-hooks.js';
import { parseRomPlayPath, resolveRomUrlId, romPlayPath } from './rom-url.js';

// legacy chip-8 control-surface exports, kept for existing callers.
// the generic shell reads the same mappings from descriptor data.
export const KEYBOARD_CODE_TO_KEY = {
  Digit1: 0x1, Digit2: 0x2, Digit3: 0x3, Digit4: 0xc,
  KeyQ: 0x4, KeyW: 0x5, KeyE: 0x6, KeyR: 0xd,
  KeyA: 0x7, KeyS: 0x8, KeyD: 0x9, KeyF: 0xe,
  KeyZ: 0xa, KeyX: 0x0, KeyC: 0xb, KeyV: 0xf,
};

export function keyboardCodeToKey(code) {
  return Object.prototype.hasOwnProperty.call(KEYBOARD_CODE_TO_KEY, code)
    ? KEYBOARD_CODE_TO_KEY[code]
    : null;
}

export const BASE_PAD_TO_KEYPAD = {
  'dpad.up': 0x2,
  'dpad.down': 0x8,
  'dpad.left': 0x4,
  'dpad.right': 0x6,
  'face.1': 0x5,
  'face.2': 0x0,
  'face.3': 0xa,
  'face.4': 0xb,
  start: 0xf,
  select: 0xe,
};

export function translateBasePadToMask(basePadState) {
  let mask = 0;
  for (const [field, key] of Object.entries(BASE_PAD_TO_KEYPAD)) {
    if (basePadState[field]) mask |= 1 << key;
  }
  return mask;
}

export const TOUCH_KEYPAD_LAYOUT = [
  [0x1, 0x2, 0x3, 0xc],
  [0x4, 0x5, 0x6, 0xd],
  [0x7, 0x8, 0x9, 0xe],
  [0xa, 0x0, 0xb, 0xf],
];

// keyboard capture (oz 2027-01-01, semantics corrected same day):
// game keys go to the game only while the stage is focused. click
// stage to focus; unfocused, arrows/space scroll the page normally
// and mapped keys belong to the page. while focused, mapped keys
// (and scroll keys even when a core does not map them) are captured
// on keydown including repeats — the original scroll-leak root
// cause was the repeat guard returning before preventDefault —
// except text-entry targets and modified shortcuts. blur releases
// every held key so nothing sticks.
export const SCROLL_CAPTURE_CODES = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
]);

const TEXT_ENTRY_INPUT_TYPES = new Set([
  '', 'text', 'search', 'password', 'email', 'url', 'tel', 'number',
  'date', 'time', 'datetime-local', 'month', 'week', 'range',
]);

export function isTextEntryTarget(target) {
  let node = target;
  while (node) {
    const tag = String(node.tagName ?? '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      return TEXT_ENTRY_INPUT_TYPES.has(String(node.type ?? '').toLowerCase());
    }
    if (node.isContentEditable === true) return true;
    const editable = node.getAttribute?.('contenteditable');
    if (editable !== null && editable !== undefined && editable !== 'false') return true;
    node = node.parentElement ?? null;
  }
  return false;
}

export function gameKeyCapture({
  code, keyboard, sessionLoaded, stageFocused, target, ctrlKey, metaKey, altKey,
} = {}) {
  const field = keyboard && Object.prototype.hasOwnProperty.call(keyboard, code)
    ? keyboard[code]
    : null;
  if (!sessionLoaded || !stageFocused || ctrlKey || metaKey || altKey) {
    return { capture: false, field: null };
  }
  if (isTextEntryTarget(target)) return { capture: false, field: null };
  if (field !== null || SCROLL_CAPTURE_CODES.has(code)) {
    return { capture: true, field };
  }
  return { capture: false, field: null };
}

export function createGameKeyHandler({
  getKeyboard, isSessionLoaded, isStageFocused, pressed, onPress,
}) {
  const decide = (event) => gameKeyCapture({
    code: event.code,
    keyboard: getKeyboard(),
    sessionLoaded: isSessionLoaded(),
    stageFocused: isStageFocused(),
    target: event.target,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
  });
  return {
    keydown(event) {
      const { capture, field } = decide(event);
      if (!capture) return false;
      // preventDefault before the repeat check: held keys repeat,
      // and every repeat is a page-scroll opportunity.
      event.preventDefault();
      if (field !== null && !event.repeat) {
        onPress?.();
        pressed.add(field);
      }
      return true;
    },
    keyup(event) {
      const { capture } = decide(event);
      // release unconditionally: focus may have moved into a text
      // field while the key was held, and the field must not stick.
      const keyboard = getKeyboard();
      if (keyboard && Object.prototype.hasOwnProperty.call(keyboard, event.code)) {
        pressed.delete(keyboard[event.code]);
      }
      if (!capture) return false;
      event.preventDefault();
      return true;
    },
    // stage/window blur: held keys release, never stick unfocused.
    releaseAll() {
      pressed.clear();
    },
  };
}

// quantum planning (oz 2027-01-01 scroll-end interrupt): a main-
// thread stall at scroll end (layout/paint of newly visible
// content-visibility entries) delays raf; the old code subtracted
// ALL due quanta from the accumulator, then capped the run at 5 —
// debt beyond the cap was silently dropped, dropped quanta are
// dropped audio, cushion drained, reprime gap = brief interrupt.
// plan preserves unrun debt (capped) for following rafs: catch-up
// renders last quantum only, sim+audio continuous.
export function planQuanta({
  accumulatorMs, quantumMs, maxQuanta = 5, debtCapMs = 250,
} = {}) {
  const due = Math.floor(accumulatorMs / quantumMs);
  const run = Math.min(due, maxQuanta);
  const remainderMs = Math.min(
    accumulatorMs - run * quantumMs,
    debtCapMs,
  );
  return { run, remainderMs, droppedMs: accumulatorMs - run * quantumMs - remainderMs };
}

// presentation gate (oz 2027-01-01 ios libbet): audio advanced,
// frames froze, 2048 fine. libbet framebuffer changes headless;
// the gate was the suspect: scroll-yield renewed by mobile scroll
// events (address-bar/rubber-band) could starve render forever
// while sim+audio ran. scroll yield is now capped: a frame renders
// at least every 250ms regardless of scrolling.
// adaptive perf (oz 2027-01-01 snes phone choppy + fullscreen-exit
// underruns): a quantum that costs more than its own duration
// cannot sustain realtime; rendering every quantum then steals
// from sim+audio. skip more renders as overrun grows, and widen
// the audio cushion so jitter drains a deeper buffer before a
// reprime gap. sim+audio production is never skipped.
export function renderSkipFor({ frameMs = 0, quantumMs = 16.7, onBattery = false } = {}) {
  if (frameMs > quantumMs * 1.5) return 3;
  if (onBattery && frameMs > 12) return 3;
  if (onBattery || frameMs > 12) return 2;
  return 1;
}

// cockpit rewind (oz 2027-01-01 freeze): ToolSession.rewind lands
// paused by design, but the shell scheduler kept running=true and
// the pause button still said "pause" — next raf stepOnce got null,
// read it as a breakpoint, and froze with no one-click resume.
// rewind preserves the pre-click run state instead: was running ->
// tool resumes + scheduler/audio clocks reset; was paused -> stays
// paused with the button honestly reading "resume".
export function rewindResumePlan({ wasRunning = false } = {}) {
  return wasRunning
    ? { resumeTool: true, running: true, pauseLabel: 'pause', resetScheduler: true, resetAudio: true }
    : { resumeTool: false, running: false, pauseLabel: 'resume', resetScheduler: true, resetAudio: true };
}

export function audioCushionSeconds({ frameMs = 0, quantumMs = 16.7, onBattery = false } = {}) {
  if (frameMs > quantumMs * 1.5) return 0.4;
  if (onBattery && frameMs > 12) return 0.4;
  if (frameMs > quantumMs || onBattery) return 0.25;
  return 0.15;
}

// checkpoint snapshots are a rewind cache, not session truth: a
// snes snapshot encode measured ~16ms (step max 80ms with gc) on
// the vm, every 60 quanta = a periodic stall inside the audio
// deadline. large-state cores checkpoint every 600 quanta (10s,
// rewind replays the gap); small cores keep 60.
export function checkpointIntervalFor(coreId) {
  return ['corebump.snes', 'corebump.gba'].includes(coreId) ? 600 : 60;
}

export function shouldRenderFrame({
  stageVisible = true, now = 0, scrollingUntil = 0, lastRenderAt = 0,
  quantaSinceRender = 1, renderSkip = 1, maxStarveMs = 250,
} = {}) {
  if (!stageVisible) return false;
  if (quantaSinceRender < renderSkip) return false;
  if (now < scrollingUntil && now - lastRenderAt < maxStarveMs) return false;
  return true;
}

// presentation aspect is a property of the machine's display,
// not of a frame's pixel dimensions: snes hires frames are 512
// wide and overscan frames 239 tall, but the television did not
// change shape (dkc nintendo logo briefly resized the stage,
// oz 2027-01-01). cores may declare displayWidth/displayHeight;
// default is the declared video dimensions. frame pixel dims
// only size the canvas backing store.
export function stablePresentationAspect(declaredVideo = {}) {
  const width = declaredVideo.displayWidth ?? declaredVideo.width ?? 1;
  const height = declaredVideo.displayHeight ?? declaredVideo.height ?? 1;
  return { width, height, ratio: width / height };
}

let bgr555LutCache = null;
function bgr555Lut() {
  if (bgr555LutCache) return bgr555LutCache;
  const lut = new Uint32Array(0x8000);
  for (let value = 0; value < 0x8000; value += 1) {
    const expand = (channel) => (channel << 3) | (channel >> 2);
    lut[value] = 0xff000000
      | (expand((value >> 10) & 0x1f) << 16)
      | (expand((value >> 5) & 0x1f) << 8)
      | expand(value & 0x1f);
  }
  bgr555LutCache = lut;
  return lut;
}

export function createTouchKeypadState() {
  const state = {
    mask: 0,
    press(key) {
      if (!Number.isInteger(key) || key < 0 || key > 15) throw new Error(`bad touch key: ${key}`);
      state.mask |= 1 << key;
    },
    release(key) {
      if (!Number.isInteger(key) || key < 0 || key > 15) throw new Error(`bad touch key: ${key}`);
      state.mask &= ~(1 << key);
    },
    clear() {
      state.mask = 0;
    },
  };
  return state;
}

// bundled fixture picker: rights-clean roms that ship in the bundle
// so first run needs no rom hunt. hand-authored only; no copyrighted
// roms, ever. each fixture names its core; the picker is data.
export const BUNDLED_FIXTURES = [
  {
    id: 'corebump.fixture.chip8',
    coreId: 'corebump.chip8',
    name: 'fixture.ch8',
    label: 'bundled chip-8 fixture (sprite, arrow/wasd or 4/6/2/8)',
    bytes: FIXTURE_ROM_BYTES,
  },
  {
    id: 'corebump.fixture.gameboy',
    coreId: 'corebump.gameboy',
    name: 'fixture.gb',
    label: 'bundled game boy fixture (banking, sprite, tone; arrows + x/z)',
    bytes: GAMEBOY_FIXTURE_ROM_BYTES,
  },
  {
    id: 'corebump.fixture.gameboy-color',
    coreId: 'corebump.gameboy-color',
    name: 'fixture.gbc',
    label: 'bundled game boy color fixture (palettes, attributes, double speed, hdma, mbc5; arrows + x/z)',
    bytes: GAMEBOY_COLOR_FIXTURE_ROM_BYTES,
  },
  {
    id: 'corebump.fixture.nes',
    coreId: 'corebump.nes',
    name: 'fixture.nes',
    label: 'bundled nes fixture (background, sprite, tone, battery ram; arrows + x/z)',
    bytes: NES_FIXTURE_ROM_BYTES,
  },
  {
    id: 'corebump.fixture.snes',
    coreId: 'corebump.snes',
    name: 'fixture.sfc',
    label: 'bundled snes fixture (mode 1 scene, sprite, dsp tone, battery sram; arrows + x/z/c/v)',
    bytes: SNES_FIXTURE_ROM_BYTES,
  },
  {
    id: 'corebump.fixture.gba',
    coreId: 'corebump.gba',
    name: 'fixture.gba',
    label: 'bundled gba fixture (arm + thumb, mode 0 scene, sprite, psg + direct sound, sram; arrows + x/z/q/e)',
    bytes: GBA_FIXTURE_ROM_BYTES,
  },
];

// bundled library: hand-authored fixtures plus the rights-clean
// homebrew + test rom pack (pack/homebrew-pack.json carries
// provenance, licenses, and named exclusions). the picker is data;
// every entry names its core.
export const BUNDLED_LIBRARY = [...BUNDLED_FIXTURES, ...HOMEBREW_PACK];

export const SHELL_SAVE_LATEST_KEY = 'corebump.save.latest';

export function shellSaveKey(romHash) {
  return `corebump.save.${romHash}`;
}

export function shellPersistentKey(romHash) {
  return `corebump.persistent.${romHash}`;
}

// persistent-storage handshake, shell side: bytes live in storage
// namespaced by rom hash, separate from session saves, so a fresh
// load of the same cartridge picks up its cartridge ram.
export function savePersistentBytes(storage, romHash, bytes) {
  storage.setItem(shellPersistentKey(romHash), bytesToBase64(bytes));
}

export function loadPersistentBytes(storage, romHash, expectedLength) {
  if (!storage || expectedLength === 0) return null;
  const text = storage.getItem(shellPersistentKey(romHash));
  if (!text) return null;
  try {
    const bytes = base64ToBytes(text);
    return bytes.length === expectedLength ? bytes : null;
  } catch {
    return null;
  }
}

export function saveSessionToStorage(storage, {
  romBytes, romName, snapshot, session, coreId, persistent,
}) {
  const record = {
    version: 2,
    coreId: coreId ?? session.header.coreId,
    romName: romName ?? 'rom',
    romHash: session.header.romHash,
    romBase64: bytesToBase64(romBytes),
    snapshot,
    session,
    persistent: persistent?.present
      ? {
        present: true,
        battery: Boolean(persistent.battery),
        bytesBase64: bytesToBase64(persistent.bytes),
      }
      : { present: false },
  };
  storage.setItem(shellSaveKey(record.romHash), JSON.stringify(record));
  storage.setItem(SHELL_SAVE_LATEST_KEY, record.romHash);
  if (record.persistent.present) {
    savePersistentBytes(storage, record.romHash, persistent.bytes);
  }
  return record;
}

export function loadSessionFromStorage(storage) {
  const romHash = storage.getItem(SHELL_SAVE_LATEST_KEY);
  if (!romHash) return null;
  const text = storage.getItem(shellSaveKey(romHash));
  if (!text) return null;
  const record = JSON.parse(text);
  if ((record.version !== 1 && record.version !== 2)
    || typeof record.romBase64 !== 'string' || !record.snapshot || !record.session) {
    throw new Error('saved session record is malformed');
  }
  return {
    ...record,
    coreId: record.coreId ?? record.session.header.coreId,
    romBytes: base64ToBytes(record.romBase64),
    persistentBytes: record.persistent?.present
      ? base64ToBytes(record.persistent.bytesBase64)
      : null,
  };
}

export function clearSavedSession(storage) {
  const romHash = storage.getItem(SHELL_SAVE_LATEST_KEY);
  if (romHash) storage.removeItem(shellSaveKey(romHash));
  storage.removeItem(SHELL_SAVE_LATEST_KEY);
}

// devtools skin (oz 2027-01-01 20:51): functional panels, not one
// text input. style node travels with the panel into every anchor
// and the undocked window. shape+label everywhere, never color
// alone (protanomaly); touch targets >= 2.4rem on coarse pointers.
const DEVTOOLS_STYLE_TEXT = `
.corebump-devtools { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; line-height: 1.45; box-sizing: border-box; min-width: min(19rem, 100%); }
.corebump-devtools *, .corebump-devtools *::before, .corebump-devtools *::after { box-sizing: border-box; }
.corebump-devtools-anchors, .corebump-devtools-actions, .corebump-repl-input-row { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: center; }
.corebump-devtools-anchors button, .corebump-devtools-actions button { flex: 0 1 auto; }
.corebump-console-input { flex: 1 1 12rem; min-width: min(10rem, 100%); }
.corebump-devtools-heading { margin: 0.2rem 0; font-size: 1rem; letter-spacing: 0.02em; }
.corebump-devtools-status { position: sticky; top: 0; z-index: 3; background: rgba(16,20,24,0.97); margin: 0.2rem 0 0.5rem; padding: 0.35rem 0.5rem; border: 1px solid currentColor; border-left-width: 4px; overflow-wrap: anywhere; }
.corebump-devtools-tabs { display: flex; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: thin; position: sticky; top: 2.2rem; z-index: 2; background: rgba(16,20,24,0.97); padding: 0.35rem 0; border-bottom: 1px solid currentColor; }
.corebump-devtools-tabs button, .corebump-devtools-anchors button, .corebump-chip { min-height: 2.2rem; padding: 0.3rem 0.55rem; border: 1px solid currentColor; background: transparent; color: inherit; font: inherit; }
.corebump-devtools-tabs button[aria-selected="true"] { border-width: 2px; text-decoration: underline; text-underline-offset: 3px; }
.corebump-devtools button:focus-visible, .corebump-devtools input:focus-visible, .corebump-devtools summary:focus-visible { outline: 3px solid currentColor; outline-offset: 2px; }
.corebump-console-panel { border: 1px solid currentColor; margin: 0.5rem 0; padding: 0.35rem 0.5rem; }
.corebump-console-panel > summary { cursor: pointer; font-weight: 700; padding: 0.25rem 0; }
.corebump-devtools-rows { list-style: none; margin: 0.35rem 0; padding: 0; max-height: 16rem; overflow: auto; }
.corebump-devtools-rows > li { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: baseline; padding: 0.3rem 0; border-top: 1px dashed rgba(232,240,232,0.35); overflow-wrap: anywhere; }
.corebump-devtools-group { font-weight: 700; border-top: 2px solid currentColor !important; }
.corebump-row-chip { flex: 1 1 14rem; text-align: left; min-height: 2.2rem; border: 1px solid currentColor; background: transparent; color: inherit; font: inherit; overflow-wrap: anywhere; }
.corebump-row-run { min-height: 2.2rem; border: 2px solid currentColor; background: transparent; color: inherit; font: inherit; font-weight: 700; }
.corebump-devtools-search { width: 100%; min-height: 2.4rem; font: inherit; padding: 0.35rem 0.5rem; margin: 0.35rem 0; }
.corebump-repl-entries { max-height: 18rem; overflow: auto; background: #0b0e11; border: 1px solid currentColor; padding: 0.5rem; }
.corebump-repl-entry { padding: 0.35rem 0; border-top: 1px dashed rgba(232,240,232,0.3); overflow-wrap: anywhere; white-space: pre-wrap; }
.corebump-repl-entry:first-child { border-top: 0; }
.corebump-repl-entry-input { font-weight: 700; }
.corebump-repl-entry-error { border-left: 4px solid currentColor; padding-left: 0.5rem; }
.corebump-inspect { margin: 0.3rem 0 0.3rem 0.8rem; }
.corebump-inspect summary { cursor: pointer; }
.corebump-inspect-rows { list-style: none; margin: 0.2rem 0; padding-left: 0.8rem; border-left: 1px dashed rgba(232,240,232,0.4); }
.corebump-completion-bar { display: flex; flex-wrap: wrap; gap: 0.35rem; margin: 0.35rem 0; }
.corebump-completion-bar:empty { display: none; }
.corebump-repl-input-row { position: sticky; bottom: 0; background: rgba(16,20,24,0.97); padding: 0.35rem 0; }
.corebump-console-input { min-height: 2.6rem; font: inherit; padding: 0.35rem 0.5rem; }
.corebump-repl-prompt { font-weight: 700; }
.corebump-devtools-resize { flex: 0 0 auto; display: flex; align-items: center; justify-content: center; gap: 0.4rem; background: rgba(232,240,232,0.14); color: inherit; font: inherit; font-size: 0.8rem; touch-action: none; user-select: none; -webkit-user-select: none; }
.corebump-devtools-resize-horizontal { min-height: 1.75rem; cursor: ns-resize; border-bottom: 2px dashed currentColor; }
.corebump-devtools-resize-vertical { min-width: 1.75rem; cursor: ew-resize; writing-mode: vertical-rl; }
.corebump-devtools-resize-right { border-right: 2px dashed currentColor; }
.corebump-devtools-resize-left { border-left: 2px dashed currentColor; }
.corebump-devtools-resize:focus-visible { outline: 3px solid currentColor; outline-offset: -3px; }
.corebump-devtools-resize[data-dragging="true"] { background: rgba(232,240,232,0.32); }
@media (pointer: coarse) {
  .corebump-devtools-tabs button, .corebump-devtools-anchors button, .corebump-chip,
  .corebump-row-chip, .corebump-row-run { min-height: 2.75rem; }
  .corebump-devtools { font-size: 0.92rem; }
  .corebump-devtools-resize-horizontal { min-height: 2.75rem; }
  .corebump-devtools-resize-vertical { min-width: 2.75rem; }
}
`;

// auto-resume on open yields to an explicit /play/<id> rom url:
// the url names a fresh load, and a stale saved snapshot (for
// example a black-screen state) must not mask the fresh boot.
export function shouldAutoResumeOnOpen({ explicitRomUrl, hasSavedSession }) {
  return !explicitRomUrl && Boolean(hasSavedSession);
}

function shellElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function createShell(root, options = {}) {
  const storage = options.storage
    ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const profile = options.profile ?? DEFAULT_ASSEMBLY_PROFILE;

  let descriptor = CORE_REGISTRY[0];
  let runtime = null;
  let toolSession = null;
  let devConsole = null;
  const fileLogEntries = [];
  let romBytes = null;
  let romName = null;
  let running = false;
  const keyboardPressed = new Set();
  const touchPressed = new Set();
  let audioContext = null;
  let nextAudioTime = 0;
  let lastSavedSnapshot = null;
  // play surface (oz 2027-01-01): minimal fullscreen default,
  // cockpit toggleable overlay, per-game skin saved-default only,
  // transparent touch overlay, configurable positions.
  let playPrefs = loadPlayPrefs(storage);
  // speed/keyboard (oz 2027-01-01): rate session-only resets to 1
  // on load; mappings + audio mode persist.
  let speedInputPrefs = loadSpeedInputPrefs(storage);
  const speedSession = createSpeedSession({ audioMode: speedInputPrefs.audioMode });
  const currentKeyboard = () => effectiveKeyboard({
    descriptorKeyboard: descriptor.controls.keyboard,
    prefs: speedInputPrefs,
    systemId: descriptor.id,
  });
  const touchOverlayVisible = () => resolveTouchOverlayVisible({
    prefs: playPrefs,
    coarsePointer: Boolean(window.matchMedia?.('(pointer: coarse)')?.matches),
  });
  let sessionSkin = null;
  let sessionLayoutOverrides = null;
  let editingLayout = false;
  let saveDirty = false;
  let cockpitFps = null;
  let cockpitFrameMs = null;
  let cockpitUpdatedAt = 0;
  let cockpitHashAt = 0;
  let cockpitHash = null;
  // perf headroom (oz 2027-01-01 battery-throttled sluggishness):
  // rendering is skippable, simulation + audio never are. stage
  // offscreen (browsing library below) skips canvas work; on
  // battery / sustained over-budget quanta, render every other
  // quantum, labeled in cockpit as perf mode.
  let stageVisible = true;
  // scrolling (oz 2027-01-01 scroll-end interrupt): while page
  // scrolls and briefly after, canvas render yields to scroll
  // layout/paint; sim+audio never yield. passive listener only
  // stamps a deadline — no layout reads, no dom work per event.
  let scrollingUntil = 0;
  let onBattery = false;
  let renderSkip = 1;
  let quantaSinceRender = 0;
  let lastRenderAt = 0;
  const backgroundGate = createBackgroundGate();
  // rom urls (oz 2027-01-01): load navigates /play/<hash12>,
  // paste/refresh autoloads. injectable for tests.
  const navLocation = options.location ?? globalThis.location ?? null;
  const navHistory = options.history ?? globalThis.history ?? null;
  let suppressRomUrlPush = false;
  function pushRomUrl(hash) {
    if (suppressRomUrlPush || !navLocation || !navHistory?.pushState) return;
    if (!/^https?:$/.test(navLocation.protocol ?? '')) return;
    const path = romPlayPath(hash);
    if (navLocation.pathname === path) return;
    navHistory.pushState({ romUrl: path }, '', path + (navLocation.search ?? ''));
  }

  root.textContent = '';
  const title = shellElement('h1', null, 'corebump');
  const subtitle = shellElement('p', 'corebump-subtitle');
  const canvas = shellElement('canvas', 'corebump-canvas');
  const stage = shellElement('div', 'corebump-stage');
  // stage is click-to-focus with a labeled indicator (shape + text,
  // never color alone). capture depends on this focus (oz
  // 2027-01-01): focused keys go to the game, unfocused to the page.
  // badge lives outside the stage, never over the canvas.
  stage.tabIndex = 0;
  stage.setAttribute('role', 'application');
  stage.setAttribute('aria-label', 'game stage — click to focus keyboard controls');
  stage.dataset.keyboardFocus = 'unfocused';
  const focusBadge = shellElement(
    'div', 'corebump-focus-badge', '⌨ click stage to focus keyboard',
  );
  function refreshFocusBadge() {
    const focused = stage.dataset.keyboardFocus === 'focused';
    focusBadge.textContent = focused
      ? '⌨ keyboard focused — keys go to the game'
      : '⌨ click stage to focus keyboard — keys go to the page';
  }
  const touchOverlay = shellElement('div', 'corebump-touch-overlay');
  touchOverlay.style.display = 'none'; // refresh decides; no desktop flash
  const cockpit = shellElement('div', 'corebump-cockpit');
  cockpit.style.display = 'none';
  const cockpitList = shellElement('ul', 'corebump-cockpit-rows');
  const cockpitActions = shellElement('div', 'corebump-cockpit-actions');
  const cockpitStepButton = shellElement('button', null, '⏭ step');
  const cockpitRewindButton = shellElement('button', null, '⏪ rewind 60q');
  const cockpitStateButton = shellElement('button', null, '⬢ state');
  cockpitActions.append(cockpitStepButton, cockpitRewindButton, cockpitStateButton);
  cockpit.append(cockpitList, cockpitActions);
  stage.append(canvas, touchOverlay, cockpit);
  stage.addEventListener('focus', () => {
    stage.dataset.keyboardFocus = 'focused';
    refreshFocusBadge();
  });
  stage.addEventListener('blur', () => {
    stage.dataset.keyboardFocus = 'unfocused';
    keyboardPressed.clear();
    refreshFocusBadge();
  });
  stage.addEventListener('pointerdown', (event) => {
    // clicks on controls inside the stage (touch keys, cockpit
    // buttons, console drawer) keep their own focus behavior.
    if (event.target?.closest?.('button, input, select, textarea, a, [contenteditable]')) return;
    stage.focus({ preventScroll: true });
  });
  const playBar = shellElement('div', 'corebump-controls corebump-play-bar');
  const fullscreenButton = shellElement('button', null, '⛶ fullscreen');
  const cockpitButton = shellElement('button', null, '▭ cockpit');
  const skinPicker = shellElement('select', 'corebump-skin-picker');
  for (const skin of PLAY_SKINS) {
    const option = shellElement('option', null, skin.label);
    option.value = skin.id;
    skinPicker.append(option);
  }
  const touchOverlayButton = shellElement('button', null, '✋ touch controls');
  const editLayoutButton = shellElement('button', null, '✥ move touch controls');
  const resetLayoutButton = shellElement('button', null, 'reset layout');
  const saveGameDefaultButton = shellElement('button', null, 'save skin+layout as default for this game');
  const clearGameDefaultButton = shellElement('button', null, 'clear this game\'s saved default');
  const playSurfaceNote = shellElement('span', 'corebump-hint');
  playBar.append(fullscreenButton, cockpitButton, touchOverlayButton, skinPicker, editLayoutButton, resetLayoutButton, saveGameDefaultButton, clearGameDefaultButton, playSurfaceNote);
  const status = shellElement(
    'p',
    'corebump-status',
    `drag a ${CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions).join(' or ')} rom in, or load a bundled fixture, homebrew game, or test rom. a .zip containing a rom works too.`,
  );
  const controls = shellElement('div', 'corebump-controls');
  const fileInput = shellElement('input');
  fileInput.type = 'file';
  fileInput.accept = [...CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions), '.zip'].join(',');
  const fixturePicker = shellElement('select', 'corebump-fixture-picker');
  for (const fixture of BUNDLED_LIBRARY) {
    const option = shellElement('option', null, fixture.label);
    option.value = fixture.id;
    fixturePicker.append(option);
  }
  const fixtureButton = shellElement('button', null, 'load bundled rom');
  const zipPicker = shellElement('select', 'corebump-zip-picker');
  zipPicker.style.display = 'none';
  const zipButton = shellElement('button', null, 'load rom from zip');
  zipButton.style.display = 'none';
  let zipCandidates = [];
  const pauseButton = shellElement('button', null, 'pause');
  const stepButton = shellElement('button', null, 'step one quantum');
  const rewindButton = shellElement('button', null, '⏪ rewind 60q');
  const speedPicker = shellElement('select', 'corebump-speed-picker');
  speedPicker.setAttribute('aria-label', 'speed rate (session only, resets to 1x on load)');
  for (const rate of SPEED_RATES) {
    const option = shellElement('option', null, `${rate}× speed`);
    option.value = String(rate);
    if (rate === 1) option.selected = true;
    speedPicker.append(option);
  }
  const holdFastForwardButton = shellElement('button', null, '⏩ hold fast-forward');
  const toggleFastForwardButton = shellElement('button', null, '⏩ fast-forward toggle');
  const saveButton = shellElement('button', null, 'save to local storage');
  const resumeButton = shellElement('button', null, 'resume saved session');
  const clearButton = shellElement('button', null, 'clear saved session');
  const analyzeButton = shellElement('button', null, 'analyze loaded rom');
  const consoleDrawerButton = shellElement('button', null, 'console drawer');
  consoleDrawerButton.setAttribute('aria-expanded', 'false');
  controls.append(fileInput, fixturePicker, fixtureButton, zipPicker, zipButton, pauseButton, stepButton, rewindButton, speedPicker, holdFastForwardButton, toggleFastForwardButton, saveButton, resumeButton, clearButton, analyzeButton, consoleDrawerButton);

  // library panel (oz steering 2027-01-01): point corebump at a
  // local directory to fill the library; all three mockup views
  // kept (poster grid default, dense catalog, spine shelf),
  // sectioned by system, one system at a time. custody: imported
  // rom bytes stay references unless the store-bytes box is
  // explicitly checked (see src/dir-library.js).
  const libraryPanel = shellElement('section', 'corebump-panel corebump-library');
  libraryPanel.append(shellElement('h2', null, 'library'));
  const libraryControls = shellElement('div', 'corebump-controls');
  const dirButton = shellElement('button', null, directoryPickerAvailable()
    ? 'import rom directory…'
    : 'import rom directory… (fallback picker)');
  const dirFallbackInput = shellElement('input');
  dirFallbackInput.type = 'file';
  dirFallbackInput.setAttribute('webkitdirectory', '');
  dirFallbackInput.style.display = 'none';
  const dirCancelButton = shellElement('button', null, 'cancel scan');
  dirCancelButton.style.display = 'none';
  const storeBytesLabel = shellElement('label', null, ' store rom bytes in this browser (default: reference only, re-pick after reopen)');
  const storeBytesBox = shellElement('input');
  storeBytesBox.type = 'checkbox';
  storeBytesLabel.prepend(storeBytesBox);
  const libraryProgress = shellElement('p', 'corebump-hint', 'bundled roms below; import a directory to add yours.');
  const libraryViewBar = shellElement('div', 'corebump-controls');
  const librarySystemBar = shellElement('div', 'corebump-controls');
  const libraryList = shellElement('div', 'corebump-library-list');
  const libraryRefused = shellElement('ul', 'corebump-library-refused');
  libraryControls.append(dirButton, dirFallbackInput, dirCancelButton, storeBytesLabel);
  libraryPanel.append(libraryControls, libraryProgress, libraryViewBar, librarySystemBar, libraryList, libraryRefused);
  let libraryView = 'poster';
  let libraryShowAll = false;
  let librarySystem = null;
  let importedEntries = [];
  let serverEntries = [];
  let serverAbsentReason = 'server library not checked yet';
  let importedBytes = new Map();
  let scanSignal = null;
  if (storage) {
    try {
      const restored = loadLibraryFromStorage(storage);
      importedEntries = restored.entries;
      importedBytes = restored.bytesByHash;
    } catch {
      importedEntries = [];
    }
  }
  const keyboardHint = shellElement('p', 'corebump-hint');
  const touchGrid = touchOverlay; // overlay lives on the stage now

  const accuracyPanel = shellElement('section', 'corebump-panel');
  const atlasPanel = shellElement('section', 'corebump-panel corebump-atlas-panel');
  atlasPanel.append(shellElement('h2', null, '◎ inspection atlas'));
  const atlasStatus = shellElement('p', 'corebump-devtools-status', '○ no atlas pack loaded yet.');
  const atlasLive = shellElement('ul', 'corebump-devtools-rows');
  const atlasSaved = shellElement('p', 'corebump-hint', 'snapshot values: none saved yet this visit. tap a row or ✎ poke… to open its poke in the repl with the value selected — edit it, enter runs it; result proof shows before/after, atlas value after quanta shows if the game overwrote it. promote the poke in watch.');
  atlasPanel.append(atlasStatus, atlasLive, atlasSaved);

  // static analyzer panel: structured report for the loaded rom
  // (identity/structure/code incl. xref + call graphs/strings/
  // unknowns), same json the runner bridge carries to an llm.
  const analyzerPanel = shellElement('section', 'corebump-panel corebump-analyzer');
  analyzerPanel.append(shellElement('h2', null, '⌕ static analyzer (rom report)'));
  const analyzerStatus = shellElement('p', 'corebump-devtools-status', '○ no report yet — analyze the loaded rom, or drop one in play.');
  const analyzerActions = shellElement('div', 'corebump-controls corebump-devtools-actions');
  const analyzerRunButton = shellElement('button', null, '⌕ analyze loaded rom');
  analyzerRunButton.type = 'button';
  const analyzerDownloadButton = shellElement('button', null, '⇩ download report');
  analyzerDownloadButton.type = 'button';
  analyzerActions.append(analyzerRunButton, analyzerDownloadButton);
  analyzerPanel.append(analyzerStatus, analyzerActions);
  const analyzerOutput = shellElement(
    'pre', 'corebump-console-output',
    `load a rom and press "analyze loaded rom". v1 covers ${ANALYZER_CORE_IDS.join(', ')}.`,
  );
  analyzerPanel.append(analyzerOutput);

  const assemblyPanel = shellElement('section', 'corebump-panel');
  assemblyPanel.append(shellElement(
    'h2',
    null,
    `default assembly profile ${profile.id} v${profile.version}`,
  ));
  const assemblyList = shellElement('ul');
  for (const component of profile.components) {
    assemblyList.append(shellElement(
      'li',
      null,
      `${component.id} (${component.kind} v${component.version}) permissions: ${component.permissions.join(', ') || 'none'}`,
    ));
  }
  assemblyPanel.append(assemblyList);

  // devtools (oz 2027-01-01): all anchors switchable, one
  // session node moved not copied. bottom drawer default desktop,
  // right/left inspector, undocked standalone window, full tab,
  // phone bottom sheet registry-first (tap chips, minimal
  // typing, repl a tab away). anchor/height/width/tab/sheet
  // remembered in local storage. tabs console/registry/watch/
  // trace/atlas/analyzer; breakpoint raises it; poke rows carry
  // inline promote. game keeps running in every anchor (only a
  // hidden document pauses).
  const phoneNow = () => isPhoneDevtools({
    width: window.innerWidth ?? 1024,
    coarsePointer: Boolean(window.matchMedia?.('(pointer: coarse)')?.matches),
  });
  const consoleSurfaceState = createConsoleSurfaceState(loadDevtoolsPrefs(storage));
  consoleSurfaceState.setPhone(phoneNow());
  if (consoleSurfaceState.phone) consoleSurfaceState.setTab('registry');
  const tabBar = shellElement('nav', 'corebump-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'corebump views');
  const playTabButton = shellElement('button', null, '▶ play');
  playTabButton.setAttribute('role', 'tab');
  const consoleTabButton = shellElement('button', null, '⌘ console');
  consoleTabButton.setAttribute('role', 'tab');
  tabBar.append(playTabButton, consoleTabButton);
  tabBar.style.display = 'flex';
  tabBar.style.gap = '0.5rem';
  tabBar.style.margin = '0.75rem 0';

  const playView = shellElement('div', 'corebump-view corebump-play-view');
  const consoleView = shellElement('div', 'corebump-view corebump-console-view');
  consoleView.style.display = 'none';

  // each host is handle + scroll body: the panel edge itself is
  // the resize handle (oz 2027-01-01 21:12), generous on touch,
  // pointer-captured so the drag cannot lose the element when
  // the panel resizes under the pointer. no size slider.
  function devtoolsHost(className, styles, placement, orientation) {
    const host = shellElement('div', className);
    Object.assign(host.style, {
      background: 'rgba(16, 20, 24, 0.96)', color: '#e8f0e8',
      zIndex: '6', display: 'none',
      flexDirection: orientation === 'horizontal' ? 'column' : 'row',
    }, styles);
    const handle = shellElement('div',
      `corebump-devtools-resize corebump-devtools-resize-${orientation} corebump-devtools-resize-${placement}`,
      orientation === 'horizontal' ? '⇕ drag edge to resize' : '⇔ drag edge to resize');
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', orientation === 'horizontal' ? 'horizontal' : 'vertical');
    handle.setAttribute('aria-label', `resize devtools (${placement} edge, drag or arrow keys)`);
    handle.dataset.placement = placement;
    const body = shellElement('div', 'corebump-devtools-host-body');
    Object.assign(body.style, { overflow: 'auto', padding: '0.5rem', flex: '1 1 auto', minHeight: '0', minWidth: '0' });
    // handle sits on the edge facing the game: top for
    // drawer/sheet, left for right anchor, right for left anchor.
    if (placement === 'left') host.append(body, handle);
    else host.append(handle, body);
    return { host, body, handle };
  }
  const drawerParts = devtoolsHost('corebump-console-drawer', {
    position: 'absolute', left: '0', right: '0', bottom: '0', borderTop: '2px solid #e8f0e8',
    minHeight: 'min(15rem, 100%)', maxHeight: '100%',
  }, 'drawer', 'horizontal');
  const drawerHost = drawerParts.host;
  stage.append(drawerHost);
  const rightParts = devtoolsHost('corebump-devtools-right', {
    position: 'fixed', top: '0', right: '0', bottom: '0', borderLeft: '2px solid #e8f0e8',
    minWidth: 'min(30rem, 92vw)', maxWidth: '92vw',
  }, 'right', 'vertical');
  const rightHost = rightParts.host;
  const leftParts = devtoolsHost('corebump-devtools-left', {
    position: 'fixed', top: '0', left: '0', bottom: '0', borderRight: '2px solid #e8f0e8',
    minWidth: 'min(30rem, 92vw)', maxWidth: '92vw',
  }, 'left', 'vertical');
  const leftHost = leftParts.host;
  const sheetParts = devtoolsHost('corebump-devtools-sheet', {
    position: 'fixed', left: '0', right: '0', bottom: '0',
    borderTop: '2px solid #e8f0e8', borderRadius: '14px 14px 0 0',
    minHeight: 'min(14rem, 92dvh)', maxHeight: '92dvh',
  }, 'sheet', 'horizontal');
  const sheetHost = sheetParts.host;
  root.append(rightHost, leftHost, sheetHost);
  const devtoolsHostBodies = {
    drawer: drawerParts.body, right: rightParts.body,
    left: leftParts.body, sheet: sheetParts.body,
  };

  const consolePanel = shellElement('section', 'corebump-panel corebump-console corebump-devtools');
  const devtoolsStyle = shellElement('style', null, DEVTOOLS_STYLE_TEXT);
  const consoleHeading = shellElement('h2', 'corebump-devtools-heading', 'devtools');
  const devtoolsStatus = shellElement('p', 'corebump-devtools-status', '○ no rom loaded — load one in play, panels light up here.');
  const anchorBar = shellElement('div', 'corebump-controls corebump-devtools-anchors');
  anchorBar.setAttribute('role', 'group');
  anchorBar.setAttribute('aria-label', 'devtools anchor');
  const anchorButtons = {};
  for (const [anchor, label] of [['bottom', '⬇ bottom'], ['right', '➡ right'], ['left', '⬅ left'], ['undocked', '⧉ undock']]) {
    const button = shellElement('button', null, label);
    button.type = 'button';
    button.dataset.anchor = anchor;
    button.addEventListener('click', () => { consoleSurfaceState.setAnchor(anchor); renderConsolePlacement(); });
    anchorButtons[anchor] = button;
    anchorBar.append(button);
  }
  const sheetButton = shellElement('button', null, '⇕ sheet size');
  sheetButton.type = 'button';
  sheetButton.addEventListener('click', () => { consoleSurfaceState.cycleSheet(); renderConsolePlacement(); });
  const consoleCloseDrawer = shellElement('button', null, '✕ close');
  consoleCloseDrawer.type = 'button';
  anchorBar.append(sheetButton, consoleCloseDrawer);

  const devtoolsTabBar = shellElement('nav', 'corebump-devtools-tabs');
  devtoolsTabBar.setAttribute('role', 'tablist');
  devtoolsTabBar.setAttribute('aria-label', 'devtools tabs');
  devtoolsTabBar.style.display = 'flex';
  devtoolsTabBar.style.flexWrap = 'nowrap';
  devtoolsTabBar.style.overflowX = 'auto';
  devtoolsTabBar.style.gap = '0.35rem';
  const devtoolsTabButtons = {};
  const devtoolsTabCounts = {};
  const tabLabels = {
    atlas: '◎ atlas', console: '>_ console', watch: '◉ watch', spectate: '◐ spectate', machine: '▦ machine',
    registry: '⌘ registry', trace: '≡ trace', analyzer: '⌕ analyzer',
  };
  for (const tab of DEVTOOLS_TABS) {
    const button = shellElement('button', null, tabLabels[tab]);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.dataset.tab = tab;
    button.draggable = true;
    button.title = 'drag to reorder tabs';
    button.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('text/plain', tab);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    button.addEventListener('dragover', (event) => event.preventDefault());
    button.addEventListener('drop', (event) => {
      event.preventDefault();
      const dragged = event.dataTransfer?.getData('text/plain');
      if (dragged && dragged !== tab) {
        consoleSurfaceState.reorderTab(dragged, tab);
        renderConsolePlacement();
      }
    });
    button.addEventListener('click', () => {
      consoleSurfaceState.setTab(tab);
      if (tab === 'spectate') refreshSpectator({ renew: true });
      renderConsolePlacement(tab === 'console');
    });
    devtoolsTabButtons[tab] = button;
    devtoolsTabBar.append(button);
  }

  const devtoolsOverflowButton = shellElement('button', 'corebump-devtools-overflow', '» more tabs');
  devtoolsOverflowButton.type = 'button';
  devtoolsOverflowButton.setAttribute('aria-label', 'overflow tabs menu');
  devtoolsOverflowButton.style.display = 'none';
  devtoolsTabBar.append(devtoolsOverflowButton);
  const devtoolsOverflowMenu = shellElement('div', 'corebump-devtools-overflow-menu');
  devtoolsOverflowMenu.style.display = 'none';
  devtoolsOverflowButton.addEventListener('click', () => {
    devtoolsOverflowMenu.style.display = devtoolsOverflowMenu.style.display === 'none' ? 'flex' : 'none';
  });
  const consoleOutput = shellElement('div', 'corebump-console-output corebump-repl-entries');
  consoleOutput.setAttribute('role', 'log');
  consoleOutput.setAttribute('aria-label', 'console output');
  const quickActions = shellElement('div', 'corebump-controls corebump-devtools-actions');
  quickActions.setAttribute('aria-label', 'repl quick actions, no typing needed');
  for (const [label, snippet] of [
    ['▶ resume', 'machine.resume()'], ['⏭ step', 'machine.step({})'], ['⚑ checkpoint', "machine.checkpoint('before-stupid')"], ['⏪ rewind checkpoint', "machine.rewind('before-stupid')"], ['🎮 press', "machine.press('up', 3)"],
    ['◉ state', 'machine.state'], ['# hash', 'machine.hash'],
    ['≡ trace', 'machine.trace()'], ['■ break q+600', "breakpoint(pred.session('quantum').gte(machine.quantum + 600))"],
  ]) {
    const button = shellElement('button', 'corebump-chip', label);
    button.type = 'button';
    button.title = `run: ${snippet}`;
    button.addEventListener('click', () => runConsoleSnippet(snippet));
    quickActions.append(button);
  }
  const consoleInputRow = shellElement('div', 'corebump-controls corebump-repl-input-row');
  const promptMark = shellElement('span', 'corebump-repl-prompt', '>_');
  promptMark.setAttribute('aria-hidden', 'true');
  const consoleInput = shellElement('input', 'corebump-console-input');
  consoleInput.type = 'text';
  consoleInput.placeholder = "machine.state · tab completes · ↑ history · define('x-big', 'x big', pred.machine('registers[0]').gt(30))";
  consoleInput.setAttribute('aria-label', 'console repl input');
  // autocorrect is the enemy of code (oz 2027-01-01): off, all of it
  consoleInput.setAttribute('autocorrect', 'off');
  consoleInput.setAttribute('autocapitalize', 'none');
  consoleInput.setAttribute('autocomplete', 'off');
  consoleInput.setAttribute('spellcheck', 'false');
  consoleInput.setAttribute('enterkeyhint', 'go');
  const consoleRun = shellElement('button', null, '▶ run');
  const consoleExport = shellElement('button', null, '⇩ export predicate module');
  const consoleLogs = shellElement('button', null, '⇩ log.file entries');
  const consoleClear = shellElement('button', null, '⌫ clear output');
  consoleClear.type = 'button';
  consoleClear.addEventListener('click', () => { consoleOutput.textContent = ''; appendConsoleEntry('hint', 'output cleared. registry chips and quick actions need no typing.'); });
  consoleInputRow.append(promptMark, consoleInput, consoleRun, consoleExport, consoleLogs, consoleClear);
  const completionBar = shellElement('div', 'corebump-completion-bar');
  completionBar.setAttribute('aria-label', 'repl completions');
  const consolePane = shellElement('div', 'corebump-devtools-pane-console');
  consolePane.append(quickActions, consoleOutput, completionBar, consoleInputRow);

  const consolePanelsHost = shellElement('div', 'corebump-console-panels');
  const panelSections = {};
  for (const [key, label] of [
    ['summary', '▦ session'], ['watch', '◉ watch'], ['breakpoints', '■ breakpoints'], ['pokes', '✎ poke → promote'],
    ['actions', '⚡ actions'], ['trace', '≡ trace'], ['registry', '⌘ registry'],
  ]) {
    const details = shellElement('details', `corebump-console-panel corebump-console-panel-${key}`);
    details.open = true;
    const summary = shellElement('summary', null, `${label} (0)`);
    const list = shellElement('ul', `corebump-devtools-rows corebump-console-${key}`);
    details.append(summary, list);
    panelSections[key] = { details, summary, list, label };
  }
  const registryPane = shellElement('div', 'corebump-devtools-pane-registry');
  const registrySearch = shellElement('input', 'corebump-devtools-search');
  registrySearch.type = 'search';
  registrySearch.placeholder = 'filter registry — hook, condition, action, binding…';
  registrySearch.setAttribute('aria-label', 'filter registry');
  for (const [attr, value] of [['autocorrect', 'off'], ['autocapitalize', 'none'], ['autocomplete', 'off'], ['spellcheck', 'false']]) registrySearch.setAttribute(attr, value);
  registrySearch.addEventListener('input', () => renderConsolePanels());
  registryPane.append(
    shellElement('p', 'corebump-hint', 'registry-first on phone: tap a chip to load it into the repl, tap ▶ to run it — no typing needed. grouped by kind, filter above.'),
    registrySearch,
    panelSections.registry.details, panelSections.actions.details,
  );
  const watchPane = shellElement('div', 'corebump-devtools-pane-watch');
  watchPane.append(panelSections.summary.details, panelSections.watch.details, panelSections.breakpoints.details, panelSections.pokes.details);
  const tracePane = shellElement('div', 'corebump-devtools-pane-trace');
  const traceFilterBar = shellElement('div', 'corebump-controls corebump-devtools-actions');
  traceFilterBar.setAttribute('aria-label', 'trace source filter');
  let traceSourceFilter = 'all';
  const traceFilterButtons = {};
  for (const [source, label] of [['all', '≡ all'], ['runtime', '▦ runtime'], ['tool', '⌘ tool'], ['binding-fired', '⛓ binding-fired'], ['poke', '✎ poke']]) {
    const button = shellElement('button', 'corebump-chip', label);
    button.type = 'button';
    button.dataset.traceSource = source;
    button.addEventListener('click', () => { traceSourceFilter = source; renderConsolePanels(); });
    traceFilterButtons[source] = button;
    traceFilterBar.append(button);
  }
  const traceSearch = shellElement('input', 'corebump-devtools-search');
  traceSearch.type = 'search';
  traceSearch.placeholder = 'filter trace text…';
  traceSearch.setAttribute('aria-label', 'filter trace');
  for (const [attr, value] of [['autocorrect', 'off'], ['autocapitalize', 'none'], ['autocomplete', 'off'], ['spellcheck', 'false']]) traceSearch.setAttribute(attr, value);
  traceSearch.addEventListener('input', () => renderConsolePanels());
  tracePane.append(traceFilterBar, traceSearch, panelSections.trace.details);
  const atlasPane = shellElement('div', 'corebump-devtools-pane-atlas');
  atlasPane.append(atlasPanel);
  const machinePane = shellElement('div', 'corebump-devtools-pane-machine');
  const machineSection = shellElement('details', 'corebump-console-panel corebump-console-panel-machine');
  machineSection.open = true;
  const machineSummary = shellElement('summary', null, '▦ machine (0)');
  const machineList = shellElement('ul', 'corebump-devtools-rows corebump-console-machine');
  machineSection.append(machineSummary, machineList);
  machinePane.append(machineSection);
  const analyzerPane = shellElement('div', 'corebump-devtools-pane-analyzer');
  analyzerPane.append(analyzerPanel);

  // spectator view: auth identity/scopes + hub state, gated controls.
  const spectatePane = shellElement('div', 'corebump-devtools-pane-spectate');
  const spectateIdentity = shellElement('p', 'corebump-hint', '○ not signed in');
  const spectateState = shellElement('pre', 'corebump-spectator-state');
  spectateState.style.maxHeight = '16rem'; spectateState.style.overflow = 'auto';
  spectateState.style.whiteSpace = 'pre-wrap'; spectateState.style.wordBreak = 'break-word';
  const spectateInput = shellElement('input', 'corebump-devtools-search');
  spectateInput.type = 'text';
  spectateInput.setAttribute('enterkeyhint', 'send');
  spectateInput.placeholder = 'feedback / steer / branch charter…';
  spectateInput.setAttribute('aria-label', 'spectator feedback or branch charter');
  for (const [a,v] of [['autocorrect','off'],['autocapitalize','none'],['autocomplete','off'],['spellcheck','false']]) spectateInput.setAttribute(a,v);
  const spectateButtons = {};
  const spectateRow = shellElement('div', 'corebump-controls corebump-devtools-actions');
  for (const [action,label] of [['start','▶ hand controller to reactive machine'],['stop','■ take controller back'],['refresh','↻ refresh session'],['login','◆ sign in'],['feedback','✎ send feedback'],['branch','⑂ branch'],['spawn','⚙ spawn llm'],['abstain','⏸ abstain on violation'],['override','▶ override violation']]) {
    const b = shellElement('button','corebump-chip',label); b.type='button'; b.dataset.spectateAction=action;
    spectateButtons[action]=b; spectateRow.append(b);
  }
  const spectateStatus = shellElement('p','corebump-hint','');
  const spectateRaw = shellElement('details', 'corebump-hint');
  const spectateRawSummary = shellElement('summary', '', '▸ raw state (debug)');
  const spectateRawBody = shellElement('pre', 'corebump-spectator-state');
  spectateRawBody.style.whiteSpace = 'pre-wrap'; spectateRawBody.style.wordBreak = 'break-word';
  spectateRaw.append(spectateRawSummary, spectateRawBody);
  const spectateChips = shellElement('div', 'corebump-controls corebump-spectate-chips');
  spectateChips.style.position = 'sticky'; spectateChips.style.top = '0';
  spectatePane.append(spectateIdentity, spectateChips, spectateState, spectateRaw, spectateInput, spectateRow, spectateStatus);
  let spectatorSession = null, spectatorSync = null, spectatorError = null;
  const libbetEntry = HOMEBREW_PACK.find((e) => e.id === 'corebump.pack.libbet') ?? HOMEBREW_PACK[0];
  // session binds to rom actually loaded at hand-over, never a
  // baked-in example game (oz saw libbet while playing other rom).
  const observableSession = createObservableSession({ runId: 'observe-current' });
  function bindObservableGame() {
    if (runtime) observableSession.setGame({
      title: romName ?? 'current rom', romHash: runtime.romHash ?? null,
    });
  }
  const spectatorHub = observableSession.hub;
  let observeTimer = null;
  let inputSource = 'human'; // human | reactive — named, reversible
  function stopObserving() {
    if (observeTimer) { clearInterval(observeTimer); observeTimer = null; }
    inputSource = 'human';
    keyboardPressed.clear(); touchPressed.clear();
    spectateStatus.textContent = '■ controller returned to human (input source: human); session state retained';
  }
  let operatorBusy = false, operatorSteps = 0;
  // fresh local snapshot every tick: steps/log advance in view
  // even when auth join is unavailable; stale sync froze steps.
  function localSpectatorSync() {
    spectatorSync = {
      ...(spectatorSync ?? {}),
      state: observableSession.state(),
      logTail: spectatorHub.run.ordered().slice(-30),
      humanPresent: spectatorHub.humanPresent(),
    };
    return spectatorSync;
  }
  async function callLlmOperator(charter = null) {
    if (operatorBusy) return null;
    if (!spectatorSession?.authenticated) {
      spectateStatus.textContent = '✕ llm operator not called: you are not signed in on this surface. sign in, then hand controller to reactive machine again. machine waits with neutral inputs meanwhile.';
      renderSpectate();
      return null;
    }
    operatorBusy = true;
    try {
      const steer = observableSession.takeSteer();
      const r = await fetch('/api/reactive/operator', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          payload: observableSession.operatorPayload(charter ? 'ask' : 'checkpoint'),
          steer, charter,
        }),
      });
      const decision = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(decision.detail ?? decision.error ?? `operator http ${r.status}`);
      observableSession.setOperatorStatus({ configured: true, route: decision.route, model: decision.model });
      const applied = observableSession.applyOperatorActions(decision.actions, {
        quantum: runtime?.quantumIndex?.() ?? 0, humanMs: Date.now(),
      });
      spectateStatus.textContent = `◆ llm operator via 343 harness (${decision.model}): ${applied.join(', ') || 'no actions'}${decision.steerActedOn ? ' · steer acted on' : ''}`;
      return decision;
    } catch (e) {
      spectateStatus.textContent = `✕ llm operator unavailable: ${e.message} (machine waits, labeled)`;
      return null;
    } finally { operatorBusy = false; renderSpectate(); }
  }
  function startObserving() {
    if (!runtime) {
      spectateStatus.textContent = '✕ no rom loaded: load the rom you are using first, then hand controller to reactive machine';
      return;
    }
    bindObservableGame();
    inputSource = 'reactive';
    keyboardPressed.clear(); touchPressed.clear();
    if (observeTimer) {
      spectateStatus.textContent = `▶ reactive machine already driving · ${observableSession.operatorLabel} · steps ${observableSession.stepCount}`;
      return;
    }
    spectateStatus.textContent = `▶ input source: reactive machine (human controller disconnected) · ${observableSession.operatorLabel}`;
    void callLlmOperator('explore the current rom: author hooks with complete output contract (tag, plain statement, effect, evidence, thinking), a procedure, and hypotheses from what you can observe');
    observeTimer = setInterval(() => {
      observableSession.step({
        quantum: runtime?.quantumIndex?.() ?? null,
        humanMs: Date.now(),
      });
      if (spectatorSession?.authenticated) {
        try { spectatorSync = spectatorHub.join(spectatorSession.principal); } catch { localSpectatorSync(); }
      } else localSpectatorSync();
      operatorSteps += 1;
      if (operatorSteps % 15 === 0) void callLlmOperator();
      renderSpectate();
    }, 1000);
  }
  function renderSpectate() {
    const view = spectatorViewState({ session: spectatorSession, sync: spectatorSync, error: spectatorError });
    spectateIdentity.textContent = `${view.identityLabel} · ${view.humanLabel}`;
    spectateChips.replaceChildren(...(view.pinnedChips ?? []).map((chip) => {
      const d = shellElement('details', 'corebump-chip');
      d.append(shellElement('summary', '', chip.label),
        shellElement('pre', 'corebump-hint', chip.detail.join('\n') || 'none yet'));
      return d;
    }));
    // autoscroll log tail into view unless reader scrolled up;
    // returning to bottom resumes following.
    const followLog = spectateState.scrollHeight - spectateState.scrollTop
      - spectateState.clientHeight < 48;
    spectateState.textContent = [...view.stateRows,
      ...view.controls.map((c)=>`${c.mark} ${c.label}: ${c.reason} (${c.scope})`),
      `log tail (bounded ${view.logBound}):`,
      ...view.logTail.map((e)=>`${e.kind ?? 'event'}: ${e.label ?? ''}${e.repeat > 1 ? ` ×${e.repeat}` : ''}`)].join('\n');
    if (followLog) spectateState.scrollTop = spectateState.scrollHeight;
    spectateRawBody.textContent = view.rawState ?? 'no run state';
    for (const c of view.controls) {
      const b = spectateButtons[c.action]; if (!b) continue;
      b.disabled = !c.enabled; b.title = c.reason;
      b.textContent = `${c.mark} ${c.label.replace(/^\S+ /,'')}`;
    }
    spectateButtons.login.style.display = view.authenticated ? 'none' : '';
    const awaiting = spectatorSync?.state?.awaitingHuman;
    const blocked = spectatorSync?.state?.blockedHooks?.length;
    spectateButtons.abstain.disabled = !awaiting;
    spectateButtons.abstain.title = awaiting ? 'discard held trigger, resume machine' : 'no violation awaiting decision';
    spectateButtons.override.disabled = !(awaiting || blocked);
    spectateButtons.override.title = awaiting || blocked ? 'run held trigger / unblock hooks, resume machine' : 'no violation to override';
    if (view.error) spectateStatus.textContent = `✕ ${view.error}`;
    return view;
  }
  // no-refresh auth (oz 2027-01-02): identity swaps in place.
  // silent renew = hidden iframe, authorize prompt=none, callback
  // postMessages back; sign-in = popup, same callback, closes
  // itself. parent trusts a message only from its own origin,
  // the exact window it opened, and the state it generated.
  // popup blocked = same-tab fallback with the rom session
  // persisted first and restored on return. rom/runtime/reactive
  // session are never torn down by any of this.
  let authRenewTimer = null;
  let authAttempt = null;
  let lastSilentLoginRequiredAt = 0;
  const authHttp = () => /^https?:$/.test(window.location.protocol);
  const makeAuthState = () => newAuthState(
    (n) => window.crypto.getRandomValues(new Uint8Array(n)),
  );
  function scheduleAuthRenew() {
    if (authRenewTimer) { clearTimeout(authRenewTimer); authRenewTimer = null; }
    const delay = authRenewDelayMs(spectatorSession?.principal?.expiresAt);
    if (delay !== null) {
      authRenewTimer = setTimeout(() => { void silentRenewAuth('expiry'); }, delay);
    }
  }
  function applyAuthSession(session) {
    spectatorSession = session; spectatorError = null;
    if (session?.authenticated) {
      try { spectatorSync = spectatorHub.join(session.principal); }
      catch (e) { spectatorError = e; localSpectatorSync(); }
    } else localSpectatorSync();
    scheduleAuthRenew();
    renderSpectate();
  }
  async function fetchAuthSession() {
    const r = await fetch('/auth/session', { credentials: 'same-origin' });
    return r.json();
  }
  function awaitAuthMessage({ state, source, timeoutMs = 20000 }) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMessage);
        resolve({ authenticated: false, error: 'auth-timeout' });
      }, timeoutMs);
      function onMessage(event) {
        const payload = validateAuthMessage(event, {
          origin: window.location.origin, source, state,
        });
        if (!payload) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(payload);
      }
      window.addEventListener('message', onMessage);
    });
  }
  async function applyAuthResult(result) {
    if (result.authenticated) {
      // confirm the host cookie landed; message principal is the
      // fallback if the session read races the cookie.
      const session = await fetchAuthSession().catch(() => null);
      applyAuthSession(session?.authenticated
        ? session : { authenticated: true, principal: result.principal });
      spectateStatus.textContent = '✓ signed in — identity updated in place, no refresh, rom untouched';
      return true;
    }
    if (result.error === 'login_required') {
      applyAuthSession({ authenticated: false });
      spectateStatus.textContent = '○ sign-in needed: tap ◆ sign in — popup, no page refresh, rom keeps running';
    } else if (result.error === 'auth-timeout') {
      spectateStatus.textContent = '✕ silent sign-in check timed out; tap ◆ sign in to use the popup';
    } else {
      spectateStatus.textContent = `✕ sign-in did not complete (${result.error}); rom untouched`;
    }
    renderSpectate();
    return false;
  }
  function silentRenewAuth(reason = 'check') {
    if (!authHttp()) return Promise.resolve(null);
    if (authAttempt) return authAttempt;
    // a fresh login_required answer stands for two minutes on
    // ambient checks; explicit spectate/expiry checks always run.
    if ((reason === 'visibility' || reason === 'boot')
      && Date.now() - lastSilentLoginRequiredAt < 2 * 60 * 1000) {
      return Promise.resolve({ authenticated: false, error: 'login_required' });
    }
    const state = makeAuthState();
    const frame = shellElement('iframe', 'corebump-auth-renew');
    frame.title = 'silent sign-in renewal';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.display = 'none';
    frame.src = authLoginPath('silent', state);
    document.body.append(frame);
    authAttempt = (async () => {
      try {
        const result = await awaitAuthMessage({ state, source: frame.contentWindow });
        if (result.error === 'login_required') lastSilentLoginRequiredAt = Date.now();
        await applyAuthResult(result);
        return result;
      } finally {
        frame.remove();
        authAttempt = null;
      }
    })();
    return authAttempt;
  }
  function fallbackSameTabSignIn() {
    // popup blocked: persist rom + snapshot first, remember where
    // we were, then the classic same-tab flow. callback lands on
    // /?auth=ok, auto-resume restores the saved session; if the
    // save could not persist, the remembered rom url reloads it.
    let persisted = false;
    try { persisted = Boolean(runtime && romBytes && save()); } catch { persisted = false; }
    try {
      window.sessionStorage.setItem(
        'corebump.auth.return',
        window.location.pathname + window.location.search,
      );
    } catch { /* marker absent: auto-resume still applies */ }
    spectateStatus.textContent = persisted
      ? 'popup blocked — rom session saved, sign-in continues in this tab and restores it'
      : 'popup blocked — sign-in continues in this tab and returns to this rom';
    window.location.href = authLoginPath('redirect', makeAuthState());
  }
  async function signInNoRefresh() {
    if (!authHttp()) { fallbackSameTabSignIn(); return; }
    const state = makeAuthState();
    const popup = window.open(
      authLoginPath('popup', state), 'corebump-sign-in',
      'popup,width=520,height=720',
    );
    if (!popup) { fallbackSameTabSignIn(); return; }
    spectateStatus.textContent = '◆ sign-in popup open — rom keeps running here';
    const closed = new Promise((resolve) => {
      const poll = setInterval(() => {
        if (popup.closed) {
          clearInterval(poll);
          resolve({ authenticated: false, error: 'popup-closed' });
        }
      }, 500);
    });
    const result = await Promise.race([
      awaitAuthMessage({ state, source: popup, timeoutMs: 5 * 60 * 1000 }),
      closed,
    ]);
    if (result.error === 'popup-closed') {
      spectateStatus.textContent = '○ sign-in popup closed before finishing; tap ◆ sign in to retry';
      renderSpectate();
      return;
    }
    await applyAuthResult(result);
  }
  function restoreAuthReturn() {
    try {
      const marker = window.sessionStorage.getItem('corebump.auth.return');
      const auth = new URLSearchParams(window.location.search).get('auth');
      if (!marker || auth !== 'ok') return;
      window.sessionStorage.removeItem('corebump.auth.return');
      if (runtime) {
        spectateStatus.textContent = '✓ signed in — rom session restored';
      } else if (!resume() && marker !== window.location.pathname + window.location.search) {
        window.location.assign(marker);
      }
    } catch { /* marker unreadable: auto-resume already ran */ }
  }
  async function refreshSpectator({ renew = false, reason = 'before-spectate' } = {}) {
    try {
      const op = await fetch('/api/reactive/operator', { credentials: 'same-origin' });
      if (op.ok) observableSession.setOperatorStatus(await op.json());
    } catch { /* status absent: stub label stays, named */ }
    try {
      const session = await fetchAuthSession();
      if (renew && authHttp() && authNeedsRenew(session)) {
        const result = await silentRenewAuth(reason);
        if (result?.authenticated) return;
        applyAuthSession(await fetchAuthSession().catch(() => session));
        return;
      }
      applyAuthSession(session);
    } catch (e) {
      spectatorError = new Error(`auth session unavailable: ${e.message}`);
      renderSpectate();
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', () => {
      if (!document.hidden) void refreshSpectator({ renew: true, reason: 'visibility' });
    });
  }
  spectateButtons.start.addEventListener('click', async () => { await refreshSpectator({ renew: true }); startObserving(); });
  spectateButtons.stop.addEventListener('click', stopObserving);
  spectateButtons.refresh.addEventListener('click', () => refreshSpectator({ renew: true }));
  spectateButtons.abstain.addEventListener('click', () => {
    const r = observableSession.humanDecideViolation('abstain');
    spectateStatus.textContent = r.decided
      ? '⏸ abstained: held trigger discarded, machine resumed'
      : `✕ ${r.reason}`;
    localSpectatorSync(); renderSpectate();
  });
  spectateButtons.override.addEventListener('click', () => {
    const r = observableSession.humanDecideViolation('override', spectateInput.value.trim() || null);
    spectateStatus.textContent = r.decided
      ? '▶ override: held trigger ran / hooks unblocked, machine resumed'
      : `✕ ${r.reason}`;
    localSpectatorSync(); renderSpectate();
  });
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('observe') === '1') {
    refreshSpectator({ renew: true }).then(() => {
      if (!runtime && libbetEntry) loadRomBytes(libbetEntry.bytes, libbetEntry.name, libbetEntry.coreId);
      startObserving();
    });
  }
  spectateButtons.login.addEventListener('click', () => { void signInNoRefresh(); });
  function sendSpectateFeedback() {
    try {
      spectatorHub.steer(spectatorSession.principal, spectateInput.value);
      spectateInput.value = '';
      observableSession.step({ quantum: runtime?.quantumIndex?.() ?? null, humanMs: Date.now() });
      spectateStatus.textContent='✓ feedback queued as human steer, asking llm operator';
      void callLlmOperator();
    } catch(e){ spectateStatus.textContent=`✕ ${e.message}`; }
    renderSpectate();
  }
  spectateButtons.feedback.addEventListener('click', sendSpectateFeedback);
  attachEnterSubmit(spectateInput, sendSpectateFeedback);
  spectateButtons.branch.addEventListener('click', () => {
    try { const b=spectatorHub.branch(spectatorSession.principal,{charter:spectateInput.value}); spectateStatus.textContent=`✓ ${b.branchId} created, evidence-only return`; }
    catch(e){ spectateStatus.textContent=`✕ ${e.message}`; } renderSpectate();
  });
  spectateButtons.spawn.addEventListener('click', async () => {
    try { const d = await callLlmOperator(spectateInput.value || 'explore'); if (d) spectateStatus.textContent=`✓ llm operator verdict via 343 harness: ${d.actions.verdict ?? d.actions.thinking ?? 'actions applied'}`; }
    catch(e){ spectateStatus.textContent=`✕ ${e.message}`; } renderSpectate();
  });
  renderSpectate();
  const devtoolsPanes = {
    atlas: atlasPane, console: consolePane, watch: watchPane, machine: machinePane,
    registry: registryPane, trace: tracePane, analyzer: analyzerPane, spectate: spectatePane,
  };
  consolePanel.append(devtoolsStyle, consoleHeading, devtoolsStatus, anchorBar, devtoolsTabBar, devtoolsOverflowMenu, ...DEVTOOLS_TABS.map((tab) => devtoolsPanes[tab]));
  appendConsoleEntry('hint', 'load a rom, then tap registry chips or quick actions — typing optional. try machine.quantum · machine.state (expandable) · breakpoint(pred.session(\'quantum\').gte(600))');
  const consoleTabNote = shellElement(
    'p', 'corebump-hint',
    'full devtools tab: same session as every anchor. the game keeps running here; a hidden browser tab pauses it.',
  );
  consoleView.append(consoleTabNote);

  const hiddenConsoleHost = shellElement('div');
  hiddenConsoleHost.style.display = 'none';
  hiddenConsoleHost.append(consolePanel);

  // settings: keyboard remapping + audio at speed. scope global
  // or this system; override inherits unset actions from global.
  const settingsPanel = shellElement('section', 'corebump-panel corebump-settings');
  settingsPanel.append(shellElement('h2', null, '⚙ settings — keyboard + speed'));
  const settingsControls = shellElement('div', 'corebump-controls');
  const remapScopePicker = shellElement('select', 'corebump-remap-scope');
  for (const [value, label] of [['global', 'global bindings'], ['system', 'this system only']]) {
    const option = shellElement('option', null, label);
    option.value = value;
    remapScopePicker.append(option);
  }
  const audioModePicker = shellElement('select', 'corebump-audio-mode');
  audioModePicker.setAttribute('aria-label', 'audio at speed mode');
  for (const mode of AUDIO_AT_SPEED_MODES) {
    const option = shellElement('option', null, `audio at speed: ${mode}${mode === 'pitch' ? ' (default, slow-motion stretches)' : ''}`);
    option.value = mode;
    if (mode === speedSession.audioMode) option.selected = true;
    audioModePicker.append(option);
  }
  const resetBindingsButton = shellElement('button', null, 'reset bindings for scope');
  settingsControls.append(remapScopePicker, audioModePicker, resetBindingsButton);
  const settingsNote = shellElement('p', 'corebump-hint',
    'speed rate is session-only and resets to 1× on load. remap uses physical key positions; devtools keys (backquote, F8, F10, escape) stay reserved. gamepad remapping waits until it can be confirmed with hardware.');
  const bindingList = shellElement('ul', 'corebump-binding-list');
  settingsPanel.append(settingsControls, settingsNote, bindingList);
  let captureBindingAction = null;
  let pendingConflict = null;
  function renderBindings() {
    bindingList.textContent = '';
    const scope = remapScopePicker.value;
    for (const row of bindingRows({
      descriptorKeyboard: descriptor.controls.keyboard,
      prefs: speedInputPrefs, systemId: descriptor.id, scope,
    })) {
      const item = shellElement('li');
      const label = shellElement('span', null,
        `${row.action}: ${row.codes.join(' / ') || 'unbound'}${row.inherited ? ' (inherited)' : ''} `);
      const button = shellElement('button', null,
        captureBindingAction === row.action ? 'press a key…' : 'remap');
      button.type = 'button';
      button.addEventListener('click', () => {
        captureBindingAction = row.action;
        pendingConflict = null;
        renderBindings();
      });
      item.append(label, button);
      if (pendingConflict?.action === row.action) {
        const warn = shellElement('span', null,
          ` ⚠ ${pendingConflict.code} is bound to ${pendingConflict.conflict}. `);
        const swapButton = shellElement('button', null, 'swap');
        swapButton.type = 'button';
        swapButton.addEventListener('click', () => applyBinding(row.action, pendingConflict.code, 'swap'));
        const clearButton = shellElement('button', null, 'clear other');
        clearButton.type = 'button';
        clearButton.addEventListener('click', () => applyBinding(row.action, pendingConflict.code, 'clear'));
        item.append(warn, swapButton, clearButton);
      }
      bindingList.append(item);
    }
  }
  function applyBinding(action, code, resolution = null) {
    const result = assignBinding({
      prefs: speedInputPrefs, scope: remapScopePicker.value,
      systemId: descriptor.id, action, code,
      descriptorKeyboard: descriptor.controls.keyboard, resolution,
    });
    if (!result.ok && result.conflict) {
      pendingConflict = { action, code, conflict: result.conflict };
      setStatus(`key conflict: ${result.reason}`);
      renderBindings();
      return;
    }
    if (!result.ok) {
      setStatus(`remap refused: ${result.reason}`);
      captureBindingAction = null;
      renderBindings();
      return;
    }
    speedInputPrefs = result.prefs;
    saveSpeedInputPrefs(storage, speedInputPrefs);
    captureBindingAction = null;
    pendingConflict = null;
    keyboardPressed.clear();
    setStatus(`bound ${action} to ${code} (${remapScopePicker.value === 'system' ? descriptor.system : 'global'}).`);
    renderBindings();
  }
  remapScopePicker.addEventListener('change', renderBindings);
  resetBindingsButton.addEventListener('click', () => {
    speedInputPrefs = resetBindings({
      prefs: speedInputPrefs, scope: remapScopePicker.value, systemId: descriptor.id,
    });
    saveSpeedInputPrefs(storage, speedInputPrefs);
    keyboardPressed.clear();
    setStatus(`bindings reset for ${remapScopePicker.value === 'system' ? descriptor.system : 'global'} scope.`);
    renderBindings();
  });
  audioModePicker.addEventListener('change', () => {
    speedSession.audioMode = audioModePicker.value;
    speedInputPrefs = { ...speedInputPrefs, audioMode: audioModePicker.value };
    saveSpeedInputPrefs(storage, speedInputPrefs);
    nextAudioTime = 0;
    setStatus(`audio at speed: ${audioModePicker.value}${audioModePicker.value === 'pitch' ? ' (slow-motion stretches)' : ''}.`);
  });
  playView.append(playBar, focusBadge, stage, status, controls, settingsPanel, libraryPanel, keyboardHint, accuracyPanel, assemblyPanel);
  root.append(title, subtitle, tabBar, playView, consoleView, hiddenConsoleHost);

  let undockedWindow = null;
  function placeUndocked() {
    if (undockedWindow && !undockedWindow.closed) {
      if (consolePanel.parentNode !== undockedWindow.document.body) {
        undockedWindow.document.body.append(consolePanel);
      }
      undockedWindow.focus?.();
      return true;
    }
    try {
      const prefs = consoleSurfaceState.prefs;
      undockedWindow = window.open('', 'corebump-devtools', `width=${prefs.undockWidth},height=${prefs.undockHeight}`);
    } catch { undockedWindow = null; }
    if (!undockedWindow) return false;
    const doc = undockedWindow.document;
    doc.title = 'corebump devtools';
    doc.body.style.background = '#101418';
    doc.body.style.color = '#e8f0e8';
    doc.body.style.fontFamily = 'monospace';
    doc.body.append(consolePanel);
    undockedWindow.addEventListener?.('resize', () => {
      consoleSurfaceState.setUndockSize(undockedWindow.innerWidth, undockedWindow.innerHeight);
      saveDevtoolsPrefs(storage, consoleSurfaceState.prefs);
    });
    undockedWindow.addEventListener?.('beforeunload', () => {
      if (consoleSurfaceState.placement === 'undocked') {
        consoleSurfaceState.setAnchor('bottom');
        renderConsolePlacement();
      }
    });
    return true;
  }

  // lightweight size apply for drag resize: host dimensions only.
  // no panel re-render, no state hash, no node moves — the old
  // slider path did all three per input event, which is why the
  // status hash churned faster while dragging (oz 2027-01-01
  // 21:12) and why focus/drag died under the pointer.
  function applyDevtoolsSize() {
    const snap = consoleSurfaceState.snapshot();
    drawerHost.style.height = `${snap.heightPct}%`;
    rightHost.style.width = `${snap.widthPct}vw`;
    leftHost.style.width = `${snap.widthPct}vw`;
    sheetHost.style.height = `${snap.sheetHeightPct}dvh`;
  }

  function renderConsolePlacement(focusInput = false, { panels = true } = {}) {
    consoleSurfaceState.setPhone(phoneNow());
    const snap = consoleSurfaceState.snapshot();
    const { view, drawerOpen, placement } = snap;
    saveDevtoolsPrefs(storage, consoleSurfaceState.prefs);
    playView.style.display = view === 'play' ? '' : 'none';
    consoleView.style.display = view === 'console' ? '' : 'none';
    drawerHost.style.display = placement === 'drawer' ? 'flex' : 'none';
    rightHost.style.display = placement === 'right' ? 'flex' : 'none';
    leftHost.style.display = placement === 'left' ? 'flex' : 'none';
    sheetHost.style.display = placement === 'sheet' ? 'flex' : 'none';
    applyDevtoolsSize();
    sheetButton.style.display = snap.phone ? '' : 'none';
    sheetButton.textContent = `⇕ sheet: ${snap.sheet}`;
    playTabButton.textContent = view === 'play' ? '[▶ play]' : '▶ play';
    consoleTabButton.textContent = view === 'console' ? '[⌘ console]' : '⌘ console';
    playTabButton.setAttribute('aria-selected', String(view === 'play'));
    consoleTabButton.setAttribute('aria-selected', String(view === 'console'));
    consoleDrawerButton.textContent = snap.phone ? '⌘ devtools' : 'console drawer';
    consoleDrawerButton.setAttribute('aria-expanded', String(drawerOpen && view === 'play'));
    for (const anchor of DEVTOOLS_ANCHORS) {
      anchorButtons[anchor].textContent = `${snap.anchor === anchor ? '●' : '○'} ${{ bottom: '⬇ bottom', right: '➡ right', left: '⬅ left', undocked: '⧉ undock' }[anchor]}`;
      anchorButtons[anchor].setAttribute('aria-pressed', String(snap.anchor === anchor));
    }
    const tabWidths = {};
    for (const tab of DEVTOOLS_TABS) tabWidths[tab] = devtoolsTabButtons[tab].offsetWidth || 112;
    const overflow = devtoolsTabOverflow({
      order: snap.tabOrder, active: snap.tab, phone: snap.phone,
      availableWidth: devtoolsTabBar.clientWidth || window.innerWidth || 0, tabWidths,
    });
    for (const tab of snap.tabOrder) devtoolsTabBar.append(devtoolsTabButtons[tab]);
    devtoolsTabBar.append(devtoolsOverflowButton);
    devtoolsOverflowButton.style.display = overflow.menu ? '' : 'none';
    devtoolsOverflowMenu.textContent = '';
    for (const tab of overflow.hidden) {
      const item = shellElement('button', 'corebump-chip', tabLabels[tab]);
      item.type = 'button';
      item.addEventListener('click', () => {
        consoleSurfaceState.setTab(tab);
        devtoolsOverflowMenu.style.display = 'none';
        renderConsolePlacement(tab === 'console');
      });
      devtoolsOverflowMenu.append(item);
    }
    if (!overflow.menu) devtoolsOverflowMenu.style.display = 'none';
    for (const tab of DEVTOOLS_TABS) {
      devtoolsPanes[tab].style.display = snap.tab === tab ? '' : 'none';
      devtoolsTabButtons[tab].style.display = overflow.visible.includes(tab) ? '' : 'none';
      devtoolsTabButtons[tab].textContent = `${snap.tab === tab ? '●' : '○'} ${tabLabels[tab]}${devtoolsTabCounts[tab] !== undefined ? ` (${devtoolsTabCounts[tab]})` : ''}`;
      devtoolsTabButtons[tab].setAttribute('aria-selected', String(snap.tab === tab));
    }
    devtoolsTabButtons[snap.tab]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    consoleHeading.textContent = `devtools — ${placement}${snap.phone && placement === 'sheet' ? ` (${snap.sheet}, registry-first)` : ''} · ${snap.tab}`;
    // move the panel only when the host actually changes:
    // re-appending to the same parent removes + reinserts the
    // node, dropping focus and killing any drag in progress.
    const movePanel = (parent) => {
      if (consolePanel.parentNode !== parent) parent.append(consolePanel);
    };
    if (devtoolsHostBodies[placement]) movePanel(devtoolsHostBodies[placement]);
    else if (placement === 'tab') movePanel(consoleView);
    else if (placement === 'undocked') {
      if (!placeUndocked()) {
        // popup blocked: labeled fallback, never a dead anchor
        consoleSurfaceState.setAnchor('bottom');
        drawerHost.style.display = 'flex';
        movePanel(devtoolsHostBodies.drawer);
        setStatus('undock blocked by the browser popup blocker — devtools docked bottom instead. allow popups and tap ⧉ undock again.');
        return consoleSurfaceState.snapshot();
      }
    } else movePanel(hiddenConsoleHost);
    if (panels && placement !== 'hidden') renderConsolePanels();
    if (focusInput && placement !== 'hidden' && snap.tab === 'console') consoleInput.focus();
    return consoleSurfaceState.snapshot();
  }
  playTabButton.addEventListener('click', () => { consoleSurfaceState.showPlay(); renderConsolePlacement(); });
  consoleTabButton.addEventListener('click', () => { consoleSurfaceState.showConsole(); renderConsolePlacement(true); });
  consoleDrawerButton.addEventListener('click', () => {
    if (consoleSurfaceState.phone && consoleSurfaceState.placement === 'hidden') consoleSurfaceState.setTab('registry');
    consoleSurfaceState.toggleDrawer(); renderConsolePlacement(true);
  });
  consoleCloseDrawer.addEventListener('click', () => { consoleSurfaceState.closeDrawer(); renderConsolePlacement(); });
  window.addEventListener?.('resize', () => {
    // placement/sizes are %-based; a viewport resize only needs
    // the phone-breakpoint check, not a panel + hash re-render.
    if (consoleSurfaceState.placement !== 'hidden') renderConsolePlacement(false, { panels: false });
  });

  // drag-edge resize wiring: pointer capture on the handle keeps
  // move/up flowing to it even as the panel resizes under the
  // pointer; moves apply size only (applyDevtoolsSize), prefs
  // save + panels refresh once on release. arrow keys on the
  // focused handle resize without a pointer.
  for (const parts of [drawerParts, rightParts, leftParts, sheetParts]) {
    const { handle } = parts;
    const placement = handle.dataset.placement;
    const startPctFor = () => {
      const snap = consoleSurfaceState.snapshot();
      if (placement === 'drawer') return snap.heightPct;
      if (placement === 'sheet') return snap.sheetHeightPct;
      return snap.widthPct;
    };
    const applyPct = (pct) => {
      if (pct === null) return;
      if (placement === 'drawer') consoleSurfaceState.setHeightPct(pct);
      else if (placement === 'sheet') consoleSurfaceState.setSheetHeightPct(pct);
      else consoleSurfaceState.setWidthPct(pct);
      applyDevtoolsSize();
      handle.setAttribute('aria-valuenow', String(Math.round(pct)));
    };
    handle.setAttribute('aria-valuemin', '20');
    handle.setAttribute('aria-valuemax', placement === 'sheet' ? '92' : placement === 'drawer' ? '90' : '75');
    let drag = null;
    handle.addEventListener('pointerdown', (event) => {
      drag = {
        pointerId: event.pointerId,
        startPct: startPctFor(),
        startX: event.clientX, startY: event.clientY,
        viewportWidth: window.innerWidth ?? 0,
        viewportHeight: window.innerHeight ?? 0,
        stageHeight: stage.getBoundingClientRect?.().height ?? 0,
      };
      handle.setPointerCapture?.(event.pointerId);
      handle.dataset.dragging = 'true';
      event.preventDefault?.();
    });
    handle.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      applyPct(devtoolsResizePct({
        placement, startPct: drag.startPct,
        startX: drag.startX, startY: drag.startY,
        x: event.clientX, y: event.clientY,
        viewportWidth: drag.viewportWidth,
        viewportHeight: drag.viewportHeight,
        stageHeight: drag.stageHeight,
      }));
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = null;
      handle.dataset.dragging = 'false';
      handle.releasePointerCapture?.(event.pointerId);
      saveDevtoolsPrefs(storage, consoleSurfaceState.prefs);
      renderConsolePanels();
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 10 : 2;
      const grow = { drawer: 'ArrowUp', sheet: 'ArrowUp', right: 'ArrowLeft', left: 'ArrowRight' }[placement];
      const shrink = { drawer: 'ArrowDown', sheet: 'ArrowDown', right: 'ArrowRight', left: 'ArrowLeft' }[placement];
      if (event.key !== grow && event.key !== shrink) return;
      event.preventDefault?.();
      applyPct(startPctFor() + (event.key === grow ? step : -step));
      saveDevtoolsPrefs(storage, consoleSurfaceState.prefs);
    });
  }

  // netplay room lobby (oz steering 2027-01-01): room lobby is the
  // netplay home; open rooms listed, inside a room the stage above
  // renders the game in its current state and participants hold a
  // control surface over it (spectator read-only + delayed; link
  // rooms dual-screen for spectators, own screen + partner toggle
  // for players). social/chat/voice are side channels: this panel
  // declares slots via src/view-hooks.js and renders labeled-empty
  // placeholders until a side channel injects a provider. core
  // ships no chat/voice implementation.
  const viewHooks = options.viewHooks ?? createViewHookRegistry();
  const lobby = new RoomLobby();
  let currentRoomCode = null;
  let currentViewer = null;
  let disposeRoomSlots = null;
  const netplayPanel = shellElement('section', 'corebump-panel corebump-netplay');
  netplayPanel.append(shellElement('h2', null, 'netplay room lobby'));
  const netplayScope = shellElement('p', 'corebump-hint',
    `transport reality: ${lobby.scopeLabel}. peers exchange input frames only; handshake pins named below.`);
  const netplayControls = shellElement('div', 'corebump-controls');
  const roomNameInput = shellElement('input', 'corebump-room-name');
  roomNameInput.type = 'text';
  roomNameInput.placeholder = 'room name';
  const viewerNameInput = shellElement('input', 'corebump-viewer-name');
  viewerNameInput.type = 'text';
  viewerNameInput.placeholder = 'your name';
  viewerNameInput.value = 'oz';
  const roomKindPicker = shellElement('select', 'corebump-room-kind');
  for (const [value, label] of [['shared', 'shared frame (netplay)'], ['link', 'link cable (two screens)']]) {
    const option = shellElement('option', null, label);
    option.value = value;
    roomKindPicker.append(option);
  }
  const mutatorInput = shellElement('input', 'corebump-mutators');
  mutatorInput.type = 'text';
  mutatorInput.placeholder = 'agreed mutators, comma separated (empty = none)';
  const createRoomButton = shellElement('button', null, 'create room from loaded rom');
  const joinRoomButton = shellElement('button', null, 'join selected as player');
  const spectateRoomButton = shellElement('button', null, 'spectate selected');
  const agreeMutatorsButton = shellElement('button', null, 'agree to mutator set');
  const startRoomButton = shellElement('button', null, 'start room');
  const leaveRoomButton = shellElement('button', null, 'leave room');
  const branchButton = shellElement('button', null, 'branch from here (spectator)');
  netplayControls.append(roomNameInput, viewerNameInput, roomKindPicker, mutatorInput,
    createRoomButton, joinRoomButton, spectateRoomButton, agreeMutatorsButton,
    startRoomButton, leaveRoomButton, branchButton);
  const openRoomsList = shellElement('ul', 'corebump-open-rooms');
  const roomDetail = shellElement('div', 'corebump-room-detail');
  const roomPins = shellElement('ul', 'corebump-room-pins');
  const roomParticipants = shellElement('ul', 'corebump-room-participants');
  const partnerToggleLabel = shellElement('label', null, ' show partner screen (link rooms)');
  const partnerToggle = shellElement('input');
  partnerToggle.type = 'checkbox';
  partnerToggleLabel.prepend(partnerToggle);
  partnerToggleLabel.style.display = 'none';
  const partnerScreenNote = shellElement('p', 'corebump-hint',
    'partner screen: second endpoint renders here in a live link session; no link session attached in this page yet.');
  partnerScreenNote.style.display = 'none';
  const slotElements = {};
  const roomSlots = shellElement('div', 'corebump-room-slots');
  for (const state of viewHooks.slotStates('netplay-room')) {
    const slotBox = shellElement('div', `corebump-slot corebump-slot-${state.slot}`);
    slotBox.append(shellElement('h3', null, state.label));
    const slotBody = shellElement('div', 'corebump-slot-body');
    slotBox.append(slotBody);
    slotElements[state.slot] = slotBody;
    roomSlots.append(slotBox);
  }
  roomDetail.append(roomPins, roomParticipants, partnerToggleLabel, partnerScreenNote, roomSlots);
  netplayPanel.append(netplayScope, netplayControls, openRoomsList, roomDetail);

  function currentPins(mutators) {
    if (!runtime) return null;
    const pair = createTransportPair();
    return new NetplaySession({ runtime, transport: pair.a, mutators }).pins();
  }

  function renderNetplayPanel() {
    openRoomsList.textContent = '';
    const open = lobby.openRooms();
    if (!open.length) {
      openRoomsList.append(shellElement('li', null, 'no open rooms — create one from the loaded rom.'));
    }
    for (const summary of open) {
      const item = shellElement('li', null,
        `${summary.code} · ${summary.name} · ${summary.kind} · players ${summary.playerSlots} (${summary.players.join(', ') || 'none'}) · spectators ${summary.spectators} · view ${summary.viewMode}${summary.code === currentRoomCode ? ' · you are here' : ''}`);
      item.dataset.roomCode = summary.code;
      item.addEventListener('click', () => { currentRoomCode = summary.code; renderNetplayPanel(); });
      openRoomsList.append(item);
    }
    roomPins.textContent = '';
    roomParticipants.textContent = '';
    if (disposeRoomSlots) { disposeRoomSlots(); disposeRoomSlots = null; }
    if (!currentRoomCode) {
      for (const row of pinRows(null)) {
        roomPins.append(shellElement('li', null, `${row.label}: ${row.value}`));
      }
      disposeRoomSlots = viewHooks.mount('netplay-room', slotElements, {});
      return;
    }
    const room = lobby.getRoom(currentRoomCode);
    for (const row of pinRows(room.pins)) {
      roomPins.append(shellElement('li', null, `${row.label}: ${row.value}`));
    }
    const agreement = lobby.mutatorAgreement(room.code);
    roomParticipants.append(shellElement('li', null,
      `room ${room.code} (${room.state}) · mutators ${agreement.mutators.join(', ') || 'none'} · agreed ${agreement.agreed.join(', ') || 'nobody'} · pending ${agreement.pending.join(', ') || 'nobody'}`));
    for (const participant of room.participants) {
      roomParticipants.append(shellElement('li', null,
        `${participant.name} · ${participant.role} · control surface ${participant.controlSurface.readOnly ? 'read-only + delayed' : 'writable'} · view ${participant.viewMode}`));
    }
    const viewer = room.participants.find((p) => p.name === currentViewer);
    const view = roomViewMode(room, viewer?.role ?? 'spectator');
    if (view.customLogic) {
      roomParticipants.append(shellElement('li', null, `custom logic: ${view.customLogic}`));
    }
    partnerToggleLabel.style.display = view.partnerToggle ? '' : 'none';
    partnerScreenNote.style.display = view.partnerToggle && partnerToggle.checked ? '' : 'none';
    disposeRoomSlots = viewHooks.mount(
      'netplay-room', slotElements, lobby.slotContext(room.code, currentViewer),
    );
  }

  createRoomButton.addEventListener('click', () => {
    if (!runtime) { setStatus('netplay: load a rom first — a room pins the loaded rom hash and core.'); return; }
    const mutators = mutatorInput.value.split(',').map((v) => v.trim()).filter(Boolean);
    const viewer = viewerNameInput.value.trim() || 'oz';
    const room = lobby.createRoom({
      name: roomNameInput.value.trim() || `${romName ?? 'rom'} room`,
      hostName: viewer,
      kind: roomKindPicker.value,
      pins: currentPins(mutators),
      mutators,
    });
    currentRoomCode = room.code;
    currentViewer = viewer;
    setStatus(`room ${room.code} created (${room.kind}); open rooms list shows it. transport is local/direct in this page; relay is a seam.`);
    renderNetplayPanel();
  });
  function joinSelected(role) {
    if (!currentRoomCode) { setStatus('netplay: select an open room first.'); return; }
    const viewer = viewerNameInput.value.trim() || 'oz';
    try {
      const participant = lobby.joinRoom(currentRoomCode, { name: viewer, role });
      currentViewer = viewer;
      setStatus(`joined ${currentRoomCode} as ${role}; control surface ${participant.controlSurface.readOnly ? 'read-only + delayed' : 'writable'}, view ${participant.viewMode}.`);
    } catch (error) {
      setStatus(`netplay join refused: ${error.message}`);
    }
    renderNetplayPanel();
  }
  joinRoomButton.addEventListener('click', () => joinSelected('player'));
  spectateRoomButton.addEventListener('click', () => joinSelected('spectator'));
  agreeMutatorsButton.addEventListener('click', () => {
    if (!currentRoomCode || !currentViewer) { setStatus('netplay: join a room before agreeing to mutators.'); return; }
    const room = lobby.getRoom(currentRoomCode);
    const agreed = lobby.agreeMutators(currentRoomCode, currentViewer, room.mutators);
    setStatus(agreed
      ? `mutator agreement recorded for ${currentViewer}: ${room.mutators.join(', ') || 'none'}.`
      : 'mutator agreement mismatch.');
    renderNetplayPanel();
  });
  startRoomButton.addEventListener('click', () => {
    if (!currentRoomCode) { setStatus('netplay: no room selected.'); return; }
    try {
      lobby.startRoom(currentRoomCode);
      setStatus(`room ${currentRoomCode} running: stage renders the game in its current state; participants hold their control surfaces over it.`);
    } catch (error) {
      setStatus(`netplay start refused: ${error.message}`);
    }
    renderNetplayPanel();
  });
  leaveRoomButton.addEventListener('click', () => {
    if (currentRoomCode && currentViewer) lobby.leaveRoom(currentRoomCode, currentViewer);
    currentViewer = null;
    renderNetplayPanel();
  });

  branchButton.addEventListener('click', () => {
    // spectator branch-from-here (oz 2027-01-01): drop into the
    // same game at the same point, as a local fork. requires the
    // room rom hash to match your local library; the rom is never
    // transferred from the host. original room session untouched.
    if (!currentRoomCode || !runtime) {
      setStatus('branch: join a room as spectator with the game running first.');
      return;
    }
    const room = lobby.getRoom(currentRoomCode);
    const localLibrary = [
      ...BUNDLED_LIBRARY.map((entry) => ({
        hash: sha256Hex(entry.bytes), name: entry.name, bytes: entry.bytes, coreId: entry.coreId,
      })),
      ...importedEntries.map((entry) => ({
        ...entry, bytes: importedBytes.get(entry.hash) ?? null,
      })),
    ];
    const plan = planSpectatorBranch({
      room,
      snapshot: runtime.snapshot(),
      quantum: runtime.quantumIndex(),
      localLibrary,
      title: romName,
    });
    if (!plan.ok) {
      setStatus(plan.message);
      return;
    }
    loadRomBytes(plan.fork.entry.bytes, plan.fork.title, plan.fork.entry.coreId ?? room.pins?.coreId);
    if (plan.fork.snapshot) runtime.restore(plan.fork.snapshot);
    setStatus(`branched locally from ${room.code} at quantum ${plan.fork.quantum}: your copy of "${plan.fork.title}", hash-matched. original session untouched; this fork is yours.`);
    renderNetplayPanel();
  });
  partnerToggle.addEventListener('change', renderNetplayPanel);
  renderNetplayPanel();

  playView.append(netplayPanel);
  const context2d = canvas.getContext('2d');
  const renderCache = { image: null, width: 0, height: 0 };

  function setStatus(text) {
    status.textContent = text;
  }

  function declaration() {
    return descriptor.declaration();
  }

  function render(frame) {
    const declared = declaration().video;
    const width = frame.video.width ?? declared.width;
    const height = frame.video.height ?? declared.height;
    const { paletteRgb } = declared;
    const display = stablePresentationAspect(declared);
    if (canvas.width !== width || canvas.height !== height
      || renderCache.displayRatio !== display.ratio) {
      canvas.width = width;
      canvas.height = height;
      renderCache.displayRatio = display.ratio;
      canvas.style.aspectRatio = `${display.width} / ${display.height}`;
      // stage scales to available space, aspect preserved: full
      // column width, capped by height so frame + touch overlay
      // stay on screen together (oz 2027-01-01 tiny-stage report).
      // aspect comes from the declared display, never frame pixel
      // dims, so hires/overscan frames cannot resize the stage.
      stage.style.aspectRatio = `${display.width} / ${display.height}`;
      stage.style.width = `min(100%, 900px, calc(78vh * ${display.width} / ${display.height}))`;
      stage.style.setProperty('--corebump-frame-ratio', String(display.ratio));
    }
    if (!renderCache.image || renderCache.width !== width || renderCache.height !== height) {
      renderCache.image = context2d.createImageData(width, height);
      renderCache.width = width;
      renderCache.height = height;
    }
    const image = renderCache.image;
    // uint32 pixel writes (little-endian rgba): one store per
    // pixel instead of four, bgr555 through a precomputed lut.
    // per-pixel closure/destructure cost was phone-visible.
    if (!renderCache.data32 || renderCache.data32.buffer !== image.data.buffer) {
      renderCache.data32 = new Uint32Array(image.data.buffer);
    }
    const data32 = renderCache.data32;
    const pixels = frame.video.pixels;
    const count = width * height;
    if (frame.video.format === 'bgr555-15bit-per-pixel') {
      const lut = bgr555Lut();
      for (let index = 0; index < count; index += 1) {
        data32[index] = lut[pixels[index] & 0x7fff];
      }
    } else if (frame.video.format === 'rgb888') {
      for (let index = 0; index < count; index += 1) {
        const at = index * 3;
        data32[index] = 0xff000000
          | ((pixels[at + 2] ?? 0) << 16)
          | ((pixels[at + 1] ?? 0) << 8)
          | (pixels[at] ?? 0);
      }
    } else {
      for (let index = 0; index < count; index += 1) {
        const shade = pixels[index] ?? 0;
        const rgb = paletteRgb?.[shade];
        data32[index] = rgb
          ? 0xff000000 | (rgb[2] << 16) | (rgb[1] << 8) | rgb[0]
          : 0xff000000 | ((shade * 85) << 16) | ((shade * 85) << 8) | (shade * 85);
      }
    }
    context2d.putImageData(image, 0, 0);
    lastRenderAt = performance.now();
  }

  function blankFrame() {
    const { width, height } = declaration().video;
    return { video: { pixels: new Uint8Array(width * height) } };
  }

  function rebuildAccuracyPanel() {
    const accuracy = declaration().accuracy;
    accuracyPanel.textContent = '';
    accuracyPanel.append(shellElement(
      'h2',
      null,
      `accuracy (${descriptor.system}): derived tier ${accuracy.derivedTier}`,
    ));
    const list = shellElement('ul');
    for (const area of accuracy.areas) {
      list.append(shellElement(
        'li',
        null,
        `${area.id}: ${area.effectiveLabel} — ${area.evidence} plain: ${area.plain.statement}`,
      ));
    }
    list.append(shellElement(
      'li',
      null,
      `playability (separate field): ${accuracy.playability.label} — ${accuracy.playability.evidence}`,
    ));
    accuracyPanel.append(list);
  }

  function currentGameDefault() {
    return runtime?.romHash ? loadGameDefault(storage, runtime.romHash) : null;
  }

  function refreshPlaySurface() {
    const gameDefault = currentGameDefault();
    const skin = resolvePlaySkin({ sessionSkin, gameDefault, prefs: playPrefs });
    const layout = resolvePlayLayout({
      descriptor, storage, gameDefault, sessionOverrides: sessionLayoutOverrides,
    });
    stage.dataset.skin = skin.skin;
    stage.dataset.overlayStyle = layout.style;
    skinPicker.value = skin.skin;
    cockpit.style.display = playPrefs.cockpit ? '' : 'none';
    cockpitButton.textContent = playPrefs.cockpit ? '[▭ cockpit]' : '▭ cockpit';
    const touchVisible = editingLayout || touchOverlayVisible();
    touchOverlay.style.display = touchVisible ? '' : 'none';
    touchOverlayButton.textContent = touchVisible ? '[✋ touch controls]' : '✋ touch controls';
    touchOverlayButton.setAttribute('aria-pressed', String(touchVisible));
    if (!touchVisible) touchPressed.clear();
    editLayoutButton.textContent = editingLayout ? '[✥ moving — drag controls]' : '✥ move touch controls';
    playSurfaceNote.textContent = `skin: ${skin.skin} (${skin.source}) · layout: ${layout.source}${editingLayout ? ' · drag a control, position saves for this system' : ''}`;
    touchOverlay.textContent = '';
    touchPressed.clear();
    for (const control of layout.controls) {
      const button = shellElement(
        'button',
        `corebump-touch-key corebump-touch-${control.shape}`,
        control.label,
      );
      button.type = 'button';
      button.dataset.field = control.field;
      button.style.left = `${control.x}%`;
      button.style.top = `${control.y}%`;
      button.style.width = `${control.size ?? 11}%`;
      button.style.aspectRatio = control.shape === 'pill' ? '2 / 1' : '1 / 1';
      const press = (event) => {
        event.preventDefault();
        if (editingLayout) return;
        ensureAudio();
        touchPressed.add(control.field);
        button.classList.add('corebump-touch-down');
      };
      const release = (event) => {
        event.preventDefault();
        touchPressed.delete(control.field);
        button.classList.remove('corebump-touch-down');
      };
      button.addEventListener('pointerdown', (event) => {
        if (!editingLayout) { press(event); return; }
        event.preventDefault();
        const rect = stage.getBoundingClientRect();
        const move = (moveEvent) => {
          const x = ((moveEvent.clientX - rect.left) / rect.width) * 100;
          const y = ((moveEvent.clientY - rect.top) / rect.height) * 100;
          sessionLayoutOverrides = {
            ...(sessionLayoutOverrides ?? loadLayoutOverrides(storage, descriptor.id)),
            [control.field]: { x, y },
          };
          button.style.left = `${Math.min(96, Math.max(2, x))}%`;
          button.style.top = `${Math.min(96, Math.max(2, y))}%`;
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          if (sessionLayoutOverrides) {
            saveLayoutOverrides(storage, descriptor.id, sessionLayoutOverrides);
          }
          refreshPlaySurface();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
      button.addEventListener('pointerup', release);
      button.addEventListener('pointerleave', release);
      button.addEventListener('pointercancel', release);
      touchOverlay.append(button);
    }
    updateCockpit(true);
  }

  function updateCockpit(force = false) {
    if (!playPrefs.cockpit) return;
    const now = performance.now();
    if (!force && now - cockpitUpdatedAt < 250) return;
    cockpitUpdatedAt = now;
    // stateHash is a full state encode + sha256 (~18ms snes on
    // the vm): at cockpit's 250ms cadence that alone stalls the
    // audio deadline periodically. hash refreshes every 2s.
    if (runtime && now - cockpitHashAt >= 2000) {
      cockpitHashAt = now;
      cockpitHash = runtime.stateHash();
    }
    const rows = cockpitRows({
      running: running && !backgroundGate.backgrounded,
      fps: backgroundGate.backgrounded ? 0 : cockpitFps,
      quantum: runtime?.quantumIndex?.() ?? null,
      stateHash: runtime ? cockpitHash : null,
      audioState: audioContext ? audioContext.state : 'off (starts on input)',
      saveDirty,
      frameMs: cockpitFrameMs,
      budgetMs: 8,
      perfMode: !stageVisible
        ? 'stage offscreen: render skipped, sim+audio full'
        : renderSkip > 1
          ? `${onBattery ? 'battery' : 'over-budget'}: render 1/${renderSkip}, sim+audio full`
          : 'full render',
    });
    cockpitList.textContent = '';
    for (const row of rows) {
      cockpitList.append(shellElement('li', null, `${row.glyph} ${row.label}: ${row.value}`));
    }
  }

  function rebuildTouchGrid() {
    refreshPlaySurface();
  }

  function applyDescriptor(nextDescriptor) {
    descriptor = nextDescriptor;
    keyboardPressed.clear();
    const accuracy = declaration().accuracy;
    subtitle.textContent = `${descriptor.system} core, accuracy tier: ${accuracy.derivedTier} (weakest area wins; per-area labels below). cores in this bundle: ${CORE_REGISTRY.map((entry) => `${entry.system} (${entry.declaration().accuracy.derivedTier})`).join(', ')}.`;
    keyboardHint.textContent = descriptor.controls.hint;
    renderBindings();
    rebuildAccuracyPanel();
    rebuildTouchGrid();
    render(blankFrame());
  }

  // prefill repl without submitting; select trailing numeric value
  // so typing replaces it (atlas poke: edit value, then enter).
  function prefillConsoleSnippet(snippet, { selectValue = false } = {}) {
    consoleInput.value = snippet;
    consoleSurfaceState.setTab('console');
    renderConsolePlacement(true);
    renderCompletions();
    consoleInput.focus?.();
    if (selectValue) {
      const match = /(-?\d+)(\)\s*)$/.exec(snippet);
      if (match && consoleInput.setSelectionRange) {
        const start = snippet.length - match[0].length;
        consoleInput.setSelectionRange(start, start + match[1].length);
      }
    }
  }

  let activeAtlasPack = null;
  let atlasPanelKey = null;
  function updateAtlasPanel() {
    const pack = activeAtlasPack;
    const key = !runtime ? 'none' : null;
    if (key !== null && key === atlasPanelKey) return;
    atlasPanelKey = key;
    atlasLive.textContent = '';
    if (!runtime) {
      atlasStatus.textContent = '○ no rom loaded.';
      atlasLive.append(shellElement('li', null, 'no rom loaded.'));
      return;
    }
    // live diagnostic row (gold black-screen discriminator):
    // cpu advancing or halted, ppu mode, hdma stuck or done,
    // palette 0 black or not, frame black or not. refreshed on
    // the same 30-quantum cadence as the candidate values.
    const diagnostic = runtime.diagnosticSummary?.();
    if (diagnostic) {
      const hex = (value, width) => `0x${value.toString(16).padStart(width, '0')}`;
      const hdma = diagnostic.hdma
        ? `hdma ${diagnostic.hdma.active ? `${diagnostic.hdma.mode} remaining ${diagnostic.hdma.remaining}` : 'idle'} src ${hex(diagnostic.hdma.source, 4)} dst ${hex(diagnostic.hdma.destination, 4)}`
        : 'hdma n/a';
      const palette = diagnostic.bgPalette0
        ? `bgpal0 [${diagnostic.bgPalette0.map((color) => hex(color, 4)).join(' ')}]`
        : 'bgpal0 n/a';
      atlasLive.append(shellElement('li', null,
        `◆ diagnostic q${diagnostic.quantum} pc ${hex(diagnostic.pc, 4)}${diagnostic.halted ? ' halted' : ''}${diagnostic.stopped ? ' stopped' : ''} ie ${hex(diagnostic.ie, 2)} if ${hex(diagnostic.if, 2)} · lcdc ${hex(diagnostic.lcdc, 2)} ly ${diagnostic.ly} dot ${diagnostic.dot} mode ${diagnostic.mode} mode3end ${diagnostic.mode3EndDot} · vbk ${diagnostic.vbk ?? 'n/a'} svbk ${diagnostic.svbk ?? 'n/a'} ${diagnostic.doubleSpeed ? 'double-speed' : 'normal-speed'} · ${hdma} · ${palette} · frame nonblack ${diagnostic.frame.nonblack}/23040 unique ${diagnostic.frame.unique}`));
    }
    if (!pack) {
      atlasStatus.textContent = `○ no atlas data pack for ${descriptor.system} in this bundle; packs cover the chip-8 fixture and pokemon gen 1/2 candidates. runner/analyzer build new packs.`;
      atlasLive.append(shellElement(
        'li',
        null,
        `no atlas data pack for ${descriptor.system} in this bundle yet.`,
      ));
      return;
    }
    const candidate = pack.tier === 'registry';
    atlasStatus.textContent = candidate
      ? `? ${pack.id} v${pack.version} · ${pack.entries.length} unverified candidates (registry tier) · observe + poke verification runs locally; poke throwaway only, never save after`
      : `● ${pack.id} v${pack.version} · ${pack.entries.length} entries · observe+poke via state-schema path`;
    for (const entry of pack.entries) {
      const live = readAtlasEntryLive(runtime, entry);
      const item = shellElement('li');
      const snippet = `machine.pokeAtlas('${entry.id}', ${live.stateSchemaValue})`;
      const status = entry.verification?.status ?? 'bundled';
      const confidence = entry.provenance?.detail?.confidence
        ? ` · ${entry.provenance.detail.confidence} confidence`
        : '';
      const bank = entry.machineBank ? ` bank ${entry.machineBank}` : '';
      const chip = shellElement('button', 'corebump-row-chip',
        `${status === 'unverified' ? '?' : '◎'} ${entry.label}: machine 0x${entry.machineAddress.toString(16)}${bank} = ${live.machineValue} · ${entry.stateSchemaPath} = ${live.stateSchemaValue} · ${status}${confidence}`);
      chip.type = 'button';
      chip.title = `edit poke in repl (not submitted): ${snippet}`;
      chip.addEventListener('click', () => prefillConsoleSnippet(snippet, { selectValue: true }));
      const editButton = shellElement('button', 'corebump-row-run', '✎ poke…');
      editButton.type = 'button';
      editButton.title = 'open poke in repl with value selected — edit, then enter to run';
      editButton.setAttribute('aria-label', `edit poke value for ${entry.label} in repl`);
      editButton.addEventListener('click', () => prefillConsoleSnippet(snippet, { selectValue: true }));
      item.append(chip, editButton);
      atlasLive.append(item);
    }
  }

  // audio scheduling resilience (oz 2027-01-01: unplug throttle /
  // device sample-rate switch tore audio for ~1s). schedule with a
  // cushion ahead of the device clock; on underrun re-prime the
  // cushion instead of firing late buffers back-to-back (tearing);
  // drop audio that is stale beyond the cap rather than playing
  // catch-up; silent frames still advance the timeline.
  // cushion widens under sustained overrun (phone snes): deeper
  // buffer absorbs jitter, reprime gaps get rarer. max-ahead
  // scales with it so the wider cushion is not read as stale.
  const audioCushion = () => audioCushionSeconds({
    frameMs: cockpitFrameMs ?? 0,
    quantumMs: 1000 / (declaration().quantum.hz || 60),
    onBattery,
  });
  function ensureAudio() {
    if (audioContext || typeof AudioContext === 'undefined') return;
    audioContext = new AudioContext();
    nextAudioTime = 0;
    const reprime = () => { nextAudioTime = 0; };
    audioContext.addEventListener?.('statechange', () => {
      if (audioContext.state === 'running') reprime();
    });
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', reprime);
    }
  }

  function playAudio(frame) {
    if (!audioContext || !frame.audio?.samples?.length) return;
    const speedPlan = audioAtSpeedPlan({
      mode: speedSession.audioMode,
      rate: effectiveRate(speedSession),
      quantumIndex: runtime?.quantumIndex?.() ?? 0,
    });
    if (audioContext.state === 'suspended') {
      audioContext.resume?.();
      return;
    }
    const channels = frame.audio.channels ?? 1;
    const frames = Math.floor(frame.audio.samples.length / channels);
    const duration = frames / frame.audio.sampleRate;
    const now = audioContext.currentTime;
    if (nextAudioTime < now + 0.01) {
      // underrun or first frame: re-prime cushion, brief gap over
      // prolonged tearing.
      nextAudioTime = now + audioCushion();
    } else if (nextAudioTime > now + audioCushion() * 2) {
      // stale backlog (throttle recovery): drop, resync to cushion.
      nextAudioTime = now + audioCushion();
      return;
    }
    const buffer = audioContext.createBuffer(channels, frames, frame.audio.sampleRate);
    // declared sample formats convert generically: float samples are
    // already centered; int16-unipolar samples center around half
    // scale so the dc offset does not pin the output.
    const convert = frame.audio.sampleFormat === 'int16-unipolar'
      ? (sample) => (sample / 32767) * 2 - 1
      : frame.audio.sampleFormat === 'int16'
        ? (sample) => sample / 32768
        : (sample) => sample;
    let nonzero = false;
    for (let channel = 0; channel < channels; channel += 1) {
      const data = buffer.getChannelData(channel);
      for (let index = 0; index < frames; index += 1) {
        const sample = frame.audio.samples[index * channels + channel];
        if (sample !== 0) nonzero = true;
        data[index] = convert(sample);
      }
    }
    if (!nonzero || !speedPlan.play) {
      // silent or dropped/muted-at-speed quantum: advance the
      // wall-clock timeline, schedule nothing.
      nextAudioTime += duration * speedPlan.advanceFactor;
      return;
    }
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = speedPlan.playbackRate;
    source.connect(audioContext.destination);
    source.start(nextAudioTime);
    nextAudioTime += duration * speedPlan.advanceFactor;
  }

  function currentInputValues() {
    if (inputSource === 'reactive') {
      // human controller disconnected: keyboard/touch ignored,
      // reactive machine drives inputs on the current rom/session.
      return observableSession.inputValues(
        descriptor.inputManifest.fields, runtime?.quantumIndex?.() ?? 0);
    }
    const values = {};
    for (const field of descriptor.inputManifest.fields) {
      values[field] = keyboardPressed.has(field) || touchPressed.has(field) ? 1 : 0;
    }
    return values;
  }

  function renderPanelRows(key, rows, emptyText) {
    const section = panelSections[key];
    section.summary.textContent = `${section.label} (${rows.length})`;
    // budget before populate: construct at most 120 row nodes,
    // truncation labeled with total (oz freeze on huge panels).
    if (rows.length > 120) {
      rows = [...rows.slice(0, 119), {
        label: '…', detail: `${rows.length - 119} more rows not shown (row budget 120, ${rows.length} total)`,
      }];
    }
    section.list.textContent = '';
    if (!rows.length) {
      section.list.append(shellElement('li', null, emptyText));
      return;
    }
    for (const row of rows) {
      const item = shellElement('li', row.group ? 'corebump-devtools-group' : null);
      if (row.snippet) {
        const button = shellElement('button', 'corebump-row-chip', `${row.label} — ${row.detail}`);
        button.type = 'button';
        button.title = row.prefillOnly
          ? `edit in repl (not submitted): ${row.snippet}`
          : `insert into repl: ${row.snippet}`;
        button.addEventListener('click', () => prefillConsoleSnippet(row.snippet, {
          selectValue: row.selectValue === true,
        }));
        if (row.prefillOnly) {
          // atlas poke: no play button running the current value —
          // ✎ opens the repl prefilled, value selected for editing.
          const editButton = shellElement('button', 'corebump-row-run', '✎ poke…');
          editButton.type = 'button';
          editButton.title = 'open poke in repl with value selected — edit, then enter to run';
          editButton.setAttribute('aria-label', `edit poke value for ${row.label} in repl`);
          editButton.addEventListener('click', () => prefillConsoleSnippet(row.snippet, { selectValue: true }));
          item.append(button, editButton);
        } else {
          const runButton = shellElement('button', 'corebump-row-run', '▶ run');
          runButton.type = 'button';
          runButton.title = `run now: ${row.snippet}`;
          runButton.setAttribute('aria-label', `run ${row.label}`);
          runButton.addEventListener('click', () => runConsoleSnippet(row.snippet));
          item.append(button, runButton);
        }
      } else {
        item.textContent = row.detail ? `${row.label} — ${row.detail}` : row.label;
      }
      section.list.append(item);
    }
  }

  const replHistory = createReplHistory();
  function appendConsoleEntry(kind, text, value) {
    const entry = shellElement('div', `corebump-repl-entry corebump-repl-entry-${kind}`);
    entry.textContent = text;
    if (value !== null && typeof value === 'object') {
      const details = shellElement('details', 'corebump-inspect');
      details.open = true;
      details.append(shellElement('summary', null, '▸ inspect result (expandable tree)'));
      const list = shellElement('ul', 'corebump-inspect-rows');
      for (const row of inspectValue(value)) {
        const item = shellElement('li', null,
          `${'  '.repeat(row.depth)}${row.truncated ? '… ' : row.expandable ? '▸ ' : '· '}${row.label}: ${row.detail} (${row.type})`);
        list.append(item);
      }
      details.append(list);
      entry.append(details);
    }
    consoleOutput.append(entry);
    while (consoleOutput.children && consoleOutput.children.length > 200) {
      consoleOutput.children[0].remove?.();
      if (!consoleOutput.children.length) break;
    }
    if (typeof consoleOutput.scrollTop === 'number') consoleOutput.scrollTop = consoleOutput.scrollHeight ?? 0;
    return entry;
  }
  function runConsoleSnippet(code) {
    if (!devConsole && runtime) renderConsolePanels();
    if (!devConsole) {
      appendConsoleEntry('error', runtime
        ? '✕ devtools session attach failed — see devtools status; reopen devtools to retry.'
        : '✕ no tool session: load a rom first.');
      return null;
    }
    const snippet = String(code ?? '').trim();
    if (!snippet) return null;
    replHistory.push(snippet);
    appendConsoleEntry('input', `>_ ${snippet}`);
    const result = devConsole.evalLine(snippet);
    appendConsoleEntry(result.ok ? 'result' : 'error',
      result.ok ? `= ${result.text}` : `✕ ${result.text}`, result.ok ? result.value : undefined);
    renderConsolePanels({ force: true });
    updateAtlasPanel();
    if (toolSession?.paused) {
      running = false;
      pauseButton.textContent = 'resume';
    }
    return result;
  }
  function renderCompletions() {
    completionBar.textContent = '';
    const candidates = replCompletionCandidates(devConsole?.registryPane() ?? []);
    const { prefix, matches } = completeReplInput(consoleInput.value, candidates);
    for (const match of matches.slice(0, 8)) {
      const chip = shellElement('button', 'corebump-chip', match);
      chip.type = 'button';
      chip.title = `complete to ${match}`;
      chip.addEventListener('click', () => {
        consoleInput.value = prefix + match;
        consoleInput.focus?.();
        renderCompletions();
      });
      completionBar.append(chip);
    }
    return matches;
  }

  // panels refresh on placement change, console eval, session
  // attach, and throttled while visible — never per quantum, so
  // the console cannot starve the picker or the core.
  let lastAtlasQuantum = -Infinity;
  let lastPanelQuantum = -1;
  let lastPanelRenderKey = null;
  let lastPanelSession = null;
  function renderConsolePanels({ force = false } = {}) {
    // session sync: truth comes from the runtime. a loaded rom
    // with a missing/stale tool session (attach failed, previous
    // rom's session) reattaches here instead of claiming no rom
    // while the game runs in play (oz 2027-01-01 21:28).
    const syncAction = devtoolsSessionSyncAction({ runtime, toolSession, devConsole });
    if (syncAction === 'no-rom') {
      for (const key of Object.keys(panelSections)) {
        renderPanelRows(key, [], 'load a rom to open the tool session.');
      }
      devtoolsStatus.textContent = devtoolsStatusText(null);
      return;
    }
    if (syncAction !== 'ok') {
      try {
        attachToolSession({ render: false });
      } catch (error) {
        devtoolsStatus.textContent = `✕ rom loaded (${descriptor.system}) but devtools session attach failed: ${error.message} — game keeps running; reopen devtools to retry.`;
        return;
      }
    }
    // tab switch cache: same session+quantum+filters already
    // rendered — switching console->else->back must not rebuild
    // every panel (oz freeze repopulating). quantum advance or
    // filter change re-renders; eval/attach force via key change
    // or explicit force.
    const renderKey = [toolSession.quantum(), toolSession.bindings.size,
      toolSession.bindingFires, traceSourceFilter, traceSearch.value,
      registrySearch.value].join('|');
    if (!force && renderKey === lastPanelRenderKey
      && lastPanelSession === toolSession) return;
    lastPanelRenderKey = renderKey;
    lastPanelSession = toolSession;
    // one state hash per panel render, shared watch + status:
    // it is a full state encode + sha256, never per-event work.
    // status lands before row rendering so a panel-row failure
    // can never leave a stale no-rom claim on screen.
    const stateHash = toolSession.runtime.stateHash();
    devtoolsStatus.textContent = devtoolsStatusText(toolSession, {
      system: descriptor.system, stateHash, mediaHash: runtime.romHash,
      atlasHeadline: toolSession.atlasPack ? `${toolSession.atlasPack.id} ${toolSession.atlasPack.entries.length} entries` : '',
    });
    lastPanelQuantum = toolSession.quantum();
    let panels;
    try {
      panels = consolePanels(toolSession, { stateHash });
    } catch (error) {
      devtoolsStatus.textContent += ` · ✕ panel rows failed: ${error.message}`;
      return;
    }
    renderPanelRows('summary', panels.summary, 'no session.');
    renderPanelRows('watch', panels.watch, 'nothing watched yet.');
    machineList.textContent = '';
    for (const row of panels.machine.slice(0, 120)) {
      const item = shellElement('li', row.group ? 'corebump-devtools-group' : null);
      item.textContent = row.group ? row.label : `${row.label} — ${row.detail}`;
      machineList.append(item);
    }
    machineSummary.textContent = `▦ machine (${panels.machine.length})`;
    renderPanelRows('breakpoints', panels.breakpoints, 'no breakpoints. try: breakpoint(pred.session(\'quantum\').gte(600))');
    renderPanelRows('actions', panels.actions, 'no actions bound. registry chips below insert bind dsl.');
    renderPanelRows('pokes', panels.pokes, 'no pokes yet — poke from watch/atlas, then promote it here.');
    const traceRows = filterPanelRows(
      panels.trace.filter((row) => traceSourceFilter === 'all'
        || row.source === traceSourceFilter || row.kind === traceSourceFilter),
      traceSearch.value,
    );
    for (const [source, button] of Object.entries(traceFilterButtons)) {
      button.textContent = `${traceSourceFilter === source ? '●' : '○'} ${{ all: '≡ all', runtime: '▦ runtime', tool: '⌘ tool', 'binding-fired': '⛓ binding-fired', poke: '✎ poke' }[source]}`;
      button.setAttribute('aria-pressed', String(traceSourceFilter === source));
    }
    renderPanelRows('trace', traceRows, 'no trace events match this filter.');
    const registryRows = devConsole.registryPane().map((row) => ({
      kind: row.kind, name: row.name,
      label: `${row.kind}: ${row.name}`,
      detail: `${row.label}${row.overlay ? ' (local overlay)' : ''}${row.translatable === false ? ' (js, untranslatable)' : ''}`,
      snippet: row.snippet,
    }));
    const grouped = [];
    for (const group of groupRegistryRows(filterPanelRows(registryRows, registrySearch.value))) {
      grouped.push({ label: group.label, detail: `${group.count} entries`, group: true });
      grouped.push(...group.rows);
    }
    renderPanelRows('registry', grouped, 'registry empty for this filter.');
    devtoolsTabCounts.registry = registryRows.length;
    devtoolsTabCounts.watch = panels.watch.length + panels.breakpoints.length + panels.pokes.length;
    devtoolsTabCounts.trace = panels.trace.length;
    devtoolsTabCounts.atlas = panels.atlas.length;
    devtoolsTabCounts.machine = panels.machine.length;
  }
  const renderRegistryPane = renderConsolePanels;

  function attachToolSession({ render = true } = {}) {
    toolSession = new ToolSession(runtime, {
      checkpointInterval: checkpointIntervalFor(descriptor.id),
      traceArchive: createIndexedDbTraceArchive(),
      atlasPack: activeAtlasPack,
      permissions: ['log.console', 'log.file', 'log.stream'],
      sinks: {
        'log.file': fileLogEntries,
        'log.stream': (entry) => {
          appendConsoleEntry('log', `[log.stream q${entry.quantum}] ${entry.message}`);
        },
      },
    });
    devConsole = createDevConsole(toolSession);
    if (!consoleSurfaceState.phone) {
      consoleSurfaceState.setTab(defaultDevtoolsTab({ hasAtlasPack: Boolean(activeAtlasPack) }));
    }
    if (render) renderRegistryPane();
  }

  // attach failure must not abort a load that already swapped the
  // runtime in: game plays, devtools status names the failure,
  // and the next panel render retries the attach (session sync).
  function attachToolSessionOrNote() {
    try {
      attachToolSession();
      return '';
    } catch (error) {
      toolSession = null;
      devConsole = null;
      devtoolsStatus.textContent = `✕ rom loaded (${descriptor.system}) but devtools session attach failed: ${error.message} — game keeps running; reopen devtools to retry.`;
      return ` devtools session attach failed (${error.message}); game playing, reopen devtools to retry.`;
    }
  }

  function downloadText(name, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = shellElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }

  function runConsoleLine() {
    const code = consoleInput.value.trim();
    if (!code) return;
    consoleInput.value = '';
    completionBar.textContent = '';
    runConsoleSnippet(code);
  }

  function stepOnce({ renderFrame = true } = {}) {
    if (!runtime) return null;
    const frame = toolSession
      ? toolSession.step(currentInputValues())
      : runtime.step(currentInputValues());
    if (frame === null) {
      // breakpoint surfaced: pause-and-surface
      running = false;
      pauseButton.textContent = 'resume';
      const surfaced = toolSession.surfaced[toolSession.surfaced.length - 1];
      if (surfaced) setStatus(`breakpoint surfaced: ${surfaced.label} at quantum ${surfaced.quantum}. resume from the console (machine.resume()) or the pause button.`);
      consoleSurfaceState.raiseForBreakpoint();
      renderConsolePlacement(true);
      return null;
    }
    if (renderFrame && shouldRenderFrame({
      stageVisible, now: performance.now(), scrollingUntil, lastRenderAt,
    })) render(frame);
    playAudio(frame);
    saveDirty = true;
    if (playPrefs.cockpit) updateCockpit();
    // persistent-storage pickup on the shell's schedule: every
    // quantum, dirty cartridge ram bytes go to shell storage.
    const handshake = runtime.pickupPersistentStorage();
    if (handshake.present && handshake.dirty && storage) {
      savePersistentBytes(storage, runtime.romHash, handshake.bytes);
    }
    if (Math.abs((toolSession?.quantum() ?? frame.quantumIndex ?? 0) - lastAtlasQuantum) >= 30) {
      lastAtlasQuantum = toolSession?.quantum() ?? frame.quantumIndex ?? 0;
      updateAtlasPanel();
    }
    if (runtime && consoleSurfaceState.placement !== 'hidden'
      && Math.abs(runtime.quantumIndex() - lastPanelQuantum) >= 30) {
      renderConsolePanels();
    }
    if (frame.fault) {
      running = false;
      pauseButton.textContent = 'resume';
      setStatus(`fault: ${frame.fault.code} at pc 0x${frame.fault.pc.toString(16)}, opcode 0x${frame.fault.opcode.toString(16)}. load a rom or resume a save to continue.`);
    }
    return frame;
  }

  function loadRomBytes(bytes, name, coreId) {
    // an explicit coreId is the caller's call (fixtures, netplay
    // pins), except a game boy header route overrides a stale
    // library pin: a gb-compatible (0x80) or color-only (0xc0)
    // header, or an mbc5 type, always loads on the color core,
    // even when an old catalog entry pinned the dmg core.
    // without a pin, routing is header-first, then extension,
    // with sibling fallback on inspect refusal.
    const routed = routeCoreForMedia(name, bytes);
    const headerRouted = routed?.routedBy === 'header' ? routed : null;
    const nextDescriptor = headerRouted?.descriptor
      ?? (coreId ? coreDescriptor(coreId) : routed?.descriptor ?? null);
    if (nextDescriptor === null) {
      setStatus(`cannot route ${name ?? 'that file'} to a core: known media extensions are ${CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions).join(', ')}.`);
      return null;
    }
    if (routed?.reason) {
      // both siblings refused; the reason is the preferred core's.
      setStatus(`load rejected for ${name ?? 'rom'}: ${routed.reason}`);
      return null;
    }
    ensureAudio();
    const nextRuntime = new Runtime(
      runtimeAssemblyFromProfile(profile, { coreId: nextDescriptor.id }),
    );
    let result;
    try {
      const inspected = (headerRouted ?? (coreId ? null : routed))?.inspected
        ?? nextRuntime.inspectMedia(bytes);
      const persistentBytes = loadPersistentBytes(
        storage, inspected.romHash, inspected.persistentBytesLength,
      );
      result = nextRuntime.loadMedia(bytes, {
        persistentBytes: persistentBytes ?? undefined,
      });
    } catch (error) {
      // a rejected load leaves the previous machine untouched.
      setStatus(`load rejected for ${name ?? 'rom'}: ${error.message}`);
      return null;
    }
    runtime = nextRuntime;
    romBytes = Uint8Array.from(bytes);
    romName = name ?? `rom${nextDescriptor.mediaExtensions[0]}`;
    activeAtlasPack = pokemonAtlasPackFor({
      coreId: nextDescriptor.id,
      title: result.cartridge?.title ?? '',
      romHash: result.romHash,
    }) ?? (nextDescriptor.id === FIXTURE_ATLAS_PACK.coreId ? FIXTURE_ATLAS_PACK : null);
    sessionSkin = null;
    sessionLayoutOverrides = null;
    saveDirty = false;
    applyDescriptor(nextDescriptor);
    const attachNote = attachToolSessionOrNote();
    running = true;
    pauseButton.textContent = 'pause';
    refreshFocusBadge();
    stage.focus({ preventScroll: true });
    updateAtlasPanel();
    const titleNote = result.cartridge?.title ? ` "${result.cartridge.title}"` : '';
    const persistentNote = result.persistentBytesLength
      ? ` cartridge ram ${result.persistentBytesLength} bytes${result.cartridge.battery ? ' with battery' : ''}; persistent bytes are shell-owned.`
      : '';
    pushRomUrl(result.romHash);
    setStatus(`loaded ${romName}${titleNote} on the ${nextDescriptor.system} core (${result.romSize} bytes, rom hash ${result.romHash.slice(0, 12)}…).${persistentNote} playing.${attachNote}`);
    return result;
  }

  function loadFixture(fixtureId) {
    const fixture = BUNDLED_LIBRARY.find((entry) => entry.id === fixtureId)
      ?? BUNDLED_FIXTURES[0];
    return loadRomBytes(fixture.bytes, fixture.name, fixture.coreId);
  }

  // file ingest: a bare rom routes by extension; a .zip (by name or
  // by magic bytes) is opened and its rom extracted. one rom loads,
  // several surface in the zip picker for an explicit choice, none
  // is a named refusal listing the archive contents.
  async function loadFileBytes(bytes, name) {
    const isZip = String(name ?? '').toLowerCase().endsWith('.zip') || looksLikeZip(bytes);
    if (!isZip) return loadRomBytes(bytes, name);
    let result;
    try {
      result = await ingestZip(
        bytes,
        CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions),
      );
    } catch (error) {
      setStatus(`zip refused for ${name ?? 'archive'}: ${error.message}`);
      return null;
    }
    if (result.status === 'single') {
      zipPicker.style.display = 'none';
      zipButton.style.display = 'none';
      zipCandidates = [];
      return loadRomBytes(result.bytes, result.name);
    }
    if (result.status === 'multiple') {
      zipCandidates = result.candidates;
      zipPicker.textContent = '';
      result.candidates.forEach((candidate, index) => {
        const option = shellElement('option', null, `${candidate.path} (${candidate.size} bytes)`);
        option.value = String(index);
        zipPicker.append(option);
      });
      zipPicker.style.display = '';
      zipButton.style.display = '';
      setStatus(`${name ?? 'archive'} contains ${result.candidates.length} roms; pick one and load it — no silent guess.`);
      return null;
    }
    setStatus(`no rom in ${name ?? 'archive'}: known media extensions are ${CORE_REGISTRY.flatMap((entry) => entry.mediaExtensions).join(', ')}; archive contains ${result.found.length ? result.found.join(', ') : 'nothing'}.`);
    return null;
  }

  function save() {
    if (!runtime || !romBytes) {
      setStatus('nothing to save: load a rom first.');
      return null;
    }
    if (!storage) {
      setStatus('local storage is unavailable in this browser context.');
      return null;
    }
    const handshake = runtime.pickupPersistentStorage();
    const snapshot = runtime.snapshot();
    const session = runtime.exportSession();
    const record = saveSessionToStorage(storage, {
      romBytes,
      romName,
      snapshot,
      session,
      coreId: descriptor.id,
      persistent: handshake,
    });
    lastSavedSnapshot = snapshot;
    saveDirty = false;
    updateCockpit(true);
    if (activeAtlasPack) {
      const savedValues = activeAtlasPack.entries.map((entry) => {
        const reading = readAtlasEntryFromSnapshot(snapshot, entry);
        return `${entry.label}: machine = ${reading.machineValue}, ${entry.stateSchemaPath} = ${reading.stateSchemaValue}`;
      });
      atlasSaved.textContent = `snapshot values at quantum ${snapshot.header.quantumIndex}: ${savedValues.join('; ')}`;
    }
    setStatus(`saved ${romName} at quantum ${snapshot.header.quantumIndex} to local storage (rom + snapshot + event log${handshake.present ? ' + cartridge ram bytes' : '; this core declares no persistent storage'}). close and reopen this file, then resume.`);
    return record;
  }

  function resume() {
    if (!storage) {
      setStatus('local storage is unavailable in this browser context.');
      return false;
    }
    const record = loadSessionFromStorage(storage);
    if (!record) {
      setStatus('no saved session in local storage.');
      return false;
    }
    const nextDescriptor = coreDescriptor(record.coreId)
      ?? coreDescriptorForFixture(record.romName)
      ?? CORE_REGISTRY[0];
    ensureAudio();
    const nextRuntime = new Runtime(runtimeAssemblyFromProfile(profile, {
      coreId: nextDescriptor.id,
      seed: record.session.header.seed,
    }));
    let resumedInspected = null;
    try {
      const inspected = nextRuntime.inspectMedia(record.romBytes);
      resumedInspected = inspected;
      const persistentBytes = record.persistentBytes
        ?? loadPersistentBytes(storage, inspected.romHash, inspected.persistentBytesLength);
      nextRuntime.loadMedia(record.romBytes, {
        persistentBytes: persistentBytes ?? undefined,
      });
      nextRuntime.restore(record.snapshot);
    } catch (error) {
      setStatus(`saved session could not be resumed: ${error.message}`);
      return false;
    }
    // the snapshot is authoritative for cartridge ram; the session
    // header keeps the original initial persistent bytes so replay
    // from rom + header + events stays bit-exact.
    nextRuntime.initialPersistentBytes = record.session.header.initialPersistentBytes
      ? base64ToBytes(record.session.header.initialPersistentBytes)
      : null;
    nextRuntime.importEventLog(record.session.events, record.session.traceBase ?? null);
    runtime = nextRuntime;
    romBytes = record.romBytes;
    romName = record.romName;
    activeAtlasPack = pokemonAtlasPackFor({
      coreId: nextDescriptor.id,
      title: resumedInspected?.cartridge?.title ?? '',
      romHash: resumedInspected?.romHash ?? null,
    }) ?? (nextDescriptor.id === FIXTURE_ATLAS_PACK.coreId ? FIXTURE_ATLAS_PACK : null);
    lastSavedSnapshot = record.snapshot;
    sessionSkin = null;
    sessionLayoutOverrides = null;
    saveDirty = false;
    applyDescriptor(nextDescriptor);
    const attachNote = attachToolSessionOrNote();
    running = true;
    pauseButton.textContent = 'pause';
    refreshFocusBadge();
    updateAtlasPanel();
    setStatus(`resumed ${romName} on the ${nextDescriptor.system} core at quantum ${record.snapshot.header.quantumIndex} from local storage.${attachNote}`);
    return true;
  }

  function libraryEntries() {
    const bundled = BUNDLED_LIBRARY.map((entry) => ({
      hash: sha256Hex(entry.bytes),
      id: entry.id,
      name: entry.name,
      label: entry.label,
      paths: [entry.label],
      coreId: entry.coreId,
      system: coreDescriptor(entry.coreId)?.system ?? entry.coreId,
      size: entry.bytes.length,
      status: 'ready',
      reason: null,
      source: 'bundled',
      custody: 'bundled',
      bytes: entry.bytes,
    }));
    return layerLibraryEntries({ bundled, server: serverEntries, directory: importedEntries });
  }

  function loadLibraryEntry(entry) {
    if (entry.status === 'refused') {
      setStatus(`library entry ${entry.name} is refused by its core: ${entry.reason}`);
      return null;
    }
    if (entry.source === 'server' && !entry.bytes) {
      fetchServerRom(globalThis.fetch.bind(globalThis), entry.hash)
        .then((bytes) => loadRomBytes(bytes, entry.name, entry.coreId))
        .catch((error) => setStatus(`server library load failed for ${entry.name}: ${error.message}`));
      return null;
    }
    const bytes = entry.bytes ?? importedBytes.get(entry.hash);
    if (!bytes) {
      setStatus(`library entry ${entry.name} is reference-only (${entry.paths[0]}); re-pick its directory to load it, or re-import with "store rom bytes" checked.`);
      return null;
    }
    return loadRomBytes(bytes, entry.name, entry.coreId);
  }

  function renderLibrary() {
    libraryViewBar.textContent = '';
    for (const view of LIBRARY_VIEWS) {
      const button = shellElement('button', null, view === libraryView ? `[${view}]` : view);
      button.addEventListener('click', () => { libraryView = view; renderLibrary(); });
      libraryViewBar.append(button);
    }
    const groups = groupLibraryBySystem(libraryEntries(), CORE_REGISTRY);
    if (!groups.some((group) => group.coreId === librarySystem)) {
      librarySystem = groups[0]?.coreId ?? null;
    }
    librarySystemBar.textContent = '';
    for (const group of groups) {
      const button = shellElement('button', null,
        `${group.coreId === librarySystem ? '[' : ''}${group.system} (${group.entries.length})${group.coreId === librarySystem ? ']' : ''}`);
      button.addEventListener('click', () => { librarySystem = group.coreId; renderLibrary(); });
      librarySystemBar.append(button);
    }
    const group = groups.find((candidate) => candidate.coreId === librarySystem);
    libraryList.textContent = '';
    libraryList.className = `corebump-library-list corebump-library-${libraryView}`;
    libraryList.style.display = libraryView === 'poster' ? 'flex' : 'block';
    libraryList.style.flexWrap = 'wrap';
    libraryList.style.gap = '0.5rem';
    libraryList.style.maxHeight = '20rem';
    libraryList.style.overflow = 'auto';
    const allEntries = group?.entries ?? [];
    const shownEntries = libraryShowAll ? allEntries : allEntries.slice(0, 240);
    for (const entry of shownEntries) {
      const mark = libraryLayerMark(entry) + (entry.shadowedLayers?.length ? ` (over ${entry.shadowedLayers.join(', ')})` : '');
      const text = libraryView === 'catalog'
        ? `${mark} · ${entry.label ?? entry.name} · ${entry.size} bytes · ${entry.paths.join(' · ')}${entry.reason ? ` · ${entry.reason}` : ''}`
        : libraryView === 'shelf'
          ? `${entry.name} |`
          : `${mark}\n${entry.label ?? entry.name}`;
      const button = shellElement('button', 'corebump-library-entry', text);
      button.style.whiteSpace = 'pre-wrap';
      button.style.textAlign = 'left';
      if (libraryView === 'poster') button.style.width = '11rem';
      if (libraryView === 'catalog') button.style.display = 'block';
      button.style.contentVisibility = 'auto';
      button.style.containIntrinsicSize = 'auto 3rem';
      button.addEventListener('click', () => loadLibraryEntry(entry));
      libraryList.append(button);
    }
    if (!libraryShowAll && allEntries.length > shownEntries.length) {
      const more = shellElement('button', 'corebump-library-entry',
        `show all ${allEntries.length} entries (${shownEntries.length} shown; windowed for scroll)`);
      more.addEventListener('click', () => { libraryShowAll = true; renderLibrary(); });
      libraryList.append(more);
    }
  }

  async function importDirectoryFiles(files) {
    scanSignal = { aborted: false };
    dirCancelButton.style.display = '';
    const result = await scanDirectoryFiles(files, {
      descriptors: CORE_REGISTRY,
      signal: scanSignal,
      route: routeCoreForMedia,
      inspect: (bytes, entryDescriptor) => entryDescriptor.create().inspectMedia(bytes),
      onProgress: ({ scanned, total, found, refused: refusedCount }) => {
        libraryProgress.textContent = `scanning directory… ${scanned}/${total} files, ${found} roms, ${refusedCount} refused.`;
      },
    });
    dirCancelButton.style.display = 'none';
    importedEntries = mergeLibraryEntries(importedEntries, result.entries);
    for (const [hash, bytes] of result.bytesByHash) importedBytes.set(hash, bytes);
    if (storage) {
      try {
        saveLibraryToStorage(storage, importedEntries, {
          storeBytes: storeBytesBox.checked,
          bytesByHash: importedBytes,
        });
      } catch (error) {
        libraryProgress.textContent = `library imported for this session; saving metadata failed: ${error.message}`;
      }
    }
    libraryRefused.textContent = '';
    for (const refusal of result.refused) {
      libraryRefused.append(shellElement('li', null, `refused ${refusal.path}: ${refusal.reason}`));
    }
    libraryProgress.textContent = `${result.cancelled ? 'scan cancelled; ' : ''}imported ${result.entries.length} roms (${result.scanned} files scanned, ${result.skipped} non-rom skipped, ${result.refused.length} refused). custody: ${storeBytesBox.checked ? 'rom bytes stored in this browser (your choice)' : 'reference only — re-pick directory after reopen'}.`;
    renderLibrary();
    return result;
  }

  dirButton.addEventListener('click', async () => {
    if (!directoryPickerAvailable()) {
      libraryProgress.textContent = 'this browser has no directory picker api; using fallback folder picker (re-pick each time, reference-only).';
      dirFallbackInput.click();
      return;
    }
    let handle;
    try {
      handle = await globalThis.showDirectoryPicker();
    } catch {
      return; // user dismissed the picker
    }
    scanSignal = { aborted: false };
    dirCancelButton.style.display = '';
    const { files } = await collectDirectoryHandleFiles(handle, {
      signal: scanSignal,
      onProgress: ({ scanned }) => {
        libraryProgress.textContent = `walking directory… ${scanned} files seen.`;
      },
    });
    await importDirectoryFiles(files);
  });
  dirFallbackInput.addEventListener('change', async () => {
    if (!dirFallbackInput.files?.length) return;
    await importDirectoryFiles(filesFromWebkitDirectory(dirFallbackInput.files));
  });
  dirCancelButton.addEventListener('click', () => {
    if (scanSignal) scanSignal.aborted = true;
  });
  // rom url autoload: /play/<id> resolves against bundled + local
  // immediately, server layer once catalog answers; missing is a
  // named refusal, never a silent empty shell.
  let pendingRomUrl = parseRomPlayPath(navLocation?.pathname);
  const explicitRomUrl = pendingRomUrl !== null;
  function tryRomUrlAutoload(catalogSettled) {
    if (!pendingRomUrl) return;
    const { entry, reason } = resolveRomUrlId(pendingRomUrl, libraryEntries());
    if (!entry) {
      if (catalogSettled) {
        setStatus(`${reason}. pick a rom from the library below.`);
        pendingRomUrl = null;
      }
      return;
    }
    const canonicalPath = romPlayPath(entry.hash);
    if (navLocation && navLocation.pathname !== canonicalPath && navHistory?.replaceState) {
      navHistory.replaceState({ romUrl: canonicalPath }, '', canonicalPath + (navLocation.search ?? ''));
    }
    pendingRomUrl = null;
    suppressRomUrlPush = true;
    try { loadLibraryEntry(entry); } finally { suppressRomUrlPush = false; }
  }
  globalThis.addEventListener?.('popstate', () => {
    pendingRomUrl = parseRomPlayPath(navLocation?.pathname);
    tryRomUrlAutoload(true);
  });
  // server library layer: optional, absent labeled when no server
  // catalog answers (bare html file / offline). bundled base and
  // local directory layers work regardless.
  if (typeof globalThis.fetch === 'function' && /^https?:$/.test(globalThis.location?.protocol ?? '')) {
    fetchServerCatalog(globalThis.fetch.bind(globalThis))
      .then((catalog) => {
        serverEntries = catalog.entries;
        serverAbsentReason = catalog.absentReason ?? null;
        if (catalog.configured) {
          libraryProgress.textContent = `server library layer: ${catalog.entries.length} roms deposited on this host (operator-provided; corebump ships none). bundled below, yours on top.`;
        }
        renderLibrary();
        tryRomUrlAutoload(true);
      })
      .catch(() => { serverAbsentReason = 'server catalog check failed'; tryRomUrlAutoload(true); });
  } else {
    serverAbsentReason = 'no server (offline bundle): server library layer absent';
  }
  renderLibrary();
  tryRomUrlAutoload(!/^https?:$/.test(navLocation?.protocol ?? ''));

  fullscreenButton.addEventListener('click', () => {
    // ios safari on iphone has no element fullscreen for divs:
    // pseudo-fullscreen class fills the viewport instead of the
    // button doing nothing / hiding chrome around a small frame.
    if (stage.classList.contains('corebump-stage-pseudo-fullscreen')) {
      stage.classList.remove('corebump-stage-pseudo-fullscreen');
    } else if (document.fullscreenElement) document.exitFullscreen?.();
    else if (stage.requestFullscreen) stage.requestFullscreen();
    else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen();
    else stage.classList.add('corebump-stage-pseudo-fullscreen');
  });
  cockpitButton.addEventListener('click', () => {
    playPrefs = { ...playPrefs, cockpit: !playPrefs.cockpit };
    savePlayPrefs(storage, playPrefs);
    refreshPlaySurface();
  });
  touchOverlayButton.addEventListener('click', () => {
    playPrefs = { ...playPrefs, touchOverlay: !touchOverlayVisible() };
    savePlayPrefs(storage, playPrefs);
    if (!playPrefs.touchOverlay) editingLayout = false;
    refreshPlaySurface();
  });
  skinPicker.addEventListener('change', () => {
    sessionSkin = skinPicker.value;
    refreshPlaySurface();
  });
  editLayoutButton.addEventListener('click', () => {
    editingLayout = !editingLayout;
    if (editingLayout && !touchOverlayVisible()) {
      playPrefs = { ...playPrefs, touchOverlay: true };
      savePlayPrefs(storage, playPrefs);
    }
    refreshPlaySurface();
  });
  resetLayoutButton.addEventListener('click', () => {
    sessionLayoutOverrides = null;
    clearLayoutOverrides(storage, descriptor.id);
    refreshPlaySurface();
  });
  saveGameDefaultButton.addEventListener('click', () => {
    if (!runtime?.romHash) { setStatus('load a game first: a saved default belongs to that game only.'); return; }
    const skin = resolvePlaySkin({ sessionSkin, gameDefault: currentGameDefault(), prefs: playPrefs });
    saveGameDefault(storage, runtime.romHash, {
      skin: skin.skin,
      layoutOverrides: sessionLayoutOverrides ?? loadLayoutOverrides(storage, descriptor.id),
    });
    sessionSkin = null;
    sessionLayoutOverrides = null;
    refreshPlaySurface();
    setStatus(`saved skin+layout as the default overlay for ${romName} only. other games keep the system default.`);
  });
  clearGameDefaultButton.addEventListener('click', () => {
    if (!runtime?.romHash) return;
    clearGameDefault(storage, runtime.romHash);
    sessionSkin = null;
    sessionLayoutOverrides = null;
    refreshPlaySurface();
  });
  cockpitStepButton.addEventListener('click', () => {
    running = false;
    pauseButton.textContent = 'resume';
    stepOnce();
    updateCockpit(true);
  });
  function rewindSixty() {
    if (!toolSession) return;
    const plan = rewindResumePlan({ wasRunning: running && !toolSession.paused });
    try {
      const target = Math.max(0, toolSession.quantum() - 60);
      toolSession.rewind(target);
      if (plan.resumeTool) toolSession.resume();
      running = plan.running;
      pauseButton.textContent = plan.pauseLabel;
      accumulator = 0;
      lastTimestamp = null;
      animationFrame.last = null;
      nextAudioTime = 0;
      if (plan.running && audioContext?.state === 'suspended' && !backgroundGate.backgrounded) {
        audioContext.resume?.();
      }
      saveDirty = true;
      setStatus(`rewound to quantum ${target} (checkpoint restore + replay)${plan.running ? '; resumed.' : '; paused, resume when ready.'}`);
    } catch (error) {
      setStatus(`rewind refused: ${error.message}`);
    }
    updateCockpit(true);
  }
  cockpitRewindButton.addEventListener('click', rewindSixty);
  rewindButton.addEventListener('click', rewindSixty);
  // speed controls: session-only rate, netplay agreement guard.
  function setSpeedRate(requested) {
    const plan = speedChangePlan({
      requestedRate: requested,
      netplayActive: Boolean(currentRoomCode),
    });
    if (!plan.allowed) {
      setStatus(`speed refused: ${plan.reason}.`);
      speedPicker.value = String(speedSession.rate);
      return false;
    }
    speedSession.rate = plan.rate;
    speedPicker.value = String(plan.rate);
    accumulator = 0;
    lastTimestamp = null;
    nextAudioTime = 0;
    setStatus(`speed ${plan.rate}× (session only; resets to 1× on load). audio: ${speedSession.audioMode}.`);
    return true;
  }
  speedPicker.addEventListener('change', () => setSpeedRate(Number(speedPicker.value)));
  holdFastForwardButton.addEventListener('pointerdown', () => {
    if (currentRoomCode) { setStatus('speed refused: netplay speed follows session agreement; local rate change refused.'); return; }
    speedSession.holdFastForward = true;
    nextAudioTime = 0;
  });
  const releaseHold = () => { speedSession.holdFastForward = false; nextAudioTime = 0; };
  holdFastForwardButton.addEventListener('pointerup', releaseHold);
  holdFastForwardButton.addEventListener('pointerleave', releaseHold);
  toggleFastForwardButton.addEventListener('click', () => {
    if (currentRoomCode) { setStatus('speed refused: netplay speed follows session agreement; local rate change refused.'); return; }
    speedSession.toggleFastForward = !speedSession.toggleFastForward;
    toggleFastForwardButton.textContent = speedSession.toggleFastForward
      ? '[⏩ fast-forward toggle]' : '⏩ fast-forward toggle';
    nextAudioTime = 0;
    setStatus(`fast-forward ${speedSession.toggleFastForward ? 'on (4×)' : 'off'}.`);
  });
  cockpitStateButton.addEventListener('click', () => {
    if (!runtime) return;
    setStatus(`state: quantum ${runtime.quantumIndex()}, hash ${runtime.stateHash()}, rom ${romName ?? 'none'}.`);
    updateCockpit(true);
  });
  fixtureButton.addEventListener('click', () => loadFixture(fixturePicker.value));
  zipButton.addEventListener('click', () => {
    const candidate = zipCandidates[Number(zipPicker.value)];
    if (!candidate) return;
    zipPicker.style.display = 'none';
    zipButton.style.display = 'none';
    zipCandidates = [];
    loadRomBytes(candidate.bytes, candidate.name);
  });
  pauseButton.addEventListener('click', () => {
    if (toolSession?.paused) {
      // tool paused (rewind/breakpoint) is the truth whatever the
      // scheduler flag says: one click resumes both, never toggles
      // the shell off first and makes resume a two-click riddle.
      toolSession.resume();
      running = true;
      accumulator = 0;
      lastTimestamp = null;
      nextAudioTime = 0;
      if (audioContext?.state === 'suspended' && !backgroundGate.backgrounded) audioContext.resume?.();
    } else {
      running = !running;
    }
    pauseButton.textContent = running ? 'pause' : 'resume';
  });
  stepButton.addEventListener('click', () => {
    running = false;
    pauseButton.textContent = 'resume';
    stepOnce();
  });
  saveButton.addEventListener('click', save);
  resumeButton.addEventListener('click', resume);
  clearButton.addEventListener('click', () => {
    if (storage) clearSavedSession(storage);
    setStatus('saved session cleared.');
  });
  function runAnalyzer() {
    if (!romBytes) {
      analyzerStatus.textContent = '✕ no rom loaded: load one first, then analyze.';
      analyzerOutput.textContent = 'no rom loaded: load one first, then analyze.';
      return;
    }
    try {
      const report = analyzeRom(descriptor.id, romBytes);
      analyzerOutput.textContent = renderAnalyzerReportText(report);
      analyzerStatus.textContent = `● report for ${romName ?? descriptor.system} · identity/structure/code/strings/unknowns below · download for json-shaped text`;
    } catch (error) {
      analyzerStatus.textContent = `✕ analyzer refused: ${error.message}`;
      analyzerOutput.textContent = `analyzer: ${error.message}`;
    }
  }
  analyzeButton.addEventListener('click', runAnalyzer);
  analyzerRunButton.addEventListener('click', runAnalyzer);
  analyzerDownloadButton.addEventListener('click', () => {
    downloadText('corebump-analyzer-report.txt', analyzerOutput.textContent);
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    loadFileBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  });
  root.addEventListener('dragover', (event) => event.preventDefault());
  root.addEventListener('drop', async (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    loadFileBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  });
  consoleRun.addEventListener('click', runConsoleLine);
  consoleInput.addEventListener('input', () => renderCompletions());
  consoleInput.addEventListener('keydown', (event) => {
    if (isEnterSubmitEvent(event)) { event.preventDefault(); runConsoleLine(); }
    else if (event.key === 'Tab') {
      event.preventDefault();
      const candidates = replCompletionCandidates(devConsole?.registryPane() ?? []);
      const { prefix, matches, extension } = completeReplInput(consoleInput.value, candidates);
      if (extension) consoleInput.value += extension;
      else if (matches.length === 1) consoleInput.value = prefix + matches[0];
      renderCompletions();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      consoleInput.value = replHistory.prev(consoleInput.value);
      renderCompletions();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      consoleInput.value = replHistory.next();
      renderCompletions();
    }
    event.stopPropagation();
  });
  consoleExport.addEventListener('click', () => {
    if (!toolSession) return;
    downloadText('corebump-predicate-module.json', JSON.stringify(toolSession.exportPredicateModule(), null, 2));
  });
  consoleLogs.addEventListener('click', () => {
    downloadText('corebump-log-file.json', JSON.stringify(fileLogEntries, null, 2));
  });
  const gameKeys = createGameKeyHandler({
    getKeyboard: () => currentKeyboard(),
    isSessionLoaded: () => runtime !== null,
    isStageFocused: () => stage.dataset.keyboardFocus === 'focused',
    pressed: keyboardPressed,
    onPress: ensureAudio,
  });
  window.addEventListener('keydown', (event) => {
    if (captureBindingAction) {
      event.preventDefault();
      applyBinding(captureBindingAction, event.code);
      return;
    }
    if (event.target === consoleInput || isTextEntryTarget(event.target)) return;
    if (event.code === 'Backquote' && event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      consoleSurfaceState.openDrawer('console');
      renderConsolePlacement(true);
      return;
    }
    if (event.code === 'Backquote' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      consoleSurfaceState.toggleDrawer();
      renderConsolePlacement(true);
      return;
    }
    if (event.code === 'KeyD' && event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      consoleSurfaceState.cycleAnchor();
      renderConsolePlacement();
      return;
    }
    if (consoleSurfaceState.placement !== 'hidden' && event.code === 'F8') {
      event.preventDefault();
      toolSession?.resume(); running = true; pauseButton.textContent = 'pause';
      return;
    }
    if (consoleSurfaceState.placement !== 'hidden' && event.code === 'F10') {
      event.preventDefault();
      stepOnce();
      return;
    }
    if (event.code === 'Escape' && consoleSurfaceState.placement !== 'hidden' && consoleSurfaceState.placement !== 'tab') {
      consoleSurfaceState.closeDrawer();
      renderConsolePlacement();
      return;
    }
    gameKeys.keydown(event);
  });
  window.addEventListener('keyup', (event) => {
    gameKeys.keyup(event);
  });

  // background throttle reconciled with console tab: play's
  // backgroundGate pauses on hidden document / unfocused window
  // (no cpu burn, no catch-up burst); switching to the in-shell
  // console tab does neither, so the game keeps running there.
  // coreShouldRun encodes that: view never gates the core.
  let lastTimestamp = null;
  let accumulator = 0;

  function animationFrame(timestamp) {
    if (backgroundGate.backgrounded) {
      // hidden/unfocused: no quanta, no catch-up debt. raf stops
      // on its own in a hidden tab; this covers visible-but-blurred.
      lastTimestamp = null;
      accumulator = 0;
      requestAnimationFrame(animationFrame);
      return;
    }
    if (lastTimestamp === null) lastTimestamp = timestamp;
    accumulator += Math.min(timestamp - lastTimestamp, 250) * effectiveRate(speedSession);
    lastTimestamp = timestamp;
    if (coreShouldRun({ running, documentHidden: backgroundGate.backgrounded }) && runtime) {
      const frameStart = performance.now();
      cockpitFps = timestamp > 0 && animationFrame.last ? 1000 / Math.max(1, timestamp - animationFrame.last) : cockpitFps;
      animationFrame.last = timestamp;
      const quantumMs = 1000 / declaration().quantum.hz;
      const plan = planQuanta({ accumulatorMs: accumulator, quantumMs, maxQuanta: maxQuantaForRate(effectiveRate(speedSession)) });
      const quanta = plan.run;
      accumulator = plan.remainderMs;
      const deadline = performance.now() + 12;
      let lastFrame = null;
      for (let index = 0; index < quanta; index += 1) {
        quantaSinceRender += 1;
        lastFrame = stepOnce({ renderFrame: false }) ?? lastFrame;
        if (performance.now() >= deadline) {
          // budget spent: keep remaining quantum debt for next raf
          // (capped) instead of dropping it — dropped quanta are
          // dropped audio, periodic underrun (oz 2027-01-01).
          accumulator = Math.min(accumulator + (quanta - index - 1) * quantumMs, 250);
          break;
        }
      }
      // render the last executed quantum even when the deadline
      // broke the batch early: rendering only the planned last
      // quantum meant a heavy core (snes real games) never reached
      // it, canvas froze while sim+audio advanced, and only an
      // alt-tab debt reset let one frame through (oz 2027-01-01).
      if (lastFrame && shouldRenderFrame({
        stageVisible, now: performance.now(), scrollingUntil,
        lastRenderAt, quantaSinceRender, renderSkip,
      })) {
        quantaSinceRender = 0;
        render(lastFrame);
      }
      cockpitFrameMs = performance.now() - frameStart;
      // adaptive: sustained over-budget (battery throttling) skips
      // rendering, never simulation or audio.
      renderSkip = renderSkipFor({ frameMs: cockpitFrameMs, quantumMs, onBattery });
      updateCockpit();
    } else {
      accumulator = 0;
    }
    requestAnimationFrame(animationFrame);
  }
  requestAnimationFrame(animationFrame);
  window.addEventListener?.('scroll', () => {
    scrollingUntil = performance.now() + 120;
  }, { passive: true, capture: true });
  if (typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver((entries) => {
      stageVisible = entries.some((entry) => entry.isIntersecting);
    }).observe(stage);
  }
  navigator.getBattery?.().then((battery) => {
    const update = () => { onBattery = !battery.charging; };
    update();
    battery.addEventListener?.('chargingchange', update);
  }).catch(() => {});

  function enterBackground(reason) {
    const result = backgroundGate.enter(reason, running);
    if (!result.changed) return;
    accumulator = 0;
    lastTimestamp = null;
    cockpitFps = null;
    keyboardPressed.clear();
    touchPressed.clear();
    audioContext?.suspend?.();
    if (runtime) {
      setStatus(`paused in background (${reason}): emulation and audio suspended, no cpu burn. ${result.wasRunning ? 'will resume when you return.' : 'was already paused; stays paused.'}`);
    }
    updateCockpit(true);
  }
  function exitBackground() {
    const result = backgroundGate.exit();
    if (!result.changed) return;
    accumulator = 0;
    lastTimestamp = null;
    animationFrame.last = null;
    if (result.resume && runtime) {
      running = true;
      pauseButton.textContent = 'pause';
      audioContext?.resume?.();
      nextAudioTime = 0;
      setStatus(`resumed from background at quantum ${runtime.quantumIndex()}; no catch-up burst, time in background did not run.`);
    }
    updateCockpit(true);
  }
  // fullscreen enter/exit (oz 2027-01-01: exit -> underrun every
  // couple seconds): the transition churns resize/scroll/blur
  // and the compositor; without a reset the scheduler carries
  // stale debt + a scroll-yield window + an audio timeline
  // primed for the old presentation rate. reset all three,
  // reprime audio, force next frame render.
  document.addEventListener?.('fullscreenchange', () => {
    accumulator = 0;
    lastTimestamp = null;
    animationFrame.last = null;
    scrollingUntil = 0;
    lastRenderAt = 0;
    quantaSinceRender = renderSkip;
    nextAudioTime = 0;
    if (audioContext?.state === 'suspended' && running && !backgroundGate.backgrounded) {
      audioContext.resume?.();
    }
  });
  document.addEventListener?.('visibilitychange', () => {
    if (document.hidden) enterBackground('tab hidden');
    else if (document.hasFocus?.() !== false) exitBackground();
  });
  window.addEventListener('blur', () => enterBackground('window unfocused'));
  window.addEventListener('focus', () => {
    if (!document.hidden) exitBackground();
  });

  renderConsolePlacement();
  applyDescriptor(descriptor);
  updateAtlasPanel();
  // offline resume path: a saved session from a previous visit is
  // resumed on open so save, close, reopen, resume is one flow.
  // an explicit /play/<id> rom url wins over auto-resume: the
  // url names a fresh load, and resuming a stale (possibly
  // black-screen) snapshot over it would mask the fresh boot.
  // server-catalog autoload is async, so without this guard the
  // resume lands first and the fresh load has to override it.
  if (shouldAutoResumeOnOpen({
    explicitRomUrl,
    hasSavedSession: storage && storage.getItem(SHELL_SAVE_LATEST_KEY),
  })) {
    try {
      resume();
    } catch (error) {
      setStatus(`saved session could not be resumed: ${error.message}`);
    }
  }
  restoreAuthReturn();
  if (/^https?:$/.test(globalThis.location?.protocol ?? '')) {
    void refreshSpectator({ renew: true, reason: 'boot' });
  }

  return {
    loadRomBytes,
    loadFileBytes,
    loadFixture,
    importDirectoryFiles,
    renderLibrary,
    getLibraryEntries: libraryEntries,
    save,
    resume,
    stepOnce,
    setRunning(value) {
      running = Boolean(value);
    },
    getRuntime() {
      return runtime;
    },
    getToolSession() {
      return toolSession;
    },
    getDevConsole() {
      return devConsole;
    },
    getDescriptor() {
      return descriptor;
    },
    getBackgroundGate() {
      return {
        backgrounded: backgroundGate.backgrounded,
        wasRunning: backgroundGate.wasRunning,
        reason: backgroundGate.reason,
      };
    },
    getPlaySurface() {
      const gameDefault = currentGameDefault();
      return {
        cockpit: playPrefs.cockpit,
        skin: resolvePlaySkin({ sessionSkin, gameDefault, prefs: playPrefs }),
        layout: resolvePlayLayout({ descriptor, storage, gameDefault, sessionOverrides: sessionLayoutOverrides }),
        editingLayout,
        saveDirty,
      };
    },
    setCockpit(value) {
      playPrefs = { ...playPrefs, cockpit: Boolean(value) };
      savePlayPrefs(storage, playPrefs);
      refreshPlaySurface();
    },
    setSessionSkin(skin) {
      sessionSkin = skin;
      refreshPlaySurface();
    },
    getNetplayLobby() { return lobby; },
    getViewHooks() { return viewHooks; },
    renderNetplayPanel,
    getLastSavedSnapshot() {
      return lastSavedSnapshot;
    },
    // console surface: drawer over play + full tab, repl primary.
    // switching views never pauses the core; only a hidden
    // document does (coreShouldRun).
    openConsoleDrawer() {
      consoleSurfaceState.openDrawer();
      return renderConsolePlacement(true);
    },
    closeConsoleDrawer() {
      consoleSurfaceState.closeDrawer();
      return renderConsolePlacement();
    },
    showConsoleTab() {
      consoleSurfaceState.showConsole();
      return renderConsolePlacement(true);
    },
    showPlayTab() {
      consoleSurfaceState.showPlay();
      return renderConsolePlacement();
    },
    getConsoleSurfaceState() {
      return {
        ...consoleSurfaceState.snapshot(),
        running,
        documentHidden: backgroundGate.backgrounded,
        quantum: toolSession ? toolSession.quantum() : null,
      };
    },
    renderConsolePanels,
  };
}
