# Changelog — `@oxy.so/core`

## 7.99.0

- A device the server does not know (it was revoked when the last account signed out, here or on another origin) is now answered like a signed-out one: the mint reads `200 { signedOut: true, reason: 'invalid_device_secret' }` as `NoActiveSessionError` with the status and message of the `401 invalid_device_secret` it replaces, so the secret is still dropped on every lane and the browser draws no failed request. Nothing is granted. Older servers still answer 401 and are read as before.

## 7.98.0

- A browser that is signed out no longer draws failed requests in its console on every load. The device-secret mint asks for the signed-out answer (`acceptSignedOut`) and reads the server's `200 { signedOut: true }` as `NoActiveSessionError`, which carries the status and message of the `401 no_active_session` it replaces, so every lane that reads a refused mint (cold boot, the refresh scheduler, the shared-credential adopt) keeps its one handling: the secret is kept and the session is signed out. An older server still answers 401 and is read as before; a wrong or revoked secret is still a 401 and is still cleared. Needs `@oxy.so/contracts` 7.34.0 on the server side.

## 7.97.0

- New strings for a refused account deletion (`deleteAccount.errors.paymentSettling`,
  `.paymentUnverified`, `.subscriptionActive`), in all 16 locales.

## 7.96.0

- `users.deleteMe` resolves when the server signs the account out before it answers, which
  is its normal order. The answer used to be discarded with `AUTH_SESSION_CHANGED`, so a
  deletion that had worked read as failed. After a lost answer it asks about the deleted
  account even when this client has moved to another one.
- New request option `endsSession`, for a request that ends the session it is sent with.

## 7.95.6

- New strings for the three parts of a date of birth (`signup.birthdate.day`, `.month`,
  `.year`), in all 16 locales.

## 7.95.5

- The sign-in form can label the account creation divider with “Or” in all 16
  locales. The single-account explanation, including its host app variant, is
  also translated in every locale. The device-code screen keeps its uppercase label.

## 7.95.4

- The client account dialog snapshot exposes the optional `userCode` already supplied by the
  Commons sign-in handle. It travels with its QR and clears with the request.

## 7.95.3

Same `@oxy.so/contracts` (7.31.0).

### Changed

- **Help & Support and Oxy One say Gemies, not Alia.** Alia the standalone app is retired and Gemies (gemies.ai) is where the assistant lives. The account center's help row reads "Ask Gemies for help" (`help.alia.title`, `help.alia.openError`) and Oxy One's credits line "For Gemies and the Oxy API." (`oxyOne.creditsDescription`), in English and Spanish, the only languages that carry these screens; the other languages fall back to English, which now says Gemies. Catalog key names are unchanged.

## 7.95.2

Same `@oxy.so/contracts` (7.31.0).

### Changed

- Depends on `@oxy.so/protocol` 1.11.2, whose `expo-modules-core` peer is optional: installing core no longer installs `expo-modules-core`, React Native or Metro in an app or server that is not an Expo app.

## 7.95.1

Same `@oxy.so/contracts` (7.31.0).

### Fixed

- **Deleting the account (`users.deleteMe`) is waited for, and an answer that never came is checked.** `DELETE /users/me` removes the account's mail, files, sessions and social graph before it answers (about 13 s in production), and the 5 s default cut it off: the app showed a network error while the server went on and deleted the account (a signup QA run, 2026-12-31: the request logged as aborted at 5.0 s, "Account deleted" 8 s later). The call now waits 60 s (every other request keeps the default). When it gets no HTTP answer at all (a timeout or a lost connection), it asks `GET /users/me`: refused (401, 403) or not found (404) means the account is gone, and `deleteMe` resolves; an account that still answers, an offline device and every answer the server did give (a refusal, a 409 hold, a 5xx) still reject as before. Commons, and any app calling `deleteMe`, gets this without a change of its own.

## 7.95.0

Same `@oxy.so/contracts` (7.31.0).

### Added

