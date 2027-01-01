# clean-room similarity check — chip-8 core, slice 0.5

run 2027-01-01, after implementation, as the process requires.
reference code was fetched to a scratch directory outside this repo
for comparison only; no reference code, structure, or text was copied
into the repo. this file records method and result, not reference
content.

## references compared

four public javascript chip-8 implementations, main cpu/core file
each (kenny-goh: all of src/):

- taniarascia/chip8 — `classes/CPU.js`
- kenny-goh/Chip8.JS — `src/` (all js, ~70k tokens; includes
  non-core code, which inflates shared-ngram counts)
- victorqribeiro/Chip8js — `js/Chip8.js`
- mir3z/chip8-emu — `src/chip8-cpu.js`

subject: `src/chip8-core.js` (4,472 tokens).

## method

- tokenize (comments stripped): identifiers, numbers, operators,
  punctuation.
- raw mode: tokens as written. abstract mode: identifiers -> ID,
  numbers -> NUM, keywords kept — measures structural shape only.
- 8-token n-gram jaccard similarity and shared count, longest common
  contiguous token run, and exact shared source lines over 12 chars.

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| taniarascia/chip8 | 0.0000 | 0 | 7 | 0.0201 | 0 |
| kenny-goh/Chip8.JS | 0.0000 | 3 | 9 | 0.0212 | 1 (`return false;`) |
| victorqribeiro/Chip8js | 0.0013 | 8 | 11 | 0.0306 | 2 (font row, `switch (nn) {`) |
| mir3z/chip8-emu | 0.0011 | 6 | 11 | 0.0276 | 0 |

reading:

- raw similarity is near zero against all four. the longest raw
  token run shared with any reference is 11 tokens — idiom-length
  fragments (mask/shift/branch shapes the instruction set forces),
  not copied passages.
- exact shared lines are one trivial return, one switch header, and
  one row of the chip-8 font sprite table, which is a hardware
  constant from the behavioral spec, identical in every correct
  implementation.
- abstract-mode longest runs (~160 tokens vs two references) are the
  font table again: with numbers abstracted to NUM, any two correct
  font tables are the same token stream. abstract jaccard stays at
  0.02-0.03, the floor expected when the same 35 opcodes are decoded
  in any order.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition dictates.

## limits, stated plainly

- four references is a sample, not the space of all chip-8
  implementations. a match against an uncompared implementation
  would not be caught by this check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built under
  formal clean-room process with disclosed tooling", not "provably
  uninfluenced".
- repeat per first-party core before any release claim, per roadmap.

# clean-room similarity check — game boy core, slice 1

run 2027-01-01, after implementation, same method as the chip-8
check above. reference code was fetched (shallow clones) to a
scratch directory outside this repo for comparison only; no
reference code, structure, or text was copied into the repo. this
section records method and result, not reference content.

## references compared

four public game boy implementations, core files each:

- chlik/GameBoy-Online (commit `b756f47`) — `js/GameBoyCore.js`,
  the grant galitz javascript core (69,729 tokens)
- Two9A/jsGB (commit `9b93fd1`) — `js/z80.js`, `js/mmu.js`,
  `js/gpu.js`, `js/timer.js`, `js/key.js` (38,546 tokens)
- juchi/gameboy.js (commit `542a1ac`) — `src/` core, 21 files,
  rom readers and debug excluded (29,681 tokens)
- roblouie/gameboy-emulator (commit `3089bf8`) — `emulator/src/`
  core, 55 files, spec/example/debug excluded (27,636 tokens)

the first two are plain javascript; the last two are typescript
sources, tokenized identically (type annotations are extra tokens
the subject does not have, which if anything depresses the match).

subject: `src/gameboy-core.js` plus `src/gameboy-state-schema.js`
(19,684 tokens combined; the state schema is part of the game boy
manifest component, so it is checked with the core).

## method

- tokenize (comments stripped): identifiers, numbers, string
  literals (one token each), operators, punctuation.
- raw mode: tokens as written. abstract mode: identifiers -> ID,
  numbers -> NUM, strings -> STR, keywords kept — measures
  structural shape only.
