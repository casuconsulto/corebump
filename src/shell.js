// plain dom shell wrapping the runtime: canvas rendering, keyboard
// and touch control surfaces translating into keypad frames, drag and
// drop rom loading, localstorage save/resume, accuracy and atlas
// inspection panels. the shell owns storage and pacing; the core and
// runtime know nothing about the dom.
//
// save/resume honesty note: chip-8 declares no persistent storage, so
// the shell save is rom bytes + snapshot + session event log in local
// storage, namespaced by rom hash. that is a shell library feature
// built on the snapshot capability, not a persistent-storage
// handshake, and it is labeled as such in the ui.

import { chip8AccuracyDeclaration } from './accuracy.js';
import { FIXTURE_ATLAS_PACK, readAtlasEntryFromSnapshot, readAtlasEntryLive } from './atlas.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from './assembly.js';
import { base64ToBytes, bytesToBase64 } from './hash.js';
import { keypadMaskToValues } from './input.js';
import { Runtime } from './runtime.js';
import { FIXTURE_ROM_BYTES } from '../fixtures/fixture-rom.js';

// keyboard control surface: physical rows map onto the keypad layout
// 123c / 456d / 789e / a0bf. translation happens before the input
// frame exists; frames carry keypad values only.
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

// base pad translation: a declared subset of base pad fields maps
// onto keypad values. unmapped base pad fields are ignored by this
// surface and never enter a frame.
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

// touch control surface: a 4 by 4 keypad in the physical layout.
// taps translate into the same keypad mask keyboard input produces.
export const TOUCH_KEYPAD_LAYOUT = [
  [0x1, 0x2, 0x3, 0xc],
  [0x4, 0x5, 0x6, 0xd],
  [0x7, 0x8, 0x9, 0xe],
  [0xa, 0x0, 0xb, 0xf],
];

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

// bundled fixture picker (slice 0.5 stretch): rights-clean roms that
// ship in the bundle so first run needs no rom hunt. hand-authored
// only; no copyrighted roms, ever.
export const BUNDLED_FIXTURES = [
  {
    id: 'corebump.fixture.chip8',
    name: 'fixture.ch8',
    label: 'bundled fixture (sprite, arrow/wasd or 4/6/2/8)',
    bytes: FIXTURE_ROM_BYTES,
  },
];

export const SHELL_SAVE_LATEST_KEY = 'corebump.save.latest';

export function shellSaveKey(romHash) {
  return `corebump.save.${romHash}`;
}

export function saveSessionToStorage(storage, { romBytes, romName, snapshot, session }) {
  const record = {
    version: 1,
    romName: romName ?? 'rom.ch8',
    romHash: session.header.romHash,
    romBase64: bytesToBase64(romBytes),
    snapshot,
    session,
  };
  storage.setItem(shellSaveKey(record.romHash), JSON.stringify(record));
  storage.setItem(SHELL_SAVE_LATEST_KEY, record.romHash);
  return record;
}

export function loadSessionFromStorage(storage) {
  const romHash = storage.getItem(SHELL_SAVE_LATEST_KEY);
  if (!romHash) return null;
  const text = storage.getItem(shellSaveKey(romHash));
  if (!text) return null;
  const record = JSON.parse(text);
  if (record.version !== 1 || typeof record.romBase64 !== 'string' || !record.snapshot || !record.session) {
    throw new Error('saved session record is malformed');
  }
  return { ...record, romBytes: base64ToBytes(record.romBase64) };
}

