# corebump slice 8 — game boy color core

the color machine as an extension of the game boy core family, not a
fork. design decision (implementer call, recorded here): a sibling
core descriptor (`corebump.gameboy-color`, `src/cores.js`) over the
shared family core (`src/gameboy-core.js`, constructor
`{ system: 'cgb' }`), sharing cpu, audio, link endpoint, runtime,
shell, and manifest machinery with the dmg core. the dmg system is
the default; its observable behavior, state schema v2, and hashes
are unchanged (the dmg and link suites pass unmodified apart from
registry/fixture counts). presentation is descriptor/declaration
data only: the shell routes by header first (color-only `0xc0` or
mbc5 type headers to this core regardless of extension), then by
extension (`.gbc` here, `.gb` to the dmg core), with sibling
fallback when the preferred core refuses the image; it renders the declared `bgr555-15bit-per-pixel` frame format
through its generic format path (5-bit channels expanded to rgb888,
no color correction), and gained no per-system branches.

built under the formal two-team clean-room process: the implementer
team worked from `docs/gameboy-color-behavioral-spec.md` (reader
spec v1, commit `afeca4e`), the roadmap slice 8 entry, and existing
platform code/docs in this repo only. no external emulator source
was read or fetched. provenance, model-involvement disclosure, and
the owed coordinator similarity check ship in
`manifest.gameboy-color.json`.

## layout

| path | what |
| --- | --- |
| `src/gameboy-core.js` | family core: dmg system plus color system (machine modes, palettes/attributes, vram/wram banks, double speed, gdma/hdma, mbc2, mbc5, infrared surface, undocumented registers) |
| `src/gameboy-color-state-schema.js` | family state schema v3, machine-readable (`GAMEBOY_COLOR_STATE_SCHEMA`), canonical encode/decode/validate, state hash |
| `src/cores.js` | sibling descriptor, header-first media routing (`routeCoreForMedia`), joypad subset, control surfaces |
| `src/accuracy.js` | 18-area color accuracy declaration beside dmg |
| `tools/make-gameboy-color-fixture.mjs` | hand-authored fixture (mbc5+ram+battery, 128kb rom, 128kb ram, cgb-only) and input script |
| `fixtures/fixture.gbc` | generated fixture; logo area zeroed, not hardware-runnable |
| `manifest.gameboy-color.json` | generated color core manifest |
| `dist/corebump.html` | single bare html file with all five cores inline, playable offline |

## behavior summary

- machine modes by header `0x0143`: exact `0x80`/`0xc0` run cgb
  mode, any other value runs dmg-compat mode on this core; `0xc0`
  is refused by name on the dmg core and `0x80` runs there as dmg.
  dmg roms run here in compat mode (locked color registers reading
  `0xff`, dmg sprite priority, `lcdc` bit 0 blanking, grayscale
  assigned palettes, normal speed only).
- color: 8 background + 8 object palettes in palette ram
  (`bcps`/`bcpd`/`ocps`/`ocpd`, auto-increment, mode 3 data block),
  tile attributes from vram bank 1 (palette, tile bank, flips,
  priority), oam-order sprite priority, `lcdc` bit 0 as priority
  control. emitted frames are raw 15-bit bgr555 values.
- banks: `vbk` vram bank 1, `svbk` wram banks 0-7 (stored 0 reads
  back 0, effective bank 1), echo follows the current bank.
- double speed: `key1` prepare + `stop` toggles, declared 8192-dot
  stall with subsystems advancing; cpu/divider/timer/serial/oam-dma
  clocks double, picture/audio/vram-dma dot clocks do not. audio
  timers and sample capture advance per dot so sample blocks are
  speed-independent.
- vram dma: gdma (32 dots per 16-byte block, cpu halted) and hdma
  (one block per visible line at the declared mode-0 placement,
  cancel read-back, bit-7 restart while active, `vbk` redirection
  between blocks, destination-counter overflow abort vs in-vram
  wrap, lcd-off arming copying one block). mode 3 length includes
  scx, window-activation, and per-object fetch penalties.
