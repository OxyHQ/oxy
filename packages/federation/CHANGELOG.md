# Changelog: `@oxy.so/federation`

## 3.5.1

- `blueskyUsernameFromHandle` lowercases the handle before it strips `.bsky.social`.
  A Bluesky handle is a case-insensitive DNS name and a username is lowercase (ADR 0074),
  so `Alice.BSKY.Social` is `alice`, the same account the atproto connector holds, and no
  longer keeps its suffix or its capitals. Already-lowercase handles are unchanged.

## 3.5.0

- `webOrigin` on `createLocalActorBuilder` and `createWebfingerRouter`: the origin
  of the pages people open, when an app serves them on another host than its
  federation domain. It moves the actor document's `url` and the WebFinger
  `profile-page` link, never an id, `subject` or inbox. Omitted, both stay on
  `https://<domain>`. Note the actor builder's caveat: Mastodon and Misskey do
  not accept an actor `url` on another host than its id.

## 3.4.1

- A page request (no ActivityPub `Accept`) for the instance actor,
  `/ap/users/instance`, is redirected to the home page, the `url` its document
  advertises. It used to go to `/@instance`, a page no app has, so the chain
  ended in a 404, and Mastodon's `tootctl accounts cull` (a `HEAD` of each actor
  id, following redirects) deleted its copy of the instance actor. Every other
  actor, and every ActivityPub request, is unchanged.

## 3.4.0

A durable follow change now leaves the follow row and the delivery queue in
step.

- `sendFollow(..., { durable: true })` rejects when the Follow cannot be queued,
  with the follow row as it was. It used to write the pending row first, resolve
  although an inbox the safety check refused had queued nothing, and leave the row
  behind when both queues failed. A new follow's row is still written before
  queueing, so its Accept always finds it, and is removed if nothing is queued; an
  existing row is rewritten only after queueing. `findOutbound` is now also read
  here.
- `sendUndoFollow(..., { durable: true })` hands the `Undo(Follow)` to the
  delivery queue before removing the follow row, resolving the actor's inbox
  first, so an interrupted process no longer loses the unfollow. It rejects, with
  the row untouched, when the Undo cannot be queued (not authorized, no inbox, an
  inbox the safety check refuses, or neither queue taking it). A blocked domain
  still removes the row and sends nothing. Each durable Undo has its own activity
  id, so a queue that dedupes by activity id never drops a later one.

Without the option nothing changes. A durable Follow keeps one activity id per
pair, as before: an app whose queue dedupes by activity id decides whether a
repeated Follow replaces the job it still holds.

## 3.3.0

Hardening of inbound federation. Nothing changes until an app opts in.

- `verifyHttpSignature({ signaturePolicy })`, and the actor router's
  `inbound.signaturePolicy`: a minimum an inbound signature must cover:
  `(request-target)`, `host`, a time anchor (`date`, or `(created)` with
  `hs2019`) and, on a request with a body, `digest`, within a clock skew of at
  most 10 minutes; optionally only the `expectedHosts` the app answers for.
  `mode: 'report'` (the default) gives the same verdicts as no policy and
  reports each evaluated request, with the sender's software and host, through
  `onEvaluation`; `mode: 'enforce'` refuses a request short of the minimum
  before its key is fetched. `VerifyHttpResult.violations` is present when a
  policy was given.
- `createPublicKeyReader` (`./node`): a signer's public key for verification
  only. It establishes that the actor owns the keyId from documents the
  keyId's own origin serves, reads no stored actor, stores nothing and
  resolves no identity, reads through the app's signed fetch within a size cap
  and a deadline, and remembers results in the app's `PublicKeyCache` (default
  in-process).

## 3.2.2

- A keyId that is not a fragment of its actor resolves to the actor that owns
  it. GoToSocial signs with `<actor>/main-key`, a document of its own; the
  resolver took it for the actor, so every GoToSocial activity was refused
  (OxyHQ/oxy#2366). The key document is now read for its owner (`publicKey.owner`,
  or `owner` on a bare key), the owner must be on the keyId's origin, and the key
  is used only when the owner's actor publishes it as its `publicKey.id`; the
  PEM is always the owner's. Fragment keyIds (Mastodon, Misskey, Pleroma,
  PeerTube, Lemmy, Threads) are read as before, with no extra fetch. Owners are
  remembered for an hour, failures for a minute, and concurrent lookups of one
  keyId share one fetch.
