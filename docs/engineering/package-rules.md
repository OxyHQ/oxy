# Package rules: boundaries, builds and the runtime traps

> Moved out of `AGENTS.md` unchanged — the compressed rules stay there, this is
> the evidence behind each one.

## Package boundaries

- **@oxy.so/contracts** must never import `react`, `react-native`, or `expo-*`. Only `zod` allowed. Platform-agnostic — both server and client import from it directly.
- **@oxy.so/core** must never import `react`, `react-native`, or `expo-*`. Dynamic imports (`await import(...)`) for optional RN modules are allowed.
- **@oxy.so/services** does NOT re-export from `@oxy.so/core` or `@oxy.so/contracts`. Consumers import core types directly from `@oxy.so/core` and API contract types directly from `@oxy.so/contracts`.
- **A module that names an OPTIONAL peer must never be reachable from the root barrel — give it its own export subpath.** `tsc` resolves the specifier of an `import()` even when the call is lazy and wrapped in try/catch, so a barrel re-export drags the specifier into EVERY consumer's type graph and turns an optional peer into a hard install requirement (`TS2307`, plus `TS7006` cascades where parameters lose contextual typing). This is resolver-asymmetric and therefore easy to ship unnoticed: web/Vite consumers resolve the package through `lib/**/*.d.ts` and `skipLibCheck: true` hides it, while Metro/RN consumers resolve the `react-native` condition (published `src/`) and fail. Metro resolves a DYNAMIC `import()` or `require()` at build time just like a static import; it bundles without the package only when the call is a direct statement of a `try` block, the one shape Metro marks OPTIONAL (`isOptionalDependency`; one block of nesting inside the `try` loses it). `clipboard.native.ts` once awaited `import('expo-clipboard')` outside any `try`, and every Android/iOS bundle of an app without `expo-clipboard` failed; `packages/services/__tests__/packaging/optionalPeerLoads.test.ts` now holds every optional-peer load to the `try` shape. The push adapter is the worked example: `@oxy.so/services/notifications` (`packages/services/src/notifications/deviceNotifications.ts`), kept out of the barrel by `packages/services/__tests__/notifications/barrelIsolation.test.ts`, which walks the real module graph. Do NOT "fix" this class with an ambient `declare module 'expo-x'` in `src/types/` reached via `/// <reference path>`: an ambient declaration SHADOWS the real package for the whole consumer program, so an app that DID install the module silently loses its real types. (The existing `src/types/expo-*.d.ts` stubs are safe only because nothing `/// <reference>`s them into a consumer's program — they serve this package's own build.)
- **@oxy.so/api** imports schemas directly from `@oxy.so/contracts`. Server auth helpers come from `@oxy.so/core/server` only; do NOT route contracts through `@oxy.so/core` re-exports.

## Peer ranges

> Moved out of `AGENTS.md` unchanged.

**Every peer range on a THIRD-PARTY package that ships breaking majors needs an UPPER bound. The first-party `@oxy.so/bloom`, `@oxy.so/services` and `@gemies/sdk` peers are deliberately open-ended (`>=`) by decision: Oxy apps always run the latest, and a capped range turned every new release into a peer conflict until a republish. The cost is the failure described next, so a breaking release is caught by running the suite against the latest peer, not by a cap.** `"*"` and a bare `">=x"` let a consumer's install silently resolve a major the package cannot work with, with no warning from bun at all — the only thing that catches it is `tsc` reaching into `node_modules`, which it does only because the `react-native` condition points at published `src/`, so an app whose typecheck skips `node_modules` gets a green build and a white screen. Raise a floor only to a version MEASURED to be the first that works (bisect the published tarballs), and re-raise it in the same commit as the code that requires it.

