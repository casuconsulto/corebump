# nes state schema

schema id `corebump.nes.state`, version 1, behavioral spec
version 1. machine-readable twin: `src/nes-state-schema.js`
(`NES_STATE_SCHEMA`, `encodeNesState`, `decodeNesState`,
`encodeNesCanonicalBytes`, `computeNesStateHash`). snapshots are
taken at quantum boundaries only.

## snapshot shape

`{header, state}` as json. byte regions are base64 strings.
the header carries core id/version, rom hash and size, mapper
number/name, prg/chr sizes, chr-ram flag, prg ram size, battery
and four-screen flags, quantum index, input manifest hash, state
schema and behavioral spec versions, completeness `complete`,
private extension `null`, timestamp, audio sample rate and
mapping, and snapshot phase. the timestamp is presentation
metadata: it is excluded from the state hash and from canonical
byte equality.

## state enumeration

complete machine state, no unlabeled private extension:

- position: loaded flag, quantum index, total cpu cycles,
  scanline, dot, frame parity, reset pending cycles.
- cpu: a, x, y, sp, pc, normalized p (bit 5 set, bit 4 clear),
  pending nmi latch, fault (`{code, opcode, pc}` or null; fault pc
  must equal cpu pc).
- memory: 2 kb internal ram, prg ram (size from cartridge),
  persistent dirty flag.
- input: last held masks per port, controller strobe, latched
  masks, shift positions.
- ppu: control, mask, vblank/sprite-0/overflow flags, oam
  address, loopy v/t/x/w, read buffer, 256-byte oam (attribute
  bytes masked $e3), 32-byte palette (6-bit entries, mirrors
  agreeing), 4 kb nametable store (pages c/d zero unless
  four-screen), chr ram when the cartridge declares it, and the
  in-progress frame buffer (256x240 6-bit indices).
- apu: enable bits, two pulse channels (duty, halt, constant
  volume, volume/envelope period, sweep fields, period, length,
  timer, duty step, envelope divider/decay/start, sweep divider/
  reload), triangle (control, linear reload value/counter/reload
  flag, period, length, timer, step), noise (halt, constant
  volume, volume, mode, period index, length, timer, lfsr,
  envelope state), dmc (irq enable, loop, rate index, level,
  sample address/length registers, current address, bytes
  remaining, shift register, bits remaining, buffer byte/empty,
  irq flag, fetch pending), frame counter (mode, inhibit, irq
  flag, position), sample phase accumulator.
- mapper: exactly the fields of the cartridge's mapper, absent
  for other mappers (not zero filler):
  - 0 nrom: no fields.
  - 1 mmc1: shift value/count (canonical partial shift), control,
    chr bank 0/1, prg bank.
  - 2 uxrom: bank. 3 cnrom: chr bank.
  - 4 mmc3: bank select, eight bank registers, mirroring,
    prg ram control (only bits 7-6), irq latch, counter, reload
    request, irq enabled, irq pending.
  - 7 aorom: bank, single-screen page.

derived values are not state: bank offsets, mirroring page
selection, palette rgb presentation, and the completed frame
(emitted at the quantum boundary) are computed from state plus
cartridge.

## labeled schema fields beyond the spec enumeration

declared in `docs/nes.md` as spec defects, not private
extensions: `apu.enableBits`, `resetPendingCycles`, `inputMasks`,
and `framePixels` (in-progress frame). each is required for
restore-continue hash equality under the declared timing model.

## canonical encoding and hash

canonical bytes: fixed field order and widths, little-endian,
booleans as 0/1, masked/mirrored forms as stored. the state hash
is sha256 over the schema version, the cartridge configuration
text, and the canonical bytes; it excludes timestamp, core
identity, and core version. snapshot/restore round-trip is
byte-equal on canonical bytes, and restore-continue is hash-equal
against a never-stopped run (tested in
`tests/nes-runtime.test.mjs`).

## rejection rules

restore validates before mutating; a rejected snapshot leaves the
machine untouched. rejected, by name: wrong rom hash, unknown or
missing fields anywhere (including mapper fields for the wrong
mapper), out-of-range values, non-canonical base64, unnormalized
p, fault pc disagreeing with cpu pc, oam attribute bits 4:2 set,
palette entries above 6 bits or mirrors disagreeing, nametable
pages c/d nonzero without four-screen, frame pixels above 6 bits,
non-canonical mmc1 shift, mmc3 prg ram control bits outside 7-6,
reset pending cycles other than 0 or 7, frame counter position
out of range for its mode.
