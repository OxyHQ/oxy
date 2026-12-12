# Account events: telling relying parties an account was deleted, or its profile changed

> Related: [Oxy ID](README.md) · [Service tokens](../SERVICE_TOKENS.md) · OxyHQ/Mention#1169 · OxyHQ/oxy#2602

Two event types exist: `account.deleted` (this page's origin, below) and
`profile.updated` (see [Profile updates](#profile-updates-profileupdated)).
Everything about recording, signing, push, pull and retention applies to both
unless the section says otherwise.

When a person deletes their Oxy account (`DELETE /users/me`), every application
that may hold their data must erase it. Oxy used to stop at its own tables:
Mention kept serving a deleted account's profile design, posts and federated
actor because nothing told it the account was gone. The GDPR right to erasure
obliges the controller to pass an erasure on to whoever it disclosed the data to
(Art. 17(2), Art. 19). This page is how Oxy does that.

## Design

One event, recorded once, received two ways.

| | |
|---|---|
| **Record** | `account_events` (one row per deletion) and `account_event_deliveries` (one row per recipient application), written **in the transaction that deletes or archives the account**. An event exists if and only if the deletion committed. |
| **Push** | `accountEventWebhook.worker.ts` POSTs a signed token to each recipient's `webhook_url`, at least once, with exponential backoff. |
| **Pull** | `GET /account-events` serves the same signed tokens to the recipient application from a cursor. This is the reconciliation safety net: a relying party that was down past the retry window, has no webhook, or had a delivery dead-lettered still catches up. |

Relying parties should use both: the webhook for latency, a periodic pull for
certainty. They must never infer a deletion from a `404` on a profile lookup —
only a verified event is an instruction to erase.

### When an event is recorded

Both outcomes of `DELETE /users/me`:

- **Hard delete** — the `users` row is removed. `retained: false`.
- **Archive for retention** — financial records force the row to stay
  (`account_status = 'archived'`), every optional datum is erased.
  `retained: true`. The person still deleted their account: relying parties
  erase either way; the flag is informational.

And archiving a managed account (`DELETE /accounts/:id`: a channel,
organisation, project or bot; a personal account cannot be archived) records
the same event with `retained: true`, in the archive's transaction
(`accountService.archiveAccount`, OxyHQ/Mention#1178). It is not a person's
erasure request, but relying parties need the same instruction, for three
reasons:

- **The archive is permanent.** It writes an account closure fence, and nothing
  restores an archived account. The id is gone for good.
- **Relying parties hold managed-account data and cannot see the archive.**
  A Mention channel is an Oxy account whose posts, actor and followers live in
  Mention. The Accounts app's managed-accounts screen, the Console and the
  services SDK's account settings all archive directly. A channel archived
  there used to keep its posts, and stay federated, in Mention forever.
- **The event carries the handle**, which a relying party needs to address the
  actor `Delete` once Oxy stops resolving the archived account.
- **The handle stays held.** The archived row keeps its username, and
  `users_lower_username_key` is not partial, so the name cannot be registered
  again. An archived managed account's ActivityPub actor is therefore gone for
  good, and is answered `410 Gone` for as long as the row exists: on Oxy's own
  `/ap/users/:username` and WebFinger, and to a relying app through
  `GET /federation/actor-gone/:username` (`isPermanentlyGoneActor`), which
  Mention asks after its erasure ledger lets the handle go. A person's deletion
  is not answered there: the relying app answers 410 for it only while its own
  ledger keeps the handle.

Recipients follow the rule below: first-party, internal and system
applications, plus any application the managed account granted or had a session
with.

Archiving a remote federated actor (`federation.ts`, after a peer answers
`410 Gone`) is a different path and records nothing. That identity was never
an Oxy account a relying party served, and Mention itself triggers it.

### Who is told

Active applications that are `first_party`, `internal` or `system` — they serve
every account without a per-user grant, and a first-party sign-in does not
always record which application a session belongs to — plus any application the
person granted access to (`app_grants`) or had a session with (`sessions`). The
recipient set is read before the `users` row is deleted, since those rows
cascade with it. A third-party application the person never used is not told:
the event would disclose the person to a stranger.

## The token

A Security Event Token (RFC 8417), compact JWS, signed with Oxy's Ed25519
service-token key and verifiable with the public key set at
`https://api.oxy.so/.well-known/jwks.json` — the same set that verifies service
tokens. The JOSE `typ` differs (`secevent+jwt` against `JWT`), so neither can be
accepted as the other.

```json
// header
{ "alg": "EdDSA", "typ": "secevent+jwt", "kid": "oxy-service-2026-09-17" }
// payload
{
  "iss": "oxy-auth",
  "aud": "<receiving application id>",
  "iat": 1790000000,
  "jti": "<event id, uuidv7>",
  "events": {
    "https://oxy.so/events/account.deleted": {
      "userId": "<Oxy user id>",
      "username": "<handle at deletion time, or null>",
      "occurredAt": "2026-09-26T09:14:00.000Z",
      "retained": false
    }
  }
}
```

`aud` is the receiving application, so a token captured from one relying party
cannot be replayed at another. `jti` is stable across every push retry and the
pull feed: it is the consumer's idempotency key. `username` is there for relying
parties that address the person by handle — Mention's ActivityPub actor is
`/ap/users/<username>` — and cannot look it up once the profile is gone.

### Verifying (`@oxy.so/core` ≥ 1.13.0)

```ts
// `oxy` is an OxyServer (@oxy.so/core/server) with its service credential.
const event = await oxy.accountEvents.verify(token);
// { eventId, type: 'account.deleted', userId, username, occurredAt, retained, applicationId, issuedAt }
```

The audience defaults to the `appId` of the client's configured service
credential. Anything else — a foreign key, another audience, another issuer, a
service token, an unknown event — throws `OxyAccountEventError`.

`verify` accepts `account.deleted` ONLY and keeps refusing `profile.updated` as
an unknown event: a consumer built before `profile.updated` existed behaves
exactly as it did. A consumer that handles both calls `verifyEvent`:

```ts
const event = await oxy.accountEvents.verifyEvent(token);
// OxyAccountDeletedEvent | OxyProfileUpdatedEvent, discriminated on `type`
if (event.type === 'profile.updated') {
  // { eventId, type, userId, fields, occurredAt, applicationId, issuedAt }
}
```

## Profile updates (`profile.updated`)

When a person's profile changes in what an application shows, that application
(and only it) is told. The profile hub is Oxy Accounts: the DEFAULT display name,
avatar, bio and links live on the account, and an application with a profile
surface (`app_profile_surfaces`) may hold an override of some of those fields
(`app_profiles`). OxyHQ/oxy#2602 has the model.

### Opt-in: the `profile:events` capability

An application receives `profile.updated` only if its `applications.capabilities`
contains the exact string `profile:events` (`PROFILE_EVENTS_APPLICATION_CAPABILITY`).
Without it Oxy records no event row and no delivery row for it; the
`oxy:user:invalidate` broadcast (below) still goes out. The capability vocabulary
is staff-controlled (no CHECK constraint, no migration): the owner of an
application opts in by adding `profile:events` to its entry in the application seed
registry (`seedOxyApplicationsSpecs.ts`), once its webhook handler either verifies
with `verifyEvent` or acknowledges (`2xx`) an event it does not recognise. Until then
a handler written before the event existed (its `verify()` throws on an unknown
event, so the delivery would retry and dead-letter) is never sent one, and an
application is not fed an event per registered user before it asks.

### Who is told

Among the applications that opted in, one event per recipient application, each in its own `account_events` row with
its own single `account_event_deliveries` row, so a row never names another
application:

| Change | Recipients |
|---|---|
| An override of `appX` changed (owner `PATCH`/`DELETE`, or `appX`'s own `PATCH`) | `appX` only, if it opted in, with the fields whose EFFECTIVE value changed for it. Nothing is recorded when none did. |
| The Oxy default changed (`PUT /users/me`) | Every active application with `profile:events` whose surface supports at least one changed field, that already knows the account (an `app_profiles` row or an `application_account_registrations` row), and that does not show an applied override of that field. Each gets only the fields that affect it. |

An application is never told about a person who never used it. `profile.updated`
carries no username, no values, and nothing about any other application.

### The token

```json
// payload (header and signature as above)
{
  "iss": "oxy-auth",
  "aud": "<receiving application id>",
  "iat": 1790000000,
  "jti": "<event id, uuidv7>",
  "events": {
    "https://oxy.so/events/profile.updated": {
      "userId": "<Oxy user id>",
      "fields": ["bio", "links"],
      "occurredAt": "2026-12-01T10:00:00.000Z"
    }
  }
}
```

`fields` is a non-empty subset of `displayName`, `avatar`, `bio`, `links`. The
receiver re-reads the profile (`GET /app-profiles/self/users/:userId`, or the
public profile) and refreshes its cache; the event is a notice, not a payload.

### Delivery

Pushed to the same `webhook_url` as deletions, with `oxy-event-type:
profile.updated`, and served by the pull feed. An application without a webhook
has the push closed at once ("available from the pull feed"), as for deletions.

**The pull feed defaults to `account.deleted` only.** A consumer deployed before
`profile.updated` existed (its `verify` throws on an unknown event) never sees one
there. Ask for it with `types`:

```
GET /account-events?types=account.deleted,profile.updated
```

A push cannot be filtered per consumer, which is why delivery is gated on the
`profile:events` capability above. Once opted in, a webhook handler must still
acknowledge (`2xx`) an event type it does not handle rather than fail it; otherwise
the delivery is retried and finally dead-lettered.

### The invalidation broadcast

A profile write also publishes the generic user invalidation on
`oxy:user:invalidate` (`userCache.invalidate(userId, 'profile', fields)`):
`{ userId, reason: 'profile', fields, at }`. `fields` is optional on the contract
(`oxyUserInvalidationEventSchema`); absent means "anything may have changed",
which is what every other caller sends. There is **deliberately no application id**
on this message: the channel is read by every backend, and naming the application
whose profile changed would tell each of them which products a person uses. The one
application that must react learns it from its own `profile.updated` event.
Subscribers (`createOxyUserInvalidationHandler`) receive `event.fields` and may
keep what it does not cover.

## Push

```
POST <application.webhook_url>
content-type: application/secevent+jwt
oxy-event-id: <jti>
oxy-event-type: account.deleted

<the token>
```

- Acknowledge with any `2xx` (RFC 8935 suggests `202`) **after** recording the
  event durably. Anything else, or no answer within 10 s, is a failure.
- Retries: 1 minute, doubling, capped at 6 hours; dead-lettered after 16
  attempts (about three and a half days). The pull feed still serves a
  dead-lettered event.
- The URL is owner-supplied, so the POST goes through `safeFetch`: public
  addresses only, DNS-pinned, no redirects.
- An application without a webhook gets its delivery closed at once with
  "available from the pull feed".
- The push loop always runs; the pull feed keeps serving events regardless.

The webhook URL is set on the application in the Oxy Console (`webhookUrl`).
Mention's is `https://api.mention.earth/webhooks/oxy/account-events`;
CrowdSource's is `https://api.crowdsource.oxy.so/webhooks/oxy/account-events`
(OxyHQ/Mention#1178). Both are declared in the application seed
(`seedOxyApplicationsSpecs.ts`), which sets a declared webhook and mints a fresh
secret whenever it changes the URL.

## Pull

```
GET /account-events?after=<cursor>&limit=<1..200>&types=<account.deleted,profile.updated>
Authorization: Bearer <service token>
```

```json
{ "data": {
  "events": [
    { "eventId": "…", "type": "account.deleted", "userId": "…", "username": "…",
      "occurredAt": "…", "retained": false, "token": "<signed token>" },
    { "eventId": "…", "type": "profile.updated", "userId": "…", "fields": ["bio"],
      "occurredAt": "…", "token": "<signed token>" }
  ],
  "nextCursor": "<last eventId, or the input cursor when empty>"
} }
```

`types` is a comma list of `account.deleted` and `profile.updated`; an unknown
value is a `400`. Omitted, the feed carries `account.deleted` only (the original
contract), so an older consumer never reads an event it cannot parse. The
`profile.updated` entry above appears only when asked for.

- Any application with a service token may call it; each sees only the events it
  was a recipient of.
- Events younger than 30 seconds are held back. Event ids are time-ordered, but a
  transaction that began earlier can commit later; the hold-back keeps a cursor
  from skipping it.
- `@oxy.so/core/server`: `oxy.accountEvents.list({ after, limit, types })`. Verify each
  entry's `token` before acting on it (`verify` for deletions, `verifyEvent` for both).

## Retention

Events (both types) are swept after 30 days (`ACCOUNT_EVENT_RETENTION_SECONDS`,
`db/expiry.ts`), deliveries with them. Thirty days is far past the push retry
window, so a relying party that reconciles even weekly cannot miss one; after
that the deleted account's id is dropped too.

## Federation signing keys outlive the account, on purpose

`DELETE /users/me` does **not** delete the account's ActivityPub key pair
(`federation_key_pairs`, keyed by `keyId`, with no foreign key to `users`). A
relying party that runs an ActivityPub actor for the person — Mention — must
still sign the actor `Delete` (and its posts' `Delete`s) through
`POST /federation/sign` after the account is gone, and peers verify that
signature against the key the actor published.

The key is the deleted account's alone, though. Each user key is bound to the
account it was minted for (`federation_key_pairs.oxy_user_id`, which survives the
account for exactly this reason). While nobody holds the handle the key keeps
signing the departed actor's `Delete`s; once another account claims the handle,
the next read of the key replaces it with a fresh pair for the newcomer and the
old private key is destroyed — a re-registered handle never inherits its
predecessor's key (`services/federation/actorKeys.ts`). Rows from before the
binding were settled by `scripts/reconcile-federation-key-owners.ts`.

Any purge of a deleted account's key while nobody holds its handle must still
wait a grace period measured in **days** after the deletion (at least the push
retry window plus the relying parties' own delivery retries), so every relying
party can still sign its actor `Delete`s. Purging with the account would leave
the deleted actor's posts federated forever.