- 8-token n-gram jaccard similarity and shared count, longest
  common contiguous token run, and exact shared source lines over
  12 chars (trimmed).

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| chlik/GameBoy-Online | 0.0002 | 11 | 10 | 0.0468 | 1 (`switch (address) {`) |
| Two9A/jsGB | 0.0000 | 0 | 7 | 0.0357 | 0 |
| juchi/gameboy.js | 0.0002 | 9 | 11 | 0.0452 | 1 (`if (color === 0) continue;`) |
| roblouie/gameboy-emulator | 0.0032 | 115 | 76 | 0.0670 | 3 (`this.cartridge = cartridge;`, `switch (address) {`, `return value;`) |

reading:

- raw similarity is near zero against three of four. the longest
  raw token runs there are 7–11 tokens — idiom-length fragments
  (mask/shift/branch shapes the instruction set forces), not copied
  passages. Two9A/jsGB shares not one raw 8-gram with the subject.
- the roblouie numbers are higher and are accounted for by
  hardware-constant tables. its longest raw run (76 tokens) is the
  four-row pulse duty-pattern table, identical in any
  implementation that writes the patterns as bit rows; the next
  longest (19) is the noise channel divisor table. removing those
  two tables from the subject drops the shared 8-grams from 115 to
  64 and the longest remaining raw run to 15 tokens, a memory-map
  write shape (region array indexed by address minus region base,
  assigned the written value, return) that the memory map plus the
  obvious identifier names force. most of the remaining shared
  8-grams are the same address-range dispatch shape at other region
  bases.
- exact shared lines are five trivial lines total across all four
  references; none carries implementation content.
- abstract jaccard (0.036–0.067) sits above the chip-8 floor
  because the shared machine is bigger: 512 opcodes, a memory map
  with named regions, register and boot-value tables. the longest
  abstract runs (33–86 tokens) are those tables again — name:number
  tables, the duty-pattern table with numbers abstracted, and
  case-dispatch over register addresses — shapes any correct
  implementation of the same machine shares.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition
  dictates.

## limits, stated plainly

- four references is a sample, not the space of all game boy
  implementations. a match against an uncompared implementation
  would not be caught by this check.
- two of the four references are typescript, not javascript; the
  token method carries over, but a javascript-only sample of the
  same size would be a slightly different check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built under
  formal clean-room process with disclosed tooling", not "provably
  uninfluenced".
- repeat per first-party core before any release claim, per
  roadmap.

# clean-room similarity check — link cable, slice 2

run 2027-01-01, after implementation, same method and same four
references at the same commits as the slice 1 check above
(`b756f47`, `9b93fd1`, `542a1ac`, `3089bf8`), fetched shallow to a
scratch directory outside this repo for automated token comparison
only; no reference code was read by the implementer. subjects: the
new first-party link code (`src/link.js`, 2,724 tokens) alone, and
the whole game boy manifest component with link included
(`src/gameboy-core.js` + `src/gameboy-state-schema.js` +
`src/link.js`, 24,665 tokens).

## results

link-only subject:

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| chlik/GameBoy-Online | 0.0000 | 1 | 8 | 0.0186 | 0 |
| Two9A/jsGB | 0.0000 | 0 | 7 | 0.0109 | 0 |
| juchi/gameboy.js | 0.0001 | 3 | 8 | 0.0341 | 1 (`disconnect() {`) |
| roblouie/gameboy-emulator | 0.0000 | 1 | 8 | 0.0417 | 0 |

whole-component subject: raw jaccard 0.0001–0.0005 against three
references (longest raw run 9–12 tokens, shared lines trivial) and
0.0035 against roblouie/gameboy-emulator with longest raw run 76 —
the same pulse duty-pattern hardware table accounted for in the
slice 1 reading, unchanged by the link work. abstract jaccard
0.038–0.084, the same machine-definition floor as slice 1.

reading: the new link code shares essentially nothing textual with
any reference (at most 3 raw 8-grams, idiom-length runs, one trivial
method header line). no concerning matches. the standing limits
above apply unchanged: four references are a sample, token metrics
catch copying not influence, and the claim remains formal
clean-room process with disclosed tooling, not provably
uninfluenced.

# clean-room similarity check — nes core, slice 6

