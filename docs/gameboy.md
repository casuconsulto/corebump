# corebump slice 1 — game boy (dmg) core

the second core, proving the platform is system-agnostic: one
generic runtime, assembly profile, shell, and offline bundle run
chip-8 and game boy from core descriptor data (`src/cores.js`), with
zero per-system shell code paths. presentation (dimensions, palette,
quantum rate, audio channels), media routing by header then extension, control
surfaces (keyboard map, touch layout, hint), fixture picker,
accuracy display, and persistent-storage handling are all descriptor
or declaration data.

built under the formal two-team clean-room process: the implementer
team worked from `docs/gameboy-behavioral-spec.md` (reader-side,
version 1, commit `9aa2bbe`) and the corebump platform design spec
only. no reference emulator code was read or fetched by the
implementer team. the provenance log, including model-involvement
disclosure and the coordinator similarity check (run 2027-01-01,
`docs/provenance-similarity.md`), ships in `manifest.gameboy.json`.

## layout

| path | what |
| --- | --- |
| `src/gameboy-core.js` | dmg core: sm83 cpu, memory map, rom-only, mbc1, mbc2 (internal nibble ram), mbc3 (with rtc), and mbc5 cartridges, timers, serial with declared link-cable endpoint, joypad, scanline picture processor, oam dma, four-channel audio, persistent-storage handshake, snapshot/restore, fault model |
| `src/link.js` | link cable session: handshake pins, pulse-granular lockstep coupling of two endpoints, pair snapshots, transport paired simulation (docs/link-cable.md) |
| `src/gameboy-state-schema.js` | universal game boy state schema v2, machine-readable (`GAMEBOY_STATE_SCHEMA`), canonical encode/decode/validate, state hash |
| `docs/gameboy-state-schema.md` | the schema's human-readable twin |
| `src/cores.js` | core registry descriptors: identity, input manifest, media extensions, control surfaces, creation |
| `src/input.js` | game boy joypad subset (d-pad, a, b, start, select; eight fields, one byte) beside the chip-8 keypad |
| `src/accuracy.js` | per-area game boy accuracy declaration beside chip-8 |
| `src/runtime.js` | generic runtime over the registry: quanta, event log (inputs, mutators, persistent pickups), replay, state hashing |
| `src/assembly.js` | default assembly profile v2 carrying both cores |
| `src/shell.js` | generic dom shell: descriptor-driven rendering, keyboard/touch, drag-and-drop, localstorage save/resume and cartridge-ram pickup, accuracy/atlas/assembly panels |
| `tools/make-gameboy-fixture.mjs` | hand-authored fixture rom (mbc1+ram+battery, 128kb rom, 32kb ram) and deterministic input script generator |
| `fixtures/fixture.gb` | generated fixture; logo area zeroed, not hardware-runnable, no copyrighted material |
| `manifest.gameboy.json` | generated game boy core manifest; `manifest.json` remains the chip-8 manifest |
| `dist/corebump.html` | single bare html file with both cores inline, playable offline |

## commands

```
node --test                           # full suite
node tools/make-gameboy-fixture.mjs   # regenerate game boy fixture
node tools/bundle.mjs                 # rebuild dist/corebump.html
node tools/bundle.mjs --check         # fail if the bundle is stale
node tools/manifest.mjs --write       # regenerate both manifests
node tools/manifest.mjs --check       # fail on manifest drift
```

offline play: open `dist/corebump.html` in a browser, drag a `.gb`
(or `.ch8`) rom in or load a bundled fixture, play with arrows/wasd
plus x/z/enter/shift, save to local storage, close, reopen, and the
saved session resumes. cartridge ram bytes are picked up by the
shell every quantum when dirty and stored namespaced by rom hash,
so a fresh load of the same cartridge restores its ram; the core
never writes files.

## declared implementer choices

the behavioral spec's open choices, each declared in the manifest
and/or state schema:

- audio: 48,000hz stereo, interval-averaged (box-filtered) channel
  amplitudes over each sample interval, integrated exactly at
  channel timer events. point sampling aliased ultrasonic content
  to a constant full-amplitude whine (oz 2027-01-01, crystalis
  gbc). mapping `centered-unipolar-v1`: per side, the instantaneous
  value when any routed dac is on is `((sum of routed amplitudes /
  60) * ((side volume + 1) / 8)) * 2 - 1`, exactly 0 when no routed
  dac is on that side or power is off; the emitted sample is its
  time average over the interval. vin bits ignored. no dc offset
  or high-pass modeling. integer filter accumulators are snapshot
  state (additive schema fields, absent in older snapshots decode
  as zero).
- snapshot encoding: json plus base64 regions, frame pixels packed
  two bits per pixel; fault code as a string; sha-256 over canonical
  json for cartridge and state hashes; sample accumulator as an
  integer phase numerator. see `docs/gameboy-state-schema.md`.
- snapshots: quantum-boundary only; mid-quantum snapshots rejected.
- error surface: thrown errors with stable `code` strings; rejected
  loads and restores name their reason (including the unsupported
  controller by name) and never mutate the machine.
- cartridge title display: the shell surfaces the header title;
  non-printable bytes render as question marks, bytes after the
  first zero are ignored.
