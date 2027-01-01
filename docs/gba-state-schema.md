# gba state schema

version 1, twin of `src/gba-state-schema.js`; they version together
with the reader behavioral spec (`docs/gba-behavioral-spec.md`
section 13 enumeration).

- encoding: json `{ header, state }`, large byte regions base64.
  canonical byte encoding (fixed field order, fixed widths,
  little-endian integers, booleans as 0/1, masked canonical forms)
  is what the state hash covers and round-trip byte equality is
  checked against. non-canonical encodings are rejected, never
  normalized.
- snapshots are quantum-boundary only. the quantum is exactly one
  frame (280896 cycles) of device time, so the boundary is frame
  start: `ppu.line` and `ppu.cycleInLine` are canonically 0 in a
  snapshot. a cpu unit straddling the boundary lands its effects
  before it and carries remaining cost as `cycleDebt`, charged as
  cpu stall in the next quantum.
- header: core id/version, rom hash/size, backup type/size,
  quantum index, input manifest hash, schema and spec versions,
  completeness, private extension (null), timestamp, audio sample
  rate/mapping, snapshot phase. cartridge configuration is
  re-derived from the rom on restore; the rom hash check makes
  that safe.
- cpu: banked registers (30 words: r0-r7, r8-r12 usr/sys and fiq,
  sp/lr for usr/sys, irq, svc, abt, und), pc, cpsr, five spsrs,
  halt state and wake mask, fault trap, open-bus latch, irq
  dispatch depth. current-bank view is derived.
- memory: ewram 256 kib, iwram 32 kib, palette 1 kib, vram 96 kib,
  oam 1 kib, backup image at the cartridge-declared size.
- i/o: display, background control/scroll, affine matrix,
  reference and internal latched reference points, windows,
  blend, mosaic, sound control, waitcnt, postflg, interrupt
  ie/if/ime, keycnt, serial/rcnt/joy registers, internal memory
  control, serial completion countdown.
- dma: four channels, register values plus internal latched
  source/destination/count and enable state. timers: reload, live
  counter, control, prescaler phase.
- sound: psg register image, wave ram both banks (32 bytes), four
  channel runtime states (frequency, phase, length, envelope,
  sweep, wave position, lfsr, active/dac), frame sequencer step
  and phase, direct-sound fifos (contents normalized to queue
  order, occupancy, held sample), resampler phase.
- backup device: flash mode/bank/command state, eeprom protocol
  state and inferred size.
- declared schema fields beyond the spec enumeration:
  `cycleDebt`, `cpu.haltWakeMask`, `cpu.fault*`,
  `cpu.irqDispatchDepth`, `io.serialCycles`, `sound.sampleAcc`,
  `backupDev.eepromSize`. no private extension.
- derived, not state: emitted frame/audio, dispstat flags,
  keyinput (from `inputMask`), soundcnt_x active flags, cartridge
  configuration, shell bookkeeping.
