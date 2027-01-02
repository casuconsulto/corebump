// mbc2 + dmg mbc5 + header routing tests: hand-authored synthetic
// images only, asserted through the public core api against
// docs/gameboy-behavioral-spec.md amendment 2 acceptance criteria
// and the color spec amendment 2 deltas. no commercial roms.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CORE_REGISTRY, routeCoreForMedia } from '../src/cores.js';
import { scanDirectoryFiles } from '../src/dir-library.js';
import {
  GameboyCore,
  gameboyColorDeclaration,
  gameboyDeclaration,
  inspectGameboyCartridge,
} from '../src/gameboy-core.js';
import { base64ToBytes, bytesToBase64 } from '../src/hash.js';
import { gameboyMaskToValues } from '../src/input.js';
import { makeGameboyImage } from '../tools/make-gameboy-fixture.mjs';
import { scanServerLibrary } from '../tools/server.mjs';

const PARK = [0x18, 0xfe];

function mbc2Image(options = {}) {
  return makeGameboyImage({
    romSize: options.romSize ?? 262144,
    type: options.type ?? 0x06,
    ramSizeCode: options.ramSizeCode ?? 0,
    code: options.code ?? PARK,
    bankMarkers: options.bankMarkers ?? true,
    colorFlag: options.colorFlag ?? 0x00,
  });
}

function mbc2Core(options = {}) {
  const core = new GameboyCore(options.system ? { system: options.system } : {});
  const image = options.image ?? mbc2Image(options);
  const result = core.loadMedia(image, {
    persistentBytes: options.persistentBytes,
  });
  return { core, image, result };
}

function runQuanta(core, count) {
  for (let index = 0; index < count; index += 1) {
    core.setInputs('joypad', gameboyMaskToValues(0));
    core.runQuantum();
  }
}

function fixChecksum(image) {
  let checksum = 0;
  for (let a = 0x0134; a <= 0x014c; a += 1) {
    checksum = (checksum - image[a] - 1) & 0xff;
  }
  image[0x014d] = checksum;
  return image;
}

test('load matrix: mbc2 types/rom codes load both cores, inconsistent reject named, no mutation', () => {
  for (const system of [undefined, 'cgb']) {
    for (const type of [0x05, 0x06]) {
      for (const romSize of [32768, 65536, 131072, 262144]) {
        const { result } = mbc2Core({ system, type, romSize });
        assert.equal(result.cartridge.controllerKind, 'MBC2');
        assert.equal(result.cartridge.ramSize, 512);
        assert.equal(result.cartridge.ramSizeCode, 0);
        assert.equal(result.persistentBytesLength, 512);
        assert.equal(result.cartridge.battery, type === 0x06);
      }
    }
  }
  const { core } = mbc2Core({});
  const before = core.stateHash();
  for (const ramSizeCode of [1, 2, 3, 4, 5]) {
    const image = mbc2Image({ ramSizeCode });
    assert.throws(() => core.loadMedia(image), /ram size code/, `ram code ${ramSizeCode}`);
  }
  for (const romCode of [4, 5, 6, 7, 8, 0x52, 0x53, 0x54]) {
    const image = mbc2Image({});
    image[0x0148] = romCode;
    assert.throws(() => core.loadMedia(fixChecksum(image)), /rom size code/, `rom code ${romCode}`);
  }
  for (const size of [0, 256, 511, 513, 8192]) {
    assert.throws(
      () => core.loadMedia(mbc2Image({}), { persistentBytes: new Uint8Array(size) }),
      /exactly 512 bytes/,
      `persistent size ${size}`,
    );
  }
  assert.equal(core.stateHash(), before);
});

test('rom banking: four-bit bank, zero selects 1, high bits discarded, masking wraps to bank 0', () => {
  const { core } = mbc2Core({});
  core.pokeMemory(0x0100, 0x0f);
  assert.equal(core.readMemory(0x4000), 0x40 + 15);
  assert.equal(core.readMemory(0x0000), 0x40);
  core.pokeMemory(0x0100, 0x00);
  assert.equal(core.readMemory(0x4000), 0x41);
  core.pokeMemory(0x0100, 0x1f);
  assert.equal(core.readMemory(0x4000), 0x40 + 15);
  core.pokeMemory(0x0100, 0xf3);
  assert.equal(core.readMemory(0x4000), 0x43);
  const small = mbc2Core({ romSize: 65536 }).core;
  small.pokeMemory(0x0100, 6);
  assert.equal(small.readMemory(0x4000), 0x42); // 6 mod 4
  small.pokeMemory(0x0100, 4);
  assert.equal(small.readMemory(0x4000), 0x40); // wraps onto bank 0
  assert.equal(small.snapshot().state.mbc2.romBank, 4); // stored unmasked
});