- subsystem advance granularity: per m-cycle, with timer, serial,
  sequencer, and picture events resolved inside the m-cycle where
  observable at instruction boundaries. instruction reads and writes
  are visible at instruction granularity; sub-instruction access
  timing is not modeled.
- quantum boundary: an instruction or interrupt dispatch that would
  straddle the 70,224 t-cycle boundary is deferred whole to the next
  quantum and idle m-cycles fill the boundary, so every quantum is
  exactly one frame and every snapshot sits at scanline 0 dot 0.
  this inserts up to 5 idle m-cycles per frame and is declared in
  the cpu-timing accuracy area.
- spec defects resolved as declared choices, logged for a reader
  revision: the frame sequencer is stated at 512 per second driven
  from divider bit 4; bit 4 of the div byte is counter bit 12, whose
  falling edge is 512 per second, and that is what this core taps.
  the faults-section example claiming adding -1 to an sp ending in
  `0x00` sets both half-carry and carry contradicts the instruction
  table's low-byte unsigned addition rule; this core follows the
  table. the nr10 read mask in the spec table (`0x80`)
  contradicts its own boot read-back value under the stated read
  rule; this core uses the readable-bits mask `0x7f`, which
  reproduces the boot table. `STOP` has no stated duration; this
  core uses one m-cycle. halt-bug state may be pending at a quantum
  boundary when `HALT` ends exactly on it, so the schema carries it
  as a real field rather than canonically false, and likewise
  carries dma start delay, the captured mode 3 end dot, and a
  window line counter that may reach 144.
- base pad mapping: d-pad to d-pad, face.1 to a, face.2 to b, start
  to start, select to select; the other six face buttons are
  unserved. translation happens in the shell before a frame exists,
  so replay carries only the eight joypad bits. opposite d-pad
  directions are reported as supplied.
- manifest content hash covers the game boy core component files
  (`src/hash.js`, `src/input.js`, `src/accuracy.js`,
  `src/gameboy-state-schema.js`, `src/gameboy-core.js`); shell,
  runtime, registry, and atlas are separate assembly components with
  their own declared permissions. manifest signing is the same
  honest content-hash signature as slice zero.

link cable landed in slice 2 as declared capability
`link-cable` version 1 (core version 0.2.0, state schema v2):
pulse-granular coupling, paired-simulation transport, pair
snapshots; acceptance pass/partial/not-tested and limits in
`docs/link-cable.md`. uncoupled, the serial port is exactly the
slice 1 unconnected behavior.

cartridge controllers: rom-only, mbc1, mbc2, mbc3, and mbc5 are
real on the dmg core. mbc2 (spec amendment 2): address-bit-8
register decode across `0x0000`-`0x3fff`, four-bit rom bank stored
unmasked, 512 four-bit internal ram cells mirrored across
`0xa000`-`0xbfff` (`0xf0`-or-ed reads, low-nibble writes), 512-byte
one-nibble-per-byte persistent handshake on both types, rom codes
0-3 and header ram code 0 only. mbc5: 9-bit rom banking to 8
megabytes, ram to 128 kilobytes, rumble as a recorded boolean.
header routing: a `.gb`/`.gbc` image declaring color-only
(`0x0143 = 0x80` gb-compatible or `0xc0` color-only) or an mbc5
type (`0x0147` in `0x19`-`0x1e`)
routes to the color core regardless of extension; otherwise the
extension decides, and a preferred-core inspect refusal falls back
to the sibling game boy core (both refusing keeps the preferred
core's named reason).

declared absences, rejected or inert rather than approximated:
game boy color and super game boy (color-only headers rejected by
name on this core; the shell routes them to the color core), every
controller other than rom-only, mbc1, mbc2, mbc3, and mbc5
(rejected by name), boot rom (declared post-boot state instead,
logo not verified), printer/infrared/tilt peripherals, fetcher-exact
within-line raster effects, fetcher-exact mode 3 stall placement, and
analog audio behavior. the atlas pack for the fixture was not
attempted.

## accuracy, honestly

derived tier: `self-reported`. cpu semantics, interrupts, timers,
joypad, dma, audio registers, cartridge, snapshot-state, and
determinism-replay are test-verified against hand-authored
fixtures; cpu timing, picture rendering, picture timing, audio
output, boot state, and serial (link acceptance partial, declared
models) are self-reported, and the weakest area wins. see
`docs/accuracy.md`. no area claims cycle-verified.

## named residue

- real-browser drag/play/save/reopen/resume eyeball for the game
  boy fixture and a dragged `.gb` rom: the bundle logic is tested
  headless (the inline script runs in a vm and hashes identically
  to the source core, save/reopen/resume included at the storage
  boundary), but no human has yet done it in a real browser. that
  eyeball is owed and is not claimed.
- clean-room similarity check against reference implementations:
  run 2027-01-01 against four public implementations, no concerning
  matches; method, results, and limits in
  `docs/provenance-similarity.md`.
- license text: construction declared in `LICENSE.md`; a lawyer
  read is owed before license text governs a real release.
- registry review state is `unreviewed`, labeled as such.
