# server library layer

oz, 2027-01-01: people using corebump can provide their own
libraries. there is a library path where you deposit games, and
games load from the server if they are present. corebump ships
none of them; the feature exists honestly because people want it.

framing is the trackist philosophy: the bundled
public-domain/homebrew library is the base layer, and users layer
their own libraries on top. server and local-directory libraries
are layers over bundled, provenance per layer visible
(◆ bundled / ▣ server / ● yours), local wins on hash collision,
shadowed layers named in the entry mark. same layering shape as
the inspection atlas. bundled pack lane is unchanged: public
domain/homebrew ships obviously, with licenses.

## running it

off by default. no directory configured means the catalog
endpoint answers `configured: false`, no rom bytes are served,
and the shell's server layer is absent and labeled.

```sh
COREBUMP_LIBRARY_DIR=/path/to/your/roms node tools/server.mjs
# or
node tools/server.mjs --library-dir /path/to/your/roms --port 8787
```

deposit roms and/or zips in that directory (recursive). the
server enumerates them by core descriptor extensions, routes
game boy images header-first (color-support/mbc5 headers to the
color core regardless of extension, sibling fallback on inspect
refusal, refused entries keep the preferred core's named reason),
hashes them, and serves:

- `GET /` — the offline bundle, if built
- `GET /api/library/catalog` — catalog read from sqlite: unique
  id (hash12), hash, name, paths, core, system, size,
  ready/refused with reason named, metadata. zip entries
  enumerated, path names the archive. duplicates collapse by
  hash with all paths listed.
- `GET /api/library/entry/<id>` — one entry by id (hash12),
  hash prefix, or full hash; 404 named when absent.
- `GET /api/library/rom/<id-or-sha256>` — bytes for a cataloged,
  non-refused entry. anything else 404s.

## sqlite index + rom urls

oz, 2027-01-01: the library index is a sqlite database the
scanner builds from the shelf; every rom gets a unique id a la
trackist and `/play/<hash12>` autoloads it (refresh reloads the
same rom; legacy `/play/<slug>-<hash12>` urls still resolve and
canonicalize to hash12). scanner writes id/hash/paths/system/
core/refused/metadata (`tools/library-db.mjs`, node:sqlite, no
dependency); catalog and rom lookup read the db. db defaults to
`<library-dir>/.corebump-library.db`, relocatable with
`COREBUMP_LIBRARY_DB` / `--library-db`. the incremental scan
cache persists in the db, so a restart serves last-known-good
immediately and reuses unchanged files unread. a read-only shelf
falls back to an in-memory index, named in the catalog payload
(`dbError`), never silent.

clicking a ▣ server entry in the shell library fetches its bytes
into the client core. cores run client-side as always; the
server never executes a game.

## path is configuration, shared across environments

oz, 2027-01-01: the library does not live inside a channel
tree. one deposited shelf can serve every environment; which
environments expose it is routing/config, not where files sit.

canonical instance shape (ec2): shelf at `/srv/corebump/library`
(outside `/srv/dev|preview|prod/...`), one
`corebump-library.service` unit serving the catalog on
localhost, path set by `COREBUMP_LIBRARY_DIR` in the unit with
an optional override file `/etc/corebump/library.env`
(uncomment `COREBUMP_LIBRARY_DIR=...` there and restart the
unit to relocate the shelf; no code or deploy change).
caddy routes `/api/library/*` to that unit per host:
dev and preview hosts expose it; canonical/prod does not
until oz promotes/configures it there — mechanism shared,
exposure per environment is a deliberate config call.

deposit target on the canonical instance:

```sh
scp -P 2222 ./thing.gb oz@44.217.154.1:/srv/corebump/library/
```

recursive scan, subdirectories and zips fine. deposits appear
automatically — no manual refresh, no restart: the server
watches the shelf (debounced fs.watch, periodic fallback
rescan `COREBUMP_LIBRARY_REFRESH_MS`, default 60s) and
rescans incrementally (size+mtime unchanged files reused
unread, `.git` never walked, rom bytes read from disk on
demand, never held in memory). the catalog endpoint answers
immediately from the last-known-good scan with `scannedAt`,
`scanning`, and `refreshError` named, so a slow first scan
never blocks it; the shell re-checks on a timer and
re-renders when the scan timestamp moves.

## rights and custody

corebump ships no server roms, in the repo or the bundle.
deposited files are the operator's own, and rights in them are
the operator's responsibility — deposit only what you may serve.
serving a directory makes its roms downloadable by whoever can
reach the server; that is the operator's call, made by
configuring the path.

the frontend fully functions without this server: bare html
file, drag roms in, local directory import, offline play. the
server layer is an enhancement, never a requirement.
