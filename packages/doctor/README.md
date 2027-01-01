# Oxy Doctor

Read-only health checks for JavaScript/TypeScript repositories in the Oxy
ecosystem. Doctor never edits manifests, installs packages, or bypasses a
lockfile; dependency changes remain reviewable commits produced by Renovate or
a developer.

## Usage

```bash
bunx @oxy.so/doctor
bunx @oxy.so/doctor --ci
bunx @oxy.so/doctor --json
bunx @oxy.so/doctor --ci --grace-days=7
```

It checks direct dependencies under the canonical `@oxy.so/*` scope against
npm, fails on duplicate copies of a package in `bun.lock` or `node_modules`
(below), and fails clearly when the lockfile is missing.

It reads the manifests Bun installs from: the root `package.json` and the
workspaces its `workspaces` patterns match. A `catalog:` dependency is checked
where its range lives, the root's `workspaces.catalog` (or `catalogs.<name>`).
A `package.json` outside the workspaces, such as a frozen copy kept as audit
evidence, is not this repository's dependency state and is not read.

A range that doesn't include the newest published `@oxy.so/*` release is a
**warning** for 14 days after that release was published (`--grace-days=N`
changes the window), and an **error** after that. `--ci` exits 1 on errors
only, so publishing a new major never turns every app's CI, and every deploy
gated on it, red at once; each app still has to upgrade inside the window.
For `@oxy.so/services`, a pin below major 17 must include the newest release of
its own major. Pins on 17 and above follow the newest release. This rule
keeps older apps on compatible versions during automatic updates. React and
Expo apps can upgrade deliberately after checking the
[Services peers and native dependencies](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/oxy-sdk-usage.md#expo-and-react).
A missing lockfile is always an error. Operational failures use status 2.
Default mode is informational.

## Shared Biome base and the standard commands

`@oxy.so/doctor/biome` is the Biome base config every OxyHQ repository
extends (`"extends": ["@oxy.so/doctor/biome"]` in its root `biome.json`),
written for `@biomejs/biome` 2.6.11. Objects merge, and a repository's
`files.includes` is appended to the base's list: list only your own negations
(`"!path"`) and never repeat `"**"`, which re-includes what the base excludes
and is a `noBiomeFirstException` error.

The base formats JavaScript, TypeScript, JSON and CSS; Markdown and YAML
formatting are off, and a repository that wants them opts in.

A repository that extends the base is held to the developer-command contract
(oxy `docs/engineering/standards.md`), each drift an error:

- **`standard-scripts`**: the root `package.json` lacks one of `lint`,
  `format`, `typecheck`, `test`, `check`.
- **`bun-pin`**: `packageManager` is not `bun@1.4.5`, or a workflow sets up a
  literal Bun other than that (use `bun-version-file: package.json`).
- **`biome-pin`**: a manifest pins `@biomejs/biome` other than exactly 2.6.11.

A repository that does not extend the base yet gets none of these findings.

## Duplicate copies

Each copy of a module is its own module instance: two `@oxy.so/contracts` are
two schema sets, two `@oxy.so/bloom` two theme contexts (a provider from one
copy is invisible to a consumer of the other), two `react` an invalid-hook
crash, two native modules a build that links one and runs the other. OxyOS's
packager refuses a duplicate module outright.

Doctor reads every copy `bun.lock` installs and who pulls each one (the
workspaces and packages whose dependency resolves to it), and reports:

- **`duplicate-copy`** (error, any package): the newest locked copy satisfies
  every range that pulls a copy, so one would do. Bun reuses an existing copy
  only when it satisfies a range, so after an SDK release moves the hoisted copy
  forward, a dependent's older nested copy stays locked: Dropsea once held
  `@oxy.so/protocol/@oxy.so/contracts@6.8.0` beside the hoisted 6.9.0, though
  protocol's `^6.5.0` accepts 6.9.0. Fix: `bun update -r <pkg>` (`-r` so a
  workspace's own declaration moves too) and commit `bun.lock`.
- **`duplicate-pinned`**: every range accepts one older locked version, but a
  dependent pins below the newest, and Bun resolves the wider ranges to the
  newest, so `bun update` keeps both. An **error** for a single-copy package
  (fix: a release of the pinning dependent, or a root `overrides` entry); a
  **warning** for any other.
- **`duplicate-hoisted`** (error, zod): the Oxy packages agree on one
  version, but each holds its own nested copy because the hoisted copy is a
  version they reject (a workspace or tool still on zod 3). Fix: declare their
  version in the root `package.json`, or move the hoisted copy's users to it.
- **`duplicate-conflict`** (error, single-copy packages): no one version
  satisfies every range. No update can fix it; it names the dependents whose
  ranges reject the version the rest use, and they need a release (or, for a
  workspace, a wider range in its `package.json`).
- **`installed-duplicate`** (error): a single-copy package installed more than
  once under `node_modules` (hoisted, nested, or Bun's isolated `.bun` store,
  by real path) although `bun.lock` names one copy: a stale install, fixed by
  `bun install --frozen-lockfile`. Without `node_modules` only `bun.lock` is
  checked, and the CLI says so.

Single-copy packages: every `@oxy.so/*`, `react`, `react-dom`, `react-native`,
`expo`, `expo-modules-core`, `react-native-reanimated`,
`react-native-gesture-handler`, `react-native-safe-area-context`,
`react-native-screens`, `socket.io-client`, and `zod` among the copies
`@oxy.so/*` packages use (`@oxy.so/contracts` and an app's own
`@oxy.so/*-contracts` build schemas with it; a build tool's private zod may
differ). Copies of an ordinary package forced by incompatible ranges (two
majors of a utility) are normal and not reported. A copy bundled inside its
dependent's tarball is that dependent's own unless the package is single-copy.
A copy installed under an alias (`"@fairwallet/bloom": "npm:@oxy.so/bloom@1.3.0"`)
is its declarer's deliberate, separately named copy: nothing importing the
package's own name resolves to it, so it is not counted.

It also checks that every app (a manifest on `@oxy.so/services` and on `expo`
or `react-native`) declares each REQUIRED native peer of the services it has
installed, an **error** otherwise (`undeclared-native-peer`, with the
`npx expo install …` line). Expo's autolinking skips optional peers and an
undeclared native module installs at whatever version the package manager
picks: an Android release without `expo-crypto` built, then had no CSPRNG and
no sign-in. The check reads the installed `@oxy.so/services` manifest, so run it
after `bun install`; a manifest whose services is not installed is listed as
unverified (`nativePeersUnverified` in `--json`), never passed.

Nothing is autolinked, so no peer is required, in two cases, each listed with its
reason (`nativePeersNotRequired` in `--json`) rather than passed silently:

- **No native project**: no `ios/`, `android/`, `macos/` or `windows/` directory
  and no app config naming a native platform: a web-only target such as a Vite
  site rendering React Native for web. An `app.json` naming no `platforms`, a
  dynamic `app.config.*` and an unreadable `app.json` count as Expo's default,
  iOS and Android, so doubt keeps the check on; `"platforms": ["web"]` alone is
  web-only.
- **Services excluded from autolinking** on every platform the app builds:
  `expo.autolinking.exclude` in its `package.json` (or
  `expo.autolinking.<platform>.exclude`, `apple` covering iOS and macOS), or
  `dependencies["@oxy.so/services"].platforms.<platform>: null` in
  `react-native.config.{js,cjs,mjs,json}` (a JavaScript config is loaded, as the
  React Native CLI does; one that fails to load excludes nothing). Astro's macOS
  app, which uses only services' JavaScript, is the case. A required peer the
  app excludes on every platform is not demanded either.

Use Renovate with a shared organisation preset for grouped, reviewable updates.
Require normal tests and typecheck before merging; never use `latest` ranges or
mutate dependencies during application startup or CI. Renovate proposes
changes; Doctor detects drift and duplicate installations.

## Translation keys

Every translation catalog follows one key convention (oxy
`docs/adr/0055-translation-keys.md`): nested objects of identifier segments
(`compose.toolbar.addImage`), the first segment a namespace, never the English
text and never a flat dotted string, and English as the source.

```bash
bunx oxy-doctor-i18n --ci            # every locales/ directory with an en catalog
bunx oxy-doctor-i18n --root=packages/frontend --json
```

It finds `locales/<lang>.json` (single file) and `locales/<lang>/<namespace>.json`
(per namespace) catalogs. **Errors** (`--ci` exits 1): a key segment that is
text (`text-key`), a dotted key stored flat (`flat-key`), a top-level string in
a single-file catalog (`top-level-string`), a leaf that is neither a string
nor a list of strings (`non-string`), a translation key the source lacks
(`stray-key`), a string where the source has a namespace or the reverse
(`shape-mismatch`). **Warnings**: a missing translation (`missing-translation`,
rendered in English) and a placeholder set that differs from the source
(`placeholder-mismatch`).

## Installable web exports

A workspace whose scripts run `expo export --platform web` (or `-p web`) and
never `oxy-web-pwa` gets a **warning** (`web-not-installable`): with
`web.output: 'single'` Expo ignores `app/+html.tsx`, so a manifest link written
there never reaches the page and browsers will not offer to install the site.
Add the step from `@oxy.so/app-preset` 6.7.0+ right after the export:

```json
"build": "expo export --platform web --output-dir dist && oxy-web-pwa dist"
```

A surface that must not be installable (a sign-in popup, an operator console)
opts out in its `package.json`: `"oxy": { "webInstallable": false }`.

## Web export size budgets

`oxy-doctor-web-budget` checks an Expo web export (`expo export --platform web`)
against the `frontendWeb` budgets of a budgets file, the gate an app's CI runs
after building its frontend:

```bash
bunx oxy-doctor-web-budget                      # packages/frontend/dist, performance-budgets.json
bunx oxy-doctor-web-budget --dist=dist --budgets=budgets.json
```

Every `.js` file counts toward `maxJavaScriptGzipBytes`, on-demand chunks
included, except Bloom's agent-avatar catalogue: its packed payloads, its
motion blobs (a one-module chunk exporting a single track of samples or rows)
and its `catalog/<kind>-<id>` wrapper modules are hundreds of chunks fetched only when
an avatar is drawn, so they have their own line (`maxAvatarCatalogBytes`,
`maxAvatarCatalogGzipBytes`) and the app's lines measure the code it loads.
A catalogue chunk that `index.html` loads fails the check, as does any line the
budgets file leaves unset. A wrapper is recognised only as a chunk holding that
one module; bundled with anything else it stays on the app's lines.
Gzip sizes depend on the runtime's zlib (Bun's come out ~0.7% above Node's on
the same export), so the output names the runtime that measured; the bin runs
under Node, as `bun run` does when Node is installed. Set a budget from a
measurement taken the way CI runs it.

