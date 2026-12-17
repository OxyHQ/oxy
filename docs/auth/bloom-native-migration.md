# Audit: what Gemies needs from `@oxy.so/core` and `@oxy.so/services` in native Bloom

- Status: audit, doc only. Branch `claude/oxy-bloom-native` (from `origin/main` `fe407c8cf`).
- Date: 2026-12-04
- Goal: a Gemies Android app with no React Native and no JS (`ai.gemies.app`, same id as today's app)
  that signs in and calls the Oxy API. Bloom ADR 0004 (D2, D5) already says `@oxy.so/core`'s client lane
  and `@oxy.so/services`' UI move to Bloom, in this repo.
- Builds on: [`proposals/bloom-sign-in-screens.md`](./proposals/bloom-sign-in-screens.md),
  [`device-session.md`](./device-session.md), [`../SESSION-ARCHITECTURE.md`](../SESSION-ARCHITECTURE.md),
  [`../android-signing-and-app-scaffolding.md`](../android-signing-and-app-scaffolding.md).

How to read it. **FACT** has a path, a line or a command you can rerun. **ASSUMPTION** is my reading and
has not been run. Paths are relative to this worktree unless they start with `/`.

Gemies means the read-only worktree
`/Users/nate/Developer/OxyHQ/Gemies/.worktrees/ask-alia-integration`, `packages/app` and `packages/sdk`
(the SDK is the shared chat UI the app consumes). Other Gemies worktrees may differ.

## 0. Status of this branch

> Update 2026-12-08: the paths below are those of the time. Since that day each npm package holds one Bloom
> package in its own folder: `packages/core` (`bloom.json`: `lib/OxyCore`, `lib/OxyClient`,
> `lib/OxyDeviceSession`, `lib/OxyHost` with Android's host as `*.android.bloom`, `modules/OxyPlatform`,
> `conformance/`) and `packages/services` (`bloom.json`: `ui/OxyAccountUI`, with `OxyHostAccount.android.bloom`,
> and `checks/`). `packages/core/bloom`, `bloom-host` (once `bloom-android`) and `web-session-dom`, and
> `packages/services/bloom` and `bloom-android`, are gone. The table's paths are updated.

What exists after this branch (each item says how it was verified; "not verified" means no device or no
installed dependencies):

| Piece | Where | Verified |
|---|---|---|
| Shared device credential, join and publish decisions | `packages/core/lib/OxyDeviceSession/SharedCredential.bloom` | 13 lines equal to core's TypeScript (`oxyDeviceSessionParity.test.ts`; jest is not installable in this worktree, so it was run through a local TypeScript-transpiling loader that is not in the repository) and equal on the TypeScript and Kotlin backends |
| Sign-out (`POST /session/device/signout`, its four verdicts) | `SignOut.bloom` | 7 lines equal on both backends; 6 of them equal to what the real `SessionClient.signOut` does (same test), the 401 pinned to services' `isInvalidSessionError`; JVM run for the host's local state |
| Sweep, publish and clear over the Commons and Accounts providers, as `OxyDeviceSessionModule.kt` does | `DeviceSessionBroker.bloom`, `ContentProviderPort.bloom` | 19 conformance lines (12 reads, 6 publishes, 1 clear) on both backends, and the real Kotlin chain on the JVM |
| Client of Commons' identity provider and "Sign in with Oxy" on the device | `CommonsIdentity.bloom` | conformance lines (describe, prove, challenge, verify, refusals) on both backends; JVM run |
| Mirroring `CredentialStore`, adoption and `bootJoiningDevice` | `SharedMirroringStore.bloom` | 9 join scenarios on both backends (new install, empty or unreadable slot, already signed in, signed out on purpose, revoked secrets, offline, no session) |
| `readDeviceMint`, `tokenClaims(ofPayload:)` | `DeviceMint.bloom`, `TokenPayload.bloom` | conformance lines on both backends |
| Android: `extern native "OxyPlatform"` (82 lines of Kotlin, 45 of code), `AndroidContentProviderPort`, HTTP `AuthTransport` and `DeviceTokenMinter`, Keystore `CredentialStore`, `OxyNativeHost`; since 2026-12-05 the package `OxyHost` an app imports by path (README there) | `packages/core/lib/OxyHost` (`*.android.bloom`), `packages/core/modules/OxyPlatform` | `conformance/android/check-package.sh` (the package and an app that imports it by path check; Gradle built that app into an APK); the JVM run below |
| `OxyHostAccount`, the `AccountHost` of `AccountFlow` over `OxyNativeHost` (its own package until OxyAccountUI imported OxyCore on 2026-12-08: `bloom-native-gaps.md`, G11) | `packages/services/ui/OxyAccountUI/OxyHostAccount.android.bloom` | `packages/core/conformance/android/run.sh`: 53 lines on the JVM against a provider and a server that answer like the real ones; a services test pins the Bloom constants to the Kotlin providers |
| `AccountFlow`, `AccountHost`, `readAccountProfile` | `packages/services/ui/OxyAccountUI/AccountFlow.bloom` | 24 account check lines (98 in all), equal on the TypeScript and Kotlin backends |
| Not verified | everything that needs Android itself | no device: `ContentResolver` and Binder, the Keystore, the signature permission and certificate check, package visibility (`<queries>`), `BloomPlatform` and the app's Gradle wiring, the `Authorization` header |

Nothing of the published TypeScript changed: `git diff fe407c8cf..HEAD` over `packages/core/src` and
`packages/services/src` is one new test file; `scripts/bloom.mjs --check` with the pinned 1.19.0 passes;
`packages/core/package.json` gained only `bloom-android` in `files`. Bloom's gaps are in
[`bloom-native-gaps.md`](./bloom-native-gaps.md).

## 1. What Gemies uses today

### 1.1 Imports

FACT: I parsed every `.ts/.tsx/.js/.mjs/.cjs` file under `packages/app` and `packages/sdk` (tracked,
excluding `node_modules` and `packages/app/dist`) for imports from `@oxy.so/core*` and
`@oxy.so/services*`. Result: 26 distinct `module :: symbol` entries. "prod" is the count of non-test
files that import it.

| Entry | prod files | Used for (FACT, from the call sites) |
|---|---|---|
| `@oxy.so/services/ui/client :: useOxy` | 72 | session facts, `oxyServices`, `user` (see 1.2) |
| `@oxy.so/services/ui/client :: useAuth` | 17 | `isAuthenticated`, `signIn`, `user` (see 1.2) |
| `@oxy.so/services/ui/client :: OxyProvider` | 2 (the app root and a fixture) | the one provider, props in 1.3 |
| `ProfileButton` | 1 (`src/shell/sidebar.tsx:1161`) | account row in the sidebar that opens the account dialog |
| `useAccountColor`, `useAccountColorSave` | 1 each | account colour <-> Bloom theme |
| `useDisplayCurrency`, `useDisplayPrice`, `DisplayCurrencySelector` | 1, 2, 1 (billing UI) | display currency (USD/EUR/FAIR) and price conversion |
| `useUserByUsername` | 1 (`features/profile/runtime/use-person-profile.ts`) | public profile by handle |
| `useFileDownloadUrl` | 1 (sdk `TurnAttachments.tsx`) | resolve a private asset to a scoped URL |
| `useAppAssertion` | 1 (sdk) | app-integrity assertion headers |
| `@oxy.so/core :: OxyServices` (value) | 1 | the class; 6 test files mock it |
| `@oxy.so/core :: authenticatedApiCall` | 1 (`features/billing/runtime/use-billing.ts:214,281`) | ensure a valid bearer, then run the call with 401 handling |
| `getAccountDisplayName` | 2 (`user-profile.tsx:21`, sdk `GemieChatContent.tsx:735`) | display name with the handle fallback |
| `getNativeLanguageName` | 1 (`settings/ui/general-section.tsx:75`) | "Español", "English" |
| `retryAfterSecondsOf` | 1 (sdk `runtime/data/read.ts:18`) | 429 `Retry-After` of an error |
| types `User`, `OxyServices`, `AppDataApi`, `LinkedHttpClient` | 1, 3, 1, 1 | typing only |
| `@oxy.so/core/server :: OxyCspDirective, OxyCspExtensions` (types) | 1 (sdk) | CSP typing, server side |

Tests: FACT, 105 test files mock `@oxy.so/services/ui/client` (`vi.mock`) and 6 mock `@oxy.so/core`.
They test React components, so they do not carry over to Bloom; ASSUMPTION: the native app's checks go in
`.bloom` conformance files instead, as OxyCore does.

Not used by Gemies (FACT, absent from the list): `FollowButton`, `OxySignInButton`, `OxyAuthPrompt`,
`useFollow*`, the account switcher as a standalone export, `useDeviceManagement`, organizations, sockets.
The account switcher and device list reach Gemies only through `ProfileButton` and `signIn()` (the account
dialog), see 1.4.

### 1.2 Fields read from `useOxy()` and `useAuth()`

FACT, from destructuring in non-test files (count = files):

- `useOxy`: `isAuthenticated` 35, `user` 34, `oxyServices` 15, `activeSessionId` 11, `canUsePrivateApi` 11,
  `isPrivateApiPending` 3, `currentLanguage` 2, `currentLanguages` 1, `isAuthResolved` 1, `logout` 1,
  `showBottomSheet` 1.
- `useAuth`: `signIn` 13, `isAuthenticated` 10, `isAuthResolved` 3, `canUsePrivateApi` 2, `isLoading` 2,
  `isPrivateApiPending` 1, `user` 1.

So the session surface Gemies needs is small: signed-in or not, the user, the session id, "may I call a
private endpoint yet", language, sign in, sign out.

FACT: the bits OxyCore already models: `OxySession.userId`, `.sessionId`, `.isAuthResolved`,
`.hasAccessToken`, `.canUsePrivateApi`, `.isPrivateApiPending`, `.isAuthenticated`
(`packages/core/bloom/Sources/OxyCore/Session.bloom`, "the `canUsePrivateApi` / `isPrivateApiPending`
gates `useOxy()` derives"). The `user` object (`User`) is not in OxyCore.

### 1.3 `OxyProvider` props Gemies passes

FACT, `packages/app/app/_layout.tsx:145-166`: `baseURL` (the API), `clientId` (Oxy application
"Gemies"), `authRedirectUri` (native only) and `language={{ supportedLocales, fallbackLocale, onChange,
onError }}` (Gemies' own i18n follows Oxy's resolved language, ADR 0022 of the old repo).

ASSUMPTION: `authRedirectUri` and `clientId` serve the OAuth/consent redirect used by third-party style
flows. A first-party app signs in through the device session (ADR 0029, ADR 0066: no consent), so the
native app may not need `authRedirectUri` at all. Needs the owner's confirmation; I did not trace
`authRedirectUri` through the dialog.

### 1.4 What each symbol does, and what it needs natively

FACT (read in `packages/services/src/ui` and `packages/core/src`):

- `useAuth` (`hooks/useAuth.ts`): wraps the runtime snapshot. `signIn()` "opens the in-app account
  dialog (web + native)". The dialog's "Sign in with Oxy" is `AccountDialogController.signInWithOxy()`
  (`packages/core/src/session/accountDialogController.ts:1037`): first
  `oxyServices.auth.signInWithCommonsIdentity({ plantTokens: false })` (Android: Commons' IDENTITY
  provider signs a server challenge), and when that returns `null` or throws, the cross-device QR
  handoff (`/auth/session/create`, poll, `claimSession`). Native needs: the IDENTITY provider client,
  `POST /auth/challenge`, `POST /auth/verify`, then `OxySession.commit`. The QR handoff is a fallback,
  not needed for the first cut.
- Cold boot (`packages/core/src/boot/sessionColdBoot.ts`): lanes in order `warm-token-plant`,
  `device-secret-mint`, `shared-device-adopt` (native), `commons-proof-signin` (native), signed out.
  Bloom's `OxySession.boot` has the first two only (`Session.bloom`, "`warm-token-plant` and
  `device-secret-mint` lanes, then signed out").
- Shared slot (`packages/core/src/session/sharedDeviceCredential.ts`,
  `packages/services/src/ui/session/sharedDeviceCredentialStore.ts`): on Android the slot is the
  `OxyDeviceSession` broker (Kotlin, `packages/services/android/.../devicesession/`), which calls
  `ContentResolver.call()` on the hosts' `OxyDeviceSessionProvider`. Only `{deviceId, deviceSecret}` goes
  through it, never a token or the identity key. The rules (adopt only with no local credential, an
  unreadable slot is never an empty one, publish only a proven credential, never overwrite another
  `deviceId`) are TS only today.
- `ProfileButton` (`components/ProfileButton.tsx`): avatar + name + handle row; its press opens
  `OxyAccountDialogScreen` (account list, add account, sign out, `menuItems` and `menuSections` supplied
  by the app). Uses `useAuth`, `useOxy`, `getAccountDisplayName`, `getNormalizedUserHandle`,
  `Avatar`/`Button` from Bloom. Needs: the signed-in `User`, the list of device accounts
  (`GET /session/device/state`, `GET /accounts`), switch (`POST /accounts/:id/switch`) and sign out.
- `useAccountColor` / `useAccountColorSave` (`hooks/useAccountColor.ts`): reads `user.color` or
  `user.themePreference.colorPreset` and sets the Bloom theme; saving is one `PUT /users/me`
  (`oxy.users.updateMe`) that writes `color` and `themePreference.colorPreset`; entitlement table
  `entitledAccountColors` comes from `@oxy.so/contracts`.
- `useDisplayCurrency` (`hooks/useDisplayCurrency.ts`): signed in, `user.userPreferences.displayCurrency`
  (default `USD`), saved with `PUT /users/me` `{ userPreferences: { displayCurrency } }`
  (`data/account.ts:462`); signed out, a device-local value. `useDisplayPrice` converts with
  `@peable.to/sdk/display` (`convertDisplayAmount`, `readDisplayRates`, rates refreshed each 60 s while
  the currency is not USD). Needs: `PUT /users/me`, a rates read, and a port of the conversion.
- `useUserByUsername` (`hooks/queries/useAccountQueries.ts:162`): `GET /profiles/username/:username`
  (`packages/core/src/api/users.ts:165`), cached.
- `useFileDownloadUrl` (`hooks/useFileDownloadUrl.ts`): `oxyServices.assets.url(fileId, variant,
  expiresIn)` resolves a private asset to a scoped media-token URL; the file says explicitly that the
  public CDN URL 404s for private uploads. Absolute `http(s)` refs pass through.
- `useAppAssertion` (`appAssertion/AppAssertionContext.tsx`): `getAppAssertionHeaders()` returns
  `X-Oxy-App-Assertion`; challenge via `POST /apps/assertions/challenge`
  (`packages/core/src/api/apps.ts:558`), proof by Play Integrity / App Attest
  (`appIntegrityPlatform*.ts`). ASSUMPTION: native needs a Play Integrity `extern native`; out of the
  first cut.
- `oxyServices.*` used by Gemies (FACT, grep of `oxyServices\.`): `session.accessToken` 4 (bearer for the
  Gemies API), `createLinkedClient` 3, `assets.upload` 2, `appData` 2, `users` 1, `billing.productPlans`,
  `billing.productSubscriptions`, `billing.startProductPlanCheckout`, `auth.checkUsername`,
  `assets.publicUrl`, `accounts.update`, `httpService.getAccessToken` 1.
- `createLinkedClient` (`packages/core/src/OxyServices.ts:206`): an app's own backend client bound to the
  Oxy session (mirrors the parent's bearer, refreshes through it). Bloom has the pure rule only
  (`LinkedClient.bloom`: `linkedSync`).
- `authenticatedApiCall` (`packages/core/src/utils/authHelpers.ts:142`): `ensureValidToken` then the call
  under `withAuthErrorHandling`. In Bloom this is `OxySession.authorization()` plus one 401 refresh and
  one retry, which `OxyCredentials` and `RequestPolicy` already decide; the HTTP caller is missing.
- `getAccountDisplayName` (`packages/core/src/utils/accountUtils.ts:72`), `getNativeLanguageName`
  (`utils/languageUtils.ts:549`), `retryAfterSecondsOf` (`OxyServices.errors.ts:216`).

## 2. What exists in Bloom, what is missing

### 2.1 Inventory (FACT)

`packages/core/bloom` (`Package.bloom`: module `OxyCore`, module `Conformance`):
`Session` (`OxySession`, `CredentialStore`, `DeviceTokenMinter`, `PersistedAuthState`, `MintReply`,
`BootOutcome`), `Credentials` (`OxyCredentials` actor, single-flight refresh), `TokenLane`,
`TokenClaims`, `RequestPolicy`, `LinkedClient` (`linkedSync`), `Auth` (`OxyAuth: SignInService` over an
`AuthTransport`; email, password, second factor, sign-up, username check), `SignIn` (`SignInService`
protocol and its types), `UserHandle`, `ProfileLinks`, `Languages`.
Conformance: `packages/core/conformance/run.sh` (then `packages/core/bloom/conformance/run.sh`) runs the TypeScript backend on Node and the Kotlin
backend on the JVM and diffs the lines, then checks them against `helpers.txt`, `session.txt`, `auth.txt`.

`packages/services/bloom` (module `OxyAccountUI`): `SignInFlow`, `SignInRules`, `SignUpFlow`,
`SignUpRules`, `SignInService`; strings in `Resources/Localizable/*.json` (16 locales: ar-SA, bn-BD,
ca-ES, de-DE, en-US, es-ES, fr-FR, hi-IN, id-ID, it-IT, ja-JP, ko-KR, pt-PT, ru-RU, tr-TR, zh-CN);
`checks/run.mjs` prints the lines the backends must share.

The TS of `@oxy.so/core/bloom` is generated from `Sources/OxyCore` only
(`packages/core/scripts/bloom.mjs`, output in `packages/core/src/bloom`, `check:bloom` guards it). FACT
(ran it): `BLOOMC=<bloom-language-compiler 1.19.0 from the bun cache> node scripts/bloom.mjs --check`
passes on this tree; with a newer local `bloomc` it reports 8 stale files (std copies, `Auth.ts`,
`Session.ts`). So any regeneration here must use the pinned 1.19.0.

### 2.2 TS symbol -> Bloom

| Gemies uses (TS) | Bloom today | State |
|---|---|---|
| session flags of `useOxy`/`useAuth` (`isAuthenticated`, `isAuthResolved`, `canUsePrivateApi`, `isPrivateApiPending`, `activeSessionId`) | `OxySession` (`@Observable`, `@MainActor`) | exists |
| cold boot, warm token, device-secret mint, CAS persist, 401 classification | `OxySession.boot`, `mintFromDeviceSecret`, `classifyMintFailure` | exists (2 of 4 lanes) |
| bearer + single-flight refresh | `OxyCredentials`, `TokenLane`, `RequestPolicy` | exists |
| `shared-device-adopt` lane + shared slot rules | none | **missing** |
| `commons-proof-signin` lane / `signInWithCommonsIdentity` | none | **missing** |
| Android client of `DEVICE_SESSION` / `IDENTITY` providers | none (only TS->Expo module `OxyDeviceSessionModule.kt`, `OxyIdentityModule.kt`) | **missing** |
| `CredentialStore` (Keystore) | protocol only; `FakeStore` in conformance | **missing** (app side) |
| `DeviceTokenMinter` (`POST /session/device/token`) | protocol only; `FakeMinter` | **missing** |
| `AuthTransport` over HTTP | protocol only; scripted in conformance | **missing** |
| `OxyProvider` | none (no view host) | missing, ASSUMPTION: replaced by an `@Observable` root that owns session + transport |
| `useAuth().signIn()` -> email/password/sign-up screens | `SignInFlow`, `SignUpFlow` (state machines, no views yet) | partial |
| "Sign in with Oxy" (delegate to Commons) | none | **missing** |
| `useOxy().user`, `GET /users/me`, `PUT /users/me` | none (`UserHandle` has handle rules only) | **missing** |
| `getAccountDisplayName`, handle fallback | `UserHandle.bloom` (handle); display name to check | partial |
| `getNativeLanguageName`, languages | `Languages.bloom` | exists (verify the function list) |
| `ProfileButton` / account dialog / switch / add account | none | **missing** |
| `useOxy().logout` | `OxySession.signOut()` ends the lane; server sign-out and store clearing are "the host's" (comment in `Session.bloom`) | partial |
| `authenticatedApiCall` | `OxySession.authorization()` + `RequestPolicy`; no HTTP caller | partial |
| `createLinkedClient` | `linkedSync` only | partial |
| `oxyServices.assets.*`, `useFileDownloadUrl` | none | missing |
| `oxyServices.appData` | none | missing |
| `oxyServices.billing.*` | none | missing |
| `useDisplayCurrency`, `useDisplayPrice`, `DisplayCurrencySelector` | none (needs `@peable.to/sdk/display` port) | missing |
| `useAccountColor`, `useAccountColorSave` | `accountColor`, `entitledAccountColors`, `accountColorUpdate` (OxyClient `AccountColors.bloom`), `OxyAccount.saveAccountColor` (OxyHost) | exists |
| `useUserByUsername`, `GET /profiles/username/:u` | none | missing |
| `useAppAssertion` | none | missing (Play Integrity as `extern native`) |
| `retryAfterSecondsOf` | `authFailure(... retryAfterSeconds)` in `Auth.bloom` | exists for auth calls |
| `OxyAccountUI` strings | 16 locales | exists |

Missing at the platform edge (what the request lists), confirmed absent by grep of
`packages/core/bloom` and `packages/services/bloom` for `devicesession`, `ContentResolver`, `HTTPClient`:
the provider client, an HTTP `AuthTransport`, an HTTP `DeviceTokenMinter`, a secure local store, the
adoption lane, the Commons proof lane, `GET /users/me`, the account switcher and the logout call
(`POST /session/logout` or equivalent: ASSUMPTION about the endpoint name, not checked).

### 2.3 The Android provider contract (FACT, copy exactly)

`packages/services/android/src/main/java/so/oxy/devicesession/OxyDeviceSessionProvider.kt`:
methods `read`, `write`, `clear`; extras `deviceId`, `deviceSecret`; answers `status` in
`present|absent|unavailable` (+ `deviceId`, `deviceSecret` or `reason`) for `read`, and `ok` (Boolean) for
`write` and `clear`. Authorities (`OxyDeviceSessionModule.kt` `HOST_AUTHORITIES`, in sweep order):
`so.oxy.commons.devicesession`, `so.oxy.commons.dev.devicesession`, `so.oxy.accounts.devicesession`,
`so.oxy.accounts.dev.devicesession`. Sweep rules: resolve with `resolveContentProvider`; a null answer or an
exception is `unavailable` (never `absent`); `unavailable` is sticky over the sweep; first `present` in
order wins; `write` goes to every installed host and a host that does not confirm is cleared, success needs
at least one confirmation and no stale host; `clear` goes to every installed host.

IDENTITY (`OxyIdentityModule.kt`, `OxyIdentityHostProvider.kt` in Commons): authorities
`so.oxy.commons.identity` then `so.oxy.commons.dev.identity`; `describe` -> `v`, `publicKey`;
`proveIdentity` with extra `challenge` -> `publicKey`, `signature`, `timestamp` (Long). Commons builds the
message `auth:${publicKey}:${challenge}:${timestamp}` itself. The TS flow
(`packages/core/src/api/auth.ts:1563`): `describe`, `POST /auth/challenge {publicKey}`, `proveIdentity`,
`POST /auth/verify {publicKey, challenge, signature, timestamp, deviceName?, deviceFingerprint?}`.
Caller check: `OxyCallerPolicy.resolveCaller` takes the package from the Binder uid, requires it in
`OXY_PACKAGES` and signed with the host's certificate; `ai.gemies.app` and `ai.gemies.app.dev` are in the
list (`security/OxyCallerPolicy.kt`). Gemies is never a host, so a native Gemies only needs the client half.

## 3. Migration order

Exit criterion for every phase: the same `.bloom` source compiles on the TS backend (`bloomc`, pinned
1.19.0) and the Kotlin backend, and prints the same conformance lines; no change to a published TS
signature unless a phase says so.

| # | Phase | Contents | Exit | Who |
|---|---|---|---|---|
| 0 | Contract freeze | provider protocol, TS surface of `@oxy.so/core/bloom` and `@oxy.so/services` recorded (this doc, section 5 of the plan) | `check:bloom` green with 1.19.0 | this branch |
| 1 | Device session client | module `OxyDeviceSession` (pure Bloom: slot read/join/publish rules, sweep over a provider port, IDENTITY proof flow, mirroring `CredentialStore`) and `.native("OxyPlatform")` Kotlin (`ContentResolver.call` and a JWT's base64url only); fake provider in conformance | conformance lines for read/write/clear/sweep/adopt/proof on TS and JVM | DONE in this branch |
| 2 | HTTP edge | module `OxyHost` in `packages/core/bloom-android`: `AuthTransport` and `DeviceTokenMinter` over Bloom `HTTPClient`; `CredentialStore` over the stdlib `SecureStore` (Keystore on Android, the same store a React Native build of the app writes) | mint, commit, 401 refresh and sign-out run against a fake server on the JVM | DONE in this branch (the stdlib secure store fits) |
| 3 | Minimum account UI | in `OxyAccountUI`: signed-out/signed-in state, "Sign in with Oxy" (delegate to Commons, fall back to `SignInFlow`), basic profile, sign out; switching accounts is the seam only | state machines in `checks/` print the same lines on every backend | DONE as state, not pixels; switching and the device's account list wait for phase 5 |
| 4 | Account data | `GET/PUT /users/me`, `GET /profiles/username/:u`, `getAccountDisplayName`, account colour, language | Gemies profile, settings and general screens read it | later |
| 5 | Account switcher | `GET /session/device/state`, `/accounts`, switch, add account | `ProfileButton` parity | later |
| 6 | Files, app data, billing, display currency | `assets.url/upload`, `appData`, `billing.*`, rates and `convertDisplayAmount` port | Gemies billing and attachment screens | later |
| 7 | App assertion | Play Integrity as `extern native` | `X-Oxy-App-Assertion` accepted by the API | later, owner decision |
| 8 | TS generation of the new modules | only if a TS consumer needs them; changes `@oxy.so/core/bloom` (additive) and needs a version bump the owner makes | `check:bloom` | later |

ASSUMPTION: phases 4 to 6 order follows what Gemies imports most (profile, then billing); the owner may
reorder by product need.

Decisions taken (the owner said "what you think best, nothing tricky"; each is recorded with its reason):
- **`FirstFactor.oxyIdentity`.** "Sign in with Oxy" is its own first factor; the host no longer passes
  `.emailCode`. Measured before adding it: no consumer of `FirstFactor` outside OxyCore, OxyAccountUI and
  their conformance programs (Mention, every Gemies worktree: none; api, contracts, commons, accounts:
  only the unrelated server function `completeFirstFactor`); the one exhaustive match (the conformance's
  `shownFactor`) got the case. The generated `@oxy.so/core/bloom` changes by one union member and
  type-checks. It is additive; a TypeScript consumer with an exhaustive `switch` over the union would
  need the new case, and none exists in the repositories read.
- **Sign-out is what the TS does.** `logout()` (services `useAuthOperations`) goes through
  `SessionClient.signOut`, `POST /session/device/signout {accountId}`, not `/session/logout/:id` (the
  first version of the host called that one; wrong). One line: *the active account leaves the device's
  one shared session for every official app; with none left the server revokes every holder's
  credential and this app sets its marker and clears its own credential; the shared slot is never
  cleared.* Details and the two places a native host cannot match (error text read as "invalid
  session"; a 2xx that is no device state) are in `SignOut.bloom`. Parity: the test runs the real
  `SessionClient.signOut`.
- **Adoption after a deliberate sign-out differs from the TS, on purpose.** Verified: core's
  `shared-device-adopt` lane never reads the sign-out marker (it relies on the server having revoked
  the slot's credential). `bootJoiningDevice` does not adopt while the marker is set, except to replace
  a credential the server just rejected (as TS's `rejectedLocalHolder`). They differ only when another
  app signed in after the sign-out and published a live credential: TS joins it, the native app waits for
  a sign-in here. Reason and the one-line change to match the TS are in `SharedMirroringStore.bloom`.
- Adopting before `OxySession.boot` (write the slot's credential into an empty local store, then boot)
  is not the TS order (TS mints with the shared credential, then `saveIfCurrent`); the outcome is the
  same to my reading of `refreshSharedDeviceArm` (`packages/core/src/session/refresh.ts:332`).

## 4. Android: permissions and queries from `Package.bloom`

Goal: the app declares `so.oxy.permission.IDENTITY` and `so.oxy.permission.DEVICE_SESSION`, and the
`<queries>` that make the six host authorities visible on Android 11+.

### 4.1 What the Expo path does today (FACT)

`packages/services/plugins/withOxySharedPermissions.js` (listed in Gemies `packages/app/app.json:98`)
does, for every Oxy app: `<permission android:name=... android:protectionLevel="signature">` for both
permissions, `<uses-permission>` for both, and
`<queries><provider android:authorities=.../>` for six authorities: `so.oxy.commons.identity`,
`so.oxy.commons.dev.identity`, `so.oxy.commons.devicesession`, `so.oxy.commons.dev.devicesession`,
`so.oxy.accounts.devicesession`, `so.oxy.accounts.dev.devicesession`. It also applies
`withOxyReleaseSigning`. `withSharedDeviceSessionProvider.js` is for the hosts only (Commons, Accounts):
it adds the exported provider with `android:permission="so.oxy.permission.DEVICE_SESSION"`; Gemies does not
use it. Every app declares the permissions so install order never matters; Android accepts the same
declaration from several packages with one certificate and rejects a different certificate
(`INSTALL_FAILED_DUPLICATE_PERMISSION`).

### 4.2 What `Package.bloom` can say today (FACT)

- Mention's `packages/frontend/Package.bloom` (`git -C /Users/nate/Developer/OxyHQ/Mention show
  origin/main:packages/frontend/Package.bloom`) declares
  `permissions: [..., "so.oxy.permission.IDENTITY", "so.oxy.permission.DEVICE_SESSION"]` inside
  `app: App(...)`. A string is a valid entry (`Permission::Android(String)`,
  `crates/lang/src/package.rs:338`).
- Hybrid RN build (`bloom build android`): `uses_permissions()` in
  `crates/bloomc/src/android/mod.rs:741` writes one `<uses-permission>` per entry. It emits nothing for
  `<permission>` or `<queries>`.
- Expo adoption (`adopt: Expo(overrides: "Native")`): `bloom init --adopt` copies the Expo manifest's
  `<queries>`, `<permission>` and `<uses-feature>` into an overrides manifest
  (`crates/bloomc/src/adopt.rs:285`), and the overrides become the debug and release build-type manifests
  (`mod.rs:1099-1112`). So a hybrid app can keep `<queries>` as hand-written XML, not as a `Package.bloom`
  setting.
- Native build (`bloom-native emit --target kotlin-compose --android-project`): the manifest is a fixed
  template, `crates/native/src/android.rs:689-707`: `INTERNET`, `ACCESS_NETWORK_STATE`, one activity,
  the `BloomPlatformInit` provider. `grep -n permission crates/native/src/android.rs` finds only those
  two lines. So **`App.permissions` is not read** by the 100 % native build, and there is no `queries:`
  and no `<permission>` declaration anywhere in `Package.bloom`'s `App`.
- Docs: `bloom-toolchain.mdx` documents `permissions: [.camera, .notifications]` and no `queries`.
- Mention's compose layer (`packages/frontend/Native/compose/`) holds Kotlin only (`Appearance.kt`,
  `MainActivity.kt`), no manifest overlay (FACT, `git ls-tree`).

All of this was read from the toolchain checkout
`/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/origin-main-src` (`ce354145`); the binary I run
is a newer local build (ASSUMPTION: same behaviour; I did not diff).

### 4.3 What is missing in Bloom (to write up in `docs/auth/bloom-native-gaps.md`)

1. `bloom-native --android-project` ignores `App(permissions:)`. Minimal reproduction: any package with
   `app: App(id: "x.y", permissions: [.camera, "so.oxy.permission.IDENTITY"])`, then
   `bloom-native emit --target kotlin-compose <pkg> --android-project out --app-id x.y` and read
   `out/app/src/main/AndroidManifest.xml`: no `CAMERA`, no `IDENTITY`.
2. There is no way to declare a signature permission (`<permission android:protectionLevel="signature">`)
   from `Package.bloom`, in either build.
3. There is no `queries:` (providers, packages, intents) in `App(...)`, in either build; only the Expo
   adoption path carries `<queries>`, as raw XML.
4. ASSUMPTION: the "no manifest overlay" state means a native app today needs a post-generation patch or
   a Bloom change; the smallest Bloom change is an `App(permissions:, declaredPermissions:, queries:)`
   emitted by both manifests plus a raw `manifestExtra` escape hatch.
5. The `.native(..., kotlin:)` Kotlin is not copied by the native backend (observed: an
   `extern native` function is emitted as a bare call, e.g. `readSlot("a")`, resolved in
   `so.oxy.bloom.std.*` or the caller's package; no code found in `crates/native/src` that copies a
   `.native` target's sources). Reproduction and workaround go in the gaps doc.

### 4.4 What a native Gemies manifest must end up with

Today's package id `ai.gemies.app` (and `ai.gemies.app.dev`), both in `OXY_PACKAGES`
(`packages/services/android/.../security/OxyCallerPolicy.kt`), so Commons and Accounts accept it as a
caller once it is signed with the Oxy ecosystem certificate. FACT: `withOxyReleaseSigning` fails the
release build unless the release key's SHA-256 is the ecosystem one (`oxyVerifyReleaseSigning`), because an
app that declares the permissions with another key would take ownership of them and block every correctly
signed Oxy app. A 100 % native build has no such guard (it is a Gradle edit made by an Expo plugin):
ASSUMPTION, needs a Bloom or CI equivalent before the first signed native build ships under the same id.

Required (FACT, from the plugin above):

```xml
<permission android:name="so.oxy.permission.IDENTITY" android:protectionLevel="signature" />
<permission android:name="so.oxy.permission.DEVICE_SESSION" android:protectionLevel="signature" />
<uses-permission android:name="so.oxy.permission.IDENTITY" />
<uses-permission android:name="so.oxy.permission.DEVICE_SESSION" />
<queries>
  <provider android:authorities="so.oxy.commons.identity" />
  <provider android:authorities="so.oxy.commons.dev.identity" />
  <provider android:authorities="so.oxy.commons.devicesession" />
  <provider android:authorities="so.oxy.commons.dev.devicesession" />
  <provider android:authorities="so.oxy.accounts.devicesession" />
  <provider android:authorities="so.oxy.accounts.dev.devicesession" />
</queries>
```

Keep the list in step with `HOST_AUTHORITIES` in `OxyDeviceSessionModule.kt`,
`COMMONS_AUTHORITIES` in `OxyIdentityModule.kt` and the plugin. The Kotlin comments say a test compares
them; I found only a length check of the plugin's list
(`packages/services/__tests__/plugins/withOxySharedPermissions.test.ts:84`), so that claim is
unverified. The Kotlin client in this branch repeats the same lists, and its conformance should pin them.

Never (FACT, `AGENTS.md`): do not `pm clear` or uninstall Commons on a device holding a real identity.

## 5. Public TypeScript surface

Plan, and what was done (the checks were run on this branch):

1. New code stays out of `Sources/OxyCore` (module `OxyDeviceSession`, and `bloom-android`), so
   `scripts/bloom.mjs` (which takes only `OxyCore` and what it imports) generates nothing new.
2. Run `BLOOMC=<1.19.0> node packages/core/scripts/bloom.mjs --check` before and after; it must stay
   silent and `git status` of `packages/core/src` must stay clean.
3. Compare `packages/core/dist`-less surface by text: the `exports` map of `packages/core/package.json`
   and `packages/core/src/bloom/index.ts` unchanged.
4. Nothing in `packages/services/src` or `packages/services/android` is edited; the Expo plugins and the
   provider Kotlin stay byte-identical.
