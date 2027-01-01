// zip ingest: roms are commonly distributed as .zip files, so the
// shell accepts a zip wherever it accepts a rom and extracts the
// actual rom inside. no runtime dependency: the container format is
// parsed here (central directory + local headers), stored entries
// are copied, deflated entries go through the platform
// DecompressionStream('deflate-raw') api. fallback story, labeled:
// where DecompressionStream is unavailable, stored entries still
// extract and deflated entries are refused by name
// (zip-deflate-unavailable) instead of failing obscurely.
//
// selection is by extension against the caller's list (the shell
// passes the registered cores' mediaExtensions; no per-system paths
// here). one rom entry loads; several are returned as candidates
// for a picker choice, never a silent guess; none is a named
// refusal listing what the archive actually contains. a zip inside
// a zip is followed exactly one level (labeled in the returned
// path); deeper nesting is refused by name.
//
// safety: nothing is written to a filesystem, so zip-slip has no
// surface. decompression-bomb guards are named caps below, checked
// against central-directory sizes before any extraction, and the
// extracted byte count is verified against the declared size.
// encrypted entries and unsupported methods are refused by name.

export const ZIP_INGEST_LIMITS = {
  maxEntries: 512,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxArchiveBytes: 64 * 1024 * 1024,
};

export class ZipIngestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipIngestError';
    this.code = code;
  }
}

function zipRefuse(code, message) {
  throw new ZipIngestError(code, message);
}

export function looksLikeZip(bytes) {
  return bytes.length >= 4
    && bytes[0] === 0x50 && bytes[1] === 0x4b
    && ((bytes[2] === 0x03 && bytes[3] === 0x04)
      || (bytes[2] === 0x05 && bytes[3] === 0x06)
      || (bytes[2] === 0x07 && bytes[3] === 0x08));
}

function readU16(view, offset) {
  return view.getUint16(offset, true);
}

function readU32(view, offset) {
  return view.getUint32(offset, true);
}