`@oxy.so/services`' framework FLOORS are the Expo SDK 58 stack (React Native 0.88, React 19.3, react-native-web 0.21; react-native-macos 0.83 for Astro): Expo SDK 58 is the first SDK that ships what Bloom 23 needs (react-native-reanimated 4.6+, react-native-gesture-handler 3.3+), and react-native-macos 0.83 is both its latest release and the oldest React Native that reanimated 4.6 supports. Astro's macOS target stays on Services 14 until react-native-macos 0.87 or later exists: Expo SDK 58 needs React Native 0.87 entry points (`react-native/unstable-internals-do-not-use`, `react-native/asset-registry`) that react-native-macos 0.83 does not ship, so a macOS app cannot bundle the Expo 58 stack; the compat check renders as macOS under Jest but has no macOS Metro bundle step, which comes back with react-native-macos 0.87. They are measured, not remembered: `packages/services/compat/expo-58` (`bun run check:compat-expo-58`, a step of `packages-apps`) installs that stack from its own frozen lockfile in a directory OUTSIDE the checkout, unpacks the packed workspace packages into it, and fails if any peer refuses the stack, if services' `src/` does not typecheck against its types, if `<OxyProvider>` does not mount and settle on iOS, web and macOS, or if Metro cannot bundle it for iOS (Hermes) and macOS. Lowering a floor means moving that fixture to the new floor first; a package that throws on import under react-native-macos is imported only behind a `.macos` fork (`__tests__/packaging/macosBoundary.test.ts`).

## Native peers

**Every native module that `@oxy.so/services`, `@oxy.so/core` or `@oxy.so/protocol` needs on iOS/Android for a core flow (sign-in, session, crypto, storage) is a REQUIRED (non-optional) peer of `@oxy.so/services`, and every app lists it itself (`npx expo install …`).** Expo SDK 58's autolinking (`expo-modules-autolinking` `build/dependencies/resolution.js`) walks dependencies, the root's devDependencies and NON-optional peers only, so a native module that only an optional peer names is never linked unless the app names it. `expo-crypto` was that module: optional in core and protocol, absent from services, and Allo's Android release died with `Cannot find native module 'ExpoCrypto'` (no CSPRNG, and "Sign in with Oxy" failed at `generateChallenge()`), while the JavaScript sat in node_modules. Core and protocol keep `expo-crypto`, `expo-secure-store`, `expo-modules-core` and AsyncStorage OPTIONAL because they also run in Node, servers, browsers and Bloom apps, where a required peer would install an Expo native module into every backend (`expo-modules-core` was required in protocol until 1.11.2 and brought React Native and Metro into every Bloom app through its own required `react-native` peer; every protocol peer is optional now, `optionalNativePeers.test.ts`); services is the React Native package every app depends on, so it carries the obligation. A native module stays an optional peer only when the SDK degrades without it (haptics, pickers, clipboard, push on its subpath, third-party OAuth's in-app browser), recorded with that path in `packages/services/__tests__/packaging/requiredNativePeers.test.ts`, which reads every runtime load in all three packages and fails on a native module nobody classified. `oxy-doctor --ci` fails an app missing one, and the `create-oxy-app` frontend template declares them all.

## ESM builds

Both `@oxy.so/core` and `@oxy.so/contracts` ship dual CJS + ESM builds. The ESM build **must not contain `require()` calls** — Vite and other ESM-only bundlers will crash.

- **Never** use `require()` in `packages/core/` or `packages/contracts/` source code
- Use `import ... from` for static imports (JSON files, modules)
- Use `await import(moduleName)` for optional/platform-specific modules (e.g. expo-crypto)
- Guard any unavoidable `require()` with `typeof require !== 'undefined'`
- For platform-specific crypto: use `isReactNative()` → expo-crypto, `isNodeJS()` → node crypto, else → Web Crypto API

## Ambient shims

**Never hand-write a `declare module '<pkg>'` for a package that ships types or has an `@types/<pkg>`.** An ambient module declaration SHADOWS the resolved types for every program that includes the declaring file — and `packages/core/tsconfig.json` includes it (`include: ["src"]`) while no consumer's tsconfig does. The result is a package that typechecks against a private view of its dependencies: core's own `tsc` passes, and any consumer compiling core SOURCE gets a different, sometimes broken, program.

This is not hypothetical — it took main's whole `packages/api` jest run down (`TS2305: Module '"elliptic"' has no exported member 'ECKeyPair'`, `Tests: 0 total`). api's jest maps `@oxy.so/core` to source, so it compiled `keyManager.ts` under api's tsconfig, where core's `src/types/elliptic.d.ts` was absent and the real `@types/elliptic` (which has no `ECKeyPair`) applied. The symptom looks environmental — one package builds, another cannot compile the same file — so it reads as a version skew or a stale tree and gets chased there first.

Same trap applies to Metro consumers: the `"react-native"` export condition points at published `src/`, so RN apps compile core/services SOURCE too. Babel does not typecheck, which is the only reason those apps do not also break.

