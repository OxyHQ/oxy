# Session Architecture

> Device-first session model for the Oxy ecosystem. The server is the single session
> authority (`DeviceSession`); clients mirror it through `SessionClient` in `@oxy.so/core`
> and receive real-time pushes over Socket.IO. There is **one** UI SDK: `@oxy.so/services`
> (`OxyProvider`) — the former web-only SDK package was deleted from the monorepo.
>
> Related docs: [device-session API reference](./auth/device-session.md) ·
> [third-party integration guide](./auth/integration-guide.md) ·
> [platform master plan](./architecture/oxy-auth-platform.md)

## Principles

- **Server authority.** Which accounts are signed in on a device — and which one is
  active — lives in one `device_sessions` row per device. Clients never own that state; they
  project it.
- **Silent cold boot.** `OxyProvider` restores the session on mount with zero UI. It never
  redirects to a login page and never opens a dialog on its own. Signed-out is a silent,
  valid outcome; interactive sign-in is always user-initiated (profile button →
  `OxyAccountDialog`).
- **Tokens never ride the socket.** Socket pushes carry token-free state only. Access
  tokens are minted and delivered exclusively over authenticated REST.
- **One write path.** Every mutation (add / switch / sign-out) goes through
  `/session/device/*`, bumps `revision`, and broadcasts — so every app on the device
  converges instantly.

## Server authority: `DeviceSession`

Model: `packages/api/src/models/DeviceSession.ts` (collection `devicesessions`).

```
deviceId          string   unique — stable identifier for one browser (shared by every official web app) or native app group
accounts[]        { accountId, sessionId, authuser, addedAt, operatedByUserId? }
activeAccountId   ObjectId | null
revision          number   monotonic — $inc on every mutation
```

Holder credentials live beside it, one row per holder, in `device_credentials`
(`packages/api/src/db/schema/deviceCredentials.ts`):

```
device_session_id  FK → device_sessions (ON DELETE CASCADE)
secret_hash        sha256 of ONE holder's deviceSecret (UNIQUE; the lookup key)
created_at, last_used_at   last_used_at orders the per-device cap (32, LRU evicted)
```

A holder is whatever stores a `deviceSecret`: `auth.oxy.so`, each official web app that
joined the browser's device, a native app group. See "One browser, one session" below.

`accounts[]` is the **device set**: the accounts currently signed in on this device.
`operatedByUserId` records the human operator when the entry is a managed account
(org/project/bot) — audit trail for `act_as` switches. `revision` gives clients a total
order: state application is last-writer-wins by revision across the device set.

### REST surface (`/session/device/*`)

Routes: `packages/api/src/routes/sessionDevice.ts`. All routes except the mint require a
bearer token; the `deviceId` is always derived from the **validated JWT claim**, never
from the request body.

