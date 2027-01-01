# corebump

clean-room emulator platform. spec: casuconsulto/specs corebump.md.

cores: chip-8 (slice zero, `docs/slice-zero.md`) and game boy dmg
(slice 1, `docs/gameboy.md`), run by one generic runtime and shell
from core descriptor data. offline play: open `dist/corebump.html`
in a browser, drag a `.ch8` or `.gb` rom in or load a bundled
hand-authored fixture, play, save to local storage, reopen, resume.

```
node --test                      # full suite
node tools/make-fixture.mjs      # regenerate chip-8 fixture
node tools/make-gameboy-fixture.mjs
node tools/bundle.mjs            # rebuild dist/corebump.html
node tools/manifest.mjs --write  # regenerate both core manifests
node tools/manifest.mjs --check
```
