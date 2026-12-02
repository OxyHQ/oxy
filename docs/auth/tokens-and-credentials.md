# Tokens and credentials

What an Oxy access token says, what the resource server checks before believing
it, and why a third-party OAuth client cannot reach the device.

Vocabulary: [principals-and-account-contexts.md](./principals-and-account-contexts.md).
Transport: [device-session.md](./device-session.md).
Design rationale: [ADR 0001](../adr/0001-multi-principal-device-model.md),
[ADR 0002](../adr/0002-global-account-context.md).

Owner: `packages/api/src/utils/sessionUtils.ts`. Everything below is minted and
checked there; `session.service.ts` supplies the row it is checked against.

## Access token v2

```jsonc
{
  "ver": 2,
  "iss": "oxy-auth",
  "sub": "account-being-acted-as",
  "act": { "sub": "the-human-acting" },
  "aud": ["oxy-api"],
  "azp": "oxy_dk_…",              // an application's own session, or an application token
  "scope": "profile:read",         // an application's own session only
  "host": { "platform": "oxyos", "credential": "…" }, // an application token only (ADR 0058)
  "sid": "session-uuid",
  "device_session_id": "…",        // present once the device has registered it
  "device_context_id": "…",
  "jti": "unique-per-mint",
  "iat": 0,
  "exp": 0,

  // v1 claims, retained — see "The v1 window" below
  "userId": "account-being-acted-as",
  "sessionId": "session-uuid",
  "deviceId": "…",
  "type": "access"
}
```

Lifetime is 15 minutes (`ACCESS_TOKEN_TTL_SECONDS`); the refresh half lives 7
days.

### `iss` and `aud` are `oxy-auth` / `oxy-api`, not URLs

Issue #937 sketches `https://auth.oxy.so`. The service-token mint has used
`oxy-auth` / `oxy-api` since it existed, and `@oxy.so/core`'s SDK verifies
service tokens against exactly those by default — so the access token joins the
vocabulary that is already there rather than introducing a second spelling of
one issuer with nothing able to tell them apart.

`aud` is a constant today because there is one resource server. When a second
appears it becomes per-session state (a column), not a second constant.

### `sub` and `act.sub` are never the same fact

`sub` is the account the token acts **as**; `act.sub` is the human acting. On an
ordinary first-party session they hold the same value; on a delegated session —
Nate acting as The Oxy Collective — they do not, and the audit actor, the
revocation path and the `account:act_as` re-check all key off `act.sub`.
Collapsing them would make an organization authorise itself.

### `azp` and `scope` are absent on a shared device session

A shared device session belongs to no single application — every official Oxy
app on the device uses it — so naming one of them as the authorized party would
be false for the others. `azp` appears when the session is one application's and
nothing else can reach it, which means an untrusted OAuth client, and on an
APPLICATION TOKEN (below), where `host` says who vouched for the name.
Per-application sessions for official apps are the BFF end state, not this
phase.

### Application tokens (ADR 0058)

A platform that holds the session (OxyOS, Astro) mints, with its PLATFORM
credential, a token of the shared session named for the application it runs
(`POST /session/device/app-token`):

- the same `sub`, `act`, `sid`, `device_session_id` and `device_context_id` as
  the device's own token, so it lives and dies with that session;
- `azp`: the application's public client id; `host`: `{ platform, credential }`,
  the platform and the id of its platform credential;
- five minutes, a fresh `jti`, never stored on the row; no `scope`, no
  `deviceId`.

`checkAccessTokenBinding` accepts an `azp` on a row whose `client_id` is NULL
only together with a well-formed `host` (`host_mismatch` otherwise; an `azp`
without `host` stays `client_mismatch`), and only for a caller that re-checks
`host` live (`host_not_accepted` otherwise). `validateSession` and the
realtime-recipient proofs do (`hostTokenAuthority.service.ts`): the credential
is a live platform credential of that device session held by that platform, and
`azp` a usable public client of an active, trusted application. The verified
answer is `req.oxyToken.host` (`{ platform, credentialId, clientId,
applicationId }`); `req.oxyToken.applicationId` stays the row's NULL, so
nothing confuses a named shared session with an application's own.