test('address-bit-8 decode: enable and bank alternate every 256 bytes across 0x0000-0x3fff', () => {
  const { core } = mbc2Core({});
  core.pokeMemory(0x0100, 0x05); // bank 5
  for (const address of [0x0000, 0x0200, 0x2000]) {
    core.pokeMemory(0x0000, 0x00); // disable first
    core.pokeMemory(address, 0x0a);
    core.pokeMemory(0xa000, 0x07);
    assert.equal(core.readMemory(0xa000), 0xf7, `enable at ${address.toString(16)}`);
    assert.equal(core.readMemory(0x4000), 0x45, 'enable write leaves bank');
  }
  // bank writes do not disturb enable.
  for (const [address, bank] of [[0x0100, 3], [0x1f00, 7], [0x2100, 9]]) {
    core.pokeMemory(address, bank);
    assert.equal(core.readMemory(0x4000), 0x40 + bank, `bank at ${address.toString(16)}`);
    assert.equal(core.readMemory(0xa000), 0xf7, 'window still enabled');
  }
  // disabling via 0x2000 (the mbc1 bank range) leaves the bank put.
  core.pokeMemory(0x2000, 0x00);
  assert.equal(core.readMemory(0xa000), 0xff);
  assert.equal(core.readMemory(0x4000), 0x49);
  // no register at 0x4000-0x7fff.
  core.pokeMemory(0x0000, 0x0a);
  core.pokeMemory(0x4000, 0x00);
  core.pokeMemory(0x7fff, 0x02);
  assert.equal(core.readMemory(0x4000), 0x49);
  assert.equal(core.readMemory(0xa000), 0xf7);
});

test('enable: low nibble compared, disabled window ff/ignored, contents survive cycles', () => {
  const { core } = mbc2Core({});
  assert.equal(core.readMemory(0xa000), 0xff);
  core.pokeMemory(0xa000, 0x0c);
  core.pokeMemory(0x0000, 0x0a);
  assert.equal(core.readMemory(0xa000), 0xf0); // disabled write landed nowhere
  core.pokeMemory(0xa000, 0x0c);
  for (const value of [0x0a, 0x1a, 0xfa]) {
    core.pokeMemory(0x0000, 0x00);
    core.pokeMemory(0x0000, value);
    assert.equal(core.readMemory(0xa000), 0xfc, `enable ${value.toString(16)}`);
  }
  for (const value of [0x00, 0x0b, 0xa0]) {
    core.pokeMemory(0x0000, 0x0a);
    core.pokeMemory(0x0000, value);
    assert.equal(core.readMemory(0xa000), 0xff, `disable ${value.toString(16)}`);
  }
  core.pokeMemory(0x0000, 0x0a);
  assert.equal(core.readMemory(0xa000), 0xfc);
});

test('nibble semantics and mirroring: 512 distinct cells, mirrors alias, high nibble dropped', () => {
  const { core } = mbc2Core({});
  core.pokeMemory(0x0000, 0x0a);
  core.pokeMemory(0xa000, 0x3c);
  assert.equal(core.readMemory(0xa000), 0xfc);
  core.pokeMemory(0xa001, 0x00);
  assert.equal(core.readMemory(0xa001), 0xf0);
  core.pokeMemory(0xa002, 0xff);
  assert.equal(core.readMemory(0xa002), 0xff);
  for (const mirror of [0xa200, 0xa400, 0xbe00]) {
    assert.equal(core.readMemory(mirror), 0xfc, `mirror ${mirror.toString(16)}`);
  }
  core.pokeMemory(0xb1ff, 0x05);
  assert.equal(core.readMemory(0xa1ff), 0xf5);
  core.pokeMemory(0xbe01, 0x09); // write through a mirror
  assert.equal(core.readMemory(0xa001), 0xf9);
  for (let index = 0; index < 512; index += 1) {
    core.pokeMemory(0xa000 + index, index & 0x0f);
  }
  for (let index = 0; index < 512; index += 1) {
    assert.equal(core.readMemory(0xa000 + index), 0xf0 | (index & 0x0f));
    assert.equal(core.readMemory(0xa000 + index + 512), 0xf0 | (index & 0x0f));
  }
  // high-nibble-only difference is indistinguishable in pickup bytes.
  const a = mbc2Core({}).core;
  const b = mbc2Core({}).core;
  for (const [c, value] of [[a, 0x3c], [b, 0xfc]]) {
    c.pokeMemory(0x0000, 0x0a);
    c.pokeMemory(0xa000, value);
  }
  assert.deepEqual(
    a.persistentStorageHandshake().bytes,
    b.persistentStorageHandshake().bytes,
  );
});