| Method | Route | Body | Behavior |
|--------|-------|------|----------|
| POST | `/session/device/token` | `{ deviceId, deviceSecret }` | **The zero-cookie mint** — PUBLIC (no bearer, no cookies): possession of the secret is the device-ownership proof. Looks `sha256(deviceSecret)` up among the device's holder credentials (`device_credentials`) — any live one proves the device — mints a short access token for the active account, and returns the proven secret unchanged as `nextDeviceSecret`. Nothing rotates, so every holder of one device refreshes concurrently. Per-device lockout + rate limit blunt online guessing. |
| POST | `/session/device/register` | — | The browser bridge (ADR 0029 D2) — auth.oxy.so (and loopback) only, no bearer, rate-limited per hashed IP. A new EMPTY device with a server-chosen id and one holder credential; returns `{ deviceId, deviceSecret }`. |
| POST | `/session/device/join-code` | `{ deviceId, deviceSecret, clientId, redirectUri, codeChallenge, codeChallengeMethod: 'S256' }` | The bridge — auth.oxy.so only. Proves the device (a wrong secret counts toward the mint's lockout) and returns a one-use `{ code, expiresIn }` (~60 s) for an OFFICIAL application, bound to one of its exact registered redirect URIs and the PKCE challenge. |
| POST | `/session/device/join` | `{ code, codeVerifier, clientId, redirectUri }` | The app's own origin (must equal the redirect URI's), no bearer. Redeems the code atomically (unused, unexpired, same app, same redirect URI, PKCE) and returns a NEW holder credential `{ deviceId, deviceSecret }`. |
| GET | `/session/device/state` | — | Returns current state for the caller's JWT device. |
| POST | `/session/device/add` | — | Registers the caller's account into the device set. Account + session ids come from the bearer (IDOR-safe); `operatedByUserId` is resolved from the session document. Idempotent — an unchanged re-register does not broadcast. |
| POST | `/session/device/switch` | `{ accountId }` | Sets `activeAccountId`, bumps `revision`, broadcasts. If the target session was revoked, heals the device set (drops the dead account), broadcasts the healed state, and returns 403. |
| POST | `/session/device/signout` | `{ accountId }`, `{ contextId }`, `{ principalId }` or `{ all: true }` | Removes one account (or context, or person) or clears the device set; picks the next active account; broadcasts to every app on the device. Holder credentials survive while any account remains; they are all deleted when the device ends with none, and always on `{ all: true }`. |
| POST | `/session/device/app-token` | `{ deviceId, deviceSecret, accountId?, clientId?, attestation }` | ADR 0058 — PUBLIC like the mint, native callers only (a web `Origin` is `browser_not_allowed`). A PLATFORM credential (OxyOS's `oxyos-accountd`, Astro) mints a five-minute token of the device's shared session named for the application it attests (`azp` + `host`). See "A platform that holds the session" below. |

Every bearer-authenticated route above refuses an application token (one carrying
`host`) with `403 app_token_device_access_denied`: the device is the platform's.

Every response is validated against `deviceSessionSyncSchema` from `@oxy.so/contracts`:

```
{ data: { state: DeviceSessionState, activeToken: { accessToken, expiresAt } | null } }
```

Contracts (`packages/contracts/src/deviceSession.ts`): `sessionAccountSchema`,
`deviceSessionStateSchema`, `activeTokenSchema`, `deviceSessionSyncSchema` — shared by
the server (output validation) and `SessionClient` (input validation).

## Session transport (device-first)

The transport that carries "which device is this?" across reloads is **`deviceId` +
`deviceSecret`** — no refresh-token family, no boot-fragment hop, and no cookie on any
origin, `auth.oxy.so` included.

1. **`deviceId` + `deviceSecret`** — every successful sign-in (email code or link, password, authenticator, QR claim,
   challenge verify) returns the session's `deviceId` and a 256-bit `deviceSecret`. The
   client persists both first-party (localStorage on web per origin; SecureStore on
   native). Each sign-in ADDS a holder credential; the server stores only
   `sha256(deviceSecret)` (`device_credentials.secret_hash`, unique), so a database dump
   cannot forge the secret and the secret reveals nothing about any other device.
2. **Mint** — to restore or refresh, the client POSTs `{ deviceId, deviceSecret }` to
   `POST /session/device/token` (no bearer, no cookies). The server resolves the secret
   among the device's holder credentials and returns a short access token for the active
   account plus the same proven secret as `nextDeviceSecret`. **The credential is stable:**
   neither a mint nor a later sign-in by another holder invalidates it. (The single
   rotating `secretHash` this replaced gave the superseded secret a 60-second grace, so
   every app that joined a device signed every earlier holder out a minute later.)
3. **Revocation** — a holder credential is deleted when its device ends with nobody
   signed in (the last account signed out or removed, from any app), on sign-out-all
   (`POST /session/device/signout { all: true }`), or when the device passes 32 holders
   (least recently used first). A retained secret then answers `invalid_device_secret`.
4. **Cross-origin convergence is USER-INITIATED (zero cookies).** Each web origin
   persists its own `{ deviceId, deviceSecret }` in `localStorage`. Official apps
   (including custom domains like `mention.earth`) converge on the **same** server-side
   `DeviceSession` only from a press on that origin: the first sign-in press opens the
   browser bridge (`auth.oxy.so/bridge`, see "One browser, one session"), which joins the
   app to the browser's device; a sign-in carrying that device proof (`/auth/signin/*`,
   the QR claim) or an OAuth code issued on auth.oxy.so (`/oauth/token`) lands the app on
   that device with its own holder credential.
   A third-party RP never joins: it gets an isolated per-(user, client) device. Once each
   app holds a bearer, realtime changes propagate over Socket.IO `session_state` on
   `device:<deviceId>`.

   There is **no automatic convergence**. An origin the user has never signed in on
   cold-boots SIGNED OUT and stays there until the user's next explicit "Continue with
   Oxy" — the SDK never navigates the top-level window by itself. Both mechanisms that
   used to do it were removed in issue #691 phase 7b, in every `webAuthMode`:

   - **Silent OAuth restore** (`prompt=none` cold-boot bounce to
     `auth.oxy.so/authorize`) — gone, on both ends. `crossOriginRestore.ts` and the
     `allowsAutomaticIdpRedirect` gate were deleted; `'none'` was removed from the
     `prompt` union of `buildOAuthAuthorizeUrl` so it cannot be rebuilt in one line;
     and the IdP refuses an `authorize?prompt=none` it receives anyway with a visible
     terminal screen instead of a silent redirect back, so it cannot be hidden in an
     iframe or a background tab.
   - **Hub-ticket sync** (`POST /session/device/hub-ticket` +
     `/session/device/redeem-ticket` → a one-time redirect to `auth.oxy.so/sync`) —
     gone, including the server routes, service, model, rate limiters, and the
     `@oxy.so/contracts` ticket schemas.

   Do not reintroduce either. The accepted trade is explicit: a signed-out first visit
   on a new origin, in exchange for a tab that never leaves the relying party's route
   without the user asking.

