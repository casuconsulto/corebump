// play surface model (oz steering 2027-01-01, shell mockups):
// minimal is the default and fullscreen; cockpit is a toggleable
// overlay; a game-specific skin/control surface is per-game and
// never the default unless the user saves it as the default overlay
// for that game; touch controls overlay the game frame transparent,
// positions configurable, styling/placement matching the emulated
// system within reason.
//
// this module is the pure model: descriptor data (src/cores.js
// controls.overlay) drives per-system layout defaults, user
// overrides persist per system, saved game defaults persist per rom
// hash. the shell renders; nothing here knows the dom, and there
// are no per-system code paths — a new core is new descriptor data.
//
// meaning is never color alone: cockpit rows carry glyph + label +
// value, budget is a labeled block bar, overlay buttons carry text
// labels and shapes from descriptor data.

export const PLAY_SKINS = [
  { id: 'system', label: 'system skin (matches emulated hardware)' },
  { id: 'ghost', label: 'ghost skin (bare outlines, labels only)' },
  { id: 'solid', label: 'solid skin (opaque pads)' },
];

export const PLAY_PREFS_KEY = 'corebump.play.prefs';
export const PLAY_LAYOUT_KEY_PREFIX = 'corebump.play.layout.';
export const PLAY_GAME_DEFAULT_KEY_PREFIX = 'corebump.play.game-default.';

export function playLayoutKey(coreId) {
  return `${PLAY_LAYOUT_KEY_PREFIX}${coreId}`;
}

export function playGameDefaultKey(romHash) {
  return `${PLAY_GAME_DEFAULT_KEY_PREFIX}${romHash}`;
}

// positions are percentages of the stage box, clamped inside it so
// a dragged or hand-edited layout can never lose a control.
export function clampOverlayPosition(x, y) {
  const clamp = (value) => Math.min(96, Math.max(2, Number.isFinite(value) ? value : 50));
  return { x: clamp(x), y: clamp(y) };
}

// descriptor overlay defaults merged with user position overrides
// ({field: {x, y}}). unknown override fields are ignored, missing
// descriptor overlay falls back to the touch layout rows laid out
// as a bottom grid — still descriptor data, no system branch.
export function resolveOverlayLayout(descriptor, overrides = {}) {
  const overlay = descriptor?.controls?.overlay;
  let controls;
  if (overlay?.controls?.length) {
    controls = overlay.controls.map((control) => ({ ...control }));
  } else {
    controls = [];
    const rows = descriptor?.controls?.touchLayout ?? [];
    rows.forEach((row, rowIndex) => {
      row.forEach((entry, columnIndex) => {
        controls.push({
          field: entry.field,
          label: entry.label,
          shape: 'round',
          x: 12 + columnIndex * 18,
          y: 55 + rowIndex * 11,
          size: 11,
        });
      });
    });
  }
  return {
    style: overlay?.style ?? 'generic',
    controls: controls.map((control) => {
      const override = overrides?.[control.field];
      const position = clampOverlayPosition(
        override?.x ?? control.x,
        override?.y ?? control.y,
      );
      return { ...control, ...position, moved: Boolean(override) };
    }),
  };
}