test('persistent handshake: 512 both types, dirty rules, masked supply, reload exact, battery declared', () => {
  for (const type of [0x05, 0x06]) {
    const { core, image, result } = mbc2Core({ type });
    const handshake = core.persistentStorageHandshake();
    assert.equal(handshake.present, true);
    assert.equal(handshake.bytes.length, 512);
    assert.equal(handshake.battery, type === 0x06);
    assert.equal(result.cartridge.battery, type === 0x06);
    assert.equal(handshake.dirty, false);
    core.pokeMemory(0x0000, 0x0a); // enable: no dirty
    core.pokeMemory(0x0100, 0x03); // bank: no dirty
    assert.equal(core.readMemory(0xa000), 0xf0); // read: no dirty
    assert.equal(core.persistentStorageHandshake().dirty, false);
    core.pokeMemory(0xa200, 0x00); // landing write via mirror, same nibble
    assert.equal(core.persistentStorageHandshake().dirty, true);
    core.clearPersistentDirty();
    core.pokeMemory(0x0000, 0x00);
    core.pokeMemory(0xa000, 0x05); // disabled write: no dirty
    assert.equal(core.persistentStorageHandshake().dirty, false);
    core.pokeMemory(0x0000, 0x0a);
    core.pokeMemory(0xa000, 0x3c);
    const pickup = core.persistentStorageHandshake().bytes;
    assert.equal(pickup[0], 0x0c);
    assert.ok(pickup.every((byte) => (byte & 0xf0) === 0));
    const reloaded = new GameboyCore();
    reloaded.loadMedia(image, { persistentBytes: pickup });
    reloaded.pokeMemory(0x0000, 0x0a);
    assert.equal(reloaded.readMemory(0xa000), 0xfc);
    // read-back (0xf0-or-ed) supply loads masked to the same cells.
    const masked = new GameboyCore();
    masked.loadMedia(image, {
      persistentBytes: Uint8Array.from(pickup, (byte) => byte | 0xf0),
    });
    masked.pokeMemory(0x0000, 0x0a);
    assert.equal(masked.readMemory(0xa000), 0xfc);
    assert.deepEqual(masked.persistentStorageHandshake().bytes, pickup);
  }
});