// enumerate the central directory. returns entry records with the
// offsets extraction needs; throws ZipIngestError with a named code
// for anything malformed or over the caps.
export function listZipEntries(bytes, limits = ZIP_INGEST_LIMITS) {
  if (bytes.length > limits.maxArchiveBytes) {
    zipRefuse('zip-too-large', `zip archive is ${bytes.length} bytes, over the ${limits.maxArchiveBytes}-byte cap`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // end of central directory: scan back over the max comment length
  let eocd = -1;
  const scanFloor = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= scanFloor; offset -= 1) {
    if (readU32(view, offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd === -1) {
    zipRefuse('zip-not-a-zip', 'no zip end-of-central-directory record found');
  }
  const diskNumber = readU16(view, eocd + 4);
  const directoryDisk = readU16(view, eocd + 6);
  const entryCount = readU16(view, eocd + 10);
  const directorySize = readU32(view, eocd + 12);
  const directoryOffset = readU32(view, eocd + 16);
  if (diskNumber !== 0 || directoryDisk !== 0) {
    zipRefuse('zip-multi-disk', 'multi-disk zip archives are not supported');
  }
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    zipRefuse('zip64-unsupported', 'zip64 archives are not supported');
  }
  if (entryCount > limits.maxEntries) {
    zipRefuse('zip-too-many-entries', `zip has ${entryCount} entries, over the ${limits.maxEntries}-entry cap`);
  }
  if (directoryOffset + directorySize > bytes.length) {
    zipRefuse('zip-truncated', 'zip central directory extends past the end of the archive');
  }
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let totalBytes = 0;
  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > bytes.length || readU32(view, offset) !== 0x02014b50) {
      zipRefuse('zip-truncated', `zip central directory entry ${index} is malformed`);
    }
    const flags = readU16(view, offset + 8);
    const method = readU16(view, offset + 10);
    const compressedSize = readU32(view, offset + 20);
    const uncompressedSize = readU32(view, offset + 24);
    const nameLength = readU16(view, offset + 28);
    const extraLength = readU16(view, offset + 30);
    const commentLength = readU16(view, offset + 32);
    const localHeaderOffset = readU32(view, offset + 42);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      zipRefuse('zip64-unsupported', 'zip64 archives are not supported');
    }
    const nameStart = offset + 46;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    if (uncompressedSize > limits.maxEntryBytes) {
      zipRefuse('zip-entry-too-large', `zip entry ${name} is ${uncompressedSize} bytes uncompressed, over the ${limits.maxEntryBytes}-byte cap`);
    }
    totalBytes += uncompressedSize;
    if (totalBytes > limits.maxTotalBytes) {
      zipRefuse('zip-total-too-large', `zip entries total over the ${limits.maxTotalBytes}-byte uncompressed cap`);
    }
    entries.push({
      name,
      method,
      flags,
      encrypted: (flags & 0x1) !== 0,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory: name.endsWith('/'),
    });
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(compressed, expectedSize, name) {
  if (typeof DecompressionStream === 'undefined') {
    zipRefuse('zip-deflate-unavailable', `zip entry ${name} is deflated and this browser has no DecompressionStream; extract it manually and drop the rom in`);
  }
  const stream = new Blob([compressed]).stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const chunks = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > expectedSize) {
      await reader.cancel();
      zipRefuse('zip-size-mismatch', `zip entry ${name} inflated past its declared ${expectedSize} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

export async function extractZipEntry(bytes, entry) {
  if (entry.encrypted) {
    zipRefuse('zip-encrypted', `zip entry ${entry.name} is encrypted; encrypted entries are refused`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = entry.localHeaderOffset;
  if (offset + 30 > bytes.length || readU32(view, offset) !== 0x04034b50) {
    zipRefuse('zip-truncated', `zip entry ${entry.name} has a malformed local header`);
  }
  const nameLength = readU16(view, offset + 26);
  const extraLength = readU16(view, offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    zipRefuse('zip-truncated', `zip entry ${entry.name} extends past the end of the archive`);
  }
  const compressed = bytes.subarray(dataStart, dataEnd);
  let extracted;
  if (entry.method === 0) {
    extracted = Uint8Array.from(compressed);
  } else if (entry.method === 8) {
    extracted = await inflateRaw(compressed, entry.uncompressedSize, entry.name);
  } else {
    zipRefuse('zip-method-unsupported', `zip entry ${entry.name} uses compression method ${entry.method}; only stored (0) and deflate (8) are supported`);
  }
  if (extracted.length !== entry.uncompressedSize) {
    zipRefuse('zip-size-mismatch', `zip entry ${entry.name} extracted to ${extracted.length} bytes, declared ${entry.uncompressedSize}`);
  }
  return extracted;
}

function isJunkEntry(name) {
  // macos resource-fork sidecars and directory records are not roms
  // and not worth listing as archive contents.
  return name.startsWith('__MACOSX/') || name.endsWith('/');
}

// ingest one archive level. extensions is the caller's rom extension
// list (with leading dots). returns one of:
//   { status: 'single', name, path, bytes, entries }
//   { status: 'multiple', candidates: [{ name, path, size, bytes }], entries }
//   { status: 'none', found: [names], entries }
// nested archives are followed one level when the outer archive has
// no rom entries; candidates from an inner archive carry the inner
// path prefix so the picker can show where they came from.
export async function ingestZip(bytes, extensions, options = {}) {
  const limits = options.limits ?? ZIP_INGEST_LIMITS;
  const depth = options.depth ?? 0;
  const pathPrefix = options.pathPrefix ?? '';
  const lowerExtensions = extensions.map((extension) => extension.toLowerCase());
  const entries = listZipEntries(bytes, limits);
  const visible = entries.filter((entry) => !isJunkEntry(entry.name));
  const romEntries = visible.filter((entry) => lowerExtensions
    .some((extension) => entry.name.toLowerCase().endsWith(extension)));
  if (romEntries.length > 0) {
    const candidates = [];
    for (const entry of romEntries) {
      candidates.push({
        name: entry.name.split('/').pop(),
        path: pathPrefix + entry.name,
        size: entry.uncompressedSize,
        bytes: await extractZipEntry(bytes, entry),
      });
    }
    if (candidates.length === 1) {
      return { status: 'single', ...candidates[0], entries };
    }
    return { status: 'multiple', candidates, entries };
  }
  const nested = visible.filter((entry) => entry.name.toLowerCase().endsWith('.zip'));
  if (nested.length > 0 && depth >= 1) {
    zipRefuse('zip-nested-too-deep', `zip inside ${pathPrefix || 'the archive'} nests another zip (${nested.map((entry) => entry.name).join(', ')}); only one nesting level is followed`);
  }
  if (nested.length > 0) {
    const merged = { candidates: [], found: [] };
    for (const entry of nested) {
      const innerBytes = await extractZipEntry(bytes, entry);
      const inner = await ingestZip(innerBytes, extensions, {
        limits,
        depth: depth + 1,
        pathPrefix: `${pathPrefix}${entry.name}/`,
      });
      if (inner.status === 'single') merged.candidates.push(inner);
      else if (inner.status === 'multiple') merged.candidates.push(...inner.candidates);
      else merged.found.push(...inner.found);
    }
    if (merged.candidates.length === 1) {
      return { status: 'single', ...merged.candidates[0], entries };
    }
    if (merged.candidates.length > 1) {
      return { status: 'multiple', candidates: merged.candidates, entries };
    }
    return { status: 'none', found: merged.found, entries };
  }
  return {
    status: 'none',
    found: visible.map((entry) => pathPrefix + entry.name),
    entries,
  };
}
