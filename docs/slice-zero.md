# corebump slice zero

a thin vertical through every layer: chip-8 core, universal state
schema, public runtime, dom shell with keyboard and touch control
surfaces, default assembly profile, offline bare-html bundle,
generated core manifest, granular accuracy declaration, hand-authored
fixture rom, and an atlas data pack. javascript throughout, plain
modules, no build step required to run the tests or read the code.

built under the formal two-team clean-room process: the implementer
team worked from `docs/chip8-behavioral-spec.md` (reader-side,
version 1) and the corebump platform design spec only. the provenance
log, including model-involvement disclosure, ships in `manifest.json`.

## layout

| path | what |
| --- | --- |
| `src/chip8-core.js` | chip-8 core: mandatory subset, vip quirk profile declared individually, 60hz quantum / 12 instructions, seeded xorshift32, fault model, snapshot/restore |
| `src/state-schema.js` | universal chip-8 state schema v1, machine-readable (`STATE_SCHEMA`), canonical encode/decode/validate, state hash |
| `docs/state-schema.md` | the schema's human-readable twin |
| `src/input.js` | base pad declaration, keypad extension, input manifest, declared-fields-only frame encoding |
| `src/accuracy.js` | per-area accuracy declaration and the published derivation rule v1 |
| `docs/accuracy.md` | derivation rule and area table |
| `src/runtime.js` | public frontend-agnostic runtime: quanta, event log (inputs + mutators), replay, state hashing |
| `src/assembly.js` | default assembly profile manifest, inspectable component list |
| `src/shell.js` | plain dom shell: canvas, keyboard + touch surfaces, drag-and-drop rom loading, localstorage save/resume, accuracy/atlas/assembly panels |
| `src/atlas.js` | fixture atlas data pack: dual-pointer entries, live and snapshot inspection |
| `src/manifest.js` | manifest generation logic, permissions cross-check, content-hash signature |
| `src/hash.js` | sha-256, base64, canonical json; pure javascript, identical in node and browser |
| `tools/make-fixture.mjs` | hand-authored fixture rom + deterministic input script generator |
| `fixtures/` | generated fixture rom (`.ch8` + module) and input script; no copyrighted roms |
| `tools/bundle.mjs` | offline bundle builder -> `dist/corebump.html` |
| `tools/manifest.mjs` | manifest generator/checker: `manifest.seed.json` -> `manifest.json` |
| `dist/corebump.html` | single bare html file, everything inline, playable offline |
| `tests/` | node test suite, one command |

## commands

```
node --test                      # full suite
node tools/make-fixture.mjs      # regenerate fixtures/
node tools/bundle.mjs            # rebuild dist/corebump.html
node tools/bundle.mjs --check    # fail if the bundle is stale
node tools/manifest.mjs --write  # regenerate manifest.json
node tools/manifest.mjs --check  # fail on manifest drift
```

offline play: open `dist/corebump.html` in a browser, drag a `.ch8`
rom in (or load the bundled fixture), play with keyboard rows
`1234/qwer/asdf/zxcv` or the touch keypad, save to local storage,
close, reopen, and the saved session resumes. chip-8 declares no
persistent storage; the shell save is rom + snapshot + event log in
local storage, namespaced by rom hash, and is labeled as such.

## declared implementer choices

the specs leave these to the implementer; each is declared in the
manifest and/or state schema:

- quirk profiles shipped: `vip` only, and it is the default. every
  quirk value is declared individually, not only by profile name.
- audio: square wave, 440hz, 44100hz sample rate, amplitude 0.15,
  one channel, 735 samples per quantum; samples are a deterministic
  function of tone flag and quantum index, no phase in state.
- random seed: per-session assembly value recorded in session and
  snapshot headers; default `0x9e3779b9`, supplied 0 remaps to it.
- snapshots: quantum-boundary only; mid-quantum snapshots rejected.
- snapshot encoding: json + base64 memory/display, packed display
  bits; fault codes as strings; sha-256 over canonical json for
  program and state hashes; quantum index a json number (exact to
  2^53 - 1).
- error surface: thrown errors with stable `code` strings; rejected
  loads/restores never mutate the machine.
- manifest signing: content-hash signature field for slice zero,
  declared honestly; it proves the manifest matches its contents,
  not producer identity.
- base pad to keypad mapping for this core (dpad + face.1-4 +
  start/select) is a shell control-surface declaration; frames carry
  keypad values only.
- manifest content hash covers the core component files
  (`src/hash.js`, `src/input.js`, `src/accuracy.js`,
  `src/state-schema.js`, `src/chip8-core.js`); shell, runtime, and
  atlas are separate assembly components with their own declared
  permissions.

no blocking spec gaps were hit. the choices above are the complete
list of points where the two specs left the decision open.

## accuracy, honestly

derived tier: `self-reported`. opcode semantics, timing model,
display, input, snapshot-state, and determinism-replay are
test-verified against the declared behavior; sound, random, and
known-absences are self-reported because they are declared
substitutions/absences rather than hardware-faithful claims, and the
weakest area wins. see `docs/accuracy.md`. no area claims
cycle-verified.

## named residue

- real-browser drag/play/save/reopen/resume eyeball: the bundle logic
  is tested headless (the inline script runs in a vm and hashes
  identically to the source core), and storage save/resume is tested
  against a fake storage adapter, but no human has yet dragged a rom
  into the bare html file in a real browser. that eyeball is owed
  and is not claimed.
- similarity checks against reference code before release, owed by
  the clean-room process; the provenance log says so.
- license text: construction declared in `LICENSE.md`; a lawyer read
  is owed before license text governs a real release.
- registry review state is `unreviewed`, labeled as such.