### Every mint is unique

`jti` is a fresh UUID per mint. Before it, the payload was
`{userId, sessionId, deviceId, type}` with no nonce and `iat`/`exp` carry
one-second resolution, so a same-second re-mint produced a **byte-identical**
token — which meant a refresh rotation that fast left
`previous_refresh_token === refresh_token` and did not invalidate the token it
had just been handed. (`sessions.access_token` and `refresh_token` are also
UNIQUE, so the collision could fail a concurrent mint outright.)

The refresh half carries `jti` and nothing else from the binding: it is
presented to one endpoint, which reads the whole binding off the row, so a copy
on the token could only ever drift from it.

## The row is the authority

The claims are derived from `sessions` and never the reverse:

| Column | Claim |
|---|---|
| `user_id` | `sub` |
| `operated_by_user_id ?? user_id` | `act.sub` |
| `session_id` | `sid` |
| `application_id` | — (row state; the device lane reads it) |
| `client_id` | `azp` |
| `scopes` | `scope` |
| `device_session_id` | `device_session_id` |
| `device_context_id` | `device_context_id` |

`checkAccessTokenBinding` compares every claim back against the row on each
request, after the signature and expiry have already been proven. A mismatch is
not a difference of opinion — it is a token that no longer describes its
session, and it is refused. The failure reasons are a closed set
(`issuer_mismatch`, `audience_mismatch`, `session_mismatch`, `subject_mismatch`,
`actor_mismatch`, `client_mismatch`, `device_session_mismatch`,
`device_context_mismatch`, `scope_not_granted`, `wrong_token_type`,
`legacy_window_closed`).

Scopes are checked as a **subset**: the row is a ceiling. A token asking for
more than its session was granted is refused, not trimmed.

`validateSession` returns the resolved identity as `req.oxyToken`
(`AuthRequest`). That, not the raw claims, is what a route may act on —
`req.user` answers *who*, `req.oxyToken` answers *as whom, through what, with
which scopes*. Only the blocking `authMiddleware` lane populates it.

### App backends reuse the answer for 30 s — only while Oxy can tell them of a revocation

An app backend cannot check the signature (HS256 under a secret only oxy-api
holds), so `@oxy.so/core/server`'s `middleware.auth()` asks
`GET /session/validate-header/:id` about each bearer. Since core 6.2.0 a
successful answer is reused on that process per session and SHA-256 of the
bearer, for `sessionValidationCacheTtlMs` (default 30 s) and never past the
token's `exp`; refusals are never reused.

Oxy announces ended sessions, and the backend uses the cache only while the
feed appears live. Feed health cannot prove that every announcement reached
every API task. A route that requires a fresh session-row read can opt in to
the separately provisioned [live session authority](./live-session-authority.md).

- **One choke point.** Every write that ends a session (`sessions.is_active` →
  false) is `deactivateSessionRows` in
  `packages/api/src/services/sessionRevocation.service.ts`, announced after it
  commits: per session (logout, device removal, an account switched away from,
  a managed session whose operator lost `account:act_as`, an admin retirement,
  agent-key revocation, supervision enrollment) or per account (sign-out
  everywhere, credential changes that end sessions, deletion, archive).
  `sessionRevocation.census.test.ts` fails the build on any other writer.
- **Between API tasks** the announcement rides Valkey
  (`oxy-api:session:revoked`); every task drops the session from its own
  in-memory `sessionCache` tier and relays it to its service sockets.
- **To backends** it rides the `/service-events` Socket.IO namespace
  (`@oxy.so/contracts` `sessionRevocation.ts`). `OxyServer` connects by itself
  the first time the cache would be used, with the service token it already
  mints (`serviceAuth` or workload identity); there is nothing to wire. Oxy
  admits only internal-tier service tokens whose owner may operate, and closes
  each socket when its token expires (the SDK reconnects with a fresh one).
