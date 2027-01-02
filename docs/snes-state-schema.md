# snes state schema

schema id `corebump.snes.state`, version 1, behavioral spec
version 1. machine-readable twin: `src/snes-state-schema.js`
(one schema tree drives encode, decode/validate, and canonical
bytes). snapshots are taken at quantum boundaries only.

## snapshot shape

`{header, state}` as json. byte regions are base64 strings.
the header carries core id/version, rom hash (over the stripped
image) and size, mapping, sram size, battery flag, quantum
index, input manifest hash, state schema and behavioral spec
versions, completeness `complete`, private extension `null`,
timestamp, audio sample rate (32000) and mapping
(`snes-dsp-declared-approx-stereo-int16-v1`), and snapshot
phase. the timestamp is presentation metadata: excluded from
the state hash and from canonical byte equality. cartridge
configuration is re-derived from the rom on restore, never
trusted from the snapshot.

## state enumeration

complete machine state, no unlabeled private extension:

- position: loaded flag, quantum index, frame phase, spc
  remainder (may be negative: debt from a straddling spc
  instruction), dsp sample accumulator, reset pending master
  cycles, field parity, persistent dirty flag, held input masks.
- cpu: a, x, y, s, d, pc, pbr, dbr, p, emulation flag, halted
  state, nmi flag/asserted, timer irq flag.
- cpu registers: nmitimen, wrio, multiply/divide operands,
  results, pending results and busy window/kind, h/v time,
  memsel, auto-joy visible and pending values with busy window,
  wram port address.
- memory: 128 kb wram, sram (size from cartridge).
- ppu: inidisp, obsel, oam address/rotation/reload/pair latch/
  first-sprite (additive, older snapshots decode as 0),
  bgmode, mosaic, bg tilemap/char bases, scroll values and
  shared latch phase, vmain, vmadd, vram prefetch pair, mode 7
  select/matrix/center, cgadd and cgram latches, window
  selects/positions/logic, tm/ts/tmw/tsw, cgwsel, cgadsub,
  fixed color, setini, counter latches and phases, stat77
  flags, frame hires flag, lines rendered, and the in-progress
  frame buffer (512x239 rgb888).
- ppu memory: 64 kb vram, 544 byte oam, 512 byte cgram.
- dma: hdmaen and frame-latched hdmaen; per channel dmap, bbad,
  a1t, a1b, das, dasb, a2a, ntrl, storage, and hdma
  active/ended/first-line/data/length.
- joypads: strobe, latched masks, serial positions.
- audio: spc700 a/x/y/sp/pc/psw, halted, ipl mode/destination/
  index/last echo, control, dsp address, ports in/out, aux
  storage, timer targets/internal/output/phase, 64 kb audio
  ram, 128 dsp registers, eight voice runtime states (brr
  address, sample position, decoded block, filter history,
  envelope level/phase/tick, key-on pending, ended, last out),
  endx, noise lfsr/tick, echo position.

## canonical form and validation

canonical bytes are fixed order and width, little-endian,
booleans 0/1; the state hash is sha256 over schema/cartridge
configuration plus canonical bytes. decode rejects unknown or
missing fields, out-of-range values, non-canonical base64, and
cross-field violations without mutating the machine, including:
emulation mode requires m/x set and stack high byte `$01`; x
flag set requires index high bytes zero; reset charge is 0 or
56; multiply/divide busy kind and window agree; auto-joy
pending equals visible when not busy; oam/cgram latches are
canonically zero when idle; frame rows past lines rendered are
zero; hdma active/ended/data-length agree; an ended dsp voice
has zero envelope.

declared schema-extension fields where the reader spec's
enumeration omitted state its text requires: `cpu.nmiAsserted`,
auto-joy pending values/window, multiply/divide pending
results/busy kind, `dma.hdmaenFrame`, per-channel hdma
data/length/first-line, `inputMasks`, `resetPendingMaster`,
`audio.timerPhase`, and the in-progress frame fields. see
`docs/snes.md` spec defects.
