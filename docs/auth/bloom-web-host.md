# The Oxy session of a Bloom web app (`OxyWebHost`)

> Update 2026-12-08: `OxyWebHost` now lives in the module `OxyHost` of core's one Bloom package (`packages/core/lib/OxyHost/OxyWebHost.web.bloom`; it was the package `OxyHost`, `packages/core/bloom-host`, once `bloom-android`) and an
> app uses it through `OxyAccount`, the same account on Android and the web, with the registry check, the
> proactive refresh and the typed user. `bloom-web` is gone. See [`bloom-client-sign-in.md`](./bloom-client-sign-in.md);
> what follows is the history of the first web host.

Status: built on the branch `feat/g-web-session` (over `claude/oxy-bloom-native`), checked with `bloom check` and
`bloom test`; **never run against `api.oxy.so` from a browser**. Lane: Gemies web (`beta.gemies.ai`), then
Mention (`mention.org`, live since 2026-12-11).

## What was missing

A Bloom page (`bloom build web --renderer dom`) had no session of its own. `@oxy.so/core/session`'s
`createWebSession` (TypeScript) restores a session this origin already holds; it signs nobody in, and
sign-in belongs to the account dialog, which is React. OxyCore (Bloom) has the session (`OxySession`) and
the sign-in calls (`OxyAuth`), written once, and asks its host for only two things: a credential store
and the two bearer-less HTTP calls. Android's host (`OxyHost`) supplies them over the Keystore and
`HTTPClient`; the web had no host.

## What it is

```
packages/core/bloom/        OxyClient   (a module of the OxyCore package) the platform-free half of a host:
                                         HttpAuthTransport, HttpDeviceTokenMinter, authenticatedSend/Get,
                                         SecureCredentialStore, signOutOfDevice, the access token's claims
packages/core/bloom-web/    OxyWebHost  OxyWebHost: session + auth + boot() + signOut()
packages/core/bloom-android/ OxyHost    imports OxyClient; its signOut is OxyClient's
```

- **Same rules as the web session of TypeScript**: this origin is its own device (no shared slot, no OAuth
  return leg); the credential is this origin's, in Bloom's `SecureStore`, which is `localStorage` on the web;
  the cold boot is `OxySession.boot` (warm token, then a mint from the device secret, else signed out) and
  never signs in by itself; the sign-in calls carry this device's proof (`OxySession.deviceProof()` on a
  non-native session) so the server puts the new session on the device the page already is.
- **No cookies, no popup, no redirect, no FedCM, no iframe, no silent restore, no top-level navigation**
  (the rules of oxy's `AGENTS.md`): the person signs in inside the app, by email code, link, password and
  authenticator (ADR 0029, 0030), through `host.auth` (`OxyAuth`, the `SignInService` the screens use) and
  `OxySession.commit`.
- **Claims** are read in Bloom (`decodeAccessTokenClaims`, base64url, UTF-8), on Android too: the Kotlin
  decoder (`OxyPlatform.tokenPayload`) is gone.

## Contract points touched

None changed. It uses, as the TypeScript web session does: `POST /auth/signin/*`, `POST /auth/signup`,
`POST /session/device/token`, `POST /session/device/signout`, `GET /users/me` and CORS from the origin
(`webOrigins` of the Oxy application of the app: Gemies' registry entry already admits
`https://beta.gemies.ai`). Not done and a contract question: the registry classification of the app's
lane (`resolveApplicationSessionLane`, `GET` of the application's public record before any stored secret
is used). OxySession in Bloom does not run it, on Android either; for a first-party app (always the
`device` lane) the result is the same.

## One host for every Bloom web app (Gemies, Mention)

Nothing in `OxyWebHost` is an app's: `OxyWebHost(apiURL:clock:)` takes the API (default `https://api.oxy.so`) and
the clock, and the credential lives in the page's own origin. The application id (`clientId`), the origins and the
redirect are not parameters because nothing here uses them: the registry admits the origin through
`webOrigins` (CORS) and the device session needs no redirect. If `OxySession` ever runs the registry
classification (the `clientId` check of `createWebSession`) it will take `clientId` there, once, for every app.

What an app wires (Mention's `SessionBackend`, Gemies' already is):

1. Depend on `OxyCore` and `OxyWebHost` by path (`packages/core/bloom`, `bloom-web`); `import OxyClient` comes with `OxyCore`.
2. `let host = OxyWebHost(clock: { Date.now.millisecondsSince1970 })`; at launch `await host.boot()` (the
   account id, or signed out), never earlier than the first draw (draw the skeleton while it resolves).
3. Every API call of the app goes through `authenticatedSend` / `authenticatedGet` (`OxyClient`) with
   `session: host.session` and the app's own base URL: bearer, one refresh and one retry after a 401, the
   answer as `AuthReply`. Gemies' `OxySessionCalls` is a 60-line wrapper of exactly that.
4. Sign-in: the screens call `host.auth` (`SignInService`); a success is `host.auth.commit` (done by `OxyAuth`).
   The screens are `OxyAccountUI` (PR #2489, once it imports OxyCore: see below).
5. Sign-out: `host.signOut()`.

## What it does not do

- **Not the sign-in screens.** `OxyAccountUI`'s `SignInScreen` is PR #2489 (open). It declares its own
  copy of the sign-in types, so an app cannot import it beside OxyCore (`B0807`, G11 of
  `bloom-native-gaps.md`); the plan is that OxyAccountUI imports OxyCore and drops its copy
  (`conformance/run.sh` of `bloom-android` already assembles it that way). Until that lands a Bloom web
  app cannot draw the screen over `host.auth`.
- **Not interoperable with the React app's `localStorage` keys** (`oxy.auth.v1`, `oxy.auth.token.v1`): Bloom's
  `SecureStore` keeps its own prefix. A person signed in to the React app on the same origin signs in once
  more when the origin moves to the Bloom page. Reading those keys needs a raw `localStorage` in Bloom's std.
- **No cross-tab sync and no proactive refresh.** The TypeScript web session follows an account switched or signed
  out in another tab (the device socket) and refreshes the token before it expires (`startTokenRefreshScheduler`).
  Here the token is refreshed when a request gets a 401 and at the next boot, which is correct but not eager;
  a second tab learns of a sign-out at its next 401. Both need Bloom std (a `storage` event, a WebSocket for the
  device socket: Bloom gap) and are the rows B0-01 of Mention asks for.
- Not iOS, not account switching (`OxySession` has none yet), not the device socket.

## Checks

`cd packages/core/bloom && bloom check && bloom test` (the OxyClient tests: the base64url decoder, the claims),
`bloom check` and `bloom test` in `bloom-web` (4 tests over the real session: signed-out boot, warm-token boot, sign-out, the device proof), `bloom check` in `bloom-android`, `bloomc build packages/core/bloom --lib` (TypeScript lane
unchanged: `OxyClient` is not part of it). Not run: `bloom-android/conformance/run.sh` (needs bloom-native
and a Gradle cache; its package list was updated for the moved files), a browser, the network.
