// mbc3 + rtc tests: hand-authored synthetic images only, asserted
// through the public core api (poke/read/run/snapshot/handshake)
// against docs/gameboy-behavioral-spec.md amendment 1 acceptance
// criteria. no commercial roms.

import assert from 'node:assert/strict';
import test from 'node:test';

import { GameboyCore, inspectGameboyCartridge } from '../src/gameboy-core.js';
import { gameboyMaskToValues } from '../src/input.js';
import { makeGameboyImage } from '../tools/make-gameboy-fixture.mjs';

const PARK = [0x18, 0xfe];

function mbc3Core(options = {}) {
  const core = new GameboyCore(options.system ? { system: options.system } : {});
  const image = makeGameboyImage({
    romSize: options.romSize ?? 2097152,
    type: options.type ?? 0x10,
    ramSizeCode: options.ramSizeCode ?? 3,
    code: options.code ?? PARK,
    bankMarkers: options.bankMarkers ?? true,
    colorFlag: options.colorFlag ?? 0x00,
  });
  const result = core.loadMedia(image, {
    persistentBytes: options.persistentBytes,
  });
  return { core, image, result };
}

function runQuanta(core, count) {
  let frame = null;
  for (let index = 0; index < count; index += 1) {
    core.setInputs('joypad', gameboyMaskToValues(0));
    frame = core.runQuantum();
  }
  return frame;
}

function enable(core) {
  core.pokeMemory(0x0000, 0x0a);
}

function latch(core) {
  core.pokeMemory(0x6000, 0x00);
  core.pokeMemory(0x6000, 0x01);
}

function readClock(core) {
  const values = [];
  for (let select = 0x08; select <= 0x0c; select += 1) {
    core.pokeMemory(0x4000, select);
    values.push(core.readMemory(0xa000));
  }
  return values;
}

function writeClock(core, values) {
  values.forEach((value, index) => {
    core.pokeMemory(0x4000, 0x08 + index);
    core.pokeMemory(0xa000, value);
  });
}

test('load matrix: mbc3 types load on dmg and gbc, inconsistent reject named', () => {
  for (const [type, ramSizeCode, persistent] of [
    [0x0f, 0, 5], [0x10, 3, 32768 + 5], [0x11, 0, 0],
    [0x12, 2, 8192], [0x13, 3, 32768],
  ]) {
    const { result } = mbc3Core({ type, ramSizeCode, romSize: 32768 });
    assert.equal(result.persistentBytesLength, persistent, `type ${type}`);
    assert.equal(result.cartridge.controllerKind, 'MBC3');
  }
  // oz cases: pokemon gold gbc 0x10 and pokemon red gb 0x13.
  const gbc = mbc3Core({
    system: 'cgb', type: 0x10, ramSizeCode: 3, colorFlag: 0x80, romSize: 2097152,
  });
  assert.equal(gbc.result.cartridge.mode, 'cgb');
  const dmg = mbc3Core({ type: 0x13, ramSizeCode: 3, romSize: 1048576 });
  assert.equal(dmg.result.cartridge.typeName, 'MBC3+RAM+BATTERY');

  const { core } = mbc3Core({ romSize: 32768 });
  const before = core.stateHash();
  const badRamCode = makeGameboyImage({ type: 0x10, ramSizeCode: 4, code: PARK });
  assert.throws(() => core.loadMedia(badRamCode), /ram size code/);
  const badRomCode = makeGameboyImage({ type: 0x13, ramSizeCode: 3, code: PARK });
  badRomCode[0x0148] = 7;
  let checksum = 0;
  for (let a = 0x0134; a <= 0x014c; a += 1) checksum = (checksum - badRomCode[a] - 1) & 0xff;
  badRomCode[0x014d] = checksum;
  assert.throws(() => core.loadMedia(badRomCode), /rom size code/);
  const ramOnly = makeGameboyImage({ type: 0x10, ramSizeCode: 3, code: PARK });
  assert.throws(
    () => core.loadMedia(ramOnly, { persistentBytes: new Uint8Array(32768) }),
    /exactly 32773 bytes/,
  );
  const mbc2 = makeGameboyImage({ type: 0x06, code: PARK });
  assert.throws(() => core.loadMedia(mbc2), /MBC2\+BATTERY.*MBC3/);
  assert.equal(core.stateHash(), before);
});

test('rom banking: 7-bit bank, 0 selects 1, masking wraps', () => {
  const { core } = mbc3Core({});
  core.pokeMemory(0x2000, 0x7f);
  assert.equal(core.readMemory(0x4000), 0x40 + 0x7f);
  assert.equal(core.readMemory(0x0000), 0x40);
  core.pokeMemory(0x2000, 0x00);
  assert.equal(core.readMemory(0x4000), 0x41);
  const small = mbc3Core({ romSize: 65536 }).core;
  small.pokeMemory(0x2000, 5);
  assert.equal(small.readMemory(0x4000), 0x41);
});

