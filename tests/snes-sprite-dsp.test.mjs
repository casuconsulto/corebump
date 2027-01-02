// snes sprite priority/limit + dsp interpolation regression tests
// (oz dkc report 2027-01-01: sprites missing/garbled fragments,
// sounds bitcrushed). synthetic scenes only, no user roms.

import assert from 'node:assert/strict';
import test from 'node:test';

import { base64ToBytes, bytesToBase64 } from '../src/hash.js';
import { snesMasksToFrameValues } from '../src/input.js';
import { SnesCore } from '../src/snes-core.js';
import { makeLoromImage } from '../tools/make-snes-fixture.mjs';

function solidTile(vram, word, colorIndex) {
  const at = word * 2;
  for (let index = 0; index < 32; index += 1) vram[at + index] = 0;
  for (let plane = 0; plane < 4; plane += 1) {
    if ((colorIndex >> plane) & 1) {
      const base = at + Math.floor(plane / 2) * 16 + (plane % 2);
      for (let row = 0; row < 8; row += 1) vram[base + row * 2] = 0xff;
    }
  }
}

function setColor(cgram, index, red, green, blue) {
  const value = (red >> 3) | ((green >> 3) << 5) | ((blue >> 3) << 10);
  cgram[index * 2] = value & 0xff;
  cgram[index * 2 + 1] = value >> 8;
}

function scene(mutate) {
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(Uint8Array.from([0x78, 0x80, 0xfe])));
  const snapshot = JSON.parse(JSON.stringify(core.snapshot()));
  const state = snapshot.state;
  const vram = new Uint8Array(65536);
  const cgram = new Uint8Array(512);
  const oam = new Uint8Array(544);
  setColor(cgram, 0, 0, 0, 255);
  setColor(cgram, 1, 255, 0, 0);
  setColor(cgram, 128 + 1, 255, 255, 255);
  solidTile(vram, 0x2000 + 16, 1); // bg1 tile 1
  for (let index = 0; index < 1024; index += 1) {
    vram[(0x1000 + index) * 2] = 1;
  }
  const ppu = state.ppu;
  ppu.inidisp = 0x0f;
  ppu.bgmode = 1;
  ppu.bgSc = [0x10, 0x14, 0x18, 0x1c];
  ppu.bg12nba = 0x02;
  ppu.bg34nba = 0;
  ppu.tm = 0x11;
  ppu.ts = 0;
  ppu.scroll = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let index = 0; index < 128; index += 1) oam[index * 4 + 1] = 240;
  mutate({ state, ppu, vram, cgram, oam });
  state.ppuMem.vram = bytesToBase64(vram);
  state.ppuMem.cgram = bytesToBase64(cgram);
  state.ppuMem.oam = bytesToBase64(oam);
  core.restore(snapshot);
  core.setInputs('controllers', snesMasksToFrameValues([0, 0]));
  return core.runQuantum();
}

function countWhite(frame) {
  let count = 0;
  const pixels = frame.video.pixels;
  for (let index = 0; index < pixels.length; index += 3) {
    if (pixels[index] === 255 && pixels[index + 1] === 255
      && pixels[index + 2] === 255) count += 1;
  }
  return count;
}

function bigSprite(oam, index, x, y, attributes = 0x20) {
  oam[index * 4] = x;
  oam[index * 4 + 1] = y - 1;
  oam[index * 4 + 2] = 0;
  oam[index * 4 + 3] = attributes;
  oam[512 + (index >> 2)] |= 0x02 << ((index & 3) * 2);
}