function readJson(storage, key) {
  if (!storage) return null;
  try {
    const text = storage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export function loadLayoutOverrides(storage, coreId) {
  const parsed = readJson(storage, playLayoutKey(coreId));
  return parsed && typeof parsed === 'object' ? parsed : {};
}

export function saveLayoutOverrides(storage, coreId, overrides) {
  if (!storage) return false;
  storage.setItem(playLayoutKey(coreId), JSON.stringify(overrides));
  return true;
}

export function clearLayoutOverrides(storage, coreId) {
  if (!storage) return false;
  storage.removeItem(playLayoutKey(coreId));
  return true;
}

// play prefs: cockpit visibility is a user toggle persisted across
// visits; minimal (cockpit off) is the default for a fresh profile.
// touchOverlay is tri-state: null = no explicit choice yet, so the
// device decides (shown only when the primary pointer is coarse,
// hidden on keyboard-first desktop — oz 2027-01-01, chip-8
// keypad covering the canvas by default on desktop is weird);
// true/false = persisted user choice, which always wins.
export function loadPlayPrefs(storage) {
  const parsed = readJson(storage, PLAY_PREFS_KEY);
  return {
    cockpit: parsed?.cockpit === true,
    skin: PLAY_SKINS.some((skin) => skin.id === parsed?.skin) ? parsed.skin : 'system',
    touchOverlay: typeof parsed?.touchOverlay === 'boolean' ? parsed.touchOverlay : null,
  };
}

export function savePlayPrefs(storage, prefs) {
  if (!storage) return false;
  storage.setItem(PLAY_PREFS_KEY, JSON.stringify({
    cockpit: prefs.cockpit === true,
    skin: PLAY_SKINS.some((skin) => skin.id === prefs.skin) ? prefs.skin : 'system',
    touchOverlay: typeof prefs.touchOverlay === 'boolean' ? prefs.touchOverlay : null,
  }));
  return true;
}

// default visibility: explicit persisted choice wins; otherwise
// only a coarse primary pointer gets the overlay. mere touch
// capability is not enough: touchscreen laptops report touch
// points while oz drives them keyboard-first (2027-01-01 gbc
// overlay on desktop), so touchCapable alone stays hidden.
export function resolveTouchOverlayVisible({ prefs = null, coarsePointer = false } = {}) {
  if (typeof prefs?.touchOverlay === 'boolean') return prefs.touchOverlay;
  return Boolean(coarsePointer);
}

// a saved game default is the only way a game-specific skin/layout
// becomes that game's default. shape: {skin, layoutOverrides}.
export function loadGameDefault(storage, romHash) {
  if (!romHash) return null;
  const parsed = readJson(storage, playGameDefaultKey(romHash));
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    skin: PLAY_SKINS.some((skin) => skin.id === parsed.skin) ? parsed.skin : 'system',
    layoutOverrides: parsed.layoutOverrides && typeof parsed.layoutOverrides === 'object'
      ? parsed.layoutOverrides
      : {},
  };
}

export function saveGameDefault(storage, romHash, gameDefault) {
  if (!storage || !romHash) return false;
  storage.setItem(playGameDefaultKey(romHash), JSON.stringify({
    skin: PLAY_SKINS.some((skin) => skin.id === gameDefault.skin) ? gameDefault.skin : 'system',
    layoutOverrides: gameDefault.layoutOverrides ?? {},
  }));
  return true;
}

export function clearGameDefault(storage, romHash) {
  if (!storage || !romHash) return false;
  storage.removeItem(playGameDefaultKey(romHash));
  return true;
}

// resolution order, stated plainly: an explicit session choice
// wins for this visit; else a saved game default applies to that
// game only; else the user's general skin; else system. a game
// skin never leaks into another game or the global default.
export function resolvePlaySkin({ sessionSkin = null, gameDefault = null, prefs = null } = {}) {
  if (PLAY_SKINS.some((skin) => skin.id === sessionSkin)) {
    return { skin: sessionSkin, source: 'session choice' };
  }
  if (gameDefault?.skin) return { skin: gameDefault.skin, source: 'saved default for this game' };
  if (prefs?.skin && prefs.skin !== 'system') return { skin: prefs.skin, source: 'your general skin' };
  return { skin: 'system', source: 'system default' };
}

export function resolvePlayLayout({ descriptor, storage = null, gameDefault = null, sessionOverrides = null } = {}) {
  const overrides = sessionOverrides
    ?? (gameDefault ? gameDefault.layoutOverrides : loadLayoutOverrides(storage, descriptor.id));
  return {
    ...resolveOverlayLayout(descriptor, overrides),
    source: sessionOverrides
      ? 'edited this visit'
      : gameDefault
        ? 'saved default for this game'
        : Object.keys(overrides ?? {}).length
          ? 'your saved layout for this system'
          : 'system layout',
  };
}

// cockpit presentation: compact rows, glyph + label + value, the
// frame budget as a labeled block bar with the numbers beside it.
// no meaning rides on color; shapes and words carry it.
export function cockpitRows(stats = {}) {
  const budgetMs = stats.budgetMs ?? 8;
  const frameMs = stats.frameMs ?? null;
  const filled = frameMs === null
    ? 0
    : Math.min(10, Math.max(0, Math.round((frameMs / budgetMs) * 10)));
  const bar = `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)}`;
  return [
    {
      glyph: stats.running ? '▶' : '⏸',
      label: 'state',
      value: stats.running ? 'running' : 'paused',
    },
    {
      glyph: '◷',
      label: 'fps',
      value: stats.fps === null || stats.fps === undefined ? '—' : String(Math.round(stats.fps)),
    },
    {
      glyph: '▦',
      label: 'quantum',
      value: stats.quantum === null || stats.quantum === undefined ? '—' : String(stats.quantum),
    },
    {
      glyph: '⬢',
      label: 'hash',
      value: stats.stateHash ? `${String(stats.stateHash).slice(0, 10)}…` : '—',
    },
    {
      glyph: '⚡',
      label: 'perf',
      value: stats.perfMode ?? 'full render',
    },
    {
      glyph: '♪',
      label: 'audio',
      value: stats.audioState ?? 'off',
    },
    {
      glyph: stats.saveDirty ? '●' : '○',
      label: 'save',
      value: stats.saveDirty ? 'dirty — unsaved changes' : 'clean',
    },
    {
      glyph: '▭',
      label: 'frame budget',
      value: frameMs === null
        ? `${bar} —/${budgetMs}ms`
        : `${bar} ${frameMs.toFixed(1)}/${budgetMs}ms${frameMs > budgetMs ? ' over' : ''}`,
    },
  ];
}

// background behavior (oz 2027-01-01: dmg-acid2 open in background
// slowing the computer profusely, doing nothing): hidden tab or
// unfocused window pauses emulation outright — no quanta, no audio
// scheduling, ~zero cpu — and return resumes honestly with no
// catch-up burst. the gate remembers whether the user had it
// running; a user pause stays paused across backgrounding.
export function createBackgroundGate() {
  let backgrounded = false;
  let wasRunning = false;
  let reason = null;
  return {
    enter(nextReason, running) {
      if (backgrounded) return { changed: false, backgrounded, wasRunning, reason };
      backgrounded = true;
      wasRunning = Boolean(running);
      reason = nextReason;
      return { changed: true, backgrounded, wasRunning, reason };
    },
    exit() {
      if (!backgrounded) return { changed: false, resume: false, reason: null };
      const resume = wasRunning;
      const exitReason = reason;
      backgrounded = false;
      wasRunning = false;
      reason = null;
      return { changed: true, resume, reason: exitReason };
    },
    get backgrounded() { return backgrounded; },
    get wasRunning() { return wasRunning; },
    get reason() { return reason; },
  };
}
