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