test('enable gates ram and clock window; clock ticks while disabled', () => {
  const { core } = mbc3Core({
    persistentBytes: (() => {
      const bytes = new Uint8Array(32773);
      bytes.set([59, 0, 0, 0, 0], 32768);
      return bytes;
    })(),
  });
  core.pokeMemory(0x4000, 0x00);
  assert.equal(core.readMemory(0xa000), 0xff);
  core.pokeMemory(0xa000, 0x42);
  core.pokeMemory(0x0000, 0x1a); // low nibble 0x0a enables
  assert.equal(core.readMemory(0xa000), 0x00);
  core.pokeMemory(0xa000, 0x42);
  core.pokeMemory(0x0000, 0x00);
  runQuanta(core, 60);
  enable(core);
  latch(core);
  assert.deepEqual(readClock(core), [0, 1, 0, 0, 0]);
  core.pokeMemory(0x4000, 0x00);
  assert.equal(core.readMemory(0xa000), 0x42);
});

test('window select: ram banks distinct, invalid and non-timer selects ff', () => {
  const { core } = mbc3Core({});
  enable(core);
  for (let bank = 0; bank < 4; bank += 1) {
    core.pokeMemory(0x4000, bank);
    core.pokeMemory(0xa000, 0x50 + bank);
  }
  for (let bank = 0; bank < 4; bank += 1) {
    core.pokeMemory(0x4000, bank);
    assert.equal(core.readMemory(0xa000), 0x50 + bank);
  }
  for (const select of [0x04, 0x07, 0x0d, 0x0f]) {
    core.pokeMemory(0x4000, select);
    assert.equal(core.readMemory(0xa000), 0xff, `select ${select}`);
    core.pokeMemory(0xa000, 0x99);
  }
  // select decode is low four bits: 0x18 selects seconds.
  core.pokeMemory(0x4000, 0x18);
  assert.equal(core.readMemory(0xa000), 0x00);

  const nonTimer = mbc3Core({ type: 0x13, romSize: 32768 }).core;
  enable(nonTimer);
  for (let select = 0x08; select <= 0x0c; select += 1) {
    nonTimer.pokeMemory(0x4000, select);
    assert.equal(nonTimer.readMemory(0xa000), 0xff);
  }
  const noRam = mbc3Core({ type: 0x0f, ramSizeCode: 0, romSize: 32768 }).core;
  enable(noRam);
  noRam.pokeMemory(0x4000, 0x00);
  assert.equal(noRam.readMemory(0xa000), 0xff);
  noRam.pokeMemory(0x4000, 0x08);
  assert.equal(noRam.readMemory(0xa000), 0x00);
});

test('latch: stale until bit0 low->high, works disabled', () => {
  const { core } = mbc3Core({ romSize: 32768 });
  enable(core);
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0]);
  writeClock(core, [30, 15, 10, 5, 0]);
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0]);
  core.pokeMemory(0x6000, 0x01);
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0]);
  core.pokeMemory(0x6000, 0x00);
  core.pokeMemory(0x6000, 0x02); // bit0 still low: armed, not latched
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0]);
  core.pokeMemory(0x6000, 0x03); // bit0 rises: latch
  assert.deepEqual(readClock(core), [30, 15, 10, 5, 0]);
  core.pokeMemory(0x0000, 0x00); // disable window
  latch(core);
  enable(core);
  assert.deepEqual(readClock(core), [30, 15, 10, 5, 0]);
});

test('tick period: 59 quanta no tick, 60th ticks, deterministic phase', () => {
  const supplied = new Uint8Array(32773);
  supplied.set([59, 7, 0, 0, 0], 32768);
  const { core } = mbc3Core({ persistentBytes: supplied });
  enable(core);
  runQuanta(core, 59);
  latch(core);
  assert.deepEqual(readClock(core), [59, 7, 0, 0, 0]);
  runQuanta(core, 1);
  latch(core);
  assert.deepEqual(readClock(core), [0, 8, 0, 0, 0]);
});

test('halt freezes clock and phase; resume continues frozen phase', () => {
  const { core } = mbc3Core({ romSize: 32768 });
  enable(core);
  runQuanta(core, 30); // about half a second of phase
  writeClock(core, [0, 0, 0, 0, 0x40]); // halt
  runQuanta(core, 120);
  latch(core);
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0x40]);
  writeClock(core, [0, 0, 0, 0, 0x00]); // resume; seconds write resets phase
  runQuanta(core, 59);
  latch(core);
  assert.equal(readClock(core)[0], 0);
  runQuanta(core, 1);
  latch(core);
  assert.equal(readClock(core)[0], 1);
});

test('day wrap sets carry; carry survives ticks, dh write clears', () => {
  const supplied = new Uint8Array(32773);
  supplied.set([59, 59, 23, 255, 0x01], 32768);
  const { core } = mbc3Core({ persistentBytes: supplied });
  enable(core);
  runQuanta(core, 60);
  latch(core);
  assert.deepEqual(readClock(core), [0, 0, 0, 0, 0x80]);
  runQuanta(core, 60);
  latch(core);
  assert.equal(readClock(core)[4], 0x80);
  writeClock(core, [0, 0, 0, 0, 0x00]);
  latch(core);
  assert.equal(readClock(core)[4], 0x00);
});