test('sprites: time-over budget draws partial sprite, not vanish', () => {
  // obsel size pair 3 = 16/32. eight 32-wide sprites on one line
  // fetch 4 tiles each = 32; the ninth gets 2 of 4 columns
  // (34-tile budget), the tenth gets none.
  const frame = scene(({ ppu, vram, oam }) => {
    ppu.obsel = 3 << 5;
    ppu.tm = 0x10; // obj only
    for (let tile = 0; tile < 256; tile += 1) solidTile(vram, tile * 16, 1);
    for (let index = 0; index < 10; index += 1) {
      bigSprite(oam, index, index * 25, 100);
    }
  });
  // 8 full 32x32 + 1 half (16x32) = 8192 + 512, minus overlaps:
  // sprites spaced 25px overlap by 7px; count distinct white in
  // rows 100..131 instead via exact column coverage.
  const pixels = frame.video.pixels;
  const width = frame.video.width;
  let covered = 0;
  for (let x = 0; x < 256; x += 1) {
    const at = (110 * width + x) * 3;
    if (pixels[at] === 255 && pixels[at + 1] === 255) covered += 1;
  }
  // sprites 0..7 cover x 0..207 (8*25+32), sprite 8 partial
  // columns cover 200..215, sprite 9 (225..) dropped: union 0..215.
  assert.equal(covered, 216, `covered columns ${covered}`);
  assert.ok(countWhite(frame) > 0);
});

test('sprites: mode 1 priority obj0 behind bg3p1, ahead of bg3p0', () => {
  const setup = (bg3Priority) => scene(({ ppu, vram, cgram, oam }) => {
    ppu.obsel = 3 << 5;
    ppu.tm = 0x14; // bg3 + obj
    // bg3 tilemap $1800 words, char $0000 tile 1 solid green-ish
    // via palette color 1 of 2bpp (cgram 1 = red here); entry
    // priority bit per argument.
    for (let index = 0; index < 1024; index += 1) {
      vram[(0x1800 + index) * 2] = 1;
      vram[(0x1800 + index) * 2 + 1] = bg3Priority ? 0x20 : 0x00;
    }
    for (let tile = 0; tile < 256; tile += 1) solidTile(vram, tile * 16, 1);
    ppu.bg34nba = 0x01; // bg3 char $1000, clear of sprite tiles
    solidTile(vram, 0x1008, 1); // bg3 2bpp tile 1
    setColor(cgram, 1, 255, 0, 0);
    bigSprite(oam, 0, 100, 100, 0x00); // priority class 0
  });
  // bg3p1 in front of obj0: no white sprite pixels visible
  // (bg1 red tiles are behind obj0 but bg3 covers the sprite).
  assert.equal(countWhite(setup(true)), 0, 'bg3p1 covers obj0');
  // bg3p0 behind obj0: sprite white visible over bg1/bg3.
  assert.equal(countWhite(setup(false)), 1024, 'obj0 covers bg3p0');
});

