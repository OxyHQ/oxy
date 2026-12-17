# Changelog: `@oxy.so/doctor`

## 1.12.0

### Added

- `oxy-pinned-bun` (and `@oxy.so/doctor/pinned-bun`): the Bun a repository pins
  in `packageManager` (or `.bun-version`), for its git hooks. It prints a
  directory whose `bun` and `bunx` are exactly that version: the `bun` on PATH
  when it already is, else a cached copy, else one fetched from the npm registry
  (`@oven/bun-<platform>`, checked against its sha512 integrity). Offline with an
  empty cache it fails with the command that fills the cache, and it never falls
  back to another version. A hook that ran under the global Bun regenerated
  oxy's bun.lock with 1.4.5 instead of the pinned 1.4.3 and failed every push.

## 1.11.1

### Changed

- The Biome base no longer formats Markdown or YAML. Biome 2.6 formats both by
  default, and most repositories came from 2.5, which formatted neither: the
  bump rewrote workflows, moved YAML comments, re-aligned `AGENTS.md` tables
  and touched issue-template front matter, which tests and gates in several
  repositories read as text. A repository that formats them opts in, for
  example `"yaml": { "formatter": { "enabled": true, "quoteStyle": "single" } }`.

## 1.11.0

### Added

- `@oxy.so/doctor/biome`, the shared Biome base config (Biome 2.6.11) every
  OxyHQ repository extends, adding only its own exceptions.
- The developer-command contract for repositories that extend it: the five
  root scripts (`lint`, `format`, `typecheck`, `test`, `check`), Bun pinned to
  1.4.5 in `packageManager` and CI, and `@biomejs/biome` pinned to 2.6.11.
  Drift is an error (`standard-scripts`, `bun-pin`, `biome-pin`); a repository
  that does not extend the base yet is not judged.

## 1.10.1

### Fixed

- `oxy-doctor-web-budget` counts Bloom 23's agent-avatar motion blobs as
  catalogue payloads again (#2323). It recognised a payload only in the packed
  asset form (`exports = { encoding: "json", data: "..." }`); Bloom 23's shared
  motion blobs (`agent-avatar/vector-assets/blobs/`, about 850 lazy chunks)
  export one track as an object literal (`{ matrix: { samples: … } }`,
  `{ points: { rows: … } }`, `{ translation: { samples: … } }`), so ~5.6 MB of
  catalogue counted as app JS and every app on Bloom 23 failed its
  `maxJavaScriptGzipBytes` budget (Allo measured 9.36 MB against 3.61 MB; 3.83
  MB with the catalogue split out). A one-module chunk exporting a single track
  of samples or rows is now a payload; any other object stays on the app's
  lines.
