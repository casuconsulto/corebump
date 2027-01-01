// static analyzer: drop a rom in, get a structured report out
// instead of raw bytes. per-core analyzers are declared in a
// registry (ANALYZERS); v1 covers game boy and nes. the report is
// the canonical artifact: json first, the shell interface renders
// the same report, and the runner bridge carries the report (not
// bytes) to an llm doing atlas building or debugging.
//
// every claim carries a fidelity tag: "observed" (read straight
// out of the image: header fields, vectors, bytes at an offset) or
// "inferred" (derived by a heuristic that can be wrong: region
// classification, recursive-descent code coverage, function
// boundaries). evidence pointers name where the claim came from
// (offset, header byte, traversal seed) so a reader can re-check.
//
// code section includes the xref graph (who references each
// address: jumps, calls, data reads, pointer-table entries) and
// the call graph (function nodes discovered by recursive descent
// from entry points and call targets, call edges between them,
// dead-code candidates = bytes no traversal reached). both are
// inferred: indirect jumps and bank switching hide edges, and the
// unknowns section says so by name.

import { sha256Hex } from './hash.js';

export const ANALYZER_REPORT_KIND = 'corebump.analyzer-report';
export const ANALYZER_REPORT_VERSION = 1;

function claim(value, fidelity, evidence) {
  return { value, fidelity, evidence };
}

function hex(value, width = 4) {
  return `0x${value.toString(16).padStart(width, '0')}`;
}

function entropyOf(bytes, start, end) {
  const counts = new Array(256).fill(0);
  const length = Math.max(0, end - start);
  if (length === 0) return 0;
  for (let index = start; index < end; index += 1) counts[bytes[index]] += 1;
  let entropy = 0;
  for (const count of counts) {
    if (count === 0) continue;
    const p = count / length;
    entropy -= p * Math.log2(p);
  }
  return Math.round(entropy * 1000) / 1000;
}

function zeroFraction(bytes, start, end) {
  const length = Math.max(0, end - start);
  if (length === 0) return 1;
  let zeros = 0;
  for (let index = start; index < end; index += 1) {
    if (bytes[index] === 0x00 || bytes[index] === 0xff) zeros += 1;
  }
  return Math.round((zeros / length) * 1000) / 1000;
}

// region classification is a heuristic over entropy + fill +
// reached-code density. it is labeled inferred everywhere it
// appears; a compressed data block and a code block can look
// alike and the unknowns section names that.
function classifyRegion({ entropy, fill, codeDensity }) {
  if (fill > 0.98) return 'empty';
  if (codeDensity > 0.35) return 'code';
  if (entropy > 7.2) return 'compressed-or-encrypted-data';
  if (entropy < 3.5) return 'sparse-data';
  if (codeDensity > 0.05) return 'mixed-code-data';
  return 'data';
}

function asciiStrings(bytes, { minLength = 4, limit = 200 } = {}) {
  const strings = [];
  let start = -1;
  const flush = (end) => {
    if (start >= 0 && end - start >= minLength && strings.length < limit) {
      let text = '';
      for (let index = start; index < end; index += 1) text += String.fromCharCode(bytes[index]);
      strings.push({ offset: start, length: end - start, text, encoding: 'ascii', fidelity: 'observed' });
    }
    start = -1;
  };
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte >= 0x20 && byte <= 0x7e) {
      if (start < 0) start = index;
    } else {
      flush(index);
    }
  }
  flush(bytes.length);
  return strings;
}

// ---------- game boy (sm83) disassembly index ----------

const GB_REG = ['b', 'c', 'd', 'e', 'h', 'l', '[hl]', 'a'];
const GB_RP = ['bc', 'de', 'hl', 'sp'];
const GB_RP2 = ['bc', 'de', 'hl', 'af'];
const GB_CC = ['nz', 'z', 'nc', 'c'];
const GB_ALU = ['add', 'adc', 'sub', 'sbc', 'and', 'xor', 'or', 'cp'];

