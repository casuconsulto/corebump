// nes (ntsc) core, slice 6. built from the reader-side behavioral
// spec (docs/nes-behavioral-spec.md version 1, commit b4e1c75) and
// the corebump platform spec only, under the formal two-team
// clean-room process. implements exactly the mandatory core subset,
// plus declared optional capabilities (inspection state/memory,
// mutator poke, recorded reset event) that first-party tooling uses
// through the same public api as everyone else. no reference emulator
// code was read or fetched; mappers {0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113} are declared
// capabilities and everything outside the named set is refused by
// name at load.
//
// declared implementer choices (the spec's open choices and defects,
// each also declared in the manifest and docs/nes.md):
// - quantum boundary phase: an instruction, interrupt dispatch, or
//   oam dma halt that straddles the frame boundary completes whole;
//   the overshoot dots are carried phase (scanline/dot state), as the
//   spec timing model states. the spec's "0, 1, or 2 dots" overshoot
//   bound does not hold when a 513/514-cycle dma halt straddles; the
//   carried phase can then sit a few scanlines into the next frame,
//   and the in-progress frame buffer is state so those lines are not
//   lost or double-emitted. logged as a spec defect.
// - apu channel enable bits are state (apu.enableBits): the spec
//   schema claims they are derivable from length counters, but a
//   length-load write must know whether its channel is enabled while
//   the length counter is still 0. logged as a spec defect.
// - reset is a recorded event at a quantum boundary (core.reset(),
//   runtime mutator { type: 'reset' }); its 7 cycles are queued in
//   resetPendingCycles and charged into the next quantum.
// - palette rgb for the shell is generated from a hue/luminance
//   formula as presentation data; the core emits 6-bit palette
//   indices and claims no master palette.
// - error surface: thrown Error objects with a stable `code` string
//   (load-rejected, restore-rejected, undeclared-input, and friends).
//   rejected loads and restores never mutate the machine and name
//   their reason; cartridge refusals carry the spec's refusal name
//   (unsupported-mapper-<n>, nes-2.0-header, pal-only, ...) in the
//   message.
// - snapshots: quantum-boundary only, complete, no private extension
//   (see src/nes-state-schema.js).
// - subsystem advance granularity: per cpu cycle for apu timers,
//   frame counter, dmc, sample phase, and ppu dots; bus effects of
//   an instruction land as a unit before its cycle span advances,
//   per the spec instruction-boundary ordering simplification.

import { nesAccuracyDeclaration } from './accuracy.js';
import { sha256Hex } from './hash.js';
import {
  NES_CONTROLLER_FIELDS,
  NES_FIELDS,
  NES_INPUT_MANIFEST,
  NES_PORT_IDS,
  NES_PORT_MANIFESTS,
  nesFrameValuesToMasks,
  nesPortValuesToMask,
} from './input.js';
import {
  NES_AUDIO_MAPPING_ID,
  NES_AUDIO_SAMPLE_RATE,
  NES_BEHAVIORAL_SPEC_VERSION,
  NES_CPU_CLOCK_HZ,
  NES_FRAME_DOTS,
  NES_STATE_SCHEMA_VERSION,
  NES_VIDEO_HEIGHT,
  NES_VIDEO_WIDTH,
  computeNesStateHash,
  decodeNesState,
  defaultMapperState,
  encodeNesState,
} from './nes-state-schema.js';

export const NES_CORE_ID = 'corebump.nes';
export const NES_CORE_VERSION = '0.1.0';
export const NES_QUANTUM_HZ = NES_CPU_CLOCK_HZ / (NES_FRAME_DOTS / 3);

// shell presentation palette: 64 rgb triples generated from hue and
// luminance steps. this is a declared approximation for display
// only; emitted pixels are palette indices and no master-palette
// claim is made (behavioral spec, ppu output contract).
function nesPresentationPalette() {
  const palette = [];
  const luminance = [0.16, 0.38, 0.62, 0.86];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 16; column += 1) {
      if (column === 0) {
        const grey = Math.round(luminance[row] * 255);
        palette.push([grey, grey, grey]);
      } else if (column >= 13) {
        palette.push([0, 0, 0]);
      } else {
        const hue = ((column - 1) / 12) * Math.PI * 2 - Math.PI / 3;
        const level = luminance[row];
        const swing = 0.34 * (1 - Math.abs(level - 0.5));
        const channel = (phase) => Math.max(0, Math.min(255, Math.round(
          (level + swing * Math.cos(hue + phase)) * 255,
        )));
        palette.push([channel(0), channel((Math.PI * 2) / 3), channel((Math.PI * 4) / 3)]);
      }
    }
  }
  return palette;
}

export const NES_VIDEO = {
  width: NES_VIDEO_WIDTH,
  height: NES_VIDEO_HEIGHT,
  format: 'palette-index-6bit-per-pixel',
  paletteEntries: 64,
  paletteRgb: nesPresentationPalette(),
  paletteNote: 'shell presentation approximation generated from hue/luminance steps; the core emits 6-bit palette indices and claims no master palette',
};

export const NES_AUDIO = {
  sampleRate: NES_AUDIO_SAMPLE_RATE,
  channels: 1,
  mapping: NES_AUDIO_MAPPING_ID,
  sampleFormat: 'int16-unipolar',
  sampling: 'point sampling of the declared nonlinear dac approximation at 48000 hz, quantized to unipolar int16 [0, 32767]; no analog filtering',
};

export const NES_MAPPER_CAPABILITIES = [
  {
    id: 'mapper-0-nrom', number: 0, name: 'NROM',
    prgBanking: '16 kb mirrored at $8000/$c000 or 32 kb straight; other sizes refused by name',
    chrBanking: '8 kb chr rom or ram fixed; other chr sizes refused by name',
    mirroring: 'header horizontal/vertical/four-screen, fixed',
    prgRam: 'only when the header declares it',
    irq: 'none',
    busConflicts: 'not applicable (no registers)',
  },
  {
    id: 'mapper-1-mmc1', number: 1, name: 'MMC1',
    prgBanking: 'serial-loaded control/chr/prg registers; 32 kb mode or 16 kb modes with first/last bank fixed',
    chrBanking: 'one 8 kb bank or two 4 kb banks',
    mirroring: 'register-controlled: single-screen low/high, vertical, horizontal',
    prgRam: '8 kb present by declared choice; prg bank bit 4 disables it',
    irq: 'none',
    busConflicts: 'not applicable; consecutive-write suppression unmodeled (declared simplification)',
  },
  {
    id: 'mapper-2-uxrom', number: 2, name: 'UxROM',
    prgBanking: '16 kb bank at $8000 selected by write (full byte modulo bank count), last bank fixed at $c000',
    chrBanking: '8 kb chr ram fixed (chr rom mapped read-only when the header supplies it)',
    mirroring: 'header horizontal/vertical/four-screen, fixed',
    prgRam: 'only when the header declares it',
    irq: 'none',
    busConflicts: 'unmodeled by declaration; written value taken as-is',
  },
  {
    id: 'mapper-3-cnrom', number: 3, name: 'CNROM',
    prgBanking: 'fixed like nrom (16 kb mirrored or 32 kb); other sizes refused by name',
    chrBanking: '8 kb chr bank selected by write (full byte modulo bank count)',
    mirroring: 'header horizontal/vertical/four-screen, fixed',
    prgRam: 'only when the header declares it',
    irq: 'none',
    busConflicts: 'unmodeled by declaration; written value taken as-is',
  },
  {
    id: 'mapper-4-mmc3', number: 4, name: 'MMC3',
    prgBanking: 'four 8 kb windows, two prg modes (r6/r7 plus fixed second-to-last/last)',
    chrBanking: 'two 2 kb banks (r0/r1, bit 0 ignored) plus four 1 kb banks (r2-r5), chr inversion swaps halves',
    mirroring: 'register-controlled vertical/horizontal (inert under four-screen)',
    prgRam: '8 kb present by declared choice, gated by $a001 enable/write-protect',
    irq: 'scanline counter clocked once per rendered scanline by declared model; latch/reload/enable/acknowledge registers',
    busConflicts: 'not applicable',
  },
  {
    id: 'mapper-7-aorom', number: 7, name: 'AOROM',
    prgBanking: '32 kb bank at $8000 selected by write bits 3:0 modulo bank count',
    chrBanking: '8 kb chr ram fixed (chr rom mapped read-only when the header supplies it)',
    mirroring: 'single-screen page a/b selected by write bit 4',
    prgRam: 'only when the header declares it',
    irq: 'none',
    busConflicts: 'unmodeled by declaration; written value taken as-is',
  },
  ...[[6,'MAGIC-CARD'],[11,'COLOR-DREAMS'],[15,'MULTICART'],[17,'SUPER-MAGIC-CARD'],[34,'BNROM-NINA'],[66,'GXROM'],[71,'CAMERICA'],[79,'NINA-03-06'],[113,'HES-NTD8']].map(([number,name])=>({
    id:`mapper-${number}-${name.toLowerCase()}`,number,name,
    prgBanking:'per docs/nes-mapper-batch1-spec.md',chrBanking:'per docs/nes-mapper-batch1-spec.md',
    mirroring:'per docs/nes-mapper-batch1-spec.md',prgRam:'per docs/nes-mapper-batch1-spec.md',
    irq:number===6||number===17?'16-bit counter, cpu-cycle or scanline-granular a12 source':'none',
    busConflicts:[11,15,34,66].includes(number)?'unmodeled by declaration; written value taken as-is':'not applicable',
  })),
];