### One browser, one session (ADR 0029 D2)

Every official Oxy web app (mention.earth, alia.onl, willo.sh, `*.oxy.so`…) signs in in
its own account dialog (ADR 0029 D1), and all of them share the browser's ONE
`DeviceSession` on auth.oxy.so, like Google's accounts in one browser:

- **The bridge.** The first time a person presses sign-in in an app that holds no
  device credential (`openAccountDialog`, on the web, not on auth.oxy.so itself, not
  `sessionMode: 'identity'`), the provider opens `auth.oxy.so/bridge` SYNCHRONOUSLY in
  that press, next to the dialog — a window as small as the browser allows, with no UI,
  that closes in well under a second:
  1. the bridge (`packages/auth/bridge.html` → `lib/bridge.ts`, a few KB, no React)
     loads auth.oxy.so's own credential from the SAME store and key auth.oxy.so's
     `OxyProvider` uses — or, when there is none or it answers `invalid_device_secret`,
     registers a new empty device (`POST /session/device/register`, auth.oxy.so only)
     and saves it;
  2. asks `POST /session/device/join-code` (auth.oxy.so only; proves the device with
     that secret) for a code bound to the app's `clientId`, one of its EXACT registered
     redirect URIs and the app's PKCE S256 challenge — official applications only;
  3. posts `{ type: 'oxy:bridge:code', code, state }` to `window.opener` with the
     redirect URI's origin as the target (never `*`) and closes; any failure posts
     `oxy:bridge:error` instead.
  The app accepts the message only from the auth origin, from that exact window, with
  its own `state`, then redeems the code at `POST /session/device/join` with its PKCE
  verifier (its own origin must be the redirect URI's) and persists the NEW holder
  credential it gets back. A code lives about 60 s, is spent on first use (even by a
  wrong verifier), and is stored only as `sha256` (`device_join_codes`). The app then
  mints through the ordinary `POST /session/device/token`: if the browser is already
  signed in, it commits that account and closes the dialog; otherwise the dialog stays
  and its sign-in carries the device proof. A blocked window, a timeout or any failure
  only means the app signs in on a device of its own, as before. The bridge never opens
  on page load, and once the app holds a credential it never opens again.
  The app's page must not send `Cross-Origin-Opener-Policy: same-origin`: it severs the
  popup's `window.opener` at auth.oxy.so, so the bridge has nobody to answer and the app
  silently signs in on a device of its own (oxy#2368). `createOxySecurityHeaders` sends
  `same-origin-allow-popups` and refuses `same-origin`; the SDK logs a warning when the
  bridge window closes without answering.
- **Sign-in with a device proof.** `POST /auth/session/claim` (Commons QR), the email,
  password and second-factor sign-ins (`/auth/signin/*`) and `POST /auth/signup` accept an optional `device: { deviceId, deviceSecret }`. When it proves a
  device (`getStateBySecret`) the new session is created ON that device — the claim
  creates it there and retires the approval's claim-only session, for official
  applications only — so the account is added to the browser's device and every holder
  sees it. An invalid proof is ignored; it never fails a sign-in. The SDK attaches it
  from the provider's store (`OxyServices.setDeviceCredentialProvider`, wired by
  `OxyProvider` on the web), on auth.oxy.so's own sign-ins too.
- **Join through OAuth.** `/oauth/authorize` reads the `deviceId` from `auth.oxy.so`'s
  bearer and puts it on the code; `/oauth/token`, for an `isTrustedApplication` client,
  creates the session on that device and calls `finalizeDeviceLogin`, which registers the
  account (`activate: 'if-empty'`) and issues a NEW holder credential. Nobody else's is
  touched.
- **Joined, nobody signed in.** A credential on a device with no live account mints
  `no_active_session` and is KEPT, by the cold boot and by the in-session re-mint alike
  (the web store drops only the session fields), so the app stays a holder of the
  browser's device and never needs the bridge again.
- **Switch.** Activating an account in any app bumps `revision` and broadcasts
  `session_state`; every other app's `SessionClient` mints a bearer for the new active
  account before it notifies (see "Real-time sync").
- **Sign out one account.** `useOxy().logout` calls `POST /session/device/signout
  { accountId }` on the shared device, so the account leaves every app at once. Every
  holder keeps its credential and re-mints for whichever account is now active; an app
  whose own bearer died re-mints on its next 401.
- **Sign out the last account / all.** Every holder credential of the device is deleted.
  Apps receive an empty `session_state` push and drop their local session; their next
  mint answers `invalid_device_secret`, which clears the stored credential.

A credential therefore proves "this browser", not "this account": a browser holding Alice
and Bob stays signed in to Bob in every app after Alice signs out anywhere, which is the
point.

### A platform that holds the session (ADR 0058)

OxyOS and Astro hold the person's Oxy session themselves, the way a Mac holds an Apple
Account, and their applications hold no credential at all. This is the server half; the
SDK half is "Session host" under "SDK surface" below.

- **The platform credential.** The platform's own service signs in with a password
  naming its application: `POST /auth/signin/password` (and the second factor completing
  it) with `platformClient: { platform, clientId }`, honoured only with no browser
  context and for a client id whose registry entry declares `platformHost`. The holder
  credential it gets back is a platform credential (`device_credentials.platform`,
  `platform_application_id`). The device proof it presented (on OxyOS, the credential
  the login screen's own SDK sign-in got and handed over) is DELETED in the same
  transaction, and the account's session on the device is REPLACED, so nothing the setup
  client saw keeps working; signing in again rotates the platform credential and leaves
  one session. The 32-holder cap never evicts a platform credential.
- **Application tokens.** `POST /session/device/app-token` with the platform credential
  and an attestation (`{ platform: 'oxyos', desktopEntryId }`, `{ platform, self: true }`,
  `{ platform: 'astro', origin, clientId }`) answers
  `{ data: { accessToken, expiresAt, applicationId, accountId } }`: a fresh access token
  of the SAME shared session (same `sid`, subject, device context), named for the
  application (`azp`, its public client id) and carrying `host: { platform, credential }`.
  Five minutes, never stored, no `deviceId`, no scope. Desktop entry ids are the
  registry's `oxyosDesktopEntryIds` (`application_oxyos_entries`).
- **What such a token reaches.** Every own API (`validateSession` re-checks, each
  request, that `host.credential` is a live platform credential of that device session
  and `azp` a live public client of an active Oxy application), `POST /apps/assertions`
  on the `oxyos`/`astro` lanes for its own application only, and the user socket
  (`user:<id>`, never `device:<id>`). Not `/session/device/*`. `GET
  /session/validate-header/:id` names its `host: { applicationId, platform }`.
- **What ends it.** Its session (sign-out anywhere), its platform credential (OxyOS's
  Remove, sign-out-all, a newer platform sign-in) and its application's trust, all read
  live. The platform ends a device with the device's own token (`/session/device/token`
  with the platform credential, then `/session/device/signout { all: true }`).

## Cold boot

`runSessionColdBoot` (`packages/core/src/boot/sessionColdBoot.ts`, exported from
`@oxy.so/core`) is a pure ordered short-circuit: the first step that yields a session
wins. `@oxy.so/services`' `runProviderColdBoot` (`packages/services/src/ui/boot/`) wraps
it with the web-only OAuth-return lane described below. It is invoked by `OxyProvider`
on mount — apps never implement restore themselves, and the boot never navigates the
top-level window.

**Two session modes** (`OxyProvider` prop `sessionMode: 'account' | 'identity'`, default
`'account'`; issue #691 Phase 1): `'account'` is every ordinary Oxy app — the device's
active account owns the session. `'identity'` is Commons — the owner of THIS device's
PRIMARY identity key owns the session PERMANENTLY, independent of the device's mutable
`activeAccountId`. Each step below is bound to a persisted `{publicKey, accountId}` pin
(`packages/core/src/session/identityPin.ts`) reconciled against the live
`KeyManager.getPublicKey()`; `switchToAccount`/`switchSession` throw
`IdentityBoundSessionError` in this mode instead of switching.

`runSessionColdBoot` steps, in order:

1. **`warm-token-plant`** (web + native) — when the persisted store already holds a
   still-valid access token (expiry more than the refresh-lead window away) plant it
   AS-IS with zero network round-trip. In `'identity'` mode the token is only accepted
   when it belongs to the PINNED account (checked against both the stored `userId` and
   the token's own identity-tag claim).
2. **`device-secret-mint`** (web + native) — when the origin persisted a `deviceId` +
   `deviceSecret`, mint a short access token with a single bearer-less POST to
   `/session/device/token`, persist `nextDeviceSecret`, plant the token. In `'account'`
   mode this mints for the device's active account; in `'identity'` mode it passes the
   pinned `accountId` as the optional `accountId` field of that same request (see
   [device-session.md](./auth/device-session.md)) — a rejected pin
   (`account_not_on_device`) falls through to step 3 without dropping the secret. A
   `no_active_session` 401 is an authoritative signed-out; an `invalid_device_secret` 401
   drops the (diverged) secret and falls through.
3. **`shared-device-adopt`** (native, `'account'` mode) — read the cross-app shared slot
   (a dedicated `keychainService` inside the app group on iOS; on Android the
   device-session hosts, Commons then Accounts, through the signature-protected
   `OxyDeviceSession` provider — a non-host app keeps no copy of its own) and, if it holds a `deviceId` + `deviceSecret`
   this app does not already have one of, adopt it and prove it with an ordinary mint.
   What travels here is an individually revocable SESSION credential, never the Commons
   private key — that separation is the point of the lane. `decideSharedDeviceJoin`
   gates it in both directions: an app already holding its own credential is never
   moved, and a slot that could not be READ is never mistaken for an empty one, so the
   lane can sign nobody out in either upgrade order. A failed mint reverts the store to
   exactly what it held before. In `'identity'` mode this lane does not run — the vault
   never lets a background credential decide which session its siblings boot into.
4. **`commons-proof-signin`** (native, `'account'` mode) — the RECOVERY lane, and the
   LAST one: prove the device's Oxy identity to re-mint a session
   (`oxy.auth.signInWithCommonsIdentity`). On Android Commons signs the server
   challenge over signature-protected IPC and the private key never leaves it; on iOS
   the identity in the app-group keychain signs it. Using a self-custody identity key to obtain an
   ordinary session is the over-sharing issue #937 exists to end, so it is reachable
   only where step 3 found nothing — a fresh device, or a slot that is unreadable. Its own persist seeds the slot, so the first boot that needs it
   is the last one that does. It is **replaced by `identity-key-signin`** in
   `'identity'` mode, which re-mints from THIS device's PRIMARY key
   (`KeyManager.getPublicKey()` → challenge → sign → `verifyChallenge`) and
   (re)establishes the identity pin. Steps 3 and 4 are network steps, gated on the same
   best-effort offline hint as step 2, and both run with `{ retry: false }` (the proactive
   refresh scheduler and the reactive 401 lane own retries).

If nothing yields a session, `runSessionColdBoot` resolves signed out — silently, with no
navigation and no dialog. One more lane runs around it, in `@oxy.so/services`, for WEB
apps in `'account'` mode only (it is inert in `sessionMode: 'identity'`, which would
otherwise commit whichever account the IdP resolves rather than the local key's owner):

5. **OAuth authorization-code return** (`tryCompleteOAuthReturn`) — consumes a `?code=`
   **already on the URL**, BEFORE `runSessionColdBoot` runs. Always enabled in both
   `webAuthMode`s: this is not a navigation the SDK started, it is the return leg of a
   full-page authorize the user themselves triggered — either an explicit
   `webAuthMode: 'redirect'` sign-in or a `'popup'` sign-in whose window the browser
   blocked and which fell back to a redirect. It is also the single cleanup path for an
   OAuth `?error=` landing on the URL (the params and the stale PKCE handshake are
   stripped, and the boot continues).

There is no sixth lane. The `prompt=none` silent cross-origin restore that used to run
here was deleted in issue #691 phase 7b, in **both** transports — not gated, removed.
A web origin with no local device credential resolves signed out and waits for the
user's next explicit "Continue with Oxy".

The proactive scheduler + the reactive 401 handler both re-mint via the same
`deviceSecret` path (`refreshPersistedSession`), so a long-lived session stays alive past
the short access-token TTL without any refresh token.

```mermaid
flowchart TD
  Mount["OxyProvider mount"] --> Return{"?code= already on URL? (authorize return leg)"}
  Return -->|yes| Exchange["Exchange code -> commit session"] --> In["Authenticated — no UI"]
  Return -->|no| Warm{"warm access token still valid?"}
  Warm -->|yes| In
  Warm -->|no| Secret{"persisted deviceId + deviceSecret?"}
  Secret -->|yes| Mint["POST /session/device/token"]
  Mint -->|session| In
  Mint -->|"401 no_active_session"| Native
  Mint -->|"401 invalid_device_secret / transient"| Native
  Secret -->|no| Slot{"native, account mode: shared device credential in the cross-app slot?"}
  Slot -->|yes| Adopt["shared-device-adopt — adopt + prove by mint"]
  Adopt --> In
  Slot -->|"no / unreadable"| Native{"account mode: native + Commons identity? / identity mode: primary key"}
  Native -->|yes| Shared["commons-proof-signin (account, recovery) / identity-key-signin (identity)"]
  Shared --> In
  Native -->|"no / web"| Out["Signed out — silent, no navigation"]
  Out --> Btn["User taps Continue with Oxy -> OxyAccountDialog / OxySignInButton"]
  Btn --> Gesture["Popup (default) or full-page redirect — from a real user gesture"]
  Gesture --> In
```

## `SessionClient` (`@oxy.so/core`)

`packages/core/src/session/` — a framework-agnostic client mirror of the server state.
Exported from `@oxy.so/core` as `SessionClient`, plus the wiring helpers
`createSessionClient` and `createSessionClientHost`. `OxyProvider` constructs it; apps
consume it only through hooks.

Key behavior:

- `getState()` / `subscribe(listener)` — synchronous access to the current
  `DeviceSessionState` projection.
- `bootstrap()` — initial `GET /session/device/state` fetch + token plant.
- `switchAccount(accountId)` / `signOut({ accountId } | { all: true })` /
  `addCurrentAccount()` / `registerAndActivate()` — the only mutation paths; each calls
  the corresponding REST route and applies the returned sync.
- **`applyState` is last-writer-wins by `revision`** across the device set — a stale
  push or response can never regress newer state.
- **`applySync`** validates `{ state, activeToken }` against `deviceSessionSyncSchema`
  and plants the access token host-side; token planting is decoupled from revision
  advancement (an idempotent re-fetch still plants).
- `start()` attaches the Socket.IO listener; when the device set empties,
  `onUnauthenticated` clears the persisted store so a reload cannot restore a dead
  session.

## Real-time sync: `session_state`

Server side (`packages/api/src/utils/socket.ts`): each authenticated socket joins the
room `device:<deviceId>` — the id is derived from the **validated JWT claim**
(`deviceRoomFor`), never from a client-supplied value. Every `DeviceSession` mutation
calls `broadcastDeviceState(state)`, which emits `session_state` to that room with the
**token-free** `DeviceSessionState` payload.

Client side: on a `session_state` push, `SessionClient` applies the state
(revision-gated) and then asks its transport to `ensureActiveToken` — an authenticated
`GET /session/device/state` that returns `{ state, activeToken }` and plants the token.
Tokens therefore only ever travel over authenticated REST.

### Switch → broadcast (cross-app, same device)

```mermaid
sequenceDiagram
  participant A as App A (device X)
  participant SCA as SessionClient A
  participant API as api.oxy.so
  participant Room as Socket.IO room device:X
  participant SCB as SessionClient B (App B, device X)

  A->>SCA: switchAccount(accountId)
  SCA->>API: POST /session/device/switch { accountId }
  API->>API: activeAccountId = accountId, revision++
  API->>Room: emit session_state (token-free)
  API-->>SCA: { data: { state, activeToken } }
  SCA->>SCA: applyState + plant activeToken
  Room-->>SCB: session_state push
  SCB->>SCB: applyState (revision wins)
  SCB->>API: GET /session/device/state (bearer)
  API-->>SCB: { data: { state, activeToken } }
  SCB->>SCB: plant activeToken → UI switches instantly
```

## Multi-account: device set + account graph

Two distinct layers — do not conflate them:

| Layer | What it is | API |
|-------|-----------|-----|
| **DeviceSession** (device set) | Accounts signed in **on this device** right now | `/session/device/*`, `SessionClient` |
| **Account graph** | Accounts the user **may** use — own, child orgs/projects/bots, shared via membership | `GET /accounts`, `POST /accounts/:id/switch` (`account.service.ts`) |

**The account switcher does not read either of those layers directly, and does not
combine them.** It renders one request — `GET /session/device/directory` (ADR 0002) —
which is the SERVER's answer to "who is on this device, and what may each of them act
as". The union it replaced was assembled in the client from `listAccounts()` and the
device's session set, and that was wrong rather than merely redundant: a client holds
exactly ONE caller's account graph and cannot enumerate another principal's, so on a
device holding two people it presented one person's accounts as the device's, and
switchability — an authorization question — was decided client-side.

Switch semantics, in the switcher (`useDeviceSwitcher().activateContext(contextId)` →
`POST /session/device/activate`): one endpoint, one shape. `contextId` names a
`principal acting as account` PAIR, so the same organization reachable through two
people is two rows under two humans rather than one row that picks for the user. The
server mints the delegated session when a context is entered for the first time, so
there is no client-side fork between "already on the device" and "first entry".

`useOxy().switchToAccount(accountId)` still exists for surfaces that render
`AccountNode`s rather than the directory — the Console workspace switcher, the managed
accounts screens — and keeps the two-branch behaviour above (`POST /session/device/switch`
when the account is already on the device, `POST /accounts/:id/switch` + `POST
/session/device/add` on first entry). It is not what the account dialog calls.

Because the state lives server-side keyed by device, **a switch persists across reloads**
— the next cold boot reads the same `DeviceSession` and restores the same
`activeAccountId`. Signing an account out of the device set never revokes its graph
membership. See [device-session.md](./auth/device-session.md) for the full API detail.

## SDK surface

`@oxy.so/services` is the single UI SDK for Expo, React Native, and React Native Web. Auth state is implemented in a split context layer under `packages/services/src/ui/context/`:

| Module | Role |
|--------|------|
| `runtime/createOxyRuntime.ts` | The headless runtime that OWNS the session facts and the order they appear in (ADR 0004) — the provider reads its snapshot rather than keeping a second copy |
| `OxyContext.tsx` | `OxyProvider` / `useOxy()` — session commit, cold boot, token side-effects |
| `oxyContextTypes.ts` | `OxyContextState`, `PasswordSignInResult` |
| `hooks/useDeviceSwitcher.ts` | The switcher: `principals`, `activeContext`, `activateContext`, `signOutContext`, `signOutPrincipal` — straight from the device directory |
| `useOxyAccountGraph.ts` | `accounts`, `switchToAccount`, `createAccount` — the `AccountNode` surface (Console, managed accounts), NOT the switcher |
| `navigation/accountDialogManager.ts` | Imperative `openAccountDialog('signin')` |

```tsx
import { OxyProvider, useAuth, OxySignInButton } from '@oxy.so/services';

export function App() {
  return (
    <OxyProvider clientId={process.env.OXY_CLIENT_ID} baseURL="https://api.oxy.so">
      <Home />
    </OxyProvider>
  );
}

function Home() {
  const { isAuthenticated, signIn } = useAuth();
  if (!isAuthenticated) return <OxySignInButton />;
  return <Dashboard />;
}
```

- **`useAuth().signIn()`** opens the in-app dialog — interactive sign-in is never a
  redirect to a login page.
- **`OxyAccountDialog`** — the single account surface (switcher + sign-in), built on
  Bloom `<Dialog placement={{ base: 'bottom', md: 'center' }}>`. Opened via
  `useOxy().openAccountDialog()`. Its sign-in entry is `OxySignInPanel`, the same
  screen auth.oxy.so renders: the device's accounts, then the Commons way in (the
  embedded QR in a split card on a wide web screen, "Continue with Oxy" elsewhere —
  Oxy picks that route: same-device Commons deep link → known-install push → QR; see
  [device-session.md](./auth/device-session.md) § Automatic delivery), then "Email or username": an emailed code or link (the link approves only this
  browser), "Use your password instead", and the authenticator step when the account has
  one — all inside the dialog, on every domain ([ADR 0030](./adr/0030-email-code-password-authenticator.md)).
- **`OxySignInButton`** resolves the registered Application via
  `GET /auth/oauth/client/:clientId`: official apps open the dialog in-app;
  `third_party` apps sign in via OAuth + PKCE (`generatePkcePair`, `generateOAuthState`,
  `buildOAuthAuthorizeUrl` from `@oxy.so/core`). On web the transport is `OxyProvider`
  prop `webAuthMode: 'popup' | 'redirect'` (default `'popup'`; issue #691 Phases 2/7b) —
  `'popup'` opens a small `auth.oxy.so` window and relays the result via `postMessage`
  instead of navigating the relying party's tab, falling back to a full-page redirect if
  the browser blocks it; `'redirect'` always does the full-page navigation. Either way
  the hop only ever starts from a real user gesture. See the
  [integration guide](./auth/integration-guide.md).
- **`OxyConsentScreen`** — the IdP's OAuth consent surface, exported from
  `@oxy.so/services` and mounted by auth.oxy.so.

### Session host: a platform holds the session (ADR 0058)

On OxyOS and in Astro the PLATFORM holds the person's Oxy session; an application
holds no credential. The runtime registers a session host before the
application's bundle first imports `@oxy.so/services`:

```ts
import { registerOxySessionHost } from '@oxy.so/core/host'; // core >= 7.34.0

registerOxySessionHost({
  contract: 1,
  platform: 'oxyos',
  snapshot: () => ({ status: 'signed_in', revision: 7, account: { id, handle }, online: true }),
  subscribe: (listener) => unsubscribe,
  getAccessToken: async ({ reason }) => ({ accessToken, expiresAt }), // or null
  request: async (action) => {}, // 'sign_in' | 'switch_account' | 'sign_out' | 'manage_account'
});
```

It lives on `globalThis[Symbol.for('oxy.so/session-host')]` (the runtime and the
bundle each carry their own copy of core), registers once (a second call throws),
and `getOxySessionHost()` answers `{ host }`, `{ unknownContract: true }` or `null`.

`OxyProvider` (services >= 14.11.0) reads it ONCE at mount. With a host and
`sessionMode: 'account'` it mounts `OxyHostedRuntimeProvider`
(`ui/context/OxyHostedContext.tsx`, driven by `ui/session/hostSession.ts`); the app
changes no code and the same build signs in by itself where there is no host.

| | Host mode |
|---|---|
| Token | `http.setAccessTokenProvider` answers the host's last token from memory; `setAuthRefreshHandler` asks `host.getAccessToken` with the seam's reason (`preflight`, `response-401`); the first token of an account is asked with `boot`. Linked clients follow. |
| Account change | A snapshot whose `revision` (or status, or account) changes is one transition, ADR 0002's order: drop the token and bump the session epoch, await a token for the new account (10 s at most, then the account shows without one until it comes), publish the account. A token whose subject is another account is dropped. |
| State | `user` / `isAuthenticated` from the snapshot (the full profile is read with `users.me()` once a token is held); `canUsePrivateApi` only while a token is held; `activeSessionId` from the token's `sessionId`. `unavailable`, `signed_out` and an unreadable snapshot are signed out. |
| Offline | `signed_in`, `online: false`, token null: the account is shown, `canUsePrivateApi` is false, the app shows its account cache (keyed by the account id). Going online asks for a token; a token lost to a 401 is asked again with backoff. |
| Requests | `useAuth().signIn()` and `openAccountDialog()` signed out → `request('sign_in')`; `openAccountDialog()` signed in, `switchToAccount`, `switchSession` → `request('switch_account')`; `logout()` / `signOut()` → `request('sign_out')`, resolving `{ status: 'requested' }`; `logoutAll`, `revokeSuspiciousSignIn`, `logoutAllDeviceSessions` → `request('manage_account')`. None changes the session itself; the answer comes back as a snapshot. |
| Socket | `createUserEventSocket` (core): the app token, the `user:<id>` room, reconnected on an account change; `useOxyEvent` reads it. No `session_state`. |
| Skipped | The auth-state store (nothing persisted), every cold-boot lane, the OAuth return lane, the identity pin, `SessionClient` and the device directory, the switcher, `setDeviceCredentialProvider`, the browser bridge, the background credential, the dialog's sign-in screens (`accountDialogController` is `null`). No `/session/device/*` call. `handleWebSession`, `getDeviceSessions` and `updateDeviceName` reject with `HostedSessionError`; the OAuth starts answer `unsupported`. |
| Still works | Every API namespace, `createLinkedClient`, the account-management bottom sheets (API calls with the host's token), `accounts` (read through the API). App assertions wait for the server's `oxyos`/`astro` lane: none is attempted in host mode yet. |

A host with a contract this SDK does not know runs the app **signed out** — never its
own sign-in. `sessionMode: 'identity'` is never hosted.

#### A platform's setup client: `authStateStore`

The one place a platform runs the SDK's OWN sign-in is its setup (OxyOS's login
screen). There `OxyProvider authStateStore={store}` makes `store` the only place a
credential is written: `save()` receives `{ deviceId, deviceSecret, userId, … }` the
moment a sign-in commits (email code, password, authenticator, sign-up; the "add a
password" flow is an API call on that session), and no platform store is built, the
device-wide shared slot is never read or published, and the background credential is
off. A registered host wins over it (it is ignored, with a dev warning).
`save()`'s second argument (`SetupSignInContext`) says how the sign-in happened:
`'qr'` (an approval from a device the person holds, passwordless: the platform's
service redeems it for its own credential, `POST /session/device/platform`, ADR
0058 R6), `'password'` with the password just typed (the platform may reuse it
once), `'emailCode'` or `'signup'`. Only this store receives it.

### IdP exception

auth.oxy.so is the OAuth authorize/consent surface, **not** a relying party. It mounts
`OxyProvider` device-first like every Oxy app (normal cold boot from its own per-origin
`{deviceId, deviceSecret}`, `useDeviceSwitcher` chooser) but stays a SHELL that emits
the OAuth code after authenticating — it does not bounce elsewhere for its own session.
It redirects all `/settings/*` paths to accounts.oxy.so, which is the sole owner of
account management. (The former `coldBoot={false}` exception existed for the deleted
SSO bounce.)

### Removed

FedCM, the silent-restore iframe, the cross-domain redirect-chain restore, and the
legacy client-side auth manager were all deleted earlier. The **zero-cookie cutover**
then deleted the entire cookie/refresh transport: the `oxy_device` cookie
(`cookieKeyHash`, the `/auth/device/bootstrap` + `/auth/device/exchange` +
`/auth/device/web-session` hop, the `#oxy_boot` fragment), the rotating refresh-token
family (`/auth/refresh-token`, `/auth/logout`), and the opaque device-attribution token
(the `POST /auth/device/token` native mint, the shared-keychain device token, and the
anonymous device socket). Sockets are **bearer-only** — a signed-out client opens no
socket.

Issue #691 phase 7b then removed the last two SDK-initiated, gesture-less full-page
navigations to the IdP: the cold-boot **`prompt=none` silent restore**
(`crossOriginRestore.ts`, `legacyRedirectLanes.ts`, and `'none'` as an accepted `prompt`
value on `buildOAuthAuthorizeUrl`) and the post-sign-in **hub-ticket sync**
(`hubSync.ts`, the `auth.oxy.so/sync` page, `POST /session/device/hub-ticket` +
`/session/device/redeem-ticket`, the `DeviceHubTicket` model, and the ticket schemas in
`@oxy.so/contracts`). `webAuthMode` now defaults to `'popup'` and only picks the transport
for a sign-in the user actually asked for.

Cold boot is the device-secret chain above plus the `?code=` return leg — nothing else.
Do not reintroduce a refresh-token family, a boot-fragment hop, an anonymous device
socket, per-app session restore, a silent `prompt=none` bounce, or a hub-sync redirect.
Do not add a cookie to any origin, `auth.oxy.so` included: the platform has none. ADR
0003's browser hub (`__Host-oxy-device`) was never deployed and is deleted.