- `FederatedActorRecordBase` gains the optional `publicKeyId`.

## 3.2.1

- Admits `@oxy.so/contracts` 7.

## 3.2.0

- `@oxy.so/federation/network`: the network vocabulary (`FEDERATION_NETWORKS`)
  and the network-identity rules (`parseUpstreamProfileUrl`,
  `federatedUsernameFromUpstreamUrl`, …) from an entry that imports nothing from
  Node. The root also exports HTTP signatures (`node:crypto`), so a web or React
  Native bundle could not use these rules; it now imports them from here, and the
  server and the client read one declaration. The root still exports all of it.

## 3.1.0

- `sendFollow(…, { durable: true })` hands the Follow to the delivery queue
  before it resolves: the actor's inbox is resolved first (fetched when not
  cached; it throws when there is none), and the job is queued, so a caller that
  exits right after — a one-shot script — never loses the Follow. Without the
  option nothing changes: the request never waits on the remote, and delivery
  runs in the background.

## 3.0.0

A remote profile is fetched once per sync. Oxy's `/federation/identities/resolve`
fetches and verifies the source and now returns the document it verified, so an
app reads the actor from that answer instead of fetching it a second time. The
connector contract loses the identity members nothing called.

### Breaking

- `NetworkConnector` no longer has `resolve`, `mapIdentity` or `receive`, and
  `ReceiveContext` is gone. Identity belongs to Oxy (`/federation/identities/resolve`);
  inbound activities reach the protocol's own inbox handler. Delete the methods
  from your connectors.

### Added

