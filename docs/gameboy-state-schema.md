# universal game boy (dmg) state schema

schema id: `corebump.gameboy.state`
schema version: 2
behavioral spec version: 1 (`docs/gameboy-behavioral-spec.md`,
reader-side, commit `9aa2bbe`), link spec version 1
(`docs/gameboy-link-spec.md`, reader-side, commit `3272946`)
status: published for slice 1, version 2 for the slice 2 link
cable; the machine-readable form is
`GAMEBOY_STATE_SCHEMA` in `src/gameboy-state-schema.js`, and this
document is its human-readable twin. they version together with the
behavioral spec.

## completeness

complete. every mutable machine field in the behavioral spec's state
enumeration is in the snapshot body. there is no core-private
extension in slice 1; the snapshot header carries a labeled
`privateExtension` section whose value is `null`, so inter-core
restore loses nothing. a second core restoring this snapshot and
continuing must produce the identical state-hash sequence; that is
the conformance test the schema exists to make possible.

snapshots are taken and restored only at quantum boundaries (one
quantum is one video frame, 70,224 t-cycles, beginning at scanline 0
dot 0). `executionPhase` carries the single canonical value
`boundary`; a snapshot whose phase is not the boundary value is
rejected without mutation. mid-quantum snapshots are not supported.

two fields extend the spec enumeration where the spec text and the
boundary rule conflict, declared here rather than hidden:
`haltBugFetchPending` may be true at a boundary when `HALT` ends
exactly on it, and `dma.startDelayM` carries the not-yet-started
portion of a dma transfer written at the end of a quantum.
`mode3EndDot` carries the captured mode 3 length for the current
line, and `windowLineCounter` may reach 144 after the last visible
line before the frame wrap resets it.

version 2 adds the link state the amendment enumerates:
`serial.active` now means armed on either clock (agreeing with
`SC` bit 7), `serial.bitsRemaining` runs 1–8 while active,
`serial.phaseT` is t-cycles toward the next pulse, and
`serial.clockSource` names the endpoint generating pulses — the
field the two `SC` values alone cannot express in the
both-internal case. phase is canonically zero unless this endpoint
is the clock source. the header gains `snapshotKind: 'lone'`; a
coupled pair snapshot is a session envelope carrying two lone
snapshots plus link state, and restoring either kind as the other
is a named error.

## declared encoding choices

changing any of these is a schema version bump:

- snapshot encoding: a json object `{ header, state }`. video ram,
  work ram, oam, high ram, cartridge ram, and wave ram are base64
  strings. frame pixels pack two bits per pixel, row-major from the
  top-left, most significant pair first within each byte: 160 by 144
  pixels in 5760 bytes, no padding bits.
- fault code encoding: the string `invalid_opcode`, or `null` when
  not faulted.
- cartridge hash: sha-256 of the cartridge image bytes, hex.
- state hash: sha-256 of the canonical json (recursively sorted
  keys) of schema version, behavioral spec version, cartridge
  configuration (rom hash, size, type, ram size), audio sample rate
  and mapping identifier, and the full mutable state. it excludes
  the timestamp and core identity/version.
- audio: 48,000 samples per second stereo, mapping
  `centered-unipolar-v1` (see `docs/gameboy.md`). the fractional
  sample accumulator is an integer phase numerator: each t-cycle
  adds the sample rate, a sample is emitted whenever the numerator
  reaches the system clock rate (4,194,304) and the clock rate is
  subtracted. emitted sample counts over any number of quanta are
  therefore `floor((phase + quanta * 70224 * rate) / clock)` exactly.
- quantum index is a json number, exact up to 2^53 - 1.

## snapshot header

validated on restore; any mismatch rejects the restore without
mutating the current machine. core identity and version are recorded
for provenance; restore validates the configuration fields (schema
and spec versions, cartridge, input manifest, audio) rather than
the producing core's identity, so a conforming second core can
restore the snapshot.

| field | meaning |
| --- | --- |
| `coreId`, `coreVersion` | core identity and version that took the snapshot |
| `romHash`, `romSize` | cartridge image hash and size; must match the loaded cartridge |
| `cartridgeType`, `cartridgeRamSize`, `battery` | header configuration; must match the loaded cartridge |
| `quantumIndex` | quanta completed when the snapshot was taken |
| `inputManifestHash` | hash of the declared input subset (the eight joypad bits) |
| `stateSchemaVersion` | this schema's version |
| `behavioralSpecVersion` | behavioral spec version the core implements |
| `completeness` | `complete` in slice 1 |
| `privateExtension` | labeled core-private section; `null` in slice 1 |
| `timestamp` | informational only; excluded from equality and hashing, never an input to execution |
| `audioSampleRate`, `audioMapping` | declared sample rate and mapping identifier |
| `snapshotPhase` | `quantum-boundary-only` |
| `snapshotKind` | `lone`; pair snapshots are session envelopes, never lone snapshots |

