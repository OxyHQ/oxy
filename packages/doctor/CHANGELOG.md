# Changelog: `@oxy.so/doctor`

## 1.13.2

### Fixed

- `outdated` holds an app on `@oxy.so/services` below 17 to the newest release of its own major, not to npm's `latest`.
  Since 17.0.0 `services` is the Bloom package alone (no JavaScript) and a React or Expo app stays on 15.x until it is
  on Bloom, so `--ci` asked those apps to install 17.x and failed them for "not including 17.4.1" once its window closed
  (website #384, 2026-12-29), while the shared autobump, which already stops at the major, could only open a bump that
  still failed. A 15.x pin must now be the newest stable 15.x, read as autobump reads npm (deprecated releases included; 15.4.0 today),
  inside the usual 14-day window; a pin on 17 or
  later is held to the newest release as before. The finding carries `line` (the major) when it applies. Doctor and
  `.github/scripts/oxy-autobump.mjs` share the threshold (`HELD_BELOW_MAJOR`), and a test fails if they differ.
  `fetchLatestRelease(name, { major })` and `newestOfMajor` are the registry side.

## 1.13.1

### Fixed

- `oxy-queue` never pushes to a pull request that is already in the merge queue: GitHub refuses that push ("protected
  branch hook declined", Bloom #2268) and the run failed after the pre-push hook. At the queued head it now only waits on
  it (exit 0 without `--wait`, the merge with it); at another head it stops before rebasing or pushing, saying so (exit 1).

## 1.13.0

### Added

- `oxy-queue`: ships the commits of a worktree to `main` through the merge queue, the one source every Oxy repository
  runs as its `ship` package script (`"ship": "oxy-queue"`, oxy itself `bash packages/doctor/src/ship.sh`; `bun run ship [--wait|--no-wait]`). It was Bloom's
  `scripts/ship.sh`, copied byte for byte into Mention and oxy and held in sync by a guard; the copies and the guard go.
  It pushes a `ship/…` branch (the pre-push hook runs), opens the pull request with auto-merge on, and once the base's
  required checks pass enqueues it itself (GraphQL `enqueuePullRequest`): auto-merge alone left a pull request with
  its required check green but other checks pending outside the queue for hours. Exit 0 means queued (merged with
  `--wait`); a failed required check or leaving the queue is 1, the timeout 2, GitHub unreadable 3. Transient GitHub
  failures (502/503/504, a CONNECT tunnel or connection error) are retried five times, then fail.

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