export function nesDeclaration() {
  return {
    identity: { id: NES_CORE_ID, name: 'corebump nes core', version: NES_CORE_VERSION },
    kind: 'core',
    system: 'NES (NTSC)',
    behavioralSpecVersion: NES_BEHAVIORAL_SPEC_VERSION,
    mediaFormats: [
      {
        id: 'ines-cartridge-image',
        extensions: ['.nes'],
        format: 'iNES: 16-byte header, optional 512-byte trainer, prg rom in 16 kb units, chr rom in 8 kb units (0 = 8 kb chr ram)',
        mapperCapabilities: NES_MAPPER_CAPABILITIES,
        supportedMappers: NES_MAPPER_CAPABILITIES.map((m)=>m.number).sort((a,b)=>a-b),
        absentMappers: 'every mapper outside {0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113} is absent and refused at load by number (unsupported-mapper-<n>); expansion audio, fds, and coprocessors are absent',
        refusedHeaders: 'nes 2.0 headers refused by name (nes-2.0-header); vs. system and playchoice-10 refused by name; pal-only headers refused by name (ntsc core); malformed, truncated, and trailing-bytes images refused by name',
        archaicHeaders: 'bytes 12-15 nonzero: mapper high nibble, prg ram size, and tv fields ignored per the format cleanup rule',
        bankMasking: 'every selected bank number is reduced modulo the number of banks of that size present',
      },
    ],
    inputPorts: NES_PORT_IDS.map((portId, index) => ({
      id: portId,
      extension: null,
      fields: [...NES_CONTROLLER_FIELDS],
      manifestHash: NES_PORT_MANIFESTS[index].hash,
      frameFieldPrefix: `port${index + 1}.`,
      sampling: 'one input frame per quantum carrying both ports (sixteen declared fields, two packed bytes), held constant for the quantum; controller strobe/shift operates against the held frame',
      basePadMapping: 'dpad to dpad, face.1 to button.a, face.2 to button.b, start to start, select to select, per port; the other six face buttons, sticks, bumpers, triggers, and home are unserved. translation happens before a frame exists',
      oppositeDirections: 'passed through as declared; the core does not sanitize opposite d-pad directions',
      shiftOrder: 'a, b, select, start, up, down, left, right, then 1s',
    })),
    inputFrame: {
      port: NES_INPUT_MANIFEST.port,
      fields: [...NES_FIELDS],
      manifestHash: NES_INPUT_MANIFEST.hash,
      encoding: 'packed-bits-canonical-order-v1, two bytes: port 1 fields then port 2 fields',
    },
    capabilities: {
      provided: [
        { id: 'core.declare', apiVersion: 1, mandatory: true },
        { id: 'core.load-media', apiVersion: 1, mandatory: true },
        { id: 'core.set-inputs', apiVersion: 1, mandatory: true },
        { id: 'core.run-quantum', apiVersion: 1, mandatory: true },
        { id: 'core.emit-video-audio', apiVersion: 1, mandatory: true },
        { id: 'core.persistent-storage-handshake', apiVersion: 1, mandatory: true, present: true },
        { id: 'core.snapshot-restore', apiVersion: 1, mandatory: true },
        { id: 'core.determinism', apiVersion: 1, mandatory: true },
        { id: 'inspection.state', apiVersion: 1, mandatory: false },
        { id: 'inspection.memory', apiVersion: 1, mandatory: false },
        { id: 'mutator.poke', apiVersion: 1, mandatory: false },
        { id: 'mutator.reset', apiVersion: 1, mandatory: false },
        ...NES_MAPPER_CAPABILITIES.map((mapper) => ({
          id: mapper.id, apiVersion: 1, mandatory: false,
        })),
      ],
      required: [],
    },
    accuracy: nesAccuracyDeclaration(),
    quantum: {
      definition: 'one ntsc video frame: 262 scanlines of 341 dots (89342 dots; 89341 on odd frames with background rendering enabled)',
      hz: NES_QUANTUM_HZ,
      dots: NES_FRAME_DOTS,
      cpuCycles: NES_FRAME_DOTS / 3,
      boundary: 'carried phase: a straddling instruction/dispatch/dma halt completes whole and overshoot dots carry into the next quantum; boundary scanline/dot are snapshot state',
      inputSampling: 'one sixteen-field input frame per quantum, held constant; a press present in no frame is never observed',
      resetEvent: 'reset takes effect at a quantum boundary as a recorded mutator event; its 7 cycles are charged into the next quantum. power-on is construction of a fresh machine (shell recreates the instance)',
    },
    video: { ...NES_VIDEO },
    audio: { ...NES_AUDIO },
    persistentStorage: {
      present: true,
      handshake: 'when the header battery bit is set, the core exposes the prg ram bytes (8192) plus a dirty signal; the shell owns storage, namespaces bytes by rom hash, and supplies initial bytes of exactly the declared size at load. volatile prg ram (battery bit clear) is snapshot state only and declares no persistent bytes',
      battery: 'declared per cartridge in the load result and snapshot header',
      snapshotRule: 'snapshots carry prg ram contents; restoring does not by itself mark persistent bytes dirty, the first subsequent cpu write that changes prg ram does',
      trainer: 'a present trainer is loaded into prg ram at $7000-$71ff at power-on, after persistent bytes are supplied (trainer wins in its range)',
    },
    declarations: {
      bootState: 'declared power-on state: a=x=y=0, sp=$fd, normalized p=$24, pc from reset vector, ram/prg ram/chr ram/nametable/palette/oam zeroed (persistent bytes and trainer excepted), ppu control/mask 0, apu silent with frame counter in 4-step mode and irq inhibited, frame parity even',
      faultModel: 'unofficial-opcode only: deterministic fault recording opcode and pc, pc does not advance, cpu execution stops, ppu/apu time free-runs to each quantum boundary; only power-on construction or a reset event clears it',
      snapshotPhase: 'quantum-boundary only',
      snapshotCompleteness: 'complete; no core-private extension',
      stateSchemaVersion: NES_STATE_SCHEMA_VERSION,
      errorSurface: 'thrown Error with a stable code string; rejected loads and restores name their reason (cartridge refusals carry the refusal name) and do not mutate the machine',
      timingModel: 'instruction-granular against a dot counter: bus effects land as a unit, then ppu/apu time advances by the cycle count applying scheduled events in order; scanline-granularity rendering',
      mappers: NES_MAPPER_CAPABILITIES,
      knownAbsences: 'unofficial opcodes, pal/dendy timing, mappers outside {0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113}, expansion audio, fds, coprocessors, zapper/light gun and specialized peripherals, four-player adapters, vs. system, playchoice-10, nes 2.0 headers, bus conflicts, open-bus reads (declared 0)',
      mutatorPoke: 'poke-memory writes through the ordinary cpu write path at a quantum boundary (mapper/ppu/apu side effects apply); poke-register indices 0..5 are a x y sp p pc (p normalized, pc 16-bit)',
      specDefects: 'quantum overshoot bound does not cover a straddling dma halt (carried phase + in-progress frame buffer are state); apu enable bits are state because length-load gating needs them at length 0; accuracy area count in the spec table is 21, not 20',
    },
    determinism: {
      guaranteed: true,
      statement: 'same cartridge image, same initial persistent bytes, same declared configuration, and same sequence of input frames and recorded events produce identical state at every quantum boundary, every emitted frame, and every emitted sample block, across runs and across snapshot/restore. no wall clock, no host randomness, no rendering or audio device state is an input; floating point is confined to sample quantization and never feeds machine state.',
    },
  };
}

function nesError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function loadRejected(name, detail) {
  return nesError('load-rejected', `${name}: ${detail}`);
}

const NES_MAPPER_NAMES = {
  0: 'NROM', 1: 'MMC1', 2: 'UxROM', 3: 'CNROM', 4: 'MMC3', 6:'MAGIC-CARD', 7: 'AOROM',
  11:'COLOR-DREAMS',15:'MULTICART',17:'SUPER-MAGIC-CARD',34:'BNROM-NINA',66:'GXROM',71:'CAMERICA',79:'NINA-03-06',113:'HES-NTD8',
};

// parse and validate an ines image without mutating anything. throws
// load-rejected naming the refusal. used by loadMedia and by the
// shell-facing inspect path that sizes persistent storage.
export function inspectNesCartridge(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw loadRejected('malformed-ines', 'cartridge image must be a Uint8Array');
  }
  if (bytes.length < 16) {
    throw loadRejected('malformed-ines', `image is ${bytes.length} bytes, shorter than the 16-byte ines header`);
  }
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw loadRejected('not-an-ines-image', 'magic bytes are not "NES" + $1a');
  }
  const prgUnits = bytes[4];
  const chrUnits = bytes[5];
  if (prgUnits === 0) {
    throw loadRejected('malformed-ines', 'prg rom size is zero 16 kb units');
  }
  const archaic = bytes[12] !== 0 || bytes[13] !== 0 || bytes[14] !== 0 || bytes[15] !== 0;
  const byte6 = bytes[6];
  const byte7 = archaic ? 0 : bytes[7];
  if (!archaic && ((bytes[7] >> 2) & 0x03) === 0x02) {
    throw loadRejected('nes-2.0-header', 'header declares nes 2.0 format (byte 7 bits 3:2 = 10); this core implements ines only');
  }
  if ((byte7 & 0x01) !== 0) {
    throw loadRejected('vs-system', 'header declares vs. system hardware; this core is a retail ntsc nes');
  }
  if ((byte7 & 0x02) !== 0) {
    throw loadRejected('playchoice-10', 'header declares playchoice-10 hardware; this core is a retail ntsc nes');
  }
  if (!archaic && (bytes[9] & 0x01) !== 0) {
    throw loadRejected('pal-only', 'header declares pal tv system; this core is ntsc only');
  }
  const mapper = (byte6 >> 4) | (byte7 & 0xf0);
  if (!(mapper in NES_MAPPER_NAMES)) {
    throw loadRejected(
      `unsupported-mapper-${mapper}`,
      `mapper ${mapper} is not in the declared capability set {0, 1, 2, 3, 4, 6, 7, 11, 15, 17, 34, 66, 71, 79, 113}`,
    );
  }
  const fourScreen = (byte6 & 0x08) !== 0;
  const trainer = (byte6 & 0x04) !== 0;
  const battery = (byte6 & 0x02) !== 0;
  const mirroring = (byte6 & 0x01) !== 0 ? 'vertical' : 'horizontal';
  const prgRomSize = prgUnits * 16384;
  const chrRomSize = chrUnits * 8192;
  const expectedSize = 16 + (trainer ? 512 : 0) + prgRomSize + chrRomSize;
  if (bytes.length < expectedSize) {
    throw loadRejected(
      'malformed-ines',
      `image is ${bytes.length} bytes, shorter than header + trainer + declared prg (${prgRomSize}) + chr (${chrRomSize}) = ${expectedSize}`,
    );
  }
  if (bytes.length > expectedSize) {
    throw loadRejected(
      'malformed-ines',
      `image has ${bytes.length - expectedSize} trailing bytes beyond the declared layout (${expectedSize})`,
    );
  }
  if ((mapper === 0 || mapper === 3) && prgUnits > 2) {
    throw loadRejected(
      'malformed-ines',
      `mapper ${mapper} (${NES_MAPPER_NAMES[mapper]}) prg rom must be 16 or 32 kb, header declares ${prgRomSize} bytes`,
    );
  }
  if (mapper === 0 && chrUnits > 1) {
    throw loadRejected(
      'malformed-ines',
      `mapper 0 (NROM) chr rom must be 0 (chr ram) or 8 kb, header declares ${chrRomSize} bytes`,
    );
  }
  if (mapper === 7 && prgUnits % 2 !== 0) {
    throw loadRejected(
      'malformed-ines',
      `mapper 7 (AOROM) prg rom must be a multiple of 32 kb, header declares ${prgRomSize} bytes`,
    );
  }
  const caps={6:[262144,32768,16384],17:[524288,262144,32768],11:[131072,131072,32768],15:[1048576,8192,32768],34:[131072,65536,32768],66:[131072,32768,32768],71:[262144,8192,16384],79:[65536,65536,32768],113:[262144,131072,32768]}[mapper];
  if(caps){
    if(prgRomSize>caps[0]||prgRomSize<caps[2]||prgRomSize%caps[2]!==0) throw loadRejected(`mapper-${mapper}-prg-size`,`mapper ${mapper} prg rom ${prgRomSize} bytes outside declared capacity/granularity`);
    if(chrRomSize>caps[1]) throw loadRejected(`mapper-${mapper}-chr-size`,`mapper ${mapper} chr rom ${chrRomSize} bytes exceeds declared capacity ${caps[1]}`);
    if(mapper===34 && chrRomSize>8192 && prgRomSize>65536) throw loadRejected('mapper-34-prg-size','nina variant prg capacity 64 kb');
  }
  const declaredPrgRamUnits = archaic ? 0 : bytes[8];
  if (declaredPrgRamUnits > 1 && mapper!==6 && mapper!==17) {
    throw loadRejected(
      'prg-ram-too-large',
      `header declares ${declaredPrgRamUnits * 8192} bytes of prg ram; no mapper in the named set banks prg ram above 8 kb`,
    );
  }
  const magic = mapper===6||mapper===17;
  const nina34 = mapper===34 && chrRomSize>8192;
  const prgRamPresent = magic || nina34 || battery || declaredPrgRamUnits > 0 || trainer
    || mapper === 1 || mapper === 4;
  const prgRamSize = magic ? 32768 : prgRamPresent ? 8192 : 0;
  const chrRamSize = magic ? (mapper===6?32768:262144)
    : chrUnits===0 ? ({11:131072,34:8192,66:32768,79:65536,113:131072}[mapper] ?? 8192) : 0;
  return {
    mapper,
    mapperName: NES_MAPPER_NAMES[mapper],
    prgRomSize,
    chrRomSize,
    chrRam: magic || chrUnits === 0,
    chrRamSize,
    variant: mapper===34 ? (nina34?'nina':'bnrom') : null,
    prgRamSize,
    battery: magic ? false : battery,
    trainer,
    fourScreen,
    mirroring,
    archaicHeader: archaic,
    romSize: bytes.length,
  };
}