- **An application limits its own files to some countries (`oxy.assets`):** `setUserMediaCountries(ownerUserId, fileId, allowedCountries)`, `userMediaCountries(ownerUserId, fileId)` and `clearUserMediaCountries(ownerUserId, fileId)` (`PUT`/`GET`/`DELETE /assets/service/user-media/:id/countries`, acting for one of the application's content accounts under its declared `oxy:files`). `cloud.oxy.so` then serves the file, every rendition and every HLS segment, only to viewers in those countries and answers 451 to any other, one whose country is unknown or Tor included; `applied` says when every object carries it. Additive.

- **The account's colour in Bloom (`OxyClient`, `OxyHost`):** `accountColor(user)` (the account's `color`, else its portable `themePreference.colorPreset`, a preset's name only), `entitledAccountColors(user)` (the presets the account may wear: the free ones, its own handle's, and `mono` while its `personalization.mentionMono` grant holds: what services 15.x's `useAccountColorSave().colors` offered), `accountColorUpdate(name, user:, mode:)` (the `PUT /users/me` body) and `OxyAccount.saveAccountColor(_:mode:)` (refuses a preset the account may not wear before any request). Bloom apps' colour pickers read these instead of an app-local rule, so a Plus account sees `mono` in every app. Additive.
- **A public profile by username in Bloom (`OxyClient`, `OxyHost`):** `OxyAccount.userByUsername(_:)` (`users.byUsername`, the Expo SDK's `getProfileByUsername`: `GET /profiles/username/<handle>`, anonymous when no one is signed in) answers `ProfileByUsername`: the profile, `notFound` (a 404 or 400) or `failed` (ask again); `@Ana` and `ana` are one handle (`profileHandle`). `userByUsernameQuery(_:)` is its keyed read for a @handle page: the profile, none for nobody, and a failed read throws so it is retried. Additive.
- **The per-app data store in Bloom (`OxyClient`, `OxyHost`):** `OxyAccount.appDataGet`, `appDataSet`, `appDataDelete` and `appDataList` (`appData`, `/users/me/app-data/<namespace>/<key>`). A namespace or key outside `[a-z0-9_-]{1,64}` throws `AppDataIdentifierInvalid` before any request. Additive.

### Fixed

- **One `@noble/hashes` in an app that installs core.** `@noble/curves` and `@scure/bip39` each pin `@noble/hashes` exactly, and core's ranges (`@noble/hashes ^2.5.0`, `@noble/curves ^2.5.0`, `@scure/bip39 ^2.4.0`) resolved to two families, so Homiio's web export bundled `@noble/hashes` twice (~8 KB gzip). Core now pins the three exactly from one family (`2.5.0`), and `nobleHashesOneCopy.test.ts` fails when a bump moves one without the others. An app drops any override it carried for it.

## 7.93.0

Same `@oxy.so/contracts`.

### Added

- **Firebase Cloud Messaging for backends, from `@oxy.so/core/server`:** `createFcmSender`, `readFirebaseServiceAccount`, `fcmData` and `BLOOM_NOTIFICATION_CHANNEL`. The one sender for pushes to a Bloom app's Android devices (Bloom's `Notifications.pushToken()` is a raw FCM registration token): FCM's HTTP v1 API with the service account's own OAuth grant, no `firebase-admin` and no Firebase app to name. Each token gets an outcome, `delivered`, `gone` (FCM's `UNREGISTERED` only: retire it) or `failed` (keep it). oxy-api sends with it; Mention, Allo and Gemies can switch their `firebase-admin` senders to it.

## 7.92.0

`@oxy.so/contracts` 7.30.0.

### Added

- **`getOxyDeviceId(req)`: the Oxy device a user session belongs to.** `server.middleware.auth()` sets `req.oxyDeviceId` from Oxy's session validation (`deviceId`, which `/session/validate-header` and `/session/validate` already answer, and the supervised lane's `POST /safety/service/session` will answer to Oxy's own services once its consumers run this version), never from a header or the bearer's undecoded claim. Every Oxy app that joined the same shared DeviceSession (ADR 0029) presents the same id, so a service can tell two apps on one phone apart from two phones (Allo uses it to send one chat notification per phone). `null` for a request that is not a user session, or when Oxy reports none. `SessionValidation.deviceId` is typed. Additive.

## 7.91.0

Same `@oxy.so/contracts`.

### Changed

- **An app assertion whose keys cannot be read is "try again", never "no app".** `verifyAppAssertion` throws `OxyJwksUnavailableError` when Oxy's JWKS cannot be read and no key set read within `JWKS_MAX_STALE_MS` (6 hours) holds the token's key, or when a `resolvePublicKey` passed in throws. It still returns `null` for every token that is not valid. A service answers 503 on the error instead of refusing the app (Allo refused a device registration with a permanent 403 during an Oxy outage). Callers that want the old reading catch it: `verifyAppAssertion(...).catch(() => null)`.
- **`createOxyJwksKeyResolver` keeps the last-known-good key set.** Past its five-minute cache window, while the set cannot be read, a key the last set held is still served for up to 6 hours; past that, or for a key it lacks (a rotation during an outage), it throws `OxyJwksUnavailableError` instead of resolving to `undefined`. A failed read is retried at most every five seconds. A fresh set still resolves an unknown `kid` to `undefined`. Capability tickets keep their reading (a key set that cannot be read is `unknown_key`).

### Added

- `OxyJwksUnavailableError` and `JWKS_MAX_STALE_MS` from `@oxy.so/core/server`.

## 7.90.0

Same `@oxy.so/contracts`.

### Added

- **`ServiceAssetMetadata.audioTracks`** (type `ServiceAudioTrack`) lists a video's audio tracks from `oxy.assets.metadataByIds`: `{ index, language, label, default, inMaster }`, in stream order, with `language` a BCP 47 tag or `null`. A video with two or more tracks is packaged with each as an HLS alternative rendition, so a player lists and switches them from the master playlist itself (ADR 0075). Absent until the video was probed, for a silent video and for every file that is not a video.

## 7.89.1

Same `@oxy.so/contracts`.

### Security

- **`isOfficialWebOrigin` no longer trusts mention.earth or any subdomain of it.** Since 2026-12-13 every `<username>.mention.earth` is a Mention user's Bluesky handle, so the apex cannot be first-party: any account holder would have had an official origin. The apex only redirects to mention.org, so nothing needs it.

## 7.89.0

Same `@oxy.so/contracts`.

### Added

- **The app assertion carries the application's authority.** `VerifiedAppAssertion.authority` is `first_party` (one of Oxy's own, trusted applications, as the code registry seeds them: ADR 0066), `third_party`, or `null` for an assertion signed before Oxy wrote the claim (treat it as not first-party). A service decides "is this one of Oxy's apps" from the verified assertion: no list of ids, no env var, no extra call. The claim (`authority`) is optional in `oxyAppAssertionClaimsSchema`, so this version verifies assertions with and without it; Oxy signs it once the verifiers run this version. `OXY_APP_AUTHORITIES` and `OxyAppAuthority` are exported from `@oxy.so/core/server`.
- **`noindex`** in `buildOxyPagesHeaders` and `oxy.pages-headers.json` sends `X-Robots-Tag: noindex` for a whole static host (`auth.oxy.so` and `console.oxy.so` use it).

## 7.88.0

`@oxy.so/contracts` 7.25.0.

- **`oxy.ethos.standing(userId?)`** reads what a person's Ethos allows (never cached; the person, or an Oxy service) and **`oxy.ethos.thresholds()`** the public minimums and the published formula. Treat any failure as "allowed": the default while scoring is off.

## 7.87.0

`@oxy.so/contracts` 7.24.0.

- **Usernames are lowercase.** `validateAndSanitizeUserInput(value, 'username')` follows the contract: a capital is refused, not folded. The copy says so: `usernamePolicy.lowercase` (new), `usernamePolicy.hint` ("Lowercase letters, numbers, - and _. No spaces.") and the "Username rules" sentence of `learnMoreUsernames`, in English and Spanish.

## 7.86.0

Same `@oxy.so/contracts`.

- **Ethos copy in every dictionary.** The strings that said "Reputation" say "Ethos" (untranslated in every language; explainers say "Ethos by Oxy"). The `reputation.*`, `welcomeNew.reputation.*` and `profile.reputation` keys are now `ethos.*`, `welcomeNew.ethos.*` and `profile.ethos`; `translate()` still answers the former keys.

## 7.85.0

`@oxy.so/contracts` 7.23.0.

- **Oxy Reputation is now Ethos, by Oxy** — one feature across every Oxy app and service. `oxy.ethos` (`EthosApi`; `ServerEthosApi` with `award` on `OxyServer`), `ethosCategoryLabel`, `ETHOS_CACHE_PREFIX` and `User.ethosTotal`. The SDK calls `/ethos/*`.
- `oxy.reputation`, `ReputationApi`, `ServerReputationApi`, `reputationCategoryLabel`, `REPUTATION_CACHE_PREFIX` and `User.reputationTotal` remain as `@deprecated` aliases of the same implementation.

## 7.84.0

Same `@oxy.so/contracts`.

### Added

- **The files of the account a first-party service acts for** (ADR 0066, `oxy:files`), on the server lane (`OxyServer`) with `oxy.assets.actingFor({ accountId, requesterAccountId })`: `listUserMedia(ownerUserId, { limit, offset, inUse, status })` lists its library with what holds each file and its renditions (`GET /assets/service/user-media`), `userMediaUsage(ownerUserId)` answers what it stores and may store (`GET /assets/service/user-media/usage`), and `deleteUserMedia(ownerUserId, fileId)` deletes one that nothing holds (`DELETE /assets/service/user-media/:id`; 409 `FILE_IN_USE` for a file any application references).

## 7.83.0

Same `@oxy.so/contracts`.

### Added

- **`oxy.assets.mediaChanges({ cursor, limit })`** on the server lane (`OxyServer`) lists the files the calling application owns or references whose playable media changed (a published HLS rung, a poster, captions, a video probe) since `cursor` (`GET /assets/service/media-changes`, `files:read`). Re-read them with `metadataByIds`.

## 7.82.0

`@oxy.so/contracts` 7.22.0.

### Added

- **Per-application profiles** (oxy ADR 0073, #2607): `oxy.appProfiles` lists, edits and resets the account holder's profile in each application (`list`, `update`, `reset`), and on the server lane (`OxyServer`) `oxy.appProfiles.self.get|update(userId, …)` reads and edits the calling application's OWN profile of an account, with `oxy.appProfiles.actingFor({ accountId })` for a first-party service acting for the person (ADR 0066). `isAppProfileVersionConflict` and `isAppProfileFieldNotSupported` name the refusals.
- **`oxy.accountEvents.verifyEvent(token)`** verifies a token of any account event Oxy sends (`account.deleted`, `profile.updated`) and returns it discriminated on `type`; `verify` still accepts deletions only. `accountEvents.list({ types })` asks the pull feed for `profile.updated` too, and `OxyProfileUpdatedEvent` and the typed feed items are exported.
- The user-invalidation handler passes the optional `fields` of an event on.

## 7.81.1

Same `@oxy.so/contracts`.

### Fixed

- **A person's name, from the dry run of the stored names:** at most two generic (Inherited) marks on a letter, so zalgo no longer survives a clean three marks deep. `cleanDisplayName` turns the turned and reversed letters of upside-down text (`ᴉ`, `ᴎ`, `ᴧ`) and the modifier small capitals (`ᶦ`) into plain letters instead of splitting the word where they stood, and drops `º` and the Hangul compatibility jamo of emoticons (`ㅇㅅㅇ`) instead of mapping them to a stray `o` or a lone jamo.

## 7.81.0

Same `@oxy.so/contracts`.

### Changed

- **A person's name is a real name** (owner, 2026-12-12). `isValidDisplayName` (and `isValidAccountName` for a personal account) accepts letters of the scripts real names are written in, the marks those scripts put on a letter, spaces, the hyphen between two letters (`Jean-Luc`), the apostrophe (`'`, `’`, `ʻ`, `ʼ`) and the period after a letter (`J. R. R. Tolkien`), and nothing else: no emoji, digits, symbols, other punctuation, invisible characters, superscripts or modifier letters (`ᶜʸⁿⁱᶜⁱˢᵐ`), small capitals, fullwidth or "fancy font" letters (`𝓑𝓮𝓷`), and no zalgo (at most six marks on a letter, three of them generic, never the same twice). Script iteration marks (`佐々木`, `ジョージ`) and ZWNJ / ZWJ inside a Persian, Sinhala or Brahmic word stay valid.
- The rule lives in OxyCore's Bloom module (`lib/OxyCore/PersonName.bloom`, tables generated by `bun run generate:person-name`), so `@oxy.so/services`' Bloom screens run the same code as the API. It works on code points against generated tables, with no Unicode property escape, so it runs on Hermes.
- The `invalidChars` sentence for a name says so in every language, and the account screens' name errors are translated in all of them.
- OxyCore's Bloom is compiled with `@oxy.so/bloom-language-compiler` 2.0.0.

### Added

- **`cleanDisplayName(raw)`**: the same rule in sanitize mode, for a name synced from another network or stored before the rule: compatibility letters become plain ones (NFKC, small capitals, `🅐`), emoji, symbols, digits and brackets go, invisible characters and refused marks are dropped, hyphens, periods and apostrophes out of place become spaces; the result passes `isValidDisplayName`. `⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)` → `VOTE cynicism acceptance Ben Royce`.

### Removed

- `DISPLAY_NAME_ALLOWED_SCRIPTS`, `DISPLAY_NAME_DISALLOWED_SOURCE`, `DISPLAY_NAME_ORPHANED_MARK_SOURCE` and `DISPLAY_NAME_UNFLANKED_SEPARATOR_SOURCE`: the regex sources of the old policy. Use `isValidDisplayName` and `cleanDisplayName`.

## 7.80.0

Same `@oxy.so/contracts`.

### Added

- **The Bloom module layout** (`bloom.json`, `lib/`, `modules/`): OxyCore, OxyClient and OxyHost for Bloom apps, which read them by path; the React and server entries are unchanged.
- **`OxyAccount.appAssertion()`** (Bloom): trades the platform's proof for Oxy's `OXY-APP+JWT` naming the app (ADR 0045).
- **`OxyFollows.seedViewerGraph`** (Bloom): one read of the viewer's graph (`GET /users/me/graph`) seeds every follow state.
- **`ServiceAssetMetadata.hasAudio`**: whether a video has an audio track, from the probe of its original; absent until the video was probed and for every file that is not a video.

## 7.79.0

Same `@oxy.so/contracts`.

### Added

- **`oxy.assets.captions`, `setCaption`, `deleteCaption`**: a video's caption tracks, one WebVTT file per language (SubRip is converted). `AssetCaptionTrack` says whether speech-to-text wrote it (`auto`) and carries the `readyAt` revision of its CDN URL.
- **`oxy.assets.setPoster`, `resetPoster`**: choose a video's poster (a frame by `timeSec`, or another image you own by `imageFileId`) or go back to the automatic one.
- **`ServiceAssetMetadata.captions`, `posterRevision`, `posterUrl`**: what `OxyServer`'s `assets.metadataByIds` now reports for a video. Each is absent when there is nothing to say, so other files keep their shape. Pass `posterRevision` as the `revision` of the video's image sizes (`publicUrl(id, 'w1280', undefined, { revision })`) to show the chosen poster through every cache.

## 7.78.0

Same `@oxy.so/contracts`.

### Removed

- `oxy.users.requestVerification`: verification comes from an account's reputation and cannot be requested. The API has retired the route behind it: `POST /users/verify/request` now answers 410 Gone (`VERIFICATION_REQUEST_RETIRED`) whatever SDK version calls it.
- Translations: `accountVerification.*` and `editProfile.items.verifyAccount.*`, which only the removed services screen drew.

## 7.77.0

### Added

- **`oxy.aid.review`, `requestReview`, `appealReview`**: the applicant's jury review of an aid denial (oxy ADR 0072).

## 7.76.0

### Added

- **`oxy.aid`**: `decisions()` and `decision(id)`, the signed-in person's aid decisions with their rules and reason (oxy ADR 0071).

## 7.75.0

### Added

- **`OxyServer.civic.eligibility(accountId)`**: whether the account is a verified real person, and its age band, read by an Oxy service acting for it (oxy ADR 0070). `ServerCivicApi` is exported from `@oxy.so/core/server`.

## 7.74.0

### Added

- **`oxy.termsNotice`**: `get()` and `dismiss(version)`, the signed-in account's advance notice of a Terms & Privacy Policy change (`GET /users/me/terms-notice`, `POST /users/me/terms-notice/dismiss`). The types are `TermsNotice` and `TermsNoticeState`.
- Translations: `termsNotice.*` (the notice's text, links and close label).

## 7.73.0

### Added

- **`OxyAuth`: the HTTP side of sign-in and sign-up, written once in Bloom** (`@oxy.so/core/bloom`). It implements services' `SignInService` with `oxy.auth`'s calls, for a host with no React (Mention's Kotlin host first):
  - the email start, confirm, collect and choose; the password; the second factor; the username check; the sign-up email code and the sign-up.
  - Each sends the same body as `oxy.auth` and checks the answer against the same contract.
  - A failure reads as `OxyServices` reads it: the API's code, else the status's; the status; the wait from `details.retryAfterSeconds`, else `Retry-After`; and a refused field with its message.
  - An answer it cannot read is a failure with no code and status -1. No answer is `NETWORK_ERROR` with status 0.

  `OxyAuth(session:, transport:)`. The host fills `AuthTransport.send(method, path, json)`: one anonymous request, with no bearer, no cache and no retry, and the raw `AuthReply` (status, JSON body, `Retry-After` seconds, or `unreachable`).

  It never plants a token. A session the server minted comes back as `.session(SessionGrant)`, and only `OxySession.commit` plants it. A request's secret stays in the caller's `EmailRequest`, in memory. Nothing distinguishes an unknown account (ADR 0030 D2). There is no scope or consent step (ADR 0066).
- **`OxySession.deviceProof()`**: the device proof a sign-in carries.
  - On a web host it is the stored device id and secret, as services' `OxyContext` provides on the web.
  - On a native host it is none, as `OxyContext` installs no provider there. A native sign-in therefore lands on a device of its own, which `commit` stores. Joining a device that may hold another active account needs the activation that comes later.

Proof:
- `oxyAuthParity.test.ts` (76 tests, in CI): for 37 cases, a real `OxyServices` over a scripted `fetch` and the TypeScript build of `OxyAuth` print the same request and outcome. Both match `bloom/conformance/auth.txt`.
- `bloom/conformance/run.sh` prints `auth.txt` on TypeScript and the JVM.

## 7.72.0

### Added

- **`OxySession.commit(grant, firstFactor)`: a sign-in becomes the device's session**, ported from services' `handleWebSession` → `commitSession` (device lane, account mode).
  - A grant without its session, its bearer or its account's id is refused with a `SignInFailure` (`invalid_session_grant`) and changes nothing.
  - Otherwise the bearer is planted first.
  - The credential is written only when the grant carries the device id and secret. A failed write is not a failed sign-in: the next boot asks again.
  - The sign-out marker is released last.

  `CredentialStore` gains `signedIn(state, firstFactor:)`, the commit's write, which a platform's setup store reads as `save(state, setup)`, and `allowSignIn()`. A boot or a mint that was out when a commit or a sign-out landed no longer overwrites it.

  The server's sign-in already adds the account to the device set (`activate: if-empty`). Activating it over another active account, the device socket and the profile come later.
- **`OxySession` is `@Observable`**, so a view follows a sign-in or a sign-out started anywhere else. On Kotlin its fields are Compose state; on TypeScript it extends std `Observable` (`$subscribe`).
- **`OxySession.canUsePrivateApi` and `isPrivateApiPending`**, `useOxy()`'s gates, with the new `hasAccessToken` and `bearerSubject`. The subject is the bearer's `userId` claim, else `id`, as `oxy.session.userId` reads it. Only a known mismatch closes the gate.
- **OxyCore's sign-in types**: `SessionGrant`, `FirstFactor`, `SignInStep`, `SignInFailure`, the `SignInService` protocol and the rest of services' `SignInService.bloom`, moved verbatim. services' copy goes once its Bloom package imports OxyCore.

Proof:
- `oxySessionCommit.test.ts` (17 tests, in CI) runs the TypeScript build against these rules and against a real `OxyServices`' subject.
- `bloom/conformance/run.sh` prints the same 17 new lines on TypeScript and the JVM; the 20 cold-boot lines are still `session.txt`.

`@oxy.so/core/bloom` grows by about 1.1 KB min+gz (esbuild). The root entry is unchanged.

## 7.71.0

### Added

- **`OxySession` in OxyCore: the Oxy session of a host with no React**, written once in Bloom for every backend (Mention's Kotlin host first) and reached through `@oxy.so/core/bloom`. It is the account-mode cold boot of `runSessionColdBoot` (the warm token when it is good for more than the refresh lead, else a mint from the device secret, else signed out) and the device-secret mint of `refreshDeviceSecretArm`, with the same rules:
  - only `invalid_device_secret` judges the secret bad; any other 401, a 429, a 5xx or no answer keeps it;
  - a rotated secret is stored, compare-and-swap, before its token is planted, and nothing is planted when it cannot be;
  - a sign-out during a mint discards its token and keeps only the rotated secret;
  - a holder's authoritative rejection records the sign-out marker, which then withholds the warm token on a native host;
  - concurrent mints share one call.

  The host supplies only I/O: a `CredentialStore` (where `oxy.auth.v1` lives) and a `DeviceTokenMinter` (`POST /session/device/token`). `OxySession.credentials` is the existing `OxyCredentials` lane, which refreshes through the mint once `connect()` is called. The session is the person's own: nothing here asks for scopes or consent or sends `actingFor`, which is for a first-party workload (ADR 0066). Twenty scenarios print the same lines from core's TypeScript cold boot on a real `OxyServices` (`oxySessionParity.test.ts`, in CI), from the Bloom code compiled to TypeScript, and from the Kotlin backend on the JVM (`bloom/conformance/run.sh`, which now runs `@MainActor` on one thread of its own). The shared-device and Commons-proof lanes, identity mode, the offline hint and the deadline come in later releases. It adds 2.1 KB min+gz to `@oxy.so/core/bloom`; the root entry and the TypeScript cold boot are unchanged.

## 7.70.1

### Changed

- **The Bloom lane is compiled with `bloomc` 1.19.0** (was 1.18.0), which brings `@MainActor` (Bloom #1252) for the session work that follows. The only change in what ships is in the generated types: a Bloom `var` field is no longer `readonly` (`TokenLane`, `UserHandleInput`, `ProfileLink`, `ProfileLinkMetadata`, `SupportedLanguage.rtl`, std `Time`), which only widens what a caller may assign. Behaviour and runtime code are unchanged. The conformance program prints the same lines on TypeScript and the JVM (bloom-native at the 1.19.0 release, 28880830a), and its helper lines are still `helpers.txt`. `@oxy.so/services`' Bloom lane compiles with this compiler too, and its checks pass unchanged.

## 7.70.0

### Added

- **`@oxy.so/core/bloom`: OxyCore's compiled declarations, for a Bloom app's `import OxyCore`.** One barrel (`src/bloom/index.ts`, written by `scripts/bloom.mjs` and checked by `check:bloom`) re-exports every file of module OxyCore under the names the TypeScript backend gives them, mangled ones included (`Claim$same`, `UserHandleInput$$UserHandleSource`). The Conformance module is not in it. The compiler checks a `.package("OxyCore", npm: "@oxy.so/core")` dependency against the sources in `bloom/` and imports what it uses from this subpath, so an app never compiles the helpers again. The barrel's code reaches no Zod, and its std/Bloom is core's own compiled copy. Bundled by Metro, which keeps whole modules, the subpath adds about 23.7 KB min+gz beyond the root entry: 19.0 KB of std/Bloom and 4.7 KB of OxyCore. Existing subpaths, peers and the root barrel are unchanged.

## 7.69.0

### Added

- **The pure helpers Bloom apps need are in `OxyCore`, and `bloom/` ships in the package**, so a `.bloom` file reads them with `.package("OxyCore", npm: "@oxy.so/core")` and `import OxyCore` instead of importing TypeScript. `normalizedUserHandle(_:)` takes a `UserHandleInput` (`username`, `handle`, `instance`, `isFederated`, `type`, `federationDomain`, all optional); `UserHandleSource` is what a user type conforms to so its callers write `normalizedUserHandle(user?.userHandleInput)`. `normalizedProfileLinks(_:_:)` with `ProfileLink` and `ProfileLinkMetadata`, `supportProviderOf(_:)` with `SupportProvider`, and `normalizedLocale(_:)`, `languageMetadata(_:)`, `languageName(_:)` and `nativeLanguageName(_:)` over the same 57-locale catalog (`supportedLanguages`). Each follows the rules of its TypeScript counterpart (`getNormalizedUserHandle`, `normalizeProfileLinks`, `supportProviderOf`, `normalizeLocale`, `getLanguageMetadata`, `getLanguageName`, `getNativeLanguageName`), which are unchanged: a shared case table prints the same lines from the TypeScript functions, from the Bloom ones compiled to TypeScript (`bloomHelpers.test.ts`) and from the Kotlin backend (`bloom/conformance/run.sh`). The tarball gains `bloom/` without its `conformance/` scripts or the compiler's `.bloom/` cache; `package.json#exports` is unchanged.

## 7.68.1

### Performance

- **A page with no React that reads the session no longer loads `buffer` up front.** `@oxy.so/core/session` imported the crypto polyfill, which sets a global `Buffer` as well as the `crypto.getRandomValues` shim, and `sideEffects` kept it in every bundle. `./session` now imports only the shim (`crypto/randomPolyfill`); the root, `./crypto` and `./civic` still import both. Nothing the session loads reads a global `Buffer`, and on React Native `@oxy.so/services` imports core's root first, so both are still installed before anything else there. In `check:web-session-dom` the page loads 13.4 KiB (5.8 KiB gzip) up front, down from 41.2 KiB (13.7 KiB gzip), and the check now fails when `buffer` is loaded up front. The public API and `package.json#exports` are unchanged; `sideEffects` lists the new file.

## 7.68.0

### Added

- **`createWebSession({ baseURL, clientId })` in `@oxy.so/core/session`: the Oxy session of a web page with no React.** It is the session `OxyProvider` runs on the web, without the provider:
  - **One session with the React app.** It reads and writes the same per-origin device credential in `localStorage`, so a page and the React app on one origin share one session.
  - **The same boot and refresh.** It runs the same cold boot (`runWebSessionColdBoot`: the registry classification before any stored credential is used, the device-secret mint, the 12 s deadline) and the same refresh single-flight and scheduler.
  - **What it gives.** `getSnapshot()` (`restoring`, `signedIn` with the account's profile, or `signedOut`), `subscribe`, `getAccessToken`, `refresh`, `signOut` (which clears the stored credential when the last account leaves) and `restored()`.
  - **Changes made elsewhere.** It follows an account switch or sign-out made elsewhere through the device `SessionClient`. The client's socket loads `socket.io-client` with `import()` only once a session exists (`realtime: false` turns it off).
  - **No sign-in.** It signs nobody in and never says whether an account exists.
- **`peekWebSession()` and `loadWebSession(options)`, the first load of a page without React.**
  - `peekWebSession()` answers synchronously from `localStorage`, with no network: `likelySignedIn` (with the account's id and, when this origin's web session saved one for that same account, its summary: handle, display name, avatar) or `signedOut`. A page draws the right shell from the first frame.
  - `loadWebSession` is `createWebSession` with the session's code loaded by `import()`, so a page's first load holds only the peek.
  - `saveWebSessionAccountSummary(account | null)` writes or drops that summary (`oxy.web-session.account.v1`). The web session calls it, and so does `OxyProvider` on the web (services 15.1.6), so a page's first visit after the React app already draws the account.
- **`resolveApplicationSessionLane` and `classifyApplicationSessionLane`** (the registry's `device` or `oauth` lane for an app) are exported. `runWebSessionColdBoot` takes `clientId` and classifies with them when no `resolveSessionLane` is given.
- **`web-session-dom/`, the proof.** It is a Bloom page that peeks and then loads the session, through a binding module (`extern module "@oxy.so/core/session"`), built by `bloom build web --renderer dom`. After `bun run build`, `bun run check:web-session-dom` fails in either case:
  - a chunk holds React, React DOM or React Native;
  - `socket.io-client` is in what the page loads up front.

  The page loads 41 KiB (13.6 KiB gzip) up front, about 10 KiB gzip of it the `Buffer` shim of the crypto polyfill; the session itself loads on demand.

## 7.67.0

### Added

- **`oxy.topics.resolveEach(names)`**: resolves names to catalogue topics and answers position by position, so each name reads its topic even when that topic is called something else (an alias, another spelling, a merged topic). `resolveNames` returns the topics without saying which name each answers. Needs an API that returns `results` from `POST /topics/resolve`.

## 7.66.0

### Added

- **The provider cold boot and the session's token transport are in `@oxy.so/core/session`**, so a host without React runs the same session as `OxyProvider`. `runWebSessionColdBoot` is the boot around `runSessionColdBoot`: the registry classification before any local secret is used, the cached paint and its background check, the OAuth return leg, the 12 s deadline and the handoff. Its platform parts are injected (`platform`: the native connectivity probe, the shared device credential slot, the OAuth return leg); left out, they are the web's (`navigator.onLine`, the address bar, no shared slot, no OAuth return leg). `createTokenTransport` is the `TokenTransport` every `SessionClient` host uses. `@oxy.so/services` 15.1.5 runs both from here with its own platform parts, with no change in behaviour. The `./session` subpath only gains named exports; `package.json#exports` is unchanged.

## 7.65.2

### Changed

- **The Bloom lane is compiled with `bloomc` 1.18.0** (was 1.16.0). The only change in what ships is Bloom's standard library text code: UAX #29's grapheme rules move from `text.ts` into `uax29.ts`, reached through `grapheme-rules.ts`, and are read only on an engine without `Intl.Segmenter` (Hermes). `OxyCore`'s generated files are unchanged, and behaviour and public API are unchanged. The conformance program prints the same 52 lines on TypeScript and the JVM. `@oxy.so/services`' Bloom lane compiles with core's compiler, and needs 1.18.0's React-free `@Observable` store in `--lib` builds and its fix for a member named `error` beside a `catch`.

## 7.65.1

### Changed

- **The Bloom lane is built with `bloomc build --lib --emit ts`** (compiler 1.16.0). `src/bloom/` holds TypeScript sources with `.js` specifiers and the parts of Bloom's standard library they reach, which reach no React, React Native or Expo. Core's tsc builds them into ESM, CJS and types as before; `bun run test` still fails when they are not what `bloom/` compiles to. The `OxyCredentials` actor ships in the package too: re-entrant at `await`, as Swift's actors are. Behaviour and public API are unchanged. `bloom/conformance/run.sh` runs the TypeScript backend's output on plain Node, with no bundler or React stub, and requires the same lines as the JVM.

## 7.65.0

### Added

- **`trustScore` on the user response (contracts 7.12.0).** A public integer 0-100 next to `trustLevel`, the continuous input for a trust badge. Reputation alone decides it; a restricted account reads 0.

## 7.64.0

### Changed

- **HttpService's request policy and `createLinkedClient`'s token mirroring are written in Bloom** (`bloom/Sources/OxyCore/RequestPolicy.bloom`, `LinkedClient.bloom`). The policy decides, per request, whether to use the session's bearer, whether the response is cached or shared with an identical request in flight, and whether it is re-sent after a transient failure. It also covers the per-call-authority and pinned-generation rules, when a 401 is answered by the anonymous provider's next bearer or by a refresh, and the CORS preflight rule. Behaviour and public API are unchanged. The conformance program prints the same lines on TypeScript and the JVM (52 lines).

## 7.63.1

### Changed

- **HttpService's credential lane is written in Bloom** (`bloom/Sources/OxyCore`, Bloom ADR 0004 D2/D5): the bearer, the session epoch that fences async work against account switches and sign-outs, the session's known context, the refresh cooldowns (15 s, 1 s expired, 60 s after a 429), the refresh's completion rules, the "nothing fresher" answer and the auth preflight. `scripts/bloom.mjs` compiles it to `src/bloom/*.generated.ts`, which the package builds as before; `bun run test` fails when the generated files are not what the source compiles to. The public API and behaviour are unchanged: the whole suite passes unmodified. The same source compiles to Kotlin, where `OxyCredentials` (an actor holding the one refresh in flight as a `Task`) owns the lane; `bloom/conformance/run.sh` runs one program on both backends and requires the same lines.
- A non-numeric `exp` claim (which no Oxy server mints) now counts as no `exp` in the auth preflight too, as it already did for the lead window and the expiry checks.

## 7.63.0

### Added

- **`OxyServer.accountsEligibleForTrends(accountIds)` (ADR 0068).** Which of these accounts may be shown as a trending person: a local personal account that is not a minor, not private, shows its profile and accepts mentions. The answer is the eligible subset and never a reason. At most 500 ids per call; first-party workloads only.

## 7.62.0

### Added

- **`oxy.topics.followTarget(slug)`.** The follow target of a topic, registered by Oxy the first time anyone asks, for any signed-in caller. Apps used `follows.ensureTarget`, the registry an APPLICATION speaks to (it needs an application session with `follow-targets:register` and the owner's admin role), so an ordinary person in Mention was refused with "Following topics isn't available for this account". The topic's target is a fact about Oxy's own catalogue, so Oxy registers it from the slug.

## 7.61.0

### Changed

- **`validateAndSanitizeUserInput('username')` checks the username's shape only** (`usernameFormatCheck` from `@oxy.so/contracts/client`). Reserved names are left to the server, whose list changes without an SDK release.

## 7.60.1

### Fixed

- **A retry waits as long as the server's `Retry-After` says.** `retryAsync` (and so every retried `HttpService` request: `GET`, `PUT`, `DELETE`; a `POST` is still never re-sent) waits at least the server's `details.retryAfterSeconds` before the next attempt instead of its own shorter backoff, and does not wait out one longer than 30 s. `HttpService` copies a `Retry-After` header (delta-seconds or HTTP-date) onto the error's `details.retryAfterSeconds` when the body does not carry it, so `retryAfterSecondsOf` and the services read path see it too. For oxy-api's 503 during a database write freeze (`Retry-After: 5`).

## 7.59.0

### Added

- **`oxy.topics.related(slug)` and `oxy.topics.observe(source, items)` (ADR 0060).** `observe` reports items with the topics each carries (staff or service only; counters add, so report an item once); `related` returns the topics most related to one, learned from those reports.

## 7.58.0

### Added

- **`verifyFileHoldersQuery`** (`@oxy.so/core/server`), with `FILE_HOLDERS_QUERY_EVENT_TYPE` (`files.holders_query`), `FILE_HOLDERS_QUERY_MAX_IDS` (2000), `FileHoldersQueryVerificationError` and the `FileHoldersQuery` / `FileHoldersAnswer` types: the synchronous request Oxy's file retention pass sends a cache holder's verified file-events endpoint before it removes a federation media-cache file, signed like a file event and answered with `{ held: [...] }`.

## 7.56.0

### Fixed

- **`createOxySecurityHeaders` sends `Cross-Origin-Opener-Policy: same-origin-allow-popups` (oxy#2368).** It passed helmet's default, `same-origin`, which severs `window.opener` once a popup reaches auth.oxy.so: the browser bridge (ADR 0029 D2) got its join code, had nobody to post it to and closed, so an app whose pages an Oxy Express backend serves (Mention) signed in on a device of its own and the browser's one session never saw the account. Measured in production on mention.org.

### Changed

- **`helmet.crossOriginOpenerPolicy: { policy: 'same-origin' }` is refused** at construction with a `TypeError` that names the fix, because the browser fails it silently. `false` (no header) and `unsafe-none` stay allowed. New export `OXY_CROSS_ORIGIN_OPENER_POLICY`.

## 7.55.0

### Added

- **`OxyServer.accountsInQuietHours(accountIds)` (ADR 0068).** Which of these accounts are in their quiet hours right now; ask before a push that can wait until morning.

## 7.54.0

### Added

- **`OxyServer.referContent({ reason, fileIds?, pageUrls? })` (ADR 0043 D14).** An Oxy service refers content it hosts to Oxy's claim review because it may be illegal. Workload identity only; idempotent; nothing is blocked until a person on the staff acts, and `file.blocked` reaches every referencing application when they do.

## 7.53.0

### Added

- **Age bands (ADR 0067).** `oxy.auth.signUp` takes `dateOfBirth`; `User.ageBand` is the derived band on the owner's own profile (absent when the date of birth is unknown); `oxy.safety.correctDateOfBirth` is the staff correction on evidence. New sign-up strings in every locale.

## 7.52.0

### Added

- **Oxy services act for people without permissions (ADR 0066).** An Oxy service whose first-party registry entry declares `actsForPeople` names the account it acts for and nothing else: `oxy.actingFor({ accountId, requesterAccountId? })`, `oxy.assets.actingFor(...)`, `oxy.linkedAccounts.actingFor(...)`, `createServiceClient({ actingFor })` and `oxy.agency.createFirstPartyExecutionAuthorization(terms, { requesterAccountId? })`. They send `X-Oxy-User-Id` (and `X-Oxy-Requester-Id` when the person operates the account) and strip any a caller passes; no session, task, ticket or requester context, so they work the same in the background. `serviceRequest` takes `requesterAccountId` beside `actAs`.
- **Receivers admit it with no change.** `middleware.auth()` sends the request's effect (`read` for `GET`/`HEAD`/`OPTIONS`, else `write`) and `X-Oxy-Requester-Id` to Oxy's verification, and sets `req.serviceActingAs.requesterId` on a first-party answer. `verifyActingAs` accepts a first-party answer without a requester proof only with the caller's presented token, `authorized: true`, no scopes, no requester context and an exact `requesterId`.
- **`oxy.apps.firstPartyActivity(accountId?)`**: what Oxy's own services did for an account, per application, receiver, effect and day (`FirstPartyActivityEntry`).

### Deprecated

- `withRequester`, `createServiceClient({ requester })`, `agency.createTask`, `createTaskExecutionAuthorization`, `createForegroundExecutionAuthorization` and `revokeTask` for Oxy's own services: superseded by `actingFor` (ADR 0066) and removed once their last callers move.

## 7.51.0

### Added

- **`startEcosystemTraffic` in `@oxy.so/core/server`: one call to start a service's ecosystem activity.** About twenty apps each carried a near-identical wrapper around `createEcosystemTraffic` (env parsing, region gate, `installFetch`, a module singleton with a pass-through middleware, a socket observer and a stop function). The call takes `service`, `ready` and optionally `workloadCredentials`, `baseURL`, `location`, `onError`/`onRecover`, `deployedOnly` and `env`, and returns an `EcosystemTraffic` handle that is inert when the process does not publish. `OXY_ECOSYSTEM_ACTIVITY_ENABLED` (`true`/`false`, anything else throws) wins; unset, it publishes where `AWS_REGION` (else `AWS_DEFAULT_REGION`) is set, or with `deployedOnly` only where the process can attest its workload identity. New type exports `EcosystemTraffic` and `StartEcosystemTrafficOptions`. `createEcosystemTraffic` is unchanged.

## 7.50.0

### Added

- **`receiverSendsNoStore` on `OxyConfig` and `createLinkedClient`: CORS preflights that are cached.** Every request went out with `cache: 'no-store'`, so the browser's HTTP cache could never hand one account's response to another. Chromium also skips the CORS preflight cache for a `no-store` (or `no-cache`, `reload`) request, whatever `Access-Control-Max-Age` the receiver sends: every bearer request from a web app went out twice (measured in Chromium: 3 OPTIONS for 3 GETs with `no-store`, 1 with `default`; Gemies' API saw one OPTIONS per GET). A backend whose every response carries `Cache-Control: no-store` can now say so; its linked client uses the default cache mode, the browser still stores nothing, and the preflight is reused. Defaults to `false`: nothing changes for a client that does not opt in.

## 7.49.0

- Depends on `@oxy.so/contracts` 7: a bot account's `character` (create and update) has no paint;
  its colour is the account's `color`.

## 7.47.1

### Fixed

- **`createOxySocketCors` admits a WebSocket handshake from the server's own origin.** A native WebSocket client sends the socket URL's own origin when its caller gives none (React Native's Android WebSocketModule, iOS's SocketRocket, OxyOS), and `allowRequest` admitted only no `Origin` or an allow-listed one, so every native app's socket to a service outside the Oxy apex family was refused with `400` (OxyOS#477: Alia's realtime socket on OxyOS, Android and iOS). An `Origin` equal to the request's `Host` with the scheme of the first `X-Forwarded-Proto` value (else of the connection being TLS) is same-origin and admitted; scheme and port are part of the comparison. Every other origin keeps the allow-list rules, the opaque `null` still refused. The long-polling `cors` answer is unchanged: a same-origin request needs no CORS headers. New type `OxySocketHandshakeRequest`.

## 7.47.0

### Added

- **`OxyHostSnapshot.preferredLanguages`** (ADR 0058 R11): a session host may name the platform's preferred languages, primary first (OxyOS's Language & Region); where it does, they are the language every app speaks. Optional; the host contract stays 1.

## 7.46.0

### Added

- **`OxyHostAccount.languages`** (ADR 0058 R10): a session host may say the account's languages, primary first, as the platform last read its profile. Optional; the host contract stays 1.

## 7.45.0

### Added

- `common.stepAnnouncement` ("{{title}}, step {{step}} of {{total}}"; Spanish too): what a multi-step flow says when it moves to a step (`OxySetupFlow`, services 14.16.0).

## 7.44.0

The Oxy Keychain's client (ADR 0063 step 2): the `/keychain` routes as `oxy.keychain`, and `KeychainClient`, one device's side of the vault, over the 7.43 cryptography. Shape and flows in docs/identity/keychain.md#sdk.

### Added

- **`oxy.keychain`**: `state`, `create`, `appendRoster`, `ownWrap`, `recoveryWrap`, `reset`, `enrollments.{create, list, get, postApproverNonce, reveal, approve, cancel}`, `items.{list, put, delete}`. No cryptography (the routes carry only ciphertext); answers checked with `@oxy.so/contracts/client`, never cached, writes never retried by the transport; refusals are `OxyApiError` with a `KEYCHAIN_ERROR_CODES` code. `openClient({ store })` loads the client from `@oxy.so/core/crypto` on first use.
- **`KeychainClient`** (`@oxy.so/core/crypto`), driven by the platform's `KeychainDeviceStore` (`load`/`save`/`clear` of a JSON-safe record whose secret fields the platform keeps in its secure storage): `status`, `createVault` + `confirmRecoveryKey` (the recovery key is shown once and must be typed back before Oxy sees the vault), `requestToJoin` / `revealWhenOpened` / `completeJoin` / `cancelJoin`, `listJoinRequests` / `openJoinRequest` / `joinRequestCode` / `approveJoinRequest(id, { codeConfirmed: true })` / `denyJoinRequest`, `joinWithRecoveryKey`, `sync` (and `sync({ full: true })`, which re-reads the whole vault and requires every item the device knows), `putItem` / `deleteItem` (on `409`: re-read, higher counter, last writer wins per item, the replaced version returned and a login's password kept in its history; a deleted id is never written again, so a write that met a deletion is kept under a new id, `deletedId`), `removeMember` and `sweepOrphans` (with a rotation), `replaceRecoveryKey`, `reset`, `forget`.
- Every answer is verified before anything is kept (roster from genesis against the pinned genesis and head, the vault summary, wraps and the generations held, items and their counters, enrollments, write answers). A failure throws **`KeychainIntegrityError`** (`reason`: `fork`, `rollback`, `genesis_mismatch`, `roster`, `summary`, `wrap`, `item`, `counter`, `incomplete`, `enrollment`, `answer`) and writes nothing. **`KeychainStateError`** (`reason`) when the device's state does not allow the operation; **`KeychainConflictError`** after four conflicting writes.

## 7.43.0

The Oxy Keychain's cryptography (ADR 0063 D8), under `@oxy.so/core/crypto`. Formats only: the `oxy.keychain` routes come with the server's contracts.

### Added

- **Seal** (`keychainSeal`, `keychainOpenSealed`): age's X25519 recipient construction, HKDF-SHA256 (salt `E ‖ R`, info `oxy.keychain.seal.v1`), XChaCha20-Poly1305 with AAD; an all-zero shared secret (a low-order key) is refused.
- **Keys**: `generateDeviceKeys`, `deviceKeysFromSecrets`, `exportPublicKeys`, `zeroizeKeyPairs`; the recovery key (`generateRecoveryKey`, `formatRecoveryKey`, `parseRecoveryKey`, `deriveRecoveryKeys`, `recoveryKeyMatches`).
- **Keyring and wraps**: `createKeyring`, `rotateKeyring`, `encodeKeyring`/`decodeKeyring` (JCS), `wrapAad`, `wrapSigningInput`, `createWrap`, `verifyWrap`, `openWrap`.
- **Roster**: entry builders (`genesisBody`, `addBody`, `removeBody`, `generationBody`, `recoveryBody`), `signRosterBody`, `rosterSigningInput`, `rosterEntryHash`, and `verifyRoster`, which verifies from genesis (pinned genesis hash, extension of the known head, signer membership at each point, the recovery key only where it may sign, `remove` and `recovery` each followed by `generation` (ADR 0063 D6 as amended here: a replaced recovery key opens nothing written after it), closed schemas) and returns the members, recovery keys and generation; `KeychainRosterError.reason` says why a roster was refused.
- **Enrollment**: `enrollmentCommitment`, `verifyEnrollmentCommitment`, `enrollmentComparisonCode` (six digits).
- **Items**: strict schemas for `login`, `passkey`, `totp`, `note`, `wifi` (`validateItem`), JCS padded with spaces to a multiple of 256, `encryptItem`/`decryptItem` under a keyring generation, `isItemCounterAcceptable`/`nextItemCounter`.
- **`generateStrongPassword`** (four groups of five from `[a-zA-Z0-9]`, every class, unbiased) and RFC 6238 TOTP (`totpCode`, `hotpCode`, `parseOtpauthUri`; SHA-1/256/512).
- `src/crypto/keychain/__tests__/vectors.json`: the cross-implementation test vectors the OxyOS keychain service reproduces (shape in docs/identity/keychain.md#test-vectors).
- Dependency: `@noble/curves` (catalog), for Ed25519 and X25519.

## 7.41.0

A backup the person deleted stays deleted (owner's decision, 2026-11-07): rotating a key never silently re-uploads the encrypted identity backup of a person who deleted theirs.

### Changed

- **`rotateKey` respects the deletion.** When `backup.status().optedOut` (read by `readBeforeRotation`, which now returns `optedOut`), the rotation uploads nothing and marks nothing owed, and the result carries `backupOptedOut: true`; the replaced key is still kept in this device's ring for spending, and off the phone only its own recovery phrase recovers it. `RotateKeyOptions.createBackup: true` is the person's explicit opt-in from the rotation flow: the re-seal then sends `optIn` and the backup is owed (with the choice) until sealed. A person with no backup on record (never made one, or deleted it before deletions were recorded) is re-sealed as before unless `createBackup: false` (they declined it when shown), which also uploads nothing and owes nothing (`backupOptedOut`); `readBeforeRotation` now also returns `superseded`. A person with a backup (current or superseded) is re-sealed as before whatever `createBackup` says.
- **`backup.create(phrase, { optIn })`.** Pass `optIn: true` only from a control the person pressed; over a deletion, an upload without it throws `IdentityBackupOptedOutError` (exported) and drops this device's owed entry.
- **`backup.isOwed()` never nags a person who deleted their backup**, on any device: an owed entry without the person's choice is checked against `status().optedOut` and dropped. **`backup.delete()`** clears this device's owed entry once Oxy confirmed the deletion.
- `BackupOwedEntry.optIn` and `markBackupOwed(userId, { optIn })`: the person's choice travels with the owed entry until the seal.

### For Peable

Nothing to change. Retired keys stay in the device ring whatever the backup; a person without a backup recovers a previous key on another phone only with that key's phrase (Commons, Backup & recovery → Previous keys).

## 7.40.0

Round-7 security review of the Peable mainnet identity receive: R7-2, R7-4 (core half), R7-5, R7-10, R7-11.

### Security

- **R7-2: a superseded backup's keys are kept before the swap, and it is replaced only with its acknowledgement.** `rotateKey` keeps every key the previous backup carries in the ring (bound when the key history names it, quarantined otherwise) BEFORE `POST /auth/rotate/complete`, and does not rotate when one cannot be kept. The previous backup's locator is kept in the owed entry and sent as `replacesLookupId` by the re-seal, and by a later `backup.create` when the re-seal failed. `backup.create(phrase, { previousPhrase })` opens a superseded backup with the previous phrase and carries its keys; `backup.restoreRetiredKeys(previousPhrase)` records the acknowledgement once every key of the account's superseded backup is bound in the ring. An unacknowledged upload throws `IdentityBackupSupersededError` (exported). `readBeforeRotation` returns `replacesLookupId`.
- **R7-4: a key that cannot be read now is never "not this key".** With the `publicKey` selector, `KeyManager.deriveScopedSeed` and `signSocialReceive` resolve `null` only when the key is DEFINITIVELY not held, and throw `IdentityUnavailableError` when it may be: a keychain or ring read that failed, a listed key whose private half cannot be read, and on Android outside Commons an identity host that did not answer, or that lists (or describes as current) the key without using it (settled with `listRetiredKeys` + `describe`). `listRetiredIdentityKeys` throws `RetiredKeyRingUnreadableError` when Commons' host did not answer, instead of reading as empty. `getRetiredPrivateKeyStrict` / `getOrganizationPrivateKeyStrict` are the strict readers (internal).
- **R7-5: a planted quarantine flood cannot stop re-validation or a rotation.** `MAX_QUARANTINED_RING_ENTRIES` (64) is per ring, with `MAX_QUARANTINED_RING_ENTRIES_TOTAL` (256) across rings. `quarantineRetiredIdentityKey(key, selector, { exempt: true })` is never refused by the bound: the rotation's held slot keys, organization re-validation and keys a phrase-opened backup carried use it. Quarantined entries whose private half is gone are dropped before a refusal. `revalidateHeldOrganizationKeys` no longer throws: an organization that fails stays pending and the others proceed.
- **R7-10: one owed-backup entry per account.** `markBackupOwed(userId, { supersededLookupId? })`, `clearBackupOwed(userId?)` (without an id: every entry), `backupOwedEntry(userId)`, `restoreBackupOwed(userId, entry)`; the pre-7.40 value (a bare account id) reads as its account's entry. A refused rotation puts back what was owed before it instead of clearing. `isOwed` and the seal read and clear only the signed-in account's entry. `backupOwedFor()` answers any one owed account.
- **R7-11: planted organization ids cost no network read.** Re-validation settles ids with no held pair (and malformed ids) locally in one write (`settleOrganizationRevalidations`), then asks Oxy about at most `MAX_REVALIDATIONS_PER_LAUNCH` (16) organizations per launch.

### For Peable

Treat `IdentityUnavailableError` (`error.name === 'IdentityUnavailableError'`) from `deriveScopedSeed` / `signSocialReceive` with `{ publicKey }`, and a throw from `listRetiredIdentityKeys`, as "cannot tell now": keep the payment's key as possibly held, show the wallet as locked or Commons as unavailable, retry later. Only `null` (or a list that answered) means the key is not on this device.

## 7.39.0

Round-6 security review of the Peable mainnet identity receive: R6-3, R6-5, R6-8, R6-9, R6-10, R6-12, R6-14 and the dev-build note.

### Security

- **A v1 migration record is not the end (R6-3).** The access-group completion record carries its sweep version (`v: 2`). Core 7.32 (Commons 1.8, 1.9) wrote `v: 1` after adopting nothing on a device without the identity marker, or after adopting organization pairs nothing vouched for. A run that meets `v: 1` now sweeps the shared group as an unproven device does (every valid key and phrase kept QUARANTINED, read back, then deleted there) and lists every organization this device holds a pair for in the v2 record; only then is `v: 2` written. Commons calls `revalidateHeldOrganizationKeys(read)` at launch: a held pair equal to the key the organization publishes stays; any other is kept quarantined in that organization's ring, read back, and removed as the live pair (index entry and Android mirror too), to be bound by `claimRetiredOrganizationKeys` only if the organization's history names it. An organization whose key cannot be read now stays pending.
- **Pre-history keys can be proven (R6-5).** `oxy.identity.claimQuarantinedKeys(history?)` asks Oxy (`POST /identity/key-history/claim`) to add to the signed-in account's key history each QUARANTINED personal key this device holds that the history does not name, with a possession signature made inside the ring (`signWithQuarantinedIdentityKey`; the private key never leaves it). Oxy adds a key only when its own records prove it was that account's root. At most 8 keys per call, each tried once per process. `listQuarantinedIdentityKeys()` lists them.
- **A backup a rotation kept is never restored as the identity (R6-8).** An envelope the API marks `superseded` (an older client rotated and could not re-seal) is refused by `backup.restore`, while `backup.restoreRetiredKeys` gives back its key and the keys it carried.
- **The owed backup is cleared only by a confirmed upload (R6-9).** `rotateKey` marks the backup owed only after every step that cannot change anything server-side, and clears it only on a definitive 4xx refusal of `/auth/rotate/complete`; an ambiguous failure (no response, a 5xx, a DID that cannot be read) keeps it. `backup.create` seals only under the account's CURRENT key (a stale phrase uploads nothing) and clears the flag only when the server answered the upload.
- **No key is bound to an account its history does not name (R6-10).** `rotateKey` reads the key history first (unreadable: nothing changes), refuses a key that is not the account's current root, and keeps any other key a slot holds bound only when the history names it, QUARANTINED otherwise (`quarantineRetiredIdentityKey`). Keys a backup carries are bound the same way on create, `restore` and `restoreRetiredKeys`; with no readable history they are all quarantined.
- **The ring never lives in the shared group (R6-12).** Ring items are read, written and deleted in the wallet group only (`groupedKeychainStore(..., { ownGroupOnly: true })`): the Peable wallet's pre-migration fallback no longer covers them.
- **Bounded work and ring growth (R6-14).** One migration run looks at most at `MAX_MIGRATION_ORGANIZATIONS` (100) organizations, the device's own index first. The ring holds at most `MAX_QUARANTINED_RING_ENTRIES` (64) quarantined entries; past that a new one is refused (`RetiredKeyQuarantineFullError`), the migration reports the unit `over-limit` and LEAVES the shared copy (never lost, never trusted) without keeping the run from settling, and a Commons write meeting such a copy leaves it too (`SharedCopyKeeper` resolves whether the copy may be deleted).
- **A dev Commons or dev wallet writes nothing into the production shared group.** Its `shared` items (the identity public key) are no-ops; it derives its public key from its own private key.

### Added

- `revalidateHeldOrganizationKeys`, `OrganizationPublishedKeyReader`, `quarantineRetiredIdentityKey`, `listQuarantinedIdentityKeys`, `signWithQuarantinedIdentityKey`, `MAX_QUARANTINED_RING_ENTRIES`, `RetiredKeyQuarantineFullError`; `oxy.identity.claimQuarantinedKeys`; the `over-limit` migration outcome; `GroupedKeychainStoreOptions`.

### Changed

- `SharedCopyKeeper` resolves a boolean (whether the shared copy may be deleted).

### Consumers

Commons 1.11.0 calls `revalidateHeldOrganizationKeys` before binding quarantined organization keys and `claimQuarantinedKeys` before binding its personal ring. The Peable wallet: nothing to change.

## 7.38.0

### Added

- `readSharedWithoutInteraction(store, key, options, { accessGroup })` is exported from `@oxy.so/core/session` (with the `KeychainStoreLike` type): read one item of the SHARED iOS keychain group without ever prompting the user (security review R6-16). Any Oxy app can plant an `:auth` copy (an item stored with `requireAuthentication`) in that group, and expo-secure-store's own read would answer it with a Face ID prompt; this reads only the `:no-auth` and legacy copies through `@oxy.so/services`' `OxyIdentity.readKeychainItemWithoutInteraction`, and through expo-secure-store on a native module that predates it. Use it for every read of the shared group.

## 7.36.0

Round-5 security review of the Peable mainnet identity receive: R5-3, R5-5, R5-6, R5-7, R5-9 and the R4-12 remainder.

### Security

- **Nothing in the shared keychain group is lost (R5-3).** With no identity marker, the iOS access-group migration still adopts nothing, but it no longer leaves the shared copies behind: every valid key and phrase there (the personal slots, the shared slot, the personal phrase, every organization pair and phrase either index names) is kept in the retired ring QUARANTINED, read back, and only then deleted. A Commons secret write or delete that finds a different copy of the item in the shared group keeps it the same way first (`setSharedCopyKeeper`), and fails without writing when it cannot; a copy equal to the value written is simply deleted.
- **Development builds never touch the shared group (R5-5).** With `variant: '.dev'` the migration reads, moves and deletes nothing there (it only writes its own completion record), the read and delete plans of identity secrets and spending keys exclude it, and a write never deletes a copy there.
- **The encrypted backup never drops a key (R5-6).** `oxy.identity.backup.create(phrase)` first opens the backup that phrase already has (404: none; any other failure throws and nothing is uploaded), keeps its carried retired keys in the ring (owner: the signed-in account) and in the new payload, reads the ring strictly (`holdsRetiredRing()` tells "no ring in this app" from "a ring that cannot be read"), and refuses to seal when a key the previous backup carried would be missing. `rotateKey` reads the current backup with the current phrase BEFORE the server swap (which deletes it) and carries its retired keys and its key into the backup sealed under the new phrase; a backup that exists but cannot be read (no phrase on the device, or a failure other than 404) stops the rotation with nothing changed. On web the backup is re-sealed after a rotation when the account had one.
- **Organization keys are adopted only on the device's own word (R5-7).** The migration adopts a shared organization pair only when it equals the pair this device already keeps for that organization in the wallet group; anything else is kept quarantined in the organization's ring, and the live index gains only organizations this device holds. Commons binds quarantined organization entries with `claimRetiredOrganizationKeys(accountId, publicKeys)` against the organization's key history (`oxy.accounts.identityKey.get`) and makes the current one the live pair again with `adoptOrganizationKeyFromRing(accountId, currentPublicKey)`.
- **No slot write in a rotation drops a key (R4-12).** Before `rotateKey` overwrites the personal slots, every key they hold that is neither the key being replaced nor the new one (`KeyManager.heldIdentityPrivateKeys()`) is kept in the ring; when that cannot be confirmed nothing is overwritten (`localPersistFailed`).
- **R5-9.** The shared group is read without user interaction (the `OxyIdentity` native read of `@oxy.so/services` 14.13.0, `@oxy.so/protocol` 1.11.0), so an item another app planted there with `requireAuthentication` cannot stall Commons behind Face ID prompts; an older native module reads as before. A failed (`incomplete`) migration opens the shared-group fallback only for the proven items that could not move, per (service, key), and `ensureKeychainGroupsMigrated` retries it on a later access (30 s, doubling, five times per process) as well as on the next launch. The organization index is read strictly (`OrganizationKeyIndexUnreadableError`): never overwritten, surfaced by `listOrganizationKeys`, `storeOrganizationKey` and `deleteOrganizationKey`. The backup envelope is version 2 and the API refuses (409) an upload of a lower version than the stored one. A rotation marks the backup OWED before the swap and `backup.create` clears it once sealed: `oxy.identity.backup.isOwed()`.

### Added

- `holdsRetiredRing`, `claimRetiredOrganizationKeys`, `listQuarantinedOrganizationKeys`, `adoptOrganizationKeyFromRing`, `OrganizationKeyIndexUnreadableError`; `oxy.identity.backup.isOwed()`; `KeyManager.heldIdentityPrivateKeys`, `markBackupOwed`, `clearBackupOwed`, `backupOwedFor`; `readSharedWithoutInteraction` and the `name` argument of `keychainReadPlan`.

### Changed

- `setHolderSharedSecretFallback` takes the item names to open (empty closes it) instead of a boolean.

### Consumers

The Peable wallet: nothing to change for the wallet's own reads; organization keys of an upgraded phone reappear once Commons 1.10.0 has bound them. Commons 1.10.0 binds quarantined organization keys at launch, shows the owed-backup banner, and keeps its own flags out of the shared group.

## 7.35.0

### Changed

- Profile link editor strings: `editProfile.items.links.editLink`, `editProfile.items.links.form.*`. The unused move-up/move-down/title/limit strings are removed.

## 7.34.0

### Added

- **`@oxy.so/core/host` — the session host contract (ADR 0058 decision 1).** A runtime that holds the person's Oxy session (OxyOS's Bloom host, Astro) registers an `OxySessionHost` with `registerOxySessionHost(host)` before the application bundle first imports `@oxy.so/services`; `getOxySessionHost()` answers `{ host }`, `{ unknownContract: true }` or `null`. `OXY_SESSION_HOST_CONTRACT` is `1`. The registration lives on `globalThis[Symbol.for('oxy.so/session-host')]` so the runtime's copy of core and the bundle's agree; a second registration throws. Its own export subpath: no React, no React Native, no optional peer, no Zod, ESM without `require()`.
- `createUserEventSocket({ baseURL, getAccessToken })` (`@oxy.so/core/session`): the user socket of a hosted session — bearer-only handshakes, server events by name, no device state.
- `oxy.session.sessionId`: the session id the access token names.

### Consumers

Bump to 7.34.0 with `@oxy.so/services` 14.11.0. Nothing changes for an app without a registered host.

## 7.33.0

Round-5 security review of the Peable mainnet identity receive: R5-1 and R5-2 (core halves).

### Security

- **A money holder learns its public key from the private key it spends (R5-1).** New `KeyManager.getIdentityPublicKeyForMoney({ accountId? })`: the public half of exactly the private key `deriveScopedSeed` / `signSocialReceive` use — on iOS DERIVED from the private key in the restricted keychain groups (personal: the wallet group's slot, then Commons' primary; organization: its pair), never the shared group's public-key item every Oxy app can write; on Android Commons' own key inside Commons and the identity host (`describe`) elsewhere; `null` on web and in every other iOS app. `KeyManager.getSharedPublicKey()` (and so `getIdentityKeyState()`) now derives the same way in Commons and the Peable wallet (keychain roles `holder` / `wallet`), and answers `null` there when no private key is held; other apps still read the public item.
- **The personal retired ring is bound to its owner (R5-2).** Every personal entry records the Oxy account id of the person whose key it was; `listRetiredIdentityKeys`, `deriveScopedSeed` / `signSocialReceive` with `publicKey`, `exportRetiredIdentityKeys`, `forgetRetiredIdentityKey(s)` reach only the entries of `ownerAccountId` (none without it). `retireIdentityKey` requires `ownerAccountId` for a personal key and refuses a key bound to a different account. Entries with no known owner (written before 7.33.0, or kept by the iOS access-group migration) are QUARANTINED — held, reached by nobody — until `claimRetiredIdentityKeys(ownerAccountId, publicKeys)` binds the ones that account's key history names. On Android the identity host only ever holds the signed-in person's personal entries: `syncRetiredKeys(ownerAccountId)` mirrors exactly those (and every organization ring) and withdraws the rest, and `KeyManager.deleteIdentity` ("Start over") withdraws every personal entry from it. Commons' own ring keeps them, bound to their owner.
- **Strict ring reads (R5-6, R5-9 part).** A ring index that does not parse, or holds an entry this version cannot read, throws `RetiredKeyRingUnreadableError` and is never overwritten; `listRetiredIdentityKeys` throws instead of answering `[]` on a read failure; `exportRetiredIdentityKeys` throws when a listed key has no readable private half.

### Added

- `KeyManager.getIdentityPublicKeyForMoney`, `claimRetiredIdentityKeys`, `countQuarantinedRetiredKeys`, `unmirrorPersonalRetiredKeys`, `RetiredKeyRingUnreadableError`; `ownerAccountId` on `RetiredKeySelector` and on the `deriveScopedSeed` / `signSocialReceive` options.

### Consumers

The Peable wallet: show and compare `getIdentityPublicKeyForMoney({ accountId? })`, never `getSharedPublicKey`; pass the signed-in person's `ownerAccountId` with every personal `publicKey` selector and to `listRetiredIdentityKeys`; treat a thrown ring read as "unknown", never as "no keys". Commons 1.9.0 binds and mirrors the ring for the signed-in person.

## 7.32.0

Round-4 security review of the Peable mainnet identity receive (R4-4, R4-6, R4-7, R4-12, R4-14).

### Changed

- **The iOS access-group migration is one-shot and adopts only what Commons provably wrote (R4-7).** A shared-group personal key is adopted only when it IS the key Commons' sandbox identity marker records (a phrase only when it derives it); organization items only on such a proven device. A fresh install, a reinstall or a device without a marker adopts nothing from the shared group, ever. A settled run writes a completion record to the identity group (mirrored into the wallet group); after it no read falls back to the shared group: Commons never again, the Peable wallet once it has seen the mirror. `identityMarker.readIdentityMarkerStrict()` throws when the sandbox cannot answer, so "unreadable" never reads as "never written".
- **A different key in the shared group is retired, verified, then deleted (R4-6).** On a proven device a shared copy that is a valid key but not the one kept (a replaced root, a stale backup slot, an organization's previous key, the phrase of either) goes into the retired ring and is read back before the shared copy is deleted. Outcomes are now `absent | moved | retired | discarded | failed | deferred`; there is no `conflict` or `unhealthy` left in place. An unhealthy pair holding the proven key is adopted with the public key it derives.
- **Every Commons secret write deletes the item's shared-group copy** (`groupedKeychainStore`), and fails when it cannot. Deletes always reach the shared group.
- **Only Commons writes the retired ring and every other secret (R4-14).** `mayWriteKeychainItem(role, item)`: the Peable wallet reads, derives and signs, and `retireIdentityKey` refuses it on iOS.
- **Development builds use their own restricted groups (R4-14):** a default group `so.oxy.identity.dev` / `so.oxy.wallet.dev` is the holder / wallet role with `variant: '.dev'`, and every restricted-group value carries it (`@oxy.so/app-preset` 6.3.0 writes those entitlements for the `.dev` bundle ids).
- **`storeOrganizationKey` keeps a different held key in the organization's ring before overwriting it, and refuses when it cannot (R4-12).**
- **`KeyManager.deleteIdentity` no longer forgets the retired ring, forced or not (R4-4).** "Start over" keeps the money under previous keys; only deleting the Oxy account clears it (Commons calls `forgetRetiredIdentityKeys` there).

### Added

- **The encrypted identity backup carries the retired ring (R4-4).** `oxy.identity.backup.create(phrase)` seals the person's retired keys that Oxy's key history names as this account's (`retiredKeys` in the payload, ignored by older readers); `restore` keeps them in the ring; `oxy.identity.backup.restoreRetiredKeys(phrase)` restores only them (0 without a backup). `rotateKey` re-creates the backup under the NEW phrase after a rotation (`backupRefreshed` in its result), because the rotation deletes the old one.
- `retiredKeyFromPrivateKey(hex)`: add back a previous key that was imported as a raw private key. `exportRetiredIdentityKeys()` (Commons, for the backup).
- `getPreSplitExposure()`: whether the current personal key (and which organization keys) sat in the shared keychain group before the split, so Commons can recommend a rotation.

### Consumers

Bump to 7.32.0 with `@oxy.so/services` 14.10.1 and `@oxy.so/app-preset` 6.3.0. The Peable wallet's dev variant must list `so.oxy.wallet.dev`. Commons 1.8.0.

## 7.31.0

### Security

- **iOS: each app's session store is its own** (ADR 0062 D6, amended 2026-11-06). The SDK keeps an app's session under names every Oxy app shares (`oxy.auth.v1`, `oxy.auth.token.v1`, the sign-out marker, `oxy.identity.pin.v1`), written with no access group, so on iOS every app but Commons and the Peable wallet read and overwrote ONE copy in `group.so.oxy.shared` (and, before the split, Commons' vault session): an app booted into another app's session and one app's sign-out cleared the others'. An app's own items now live in its own keychain group, `<TEAM>.<bundle id>` (the application identifier, held by that app alone; no entitlement change). Cross-app sign-on is unchanged: the dedicated device-session slot, adopted only after a mint.

### Added

- Item class `app` in `keychainGroupFor` (group `app`; `KeychainGroup` widens `KeychainAccessGroupName` with it). `KeychainAccess` carries `appGroup` when `@oxy.so/services` 14.10.0's native probe proved it; `resolveKeychainAccess` throws `KeychainAccessUnavailableError` while that probe cannot answer, never degrading to "no app group".
- `ownKeychainItemPlan(access, names?)` with `OwnKeychainItemNames`: `'this-app'` (default; a name only this app uses: every group is read), `'every-oxy-app'` (the SDK's session store: the app group, then Commons' or the wallet's default group, never the shared copy, which may be another app's and which older builds still use), `'every-oxy-app-withholding'` (the sign-out marker: also honoured and released in the shared group). Writes go to the app group. `nativeSessionItemNames(key)` names which applies to each session-store key; `AUTH_STATE_TOKEN_STORAGE_KEY` and `AUTOMATIC_IDENTITY_SIGNIN_SUPPRESSED_KEY` are exported from `@oxy.so/core/session`.

### Changed

- Commons and the Peable wallet no longer read or delete the SDK's session items in every group (`{}`): only their app group and the default group D3 put them in. Nothing is copied or deleted to migrate; the next write lands in the app group and the read order prefers it. A member app finds no own session at the first launch of a fixed build and joins the device through the device-session slot (lane 3). A native build without the probe keeps its earlier placement. Android and web are unchanged.

### Consumers

Bump with `@oxy.so/protocol` 1.10.0 and `@oxy.so/services` 14.10.0; the fix reaches an iOS app with its next native build (the probe is Swift). The Peable wallet's `kv-store` moves its own items into the app group through its existing adapter.

## 7.30.0

### Added

- **Retired identity keys** (ADR 0061 D7 as amended 2026-11-06; mainnet gate F1): a replaced key stays on the device for SPENDING only, so the Peable wallet can still spend coins received under it. `crypto/retiredKeys.ts`, exported from `@oxy.so/core/crypto`: `retireIdentityKey(pair, { accountId? })` (Commons only; idempotent; throws unless every copy confirmed), `listRetiredIdentityKeys({ accountId? })`, `forgetRetiredIdentityKey`, `forgetRetiredIdentityKeys`, `syncRetiredKeys()` (Commons on Android, every boot, beside `syncOrganizationKeys`), `retiredKeyFromPhrase(phrase)` (12–24 words, stores nothing). One ring per account: the person's, and one per organization account id. On iOS each item is a `spending-key` (ADR 0062: the wallet group, Commons and the Peable wallet only); on Android Commons' own slot, mirrored into the identity signer store. A retired phrase is not kept.
- **`KeyManager.deriveScopedSeed(info, { accountId?, publicKey })` and `signSocialReceive(index, digest, { accountId?, publicKey })`**: `publicKey` (any encoding) selects the key of that account whose public key it is: the current key when it matches, else the retired ring; `null` when this device cannot reach it, never another key. On Android outside Commons it asks Commons' identity host (protocol 4, wallet only).
- **`oxy.identity.keyHistory()`** (`GET /identity/key-history`): the person's current root and every root they rotated away from, oldest first. Commons checks a previous phrase against it before keeping its key.

### Changed

- **`oxy.identity.rotateKey` keeps the replaced key before it rotates.** On a native device it writes the current private key to the retired ring BEFORE asking for the challenge, and refuses to rotate (no request sent) when it cannot: "Nothing changed". On web nothing is stored, as before.
- **`KeyManager.deleteIdentity(…, force = true, …)` also forgets the person's retired keys**, so a phone handed on keeps none of them. Organization rings are untouched.

### Consumers

Bump to 7.30.0 with `@oxy.so/protocol` 1.9.0 and `@oxy.so/services` 14.9.0 (its Android `OxyIdentity` module carries the new identity-host calls; an older binary answers `null` for every retired key). Peable's wallet passes `publicKey` to reach a previous key's HD wallet and social-receive addresses.

## 7.29.0

### Security

- **iOS: only Commons reads identity secrets** (ADR 0062, docs/identity/ios-keychain-access-groups.md; Peable mainnet-gate F5). The explicit keychain group was never applied: core passed `keychainAccessGroup`, a field `expo-secure-store` does not have, behind an ambient shim that hid it from `tsc`, so every item Commons wrote (root key, phrases, organization keys) landed in `group.so.oxy.shared`, which every Oxy iOS app can read. Items now go to their group with the real `accessGroup` option and the team-prefixed value: identity secrets (root slots, phrases, organization index) to `<TEAM>.so.oxy.identity` (Commons only), spending keys (the shared slot's private key, organization pairs) to `<TEAM>.so.oxy.wallet` (Commons, the Peable wallet), public keys to the shared group. In every other app `getSharedPrivateKey`, `getPrivateKey`, `getRecoveryMnemonic`, `deriveScopedSeed`, `signSocialReceive`, `getOrganizationPrivateKey` and `getOrganizationRecoveryPhrase` answer `null` without a keychain read, `hasSharedIdentity()` is `false`, and in-process proof sign-in falls through to the Commons approval round-trip; writing an identity there throws.
- The ambient `expo-secure-store` shim is gone; `OxySecureStoreOptions` is checked against the real `SecureStoreOptions` at compile time (`crypto/secureStoreOptions.ts`) without naming expo-secure-store in the published declarations.

### Added

- `resolveKeychainAccess()` and the placement helpers (`keychainGroupFor`, `keychainReadPlan`, `keychainWriteOption`, `keychainDeletePlan`, `groupedKeychainStore`, `ownKeychainItemPlan`, `readThroughPlan`, `deleteThroughPlan`, `KEYCHAIN_ACCESS_GROUPS`) from `@oxy.so/core/crypto` (the device-session subset also from `@oxy.so/core/session`). The role (`holder`, `wallet`, `member`) and the team prefix come from the keychain: the default access group a probe item lands in (`@oxy.so/services` 14.8.0's native module). A build without the probe is `ungrouped` and behaves as before; Android and web are unchanged.
- `ensureKeychainGroupsMigrated()`: Commons moves every item out of the shared group, verify-before-delete (read from the shared group, write to the new group, read back and check pair health or byte equality, only then delete). A locked keychain defers, a failure leaves the item readable where it was and retries next launch, differing copies are both kept (`conflict`), an unhealthy pair is never moved. Every identity read and write in Commons waits for it. Reads look in an item's group, then the shared group, until a later release drops that fallback.

## 7.28.0

### Added

- **`User.pronouns`** (`Pronouns`, from `@oxy.so/contracts`): how a person account names its pronouns, from the closed list (`unspecified`, `he_him`, `she_her`, `they_them`, `he_they`, `she_they`, `it_its`). Every non-person account is `unspecified`. Read it from the account; set it with `updateProfile({ pronouns })`.

## 7.27.0

### Added

- **`oxy.identity.resolveDid(userId, { fresh: true })`** (`ResolveDidOptions`): reads the DID document from the origin now. It skips and drops the client's 60-second cached copy, is not joined to an in-flight read, and sends `Cache-Control: no-cache`. A plain `resolveDid(userId)` is unchanged (cached). Use the fresh read wherever `#key-1` decides where money goes: it is the account's Peable receive key, and it changes when a person rotates their root or an organization's owners replace its key. The API now serves user DID documents with `Cache-Control: public, no-cache` and an ETag (was `public, max-age=300`).

### Removed

- **`deriveSocialReceiveKey` is no longer exported from `@oxy.so/core/crypto`.** It returned a social-receive CHILD private key. The derivation is non-hardened under a chain code anyone can compute from the identity public key, so one leaked child private key plus the public key gives the identity private key. Only signatures leave the module: `signSocialReceiveDigest(privateKey, index, digest)` returns `{ signature, publicKey }`, and `KeyManager.signSocialReceive` is the device path. The function stays inside core for that signer and its parity vectors.

### Consumers

Bump to 7.27.0. If you imported `deriveSocialReceiveKey`, use `signSocialReceiveDigest(...).publicKey` for a child public key, or `@fairco.in/core`'s public-key-only `deriveSocialReceiveAddress`; the only known caller is a Peable wallet test. Servers that derive an address from a DID's `#key-1` (Peable `resolveIdentityPublicKey`) should call `resolveDid(userId, { fresh: true })`.

## 7.26.0

### Added

- `supportProviderOf(url)` and `SupportProvider`: the support platform a link points at (Patreon, Ko-fi, Buy Me a Coffee, GitHub Sponsors on its `/sponsors/` path, Liberapay), by host, or `null`.
- `ProfileLink.faviconUrl` and `ProfileLinkMetadata.faviconUrl`: Clarity's favicon for the link's host, carried through by `normalizeProfileLinks`.

### Consumers

Bump to 7.26.0. No existing API changes. A profile link is now a Clarity document on the server: its `url` and `faviconUrl` come from Clarity, and the `image` is omitted when there is none.

## 7.25.0

### Added

- **Organization keys on the device** (`@oxy.so/core/crypto`, ADR 0061 D6): `generateOrganizationKey()` and `organizationKeyFromPhrase(phrase)` (24 words, `seed[0:32]`, store nothing); `storeOrganizationKey(accountId, { privateKey, publicKey, mnemonic? })` for Commons (iOS keychain group `group.so.oxy.shared`; Android Commons' own slot and its identity host's signer store); `getOrganizationPublicKey(accountId)` for any Oxy app; `getOrganizationPrivateKey`, `getOrganizationRecoveryPhrase`, `listOrganizationKeys`, `deleteOrganizationKey`, `syncOrganizationKeys` for Commons; `isOrganizationAccountId`, `isHealthyOrganizationKeyPair`.
- **`KeyManager.deriveScopedSeed(info, { accountId })` and `KeyManager.signSocialReceive(index, digest, { accountId })`**: an organization's scoped seed and social-receive signatures, exactly as the personal ones, for the wallet. `null` when this device cannot reach that organization's key; never the personal key in its place. Without `accountId`, unchanged.
- `IdentitySignerStore` gains optional `readOrganization`, `writeOrganization` and `clearOrganization`.

## 7.24.0

### Added

- **`oxy.accounts.identityKey`**: an organization's identity key (ADR 0061), its DID `#key-1` and Peable wallet key. `get(accountId)` answers the key (`publicKey: null` for an organization without one: show its owners "Set up the organization's Peable wallet") and its history, to owners and admins only (403 `ORGANIZATION_KEY_FORBIDDEN` otherwise). `link(accountId, { operation, key, previousKey? })` is Commons' whole ceremony, NATIVE-ONLY: the device's personal root, the new organization key and (optionally) the current one sign one challenge. `requestChallenge` and `apply` are its two halves. Requires `@oxy.so/contracts` 6.11.0.

## 7.23.2

### Changed

- Profile links editor strings (`editProfile.items.links`): `linkTitle`, `moveUp`, `moveDown` and `errors.*` in `en-US` and `es-ES`.

### Consumers

Bump to 7.23.2. No API change.


## 7.23.1

### Fixed

- Depends on `@oxy.so/contracts` `^6.9.0` instead of exactly 6.9.0. The exact pin moved with every contracts release, so an app whose other packages resolved contracts to any other version (a newer contracts, or `@oxy.so/protocol`'s older locked one) installed two copies of the contracts: two schema sets, and a module OxyOS's packager refuses. A caret range lets Bun resolve one copy.

## 7.23.0

### Added

- **`OxyServer.isFirstPartyServiceUrl(url)`**: whether a URL a caller chose (a customer webhook endpoint, say) names Oxy's own API — exactly this server's configured `baseURL` origin (scheme, host and port), when that is an official Oxy origin. `true` sends it through this server (`createServiceClient({ baseURL: oxy.baseURL, audience: 'oxy-api' }).fetch`); `false` through `safeFetch`, whose checks are unchanged. Look-alike hosts (`api.oxy.so.evil.com`), other official hosts, other ports or schemes, credential-carrying and unparseable URLs are `false`. Inside the VPC `api.oxy.so` resolves to a private address, so an untrusted-URL fetcher that also has to reach Oxy (Peable delivering Oxy's own webhook endpoint) asks this rather than keeping a hostname list.

## 7.22.0

### Added

- **`oxy.billing.openProductSubscriptionPortal({ expectedSubjectAccountId, sourceId })`**: a short-lived URL to the payment provider's customer portal for one named product subscription the caller pays for (payment methods, invoices, paying an open renewal). Sent once, never cached.

### Removed

- `oxy.billing.renewProductSubscription`: the manual FairCoin renewal of Peable's retired Stripe-Billing proxy. No production subscription ever used it and no published consumer called it; a native subscription renews itself.

### Changed

- Depends on `@oxy.so/contracts` 6.9.0.

## 7.21.1

### Changed

- Depends on `@oxy.so/contracts` 6.8.0, so an app on contracts 6.8.0 keeps one copy.

## 7.21.0

### Added

- **`OxyServer.safety.notificationAccessBatch({ items })`**: whether each actor may notify each recipient, for background delivery with the app's service credential and no user token. A block in either direction answers `blocked`; an unavailable account `unavailable`; a supervised party needs reviewed `content` support and contact approval both ways. Requires the reviewed `safety:notification-delivery:v1` capability (ADR 0041). Sent once, never cached.

### Changed

- Depends on `@oxy.so/contracts` 6.7.0.

## 7.20.0

### Added

- **Application permissions in an MCP tool.** `oxy.appPermissionsFor(context.request, { fresh? })` accepts an MCP tool call — the `extra` an MCP handler receives (`CatalogInvocationContext.request`), whose `authInfo.token` `@oxy.so/mcp` introspected — the same way it accepts a request after `middleware.auth()`. It presents the token under this process's service token to `POST /auth/mcp/oauth/app-permissions`, which Oxy answers from the same resolver as `roles/me`, and returns the same `OxyAppPermissions`: `operatorId` is the person who authorized the connector, whichever account the connection is acting as. Oxy answers only about the application that registered the token's resource; an answer about any application other than this server's (or an explicit `applicationId`) is `APP_PERMISSION_NOT_CONFIGURED`. A refused token (`401 invalid_grant`) is `APP_PERMISSION_SESSION_REQUIRED`; this service's own credential refused, or any other failure, is `APP_PERMISSION_UNAVAILABLE`, never a "no", never cached. Positive answers are cached for `appPermissionsCacheTtlMs`, keyed by a digest of the token. New types `AppPermissionsSource` and `OxyMcpCallerRequest`. Replaces the `*_ADMIN_USER_IDS` allow-lists MCP servers kept because Oxy could not answer for an MCP token.

### Fixed

- **A service call survives a rotated or revoked service token.** `serviceRequest` — every server-namespace call (`assets.mediaCache`, `federatedMedia`, `references`, `metadataByIds`, …) — answered a 401 by throwing, while `createServiceClient` already re-minted and resent. Now a 401 drops the refused cached token, mints a fresh one and sends the request once more (a 401 means it never ran, so this is safe for any method and body). Once only, never after an abort; any other status is unchanged. The same holds for a session-less read an `OxyServer` with `serviceIdentity: 'when-anonymous'` sends with its service token (`HttpService.setAnonymousAuthProvider(provider, onRejected)`). Apps that re-minted by hand can drop it.

## 7.19.1

### Changed

- Depends on `@oxy.so/contracts` 6.6.0. `appPermissionsFor` and `requireAppPermission` are unchanged; on one of Oxy's own applications the keys they answer are now held by role in the owning organization, declared in Oxy's first-party registry (oxy ADR 0056), and the docs say so.

## 7.19.0

### Added

- **Per-call options for every namespace, at the root.** `oxy.withCallOptions({ timeout, deadline, retry, signal })` returns the client's namespaces (an `OxyServer`'s server namespaces and a `withUser` client's included) with those options on every request they send: `oxy.withCallOptions({ timeout: 60_000 }).assets.setVisibility(id, 'public')`, `oxy.withCallOptions({ deadline: 2_500 }).users.lookupMany(ids)`. `timeout` / `deadline` replace the method's and the client's own; `retry: false` sends each request once, and `retry: true` never re-enables a request a method sends once on purpose; `signal` is combined with a method's own. The scope is a view of the same client — session, cache, credentials, service lane — holds nothing and needs no disposal; a call one namespace makes into another keeps the options; `session` is not part of it. Types `CallOptions`, `OxyCallScope`, `OxyCallScopeNamespace`. `ServiceCallOptions` is now `CallOptions` (same fields plus `deadline`).
- **`safeFetch(url, { validated })`**: the first hop connects to the address of the caller's own `assertSafePublicUrl` check of that URL instead of resolving the name a second time. Only a check `assertSafePublicUrl` returned for exactly that URL is accepted (a `TypeError` otherwise, before any request); every redirect hop is still resolved and checked.
- **`safeFetch(url, { requireHttps: true })`**: every hop, the first and each redirect, must be https; a plain-http one is refused (`SsrfRejection`) before it is resolved or sent — a redirect through http and back is refused too.
- **The federation media routes.** `OxyServer.assets.mediaCache.upload(bytes, mime, description)` / `.delete(fileId)` (`/assets/service/cache`) and `.federatedMedia.upload(ownerUserId, bytes, mime, description)` / `.delete(fileIds)` (`/assets/service/federation`, sent 20 at a time; only ids asked and results Oxy defines come back, so an id missing from the answer is unanswered). Uploads are sent once; a Blob from `fs.openAsBlob(path)` streams a file from disk. Types `ServiceMediaCacheUpload`, `ServiceFederatedMediaUpload`, `ServiceFederatedMediaDeletion`, `ServiceFederatedMediaDeleteResult`.
- `retryAfterSecondsOf(error)`: the wait a 429 names (`details.retryAfterSeconds`, its `Retry-After`), or `undefined`.

## 7.18.0

### Added

- `OxyApplicationAccess.status` (`active`, `suspended`, `pending_review`): Oxy answers a member about a suspended application too, and whether it may act is the receiver's decision — Peable lets only an active application manage contributions.

### Fixed

- `OxyApplicationAccess.official` follows oxy-api's own trust rule (`isTrustedApplication`): `isOfficial`, `isInternal`, or a `first_party` / `internal` / `system` type, all staff-controlled. 7.17.0 read `isOfficial` alone, so Oxy's seeded first-party applications (typed `first_party`, `isOfficial` unset) answered `official: false`. An answer missing `type`, `isInternal` or a known `status` is `ACCESS_UNAVAILABLE`, like any other answer off the contract.

## 7.17.0

### Added

- **Calls as the person behind a request.** `oxy.withUser(req | bearer, (user) => …)` runs the callback with an `OxyUserClient` — every `OxyServices` namespace, bound to that bearer — and disposes it when the callback settles; `oxy.asUser(req | bearer)` returns the client itself (`dispose()` it). It sends exactly that bearer on every call (never refreshed, never dropped for an expired or opaque token, never replaced by the server's service token), caches nothing, rejects after disposal, and throws `OxyAccessError` (`ACCESS_SESSION_REQUIRED`) for a request with no person — anonymous, or a service token. The shared `OxyServer` session is never touched. Replaces hand-built `new OxyServices(); session.setAccessToken(t)` copies.
- **What the person may do in an account or over an application.** `oxy.accountAccessFor(req, accountId, { fresh? })` → `OxyAccountAccess` (`relationship`, `role`, `source`, effective `permissions`, `has()`), read from `GET /accounts/:id` with the caller's bearer; `oxy.applicationAccessFor(req, applicationId, { fresh? })` → `OxyApplicationAccess` (`ownerAccountId`, `official`, `role`, application `permissions`, `has()`), read from `GET /applications/:id`. Middleware: `oxy.middleware.requireAccountAccess(permission, { param, deny?, respond?, fresh? })` and `requireApplicationAccess(…)` (answers on `req.oxyAccountAccess` / `req.oxyApplicationAccess`). One outcome mapping, `OxyAccessError` + `accessErrorStatus(error, deny = 403)`: 401 → `ACCESS_SESSION_REQUIRED`, 403/404 → `ACCESS_DENIED`, anything else or a malformed answer → `ACCESS_UNAVAILABLE` (503). Positive answers only are cached, per session, for `appPermissionsCacheTtlMs`; `invalidateAppPermissions({ userId })` drops them too. These answer different questions from `appPermissionsFor` (this backend's own operator keys).
- `OxyServerConfig.expectedAudience`: the service-token audience every `middleware.auth()` / `service()` mount (and so `createOxyAuthMiddleware`, `createOptionalOxyAuth`, `createOxyRateLimit`) accepts when it names none — `oxy-service:<applicationId>` for an Oxy-owned receiver. Unset keeps `oxy-api`.
- `createOxyOriginCheck(appOrigins)` — the origin predicate `createOxyCors` applies — and `createOxySocketCors({ appOrigins })`, the Socket.IO `{ cors, allowRequest }` that admit the same browsers on polling and on the WebSocket handshake.
- Capability tickets: `createLiveCapabilityTicketVerifier` and `createCapabilityTicketMiddleware` accept an asynchronous `resolvePublicKey` (`CapabilityTicketKeyResolver`), so `createOxyJwksKeyResolver({ jwksUrl })` is passed as it is and gets the ticket's `kid`; a key set that cannot be read is `unknown_key`. `verifyCapabilityTicket` is unchanged (synchronous).
- `oxy.assets.references.add` / `remove` take per-call `ServiceCallOptions` (`{ timeout, retry, signal }`), so one `OxyServer` makes a single-shot outbox write and a patient reconciliation side by side.
- `ApplicationCallerMembership`, the shape `Application.callerMembership` really has on the wire (the field keeps its `AccountMember` type until 8.0, ADR 0054); `AccountNode.callerAccess` (an `AccountAccessGrant`, on single-account reads).

### Fixed

- A client that was never disposed no longer leaks: the module-wide cache sweep holds a cache only while it has entries to expire, and lets go of it once the sweep empties it, so a per-request client is collected after at most its entries' TTL.
- `safeFetch`'s refusal of a first-party Oxy host (`api.oxy.so`, which resolves to a private address inside the VPC) says so and names `OxyServer` as the way to call it. Untrusted URLs are refused exactly as before.

### Docs

- `service-tokens.mdx`, `api.mdx`, `index.mdx` and the README no longer tell Oxy-owned services to use an api key: they authenticate as their workload (ADR 0026/0049); `serviceAuth` is for third-party customers. New [Building a backend](./docs/backend.mdx): one `OxyServer` per process with `serviceIdentity: 'when-anonymous'`, the middleware set, the three permission questions, user clients, files and outbound HTTP. ADR 0054 proposes the breaking half for 8.0.

## 7.16.0

### Changed

- The optional `express` peer admits Express 5 (`^4.0.0 || ^5.0.0`). `OxyServer`'s middleware and `@oxy.so/core/server` are exercised against Express 5 in this repository's own tests; Express 4 consumers are unaffected.

## 7.15.1

### Changed

- Built with TypeScript 6.0 and checked against `@types/node` 26; the emitted JavaScript and declarations are unchanged. `@types/node` 26 dropped `node:crypto`'s `JsonWebKey`, so `OxyServer` and `middleware` hand the service-signing JWK to `createPublicKey` as it is, without a cast.

## 7.14.1

### Changed

- Depends on `helmet` ^8.3.0, `tldts` ^7.4.19 and `socket.io-client` ^4.8.4 (were ^8.0.0, ^7.4.10 and ^4.8.1). No code change.

## 7.14.0

### Changed

- `@noble/ciphers`, `@noble/hashes` 2 and `@scure/bip39` 2. Keys, signatures, recovery phrases, seeds, AEAD and HKDF output are byte-identical; no export changes. Noble 2 reads `globalThis.crypto` on every call instead of capturing it at evaluation, so the Hermes capture the polyfill order guarded against is gone (the order is kept).
- Noble 2 and bip39 2 ship ESM only, so the CommonJS build `require`s ES modules: `engines.node` is `^20.19.0 || >=22.12.0`, the Node lines with `require(esm)` (bundlers and the ESM build are unaffected). A consumer running Jest as CommonJS transforms `@noble/*` and `@scure/*` the way this repository's `scripts/jest-esm-only.cjs` does.
- `@react-native-async-storage/async-storage` peer is `<4.0.0`: 3.x is supported (the default export it ships is the 2.x storage, so existing data reads back), 2.x still is.

## 7.13.1

### Fixed

- A user's by-id path is built in one place (`oxyUserByIdPath`), and `oxyUserByIdCacheKey`, `users.get`, the follow reads and the follow cache sweep all use it: 7.13.0 encoded the read but not the key the identity sweep evicts, so an id that needs encoding stayed cached.

### Removed

- Strings no screen can show: `signInSecurity.password.tooLong` (the field's `maxLength` already bounds it) and `accounts.members.errors.emailRequired` (the invite button is disabled while the field is empty).

## 7.13.0

### Added

- Strings: `usernamePolicy.*` (each username rule, and the field hint), `actionErrors.*` (what a failed save or session action was), `signin.errors.{network,invalidInput,server}`, `signInSecurity.password.tooLong`, `deleteAccount.confirmMismatch`, `domains.errors.invalid` and the email-invitation copy under `accounts.members`.

### Changed

- Every path segment the API clients build from a caller's value is encoded (`auth.checkUsername`, `topics`, `users`, `follows`, `privacy`, `devices`, `session`, `billing`, `apps`): a name like `hash saah` or a slug with `/` reached a different route.
- The "username rules" help text states the real policy (3–30 characters, letters, numbers, `-` and `_`; case kept, compared without case).
- Aligns with `@oxy.so/contracts` 6.5.0.

### Removed

- Strings no screen reads any more: `signup.username.required`, `editProfile.items.username.{required,tooShort}`, `accounts.create.username.{tooShort,invalidChars,mustEndInBot}`, `welcomeNew.name.saveFailed`, `accounts.members.errors.{identifierRequired,userNotFound}`, `accounts.members.invite.identifierLabel`, `accounts.members.toasts.{added,addFailed}`.

## 7.12.0

### Added

- `CredentialGeneration`: an opaque, immutable token for one installation of the bearer, owned by the token store and replaced by every write path (setter, refresh, account or actor switch, cross-tab or restored token, clear, provider change), including a repeat of identical bytes. `RequestOptions.expectedCredentialGeneration` pins a write to it, checked on the source client after the auth preflight, after queueing, at header selection, after the response and after the body; a mismatch rejects with `AUTH_SESSION_CHANGED`. Pinned writes have no cache, dedupe or retry and a 401 neither refreshes nor clears the session.
- `oxy.session.observeHolderEvidence()` and `isHolderEvidenceCurrent()`: server evidence (`POST /session/device/context-evidence-v1`, off by default server-side) honored only if the generation is still current when the answer is committed and the answer agrees with the captured bearer's claims; `sameHolderIdentity`. Unavailable evidence is a named non-answer that never refreshes, clears or signs out. Aligns with `@oxy.so/contracts` 6.4.0 (ADR 0053).

## 7.11.0

### Added

- `OxyServer.applicationAccountTotal()` and `OxyServer.registerApplicationAccounts(ids)`: a first-party deployment's workload registers the accounts it provisioned and reads the eligible registered-account total (snapshot with `exact`, `stale`, `computedAt`). Aligns with `@oxy.so/contracts` 6.3.0.

## 7.10.3

### Changed

- Align the workspace dependency with `@oxy.so/contracts` 6.2.0.

## 7.10.2

### Fixed

- Fence in-flight HTTP work and cached responses when a bearer identifies a different device, even when the session ID stays the same. Legacy bearers without a usable device claim remain compatible; an unobserved device change cannot be inferred from them.

## 7.10.1

### Fixed

- Prevent delayed device-session responses from replacing a newer device projection or reinstalling a bearer from an older revision.
- In account mode, reject activation responses whose known context, actor or subject contradicts the requested context before planting their bearer or publishing the directory. Legacy and opaque bearer claims remain unverified.

## 7.10.0

### Added

- **The store's installer** beside `oxy.store` (ADR 0059; OxyOS ADR 0030, decision 9):
  `setStoreInstaller` / `getStoreInstaller`, the `StoreInstaller` a runtime that installs
  applications registers before the application's code runs, and `StoreInstallerError`. A store
  asks it where a listing stands on the machine (`status`: *Get*, a progress ring, *Open*,
  *Update*, *Not available for this computer*), installs, updates, removes and opens by a
  listing's slug, and reads the account's updates (`updates`: `read`, `check`, `apply`, `applyAll`, `subscribe`). The machine resolves the slug to
  its package and release from the store's signed metadata and asks the person in a sheet of its
  own; an error says whether the machine already told the person (`told`). Where no runtime
  registered one (the web, iOS, Android), `getStoreInstaller()` is null and a store shows what it
  shows without one.

## 7.9.2

### Changed

- Reduce the size of lazily loaded account translation dictionaries while preserving every dictionary key and translation.

## 7.9.1

### Fixed

- Isolate HTTP cache entries and in-flight requests across session changes, including token-provider switches and anonymous requests. A response from a previous session is no longer delivered to a new one.
- Preserve cancellation and refresh ownership when a 401 races with a token rotation, account switch or another deduplicated caller.

## 7.9.0

### Added

- **`deviceComparisonCode(authorizeCode)`** in `@oxy.so/core/session`: the short
  code a person compares between a device with no keyboard and the phone that
  approves it, `CE7F-B31F` (the first eight characters of the authorize code,
  upper case, in two groups). The full code still travels in the QR and is the
  only thing that approves; the server draws it at random, so a look-alike
  request would take about four billion rate-limited attempts, while thirty-two
  characters were too many for anyone to compare. `OxyDeviceSignIn`, the
  `auth.oxy.so/device` page and `codea login` all print it from here.

## 7.8.1

### Removed

- `signin.device.title` and `signin.device.caption` in all 16 locales: no surface
  draws them since `OxyDeviceSignIn` (services 13.10.0) leaves the heading to its
  host. `signin.device.codeHint` stays.

## 7.8.0

### Added

- A device sign-in request carries its https approval page. `oxy.auth.commons.start()`
  returns `approvalUrl` (`https://auth.oxy.so/device?user_code=…`, built by the API
  from its own `AUTH_WEB_ORIGIN`) next to `qrPayload`, and `AccountDialogController`'s
  `signIn.approvalUrl` carries it. It is the QR a device with no keyboard shows (a
  TV, a photo frame): any phone camera opens it, with or without Commons. Only the
  PUBLIC `authorizeCode` travels in it, never the secret `sessionToken`. New
  `signin.device.*` copy in all 16 locales.

## 7.5.0

### Added

- `OxyInferenceClient.getGenerationRecordByIdempotencyKey(key, options)` reads
  authoritative settled usage after a response was lost before its request id.
  It uses the existing credential-bound API, preserves delegated attribution,
  and supports financial receipts and internal metered records. Missing or
  pending records remain errors, never zero-cost results or inference retries.

## 7.4.0

### Changed

- Complete the finite own-workload protocol transition: `serviceToken()` and
  `serviceTokenFor()` now request scope-free protocol 2, as shared service clients
  already do. All workload token paths share the recipient cache and invalidate
  it after a 401. Deploy only after old producers are stopped or migrated and
  their bounded tokens have drained.
- Retire the verified legacy-workload introspection projection in service
  middleware. Current own callers still require live workload, environment,
  recipient and requester checks. Explicit customer credentials, external service
  tokens, OAuth/MCP scopes and public SDK signatures retain their contracts.

## 7.3.0

### Added

- `users.lookupMany(ids): Promise<BatchLookup<User>>` reports every id as `found` (the users), `missing` (its chunk was answered without it: the server says the account does not exist or is not visible — the only list safe to cache as absent) or `failed` (its chunk failed: unknown, ask again), plus `error`, the first chunk failure. It never rejects for a chunk failure. `users.getMany` is now `lookupMany(ids).found`, unchanged in behaviour, and its JSDoc says it conflates failure with absence. Measured in Allo: one `/users/by-ids` chunk failing on a phone left a conversation with no name and a placeholder avatar for five minutes, because the people layer cached every id `getMany` did not return as unresolvable.
- `OxyServer.assets.lookupBySha256(sha256s, { ownerUserId? })` gives the reverse content-address lookup the same three outcomes; `metadataBySha256` is its `found`, unchanged.
- `BatchLookup<T>` is exported from the root entry.
- `KeyManager.getRecoveryMnemonicForCurrentIdentity()` returns the stored phrase only when it derives the key on this device, and `null` otherwise. It throws `IdentityUnavailableError` when storage cannot be read, like `getRecoveryMnemonic`.

### Fixed

- An aborted request is classified by whether the SDK's own controller fired, not by the error's name. Expo's `fetch` (the global `fetch` of Expo 52+ native apps) rejects an abort with a plain `Error` — `fetch failed: Fetch request has been canceled` — so on a phone the 5 s per-attempt timeout surfaced as `NETWORK_ERROR` with `status: 0`, and a caller's cancellation as a network failure the retry loop tried again. A timeout is now `TIMEOUT` (`timeout: true`, `Request timed out after <n>ms`) and a cancellation `CANCELLED` on every platform. A GET that times out is therefore no longer retried on React Native, matching the web (`retryOnTimeout` opts in).
- `identity.rotateKey` stores the new recovery phrase once the new key is persisted on the device. The phrase slot used to keep the replaced key's phrase, so Settings revealed a phrase that recovers nothing and the device backup lost its phrase. If the new phrase cannot be stored, the replaced one is deleted.
- `deleteIdentity` retries a failed device-backup clear once, then overwrites the record with a tombstone that restores nothing. A failed clear used to leave the full key in a store (Android Block Store) that is restored silently on the next launch without keys, so a deleted identity could come back.

## 7.2.0

### Added

- `assets.cachedUrl(fileId, variant?, expiresIn?)` answers, synchronously and without a request, the URL `assets.url` already resolved for the current caller while it is cached. It reads the same identity-scoped cache and TTL as `url`, so another account's scoped media URL is never returned and a trashed, restored, deleted or re-scoped asset is a miss.
- `assets.renderUrl(ref, variant?)` is the URL a render path shows without waiting: an absolute `http(s)` reference unchanged, else the cached resolution, else `publicUrl`. Apps no longer keep their own file-id → URL cache next to the SDK's.
- `HttpService.peekCachedGet(url, params?)` reads the identity-scoped response cache without a request.

## 7.1.0

### Added

- Service transports expose `fetchReplayable(url, { bodyFactory, ...init })` for streaming uploads. The factory opens a fresh body after authentication, and reopens it only once after a 401 and successful credential refresh. Network errors, redirects, rate limits and server errors never trigger an upload replay. The transport preserves fixed requester identity, origin validation, cancellation and zero-cookie behavior without buffering the upload.

- Linked clients expose `getAccessToken(target, { signal })` for product socket protocols. The shared session handles refresh, destination validation, cancellation and account-change fencing before returning the credential.
- `assets.withMcpDocumentRequester` supports the existing external Homiio document tools through a separate, bounded document proof. Private uploads retain the original external account and live grant, enforce the document size/type limits, and recheck upload provenance on multipart completion.

## 7.0.0

### Breaking

- Server schema validation uses patched Zod 4 and contracts 6; client entry points remain Zod-free.
- Own service authority is explicit and scope-free. Workload callers use shared service transports; external credential pairs retain scoped authority.
- Own workload mint requests reject scope options. Reader-first deployment temporarily preserves v1 only for public manual token calls; internal SDK calls use v2.

### Added

- `createLinkedClient().fetchOptional` keeps the same origin and session fencing while allowing public endpoints to receive anonymous requests when no session exists. Strict `fetch` still requires a session.

- Shared linked-client fetch, recipient-bound service clients, resource introspection for services, keys and sessions, and fixed requester proof clients for Files and other platform calls.
- Optional server-only temporary IAM credential provider and workload-only ecosystem activity publishing.
- Service transports expose destination-checked credentials for product SDK WebSocket protocols, sharing the HTTP transport's workload identity, cancellation and recipient cache. Kaana-only fixed account attribution remains separate from requester data authority.
- Revocable requester context for multiple own-service hops and a separate external MCP media proof, preserving each original account and external grant.

### Fixed

- Prevent redirects, ambient cookies and shared response caches from leaking requester or operation authority across accounts.
- Apply caller cancellation during workload preparation and bound the shared identity exchange, so an unavailable issuer cannot leave product requests waiting indefinitely.

## 6.17.0

### Added

- `ServiceAssetMetadata.hlsRejectedReadyAt` identifies an incorrectly framed
  legacy HLS generation when the original is known H.264 MP4 with AAC
  audio. Consumers can clear an observed readiness stamp no newer than the
  rejected generation, guarded against concurrent replacement, and select the
  original without confusing a missing lookup with an authoritative rejection.

## 6.16.0

### Added

- `runSessionColdBoot({ requireServerVerdict })` skips the pure-local
  `warm-token-plant` step, so the session is restored only by a server answer.
  For a caller that already painted the session from its cache: a still-valid
  persisted token says nothing about whether the session was revoked since.
- `runSessionColdBoot({ onHolderRejected })` is called when the server answered
  this holder's own device credential `invalid_device_secret` or
  `no_active_session`, as opposed to a mint that could not reach it (offline,
  transient, an unsaved secret).

## 6.15.2

### Changed

- Depends on `@oxy.so/contracts` 5.8.0. No code change.

## 6.15.1

### Fixed

- `oxyTrustProxy` no longer throws when the client has already disconnected.
  proxy-addr hands it `req.socket.remoteAddress`, which is `undefined` on a
  closed socket, and `req.ip` threw `TypeError: rawIp.trim` from every
  middleware that read it (the rate limiters among them). An address-less hop
  is now never trusted, so `req.ip` is `undefined`, as `resolveClientIp`
  answers for a closed socket.

## 6.15.0

### Added

- Bengali (`bn-BD`), Hindi (`hi-IN`), Indonesian (`id-ID`), Russian (`ru-RU`)
  and Turkish (`tr-TR`) dictionaries, carrying every namespace the other
  shipped languages do (sign-in, account switcher, notifications, preferences,
  file manager, follow, account settings) plus the account category names.
  `bn`, `hi`, `id`, `ru` and `tr` (and their regional tags) resolve to them.
- `accounts.accountCategory.*` in Catalan, French, German, Italian, Portuguese,
  Japanese, Korean, Chinese and Arabic, which named categories in English. Every
  shipped language now names every category, so an app can use
  `accountCategoryLabel` instead of its own copy of the vocabulary.

`accounts.create.accountCategory.{label,hint}` are no longer read by services
12.12.0 and stay only for services ≤ 12.11.0.

## 6.14.0

Every SDK read that typed the `{ data }` envelope and read `.data` again came
back empty: the transport had already reduced the envelope to its payload. A
community's moderators, the viewer's follow graph and the store were affected.

### Fixed

- `users.moderators()` answers the community's moderators (it answered `[]`).
- `follows.viewerGraph()` answers the signed-in viewer's following, mutual,
  blocked and restricted ids (each was `[]`); `follows.mutualIds()` and
  `follows.followsOfFollowsIds()` answer their ids (they answered `[]`).
- `store.categories()` answers the shelves (it answered `[]`), `store.app()`
  the listing and `store.reviews.write()` the saved review (both answered
  `undefined`), and `store.reviews.mine()` the caller's review (it answered
  `null`, or threw when they had none).

### Added

- `ResponsePayload<T>`: what `oxy.request<T>()` (and `serviceRequest`, the
  `HttpService` methods and the namespaces' context) now resolves to. `T` is the
  payload the transport delivers; typing the `{ data }` envelope instead
  resolves to `never`, so reading `.data` off it is a compile error. A page
  (`data` beside `pagination` or `nextCursor`) is typed whole, as it travels.
  Every other `T` is unchanged, and a generic wrapper returning `Promise<T>`
  still compiles.

## 6.13.0

### Added

- `accounts.settings.picture.change` and `accounts.settings.categories.*`, the
  words of a managed account's picture and categories in its settings.
- `accounts.settings.*` and `accounts.members.title` in Catalan, French,
  German, Italian, Portuguese, Japanese, Korean, Chinese and Arabic, which
  served them in English.

## 6.12.0

A file whose bytes are gone for good is `lost` (ADR 0043 D13): kept, so its
owner and the applications using it see why it no longer opens, and never
served.

### Added

- `AssetStatus` (`AssetLiveStatus | 'lost'`): what a lookup reports.
  `FileMetadata.status`, `ServiceAssetMetadata.status` (`assets.service.byIds`)
  and `ApplicationFile.status` are `AssetStatus`; the file record's `status`
  admits `lost`.
- `file.lost` in `FILE_EVENT_TYPES` (`@oxy.so/core/server`): the event every
  application using the file receives, with `file.status` `lost`. Replace or
  remove what you show, as for `file.deleted`. A receiver built on an earlier
  core refuses it as not a file event.
- `fileManagement.contentLost` (en-US, es-ES).
- Pins `@oxy.so/contracts` 5.7.0.

## 6.11.1

### Changed

- Pins `@oxy.so/contracts` 5.6.0 (the client entry now carries the profile-colour
  gate table `@oxy.so/services` 12.9.0 reads). No API change.

## 6.11.0

### Added

- `follow.errors.{read,mode,offline,signedOut,forbidden,notFound,rateLimited}`
  in all 11 locales, beside the existing `follow.errors.update`: the words
  `@oxy.so/services` 12.8.0 gives each follow error code, so a failed follow no
  longer toasts English (or the server's English message) in every language.

## 6.10.0

### Added

- `users.moderators(communityId)`: a community's moderators (its active
  members), public like the community — `GET /users/:id/moderators`, 404 for any
  other kind. Cached 5 minutes.

### Changed

- `@oxy.so/contracts` 5.5.0: `accounts.create` takes `kind: 'community'`.

## 6.9.3

### Fixed

- 6.9.2 allowed the wrong host. The Oxy API signs virtual-hosted part URLs —
  `https://oxy-files.fa4392797e57d4e63ceaaf7b1dc687ed.r2.cloudflarestorage.com/…`,
  the bucket as the first label — and a CSP host-source matches one host
  exactly, so 6.9.2's bare account host admitted no URL the API ever signs:
  measured from a real Chromium page on mention.earth carrying 6.9.2's policy,
  the PUT was still refused. The baseline now names the bucket host, exported as
  `OXY_FILES_UPLOAD_ORIGIN`; an Oxy API test signs a real part URL with
  production's endpoint and bucket and requires its origin to equal it.

## 6.9.2

### Fixed

- Large uploads from a web page failed before sending a byte on every Oxy origin
  whose Content-Security-Policy comes from `buildOxyCspDirectives` (mention.earth,
  accounts, auth, console and inbox, among others): `assets.upload` over 64 MiB
  and `assets.uploadLarge` PUT their parts straight to the Oxy Files bucket
  (ADR 0047), and `connect-src` did not allow its host. The baseline's
  `connect-src` now carries
  `https://fa4392797e57d4e63ceaaf7b1dc687ed.r2.cloudflarestorage.com`, R2's S3
  endpoint for the bucket (the only host that serves its S3 API). An app picks it
  up by moving to 6.9.2 and redeploying the page that sends its CSP.

## 6.9.1

### Fixed

- 6.9.0 crashed every backend running on Bun the first time its session-revocation
  feed connected: `TypeError: undefined is not an object (evaluating
  'this.ws._socket.unref')`. The feed passed Socket.IO's `autoUnref`, which
  engine.io-client implements by calling the `ws` package's private
  `ws._socket.unref()`; under Bun, `ws` is Bun's WebSocket and has no `_socket`.
  `autoUnref` is now used only where it works (Node); under Bun the feed is an
  ordinary connection, opened only by a serving process's auth middleware and
  closed by `OxyServer.dispose()`. `AUTO_UNREF_SUPPORTED` says which applies.
  A Bun test (`bun run test:bun`) opens the real feed against a real Socket.IO
  server in CI; it fails on 6.9.0 with the production error. Do not run 6.9.0.

## 6.9.0

Security fix. Needs `@oxy.so/contracts` 5.4.0, the release carrying
`sessionRevocation.ts` (`oxySessionRevocationEventSchema`, the
`/service-events` names) and an Oxy API serving `/service-events`.

### The session-validation cache, stated plainly

Since 6.2.0 (the entry below is filed under 6.1.0, which never had it),
`middleware.auth()` and `middleware.socket()` reuse a successful
`GET /session/validate-header/:id` answer on the process for
`sessionValidationCacheTtlMs` (default 30 s), per session and SHA-256 of the
bearer, never past the token's `exp`. Through 6.8.0 nothing told that cache a
session had been revoked unless the app wired `oxy:user:invalidate` itself —
and that broadcast never carried logouts at all — so on every backend a
signed-out, signed-out-everywhere, removed-device, deleted or archived session
kept validating for up to 30 s per process.

### Fixed

- The cache is used ONLY while `OxyServer`'s own revocation feed from Oxy is
  live. `OxyServer` opens it by itself, the first time the auth middleware
  would use the cache: a Socket.IO connection to `/service-events` on the API
  origin, authenticated with the service token it already mints (`serviceAuth`
  or workload identity). No app wiring, no Redis client. The feed is live while
  connected and a heartbeat arrived within 12 s; Oxy sends heartbeats only
  while it can still hear revocations.
- Not live — never connected yet, disconnected, heartbeat late, or no service
  token at all (a test, a local checkout) — every request asks Oxy and nothing
  is stored. Every interruption drops every entry, and an answer in flight
  across one is not stored.
- Oxy announces every session it ends: logout, sign-out everywhere, device
  removal, an account switched away from, an operator or admin revocation, a
  credential change that ends sessions, supervision enrollment, agent-key
  revocation, account deletion and archive. The announced session's entries (or
  every entry of the account, whose cached identity is swept too) are dropped
  at once, and nothing for it is stored for the TTL after, so a late answer
  from an API task that had not heard yet cannot re-cache it.
- A delegated session's answer (an operator acting as another account) is no
  longer cached at all: Oxy re-checks a delegate's authority lazily, so there is
  no moment at which to announce its loss.
- The feed's connection is unref'd and reconnects by itself with a fresh token;
  `OxyServer.dispose()` closes it. Oxy admits only internal-tier service tokens;
  any other backend never caches.

Unchanged: `auth({ freshSession: true })`, `session.validate(id, { fresh: true })`,
`sessionValidationCacheTtlMs: 0`, `invalidateSessionValidations()` and
`createOxyUserInvalidationHandler({ oxy })`.

### Added

- `ServerSessionApi.applyRevocation(event)`.

## 6.8.0

### Added

- `readResponseBody(response, { maxBytes, timeoutMs })` and
  `readResponseJson` in `@oxy.so/core/server`: the body half of `safeFetch`.
  `safeFetch`'s `headersTimeoutMs` ends at the response headers, so a server
  that sent its headers and then stalled held a plain `'data'`/`'end'` reader
  forever. These cap the bytes and give the whole body one deadline, destroy
  the stream past either, settle exactly once with their timer cleared and
  listeners removed, and never reject: the answer is `ok`, `too_large`,
  `timeout` or `error` (plus `invalid_json`). Both limits are required.
- `withDeadline(work, { timeoutMs, signal? })` in `@oxy.so/core/server`: wait
  for work that can only be abandoned (a DNS lookup, a read-only fetch) no
  longer than a deadline; answers `ok`, `timeout` or `aborted`, rethrows the
  work's rejection, and clears its timer and abort listener on every path.

### Fixed

- `safeFetch`'s DNS lookup had no deadline: `getaddrinfo` is reached by no
  socket timeout and no `AbortSignal`, so an unanswered lookup held the request
  past every deadline its caller set. `assertSafePublicUrl` now waits at most
  `lookupTimeoutMs` (default `DNS_LOOKUP_TIMEOUT_MS`, 8 s, exported) and no
  longer than an optional `signal`; `safeFetch` passes its `headersTimeoutMs`
  and `signal`. A lookup that ran out is `{ ok: false, incomplete: true }`, and
  `safeFetch` throws `UpstreamError` for it, not `SsrfRejection`: unknown is
  not refused.

## 6.7.0

### Changed

- A file over `ASSET_MULTIPART_UPLOAD_MAX_BYTES` (and every `uploadLarge`) is
  now a presigned **multipart** upload straight to storage (Oxy API
  `POST /assets/uploads`, ADR 0047), up to 8 GiB, instead of one presigned PUT:
  8 MiB+ parts in parallel (`partConcurrency`, default 4), each retried with
  backoff (`partAttempts`, default 6), a fresh URL when storage refuses an
  expired one, and Oxy verifies the assembled file's SHA-256. `onProgress`
  reports `hash`, `upload` and the new `verify` phase. When a part keeps
  failing it throws `DirectUploadInterruptedError` (`uploadId`); calling again
  with the same file resumes and sends only the missing parts. `signal` stops
  it; `assets.abortUpload(uploadId)` discards it. Parts go through
  `XMLHttpRequest` wherever it exists (React Native sends slices of the native
  Blob). Needs the API with `POST /assets/uploads`.

### Added

- `MAX_UPLOAD_BYTES`, `DirectUploadInterruptedError`, `DirectUploadProgress`.

## 6.6.0

### Changed

- `oxy.assets.upload` never sends a request body the API's proxy refuses
  (100 MB), for any file size, on the web and on React Native. A file over
  `ASSET_MULTIPART_UPLOAD_MAX_BYTES` (64 MiB, exported) goes straight to
  storage — hash, `/assets/init`, presigned PUT, `/assets/complete` — and is
  answered in the same `{ file: UploadedAsset }` shape, `onProgress(100)` at
  the end as before. An SVG of any size stays on the API path, which
  sanitizes it. Needs the API's `/assets/complete` that answers `ext`,
  `visibility` and `metadata`.
- On React Native a descriptor without a `size` is read once into a native
  Blob (through RN's `XMLHttpRequest`, never Expo's `fetch`, which copies the
  bytes into the JS heap) to learn its size; a small one still goes into the
  multipart body as-is, and a uri RN cannot read that way goes multipart as
  before. Pass `size` when it is known to skip the read.
- `oxy.assets.uploadLarge` works on React Native: its hashing reads RN Blobs
  through `FileReader.readAsArrayBuffer` (RN's Blob has no `arrayBuffer`),
  8 MiB at a time, and the PUT goes through `XMLHttpRequest` wherever it
  exists, so React Native reports bytes sent too. The PUT names the signed
  `Content-Type` explicitly.
- `completeUpload` is bounded like an upload (10 minutes), not by the 5 s
  JSON default: a public file's bytes are copied under the public prefix
  before it answers. `CompletedAssetUpload['file']` gains `ext`,
  `visibility` and `metadata`.

## 6.5.0

### Added

- `oxyTrustProxy`, an Express `trust proxy` function for every Oxy backend:
  `app.set('trust proxy', oxyTrustProxy)`. It trusts the socket peer only when
  it is private (the ALB, a sidecar, a local proxy) and the next hop only when
  it is a published Cloudflare edge address, so `req.ip` is the real client
  whether the hostname is DNS-only or proxied by Cloudflare, and a forged
  `X-Forwarded-For` is never believed. `trust proxy = 1` reported Cloudflare's
  edge as the client on a proxied hostname, collapsing every rate limit and
  auth throttle onto a handful of addresses.
- `resolveClientIp(req)`, the same rule for a raw `IncomingMessage` (a `ws`
  upgrade, a socket.io handshake's `socket.request`).
- `isCloudflareAddress`, `isPrivateProxyAddress`, `CLOUDFLARE_IPV4_RANGES`,
  `CLOUDFLARE_IPV6_RANGES`.

## 6.4.0

### Added

- Locale strings `follow.*` in every locale: the follow buttons' words per
  verb (`follow.verbs.{follow,subscribe,join,watch}.{idle,active}`), their
  accessibility lines (`undo`, `undoNamed`, `checking`, `checkingNamed`),
  `follow.pending`, `follow.disabled`, `follow.named` (a label beside a
  handle) and the "Follow all" button's `follow.all.*`.
- The follow menu's words: `follow.verbs.<verb>.everywhere` ("Leave
  everywhere"), `follow.menu.*` (timed choice and its toast, show / don't show
  in an app, "this app", the options button's name and hint),
  `follow.durations.*` (the default timed-follow durations) and
  `follow.errors.update`.

## 6.3.0

Needs `@oxy.so/contracts` 5.3.0.

### Changed

- `NotificationActor.name` is the canonical `UserNameResponse`
  (`displayName`, `first`, `last`, `full`, each optional) instead of a required
  `{ first, last }` pair: an organization, channel or community actor is named
  by its title in `name.displayName`. Code that read `name.first` as a string
  must handle `undefined` and should render `name.displayName`.

### Added

- `isValidAccountName(value, kind)`: the one kind-aware name check, for the
  API and clients. A `personal` account is held to `isValidDisplayName` (no
  digits) and `MAX_DISPLAY_NAME_LENGTH`; every other kind to the plain-text
  title policy ("Studio 54", "Blink-182") and its 300-character cap.
- `accountNameMaxLength(kind)`, `accountNameInvalidMessage(kind)`,
  `accountNameInvalidKey(kind)` (the locale-key leaf) and
  `ACCOUNT_TITLE_INVALID_MESSAGE`.
- Locale strings `accounts.kinds.community` and `invalidTitle` under
  `accounts.create.displayName`, `accounts.settings.displayName` and
  `editProfile.items.displayName` (en-US, es-ES).

## 6.2.1

### Fixed

- `OxyServer.assets.references.reconcile` no longer fails a whole inventory on
  one refused page. Pages go at most 200 a minute (Oxy allows an application
  240), and every request of the session — begin, page, commit, status, release
  — waits out a 429 for the `retryAfterSeconds` Oxy names (else a doubling
  fallback, at most 60 s, eight times) before sending again. A refused request
  never ran, so sending it again is safe. Before, the first 429 failed the
  inventory and the release that followed was refused too, which left the
  session open and the entity type blocked until it expired. An application's
  own pacing of the inventory is no longer needed (and does no harm).

## 6.2.0

### Added

- `User.reputationTotal`: the public reputation total, on single-profile reads
  (`/profiles/username/:username`, `/profiles/resolve`). A profile screen reads
  it with `_count` instead of calling `oxy.reputation.balance(userId)` after the
  profile loads. Served by the Oxy API from this release on; older APIs omit it.

## 6.1.0

Needs `@oxy.so/contracts` 5.1.0 and the Oxy API with migration
`0185_email_change_and_reauth`.

### Added

- `oxy.auth.email.startChange(email)`, `oxy.auth.email.change({ email,
  verificationId, code, reauth })` and `oxy.auth.email.remove(reauth)`: add,
  change or remove the signed-in account's email.
- `oxy.auth.password.remove(reauth)`: remove the password while the account
  has an email.
- `OxyServerConfig.sessionValidationCacheTtlMs` (default 30 000; `0` disables).
- `auth({ freshSession: true })`: ask Oxy on every request for one route.
- `server.session.validate(id, { fresh: true })` and
  `server.invalidateSessionValidations({ userId?, sessionId? })`.
- `createOxyUserInvalidationHandler({ oxy })` also drops the user's cached
  validations when `oxy` has `invalidateSessionValidations` (an `OxyServer`).
  A host passing its own evictor object forwards it to keep the immediate drop.
- New strings under `signInSecurity` in every locale.

### Changed

- `middleware.auth()` (and `middleware.socket()`) no longer asks Oxy about the
  same bearer on every request. `server.session.validate(id, { accessToken })`
  reuses a successful answer on this process for 30 s, keyed by session and
  SHA-256 of the bearer (never the raw token), and never past the token's
  `exp`. Refusals, failures and the supervised-action lane are never cached;
  concurrent misses share one call. A revoked session keeps working here for at
  most the TTL, and stops at once on the signals core already receives: an
  `oxy:user:invalidate` event for its account or delegated operator, or a
  logout made through this server. Why: on Mention (2026-10-19 logs) `/notifications/unread-count`
  averaged 316 ms of Oxy time, with this call on its critical path.

### Changed

- `oxy.users.deleteMe(text, { reauth })` and `oxy.identity.links.complete`
  accept any `ReauthProof`: an account without an email confirms with its
  password.

## 6.0.0

Needs `@oxy.so/contracts` 5.0.0. Breaking: removes the two `OxyInferenceClient`
methods that only the retired decisions lane used. Decisions are served by
`https://kaana.ai/v1/decisions` through `@kaana.ai/sdk` (`decisions.create`), and
their records by `kaana.generations` (Kaana ADR 0002).

### Removed

- `OxyInferenceClient.decide()`. The Oxy API's `POST /v1/decisions` is deleted
  with this release; it refused every request since oxy#1809.
- `OxyInferenceClient.getGenerationRecordByIdempotencyKey()`. The route,
  `GET /v1/generations/by-idempotency-key`, stays; call it directly if needed.

## 5.4.0

Needs the Oxy API with migration `0183_reconcile_commit_lease`; an older API
refuses the commit with 400. Same `@oxy.so/contracts`.

### Fixed

- `server.assets.references.reconcile` no longer fails a large entity type with
  `HTTP 0 TIMEOUT`: the commit asks Oxy to run in the background and the SDK
  polls the outcome (up to an hour), and each page has a 30-second budget. A
  commit that failed in Oxy rejects with `RECONCILIATION_COMMIT_FAILED`.
- A dry run releases its session. It used to stay open for an hour, so the
  entity type's next reconciliation was refused with 409
  `RECONCILIATION_IN_PROGRESS`.

## 5.3.0

Needs the Oxy API with migration `0182_play_session_renditions` (a rendition
allow-list on play sessions); an older API refuses the new option with 400.
Needs `@oxy.so/protocol` 1.4.0 (as 5.1.0). Same `@oxy.so/contracts`.

### Added

- `server.assets.streams.create(fileId, { renditions })` (ADR 0043 stage 4c):
  limit a play session to some rungs of the ladder, e.g. `['hls_a64',
  'hls_a128']` for a listener capped at 128 kb/s. The master playlist lists
  only those rungs and Oxy refuses (404) any other rung's playlist, segments
  and key for that session on every request; with `aes-128` each allowed rung
  has its own key. A rung the file lacks is not served; none of them ready is
  409 `STREAM_RENDITIONS_NOT_READY`. An empty list is a `RangeError` before any
  request. The `PlaySessionRendition` type names the rungs, and
  `PlaySessionState.allowedRenditions` reports the list (`null`: the whole
  ladder).

## 5.2.0

Needs no API change. Same `@oxy.so/contracts`.

### Removed

- `oxy.accounts.members.invite` and its `InviteAccountMemberInput` type are
  removed. They added a person to an account without asking them, and the API
  has retired the route behind them: `POST /accounts/:id/members` now answers
  410 Gone (`MEMBER_ADD_RETIRED`) whatever SDK version calls it. Invite by email
  with `oxy.accounts.invitations.create(accountId, { email, role, inherit? })`.
  The person gets access only after accepting at
  `accounts.oxy.so/invitation`. Manage pending invitations with
  `invitations.list`, `resend` and `cancel`. `members.list`, `update` and
  `remove` are unchanged.

## 5.1.0

Needs `@oxy.so/protocol` 1.4.0. Same `@oxy.so/contracts`.

### Changed

- The optional `expo-crypto` and `expo-secure-store` peers admit Expo SDK 58
  (`<59.0.0`; they were `<58.0.0`).

## 5.0.0

Needs nothing new from the Oxy API; the routes these methods called are deleted
with this release (oxy ADR 0042). Same `@oxy.so/contracts`.

### Removed

- The present-requester assertion lane (ADR 0025, superseded by ADR 0042):
  `server.agency.mintRequesterAssertion` and `introspectRequesterAssertion`,
  their `RequesterAssertionGrant` / `RequesterAssertionIntrospection` types, and
  everything `@oxy.so/core/server` exported for it — `createOxyRequesterAssertionAuth`,
  `signOxyRequesterAssertion`, `verifyOxyRequesterAssertion`,
  `readOxyRequesterAssertionKeyId`, `oxyRequesterAssertionClaimsSchema`,
  `OxyRequesterAssertionError`, the `OXY_REQUESTER_ASSERTION_*` constants and
  the `OxyRequesterAssertion*` / `OxyRequesterContext` types. A product's agent
  is an ordinary Alia agent: the person present opens it with their own session,
  and it reaches the product through the product's capability catalogue under
  its owner's ceiling. There is no replacement call.
- `createOxyAliaMachineAuth` no longer refuses an `X-Oxy-Requester-Assertion`
  header: nothing reads it any more. It still refuses `X-Oxy-User-Id`.

### Unchanged

- `createOxyJwksKeyResolver` and `OxyJwksKeyResolverOptions` stay exported from
  `@oxy.so/core/server`; they now live in `server/jwks.ts` beside the app
  assertion verifier that uses them.

## 4.21.1

No API or contracts requirement.

### Fixed

- `createEcosystemTraffic` backs off when publishing fails instead of retrying
  every 2 s forever. A workload Oxy refuses (no binding, a revoked credential)
  used to mint and fail a token on every flush and heartbeat — tnp-relay drew
  36 `attested workload has no binding` refusals a minute in oxy-api for four
  days. Now each consecutive failure doubles the wait (2 s up to 10 min, jitter
  between half and all of it), flushes and heartbeats are skipped while
  waiting (the collector keeps aggregating, bounded as before), and the first
  successful publish resets it. `stop()` still flushes and deregisters.
- `onError` is called ONCE when publishing starts failing (it now receives the
  error), not on every attempt; the default logs one line. New `onRecover` is
  called once when it succeeds again (default: one `console.info`).
- New exports: `publishBackoffMs`, `PUBLISH_BACKOFF_BASE_MS`, `PUBLISH_BACKOFF_MAX_MS`.

## 4.21.0

Needs the Oxy API with ADR 0043 stage 4c — private person media and consent
grants, play sessions, audio renditions, recording targets, large imports by
URL and sanitized SVG (migration `0180_file_access_streams_ingests`). Same
`@oxy.so/contracts` (4.24.0). (First prepared as 4.19.0, then 4.20.0, which
#1721 and #1770 took.)

### Changed

- `OxyServer.assets.importAppFile`, `importAppFiles` and `importUserMedia`
  accept sources up to 8 GiB (ADR 0043 stage 4c): Oxy fetches one over 40 MiB
  in the background and the API answers `202 { importId, status, source }`;
  the SDK waits for it (polling `GET /assets/service/{app,user-media}/imports/:importId`,
  2 s backing off to 10 s, `waitMs` default 60 min, `signal` honoured) and
  resolves to the same import result as before. A failed import rejects with
  the `OxyApiError` of its status and code (`details.importId`); a wait that
  runs out rejects with `IMPORT_WAIT_TIMEOUT`. In a batch, such an item is
  waited for and answers like the others (`ok: false` with its error when it
  fails). `FileImportOptions` gains `audio` and `waitMs`.
- Uploads and imports by a service accept audio as well as images and videos,
  and SVG, which Oxy sanitizes and stores sanitized (its `sha256` is the
  sanitized bytes'). `oxy.assets.uploadLarge` sends an `image/svg+xml` Blob
  through `assets.upload` (the API refuses SVG on `/assets/init` with 415
  `SVG_UPLOAD_REQUIRES_SANITIZATION`, since presigned bytes never pass through
  it) and answers in its own shape, `deduplicated: false`.
- `OxyServer.assets.linkedDownloadUrls` also answers a person's file THIS
  application stored for them (a user-media upload, import, large upload or
  recording), unless the person revoked that; nothing changes in its shape.
- `fileEvents.ts`: the signature check is shared with key authorization
  (`verifyOxySignature`, internal); `verifyFileEventSignature` behaves as
  before and refuses a `stream.key_authorization` request.

### Added

- Stage 4c of ADR 0043 on `OxyServer.assets`:
  - **A person's private media from a service**: `uploadUserMedia(ownerUserId,
    bytes, mime, { visibility?, audio?, … })` sends `x-visibility` (default
    `public`); a `private` file never reaches the CDN, and only its person and
    the application that stored it can read it. `uploadAppFile` and
    `uploadUserMedia` send `audio` as `x-audio-options`; imports, large
    uploads and recording targets send it as `audio`.
    `AudioRenditionOptions` (`{ normalizeLoudness?, previewStartSeconds? }`):
    an audio file gets an audio-only HLS ladder (AAC 64k/128k/256k), a
    waveform and a 30-second preview.
  - **Play sessions**: `streams.create(fileId, { endUserId?, ttlSeconds?,
    encryption?, keyAuthorization? })` → `PlaySession` (`{ sessionId,
    masterUrl, renditions, previewUrl?, waveformUrl?, expiresAt, … }`,
    `POST /assets/service/streams`), `streams.get(sessionId)`,
    `streams.revoke(sessionId)` and `streams.revokeWhere({ fileId?,
    endUserId? })`. A session is one file's HLS ladder for at most 12 hours;
    every playlist, segment and key is checked against it, so revoking stops
    playback at the next request. `aes-128` (default) encrypts the segments
    with a key served only inside the session; `keyAuthorization: 'webhook'`
    asks the application's file-events endpoint first. `ttlSeconds` outside
    60–43200 is a `RangeError` before any request. Types `PlaySession`,
    `PlaySessionOptions`.
  - `verifyStreamKeyAuthorization(rawBody, headers, secret, { toleranceSeconds?, now? })`
    → `StreamKeyAuthorizationRequest` (`{ id, type, occurredAt, session: {
    id, fileId, endUserId, expiresAt } }`), with
    `STREAM_KEY_AUTHORIZATION_EVENT_TYPE`, `StreamKeyAuthorizationAnswer`
    (`{ allow }`) and `StreamKeyAuthorizationVerificationError`, from
    `@oxy.so/core/server`: the synchronous `stream.key_authorization` request,
    signed like a file event; answer `{ allow: true }` within 3 s.
  - **Recording targets (LiveKit egress)**: `createAppRecordingTarget({
    visibility, filename?, metadata?, reference?, maxBytes?, expiresInSeconds?,
    audio? })` and `createUserRecordingTarget(ownerUserId, { … })` →
    `CreatedRecordingTarget` (`{ targetId, filepath, s3, livekit, expiresAt }`
    — `livekit` is LiveKit's `EncodedFileOutput` `{ filepath, s3 }` as it is;
    S3-compatible credentials that accept exactly that one object);
    `getRecordingTarget(targetId, { ownerUserId? })`,
    `completeRecordingTarget(targetId, { ownerUserId?, waitMs?, signal? })`
    (waits while Oxy verifies, default 10 min; `RECORDING_WAIT_TIMEOUT`;
    rejects with the target's own error once it failed) and
    `abortRecordingTarget(targetId, { ownerUserId? })`. Types
    `RecordingTarget`, `RecordingTargetOptions`, `RecordingTargetCredentials`,
    `CreatedRecordingTarget`.
  - `getImport(importId, { ownerUserId? })` → `FileImportState`: a background
    import as it stands. `PendingFileImport` is the `202` it answers first.
- `oxy.assets.listAppAccess(fileId)` → `FileApplicationAccess[]` (`{
  applicationId, name, icon, via: ('upload' | 'link')[], since }`) and
  `oxy.assets.revokeAppAccess(fileId, applicationId)` →
  `FileApplicationAccessRevocation` (`{ fileId, applicationId, revoked,
  streamsRevoked }`): the applications that can read one of the signed-in
  person's files with their own token, and taking that away (`GET` /
  `DELETE /assets/:id/access…`, ADR 0043 stage 4c). A revocation stops the
  application's play sessions of the file at once and holds when it stores
  the same bytes again; attaching the file to it yourself (`assets.link`)
  restores it.
- `fileManagement.appAccess.*` strings in all eleven locales, for the file
  manager's "Apps with access".
## 4.20.0

Needs `@oxy.so/contracts` 4.24.0. Additive: nothing existing changes behaviour.

### Added

- App assertions (ADR 0045), in `@oxy.so/core/server`:
  `verifyAppAssertion(token, { session })` returns
  `{ applicationId, platform }` when the `OXY-APP+JWT` verifies against Oxy's
  JWKS (`/capabilities/.well-known/jwks.json` on the issuer, fetched and cached)
  and its `sub`/`sid` are the request's verified person and session, and `null`
  for anything else. `readAppAssertionHeader(req)` reads
  `X-Oxy-App-Assertion`. Oxy signs with `signOxyAppAssertion`;
  `verifyOxyAppAssertion`, `readOxyAppAssertionKeyId`, `OxyAppAssertionError`
  and `oxyAppAssertionClaimsSchema` are the format.
- `oxy.apps.assertions.challenge`, `.registerAttestKey` and `.create`
  (`AppAssertionsApi`): the app-side calls `@oxy.so/services` drives.
- `OxyServer.agency.agentAvailability(agentAccountId)` (ADR 0044): where an
  agent opens (`AgentAvailability`), on the coordinator lane. Fails closed:
  anything but a valid answer throws.

## 4.18.0

Needs the Oxy API with application-owned files, file references, the file
lifecycle, import by URL, application deletion, file events and content
claims, large uploads, adoption and counter-notices (ADR 0043, migrations
`0169_application_owned_files`, `0170_file_references`, `0171_file_lifecycle`,
`0172_application_file_events`, `0173_content_claims`,
`0174_file_upload_sessions` and `0175_content_claim_counter_notices`), and
`@oxy.so/contracts` 4.22.0. (The work below was first prepared as 4.12.0,
then 4.13.0, then 4.14.0, then 4.15.0, then 4.16.0, then 4.17.0; each of those was published or taken from `main`
without it.)

### Changed

- `oxy.assets.list()` lists the signed-in person's LIBRARY — `active` files
  and `blocked` ones — and no longer files in trash (it used to list every
  file not deleted). `oxy.assets.list({ status: 'trash' })` lists the trash,
  most recently trashed first, each with `trashedAt` (also new, optional, on
  `FileMetadata`); restore one with
  `assets.restore(id)` or delete it for good with `assets.delete(id)`.
  `assets.restore` of a file that is not in trash (restored or deleted
  meanwhile, or blocked after a claim) is a 409 `FILE_NOT_IN_TRASH` — it was
  a 500 — and evicts the cached record and URLs like `trash` does.
- A file can be `blocked`: taken down after a content claim (ADR 0043 D10).
  `Asset.status` is `'active' | 'trash' | 'blocked' | 'deleted'`, and the
  service views that list a live file (`ServiceAssetMetadata`,
  `ServiceAssetMetadataBySha`, `ApplicationFile`, `ServiceUserMediaImport`)
  carry the new `AssetLiveStatus` (`'active' | 'trash' | 'blocked'`). A
  blocked file is never served; an exhaustive `switch` over the old unions
  needs the new case. `FileEvent` delivers `file.blocked` and
  `file.unblocked` (already in `FILE_EVENT_TYPES`) with `file.status:
  'blocked'` / the restored status.
- Every upload and import (`assets.upload`, `OxyServer.assets.uploadAppFile`,
  `uploadUserMedia`, `importAppFile(s)`, `importUserMedia`) can answer 451
  `CONTENT_BLOCKED`: those bytes were taken down and cannot be stored again,
  by anyone.

### Breaking

- `oxy.apps.delete(applicationId, { confirmName })`: the second argument is
  required. Deleting an application now deletes every file it owns and every
  reference it registered at once (ADR 0043 D8), so the API refuses the delete
  (400 `CONFIRM_NAME_MISMATCH`) unless `confirmName` is the application's
  current name (trimmed, case-sensitive). Resolves to
  `ApplicationDeleteResult` (`{ success, filesDeleted, referencesRemoved }`).

### Added

- `OxyServer.assets.uploadAppFileLarge(source, { mime, visibility, filename?, metadata?, reference?, sha256?, partConcurrency?, partAttempts?, verifyTimeoutMs?, onProgress?, signal? })`
  and `uploadUserMediaLarge(ownerUserId, source, { … visibility? })` →
  `LargeServiceUploadResult` (`{ file, deduplicated, uploadId, reference? }`):
  a file of ANY type up to 8 GiB by a resumable multipart upload
  (`/assets/service/app/uploads`, `/assets/service/user-media/uploads`, ADR
  0043 stage 4b). `source` is a `Blob`, bytes, or a file path (Node 20+
  `fs.openAsBlob`); it is hashed 8 MiB at a time, its parts PUT straight to
  storage on presigned URLs (`partConcurrency`, default 4, each retried, an
  expired URL refreshed), and Oxy verifies the assembled file against the
  declared SHA-256 before it is one. Calling again for the same bytes resumes,
  sending only the parts storage lacks. A verification that ends without a
  file rejects with `LargeUploadFailedError` (`code`, `uploadId`); a refusal
  at open or completion rejects with the API's error (415 for executables and
  active documents, 413, 451 `CONTENT_BLOCKED`, 422 `CHECKSUM_MISMATCH`).
  `abortAppFileUpload(uploadId)` / `abortUserMediaUpload(ownerUserId,
  uploadId)` abandon one. Types `LargeUploadSource`,
  `LargeServiceUploadOptions`, `LargeServiceUploadResult`,
  `LargeUploadProgressEvent`, `LargeUploadSession` from `@oxy.so/core/server`.
- `OxyServer.assets.adoptAppFile(fileId, { visibility, reference? })` →
  `ApplicationFileAdoption` (`{ file, outcome: 'adopted' | 'existing',
  deduplicated, reference? }`): the calling application takes its own file of
  the bytes a file it can read holds (`POST /assets/service/app/adopt`, ADR
  0043 stage 4b), sharing the stored object — no re-upload. Never more visible
  than the source (400 `VISIBILITY_WIDER_THAN_SOURCE`); 404 for anything it
  cannot read; 451 for taken-down bytes.
- `oxy.contentClaims.submitCounterNotice(notice)` (`ContentClaimsApi`): the
  signed-in owner of content a claim took down disputes it
  (`POST /content-claims/counter-notices`, ADR 0043 D10; body
  `ContentClaimCounterNotice` from `@oxy.so/contracts` 4.22.0) →
  `ContentClaimCounterNoticeResponse`.
- `OxyServer.assets.importAppFile(sourceUrl, { visibility, reference?, revalidate?, signal? })`
  → `ApplicationFileImport` (`{ file, outcome, deduplicated, source, reference? }`):
  Oxy fetches the URL itself (https only on every hop, public addresses only,
  at most 5 redirects, 40 MiB, 60 s) and the calling application owns the file
  (`POST /assets/service/app/import`, `files:app:write`, ADR 0043 D7). The same
  URL imported again answers the existing file without fetching
  (`outcome: 'existing'`); `revalidate` asks the source conditionally
  (`not_modified`, or `downloaded` with the new bytes as a new file).
  `reference` registers the application's use in the same request (needs
  `files:references:write`).
- `OxyServer.assets.importAppFiles(items)` → `ApplicationFileImportBatchResult[]`
  (`POST /assets/service/app/import/batch`, 50 per request, each item
  `{ index, ok: true, … }` or `{ index, ok: false, error }`).
- `OxyServer.assets.importUserMedia(ownerUserId, sourceUrl, { visibility?, reference?, revalidate?, signal? })`
  → `ServiceUserMediaImport` (`POST /assets/service/user-media/import`, the
  authority of `uploadUserMedia`; public unless `visibility` says otherwise).
- Types `FileImportOutcome`, `FileImportSource`, `FileImportOptions`,
  `ApplicationFileImport`, `ApplicationFileImportBatchResult`,
  `ServiceUserMediaImport`.
- `verifyFileEventSignature(rawBody, headers, secret, { toleranceSeconds?, now? })`
  from `@oxy.so/core/server` → `FileEvent | FileWebhookChallenge`: checks the
  `oxy-signature: t=…,v1=…` HMAC-SHA256 over `<t>.<raw body>` and a 300-second
  replay window, and hands back the endpoint challenge to echo. Also
  `FILE_EVENT_TYPES`, `FILE_EVENT_SIGNATURE_HEADER`,
  `FILE_EVENT_DEFAULT_TOLERANCE_SECONDS`, `FileEventVerificationError`, types
  `FileEvent`, `FileEventType`, `FileWebhookChallenge` (ADR 0043 D9).
- `oxy.apps.getFilesWebhook(appId)`, `setFilesWebhook(appId, url)` (verifies
  the endpoint with a challenge; returns the new signing secret ONCE) and
  `removeFilesWebhook(appId)`; `Application.filesWebhookUrl?`,
  `Application.filesWebhookVerifiedAt?`; types `ApplicationFilesWebhook`,
  `ApplicationDeleteResult`.
- `oxy.assets.trash(fileId)`: the owner moves their own file to trash (not
  served, kept until restored or deleted; ADR 0043 D5).

- `OxyServer.assets.references.reconcile(entityType, items, { dryRun? })` →
  `ServiceReferenceReconcileResult` (`{ sessionId, entityType, dryRun, added,
  removed, unchanged, refused }`): reconciles the calling application's
  references of one entity type with its real inventory (ADR 0043 D6, scope
  `files:references:write`). `items` is an array or any (async) iterable of
  `{ fileId, entityId }`, sent in pages of 1,000 over
  `POST /assets/service/references/reconcile`, `PUT …/:sessionId`,
  `POST …/:sessionId/commit`; on a failure while sending, the session is
  released (`DELETE …/:sessionId`) before the error is rethrown. Stale
  references are removed only when created before the reconciliation began,
  and removing one never trashes a file. One reconciliation per entity type
  at a time (409 `RECONCILIATION_IN_PROGRESS`).
- Types `ServiceReferenceInventoryItem`, `ServiceReferenceReconcileResult`.
- `Asset.inUse?`, `Asset.unreferencedSince?`, `Asset.trashedAt?` on the
  owner's own view (`assets.list`, `assets.get`), and `assets.list({ inUse })`
  to list only the files an application uses (`true`) or none does
  (`false`). A file not in use is never removed for its owner (ADR 0043 D5).

- `OxyServer.assets.references.add(references)` / `.remove(references)` →
  `ServiceFileReferenceResult[]`: the calling application records and removes
  its own uses of files (`POST`/`DELETE /assets/service/references`, scope
  `files:references:write`). `references` is `ServiceFileReference[]`
  (`{ fileId, entityType, entityId }`); the application is the service
  token's and is never sent. Batches above 100 are split into ordered
  requests. Per item: `created` / `exists` / `removed` / `not_found`.
- Types `ServiceFileReference`, `ServiceFileReferenceResult`.

- `OxyServer.assets.uploadAppFile(bytes, mime, { visibility, originalName?, metadata?, signal?, timeout? })`
  → `ApplicationFileUpload`: stores a file the CALLING APPLICATION owns
  (`POST /assets/service/app`, scope `files:app:write`). `visibility` is
  required; a re-upload of the same bytes returns the existing file,
  `deduplicated: true`, visibility unchanged. A third-party application's
  bytes count toward its developer's storage plan (413
  `STORAGE_QUOTA_EXCEEDED` over it); Oxy's own applications are not metered.
- `OxyServer.assets.setAppFileVisibility(fileId, visibility)` → `ApplicationFile`,
  `deleteAppFile(fileId)` (`files:app:delete`; 404 for another application's
  file, 409 `FILE_IN_USE`), `listAppFiles({ limit?, cursor? })` →
  `ApplicationFilePage`.
- `OxyServer.assets.uploadUserMedia(ownerUserId, bytes, mime, { originalName?, metadata?, signal?, timeout? })`
  → `ServiceUserMediaFile`, over the existing `POST /assets/service/user-media`
  (`files:user-media:write`).
- Types `ApplicationFile`, `ApplicationFileUpload`, `ApplicationFilePage`,
  `ServiceUserMediaFile`; `ServiceUploadBody`, `ServiceUploadDescription` from
  `@oxy.so/core/server`.
- `HttpService` sends a `Uint8Array` / `ArrayBuffer` / `Blob` body as raw bytes
  under the caller's `Content-Type` (default `application/octet-stream`)
  instead of JSON-encoding it.

### Changed

- Removing the last reference to an account's file no longer moves it to
  trash, on any path (`assets.unlink` included): it stays `active` and reads
  `inUse: false`. Only its owner trashes or deletes it (ADR 0043 D5).
- A file in trash is no longer served: `assets.url` / `assets.urls`, the
  stream and download routes and `linkedDownloadUrls` answer it like a missing
  file, and a public one leaves the CDN until it is restored.
- `AssetLink.app` holds the using application's ID (also in the new
  `AssetLink.applicationId`), never a free-text name; `AssetLink.createdBy` is
  optional (absent on a reference an application made with its token);
  `AssetLink.webhookUrl` is typed and deprecated — and no longer returned or
  called: file events go to the application's own endpoint (D9). `assets.link` takes an
  application id or a legacy name (`goway`, `mercaria`, `nilo`, `oxy-mail`,
  `profiles`) as `app`, and no longer changes the asset's visibility unless
  `visibility` is passed. `assets.unlink` removes only references on your own
  asset or ones you created.
- `Asset.ownerUserId` is optional and nullable (`string | null`): a file owned
  by an application or a system namespace has no owning account. New
  `Asset.ownerApplicationId?` and `ServiceAssetMetadata.ownerApplicationId?`.
  Code that assumed `ownerUserId: string` must handle its absence.

## 4.17.0

Needs `@oxy.so/contracts` 4.21.0.

### Added

- `serviceToken(apiKey?, apiSecret?, { scopes })` and
  `serviceRequest(..., { serviceTokenScopes })`: mint a token holding exactly
  that subset of the live grant (Oxy refuses a scope outside it, and a mint
  that ignores the narrowing is rejected). Each audience, credential and scope
  set has its own cache entry; invalidation clears every variant.
- Supervised personal policy (ADR 0041). `oxy.safety` in a browser:
  `supervisionState`, `inviteGuardian`, `acceptGuardianInvitation`,
  `cancelGuardianInvitation`, `contacts`, `approveContact`, `revokeContact`,
  `reviewSupervision`, `people`, `organizations`, `purchaseApproval(s)`,
  `reviewPurchaseApproval`. On `OxyServer` (`ServerSafetyApi`), the
  consumer-service lanes, each with a token narrowed to `safety:decide`:
  `profileAccess(input, requester)`, `profileAccessBatch`, `messageAccess`,
  `messageAccessBatch`, `deliveryAccess`, `deliveryAccessBatch`,
  `messagingSessions`, `contactAccess`, `contentAccess`, `contentAccessBatch`,
  `publicationPolicy`, `publicationPolicies`, `requestPurchaseApproval`,
  `reservePurchase`, `confirmPurchase`, `cancelPurchase`.
- `middleware.auth({ supervisedAction })` / `socket({ supervisedAction })`:
  validate through the reviewed supervised lane (`ServerSessionApi`), and a
  policy denial is a 403, never an anonymous request.
  `strictOptionalBearer: true` keeps anonymous access on an optional route but
  refuses a presented bad bearer (401), a denial (403) or an authority outage
  (503) instead of downgrading it.

### Changed

- `OxyServer.safety.profileAccess` now asks `POST /safety/service/profile-access`
  with the service's own `safety:decide` token plus the requester proof
  (`{ accessToken }`, `{ accessToken: null }` or `{ connectionToken }`): the
  consumer application needs `safety:decide` first.
- The auth middleware validates the request's bearer through
  `/session/validate-header/` (cross-checked against its session) instead of
  `/session/validate/` by id. `session.validate(id, { accessToken })` does the
  same; without `accessToken` it is unchanged.

## 4.16.0

Needs `@oxy.so/contracts` 4.20.0.

### Added

- `CreateExecutionAuthorizationInput.ceilingId` (`OxyServer.agency.createExecutionAuthorization`):
  name the agent owner's published ceiling that bounds the authority (ADR 0042),
  for an agent acting for the requester on the requester's own account root.
## 4.15.0

Needs `@oxy.so/contracts` 4.19.0. Additive: nothing existing changes behaviour.

### Added

- **Application roles** in `@oxy.so/core/server`: gate a backend's operator
  surfaces on permissions the application declares and Oxy grants to people,
  instead of an allow-list of user ids in the environment.
  - `server.middleware.requireAppPermission(key, { deny?, fresh?, respond?, applicationId? })`
    — after `middleware.auth()`. A refusal answers `404` by default (to a
    non-holder and to a request with no session alike) or `403`/`401` with
    `deny: 403`; Oxy unreachable answers `503`, a missing or unknown
    application id `500`. A service-token request, delegated or not, is
    refused. A malformed key throws at mount time. On success
    `req.oxyAppPermissions` holds the answer; its `operatorId` is the human.
  - `server.appPermissionsFor(req, { fresh?, applicationId? })` — the same
    answer without a middleware: `{ applicationId, operatorId, permissions, has() }`.
    Throws `OxyAppPermissionError` (`APP_PERMISSION_SESSION_REQUIRED`,
    `APP_PERMISSION_UNAVAILABLE`, `APP_PERMISSION_NOT_CONFIGURED`,
    `APP_PERMISSION_DENIED`); never answers "holds nothing" for a failure.
  - `server.invalidateAppPermissions({ userId? })`.
  - `OxyServerConfig.applicationId` (optional when service auth names the
    application) and `OxyServerConfig.appPermissionsCacheTtlMs` (default
    30 000; `0` disables). One answer is reused per (application, session,
    user) for that long; `fresh: true` asks Oxy and refreshes the entry.
  - Exports `OxyAppPermissionError`, `appPermissionErrorStatus`,
    `APP_PERMISSIONS_CACHE_TTL_MS` and the types `OxyAppPermissions`,
    `AppPermissionsOptions`, `RequireAppPermissionOptions`,
    `OxyAppPermissionDenyStatus`, `OxyAppPermissionErrorCode`.
  - Reads `GET /applications/:appId/roles/me` (oxy-api with migration
    `0167_application_roles`). Against an API without it every check denies
    (`APP_PERMISSION_NOT_CONFIGURED`, answered 500).

## 4.14.0

Needs `@oxy.so/contracts` 4.18.0.

### Added

- `OxyServer.accounts.accessFor(accountId, userId)` (`ServerAccountsApi`):
  may this person act for that account, and with what? Calls
  `GET /internal/accounts/:accountId/access/:userId` with the service's own
  token (the application needs `accounts:membership:read`) and returns the
  parsed `AccountAccessVerdict`. Never cached; anything but a valid 200 verdict
  throws, so callers fail closed.
- `oxy.assets.initUpload(...)` and `oxy.assets.completeUpload(...)`: the two
  steps of the direct-to-storage upload (`POST /assets/init`,
  `POST /assets/complete`).
- `oxy.assets.uploadLarge(blob, { mime, name, visibility, metadata, onProgress })`:
  hashes the file in 8 MiB slices (SHA-256, loaded lazily from `@oxy.so/core/crypto`, which now also exports `createContentHasher`), then init → PUT
  to the presigned URL → complete, so no byte passes through the API and the
  file is never held whole in memory. Hashing comes first because the presigned
  URL is short-lived. An empty `uploadUrl` (bytes already stored) skips the PUT
  and answers `deduplicated: true`. On the web the PUT uses `XMLHttpRequest`,
  so `onProgress({ phase, loaded, total })` sees bytes sent; elsewhere `fetch`.
  Types: `LargeUploadOptions`, `LargeUploadProgress`, `LargeUploadResult`,
  `CompletedAssetUpload`.

## 4.13.0

Needs `@oxy.so/contracts` 4.17.0 and `@oxy.so/protocol` 1.3.0. Smaller
startup for every app: measured on Mention web, the startup JavaScript loses
~125 KB raw / ~38 KB gzip with this release and services 11.6.0.

### Changed

- The client entries (`.`, `./session`, `./crypto`, `./civic`, `./logger`) no
  longer import Zod. Responses and request bodies are checked with
  `@oxy.so/contracts/client` (same verdicts and outputs as the schemas). Where
  a schema's `.parse()` used to throw a `ZodError`, the call now throws
  `ContractCheckError` from `@oxy.so/contracts/client`, whose `issues[0]`
  keeps Zod's `code`, `path` and `message`. `./server` and `./inference`
  still validate with the Zod schemas. `clientEntriesZodFree.test.ts` walks
  each entry's graph, into the workspace packages, to keep it that way.
- The identity stack (secp256k1, bip39, the AEAD cipher) loads on first use
  everywhere: the identity-bound session's default key binding imports it
  with `import()`, and every lazy load goes through the ONE module
  `@oxy.so/core/crypto`. A second lazy root (the internal crypto barrel, and
  `KeyManager`'s own lazy `./recoveryPhrase`) made Metro hoist the whole stack
  into the always-loaded common chunk. The polyfill still runs first.
- `@oxy.so/core/crypto` also exports `BACKUP_KDF_ENCRYPTION_INFO`,
  `solveRegistrationPow`, `canonicalize`, `loadCommonsIdentityBridge`,
  `signMessage` and `verifySignature` (they were reached through the removed
  internal barrel).

## 4.12.0

### Added

- `safeFetch` takes `redirect: 'manual'`, which returns the first response even
  when it is a redirect, so the caller can read its `Location`. The URL is still
  validated and the connection pinned. The default stays `'follow'`.

## 4.11.0

### Changed

- `createOxyRateLimit` answers 429 with the API error envelope, as
  `docs/api-conventions.md` requires, instead of a plain-text body:
  `{ error: { code: 'rate_limited', message, details: { retryAfterSeconds } } }`,
  with `retryAfterSeconds` equal to the `Retry-After` header. `message`
  now sets `error.message`.

## 4.10.0

Needs `@oxy.so/contracts` 4.16.0. One email may hold several accounts
(ADR 0040).

### Added

- `oxy.auth.email.choose({ requestId, requestSecret, userId })`: signs in the
  account chosen from those an email holds → a session or the second-factor
  step.
- Locale strings `signin.emailAccounts.*` and
  `signin.errors.emailAccountsFull`, in every locale.

### Changed

- `oxy.auth.email.confirm` and `collect` may answer
  `{ chooseAccount: true, accounts, expiresAt }` (an `EmailSignInStepResult`)
  instead of a session; nothing is planted then.
- `signin.errors.invalidCredentials` says to use the username when several
  accounts share the email.

## 4.9.1

### Fixed

- A GET no longer sends `Content-Type: application/json`. It has no body, and the
  header alone made every cross-origin GET a non-simple request the browser
  preflights.
- `X-Oxy-Activity-Id` and `X-Oxy-Edge-Region` ride only on requests the browser
  preflights anyway (a bearer, a JSON body, a custom header, a non-simple method).
  An anonymous GET is a simple request again, so it no longer waits an `OPTIONS`
  round trip per URL. Measured on a cold load against `api.oxy.so`: two
  preflights to zero, and the public app lookup 1.31 s to 0.66 s.
## 4.9.0

### Added

- `OxyServer.serviceTokenFor(audience, apiKey?, apiSecret?)`: a service token
  minted FOR a resource server, `kaana.ai` being the credential for
  https://kaana.ai/v1 (Kaana ADR 0002 decision 6). Both mints name it — the
  credential's `POST /auth/service-token` and the attested workload's
  `POST /auth/service-token/workload` — and each audience has its own cache
  entry, so one is never answered with another's token.
  `invalidateServiceToken(apiKey)` drops every audience that credential
  minted. Exported with `ServiceTokenAudience` and
  `DEFAULT_SERVICE_TOKEN_AUDIENCE` from `@oxy.so/core/server`.
- `requestWorkloadServiceToken({ audience })`.

### Unchanged

- `serviceToken()` mints for `oxy-api` and sends no `audience`, byte for byte
  as before.

## 4.6.0

### Added

- `accounts.create` takes an optional `character` (an `AvatarCharacter`) for
  `kind: 'bot'`; omitted, the API generates one. `accounts.update` replaces it
  with the same authorization as the other fields (`account:update`). Both are a
  400 for any kind but `bot`.
- `User.character`: the 3D avatar character of a bot, present only on
  `kind: 'bot'` accounts. `AvatarCharacter` is re-exported from
  `@oxy.so/core`'s accounts module.

### Changed

- `User.isAgent` is `kind === 'bot'`, no longer `type === 'agent'`.

## 4.5.0

Promoted from `4.5.0-oxy-one.1` to the stable release; no code change.

### Changed (breaking for `auth.registerKey` callers)

- `auth.registerKey(publicKey, signature, timestamp, username)` takes the
  account's username and sends it: `POST /auth/register` now requires it and
  writes it in the same insert as the key, so an account never exists without
  a username. A taken username is a 409 `Username already taken`. Commons is
  the only caller.

### Fixed

- `assets.upload` no longer times out at the client's 5s per-request default:
  an upload is now bounded at 10 minutes (override with `options.timeout`), so
  a video of a few dozen MB no longer fails with `Request timed out after 5000ms`.

## 4.4.0

### Added

- `OxyServer.apps.introspectAliaMachineCredential` performs an uncached,
  receiver-bound lookup for explicitly scoped app-only Alia chat credentials.
- The server-only `createOxyAliaMachineCredentialAuth` middleware validates
  audience/environment and keeps the forwarding bearer request-scoped without
  turning the caller into a user or internal service. Alia forwards this caller
  to Oxy inference so the caller application remains the payer.


## Unreleased (MINOR — additive; needs the next `@oxy.so/contracts` MINOR)

### Added

- `server.middleware.auth()` exposes who acted (#1520): `getOxyActor(req)`
  returns the `AccountActorChain` the session authority read off the session
  row, or `null` when the API sent none. A chain that does not describe the
  validated session is refused (`SESSION_ACTOR_MISMATCH`). No header or token
  claim can move it. `SessionValidation.actor` carries it on the client.

## 4.1.0

Requires `@oxy.so/contracts` ^4.7.0 (inference contract set 3.5.0).

### Added

- `OxyInferenceClient.decide(request, options)`: typed, non-streaming
  `POST /v1/decisions` with the same bearer, delegation, cancellation and
  idempotency transport as the other calls. The request is validated before
  sending; a success is accepted only when its `model` and question IDs match
  the request and its body `requestId` equals the `X-Oxy-Request-Id` header.
  A repeated `Idempotency-Key` is refused (`idempotency_conflict`), never
  replayed.

## 4.0.0

Android apps no longer share the `so.oxy.shared` UID, and Commons is the only
holder of the identity private key (OxyHQ/oxy#1388). Every other app gets what
it needs from Commons over signature-protected IPC, never the key. iOS is
unchanged (keychain access group `group.so.oxy.shared`).

### Breaking changes

- `oxy.auth.signInWithSharedIdentity()` is `oxy.auth.signInWithCommonsIdentity()`.
  On Android it asks Commons for its public key (`describe`), requests a
  challenge, has Commons sign it (`proveIdentity`) and verifies; on iOS it signs
  with the keychain-group key as before.
- The cold-boot lane `shared-key-signin` is `commons-proof-signin`, and
  `RefreshDeps.allowSharedKeyFallback` is `allowCommonsIdentityFallback`.
- On Android `KeyManager.getSharedPrivateKey()` always resolves `null`;
  `getSharedPublicKey()` reads Commons' `describe`. Use `deriveScopedSeed`,
  the new `signSocialReceive` or `signInWithCommonsIdentity` instead of the key.
- On Android `importSharedIdentity` / `createSharedIdentity` write the identity
  signer store and throw in any app that has not registered one (only Commons
  does).
- On Android an app without a signer store (every app but Commons) cannot
  persist an identity (`createIdentity`/`importKeyPair` throw), always asks
  Commons for seeds and social-receive signatures, and never caches the shared
  public key.
- `KeyManager.beginKeyRotation` / `completeKeyRotation`: `rotateKey` marks the
  new key before writing the shared slot, so `syncSharedIdentity` finishes an
  interrupted rotation from the shared slot instead of reverting it.
- Removed: `KeyManager.migrateToSharedIdentity` (use `syncSharedIdentity`),
  `storeSharedSession`, `getSharedSession`, `clearSharedSession`.
- Requires `@oxy.so/protocol` ^1.2.0.

### Added

- `KeyManager.setIdentitySignerStore(store)` / `hasIdentitySignerStore()` and the
  `IdentitySignerStore` type: Commons registers the native copy of the key its
  identity host signs with. Every persist writes it, every delete clears it,
  `syncSharedIdentity` repairs it, and it is the `shared` rung of
  `attemptIdentityRecovery` on Android.
- `KeyManager.signSocialReceive(index, digest)`: a low-S DER signature by the
  identity's social-receive child key (Peable's wallet), locally or from Commons.
- `KeyManager.deriveScopedSeed` on Android: the app's own primary key (Commons),
  else Commons computes it over IPC (byte-identical; Commons allows each app
  only its own labels).
- `@oxy.so/core/crypto` exports the pure derivations Commons implements
  natively (`deriveScopedSeedFromKey`, `deriveSocialReceiveKey`,
  `signSocialReceiveDigest`, `authChallengeDigest`), pinned against the Commons
  identity host's vectors.

## 3.2.0

### Added

- `common.stepOf` ("Step {{step}} of {{total}}"), in all eleven locales: the
  count under the sign-up and authenticator set-up progress bars.

## 3.1.0

### Added

- `signin.checkEmail.codeHasLetters` ("Does your code have letters?") and
  `signin.checkEmail.codeDigitsOnly` ("Is your code only numbers?"), in all
  eleven locales: the switch between the 6-digit sign-in code and the
  10-character long code.

### Removed

- `reauth.totpLabel`: "Confirm it's you" labels the authenticator code and the
  backup code separately (`signin.secondFactor.label` / `backupLabel`).

## 3.0.3

### Fixed

- A loaded `req.user` takes its `id` from the one source the middleware
  validated (`id`, else `_id`), so it always agrees with `req.userId`.
- `server/workloadIdentity` trims the base URL without `/\/+$/` (polynomial
  backtracking on a long run of slashes); `HttpService` and it share
  `utils/slashes`.

## 3.0.2

### Changed

- Published against `@oxy.so/contracts` 4.x and `@oxy.so/protocol` 1.1.4:
  3.0.1 required contracts `^3.0.0`, so every app on contracts 4 installed a
  second, nested contracts 3.x. No code change.

## 3.0.1

### Fixed

- `OxyServer`'s middleware (`middleware.auth()`, `.service()`, `.socket()`)
  types `req.user` as `OxyRequestUser`, the shape `OxyAuthRequest` already
  declared — it used the full `User`, so an app that augments Express's
  `Request` with `OxyRequestUser` needed a cast to mount them. A validated
  user still carries every field.
- The 3.0 codemod also rewrites calls on `this._oxyServices`, getter calls
  (`oxy()`, `getOxyClient()`) and parenthesised receivers
  (`(a ?? oxy).getUserById`).

## 3.0.0

The client is organised by namespace, the server half is its own class, and
the transport is faster and correct under load. **Breaking:** every flat
method moved. Run the codemod, then fix what it marks:

```sh
bun <oxy-repo>/scripts/codemods/core-3/codemod.ts ./src
grep -rn "TODO(core-3)" ./src
```

### Changed

- **Namespaces.** `oxy.users.get(id)`, `oxy.assets.upload(file)`,
  `oxy.follows.follow(id)`, `oxy.session.accessToken`, … — one namespace per
  API area, each created on first access. Duplicates are gone: one way to read
  a user, one asset URL call, one delete that always clears the cache, one
  "mine" convention (omit the user id). See `docs/api.mdx`.
- **`OxyServer`** (`@oxy.so/core/server`) is the backend client: `OxyServices`
  plus `serviceAuth: { apiKey, apiSecret }` (or workload identity),
  `serviceToken()`, `serviceRequest(…, { actAs })`, `middleware.auth()` /
  `.socket()` / `.service()` / `.requireScope()`, and the service-only
  namespace methods. `OxyServices` no longer carries server code. 2.3.0's
  `serviceIdentity: 'when-anonymous'` is an `OxyServer` option now (a client
  has no service identity to offer): `new OxyServer({ …, serviceIdentity:
  'when-anonymous' })`.
- **Errors.** Every call rejects with `OxyApiError` (`status`, `code`,
  `details`, `cancelled`, `timeout`).
- **Entry points.** The root is the client; `@oxy.so/core/session`,
  `/crypto`, `/civic` and `/inference` hold the heavy parts, so an app that only
  calls the API no longer ships secp256k1, bip39, the session machinery or the
  inference client. Non-English dictionaries load on demand (`loadLocale`,
  `subscribeLocales`).
- Signature changes: extra positional arguments became options objects
  (`assets.upload(file, { visibility, onProgress })`, `assets.link`,
  `assets.delete(id, { force })`, `reputation.transactions(userId, { limit,
  offset })`, …) — each is listed below.

### Fixed

- A burst of 401s (a revoked session under load) could stall every request:
  the refresh retry waited for a queue slot while its original held one.
- Two concurrent uploads with different files were merged into one call (an
  opaque `FormData` body keyed as empty); only GETs are deduplicated now.
- POST/PATCH were re-sent on a 5xx or a dropped connection; only idempotent
  methods (GET, PUT, DELETE) retry.
- One caller cancelling a deduplicated GET cancelled it for every caller.
- A retry's backoff and a deduplicated caller held a queue slot doing nothing.
- `assets.delete(id, { force })` sent `force` in the body; the API reads the
  query.
- `notifications.create` and `reputation.award` sent the user bearer to
  routes that only accept a service token.

### Performance

- No request waits on the Cloudflare edge-region trace any more.
- The access token is decoded once per token, not several times per request;
  the cache/dedupe key is computed once per call.
- Cache invalidation after a write is one pass over the cache; the cache is
  bounded (LRU); `dispose()` releases a client's cache.
- `session.waitForAuth` is event-driven instead of polling.
- No client is constructed at import time (`oxyClient` is gone).

### Removed

- Methods whose routes never existed or were superseded (subscriptions,
  saves/collections, history, FAQs, achievements, feedback, location,
  analytics, chains, `registerDevice`, payment creation), the Oxy-staff
  reputation overrides and disputes, `checkEmailAvailability` (it disclosed
  whether an email has an account), channel provisioning, the passkey-only
  account deletion and identity link, and the default export.

### Method map

#### Client (`OxyServices`)

| 2.x | 3.0 |
|---|---|
| `makeRequest` | `oxy.request` |
| `getBaseURL` | `oxy.baseURL` — now a property: oxy.baseURL |
| `getCloudURL` | `oxy.cloudURL` — now a property: oxy.cloudURL |
| `getClient` | `oxy.http` — now a property: oxy.http |
| `httpService` | `oxy.http` |
| `createLinkedClient` | `oxy.createLinkedClient` |
| `healthCheck` | `oxy.health` |
| `getCacheStats` | `oxy.cache.stats` |
| `clearCache` | `oxy.cache.clear` |
| `clearCacheEntry` | `oxy.cache.delete` |
| `clearCacheByPrefix` | `oxy.cache.deletePrefix` |
| `setTokens` | `oxy.session.setAccessToken` |
| `clearTokens` | `oxy.session.clear` |
| `onTokensChanged` | `oxy.session.onChange` |
| `getAccessToken` | `oxy.session.accessToken` — now a getter: oxy.session.accessToken |
| `getAccessTokenExpiry` | `oxy.session.accessTokenExpiry` — now a getter |
| `getCurrentUserId` | `oxy.session.userId` — now a getter: oxy.session.userId |
| `hasValidToken` | `oxy.session.isAuthenticated` — now a getter |
| `waitForAuth` | `oxy.session.waitForAuth` |
| `validate` | `oxy.session.validateToken` |
| `validateSession` | `oxy.session.validate` |
| `setDeviceCredentialProvider` | `oxy.session.setDeviceCredentialProvider` |
| `readDeviceProof` | `oxy.session.readDeviceProof` |
| `getSessionsBySessionId` | `oxy.session.list` |
| `logoutSession` | `oxy.session.logout` |
| `logoutAllSessions` | `oxy.session.logoutAll` |
| `register` | `oxy.auth.registerKey` |
| `requestChallenge` | `oxy.auth.requestChallenge` |
| `verifyChallenge` | `oxy.auth.verifyChallenge` |
| `checkPublicKeyRegistered` | `oxy.auth.isKeyRegistered` |
| `claimSessionByToken` | `oxy.auth.claimSession` |
| `signInWithSharedIdentity` | `oxy.auth.signInWithSharedIdentity` |
| `checkUsernameAvailability` | `oxy.auth.checkUsername` |
| `startEmailVerification` | `oxy.auth.email.startVerification` |
| `confirmEmailVerification` | `oxy.auth.email.confirmVerification` |
| `startEmailSignIn` | `oxy.auth.email.start` |
| `confirmEmailSignIn` | `oxy.auth.email.confirm` |
| `collectEmailSignIn` | `oxy.auth.email.collect` |
| `approveEmailSignInLink` | `oxy.auth.email.approveLink` |
| `signInWithPassword` | `oxy.auth.password.signIn` |
| `setPassword` | `oxy.auth.password.set` |
| `completeSecondFactor` | `oxy.auth.completeSecondFactor` |
| `signUp` | `oxy.auth.signUp` |
| `getSignInMethods` | `oxy.auth.methods` |
| `requestReauthEmailCode` | `oxy.auth.requestReauthCode` |
| `enrollTotp` | `oxy.auth.totp.enroll` |
| `confirmTotp` | `oxy.auth.totp.confirm` |
| `disableTotp` | `oxy.auth.totp.disable` |
| `regenerateTotpBackupCodes` | `oxy.auth.totp.regenerateBackupCodes` |
| `exchangeOAuthCode` | `oxy.auth.oauth.exchangeCode` |
| `getOAuthUserInfo` | `oxy.auth.oauth.userInfo` |
| `startCommonsSignIn` | `oxy.auth.commons.start` |
| `pollCommonsSignIn` | `oxy.auth.commons.poll` |
| `deliverCommonsSignIn` | `oxy.auth.commons.deliver` |
| `markCommonsApprovalOpened` | `oxy.auth.commons.markOpened` |
| `finalizeCommonsOAuth` | `oxy.auth.commons.finalizeOAuth` |
| `getCommonsApprovalInfo` | `oxy.auth.commons.approvalInfo` |
| `approveCommonsSignIn` | `oxy.auth.commons.approve` |
| `denyCommonsSignIn` | `oxy.auth.commons.deny` |
| `getUserById` | `oxy.users.get` |
| `getUsersByIds` | `oxy.users.getMany` |
| `getCurrentUser` | `oxy.users.me` |
| `getProfileByUsername` | `oxy.users.byUsername` |
| `getUserByPublicKey` | `oxy.users.byPublicKey` |
| `getUserBySession` | `oxy.users.bySession` |
| `getUsersBySessions` | `oxy.users.bySessions` |
| `searchProfiles` | `oxy.users.search` |
| `resolveProfile` | `oxy.users.resolveHandle` |
| `resolveExternalUser` | `oxy.users.resolveExternal` |
| `getSimilarProfiles` | `oxy.users.similar` |
| `getProfileRecommendations` | `oxy.users.recommendations` |
| `updateProfile` | `oxy.users.updateMe` |
| `updateNotificationPreferences` | `oxy.users.updateMe` — (prefs) → ({ notificationPreferences: prefs }) |
| `updateUserPreferences` | `oxy.users.updateMe` — (prefs) → ({ preferences: prefs }) |
| `updateThemePreference` | `oxy.users.updateMe` — (theme) → ({ themePreference: theme }) |
| `requestAccountVerification` | `oxy.users.requestVerification` |
| `deleteAccount` | `oxy.users.deleteMe` — (confirmText) → (confirmText, { deviceKey: true }) |
| `deleteAccountWithEmailCode` | `oxy.users.deleteMe` — (confirmText, reauth) → (confirmText, { reauth }) |
| `downloadAccountData` | `oxy.identity.export` — now the signed export (GET /users/me/export) |
| `followUser` | `oxy.follows.follow` |
| `followUsers` | `oxy.follows.followMany` |
| `unfollowUser` | `oxy.follows.unfollow` |
| `unfollowUsers` | `oxy.follows.unfollowMany` |
| `getFollowStatus` | `oxy.follows.status` |
| `getFollowStatuses` | `oxy.follows.statuses` |
| `getUserFollowers` | `oxy.follows.followers` |
| `getUserFollowing` | `oxy.follows.following` |
| `getUserMutuals` | `oxy.follows.mutuals` |
| `getMutualUserIds` | `oxy.follows.mutualIds` |
| `getFollowsOfFollowsIds` | `oxy.follows.followsOfFollowsIds` |
| `getViewerGraph` | `oxy.follows.viewerGraph` |
| `followTarget` | `oxy.follows.followTarget` |
| `unfollowTarget` | `oxy.follows.unfollowTarget` |
| `getFollowTargetStatus` | `oxy.follows.targetStatus` |
| `setFollowApplicationMode` | `oxy.follows.setApplicationMode` |
| `restoreFollowInheritance` | `oxy.follows.restoreInheritance` |
| `ensureFollowTarget` | `oxy.follows.ensureTarget` |
| `claimFollowNamespace` | `oxy.follows.claimNamespace` |
| `releaseFollowNamespace` | `oxy.follows.releaseNamespace` |
| `registerFollowKind` | `oxy.follows.registerKind` |
| `listFollows` | `oxy.follows.list` |
| `getPrivacySettings` | `oxy.privacy.settings` |
| `updatePrivacySettings` | `oxy.privacy.updateSettings` |
| `getBlockedUsers` | `oxy.privacy.blocked` |
| `blockUser` | `oxy.privacy.block` |
| `unblockUser` | `oxy.privacy.unblock` |
| `isUserBlocked` | `oxy.privacy.isBlocked` |
| `getRestrictedUsers` | `oxy.privacy.restricted` |
| `restrictUser` | `oxy.privacy.restrict` |
| `unrestrictUser` | `oxy.privacy.unrestrict` |
| `isUserRestricted` | `oxy.privacy.isRestricted` |
| `getNotifications` | `oxy.notifications.list` |
| `getUnreadCount` | `oxy.notifications.unreadCount` |
| `markNotificationAsRead` | `oxy.notifications.markRead` |
| `markAllNotificationsAsRead` | `oxy.notifications.markAllRead` |
| `deleteNotification` | `oxy.notifications.delete` |
| `registerPushToken` | `oxy.notifications.registerPushToken` |
| `unregisterPushToken` | `oxy.notifications.unregisterPushToken` |
| `assetUpload` | `oxy.assets.upload` — (file, visibility, metadata, onProgress) → (file, { visibility, metadata, onProgress }); returns { file } |
| `uploadRawFile` | `oxy.assets.upload` — (file, visibility, metadata) → (file, { visibility, metadata }); returns { file } |
| `assetLink` | `oxy.assets.link` — (fileId, app, entityType, entityId, visibility, webhookUrl) → (fileId, { app, entityType, entityId }, { visibility, webhookUrl }) |
| `assetUnlink` | `oxy.assets.unlink` — (fileId, app, entityType, entityId) → (fileId, { app, entityType, entityId }) |
| `assetGet` | `oxy.assets.get` |
| `assetGetVariants` | `oxy.assets.get` — variants are on the asset: (await assets.get(id)).variants |
| `assetGetUrl` | `oxy.assets.url` — returns the URL string, not { url } |
| `getFileDownloadUrlAsync` | `oxy.assets.url` |
| `fetchAssetDownloadUrl` | `oxy.assets.url` |
| `getFileDownloadUrl` | `oxy.assets.publicUrl` |
| `getFileDownloadUrls` | `oxy.assets.urls` |
| `getBatchFileAccess` | `oxy.assets.access` |
| `getFileContentAsText` | `oxy.assets.text` |
| `getFileContentAsBlob` | `oxy.assets.blob` |
| `assetRestore` | `oxy.assets.restore` |
| `assetDelete` | `oxy.assets.delete` — (fileId, force) → (fileId, { force }) |
| `deleteFile` | `oxy.assets.delete` |
| `assetUpdateVisibility` | `oxy.assets.setVisibility` |
| `listUserFiles` | `oxy.assets.list` — (limit, offset) → ({ limit, offset }) |
| `getAccountStorageUsage` | `oxy.assets.usage` |
| `uploadAvatar` | `oxy.assets.uploadAvatar` |
| `resolveDid` | `oxy.identity.resolveDid` |
| `getMyDid` | `oxy.identity.did` — now a getter |
| `listAuthMethods` | `oxy.identity.authMethods` |
| `getIdentityRootStatus` | `oxy.identity.rootStatus` |
| `createIdentityLink` | `oxy.identity.links.create` |
| `getIdentityLink` | `oxy.identity.links.get` |
| `signIdentityLink` | `oxy.identity.links.sign` |
| `completeIdentityLinkWithEmailCode` | `oxy.identity.links.complete` |
| `cancelIdentityLink` | `oxy.identity.links.cancel` |
| `rotateKey` | `oxy.identity.rotateKey` |
| `exportMyData` | `oxy.identity.export` |
| `requestDomainVerification` | `oxy.identity.domains.requestVerification` |
| `verifyDomain` | `oxy.identity.domains.verify` |
| `listDomains` | `oxy.identity.domains.list` |
| `removeDomain` | `oxy.identity.domains.remove` |
| `createEncryptedBackup` | `oxy.identity.backup.create` |
| `getBackupStatus` | `oxy.identity.backup.status` |
| `deleteBackup` | `oxy.identity.backup.delete` |
| `restoreFromEncryptedBackup` | `oxy.identity.backup.restore` |
| `listAccounts` | `oxy.accounts.list` |
| `getAccount` | `oxy.accounts.get` |
| `switchToAccount` | `oxy.accounts.actAs` |
| `createAccount` | `oxy.accounts.create` |
| `updateAccount` | `oxy.accounts.update` |
| `archiveAccount` | `oxy.accounts.archive` |
| `listAccountMembers` | `oxy.accounts.members.list` |
| `inviteAccountMember` | `oxy.accounts.members.invite` |
| `updateAccountMember` | `oxy.accounts.members.update` |
| `removeAccountMember` | `oxy.accounts.members.remove` |
| `transferAccountOwnership` | `oxy.accounts.transferOwnership` |
| `listAccountApps` | `oxy.apps.list` |
| `createApp` | `oxy.apps.create` |
| `getApp` | `oxy.apps.get` |
| `updateApp` | `oxy.apps.update` |
| `deleteApp` | `oxy.apps.delete` |
| `getAppUsage` | `oxy.apps.usage` |
| `listAppCredentials` | `oxy.apps.credentials.list` |
| `createAppCredential` | `oxy.apps.credentials.create` |
| `rotateAppCredential` | `oxy.apps.credentials.rotate` |
| `revokeAppCredential` | `oxy.apps.credentials.revoke` |
| `getPublicApplication` | `oxy.apps.getPublic` |
| `listConnectedApps` | `oxy.apps.connected.list` |
| `revokeAppGrant` | `oxy.apps.connected.revoke` |
| `listConnectedMcpClients` | `oxy.apps.connected.mcpClients` |
| `revokeConnectedMcpClient` | `oxy.apps.connected.revokeMcpClient` |
| `startLinkedAccount` | `oxy.linkedAccounts.start` |
| `completeLinkedAccount` | `oxy.linkedAccounts.complete` |
| `listLinkedAccounts` | `oxy.linkedAccounts.list` |
| `revokeLinkedAccount` | `oxy.linkedAccounts.revoke` |
| `listAvailableCapabilityCatalogs` | `oxy.agency.catalogs` |
| `listDelegationGrants` | `oxy.agency.grants.list` |
| `createDelegationGrant` | `oxy.agency.grants.create` |
| `updateDelegationGrant` | `oxy.agency.grants.update` |
| `revokeDelegationGrant` | `oxy.agency.grants.revoke` |
| `listAccountCapabilityPolicies` | `oxy.agency.policies.list` |
| `putAccountCapabilityPolicy` | `oxy.agency.policies.put` |
| `deleteAccountCapabilityPolicy` | `oxy.agency.policies.delete` |
| `listCapabilityExecutionAuthorizations` | `oxy.agency.authorizations.list` |
| `revokeCapabilityExecutionAuthorization` | `oxy.agency.authorizations.revoke` |
| `listCapabilityAuditEvents` | `oxy.agency.auditEvents` |
| `listStoreCategories` | `oxy.store.categories` |
| `listStoreApps` | `oxy.store.apps` |
| `getStoreApp` | `oxy.store.app` |
| `listStoreReviews` | `oxy.store.reviews.list` |
| `getMyStoreReview` | `oxy.store.reviews.mine` |
| `writeStoreReview` | `oxy.store.reviews.write` |
| `deleteMyStoreReview` | `oxy.store.reviews.deleteMine` |
| `getAppListing` | `oxy.store.listing.get` |
| `writeAppListing` | `oxy.store.listing.write` |
| `submitAppListing` | `oxy.store.listing.submit` |
| `unpublishAppListing` | `oxy.store.listing.unpublish` |
| `listAppListingScreenshots` | `oxy.store.listing.screenshots.list` |
| `addAppListingScreenshot` | `oxy.store.listing.screenshots.add` |
| `updateAppListingScreenshot` | `oxy.store.listing.screenshots.update` |
| `deleteAppListingScreenshot` | `oxy.store.listing.screenshots.delete` |
| `reorderAppListingScreenshots` | `oxy.store.listing.screenshots.reorder` |
| `getUserPayments` | `oxy.billing.payments` |
| `getSubscription` | `oxy.billing.subscription` |
| `getCurrentUserSubscription` | `oxy.billing.subscription` |
| `getWallet` | `oxy.billing.wallet` |
| `getCurrentUserWallet` | `oxy.billing.wallet` |
| `getWalletTransactions` | `oxy.billing.walletTransactions` — (userId, options) → ({ userId, ...options }) |
| `getCurrentUserWalletTransactions` | `oxy.billing.walletTransactions` — (options) → (options) |
| `getReputationBalance` | `oxy.reputation.balance` |
| `getMyReputationBalance` | `oxy.reputation.balance` — no userId = mine |
| `getReputationLeaderboard` | `oxy.reputation.leaderboard` — (limit, offset) → ({ limit, offset }) |
| `getReputationRules` | `oxy.reputation.rules` |
| `getReputationTransactions` | `oxy.reputation.transactions` — (userId, limit, offset) → (userId, { limit, offset }) |
| `getReputationInfluence` | `oxy.reputation.influence` |
| `getPublicCard` | `oxy.civic.publicCard` |
| `getMyIdPayload` | `oxy.civic.idPayload` |
| `buildAttestQrPayload` | `oxy.civic.buildAttestQrPayload` |
| `submitRealLifeAttestation` | `oxy.civic.attest` |
| `getValidatorInbox` | `oxy.civic.validation.inbox` |
| `submitValidationVote` | `oxy.civic.validation.vote` |
| `denyValidation` | `oxy.civic.validation.deny` |
| `vouchForPerson` | `oxy.civic.vouch` |
| `withdrawVouch` | `oxy.civic.withdrawVouch` |
| `getPersonhood` | `oxy.civic.personhood` |
| `getMyPersonhood` | `oxy.civic.personhood` — no userId = mine |
| `issueCredential` | `oxy.civic.credentials.issue` |
| `listCredentials` | `oxy.civic.credentials.list` |
| `listMyCredentials` | `oxy.civic.credentials.list` — (opts) → (undefined, opts) |
| `verifyCredential` | `oxy.civic.credentials.verify` |
| `revokeCredential` | `oxy.civic.credentials.revoke` |
| `registerNode` | `oxy.nodes.register` |
| `getMyNode` | `oxy.nodes.mine` |
| `removeMyNode` | `oxy.nodes.removeMine` |
| `provisionManagedVault` | `oxy.nodes.provisionManagedVault` |
| `notifyNodeIngest` | `oxy.nodes.notifyIngest` |
| `getUserDevices` | `oxy.devices.list` |
| `removeDevice` | `oxy.devices.remove` |
| `getDeviceSessions` | `oxy.devices.sessions` |
| `logoutAllDeviceSessions` | `oxy.devices.logoutAll` |
| `updateDeviceName` | `oxy.devices.rename` |
| `getSecurityInfo` | `oxy.devices.securityInfo` |
| `getSecurityActivity` | `oxy.devices.securityActivity` |
| `getRecentSecurityActivity` | `oxy.devices.securityActivity` — (limit) → (limit, 0); returns the page, read .data |
| `logPrivateKeyExported` | `oxy.devices.logPrivateKeyExported` |
| `logBackupCreated` | `oxy.devices.logBackupCreated` |
| `mintFromDeviceSecret` | `oxy.devices.mintToken` |
| `registerBrowserDevice` | `oxy.devices.registerBrowser` |
| `requestDeviceJoinCode` | `oxy.devices.requestJoinCode` |
| `joinBrowserDevice` | `oxy.devices.joinBrowser` |
| `provisionBackgroundCredential` | `oxy.devices.provisionBackgroundCredential` |
| `listTopics` | `oxy.topics.list` |
| `searchTopics` | `oxy.topics.search` |
| `getTopicBySlug` | `oxy.topics.get` |
| `getTopicCategories` | `oxy.topics.categories` |
| `resolveTopicNames` | `oxy.topics.resolveNames` |
| `updateTopicMetadata` | `oxy.topics.update` |
| `getAppData` | `oxy.appData.get` |
| `setAppData` | `oxy.appData.set` |
| `deleteAppData` | `oxy.appData.delete` |
| `listAppData` | `oxy.appData.list` |
| `discoverContacts` | `oxy.contacts.discover` |

#### Server (`OxyServer`, `@oxy.so/core/server`)

| 2.x | 3.0 |
|---|---|
| `createNotification` | `server.notifications.create` |
| `getServiceAssetMetadataByIds` | `server.assets.metadataByIds` |
| `getServiceAssetMetadataBySha256` | `server.assets.metadataBySha256` |
| `getServiceLinkedDownloadUrls` | `server.assets.linkedDownloadUrls` |
| `getLinkedAccountsForUser` | `server.linkedAccounts.forUser` |
| `mintRequesterAssertion` | `server.agency.mintRequesterAssertion` |
| `introspectRequesterAssertion` | `server.agency.introspectRequesterAssertion` |
| `awardReputation` | `server.reputation.award` |
| `configureServiceAuth` | `server.configureServiceAuth` |
| `getServiceToken` | `server.serviceToken` |
| `invalidateServiceToken` | `server.invalidateServiceToken` |
| `makeServiceRequest` | `server.serviceRequest` |
| `verifyServiceActingAs` | `server.verifyActingAs` |
| `verifyAccountEvent` | `server.accountEvents.verify` |
| `listAccountEvents` | `server.accountEvents.list` |
| `auth` | `server.middleware.auth` |
| `authSocket` | `server.middleware.socket` |
| `serviceAuth` | `server.middleware.service` |
| `requireScope` | `server.middleware.requireScope` |

#### Removed

- `handleError`
- `getMetrics`
- `withAuthRetry` — call the method directly; the HTTP layer already refreshes on 401
- `__resetTokensForTests`
- `webauthnRegisterOptions` — passkeys are removed (ADR 0030)
- `webauthnRegisterVerify` — passkeys are removed (ADR 0030)
- `webauthnLoginOptions` — passkeys are removed (ADR 0030)
- `webauthnLoginVerify` — passkeys are removed (ADR 0030)
- `checkEmailAvailability`
- `getAccountDeletionOptions`
- `deleteAccountWithPasskey`
- `lookupUsername`
- `getUserStats`
- `invalidateFollowGraphCaches`
- `extractUserId`
- `isUserInList`
- `fetchAssetContent`
- `getAssetUrlCacheTTL`
- `uploadProfileBanner`
- `getMyDidDocument`
- `getIdentityLinkAssertionOptions`
- `completeIdentityLink`
- `removePasskey` — passkeys are removed (ADR 0030)
- `signRecord`
- `publishRecord`
- `getRecord`
- `verifyRecord`
- `listChildAccounts`
- `provisionChannelAccount`
- `provisionChannelMember`
- `revokeChannelMember`
- `replyToStoreReview`
- `deleteStoreReviewReply`
- `createPayment`
- `getPayment`
- `createReputationDispute`
- `getUserReputationDisputes`
- `upsertReputationRule`
- `reverseReputationTransaction`
- `voidReputationTransaction`
- `recalculateReputation`
- `getReputationDisputeQueue`
- `resolveReputationDispute`
- `registerDevice`
- `inference` — createInferenceClient(oxy) from '@oxy.so/core/inference'
- `getStorage`
- `getCurrentLanguage` — use getLanguageCode / the i18n helpers
- `getCurrentLanguageMetadata`
- `getCurrentLanguageName`
- `getCurrentNativeLanguageName`
- `submitFeedback`
- `getSubscriptionPlans`
- `getIndividualFeatures`
- `subscribe`
- `subscribeToFeature`
- `cancelSubscription`
- `reactivateSubscription`
- `getCurrentSubscription`
- `getSavedItems`
- `getCollections`
- `saveItem`
- `removeSavedItem`
- `createCollection`
- `deleteCollection`
- `getUserHistory`
- `clearUserHistory`
- `deleteHistoryItem`
- `getFAQs`
- `searchFAQs`
- `getUserAchievements`
- `getAllAchievements`
- `updateLocation`
- `getNearbyUsers`
- `trackEvent`
- `getAnalytics`
- `appendChainRecord`
- `readChainRecords`

## 2.3.0

A backend's reads that carry no user session can identify as the service.
Also released for 1.x as 1.18.1 from `release/core-1.18.x`.

### Added

- `OxyConfig.serviceIdentity: 'never' | 'when-anonymous'` (default `'never'`).
  With `'when-anonymous'`, a request made while the client holds no user
  session carries this process's service token — the `configureServiceAuth()`
  key pair, or workload attestation (ADR 0026) without one. A user session
  still wins, `skipAuth` requests stay unauthenticated, and a process that can
  mint no token (a local checkout) sends the request anonymous as before. A
  failed mint sends reads anonymous for 30 s (`ANONYMOUS_SERVICE_TOKEN_RETRY_MS`)
  before trying again, so a refusing Oxy is asked once per window, not once per
  read.

  Why: oxy-api charges anonymous traffic to its source address — `rl:general`
  and a +500 ms `slowDown` per request past 100 in 15 minutes — and a backend
  fleet shares one NAT address, so its public reads (`getUserById`,
  `getProfileByUsername`, …) paid the delay together once past the threshold.
  A first-party service token is exempt and charged to its own application.
  Measured from Mention's task: `GET /users/:id` 543–575 ms anonymous past the
  threshold; `POST /users/by-ids` 19–24 ms with the service token
  (OxyHQ/Mention#1173). `getUsersByIds` already chose the service path on its
  own (1.12.1); this extends the same identity to every call.
- `HttpService.setAnonymousAuthProvider(provider)`: the hook the option uses,
  consulted only when there is no access token.

## 2.2.0

### Changed

- Locales (all 11): the strings of the email sign-in dialog — `signin.identifier`,
  `signin.checkEmail`, `signin.password`, `signin.secondFactor`, `signin.link`
  (auth.oxy.so's `/email-signin`), new `signin.errors` —, account creation by
  email (`signup`), `reauth`, `signInSecurity` (password, authenticator app,
  backup codes) and `deleteAccount.keyless`; `linkCommons` no longer speaks of a
  recovery email.

### Removed

Passkeys are removed from Oxy (ADR 0030); 2.x is unreleased, so the removals
ship in this same major. Requires `@oxy.so/contracts` ^3.0.0.

- `OxyServices`: `webauthnRegisterOptions`, `webauthnRegisterVerify`,
  `webauthnLoginOptions`, `webauthnLoginVerify`, `removePasskey`,
  `getAccountDeletionOptions`, `deleteAccountWithPasskey`,
  `getIdentityLinkAssertionOptions` and `completeIdentityLink` (a Commons link
  completes with `completeIdentityLinkWithEmailCode`; a keyless account is
  deleted with `deleteAccountWithEmailCode`).
- `SecondFactorRequiredError`: only the passkey sign-ins threw it; the email
  and password sign-ins answer the second-factor step as a value
  (`SignInStepResult`).
- `isOxyRpOrigin` (`utils/webauthnOrigin`) and the `LinkAuthMethodResult` type.
- `startEmailVerification` takes the sign-up request only, and
  `confirmEmailVerification` resolves to `{ ticket, expiresAt }` (contracts 3).
- `buildOxyPagesHeaders` on a sensitive origin sends
  `publickey-credentials-get=()` and `publickey-credentials-create=()`:
  WebAuthn is off everywhere.
- `deleteAccount.handoff.elsewhereMessage` (all 11 locales) no longer points a
  passkey account at auth.oxy.so; the `{{site}}` variable is gone.
- The passkey strings no longer used: `signin.username`, `signin.methods`,
  `signin.recoverLink`, `signin.errors.passkey*`, `signup.passkey`,
  `signup.webSubtitle`, `signup.createAccount`, `signup.commonsInstead`,
  `recover`, `emailCode.sentIfAccount`, `deleteAccount.passkey`,
  `accountSwitcher.useIdentityOnDevice`.

## 2.1.0

Signing in without a passkey: an email code or link, an optional password, an
optional authenticator app (TOTP), and sign-up with a confirmed email.

### Added

- `startEmailSignIn(identifier)`, `confirmEmailSignIn({ requestId,
  requestSecret, code })`, `collectEmailSignIn({ requestId, requestSecret })`
  and, for auth.oxy.so's link page, `approveEmailSignInLink(token)` —
  `POST /auth/signin/email/{start,confirm,collect,link}`. One email carries a
  6-digit code and a one-use link; the link approves only in the browser that
  asked (it proves the same shared device), and only the caller holding the
  `requestSecret` collects the session.
- `signInWithPassword({ identifier, password })` and
  `completeSecondFactor({ challengeId, code })` — `POST /auth/signin/password`
  and `/auth/signin/second-factor`. When the account has an authenticator every
  first factor resolves to `{ secondFactorRequired, challengeId, expiresAt }`
  (no session, no token planted) and the second factor to the session.
- `signUp({ username, email, emailTicket })` — `POST /auth/signup`, with the
  ticket `confirmEmailVerification` returns for a `signup` code.
- Every one of them attaches this client's device proof (`readDeviceProof`,
  ADR 0029 D2) unless `device` is passed (`null` opts out), and plants the
  access token of a session.
- `getSignInMethods()`, `requestReauthEmailCode()`, `setPassword({ newPassword,
  reauth, revokeOtherSessions? })`, `enrollTotp()`, `confirmTotp(code, reauth)`,
  `disableTotp(reauth)`, `regenerateTotpBackupCodes(reauth)` — the signed-in
  account's password and authenticator, each change confirmed by a fresh
  `reauth` proof (the current password or an emailed code, plus the
  authenticator's code once it is on).
- `SecondFactorRequiredError` (`challengeId`, `expiresAt`): thrown by
  `webauthnLoginVerify` and `webauthnRegisterVerify` (recovery) when the
  account has an authenticator — a passkey is a first factor too; finish with
  `completeSecondFactor`.
- `requestReauthEmailCode(action)` names the one change the code confirms.

### Deprecated

- `getAccountDeletionOptions`, `deleteAccountWithPasskey`,
  `getIdentityLinkAssertionOptions`, `completeIdentityLink` and adding a passkey
  to a signed-in account (`webauthnRegisterOptions`/`webauthnRegisterVerify`
  with a bearer): the API refuses them now (a stolen bearer could otherwise
  plant a passkey and use it). Use `deleteAccountWithEmailCode` and
  `completeIdentityLinkWithEmailCode`. They go with passkeys.
- `deleteAccountWithEmailCode(confirmText, reauth)` and
  `completeIdentityLinkWithEmailCode(linkId, reauth)`: deleting an account
  without a key and linking Commons, confirmed by an emailed code instead of a
  passkey.
## 2.0.0

Includes everything in 1.19.0.

### Removed

- **Breaking:** the `jwtSecret` option is removed from `auth()` and
  `serviceAuth()` (and so from `createOxyRateLimit`'s forwarded `auth` options).
  HS256 service tokens are refused: service tokens verify only as Ed25519
  (`alg: EdDSA` with a `kid`) against Oxy's published JWKS at
  `/.well-known/jwks.json`, and the algorithm is pinned, never read from the
  token. The `SERVICE_TOKEN_NOT_CONFIGURED` (403) refusal is gone with it; an
  HS256, `none` or other header is `INVALID_SERVICE_TOKEN` (401) without any
  JWKS fetch. Production has signed only EdDSA since 2026-09-17 (ADR 0012,
  #877). Peable passes `jwtSecret` to `serviceAuth()`/`auth()` today: it keeps
  verifying EdDSA tokens on core 1.x, and must drop the option when it moves to
  core 2.

## 1.19.0

One browser, one session: the browser bridge (ADR 0029 D2).

### Added

- `registerBrowserDevice()`, `requestDeviceJoinCode(request)` and
  `joinBrowserDevice(request)` — `POST /session/device/{register,join-code,join}`,
  bearer-less and validated against the contracts. auth.oxy.so's bridge page
  registers or proves the browser's device and hands an official app a one-use,
  PKCE-bound code; the app redeems it for its own holder credential.
- `setDeviceCredentialProvider(provider)` and `readDeviceProof()`: tell a client
  how to read the device credential it holds, and `claimSessionByToken`,
  `webauthnLoginVerify` and `webauthnRegisterVerify` (sign-up, recovery) send it
  as `device`, so the new session is created on that device. An explicit
  `device: null` opts out. Type `DeviceCredentialProvider`.

### Changed

- The in-session re-mint on the web KEEPS a device credential that answers
  `no_active_session` (it drops only the session fields) instead of clearing the
  store: a joined, signed-out app stays a holder of the browser's device and never
  needs the bridge again. `invalid_device_secret` still clears it.

## 1.18.0

Web accounts are a username, a passkey and a recovery email (ADR 0029 D3). The
web identity carrier is deleted: Commons is the one place a key lives.

### Added

- `startEmailVerification({ purpose: 'signup', email } | { purpose: 'recovery', identifier })`
  and `confirmEmailVerification(verificationId, code)`: a 6-digit code to a
  recovery email, and the one-use ticket it confirms into.
- `webauthnRegisterOptions({ username?, recoveryTicket? })` (was a bare
  `username`) and `webauthnRegisterVerify`'s `email`, `emailTicket` and
  `recoveryTicket`: a sign-up is created with its confirmed recovery email, and
  a recovery registers a new passkey for the account its ticket names.
- `getAccountDeletionOptions()` and `deleteAccountWithPasskey(confirmText, assertion)`:
  a passkey account is deleted with an assertion by one of its passkeys.
- Linking Commons to a passkey account from two devices:
  `createIdentityLink()`, `getIdentityLink(linkId)`,
  `getIdentityLinkAssertionOptions(linkId, challenge)`,
  `completeIdentityLink(linkId, assertion)`, `cancelIdentityLink(linkId)` for
  auth.oxy.so, and `signIdentityLink(linkId, challenge)` for Commons (signs the
  `link_identity` proof with this device's key, native only).
  `deriveIdentityLinkCode(linkId, publicKey)`: the 6-digit code both devices
  show.
- Locale keys in all 11 locales: `signup.username.*`, `signup.email.*`,
  `signup.passkey.*`, `signup.commonsInstead`, `emailCode.*`, `recover.*`
  (replaced), `deleteAccount.passkey.*`, `linkCommons.*`. `signup.webSubtitle` and
  `deleteAccount.handoff.elsewhereMessage` say what a web account is now.

### Removed

- The web identity carrier (`crypto/webIdentityCarrier.ts`): `sealWebIdentity`,
  `openWebIdentity`, `unlockWebIdentity`, `addWrap`, `removeWrap`,
  `markWrapVerified`, `unwrapDataKey`, `deriveKeyEncryptionKey`,
  `generateDataKey`, `generateWebIdentity`, `deriveIdentityFromMnemonic`,
  `deriveIdentityFromPrivateKey`, `deriveIdentityFromRecoveryMaterial`,
  `parseRecoveryMaterial`, `normalizeMnemonic`, `isUsablePrfOutput`,
  `wipeBytes`, `wipeOpenedIdentity`, `WEB_IDENTITY_PRF_INPUT`,
  `WEB_IDENTITY_PRF_OUTPUT_LENGTH`, `WebIdentityUnlockError` and their types.
- The move to Commons (`crypto/identityMove.ts`): `buildMoveQrPayload`,
  `parseMoveQrPayload`, `createMoveCommitment`, `verifyMoveCommitment`,
  `deriveMoveKey`, `deriveMoveSas`, `digestMoveCiphertext`,
  `generateMoveEphemeralKeyPair`, `sealIdentityForMove`, `openMovedIdentity`,
  `signMoveReceipt`, `verifyMoveReceipt`, `MoveReceiptClaims`.
- `checkEmailAvailability`: nothing says whether an email is an account's.
- The `accountMenu.identity` locale key.

## 1.16.0

No identity popups (ADR 0028 D1b).

### Added

- `buildOAuthAuthorizeUrl({ screen })` and `OxyAuthScreen` (`signin`, `signup`,
  `recover`): the IdP screen a person with no session there lands on, for an
  Oxy app that sends them to auth.oxy.so in the same tab.
- `signin.recoverLink` in all 11 locales.

### Removed

- `AccountDialogController.startPasskeyHubSignIn`, the `openPopup` and
  `authOrigin` options, and `PopupWindowHandle`: the account dialog never opens
  a window. What only auth.oxy.so can do happens there, in the same tab.
- The `'cancelled'` `SignInFailureReason`, which only a closed popup produced.

## 1.15.0

The web identity carrier is `auth.oxy.so`; `id.oxy.so` is gone (ADR 0028).

### Added

- `AUTH_WEB_ORIGIN` (`https://auth.oxy.so`): the IdP's origin, which is also
  the web identity carrier. `OXY_AUTHORIZE_URL` is built from it.
- `buildOxyPagesHeaders({ sensitive: true })` serves the whole holder policy:
  `base-uri` and `form-action 'none'`, `Referrer-Policy: no-referrer`, a
  `Permissions-Policy` allowing passkeys for the origin only with every other
  powerful feature off, and `Cross-Origin-Resource-Policy: same-origin`. Never
  COOP: the identity window reports back to its opener.

### Changed

- The account dialog's passkey window opens `<authOrigin>/continue?user_code=…`
  (was `id.oxy.so/continue?code=…`). The parameter is `user_code` because the
  IdP's own `OxyProvider` cold boot consumes a `?code=` as an OAuth return.

### Removed

- `IDENTITY_WEB_ORIGIN`; use `AUTH_WEB_ORIGIN`.
- The controller's `identityOrigin` option; it is `authOrigin`.

## 1.14.0

### Added

- `AccountDialogController.startInlineQr()`: the sign-in screen's embedded
  Commons QR — a request whose only route is the QR, started without leaving
  the current view. It runs no delivery selection (no push to a phone, no
  Commons opened): the screen starts it by itself, so nobody asked for either.
  Any sign-in the person then chooses supersedes it and withdraws its request;
  `retrySignIn()` repeats it.
- `SignInFlowState.inline`: `true` while the attempt is that embedded QR, so a
  host does not report its failures (an expired code is renewed, not news).
- Sign-in copy for the shared sign-in screen in all 11 locales:
  `signin.orContinueWith`, `signin.subtitleToApp`, `signin.noAccount`,
  `signin.createAccount`, `signin.qr.*`, `signin.methods.passkey`,
  `signin.terms.*`, `signin.chooser.subtitleToApp`,
  `signin.errors.{rateLimited,passkeyCancelled,passkeyFailed}`,
  `signup.webSubtitle`. `signin.title`/`subtitle`/`addAccountTitle` and
  `signin.username.placeholder` now read as auth.oxy.so always did.

### Removed

- The `hubBaseUrl` controller option, the deprecated alias of
  `identityOrigin` from when the passkey popup opened `auth.oxy.so/hub-passkey`.
  Nothing passed it; pass `identityOrigin`.
- 102 dictionary keys no surface reads any more, in every locale — the password,
  2FA and email sign-up copy, and the old account switcher's and sign-in
  entry's (`accountSwitcher.passkeyHint`, `continueWithPasskey`,
  `otherDeviceCommons`, `signin.or`, …).

## 1.13.0

### Added

- `verifyAccountEvent(token, { audience?, jwksUrl? })`: verifies an account
  event from Oxy — the body of an account-event webhook, or an entry of the
  pull feed — and returns `{ eventId, type: 'account.deleted', userId,
  username, occurredAt, retained, applicationId, issuedAt }`. The token is a
  Security Event Token (`typ: secevent+jwt`) signed with Oxy's Ed25519 service
  key and checked against the same public JWKS as service tokens; the audience
  defaults to the `appId` of the configured service credential. A service
  token is refused as an event and vice versa. `username` is the handle at
  deletion time, `null` when absent (including tokens that predate the field).
  Refusals throw `OxyAccountEventError` (OxyHQ/Mention#1169).
- `listAccountEvents({ after?, limit? })`: one page of the calling
  application's account events from `GET /account-events`, the reconciliation
  path behind the webhook.

## 1.12.1

### Fixed

- `getUsersByIds` sent an attested backend (ADR 0026: an ECS task with no key
  pair) down the anonymous user path, because it asked only whether a key pair
  was configured. Every chunk then went out with no bearer, was charged to the
  shared NAT address's per-IP budget and paid its 500ms slow-down penalty:
  measured from Mention's task, 520ms per chunk against 20ms with the service
  token, which put Mention's 1.5s author-hydration deadline out of reach on
  every cache miss. A host that can attest now takes the service path.

## 1.12.0

### Added

- `AccountDialogController.chooseContext(contextId)`: the one entry point for
  a chosen device-account row. Signed in it is a switch (`'current'` for the
  active row, else `activateContext`). Signed out it is "Continue as
  @handle": the same `signInWithOxy()` path as the "Continue with Oxy" button
  (silent through the shared identity, else the request), and when the silent
  mint lands on a different pair from the chosen row, that row is activated
  under the new bearer. Resolves a `ContextChoiceOutcome`.
- `AccountDialogSnapshot.hasSession`: whether this client holds a bearer. The
  device directory can keep listing a shared identity (Commons') after the app
  signed out, so hosts must not infer "signed in" from its size.

### Fixed

- Signed out on a device that still lists a shared identity, choosing that
  account signed nobody in: hosts treated the directory's "active" row as
  already signed in and closed the sheet (OxyHQ/oxy#1375 item 20).

## 1.11.0

Requires `@oxy.so/contracts` 1.5.0.

### Added

- Linked accounts mixin: `startLinkedAccount(network, options)`,
  `completeLinkedAccount(code)` (the `link_code` the callback hands
  `returnTo`; only the user who started the flow can complete it),
  `listLinkedAccounts()`, `revokeLinkedAccount(id)`, and the service read
  `getLinkedAccountsForUser(userId)` (privileged `linked-accounts:read`).
- `User.alsoKnownAs`, as `GET /profiles/username/:username` returns it.
- `Notification` gains `type`, `title`, `url`, `entityType` and `entityId`;
  `createNotification` accepts a `CreateOxyNotificationRequest`.
- `ServiceAssetMetadata.ownerUserId`, present only for Oxy's own
  (`tier: 'internal'`) applications.
- The identity device backup (OxyHQ/oxy#1388). `KeyManager.setDeviceBackupStore()`
  registers a store that keeps the identity outside the app's keystore (Commons
  registers Android Block Store). Every identity write refreshes it, the
  verified recovery phrase rides along, every `deleteIdentity` clears it, and
  `KeyManager.ensureDeviceBackup()` backfills or repairs it. Type:
  `IdentityDeviceBackupStore`.
- `attemptIdentityRecovery` gains a third rung, `device-backup`, the only copy
  that survives a wipe of the shared-UID Android Keystore. With a store
  registered it also restores an `absent` identity (the app's own data was
  cleared) instead of reporting `not-lost`. Without a store nothing changes.

## 1.10.0

### Fixed

- A sign-out outranks a token refresh already in flight. `OxyServices.clearTokens()`
  now ends the local session (`HttpService.endSession()`): a re-mint that started
  before it — the device-secret arm, the native shared-keychain arm, or the
  handler's own plant — plants nothing, and the native shared-keychain arm does
  not run again until a token is planted. Before, a refresh that outlived the
  sign-out put the bearer back, and on native a 401 after sign-out re-signed the
  user in with the shared keychain. The device-secret arm still persists the
  rotated secret when the store kept the credential it presented, never refills a
  store the sign-out cleared, and still mints later from a credential the store
  holds (a sign-in made in another tab).

### Added

- `HttpService.endSession()`, `HttpService.getSessionEpoch()` and
  `HttpService.hasSessionEnded()`.
- `DeviceSecretMintOutcome` `session-ended`: the mint succeeded after the session
  was ended, and nothing was planted.

## 1.9.1

### Fixed

- A refresh that returns the SAME still-valid access token (the device mint
  hands back the stored token until it expires) no longer counts as a reason
  to ask again. The request-time preflight sends that token until `exp`, and
  the proactive scheduler waits until just past `exp`
  (`REMINT_AFTER_EXPIRY_MS`) instead of re-minting at its 1s floor. Before,
  every token's last minute cost ~30 mints, tripped the 30/min limit, and the
  429 cooldown outlived the token, so the next request 401'd and the app signed
  out (OxyHQ/Mention#1140). New: `HttpService.isAwaitingCurrentTokenExpiry()`.
- The scheduler no longer re-arms when the same token is planted again.

## 1.9.0

Requires `@oxy.so/protocol` 1.1.1. Includes the crypto-polyfill ordering fix
from #1377 (1.8.1).

### Added

- `AccountDialogController.back()` and `AccountDialogSnapshot.backView`: the
  controller owns where the account dialog's Back leads. `signup` and `qr`
  return to the sign-in entry (`'add'` when somebody is signed in, `'signin'`
  when nobody is), `add` returns to the account menu, and the first view
  reports `backView: null` so the host closes instead. Leaving an active
  request withdraws it.

### Fixed

- The account dialog never shows the `'accounts'` view (the signed-in account
  menu) without a session: `setView('accounts')`, a fresh controller and the
  signed-out edge all resolve to `'signin'`. Signed out, Back from "Create your
  account" used to open the menu, "Sign out" included, for nobody
  (OxyHQ/oxy#1375).
- `DeviceLinkedSession.deviceName` is optional: `GET
  /session/device/sessions/:sessionId` never sends it, and a required type let
  Services render "undefined (This device)".
- i18n: `accounts.manage.switch.countOne` ("1 account", not "1 accounts") and
  `manageAccount.sessions.otherSession` (en-US, es-ES).

## 1.8.0

Requires `@oxy.so/contracts` 1.4.0.

### Added

- `OxyResponsesRequest.reasoning` (`{ effort: 'low' | 'medium' | 'high' }`),
  forwarded to `POST /v1/responses`. The edge refuses an effort the resolved
  model does not list with `invalid_request`.
- `listModels()` / `getModel()` entries now carry
  `capabilities.reasoningEfforts` and, when a provider reported one,
  `releasedAt` (both from `@oxy.so/contracts` 1.4.0).

## 1.7.4

### Fixed

- The auth mixin loads the ADR 0026 workload-identity module through the
  package-private `#workload-identity` import (declared in the `dist/esm` and
  `dist/cjs` scope `package.json` files) instead of a self-reference to the
  `./internal/workload-identity` export, which is removed. A self-reference
  resolves only where `@oxy.so/core` is reachable through `node_modules`, so
  every Vite build inside this workspace failed on 1.7.3's `dist`. Published
  consumers of 1.7.3 were unaffected. `test:package` asserts the resolution
  per condition for both module formats.

## 1.7.3

### Fixed

- Native and browser bundles no longer reach `node:crypto`: the workload
  identity module is routed by package conditions to an inert client
  implementation that can never attest or request a token; only Node hosts get
  the signer.

## 1.5.1

Maintenance release: 1.5.0's `onRefusal` made reachable.

### Fixed

- `onRefusal` is declared on the `OxyServices` interface consumers see, not only
  on the mixin. `src/OxyServices.ts` re-declares `auth()` / `serviceAuth()` by
  hand and that hand-written list is what the published `.d.ts` carries, so a
  host passing the option 1.5.0 advertised got
  `TS2345 … has no properties in common with`.
  `src/__tests__/publicInterfaceParity.test.ts` compares the two declarations.

## 1.5.0

Maintenance release: `1.4.0` plus auth-refusal observability only. It
deliberately excludes the unreleased, breaking identity changes on `main`
(#1302), which ship in the next major.

### Added

- Auth refusals are observable to the host: `auth()` records
  `req.oxyAuthRefusal` (`{ code, stage, reason, status, optional }`), logs one
  `warn` per refusal with a stable code, and accepts an `onRefusal` observer.
  Read it with `getOxyAuthRefusal(req)` from `@oxy.so/core/server`, which also
  names the refusal in the log beside `requireOxyAuth`'s generic 401. Response
  bodies are unchanged, no reason reaches a client, and a credential-free
  request is not a refusal. Additive.

## 1.4.0

Maintenance release cut from the `1.3.1` release commit (`f435259d`) plus the
present-requester assertion work only. It deliberately excludes the unreleased,
breaking identity changes on `main` (#1302), which ship in the next major.

### Added

- Present-requester assertions (ADR 0025): `OxyServices.mintRequesterAssertion`
  lets a pinned first-party product backend trade a signed-in person's live
  session for a one-use, 120-second `OXY-REQUESTER+JWT`, and
  `OxyServices.introspectRequesterAssertion` lets its audience consume it.
  `@oxy.so/core/server` adds `createOxyRequesterAssertionAuth` (mount after
  `createOxyAuthMiddleware`; sets `req.userId` and `req.oxyRequester` only after
  local JWKS verification, presenter binding and live introspection),
  `signOxyRequesterAssertion`, `verifyOxyRequesterAssertion` and
  `createOxyJwksKeyResolver`. Additive.

## Unreleased

### Added

- Identity roots (ADR 0024): `signIdentityProof` / `digestIdentityPayload` sign
  the one payload-bound, one-use v2 root proof; web identity envelopes gain
  version 2 (12–24-word phrases or a raw private key, RP-bound wraps, holder
  `verifiedAt`) alongside `parseRecoveryMaterial`,
  `deriveIdentityFromPrivateKey`, `deriveIdentityFromRecoveryMaterial`,
  `markWrapVerified`, `isUsablePrfOutput` and `wipeOpenedIdentity`.
- `getIdentityRootStatus()` reads the account's root readiness (root linked, web
  holder passkeys, phrase saved, recovery verified) without anything that opens
  the root. `webauthnRegisterVerify` accepts the sign-up `identity` enrollment.

- Identity transfer (ADR 0024 D6): `createMoveCommitment`,
  `verifyMoveCommitment`, `deriveMoveSas({ moveId, initiatorEphemeralPublicKey,
  responderEphemeralPublicKey, initiatorCommitment })`, `digestMoveCiphertext`,
  `signMoveReceipt(sign, claims)`, `verifyMoveReceipt(claims, signature)`. The
  initiator commits to its ephemeral key before the responder joins, so an active
  relay cannot grind substituted keys into matching codes; the receipt binds the
  move, root, both keys and the relayed ciphertext. 12–24-word phrases move.

### Changed

- `OpenedWebIdentity` is now a union of `OpenedMnemonicIdentity` (`kind:
  'mnemonic'`) and `OpenedRawKeyIdentity` (`kind: 'raw-key'`, `mnemonic: null`).
  `openMovedIdentity` returns `OpenedMnemonicIdentity`.
- **Breaking:** web identity envelopes have one scheme. `sealWebIdentity` and
  `addWrap` require the wrap's `rpId`; there is no version-1 envelope.

### Removed

- **Breaking:** `linkIdentityKey`, `unlinkAuthMethod` (the API links a root first
  time only through the holder flow and never unlinks one).
- **Breaking:** the `deviceTransfer` mixin (`/device-transfer*` is gone from the
  API; it had no caller), the version-1 transfer (`deriveMoveSas(moveId, a, b)`,
  `signMoveAction`, `IDENTITY_MOVE_ACTIONS`, timestamped receipts) and the `V2`
  suffixed names, which are now the only ones.

- Native agency-authority methods for catalog discovery, resource-scoped agent
  grants, account autonomy policies, execution-authority revocation, and the
  correlated audit trail used by Oxy Settings.
- Resource-bound external MCP connections can now be listed and revoked without
  exposing access or refresh tokens to clients.

## 1.5.1

Published 2026-09-18 from the maintenance line (tag `@oxy.so/core@1.5.1`: the
1.5.0 release commit plus the interface declaration it was missing). Everything
under "Unreleased" above it did NOT ship; the breaking identity work makes the
next release from `main` a major.

### Fixed

- `onRefusal` is declared on the `OxyServices` interface consumers see, not only
  on the mixin. `src/OxyServices.ts` re-declares `auth()` / `serviceAuth()` by
  hand and that hand-written list is what the published `.d.ts` carries, so a
  host passing the option 1.5.0 advertised got
  `TS2345 … has no properties in common with`.
  `src/__tests__/publicInterfaceParity.test.ts` compares the two declarations.

## 1.5.0

Published 2026-09-18 from the maintenance line (tag `@oxy.so/core@1.5.0`).

### Added

- Auth refusals are observable to the host: `auth()` records
  `req.oxyAuthRefusal` (`{ code, stage, reason, status, optional }`), logs one
  `warn` per refusal with a stable code, and accepts an `onRefusal` observer.
  Read it with `getOxyAuthRefusal(req)` from `@oxy.so/core/server`, which also
  names the refusal in the log beside `requireOxyAuth`'s generic 401. Response
  bodies are unchanged and a credential-free request is not a refusal. (Passing
  `onRefusal` needs 1.5.1 — see above.)

## 1.4.0

Published 2026-09-17 from the maintenance line (tag `@oxy.so/core@1.4.0`: the
1.3.1 release commit plus ADR 0025 only). Everything under "Unreleased" above
it did NOT ship in 1.4.0; the breaking identity work makes the next release
from `main` a major.

### Added

- Present-requester assertions (ADR 0025): `OxyServices.mintRequesterAssertion`
  lets a pinned first-party product backend trade a signed-in person's live
  session for a one-use, 120-second `OXY-REQUESTER+JWT`, and
  `OxyServices.introspectRequesterAssertion` lets its audience consume it.
  `@oxy.so/core/server` adds `createOxyRequesterAssertionAuth` (mount after
  `createOxyAuthMiddleware`; sets `req.userId` and `req.oxyRequester` only after
  local JWKS verification, presenter binding and live introspection),
  `signOxyRequesterAssertion`, `verifyOxyRequesterAssertion` and
  `createOxyJwksKeyResolver`. Additive.

## 23.2.0

### Added

- `OxyResponsesRequest.routingProfileId` lets trusted product integrations name
  an exact opaque Oxy routing-profile primary key. The client serializes the ID
  byte-for-byte; Oxy resolves it before constructing the stable Kaana envelope.
  Existing `model` and public `routingProfile` slug selectors remain compatible.

## 23.0.1

### Added

- Ed25519 capability-ticket issue and verification helpers with key ids,
  strict audience/resource binding and per-action limit enforcement.

### Security: `oxy.auth()` authenticated forged tokens as any account

**Every backend mounting `oxy.auth()` could be authenticated as any user by an
unauthenticated attacker.** Upgrade as soon as a version carrying this ships.

`oxy.auth()` decodes the bearer JWT with `jwtDecode`, which does not verify a
signature — by design, since third-party backends do not hold the Oxy signing
secret. Two claims were nevertheless trusted:

1. **A token carrying no `sessionId` was accepted on its claims alone.** The
   middleware skipped the network entirely and set `req.userId` straight from
   the token's `userId`. Forging a JWT with a victim's id, a future `exp` and a
   garbage signature was enough. Victim ids are public — `GET
   /profiles/username/:handle` returns one without authentication.

2. **On the session path, the identity came from the token, not the session.**
   `GET /session/validate/:sessionId` is unauthenticated and returns whoever
   owns the session id it is handed; it does not bind the bearer token. A caller
   holding any live session id — their own, for instance — could pair it with a
   forged `userId` claim and be trusted as that user.

Both are closed. A user token must now carry a `sessionId`, that session is
validated server-side, and `req.userId` is taken from the validated session and
must match the token's claim.

`authSocket()` already required a session and already cross-checked the claimed
user, and is unaffected. Service tokens are unaffected: they are HMAC-verified
with `aud` / `iss` / `type` checked, and that path is unchanged.

#### New refusals

| Code | When |
| --- | --- |
| `SESSION_REQUIRED` | A user token carries no usable `sessionId`. |
| `SESSION_USER_MISMATCH` | The token's `userId` is not the user the validated session belongs to. |

`INVALID_SESSION` additionally now covers a validation that returns no user, or
a user with no usable id.

Under `optional: true` all of these resolve to anonymous (`req.userId = null`)
rather than to the claimed user.

#### Compatibility

Every user access token the Oxy API issues already carries a `sessionId`, so no
legitimate caller is affected. Anything that relied on a session-less user token
resolving to an identity was relying on the vulnerability.

### Fixed

- `oxy.rateLimit()` no longer erases an identity that a preceding middleware
  resolved. It resolves the session through `createOptionalOxyAuth`, which skips
  when a user is already present, instead of `oxy.auth({ optional: true })`,
  which writes `req.userId = null` on every request it cannot authenticate — a
  mutation of the shared `req` that was visible to every handler downstream of
  the limiter, not just to the bucket calculation.

- A cursor-paginated page now survives the response unwrap. `{ data, …,
  nextCursor }` was reduced to `data` — the convenience unwrap preserved only the
  offset-paginated `{ data, pagination }` envelope and silently discarded every
  other sibling key — so a caller received a bare array, read `undefined` for its
  next cursor, and pagination was dead past the first page with nothing at the
  call site to show it. Measured on `GET /accounts/:id/audit` and `GET
  /accounts/:id/billing/audit`. The rule is deliberately narrow: `data` beside
  `pagination` or `nextCursor` is a page and travels whole; `{ data, count }`,
  `{ data, source }` and the other sibling shapes still unwrap, because a dozen
  Console call sites type those as the bare payload. Linked clients get the fix
  too — they are `HttpService` instances.

## 20.0.0

### Licence: AGPL-3.0-only becomes Apache-2.0

**Breaking for anyone who tracks the licence, and for nobody else.**
`@oxy.so/core` is now Apache-2.0. The code, the API surface and the behaviour are
unchanged in this release. It exists to carry the licence change.

This is a widening. Every right the AGPL granted you, Apache-2.0 grants too,
and Apache-2.0 additionally drops the network copyleft and adds an express
patent grant. Nobody has to do anything, and no existing use of this package
becomes non-compliant.

Versions published before this one keep the licence they were published under,
permanently. `19.1.2` stays AGPL-3.0-only for anyone who already has it. A licence
change binds future versions only.

The major is bumped rather than the change being slipped into a patch, so that
nobody on `^19.0.0` is moved to a new licence by a routine install. That is
exactly what happened at `12.5.4`, and it is not happening again.

### Added

- A `NOTICE` file, which Apache-2.0 section 4(d) requires downstream
  redistributors to reproduce, and a verbatim `LICENSE`.

## 17.0.2

### Fixes `17.0.0`, which could not be imported at all

`17.0.0` shipped `@oxy.so/core/server/userInvalidation`, which imports
`OXY_USER_INVALIDATION_CHANNEL`, `isPublishedOxyUserChangeReason` and
`oxyUserInvalidationEventSchema` from `@oxy.so/contracts` — but it pinned
`@oxy.so/contracts@^0.20.0`, and `0.20.0` exports none of them. A clean install of
`17.0.0` therefore failed on any import of `@oxy.so/core/server`:

```
The requested module '@oxy.so/contracts' does not provide an export named
'OXY_USER_INVALIDATION_CHANNEL'
```

That subpath carries `createOxyAuthMiddleware`, `safeFetch`, `createOxyCors` and
`verifySecret`, so a backend on `17.0.0` did not boot. `17.0.2` pins
`@oxy.so/contracts@^0.21.0`, which is the version that actually exports the symbols.
`17.0.0` is deprecated; no consumer had bumped to it. (`17.0.1` was versioned on
`main` but never published, so `17.0.2` is the first release carrying its changes.)

Nothing else changed. `17.0.1`'s wider cache sweep and `17.0.0`'s helpers are
unmodified — this release exists solely to correct the dependency range.

## 17.0.1

### `@oxy.so/core/server` — cross-service identity cache eviction

`evictOxyIdentityCache` now sweeps the same session-bound and `/users/me` prefixes
the user mixin clears after a local profile write, plus `GET:/auth/lookup/` (login-flow
lookup cache). Without these, a cross-service invalidation left stale identity in
session-scoped caches for up to five minutes.

New exports from `@oxy.so/core/server` (shipped in `17.0.0`, documented here):
`publishOxyUserInvalidation`, `createOxyUserInvalidationHandler`, `evictOxyIdentityCache`.

## 17.0.0

Shipped the invalidation publish/consume helpers on `@oxy.so/core/server` for Oxy backends
that cache identity via `OxyServices`. See `packages/core/src/server/userInvalidation.ts`.

## 16.1.0

### Display-name policy — separators admitted, swastika ideographs denied

`isValidDisplayName` / `cleanDisplayName` now admit four punctuation separators that
join real names (`·`, `־`, `་`, `・`) when flanked by letters, and reject the two
swastika ideographs (`卍`, `卐`) that slipped through the letter-only allowlist.

**Minor rather than patch:** the same input can return a different verdict than
`16.0.0` (e.g. `Codeur·euses` is now valid). No API surface changed beyond
`DISPLAY_NAME_INVALID_MESSAGE` (new export for shared client/server copy).

## 16.0.0

### BREAKING — `getServiceAssetMetadataByIds` fails closed by default

Failed chunks now throw `ServiceAssetMetadataError` instead of being swallowed.
A throttled or errored bulk lookup is no longer indistinguishable from “these ids
do not exist”. Pass `{ partial: true }` to keep the previous swallow behaviour as
an explicit opt-in.

### BREAKING — `express-rate-limit` peer range is `^8.0.0`

`server/rateLimit.ts` passes `validate: { keyGeneratorIpFallback: false }`, which
requires v8. The peer previously admitted v7, so nested installs could shadow the
root v8 devDependency and fail `tsc`.

## 15.0.0

### BREAKING — the reputation types moved to `@oxy.so/contracts`

`@oxy.so/core` no longer exports **any** reputation type, nor
`isFullReputationBalance`. The whole family now lives in `@oxy.so/contracts`
(`>= 0.20.0`), which the API's serializers are annotated and validated against —
so a server-side change to the wire shape fails the build instead of silently
diverging from the SDK type, which is what produced the view-split bug below.

**Migration:** change the import source, nothing else. The type names and their
meanings are unchanged.

```diff
-import type { ReputationBalance, TrustTier } from '@oxy.so/core';
-import { isFullReputationBalance } from '@oxy.so/core';
+import type { ReputationBalance, TrustTier } from '@oxy.so/contracts';
+import { isFullReputationBalance } from '@oxy.so/contracts';
```

Affected: `ReputationCategory`, `TrustTier`, `ReputationTransactionStatus`,
`ReputationTargetEntityType`, `ReputationDisputeStatus`,
`ReputationInfluenceContext`, `ReputationTransaction`,
`ReputationBalanceBreakdown`, `ReputationInfluence`, `ReputationReliability`,
`ReputationBalanceSummary`, `ReputationBalance`, `ReputationBalanceView`,
`ReputationDispute`, `ReputationRule`, `ReputationLeaderboardEntry`,
`ReputationInfluenceResult`, `ReverseReputationTransactionResult`,
`AwardReputationInput`, `CreateReputationDisputeInput`,
`ResolveReputationDisputeInput`, `UpsertReputationRuleInput`,
`ReverseReputationTransactionInput`, and `isFullReputationBalance`.

**One shape changed as well.** `ReputationLeaderboardEntry.user` was
`Pick<User, …> & Partial<User>`; it is now the pinned
**`ReputationLeaderboardUser`** (`id`, `username`, `name`, `avatar?`,
`publicKey?`). The API was emitting the raw `_id` on that object, so `user.id`
was `undefined` for every leaderboard row — it now really is the user id.

### BREAKING — reputation balance view split

`GET /reputation/:userId/balance` has always served two shapes (subject/staff vs
public), but the SDK type still declared the full `ReputationBalance` for every
caller. That let `balance.reliability.*` type-check on a stranger's balance and
throw at runtime.

- **`getReputationBalance(userId)`** now returns **`ReputationBalanceView`**
  (`ReputationBalance | ReputationBalanceSummary`). Only `userId`, `total`, and
  `trustTier` are reachable without narrowing.
- **`getMyReputationBalance()`** — new ergonomic path for the signed-in user's
  own balance; returns **`ReputationBalance`** directly and throws
  `OxyAuthenticationError` when the server answers with the public view (absent
  or lapsed token).
- **`isFullReputationBalance(balance)`** — type guard to narrow
  `ReputationBalanceView` to `ReputationBalance`.
- New types: **`ReputationBalanceSummary`**, **`ReputationBalanceView`**.

**Migration:** for your own balance, call `getMyReputationBalance()`. For a
third party's `total` / `trustTier`, keep `getReputationBalance(userId)`. For
private fields on an arbitrary id (subject or staff only), narrow with
`isFullReputationBalance()` before reading `breakdown`, `influence`, or
`reliability`.

## 14.0.0

Same content as 13.2.0, republished under a correct major. See the 13.2.0 entry
below for what actually changed — everything there applies here.

`13.2.0` is **deprecated on npm** and points at this version.

## 13.2.0 — DEPRECATED (shipped a breaking change under a MINOR)

> **Read this if you consume `@oxy.so/core` directly.** 13.2.0 contains a
> **runtime-breaking change to a publicly exported function** and was published
> as a MINOR, so a `^13.0.0` range could pick it up silently. It has since been
> deprecated, and npm now resolves `^13.0.0` to `13.0.0` rather than `13.2.0`;
> installing `13.2.0` explicitly still works but warns. The identical content is
> available as **14.0.0** under the correct major — prefer `^14.0.0`.

### BREAKING — `buildPaginationParams` return type

`buildPaginationParams(params)` now returns a plain **`Record<string, string>`**.
It previously returned a **`URLSearchParams`**.

**You are affected if** you call `URLSearchParams` methods on the result —
`.toString()`, `.get()`, `.append()`, `.set()`, `.has()`, `.entries()`,
`.forEach()`, or iterate it with `for...of`. Those now throw a `TypeError`,
because a plain object has none of them. This is a runtime failure, not a
compile error, so TypeScript will not necessarily catch it for you.

**Migration:** use `buildSearchParams(params)`, which is unchanged and still
returns a `URLSearchParams`.

```ts
// before
const qs = buildPaginationParams({ limit: 20 }).toString();
// after
const qs = buildSearchParams({ limit: 20 }).toString();
```

**You are NOT affected if** you passed the result to `makeRequest` /
`HttpService` — the overwhelmingly common use, and the one this change exists to
repair. That path was already broken; see below.

### Fixed — follow-graph pagination was silently ignored, and every page shared one cache entry

`buildPaginationParams` returned a `URLSearchParams`, which was then handed to
`makeRequest` as a GET's `params`. `HttpService` inspects that object with
`Object.keys(...)` in two places — `buildURL`, to decide whether to append a
query string, and `generateBaseCacheKey`, to build the request's cache key — and
`Object.keys(new URLSearchParams({ limit: '20' }))` is `[]`, because a
`URLSearchParams` exposes its entries through iterator methods rather than own
enumerable properties. Both guards therefore saw an empty object.

Two consequences, both silent at the call site:

- **No query string was ever sent.** `getUserFollowers`, `getUserFollowing`,
  `getUserMutuals`, `getMutualUserIds` and `getFollowsOfFollowsIds` all returned
  the server's default page no matter what `limit`/`offset` the caller passed.
- **Every page collapsed onto ONE cache key**, so a request for page 2 was served
  page 1's cached body without a network call.

```
before  GET /users/abc/followers
        cache key  GET:/users/abc/followers
after   GET /users/abc/followers?limit=20&offset=40
        cache key  GET:/users/abc/followers:{"limit":"20","offset":"40"}
```

`buildSearchParams` and `buildUrl` are unchanged in behaviour (their parameter
types were widened to a generic, which is strictly more permissive).

### Fixed — follow/unfollow did not invalidate the follower/following lists

`followUser`, `unfollowUser`, `followUsers` and `unfollowUsers` cleared
`follow-status`, `/users/:id`, the profile caches and `/users/me/graph`, but
never `/users/:id/followers`, `/users/:id/mutuals`, or the viewer's own
`/users/:id/following`. With the cache key fixed above, those lists became
properly content-addressed, so stale variants would have multiplied instead of
collapsing onto one entry.

All four mutation paths now funnel through a single
`invalidateFollowGraphCaches` helper, which clears the lists **by prefix** — one
logical list spans many keys (one per `limit`/`offset`/`sort` combination), so an
exact-key clear would only bust whichever page happened to be read last.

### Added — `sort` on the follow-graph reads

`getUserFollowers`, `getUserFollowing` and `getUserMutuals` accept
`sort?: 'recent' | 'oldest'` via the new `FollowGraphParams` type. Omitted leaves
the server default (`recent`). The shared `PaginationParams` is deliberately
unchanged — many endpoints have no `sort`.

New exports: `buildQueryParams`, and the types `FollowGraphSort` /
`FollowGraphParams`.
