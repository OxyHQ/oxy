# Oxy sign-in in pure Bloom (`OxyClient`, `OxyAccount`)

Status: branch `bloom`, 2026-12-08 (web sign-in finished the same day over Bloom `0cb629be2`). Checked with
`bloom check` and `bloom test` (Bun) on a local Bloom toolchain built from Bloom's `bloom` branch,
`check:bloom` with the pinned compiler 1.19.0, and `bloom-native emit` (Kotlin generated, not compiled: no
JVM on the machine). **Never run against `api.oxy.so`, in a browser or on a device.** The web half needs a
Bloom with `SecureRandom`, `RawLocalStorage`, `withTimeout`, `AppLifecycle`, `Browser`/`PopupWindow` and
`QRCode` (Bloom `96e75d92d`, not yet in a release).

Goal: Mention, then Gemies, sign in on the web (DOM) and on Android with one shared Bloom module, with no
session backend of their own.

## What an app writes

```jsonc
// bloom.json's "dependencies" (Package.bloom: `.package("OxyCore", path: "<oxy>/packages/core")`)
"OxyCore": { "path": "<oxy>/packages/core" },   // core's Bloom package: OxyCore, OxyDeviceSession, OxyClient, OxyHost (OxyAccount)
```

Until 2026-12-08 this was two packages, `packages/core/bloom` (OxyCore) and `packages/core/bloom-host` (OxyHost);
both are now core's one Bloom package, `packages/core/bloom.json` beside `package.json`. The module names an app
imports did not change.

```swift
import OxyCore
import OxyClient
import OxyHost

// redirectUri: the app's exact registered redirect URI; by default the page's origin on the web (Browser.origin)
@State private var account = OxyAccount(clientId: "<the app's Oxy application id>")
.task { await account.start() }       // draw the skeleton while account.phase == .resolving
Button("Sign in with Oxy") { account.pressSignInWithOxy() }   // in the press: the web's bridge window
if let qr = account.qr { QRCodeView(code: qr.code) }          // the QR while Commons on a phone approves
account.cancelSignIn()                // the person chose another way
account.auth.emailStart(...)          // the email screens' calls (SignInService), then account.didSignIn()
account.signOut()
let api = account.client(HTTPClient(baseURL: myAPI))   // bearer on every request, one refresh after a 401
```

`OxyAccount` exposes `phase` (`resolving`, `signedOut`, `signedIn(id)`, read from the session), `user`
(`OxyUser` from `GET /users/me`), `pending`, `commonsMissing`, `qr` (`OxyQRSignIn`: the `QRCode` of the
request's `qrPayload`, its `approvalUrl`, `authorizeCode`, its short `userCode` (`XXXX-XXXX`, none from an older server) and expiry), `error` (`SignInFailure`; the QR's
`denied`, `expired`, `unsupported-flow`, `claim-failed`), `signedOutReason` (`deadline` when the boot passed
12 s), `session` and `auth`.

"Sign in with Oxy", in order, as `OxyContext` and the account dialog do it:

1. **The browser bridge (web).** In the press, before anything is awaited, when there is a `redirectUri`
   (the app's, else the page's origin, `Browser.origin`), it is not on `auth.oxy.so` and this origin holds
   no device credential: an empty 1×1 window
   named `oxy-bridge`, centred (`PopupWindow.open`). Then `runBrowserBridge` sends it to
   `auth.oxy.so/bridge?client_id&redirect_uri&state&code_challenge&code_challenge_method=S256` (verifier
   64 random bytes, `state` 32, base64url), waits 15 s for the one `oxy:bridge:code` / `oxy:bridge:error`
   message from that window and origin with that `state` (a window that closes first is `closed`, after the
   messages it posted), closes it, and redeems the code at `POST /session/device/join`. The credential is
   kept unless a sign-in wrote one meanwhile, and the mint follows (`adoptBrowserDevice`): signed in at
   once when the browser already is. A blocked window or any failure only means the app goes on.
2. **Commons' identity (Android).** As before.
3. **The QR (both).** A secret token drawn here (`SecureRandom.hex(byteCount: 32)`), registered at
   `POST /auth/session/create` with `clientId` and a 5 min expiry; `qr` is shown; `GET
   /auth/session/status/:token` every 4 s (`OXY_QR_POLL_MS`; the React dialog wakes on the `/auth-session`
   socket and polls every 12 s behind it, and Bloom has no socket client for it here); on approval one
   `POST /auth/session/claim` with this device's proof, committed as `.oxyIdentity`. Denied, expired or
   OAuth-only requests end with that `error`; a request that cannot be created leaves only
   `commonsMissing`. Not done: the push delivery (`/auth/session/deliver`, it needs a bearer) and withdrawing
   an abandoned request. Mention's `MentionSession`/`SessionBackend` and Gemies' `Session` can hand their work to
