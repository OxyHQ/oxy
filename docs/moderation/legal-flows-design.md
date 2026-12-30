# Legal moderation flows — design (DSA art. 9/10/17, DMCA § 512)

Status: design for OxyHQ/oxy (`packages/api`, built by this thread) and OxyHQ/Mention (built by the second
thread from this document). Written 2026-12-14; **updated the same day to say what was built** (§8). A copy lives in the oxy repo at
`docs/moderation/legal-flows-design.md`; this file is the one the Mention thread reads.

Binding inputs (from Nate and Legal):

* **No Oxy staff reviews cases.** A copyright takedown that passes automated validation, and an authority order,
  is applied immediately and the author is told.
* **Appeals go to a CrowdSource jury**, never a staff queue, for copyright counter-notices and for Oxy's own
  Ethos/community decisions. The DMCA statutory timeline still governs reinstatement.
* **Authority orders are not appealable to the jury.** The content stays actioned; the statement says to seek
  redress before the issuing authority or a court (authority and member state named).
* No new env vars, flags, secrets or infrastructure; reuse queues, schedulers, mail, notifications.
* `packages/accounts` is not touched. CrowdSource jury weighting/Ethos gates are another worker's job: this
  design only uses CrowdSource's case-creation interface (`POST /v1/reports`) as it is today.

## 0. What exists today (facts the design builds on)

| Area | Fact | Where |
|---|---|---|
| Content claims | `content_claims` + claimants (sealed) + targets + events (append-only) + counter-notices (sealed) + email outbox; states `received → reviewing → actioned \| rejected`, `actioned → counter_noticed → reinstated \| upheld`; all transitions staff-driven; blocking acts on SHA-256 (`blocked_content_hashes`, `files.status='blocked'`, `file.blocked` event to apps) | `packages/api/src/services/contentClaims/*`, `db/schema/contentClaims.ts` |
| Claim URLs | Only Oxy-file URLs resolve; **any page URL (e.g. a Mention post) is `unresolved` and needs a person to attach files** — the one thing the "no staff" rule removes | `contentClaimUrls.ts` |
| Service auth | `serviceAuthMiddleware`; `req.serviceApp.authority === 'first_party'` and `appId`; Mention's application id `6a2f851751b784a86fd0e916` | `routes/contentClaims.ts` (`POST /content-claims/referrals`) |
| Oxy → app events | (a) signed `file.*` webhooks incl. `file.blocked`/`file.unblocked` with the app's own `references` (`entityType`,`entityId` = Mention post ids); (b) signed Security Event Tokens `account.deleted`/`profile.updated`, push + pull feed | `fileEvents.service.ts`, `accountEvents.service.ts` |
| In-app notifications | Oxy `notifications` table, type `system` with `title` ≤120, `message` ≤500, `url`; push to the account's vault installs (`pushSystemNotification`) | `notification.service.ts`, `systemNotificationPush.service.ts` |
| Email | system mailer `sendSystem` (`accountEmail.mail.ts`), outbox workers with lease + backoff + dead letter | `contentClaimNotification.worker.ts` |
| Scheduling | BullMQ repeatable scheduler with in-process fallback | `queue/conductRiskExpiry.queue.ts`, `queue/backgroundJobs.ts` |
| Jury | CrowdSource `POST /v1/reports` (envelope), `GET /v1/cases/{id}`; webhooks `case.decided`, `appeal.decided`; Oxy's own aid-review integration via `crowdSourceForOxyService({oxy, actingFor})` | `services/aidReviewGateway.ts`, CrowdSource `packages/core/src/reports.ts` |
| Mention | Postgres/drizzle backend; **UI is Bloom** (`packages/frontend/app/**.bloom`, deep-link host `mention.org`, scheme `mention`); its own `notifications` table; `moderation_enforcements` (`restrict`, `label_sensitive`, …) driven by CrowdSource decisions; no notification of the author; `POST /webhooks/oxy/files`, `POST /webhooks/oxy/account-events` | Mention `packages/backend/src/services/moderation/*` |
| Country at serving time | `cloud.oxy.so` is a Cloudflare Worker over R2 (`workers/cloud`) that knows `request.cf.country`; the API is behind a DNS-only ALB with no trusted country; Mention has `readerCountry()` from a proven `CF-IPCountry` | `workers/cloud/src/index.ts`, Mention `utils/readerCountry.ts` |

## 1. Shared building blocks

### 1.1 Reference formats

`SOR-XXXX-XXXX` (statement), `ORD-XXXX-XXXX` (authority order), claims keep `OXY-XXXX-XXXX` — Crockford base32
(no I, L, O, U), 40 random bits, generated like `newClaimReference()`.

### 1.2 Deep links (the contract Mention builds)

Every statement carries `contest.url`. Exact formats:

| Contest kind | `contest.url` | Opens |
|---|---|---|
| `jury_appeal` | `https://mention.org/moderation/appeal/<statementId>` (native: `mention://moderation/appeal/<statementId>`) | Mention appeal screen `app/moderation/appeal/[id].bloom`, same screen for every statement whatever the issuing app |
| `counter_notice` | `https://oxy.so/transparency/legal/counter-notice/?reference=<OXY-…>` (exists today) | Oxy website counter-notice form (OxyHQ/website) |
| `authority_redress` | `null` — the statement's `redress` entry names the authority and member state | nothing to click |
| `none` | `null` | — |

`statementId` is the statement's `id` (uuid v7), never the `reference`. The route is `GET`-able by a signed-out user
only to show a sign-in prompt; the screen needs the user's Oxy session.

### 1.3 Statement of reasons (SoR) — DSA art. 17

Table `statements_of_reasons`, **immutable** (trigger refuses UPDATE/DELETE; the one allowed update is the FK
`SET NULL` of `subject_user_id` when the account is deleted, so the audit row survives anonymised):