test('dsp: gaussian interpolation suppresses bitcrush images', () => {
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(Uint8Array.from([0x78, 0x80, 0xfe])));
  const snapshot = JSON.parse(JSON.stringify(core.snapshot()));
  const state = snapshot.state;
  const ram = base64ToBytes(state.audio.ram);
  // looping brr block at $1000: header shift 12, filter 0,
  // end+loop; nibbles encode one sine period over 16 samples.
  ram[0x1000] = 0xc3;
  for (let index = 0; index < 16; index += 1) {
    const nibble = Math.round(Math.sin((index / 16) * Math.PI * 2) * 7) & 0x0f;
    if (index % 2 === 0) ram[0x1001 + index / 2] = nibble << 4;
    else ram[0x1001 + (index - 1) / 2] |= nibble;
  }
  // directory at $0200: start = loop = $1000
  ram[0x200] = 0x00; ram[0x201] = 0x10;
  ram[0x202] = 0x00; ram[0x203] = 0x10;
  state.audio.ram = bytesToBase64(ram);
  const regs = base64ToBytes(state.audio.dspRegs);
  regs.fill(0);
  regs[0x00] = 0x7f; // voll
  regs[0x01] = 0x7f; // volr
  regs[0x02] = 0x00; // pitch $1400 = 1.25x native, fractions cycle
  regs[0x03] = 0x14;
  regs[0x04] = 0x00; // srcn
  regs[0x05] = 0x8f; // adsr on
  regs[0x06] = 0x00; // sustain rate 0: level holds
  regs[0x0c] = 0x7f; // mvol l
  regs[0x1c] = 0x7f; // mvol r
  regs[0x5d] = 0x02; // directory page
  regs[0x6c] = 0x00; // flg: unmuted, echo write on, noise rate 0
  state.audio.dspRegs = bytesToBase64(regs);
  const voice = state.audio.voices[0];
  voice.brrAddr = 0x1009;
  voice.sampleIndexFixed = 0;
  voice.decoded = Array.from({ length: 16 }, (_, index) => (
    Math.round(Math.sin((index / 16) * Math.PI * 2) * 7) << 12
  ));
  voice.prev = voice.decoded[15];
  voice.prev2 = voice.decoded[14];
  voice.envLevel = 2047;
  voice.envPhase = 2;
  voice.ended = false;
  voice.keyOnPending = false;
  for (let index = 1; index < 8; index += 1) {
    state.audio.voices[index].ended = true;
    state.audio.voices[index].envLevel = 0;
  }
  core.restore(snapshot);
  const samples = [];
  for (let quantum = 0; quantum < 6; quantum += 1) {
    core.setInputs('controllers', snesMasksToFrameValues([0, 0]));
    const frame = core.runQuantum();
    for (let index = 0; index < frame.audio.samples.length; index += 2) {
      samples.push(frame.audio.samples[index]);
    }
  }
  const usable = samples.slice(512, 512 + 2048);
  assert.equal(usable.length, 2048);
  // fundamental: pitch 1.25x over 16-sample period = 0.078125
  // cycles/sample = bin 160 of 2048. other bins = images/harmonics.
  const magnitude = (bin) => {
    let real = 0;
    let imaginary = 0;
    for (let index = 0; index < usable.length; index += 1) {
      const angle = (2 * Math.PI * bin * index) / usable.length;
      real += usable[index] * Math.cos(angle);
      imaginary -= usable[index] * Math.sin(angle);
    }
    return Math.hypot(real, imaginary);
  };
  const fundamental = magnitude(160);
  let other = 0;
  for (let bin = 8; bin < 1024; bin += 8) {
    if (bin === 160) continue;
    other += magnitude(bin) ** 2;
  }
  const ratio = Math.sqrt(other) / fundamental;
  assert.ok(fundamental > 0, 'tone present');
  assert.ok(ratio < 0.04, `image/harmonic ratio ${ratio.toFixed(3)}`);
});

test('sprites: obsel name base is 16kb units, name select gap 8kb units', () => {
  // hardware word address: ((base<<13) + (tile<<4)
  //   + (n ? ((name+1)<<12) : 0)) & 0x7fff.
  for (let base = 0; base < 4; base += 1) {
    for (let name = 0; name < 4; name += 1) {
      for (const nBit of [0, 1]) {
        const frame = scene(({ ppu, vram, oam }) => {
          ppu.obsel = (name << 3) | base; // size pair 0, small 8x8
          ppu.tm = 0x10;
          const word = ((base << 13) + (nBit ? ((name + 1) << 12) : 0)) & 0x7fff;
          solidTile(vram, word, 1);
          oam[0] = 100; oam[1] = 99; oam[2] = 0; oam[3] = nBit;
        });
        assert.equal(countWhite(frame), 64,
          `base ${base} name ${name} n ${nBit}`);
      }
    }
  }
});