test('snapshot: round-trip/restore-continue disabled+unmasked bank, tamper rejects, additive absent', () => {
  const { core, image } = mbc2Core({ romSize: 65536 });
  core.pokeMemory(0x0100, 14); // unmasked on a 4-bank image
  core.pokeMemory(0x0000, 0x0a);
  core.pokeMemory(0xa010, 0x0d);
  core.pokeMemory(0x0000, 0x00); // snapshot while disabled
  core.clearPersistentDirty();
  runQuanta(core, 3);
  const snapshot = core.snapshot();
  assert.deepEqual(snapshot.state.mbc2, { ramEnabled: false, romBank: 14 });
  assert.equal(snapshot.header.cartridgeRamSize, 512);
  const hashAtSnapshot = core.stateHash();
  runQuanta(core, 10);
  const continuedHash = core.stateHash();

  const restored = mbc2Core({ romSize: 65536 }).core;
  restored.restore(structuredClone(snapshot));
  assert.equal(restored.stateHash(), hashAtSnapshot);
  assert.equal(restored.persistentStorageHandshake().dirty, false);
  assert.equal(restored.readMemory(0x4000), 0x42); // 14 mod 4
  restored.pokeMemory(0x0000, 0x0a);
  assert.equal(restored.readMemory(0xa010), 0xfd);
  runQuanta(restored, 10);
  // the enable poke above is a mutator difference; re-restore for hash parity
  restored.restore(structuredClone(snapshot));
  runQuanta(restored, 10);
  assert.equal(restored.stateHash(), continuedHash);

  const before = restored.stateHash();
  const tamper = (mutate, pattern) => {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.throws(() => restored.restore(copy), pattern);
    assert.equal(restored.stateHash(), before);
  };
  tamper((copy) => { copy.state.mbc2.romBank = 0; }, /mbc2\.romBank/);
  tamper((copy) => { copy.state.mbc2.romBank = 16; }, /mbc2\.romBank/);
  tamper((copy) => {
    const cells = base64ToBytes(copy.state.cartridgeRam);
    cells[0] |= 0xf0;
    copy.state.cartridgeRam = bytesToBase64(cells);
  }, /high nibble/);
  tamper((copy) => { copy.state.mbc5.romBank = 7; }, /non-live mbc5/);
  tamper((copy) => { copy.state.mbc.lowBankBits = 3; }, /non-live mbc1/);

  // additive: an older snapshot without the mbc2/mbc5 members
  // decodes them canonical (cells still ride cartridgeRam).
  const older = structuredClone(snapshot);
  delete older.state.mbc2;
  delete older.state.mbc5;
  const olderCore = mbc2Core({ romSize: 65536 }).core;
  olderCore.restore(older);
  assert.deepEqual(olderCore.snapshot().state.mbc2, { ramEnabled: false, romBank: 1 });
  olderCore.pokeMemory(0x0000, 0x0a);
  assert.equal(olderCore.readMemory(0xa010), 0xfd);
  assert.ok(image.length > 0);
});

test('determinism: two runs identical, snapshot/restore in one', () => {
  const supplied = Uint8Array.from({ length: 512 }, (_, i) => i & 0x0f);
  const a = mbc2Core({ persistentBytes: supplied }).core;
  const b = mbc2Core({ persistentBytes: Uint8Array.from(supplied) }).core;
  for (const core of [a, b]) {
    core.pokeMemory(0x0000, 0x0a);
    core.pokeMemory(0x0100, 0x0e);
  }
  for (let index = 0; index < 20; index += 1) {
    runQuanta(a, 1);
    runQuanta(b, 1);
    if (index === 9) {
      const snapshot = a.snapshot();
      a.restore(snapshot);
    }
    assert.equal(a.stateHash(), b.stateHash(), `quantum ${index}`);
  }
});

test('color core: mbc2 in compat and cgb modes identical, c0 refused on dmg, gdma window source', () => {
  for (const [colorFlag, mode] of [[0x00, 'dmg-compat'], [0x80, 'cgb'], [0xc0, 'cgb']]) {
    const { core, result } = mbc2Core({ system: 'cgb', colorFlag });
    assert.equal(result.cartridge.mode, mode);
    core.pokeMemory(0x1f00, 0x06);
    assert.equal(core.readMemory(0x4000), 0x46);
    core.pokeMemory(0x2000, 0x0a);
    core.pokeMemory(0xa000, 0x2b);
    assert.equal(core.readMemory(0xbe00), 0xfb);
    const snapshot = core.snapshot();
    assert.equal(snapshot.header.optionalControllers.MBC2, 'present');
    const restored = mbc2Core({ system: 'cgb', colorFlag }).core;
    restored.restore(structuredClone(snapshot));
    assert.equal(restored.stateHash(), core.stateHash());
    const tampered = structuredClone(snapshot);
    const cells = base64ToBytes(tampered.state.cartridgeRam);
    cells[3] |= 0x10;
    tampered.state.cartridgeRam = bytesToBase64(cells);
    assert.throws(() => restored.restore(tampered), /high nibble/);
  }
  assert.throws(
    () => new GameboyCore().loadMedia(mbc2Image({ colorFlag: 0xc0 })),
    /Color only/,
  );
  // load rejections are mode-independent.
  for (const colorFlag of [0x00, 0xc0]) {
    const core = new GameboyCore({ system: 'cgb' });
    assert.throws(
      () => core.loadMedia(mbc2Image({ colorFlag, ramSizeCode: 1 })),
      /ram size code/,
    );
    const romCode4 = mbc2Image({ colorFlag, romSize: 524288 });
    assert.throws(() => core.loadMedia(romCode4), /rom size code/);
    assert.throws(
      () => core.loadMedia(mbc2Image({ colorFlag }), { persistentBytes: new Uint8Array(256) }),
      /exactly 512 bytes/,
    );
  }
  // gdma sourced from the window: 0xf0-or-ed enabled, 0xff disabled,
  // neither sets dirty.
  const { core } = mbc2Core({ system: 'cgb', colorFlag: 0xc0 });
  core.pokeMemory(0x0000, 0x0a);
  for (let index = 0; index < 16; index += 1) {
    core.pokeMemory(0xa000 + index, index);
  }
  core.clearPersistentDirty();
  core.pokeMemory(0xff40, 0x00); // lcd off
  core.pokeMemory(0xff51, 0xa0); core.pokeMemory(0xff52, 0x00);
  core.pokeMemory(0xff53, 0x00); core.pokeMemory(0xff54, 0x00);
  core.pokeMemory(0xff55, 0x00); // gdma 1 block
  runQuanta(core, 1);
  for (let index = 0; index < 16; index += 1) {
    assert.equal(core.state.vram[index], 0xf0 | index);
  }
  assert.equal(core.persistentStorageHandshake().dirty, false);
  core.pokeMemory(0x0000, 0x00); // disable
  core.pokeMemory(0xff51, 0xa2); core.pokeMemory(0xff52, 0x00);
  core.pokeMemory(0xff53, 0x10); core.pokeMemory(0xff54, 0x00);
  core.pokeMemory(0xff55, 0x00);
  runQuanta(core, 1);
  for (let index = 0; index < 16; index += 1) {
    assert.equal(core.state.vram[0x1000 + index], 0xff);
  }
  assert.equal(core.persistentStorageHandshake().dirty, false);
});

