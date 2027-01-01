// frame-delta spectate transport (oz ruling 2027-01-01): spectate
// without owning a copy via framebuffer deltas, preferred over
// webrtc video to minimize lag. host streams framebuffer deltas +
// audio chunks; spectator reconstructs exact pixels; no rom needed
// and no rom bytes on the wire. input-stream spectate (slice 2)
// remains for copy owners — cheaper still, but requires the rom.
// branch-from-here stays hash-gated (src/netplay-surface.js):
// watching is free, playing requires your own copy.
//
// wire shape (json-able, transport-agnostic like netplay):
//   { type:'frame-header', width, height, format, elemBytes,
//     paletteRgb?, audio:{sampleRate, channels} }
//   { type:'frame-delta', quantum, keyframe, spans:[[start,
//     base64Values], ...], audio:{ samples: base64Float32 } }
// spans are changed runs vs the previous frame, small unchanged
// gaps merged. values are raw pixel elements (1 byte shade/index,
// 2 byte color), base64. audio is int16 pcm base64 (quantized from
// float, labeled in the header; pixels are the exact part, audio
// is audible-grade), silent chunks elided to a sample count.
// reconstruction is pixel-exact by construction and
// test-asserted; a lost delta is recovered by keyframe request
// (host re-sends full frame as one span), never by guessing.

import { base64ToBytes, bytesToBase64 } from './hash.js';

const GAP_MERGE = 4;

function frameDeltaError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function packValues(values, elemBytes) {
  const bytes = new Uint8Array(values.length * elemBytes);
  for (let i = 0; i < values.length; i += 1) {
    bytes[i * elemBytes] = values[i] & 0xff;
    if (elemBytes === 2) bytes[i * elemBytes + 1] = (values[i] >> 8) & 0xff;
  }
  return bytesToBase64(bytes);
}

function unpackValues(text, elemBytes) {
  const bytes = base64ToBytes(text);
  const count = bytes.length / elemBytes;
  const values = elemBytes === 2 ? new Uint16Array(count) : new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    values[i] = elemBytes === 2
      ? bytes[i * 2] | (bytes[i * 2 + 1] << 8)
      : bytes[i];
  }
  return values;
}

function encodeAudioChunk(audio) {
  if (!audio?.samples?.length) return null;
  const samples = audio.samples;
  let silent = true;
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i] !== 0) { silent = false; break; }
  }
  if (silent) return { silent: samples.length };
  const values = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    values[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  }
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < values.length; i += 1) {
    bytes[i * 2] = values[i] & 0xff;
    bytes[i * 2 + 1] = (values[i] >> 8) & 0xff;
  }
  // delta-varint alternative: per-channel first value raw int16,
  // then zigzag varint deltas. chosen only when smaller; both
  // decode to identical int16 values.
  const channels = audio.channels ?? 1;
  const varint = [];
  for (let c = 0; c < channels; c += 1) {
    const first = values[c] ?? 0;
    varint.push(first & 0xff, (first >> 8) & 0xff);
  }
  for (let i = channels; i < values.length; i += 1) {
    let delta = values[i] - values[i - channels];
    delta = delta >= 0 ? delta * 2 : -delta * 2 - 1;
    while (delta >= 0x80) { varint.push((delta & 0x7f) | 0x80); delta >>= 7; }
    varint.push(delta);
  }
  if (varint.length < bytes.length) {
    return { samples: bytesToBase64(Uint8Array.from(varint)), encoding: 'int16-delta-varint', count: values.length };
  }
  return { samples: bytesToBase64(bytes) };
}


function decodeInt16(bytes) {
  const values = new Int16Array(bytes.length / 2);
  for (let i = 0; i < values.length; i += 1) {
    let value = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    if (value >= 0x8000) value -= 0x10000;
    values[i] = value;
  }
  return values;
}

function decodeDeltaVarint(bytes, channels, count) {
  const values = new Int16Array(count);
  let offset = 0;
  for (let c = 0; c < channels && c < count; c += 1) {
    let value = bytes[offset] | (bytes[offset + 1] << 8);
    if (value >= 0x8000) value -= 0x10000;
    values[c] = value;
    offset += 2;
  }
  for (let i = channels; i < count; i += 1) {
    let delta = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[offset];
      offset += 1;
      delta |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    delta = delta % 2 === 0 ? delta / 2 : -(delta + 1) / 2;
    values[i] = values[i - channels] + delta;
  }
  return values;
}

export class FrameDeltaEncoder {
  constructor({ transport = null } = {}) {
    this.transport = transport;
    this.previous = null;
    this.headerSent = false;
    this.keyframeRequested = true;
    this.stats = { frames: 0, keyframes: 0, wireBytes: 0, videoWireBytes: 0, audioWireBytes: 0, changedPixels: 0 };
  }

  requestKeyframe() {
    this.keyframeRequested = true;
  }