- **Live or nothing.** A task sends a heartbeat every 5 s only while its own
  Valkey round trip works (it publishes a probe and must hear it back); a lost
  subscription disconnects its service sockets at once. `OxyServer` uses the
  cache only while connected with a heartbeat under 12 s old. Never connected,
  disconnected, late, or no service token at all (a test, a local checkout):
  every request asks Oxy. Every interruption drops every entry.
- **On an announcement** the session's entries (or every entry of the account,
  and its cached identity) go at once, and nothing for it is stored for the TTL
  after, so an answer from a task that heard a moment later cannot re-cache it.
- **Delegated sessions are never cached.** Oxy re-checks a delegate's authority
  lazily, so there is no moment at which to announce its loss.

`auth({ freshSession: true })` asks Oxy every time on one route;
Oxy may still serve its own cached session. `liveSession` is a separate opt-in
with the narrower, writer-read contract described above.
`sessionValidationCacheTtlMs: 0` turns the cache off; the `oxy:user:invalidate`
broadcast (`createOxyUserInvalidationHandler({ oxy })`) and a logout made through
that `OxyServer` still drop entries too. The supervised-action lane is never
cached.

What remains: Valkey pub/sub is at-most-once. A revocation lost while the path
still works end to end (a publish failing on one task's connection while every
subscriber stays healthy) is bounded by the TTL, as before; every failure of
the path itself stops the heartbeats and with them the cache.

### What a switch does NOT do

Activating a different context does not revoke the previous context's token.
That is deliberate and matches the pinned-mint behaviour a `sessionMode:
'identity'` client depends on: a token for a non-active account stays valid
**for its own context**. What it can never do is pass as the active one — the
`device_context_id` claim names the context it was minted for, and it is checked
against the row.

## Third-party isolation

A third-party OAuth exchange yields an **isolated** session. Three consequences
of one decision, and they only hold together:

1. **Bound to the application.** `application_id`, `client_id` and `scopes` are
   written to the row, so `azp`/`scope` are real claims and the device lane can
   recognise the bearer. Binding also narrows reuse: a bound mint may only reuse
   a session already bound to the *same* application.
2. **Off the shared device.** It does not inherit the authorization code's
   `deviceId`. A stable per-`(user, client)` device key keeps the client reusing
   its own session across exchanges without ever landing where the reuse lookup
   would find the device's first-party session.
3. **No device credential.** It is not registered into the device's account set
   and the token response carries no `deviceId` and no `deviceSecret`. That
   secret is the device-wide restore credential: handing it to a third party
   would let one leaked token mint bearers for every account on the device.

