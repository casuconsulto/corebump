// local directory library import (oz steering 2027-01-01, from the
// shell mockups): point corebump at a local directory and fill the
// library from it instead of adding roms one at a time.
//
// custody decision, documented: imported entries are hash-keyed
// metadata + path references by default. rom bytes are NOT copied
// into local storage unless the user explicitly checks "store rom
// bytes in this browser" (labeled in the shell); default entries
// load from the in-session file objects, and after a reopen they
// are reference-only until the directory is picked again. that
// keeps a romset from silently duplicating itself into browser
// storage, and offline acceptance (drag in, play, save, reopen,
// resume) does not depend on this feature.
//
// scanning is chunked and cancellable: the scan yields to the
// event loop between chunks so picker scroll and input never wait
// on it. duplicates collapse by sha-256 hash with every path
// listed. rom-extension files the owning core refuses (mapper,
// header) stay in the library as refused entries with the reason
// named, never silently dropped. zip files inside the directory
// are enumerated through zip ingest; each rom inside becomes an
// entry whose path names the archive.

import { base64ToBytes, bytesToBase64, sha256Hex } from './hash.js';
import { ingestZip, looksLikeZip } from './zip-ingest.js';

export const DIR_LIBRARY_STORAGE_KEY = 'corebump.library.v1';
export const LIBRARY_VIEWS = ['poster', 'catalog', 'shelf'];

function dirLibraryYield() {
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

export function descriptorForLibraryName(descriptors, name) {
  const lower = String(name ?? '').toLowerCase();
  return descriptors.find(
    (descriptor) => descriptor.mediaExtensions.some(
      (extension) => lower.endsWith(extension.toLowerCase()),
    ),
  ) ?? null;
}

// scan file-likes ({ name, path?, size?, arrayBuffer() }) into
// library entries. options: descriptors (required, core descriptor
// data), route(name, bytes, descriptors) optional header routing
// returning a descriptor or { descriptor, reason } (a reason keeps
// the entry refused under the preferred core with that named
// reason; without route, routing is by extension), inspect(bytes,
// descriptor) optional header check that throws named refusals,
// onProgress({scanned,total,found,refused}), signal ({aborted} or
// AbortSignal), chunkSize, yieldControl.
export async function scanDirectoryFiles(files, options = {}) {
  const descriptors = options.descriptors ?? [];
  const extensions = descriptors.flatMap((descriptor) => descriptor.mediaExtensions);
  const chunkSize = options.chunkSize ?? 8;
  const yieldControl = options.yieldControl ?? dirLibraryYield;
  const byHash = new Map();
  const bytesByHash = new Map();
  const refused = [];
  let scanned = 0;
  let skipped = 0;
  let cancelled = false;

  function addEntry({ name, path, bytes }) {
    const extensionDescriptor = descriptorForLibraryName(descriptors, name);
    if (extensionDescriptor === null) {
      skipped += 1;
      return;
    }
    const routed = options.route ? options.route(name, bytes, descriptors) : null;
    const descriptor = routed?.descriptor ?? routed ?? extensionDescriptor;
    const hash = sha256Hex(bytes);
    let status = 'ready';
    let reason = null;
    if (routed?.reason) {
      status = 'refused';
      reason = routed.reason;
      refused.push({ name, path, coreId: descriptor.id, reason });
    } else if (options.inspect && !routed?.inspected) {
      try {
        options.inspect(bytes, descriptor);
      } catch (error) {
        status = 'refused';
        reason = error.message;
        refused.push({ name, path, coreId: descriptor.id, reason });
      }
    }
    const existing = byHash.get(hash);
    if (existing) {
      if (!existing.paths.includes(path)) existing.paths.push(path);
      return;
    }
    byHash.set(hash, {
      hash,
      name,
      paths: [path],
      coreId: descriptor.id,
      system: descriptor.system,
      size: bytes.length,
      status,
      reason,
      source: 'directory',
      custody: 'reference',
    });
    bytesByHash.set(hash, bytes);
  }

  for (let start = 0; start < files.length; start += chunkSize) {
    if (options.signal?.aborted) {
      cancelled = true;
      break;
    }
    const chunk = files.slice(start, start + chunkSize);
    for (const file of chunk) {
      scanned += 1;
      const path = file.path ?? file.webkitRelativePath ?? file.name;
      const lower = String(file.name ?? '').toLowerCase();
      const isRom = descriptorForLibraryName(descriptors, file.name) !== null;
      const isZip = lower.endsWith('.zip');
      if (!isRom && !isZip) {
        skipped += 1;
        continue;
      }
      let bytes;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch (error) {
        refused.push({ name: file.name, path, coreId: null, reason: `unreadable: ${error.message}` });
        continue;
      }
      if (isZip || looksLikeZip(bytes)) {
        try {
          const result = await ingestZip(bytes, extensions);
          if (result.status === 'single') {
            addEntry({ name: result.name, path: `${path}!/${result.path}`, bytes: result.bytes });
          } else if (result.status === 'multiple') {
            for (const candidate of result.candidates) {
              addEntry({ name: candidate.name, path: `${path}!/${candidate.path}`, bytes: candidate.bytes });
            }
          } else {
            refused.push({
              name: file.name, path, coreId: null,
              reason: `no rom in zip (contains ${result.found.length ? result.found.join(', ') : 'nothing'})`,
            });
          }
        } catch (error) {
          refused.push({ name: file.name, path, coreId: null, reason: error.message });
        }
        continue;
      }
      addEntry({ name: file.name, path, bytes });
    }
    options.onProgress?.({
      scanned, total: files.length, found: byHash.size, refused: refused.length, skipped,
    });
    if (start + chunkSize < files.length) await yieldControl();
  }

  return {
    entries: [...byHash.values()].sort((a, b) => a.name.localeCompare(b.name)),
    bytesByHash,
    refused,
    scanned,
    skipped,
    cancelled,
  };
}

// recursive walk of a File System Access directory handle.
// returns file-likes with paths relative to the picked root.
// chunked + cancellable like the scan; progress counts files seen.
export async function collectDirectoryHandleFiles(handle, options = {}) {
  const files = [];
  const yieldControl = options.yieldControl ?? dirLibraryYield;
  let seen = 0;
  async function walk(directory, prefix) {
    for await (const entry of directory.values()) {
      if (options.signal?.aborted) return;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        await walk(entry, path);
      } else if (entry.kind === 'file') {
        const file = await entry.getFile();
        files.push({
          name: entry.name,
          path,
          size: file.size,
          arrayBuffer: () => file.arrayBuffer(),
        });
        seen += 1;
        if (seen % 64 === 0) {
          options.onProgress?.({ scanned: seen, total: null, found: files.length, refused: 0 });
          await yieldControl();
        }
      }
    }
  }
  await walk(handle, '');
  return { files, cancelled: Boolean(options.signal?.aborted) };
}

