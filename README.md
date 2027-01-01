# corebump

clean-room emulator platform. spec: casuconsulto/specs corebump.md.

cores: chip-8 (slice zero, `docs/slice-zero.md`), game boy dmg
(slice 1, `docs/gameboy.md`), game boy color (slice 8,
`docs/gameboy-color.md`), nes ntsc (slice 6, `docs/nes.md`),
and snes ntsc (slice 7, `docs/snes.md`), and game boy advance
(slice 9, `docs/gba.md`), run by one generic
runtime and shell from core descriptor data.
offline play: open `dist/corebump.html` in a browser, drag a
`.ch8`, `.gb`, `.gbc`, `.nes`, `.sfc`, `.smc`, or `.gba` rom in or load a bundled
hand-authored fixture, homebrew game, or test rom from the
rights-clean pack (`docs/homebrew-pack.md`), play, save to local
storage, reopen, resume.

```
node --test                      # full suite
node tools/make-fixture.mjs      # regenerate chip-8 fixture
node tools/make-gameboy-fixture.mjs
node tools/make-gameboy-color-fixture.mjs
node tools/make-nes-fixture.mjs
node tools/make-snes-fixture.mjs
node tools/make-gba-fixture.mjs
node tools/bundle.mjs            # rebuild dist/corebump.html
node tools/manifest.mjs --write  # regenerate all core manifests
node tools/manifest.mjs --check
```
