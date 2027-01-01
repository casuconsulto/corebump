# corebump

clean-room emulator platform. spec: casuconsulto/specs corebump.md.

cores: chip-8 (slice zero, `docs/slice-zero.md`), game boy dmg
(slice 1, `docs/gameboy.md`), and nes ntsc (slice 6, `docs/nes.md`),
run by one generic runtime and shell from core descriptor data.
offline play: open `dist/corebump.html` in a browser, drag a
`.ch8`, `.gb`, or `.nes` rom in or load a bundled hand-authored
fixture, play, save to local storage, reopen, resume.

```
node --test                      # full suite
node tools/make-fixture.mjs      # regenerate chip-8 fixture
node tools/make-gameboy-fixture.mjs
node tools/make-nes-fixture.mjs
node tools/bundle.mjs            # rebuild dist/corebump.html
node tools/manifest.mjs --write  # regenerate all core manifests
node tools/manifest.mjs --check
```