## Expo Android device-session autolinking

After a complete frozen install, run the separate check against the Expo app
root (the current directory by default):

```bash
oxy-doctor-expo-android --project-root=packages/frontend \
  --require-source=SharedDeviceSessionPublish.kt \
  --require-source=SharedDeviceSessionSweep.kt \
  --require-source=OxyDeviceSessionStore.kt
```

The command invokes the app's installed `expo-modules-autolinking` resolver and
requires exactly one Oxy Services entry matching the version resolved by Node
from the app root, and one device-session module from that package's Android
directory. It requires
`OxyDeviceSessionModule.kt` and any repeated `--require-source` filenames.
Choose additional sources according to the Services version and guarantees the
app expects; older releases need not contain newer files. Missing or ambiguous
results and resolver failures exit nonzero. This does not change the existing
Doctor or emulator preflight commands.

The check verifies discovery and source presence in the installed dependency
graph, not source contents, Android compilation, native binary distribution,
or device runtime behavior. It cannot exclude additional installed copies or
prove which copy Metro resolves from nested importers. Run it in a complete
install; a partial install cannot establish that the full app graph is correct.

## Android emulator preflight

`oxy-emulator-preflight --serial emulator-5554` checks that the explicitly
selected serial occurs exactly once as an online device in `adb devices -l`,
then asks its emulator console for the AVD name. It prints only the serial on
success and exits nonzero on invalid input, offline or ambiguous devices, an
unavailable ADB, or a missing AVD response. It never starts an emulator or runs
shell, installation, clearing, or uninstallation commands on a device.