// decode one sm83 instruction at offset. returns mnemonic text,
// byte length, flow kind, and any static target (cpu address).
function decodeGb(bytes, offset) {
  const op = bytes[offset];
  const imm8 = bytes[offset + 1] ?? 0;
  const imm16 = (bytes[offset + 1] ?? 0) | ((bytes[offset + 2] ?? 0) << 8);
  const rel = imm8 < 0x80 ? imm8 : imm8 - 0x100;
  const done = (text, length, flow = 'fallthrough', target = null, targetKind = null) => (
    { text, length, flow, target, targetKind }
  );
  if (op === 0xcb) {
    const cb = bytes[offset + 1] ?? 0;
    const reg = GB_REG[cb & 7];
    const bit = (cb >> 3) & 7;
    const group = cb >> 6;
    const names = ['rlc', 'rrc', 'rl', 'rr', 'sla', 'sra', 'swap', 'srl'];
    if (group === 0) return done(`${names[bit]} ${reg}`, 2);
    return done(`${['bit', 'res', 'set'][group - 1]} ${bit},${reg}`, 2);
  }
  if ((op & 0xc7) === 0x06) return done(`ld ${GB_REG[(op >> 3) & 7]},${hex(imm8, 2)}`, 2);
  if ((op & 0xc0) === 0x40 && op !== 0x76) {
    return done(`ld ${GB_REG[(op >> 3) & 7]},${GB_REG[op & 7]}`, 1);
  }
  if ((op & 0xc7) === 0xc6) return done(`${GB_ALU[(op >> 3) & 7]} a,${hex(imm8, 2)}`, 2);
  if ((op & 0xc0) === 0x80) return done(`${GB_ALU[(op >> 3) & 7]} a,${GB_REG[op & 7]}`, 1);
  if ((op & 0xc7) === 0x04) return done(`inc ${GB_REG[(op >> 3) & 7]}`, 1);
  if ((op & 0xc7) === 0x05) return done(`dec ${GB_REG[(op >> 3) & 7]}`, 1);
  if ((op & 0xcf) === 0x01) return done(`ld ${GB_RP[(op >> 4) & 3]},${hex(imm16)}`, 3, 'fallthrough', imm16, 'data');
  if ((op & 0xcf) === 0x03) return done(`inc ${GB_RP[(op >> 4) & 3]}`, 1);
  if ((op & 0xcf) === 0x0b) return done(`dec ${GB_RP[(op >> 4) & 3]}`, 1);
  if ((op & 0xcf) === 0x09) return done(`add hl,${GB_RP[(op >> 4) & 3]}`, 1);
  if ((op & 0xcf) === 0xc1) return done(`pop ${GB_RP2[(op >> 4) & 3]}`, 1);
  if ((op & 0xcf) === 0xc5) return done(`push ${GB_RP2[(op >> 4) & 3]}`, 1);
  if ((op & 0xe7) === 0x20) return done(`jr ${GB_CC[(op >> 3) & 3]},${hex(offset + 2 + rel)}`, 2, 'branch');
  if ((op & 0xe7) === 0xc2) return done(`jp ${GB_CC[(op >> 3) & 3]},${hex(imm16)}`, 3, 'branch', imm16, 'jump');
  if ((op & 0xe7) === 0xc4) return done(`call ${GB_CC[(op >> 3) & 3]},${hex(imm16)}`, 3, 'call', imm16, 'call');
  if ((op & 0xe7) === 0xc0) return done(`ret ${GB_CC[(op >> 3) & 3]}`, 1, 'branch');
  if ((op & 0xc7) === 0xc7) return done(`rst ${hex(op & 0x38, 2)}`, 1, 'call', op & 0x38, 'call');
  switch (op) {
    case 0x00: return done('nop', 1);
    case 0x10: return done('stop', 2, 'halt');
    case 0x76: return done('halt', 1, 'halt');
    case 0x18: return done(`jr ${hex(offset + 2 + rel)}`, 2, 'jump');
    case 0xc3: return done(`jp ${hex(imm16)}`, 3, 'jump', imm16, 'jump');
    case 0xcd: return done(`call ${hex(imm16)}`, 3, 'call', imm16, 'call');
    case 0xc9: return done('ret', 1, 'return');
    case 0xd9: return done('reti', 1, 'return');
    case 0xe9: return done('jp hl', 1, 'indirect');
    case 0xea: return done(`ld [${hex(imm16)}],a`, 3, 'fallthrough', imm16, 'data');
    case 0xfa: return done(`ld a,[${hex(imm16)}]`, 3, 'fallthrough', imm16, 'data');
    case 0x08: return done(`ld [${hex(imm16)}],sp`, 3, 'fallthrough', imm16, 'data');
    case 0xe0: return done(`ldh [${hex(0xff00 + imm8)}],a`, 2);
    case 0xf0: return done(`ldh a,[${hex(0xff00 + imm8)}]`, 2);
    case 0xe8: return done(`add sp,${rel}`, 2);
    case 0xf8: return done(`ld hl,sp+${rel}`, 2);
    case 0xf9: return done('ld sp,hl', 1);
    case 0x02: return done('ld [bc],a', 1);
    case 0x12: return done('ld [de],a', 1);
    case 0x0a: return done('ld a,[bc]', 1);
    case 0x1a: return done('ld a,[de]', 1);
    case 0x22: return done('ld [hl+],a', 1);
    case 0x2a: return done('ld a,[hl+]', 1);
    case 0x32: return done('ld [hl-],a', 1);
    case 0x3a: return done('ld a,[hl-]', 1);
    case 0xe2: return done('ld [c],a', 1);
    case 0xf2: return done('ld a,[c]', 1);
    case 0x07: return done('rlca', 1);
    case 0x0f: return done('rrca', 1);
    case 0x17: return done('rla', 1);
    case 0x1f: return done('rra', 1);
    case 0x27: return done('daa', 1);
    case 0x2f: return done('cpl', 1);
    case 0x37: return done('scf', 1);
    case 0x3f: return done('ccf', 1);
    case 0xf3: return done('di', 1);
    case 0xfb: return done('ei', 1);
    default: return done(`db ${hex(op, 2)} (illegal/unknown opcode)`, 1, 'invalid');
  }
}

const GB_CART_TYPES = {
  0x00: 'rom-only', 0x01: 'MBC1', 0x02: 'MBC1+RAM', 0x03: 'MBC1+RAM+BATTERY',
  0x05: 'MBC2', 0x06: 'MBC2+BATTERY', 0x08: 'ROM+RAM', 0x09: 'ROM+RAM+BATTERY',
  0x0b: 'MMM01', 0x0f: 'MBC3+TIMER+BATTERY', 0x10: 'MBC3+TIMER+RAM+BATTERY',
  0x11: 'MBC3', 0x12: 'MBC3+RAM', 0x13: 'MBC3+RAM+BATTERY',
  0x19: 'MBC5', 0x1a: 'MBC5+RAM', 0x1b: 'MBC5+RAM+BATTERY',
  0x1c: 'MBC5+RUMBLE', 0x1d: 'MBC5+RUMBLE+RAM', 0x1e: 'MBC5+RUMBLE+RAM+BATTERY',
  0x20: 'MBC6', 0x22: 'MBC7+SENSOR+RUMBLE+RAM+BATTERY', 0xfc: 'pocket camera',
  0xfd: 'bandai tama5', 0xfe: 'HuC3', 0xff: 'HuC1+RAM+BATTERY',
};

