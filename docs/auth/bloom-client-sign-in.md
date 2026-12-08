# Oxy sign-in in pure Bloom (`OxyClient`, `OxyAccount`)

Status: branch `bloom`, 2026-12-08. Checked with `bloom check` and `bloom test` (Bun) on a local Bloom
toolchain, `check:bloom` with the pinned compiler 1.19.0, the TypeScript half of
`packages/core/bloom/conformance/run.sh`, and `bloom-native emit` (Kotlin generated, not compiled: no JVM on
the machine). **Never run against `api.oxy.so`, in a browser or on a device.**

Goal: Mention, then Gemies, sign in on the web (DOM) and on Android with one shared Bloom module, with no
session backend of their own.

## What an app writes

```swift
// Package.bloom
.package("OxyCore", path: "<oxy>/packages/core/bloom"),          // OxyCore, OxyDeviceSession, OxyClient
.package("OxyHost", path: "<oxy>/packages/core/bloom-android"),  // OxyAccount (Android and web)
```

```swift
import OxyCore
import OxyClient
import OxyHost

@State private var account = OxyAccount(clientId: "<the app's Oxy application id>")
.task { await account.start() }       // draw the skeleton while account.phase == .resolving
account.signInWithOxy()               // Android: Commons. Web: commonsMissing = true (see blockers)
account.auth.emailStart(...)          // the email screens' calls (SignInService), then account.didSignIn()
account.signOut()
let api = account.client(HTTPClient(baseURL: myAPI))   // bearer on every request, one refresh after a 401
```

`OxyAccount` exposes `phase` (`resolving`, `signedOut`, `signedIn(id)`, read from the session), `user`
(`OxyUser` from `GET /users/me`), `pending`, `commonsMissing`, `error` (`SignInFailure`), `signedOutReason`,
`session` and `auth`. Mention's `MentionSession`/`SessionBackend` and Gemies' `Session` can hand their work to
it; the names follow `AccountFlow`.

## Where each piece is, and its TypeScript source

| Piece | Bloom | Ported from |
|---|---|---|
| HTTP wire: `HttpAuthTransport`, `HttpDeviceTokenMinter`, `authenticatedSend/Get`, `OXY_API_URL`, 5 s request timeout | `packages/core/bloom/Sources/OxyClient/HttpWire.bloom` | `HttpService.ts` (`DEFAULT_REQUEST_TIMEOUT_MS`), `authenticatedFetch.ts`, `api/devices.ts` (`mintToken`) |
| Credential store over `SecureStore` (`oxy.auth.v1`) | `SecureCredentialStore.bloom` | `session/authStateStore.ts` |
| JWT claims, decoded in Bloom (base64url, UTF-8); Android's Kotlin decoder is gone | `TokenDecoder.bloom` | `utils/tokenClaims.ts` |
| Registry check, `GET /auth/oauth/client/:clientId` | `ApplicationLane.bloom` | `session/applicationSessionLane.ts` |
| Boot order: registry first, then the host's restore (warm token, mint), else signed out | `ColdBoot.bloom` | `boot/webSessionColdBoot.ts` |
| Proactive refresh: 60 s before `exp`, 1 s floor, 5 s to 5 min backoff | `RefreshScheduler.bloom` | `session/refresh.ts` (`startTokenRefreshScheduler`) |
| Typed user, display name, handle, avatar URL | `OxyUser.bloom` | `models/interfaces.ts`, `api/users.ts`, `utils/accountUtils.ts`, `api/assets.ts` (`url`) |
| Browser bridge, pure parts: S256 challenge (SHA-256, base64url), bridge URL, message verdict, `POST /session/device/join` | `BrowserBridge.bloom`, `Sha256.bloom` | `services/src/ui/oauth/browserBridge.ts`, `utils/oauthPkce.ts` |
| Sign-out of the device | `HostSignOut.bloom` | `SessionClient.signOut` |
| The account | `packages/core/bloom-android/Sources/OxyHost/OxyAccount.bloom` | `OxyProvider` + `useOxy()` |
| Web backend (`OxyWebHost`, localStorage) | `AccountBackend.bloom`, `OxyWebHost.bloom` | `session/webSession.ts` |
| Android backend (`OxyNativeHost`, Keystore, providers) | `AccountBackend.native.bloom`, `Sources/OxyAndroidHost/` | the Expo modules of `@oxy.so/services/android` |