  // encode one runtime frame ({quantumIndex, video, audio}).
  // returns the message; also sends it if a transport is attached.
  encode(frame) {
    const { width, height, format, pixels } = frame.video;
    const elemBytes = pixels instanceof Uint16Array ? 2 : 1;
    const messages = [];
    if (!this.headerSent) {
      messages.push({
        type: 'frame-header',
        width,
        height,
        format,
        elemBytes,
        paletteRgb: frame.video.paletteRgb ?? null,
        audio: frame.audio
          ? {
            sampleRate: frame.audio.sampleRate,
            channels: frame.audio.channels,
            encoding: 'int16 | int16-delta-varint (per chunk, smaller wins)',
          }
          : null,
      });
      this.headerSent = true;
    }
    const keyframe = this.keyframeRequested || !this.previous
      || this.previous.length !== pixels.length;
    const spans = [];
    if (keyframe) {
      spans.push([0, packValues(pixels, elemBytes)]);
      this.stats.keyframes += 1;
      this.stats.changedPixels += pixels.length;
    } else {
      let start = -1;
      let lastChanged = -1;
      const flush = () => {
        if (start === -1) return;
        spans.push([start, packValues(pixels.subarray(start, lastChanged + 1), elemBytes)]);
        this.stats.changedPixels += lastChanged + 1 - start;
        start = -1;
      };
      for (let i = 0; i < pixels.length; i += 1) {
        if (pixels[i] !== this.previous[i]) {
          if (start === -1) start = i;
          else if (i - lastChanged > GAP_MERGE + 1) { flush(); start = i; }
          lastChanged = i;
        }
      }
      flush();
    }
    this.previous = elemBytes === 2 ? Uint16Array.from(pixels) : Uint8Array.from(pixels);
    this.keyframeRequested = false;
    const message = {
      type: 'frame-delta',
      quantum: frame.quantumIndex ?? this.stats.frames,
      keyframe,
      spans,
      audio: encodeAudioChunk(frame.audio),
    };
    messages.push(message);
    this.stats.frames += 1;
    for (const entry of messages) {
      const bytes = JSON.stringify(entry).length;
      this.stats.wireBytes += bytes;
      if (entry.type === 'frame-delta') {
        const audioBytes = entry.audio ? JSON.stringify(entry.audio).length : 0;
        this.stats.audioWireBytes += audioBytes;
        this.stats.videoWireBytes += bytes - audioBytes;
      }
      if (this.transport) this.transport.send(entry);
    }
    return messages;
  }
}

// spectator side: reconstructs exact pixels + audio chunks from
// the delta stream. holds no rom, runs no core.
export class FrameDeltaSpectator {
  constructor({ transport = null } = {}) {
    this.header = null;
    this.pixels = null;
    this.quantum = -1;
    this.audioChunks = [];
    this.needsKeyframe = true;
    if (transport) transport.onMessage((message) => this.receive(message));
  }

  receive(message) {
    if (message.type === 'frame-header') {
      this.header = message;
      this.pixels = message.elemBytes === 2
        ? new Uint16Array(message.width * message.height)
        : new Uint8Array(message.width * message.height);
      this.needsKeyframe = true;
      return null;
    }
    if (message.type !== 'frame-delta') return null;
    if (!this.header) {
      throw frameDeltaError('delta-before-header', 'frame delta arrived before frame header');
    }
    if (this.needsKeyframe && !message.keyframe) {
      // gap: refuse to render guessed pixels; caller requests a
      // keyframe from the host.
      return { gap: true, quantum: message.quantum };
    }
    for (const [start, packed] of message.spans) {
      this.pixels.set(unpackValues(packed, this.header.elemBytes), start);
    }
    this.quantum = message.quantum;
    this.needsKeyframe = false;
    let audio = null;
    if (message.audio?.silent) {
      audio = new Float32Array(message.audio.silent);
      this.audioChunks.push(audio);
    } else if (message.audio?.samples) {
      const bytes = base64ToBytes(message.audio.samples);
      const channels = this.header.audio?.channels ?? 1;
      const values = message.audio.encoding === 'int16-delta-varint'
        ? decodeDeltaVarint(bytes, channels, message.audio.count)
        : decodeInt16(bytes);
      audio = new Float32Array(values.length);
      for (let i = 0; i < values.length; i += 1) audio[i] = values[i] / 32767;
      this.audioChunks.push(audio);
    }
    return {
      quantum: message.quantum,
      keyframe: message.keyframe,
      video: {
        width: this.header.width,
        height: this.header.height,
        format: this.header.format,
        paletteRgb: this.header.paletteRgb,
        pixels: this.header.elemBytes === 2
          ? Uint16Array.from(this.pixels)
          : Uint8Array.from(this.pixels),
      },
      audio: audio
        ? { ...this.header.audio, samples: Float32Array.from(audio) }
        : null,
    };
  }
}
