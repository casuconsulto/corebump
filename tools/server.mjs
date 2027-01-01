// optional corebump server: serves the offline bundle plus, only
// when the operator configures a library directory, a hash-keyed
// catalog of roms/zips the operator deposited there.
//
// corebump ships no server roms and this is off by default:
// without COREBUMP_LIBRARY_DIR (or --library-dir) the catalog
// endpoint answers configured:false and no rom bytes are served.
// deposited files are the operator's own; rights in them are the
// operator's responsibility. the frontend fully functions without
// this server (bare html file, drag roms in, offline).
//
// run: COREBUMP_LIBRARY_DIR=/path/to/roms node tools/server.mjs
//      node tools/server.mjs --library-dir /path/to/roms --port 8787

import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_REGISTRY } from '../src/cores.js';
import { descriptorForLibraryName } from '../src/dir-library.js';
import { sha256Hex } from '../src/hash.js';
import { ingestZip, looksLikeZip } from '../src/zip-ingest.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export function serverLibraryConfig(env = process.env, argv = []) {
  let libraryDir = env.COREBUMP_LIBRARY_DIR || null;
  let port = Number(env.COREBUMP_PORT || 8787);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--library-dir') libraryDir = argv[++i] ?? null;
    if (argv[i] === '--port') port = Number(argv[++i]);
  }
  return { libraryDir: libraryDir ? resolve(libraryDir) : null, port };
}

function walkFiles(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walkFiles(full, rel));
    else if (stat.isFile()) out.push({ name, path: rel, full });
  }
  return out;
}

// enumerate deposited roms/zips by descriptor extensions.
// returns catalog entries + refused (named) + bytesByHash.
export async function scanServerLibrary(libraryDir, descriptors = CORE_REGISTRY) {
  const extensions = descriptors.flatMap((d) => d.mediaExtensions);
  const byHash = new Map();
  const bytesByHash = new Map();
  const refused = [];

  function addEntry({ name, path, bytes }) {
    const descriptor = descriptorForLibraryName(descriptors, name);
    if (!descriptor) return;
    const hash = sha256Hex(bytes);
    let status = 'ready';
    let reason = null;
    try {
      descriptor.create().inspectMedia(bytes);
    } catch (error) {
      status = 'refused';
      reason = error.message;
      refused.push({ name, path, coreId: descriptor.id, reason });
    }
    const existing = byHash.get(hash);
    if (existing) {
      if (!existing.paths.includes(path)) existing.paths.push(path);
      return;
    }
    byHash.set(hash, {
      hash, name, paths: [path], coreId: descriptor.id,
      system: descriptor.system, size: bytes.length, status, reason,
    });
    bytesByHash.set(hash, bytes);
  }

  for (const file of walkFiles(libraryDir)) {
    const lower = file.name.toLowerCase();
    const isRom = descriptorForLibraryName(descriptors, file.name) !== null;
    const isZip = lower.endsWith('.zip');
    if (!isRom && !isZip) continue;
    const bytes = new Uint8Array(readFileSync(file.full));
    if (isZip || looksLikeZip(bytes)) {
      try {
        const result = await ingestZip(bytes, extensions);
        if (result.status === 'single') {
          addEntry({ name: result.name, path: `${file.path}!/${result.path}`, bytes: result.bytes });
        } else if (result.status === 'multiple') {
          for (const c of result.candidates) {
            addEntry({ name: c.name, path: `${file.path}!/${c.path}`, bytes: c.bytes });
          }
        } else {
          refused.push({
            name: file.name, path: file.path, coreId: null,
            reason: `no rom in zip (contains ${result.found.length ? result.found.join(', ') : 'nothing'})`,
          });
        }
      } catch (error) {
        refused.push({ name: file.name, path: file.path, coreId: null, reason: error.message });
      }
      continue;
    }
    addEntry({ name: file.name, path: file.path, bytes });
  }
  return {
    entries: [...byHash.values()].sort((a, b) => a.name.localeCompare(b.name)),
    refused,
    bytesByHash,
  };
}

export function createCorebumpServer({ libraryDir = null, bundlePath = join(ROOT, 'dist/corebump.html') } = {}) {
  let scanCache = null;
  async function scan() {
    if (!libraryDir) return null;
    if (!scanCache) scanCache = await scanServerLibrary(libraryDir);
    return scanCache;
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (url.pathname === '/api/library/catalog') {
        const result = await scan();
        const payload = result
          ? { kind: 'corebump.server-library-catalog', version: 1, configured: true, entries: result.entries, refused: result.refused }
          : { kind: 'corebump.server-library-catalog', version: 1, configured: false, entries: [], refused: [] };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
        return;
      }
      if (url.pathname.startsWith('/api/library/rom/')) {
        const hash = url.pathname.slice('/api/library/rom/'.length);
        const result = await scan();
        const bytes = result?.bytesByHash.get(hash);
        const entry = result?.entries.find((e) => e.hash === hash);
        if (!bytes || !entry || entry.status === 'refused') {
          response.writeHead(404, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'server-library-rom-unavailable', hash }));
          return;
        }
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': bytes.length,
          'x-corebump-rom-hash': hash,
        });
        response.end(bytes);
        return;
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        if (existsSync(bundlePath)) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          response.end(readFileSync(bundlePath));
          return;
        }
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('corebump: bundle not built (node tools/bundle.mjs). server library catalog at /api/library/catalog\n');
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'not-found', path: url.pathname }));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { libraryDir, port } = serverLibraryConfig(process.env, process.argv.slice(2));
  const server = createCorebumpServer({ libraryDir });
  server.listen(port, () => {
    console.log(`corebump server on http://localhost:${port}/ library: ${libraryDir ?? 'not configured (catalog empty, no roms served)'}`);
  });
}