test('write masking: ff reads back 63/63/31/255/c1 after latch', () => {
  const { core } = mbc3Core({ romSize: 32768 });
  enable(core);
  writeClock(core, [0xff, 0xff, 0xff, 0xff, 0xff]);
  latch(core);
  assert.deepEqual(readClock(core), [63, 63, 31, 255, 0xc1]);
});

test('persistent handshake: sizes, dirty rules, ram-then-clock reload', () => {
  const { core, image } = mbc3Core({ romSize: 32768 });
  let handshake = core.persistentStorageHandshake();
  assert.equal(handshake.present, true);
  assert.equal(handshake.bytes.length, 32773);
  assert.equal(handshake.dirty, false);
  latch(core);
  assert.equal(core.persistentStorageHandshake().dirty, false);
  enable(core);
  core.pokeMemory(0x4000, 0x01);
  core.pokeMemory(0xa000, 0x77);
  assert.equal(core.persistentStorageHandshake().dirty, true);
  core.clearPersistentDirty();
  writeClock(core, [12, 34, 5, 6, 0]);
  assert.equal(core.persistentStorageHandshake().dirty, true);
  core.clearPersistentDirty();
  runQuanta(core, 60); // tick sets dirty with no program writes
  handshake = core.persistentStorageHandshake();
  assert.equal(handshake.dirty, true);
  assert.equal(handshake.bytes[8192], 0x77);
  assert.deepEqual([...handshake.bytes.subarray(32768)], [13, 34, 5, 6, 0]);

  const reloaded = new GameboyCore();
  reloaded.loadMedia(image, { persistentBytes: handshake.bytes });
  enable(reloaded);
  assert.deepEqual(readClock(reloaded), [13, 34, 5, 6, 0]);
  reloaded.pokeMemory(0x4000, 0x01);
  assert.equal(reloaded.readMemory(0xa000), 0x77);
});

test('snapshot round-trip and restore-continue across tick; tamper rejects', () => {
  const { core } = mbc3Core({ romSize: 32768 });
  enable(core);
  writeClock(core, [59, 59, 23, 255, 0x41]); // halted, day 511
  runQuanta(core, 30);
  core.clearPersistentDirty();
  const snapshot = core.snapshot();
  const hashAtSnapshot = core.stateHash();
  runQuanta(core, 70);
  const continuedHash = core.stateHash();

  const restored = mbc3Core({ romSize: 32768 }).core;
  restored.restore(structuredClone(snapshot));
  assert.equal(restored.stateHash(), hashAtSnapshot);
  assert.equal(restored.persistentStorageHandshake().dirty, false);
  runQuanta(restored, 70);
  assert.equal(restored.stateHash(), continuedHash);

  const tampered = structuredClone(snapshot);
  tampered.state.mbc3.rtc.seconds = 99;
  const before = restored.stateHash();
  assert.throws(() => restored.restore(tampered), /restore-rejected|out of range|canonical/);
  assert.equal(restored.stateHash(), before);

  // non-timer snapshot with nonzero clock fields rejects.
  const nonTimer = mbc3Core({ type: 0x13, romSize: 32768 }).core;
  const ntSnapshot = nonTimer.snapshot();
  ntSnapshot.state.mbc3.rtc.seconds = 5;
  assert.throws(() => nonTimer.restore(ntSnapshot), /non-timer|canonical/);
});

test('determinism: two runs identical hash every quantum checked', () => {
  const supplied = new Uint8Array(32773);
  supplied.set([58, 59, 23, 10, 0], 32768);
  const a = mbc3Core({ persistentBytes: supplied }).core;
  const b = mbc3Core({ persistentBytes: Uint8Array.from(supplied) }).core;
  for (let index = 0; index < 130; index += 1) {
    runQuanta(a, 1);
    runQuanta(b, 1);
    assert.equal(a.stateHash(), b.stateHash(), `quantum ${index}`);
  }
  enable(a);
  latch(a);
  assert.deepEqual(readClock(a), [0, 0, 0, 11, 0]);
});

test('gbc double-speed: rtc denominated in dots, not cpu cycles', () => {
  const { core } = mbc3Core({
    system: 'cgb', type: 0x10, colorFlag: 0x80, romSize: 32768,
    code: [
      0x3e, 0x01, 0xe0, 0x4d, // prepare speed switch
      0x10, 0x00, // stop: switch to double speed
      0x18, 0xfe,
    ],
  });
  enable(core);
  writeClock(core, [59, 0, 0, 0, 0]);
  runQuanta(core, 59);
  latch(core);
  assert.equal(readClock(core)[0], 59);
  runQuanta(core, 1);
  latch(core);
  assert.deepEqual(readClock(core).slice(0, 2), [0, 1]);
});

test('inspect names mbc3 timer and persistent length', () => {
  const image = makeGameboyImage({ type: 0x10, ramSizeCode: 3, code: PARK });
  const info = inspectGameboyCartridge(image, 'cgb');
  assert.equal(info.timer, true);
  assert.equal(info.persistentBytesLength, 32773);
});