// official opcode table from the behavioral spec: mnemonic, addressing
// mode, base cycles; a trailing + means add one cycle on a page cross
// (loads/read ops in abx/aby/izy), and for branches add one if taken
// and one more if the taken target crosses a page. null is an
// unofficial opcode: deterministic fault, never a silent nop.
const NES_OPCODE_ROWS = [
  'BRK imp 7|ORA izx 6|-|-|-|ORA zp 3|ASL zp 5|-|PHP imp 3|ORA imm 2|ASL acc 2|-|-|ORA abs 4|ASL abs 6|-',
  'BPL rel 2+|ORA izy 5+|-|-|-|ORA zpx 4|ASL zpx 6|-|CLC imp 2|ORA aby 4+|-|-|-|ORA abx 4+|ASL abx 7|-',
  'JSR abs 6|AND izx 6|-|-|BIT zp 3|AND zp 3|ROL zp 5|-|PLP imp 4|AND imm 2|ROL acc 2|-|BIT abs 4|AND abs 4|ROL abs 6|-',
  'BMI rel 2+|AND izy 5+|-|-|-|AND zpx 4|ROL zpx 6|-|SEC imp 2|AND aby 4+|-|-|-|AND abx 4+|ROL abx 7|-',
  'RTI imp 6|EOR izx 6|-|-|-|EOR zp 3|LSR zp 5|-|PHA imp 3|EOR imm 2|LSR acc 2|-|JMP abs 3|EOR abs 4|LSR abs 6|-',
  'BVC rel 2+|EOR izy 5+|-|-|-|EOR zpx 4|LSR zpx 6|-|CLI imp 2|EOR aby 4+|-|-|-|EOR abx 4+|LSR abx 7|-',
  'RTS imp 6|ADC izx 6|-|-|-|ADC zp 3|ROR zp 5|-|PLA imp 4|ADC imm 2|ROR acc 2|-|JMP ind 5|ADC abs 4|ROR abs 6|-',
  'BVS rel 2+|ADC izy 5+|-|-|-|ADC zpx 4|ROR zpx 6|-|SEI imp 2|ADC aby 4+|-|-|-|ADC abx 4+|ROR abx 7|-',
  '-|STA izx 6|-|-|STY zp 3|STA zp 3|STX zp 3|-|DEY imp 2|-|TXA imp 2|-|STY abs 4|STA abs 4|STX abs 4|-',
  'BCC rel 2+|STA izy 6|-|-|STY zpx 4|STA zpx 4|STX zpy 4|-|TYA imp 2|STA aby 5|TXS imp 2|-|-|STA abx 5|-|-',
  'LDY imm 2|LDA izx 6|LDX imm 2|-|LDY zp 3|LDA zp 3|LDX zp 3|-|TAY imp 2|LDA imm 2|TAX imp 2|-|LDY abs 4|LDA abs 4|LDX abs 4|-',
  'BCS rel 2+|LDA izy 5+|-|-|LDY zpx 4|LDA zpx 4|LDX zpy 4|-|CLV imp 2|LDA aby 4+|TSX imp 2|-|LDY abx 4+|LDA abx 4+|LDX aby 4+|-',
  'CPY imm 2|CMP izx 6|-|-|CPY zp 3|CMP zp 3|DEC zp 5|-|INY imp 2|CMP imm 2|DEX imp 2|-|CPY abs 4|CMP abs 4|DEC abs 6|-',
  'BNE rel 2+|CMP izy 5+|-|-|-|CMP zpx 4|DEC zpx 6|-|CLD imp 2|CMP aby 4+|-|-|-|CMP abx 4+|DEC abx 7|-',
  'CPX imm 2|SBC izx 6|-|-|CPX zp 3|SBC zp 3|INC zp 5|-|INX imp 2|SBC imm 2|NOP imp 2|-|CPX abs 4|SBC abs 4|INC abs 6|-',
  'BEQ rel 2+|SBC izy 5+|-|-|-|SBC zpx 4|INC zpx 6|-|SED imp 2|SBC aby 4+|-|-|-|SBC abx 4+|INC abx 7|-',
];

export const NES_OPCODES = NES_OPCODE_ROWS.flatMap((row) => row.split('|').map((cell) => {
  if (cell === '-') return null;
  const [mnemonic, mode, cyclesText] = cell.split(' ');
  return {
    mnemonic,
    mode,
    cycles: Number.parseInt(cyclesText, 10),
    pageCrossAdd: cyclesText.endsWith('+'),
  };
}));

const NES_LENGTH_TABLE = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];
const NES_NOISE_PERIODS = [
  4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068,
];
const NES_DMC_RATES = [
  428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54,
];
const NES_DUTY_SEQUENCES = [
  [0, 1, 0, 0, 0, 0, 0, 0],
  [0, 1, 1, 0, 0, 0, 0, 0],
  [0, 1, 1, 1, 1, 0, 0, 0],
  [1, 0, 0, 1, 1, 1, 1, 1],
];
const NES_TRIANGLE_STEPS = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];

function freshPulse() {
  return {
    duty: 0, halt: false, constant: false, volume: 0,
    sweepEnable: false, sweepPeriod: 0, sweepNegate: false, sweepShift: 0,
    period: 0, timer: 0, dutyStep: 0, length: 0,
    envStart: false, envDivider: 0, envDecay: 0,
    sweepDivider: 0, sweepReload: false,
  };
}

export class NesCore {
  constructor(config = {}) {
    if (config === null || typeof config !== 'object') {
      throw nesError('bad-config', 'nes core config must be an object');
    }
    this.romBytes = null;
    this.romHash = null;
    this.cartridge = null;
    this.prgRom = null;
    this.chrRom = null;
    this.pendingInputMasks = [0, 0];
    this.completedFrame = new Uint8Array(NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT);
    this.sampleSink = null;
    this.inDmaHalt = false;
    this.dmaRequested = false;
    this.frameCompleted = false;
    this.state = this.freshState(null, new Uint8Array(0));
  }

  // declared power-on state. cartridge is the inspected header (null
  // before any load); prgRam is the initial persistent bytes or zeros
  // at the declared size. pc is loaded from the reset vector by
  // loadMedia once rom banking exists.
  freshState(cartridge, prgRam) {
    return {
      loaded: false,
      quantumIndex: 0,
      totalCpuCycles: 0,
      scanline: 0,
      dot: 0,
      frameParity: 0,
      resetPendingCycles: 0,
      cpu: {
        a: 0, x: 0, y: 0, sp: 0xfd, pc: 0, p: 0x24,
        pendingNmi: false, fault: null,
      },
      ram: new Uint8Array(2048),
      prgRam: Uint8Array.from(prgRam),
      persistentDirty: false,
      inputMasks: [0, 0],
      controllers: { strobe: false, latched: [0, 0], position: [0, 0] },
      ppu: {
        control: 0, mask: 0, vblank: false, sprite0: false, overflow: false,
        oamAddress: 0, v: 0, t: 0, x: 0, w: 0, readBuffer: 0,
        oam: new Uint8Array(256),
        palette: new Uint8Array(32),
        nametable: new Uint8Array(4096),
        chrRam: new Uint8Array(cartridge !== null && cartridge.chrRam ? (cartridge.chrRamSize ?? 8192) : 0),
        framePixels: new Uint8Array(NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT),
      },
      apu: {
        enableBits: 0,
        pulses: [freshPulse(), freshPulse()],
        triangle: {
          control: false, reloadValue: 0, linear: 0, linearReload: false,
          period: 0, timer: 0, step: 0, length: 0,
        },
        noise: {
          halt: false, constant: false, volume: 0, mode: false,
          periodIndex: 0, timer: 0, lfsr: 1, length: 0,
          envStart: false, envDivider: 0, envDecay: 0,
        },
        dmc: {
          irqEnable: false, loop: false, rateIndex: 0, level: 0,
          addressReg: 0, lengthReg: 0, currentAddress: 0,
          bytesRemaining: 0, buffer: 0, bufferFull: false,
          shift: 0, bitsRemaining: 0, timer: 0,
          irqFlag: false, fetchPending: false,
        },
        frame: { mode: 0, inhibit: true, position: 0, irqFlag: false },
        samplePhase: 0,
      },
      mapper: defaultMapperState(cartridge === null ? 0 : cartridge.mapper),
    };
  }

  declaration() {
    return nesDeclaration();
  }

  sessionHeaderFields() {
    return {
      mapper: this.cartridge === null ? null : this.cartridge.mapper,
      mapperName: this.cartridge === null ? null : this.cartridge.mapperName,
      prgRamSize: this.cartridge === null ? 0 : this.cartridge.prgRamSize,
      battery: this.cartridge === null ? false : this.cartridge.battery,
    };
  }

  inspectMedia(bytes) {
    const cartridge = inspectNesCartridge(bytes);
    return {
      romHash: sha256Hex(bytes),
      romSize: cartridge.romSize,
      cartridge,
      persistentBytesLength: cartridge.battery ? cartridge.prgRamSize : 0,
    };
  }

  loadMedia(bytes, options = {}) {
    const cartridge = inspectNesCartridge(bytes);
    const supplied = options.persistentBytes ?? null;
    if (supplied !== null) {
      if (!cartridge.battery) {
        throw loadRejected(
          'persistent-bytes-not-declared',
          'initial persistent bytes supplied but the cartridge has no battery-backed prg ram',
        );
      }
      if (!(supplied instanceof Uint8Array) || supplied.length !== cartridge.prgRamSize) {
        throw loadRejected(
          'persistent-bytes-size',
          `initial persistent bytes must be exactly ${cartridge.prgRamSize} bytes for this cartridge, got ${supplied?.length ?? 'non-bytes'}`,
        );
      }
    }
    const romHash = sha256Hex(bytes);
    const prgStart = 16 + (cartridge.trainer ? 512 : 0);
    const state = this.freshState(
      cartridge,
      supplied === null ? new Uint8Array(cartridge.prgRamSize) : supplied,
    );
    if (cartridge.trainer) {
      // trainer bytes land at $7000-$71ff, after persistent bytes.
      state.prgRam.set(bytes.subarray(16, 16 + 512), 0x1000);
    }
    state.loaded = true;
    this.state = state;
    this.romBytes = Uint8Array.from(bytes);
    this.romHash = romHash;
    this.cartridge = cartridge;
    this.prgRom = Uint8Array.from(bytes.subarray(prgStart, prgStart + cartridge.prgRomSize));
    this.chrRom = Uint8Array.from(bytes.subarray(
      prgStart + cartridge.prgRomSize,
      prgStart + cartridge.prgRomSize + cartridge.chrRomSize,
    ));
    this.pendingInputMasks = [0, 0];
    this.completedFrame = new Uint8Array(NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT);
    this.frameCompleted = false;
    if(cartridge.mapper===6||cartridge.mapper===17){
      const padded=new Uint8Array(cartridge.mapper===6?262144:524288); padded.set(this.prgRom); this.prgRom=padded;
      this.state.ppu.chrRam.set(this.chrRom.subarray(0,this.state.ppu.chrRam.length));
      const m=this.state.mapper; m.mirrorType=cartridge.mirroring==='vertical'?2:3;
      const banks8=cartridge.prgRomSize/8192; m.prgRegs=[0,1,2,3].map(i=>((banks8-4+i)%64+64)%64);
      if(cartridge.mapper===17) m.bankMode=4;
    }
    const resetPc=this.readBus(0xfffc) | (this.readBus(0xfffd) << 8);
    this.state.cpu.pc=resetPc;
    if(cartridge.trainer && cartridge.mapper===6){
      const ret=(resetPc-1)&0xffff; this.state.ram[0x1fd]=ret>>8; this.state.ram[0x1fc]=ret&0xff; this.state.cpu.sp=0xfb; this.state.cpu.pc=0x7003;
    } else if(cartridge.trainer && cartridge.mapper===17){ this.state.cpu.pc=0x7000; }
    return {
      romHash,
      romSize: cartridge.romSize,
      cartridge: { ...cartridge },
      persistentBytesLength: cartridge.battery ? cartridge.prgRamSize : 0,
    };
  }

  setInputs(portId, values) {
    try {
      if (portId === 'controllers') {
        this.pendingInputMasks = nesFrameValuesToMasks(values ?? {});
      } else if (portId === 'controller-1' || portId === 'controller-2') {
        const index = portId === 'controller-1' ? 0 : 1;
        this.pendingInputMasks[index] = nesPortValuesToMask(values ?? {});
      } else {
        throw new Error(`undeclared input port: ${portId}`);
      }
    } catch (error) {
      throw nesError('undeclared-input', error.message);
    }
  }

  persistentStorageHandshake() {
    if (this.cartridge === null || !this.cartridge.battery) {
      return { present: false, bytes: null, dirty: false, battery: false };
    }
    const ramBytes = this.state.prgRam;
    return {
      present: true,
      // lazy: shell pickup polls every quantum; copying ram
      // each poll (128kb gbc) ate cycles. copy on read only.
      get bytes() { return Uint8Array.from(ramBytes); },
      dirty: this.state.persistentDirty,
      battery: true,
    };
  }

  clearPersistentDirty() {
    this.state.persistentDirty = false;
  }

  getState() {
    return encodeNesState(this.state, this.cartridge);
  }

  cartridgeConfigForHash() {
    if (this.cartridge === null) return null;
    return { romHash: this.romHash, ...this.cartridge };
  }

  stateHash() {
    return computeNesStateHash({
      cartridge: this.cartridgeConfigForHash(),
      state: this.state,
    });
  }