The caller must carry the returned serial into every subsequent command, for
example using `adb -s "$serial" ...`; never rely on ADB's default selection.
Run the preflight immediately before the operation and fail on errors. This is a
read-only selection check, not an atomic device lock: devices can disconnect or
change between commands. It does not prove the AVD is disposable, has no user
data, or is isolated from production networks. Those are separate prerequisites
for an isolated mobile test.

## The pinned Bun for git hooks

`oxy-pinned-bun [repo-root]` prints a directory whose `bun` and `bunx` are
exactly the Bun the repository pins: the root `package.json` `packageManager`
(`bun@x.y.z`), or `.bun-version` where a repository uses that (both, and
different, is an error: the pin is one source, the one CI reads with
`bun-version-file: package.json`). Every OxyHQ hook puts it first on PATH, so
the checks, and every `bun` they start, run under the pin and never under the
machine's global Bun:

```sh
root=$(git rev-parse --show-toplevel)
bin=$(node "$root/node_modules/@oxy.so/doctor/src/pinned-bun.mjs" "$root") || exit 1
PATH="$bin:$PATH"; export PATH
exec "$bin/bun" "$root/scripts/pre-push.mjs" "$@"
```

It takes, in order: the `bun` first on PATH when it already is the pinned
version; the cache, `$XDG_CACHE_HOME/oxy/bun/<version>-<platform>/bin`
(`~/.cache` by default); or a download of `@oven/bun-<platform>@<version>` from
the npm registry, checked against the registry's sha512 integrity and
`bun --version` before it enters the cache. Offline with an empty cache it
exits 1 with the exact command that fills the cache; it never falls back to
another version. This is the one thing Doctor writes, and it writes only to
that cache, never to the repository.

## oxy-queue: ship a change through the merge queue

Every Oxy repository ships to `main` through its merge queue with one command, never a copy of a script:

```bash
bun run ship                 # push ship/<sha>-<title>, open the pull request, enqueue it once the required checks pass
bun run ship --wait          # … and wait until it is merged (exit 0) or dropped (exit 1)
bun run ship --no-wait       # only open it with auto-merge on
```

A repository declares `"ship": "oxy-queue"` in its root `package.json` and depends on `@oxy.so/doctor`. The full
behaviour, exit codes and retries are in the script's header (`src/ship.sh`, `bun run ship --help`). A pull request already in the
queue is never pushed to: at the same head the run waits on it, at another it stops and says so.