// gb cpu address -> rom offset candidates. bank 0 window is exact;
// the switchable window maps to whichever bank is loaded, so a
// target there is ambiguous across banks: recorded as inferred
// with every candidate bank listed in the xref evidence.
function gbOffsetForAddress(address, romSize) {
  if (address < 0x4000) return address < romSize ? [address] : [];
  if (address < 0x8000) {
    const banks = Math.max(1, Math.floor(romSize / 0x4000));
    const offsets = [];
    for (let bank = 1; bank < banks; bank += 1) {
      offsets.push(bank * 0x4000 + (address - 0x4000));
    }
    return offsets.length ? offsets : [address].filter((o) => o < romSize);
  }
  return [];
}

function analyzeGameboy(bytes) {
  const title = [...bytes.slice(0x134, 0x144)]
    .map((byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ''))
    .join('').replace(/\0.*$/, '').trim();
  const cartType = bytes[0x147] ?? 0;
  const romSizeCode = bytes[0x148] ?? 0;
  const ramSizeCode = bytes[0x149] ?? 0;
  const declaredRomBytes = 32768 << romSizeCode;
  let headerChecksum = 0;
  for (let index = 0x134; index <= 0x14c; index += 1) {
    headerChecksum = (headerChecksum - (bytes[index] ?? 0) - 1) & 0xff;
  }
  let globalChecksum = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (index !== 0x14e && index !== 0x14f) globalChecksum = (globalChecksum + bytes[index]) & 0xffff;
  }
  const cgbFlag = bytes[0x143] ?? 0;
  const identity = {
    title: claim(title || null, 'observed', 'header 0x0134-0x0143'),
    cartridgeType: claim(
      { code: hex(cartType, 2), name: GB_CART_TYPES[cartType] ?? 'unknown' },
      'observed', 'header byte 0x0147',
    ),
    declaredRomBytes: claim(declaredRomBytes, 'observed', 'header byte 0x0148'),
    declaredRamBytes: claim([0, 0, 8192, 32768, 131072, 65536][ramSizeCode] ?? null, 'observed', 'header byte 0x0149'),
    colorFlag: claim(
      cgbFlag === 0xc0 ? 'color-only' : cgbFlag === 0x80 ? 'color-compatible' : 'dmg',
      'observed', 'header byte 0x0143',
    ),
    headerChecksumValid: claim(headerChecksum === (bytes[0x14d] ?? -1), 'observed', 'computed over 0x0134-0x014c vs byte 0x014d'),
    globalChecksumValid: claim(
      globalChecksum === (((bytes[0x14e] ?? 0) << 8) | (bytes[0x14f] ?? 0)),
      'observed', 'computed over whole image vs bytes 0x014e-0x014f',
    ),
    sizeMatchesHeader: claim(declaredRomBytes === bytes.length, 'observed', 'image length vs header byte 0x0148'),
  };

  const entryPoints = [
    { name: 'reset/entry', address: 0x0100, fidelity: 'observed', evidence: 'cartridge entry convention' },
    ...[0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38].map((address) => ({
      name: `rst ${hex(address, 2)}`, address, fidelity: 'observed', evidence: 'restart vector',
    })),
    ...[['vblank', 0x40], ['lcd-stat', 0x48], ['timer', 0x50], ['serial', 0x58], ['joypad', 0x60]]
      .map(([name, address]) => ({
        name: `interrupt ${name}`, address, fidelity: 'observed', evidence: 'interrupt vector',
      })),
  ];

  const traversal = traverseCode({
    bytes,
    decode: decodeGb,
    seeds: entryPoints.map((entry) => ({ offset: entry.address, via: entry.name })),
    offsetForTarget: (target) => gbOffsetForAddress(target, bytes.length),
    addressForOffset: (offset) => (offset < 0x4000 ? offset : 0x4000 + (offset % 0x4000)),
    bankOf: (offset) => Math.floor(offset / 0x4000),
    bankSize: 0x4000,
  });

  return { identity, entryPoints, traversal, bankSize: 0x4000, bankLabel: 'rom bank (16 kb)' };
}

// ---------- nes (6502) disassembly index ----------

