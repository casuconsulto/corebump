// rom urls (oz 2027-01-01): every library rom has an individual
// id, loading navigates to /play/<id>, pasting that url autoloads
// the rom, refresh reloads the same rom. id = hash12 (oz: "you
// could have just done the hash12"); the server library assigns
// the same id in sqlite. old slug-hash12 urls still parse and
// canonicalize to /play/<hash12> on load.

export function romSlug(name) {
  const base = String(name ?? 'rom').split(/[\\/]/).pop()
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return base || 'rom';
}

export function romUrlId(hash) {
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) {
    throw new Error(`rom-url-bad-hash: ${hash}`);
  }
  return hash.slice(0, 12);
}

export function romPlayPath(hash) {
  return `/play/${romUrlId(hash)}`;
}

// parse /play/<hash12> (canonical) or legacy /play/<slug>-<hash12>.
// returns { id, hashPrefix, canonical } or null when not a play path.
export function parseRomPlayPath(pathname) {
  const match = /^\/play\/([a-z0-9][a-z0-9-]*)$/.exec(String(pathname ?? ''));
  if (!match) return null;
  const id = match[1];
  const hashPrefix = /([0-9a-f]{12})$/.exec(id)?.[1] ?? null;
  return { id, hashPrefix, canonical: hashPrefix !== null && id === hashPrefix };
}

// resolve a parsed id against library entries (hash-keyed; server
// entries also carry their sqlite id). exact id/hash-prefix match
// wins; ambiguous prefix refuses named.
export function resolveRomUrlId(parsed, entries) {
  if (!parsed?.hashPrefix) {
    return { entry: null, reason: `rom-url-malformed: /play/${parsed?.id ?? ''} carries no hash id` };
  }
  const matches = entries.filter(
    (entry) => entry.id === parsed.id || entry.hash?.startsWith(parsed.hashPrefix),
  );
  if (matches.length === 0) {
    return { entry: null, reason: `rom-url-not-found: no library rom with id ${parsed.id} on this host/browser` };
  }
  if (matches.length > 1) {
    return { entry: null, reason: `rom-url-ambiguous: id ${parsed.id} matches ${matches.length} roms` };
  }
  return { entry: matches[0], reason: null };
}