// webkitdirectory fallback: a FileList whose files carry
// webkitRelativePath. labeled fallback in the shell because it
// re-picks every time and cannot re-read after reopen.
export function filesFromWebkitDirectory(fileList) {
  return [...fileList].map((file) => ({
    name: file.name,
    path: file.webkitRelativePath || file.name,
    size: file.size,
    arrayBuffer: () => file.arrayBuffer(),
  }));
}

export function directoryPickerAvailable(host = globalThis) {
  return typeof host.showDirectoryPicker === 'function';
}

// merge scanned entries into existing library entries: same hash
// collapses, paths union, ready beats refused (a later core may
// accept what an earlier refused), custody upgrades only.
export function mergeLibraryEntries(existing, incoming) {
  const byHash = new Map(existing.map((entry) => [entry.hash, { ...entry, paths: [...entry.paths] }]));
  for (const entry of incoming) {
    const current = byHash.get(entry.hash);
    if (!current) {
      byHash.set(entry.hash, { ...entry, paths: [...entry.paths] });
      continue;
    }
    for (const path of entry.paths) {
      if (!current.paths.includes(path)) current.paths.push(path);
    }
    if (current.status === 'refused' && entry.status === 'ready') {
      current.status = 'ready';
      current.reason = null;
    }
    if (entry.custody === 'stored') current.custody = 'stored';
  }
  return [...byHash.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// persistence: metadata always; rom bytes only when storeBytes is
// explicitly true (user choice, labeled in shell). reference
// entries persist paths so the library shape survives reopen even
// though loading needs a re-pick.
export function saveLibraryToStorage(storage, entries, { storeBytes = false, bytesByHash = new Map() } = {}) {
  const record = {
    version: 1,
    entries: entries.map((entry) => ({
      ...entry,
      custody: storeBytes && bytesByHash.has(entry.hash) ? 'stored' : 'reference',
      ...(storeBytes && bytesByHash.has(entry.hash)
        ? { bytesBase64: bytesToBase64(bytesByHash.get(entry.hash)) }
        : {}),
    })),
  };
  storage.setItem(DIR_LIBRARY_STORAGE_KEY, JSON.stringify(record));
  return record;
}

export function loadLibraryFromStorage(storage) {
  const text = storage?.getItem(DIR_LIBRARY_STORAGE_KEY);
  if (!text) return { entries: [], bytesByHash: new Map() };
  const record = JSON.parse(text);
  if (record.version !== 1 || !Array.isArray(record.entries)) {
    throw new Error('saved library record is malformed');
  }
  const bytesByHash = new Map();
  const entries = record.entries.map((entry) => {
    const { bytesBase64, ...metadata } = entry;
    if (bytesBase64) bytesByHash.set(entry.hash, base64ToBytes(bytesBase64));
    return metadata;
  });
  return { entries, bytesByHash };
}

// library views steering (oz 2027-01-01): all three mockup views
// kept (poster grid default, dense catalog, spine shelf), sectioned
// by system, one system at a time, scroll through systems —
// retroarch-style segregation: roms for one core are not browsed
// from another. grouping is data; shell renders.
export function groupLibraryBySystem(entries, descriptors) {
  return descriptors
    .map((descriptor) => ({
      coreId: descriptor.id,
      system: descriptor.system,
      entries: entries
        .filter((entry) => entry.coreId === descriptor.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.entries.length > 0);
}
