# Plan: Oxy sign-in and sign-up as Bloom screens

- Status: proposal (plan PR, doc only). Lane: oxy-services-bloom-1.
- Date: 2026-12-01
- Builds on: Bloom [ADR 0004](https://github.com/OxyHQ/Bloom/blob/main/docs/adr/0004-leaving-react.md)
  (leaving React; D2 and D5 put `@oxy.so/services` in Bloom, in this repo),
  [ADR 0030](../../adr/0030-email-code-password-authenticator.md) (the sign-in steps, D2: nothing
  says whether an account exists), [ADR 0040](../../adr/0040-one-email-several-accounts.md) (one
  email, several accounts), [ADR 0066](../../adr/0066-first-party-services-act-for-people-without-permissions.md)
  (first-party never asks for permissions), [ADR 0067](../../adr/0067-age-bands-and-accounts-below-the-minimum-age.md) (age band at sign-up), [ADR 0029](../../adr/0029-one-oxy-session.md) (the bridge).
- Replaces, for first-party apps, the React screens in `packages/services/src/ui/components/signIn/`
  (`OxySignInPanel`, `OxySignUpPanel` and their parts), which `openAccountDialog('signin' | 'signup')`
  and `OxyAuthChooser` present today.

## Goal

The Oxy sign-in and sign-up screens, written once in `.bloom`, run in three places:

- on the web through Bloom's DOM renderer (no React, React DOM or react-native-web in the page);
- on Android through the Kotlin + Compose backend (the native Mention);
- inside today's React dialog, mounted through the DOM interop host, so that apps still on React
  draw the same screens while they move.

They have the same flows, copy, translations, states and server calls as the React screens. On the
web they are pixel-identical to the React screens. On Android they follow the app's look. Like the
React screens, they never reveal whether an account exists.

## The flows (what exists today, and therefore what is ported)

From `OxySignInPanel.tsx` and `OxySignUpPanel.tsx` at `48176f777`. There is **no passkey** step:
ADR 0030 D8 deleted passkeys (routes, tables, SDK, UI), and this plan does not bring them back.
There is no separate "recovery" flow either: per ADR 0030 D1, someone who lost their password
signs in by email ("Forgot password?" sends the sign-in email).

### Sign in (`signin.*`)

| Step | What the person sees | Call | Next |
|---|---|---|---|
| `picker` | "Choose an account" for the device's accounts ("Continue as …"), then "Use another account". Shown only when signed out on a returning device | `chooseContext(contextId)`: the device directory | signed in, or a running request, or `start` pre-filled with the handle |
| `start` | Oxy mark, the title (or "Add another account" when signed in), the subtitle naming the app, "one account" line. The Commons way in: on the web from `md`, the embedded QR over the photo carousel in the split card's right column; below `md`, "Continue with Oxy" and "or continue with"; on a phone, "Continue with Oxy", or "Get Commons" when Commons is not installed. Then "Email or username", Continue, "Don't have an account?", Create account, the Terms line | `POST /auth/signin/email/start` (with the device proof) | `check-email`, or "try again later" (`retryLater`) |
| `check-email` | "Check your email" for the identifier ("if an account matches"). A 6-digit code field, with "Does your code have letters?" switching to the 10-character long code (`XXXXX-XXXXX`). Resend, with a 30 s cooldown. "Use your password instead". "Use a different account" | `…/confirm` with the typed code; `…/collect` polled every 2 s for a link opened in this browser | a session, `choose`, or `second-factor` |
| `choose` | "Which account?", listing the email's accounts (ADR 0040) | `…/choose` | a session or `second-factor` |
| `password` | "Enter your password", for the identifier. "Forgot password?" sends the sign-in email | `POST /auth/signin/password` | a session or `second-factor` |
| `second-factor` | The authenticator's 6 digits, or a backup code (10 characters) | `POST /auth/signin/second-factor` | a session |
| `qr` (active request) | The Commons request: waiting, approved, expired, with "Having trouble?" alternatives | the account dialog controller's device flow | a session |

These apply at every step, as they do today:

- **A 429 is a wait, not a mistake.** It shows as a countdown notice above the action it holds
  back, and the action is disabled until the countdown ends.
- **Other failures are one generic message**, in the field's error line.
- **One sign-in ends once.** The typed code and the opened link can race, and only one of them
  commits.
- **The step survives a remount.** The responsive dialog swaps its tree at `md`, and the step must
  not be lost when it does (`signInFlowStore`).
- **The request secret stays in memory.** It is never written to storage.

### Sign up (`signup.*`, `emailCode.*`, `usernamePolicy.*`)

username → date of birth → email → code → signed in. The progress bar has four segments.

| Step | Details | Calls |
|---|---|---|
| `username` | Policy checked locally first. Live availability ("available" / "taken"), sharing the ten-lookups-a-minute budget with submit. An optional profile preview (`handlePreviewTemplate`). "Create it in Commons instead". "Already have an account? Sign in" | `checkUsername` |
| `birthdate` | Date picker, plus the guardian note (ADR 0067: below the minimum age, the account is supervised) | none |
| `email` | Address checked with `emailAddressCheck`, plus the "add a password later" note. A taken address gets a notice by mail, not an error here (ADR 0030 D2) | `POST /auth/email/verify/start` (`purpose: signup`) |
| `code` | The emailed code, plus "Change email" | `…/verify/confirm` → ticket → `POST /auth/signup` |

The errors route to the step they belong to:

- `usernameTaken`, or a server-refused name → back to `username`, with the reason.
- An expired ticket → back to `email`.

### Out of the first deliverable

These stay on React until their own phase, below:

- The signed-in account menu and switcher (`AccountsMenuView`).
- The sign-in security settings (password, authenticator, email change, reauth) and account
  deletion.
- Commons linking.

## Where each piece lives

The packaging follows ADR 0004 D5: the source is written in Bloom in this repo, and the TypeScript
package is generated from it.

> Update 2026-12-08: as built, the package is services' own folder (`packages/services/bloom.json`, package
> `OxyServices`, depending on core's Bloom package at `../core`), and the module is `ui/OxyAccountUI`. The tree
> below is the original plan.

```
packages/services/bloom/
  Package.bloom                    name "OxyAccountUI"; depends on Bloom and on OxyCore (path: ../../core/bloom)
  Sources/OxyAccountUI/
    SignInFlow.bloom               @Observable @MainActor model: the step enum, timers, the one-finish latch
    SignUpFlow.bloom               the same for sign-up
    OxyAuthState.bloom             what views read of the session (`useAuth()`'s names), @Environment(\.oxyAuth)
    AuthShell.bloom                header (mark, 48/800 title, 18px description), 448 column, split card, terms
    FlowParts.bloom                field, code field, primary action, notice, note, progress, subtle link
    SignInScreen.bloom             the steps of the sign-in table
    SignUpScreen.bloom             the steps of the sign-up table
    AccountPicker.bloom            phase 2
    CommonsQr.bloom                phase 2 (QR plate, renew, withdraw)
  Resources/Localizable/<locale>.json   generated from core's 16 dictionaries (slices only)
  Tests/OxyAccountUITests/         flow-model tests, run on the TS and Kotlin backends
scripts/bloom-strings.mjs          core i18n slices → string catalogs; CI fails if stale
```

- **The strings have one source.** Core's `src/i18n/locales/*.ts` remain the source of truth. The
  catalogs are generated from the keys the screens use (about 110: `signin.*`, `signup.*`,
  `emailCode.*`, `usernamePolicy.*`, plus the `accountSwitcher.*` and `common.*` keys they touch).
  The `{{var}}` placeholders map to the catalog's interpolation. A gate checks that no key is
  missing in any locale.
- **OxyCore owns the network and the session; services owns only the UI** (main's ruling,
  2026-12-02). `OxySession` (core 7.71.0, observable with `commit` in 7.72.0) and `OxyAuth`
  (core 7.73.0, below) are core's. The screens compile against core's `SignInService` protocol,
  with a fake for tests, so this lane is never blocked on the network side.
- **Distribution (decided by main, 2026-12-01).** `@oxy.so/services` ships `bloom/` in its
  `package.json#files`. This is additive: there is no `exports`, subpath or peer change, and the
  packed tarball is verified. A consuming Bloom package (Mention's `packages/web-dom`, the Android
  app) depends on `.package("OxyAccountUI", npm: "@oxy.so/services")`. There is no separate
  package: the owner wants fewer packages.

### `OxyAuth` and `SignInService` (agreed with oxy-core-bloom-6, 2026-12-02)

The calls belong to a sibling of the session, `OxyAuth` in OxyCore (core 7.73.0): they are
anonymous, and the request id and secret are held in memory only. `OxySession` keeps the session
(account, token, refresh, sign-out) and `commit`, the one bridge between the two. The protocol and
its types live in core's `SignIn.bloom` (7.72.0); services' copy goes when its package imports
OxyCore.

```swift
public protocol SignInService {
  func emailStart(_ identifier: String) async throws -> EmailSignInStart          // requestId, requestSecret, retryLater
  func emailConfirm(_ request: EmailRequest, code: String) async throws -> SignInStep
  func emailCollect(_ request: EmailRequest) async throws -> SignInStep?          // none while pending
  func emailChoose(_ request: EmailRequest, userId: String) async throws -> SignInStep
  func passwordSignIn(identifier: String, password: String) async throws -> SignInStep
  func completeSecondFactor(challengeId: String, code: String) async throws -> SignInStep
  func usernameAvailable(_ username: String) async throws -> Bool
  func startSignupVerification(email: String) async throws -> String              // verificationId
  func confirmVerification(_ verificationId: String, code: String) async throws -> String  // ticket
  func signUp(_ request: SignUpRequest) async throws -> SignInStep
  func commit(_ grant: SessionGrant, firstFactor: FirstFactor) async throws        // handleWebSession's job
}
public enum SignInStep { case session(SessionGrant), chooseAccount([AccountOption]), secondFactor(challengeId: String) }

/// The host's HTTP client: anonymous (no bearer), no cache, no retry.
public enum AuthReply { case answered(Int, JSONValue, Double?) /* status, body, Retry-After s */; case unreachable }
public protocol AuthTransport { func send(_ method: String, _ path: String, _ body: JSONValue?) async -> AuthReply }

@MainActor @jsClass
public final class OxyAuth: SignInService {
  public init(session: OxySession, transport: AuthTransport)
}
```

- Every failure is one `SignInFailure` (the API's code, the status, `Retry-After`, and `field`
  and `detail` for a refused username), mapped from the raw `AuthReply` in Bloom, so the parsing
  is the same on TS and Kotlin. The screens never show the server's message.
- The device proof is the stored device credential: `OxySession.deviceProof()` (its store's
  `deviceId` and `deviceSecret`), read by OxyAuth and added by `signInEnvelope`, which is pure
  Bloom. The screens never see it.
- OxyAuth never plants a token: a `.session(SessionGrant)` is planted only by `session.commit`.
- Nothing says whether an account exists (ADR 0030 D2): OxyAuth passes the server's answers
  through and nothing more. There is no consent or scope step (first-party, ADR 0066).
- Parity is checked with a fake transport: the same requests from core's TS `oxy.auth.*` and from
  OxyAuth on TS and Kotlin.

## How each platform gets them

| Platform | How | Owner of the host side |
|---|---|---|
| Web, Mention `/signin` and `/signup` | Two pages in Mention's `packages/web-dom` (`pages.json`), built with `bloom build web --renderer dom`. lang-dom-mention-1 adds the routes on React first. They switch to these pages once every gate below passes, one route at a time, behind `MENTION_WEB_DOM_ROUTES` | lang-dom-mention-1 |
| Web, apps still on React | `OxyAccountDialogScreen` mounts the DOM view through Bloom's React interop host for the `signin` and `signup` views, behind a provider flag (default off until parity) | this lane |
| Android, native Mention | `SignInScreen` and `SignUpScreen` compiled to Kotlin, as a native route in the Compose host (NavigationStack on Compose, Bloom #1266). On success the session is committed to the Kotlin `OxySession`, which hands it to the React Native side while the app is hybrid | lang-native-host-2, native-land-1 |

The look:

- **Web:** the React screens exactly. That means the dialog's responsive chrome (bottom sheet below
  `md`, a centred card from `md`, `maxWidth` 420, growing to the 880 split card) on a page host.
- **Android:** the app's look (glass chrome, Bloom tokens, the app's colour scheme), the same
  copy and steps, and the platform's own text fields, IME actions and autofill.