test('sprites: all obsel size pairs exact dimensions incl rectangular 6/7', () => {
  const pairs = [
    [[8, 8], [16, 16]], [[8, 8], [32, 32]], [[8, 8], [64, 64]],
    [[16, 16], [32, 32]], [[16, 16], [64, 64]], [[32, 32], [64, 64]],
    [[16, 32], [32, 64]], [[16, 32], [32, 32]],
  ];
  pairs.forEach(([small, large], pair) => {
    for (const [largeBit, [w, h]] of [[0, small], [1, large]]) {
      const frame = scene(({ ppu, vram, oam }) => {
        ppu.obsel = pair << 5;
        ppu.tm = 0x10;
        for (let tile = 0; tile < 256; tile += 1) solidTile(vram, tile * 16, 1);
        oam[0] = 100; oam[1] = 99; oam[2] = 0; oam[3] = 0x20;
        if (largeBit) oam[512] |= 0x02;
      });
      assert.equal(countWhite(frame), w * h, `pair ${pair} large ${largeBit}`);
    }
  });
});

test('sprites: priority classes visible obj-only all bg modes', () => {
  for (let mode = 0; mode < 8; mode += 1) {
    for (let priority = 0; priority < 4; priority += 1) {
      const frame = scene(({ ppu, vram, oam }) => {
        ppu.bgmode = mode;
        ppu.tm = 0x10;
        solidTile(vram, 0, 1);
        oam[0] = 100; oam[1] = 99; oam[2] = 0;
        oam[3] = priority << 4;
      });
      assert.equal(countWhite(frame), mode === 5 || mode === 6 ? 128 : 64, `mode ${mode} pri ${priority}`);
    }
  }
});

function parkCore() {
  const core = new SnesCore();
  core.loadMedia(makeLoromImage(Uint8Array.from([0x78, 0x80, 0xfe])));
  return core;
}

function poke(core, address, value) {
  core.pokeMemory(address, value);
}

function runFrame(core) {
  core.setInputs('controllers', snesMasksToFrameValues([0, 0]));
  return core.runQuantum();
}

test('oam reset: vblank reloads internal address without oamaddr rewrite', () => {
  // games dma oam in nmi relying on oam reset; a short transfer
  // must not walk into the high table on later frames.
  const core = parkCore();
  poke(core, 0x2100, 0x0f); // forced blank off (transition reset)
  poke(core, 0x2102, 0x00);
  poke(core, 0x2103, 0x00);
  for (let index = 0; index < 8; index += 1) poke(core, 0x2104, 0x40 + index);
  assert.equal(core.getState().ppu.oamInternalAddr, 8);
  runFrame(core);
  assert.equal(core.getState().ppu.oamInternalAddr, 0,
    'vblank oam reset reloads from oamaddr');
  // next transfer lands on sprite 0 again, not sprite 2.
  for (let index = 0; index < 4; index += 1) poke(core, 0x2104, 0x50 + index);
  const oam = base64ToBytes(core.getState().ppuMem.oam);
  assert.deepEqual([...oam.slice(0, 4)], [0x50, 0x51, 0x52, 0x53]);
});

test('oam reset: forced blank suppresses vblank reset, exit resets', () => {
  const core = parkCore();
  poke(core, 0x2100, 0x8f); // forced blank on (boot state)
  poke(core, 0x2102, 0x00);
  poke(core, 0x2103, 0x00);
  for (let index = 0; index < 8; index += 1) poke(core, 0x2104, 0x40 + index);
  runFrame(core);
  assert.equal(core.getState().ppu.oamInternalAddr, 8,
    'no oam reset at vblank during forced blank');
  poke(core, 0x2100, 0x0f);
  assert.equal(core.getState().ppu.oamInternalAddr, 0,
    'forced-blank 1->0 transition resets oam address');
});

test('oam addressing: high table word address wraps low 4 bits', () => {
  const core = parkCore();
  poke(core, 0x2103, 0x01);
  poke(core, 0x2102, 0xff); // word $1ff -> high table word 15
  poke(core, 0x2104, 0xaa);
  poke(core, 0x2104, 0xbb);
  poke(core, 0x2102, 0x10); // word $110 -> high table word 0
  poke(core, 0x2104, 0xcc);
  poke(core, 0x2104, 0xdd);
  const oam = base64ToBytes(core.getState().ppuMem.oam);
  assert.deepEqual([oam[542], oam[543]], [0xaa, 0xbb]);
  assert.deepEqual([oam[512], oam[513]], [0xcc, 0xdd]);
});