Everything under `/session/device/*` that requires a bearer then refuses a
third-party token with `403 third_party_device_access_denied` — the directory,
`activate`, `add`, `switch`, `signout`, `state`, and the background-credential
mint — and an application token (ADR 0058) with `403
app_token_device_access_denied`, whatever its application: the device is the
platform's. So does every route outside that lane that ends, lists, renames or
creates sessions or devices (`refuseApplicationToken`): `/session/sessions`,
`/session/logout*`, `/session/device/{sessions,logout-all,name}`, `/devices/*`,
`POST /auth/session/authorize-code/:code`,
`POST /auth/oauth/authorize`, `POST /auth/mcp/oauth/authorize` and
`DELETE /auth/mcp/oauth/grants/:id`; and the account-level writes behind
`requireFirstPartyDeviceAccess` (sign-in methods and password, authenticator,
email, Commons linking, agent and organization keys, identity backup and key
history, families, account deletion, and `POST /accounts/:id/switch`, whose
minted session is a shared one). One exception: an application token naming the platform's own
application (`host.self`, OxyOS's Settings) may make the account's own security
writes (reauth, password, authenticator, email, sign-in methods,
`requireAccountSecurityAccess`), keeping the platform's session when it signs
the others out (ADR 0058). An application token joins no `device:<id>` socket
room.

The trust decision is the **registry's**, re-read per request rather than frozen
into the token (`isTrustedApplication`, plus `status === 'active'`). Flipping an
application out of official status locks it out immediately, and a missing
application row fails closed. `application_id` is NULL on every shared device
session, so the ordinary path does no lookup at all.

A **trusted** application is an official Oxy app joining the shared device
session and keeps all of the above unchanged.

**Device sign-in (the Commons QR) is an official application's only.** A
request without an OAuth binding (`POST /auth/session/create` with no `oauth`)
is approved into a shared session (NULL `application_id`) and claimed with a
device restore secret, so NULL there means "an official app's device" only
because the application that started it is trusted. A non-official application
is refused `403 third_party_device_sign_in_denied` at creation, and the registry
is asked again at every approval (bearer, by code, key-signed) and at the claim,
which ends the minted session rather than hand it over. A third party gets the
QR through OAuth instead: the same request WITH an OAuth binding finalizes into
a scoped authorization code and an isolated session. The device sign-ins a
non-official application claimed before that refusal (#2215) are ended by an
owner step, `packages/api/scripts/revoke-third-party-device-signins.ts` (dry
run unless `--apply`, counts only): it signs every account out of each such
claim-only device and revokes its restore secrets.

## The v1 window

**A token is v2 if and only if it carries `ver: 2`.** Anything else is v1. The
discriminator is deliberately not `jti` — every mint now carries one, and `jti`
says a token is not replayable, not that the binding claims were minted and are
enforceable.

A v1 token asserted none of the binding, so it resolves to the **row's** own
binding. That is what keeps the third-party device guard working for a legacy
bearer: the guard reads `sessions.application_id`, which the token never
claimed either way.

**How the window closes.** Every mint after this change is v2, and every path
that hands out a token re-mints when the stored one does not match its row
(`getAccessToken`) or rotates (`refreshTokens`). An access token lives 15
minutes and a refresh token 7 days, so the last possible v1 token expires one
refresh-token lifetime after deploy with nobody doing anything.

`ACCESS_TOKEN_V1_WINDOW=closed` then makes that enforceable rather than merely
true: every remaining v1 bearer is refused, and from that point the v2
guarantees hold for *every* authenticated request rather than for every request
that happens to carry a new enough token. Set it after the window has elapsed.

### What the migration could not backfill

No existing row records which application obtained it. The OAuth exchange left
only a cosmetic `device_name` of `'<App> OAuth'`, and a string a later session
reuse can rewrite is not something to make an authorization decision from — so
every pre-existing session is `application_id IS NULL` and the device lane
treats it as first-party. The bound is the same one above: a third-party client
must re-exchange to get a v2 token, and that exchange lands on the isolated
path.

## Not in this phase

- **Per-route scope enforcement for every bearer.** Scopes are *validated*
  (claim ⊆ row) and exposed on `req.oxyToken.scopes`. A third-party
  application's isolated session is default-deny: `authMiddleware` lets it reach
  only the routes declared in `packages/api/src/middleware/applicationTokenRoutes.ts`,
  each with the scope it needs (`403 insufficient_scope` otherwise), optional-auth
  routes answer it as anonymous, and `requireStaff` refuses it. The shared
  session, platform application tokens (ADR 0058) and an application-bound
  session of an active trusted application (the registry, re-read per request,
  as the device lane does) are not scope-checked.
- **Per-application sessions for official apps.** They share the device session,
  which is why their tokens carry no `azp` — except an application token a
  platform minted, which is a five-minute view of that same session, not a
  session of its own (ADR 0058). The BFF/session-gateway direction in issue #937
  is where that changes for plain browsers.
- **`aud` as per-session state.** One resource server, one constant.