// official opcode table: mnemonic + addressing mode per opcode.
// unofficial opcodes decode as invalid (the core faults on them).
const ANALYZER_NES_OPCODES = (() => {
  const table = new Array(256).fill(null);
  const modes = {
    imm: 2, zp: 2, zpx: 2, zpy: 2, abs: 3, absx: 3, absy: 3,
    izx: 2, izy: 2, rel: 2, imp: 1, acc: 1, ind: 3,
  };
  const defs = [
    ['ora', 'izx', 0x01], ['ora', 'zp', 0x05], ['ora', 'imm', 0x09], ['ora', 'abs', 0x0d],
    ['ora', 'izy', 0x11], ['ora', 'zpx', 0x15], ['ora', 'absy', 0x19], ['ora', 'absx', 0x1d],
    ['and', 'izx', 0x21], ['and', 'zp', 0x25], ['and', 'imm', 0x29], ['and', 'abs', 0x2d],
    ['and', 'izy', 0x31], ['and', 'zpx', 0x35], ['and', 'absy', 0x39], ['and', 'absx', 0x3d],
    ['eor', 'izx', 0x41], ['eor', 'zp', 0x45], ['eor', 'imm', 0x49], ['eor', 'abs', 0x4d],
    ['eor', 'izy', 0x51], ['eor', 'zpx', 0x55], ['eor', 'absy', 0x59], ['eor', 'absx', 0x5d],
    ['adc', 'izx', 0x61], ['adc', 'zp', 0x65], ['adc', 'imm', 0x69], ['adc', 'abs', 0x6d],
    ['adc', 'izy', 0x71], ['adc', 'zpx', 0x75], ['adc', 'absy', 0x79], ['adc', 'absx', 0x7d],
    ['sta', 'izx', 0x81], ['sta', 'zp', 0x85], ['sta', 'abs', 0x8d], ['sta', 'izy', 0x91],
    ['sta', 'zpx', 0x95], ['sta', 'absy', 0x99], ['sta', 'absx', 0x9d],
    ['lda', 'izx', 0xa1], ['lda', 'zp', 0xa5], ['lda', 'imm', 0xa9], ['lda', 'abs', 0xad],
    ['lda', 'izy', 0xb1], ['lda', 'zpx', 0xb5], ['lda', 'absy', 0xb9], ['lda', 'absx', 0xbd],
    ['cmp', 'izx', 0xc1], ['cmp', 'zp', 0xc5], ['cmp', 'imm', 0xc9], ['cmp', 'abs', 0xcd],
    ['cmp', 'izy', 0xd1], ['cmp', 'zpx', 0xd5], ['cmp', 'absy', 0xd9], ['cmp', 'absx', 0xdd],
    ['sbc', 'izx', 0xe1], ['sbc', 'zp', 0xe5], ['sbc', 'imm', 0xe9], ['sbc', 'abs', 0xed],
    ['sbc', 'izy', 0xf1], ['sbc', 'zpx', 0xf5], ['sbc', 'absy', 0xf9], ['sbc', 'absx', 0xfd],
    ['asl', 'zp', 0x06], ['asl', 'acc', 0x0a], ['asl', 'abs', 0x0e], ['asl', 'zpx', 0x16], ['asl', 'absx', 0x1e],
    ['rol', 'zp', 0x26], ['rol', 'acc', 0x2a], ['rol', 'abs', 0x2e], ['rol', 'zpx', 0x36], ['rol', 'absx', 0x3e],
    ['lsr', 'zp', 0x46], ['lsr', 'acc', 0x4a], ['lsr', 'abs', 0x4e], ['lsr', 'zpx', 0x56], ['lsr', 'absx', 0x5e],
    ['ror', 'zp', 0x66], ['ror', 'acc', 0x6a], ['ror', 'abs', 0x6e], ['ror', 'zpx', 0x76], ['ror', 'absx', 0x7e],
    ['stx', 'zp', 0x86], ['stx', 'abs', 0x8e], ['stx', 'zpy', 0x96],
    ['ldx', 'imm', 0xa2], ['ldx', 'zp', 0xa6], ['ldx', 'abs', 0xae], ['ldx', 'zpy', 0xb6], ['ldx', 'absy', 0xbe],
    ['dec', 'zp', 0xc6], ['dec', 'abs', 0xce], ['dec', 'zpx', 0xd6], ['dec', 'absx', 0xde],
    ['inc', 'zp', 0xe6], ['inc', 'abs', 0xee], ['inc', 'zpx', 0xf6], ['inc', 'absx', 0xfe],
    ['bit', 'zp', 0x24], ['bit', 'abs', 0x2c],
    ['jmp', 'abs', 0x4c], ['jmp', 'ind', 0x6c], ['jsr', 'abs', 0x20],
    ['bpl', 'rel', 0x10], ['bmi', 'rel', 0x30], ['bvc', 'rel', 0x50], ['bvs', 'rel', 0x70],
    ['bcc', 'rel', 0x90], ['bcs', 'rel', 0xb0], ['bne', 'rel', 0xd0], ['beq', 'rel', 0xf0],
    ['brk', 'imp', 0x00], ['rti', 'imp', 0x40], ['rts', 'imp', 0x60],
    ['php', 'imp', 0x08], ['plp', 'imp', 0x28], ['pha', 'imp', 0x48], ['pla', 'imp', 0x68],
    ['dey', 'imp', 0x88], ['tay', 'imp', 0xa8], ['iny', 'imp', 0xc8], ['inx', 'imp', 0xe8],
    ['clc', 'imp', 0x18], ['sec', 'imp', 0x38], ['cli', 'imp', 0x58], ['sei', 'imp', 0x78],
    ['tya', 'imp', 0x98], ['clv', 'imp', 0xb8], ['cld', 'imp', 0xd8], ['sed', 'imp', 0xf8],
    ['txa', 'imp', 0x8a], ['txs', 'imp', 0x9a], ['tax', 'imp', 0xaa], ['tsx', 'imp', 0xba],
    ['dex', 'imp', 0xca], ['nop', 'imp', 0xea],
    ['sty', 'zp', 0x84], ['sty', 'abs', 0x8c], ['sty', 'zpx', 0x94],
    ['ldy', 'imm', 0xa0], ['ldy', 'zp', 0xa4], ['ldy', 'abs', 0xac], ['ldy', 'zpx', 0xb4], ['ldy', 'absx', 0xbc],
    ['cpy', 'imm', 0xc0], ['cpy', 'zp', 0xc4], ['cpy', 'abs', 0xcc],
    ['cpx', 'imm', 0xe0], ['cpx', 'zp', 0xe4], ['cpx', 'abs', 0xec],
  ];
  for (const [mnemonic, mode, opcode] of defs) {
    table[opcode] = { mnemonic, mode, length: modes[mode] };
  }
  return table;
})();