run 2027-01-01, after implementation, same method as the checks
above. reference code was fetched (shallow clones) to a scratch
directory outside this repo for automated token comparison only;
no reference code was read by the implementer. subject:
`src/nes-core.js` plus `src/nes-state-schema.js` (21,160 tokens
combined; the state schema is part of the nes manifest component,
so it is checked with the core).

## references compared

four public javascript nes implementations, core files each
(tests, demos, web shells, and build config excluded):

- bfirsh/jsnes (commit `14d1071`) — `src/` core including ppu,
  papu, and the mapper files for the named mapper set (29 files,
  53,974 tokens)
- takahirox/nes-js (commit `4b94d92`) — `src/` (12 files,
  30,627 tokens)
- fredericcambon/nes (commit `8c9c06f`) — `src/core/` (21 files,
  18,309 tokens)
- bokuweb/flownes (commit `3603b6d`) — `src/` core excluding
  renderer/debugger/keypad/configs (23 files, 184,207 tokens; the
  token count is dominated by generated tables, which inflates
  shared-ngram counts)

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| bfirsh/jsnes | 0.0026 | 161 | 25 | 0.0880 | 18 |
| takahirox/nes-js | 0.0033 | 132 | 74 | 0.0446 | 7 |
| fredericcambon/nes | 0.0038 | 125 | 14 | 0.0636 | 11 |
| bokuweb/flownes | 0.0003 | 36 | 17 | 0.0667 | 8 |

reading:

- raw similarity is near zero against all four (jaccard at most
  0.0038). shared 8-grams are dominated by memory-map dispatch
  shapes (`else if (address === 0x401x)`) and register-address
  constants the machine definition forces on any implementation
  that names the address variable `address` or `addr`.
- the longest raw run (74 tokens, vs takahirox/nes-js) is the
  four-row pulse duty-sequence table, identical in any
  implementation that writes the patterns as bit rows — a hardware
  constant from the behavioral spec. the next longest (25 tokens,
  vs bfirsh/jsnes) is the loopy fine-y increment formula
  (`(v & 0x7000) !== 0x7000`, `v += 0x1000`, `v &= ~0x7000`),
  which is the spec's declared register arithmetic written in the
  obvious identifier. the remaining longest runs are 14-17 tokens,
  idiom-length fragments (increment-and-mask, zeroed register
  arrays).
- exact shared lines are dispatch headers, trivial returns, the
  duty-table rows, and opcode case labels; none carries
  implementation content beyond the machine definition.
- abstract jaccard (0.045-0.088) is the same-machine floor seen in
  the game boy check, scaled by a bigger machine: 151 opcodes, a
  memory map with named regions, length/duty/rate tables. longest
  abstract runs (66-74 tokens) are those tables.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition
  dictates.

## limits, stated plainly

- four references is a sample, not the space of all nes
  implementations. a match against an uncompared implementation
  would not be caught by this check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built
  under formal clean-room process with disclosed tooling", not
  "provably uninfluenced".
- repeat per first-party core before any release claim, per
  roadmap.

# clean-room similarity check — snes core, slice 7

run 2027-01-01, after implementation, same method as the checks
above. reference code was fetched (shallow clones) to a scratch
directory outside this repo for automated token comparison only;
no reference code was read by the implementer. subject:
`src/snes-core.js` plus `src/snes-state-schema.js` (33,041 tokens
combined; the state schema is part of the snes manifest
component, so it is checked with the core).

## references compared

four public javascript/typescript snes implementations, core
files each (tests, demos, web shells, and build config excluded):

- deepneko/jssnes (commit `9503078`) — `src/` javascript core
  (15 files, 82,818 tokens)
- raddad772/jsmoo (commit `359d18e`) — the `snes/` javascript
  core of the multi-system emulator (12 files, 45,611 tokens)
- lrusso/SuperNintendo (commit `6601371`) — javascript core
  (3 files, 16,647 tokens)
- hkamran/Hoosnes (commit `4483066`) — `src/` typescript core
  (74 files, 72,194 tokens)

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| deepneko/jssnes | 0.0026 | 206 | 64 | 0.1031 | 18 |
| raddad772/jsmoo | 0.0004 | 23 | 15 | 0.0614 | 2 |
| lrusso/SuperNintendo | 0.0000 | 0 | 6 | 0.0098 | 1 |
| hkamran/Hoosnes | 0.0002 | 18 | 16 | 0.0446 | 6 |