## snapshot body

every field is required; ranges are part of the schema and an
out-of-range or non-canonical field rejects the restore without
mutation. the machine-readable field list with ranges is
`GAMEBOY_STATE_SCHEMA.stateFields` in `src/gameboy-state-schema.js`.
in summary:

- cpu: registers `a b c d e h l f` (`f` low nibble canonically
  zero), `sp`, `pc`, `ime`, `pendingEi`, `halted`,
  `haltBugFetchPending`, `stopped`, `ieBits` and `ifBits` (five bits
  each, high bits canonically zero), `loaded`.
- memory: `vram` 8192 bytes, `wram` 8192 bytes (echo ram is a
  mirror, not state), `oam` 160 bytes, `hram` 127 bytes,
  `cartridgeRam` at the declared ram size (0, 512 for the mbc2
  internal nibble cells — one nibble per byte, high nibble
  canonically zero — 2048, 8192, 32768, 65536, or 131072 bytes,
  all banks).
- cartridge controller union: exactly one member is live and the
  others are canonical, a non-canonical member rejects. `mbc`
  (mbc1): `ramEnabled`, `lowBankBits` (1 to 31, never zero),
  `highBankBits` (0 to 3), `mode` (0 or 1). `mbc2`: `ramEnabled`,
  `romBank` (1 to 15, stored unmasked); the cells are
  `cartridgeRam`. `mbc5`: `ramEnabled`, `romBank` (0 to 511),
  `ramBank`, `rumble`. `mbc3`: as its amendment states. the
  `mbc2`/`mbc5` members are additive: absent in older snapshots
  they decode canonical. canonical forms are the disabled/bank-1
  (mbc5 romBank 1, ramBank 0, rumble false) values.
- io: stored register fields only (`joypadSelect`, `sb`, `scBits`,
  `tma`, `tac`, `lcdc`, `statEnable`, `scy`, `scx`, `lyc`, `bgp`,
  `obp0`, `obp1`, `wy`, `wx`, `dmaLast`, and the audio registers
  `nr10` to `nr51`); read masks are applied on read, unused stored
  bits are canonically zero.
- timers, serial, joypad: full 16-bit `divider`, `tima`, timer
  overflow pending flag and remaining t-cycles, serial active flag
  (either clock), bits remaining, bit phase, and clock-source flag,
  `joypadPreviousLines`, `lastInputMask`.
- picture and dma: `lcdOn`, `ly`, `dot`, `mode` (must agree with
  `ly`, `dot`, `mode3EndDot`, and `lcdOn`), `mode3EndDot`,
  `windowLineCounter`, `windowDrawnThisLine`, `statLinePrevious`,
  `framePixels`, `dma.active`, `dma.sourceBase`, `dma.nextIndex`,
  `dma.startDelayM`.
- audio: `audio.power`, `audio.frameSequencerStep` (next step to
  clock), `audio.waveRam` 16 bytes, four channel entries (active,
  dac-on derived and validated, timer countdown, length counter,
  plus duty position, envelope volume and timer, sweep shadow,
  timer, enabled and negate-used for channel 1, sample position for
  channel 3, lfsr for channel 4), `audio.samplePhaseNumerator`.
- session and fault: `quantumIndex`, `fault.code` / `fault.pc` /
  `fault.opcode` (canonically zero when not faulted),
  `persistentDirty`, `executionPhase`.

## canonical form and equality

canonicalization rules (zeroed unused bits, zeroed inactive serial,
timer-overflow, dma, and fault fields, mode agreeing with line and
dot, channel dac-on agreeing with the stored registers) make two
snapshots of the same machine state byte-identical under this
encoding. state equality is field-by-field equality of the mutable
state under the same configuration. non-canonical snapshots are
rejected, not repaired.

## derived and host state, explicitly not in the schema

the emitted shade frame once handed to the shell and shell colors
and scaling; audio device buffers and shell volume; wall-clock
time, host pacing, physical control mapping, and shell library
data; cartridge rom bytes (identified by hash); echo ram contents
(a mirror); the coincidence flag (derived from `ly` and `lyc`).
none of these is machine state and none is an input to execution.