## Renderer and compiler gaps (requests to the owning lanes)

What the screens draw, against what each backend draws on `main` today (DOM runtime
`packages/bloom-language/src/dom/nodes.ts`; Kotlin `crates/native/runtime/android/.../Views.kt`):

| Needed | DOM | Kotlin | Ask |
|---|---|---|---|
| `TextField` with label, hint, error, `maxLength`, keyboard type, `autoFocus`, submit | missing | `TextField` (check hint, error, IME) | lang-dom-8; native-land-1 |
| Secure entry (`autocomplete=current-password`, `username`, `one-time-code`, `email`) | missing | autofill hints | lang-dom-8; native-land-1 |
| `InputOtp` (digits or alphanumeric, grouping, paste, complete callback) | missing | missing | lang-dom-8; native-land-1 |
| `Field`, `Admonition` (notice), `Divider` with a label | `Admonition` yes, the rest missing | `Divider` only | lang-dom-8; native-land-1 |
| Wizard progress (four segments) | missing | missing | both |
| `DatePicker` | missing | missing | both |
| Text with link runs (Terms, Privacy) and `openURL` | check | `\.openURL` (#1251) | lang-dom-8 |
| Oxy logo (SVG), photo carousel (auth artwork) | missing | `Image` | both (phase 2 for the carousel) |
| A QR code node (black on a white plate) | missing | missing | phase 2, both |
| `toast` | missing | missing | both |
| Focus: move focus to a new step's title (`tabIndex -1`), focus trap in the dialog | partial (Dialog) | n/a | lang-dom-8 |
| Timers in an `@Observable` (countdowns, the 2 s poll) cancelled with the view | check `Task.sleep` cancellation on both | check | core24 |

Each gap gets an issue on its owner's lane with the React screen's exact behaviour. Compiler gaps
found while writing the screens go to core24.

## The no-enumeration guarantee

The guarantee is that the screens never branch on whether an account exists. Nothing in the
server's answers says so (ADR 0030 D2), and the port must not invent a difference. The flow model
is held to this:

- **One check-email path.** The identifier step goes to `check-email` for every accepted `start`.
  The copy says "if an account matches".
- **Failures are one generic message per kind.** The model has no state, string or timing that
  depends on the account, so a wrong password, an unknown name and an account without a password
  read the same.
- **A test pins it.** A flow-model test (run on TS and Kotlin) drives a known and an unknown
  identifier against the same fake server answers and asserts the same sequence of visible
  states.
- **The calls are the same.** A request-log diff between the React screens and the Bloom screens
  for the same scripted sessions must match: the same endpoints in the same order, with the same
  bodies apart from secrets. Secrets are redacted before comparing and never printed.
- **First-party asks for nothing.** There is no scope, consent or "allow" step anywhere in these
  screens (ADR 0066).

## Parity gates (each one blocks its PR)

| Gate | How |
|---|---|
| Pixels, web | Mention's `packages/web-dom/scripts/gate.mjs --parity`. The React reference is the same screen on a React page host, and the DOM page is the Bloom screen. Viewports 412×915 and 1280×900, light and dark, **0 differing pixels**, for every state: `start`; `check-email` (6-digit, long code, resend cooldown, resent notice, rate-limited, error); `choose`; `password` (and its error); `second-factor` (TOTP, backup); sign-up `username` (empty, available, taken, policy error), `birthdate`, `email`, `code`. Each state is reached with fixture API answers |
| Keyboard and accessibility | Scripted for each state: Tab order, Enter submits, Space activates, focus lands on the new step's title, every control has a role and a label. The accessibility tree (role, name, state) is compared between React and DOM and must be equal |
| Calls | The request-log diff above, for each flow |
| No React | The page's module list holds no `react`, `react-dom`, `react-native`, `react-native-web` or `scheduler` |
| Console | No console error, failed request or response of 400 and up, other than the fixture's intended errors |
| Size and speed | JS bytes no more than the React page's; median time to ready of 5 interleaved loads no worse (gate.mjs's allowance) |
| Translations | Every locale renders every state without a missing key. RTL (`ar-SA`) is checked in the pixel gate as a third pass |
| Android | Emulator first, then the device lane: screenshots of each state in light and dark, reviewed against the app's look; TalkBack labels; IME actions; autofill of username, password and one-time code; font scales 1.0 and 1.3 |
| Flow model | Bloom tests on TS and Kotlin print the same lines (as core's conformance does) |
| Consumer check | On every PR, the Mention consumer check: pack the touched oxy packages, override them in a Mention worktree, run the frontend and backend typechecks, and run the smoke scripts |

## Phases and PRs

1. **This plan** (doc only).
2. **The model and the strings.** `packages/services/bloom` with `SignInFlow`, `SignUpFlow`,
   the catalogs generator, and the flow-model tests on TS and Kotlin
   (no-enumeration included). No views yet; nothing ships to apps.
3. **The shell and parts in `.bloom`**, rendered on the DOM against the React shell's pixels. This
   lands together with lang-dom-8's input families.
4. **The sign-in screen**: every step of the table except `picker` and the Commons way in, which
   meanwhile show "Continue with Oxy" and open the React request view. Then the pixel, keyboard and
   call gates, and Mention's `/signin` on the DOM page (lang-dom-mention-1 switches it).
5. **The sign-up screen**, and Mention's `/signup`.
6. **The account picker and the Commons QR or "Continue with Oxy"**, on the device directory and
   the sign-in request, both ported in OxyCore (`AccountDialogController`'s request
   lifecycle). After this, the React dialog's `signin` and `signup` views mount the Bloom screens
   behind the flag, which is then turned on.
7. **Android**: the Kotlin build of the same screens as Mention's native sign-in route.
8. **Later lanes**: the account menu and switcher, the security settings, Commons linking. These
   remove the React screens they replace.

## Open questions

- **For lang-dom-mention-1:** which React host does `/signin` use while it is on React: the page
  host (`OxySignInPanel host="page"`, as auth.oxy.so's `/login`) or the account dialog opened over
  the shell? The pixel gate compares against whichever it is.

Owner: oxy-services-bloom-1 (Oxy platform).