it; the names follow `AccountFlow`.

## The account dialog (`OxyServices`' `OxyAccountSheet`)

An app shows Oxy's sign-in as the React apps do (`useAuth().signIn` → `openAccountDialog('signin')`): one sheet
at its root, and every "Sign in" opens it from its press.

```jsonc
"OxyServices": { "path": "<oxy>/packages/services" },   // bloom.json, beside OxyCore
```

```swift
import OxyAccountSheet
OxyAccountSheet(account: session.account) { AppRoot() }   // the root, once (appName: "…" names the app)
Button("Sign in") { session.account.openSignIn() }       // any press: the bridge window opens here
```

`openSignIn()` starts the browser bridge in the press (`startBrowserBridge`, as `openClassifiedAccountDialog`
does) and sets `signInOpen`; a browser already signed in to Oxy signs the page in and the dialog closes by
itself (every sign-in sets `signInOpen` false). Below `md` it comes from the bottom (Bloom's `.sheet`); from
`md` it is the centred card (Bloom's `Dialog`, 420 wide, 880 for the split card), as `presentDetached`'s
`{ base: 'bottom', md: 'center' }`. It draws `OxyAccountDialog` under its bar (back, the request's title,
close):

- a phone or a narrow window: OxyAccountUI's `SignInSteps` (the Oxy mark, "Continue with Oxy", "or continue
  with", the email or username, "Create account", the terms); "Continue with Oxy" is `signInWithOxy()` in its
  press (no second bridge window once the opening ran one), then the request view (`SignInRequest`: the QR,
  "Preparing request", "Try again", "Having trouble?" → "Get Commons");
- the web from `md`: the split card, the form beside the embedded QR (`InlineCommonsQR`, `requestQR()`: the
  QR alone, renewed when it expires); the React card's photo carousel is not drawn (a muted column);
- "Create account": `SignUpScreen` over `SignUpFlow` (username, date of birth, email, code).

A failed request is a toast (`signInFailureText`), never inline. Its close button and Escape call
`closeSignIn()`, which ends a waiting QR; a tap outside does not close the card.

Two gaps of Bloom's DOM renderer shape the screens: it draws no `Field`, `InputOtp`, `DatePicker` or labelled
`Divider`, so they are `FlowField`, `CodeInput` (a `one-time-code` text field on the web), `BirthdatePicker`
(a `YYYY-MM-DD` field on the web) and `LabeledDivider`; and a web build registers only the app's own string
catalogs, not those of a package it depends on by path, so every string names its English text as its
`defaultValue` (`EnglishText.bloom`, generated by `scripts/bloom-strings.mjs`) and the dialog reads English on the
web until Bloom registers a dependency's catalogs too.

Locally the bridge refuses `http://localhost:<port>` until that origin is a registered redirect URI of the
app's Oxy application (Oxy Console); until then it answers `oxy:bridge:error`, the window closes and the
dialog stays on its ways in (the QR, the email). Nothing signs in by pretence.

## Where each piece is, and its TypeScript source

| Piece | Bloom | Ported from |
|---|---|---|
| HTTP wire: `HttpAuthTransport`, `HttpDeviceTokenMinter`, `authenticatedSend/Get` (the API URL is the app's `BuildConfig.oxyApi`, handed to `OxyAccount`; no default), 5 s request timeout | `packages/core/lib/OxyClient/HttpWire.bloom` | `HttpService.ts` (`DEFAULT_REQUEST_TIMEOUT_MS`), `authenticatedFetch.ts`, `api/devices.ts` (`mintToken`) |
| Credential store over `SecureStore` (`oxy.auth.v1`), Android | `SecureCredentialStore.bloom` | `session/authStateStore.ts` |
| The web's credential, the React app's two keys read raw (`oxy.auth.v1`, `oxy.auth.token.v1`) | `lib/OxyHost/WebCredentialStore.web.bloom` | `session/authStateStore.ts` (`createWebAuthStateStore`) |
| Cross-device QR: `/auth/session/create`, `status/:token`, `claim` | `CommonsSignIn.bloom` | `api/auth.ts` (`AuthCommonsApi`, `claimSession`), `accountDialogController.ts` |
| The bridge's run (popup, PKCE pair, `state`, the message, the deadline) | `lib/OxyHost/BrowserBridgeRun.web.bloom` | `services/src/ui/oauth/browserBridge.ts` (`runBrowserBridge`) |
| JWT claims, decoded in Bloom (base64url, UTF-8); Android's Kotlin decoder is gone | `TokenDecoder.bloom` | `utils/tokenClaims.ts` |
| Registry check, `GET /auth/oauth/client/:clientId` | `ApplicationLane.bloom` | `session/applicationSessionLane.ts` |
| Boot order: registry first, then the host's restore (warm token, mint), else signed out | `ColdBoot.bloom` | `boot/webSessionColdBoot.ts` |
| Proactive refresh: 60 s before `exp`, 1 s floor, 5 s to 5 min backoff, and on return to the front (`onForeground`, from `AppLifecycle` in `OxyAccount`) | `RefreshScheduler.bloom` | `session/refresh.ts` (`startTokenRefreshScheduler`, `onFocus`) |
| Typed user, display name, handle, avatar URL | `OxyUser.bloom` | `models/interfaces.ts`, `api/users.ts`, `utils/accountUtils.ts`, `api/assets.ts` (`url`) |
| Browser bridge, pure parts: S256 challenge (SHA-256, base64url), bridge URL, message verdict, `POST /session/device/join` | `BrowserBridge.bloom`, `Sha256.bloom` | `services/src/ui/oauth/browserBridge.ts`, `utils/oauthPkce.ts` |
| Sign-out of the device | `HostSignOut.bloom` | `SessionClient.signOut` |
| The account | `packages/core/lib/OxyHost/OxyAccount.bloom` | `OxyProvider` + `useOxy()` |
| App assertions (ADR 0045): `OxyAccount.appAssertion()` and `appAssertionHeaders()`; the exchange (`obtainAppAssertion`: the origin on the web, a Play Integrity token over the challenge's `requestHash` on Android through Bloom's `AppIntegrity`; iOS's App Attest later) | `AppAssertion.bloom`, `OxyAccount.bloom` | `services/src/ui/appAssertion/appAssertionManager.ts` |
| Web backend (`OxyWebHost`, the bridge) | `AccountBackend.bloom`, `OxyWebHost.web.bloom` | `session/webSession.ts`, `OxyContext.tsx` (`startBrowserBridge`) |
| Native backend (`OxyNativeHost`, Keystore or Keychain, providers on Android) | `AccountBackend.native.bloom`, `OxyNativeHost.native.bloom`, `ProviderPort.android.bloom`, `ProviderPort.ios.bloom`, `modules/OxyPlatform` | the Expo modules of `@oxy.so/services/android` |

`OxyClient` and `OxyHost` are modules of core's Bloom package, outside `@oxy.so/core/bloom`: `scripts/bloom.mjs`
takes `lib/OxyCore` only, and `check:bloom` is unchanged. `OxyClient` still keeps to what the pinned 1.19.0
knows (no `HTTPClient.authorizing`, no `utf16.codeUnits`, one optional binding per `guard`, no required parameter
after a defaulted one); `OxyAccount.client(_:)`, which needs `authorizing`, lives in `OxyHost`.

Contracts: none changed. Endpoints and their shapes, the `{data}` envelope, the storage keys and
`PersistedAuthState`, the bridge's parameters and messages, and the Android provider contract are as
before. The web now keeps the credential in the React app's own keys (it was `bloom.secure:oxy.auth.v1:state`
before, which is still read once and moved); the sign-out marker stays Bloom's (`bloom.secure:oxy.auth.v1:signed-out`),
as the React web store keeps none. Nothing navigates the page, signs in by itself or uses `prompt=none`; the
registry's verdict still comes before any stored secret is read.

## Step status

1. Cross-platform transport: done (`OxyClient`; the `OxyHostKit` package is gone).
2. Registry check and boot order: done. Without a verdict (offline, 4xx, a record that does not parse, no
   client id) or in the OAuth lane, the boot ends signed out and no stored secret is read. The 12 s limit is
   now a real deadline (`withTimeout` around `bootApplicationSession` in `OxyAccount.start`): past it the
   boot is abandoned and the account is signed out (`deadline`), and a boot that answers later never
   overwrites what came after it. Not ported: painting a cached session before the network, the OAuth
   return leg, the offline probe.
3. Refresh scheduler: done, with the re-mint on return to the front (`TokenRefreshScheduler.onForeground`,
   called from Bloom's `AppLifecycle`: page visibility on the web, started activities on Android).
4. One host: done (`OxyAccount`); `bloom-web` merged into `OxyHost`.
5. Typed user: done.
6. Web "Sign in with Oxy": done by code (the bridge, the React app's session keys, the QR, the deadline,
   the foreground refresh), tested with Bun over stand-in transports; not run in a browser or against the
   API. `OxyAccountUI` imports OxyCore since 2026-12-08 (G11 closed: services' `check:bloom` stages OxyCore's
   module beside it for the pinned 1.19.0); wiring the email screens to `account.auth` in an app is still to do.

## What Bloom must add

State on Bloom's `bloom` branch (2026-12-08). "Done" means in Bloom's sources with tests, not yet released;
the packages here that use it are checked with a toolchain built from that branch.

| # | Need | Blocks | State |
|---|---|---|---|
| B1/B4 | Open a window synchronously from a press, read its `message` events and its `closed` | the browser bridge and the OAuth popup | Done: `PopupWindow.open(name:width:height:)`, `navigate(to:)`, `next(cancellation:)` (`PopupEvent.message(origin:data:)`, `.closed`), `close()`, and `Browser.open(_:)` (a Custom Tab on Android). Used by `BrowserBridgeRun.bloom`. iOS pending |
| B2 | A secure random in the stdlib | the PKCE verifier and `state`, the QR's `sessionToken` | Done: `SecureRandom.bytes`, `string(length:alphabet:)`, `hex(byteCount:)`, `base64URL(byteCount:)` (`crypto.getRandomValues`, `SecureRandom`, `SecRandomCopyBytes`) |
| B3 | A raw `localStorage` read and write | sharing `oxy.auth.v1` / `oxy.auth.token.v1` with the React app | Done: `RawLocalStorage.string/set/remove`; used by `WebCredentialStore` |
| B8 | A `--lib` build that reads another package's module, and a pin newer than 1.19.0 | `OxyAccountUI` importing OxyCore (G11) | Done in Bloom (`--lib` compiles a `path:` dependency into `deps/`, or imports `<npm>/bloom`). The services change is done without it (its check stages OxyCore); the pin is still 1.19.0 |
| B9 | `bloom-native` resolving platform alternatives | `OxyHost`'s `nativeExclude` workaround | Done (Bloom `9f149d384`): `AccountBackend.bloom` left `nativeExclude` |
| B10 | `bloom test` resolving a file that exists only as `X.native.bloom` / `X.web.bloom` | Android's host as platform files of `OxyHost` | Done (Bloom `b5c8af1e2`); `OxyAndroidHost` is now `OxyHost`'s `*.android.bloom` files |
| B11 | TS backend: a conformance's witness not imported into a file that only passes a value on | `AccountBackend` builds its own `HttpAuthTransport` | Open (not in this round) |
| B12 | A `Task` race or deadline | a real 12 s boot limit | Done: `withTimeout(_:_:)`, `TimeoutError`; used by `OxyAccount.start` and the bridge |
| B13 | An app-foreground / tab-visible event | the refresh on return | Done: `AppLifecycle.onForeground/onChange/isForeground`; iOS pending |
| B14 | A QR renderer or encoder | the cross-device QR on the web | Done: `QRCode.encode(_:correction:)` (pure Bloom) and `QRCodeView` (flow layout) |
| (pin) | 1.19.0 lacks `HTTPClient.authorizing`, `utf16.codeUnits`, the primitives above; G5 | what `OxyClient` may use | Open: `OxyClient` still keeps to 1.19.0; everything that needs the primitives is in `OxyHost` |

Found on the way (Bloom, not fixed here): a private class's method in one standard library file shadowed a
same-named method of another file's type (`QRGrid.set` broke `KeyValueStore.set` in `Appearance.bloom`), so
`QRCode.bloom`'s helpers carry a `grid` prefix.

Not verified: a DOM build of the example app (it would fetch npm packages), a browser (the popup, the
`postMessage`s, `localStorage` shared with a React page), the network (`api.oxy.so`, `auth.oxy.so/bridge`),
the JVM run (`packages/core/conformance/android/run.sh`: no JVM here, so no Kotlin was compiled), a device, iOS.
