# zip ingest

roms are commonly distributed as `.zip` files, so the shell accepts a
zip wherever it accepts a rom: drag/drop and the file picker both
route through `loadFileBytes`, which opens archives (by `.zip` name
or zip magic bytes) and extracts the actual rom inside.

- no runtime dependency. `src/zip-ingest.js` parses the container
  (central directory + local headers); stored entries are copied,
  deflated entries use the platform `DecompressionStream('deflate-raw')`.
  fallback, labeled: where `DecompressionStream` is unavailable,
  stored entries still extract and deflated entries are refused by
  name (`zip-deflate-unavailable`).
- selection is by extension against the registered cores'
  `mediaExtensions` — descriptor data, no per-system shell paths.
  a future core's extensions work in zips the day its descriptor lands.
- one rom entry loads. several surface in a picker in the shell;
  the shell never silently guesses. none is a refusal listing what
  the archive actually contains.
- a zip inside a zip is followed exactly one level, with the inner
  path shown (`inner.zip/game.gb`); deeper nesting is refused by
  name (`zip-nested-too-deep`).
- `__MACOSX/` resource-fork sidecars and directory records are ignored.

safety: nothing is written to a filesystem, so zip-slip has no
surface. decompression-bomb guards are named caps checked against
central-directory sizes before extraction, with extracted size
verified after: 512 entries, 32 MiB per entry, 64 MiB total
uncompressed, 64 MiB archive. encrypted entries, unsupported
compression methods (only stored 0 and deflate 8), multi-disk, and
zip64 archives are refused by name.

tests: `tests/zip-ingest.test.mjs` generates fixture zips in-repo
(stored, deflated, multi-rom, no-rom, nested, oversized, encrypted)
and proves a zipped fixture loads headless hash-identical to the
bare rom. the offline bundle carries the module; no external
reference is introduced.
