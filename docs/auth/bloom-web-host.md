# The Oxy session of a Bloom web app (`OxyWebHost`)

Status: built on the branch `feat/g-web-session` (over `claude/oxy-bloom-native`), checked with `bloom check` and
`bloom test`; **never run against `api.oxy.so` from a browser**. Lane: Gemies web (`beta.gemies.ai`), then
Mention (`beta.mention.org`).

## What was missing

A Bloom page (`bloom build web --renderer dom`) had no session of its own. `@oxy.so/core/session`'s
`createWebSession` (TypeScript) restores a session this origin already holds; it signs nobody in, and
sign-in belongs to the account dialog, which is React. OxyCore (Bloom) has the session (`OxySession`) and
the sign-in calls (`OxyAuth`), written once, and asks its host for only two things: a credential store
and the two bearer-less HTTP calls. Android's host (`OxyHost`) supplies them over the Keystore and
`HTTPClient`; the web had no host.

## What it is

```
packages/core/bloom-host/   OxyHostKit  the platform-free half of a host (moved out of OxyHost):
                                         HttpAuthTransport, HttpDeviceTokenMinter, authenticatedSend/Get,
                                         SecureCredentialStore, signOutOfDevice, the access token's claims
packages/core/bloom-web/    OxyWebHost  OxyWebHost: session + auth + boot() + signOut()
packages/core/bloom-android/ OxyHost    now imports OxyHostKit; its signOut is OxyHostKit's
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
- **Claims** are read in Bloom (`decodeAccessTokenClaims`, base64url, printable ASCII only); Android keeps
  its Kotlin decoder (`OxyPlatform.tokenPayload`) until someone moves it.

## Contract points touched

None changed. It uses, as the TypeScript web session does: `POST /auth/signin/*`, `POST /auth/signup`,
`POST /session/device/token`, `POST /session/device/signout`, `GET /users/me` and CORS from the origin
(`webOrigins` of the Oxy application of the app: Gemies' registry entry already admits
`https://beta.gemies.ai`). Not done and a contract question: the registry classification of the app's
lane (`resolveApplicationSessionLane`, `GET` of the application's public record before any stored secret
is used). OxySession in Bloom does not run it, on Android either; for a first-party app (always the
`device` lane) the result is the same.

## What it does not do

- **Not the sign-in screens.** `OxyAccountUI`'s `SignInScreen` is PR #2489 (open). It declares its own
  copy of the sign-in types, so an app cannot import it beside OxyCore (`B0807`, G11 of
  `bloom-native-gaps.md`); the plan is that OxyAccountUI imports OxyCore and drops its copy
  (`conformance/run.sh` of `bloom-android` already assembles it that way). Until that lands a Bloom web
  app cannot draw the screen over `host.auth`.
- **Not interoperable with the React app's `localStorage` keys** (`oxy.auth.v1`, `oxy.auth.token.v1`): Bloom's
  `SecureStore` keeps its own prefix. A person signed in to the React app on the same origin signs in once
  more when the origin moves to the Bloom page. Reading those keys needs a raw `localStorage` in Bloom's std.
- Not iOS, not account switching, not the device socket.

## Checks

`cd packages/core/bloom-host && bloom check && bloom test` (6 tests: the base64url decoder, the claims),
`bloom check` in `bloom-web` and `bloom-android`, `bloomc build packages/core/bloom --lib` (TypeScript lane
unchanged: `OxyHostKit` is not part of it). Not run: `bloom-android/conformance/run.sh` (needs bloom-native
and a Gradle cache; its package list was updated for the moved files), a browser, the network.