test('dmg mbc5: types, 8mb/128k ceilings, banking, rumble, snapshot round-trip + additive absent', () => {
  for (const [type, ramSizeCode, persistent] of [
    [0x19, 0, 0], [0x1a, 4, 131072], [0x1b, 5, 65536],
    [0x1c, 0, 0], [0x1d, 3, 32768], [0x1e, 4, 131072],
  ]) {
    const core = new GameboyCore();
    const result = core.loadMedia(makeGameboyImage({
      type, ramSizeCode, romSize: 32768, code: PARK,
    }));
    assert.equal(result.cartridge.controllerKind, 'MBC5');
    assert.equal(result.persistentBytesLength, persistent, `type ${type.toString(16)}`);
  }
  const image = makeGameboyImage({
    romSize: 8388608, type: 0x1b, ramSizeCode: 4, code: PARK,
  });
  for (const bank of [0, 1, 255, 256, 511]) {
    image[bank * 16384] = bank & 0xff;
    image[bank * 16384 + 1] = bank >> 8;
  }
  const core = new GameboyCore();
  core.loadMedia(image);
  for (const bank of [0, 1, 255, 256, 511]) {
    core.pokeMemory(0x2000, bank & 0xff);
    core.pokeMemory(0x3000, bank >> 8);
    assert.equal(core.readMemory(0x4000) | (core.readMemory(0x4001) << 8), bank);
    assert.equal(core.readMemory(0x0000), image[0]);
  }
  core.pokeMemory(0x0000, 0x0a);
  for (let bank = 0; bank < 16; bank += 1) {
    core.pokeMemory(0x4000, bank);
    core.pokeMemory(0xa000, 0x60 + bank);
  }
  const pickup = core.persistentStorageHandshake();
  assert.equal(pickup.bytes.length, 131072);
  assert.equal(pickup.dirty, true);
  runQuanta(core, 2);
  const snapshot = core.snapshot();
  assert.deepEqual(snapshot.state.mbc5, {
    ramEnabled: true, romBank: 511, ramBank: 15, rumble: false,
  });
  assert.deepEqual(snapshot.state.mbc2, { ramEnabled: false, romBank: 1 });
  const hash = core.stateHash();
  runQuanta(core, 5);
  const continued = core.stateHash();
  const restored = new GameboyCore();
  restored.loadMedia(image, { persistentBytes: pickup.bytes });
  restored.restore(structuredClone(snapshot));
  assert.equal(restored.stateHash(), hash);
  runQuanta(restored, 5);
  assert.equal(restored.stateHash(), continued);
  // additive: older dmg snapshot without mbc5/mbc2 members decodes canonical.
  const older = structuredClone(snapshot);
  delete older.state.mbc5;
  delete older.state.mbc2;
  const olderCore = new GameboyCore();
  olderCore.loadMedia(image, { persistentBytes: pickup.bytes });
  olderCore.restore(older);
  assert.deepEqual(olderCore.snapshot().state.mbc5, {
    ramEnabled: false, romBank: 1, ramBank: 0, rumble: false,
  });
  // non-live mbc2 member tamper rejects without mutation.
  const tampered = structuredClone(snapshot);
  tampered.state.mbc2.romBank = 9;
  const before = restored.stateHash();
  assert.throws(() => restored.restore(tampered), /non-live mbc2/);
  assert.equal(restored.stateHash(), before);
  // rumble width on dmg.
  const rumble = new GameboyCore();
  rumble.loadMedia(makeGameboyImage({
    type: 0x1e, ramSizeCode: 4, romSize: 65536, code: PARK,
  }));
  rumble.pokeMemory(0x4000, 0x0d);
  assert.equal(rumble.state.mbc5.rumble, true);
  assert.equal(rumble.state.mbc5.ramBank, 5);
  // ceilings: rom code 8 is mbc5-only, ram codes 4/5 mbc5-only.
  assert.throws(
    () => new GameboyCore().loadMedia(makeGameboyImage({
      type: 0x03, ramSizeCode: 3, romSize: 8388608, code: PARK,
    })),
    /rom size code/,
  );
  assert.throws(
    () => new GameboyCore().loadMedia(makeGameboyImage({
      type: 0x03, ramSizeCode: 4, code: PARK,
    })),
    /ram size code/,
  );
  assert.equal(inspectGameboyCartridge(image).ramSize, 131072);
});