export function clearSavedSession(storage) {
  const romHash = storage.getItem(SHELL_SAVE_LATEST_KEY);
  if (romHash) storage.removeItem(shellSaveKey(romHash));
  storage.removeItem(SHELL_SAVE_LATEST_KEY);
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
  const accuracy = chip8AccuracyDeclaration();

  let runtime = null;
  let romBytes = null;
  let romName = null;
  let running = false;
  let keyboardMask = 0;
  const touch = createTouchKeypadState();
  let audioContext = null;
  let nextAudioTime = 0;
  let lastSavedSnapshot = null;

  root.textContent = '';
  const title = shellElement('h1', null, 'corebump');
  const subtitle = shellElement(
    'p',
    'corebump-subtitle',
    `chip-8 core, vip quirk profile, accuracy tier: ${accuracy.derivedTier} (weakest area wins; per-area labels below)`,
  );
  const canvas = shellElement('canvas', 'corebump-canvas');
  canvas.width = 64;
  canvas.height = 32;
  const status = shellElement('p', 'corebump-status', 'drag a .ch8 rom in, or load the bundled fixture rom.');
  const controls = shellElement('div', 'corebump-controls');
  const fileInput = shellElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.ch8';
  const fixturePicker = shellElement('select', 'corebump-fixture-picker');
  for (const fixture of BUNDLED_FIXTURES) {
    const option = shellElement('option', null, fixture.label);
    option.value = fixture.id;
    fixturePicker.append(option);
  }
  const fixtureButton = shellElement('button', null, 'load fixture rom');
  const pauseButton = shellElement('button', null, 'pause');
  const stepButton = shellElement('button', null, 'step one quantum');
  const saveButton = shellElement('button', null, 'save to local storage');
  const resumeButton = shellElement('button', null, 'resume saved session');
  const clearButton = shellElement('button', null, 'clear saved session');
  controls.append(fileInput, fixturePicker, fixtureButton, pauseButton, stepButton, saveButton, resumeButton, clearButton);
  const keyboardHint = shellElement(
    'p',
    'corebump-hint',
    'keyboard keypad rows: 1234 / qwer / asdf / zxcv map to 123c / 456d / 789e / a0bf. fixture rom: 4/6 move x, 2/8 move y, any key counts.',
  );

  const touchGrid = shellElement('div', 'corebump-touch');
  for (const row of TOUCH_KEYPAD_LAYOUT) {
    for (const key of row) {
      const button = shellElement('button', 'corebump-touch-key', key.toString(16));
      button.type = 'button';
      const press = (event) => {
        event.preventDefault();
        ensureAudio();
        touch.press(key);
        button.classList.add('corebump-touch-down');
      };
      const release = (event) => {
        event.preventDefault();
        touch.release(key);
        button.classList.remove('corebump-touch-down');
      };
      button.addEventListener('pointerdown', press);
      button.addEventListener('pointerup', release);
      button.addEventListener('pointerleave', release);
      button.addEventListener('pointercancel', release);
      touchGrid.append(button);
    }
  }

  const accuracyPanel = shellElement('section', 'corebump-panel');
  accuracyPanel.append(shellElement('h2', null, `accuracy: derived tier ${accuracy.derivedTier}`));
  const accuracyList = shellElement('ul');
  for (const area of accuracy.areas) {
    accuracyList.append(shellElement(
      'li',
      null,
      `${area.id}: ${area.effectiveLabel} — ${area.evidence}`,
    ));
  }
  accuracyList.append(shellElement(
    'li',
    null,
    `playability (separate field): ${accuracy.playability.label} — ${accuracy.playability.evidence}`,
  ));
  accuracyPanel.append(accuracyList);

  const atlasPanel = shellElement('section', 'corebump-panel');
  atlasPanel.append(shellElement('h2', null, 'inspection atlas (fixture data pack)'));
  const atlasLive = shellElement('ul');
  const atlasSaved = shellElement('p', null, 'snapshot values: none saved yet this visit.');
  atlasPanel.append(atlasLive, atlasSaved);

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

  root.append(title, subtitle, canvas, status, controls, keyboardHint, touchGrid, accuracyPanel, atlasPanel, assemblyPanel);
  const context2d = canvas.getContext('2d');

  function setStatus(text) {
    status.textContent = text;
  }

  function render(frame) {
    context2d.fillStyle = '#101418';
    context2d.fillRect(0, 0, 64, 32);
    context2d.fillStyle = '#e8f0e8';
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        if (frame.video.pixels[y * 64 + x]) context2d.fillRect(x, y, 1, 1);
      }
    }
  }

  function updateAtlasPanel() {
    atlasLive.textContent = '';
    if (!runtime) {
      atlasLive.append(shellElement('li', null, 'no rom loaded.'));
      return;
    }
    for (const entry of FIXTURE_ATLAS_PACK.entries) {
      const live = readAtlasEntryLive(runtime, entry);
      atlasLive.append(shellElement(
        'li',
        null,
        `${entry.label}: machine 0x${entry.machineAddress.toString(16)} = ${live.machineValue}, ${entry.stateSchemaPath} = ${live.stateSchemaValue}`,
      ));
    }
  }

  function ensureAudio() {
    if (audioContext || typeof AudioContext === 'undefined') return;
    audioContext = new AudioContext();
    nextAudioTime = audioContext.currentTime;
  }

  function playAudio(frame) {
    if (!audioContext || !frame.audio.toneActive) return;
    const buffer = audioContext.createBuffer(1, frame.audio.samples.length, frame.audio.sampleRate);
    buffer.copyToChannel(frame.audio.samples, 0);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    nextAudioTime = Math.max(nextAudioTime, audioContext.currentTime);
    source.start(nextAudioTime);
    nextAudioTime += frame.audio.samples.length / frame.audio.sampleRate;
  }

  function currentMask() {
    return (keyboardMask | touch.mask) & 0xffff;
  }

  function stepOnce() {
    if (!runtime) return null;
    const frame = runtime.step(keypadMaskToValues(currentMask()));
    render(frame);
    playAudio(frame);
    updateAtlasPanel();
    if (frame.fault) {
      running = false;
      pauseButton.textContent = 'resume';
      setStatus(`fault: ${frame.fault.code} at pc 0x${frame.fault.pc.toString(16)}, opcode 0x${frame.fault.opcode.toString(16)}. load a rom or resume a save to continue.`);
    }
    return frame;
  }

  function loadRomBytes(bytes, name) {
    ensureAudio();
    runtime = new Runtime(runtimeAssemblyFromProfile(profile));
    const result = runtime.loadMedia(bytes);
    romBytes = Uint8Array.from(bytes);
    romName = name ?? 'rom.ch8';
    running = true;
    pauseButton.textContent = 'pause';
    render({
      video: { pixels: new Uint8Array(2048) },
    });
    updateAtlasPanel();
    setStatus(`loaded ${romName} (${result.romSize} bytes, rom hash ${result.romHash.slice(0, 12)}…). playing.`);
    return result;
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
    const snapshot = runtime.snapshot();
    const session = runtime.exportSession();
    const record = saveSessionToStorage(storage, { romBytes, romName, snapshot, session });
    lastSavedSnapshot = snapshot;
    const savedValues = FIXTURE_ATLAS_PACK.entries.map((entry) => {
      const reading = readAtlasEntryFromSnapshot(snapshot, entry);
      return `${entry.label}: machine = ${reading.machineValue}, ${entry.stateSchemaPath} = ${reading.stateSchemaValue}`;
    });
    atlasSaved.textContent = `snapshot values at quantum ${snapshot.header.quantumIndex}: ${savedValues.join('; ')}`;
    setStatus(`saved ${romName} at quantum ${snapshot.header.quantumIndex} to local storage (rom + snapshot + event log; chip-8 itself has no persistent storage). close and reopen this file, then resume.`);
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
    ensureAudio();
    runtime = new Runtime(runtimeAssemblyFromProfile(profile, record.session.header.seed));
    runtime.loadMedia(record.romBytes);
    runtime.restore(record.snapshot);
    runtime.importEventLog(record.session.events);
    romBytes = record.romBytes;
    romName = record.romName;
    lastSavedSnapshot = record.snapshot;
    running = true;
    pauseButton.textContent = 'pause';
    updateAtlasPanel();
    setStatus(`resumed ${romName} at quantum ${record.snapshot.header.quantumIndex} from local storage.`);
    return true;
  }

  fixtureButton.addEventListener('click', () => {
    const fixture = BUNDLED_FIXTURES.find((entry) => entry.id === fixturePicker.value)
      ?? BUNDLED_FIXTURES[0];
    loadRomBytes(fixture.bytes, fixture.name);
  });
  pauseButton.addEventListener('click', () => {
    running = !running;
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
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    loadRomBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  });
  root.addEventListener('dragover', (event) => event.preventDefault());
  root.addEventListener('drop', async (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    loadRomBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  });
  window.addEventListener('keydown', (event) => {
    const key = keyboardCodeToKey(event.code);
    if (key === null || event.repeat) return;
    ensureAudio();
    keyboardMask |= 1 << key;
  });
  window.addEventListener('keyup', (event) => {
    const key = keyboardCodeToKey(event.code);
    if (key === null) return;
    keyboardMask &= ~(1 << key);
  });

  let lastTimestamp = null;
  let accumulator = 0;
  function animationFrame(timestamp) {
    if (lastTimestamp === null) lastTimestamp = timestamp;
    accumulator += Math.min(timestamp - lastTimestamp, 250);
    lastTimestamp = timestamp;
    if (running && runtime) {
      let quanta = Math.floor(accumulator / (1000 / 60));
      accumulator -= quanta * (1000 / 60);
      quanta = Math.min(quanta, 5);
      for (let index = 0; index < quanta; index += 1) stepOnce();
    } else {
      accumulator = 0;
    }
    requestAnimationFrame(animationFrame);
  }
  requestAnimationFrame(animationFrame);

  updateAtlasPanel();
  // offline resume path: a saved session from a previous visit is
  // resumed on open so save, close, reopen, resume is one flow.
  if (storage && storage.getItem(SHELL_SAVE_LATEST_KEY)) {
    try {
      resume();
    } catch (error) {
      setStatus(`saved session could not be resumed: ${error.message}`);
    }
  }

  return {
    loadRomBytes,
    save,
    resume,
    stepOnce,
    setRunning(value) {
      running = Boolean(value);
    },
    getRuntime() {
      return runtime;
    },
    getLastSavedSnapshot() {
      return lastSavedSnapshot;
    },
  };
}