  snapshot() {
    return {
      header: {
        coreId: NES_CORE_ID,
        coreVersion: NES_CORE_VERSION,
        romHash: this.romHash,
        romSize: this.cartridge === null ? 0 : this.cartridge.romSize,
        mapper: this.cartridge === null ? null : this.cartridge.mapper,
        mapperName: this.cartridge === null ? null : this.cartridge.mapperName,
        prgRomSize: this.cartridge === null ? 0 : this.cartridge.prgRomSize,
        chrRomSize: this.cartridge === null ? 0 : this.cartridge.chrRomSize,
        chrRam: this.cartridge === null ? false : this.cartridge.chrRam,
        prgRamSize: this.cartridge === null ? 0 : this.cartridge.prgRamSize,
        battery: this.cartridge === null ? false : this.cartridge.battery,
        fourScreen: this.cartridge === null ? false : this.cartridge.fourScreen,
        quantumIndex: this.state.quantumIndex,
        inputManifestHash: NES_INPUT_MANIFEST.hash,
        stateSchemaVersion: NES_STATE_SCHEMA_VERSION,
        behavioralSpecVersion: NES_BEHAVIORAL_SPEC_VERSION,
        completeness: 'complete',
        privateExtension: null,
        timestamp: new Date().toISOString(),
        audioSampleRate: NES_AUDIO_SAMPLE_RATE,
        audioMapping: NES_AUDIO_MAPPING_ID,
        snapshotPhase: 'quantum-boundary-only',
      },
      state: this.getState(),
    };
  }

  restore(snapshot) {
    try {
      this.validateSnapshot(snapshot);
      const decoded = decodeNesState(snapshot.state, this.cartridge);
      if (decoded.quantumIndex !== snapshot.header.quantumIndex) {
        throw new Error('snapshot header quantumIndex does not match state quantumIndex');
      }
      if (!decoded.loaded) {
        throw new Error('snapshot state is not loaded');
      }
      this.state = decoded;
      this.pendingInputMasks = [...decoded.inputMasks];
      this.completedFrame = new Uint8Array(NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT);
      this.frameCompleted = false;
    } catch (error) {
      throw nesError('restore-rejected', error.message);
    }
  }