- Shims are legitimate ONLY for a dependency with no types at all AND no `@types/` package (`buffer`, `expo-crypto`, `expo-secure-store` — the three left in core). Check both before writing one.
- If a type from a dependency appears in a package's PUBLISHED `.d.ts`, its type package belongs in `dependencies`, not `devDependencies` — otherwise it resolves to nothing in the consumer and `skipLibCheck` silently degrades it to `any`. Prefer owned value-oriented interfaces that do not expose an implementation library at all.
- Verify a shim is load-bearing by deleting it and running the package's own `tsc`: core's 70-line `elliptic` shim had exactly one line anything used, and its `color` shim was for a package core does not import at all.

## Hermes property escapes

Mobile Hermes (RN 0.86, `hermes-v0.17.0`) is built with `HERMES_ENABLE_UNICODE_REGEXP_PROPERTY_ESCAPES` OFF, so it throws `SyntaxError: Invalid RegExp: Invalid property name` at runtime on EVERY `\p{…}`/`\P{…}` atom in a `u`-flag regex — `\p{L}`, `\p{M}`, `\p{Zs}`, `\p{scx=…}`, all of them, not just obscure subcategories. V8 (web) supports them fully, so this NEVER reproduces on web — only on a real native Hermes build. The `u` flag itself and lookbehind `(?<…)` are unaffected; only the `\p{…}` atoms are unsupported.

Why this is especially dangerous for `@oxy.so/core`: core builds with `tsc` (no Babel), so any `\p{…}` in source ships verbatim into `dist/`. A property escape in a MODULE-LOAD-time regex (a top-level literal, or a module-level `new RegExp(…, 'u')`) crashes every consuming RN app at BOOT the instant it imports the core barrel — one bad escape is a whole-ecosystem crash.

