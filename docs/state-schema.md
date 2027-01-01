# universal chip-8 state schema

schema id: `corebump.chip8.state`
schema version: 1
behavioral spec version: 1
status: published for slice zero; the machine-readable form is
`STATE_SCHEMA` in `src/state-schema.js`, and this document is its
human-readable twin. they version together with the behavioral spec.

## completeness

complete. every mutable machine field in the behavioral spec's state
enumeration is in the snapshot body. there is no core-private
extension in slice zero; the snapshot header carries a labeled
`privateExtension` section whose value is `null`, so inter-core
restore loses nothing. a second core restoring this snapshot and
continuing must produce the identical state-hash sequence; that is the
conformance test the schema exists to make possible.

snapshots are taken and restored only at quantum boundaries.
`executionPhase` carries the single canonical value `boundary` and
`remainingBudget` is canonically the full instruction budget (12). a
snapshot whose phase is not the boundary value is rejected without
mutation. mid-quantum snapshots are not supported in slice zero.

## declared encoding choices

changing any of these is a schema version bump:

- snapshot encoding: a json object `{ header, state }`. memory and
  display are base64 strings. display pixels pack one bit per pixel,
  row-major from the top-left, most significant bit leftmost within
  each byte: 2048 pixels in 256 bytes, no padding bits.
- fault code encoding: the strings `stack_overflow`,
  `stack_underflow`, `invalid_opcode`, or `null` when not faulted.
- program hash: sha-256 of the program image bytes, hex.
- state hash: sha-256 of the canonical json (recursively sorted keys)
  of schema version, quirk declarations, instruction budget, random
  algorithm identifier, and the full mutable state. it excludes the
  timestamp and core identity/version.
- quantum index is a json number, exact up to 2^53 - 1.

## snapshot header

validated on restore; any mismatch rejects the restore without
mutating the current machine.

| field | meaning |
| --- | --- |
| `coreId`, `coreVersion` | core identity and version that took the snapshot |
| `romHash`, `romSize` | program image hash and size; must match the loaded program |
| `quantumIndex` | quanta completed when the snapshot was taken |
| `inputManifestHash` | hash of the declared input subset (the sixteen keys) |
| `stateSchemaVersion` | this schema's version |
| `behavioralSpecVersion` | behavioral spec version the core implements |
| `completeness` | `complete` in slice zero |
| `privateExtension` | labeled core-private section; `null` in slice zero |
| `timestamp` | informational only; excluded from equality and hashing, never an input to execution |
| `profile`, `quirks` | quirk profile name and each individual quirk declaration |
| `instructionBudget` | instructions per quantum (12) |
| `fontBase`, `loadAddress` | `0x050` and `0x200` |
| `rngAlgorithm`, `seed` | `xorshift32-13-17-5-msb-v1` and the session seed |

## snapshot body

every field is required; ranges are part of the schema and an
out-of-range or non-canonical field rejects the restore without
mutation.

| field | range / shape | notes |
| --- | --- | --- |
| `loaded` | boolean | whether a program image has been loaded |
| `memory` | 4096 bytes, base64 | whole address space, font area and overwrites included |
| `registers` | 16 bytes | `v0` to `vf` in register order |
| `indexRegister` | 0 to 65535 | full 16 bits, not masked |
| `programCounter` | 0 to 4095 | next instruction, or the faulting/waiting instruction |
| `stack` | 16 addresses, each 0 to 4095 | slots at or above `stackDepth` canonically zero |
| `stackDepth` | 0 to 16 | |
| `delayTimer`, `soundTimer` | 0 to 255 | value as of the last tick or set |
| `display` | 64 by 32 pixels, base64 packed bits | row-major from the top-left |
| `rngState` | unsigned 32-bit, nonzero | current generator state, not the seed |
| `quantumIndex` | unsigned count | increments even while faulted or waiting |
| `keyWait.phase` | `not-waiting` / `waiting-for-press` / `waiting-for-release` | |
| `keyWait.destination` | 0 to 15 | canonically 0 when not waiting |
| `keyWait.capturedKey` | 0 to 15 | meaningful only in waiting-for-release; canonically 0 otherwise |
| `lastInputMask` | 16 bits | mask of the most recently completed quantum; zero before the first |
| `fault.code` | `null` or one of the three fault codes | |
| `fault.pc`, `fault.opcode` | 0 to 4095, 16-bit word | meaningful only when faulted; canonically 0 otherwise |
| `executionPhase` | `boundary` | the only value in slice zero |
| `remainingBudget` | 12 | canonically the full budget at a boundary |

## canonical form and equality

canonicalization rules (zeroed unused stack slots, zeroed wait and
fault fields when inactive) make two snapshots of the same machine
state byte-identical under this encoding. state equality is
field-by-field equality of the mutable state under the same
configuration. non-canonical snapshots are rejected, not repaired.

## derived and host state, explicitly not in the schema

tone-active per quantum (derived from the sound timer and fault
flag), audio waveform phase (absent by design; samples are a
deterministic function of configuration, tone flag, and quantum
index), display-dirty flags, wall-clock time, rendering colors and
scale, physical control mapping, and shell library data. none of
these is machine state and none is an input to execution.

## state-schema paths

inspection tooling addresses state by path into the encoded state
object: `registers[0]`, `memory[0x210]` (memory resolves through the
base64 decode), `delayTimer`, `keyWait.phase`, and so on. atlas data
packs pair a machine address with one of these paths; see
`src/atlas.js`.