test('declarations: mbc2/mbc5 present both cores, tier stays self-reported', () => {
  for (const declaration of [gameboyDeclaration(), gameboyColorDeclaration()]) {
    const format = declaration.mediaFormats[0];
    assert.ok(format.supportedCartridgeTypes.some((t) => t.includes('0x05 MBC2')));
    assert.ok(format.supportedCartridgeTypes.some((t) => t.includes('0x1e MBC5')));
    assert.ok(!format.absentCartridgeTypes.includes('MBC2'));
    assert.ok(!format.absentCartridgeTypes.includes('MBC5,'));
    assert.ok(declaration.capabilities.provided.some((c) => c.id === 'mbc2'));
    assert.ok(declaration.capabilities.provided.some((c) => c.id === 'mbc5'));
    assert.equal(declaration.accuracy.derivedTier, 'self-reported');
    const cartridge = declaration.accuracy.areas.find((a) => a.id === 'cartridge');
    assert.match(cartridge.evidence, /mbc2/);
  }
});

test('header routing: 80/c0/mbc5 .gb to gbc, dmg .gbc by extension, sibling fallback, preferred reason', () => {
  const c0 = makeGameboyImage({
    type: 0x03, ramSizeCode: 3, colorFlag: 0xc0, code: PARK,
  });
  let routed = routeCoreForMedia('game.gb', c0);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'header');
  assert.equal(routed.reason, null);

  // gb-compatible (0x80) mbc3, the pokemon gold shape: color
  // support declared in the header routes to the color core
  // even with a .gb name, so boot a=0x11 and key1/hdma exist.
  const compatible = makeGameboyImage({
    type: 0x10, ramSizeCode: 3, colorFlag: 0x80, code: PARK,
  });
  routed = routeCoreForMedia('gold.gb', compatible);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'header');
  assert.equal(routed.inspected.cartridge.mode, 'cgb');

  const mbc5 = makeGameboyImage({
    type: 0x1b, ramSizeCode: 4, romSize: 65536, code: PARK,
  });
  routed = routeCoreForMedia('game.gb', mbc5);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'header');
  routed = routeCoreForMedia('game.gbc', mbc5);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'extension');

  // dmg rom with a .gbc name stays on the color core by extension
  // (compat mode), and a plain .gb stays dmg.
  const dmg = makeGameboyImage({ type: 0x03, ramSizeCode: 3, code: PARK });
  routed = routeCoreForMedia('game.gbc', dmg);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'extension');
  assert.equal(routed.inspected.cartridge.mode, 'dmg-compat');
  routed = routeCoreForMedia('game.gb', dmg);
  assert.equal(routed.descriptor.id, 'corebump.gameboy');

  // mbc2 headers route by extension on both names.
  assert.equal(routeCoreForMedia('game.gb', mbc2Image({})).descriptor.id, 'corebump.gameboy');
  assert.equal(routeCoreForMedia('game.gbc', mbc2Image({})).descriptor.id, 'corebump.gameboy-color');
  assert.equal(
    routeCoreForMedia('game.gb', mbc2Image({ colorFlag: 0xc0 })).descriptor.id,
    'corebump.gameboy-color',
  );

  // sibling fallback: a 64k rom-only .gbc is refused by the color
  // core (rom-only is 32k there) and accepted by the dmg sibling.
  const romOnly64 = makeGameboyImage({ type: 0x00, romSize: 65536, code: PARK });
  routed = routeCoreForMedia('game.gbc', romOnly64);
  assert.equal(routed.descriptor.id, 'corebump.gameboy');
  assert.equal(routed.preferredDescriptor.id, 'corebump.gameboy-color');
  assert.equal(routed.routedBy, 'sibling-fallback');
  assert.equal(routed.reason, null);

  // both refuse: preferred core + its named reason survive. a c0
  // mbc6 .gb prefers gbc by header; the reason names MBC6 from gbc.
  const mbc6c0 = makeGameboyImage({ type: 0x20, colorFlag: 0xc0, code: PARK });
  routed = routeCoreForMedia('game.gb', mbc6c0);
  assert.equal(routed.descriptor.id, 'corebump.gameboy-color');
  assert.match(routed.reason, /MBC6/);
  const broken = new Uint8Array([1, 2, 3]);
  routed = routeCoreForMedia('broken.gb', broken);
  assert.equal(routed.descriptor.id, 'corebump.gameboy');
  assert.match(routed.reason, /power of two/);
  assert.equal(routeCoreForMedia('notes.txt', broken), null);
});