  validateSnapshot(snapshot) {
    if (snapshot === null || typeof snapshot !== 'object' || snapshot.header === undefined) {
      throw new Error('snapshot must carry a header and state');
    }
    if (this.cartridge === null) {
      throw new Error('no cartridge loaded; load media before restoring a snapshot');
    }
    const header = snapshot.header;
    const checks = [
      ['coreId', header.coreId, NES_CORE_ID],
      ['stateSchemaVersion', header.stateSchemaVersion, NES_STATE_SCHEMA_VERSION],
      ['behavioralSpecVersion', header.behavioralSpecVersion, NES_BEHAVIORAL_SPEC_VERSION],
      ['inputManifestHash', header.inputManifestHash, NES_INPUT_MANIFEST.hash],
      ['completeness', header.completeness, 'complete'],
      ['privateExtension', header.privateExtension, null],
      ['romHash', header.romHash, this.romHash],
      ['romSize', header.romSize, this.cartridge.romSize],
      ['mapper', header.mapper, this.cartridge.mapper],
      ['prgRomSize', header.prgRomSize, this.cartridge.prgRomSize],
      ['chrRomSize', header.chrRomSize, this.cartridge.chrRomSize],
      ['chrRam', header.chrRam, this.cartridge.chrRam],
      ['prgRamSize', header.prgRamSize, this.cartridge.prgRamSize],
      ['battery', header.battery, this.cartridge.battery],
      ['fourScreen', header.fourScreen, this.cartridge.fourScreen],
      ['audioSampleRate', header.audioSampleRate, NES_AUDIO_SAMPLE_RATE],
      ['audioMapping', header.audioMapping, NES_AUDIO_MAPPING_ID],
      ['snapshotPhase', header.snapshotPhase, 'quantum-boundary-only'],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) {
        throw new Error(`snapshot header mismatch: ${field}`);
      }
    }
  }

  // declared optional mutator capability; the runtime records pokes
  // and resets as mutator events so replay stays honest.
  pokeRegister(index, value) {
    const names = ['a', 'x', 'y', 'sp', 'p'];
    if (index === 5) {
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        throw nesError('poke-rejected', 'pokeRegister index 5 (pc) needs value 0..65535');
      }
      this.state.cpu.pc = value;
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index > 4
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw nesError('poke-rejected', 'pokeRegister needs index 0..5 (a x y sp p pc) and value 0..255 (pc 0..65535)');
    }
    this.state.cpu[names[index]] = names[index] === 'p' ? (value & 0xcf) | 0x20 : value;
  }

  pokeMemory(address, value) {
    if (!Number.isInteger(address) || address < 0 || address > 65535
      || !Number.isInteger(value) || value < 0 || value > 255) {
      throw nesError('poke-rejected', 'pokeMemory needs address 0..65535 and value 0..255');
    }
    this.writeBus(address, value);
  }

  // reset event at a quantum boundary: sequence applies now, its 7
  // cycles are queued and charged into the next quantum. clears a
  // latched unofficial-opcode fault.
  reset() {
    if (this.cartridge === null) {
      throw nesError('no-media', 'load media before resetting the core');
    }
    const state = this.state;
    state.cpu.fault = null;
    state.cpu.sp = (state.cpu.sp - 3) & 0xff;
    state.cpu.p |= 0x04;
    if(this.cartridge.mapper===15){state.mapper.mode=0;state.mapper.data=0;}
    state.cpu.pc = this.readBus(0xfffc) | (this.readBus(0xfffd) << 8);
    this.writeApuStatus(0x00);
    state.apu.frame.inhibit = true;
    state.apu.frame.irqFlag = false;
    state.ppu.control = 0;
    state.ppu.mask = 0;
    state.ppu.w = 0;
    state.resetPendingCycles = 7;
  }

  // declared optional inspection capability: cpu-path read with no
  // side effects (status does not clear, controllers do not shift,
  // $2007 returns the read buffer).
  readMemory(address) {
    if (!Number.isInteger(address) || address < 0 || address > 65535) {
      throw nesError('inspect-rejected', 'readMemory needs address 0..65535');
    }
    return this.readBus(address, false);
  }

  // ---- cartridge banking -------------------------------------------

  mirroringMode() {
    const mapper0=this.cartridge.mapper;
    if((mapper0===6||mapper0===17)&&(this.state.mapper.mode4500&2)===0) return 'chr-memory';
    if (this.cartridge.fourScreen) return 'four-screen';
    const mapper = this.cartridge.mapper;
    if(mapper===6||mapper===17) return ['single-low','single-high','vertical','horizontal'][this.state.mapper.mirrorType];
    if(mapper===15) return (this.state.mapper.data&0x40)?'horizontal':'vertical';
    if(mapper===71&&this.state.mapper.singleActive) return this.state.mapper.singlePage?'single-high':'single-low';
    if(mapper===113) return this.state.mapper.mirror?'vertical':'horizontal';
    if (mapper === 1) {
      return ['single-low', 'single-high', 'vertical', 'horizontal'][this.state.mapper.control & 0x03];
    }
    if (mapper === 4) {
      return this.state.mapper.mirroring === 1 ? 'horizontal' : 'vertical';
    }
    if (mapper === 7) {
      return this.state.mapper.page === 1 ? 'single-high' : 'single-low';
    }
    return this.cartridge.mirroring;
  }

  prgRamReadable() {
    if (this.cartridge.prgRamSize === 0) return false;
    if(this.cartridge.mapper===6||this.cartridge.mapper===17) return true;
    if (this.cartridge.mapper === 1 && (this.state.mapper.prgBank & 0x10) !== 0) return false;
    if (this.cartridge.mapper === 4 && (this.state.mapper.prgRamControl & 0x80) === 0) return false;
    return true;
  }

  prgRamWritable() {
    if (!this.prgRamReadable()) return false;
    if (this.cartridge.mapper === 4 && (this.state.mapper.prgRamControl & 0x40) !== 0) return false;
    return true;
  }

  prgRomOffset(address) {
    const size = this.cartridge.prgRomSize;
    const mapper = this.cartridge.mapper;
    const state = this.state.mapper;
    if(mapper===6||mapper===17){
      const cap=this.prgRom.length;
      if(state.bankMode){const w=(address-0x8000)>>13;return (state.prgRegs[w]*8192+(address&0x1fff))%cap;}
      const L=state.latch,mode=state.latchMode;
      const b16=(bank,base)=>((bank%16)*16384+(address-base))%cap;
      const b32=(bank)=>((bank%16)*32768+(address-0x8000))%cap;
      if(mode===0)return address<0xc000?b16(L&7,0x8000):b16(7,0xc000);
      if(mode===1)return address<0xc000?b16((L>>2)&15,0x8000):b16(7,0xc000);
      if(mode===2)return address<0xc000?b16(L&15,0x8000):b16(15,0xc000);
      if(mode===3)return address<0xc000?b16(15,0x8000):b16(L&15,0xc000);
      if(mode===4)return b32((L>>4)&3);
      return b32(3);
    }
    if([11,66,79,113].includes(mapper)||(mapper===34)) return ((state.prgBank%(size/32768))*32768+(address-0x8000))%size;
    if(mapper===15){const D=state.data;
      if(state.mode===0)return (((D>>1)&31)%(size/32768))*32768+(address-0x8000);
      if(state.mode===1){const bank=address<0xc000?D&63:(D&56)|7;return (bank%(size/16384))*16384+(address&(0x3fff));}
      if(state.mode===2){const bank=((D&63)<<1)|(D>>7);return (bank%(size/8192))*8192+(address&0x1fff);}
      return ((D&63)%(size/16384))*16384+(address&0x3fff);
    }
    if(mapper===71){const banks=size/16384;return address<0xc000?(state.bank%banks)*16384+(address-0x8000):(banks-1)*16384+(address-0xc000);}
    if (mapper === 0 || mapper === 3) {
      return size === 16384 ? (address - 0x8000) & 0x3fff : address - 0x8000;
    }
    if (mapper === 1) {
      const banks16 = size / 16384;
      const mode = (state.control >> 2) & 0x03;
      if (mode < 2) {
        const bank32 = (state.prgBank >> 1) % (size / 32768 || 1);
        return (bank32 * 32768 + (address - 0x8000)) % size;
      }
      const selected = (state.prgBank & 0x0f) % banks16;
      if (mode === 2) {
        return address < 0xc000
          ? address - 0x8000
          : selected * 16384 + (address - 0xc000);
      }
      return address < 0xc000
        ? selected * 16384 + (address - 0x8000)
        : (banks16 - 1) * 16384 + (address - 0xc000);
    }
    if (mapper === 2) {
      const banks16 = size / 16384;
      return address < 0xc000
        ? (state.bank % banks16) * 16384 + (address - 0x8000)
        : (banks16 - 1) * 16384 + (address - 0xc000);
    }
    if (mapper === 4) {
      const banks8 = size / 8192;
      const prgMode = (state.bankSelect >> 6) & 0x01;
      const window = (address - 0x8000) >> 13;
      let bank;
      if (window === 0) bank = prgMode === 0 ? state.regs[6] : banks8 - 2;
      else if (window === 1) bank = state.regs[7];
      else if (window === 2) bank = prgMode === 0 ? banks8 - 2 : state.regs[6];
      else bank = banks8 - 1;
      return (bank % banks8) * 8192 + (address & 0x1fff);
    }
    // mapper 7
    const banks32 = size / 32768;
    return (state.bank % banks32) * 32768 + (address - 0x8000);
  }

  chrOffset(address) {
    const total = this.cartridge.chrRam ? (this.cartridge.chrRamSize ?? 8192) : this.cartridge.chrRomSize;
    const mapper = this.cartridge.mapper;
    const state = this.state.mapper;
    if(mapper===6||mapper===17){
      if(state.mode4500&1){const w=address>>10;return (state.chrRegs[w]*1024+(address&0x3ff))%total;}
      let bank;
      if(state.bankMode)bank=state.sharedChr;
      else bank=[0,state.latch&3,0,(state.latch>>4)&3,state.latch&3,state.latch&3,state.latch&1,0][state.latchMode];
      return (bank*8192+address)%total;
    }
    if([11,66,79,113].includes(mapper))return ((state.chrBank%(total/8192))*8192+address)%total;
    if(mapper===34&&this.cartridge.variant==='nina'){const bank=address<0x1000?state.chrBank0:state.chrBank1;return ((bank%(total/4096))*4096+(address&0xfff))%total;}
    if (mapper === 3 && !this.cartridge.chrRam) {
      const banks8 = total / 8192;
      return (state.chrBank % banks8) * 8192 + address;
    }
    if (mapper === 1) {
      if ((state.control & 0x10) === 0) {
        const banks8 = total / 8192;
        return (((state.chrBank0 >> 1) % banks8) * 8192 + address) % total;
      }
      const banks4 = total / 4096;
      const bank = address < 0x1000 ? state.chrBank0 : state.chrBank1;
      return ((bank % banks4) * 4096 + (address & 0x0fff)) % total;
    }
    if (mapper === 4) {
      const inversion = (state.bankSelect >> 7) & 0x01;
      const banks1 = total / 1024;
      let bank1k;
      if (inversion === 0) {
        if (address < 0x0800) bank1k = (state.regs[0] & 0xfe) + (address >> 10);
        else if (address < 0x1000) bank1k = (state.regs[1] & 0xfe) + ((address - 0x0800) >> 10);
        else bank1k = state.regs[2 + ((address - 0x1000) >> 10)];
      } else if (address < 0x1000) {
        bank1k = state.regs[2 + (address >> 10)];
      } else if (address < 0x1800) {
        bank1k = (state.regs[0] & 0xfe) + ((address - 0x1000) >> 10);
      } else {
        bank1k = (state.regs[1] & 0xfe) + ((address - 0x1800) >> 10);
      }
      return ((bank1k % banks1) * 1024 + (address & 0x03ff)) % total;
    }
    return address % total;
  }

  chrRead(address) {
    const offset = this.chrOffset(address & 0x1fff);
    return this.cartridge.chrRam
      ? this.state.ppu.chrRam[offset]
      : this.chrRom[offset];
  }

  chrWrite(address, value) {
    if (!this.cartridge.chrRam) return;
    if((this.cartridge.mapper===6||this.cartridge.mapper===17)&&this.state.mapper.latchMode>=4)return;
    if(this.cartridge.mapper===15&&(this.state.mapper.mode===0||this.state.mapper.mode===3))return;
    this.state.ppu.chrRam[this.chrOffset(address & 0x1fff)] = value;
  }

  mapperWrite(address, value) {
    const mapper = this.cartridge.mapper;
    const state = this.state.mapper;
    if(mapper===6||mapper===17){
      state.latch=value; state.sharedChr=value&3;
      const w=(address-0x8000)>>13;
      // overlap: 2m interpretation of rom-space write
      state.prgRegs[w]=((value>>2)&63);
      return;
    }
    if(mapper===11){state.prgBank=value&3;state.chrBank=(value>>4)&15;return;}
    if(mapper===15){state.mode=address&3;state.data=value;return;}
    if(mapper===34){if(this.cartridge.variant==='bnrom')state.prgBank=value&3;return;}
    if(mapper===66){state.prgBank=(value>>4)&3;state.chrBank=value&3;return;}
    if(mapper===71){if(address>=0xc000)state.bank=value&15;else if(address>=0x9000&&address<0xa000){state.singleActive=true;state.singlePage=(value>>4)&1;}return;}
    if(mapper===79||mapper===113)return;
    if (mapper === 0) return;
    if (mapper === 1) {
      if ((value & 0x80) !== 0) {
        state.shiftValue = 0;
        state.shiftCount = 0;
        state.control |= 0x0c;
        return;
      }
      state.shiftValue |= (value & 0x01) << state.shiftCount;
      state.shiftCount += 1;
      if (state.shiftCount === 5) {
        const loaded = state.shiftValue & 0x1f;
        const target = (address >> 13) & 0x03;
        if (target === 0) state.control = loaded;
        else if (target === 1) state.chrBank0 = loaded;
        else if (target === 2) state.chrBank1 = loaded;
        else state.prgBank = loaded;
        state.shiftValue = 0;
        state.shiftCount = 0;
      }
      return;
    }
    if (mapper === 2) {
      state.bank = value;
      return;
    }
    if (mapper === 3) {
      state.chrBank = value;
      return;
    }
    if (mapper === 7) {
      state.bank = value & 0x0f;
      state.page = (value >> 4) & 0x01;
      return;
    }
    // mapper 4
    const odd = (address & 0x01) !== 0;
    if (address < 0xa000) {
      if (!odd) state.bankSelect = value;
      else state.regs[state.bankSelect & 0x07] = value;
    } else if (address < 0xc000) {
      if (!odd) state.mirroring = value & 0x01;
      else state.prgRamControl = value & 0xc0;
    } else if (address < 0xe000) {
      if (!odd) state.irqLatch = value;
      else state.irqReload = true;
    } else if (!odd) {
      state.irqEnable = false;
      state.irqFlag = false;
    } else {
      state.irqEnable = true;
    }
  }

  // ---- ppu memory ----------------------------------------------------

  nametablePage(table) {
    switch (this.mirroringMode()) {
      case 'vertical': return [0, 1, 0, 1][table];
      case 'horizontal': return [0, 0, 1, 1][table];
      case 'single-low': return 0;
      case 'single-high': return 1;
      default: return table;
    }
  }

  ppuRead(address) {
    const addr = address & 0x3fff;
    if (addr < 0x2000) return this.chrRead(addr);
    if (addr < 0x3f00) {
      const table = (addr >> 10) & 0x03;
      if(this.mirroringMode()==='chr-memory'){const m=this.state.mapper;return this.state.ppu.chrRam[(m.ntRegs[table]*1024+(addr&0x3ff))%this.state.ppu.chrRam.length];}
      return this.state.ppu.nametable[this.nametablePage(table) * 1024 + (addr & 0x03ff)];
    }
    let index = addr & 0x1f;
    if (index === 0x10 || index === 0x14 || index === 0x18 || index === 0x1c) {
      index -= 0x10;
    }
    return this.state.ppu.palette[index];
  }

  ppuWrite(address, value) {
    const addr = address & 0x3fff;
    if (addr < 0x2000) {
      this.chrWrite(addr, value);
      return;
    }
    if (addr < 0x3f00) {
      const table = (addr >> 10) & 0x03;
      if(this.mirroringMode()==='chr-memory'){if(this.state.mapper.latchMode<4){const m=this.state.mapper;this.state.ppu.chrRam[(m.ntRegs[table]*1024+(addr&0x3ff))%this.state.ppu.chrRam.length]=value;}return;}
      this.state.ppu.nametable[this.nametablePage(table) * 1024 + (addr & 0x03ff)] = value;
      return;
    }
    let index = addr & 0x1f;
    if (index === 0x10 || index === 0x14 || index === 0x18 || index === 0x1c) {
      index -= 0x10;
    }
    this.state.ppu.palette[index] = value & 0x3f;
    if (index === 0x00 || index === 0x04 || index === 0x08 || index === 0x0c) {
      this.state.ppu.palette[index + 0x10] = value & 0x3f;
    }
  }

  ppuRegisterRead(register, sideEffects) {
    const ppu = this.state.ppu;
    if (register === 2) {
      const value = (ppu.vblank ? 0x80 : 0)
        | (ppu.sprite0 ? 0x40 : 0)
        | (ppu.overflow ? 0x20 : 0);
      if (sideEffects) {
        ppu.vblank = false;
        ppu.w = 0;
      }
      return value;
    }
    if (register === 4) {
      return ppu.oam[ppu.oamAddress];
    }
    if (register === 7) {
      const address = ppu.v & 0x3fff;
      let value;
      if (address >= 0x3f00) {
        value = this.ppuRead(address);
        if (sideEffects) ppu.readBuffer = this.ppuRead(address - 0x1000);
      } else {
        value = ppu.readBuffer;
        if (sideEffects) ppu.readBuffer = this.ppuRead(address);
      }
      if (sideEffects) {
        ppu.v = (ppu.v + ((ppu.control & 0x04) !== 0 ? 32 : 1)) & 0x7fff;
      }
      return value;
    }
    return 0;
  }

  ppuRegisterWrite(register, value) {
    const ppu = this.state.ppu;
    if (register === 0) {
      const wasEnabled = (ppu.control & 0x80) !== 0;
      ppu.control = value;
      ppu.t = (ppu.t & 0x73ff) | ((value & 0x03) << 10);
      if (!wasEnabled && (value & 0x80) !== 0 && ppu.vblank) {
        this.state.cpu.pendingNmi = true;
      }
    } else if (register === 1) {
      ppu.mask = value;
    } else if (register === 3) {
      ppu.oamAddress = value;
    } else if (register === 4) {
      ppu.oam[ppu.oamAddress] = (ppu.oamAddress & 0x03) === 2 ? value & 0xe3 : value;
      ppu.oamAddress = (ppu.oamAddress + 1) & 0xff;
    } else if (register === 5) {
      if (ppu.w === 0) {
        ppu.x = value & 0x07;
        ppu.t = (ppu.t & 0x7fe0) | (value >> 3);
      } else {
        ppu.t = (ppu.t & 0x0c1f) | ((value & 0x07) << 12) | ((value >> 3) << 5);
      }
      ppu.w ^= 1;
    } else if (register === 6) {
      if (ppu.w === 0) {
        ppu.t = (ppu.t & 0x00ff) | ((value & 0x3f) << 8);
      } else {
        ppu.t = (ppu.t & 0xff00) | value;
        ppu.v = ppu.t;
      }
      ppu.w ^= 1;
    } else if (register === 7) {
      this.ppuWrite(ppu.v & 0x3fff, value);
      ppu.v = (ppu.v + ((ppu.control & 0x04) !== 0 ? 32 : 1)) & 0x7fff;
    }
  }

  // ---- controllers ---------------------------------------------------

  controllerRead(port, sideEffects) {
    const controllers = this.state.controllers;
    if (controllers.strobe) {
      return this.state.inputMasks[port] & 0x01;
    }
    const position = controllers.position[port];
    const bit = position < 8
      ? (controllers.latched[port] >> position) & 0x01
      : 1;
    if (sideEffects && position < 8) {
      controllers.position[port] = position + 1;
    }
    return bit;
  }

  controllerStrobeWrite(value) {
    const controllers = this.state.controllers;
    const strobe = (value & 0x01) !== 0;
    if (strobe) {
      controllers.latched = [...this.state.inputMasks];
      controllers.position = [0, 0];
    } else if (controllers.strobe) {
      controllers.latched = [...this.state.inputMasks];
      controllers.position = [0, 0];
    }
    controllers.strobe = strobe;
  }

  // ---- apu registers -------------------------------------------------

  envelopeClock(channel) {
    if (channel.envStart) {
      channel.envStart = false;
      channel.envDecay = 15;
      channel.envDivider = channel.volume;
    } else if (channel.envDivider === 0) {
      channel.envDivider = channel.volume;
      if (channel.envDecay > 0) channel.envDecay -= 1;
      else if (channel.halt) channel.envDecay = 15;
    } else {
      channel.envDivider -= 1;
    }
  }

  quarterFrameClock() {
    const apu = this.state.apu;
    this.envelopeClock(apu.pulses[0]);
    this.envelopeClock(apu.pulses[1]);
    this.envelopeClock(apu.noise);
    const tri = apu.triangle;
    if (tri.linearReload) tri.linear = tri.reloadValue;
    else if (tri.linear > 0) tri.linear -= 1;
    if (!tri.control) tri.linearReload = false;
  }

  sweepTarget(pulse, index) {
    const change = pulse.period >> pulse.sweepShift;
    if (!pulse.sweepNegate) return pulse.period + change;
    return index === 0
      ? pulse.period - change - 1
      : pulse.period - change;
  }

  halfFrameClock() {
    const apu = this.state.apu;
    const lengthClock = (channel) => {
      if (channel.length > 0 && !channel.halt) channel.length -= 1;
    };
    lengthClock(apu.pulses[0]);
    lengthClock(apu.pulses[1]);
    lengthClock(apu.noise);
    if (apu.triangle.length > 0 && !apu.triangle.control) {
      apu.triangle.length -= 1;
    }
    apu.pulses.forEach((pulse, index) => {
      const target = this.sweepTarget(pulse, index);
      if (pulse.sweepDivider === 0 && pulse.sweepEnable
        && pulse.sweepShift !== 0 && pulse.period >= 8 && target <= 0x7ff) {
        pulse.period = target;
      }
      if (pulse.sweepDivider === 0 || pulse.sweepReload) {
        pulse.sweepDivider = pulse.sweepPeriod;
        pulse.sweepReload = false;
      } else {
        pulse.sweepDivider -= 1;
      }
    });
  }

  writeApuStatus(value) {
    const apu = this.state.apu;
    apu.enableBits = value & 0x1f;
    if ((value & 0x01) === 0) apu.pulses[0].length = 0;
    if ((value & 0x02) === 0) apu.pulses[1].length = 0;
    if ((value & 0x04) === 0) apu.triangle.length = 0;
    if ((value & 0x08) === 0) apu.noise.length = 0;
    const dmc = apu.dmc;
    if ((value & 0x10) !== 0) {
      if (dmc.bytesRemaining === 0) {
        dmc.currentAddress = 0xc000 + dmc.addressReg * 64;
        dmc.bytesRemaining = dmc.lengthReg * 16 + 1;
        dmc.fetchPending = true;
      }
    } else {
      dmc.bytesRemaining = 0;
    }
    dmc.irqFlag = false;
  }

  readApuStatus(sideEffects) {
    const apu = this.state.apu;
    const value = (apu.dmc.irqFlag ? 0x80 : 0)
      | (apu.frame.irqFlag ? 0x40 : 0)
      | (apu.dmc.bytesRemaining > 0 ? 0x10 : 0)
      | (apu.noise.length > 0 ? 0x08 : 0)
      | (apu.triangle.length > 0 ? 0x04 : 0)
      | (apu.pulses[1].length > 0 ? 0x02 : 0)
      | (apu.pulses[0].length > 0 ? 0x01 : 0);
    if (sideEffects) apu.frame.irqFlag = false;
    return value;
  }

  writeFrameCounter(value) {
    const frame = this.state.apu.frame;
    frame.mode = (value >> 7) & 0x01;
    frame.inhibit = (value & 0x40) !== 0;
    if (frame.inhibit) frame.irqFlag = false;
    frame.position = 0;
    if (frame.mode === 1) {
      this.quarterFrameClock();
      this.halfFrameClock();
    }
  }

  writeApuRegister(address, value) {
    const apu = this.state.apu;
    if (address < 0x4008) {
      const pulse = apu.pulses[address < 0x4004 ? 0 : 1];
      const register = address & 0x03;
      if (register === 0) {
        pulse.duty = (value >> 6) & 0x03;
        pulse.halt = (value & 0x20) !== 0;
        pulse.constant = (value & 0x10) !== 0;
        pulse.volume = value & 0x0f;
      } else if (register === 1) {
        pulse.sweepEnable = (value & 0x80) !== 0;
        pulse.sweepPeriod = (value >> 4) & 0x07;
        pulse.sweepNegate = (value & 0x08) !== 0;
        pulse.sweepShift = value & 0x07;
        pulse.sweepReload = true;
      } else if (register === 2) {
        pulse.period = (pulse.period & 0x0700) | value;
      } else {
        pulse.period = (pulse.period & 0x00ff) | ((value & 0x07) << 8);
        const channelIndex = address < 0x4004 ? 0 : 1;
        if ((apu.enableBits & (1 << channelIndex)) !== 0) {
          pulse.length = NES_LENGTH_TABLE[(value >> 3) & 0x1f];
        }
        pulse.envStart = true;
        pulse.dutyStep = 0;
      }
      return;
    }
    if (address === 0x4008) {
      apu.triangle.control = (value & 0x80) !== 0;
      apu.triangle.reloadValue = value & 0x7f;
    } else if (address === 0x400a) {
      apu.triangle.period = (apu.triangle.period & 0x0700) | value;
    } else if (address === 0x400b) {
      apu.triangle.period = (apu.triangle.period & 0x00ff) | ((value & 0x07) << 8);
      if ((apu.enableBits & 0x04) !== 0) {
        apu.triangle.length = NES_LENGTH_TABLE[(value >> 3) & 0x1f];
      }
      apu.triangle.linearReload = true;
    } else if (address === 0x400c) {
      apu.noise.halt = (value & 0x20) !== 0;
      apu.noise.constant = (value & 0x10) !== 0;
      apu.noise.volume = value & 0x0f;
    } else if (address === 0x400e) {
      apu.noise.mode = (value & 0x80) !== 0;
      apu.noise.periodIndex = value & 0x0f;
    } else if (address === 0x400f) {
      if ((apu.enableBits & 0x08) !== 0) {
        apu.noise.length = NES_LENGTH_TABLE[(value >> 3) & 0x1f];
      }
      apu.noise.envStart = true;
    } else if (address === 0x4010) {
      apu.dmc.irqEnable = (value & 0x80) !== 0;
      apu.dmc.loop = (value & 0x40) !== 0;
      apu.dmc.rateIndex = value & 0x0f;
      if (!apu.dmc.irqEnable) apu.dmc.irqFlag = false;
    } else if (address === 0x4011) {
      apu.dmc.level = value & 0x7f;
    } else if (address === 0x4012) {
      apu.dmc.addressReg = value;
    } else if (address === 0x4013) {
      apu.dmc.lengthReg = value;
    }
    // $4009 and $400d are unused: writes ignored.
  }

  // ---- cpu bus -------------------------------------------------------

  readBus(address, sideEffects = true) {
    const addr = address & 0xffff;
    if (addr < 0x2000) return this.state.ram[addr & 0x07ff];
    if (addr < 0x4000) return this.ppuRegisterRead(addr & 0x07, sideEffects);
    if (addr === 0x4015) return this.readApuStatus(sideEffects);
    if (addr === 0x4016) return this.controllerRead(0, sideEffects);
    if (addr === 0x4017) return this.controllerRead(1, sideEffects);
    if (addr < 0x6000) {
      if((this.cartridge.mapper===6||this.cartridge.mapper===17)&&addr>=0x5000)return this.state.mapper.scratch[addr-0x5000];
      return 0;
    }
    if (addr < 0x8000) {
      if(!this.prgRamReadable())return 0;
      const off=(this.cartridge.mapper===6||this.cartridge.mapper===17)?(((this.state.mapper.mode4500>>4)&3)*8192+(addr-0x6000)):addr-0x6000;
      return this.state.prgRam[off];
    }
    return this.prgRom[this.prgRomOffset(addr)];
  }

  writeBus(address, value) {
    const addr = address & 0xffff;
    const byte = value & 0xff;
    if (addr < 0x2000) {
      this.state.ram[addr & 0x07ff] = byte;
    } else if (addr < 0x4000) {
      this.ppuRegisterWrite(addr & 0x07, byte);
    } else if (addr < 0x4014) {
      this.writeApuRegister(addr, byte);
    } else if (addr === 0x4014) {
      this.oamDma(byte);
    } else if (addr === 0x4015) {
      this.writeApuStatus(byte);
    } else if (addr === 0x4016) {
      this.controllerStrobeWrite(byte);
    } else if (addr === 0x4017) {
      this.writeFrameCounter(byte);
    } else if (addr < 0x6000) {
      this.expansionWrite(addr,byte);
    } else if (addr < 0x8000) {
      if(this.cartridge.mapper===34&&this.cartridge.variant==='nina'&&addr>=0x7ffd){
        const m=this.state.mapper;
        if(addr===0x7ffd)m.prgBank=byte&1; else if(addr===0x7ffe)m.chrBank0=byte&15; else m.chrBank1=byte&15;
      }
      if (this.prgRamWritable()) {
        const offset = (this.cartridge.mapper===6||this.cartridge.mapper===17)?(((this.state.mapper.mode4500>>4)&3)*8192+(addr-0x6000)):addr-0x6000;
        if (this.state.prgRam[offset] !== byte) {
          this.state.prgRam[offset] = byte;
          this.state.persistentDirty = true;
        }
      }
    } else {
      this.mapperWrite(addr, byte);
    }
  }

  expansionWrite(addr,byte){
    const mapper=this.cartridge.mapper,m=this.state.mapper;
    if(mapper===79&&(addr&0xe100)===0x4100){m.chrBank=byte&7;m.prgBank=(byte>>3)&1;return;}
    if(mapper===113&&(addr&0xe100)===0x4100){m.mirror=(byte>>7)&1;m.chrBank=(((byte>>3)&8)|(byte&7));m.prgBank=(byte>>3)&7;return;}
    if(mapper!==6&&mapper!==17)return;
    if(addr>=0x5000){m.scratch[addr-0x5000]=byte;return;}
    if(addr>=0x42fc&&addr<=0x42ff){m.protect=!!(addr&2);m.mirrorType=((addr&1)<<1)|((byte>>4)&1);m.latchMode=(byte>>5)&7;return;}
    if(addr>=0x43fc&&addr<=0x43ff){m.sharedChr=byte&3;if(addr&1)m.bankMode=0;else m.bankMode=(addr&2)?2:4;return;}
    if(addr===0x4500){m.mode4500=byte;return;}
    if(addr===0x4501){m.irqFlag=false;m.irqCounting=false;return;}
    if(addr===0x4502){m.irqCounter=(m.irqCounter&0xff00)|byte;m.irqFlag=false;return;}
    if(addr===0x4503){m.irqCounter=(m.irqCounter&0xff)|(byte<<8);m.irqCounting=true;m.irqFlag=false;return;}
    if(addr>=0x4504&&addr<=0x4507){const w=addr-0x4504;if(m.bankMode===4)m.prgRegs[w]=byte&63;else{m.prgRegs[w]=(byte>>2)&63;m.sharedChr=byte&3;}return;}
    if(addr>=0x4510&&addr<=0x4517){m.chrRegs[addr-0x4510]=byte;return;}
    if(addr>=0x4518&&addr<=0x451b){m.ntRegs[addr-0x4518]=byte;return;}
  }
  magicIrqClock(n){const m=this.state.mapper;if(!m.irqCounting)return;const sum=m.irqCounter+n;if(sum>0xffff)m.irqFlag=true;m.irqCounter=sum&0xffff;}

  oamDma(page) {
    const ppu = this.state.ppu;
    for (let index = 0; index < 256; index += 1) {
      const byte = this.readBus((page << 8) | index);
      ppu.oam[ppu.oamAddress] = (ppu.oamAddress & 0x03) === 2 ? byte & 0xe3 : byte;
      ppu.oamAddress = (ppu.oamAddress + 1) & 0xff;
    }
    this.dmaRequested = true;
  }

  // ---- ppu rendering and timing --------------------------------------

  renderingEnabled() {
    return (this.state.ppu.mask & 0x18) !== 0;
  }

  renderScanline(line) {
    const ppu = this.state.ppu;
    const greyscale = (ppu.mask & 0x01) !== 0;
    const backdrop = ppu.palette[0] & (greyscale ? 0x30 : 0x3f);
    const out = ppu.framePixels.subarray(line * NES_VIDEO_WIDTH, (line + 1) * NES_VIDEO_WIDTH);
    const bgEnabled = (ppu.mask & 0x08) !== 0;
    const spriteEnabled = (ppu.mask & 0x10) !== 0;
    if (!bgEnabled && !spriteEnabled) {
      out.fill(backdrop);
      return;
    }

    const bgValue = new Uint8Array(NES_VIDEO_WIDTH);
    const bgColor = new Uint8Array(NES_VIDEO_WIDTH);
    if (bgEnabled) {
      const v = ppu.v;
      const coarseX0 = v & 0x1f;
      const coarseY = (v >> 5) & 0x1f;
      const nametableBits = (v >> 10) & 0x03;
      const fineY = (v >> 12) & 0x07;
      const patternBase = (ppu.control & 0x10) !== 0 ? 0x1000 : 0x0000;
      const showLeft = (ppu.mask & 0x02) !== 0;
      let cachedTileKey = -1;
      let cachedLow = 0;
      let cachedHigh = 0;
      let cachedPalette = 0;
      for (let column = 0; column < NES_VIDEO_WIDTH; column += 1) {
        if (column < 8 && !showLeft) continue;
        const total = column + ppu.x;
        const tileColumn = coarseX0 + (total >> 3);
        const inTile = total & 0x07;
        const coarseX = tileColumn & 0x1f;
        const table = (nametableBits & 0x02)
          | ((nametableBits & 0x01) ^ ((tileColumn >> 5) & 0x01));
        const tileKey = table * 2048 + coarseY * 32 + coarseX;
        if (tileKey !== cachedTileKey) {
          cachedTileKey = tileKey;
          const page = this.nametablePage(table);
          const tileIndex = ppu.nametable[page * 1024 + coarseY * 32 + coarseX];
          const patternAddress = patternBase + tileIndex * 16 + fineY;
          cachedLow = this.chrRead(patternAddress);
          cachedHigh = this.chrRead(patternAddress + 8);
          const attribute = ppu.nametable[
            page * 1024 + 960 + (coarseY >> 2) * 8 + (coarseX >> 2)
          ];
          const shift = ((coarseY & 0x02) !== 0 ? 4 : 0) + ((coarseX & 0x02) !== 0 ? 2 : 0);
          cachedPalette = (attribute >> shift) & 0x03;
        }
        const bit = 7 - inTile;
        const value = (((cachedHigh >> bit) & 0x01) << 1) | ((cachedLow >> bit) & 0x01);
        bgValue[column] = value;
        if (value !== 0) {
          bgColor[column] = ppu.palette[cachedPalette * 4 + value];
        }
      }
    }

    const spriteValue = new Uint8Array(NES_VIDEO_WIDTH);
    const spriteColor = new Uint8Array(NES_VIDEO_WIDTH);
    const spritePriority = new Uint8Array(NES_VIDEO_WIDTH);
    const spriteIndex = new Int16Array(NES_VIDEO_WIDTH).fill(-1);
    if (spriteEnabled) {
      const height = (ppu.control & 0x20) !== 0 ? 16 : 8;
      const showLeft = (ppu.mask & 0x04) !== 0;
      let drawn = 0;
      for (let index = 0; index < 64; index += 1) {
        const top = ppu.oam[index * 4] + 1;
        const row = line - top;
        if (row < 0 || row >= height) continue;
        if (drawn === 8) {
          ppu.overflow = true;
          break;
        }
        drawn += 1;
        const tile = ppu.oam[index * 4 + 1];
        const attributes = ppu.oam[index * 4 + 2];
        const spriteX = ppu.oam[index * 4 + 3];
        const flipHorizontal = (attributes & 0x40) !== 0;
        const flipVertical = (attributes & 0x80) !== 0;
        let patternAddress;
        if (height === 8) {
          const base = (ppu.control & 0x08) !== 0 ? 0x1000 : 0x0000;
          const tileRow = flipVertical ? 7 - row : row;
          patternAddress = base + tile * 16 + tileRow;
        } else {
          const base = (tile & 0x01) !== 0 ? 0x1000 : 0x0000;
          const flippedRow = flipVertical ? 15 - row : row;
          const halfTile = (tile & 0xfe) + (flippedRow >= 8 ? 1 : 0);
          patternAddress = base + halfTile * 16 + (flippedRow & 0x07);
        }
        const low = this.chrRead(patternAddress);
        const high = this.chrRead(patternAddress + 8);
        for (let pixel = 0; pixel < 8; pixel += 1) {
          const column = spriteX + pixel;
          if (column >= NES_VIDEO_WIDTH) break;
          if (column < 8 && !showLeft) continue;
          if (spriteIndex[column] !== -1) continue;
          const bit = flipHorizontal ? pixel : 7 - pixel;
          const value = (((high >> bit) & 0x01) << 1) | ((low >> bit) & 0x01);
          if (value === 0) continue;
          spriteValue[column] = value;
          spriteColor[column] = ppu.palette[16 + (attributes & 0x03) * 4 + value];
          spritePriority[column] = (attributes & 0x20) !== 0 ? 1 : 0;
          spriteIndex[column] = index;
        }
      }
    }

    if (bgEnabled && spriteEnabled && !ppu.sprite0) {
      const leftClipped = (ppu.mask & 0x06) !== 0x06;
      for (let column = 0; column < 255; column += 1) {
        if (column < 8 && leftClipped) continue;
        if (spriteIndex[column] === 0 && bgValue[column] !== 0) {
          ppu.sprite0 = true;
          break;
        }
      }
    }

    for (let column = 0; column < NES_VIDEO_WIDTH; column += 1) {
      let color;
      if (spriteValue[column] !== 0
        && (bgValue[column] === 0 || spritePriority[column] === 0)) {
        color = spriteColor[column];
      } else if (bgValue[column] !== 0) {
        color = bgColor[column];
      } else {
        color = ppu.palette[0];
      }
      out[column] = color & (greyscale ? 0x30 : 0x3f);
    }
  }

  incrementY() {
    const ppu = this.state.ppu;
    let v = ppu.v;
    if ((v & 0x7000) !== 0x7000) {
      v += 0x1000;
    } else {
      v &= ~0x7000;
      let coarseY = (v >> 5) & 0x1f;
      if (coarseY === 29) {
        coarseY = 0;
        v ^= 0x0800;
      } else if (coarseY === 31) {
        coarseY = 0;
      } else {
        coarseY += 1;
      }
      v = (v & ~0x03e0) | (coarseY << 5);
    }
    ppu.v = v & 0x7fff;
  }

  mmc3IrqClock() {
    if (this.cartridge.mapper !== 4) return;
    const mapper = this.state.mapper;
    if (mapper.irqCounter === 0 || mapper.irqReload) {
      mapper.irqCounter = mapper.irqLatch;
      mapper.irqReload = false;
    } else {
      mapper.irqCounter -= 1;
    }
    if (mapper.irqCounter === 0 && mapper.irqEnable) {
      mapper.irqFlag = true;
    }
  }

  advanceDot() {
    const state = this.state;
    const ppu = state.ppu;
    state.dot += 1;
    if (state.scanline === 241 && state.dot === 1) {
      ppu.vblank = true;
      if ((ppu.control & 0x80) !== 0) state.cpu.pendingNmi = true;
    }
    const lineLength = state.scanline === 261
      && state.frameParity === 1
      && (ppu.mask & 0x08) !== 0
      ? 340
      : 341;
    if (state.dot < lineLength) return;
    const ending = state.scanline;
    const next = (ending + 1) % 262;
    state.dot = 0;
    state.scanline = next;
    if((ending<240||ending===261)&&this.renderingEnabled()&&(this.cartridge.mapper===6||this.cartridge.mapper===17)&&(this.state.mapper.mode4500&8))this.magicIrqClock(8);
    if (ending < 240) {
      this.renderScanline(ending);
      if (this.renderingEnabled()) this.incrementY();
    }
    if (ending === 261) {
      state.frameParity ^= 1;
      this.completedFrame = Uint8Array.from(ppu.framePixels);
      this.frameCompleted = true;
      ppu.framePixels.fill(0);
    }
    if (next === 261) {
      ppu.vblank = false;
      ppu.sprite0 = false;
      ppu.overflow = false;
      if (this.renderingEnabled()) {
        ppu.v = (ppu.v & ~0x7be0) | (ppu.t & 0x7be0);
        ppu.v = (ppu.v & ~0x041f) | (ppu.t & 0x041f);
        this.mmc3IrqClock();
      }
    } else if (next < 240 && this.renderingEnabled()) {
      ppu.v = (ppu.v & ~0x041f) | (ppu.t & 0x041f);
      this.mmc3IrqClock();
    }
  }

  // ---- apu advance and mixing ----------------------------------------

  pulseOutput(pulse, index) {
    if (pulse.length === 0) return 0;
    if (NES_DUTY_SEQUENCES[pulse.duty][pulse.dutyStep] === 0) return 0;
    if (pulse.period < 8 || this.sweepTarget(pulse, index) > 0x7ff) return 0;
    return pulse.constant ? pulse.volume : pulse.envDecay;
  }

  noiseOutput() {
    const noise = this.state.apu.noise;
    if (noise.length === 0 || (noise.lfsr & 0x01) !== 0) return 0;
    return noise.constant ? noise.volume : noise.envDecay;
  }

  mixedSample() {
    const apu = this.state.apu;
    const pulseSum = this.pulseOutput(apu.pulses[0], 0)
      + this.pulseOutput(apu.pulses[1], 1);
    const pulseOut = pulseSum === 0
      ? 0
      : 95.88 / (8128 / pulseSum + 100);
    const tndInner = NES_TRIANGLE_STEPS[apu.triangle.step] / 8227
      + this.noiseOutput() / 12241
      + apu.dmc.level / 22638;
    const tndOut = tndInner === 0
      ? 0
      : 159.79 / (1 / tndInner + 100);
    const value = Math.max(0, Math.min(1, pulseOut + tndOut));
    return Math.round(value * 32767);
  }

  dmcLoadBuffer() {
    const dmc = this.state.apu.dmc;
    if (!dmc.bufferFull) return;
    dmc.shift = dmc.buffer;
    dmc.bitsRemaining = 8;
    dmc.bufferFull = false;
    if (dmc.bytesRemaining > 0) dmc.fetchPending = true;
  }

  dmcFetch() {
    const dmc = this.state.apu.dmc;
    if (!dmc.fetchPending) return;
    dmc.fetchPending = false;
    dmc.buffer = this.readBus(dmc.currentAddress);
    dmc.bufferFull = true;
    dmc.currentAddress = dmc.currentAddress === 0xffff
      ? 0x8000
      : dmc.currentAddress + 1;
    dmc.bytesRemaining -= 1;
    if (dmc.bytesRemaining === 0) {
      if (dmc.loop) {
        dmc.currentAddress = 0xc000 + dmc.addressReg * 64;
        dmc.bytesRemaining = dmc.lengthReg * 16 + 1;
      } else if (dmc.irqEnable) {
        dmc.irqFlag = true;
      }
    }
    if (dmc.bitsRemaining === 0) this.dmcLoadBuffer();
  }

  advanceApuCycle() {
    const apu = this.state.apu;
    const frame = apu.frame;
    frame.position += 1;
    if (frame.position === 7457) {
      this.quarterFrameClock();
    } else if (frame.position === 14913) {
      this.quarterFrameClock();
      this.halfFrameClock();
    } else if (frame.position === 22371) {
      this.quarterFrameClock();
    } else if (frame.mode === 0 && frame.position === 29829) {
      this.quarterFrameClock();
      this.halfFrameClock();
      if (!frame.inhibit) frame.irqFlag = true;
    } else if (frame.mode === 1 && frame.position === 37281) {
      this.quarterFrameClock();
      this.halfFrameClock();
    }
    if (frame.position >= (frame.mode === 0 ? 29830 : 37282)) {
      frame.position = 0;
    }

    if (this.state.totalCpuCycles % 2 === 0) {
      for (const pulse of apu.pulses) {
        pulse.timer -= 1;
        if (pulse.timer < 0) {
          pulse.timer = pulse.period;
          pulse.dutyStep = (pulse.dutyStep + 1) & 0x07;
        }
      }
    }
    const tri = apu.triangle;
    tri.timer -= 1;
    if (tri.timer < 0) {
      tri.timer = tri.period;
      if (tri.length > 0 && tri.linear > 0) {
        tri.step = (tri.step + 1) & 0x1f;
      }
    }
    const noise = apu.noise;
    noise.timer -= 1;
    if (noise.timer < 0) {
      noise.timer = NES_NOISE_PERIODS[noise.periodIndex] - 1;
      const feedback = (noise.lfsr & 0x01)
        ^ ((noise.lfsr >> (noise.mode ? 6 : 1)) & 0x01);
      noise.lfsr = (noise.lfsr >> 1) | (feedback << 14);
    }
    const dmc = apu.dmc;
    dmc.timer -= 1;
    if (dmc.timer < 0) {
      dmc.timer = NES_DMC_RATES[dmc.rateIndex] - 1;
      if (dmc.bitsRemaining > 0) {
        const bit = dmc.shift & 0x01;
        dmc.shift >>= 1;
        dmc.bitsRemaining -= 1;
        if (bit === 1 && dmc.level <= 125) dmc.level += 2;
        else if (bit === 0 && dmc.level >= 2) dmc.level -= 2;
        if (dmc.bitsRemaining === 0) this.dmcLoadBuffer();
      }
    }

    apu.samplePhase += NES_AUDIO_SAMPLE_RATE * 12;
    if (apu.samplePhase >= 21477272) {
      apu.samplePhase -= 21477272;
      if (this.sampleSink !== null) this.sampleSink.push(this.mixedSample());
    }
  }

  advanceCycles(cycles) {
    for (let index = 0; index < cycles; index += 1) {
      this.state.totalCpuCycles += 1;
      if((this.cartridge.mapper===6||this.cartridge.mapper===17)&&(this.state.mapper.mode4500&8)===0)this.magicIrqClock(1);
      this.advanceApuCycle();
      this.advanceDot();
      this.advanceDot();
      this.advanceDot();
    }
  }

  irqLineAsserted() {
    const apu = this.state.apu;
    if (apu.frame.irqFlag && !apu.frame.inhibit) return true;
    if (apu.dmc.irqFlag) return true;
    if (this.cartridge.mapper === 4 && this.state.mapper.irqFlag) return true;
    if ((this.cartridge.mapper===6||this.cartridge.mapper===17)&&this.state.mapper.irqFlag)return true;
    return false;
  }

  // ---- cpu -----------------------------------------------------------

  setFlag(bit, on) {
    if (on) this.state.cpu.p |= bit;
    else this.state.cpu.p &= ~bit;
    this.state.cpu.p = (this.state.cpu.p & 0xcf) | 0x20;
  }

  flag(bit) {
    return (this.state.cpu.p & bit) !== 0;
  }

  setNZ(value) {
    this.setFlag(0x80, (value & 0x80) !== 0);
    this.setFlag(0x02, (value & 0xff) === 0);
  }

  push(value) {
    const cpu = this.state.cpu;
    this.writeBus(0x0100 | cpu.sp, value);
    cpu.sp = (cpu.sp - 1) & 0xff;
  }

  pull() {
    const cpu = this.state.cpu;
    cpu.sp = (cpu.sp + 1) & 0xff;
    return this.readBus(0x0100 | cpu.sp);
  }

  dispatchInterrupt(vector) {
    const cpu = this.state.cpu;
    this.push((cpu.pc >> 8) & 0xff);
    this.push(cpu.pc & 0xff);
    this.push((cpu.p & 0xcf) | 0x20);
    this.setFlag(0x04, true);
    cpu.pc = this.readBus(vector) | (this.readBus(vector + 1) << 8);
    return 7;
  }

  executeInstruction() {
    const cpu = this.state.cpu;
    const opcodeAddress = cpu.pc;
    const opcode = this.readBus(opcodeAddress);
    const entry = NES_OPCODES[opcode];
    if (entry === null) {
      cpu.fault = { code: 'unofficial-opcode', opcode, pc: opcodeAddress };
      return 0;
    }
    const { mnemonic, mode } = entry;
    const operandByte = () => this.readBus((opcodeAddress + 1) & 0xffff);
    const operandWord = () => operandByte()
      | (this.readBus((opcodeAddress + 2) & 0xffff) << 8);
    const size = ['imp', 'acc'].includes(mode) ? 1
      : ['abs', 'abx', 'aby', 'ind'].includes(mode) ? 3 : 2;
    let address = null;
    let pageCrossed = false;
    if (mode === 'imm') {
      address = (opcodeAddress + 1) & 0xffff;
    } else if (mode === 'zp') {
      address = operandByte();
    } else if (mode === 'zpx') {
      address = (operandByte() + cpu.x) & 0xff;
    } else if (mode === 'zpy') {
      address = (operandByte() + cpu.y) & 0xff;
    } else if (mode === 'abs') {
      address = operandWord();
    } else if (mode === 'abx' || mode === 'aby') {
      const base = operandWord();
      address = (base + (mode === 'abx' ? cpu.x : cpu.y)) & 0xffff;
      pageCrossed = (base & 0xff00) !== (address & 0xff00);
    } else if (mode === 'izx') {
      const pointer = (operandByte() + cpu.x) & 0xff;
      address = this.readBus(pointer) | (this.readBus((pointer + 1) & 0xff) << 8);
    } else if (mode === 'izy') {
      const pointer = operandByte();
      const base = this.readBus(pointer) | (this.readBus((pointer + 1) & 0xff) << 8);
      address = (base + cpu.y) & 0xffff;
      pageCrossed = (base & 0xff00) !== (address & 0xff00);
    } else if (mode === 'ind') {
      const pointer = operandWord();
      const highAddress = (pointer & 0xff00) | ((pointer + 1) & 0x00ff);
      address = this.readBus(pointer) | (this.readBus(highAddress) << 8);
    }
    let nextPc = (opcodeAddress + size) & 0xffff;
    let cycles = entry.cycles
      + (entry.pageCrossAdd && mode !== 'rel' && pageCrossed ? 1 : 0);
    const readOperand = () => this.readBus(address);

    switch (mnemonic) {
      case 'LDA': cpu.a = readOperand(); this.setNZ(cpu.a); break;
      case 'LDX': cpu.x = readOperand(); this.setNZ(cpu.x); break;
      case 'LDY': cpu.y = readOperand(); this.setNZ(cpu.y); break;
      case 'STA': this.writeBus(address, cpu.a); break;
      case 'STX': this.writeBus(address, cpu.x); break;
      case 'STY': this.writeBus(address, cpu.y); break;
      case 'TAX': cpu.x = cpu.a; this.setNZ(cpu.x); break;
      case 'TAY': cpu.y = cpu.a; this.setNZ(cpu.y); break;
      case 'TXA': cpu.a = cpu.x; this.setNZ(cpu.a); break;
      case 'TYA': cpu.a = cpu.y; this.setNZ(cpu.a); break;
      case 'TSX': cpu.x = cpu.sp; this.setNZ(cpu.x); break;
      case 'TXS': cpu.sp = cpu.x; break;
      case 'PHA': this.push(cpu.a); break;
      case 'PHP': this.push(cpu.p | 0x30); break;
      case 'PLA': cpu.a = this.pull(); this.setNZ(cpu.a); break;
      case 'PLP': cpu.p = (this.pull() & 0xcf) | 0x20; break;
      case 'AND': cpu.a &= readOperand(); this.setNZ(cpu.a); break;
      case 'ORA': cpu.a |= readOperand(); this.setNZ(cpu.a); break;
      case 'EOR': cpu.a ^= readOperand(); this.setNZ(cpu.a); break;
      case 'ADC': {
        const value = readOperand();
        const sum = cpu.a + value + (this.flag(0x01) ? 1 : 0);
        this.setFlag(0x40, ((cpu.a ^ sum) & (value ^ sum) & 0x80) !== 0);
        this.setFlag(0x01, sum > 0xff);
        cpu.a = sum & 0xff;
        this.setNZ(cpu.a);
        break;
      }
      case 'SBC': {
        const value = readOperand();
        const difference = cpu.a - value - (this.flag(0x01) ? 0 : 1);
        this.setFlag(0x40, ((cpu.a ^ difference) & (cpu.a ^ value) & 0x80) !== 0);
        this.setFlag(0x01, difference >= 0);
        cpu.a = difference & 0xff;
        this.setNZ(cpu.a);
        break;
      }
      case 'CMP': case 'CPX': case 'CPY': {
        const register = mnemonic === 'CMP' ? cpu.a : mnemonic === 'CPX' ? cpu.x : cpu.y;
        const difference = register - readOperand();
        this.setFlag(0x01, difference >= 0);
        this.setNZ(difference & 0xff);
        break;
      }
      case 'BIT': {
        const value = readOperand();
        this.setFlag(0x02, (cpu.a & value) === 0);
        this.setFlag(0x80, (value & 0x80) !== 0);
        this.setFlag(0x40, (value & 0x40) !== 0);
        break;
      }
      case 'ASL': case 'LSR': case 'ROL': case 'ROR': {
        const original = mode === 'acc' ? cpu.a : readOperand();
        let result;
        if (mnemonic === 'ASL') {
          this.setFlag(0x01, (original & 0x80) !== 0);
          result = (original << 1) & 0xff;
        } else if (mnemonic === 'LSR') {
          this.setFlag(0x01, (original & 0x01) !== 0);
          result = original >> 1;
        } else if (mnemonic === 'ROL') {
          const carryIn = this.flag(0x01) ? 1 : 0;
          this.setFlag(0x01, (original & 0x80) !== 0);
          result = ((original << 1) | carryIn) & 0xff;
        } else {
          const carryIn = this.flag(0x01) ? 0x80 : 0;
          this.setFlag(0x01, (original & 0x01) !== 0);
          result = (original >> 1) | carryIn;
        }
        this.setNZ(result);
        if (mode === 'acc') cpu.a = result;
        else this.writeBus(address, result);
        break;
      }
      case 'INC': case 'DEC': {
        const result = (readOperand() + (mnemonic === 'INC' ? 1 : -1)) & 0xff;
        this.setNZ(result);
        this.writeBus(address, result);
        break;
      }
      case 'INX': cpu.x = (cpu.x + 1) & 0xff; this.setNZ(cpu.x); break;
      case 'INY': cpu.y = (cpu.y + 1) & 0xff; this.setNZ(cpu.y); break;
      case 'DEX': cpu.x = (cpu.x - 1) & 0xff; this.setNZ(cpu.x); break;
      case 'DEY': cpu.y = (cpu.y - 1) & 0xff; this.setNZ(cpu.y); break;
      case 'JMP': nextPc = address; break;
      case 'JSR': {
        const returnAddress = (opcodeAddress + 2) & 0xffff;
        this.push((returnAddress >> 8) & 0xff);
        this.push(returnAddress & 0xff);
        nextPc = address;
        break;
      }
      case 'RTS': {
        const low = this.pull();
        const high = this.pull();
        nextPc = (((high << 8) | low) + 1) & 0xffff;
        break;
      }
      case 'RTI': {
        cpu.p = (this.pull() & 0xcf) | 0x20;
        const low = this.pull();
        const high = this.pull();
        nextPc = (high << 8) | low;
        break;
      }
      case 'BRK': {
        const pushedPc = (opcodeAddress + 2) & 0xffff;
        this.push((pushedPc >> 8) & 0xff);
        this.push(pushedPc & 0xff);
        this.push(cpu.p | 0x30);
        this.setFlag(0x04, true);
        nextPc = this.readBus(0xfffe) | (this.readBus(0xffff) << 8);
        break;
      }
      case 'BPL': case 'BMI': case 'BVC': case 'BVS':
      case 'BCC': case 'BCS': case 'BNE': case 'BEQ': {
        const conditions = {
          BPL: !this.flag(0x80), BMI: this.flag(0x80),
          BVC: !this.flag(0x40), BVS: this.flag(0x40),
          BCC: !this.flag(0x01), BCS: this.flag(0x01),
          BNE: !this.flag(0x02), BEQ: this.flag(0x02),
        };
        if (conditions[mnemonic]) {
          const offsetByte = operandByte();
          const offset = offsetByte < 128 ? offsetByte : offsetByte - 256;
          const target = (nextPc + offset) & 0xffff;
          cycles += 1 + ((target & 0xff00) !== (nextPc & 0xff00) ? 1 : 0);
          nextPc = target;
        }
        break;
      }
      case 'CLC': this.setFlag(0x01, false); break;
      case 'SEC': this.setFlag(0x01, true); break;
      case 'CLI': this.setFlag(0x04, false); break;
      case 'SEI': this.setFlag(0x04, true); break;
      case 'CLD': this.setFlag(0x08, false); break;
      case 'SED': this.setFlag(0x08, true); break;
      case 'CLV': this.setFlag(0x40, false); break;
      case 'NOP': break;
      default:
        throw nesError('internal', `unimplemented official mnemonic ${mnemonic}`);
    }
    cpu.pc = nextPc;
    return cycles;
  }

  runQuantum() {
    if (this.cartridge === null || !this.state.loaded) {
      throw nesError('no-media', 'load media before running a quantum');
    }
    const state = this.state;
    state.inputMasks = [...this.pendingInputMasks];
    if (state.controllers.strobe) {
      state.controllers.latched = [...state.inputMasks];
      state.controllers.position = [0, 0];
    }
    this.sampleSink = [];
    // quantum ends at frame completion, not a fixed dot count:
    // instruction-granularity overshoot past a fixed target would
    // drift the boundary phase every quantum until a quantum
    // contained no completed frame and emitted a blank picture
    // (flashing class, oz video 2027-01-01). overshoot into the
    // next frame is carried phase, bounded by one instruction.
    this.frameCompleted = false;
    const quantumIndex = state.quantumIndex;

    while (!this.frameCompleted) {
      if (state.cpu.fault !== null && state.resetPendingCycles === 0) {
        // faulted: picture free-runs to the quantum boundary.
        this.advanceCycles(1);
        continue;
      }
      if (state.resetPendingCycles > 0) {
        const cycles = state.resetPendingCycles;
        state.resetPendingCycles = 0;
        this.advanceCycles(cycles);
        continue;
      }
      if (state.apu.dmc.fetchPending) {
        this.dmcFetch();
        this.advanceCycles(4);
        continue;
      }
      if (state.cpu.pendingNmi) {
        state.cpu.pendingNmi = false;
        this.advanceCycles(this.dispatchInterrupt(0xfffa));
        continue;
      }
      if (!this.flag(0x04) && this.irqLineAsserted()) {
        this.advanceCycles(this.dispatchInterrupt(0xfffe));
        continue;
      }
      this.dmaRequested = false;
      const cycles = this.executeInstruction();
      if (cycles > 0) this.advanceCycles(cycles);
      if (this.dmaRequested) {
        this.dmaRequested = false;
        const halt = state.totalCpuCycles % 2 === 0 ? 513 : 514;
        this.inDmaHalt = true;
        this.advanceCycles(halt);
        this.inDmaHalt = false;
        if (state.apu.dmc.fetchPending) {
          // fetch due during the halt is absorbed into it: the byte
          // is fetched now with no extra stall.
          this.dmcFetch();
        }
      }
    }

    const frame = {
      quantumIndex,
      video: {
        width: NES_VIDEO_WIDTH,
        height: NES_VIDEO_HEIGHT,
        format: NES_VIDEO.format,
        pixels: Uint8Array.from(this.completedFrame),
      },
      audio: {
        sampleRate: NES_AUDIO_SAMPLE_RATE,
        channels: 1,
        mapping: NES_AUDIO_MAPPING_ID,
        sampleFormat: 'int16-unipolar',
        samples: Int16Array.from(this.sampleSink),
      },
      fault: state.cpu.fault === null ? null : { ...state.cpu.fault },
      persistentDirty: state.persistentDirty,
    };
    this.completedFrame = new Uint8Array(NES_VIDEO_WIDTH * NES_VIDEO_HEIGHT);
    this.sampleSink = null;
    state.quantumIndex += 1;
    return frame;
  }
}