reading:

- raw similarity is near zero against all four (jaccard at most
  0.0026). shared 8-grams are dominated by register-address
  constants and memory-map dispatch shapes the machine
  definition forces.
- the longest raw run (64 tokens, vs deepneko/jssnes) is the
  dsp envelope rate-period table (`0, 2048, 1536, 1280, ... 1`),
  a hardware constant table from the behavioral spec, identical
  in any implementation that writes it as a number row. the
  remaining longest runs are 6-16 tokens, idiom-length fragments.
- exact shared lines are dispatch headers, trivial returns, and
  table rows; none carries implementation content beyond the
  machine definition.
- abstract jaccard (0.010-0.103) is the same-machine floor seen
  in prior checks, scaled by a bigger machine: 256+256 opcodes,
  a memory map with named regions, rate/priority tables.
  longest abstract runs (15-162 tokens) are those tables.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition
  dictates.

## limits, stated plainly

- four references is a sample, not the space of all snes
  implementations. a match against an uncompared implementation
  would not be caught by this check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built
  under formal clean-room process with disclosed tooling", not
  "provably uninfluenced".
- repeat per first-party core before any release claim, per
  roadmap.

# clean-room similarity check — game boy color core, slice 8

run 2027-01-01, after implementation, same method as the checks
above. the gbc code is a family extension inside the existing
game boy core, so the subject is the whole family core plus the
color state schema: `src/gameboy-core.js` plus
`src/gameboy-color-state-schema.js` (27,722 tokens combined).
reference code was fetched (shallow clones) to a scratch
directory outside this repo for automated token comparison only;
no reference code was read by the implementer. references were
chosen gbc-capable this time, where the slice 1 sample was
dmg-focused.

## references compared

four public game boy color implementations, core files each
(tests, demos, web shells, debuggers, and build config excluded):

- chlik/GameBoy-Online (commit `b756f47`) — `js/GameBoyCore.js`,
  the grant galitz javascript gbc core (69,729 tokens; same
  reference and commit as slice 1)
- ardean/jsGBC-core (commit `0d2c721`) — `src/` typescript core,
  40 files (74,033 tokens)
- asterick/JSBoy (commit `b4a143b`) — `src/core/` javascript
  core, 25 files (34,073 tokens)
- torch2424/wasmboy (commit `a66638d`) — `core/` assemblyscript
  core excluding `core/debug/`, 50 files (49,649 tokens; its
  demo benchmark directory, which vendors a copy of the
  GameBoy-Online core, was excluded so the sample is not the
  same code twice)

two of the four are typescript-family sources, tokenized
identically (type annotations are extra tokens the subject does
not have, which if anything depresses the match).

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| chlik/GameBoy-Online | 0.0001 | 7 | 9 | 0.0499 | 1 (`switch (address) {`) |
| ardean/jsGBC-core | 0.0006 | 36 | 14 | 0.0532 | 10 |
| asterick/JSBoy | 0.0001 | 5 | 9 | 0.0429 | 1 (`return false;`) |
| torch2424/wasmboy | 0.0001 | 9 | 11 | 0.0475 | 2 (`return false;`, `switch (opcode) {`) |

reading:

- raw similarity is near zero against all four (jaccard at most
  0.0006). the longest raw token runs are 9–14 tokens —
  idiom-length fragments, not copied passages: a catch-rethrow
  header, a run of zero literals in a table row, a double-speed
  flag mask (`doubleSpeed ? 0x80 : 0`), and a screen-width loop
  header (`for (let x = 0; x < 160; ...`) — shapes the machine
  definition and the obvious identifier names force.
- the ardean numbers are the highest and are accounted for by
  memory-map dispatch: its ten exact shared lines are
  address-range headers (`if (address < 0x2000) {`,
  `} else if (address < 0x4000) {`, and siblings), two
  `this.cartridge` assignments, a catch header, a switch header,
  and one method header. none carries implementation content
  beyond the memory map.
- abstract jaccard (0.043–0.053) is the same-machine floor seen
  in the slice 1 game boy check, as expected: the subject is
  the same family core with the color extension, checked against
  the same machine. longest abstract runs (33–64 tokens) are
  register/table shapes any correct implementation shares.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition
  dictates.