**Rule:** never ship a `\p{…}`/`\P{…}` atom in any package that runs on Hermes (core, services, bloom, and every app). Sanctioned fix (since `@oxy.so/core@12.5.4`): transpile property escapes to explicit code-point ranges at BUILD time with **`regexpu-core`** (the same transform Babel's `@babel/plugin-transform-unicode-property-regex` uses) — or resolve the properties at build time into code-point tables, as `packages/core/scripts/generatePersonNameTables.mjs` does for the person-name rule (`lib/OxyCore/PersonNameTables.bloom`, regenerated via `bun run generate:person-name`). Call `rewritePattern(pattern, 'u', { unicodePropertyEscapes: 'transform' })` (no `unicodeFlag` option — keeps the `u` flag, rewrites only the `\p{…}` atoms). Keep the readable `\p{scx=…}` as the semantic source; never hand-edit the generated ranges. Shipped `dist/` must contain zero `\p{`. `personName.test.ts` has a Jest regression guard that fails if the shipped person-name rule contains a property escape — extend it for new policy code.

**Verification:** `hermesc` (the desktop compiler) has the FULL Unicode property table and happily accepts `\p{Zl}` at compile time — that proves nothing about the mobile VM, whose on-device `.so` has zero property-name strings compiled in. Confirm on a real foregrounded Hermes build/device, never the compiler alone.

## Crypto polyfill order

Hermes has no `globalThis.crypto` at startup, so `@oxy.so/core`'s `crypto/polyfill` installs the shim before ANY other module is evaluated. ES imports are evaluated before the importing module's body, so the polyfill may import only modules that reach no crypto library: `buffer` and `@oxy.so/protocol/random` (the platform randomness source and nothing else). Under `@noble/hashes` 1.x this was load-bearing: its `crypto.js` captured `globalThis.crypto` once, at evaluation; importing `@oxy.so/protocol`'s root entry from the polyfill reached `@noble/curves` through the envelope signer, noble captured `undefined`, and every Android identity creation failed with `crypto.getRandomValues must be defined` (core 1.8.0). Noble 2.x (core 7.14.0) reads the global on every call, so that capture is gone; the order is kept so the shim exists before any module body that reads it. Noble 2.x and `@scure/bip39` 2.x ship ESM only: each package's Jest lowers them to CommonJS with `scripts/jest-esm-only.cjs`. Guards: `packages/core/src/crypto/__tests__/polyfillOrder.test.ts` (loads core with no global and draws randomness through noble), `packages/protocol/src/__tests__/randomEntry.test.ts` (the entry's module graph), `packages/services/__tests__/boot/cryptoPolyfillOrder.test.ts` (services evaluates core first and reaches no crypto library on its own).

## React Compiler

`@oxy.so/services` SOURCE is React-Compiler-compiled when bundled inside the `commons` and `accounts` Expo apps, even though `@oxy.so/services` itself declares no compiler flag. Those apps set `experiments.reactCompiler: true`, and because `services` is a workspace symlink whose `package.json` exposes `"react-native": "src/index.ts"`, Metro resolves it to the realpath TS source (no `node_modules` path segment) — so Expo's `isNodeModule` compiler gate treats services source as APP source and compiles it. Consequence: `packages/services/src/` must be held to React-Compiler-safe standards (no render-phase side effects/mutations inside `useMemo` or other compiler-memoizable positions; no reading external mutable state out-of-band in render — see the global React Compiler rule in `~/AGENTS.md`). In Allo, `services` resolves as a real `node_modules` directory, so it is excluded from compilation there — but the monorepo's own apps (commons, accounts) are the binding case.

## Publishing

**Merging a version bump to `main` is the release — in every OxyHQ repository; nothing is published
from a laptop.** Each repository that publishes to npm (oxy, Kaana, Bloom, Alia, the product apps)
has the same small `.github/workflows/release-packages.yml`, which runs on every push to `main` and
calls THE release workflow, `.github/workflows/npm-release.yml` here (other repositories call
`OxyHQ/oxy/.github/workflows/npm-release.yml@main`, passing `ci_workflow` when their CI file is not
`ci.yml`). A run releases what the pushed commit holds that the registry does not: every public
package (any package.json that is not `private`, the root included) whose version is not on npm
yet, dependencies first, from exactly that commit. There is no typed commit, no `dry_run` and no
`dist_tag` input; Actions → Release packages → Run workflow (no inputs) runs the same release for
`main`'s current head.

- `plan` (`actions: read`) reads every package.json and asks the registry which public versions are
  missing (`release-package.mjs plan`). Nothing missing ends the run; that is most pushes. A
  release version publishes as `latest`, which never moves backwards; a prerelease publishes under
  the name of its line (`2.0.0-next.1` → `next`, `4.11.0-oxy-one.0` → `oxy-one`), and one that
  names no line (`2.0.0-0`) is refused. Then it waits until the caller's CI passed on this exact
  commit — a `merge_group` run (the merge queue tested this very tree) or a `push` run — and fails
  closed when it did not, never ran, or GitHub cannot say. **The release runs no tests: CI already
  ran them on this SHA, so a package's gates belong in CI.**
- The canonical tarball inspector owns its locked `semver` runtime under
  `.github/scripts/release-runtime`; the build job installs it separately from
  the caller's dependencies. A packed consumer range may skip a registry check
  only when the exact workspace version satisfies it and the ordered release
  publishes that package first. Catalog peers follow the same rule. Unknown,
  incompatible or later candidates still require a registry answer; plan and
  OIDC publish do not load the inspector runtime.
- `build` holds no credential: frozen install, then ONE `build` of each released package and of
  each workspace it links, then the tarball packed from that tree with `bun pm pack
  --ignore-scripts` (no `prepack`/`prepare` rebuild), or the package's own `release:pack <dir>`
  when it publishes a staged manifest it packs and tests itself. Packaging checks that must hold
  for the shipped tree live in the package's `postbuild` (services `verify-package.mjs`, core
  `verify-package-formats.mjs`), so they run in CI's builds and in the release's one build.
  `release-package.mjs inspect` refuses a tarball that is not that version, still carries a
  `workspace:`/`catalog:` range, pins a `workspace:` dependency to any version but the one that
  workspace has in the same commit (bun writes it from `bun.lock`, so a version bump without its
  lockfile line would ship the dependent pinned to the old version), lacks a declared entry point,
  ships a `.tsbuildinfo`, or depends on a range nothing on the registry satisfies yet (a
  `workspace:` dependency the same run publishes first is exempt).
- `publish` (environment `npm`, `id-token: write`) runs none of the repository's code: it checks the
  trusted bytes against their SHA-512 and runs `npm publish <tgz> --provenance --access public
  --tag <tag>` for each, in dependency order, with npm trusted publishing (OIDC); there is no
  `NPM_TOKEN` in any repository. Immediately before each publish, a fresh registry read compares the exact version and
  SHA-512 of the trusted tarball. Only identical bytes are skipped; a conflicting version or
  registry error fails the release. Publish errors, including HTTP 403, remain failures, except one:
  npm answers E409 ("previously staged version") for a version an earlier queued run published but the
  registry does not serve yet. That conflict is waited out (up to ten minutes) and ends the step well only
  when the registry then serves the identical SHA-512; the earlier run tags it.
- `tag` (`contents: write`, nothing else) creates the annotated tag `<name>@<version>` at the
  released commit for each package it published — the website's docs sync pins packages by that
  tag — and, when the package's `CHANGELOG.md` has a section for the version, a GitHub release
  with it; an existing tag must already name that commit or the job fails.

A package whose files the one Linux build cannot make (a native addon per platform, as Bloom's
`@oxy.so/bloom-language-compiler-<platform>` packages carry) commits its manifest and gets those
files from the caller's own jobs in the same run: they upload them at their repository paths, the
calling job `needs` them, and passes their artifact name pattern as `prebuilt_artifacts`; the build
job downloads them into its checkout before it builds and packs. Those jobs hold no credential
either, and a tarball missing a declared entry point still fails inspection, so a package never
ships without its build. Bloom's `release-packages.yml` is the worked example.

The caller grants `actions: read`, `contents: write` and `id-token: write` on its calling job,
nothing at the workflow level, and queues its runs (`concurrency` with `queue: max`): none is ever
cancelled, and a run whose versions an earlier run already published has nothing to do. A run that
failed for a transient reason is re-run as it is. A re-run keeps the shared workflow's commit it
started with, so after a fix to `npm-release.yml` or `release-package.mjs`, run the workflow from
`main` instead (or let the next push retry whatever is still unpublished).

Each package needs its trusted publisher configured once on npmjs.com
(`https://www.npmjs.com/package/<name>/access` → Trusted Publisher → GitHub Actions): organization
`OxyHQ`, the repository that holds the package, workflow `release-packages.yml` (npm checks the
CALLING workflow, not `npm-release.yml`), environment `npm`, allowed action `publish`. Each
repository has an environment `npm` limited to `main`. The publish path is a tarball on purpose;
the rest of this section is why.

Lifecycle scripts, measured 2026-08-17 on npm 10.9.8 / bun 1.3.14 with a probe package whose every
lifecycle script appends its own name to a log file:

| command | lifecycle scripts that ran |
| --- | --- |
| `npm pack` | `prepack`, `prepare`, `postpack` |
| `npm pack --ignore-scripts` | `prepare` — npm runs it whatever the flag says |
| `bun pm pack` | `prepack`, `prepare`, `postpack` |
| `bun pm pack --dry-run` | `prepack`, `prepare`, `postpack` — a dry run is not `--ignore-scripts` |
| `bun pm pack --ignore-scripts` | none |
| `npm publish` (from the directory) | `prepublishOnly`, `prepack`, `prepare`, `postpack` |
| `bun publish` (from the directory) | `prepublishOnly`, `prepack`, `prepare`, `postpack` |
| **`npm publish <tgz>`** | **none** |
| **`bun publish <tgz>`** | **none** |
| `npm publish --dry-run` / `bun publish --dry-run` | all of the directory-path scripts, PLUS `publish` and `postpublish` |

Consequences:

- **Publishing a tarball runs no checks at all — that is the property the tarball path is chosen
  for.** What you inspect is exactly what ships, with nothing regenerating it underneath you. So a
  tarball is only as good as the build that produced it: `@oxy.so/services@30.0.0` went out from a
  tree whose `lib/` had never been built — 276 entries against 30.0.1's 2017, `lib/` at zero while
  `files` still listed it, and 26 of 33 `exports` targets resolving to nothing. Only the
  `react-native` conditions worked, because those point at `src/` — so Metro was fine and every
  check anyone ran was green, true, and about a different artefact. **A tarball is published only
  if it was built in the same job that packed it**, which is what the release's build job does.
- **`prepublishOnly`, `prepack` and `prepare` are not release hooks.** The release never runs the
  first and packs with `--ignore-scripts`, so a package declares none of them: a check belongs in
  CI, a packaging check in `postbuild`.
- **`--dry-run` is not a rehearsal.** It runs `publish` and `postpublish` as well, so any side
  effect in those (a git tag, a notification, a deploy trigger) happens for real.

What makes a tarball safe from `workspace:`/`catalog:` literals is that **bun** cut it: `inspect`
refuses any that survives, and services' `verify-package.mjs` re-asserts it from its own pack.

### Keeping consumers on the newest release

`.github/workflows/oxy-autobump.yml` (`workflow_call`) keeps an app on the newest
`@oxy.so/bloom`, `bloom-editor`, `bloom-data`, `services`, `core`, `contracts`, `protocol`
and `app-preset`, every package `oxy-doctor --ci` holds to a 14-day upgrade window (a
package left off the list failed every pull request once its window closed: Homiio #882,
2026-12-18). Dependabot cannot: it does not read a Bun workspace's root `catalog` or
`overrides`. A daily run asks npm, rewrites every pin (`.github/scripts/oxy-autobump.mjs`,
formatting untouched, never a downgrade, `peerDependencies` and the repo's own packages
skipped), regenerates `bun.lock` with the repo's Bun, force-pushes one branch
`autobump/oxy-packages`, updates one PR, dispatches the caller's CI on it (a GITHUB_TOKEN
push starts no `pull_request` run, so the caller's CI needs `workflow_dispatch`) and enables
auto-merge. A red bump stays open. The caller is a ~15-line `oxy-autobump.yml` with a
staggered cron; `merge_queue: true` for Mention, oxy and Bloom.

Both autobump and `oxy-doctor --ci` keep a Services pin below major 17 on its own major.
The threshold protects apps that still use older SDKs. A test compares `HELD_BELOW_MAJOR`
in both tools. For a deliberate React or Expo upgrade, check the
[Services compatibility guidance](oxy-sdk-usage.md#expo-and-react).

## Import Conventions

```typescript
// Web (Vite + RN Web) AND Expo / React Native — ONE provider for both
import { OxyProvider, useOxy, OxySignInButton, OxyConsentScreen } from '@oxy.so/services';
import { OxyServices, KeyManager } from '@oxy.so/core';
import { generatePkcePair, generateOAuthState, buildOAuthAuthorizeUrl } from '@oxy.so/core';
import type { User, ApiError } from '@oxy.so/core';
```

When splitting imports: use `import type` for type-only imports, regular `import` for values.

## User Identity Contract

- Oxy API owns `name.displayName` for user/profile DTOs. `composeDisplayName` (`packages/api/src/utils/displayName.ts`) returns a real name (explicit displayName or composed first/last) or `undefined` — it does NOT fall back to username, publicKey, or `'Anonymous'`. `formatUserNameResponse` omits `displayName` when there is no real name.
- `@oxy.so/contracts` owns both the formatted user response contract and `UserProfileUpdate`. `@oxy.so/core`, `@oxy.so/services`, and `@oxy.so/api` import those types directly from `@oxy.so/contracts`; do not re-export them through another package.
- `@oxy.so/core` public `User.name.displayName` is **optional** (`string | undefined`). Consumers render `name.displayName` when present; **when absent, fall back to the handle** via `getNormalizedUserHandle` from `@oxy.so/core`. The pattern is `displayName ?? handle` — a single handle fallback. Do NOT rebuild multi-field chains (`displayName || first || username...`). The account-switcher helper `getAccountDisplayName` (local account surfaces only) keeps its own chain.
- **Account name policy, chosen by `kind`** (`ACCOUNT_NAME_POLICY_BY_KIND` in contracts; `isValidAccountName` in core; `cleanAccountName` in the API): a `personal` name is a real name (owner, 2026-12-12). The person rule is ONE implementation, OxyCore's `lib/OxyCore/PersonName.bloom` over generated tables (`bun run generate:person-name` in core), run by the API's 400 (`isValidDisplayName`), by the services account screens (`AccountNameRules.bloom` imports it) and, in sanitize mode, by `cleanDisplayName`: letters of the scripts real names use (UTS #39 Recommended + Cherokee + Mongolian, minus modifier letters, compatibility/fancy-font letters, small capitals and the swastika ideographs), their marks (on a letter, no zalgo), spaces, `-` between letters, `'` `’` `ʻ` `ʼ`, `.` after a letter; never emoji, digits, symbols or invisible characters. A synced name is cleaned (`ᶜʸⁿⁱᶜⁱˢᵐ` → `cynicism`); one with nothing left is stored empty and apps show the handle. Every other kind is a TITLE (`accountTitleSchema`: plain text, no `<`/`>`/control characters, 300 max, digits kept) kept in `nameDisplay`; an untrusted title never goes in `nameFirst`. Native writes reject 400 (`details.field`, `details.reason`); federated and automated names are cleaned on ingest by the row's kind, and a federated actor's kind comes from `accountKindForActor` (`@oxy.so/federation`). `clean-account-names.ts` (workflow **Clean account names**) cleans stored rows by the same rule. The rule uses no `\p{…}` atom, so it runs on Hermes.
- **Auth gate relaxation (originally 2026-06-29; the specific FedCM-era `OxyServices.sso.ts`/`sso.controller.ts` files this predated no longer exist post-wave-2):** every current sign-in/session-parsing path (`OxyServices.auth.ts`, the device-secret mint response, `formatUserResponse`) requires a structured `name` object but treats `displayName` within it as optional — never require a non-empty `displayName` string as a session-validity gate. Do NOT re-tighten this.
- Profile handle normalization belongs in `@oxy.so/core` (`packages/core/src/utils/userHandle.ts`). Consumers must use `getNormalizedUserHandle` for local/federated routes instead of local route helpers or manual domain concatenation.

## Coding Standards

- TypeScript strict mode across all packages
- Biome 2.6.11 formats and lints the whole repository from the root `biome.jsonc`, which extends the shared base `@oxy.so/doctor/biome` (`bun run lint`, read-only, also CI's lint step; `bun run format` to fix formatting). The SDK packages (contracts, core, db, federation, mcp, protocol, services, stickers, telemetry, utils) also have `biome lint --error-on-warnings ./src` as their `lint`, so a warning fails them (CI and the root `lint` run it for db, stickers and federation); the rules their existing code still trips are off for their `src/` in `biome.jsonc` until cleaned up.
- ESLint and Prettier are gone. The Expo apps (accounts, commons) keep a minimal `eslint.config.js` with only `eslint-plugin-expo`'s rules (`expo lint`, run by the root `bun run lint`), which Biome has no equivalent for. Commons' icon-font import ban is Biome's `noRestrictedImports`.
- No backward-compatibility re-exports — clean imports only
- No unnecessary abstractions or over-engineering
- `packages/core/` and `packages/contracts/` build with `tsc` (CJS + ESM + types -> `dist/`)
- `packages/services/` builds with `react-native-builder-bob` (-> `lib/`)
- **Concurrent session ownership (CRITICAL):** when multiple agents or sessions may be editing `packages/api` simultaneously, CONFIRM sole ownership of shared backend files before writing. PATH-SCOPE all git adds (e.g. `git add packages/api/src/routes/civic.ts`) — NEVER `git add -A` or `git add .` in a shared package while another session may have uncommitted work. Incident: a concurrent session's uncommitted federation work was nearly swept into an unrelated commit.
- **Lockfiles before push (any repo):** after any dependency/version bump, run `bun install` to regenerate `bun.lock` and commit it in the SAME commit as the `package.json` change. When bumping a dep across multiple repos, do this per-repo.
- **`bun install --frozen-lockfile` is NOT a lockfile-sync check — do not use it as one.** Measured on bun 1.3.14 against this repo, it exits **0** on both shapes of desync actually shipped here: a workspace package's own `version` bumped without regenerating the lockfile, and a dependency range widened to something the lockfile does not record (`^15.0.0` → `>=15.0.0`). It only fails when a range resolves to nothing at all, which is a resolution error, not a sync check. Believing otherwise is how a desync introduced in `7256c8d6` survived **six** consecutive commits on `main` and two releases. The real check is `scripts/check-lockfile-sync.mjs` (CI job **Lockfile Sync**), and it has **two layers, because neither covers the other**. Layer 2 regenerates with a plain `bun install` and asks git whether `bun.lock` moved — a tracked file changing IS the desync, with no interpretation needed. Layer 1 compares what `bun.lock` RECORDS per workspace (path set, `name`, `version`, root `overrides`, `trustedDependencies`) against the manifests directly, with no install. Layer 1 exists because **whether a plain `bun install` rewrites a stale recorded `version` is repo-dependent and the boundary is not understood**: in THIS repo it does (so layer 2 sees a version bump here, and would have caught the `core@14.0.0` / `services@23.0.0` bumps), but in the CrowdSource monorepo the identical bump leaves `bun.lock` byte-identical and only layer 1 sees it. Do not rely on regeneration alone in a new repo without measuring it there. Run it locally before pushing a manifest change; it names the offending workspace package. `scripts/test-check-lockfile-sync.mjs` (same CI job) holds both layers with offline fixtures — deleting either makes a case go red.