test('dir + server catalogs: synthetic mbc2/mbc5/c0 entries ready on routed cores, refused drops', async () => {
  const entries = [
    ['mbc2.gb', mbc2Image({ type: 0x05 }), 'corebump.gameboy'],
    ['mbc2.gbc', mbc2Image({ type: 0x06, colorFlag: 0x80 }), 'corebump.gameboy-color'],
    ['mbc5.gb', makeGameboyImage({
      type: 0x1b, ramSizeCode: 4, romSize: 65536, code: PARK,
    }), 'corebump.gameboy-color'],
    ['color.gb', makeGameboyImage({
      type: 0x03, ramSizeCode: 3, colorFlag: 0xc0, code: PARK,
    }), 'corebump.gameboy-color'],
    ['dmg.gbc', makeGameboyImage({ type: 0x03, ramSizeCode: 3, code: PARK }), 'corebump.gameboy-color'],
  ];
  const fileLike = ([name, bytes]) => ({
    name,
    path: name,
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer.slice(
      bytes.byteOffset, bytes.byteOffset + bytes.length,
    ),
  });
  const dirResult = await scanDirectoryFiles(entries.map(fileLike), {
    descriptors: CORE_REGISTRY,
    route: routeCoreForMedia,
    inspect: (bytes, descriptor) => descriptor.create().inspectMedia(bytes),
  });
  assert.equal(dirResult.refused.length, 0);
  for (const [name, , coreId] of entries) {
    const entry = dirResult.entries.find((candidate) => candidate.name === name);
    assert.equal(entry.status, 'ready', name);
    assert.equal(entry.coreId, coreId, name);
  }

  const dir = mkdtempSync(join(tmpdir(), 'corebump-mbc2-catalog-'));
  for (const [name, bytes] of entries) writeFileSync(join(dir, name), bytes);
  writeFileSync(join(dir, 'broken.gb'), Buffer.from([1, 2, 3]));
  const serverResult = await scanServerLibrary(dir);
  for (const [name, , coreId] of entries) {
    const entry = serverResult.entries.find((candidate) => candidate.name === name);
    assert.equal(entry.status, 'ready', name);
    assert.equal(entry.coreId, coreId, name);
  }
  const refused = serverResult.entries.find((entry) => entry.name === 'broken.gb');
  assert.equal(refused.status, 'refused');
  assert.equal(refused.coreId, 'corebump.gameboy');
  assert.match(refused.reason, /power of two/);
  assert.equal(serverResult.refused.length, 1);
});