test('sprites: priority rotation first sprite from internal oam address', () => {
  const core = parkCore();
  poke(core, 0x2103, 0x81); // rotation on, addr high bit
  poke(core, 0x2102, 0x04); // word $104 -> first sprite 2
  assert.equal(core.getState().ppu.oamFirstSprite, 2);
  for (let index = 0; index < 4; index += 1) poke(core, 0x2104, 0x00);
  assert.equal(core.getState().ppu.oamFirstSprite, 3,
    'oam writes refresh rotation start');
  // overlapping sprites: rotated start wins the pixel.
  const frame = scene(({ ppu, vram, cgram, oam }) => {
    ppu.tm = 0x10;
    ppu.oamRotation = true;
    ppu.oamFirstSprite = 5;
    solidTile(vram, 0, 1);
    setColor(cgram, 128 + 16 + 1, 255, 0, 0);
    oam[0] = 100; oam[1] = 99; oam[2] = 0; oam[3] = 0x00;
    oam[20] = 100; oam[21] = 99; oam[22] = 0; oam[23] = 0x02;
  });
  assert.equal(countWhite(frame), 0, 'sprite 5 evaluated before sprite 0');
  let red = 0;
  const pixels = frame.video.pixels;
  for (let index = 0; index < pixels.length; index += 3) {
    if (pixels[index] === 255 && pixels[index + 1] === 0) red += 1;
  }
  assert.equal(red, 64);
});

test('sprites: mode 1 obj2 behind bg1p1, ahead of bg1p0', () => {
  const setup = (bgPriority) => scene(({ ppu, vram, oam }) => {
    ppu.tm = 0x11; // bg1 + obj
    for (let index = 0; index < 1024; index += 1) {
      vram[(0x1000 + index) * 2 + 1] = bgPriority ? 0x20 : 0x00;
    }
    solidTile(vram, 0, 1);
    oam[0] = 100; oam[1] = 99; oam[2] = 0; oam[3] = 0x20;
  });
  assert.equal(countWhite(setup(true)), 0, 'bg1p1 covers obj2');
  assert.equal(countWhite(setup(false)), 64, 'obj2 covers bg1p0');
});

test('sprites: color math reaches palettes 4-7 only, 0-3 exempt', () => {
  // dkc blue sprite edges (oz 2027-01-01): fixed-color math
  // tinting exempt sprite palettes. white sprite + blue fixed
  // add: palette 0 stays white, palette 5 saturates blue
  // channel already maxed so use subtract blue: palette 5
  // white -> yellow, palette 0 stays white.
  const setup = (palette) => scene(({ ppu, vram, cgram, oam }) => {
    ppu.obsel = 3 << 5;
    ppu.tm = 0x10;
    setColor(cgram, 128 + palette * 16 + 1, 255, 255, 255);
    for (let tile = 0; tile < 256; tile += 1) solidTile(vram, tile * 16, 1);
    bigSprite(oam, 0, 100, 100, 0x20 | (palette << 1));
    ppu.cgwsel = 0; // fixed color operand
    ppu.cgadsub = 0x90; // subtract, math on obj layer
    ppu.fixedColor = 31 << 10; // blue
  });
  const pixelAt = (frame) => {
    const at = (110 * frame.video.width + 110) * 3;
    return [...frame.video.pixels.subarray(at, at + 3)];
  };
  assert.deepEqual(pixelAt(setup(0)), [255, 255, 255]);
  assert.deepEqual(pixelAt(setup(3)), [255, 255, 255]);
  assert.deepEqual(pixelAt(setup(4)), [255, 255, 0]);
  assert.deepEqual(pixelAt(setup(7)), [255, 255, 0]);
});
