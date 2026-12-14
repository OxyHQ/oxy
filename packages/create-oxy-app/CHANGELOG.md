# Changelog: `create-oxy-app`

## 0.12.0

### Added

- A generated app's root has the standard commands of every OxyHQ repository
  (oxy `docs/engineering/standards.md`): `bun run lint`, `bun run typecheck` (the frontend's,
  and the backend's new `typecheck`), `bun run test` (language apps) and `bun run check`, which
  runs the AGENTS.md budget, lint, typecheck and test together and never writes. Its
  `AGENTS.md` lists them. There is no `format` yet: the template ships no formatter until it
  adopts the shared Biome base.

## 0.11.0

### Added

- Every generated app ships a pre-push hook. `bun install` runs the root `prepare` script, which
  points `core.hooksPath` at the committed `.githooks/`; a push then runs the app's fast lint
  (`verify:fast`, the frontend's `lint`) and, where installed, Biome on the files it changes.
  A push that fails never reaches GitHub, so it takes no CI slot and expels no merge-queue
  entry; CI still runs everything. `OXY_SKIP_PRE_PUSH=1 git push` skips one push and
  `bun run verify` runs the checks by hand. The same hook is in every OxyHQ repository.

### Fixed

- A template file that is executable stays executable when rendered. `writeFile` made every
  rendered text file 0644, and git skips a hook without the executable bit, silently.

## 0.10.1

### Changed

- The language template scaffolds on the Bloom language 2.0.0 (`^2.0.0`) and its compiler
  `^1.7.0`, the compiler that compiles a family's views from its own entry. Its views are
  imported from their family's entry (`@oxy.so/bloom-language/inputs`, `/list`,
  `/glass-group`), since 2.0.0's root keeps only the language. They were all imported from
  the root, which only 1.x exports.

## 0.10.0

### Added

- `--language` writes the frontend in the Bloom language (`@oxy.so/bloom-language`) on
  Bloom without NativeWind; `--jsx` (the default) keeps the JSX frontend, and an
  interactive run asks. The language frontend's routes are `layout()` and `screen()`: an
  app shell over a stack of two tabs, a notes list read from `@oxy.so/bloom-data`, a form
  whose inputs are bindings, and a note pushed over the tabs. Its header actions are
  glass in one `GlassGroup`, one tinted. Metro is wrapped with `withBloomLanguage` and
  Jest runs `jest-expo` through the compiler's transformer, so an unknown modifier or
  token fails the tests as it fails the build; `packages/frontend/AGENTS.md` points agents
  at Bloom's language docs. It has no NativeWind, Tailwind, react-native-css, `global.css`
  or `className`, and takes its own Oxy set: Bloom `^23.0.0`, Services `^15.0.0`, Core
  `^7.49.0`, app-preset `^6.9.0`, bloom-language and its compiler `^1.0.0`, bloom-data `^0.1.0`.
- `verify-language-app.mjs` scaffolds a language app, installs it (optionally over local packs) and runs its
  typecheck and tests.

### Changed

- Templates render as layers (`base`, then `jsx` or `language`, then the optional
  `backend`, `deploy` and JSX `demo`), and two layers writing one file is an error. The JSX
  frontend's files moved from `base` to `jsx`; a JSX app renders as before.

## 0.9.2

### Fixed

- Generated frontends mount `BloomProvider` with the explicit Expo Router scroll
  adapter, so Bloom screen composition and restoration share the application root.
  Gesture, safe-area and keyboard roots remain owned by `OxyProvider` without
  duplicate wrappers. Theme persistence, image resolution, locale and the session
  router remain unchanged; the existing published dependency ranges are retained.

## 0.9.1

### Changed

- The generated frontend nests its translation messages and reads the dotted
  path, so a new app starts on ADR 0055's translation keys.

## 0.9.0

### Changed

- The generated frontend declares every required native peer of
  `@oxy.so/services`: `expo-crypto`, `expo-secure-store`, `expo-file-system`,
  `@expo/app-integrity` and `@react-native-community/netinfo` join the ones it
  already listed. Expo's autolinking skips optional peers and an undeclared
  native module installs at whatever version the package manager picks; an app
  without `expo-crypto` built and then had no CSPRNG and no sign-in.

## 0.8.2

### Fixed

- A generated app no longer mounts its own `KeyboardProvider` above
  `OxyProvider`, which mounts react-native-keyboard-controller's one root
  provider. The second provider took the native keyboard events, so every
  `KeyboardAvoidingView`, `KeyboardStickyView` and keyboard hook under
  `OxyProvider` read a closed keyboard.

## 0.8.1

### Changed

- A generated app starts on `@oxy.so/services` `^12.2.0`, the first release
  built for Expo SDK 58 end to end. Its `ui` entry no longer puts the account
  screens in the first-paint bundle, it draws user images with expo-image (an
  app may turn Android's GIF/WebP decoders off), and its web safe area no longer
  turns a scrolling page into bottom inset. 12.0.0 removed only
  `onNavigateManage`, which the template never used. Bloom, Core and the rest
  of the set are unchanged.

## 0.8.0

### Changed

- A generated app starts on Expo SDK 58: `expo` `~58.0.14`, React Native
  `0.88.0`, React `19.3.0`, expo-router `~58.0.23`, Reanimated `4.7.1`,
  Worklets `0.13.0`, Gesture Handler `~3.3.0`, Screens `~4.30.0`, Safe Area
  Context `~5.10.1` and TypeScript `~6.0.3` — the set SDK 58's
  `bundledNativeModules.json` and default template name, which `expo-doctor`
  accepts. `expo-symbols` `~58.0.4` is now a direct dependency: Bloom needs it
  and SDK 58 made it an optional peer of expo-router. The Oxy set is unchanged
  (Services `^11.16.0`, Bloom `^11.1.1`, Core `^6.0.0`, App Preset `^3.3.0`).
- The root layout swaps `(auth)` and `(app)` with `Stack.Protected` guards;
  expo-router 58 removed the `Stack.Screen` `redirect` prop it used.
- `app.config.js` drops `newArchEnabled`, which the SDK 58 config schema no
  longer has (the New Architecture is the only one). `web.output` stays set
  explicitly to `'single'`; SDK 58 would otherwise default it to `'server'`.
- `app/+html.tsx` renders `headNodes` and `bodyNodes` from
  `useServerDocumentContext()`. On SDK 58 a custom `+html` that leaves them out
  makes a static web export ship a page with no JS or CSS.

## 0.7.0

### Fixed

- A generated app installs a compatible Oxy set again: `@oxy.so/services`
  `^11.16.0` with `@oxy.so/bloom` `^11.1.1`, `@oxy.so/core` `^6.0.0`,
  `@oxy.so/contracts` `^5.0.0`, `@oxy.so/app-preset` `^3.3.0` and
  `@oxy.so/expo-splash` `^1.1.0`. The previous pins (Bloom `6.2.1`, Core
  `^4.0.0`) were forced over the whole tree by the generated root overrides,
  while every Services `^11.0.0` now resolves to needs Bloom `>=11.1.0` and Core
  `^5.5.0 || ^6.0.0` — so a fresh app ran Services against a Bloom and a Core
  outside its peer ranges.

## 0.5.0

### Changed

- A generated app starts on `@oxy.so/services` `^11.0.0` with `@oxy.so/bloom`
  `^6.2.0`, `@oxy.so/core` `^4.0.0` and `@oxy.so/app-preset` `^3.0.0`. Its
  Android app gets its own UID and shares the Oxy identity and session with
  Commons over signature-protected IPC (OxyHQ/oxy#1388).

## 0.4.0

### Changed

- A generated app starts on the current, paired Oxy set: `@oxy.so/services`
  `^9.0.0` with `@oxy.so/bloom` `^5.1.0`, `@oxy.so/core` `^3.2.0`,
  `@oxy.so/contracts` `^4.1.0` and `@oxy.so/app-preset` `^2.2.0`. The services
  and core pins had stayed on services 4 / core 1.7 while the templates already
  used core 3's `OxyServer`, and services 9 is what admits Bloom 5.

## 0.3.3

### Fixed

- A generated app now builds natively on its first local `expo prebuild` +
  `./gradlew assembleRelease`. It configured `expo-splash-screen` with no image
  and shipped no icon, so `:app:processReleaseResources` failed on
  `drawable/splashscreen_logo`. The frontend now adopts `@oxy.so/expo-splash`
  (the shared splash, its "from Oxy" branding plugin and the `_layout` hold/hide
  helpers) and ships a placeholder mark — app icon, Android adaptive layers,
  splash logo and favicon — as SVG sources with `scripts/render-app-icons.mjs`
  to regenerate the PNGs.
- lightningcss is pinned to exactly 1.30.1 in the root `overrides` and
  `resolutions`. react-native-css 3.0.x is ABI-locked to it, and the 1.32 a fresh
  install resolves fails the native Metro bundle with "failed to deserialize
  Specifier".
- The root `.gitignore` now ignores `packages/frontend/android/` and `ios/`,
  where prebuild writes them; `/android/` only matched the repository root.
- The frontend `android`/`ios` scripts run `expo run:<platform>` (a local native
  build) instead of `expo start`.

### Changed

- Generated apps take `@oxy.so/bloom` `^4.25.1`, the workspace catalog's range.

## 0.3.2

### Fixed

- `@oxy.so/core` was pinned at `^23.3.0` — a PRE-RENAME number. The package was
  `@oxyhq/core` through 23.x and its versions reset at the rename, so the range
  matched nothing on the registry (E404). Because the generated root
  `package.json` repeats that pin in `overrides` **and** `resolutions`, a
  freshly generated app could not `bun install` at all. Now `^1.7.1`, which is
  published and satisfies the `@oxy.so/core: ^1.0.1` peer that services 3.x
  declares.
- The generated AWS deploy workflow no longer enumerates the whole secrets
  context to filter it with `jq`. GitHub reads that expression as an
  exfiltration payload and completes every run `action_required` with ZERO jobs
  until a human approves it — a failure that reads as "no checks reported".
  Each runtime secret is now named individually in `env:`, and that list is the
  allowlist; the empty/placeholder guard is unchanged, because a placeholder
  overwrites a real SSM value and crash-loops the service.

### Changed

- `@oxy.so/services` `^2.0.0` → `^3.0.0` and `@oxy.so/bloom` → `^3.2.1`
  (unpublished at 0.3.1, so it reaches consumers here). Services 2.x capped its
  Bloom peer at major 2, so pairing it with Bloom 3 resolved a second, nested
  Bloom — and Bloom 3's composition contracts are React contexts, which do not
  cross copies. Services 3 is published and peers `@oxy.so/bloom: ^3.2.0`, so a
  generated app now resolves exactly one copy of each.

### Added

- `scripts/assert-oxy-ranges-resolve.mjs`, run by the nightly `scaffold-smoke`
  workflow against the app it generates and BEFORE that workflow overrides every
  Oxy dependency with a HEAD tarball — the blind spot the bad pin shipped
  through. A range that resolves to nothing now fails CI instead of reaching a
  developer's first install.

## 0.3.1

### Changed

- Updated generated projects to the current compatible Oxy SDK release set.
- Removed the CLI's accidental runtime dependency on `@oxy.so/core`.

## 0.2.0

### Licence: MIT becomes Apache-2.0

**Breaking for anyone who tracks the licence, and for nobody else.**
`create-oxy-app` is now Apache-2.0. The code, the API surface and the behaviour are
unchanged in this release. It exists to carry the licence change.

The last published version, `0.1.1`, carried MIT, even though the
repository manifest said AGPL-3.0-only. Apache-2.0 is what both should have
said: it grants everything MIT grants, and adds an express patent grant
and a notice requirement. No existing use becomes non-compliant.

Versions published before this one keep the licence they were published under,
permanently. `0.1.1` stays MIT for anyone who already has it. A licence
change binds future versions only.

`create-oxy-app` is below 1.0.0, where semver puts the breaking position in the minor
and `^0.1.1` does not accept `0.2.0`. Bumping the minor is therefore the
same signal a major bump gives a 1.x package: no consumer picks this up
without editing their manifest, which is the whole point.

### Added

- A `NOTICE` file, which Apache-2.0 section 4(d) requires downstream
  redistributors to reproduce, and a verbatim `LICENSE`.