- `ActorResolverConfig.fetchActorDocument`: where actor documents come from
  (default: the signed GET). Its `source` result is handed to
  `FederatedActorStore.upsertActor(uri, update, source)`, so the store reuses
  what the fetcher learned (Oxy's verified identity) instead of asking again.
  The resolver and store are generic over that `TSource`.
- `createSignedFetcher`: `createSignedFetch` that also answers with the URL the
  response came from after redirects (`SignedFetchResult.finalUrl`).
- `SignedFetchLogger` lines carry a `{ status, url }` detail, so a sink can log
  the URL in its own redacted form.
- `readBoundedResponseText` / `readBoundedResponseJson` (and the body error
  classes): the one bounded, deadlined `Response` body reader, exported.

### Fixed

- A signed fetch releases the body of every redirect hop and of a 5xx answer
  it retries unsigned.

## 2.17.0

A field a server sends in a different, equally valid JSON-LD shape is read
instead of silently dropped. JSON-LD compaction turns a one-element array into
the value itself (GoToSocial sends a single `tag`, `attachment` or
`alsoKnownAs`), a reference may be a `Link` naming its target by `href`, an icon
may be a list of images (PeerTube 6+) or an `Image` whose `url` is a `Link`, a
media type may carry its parameters in any spelling, and a date may use any ISO
8601 offset spelling (`+0000`, `+00`). Readers that assumed one shape lost the
others with no log line: an actor's only alias (so a Move was refused), its only
profile field, an icon list.

### Added

- `apList(value)`: a one-or-many property as a list.
- `apIriList(value)`: every IRI a one-or-many reference property names.
- `apImageUrl(value)`: the first http(s) URL of an `icon` / `image` value, in
  every shape.
- `apMediaTypeBase(value)` and `isActivityPubMediaType(value)`: compare a media
  type by its base, whatever its parameters.
- `apDate(value)`: a date in any ISO 8601 offset spelling, without relying on
  the engine's own `Date` parser; `undefined` when it names none.

### Changed

- `apIri(value)` also reads a `Link`'s `href` when the object has no `id`.
- `ActorResolverConfig.firstStringUrl` is optional and defaults to `apImageUrl`.

### Fixed

- `createActorResolver` reads `alsoKnownAs` and the profile-field `attachment`
  as one value or a list, and parses `published` / `verifiedAt` with `apDate`,
  so an unparseable date is absent instead of an invalid `Date`.
- `readProxyDeclarations` reads a single `proxyOf` declaration.
- The inbox router and the inbound dispatcher read references through `apIri`.

## 2.16.0

An actor that embeds a collection or endpoint instead of linking it keeps it.
JSON-LD lets a server send `"followers": { "id": "…/followers", "totalItems": 9 }`
where Mastodon sends the IRI string; the resolver read only the string, so such
an actor was stored with no followers URL (and its followers-only posts could
not be told from direct messages), no outbox, featured collection or shared inbox.

### Added

- `apIri(value)`: the IRI a JSON-LD node reference names, the string itself or
  an embedded object's `id`.

### Fixed

- `createActorResolver` reads `inbox`, `outbox`, `followers`, `following`,
  `featured`, `featuredTags`, `endpoints.sharedInbox` and `movedTo` through
  `apIri`, and counts an embedded collection by fetching its `id`.

## 2.15.0

A signed fetch can sign as a given actor instead of the instance, so an app can
read a followers-only or direct object the way its local follower or recipient
would see it (Mastodon serves those only to an actor it authorizes).

### Added

- `SignedFetchInit` (exported from `@oxy.so/federation/node`): `RequestInit`
  plus an optional `keyId`. `signedFetch(url, accept, { keyId })` signs the
  request and every re-signed redirect hop with that key instead of
  `getInstanceKeyId()`; the injected signer must hold it.

### Changed

- An actor-signed request is never retried unsigned: its response, whatever the
  status, is returned as-is. Instance-signed requests keep the unsigned retry on
  a 5xx, and none is retried unsigned on a 401/403.

## 2.14.0

An `Add` or `Remove` reaches the app instead of being dropped, so a Mastodon
pin or unpin (the status added to or removed from the actor's `featured`
collection) can be applied as it happens.

### Changed

- `createInboundDispatcher` hands `Add` and `Remove` to `onContentActivity`,
  alongside Create / Announce / Like / Delete / Update. An app whose handler
  does not know them ignores them, as it ignored them before.

## 2.13.0

An atproto account whose handle does not verify is named by its DID, the same
way by every Oxy app, instead of each app deciding what Bluesky's
`handle.invalid` placeholder means.

### Added

- `UNRESOLVED_ATPROTO_HANDLE` (`handle.invalid`) and `isUnresolvedAtprotoHandle`:
  the AppView's error string for a failed handle verification, which every
  affected account shares and so never identifies anybody.
- `atprotoIdentityHandle(handle, did)`: the handle an atproto account is keyed
  on, which is its DID when the handle is the sentinel.
- `blueskyHandleFromUsername`: the inverse of `blueskyUsernameFromHandle`.
- `FederatedActorUpsert.indexable`: Mastodon's opt-in to search engines, set
  only when the actor states it (absent means it did not, which Mastodon reads
  as "no"), so an app can keep opted-out accounts out of search engines.
- `FederatedActorUpsert.movedTo`: the account an actor moved to, read on every
  refresh rather than only learned from an inbound `Move`.

## 2.12.0

### Changed

- Accept core 7 and contracts 6 alongside the existing compatible runtime versions. Federation exports and wire formats are unchanged.

## 2.11.0

A remote actor that rotated its key is believed again on its next signed
request, instead of being refused until its stored actor happened to refresh.

### Changed

- `verifyHttpSignature` asks `fetchPublicKey` once more, with
  `{ refresh: true }`, when the key it was given does not verify, and verifies
  against the key that comes back when it differs. An actor that rotates its key
  keeps its keyId, so a stored copy cannot tell the old key from the new one.
- `FetchPublicKey` takes an optional second argument, `FetchPublicKeyOptions`
  (`{ refresh?: boolean }`, exported). An adapter that ignores it still
  satisfies the type, and keeps the old behaviour.
- `ActorResolver.fetchPublicKey(keyId, { refresh: true })` fetches the owning
  actor again and stores what it publishes, unless that actor was fetched in the
  last minute (the key that failed is then the one it publishes, and anyone can
  send a bad signature naming a real keyId). Concurrent refreshes of one actor
  share a single fetch. It resolves the actor from the stored row's URI when
  there is one, rather than the keyId with its fragment cut.
- `createActorRouter`'s `inbound.fetchPublicKey` is a `FetchPublicKey`, and the
  inbox passes the refresh request through to it. An app that wraps the resolver
  passes the second argument on.

## 2.10.0

The identity bridge's transport is typed as core's `serviceRequest`, so an app
passes it straight through and the compiler checks what the bridge names.

### Changed

- `ServiceRequest` resolves to `ResponsePayload<T>` (`@oxy.so/core` 6.14.0):
  `T` is the `{ data }`-unwrapped payload, and a `T` naming the envelope
  resolves to `never`, so reading `.data` off it fails to compile. An app passes
  `serviceRequest` through as is —
  `(method, path, body) => oxy.serviceRequest(method, path, body)`; an adapter
  returning a bare `Promise<T>` still satisfies it.
- Requires `@oxy.so/core` ^6.14.0 (was any major from 1 to 6).

## 2.9.0

A community's outbox and followers parse on Lemmy and PieFed.

### Added

- `isGroupActorKind(kind)`: whether a local account is announced as a `Group`.
  The moderators route and the Group collection shapes below all ask it.
- `groupOutboxCollection({ id, totalItems, orderedItems })` and
  `GROUP_OUTBOX_SIZE` (50): a `Group`'s outbox as one unpaged
  `OrderedCollection` of its latest `Announce`s, which is what Lemmy's
  `GroupOutbox` requires. A paged outbox with only `first` failed to parse, so
  a Lemmy server that discovered a community backfilled none of its posts.
- `groupFollowersCollection({ id, totalItems })`.

### Changed

- `createActorRouter`: a `Group`'s followers are a `Collection` with
  `totalItems` and `items: []`, the shape Lemmy's `GroupFollowers` reads, on
  every request (including `?page=true`). The follower list is no longer
  served for a community. Other actors are unchanged.
- The `Group` actor carries `sensitive: false`, Lemmy's community NSFW flag.

## 2.8.0

A deleted local actor tells the fediverse once, then answers `410 Gone`.

### Added

- `DeliveryService.federateActorDelete(actorOxyUserId, username)`: the actor's
  `Delete` of itself (`<actor>#delete`, to `as:Public`, the shape Mastodon
  sends), one per follower (shared) inbox, signed with its own key. No consent
  or profile read, since the account is already gone at Oxy. Throws when it
  cannot queue, so the caller retries.
- `createActorRouter({ isActorGone })` and `createWebfingerRouter({ isActorGone })`:
  a username that resolves to nobody and is a deleted actor answers `410 Gone`
  instead of 404: the actor GET with a `Tombstone`, its inbox, its
  followers/following/moderators collections, and WebFinger. That is what
  Mastodon (WebFinger), Lemmy, PieFed and Mbin (refetch) read as permanent.
  Omitted, every miss is a 404 as before.
- `buildActorDeleteActivity(actorUri)` and `goneTombstone(id)`, exported from
  `@oxy.so/federation/node` for the app's own content routes.

## 2.7.0

### Added

- `createInboundDispatcher({ refusesFollower })`: a local account may refuse a
  follower (a community that banned them). The Follow is answered with a
  `Reject` and no Oxy edge or follow row is written. Needs
  `delivery.sendReject`.
- `DeliveryService.sendReject(...)`: the `Reject(Follow)` counterpart of
  `sendAccept`, the same envelope.

## 2.6.0

A local community is a FEP-1b12 `Group` other servers can follow and post into.

### Added

- `UrlBuilders.moderators(username)` → `/ap/users/<username>/moderators`.
- The local actor of a `community` carries `attributedTo` and `moderators`
  (both its moderators collection) and `postingRestrictedToMods: false` — what
  Lemmy, PieFed and Mbin read a community's moderators and openness from, and
  what PeerTube requires of any `Group`.
- `createActorRouter({ fetchModerators })` serves
  `GET /users/:username/moderators` as an `OrderedCollection` of actor ids for a
  community; any other account 404s. Not mounted when omitted.
- `LocalDeleteEventPayload.communityOxyUserId`: the community a deleted post was
  written in, so the app can relay the deletion to that community's followers.

## 2.5.1

### Fixed

- Response bodies have a deadline as well as a byte cap. An actor, collection
  or error body (10 s) and a failed delivery's debug preview (5 s) are read
  through one bounded reader, so a remote that sends its headers and then
  stalls the body no longer holds the resolver or the delivery worker open:
  the stream is cancelled and the read fails as a transient error (an actor
  fetch returns nothing, a collection count is `undefined`, a preview is
  empty), exactly as a network failure does.

## 2.5.0

One actor-type table for both directions, shared with the Oxy API.

### Added

- `accountKindForActor({ type, postingRestrictedToMods })`: the Oxy account
  kind a REMOTE actor is recorded as, derived from
  `LOCAL_ACTOR_TYPE_BY_ACCOUNT_KIND`. `Person` → `personal`, `Organization` →
  `organization`, `Service` and `Application` → `bot`, a `Group` only its
  moderators post into (PeerTube channels, WordPress multi-author blogs) →
  `channel`, any other `Group` → `community`; an unknown type → `personal`.
  `ActorKindSignals` names its input.

### Changed

- `LOCAL_ACTOR_TYPE_BY_ACCOUNT_KIND` covers the new `community` kind
  (`@oxy.so/contracts` 5.3.0) as `Group`, and `LocalActorType` admits `Group`
  for it alone. With an older contracts install, `community` is not a kind and
  is announced as `Person`, as before.
- The Oxy API's own actors now read this table, so an Oxy project or channel is
  announced as `Organization` (it was `Group` and `Service`), the same as every
  app on this package.

## 2.4.2

### Changed

- The `@oxy.so/contracts` dependency admits 5.x and `@oxy.so/core` admits 6.x.
  Contracts 5.0.0 and core 6.0.0 remove only the retired decisions,
  scoped-execution and Private Auto surface, which this package never used.

## 2.4.1

### Changed

- The `@oxy.so/core` dependency admits 5.x. Core 5.0.0 removes only the
  retired present-requester assertion calls, which this package never used.

## 2.3.0

### Added

- `createTcoLinkExpander` (`./node`) puts back the link X wrapped in `t.co`.
  Bridges that mirror X accounts (bird.makeup, mastox) republish bios and
  posts with only the wrapper; the expander replaces each `t.co/<id>` with the
  URL its redirect names, over the same injected single-hop transport as
  `createSignedFetch`. One hop only, `t.co` only; a wrapper that does not
  resolve is left as written. An optional cache is keyed by the `t.co` id.

## 2.2.1

### Changed

- Accepts `@oxy.so/core` 4.x. Federation uses only the `User` type and the
  error helpers, which 4.0.0 did not change.

## 2.2.0

### Added

- `NetworkId` admits `'instagram-graph'`, so an app can register a connector
  for Meta's Graph API Business Discovery (the read-only Instagram fallback
  transport oxy-api resolves as `instagram-graph:<igUserId>`).
  `FEDERATION_NETWORKS` is unchanged: the transport maps onto the existing
  `instagram` network. A consumer that switches exhaustively over `NetworkId`
  gains a case to handle; nothing in this repository or in Mention does.