| Column | Type | Notes |
|---|---|---|
| `id` | text pk | uuid v7 |
| `reference` | text unique | `SOR-XXXX-XXXX` |
| `source_application_id` | text null | the first-party application that created it; null = Oxy itself |
| `idempotency_key` | text null | unique with `source_application_id`; replay returns the same row |
| `request_digest` | text | sha256 of the canonical request; same key + different digest = 409 |
| `subject_user_id` | text null FK users `SET NULL` | the affected account |
| `restriction_type` | enum | `content_removed`, `content_disabled`, `content_demoted`, `content_geo_restricted`, `account_limited`, `account_suspended`, `account_terminated` (art. 17(1)(a),(c),(d)) |
| `trigger` | enum | `jury_verdict`, `content_claim`, `file_block`, `authority_order`, `repeat_infringer`, `application_decision` |
| `decision_basis` | enum | `automated`, `jury`, `authority`, `staff` |
| `detection_automated` | bool | art. 17(3)(c) |
| `decision_automated` | bool | art. 17(3)(c); `jury`/`authority` ⇒ false |
| `ground_kind` | enum | `illegal_content` (art. 17(3)(d)) \| `terms_violation` (17(3)(e)) |
| `ground_code` | text | stable machine code, e.g. `copyright.dmca_512c`, `authority.dsa_art9`, `community.harassment.*`, `repeat_infringer` |
| `legal_ground` | text null | required when illegal: statute/order cited |
| `terms_ground` | text null | required when terms: clause + URL |
| `facts` | text ≤2000 | art. 17(3)(b) facts and circumstances |
| `content_summary` | text ≤500 | what was restricted, in words ("your post 'Sunrise…'", "image sunrise.jpg") |
| `content_ref` | jsonb | `{applicationId?, entityType, entityId, fileIds[]}` — empty for account-level |
| `territorial_scope` | text[] null | ISO-3166 alpha-2; null = worldwide |
| `effective_at` / `expires_at` | timestamptz | art. 17(3)(a) duration |
| `contest` | jsonb | `{kind, handler, url, deadlineAt?}` (§1.2). `handler`: `oxy` or `application` |
| `redress` | jsonb[] | art. 17(3)(f): entries `{kind: 'internal_appeal'\|'counter_notice'\|'authority'\|'out_of_court'\|'court', text, url?, authority?, memberState?}`. The server **always appends** `out_of_court` (art. 21) and `court`, except `authority` orders: `authority` + `court` only |
| `source_type`, `source_id` | text | `content_claim`/`authority_order`/`crowdsource_decision`/… for audit joins |
| `notice` | enum | `deliver`, `delayed`, `withheld` — authority orders may prohibit/delay notice |
| `deliver_after` | timestamptz null | for `delayed` |
| `language` | text | BCP-47, default `en` |
| `created_at` | timestamptz | |

`statement_of_reasons_events` (append-only): `{id, statement_id, type: contest_opened | contest_decided |
restriction_lifted | notice_released, actor_application_id?, data jsonb, created_at}`.

**Delivery** (inside the creating transaction, so a statement never exists unannounced):

1. In-app: Oxy `notifications` row (`type='system'`, `actor=recipient`, `entityType='app'`, `entityId=statement.id`,
   title/message generated, `url = contest.url ?? https://oxy.so/transparency/statements/<reference>`), then push
   (`pushSystemNotification`, best effort after commit).
2. Email: a row in the **moderation mail outbox** (`moderation_mail_outbox`, §1.4) addressed to the user (address
   read from `users` at send time, never copied).
