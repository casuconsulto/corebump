#!/usr/bin/env node
// local atlas runner: user-side process holding the rom.
//
//   node tools/atlas-runner.mjs --rom <path> --core <core-id> [--save <path>] [--port n] [--token t]
//
// prints the pairing token and rom hash pin; an llm client opens a
// session with core id + hash, sends suites/scripts/labels, and
// receives observations/verdicts/evidence/maps. rom bytes never
// leave this process. transports: http POST /message and websocket
// text frames carrying the same json protocol. binds 127.0.0.1
// only; every request needs the pairing token header
// (x-corebump-pairing), ws via ?token= or the same header.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { AtlasRunner } from '../src/runner-bridge.js';

function tokenMatches(given, expected) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(text);
}

// minimal rfc6455 text-frame websocket: handshake, masked client
// frames (incl. fragmentation), ping/pong, close. no extensions.
function wsAcceptKey(key) {
  return createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
}

function wsEncodeText(text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

function attachWebSocket(socket, onText) {
  let buffer = Buffer.alloc(0);
  let fragments = [];
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < offset + 2) return;
        length = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buffer.length < offset + 8) return;
        length = Number(buffer.readBigUInt64BE(offset));
        offset += 8;
      }
      let mask = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      let payload = Buffer.from(buffer.subarray(offset, offset + length));
      buffer = buffer.subarray(offset + length);
      if (mask) {
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      }
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode === 0x9) { // ping -> pong
        const pong = Buffer.concat([Buffer.from([0x8a, payload.length]), payload]);
        socket.write(pong);
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          const reply = onText(text);
          if (reply !== null) socket.write(wsEncodeText(reply));
        }
      }
    }
  });
}

export function createRunnerServer({ runner, token }) {
  const handleText = (text) => {
    try {
      const message = JSON.parse(text);
      return JSON.stringify(runner.handle(message));
    } catch (error) {
      return JSON.stringify({ type: 'error', code: error.code ?? 'runner-error', message: error.message });
    }
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/health') {
      // identity only: core + hash pin, no session, no bytes.
      sendJson(response, 200, { ok: true, coreId: runner.coreId, romHash: runner.romHash });
      return;
    }
    if (!tokenMatches(request.headers['x-corebump-pairing'], token)) {
      sendJson(response, 401, { type: 'error', code: 'pairing-required', message: 'x-corebump-pairing token required' });
      return;
    }
    if (request.method !== 'POST' || url.pathname !== '/message') {
      sendJson(response, 404, { type: 'error', code: 'not-found', message: 'POST /message is the protocol endpoint' });
      return;
    }
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const reply = handleText(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(reply);
    });
  });

  server.on('upgrade', (request, socket) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const given = request.headers['x-corebump-pairing'] ?? url.searchParams.get('token');
    if (url.pathname !== '/ws' || !tokenMatches(given, token) || !request.headers['sec-websocket-key']) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${wsAcceptKey(request.headers['sec-websocket-key'])}\r\n\r\n`,
    );
    attachWebSocket(socket, handleText);
  });

  return server;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.rom || !args.core) {
    console.error('usage: node tools/atlas-runner.mjs --rom <path> --core <core-id> [--save <path>] [--port n] [--token t]');
    process.exit(2);
  }
  const romBytes = readFileSync(args.rom);
  const persistentBytes = args.save ? readFileSync(args.save) : undefined;
  const runner = new AtlasRunner({ coreId: args.core, romBytes, persistentBytes });
  const token = args.token ?? randomBytes(18).toString('base64url');
  const port = Number(args.port ?? 0);
  const server = createRunnerServer({ runner, token });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    console.log(JSON.stringify({
      kind: 'corebump.atlas-runner',
      url: `http://127.0.0.1:${address.port}/message`,
      ws: `ws://127.0.0.1:${address.port}/ws`,
      coreId: runner.coreId,
      romHash: runner.romHash,
      pairingToken: token,
      custody: 'rom/save bytes stay in this process; give the client the hash pin + token, never the rom',
    }, null, 2));
  });
}