function decodeNes(bytes, offset, cpuAddress) {
  const op = bytes[offset];
  const entry = ANALYZER_NES_OPCODES[op];
  if (!entry) {
    return { text: `db ${hex(op, 2)} (unofficial opcode)`, length: 1, flow: 'invalid', target: null, targetKind: null };
  }
  const imm8 = bytes[offset + 1] ?? 0;
  const imm16 = (bytes[offset + 1] ?? 0) | ((bytes[offset + 2] ?? 0) << 8);
  const rel = imm8 < 0x80 ? imm8 : imm8 - 0x100;
  const operand = {
    imm: `#${hex(imm8, 2)}`, zp: hex(imm8, 2), zpx: `${hex(imm8, 2)},x`, zpy: `${hex(imm8, 2)},y`,
    abs: hex(imm16), absx: `${hex(imm16)},x`, absy: `${hex(imm16)},y`,
    izx: `(${hex(imm8, 2)},x)`, izy: `(${hex(imm8, 2)}),y`,
    rel: hex((cpuAddress + 2 + rel) & 0xffff), imp: '', acc: 'a', ind: `(${hex(imm16)})`,
  }[entry.mode];
  const text = operand ? `${entry.mnemonic} ${operand}` : entry.mnemonic;
  if (entry.mnemonic === 'jsr') return { text, length: 3, flow: 'call', target: imm16, targetKind: 'call' };
  if (entry.mnemonic === 'jmp' && entry.mode === 'abs') return { text, length: 3, flow: 'jump', target: imm16, targetKind: 'jump' };
  if (entry.mnemonic === 'jmp') return { text, length: 3, flow: 'indirect', target: imm16, targetKind: 'data' };
  if (entry.mode === 'rel') {
    return { text, length: 2, flow: 'branch', target: (cpuAddress + 2 + rel) & 0xffff, targetKind: 'jump' };
  }
  if (entry.mnemonic === 'rts' || entry.mnemonic === 'rti') {
    return { text, length: 1, flow: 'return', target: null, targetKind: null };
  }
  if (entry.mnemonic === 'brk') return { text, length: 1, flow: 'halt', target: null, targetKind: null };
  const dataTarget = (entry.mode === 'abs' || entry.mode === 'absx' || entry.mode === 'absy') ? imm16 : null;
  return { text, length: entry.length, flow: 'fallthrough', target: dataTarget, targetKind: dataTarget ? 'data' : null };
}