3. `notice='withheld'` writes neither; `delayed` writes both with `send_after = deliver_after`;
   `notice_released` (authority order's prohibition lifted) writes them at release time.

Text generation is deterministic, English (`language` is stored; localisation keys are stable `ground_code`s and
`restriction_type`s, the apps may localise from the structured fields they get back).

#### SoR API (service-to-service; this is the contract Mention calls)

Auth: Oxy workload service token (`getServiceOxyClient().serviceRequest(...)` in Mention). Caller must be
`authority === 'first_party'`; the creating application is `req.serviceApp.appId`, never a body field.

`POST /moderation/statements` — body (zod `statementOfReasonsCreateSchema` in `@oxy.so/contracts`):

```jsonc
{
  "idempotencyKey": "crowdsource:<decisionId>:<revision>:restrict",   // required, ≤200
  "subjectUserId": "<oxy user id>",
  "restrictionType": "content_removed",
  "trigger": "jury_verdict",
  "decisionBasis": "jury",
  "detectionAutomated": false,
  "decisionAutomated": false,
  "ground": { "kind": "terms_violation", "code": "community.harassment.targeted",
              "terms": "Mention Community Rules §3 — https://mention.org/rules#3" },   // or { kind:'illegal_content', code, legal }
  "facts": "A panel of 5 Mention community reviewers found that …",
  "content": { "entityType": "post", "entityId": "<post id>", "fileIds": [], "summary": "Your post “Sunrise over…”" },
  "territorialScope": null,
  "effectiveAt": "2026-12-14T10:00:00Z", "expiresAt": null,
  "contest": { "kind": "jury_appeal", "handler": "application",
               "deadlineAt": null, "reference": { "crowdSourceCaseId": "<id>", "decisionId": "<id>" } },
  "sourceType": "crowdsource_decision", "sourceId": "<decisionId>",
  "language": "en"
}
```

* `201 { id, reference, contest: {kind, handler, url}, delivery: {inApp: boolean, email: 'queued'|'no_address'|'withheld'} }`;
  `200` + same body on idempotent replay; `409 STATEMENT_IDEMPOTENCY_CONFLICT`; `404 SUBJECT_NOT_FOUND`; `400` validation with `fields`.
* `handler:'application'` means **the application opens the jury case** (it is the CrowdSource tenant that owns the
  case; Oxy cannot appeal another tenant's case). `handler:'oxy'` means Oxy opens it (`POST …/appeal` below).
  `reference` is opaque to Oxy, returned verbatim to the application on `GET`.
* A statement whose restriction is account-level carries no `content`.

`POST /moderation/statements/:id/events` — service token of the **creating** application (or Oxy):
`{ "type": "contest_opened" | "contest_decided" | "restriction_lifted", "idempotencyKey", "data": {...} }`.
`contest_decided` data `{ "outcome": "upheld" | "overturned" | "inconclusive", "factsSummary": "…" }` (an
outcome that keeps the restriction is itself a decision and gets a follow-up notification with reasons, art. 20(5)).
Creates the matching notification (in-app + email) to the subject. `restriction_lifted` tells the user the content/account is back.

User endpoints (Oxy session, the owner only; anything else is 404):

* `GET /moderation/statements?limit&cursor` → `{ statements: StatementView[], nextCursor }`
* `GET /moderation/statements/:id` → `StatementView` — includes `contest` **with its opaque `reference`** (for the
  application-handled appeal screen) and `events[]`.
* `POST /moderation/statements/:id/appeal` `{ statement?: string(≤2000) }` — only for `contest.handler==='oxy'` and
  `contest.kind==='jury_appeal'`, once per statement, before `contest.deadlineAt`. Opens a jury dispute (§3.3).
  `409 STATEMENT_NOT_APPEALABLE_HERE` (handler is `application`), `409 STATEMENT_APPEAL_EXISTS`, `410` after deadline.

#### What Mention must call SoR for

Every time Mention's enforcement (CrowdSource-driven `restrict`, `label_sensitive` that demotes, any
account limit) changes what a user can see or do, **in the same unit of work** as the enforcement row
(`moderation_enforcements`), it enqueues an outbox row and a worker calls `POST /moderation/statements`
(retry-safe by `idempotencyKey = crowdsource:<decisionId>:<revision>:<action>`). Appeal handling for these
(`handler:'application'`) is Mention's: the appeal screen posts to **Mention's** `POST /moderation/appeals
{ statementId }`, which reads the statement from Oxy (service token `GET /moderation/statements/:id` is allowed to
the creating application), files `POST /v1/cases/{caseId}/appeals` as the Mention tenant, then reports
`contest_opened`, and later `contest_decided`/`restriction_lifted` from its CrowdSource `appeal.decided` webhook
handler (a `no_violation` revision already plans `restore` in Mention).

Additional Mention work is listed in §6.

### 1.4 Moderation mail outbox

Table `moderation_mail_outbox` (reuses the lease/backoff/dead-letter shape of `content_claim_notifications`):
`{id, purpose, to_user_id? | to_address_ciphertext?, subject, body_text, send_after, attempts, next_attempt_at,
claimed_at, claimed_by, sent_at, failed_at, last_error, statement_id?, authority_order_id?, claim_id?, created_at}`.
External addresses (an authority's contact, a claimant's) are **sealed** (`secretBox`, context
`moderation-mail|<id>`); a user's address is read from `users` at send time. Rendered with `htmlPage` and sent with
`sendSystem`. Retention: 90 days after `sent_at`/`failed_at` through the expiry sweep. Worker: same polling
pattern as `contentClaimNotification.worker.ts`.

### 1.5 Moderation directives (Oxy → application enforcement)

Needed whenever Oxy must make an **application** act on content Oxy does not host (a Mention post, text included):
a DMCA takedown of a post, an art. 9 order, a geo-restriction.

Table `moderation_directives` (append-only; the id is uuid v7 and is the pull cursor):

| Column | Notes |
|---|---|
| `id` | uuid v7 |
| `application_id` | FK applications — the application that must act |
| `action` | `restrict`, `geo_restrict`, `restore` |
| `entity_type`, `entity_id` | opaque to Oxy (`post`, `<post id>`); account-level uses `entity_type='account'`, `entity_id=<user id>` |
| `scope_countries` | text[] null — for `geo_restrict`: ISO codes where it must not be served; null for `restrict` (worldwide) |
| `source_type`, `source_id` | `content_claim`/`authority_order`/…; `reference` copy for the application's audit |
| `statement_id` | the statement the user is/will be told with (null while the author is unknown) |
| `effective_at`, `expires_at` | |
| `supersedes_id` | the directive a `restore` reverses |
| `acked_at`, `ack` jsonb | the application's acknowledgement |

Application endpoints (service token, `first_party`, own application only):

* `GET /moderation/directives?after=<id>&limit≤200` → `{ directives: Directive[], nextCursor }` — oldest first; the
  application keeps a cursor and **polls at most every 60 s** (also on boot). It is the source of truth and is never
  swept: state of an entity = its latest directive.
* `GET /moderation/directives?active=true` — only unrevoked `restrict`/`geo_restrict` directives (reconciliation).
* `POST /moderation/directives/:id/ack` `{ "outcome": "applied" | "not_found" | "already", "author"?: { "userId": "<oxy id>" }, "files"?: [{ "fileId": "…" }], "appliedAt": ISO }`.
  `author` and `files` are how Oxy learns who to tell about a **page URL** (§3.1): Oxy cannot see who wrote a post.
  Idempotent.
* Push: for promptness Oxy also sends the directive id as a signed Security Event Token `…/events/moderation.directive`
  to the account-events webhook of the application — **not in the first release**: polling every ≤ 60 s is the
  binding contract; the push is a latency optimisation added later without changing the feed.
* For files hosted by Oxy Files nothing new is needed: `file.blocked` / `file.unblocked` webhooks already reach the
  application with its own `references` (`post:<id>`), Mention withholds the media (`oxyFiles/fileEvents.ts`).

What the application must do on each action:

* `restrict`: make the entity unreadable for everyone (Mention: `posts.status='restricted'`, purge caches, exactly as
  `ModerationEnforcementService` does for a `restrict` today), keep the data for audit.
* `geo_restrict`: do not serve it to readers whose **proven** country (Mention `readerCountry()`) is in
  `scope_countries`, in `readability.ts`, the feed SQL sources and public pages/embeds; elsewhere it stays visible.
  Unknown country ⇒ serve (a restriction is territorial; do not over-block).
* `restore`: undo the directive named by `supersedes_id`.

## 2. DSA art. 9 / 10 authority orders

### 2.1 Intake security (no new secrets)

* Orders are submitted **only by an authenticated Oxy account that is a registered authority operator**.
  Authentication is the existing Oxy session (email code/link sign-in — the authority officer signs in with their
  official mailbox).
* **The authority registry is the `authorities` table** (`db/schema/authorities.ts`), read by `services/legalModeration/authorityRegistry.service.ts`.
  It is **seeded at boot by an idempotent upsert** of the European Commission's Digital Services Coordinators
  (`config/authoritySeed.ts`; source <https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs>, read 2026-12-16): 26 rows
  `dsc-<cc>` with name, English name, country, `contact_url`, `website_domain`, `allowed_email_domains`, `kind='dsc'`,
  `source_url`, `source_fetched_at`, `status='registered'`. Poland is listed with no coordinator named, so nothing is seeded for PL.
  The Commission's page gives websites, not mailbox domains, so **no email domain is invented**. **The domain rule is Legal's
  (Legan):** a coordinator's mailbox domain is accepted **only** if it is the exact host of the official site the Commission lists
  for it (the host of its contact URL, a leading `www.` stripped, stored as `website_domain`) **or a subdomain of that host**.
  So `allowed_email_domains` is exactly `{website_domain}` for every seeded row (DE `dsc.bund.de`, LU `concurrence.public.lu`,
  SK `dsa-slovensko.sk`, ES `cnmc.es`, FR `arcom.fr`, …) with **no override**: no parent domain (`bund.de`, `public.lu`), no
  registrable-domain widening, no edit distance or other fuzzy match, and no other domain the authority also uses (`bnetza.de`,
  `concurrence.lu`, `rpms.sk` were removed). A mailbox elsewhere stays `pending_verification`. Re-read against the Commission's
  page on 2026-12-17: all 26 hosts match. (Belgium is the one coordinator the page lists on two hosts, `ibpt.be` and `bipt.be`: both count under the same rule,
  `ibpt.be` stays the primary `website_domain`, and its `allowed_email_domains` is `{ibpt.be, bipt.be}`; every other row has exactly one.)
  The boot upsert brings rows
  seeded earlier back to these values and never touches `callback_confirmed_at`.
  Rule: the account's **verified** email's domain must be in `allowed_email_domains` (a subdomain counts).
* **Seeding grants nothing.** An authority may send orders only once a callback through its PUBLISHED contact (`contact_url`) was
  recorded (`authorities.callback_confirmed_at`, §2.4). Art. 10 is OFF for every seeded coordinator (`order_kinds = {illegal_content}`):
  answering art. 10 orders automatically is a decision of the owner.
* The order's **contact address is the verified mailbox of the submitting account**, never a body field, so the
  acknowledgement cannot be redirected. It is stored sealed.
* No token to issue or store, no shared secret: nothing for an authority to lose or for us to rotate.
* Rate limit per account; every order and every action is in the append-only log.

### 2.2 Data

`authority_orders`:

| Column | Notes |
|---|---|
| `id`, `reference` (`ORD-XXXX-XXXX`) | |
| `kind` | `illegal_content` (art. 9) \| `information` (art. 10) |
| `authority_id`, `authority_name`, `member_state` | from the registry entry — never from the body |
| `submitted_by_user_id` | FK `SET NULL` |
| `contact_email_ciphertext` | sealed verified mailbox |
| `order_reference` | the authority's own reference (≤200) |
| `legal_basis` | the national provision (text ≤1000) |
| `statement_of_reasons_text` | the order's reasons as the authority gave them (art. 9(2)(a)) |
| `issued_at`, `received_at`, `deadline_at` | |
| `territorial_scope` | text[] ISO codes the order covers (art. 9(2)(a)(iii)); default `[member_state]`; **removal when scope is every EU state is not assumed** — default is geo-restriction to the scope |
| `action` | `geo_restrict` (the scope, the default) \| `remove` (everywhere; `worldwide_justification` required). For an Oxy **file** `remove` is a restriction in every country (`*`) enforced by the Worker; it does not put the bytes on the upload blocklist (that list belongs to claims) |
| `user_notice` | `allowed` \| `prohibited` \| `delayed` + `notify_after` |
| `state` | see below |
| `applied_at`, `ack_sent_at`, `confirmation_sent_at`, `failed_reason` | |

`authority_order_targets`: `{id, order_id, url, resolution: file|app_resource|account|unresolved, file_id?, sha256?, application_id?, entity_type?, entity_id?, directive_id?, enforced_at?, acked_at?, statement_id?}`.
`authority_order_events`: append-only (trigger-protected) log `{id, order_id, type, actor_user_id?, details jsonb, created_at}`;
types: `received`, `acknowledged`, `target_resolved`, `applied`, `directive_issued`, `directive_acked`, `user_notified`,
`user_notice_withheld`, `user_notice_released`, `effect_confirmed`, `information_provided`, `rejected`, `failed`.

State machine (`state`), as built:

```
intake ──nothing it names can be found──► rejected   (reason mailed to the contact)
intake ──► applying ──every target enforced──► confirmed   (effect mailed; `applied_at` = `confirmed_at`)
applying ──an application has not answered──► stays applying; `resume-open-authority-orders` retries each tick
information orders: intake ──► confirmed immediately (the data is read through the operator's GET)
```
A target the order names that matches nothing is closed with a note (`No Oxy file or registered application page matches this link`) and reported in the confirmation; the order is rejected only when NOTHING it names can be found.

Everything happens inside the request or the sweep, never in a queue a person reads:

1. `POST /authority-orders` validates, resolves targets (reusing `contentClaimUrls` for Oxy-file URLs, the app-URL
   registry of §3.1 for Mention posts, handle/id for accounts), stores order + targets + `received` event, and
   **sends the acknowledgement of receipt** (art. 9(4)/10(4)) to the contact via the mail outbox, in the same transaction.
2. For each target: file → block (`blockContentHash`-style, hash on `blocked_content_hashes` with `claim_id`
   replaced by `authority_order_id`, `files.status='blocked'`, `file.blocked` queued) for `remove`; for `geo_restrict`
   see §2.3. App resource → `moderation_directives` row `restrict`/`geo_restrict`; the application's ack triggers the next step.
3. When a target is enforced Oxy creates the **statement of reasons** for the affected author
   (`trigger='authority_order'`, `decision_basis='authority'`, `decision_automated=false`, `contest.kind='authority_redress'`,
   `redress[0] = { kind:'authority', authority, memberState, text: 'Contact <authority> (<member state>) or bring an action before a competent court of <member state>, …' }`) — **no jury appeal is offered**.
   `user_notice='prohibited'` stores the statement with `notice='withheld'`; `delayed` with `deliver_after`.
   `POST /authority-orders/:id/release-notice` (an operator of the same authority) releases it early. Endpoints: `POST /authority-orders`, `GET /authority-orders`, `GET /authority-orders/:id`, `GET /authority-orders/:id/information`, `POST /authority-orders/:id/release-notice`.
4. When every target is enforced the **effect confirmation** (art. 9(5)) is mailed to the contact: what was done,
   when, scope, per-target result, reference. `confirmed`.
5. Information orders (art. 10): the order names exactly one account (handle, id or verified email). Oxy assembles a
   **closed field set** — account id, handle, display name, account creation date, account status, primary email —
   (no IP: Oxy never stores one; no content) and exposes it only through `GET /authority-orders/:id/information`
   to the submitting operator. The user is notified (art. 10(5)) unless the order forbids it. **Decision for Nate:**
   automatic provision of subscriber data without review (the alternative is intake + notification only, with
   manual fulfilment, which contradicts the no-staff rule).

### 2.3 Geo-restriction at serving time (as built)

* **Application content** (Mention posts): `geo_restrict` directive (§1.5); the application enforces with its proven
  country.
* **Oxy Files** (`cloud.oxy.so`): the Worker is the serving point and knows `request.cf.country`. When an order (or
  a future geo statement) geo-restricts a file, the API records the restriction in `file_geo_restrictions
  {file_id, countries[], source_type, source_id, created_at, lifted_at}` and writes it onto the file's public
  R2 objects as custom metadata `geo-block: DE,FR` (original and variants; an in-place `CopyObject` with
  `REPLACE`d metadata), then purges their edge URLs. The Worker (`workers/cloud/src/index.ts`) answers
  `451 Unavailable For Legal Reasons` when `geo-block` contains `request.cf.country` — on a cache hit too, because the
  fill stores the value in a response header `x-oxy-geo-block`. Private/unlisted files are not served by the Worker;
  `GET /assets/:id/stream` and downloads are by owner/grant only and are not territorial.
* The Worker answers `451` **from the edge cache too** (the marker is a response header, `x-oxy-geo-block`, stripped before the response leaves), and refuses a viewer whose country it does not know (no data, `XX`, Tor's `T1`) whenever the object is marked at all (fails closed; `docs/engineering/file-country-restriction.md`, which also describes the application-set `geo-allow` marker). `s3Service.setObjectMetadata` rewrites the metadata in place (objects over 5 GiB are refused and retried by the sweep, which logs an error); the sweep `reconcile-geo-restrictions` re-marks every active restriction at least hourly, so a rendition made later is covered.
* **Not built:** lifting a restriction (an authority withdrawing an order) — the table has `lifted_at`, nothing sets it yet.

### 2.4 Who sent it: verification, `pending_verification` and the callback

An order is applied with nobody reviewing it, so its SENDER is established by automated checks and one callback record. No
staff review a case; the only manual act is the callback itself, recorded by a first-party service.

**Unknown or unverified senders are accepted and held**, not refused: `POST /authority-orders` records the order, acknowledges receipt
to the sender (existing mail outbox), mails `legal@oxy.so` through the same pipeline (purpose `authority_order_legal_notice`: the
sender's mailbox DOMAIN, the claimed authority, what to do — never the sender's address), and appends to the immutable log. The order
is then `pending_verification`: **no directive, no content or geo action, no statement to the user.**

Verification fields on `authority_orders`:

| Field | Meaning |
|---|---|
| `verification_status` | `unverified` → `email_domain_matched` \| `eidas_signature_valid` → `callback_confirmed` → `verified`; or `rejected` |
| `sender_email_domain` | the sender's verified mailbox domain (the order's identity while its authority is unknown) |
| `sender_domain_official` | the domain is an official government domain: a suffix of `OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES` (`.gob.es`, `.gouv.fr`, `.gov`, `.gov.uk`, `.europa.eu`, `.bund.de`, `.gv.at`, `gouv.*`/`gov.*` families…; a reviewed code constant), or the listed official site of a Digital Services Coordinator on the Commission's list: the sender's domain equals one of its listed sites or is a subdomain of one, nothing wider (Legal's rule, §2.1; `senderDomainIsOfficial`) |
| `sender_domain_matches_authority` | …and it is one of the authority's own `allowed_email_domains` |
| `eidas_signature_valid`, `eidas_evidence_ref` | a qualified signature on the order was validated. **Nothing validates one today** (no library in the repo checks a qualified signature against the EU trusted lists, and no paid service is used): the field exists, `validateEidasSignature` answers `valid: false`, and no order is ever marked so |
| `callback_confirmed_at/by`, `callback_contact_url`, `callback_contact_source` | a callback through the authority's PUBLISHED contact. `callback_contact_source` can only be `registry` (CHECK) and the URL is copied from `authorities.contact_url`: **a callback target taken from the order is refused** (the request body is strict; it cannot carry one) |

**Applicable only when** `(official domain AND matches the authority) OR a valid eIDAS signature` **AND** the callback is confirmed:
`verification_status = 'verified'` (a CHECK refuses `applying`/`applied`/`confirmed` on anything else).

How an order leaves `pending_verification` — automatically, once its facts exist:

1. `POST /authority-orders/internal/authorities` (first-party service, scope `authority-orders:verify`) **registers** the authority —
   name, its published `contactUrl`, `allowedEmailDomains`, kind, order kinds (default art. 9 only). Waiting orders from mailboxes on
   those domains are re-evaluated; registering alone applies nothing.
2. `POST /authority-orders/internal/:id/callback` records that the callback through the registry's published contact confirmed the
   order. It stands for the authority's later orders too (`authorities.callback_confirmed_at`), so a verified authority's next orders
   are applied at once. A callback for an order whose authority is not registered is refused (409).
3. `reevaluateOrder` recomputes everything from what is stored; a complete, verified order becomes `applying` and takes the existing
   apply path. The sweep (`reevaluate-waiting-authority-orders`) re-checks waiting orders so none is missed.
4. `POST /authority-orders/internal/:id/reject` ends an order whose sender could not be verified (the sender is told; nothing was applied).

The seeded coordinators (§2.1) start with no callback, so their first order is held until one is recorded. Art. 10 is off for every
seeded coordinator and for an authority registered by default (`order_kinds`); an art. 10 order from a sender whose authority may not
send it is refused. **No new automated disclosure of account data was added.**

### 2.5 Art. 9(2) / 10(2): an order that does not state everything

An order must state its legal basis, statement of reasons, territorial scope, an unambiguous identification of the content (exact links
Oxy can locate) and the redress available (art. 9(2)); art. 10 orders the legal basis, the reasons, the information sought and the
recipient. The schema therefore takes every element as optional and `missingOrderElements` decides; the territorial scope is no longer
defaulted to the sender's member state. If anything is missing the order is **not applied**: `needs_information`, an automatic reply
(purpose `authority_order_needs_information`) lists exactly what is missing, the log records it, and
`POST /authority-orders/:id/supplement` (the sender's authority) completes it — the order resumes by itself (`information_supplemented`,
then re-evaluation). `state` precedence: `needs_information`, then `pending_verification`, then `applying`.

Order states: `pending_verification`, `needs_information`, `applying`, `confirmed` (applied and its effect confirmed), `rejected`.

## 3. DMCA § 512(c)/(g)

### 3.1 Intake and automatic validation

Entry points, both ending in the same processor (`processCopyrightNotice`):

* `POST /content-claims` (existing, strict zod, used by the website form): for `kind='copyright'` the claim is no longer
  left `received`: the processor runs synchronously.
* `POST /content-claims/dmca-notices` (new, lenient: every element optional): so an incomplete notice from an API client
  receives the automatic reply instead of a bare 400.

§ 512(c)(3)(A) completeness checks (`validateCopyrightNotice` returns the **ordered list of missing/invalid elements**, each with a stable `code`
that the reply email and the API response render):

| § | code | Valid when |
|---|---|---|
| (i) | `signature` | non-empty electronic signature, ≥ 2 chars, and equals or contains the claimant's name (normalised) |
| (ii) | `work_identification` | `description` ≥ 20 chars **or** `originalWorkUrl` (https) present |
| (iii) | `material_identification` | ≥ 1 URL and **each URL locatable by Oxy** (Oxy file URL, or a page of a registered first-party app — §3.1.1). Unlocatable URLs are listed by index |
| (iv) | `contact_information` | name + deliverable email syntax; organisation optional |
| (v) | `good_faith_statement` | affirmed |
| (vi) | `accuracy_statement`, `authority_statement` | accuracy affirmed **and** `relationship ∈ {rights_holder, authorized_agent}` (authority to act under penalty of perjury — the current single `accurate` statement is split: `statements.authorizedUnderPerjury` is new and **optional for the legacy form**, which the validator treats as satisfied by `accurate` + a rights relationship, so today's website form keeps working) |
| — | `prior_counter_notice` | not a repeat of bytes already reinstated after a counter-notice by the same claimant unless proof of suit is attached (anti-harassment; otherwise a restore→re-notice loop defeats § 512(g)) |

Outcome:

* **Incomplete** → claim stored (`kind=copyright`, state `rejected`, `automated=true`, event `auto_rejected_incomplete` with `missing[]`),
  and the claimant (if an email is present) gets the automatic `claim_incomplete` email listing exactly the missing
  elements and how to resend. No takedown.
* **Valid** → **no human step**: targets resolved, blocked (§3.1.2), `received → actioned` in one transaction
  (`auto_validated` event), strike recorded (§3.5), uploader told with a SoR (§1.3: `trigger='content_claim'`,
  `decision_basis='automated'`, `decision_automated=true`, `detection_automated=false`,
  `ground_kind='illegal_content'`, `ground_code='copyright.dmca_512c'`, `legal_ground='17 U.S.C. § 512(c)'`,
  `contest.kind='counter_notice'`, url = the counter-notice form with `reference`), and the claimant gets
  `claim_actioned`. The claim is never `reviewing`.

Non-copyright kinds (trademark, privacy, illegal content, other) are **unchanged** and still reviewed by staff
(`content:claims`). **Decision for Nate** whether the no-staff principle extends to them; this design does not change them.

#### 3.1.1 First-party page URLs (what lets a Mention post URL be locatable)

`config/firstPartyContentUrls.ts` (code constants):

```
{ applicationId: '6a2f851751b784a86fd0e916' /* Mention */,
  hosts: ['mention.org','www.mention.org','mention.earth'],
  routes: [{ entityType:'post', path:'/p/:id' }] }
```
Mention must keep these URL shapes (or tell oxy to change the table in the same PR as it changes the routes).
A page URL resolves to target `resolution='app_resource'`. Oxy cannot see the post's author or media, so enforcement is a
`restrict` directive (§1.5) and **the application's ack returns `author.userId` and `files[]`**; on ack Oxy attaches those
files as claim targets (Oxy file bytes are then also blocked with the hash blocklist, so they cannot be re-uploaded), creates the
SoR for the author, links the strike. Until ack the post is already restricted by the directive; the claim stays `actioned`
with `pendingAck` visible in its events. A directive nobody acks (`not_found`) closes that target with no author to notify.

#### 3.1.2 Blocking

Reuses `blockClaimTargets` internals (hash on `blocked_content_hashes`, `files.status='blocked'`, `file.blocked`
events, CDN `leaveServing`) via an `actor = system` variant; no staff id.

### 3.2 Counter-notice, statutory clock, reinstatement

State machine (claim):

```
received ──auto valid──► actioned
received ──auto incomplete──► rejected
actioned ──owner counter-notice──► counter_noticed            (existing endpoint POST /content-claims/counter-notices)
counter_noticed ──no notice pending, nothing of the claim still blocked──► reinstated
counter_noticed ──no notice pending, a suit was filed, blocks stand──► upheld
counter_noticed ──no notice pending, blocks stand for owners who never disputed──► actioned   (they may still send a counter-notice)
```

Per **counter-notice** (`content_claim_counter_notices` gets `reinstate_at`, `reinstate_by`, `resolution`
`pending|reinstated|suit_filed`, `resolved_at`):

* On receipt (`T`): the notice is forwarded to the claimant at once (§ 512(g)(2)(B), existing
  `claim_counter_notice_copy`, now also containing the **proof-of-suit link**), `reinstate_at = T + 10 business days`,
  `reinstate_by = T + 14 business days` (Mon–Fri UTC, US federal holidays excluded, computed by `businessDaysAfter()`), and the
  owner is told the exact date.
* **Scheduler** (`queue/legalModerationSweep.queue.ts`, BullMQ repeatable `every 60 s`, in-process fallback; exactly-once
  by a conditional `UPDATE … WHERE resolution='pending' AND reinstate_at <= now()`): at `reinstate_at`, unless the claimant
  has sent proof of suit, the notice's files are restored (the `reinstateContentClaim` machinery, scoped to the
  notice's files, hash stays blocklisted while another row of those bytes is blocked), `resolution='reinstated'`, owner
  and claimant told. The sweep alarms (error log + metric) for any notice within 24 h of `reinstate_by` still unprocessed.
* **Proof of suit**: `POST /content-claims/proof-of-suit` `{ reference, token, counterNoticeId, court, caseNumber, filedOn, statement, signature }`.
  `token` is an HMAC (derived server key label `contentClaimProofOfSuit`, no env) bound to claim + notice, sent only inside the
  claimant's copy of the counter-notice; the owner, who also knows the reference, cannot forge it. Valid proof
  before `reinstate_at` ⇒ `resolution='suit_filed'`, content stays down, owner told, jury dispute ignored for availability. Proof
  after reinstatement is not accepted by this endpoint (the claimant starts a new notice, §3.1 `prior_counter_notice`
  demands proof of suit for the same bytes).

### 3.3 How the jury outcome and the statutory timeline interact (binding definition)

The statute fixes **when** content is restored; the jury never moves that date. Two independent tracks:

1. **Availability track — statutory, deterministic, jury-independent.** Restore on day 10 (business) unless the claimant
   proves a suit before then. Never earlier than 10 (so the claimant keeps their window, § 512(g)(2)(C)) and never later than 14 without suit.
2. **Accountability track — the jury.** When a counter-notice is received Oxy also opens a CrowdSource case
   (`custom.oxy.copyright_dispute`, allegation `other.policy_specific`) with the claimant's identification of the
   work and the owner's statement, **names removed**, through `crowdSourceForOxyService`. The jury decides whether the
   notice or the counter-notice is right. The verdict (`GET /v1/cases/{id}` polled by the sweep; no webhook endpoint
   or secret needed) only changes consequences that are Oxy's own to decide:
   * `no_violation` (counter-notice right) → the strike for this claim is `reversed`; the owner is told (SoR event `contest_decided: overturned`);
     if the verdict arrives **before** `reinstate_at` nothing is restored early (the date is statutory); it simply is the date.
   * `violation` (notice right) → the strike is `confirmed` even though the content comes back on day 10 if no suit
     is filed; the claimant is told a jury found infringement (so they know a suit is the way to keep it down);
     the owner is told with reasons (`contest_decided: upheld`); content that already came back **stays up** — the jury cannot override § 512(g)(2)(C)
     and Oxy does not take a second, terms-based action on the same copy.
   * `inconclusive`/anything else/CrowdSource unreachable → strike follows the default (§3.5); statutory track unaffected.

A jury never delays reinstatement; an unavailable jury never blocks it.

### 3.4 Data changes (claims)

* `content_claims`: `+ automated boolean not null default false`.
* `content_claim_targets`: `resolution` gains `app_resource`; `+ application_id, entity_type, entity_id, directive_id`;
  CHECKs updated.
* `content_claim_counter_notices`: `+ reinstate_at, reinstate_by, resolution, resolved_at`, and `target_ids` (the pages the notice covers; `cardinality(file_ids) + cardinality(target_ids)` is 1–50). A notice reinstates only ITS files and pages, so two owners of the same bytes each get their own statutory dates.
* `content_claim_suit_notices` (new, sealed like counter-notices): court, case number, filed-on, statement, signature.
* `content_claim_events.action` adds `auto_validated`, `auto_rejected_incomplete`, `directive_issued`, `directive_acked`,
  `reinstatement_scheduled`, `proof_of_suit_received`, `reinstated_by_schedule`, `jury_dispute_opened`, `jury_decided`.
* Emails: the incomplete-notice reply, the claimant's jury update and the repeat-infringer warning go through the moderation mail outbox (`dmca_notice_incomplete`, `dmca_claimant_update`, `repeat_infringer_warning`); the owner's removal email is the statement of reasons for every claim now (the old `content_blocked` email is no longer sent); the claimant's copy of a counter-notice carries the proof-of-suit link. Staff are not alerted to a counter-notice on an automated claim.
* Staff endpoints answer `409 CONTENT_CLAIM_AUTOMATED` for an automated claim: nobody reviews it.
* `content_claim_targets`: `+ author_user_id` (from the application's acknowledgement).

### 3.5 Repeat infringer policy (§ 512(i)) — constants in code

`services/dmca/repeatInfringerPolicy.ts`:

```ts
export const REPEAT_INFRINGER_POLICY = {
  uncontestedConfirmAfterDays: 30,   // a takedown the owner never answers becomes a confirmed strike
  windowDays: 730,                    // strikes older than this stop counting
  warnAtConfirmed: 2,                 // SoR-style warning (DSA art. 23 prior warning)
  suspendAtConfirmed: 3,              // upload suspension
  suspensionDays: [30, 90],           // 3rd strike: 30 days; 5th+: 90 days (suspensionDays[i])
  suspendAgainAtConfirmed: 5,
  terminateAutomatically: false,      // never automatic
} as const;
```

`copyright_strikes {id, user_id FK cascade, claim_id FK restrict, counter_notice_id?, status pending|confirmed|reversed, confirm_after, confirmed_at, reversed_at, created_at}` unique `(claim_id, user_id)`.
Pending until: confirmed by (a) the owner not answering for `uncontestedConfirmAfterDays`, (b) proof of suit, (c) a jury `violation`;
reversed by (d) a jury `no_violation`, (e) the claimant withdrawing (not yet a feature). A reinstatement on day 10 without suit and without
a jury verdict leaves the strike pending until the jury decides or, if CrowdSource never answers within 60 days, it is
reversed (benefit of the doubt to the account).
`account_limitations {id, user_id, kind='upload_suspension', starts_at, ends_at, statement_id, strike_ids[], lifted_at}`; the upload chokepoint
(`fileRepository.insertFile`, next to the blocked-hash check) refuses with `403 ACCOUNT_UPLOAD_SUSPENDED`. Creating one writes an `account_limited` SoR
(`trigger='repeat_infringer'`, `decision_basis='automated'`, `contest.kind='jury_appeal'`, `handler='oxy'` — appealable through
`POST /moderation/statements/:id/appeal`). **Account termination is never automated.** (Decision for Nate if he wants it.)

### 3.6 Jury disputes table (Oxy-handled appeals and counter-notice disputes)

`moderation_jury_cases {id, kind: copyright_counter_notice | statement_appeal, statement_id?, counter_notice_id?, claim_id?, subject_user_id, status: sending | in_review | decided | failed, remote_case_id?, outcome?, decision jsonb, attempts, sync_after, created_at, updated_at}`.
Worker (same sweep) opens (`sending`, retried with backoff — the case id is idempotent via `Idempotency-Key = report.<id>`), polls
(`in_review`), and on `decided` applies the consequence (§3.3 or, for a `statement_appeal`, creates the follow-up event
`contest_decided` and — if overturned — lifts the account limitation and writes `restriction_lifted`).
Gateway: `services/legalModeration/crowdSourceDisputeGateway.ts` (like `aidReviewGateway.ts`).
**As built:** the sweep opens a case every minute it is `sending` (backoff 1 min doubling to 6 h, given up after 25 tries), reads it every 15 minutes, and takes a decision with an `outcome` as the verdict (`violation` / `no_violation`, anything else is inconclusive). The jury reads two paragraphs — the rights holder's description of the work and the poster's description and explanation — **with no name, address, email or account id**.

**Deployment dependency (not code):** CrowdSource must have a tenant for the Oxy workload application
(`bootstrapFirstParty`, `docs/integration.md` there); until it does the open call fails, cases stay `sending`, the statutory track is unaffected and
no strike is ever confirmed on a jury basis (they time out to the default above). CrowdSource also cannot show **user-owned file bytes** to a
jury (its evidence check requires files owned by the tenant), so the dispute case is text-only until it can.

## 4. Triggers: who creates which statement

| Trigger | Creator | `decision_basis` | Contest |
|---|---|---|---|
| Valid DMCA notice auto-blocks content | oxy `processCopyrightNotice` | `automated` | `counter_notice` |
| Staff-reviewed claim (non-copyright) blocks a file | oxy `blockClaimTargets` (existing path, now also SoR) | `staff` | `counter_notice` (copyright/trademark) / none (child safety: owner is not told) |
| Authority order applied | oxy `authorityOrders` | `authority` | `authority_redress` |
| Repeat-infringer upload suspension | oxy strike sweep | `automated` | `jury_appeal` handler `oxy` |
| CrowdSource jury verdict on Ethos/community decision | **Mention** (it holds the content and the case) | `jury` | `jury_appeal` handler `application` |
| Oxy applies a conduct consequence from a CrowdSource decision (`moderationEthos.service`) | oxy | `jury` | `jury_appeal` handler `application` (the decision's tenant) |
| Any other application's automated action | that application | `automated` | its own |

## 5. Oxy implementation plan (PRs)

1. **Shared SoR + mail outbox + directives + design doc** — contracts, schema, services, routes, worker, wiring into `blockClaimTargets`, tests.
2. **DMCA automation** — validator, auto-takedown, app-resource targets, counter-notice scheduling, proof of suit, strikes/limitations, jury dispute gateway, sweep.
3. **Authority orders** — registry, intake, geo-restrictions (API + `workers/cloud`), acknowledgement/confirmation mail, user notice, information orders.

## 6. What Mention must implement

1. **SoR calls** (§1.3) from `ModerationEnforcementService` for `restrict` and demoting actions, with the idempotency key above; stop relying on silence.
   Persist `statementId` on the `moderation_enforcements` row.
2. **Appeal screen** `packages/frontend/app/moderation/appeal/[id].bloom` → `components/Moderation/AppealScreen.bloom`:
   loads `GET /moderation/statements/:id` from Oxy with the user's session; shows what/why/automated-or-jury/redress; if
   `contest.handler === 'oxy'` posts `POST /moderation/statements/:id/appeal` to Oxy; if `'application'` posts to Mention's own backend
   `POST /moderation/appeals { statementId }` (§1.3). Deep links in §1.2 must open it (`bloom.json` already owns host `mention.org`, scheme `mention`). Locale strings in `locales/*.json`.
3. **Directive poller** (§1.5): cursor table, ≤ 60 s interval, `restrict`/`geo_restrict`/`restore`, `ack` with `author`+`files`. Mount nothing new inbound.
4. **Geo gate**: a `post_geo_restrictions` table checked in `readability.ts`, the feed SQL sources and public page/embed paths using `readerCountry()`.
5. **Report flow**: add a `copyright` report category that sends the reporter to Oxy's DMCA form (`https://oxy.so/transparency/legal/…`) rather than the jury queue (copyright is not a CrowdSource taxonomy code), and `legal_referral` stays for `child_safety`.
6. **Keep post URLs stable**: `https://mention.org/p/<id>` (§3.1.1).
7. In-app notification: Oxy already creates the Oxy-side `system` notification and push (the user sees it in Commons and every client of the Oxy notifications API); Mention **may** mirror it into its own `notifications` (needs a non-actor `moderation` type and a `NotificationRow` case) — optional, not required for compliance.

## 7. Decisions that need Nate

1. Authority registry contents (Legal's list); intake is inert in production until supplied.
2. Whether art. 10 information orders are fulfilled automatically (closed field set) or intake-only.
3. Whether staff-less handling extends to trademark/privacy/illegal-content/other claims (today still staff-reviewed).
4. Automatic account termination for repeat infringers (designed as off; suspension only).
5. CrowdSource tenant for Oxy's workload (`bootstrapFirstParty`) and its inability to show user-owned bytes to a jury.
6. The appeal screen lives in Mention (`mention.org`); users of other apps are deep-linked there until a neutral Oxy page exists (accounts app is out of scope).

## 8. What is built, and what is not (end of the first release)

| Piece | oxy PR | Status |
|---|---|---|
| Statements of reasons, mail outbox, directives, sweep clock | #2697 | built |
| DMCA automation: validator, auto-takedown, pages through directives, statutory clock, proof of suit, jury disputes, strikes, upload suspension, statement appeal | #2698 | built |
| Authority orders (art. 9/10), acknowledgements and confirmations, geo-restriction of Oxy files and the cloud Worker | #2699 | built |
| Authority registry: the 26 Digital Services Coordinators seeded into `authorities` | #2717 | built (seeding grants nothing: §2.1) |
| Pending verification, the verification model, the callback, art. 9(2)/10(2) validation (`needs_information`) | this stack's PR B | built (§2.4–2.5); eIDAS validation is not |
| Directive push (signed event to the application's webhook) | — | not built; the polling feed is the contract |
| Lifting a territorial restriction / withdrawing an order | — | not built |
| Neutral Oxy appeal page (the accounts app is out of scope) | — | statements deep-link to Mention's screen |
| Mention side (§6) | Mention thread | not in this repo |