- cartridge: rom-only, mbc1, mbc2, and mbc3 (with rtc on timer
  types, deterministic dot-derived clock, persistent
  ram-plus-clock handshake) carried over in both modes; mbc2
  (spec amendment 2, both specs) keeps its address-bit-8 decode,
  512 nibble cells, and 512-byte handshake in compat and cgb mode
  at either speed, and gdma/hdma window sources read the cells
  with no dirty side effect; mbc5 in full (9-bit rom banking
  including bank 0 in the switchable area, ram banks to 128
  kilobytes — the lsdj-shaped synthetic header fixture loads,
  banks, and round-trips persistence; no lsdj rom), rumble as a
  recorded boolean output. declared absent by name, rejected at
  load: mbc6, mbc7, huc1, huc3, mmm01, pocket camera,
  rom-plus-ram, bandai tama5, and unassigned types.
- link cable carried over with the fast serial clock (`sc` bit 1 in
  cgb mode); coupled transfers at mismatched endpoint speeds and
  pair snapshots are tested. infrared is uncoupled: `rp` register
  surface real, sensor permanently dark, no peer.
- state: family schema v3 (`corebump.gameboy.state` version 3),
  quantum-boundary snapshots, round-trip byte equality and
  restore-continue hash equality in both modes including snapshots
  during gdma and speed-switch stalls, tamper rejection without
  mutation. version 2 snapshots are refused by name here and
  version 3 snapshots are refused by the dmg core; no silent
  cross-version restore.

## declared choices and simplifications

the spec's declared simplifications are implemented as written and
cap the accuracy areas: fixed 8192-dot switch stall (divider resets
at the switch, then advances during the stall, so `div` reads about
`0x40` on resume — the spec acceptance wording "near zero
immediately after" conflicts with its normative stall-advance
section; the normative section wins and this is logged as a spec
defect for reader revision), grayscale compat palettes (no checksum
table or boot button combinations), grayscale cgb boot palettes,
`key0`/`opri` read-only mode-derived, palette odd-byte bit 7 not
stored, hdma block placement and lcd-off waiting, out-of-range
vram-dma sources following the memory map, serial mid-transfer
speed change at the next bit, uncoupled infrared, `pcm12`/`pcm34`
point-sampled, fetcher-exact mode 3 stall placement, per-scanline
rendering, fixed boot `stat`/`sc`/divider read-backs, rumble as a
recorded boolean. optional controllers are all absent (the honest
default); none is silently half-run.

test roms: sqrxz is excluded by name — `docs/pd-rom-scout.md` lists
it as a candidate whose archive readme terms (freeware, distribute
unmodified with `SQRXZ.TXT`) are not verified in-repo and no archive
is present to verify against, so it is not bundled. mooneye cgb
roms are excluded by name — the pack carries the mooneye mit
license text but no cgb roms, and a license file alone does not
supply roms. evidence rests on the hand-authored fixture and
program/header-mutation tests.

## accuracy, honestly

derived tier: `self-reported` (18 areas, weakest wins). cpu
semantics, interrupts, timers, joypad, oam dma, audio registers,
cartridge, compat mode, and snapshot state are test-verified;
cpu timing, serial, picture rendering/timing, vram dma, double
speed, audio output, boot state, and infrared are self-reported
under the declared simplifications above. see `docs/accuracy.md`.
no area claims cycle-verified.

## named residue

- real-browser drag/play/save/reopen/resume eyeball for a `.gbc`
  image and the bundled color fixture: bundle logic is tested
  headless (inline script in a vm, hash-identical to the source
  runtime, save/reopen/resume at the storage boundary), but no
  human has done it in a real browser. owed, not claimed.
- coordinator clean-room similarity check against reference
  implementations outside the repo: owed before any release claim;
  the implementer team does not run it.
- license text: construction declared in `LICENSE.md`; a lawyer
  read is owed before license text governs a real release.
- registry review state is `unreviewed`, labeled as such.