function analyzeNes(bytes) {
  const prgUnits = bytes[4] ?? 0;
  const chrUnits = bytes[5] ?? 0;
  const flags6 = bytes[6] ?? 0;
  const flags7 = bytes[7] ?? 0;
  const mapper = (flags6 >> 4) | (flags7 & 0xf0);
  const trainer = (flags6 & 0x04) !== 0;
  const prgStart = 16 + (trainer ? 512 : 0);
  const prgBytes = prgUnits * 16384;
  const chrStart = prgStart + prgBytes;
  const chrBytes = chrUnits * 8192;
  const identity = {
    format: claim(
      bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a ? 'ines' : 'not-ines',
      'observed', 'header magic bytes 0-3',
    ),
    mapper: claim(mapper, 'observed', 'header bytes 6-7 nibbles'),
    prgRomBytes: claim(prgBytes, 'observed', 'header byte 4 (16 kb units)'),
    chrRomBytes: claim(chrBytes, 'observed', 'header byte 5 (8 kb units); 0 means chr ram'),
    mirroring: claim(
      (flags6 & 0x08) ? 'four-screen' : (flags6 & 0x01) ? 'vertical' : 'horizontal',
      'observed', 'header byte 6 bits 0 and 3',
    ),
    battery: claim((flags6 & 0x02) !== 0, 'observed', 'header byte 6 bit 1'),
    trainer: claim(trainer, 'observed', 'header byte 6 bit 2'),
    nes20: claim((flags7 & 0x0c) === 0x08, 'observed', 'header byte 7 bits 3:2'),
    sizeMatchesHeader: claim(
      bytes.length === prgStart + prgBytes + chrBytes, 'observed', 'image length vs header sizes',
    ),
  };

  // vectors live in the last 6 bytes of prg rom.
  const vectorAt = (name, cpuSlot) => {
    const offset = prgStart + prgBytes - 6 + cpuSlot;
    const address = (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
    return { name, address, fidelity: 'observed', evidence: `vector at prg offset ${hex(offset)}` };
  };
  const entryPoints = [vectorAt('nmi', 0), vectorAt('reset', 2), vectorAt('irq/brk', 4)];

  // cpu $8000-$ffff maps prg banks; with more than 32 kb the bank
  // in the window depends on the mapper, so targets are ambiguous
  // across banks exactly like the gb switchable window. the last
  // bank is conventionally fixed at $c000 on many mappers; that is
  // an inference, labeled in traversal evidence.
  const offsetForTarget = (target) => {
    if (target < 0x8000) return [];
    const banks = Math.max(1, prgUnits);
    if (prgBytes <= 32768) {
      const offset = prgStart + ((target - 0x8000) % Math.max(1, prgBytes));
      return offset < bytes.length ? [offset] : [];
    }
    const offsets = [];
    for (let bank = 0; bank < banks; bank += 1) {
      const windowBase = target < 0xc000 ? 0x8000 : 0xc000;
      const offset = prgStart + bank * 16384 + (target - windowBase);
      if (offset < prgStart + prgBytes) offsets.push(offset);
    }
    return offsets;
  };

  const traversal = traverseCode({
    bytes,
    decode: (image, offset) => decodeNes(image, offset, 0x8000 + ((offset - prgStart) % 32768)),
    seeds: entryPoints.flatMap((entry) => offsetForTarget(entry.address)
      .map((offset) => ({ offset, via: `${entry.name} vector ${hex(entry.address)}` }))),
    offsetForTarget,
    addressForOffset: (offset) => 0x8000 + ((offset - prgStart) % 32768),
    bankOf: (offset) => Math.floor((offset - prgStart) / 16384),
    bankSize: 16384,
    codeRange: [prgStart, prgStart + prgBytes],
  });

  return {
    identity,
    entryPoints,
    traversal,
    bankSize: 16384,
    bankLabel: 'prg bank (16 kb)',
    bankBase: prgStart,
    extraRegions: chrBytes > 0
      ? [{
        name: 'chr rom', start: chrStart, end: chrStart + chrBytes,
        classification: claim('graphics-data', 'inferred', 'chr rom holds tile patterns by format convention'),
      }]
      : [],
  };
}

// ---------- recursive-descent traversal, xref + call graph ----------

// walks code from seed offsets following static control flow.
// produces: reached instruction index (capped sample + counts),
// xref graph (target -> referrers, by kind), call graph (function
// nodes from seeds + call targets, edges from calls inside each
// function's reached extent), and dead-code candidates (bank
// ranges no traversal reached). ambiguous bank targets fan out to
// every candidate bank and are tagged ambiguous in evidence.
function traverseCode({
  bytes, decode, seeds, offsetForTarget, addressForOffset, bankOf, bankSize, codeRange = null,
}) {
  const [rangeStart, rangeEnd] = codeRange ?? [0, bytes.length];
  const reached = new Map(); // offset -> decoded instruction
  const xrefs = new Map(); // target offset -> [{from, kind, text, ambiguous}]
  const functions = new Map(); // start offset -> {start, via, calls:Set, extentEnd}
  const indirectSites = [];
  const invalidSites = [];

  const addXref = (targetOffset, ref) => {
    if (!xrefs.has(targetOffset)) xrefs.set(targetOffset, []);
    xrefs.get(targetOffset).push(ref);
  };
  const ensureFunction = (start, via) => {
    if (!functions.has(start)) {
      functions.set(start, { start, via, calls: new Set(), extentEnd: start });
    }
    return functions.get(start);
  };

  // worklist of {offset, functionStart}: which function extent a
  // reached instruction belongs to, for call-graph edges.
  const worklist = [];
  for (const seed of seeds) {
    if (seed.offset >= rangeStart && seed.offset < rangeEnd) {
      ensureFunction(seed.offset, seed.via);
      worklist.push({ offset: seed.offset, functionStart: seed.offset });
    }
  }

  let guard = 0;
  while (worklist.length > 0 && guard < 400000) {
    guard += 1;
    const { offset, functionStart } = worklist.pop();
    if (offset < rangeStart || offset >= rangeEnd || reached.has(offset)) continue;
    const instruction = decode(bytes, offset);
    reached.set(offset, instruction);
    const fn = functions.get(functionStart);
    if (fn) fn.extentEnd = Math.max(fn.extentEnd, offset + instruction.length);

    if (instruction.flow === 'invalid') {
      invalidSites.push({ offset, text: instruction.text });
      continue;
    }
    if (instruction.flow === 'indirect') {
      indirectSites.push({ offset, text: instruction.text });
    }

    const follow = (targetAddress, kind) => {
      const candidates = offsetForTarget(targetAddress);
      for (const candidate of candidates) {
        addXref(candidate, {
          from: offset,
          fromAddress: hex(addressForOffset(offset)),
          kind,
          text: instruction.text,
          ambiguous: candidates.length > 1,
        });
        if (kind === 'call') {
          ensureFunction(candidate, `call from ${hex(addressForOffset(offset))}`);
          if (fn) fn.calls.add(candidate);
          worklist.push({ offset: candidate, functionStart: candidate });
        } else if (kind === 'jump') {
          worklist.push({ offset: candidate, functionStart });
        }
      }
      return candidates.length;
    };

    if (instruction.target !== null && instruction.targetKind) {
      follow(instruction.target, instruction.targetKind);
    }
    // relative branches decode their target into the text for gb;
    // the cpu-address target is recomputed from the offset there.
    if (instruction.flow === 'branch' && instruction.target === null) {
      const relByte = bytes[offset + 1] ?? 0;
      const rel = relByte < 0x80 ? relByte : relByte - 0x100;
      const targetOffset = offset + instruction.length + rel;
      if (targetOffset >= rangeStart && targetOffset < rangeEnd) {
        addXref(targetOffset, {
          from: offset, fromAddress: hex(addressForOffset(offset)),
          kind: 'jump', text: instruction.text, ambiguous: false,
        });
        worklist.push({ offset: targetOffset, functionStart });
      }
    }

    if (instruction.flow === 'fallthrough' || instruction.flow === 'branch' || instruction.flow === 'call') {
      worklist.push({ offset: offset + instruction.length, functionStart });
    }
  }

  // pointer-table scan: aligned 16-bit values in unreached regions
  // that point into code space are xref candidates, inferred.
  let pointerXrefs = 0;
  for (let offset = rangeStart; offset + 1 < rangeEnd && pointerXrefs < 500; offset += 2) {
    if (reached.has(offset)) continue;
    const value = bytes[offset] | (bytes[offset + 1] << 8);
    const candidates = offsetForTarget(value);
    const codeCandidates = candidates.filter((candidate) => reached.has(candidate));
    if (codeCandidates.length > 0 && value >= 0x0100) {
      for (const candidate of codeCandidates) {
        addXref(candidate, {
          from: offset, fromAddress: hex(addressForOffset(offset)),
          kind: 'pointer', text: `dw ${hex(value)}`, ambiguous: candidates.length > 1,
        });
        pointerXrefs += 1;
      }
    }
  }

  const reachedBytes = [...reached.values()].reduce((sum, ins) => sum + ins.length, 0);
  const xrefList = [...xrefs.entries()]
    .map(([target, refs]) => ({
      target,
      targetAddress: hex(addressForOffset(target)),
      bank: bankOf(target),
      referenceCount: refs.length,
      kinds: [...new Set(refs.map((ref) => ref.kind))].sort(),
      referrers: refs.slice(0, 8),
      fidelity: refs.some((ref) => ref.ambiguous || ref.kind === 'pointer') ? 'inferred' : 'observed',
    }))
    .sort((a, b) => b.referenceCount - a.referenceCount || a.target - b.target);

  const callCounts = new Map();
  for (const xref of xrefList) {
    if (xref.kinds.includes('call')) callCounts.set(xref.target, xref.referenceCount);
  }
  const functionList = [...functions.values()]
    .map((fn) => ({
      start: fn.start,
      startAddress: hex(addressForOffset(fn.start)),
      bank: bankOf(fn.start),
      via: fn.via,
      extentBytes: Math.max(0, fn.extentEnd - fn.start),
      calls: [...fn.calls].sort((a, b) => a - b)
        .map((target) => ({ target, targetAddress: hex(addressForOffset(target)) })),
      calledBy: callCounts.get(fn.start) ?? 0,
      fidelity: 'inferred',
      evidence: 'recursive descent from entry points and call targets; boundaries are where traversal entered, not declared symbols',
    }))
    .sort((a, b) => a.start - b.start);

  // dead-code candidates: contiguous unreached ranges per bank,
  // excluding fill. data tables live here too; that is why these
  // are candidates, not verdicts.
  const deadRanges = [];
  let cursor = rangeStart;
  const reachedOffsets = [...reached.keys()].sort((a, b) => a - b);
  const gaps = [];
  for (const offset of reachedOffsets) {
    if (offset > cursor) gaps.push([cursor, offset]);
    cursor = Math.max(cursor, offset + reached.get(offset).length);
  }
  if (cursor < rangeEnd) gaps.push([cursor, rangeEnd]);
  for (const [start, end] of gaps) {
    if (end - start < 16) continue;
    if (zeroFraction(bytes, start, end) > 0.98) continue;
    deadRanges.push({
      start, end, bytes: end - start, bank: bankOf(start),
      classification: classifyRegion({
        entropy: entropyOf(bytes, start, end),
        fill: zeroFraction(bytes, start, end),
        codeDensity: 0,
      }),
      fidelity: 'inferred',
      evidence: 'no traversal reached this range; may be data, tables, or code behind indirect/banked control flow',
    });
  }

  const instructionSample = reachedOffsets.slice(0, 64).map((offset) => ({
    offset,
    address: hex(addressForOffset(offset)),
    bank: bankOf(offset),
    text: reached.get(offset).text,
    length: reached.get(offset).length,
  }));

  return {
    reached,
    summary: {
      instructionsReached: claim(reached.size, 'inferred', 'recursive descent from entry points'),
      codeBytesReached: claim(reachedBytes, 'inferred', 'sum of reached instruction lengths'),
      codeRangeBytes: rangeEnd - rangeStart,
      coverage: claim(
        rangeEnd > rangeStart ? Math.round((reachedBytes / (rangeEnd - rangeStart)) * 1000) / 1000 : 0,
        'inferred', 'reached code bytes / code range bytes; data in range lowers this honestly',
      ),
      indirectJumpSites: indirectSites.length,
      invalidOpcodeSites: invalidSites.length,
    },
    instructionSample,
    xrefGraph: {
      targets: xrefList.slice(0, 256),
      totalTargets: xrefList.length,
      totalReferences: xrefList.reduce((sum, xref) => sum + xref.referenceCount, 0),
      truncated: xrefList.length > 256,
      fidelity: 'inferred',
      evidence: 'static targets of jumps/calls/data references plus pointer-table scan; banked targets fan out to candidate banks tagged ambiguous',
    },
    callGraph: {
      functions: functionList.slice(0, 256),
      totalFunctions: functionList.length,
      totalEdges: functionList.reduce((sum, fn) => sum + fn.calls.length, 0),
      truncated: functionList.length > 256,
      fidelity: 'inferred',
      evidence: 'nodes are traversal entry points (vectors, call targets); edges are static calls inside each reached extent',
    },
    deadCodeCandidates: deadRanges.slice(0, 128),
    indirectSites: indirectSites.slice(0, 64),
    invalidSites: invalidSites.slice(0, 64),
    bankSize,
  };
}

// ---------- report assembly ----------

const ANALYZERS = {
  'corebump.gameboy': analyzeGameboy,
  'corebump.gameboy-color': analyzeGameboy,
  'corebump.nes': analyzeNes,
};

export const ANALYZER_CORE_IDS = Object.keys(ANALYZERS);

export function analyzeRom(coreId, romBytes) {
  const analyzer = ANALYZERS[coreId];
  if (!analyzer) {
    const error = new Error(
      `no static analyzer for core ${coreId}; v1 covers ${ANALYZER_CORE_IDS.join(', ')}`,
    );
    error.code = 'no-analyzer';
    throw error;
  }
  const bytes = Uint8Array.from(romBytes);
  const { identity, entryPoints, traversal, bankSize, bankLabel, bankBase = 0, extraRegions = [] } = analyzer(bytes);

  const banks = [];
  for (let start = bankBase; start < bytes.length; start += bankSize) {
    const end = Math.min(bytes.length, start + bankSize);
    let reachedInBank = 0;
    for (const offset of traversal.reached.keys()) {
      if (offset >= start && offset < end) reachedInBank += traversal.reached.get(offset).length;
    }
    const entropy = entropyOf(bytes, start, end);
    const fill = zeroFraction(bytes, start, end);
    banks.push({
      bank: banks.length,
      start,
      end,
      bytes: end - start,
      entropy: claim(entropy, 'observed', 'shannon entropy of bank bytes'),
      fillFraction: claim(fill, 'observed', 'fraction 0x00/0xff'),
      classification: claim(
        classifyRegion({ entropy, fill, codeDensity: reachedInBank / Math.max(1, end - start) }),
        'inferred', 'entropy + fill + reached-code density heuristic',
      ),
    });
  }

  const strings = asciiStrings(bytes);
  const report = {
    kind: ANALYZER_REPORT_KIND,
    version: ANALYZER_REPORT_VERSION,
    coreId,
    identity: {
      romHash: claim(sha256Hex(bytes), 'observed', 'sha-256 of image'),
      romSizeBytes: claim(bytes.length, 'observed', 'image length'),
      ...identity,
    },
    structure: {
      bankLabel,
      banks,
      entryPoints,
      extraRegions,
    },
    code: {
      summary: traversal.summary,
      instructionSample: traversal.instructionSample,
      xrefGraph: traversal.xrefGraph,
      callGraph: traversal.callGraph,
      deadCodeCandidates: traversal.deadCodeCandidates,
      indirectJumpSites: traversal.indirectSites,
      invalidOpcodeSites: traversal.invalidSites,
    },
    strings: {
      encoding: 'ascii',
      note: 'ascii runs only in v1; tile-font charmaps are per-game and unknown statically, so text drawn as tiles will not appear here',
      found: strings,
      totalFound: strings.length,
    },
    unknowns: [
      {
        item: 'indirect control flow',
        detail: `${traversal.summary.indirectJumpSites} indirect jump site(s) reached; targets are runtime values, so xref/call graphs miss those edges`,
        fidelity: 'inferred',
      },
      {
        item: 'bank switching',
        detail: 'targets in the switchable window fan out to every candidate bank tagged ambiguous; which bank is live at a call site is a runtime fact',
        fidelity: 'inferred',
      },
      {
        item: 'compressed data',
        detail: 'high-entropy regions may be compressed graphics/music/data; static analysis names the region, not the contents',
        fidelity: 'inferred',
      },
      {
        item: 'dead code vs data',
        detail: 'unreached ranges may be data tables, strings, or code behind indirect/banked flow; candidates only, never verdicts',
        fidelity: 'inferred',
      },
      {
        item: 'function boundaries',
        detail: 'functions are traversal entry points, not symbols; shared tails and fallthrough entries split or merge real routines',
        fidelity: 'inferred',
      },
    ],
  };
  return report;
}

// schema check: the five sections exist, claims are tagged, graphs
// are shaped. returns a list of problems; empty means valid.
export function validateAnalyzerReport(report) {
  const problems = [];
  if (report?.kind !== ANALYZER_REPORT_KIND) problems.push('kind is not corebump.analyzer-report');
  if (report?.version !== ANALYZER_REPORT_VERSION) problems.push('version mismatch');
  for (const section of ['identity', 'structure', 'code', 'strings', 'unknowns']) {
    if (!report?.[section]) problems.push(`missing section ${section}`);
  }
  const checkClaims = (value, path) => {
    if (value === null || typeof value !== 'object') return;
    if ('value' in value && 'fidelity' in value) {
      if (!['observed', 'inferred'].includes(value.fidelity)) {
        problems.push(`claim at ${path} has bad fidelity ${value.fidelity}`);
      }
      if (!value.evidence) problems.push(`claim at ${path} has no evidence pointer`);
      return;
    }
    for (const [key, child] of Object.entries(value)) checkClaims(child, `${path}.${key}`);
  };
  if (report) checkClaims(report, 'report');
  if (report?.code && !Array.isArray(report.code.xrefGraph?.targets)) problems.push('code.xrefGraph.targets missing');
  if (report?.code && !Array.isArray(report.code.callGraph?.functions)) problems.push('code.callGraph.functions missing');
  if (report?.code && !Array.isArray(report.code.deadCodeCandidates)) problems.push('code.deadCodeCandidates missing');
  if (report && !Array.isArray(report.unknowns)) problems.push('unknowns is not a list');
  return problems;
}

// human rendering of the same report the json carries. plain text
// so the shell, a terminal, and a test all read the same surface.
export function renderAnalyzerReportText(report) {
  const lines = [];
  const value = (entry) => (entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry);
  lines.push(`analyzer report: ${report.coreId} rom ${String(value(report.identity.romHash)).slice(0, 12)}… ${value(report.identity.romSizeBytes)} bytes`);
  for (const [key, entry] of Object.entries(report.identity)) {
    if (key === 'romHash' || key === 'romSizeBytes') continue;
    const shown = typeof value(entry) === 'object' ? JSON.stringify(value(entry)) : value(entry);
    lines.push(`identity.${key}: ${shown} [${entry.fidelity}]`);
  }
  lines.push(`structure: ${report.structure.banks.length} × ${report.structure.bankLabel}`);
  for (const bank of report.structure.banks) {
    lines.push(`  bank ${bank.bank}: ${bank.bytes} bytes entropy ${value(bank.entropy)} class ${value(bank.classification)} [inferred]`);
  }
  lines.push(`entry points: ${report.structure.entryPoints.map((entry) => `${entry.name} ${hex(entry.address)}`).join(', ')}`);
  const summary = report.code.summary;
  lines.push(`code: ${value(summary.instructionsReached)} instructions reached, coverage ${value(summary.coverage)}, indirect sites ${summary.indirectJumpSites}, invalid sites ${summary.invalidOpcodeSites} [inferred]`);
  lines.push(`xref graph: ${report.code.xrefGraph.totalTargets} targets, ${report.code.xrefGraph.totalReferences} references`);
  for (const xref of report.code.xrefGraph.targets.slice(0, 10)) {
    lines.push(`  ${xref.targetAddress} (bank ${xref.bank}) <- ${xref.referenceCount} ref(s) [${xref.kinds.join('/')}]`);
  }
  lines.push(`call graph: ${report.code.callGraph.totalFunctions} functions, ${report.code.callGraph.totalEdges} edges`);
  for (const fn of report.code.callGraph.functions.slice(0, 10)) {
    lines.push(`  fn ${fn.startAddress} (bank ${fn.bank}, via ${fn.via}) calls ${fn.calls.map((call) => call.targetAddress).join(', ') || 'nothing'}, called by ${fn.calledBy}`);
  }
  lines.push(`dead-code candidates: ${report.code.deadCodeCandidates.length} range(s)`);
  lines.push(`strings: ${report.strings.totalFound} ascii run(s)`);
  for (const entry of report.strings.found.slice(0, 10)) {
    lines.push(`  ${hex(entry.offset, 6)} "${entry.text}"`);
  }
  lines.push('unknowns:');
  for (const unknown of report.unknowns) lines.push(`  ${unknown.item}: ${unknown.detail}`);
  return lines.join('\n');
}
