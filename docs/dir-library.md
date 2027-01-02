# local directory library

oz steering 2027-01-01, from the shell mockups: point corebump at a
local directory and fill the library from it instead of adding roms
one at a time. library views: all three mockup views kept — poster
grid (default), dense catalog, spine shelf — sectioned by system,
one system at a time, scroll through systems, retroarch-style
segregation per core.

## how it works

- **import**: File System Access `showDirectoryPicker` where
  available; otherwise a `webkitdirectory` folder input, labeled
  fallback in the shell (re-pick each time, cannot re-read after
  reopen).
- **scan**: recursive, chunked, cancellable, progress shown; the
  scan yields between chunks so picker scroll and input never wait
  on it. rom entries match core descriptor `mediaExtensions` and
  route header-first for the game boy family (color-support/mbc5
  headers to the color core regardless of extension, sibling
  fallback on inspect refusal; `options.route` from the shell);
  zip files inside the directory are enumerated through zip ingest and
  each rom inside becomes an entry whose path names the archive
  (`pack.zip!/inner/game.gb`).
- **duplicates**: collapse by sha-256 hash, every path listed.
- **refused**: rom-extension files both sibling cores refuse at
  header inspection (mapper, format) stay in the library as refused
  entries under the preferred core with its named reason, marked
  ✕ in every view (shape +
  label, never color alone). non-rom files are counted as skipped.
- **views**: poster grid default; catalog rows show size, paths,
  refusal reasons; shelf is spine labels. system tabs switch the
  one visible system; bundled (◆) and yours (●) are marked.

## custody decision

imported entries are hash-keyed metadata + path references by
default. rom bytes are **not** copied into local storage unless the
user explicitly checks "store rom bytes in this browser" (labeled
in the shell). reference entries load from the in-session file
objects; after a reopen the library shape survives but loading a
reference entry asks for a re-pick. this keeps a romset from
silently duplicating itself into browser storage. offline
acceptance (drag in, play, save, reopen, resume) does not depend
on this feature and is unchanged.

## limits

- directory handles are not persisted (local storage cannot hold
  them); reference entries need a re-pick after reopen.
- header inspection is the owning core's `inspectMedia`; deeper
  static analysis is the analyzer panel's job.
- stored-bytes mode is bounded by browser local-storage quota;
  save failure is reported, import still works for the session.