`OxyClient` is a module of the OxyCore package, outside `@oxy.so/core/bloom`: `scripts/bloom.mjs` still takes
`OxyCore` only, and `check:bloom` is unchanged. Because that script builds the whole package with the pinned
1.19.0, `OxyClient` uses only what 1.19.0 knows (no `HTTPClient.authorizing`, no `utf16.codeUnits`, one
optional binding per `guard`, no required parameter after a defaulted one); `OxyAccount.client(_:)`, which
needs `authorizing`, lives in `OxyHost`.

Contracts: none changed. Endpoints, the `{data}` envelope, the storage names and the Android provider
contract are as before.

## Step status

1. Cross-platform transport: done (`OxyClient`; the `OxyHostKit` package is gone).
2. Registry check and boot order: done. Without a verdict (offline, 4xx, a record that does not parse, no
   client id) or in the OAuth lane, the boot ends signed out and no stored secret is read. The 12 s limit is
   held by the 5 s timeout of each of its two requests (no Task race in Bloom). Not ported: painting a cached
   session before the network, the OAuth return leg, the offline probe.
3. Refresh scheduler: done, without the re-arm on tab focus (no foreground event in Bloom).
4. One host: done (`OxyAccount`); `bloom-web` merged into `OxyHost`.
5. Typed user: done.
6. Web "Sign in with Oxy" and email screens: partial, stopped at the blockers below.

## What Bloom must add

| # | Need | Blocks |
|---|---|---|
| B1/B4 | Open a window synchronously from a press (`window.open('', name, features)`, then navigate it), read `message` events (origin, source window, data) and poll `closed`, from pure Bloom on the DOM renderer | the browser bridge and the OAuth popup |
| B2 | A secure random (`crypto.getRandomValues` / `SecureRandom`) in the stdlib | the PKCE verifier and `state` (bridge), the QR flow's `sessionToken` (`/auth/session/create`) |
| B3 | A raw `localStorage` read and write (no `bloom.secure:` prefix) | reading `oxy.auth.v1` / `oxy.auth.token.v1` of the React app on the same origin: a person signs in once more when the origin moves to Bloom |
| B8 | A `--lib` build that reads another package's module (Bloom #1509), and a pin newer than 1.19.0 | `OxyAccountUI` importing OxyCore and dropping its copy of the sign-in types, so an app can draw `SignInScreen` over `account.auth` (G11): the email screens' wiring |
| B9 | `bloom-native` resolving platform alternatives (`X.native.bloom` / `X.android.bloom` over `X.bloom`); today it emits every one, so a Kotlin build declares a type twice | `OxyHost` works around it with `nativeExclude:` |
| B10 | `bloom test` resolving a file that exists only as `X.native.bloom` or `X.web.bloom` (it looks for `X.bloom`) | `OxyHost` keeps Android's files in their own module, `OxyAndroidHost` |
| B11 | TS backend: a conformance's witness (`HttpAuthTransport$$AuthTransport`) is not imported into a file that only passes a value of the type on to a protocol parameter (`ReferenceError` at run time; `bloom check` passes) | `AccountBackend` builds its own `HttpAuthTransport` |
| B12 | A `Task` race or deadline (`withTimeout`, first of several) | a real 12 s overall boot limit |
| B13 | An app-foreground / tab-visible event | the refresh scheduler's re-mint on return |
| B14 | A QR code renderer (or a pure-Bloom encoder in the stdlib) | the cross-device QR sign-in on the web |
| (pin) | 1.19.0 lacks `HTTPClient.authorizing`, `utf16.codeUnits`; its TS backend stops on two optional bindings in one `guard` (G5) and on a required parameter after a defaulted one in a `.d.ts` | what `OxyClient` may use |

Not verified: a DOM build of the example app (it would fetch npm packages), a browser, the network, the JVM
run (`bloom-android/conformance/run.sh`: no JVM here), a device.