### Changed

- `@oxy.so/contracts` admits `^4.0.0`: 4.0 only widens the external-identity
  `protocol` enum, which this package never imported (it imports only
  `AccountKind` / `isAccountKind`).

## 2.1.2

### Changed

- The `@oxy.so/core` dependency range admits core 2 and 3
  (`^1.0.0 || ^2.0.0 || ^3.0.0`). Core 2.0.0 only removes the server-side
  `jwtSecret` option and 3.0.0 reorganises the client into namespaces; this
  package only uses `getErrorMessage`, `getErrorStatus` and the `User` type,
  which neither major changed.
- `@oxy.so/contracts` admits `^3.0.0`: 3.0 removes only the passkey (WebAuthn)
  schemas, the email `recovery` purpose and the reputation dispute and staff
  write schemas, which this package never imported.

## 2.1.1

### Changed

- `@oxy.so/contracts` admits `^2.0.0`: 2.0 removes only the browser-hub
  schemas, which this package never imported.

## 2.1.0

### Added

- Actor aliases: `createLocalActorBuilder`, the actor router and the
  `Update(Person)` rebroadcast accept `alsoKnownAs` (`ActorRouteUser`,
  `DeliveryActorProfile`, `BuildLocalActorParams`) and publish it after
  `publicKey` when non-empty — de-duplicated, absolute `https:` URIs only.
  `normalizeAlsoKnownAs` exposes that rule. An actor without aliases emits no
  `alsoKnownAs` key.