## limits, stated plainly

- four references is a sample, not the space of all game boy
  color implementations. a match against an uncompared
  implementation would not be caught by this check.
- the references are not fully independent of each other:
  jsGBC's own readme states its z80 implementation was borrowed
  from GameBoy-Online, so two of the four share ancestry. the
  sample is effectively three lineages, not four.
- two of the four references are typescript-family, not
  javascript; the token method carries over, but a
  javascript-only sample of the same size would be a slightly
  different check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built
  under formal clean-room process with disclosed tooling", not
  "provably uninfluenced".
- repeat per first-party core before any release claim, per
  roadmap.

# clean-room similarity check — gba core, slice 9

run 2027-01-01, after implementation, same method as the checks
above. reference code was fetched (shallow clones) to a scratch
directory outside this repo for automated token comparison only;
no reference code was read by the implementer. subject:
`src/gba-core.js` plus `src/gba-state-schema.js` (34,588 tokens
combined; the state schema is part of the gba manifest component,
so it is checked with the core).

## references compared

four public javascript/typescript gba implementations, core files
each (tests, demos, web shells, glue, and build config excluded):

- endrift/gbajs (commit `0cf0ac7`) — `js/` javascript core
  including `js/video/` (17 files, 75,039 tokens)
- taisel/IodineGBA (commit `a6aa389`) — `IodineGBA/core/`
  javascript core (46 files, 173,396 tokens)
- samuelchen52/gbaemu (commit `02c0182`) — `src/` javascript
  core excluding the tonc demo, the embedded bios file, and the
  vendored lz-string (22 files, 81,094 tokens)
- akatsuki105/wgba (commit `bb8f7b3`) — `src/core/` typescript
  core (17 files, 80,303 tokens)

one of the four is typescript, tokenized identically (type
annotations are extra tokens the subject does not have, which if
anything depresses the match).

## results

| reference | raw 8-gram jaccard | raw shared 8-grams | longest raw run | abstract jaccard | exact shared lines |
|---|---|---|---|---|---|
| endrift/gbajs | 0.0005 | 39 | 17 | 0.0519 | 9 |
| taisel/IodineGBA | 0.0001 | 14 | 9 | 0.0358 | 1 (`return false;`) |
| samuelchen52/gbaemu | 0.0003 | 21 | 16 | 0.0497 | 3 |
| akatsuki105/wgba | 0.0005 | 43 | 15 | 0.0694 | 12 |

reading:

- raw similarity is near zero against all four (jaccard at most
  0.0005). the longest raw token runs (15–17 against three
  references) are runs of zero literals in table rows, identical
  in any implementation that zero-initializes a register or
  channel array inline; the IodineGBA longest run is 9 tokens,
  an else-if header idiom. none is a copied passage.
- exact shared lines are trivial returns, switch headers over
  the obvious variable names (`opcode`, `offset`, `number`), and
  one-line declarations/assignments (`let offset = 0;`,
  `value &= 0xff;`); none carries implementation content beyond
  the machine definition.
- abstract jaccard (0.036–0.069) is the same-machine floor seen
  in prior checks, scaled by a bigger machine: arm+thumb decode,
  a memory map with named regions, io register tables. the
  longest abstract runs (55–79 tokens) are the io register
  zero-initialization table — `name: 0` rows in register-map
  order, a shape any correct implementation of the same machine
  shares.
- no concerning matches. nothing here suggests copied code or
  carried-over structure beyond what the machine definition
  dictates.

## limits, stated plainly

- four references is a sample, not the space of all gba
  implementations. a match against an uncompared implementation
  would not be caught by this check.
- the references are not fully independent of each other:
  wgba's own readme credits endrift/gbajs (and its file layout
  mirrors gbajs), so two of the four share ancestry. the sample
  is effectively three lineages, not four.
- one of the four references is typescript, not javascript; the
  token method carries over, but a javascript-only sample of the
  same size would be a slightly different check.
- token metrics catch textual/structural copying, not influence.
  the standing disclosure stands: two-team ensures process
  separation, not memory separation; the claim remains "built
  under formal clean-room process with disclosed tooling", not
  "provably uninfluenced".
- repeat per first-party core before any release claim, per
  roadmap.