- `AP_CONTEXT` declares `alsoKnownAs` (`as:alsoKnownAs`, typed `@id`), as
  Mastodon does; a strict JSON-LD consumer otherwise drops the aliases.
- Inbound `Move`: `InboundDispatcherConfig.onMove(move: InboundMove)` receives
  a Move only when its `actor` and `object` are both the verified signer and
  its `target` is a different absolute `https:` URI. Without a handler a Move
  is logged and dropped, as before.

## 2.0.0

### Breaking: an unreadable collection count is unknown, not `0`

`fetchCollectionCount` turned every failure to read a remote `followers`,
`following` or `outbox` collection into `0` — a hidden collection's 403, a
timeout, a 5xx, a body with no `totalItems`. The store recorded that zero and
apps rendered it, so an account with thousands of followers showed
"0 followers", indistinguishable from one nobody follows (OxyHQ/Mention#1126).

The resolver now reports three outcomes, exported as `CollectionCount`:

| Remote answer | Upsert field | Meaning for the store |
| --- | --- | --- |
| `totalItems` is a non-negative integer | that number (`0` stays `0`) | store it |
| no collection advertised; 401/403 (hidden); 404/410 (gone); no usable `totalItems` | `null` | store UNKNOWN |
| thrown fetch (timeout, network), any other non-2xx (429, 5xx), unreadable body | key **absent** | keep the stored value; a first insert records unknown |

A failed attempt keeps the last known value because the next refresh will
likely succeed, and forgetting a known total over one timeout would flicker the
profile between a number and nothing. A definitive answer replaces it, because
an owner who hides their followers no longer publishes the old number.

**Migration for `FederatedActorStore` implementers:** `FederatedActorUpsert`'s
`followersCount`, `followingCount` and `postsCount` are now
`number | null | undefined`. Store `null` as unknown (a nullable column), and
on update do not write a count whose key is absent. The identity bridge's
`NormalizedExternalActor` counts are unchanged: an unknown count is sent as
`undefined`, never as `0`.

## 0.16.2

### Fixed

- Widened the verified `@oxy.so/contracts` compatibility range through 0.36.x
  so consumers can adopt the delegated-agency contracts without dependency
  conflicts.

## 0.16.1

### Fixed: 0.16.0's dependency floors were unconsumable

0.16.0 declared `@oxy.so/core@^21.0.0` and `@oxy.so/contracts@^0.27.0`. Neither
floor was a decision: both come from `workspace:^`, which substitutes whatever
version the monorepo happened to hold at publish time, and `main` had moved past
what this package uses. The result was that the WebFinger fix in 0.16.0 — a fix
for a total outage of signed fetches — could not be installed by the app it was
written for, whose `@oxy.so/core` override resolves 20.1.0.

The floors are now the ones the code needs. This package's entire core/contracts
surface is five symbols: `User` and `getErrorMessage`/`getErrorStatus` from
`@oxy.so/core`, `AccountKind` and `isAccountKind` from `@oxy.so/contracts` (plus
`ACCOUNT_KINDS` in a test). All five are present and behaviourally identical
across `@oxy.so/core` 20.1.x–21.x and `@oxy.so/contracts` 0.25–0.27, and
`ACCOUNT_KINDS` holds the same five kinds throughout, so
`LOCAL_ACTOR_TYPE_BY_ACCOUNT_KIND`'s `satisfies Record<AccountKind, …>`
exhaustiveness check is equally total against the floor.

The ranges are written as bounded disjunctions rather than `workspace:^`
deliberately. A disjunction whose upper clause the monorepo's own version
satisfies still links the workspace copy locally — verified, with the
non-satisfying single-caret form as a negative control, which sends bun to the
registry instead — while publishing the literal range a consumer needs. The
upper bound is not decoration: when core or contracts takes its next major here,
resolution fails loudly in this package at bump time, which is the moment to
re-verify the five symbols rather than to discover a floor by outage.

No behavioural change. The code, the API surface and `dist` are identical to
0.16.0.

## 0.16.0

### Fixed: the instance actor was served but was not WebFinger-resolvable

`GET /.well-known/webfinger?resource=acct:instance@<domain>` returned **404**
while `GET /ap/users/instance` returned a full `Application` actor. The actor
router had an `instance` branch; the WebFinger router had none, so the lookup
fell through to `resolveUser('instance')`, which asks Oxy for a user that does
not exist, and 404'd.

The server actor is not an Oxy user. It has no profile and no fediverse-sharing
consent record, so it must be answered ahead of both the resolve and the consent
gate — exactly as the actor route already answers ahead of them.

**Why this was a silent, total outage of signed fetches.** Mastodon's
`FetchRemoteKeyService#find_actor` calls `ActivityPub::FetchRemoteActorService`
*without* `only_key:`, and that service runs `check_webfinger!` unconditionally.
Our 404 raised `Webfinger::Error`, produced a nil account, and every
secure-mode instance answered **401 to every signed GET we made** — outbox sync,
remote actor fetch, quoted/boosted note import, and the repair scripts built on
them. Signature verifiability was 0%, not per-host.

Inbound delivery and outbound POST were unaffected, because both use a USER key
whose WebFinger does loop back. That is why federation looked healthy while every
signed read failed.

The WebFinger `self` href and the actor `id` are now built from the SAME
`urls.actor(INSTANCE_ACTOR_USERNAME)` call, because Mastodon compares
`webfinger.self_link_href` against the actor uri and rejects a mismatch — a
trailing slash is enough to break it. A test asserts the two REAL router
responses are equal rather than re-deriving either string.

The instance JRD is deliberately not routed through the app's JRD cache: the
document is static, so there is no I/O to amortize, and one stale or evicted
entry could otherwise make the server actor undiscoverable for a full hour —
which is the outage the branch exists to prevent.

### Added

- `INSTANCE_ACTOR_USERNAME`, the reserved `instance` local-part, exported from
  the package root. Both routers now derive the server actor's username from it
  instead of each spelling the literal, so the two cannot drift. The value is a
  wire contract with peers that have already cached `acct:instance@<domain>`.

## 0.15.0

### Licence: AGPL-3.0-only becomes Apache-2.0

**Breaking for anyone who tracks the licence, and for nobody else.**
`@oxy.so/federation` is now Apache-2.0. The code, the API surface and the behaviour are
unchanged in this release. It exists to carry the licence change.

This is a widening. Every right the AGPL granted you, Apache-2.0 grants too,
and Apache-2.0 additionally drops the network copyleft and adds an express
patent grant. Nobody has to do anything, and no existing use of this package
becomes non-compliant.

Versions published before this one keep the licence they were published under,
permanently. `0.14.1` stays AGPL-3.0-only for anyone who already has it. A licence
change binds future versions only.

`@oxy.so/federation` is below 1.0.0, where semver puts the breaking position in the minor
and `^0.14.1` does not accept `0.15.0`. Bumping the minor is therefore the
same signal a major bump gives a 1.x package: no consumer picks this up
without editing their manifest, which is the whole point.

### Added

- A `NOTICE` file, which Apache-2.0 section 4(d) requires downstream
  redistributors to reproduce, and a verbatim `LICENSE`.
