# Changelog: `@oxy.so/api`

## Unreleased

### Deleting an account reaches the tabs that are not on screen

- A deletion took the account off every device that listed it and told none of them, so a background tab kept showing the deleted account until it was focused. Each device now gets the same `session_state` push a sign-out sends, and its open tabs drop the account at once, without waiting for a request to fail. No migration.

### A checkout nobody paid no longer blocks deleting an account

- Opening a checkout reserves a pending intent, and any pending intent refused `DELETE /users/me` with a generic 409 until Peable's session expired about a day later. The deletion now asks Peable: an open session is expired there (which cancels a payment the person started and did not finish), a session whose response was lost is found first, a reservation with no session is closed, and a payment that did go through is recorded. Oxy One, standalone plans and credit packs alike. No session is ever opened and nothing is charged.
- Only a payment already moving still refuses, with 409 `CHECKOUT_PAYMENT_SETTLING`. When Peable cannot be asked the answer is 503 `CHECKOUT_STATUS_UNAVAILABLE` and nothing is deleted. A live subscription answers 409 `SUBSCRIPTION_ACTIVE`, and is checked first, so a deletion refused for it calls nothing off.
- A checkout the person confirmed and never paid is closed once Peable voids its first invoice. It stayed pending for good, because its expired session had a subscription. No migration.

### Mail to `support@oxy.so` also reaches Gemies, and Gemies answers from it

- A non-spam message to `support@oxy.so` (plus-tags included) is still delivered to the `oxy` mailbox exactly as before, and is now also queued for Gemies (`POST /support/inbound-email`) in the same transaction, through the existing Inbox event outbox. A 4xx other than 408 and 429 dead-letters that delivery at once; ordinary Inbox events keep their retries.
- `POST /support/email` sends a support reply for the Gemies backend, and nobody else, from `support@oxy.so`: queued in `email_outbox`, filed in the mailbox's Sent folder, idempotent per `Idempotency-Key`. See `docs/EMAIL.md`.
- Outbound mail passes display names to the mailer as data, so a name with a comma (`Doe, Jane`) no longer splits into extra recipients.
- SES bounces and complaints about mail sent from an alias (`support@`, `legal@`) are attributed to the mailbox behind it instead of being dropped.
- Operator key `support.operate` on Gemies and on Alia, the application Gemies' backend attests as. Run **Seed Oxy applications** to declare it. No migration.

### Deleting an account no longer reads every file on the platform

- `recordAccountStorageDeletion` looks up the account's applications first and finds its files by owner and application id, both indexed. The single query with a subquery read all of `files` (11.6M rows, about 19 of the 22 seconds `DELETE /users/me` took) while the person waited. The same assets are recorded. No migration.

### A person in an Oxy app gets the follow target of a topic from `POST /v2/follow-targets`

- `POST /v2/follow-targets` with `kind: "oxy.topic"` answers a person in one of Oxy's own apps with the platform's target for that topic, as `POST /topics/:slug/follow-target` does. A web sign-in makes the shared Oxy session, which belongs to no application, so the route refused it with 403 "This session was not created through an application authorization" although the same session may follow the target. Only the URI is read, it must name an existing topic (400, 404), and the stored snapshot is the catalogue's.
- Nothing else opens: every other kind, namespaces, kinds and third parties stay on the application authorization and its `follow-targets:register` grant.

### The owner's profile carries the saved locations

- `GET` and `PUT /users/me` answer `locations` (oldest first) and `primaryLocation`, the name of the first. Both were written and never read back, so an app showed "Not set" after a save. They go to the account's owner only; no other viewer's answer changes. No migration.

### A deleted account's media is purged from the Cloudflare edge, and the purge is tracked

- The account-storage deletion worker (`accountStorageDeletion.worker.ts`) now owes the `cloud.oxy.so` purge as durably as the delete: it records each public object's URL before deleting it (new table `storage_object_deletion_purges`, migration 0327), purges them 100 to a request with the existing Cloudflare helper, and completes a row only when none is owed. A failing purge leaves the objects deleted, the remaining URLs recorded and the row retrying on its usual backoff. A spelling a live asset with the same bytes still uses is never deleted, so its URL is never purged. No new environment variable or secret. See `docs/identity/account-storage-deletion.md`.

### A person's name is a real name

- Native writes (`PUT /users/me`, account create and update) refuse a personal name the rule in `@oxy.so/core` 7.81.0 refuses (`isValidDisplayName`): letters, the marks on them, spaces, hyphens between letters, apostrophes and periods after a letter; no emoji, digits, symbols, superscripts or fancy fonts. Hyphens and periods, refused until now, are accepted. The 400 is unchanged and gains `details: { field: "name.first" | "name.last" | "name.displayName", reason: "invalidChars" | "invalidTitle" }`.
- Synced names (ActivityPub, Bluesky, X, Threads, Instagram) are cleaned with core's `cleanDisplayName`, which maps compatibility letters to plain ones (`ᶜʸⁿⁱᶜⁱˢᵐ` → `cynicism`) instead of keeping them. A name with nothing real left is stored empty and apps show the handle.
- `scripts/clean-account-names.ts` (workflow **Clean account names**) cleans every stored name, native and synced, by the same rule: dry run by default, resumable, time-budgeted, conditional writes and cache invalidation. No migration.

### Video captions and custom posters (`/assets/:id/captions`, `/assets/:id/poster`)

- `GET /assets/:id/captions`, `PUT` and `DELETE /assets/:id/captions/:lang`: the owner uploads a WebVTT or SubRip file (converted to WebVTT, at most 512 KiB, 50 languages) per BCP 47 language. A track is a `captions_<lang>` rendition in a directory of the row's own, so `cloud.oxy.so/<id>?variant=captions_<lang>&revision=<readyAt>` serves it like any other.
- `PUT /assets/:id/poster` (`{ timeSec }` or `{ imageFileId }`) and `DELETE /assets/:id/poster`: the owner picks a frame (decoded with ffmpeg) or one of their images as the poster; the video's image sizes are rendered from it and carry its ready time as their revision. The automatic frame stays the default and comes back on reset.
- Captions and custom posters belong to one row, not to its bytes: a content twin never receives them (and never overwrites its own), the owner split leaves them behind, and a re-encode keeps the custom poster.
- `POST /assets/service/by-ids` adds `captions`, `posterRevision` and `posterUrl` for a video, each absent when there is nothing to say: every other response is unchanged.
- Automatic captions: the asset worker has a speech-to-text step after the ladder (`services/autoCaptions.ts`), off while `AUTO_CAPTION_TRANSCRIBER` is `null`. Kaana's transcription answers without cue timings and only Alia's relationship admits it, so turning it on needs both. No migration.

### Verification cannot be requested (`POST /users/verify/request` answers 410)

- Verification comes from an account's reputation; it cannot be requested or bought. The route only logged the request and stored nothing, so no data or job goes with it. It now answers `410 VERIFICATION_REQUEST_RETIRED` to every caller, signed in or not, and reads nothing. Its body schema (`verifyRequestSchema`) is gone. Reputation-based verification is unchanged.

### The in-app Terms and Privacy Policy notice is retired

- `GET /users/me/terms-notice` answers `{ "notice": null }` to every account, including one that already has a row, and records nothing. `POST /users/me/terms-notice/dismiss` checks the version (`409`, `400`) and records nothing. Both routes stay for shipped apps. No migration; existing rows and the sign-up acceptance are unchanged.
- The notice email job now creates an account's row in the transaction that sends to it, so a failed send leaves no row behind.

### Existing accounts get a 30-day advance notice of the unified Terms and Privacy Policy

- `GET /users/me/terms-notice` and `POST /users/me/terms-notice/dismiss`, over `account_terms_notices` (migration 0287, expand-only). The first read of an existing personal account starts its notice; an account created at sign-up records acceptance and is told nothing.
- `scripts/send-terms-notice-emails.ts` sends the notice email (`--dry-run` or `--confirm`). Nothing runs it: [docs/auth/terms-change-notice.md](../../docs/auth/terms-change-notice.md).

### A sign-in request is approved only by its public code (`POST /auth/session/authorize/:sessionToken` answers 410)

- The route approved a pending request by its SECRET `sessionToken`. The requester chooses that token at `POST /auth/session/create` and claims the session with it. A link such as `auth.oxy.so/authorize?token=<attacker's token>` therefore let a signed-in person approve someone else's request in one click, and the link's author then claimed a session on that person's account (login CSRF, security audit H2). The route now answers `410 session_token_approval_retired` to every caller and changes nothing.
- Approval goes only by the public `authorizeCode`: the IdP `/device` page (`POST /auth/session/authorize-code/:authorizeCode`, behind an un-defaulted acknowledgement and the comparison code the requesting device shows) or Commons' key-signed approval. The SDK never sends the token anywhere but the requester's own status, claim, cancel and finalize calls, so no first-party SDK flow changes. `auth.oxy.so/authorize?token=` shows a refusal and does nothing; the legacy Oxy Accounts QR and deep-link screen (`oxyaccounts://authorize?token=`) gets the 410.

### Profile lookups by handle are their own service rate-limit surface (`middleware/security.ts`)

- `GET /profiles/username/*` from a service credential is charged to `<appId>:profile-lookup` instead of the application's `api` budget, with the same 60,000 per 15 minutes every surface has. These lookups are paced by who opens an application's public profile and post pages, crawlers included: on 2026-12-01 one crawl fetched ~12,700 of Mention's profile pages in 2.5 minutes, each a lookup on the budget Mention's feeds, hydration and media share. Over 2026-11-24..12-01 they were ~18% of Mention's `api` calls; at most 1,025 a minute and 10,322 in 15 minutes. `/profiles/resolve` (discovery) and `/profiles/search` stay on `api`. Browser and user-session traffic is unchanged.

### `oxy:user:invalidate` is published only when a federated write changed something (`utils/observedUserWrite`)

- The federated refresh published three events per refresh (canonical, source and identity ids, usually one account) even for an identical source profile; the avatar worker published on a 304, on a kept mirror and on a re-download deduplicated to the stored file. Each write now compares the row it produced (`UPDATE … RETURNING`) with the row it locked before (`SELECT … FOR UPDATE`) and publishes once per distinct account only when a column another app can read moved. Only the fetch clocks, validators, retry state and `updated_at` are excluded; merges, renames, new identities, claims, the Meta proof and a failed links write always publish. Event format unchanged. A retry-sweep failure that clears a legacy remote-URL avatar now publishes (it published nothing).
- New EMF metric `Oxy/Identity` `IdentityWriteInvalidation{Source, Outcome}` counts published versus unchanged decisions.
- A merge now also publishes the ids it folded away (the legacy account, and any id whose redirect pointed at it), so a consumer holding one drops it; a merge that already happened publishes nothing. The Instagram/Threads proof now publishes the counterpart account it registers when that registration changed something, compared exactly as the source's (`Source=meta_proof`); an identical counterpart publishes nothing.

### The federation connector's follow feed (ADR 0069; contracts 7.11.0; no migration)

- `GET /federation/follow-changes`, `POST /federation/follow-states` and `GET /federation/follow-edges`: which local accounts' follows of remote accounts changed, what is true of a pair now and every such edge. Answered only to the attested workload of Mention's backend task, naming no account. Read only: no follow event is marked and the follow outbox worker is not involved. Inbound federation follows are never returned.
- A state says whether the target is `remote`, `moved`, `local` or `deleted`, and answers the follow, ids and actors only for a follower that is not remote and a `remote` or `moved` target, counting the target's remote accounts only; block and account status only for a `remote` one.
- Removing a `user_follows` edge that has no relationship (account unfollow, bulk unfollow, v2 unfollow, a verified Move) now writes its `follow.removed` event; it used to disappear unannounced.
- Adding a `user_follows` edge over a relationship that was already there (an account follow, a verified Move) now writes its `follow.created` event.

### `POST /safety/service/trend-eligibility` (first-party workloads only)

- Which of up to 500 accounts may be shown as a trending person because others mention them. Eligible means a local, personal, discoverable account that is not a minor (a missing date of birth is not a minor, ADR 0068 section 4), not private, shows its profile and accepts mentions. The answer is the eligible subset only: no age, no flag, and no reason an account is missing. Mirrors `/safety/service/quiet-hours`; no migration.

### Topic follow targets are registered by Oxy, not by the person (`POST /topics/:slug/follow-target`)

- Following a topic needs a follow target. The only route that registered one, `POST /v2/follow-targets`, is the application registry (`requireRegistrar`: an external application session, `follow-targets:register`, and the application owner's admin role), so every ordinary person got "Following topics isn't available for this account" in Mention's interests picker. Oxy now registers the `oxy.topic` target from the topic itself: any signed-in caller, slug only, 404 for a topic that does not exist, platform-owned (`provider_application_id` NULL), a merged topic answers with the target of the topic it was folded into. Idempotent on the URI `https://oxy.so/topics/<slug>`.

### The file retention pass collects only cache files no holder points at (`federationCacheOrphans`)

- `federationCacheExpiry` (by `created_at`) is replaced by the opt-in `federationCacheOrphans`. Mention owns its cache's idleness (`federated_media_cache.last_accessed_at` and its eviction job); Oxy now removes only an active `__federation_media_cache__` file that nothing on the platform holds and that every declared holder application answers it no longer points at (`files.holders_query`, signed like a file event, to its verified file-events endpoint, `services/federationCacheHolders.service.ts`). A holder that does not answer keeps every file (fail closed). `--cache-ttl-days` and the workflow's `cache_ttl_days` are gone.
- A cache file handed out within the last hour is never a candidate, and an upload that returns an existing cache row stamps its `updated_at`, which the removal re-checks under the row lock, so an entry re-cached after the answer is kept.
- `POST /assets/service/cache` accepts only the declared holders (`FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS`: Mention), since a cache file records no uploader.
- The summary adds `holders` (asked, held, unanswered) and `coverage` (`scanned` against the planner's `files` estimate). The workflow takes a `window` (UTC hours, default `1-7`); with `max_batches` empty a report walks the whole table, so its totals are real rather than a slice of the lowest ids.

### The catalogue learns: relations and automatic merges (ADR 0060, migration 0273, phase `pre`)
- A fleet-wide batch (every 6 hours, one task at a time through an advisory lock; off with `TOPIC_LEARNING_ENABLED=false`) rebuilds `topic_relations` from the counters and then merges topics that are one.
- Merges are automatic and reversible: the shorter name is folded into the longer one when its words are contained and their neighbourhoods match (cosine of co-occurrence vectors, with a margin over the runner-up so `Sánchez` is not guessed between two people). Every run re-scores every live merge and undoes it below a lower threshold. The decision, its evidence and its history are in `topic_merges`; `topics.merged_into_id` is the only pointer, counters are never rewritten.
- A merged topic is served as the canonical one (`GET /topics/:slug`, `resolveNames`, `related`) and hidden from lists and search.

### Topic observations and related topics (ADR 0060, migration 0272, phase `pre`)
- `POST /topics/observations` (staff or service): counts which topics co-occur in items a product reports, into `topic_volumes` and `topic_pair_counts`, in bulk.
- `GET /topics/:slug/related`: one indexed read of `topic_relations`. Nothing fills it until the rebuild batch ships, so it answers `[]` for now.
- `resolveNames` is one read and one insert per call, and resolves a name by stored name, by accent-folded handle (`Pedro Sánchez` = `pedro sanchez`) or by `aliases`. Handles keep accents folded instead of dropping the letter, and a name with no Latin letter gets a stable `t-<hash>` handle instead of colliding on `''`.
- `topics_aliases_idx` (GIN) serves the alias lookup.

### People search can ignore accents and letter forms (stage 3, off by default)

- With `PEOPLE_SEARCH_FOLDED=enforce`, once the documents are ready, `GET /profiles/search`, `GET /search` and `POST /users/search` match and rank over the folded documents: `facu diaz` finds `Facu Díaz`. The folded query reads one table, `people_search_documents`, and `users` only for the accounts of the page. `shadow` serves the previous query and logs a sampled comparison. Unset or `off` serves the previous query. Set it as a repository variable and run Deploy to AWS.

### People-search documents carry what a search tests and orders by (version 2)

- Migration 0269 (`pre`) adds `listable`, `type`, `kind`, `rank_weight` and `username_length` to `people_search_documents`, points the `users` triggers at version 2 of the account document and drops the version 1 account functions. A change of an account's status, privacy, kind, type or reputation now writes its document too.
- The backfill fills version 2 under its own state row, so it must reach production before the first backfill run (2026-12-01 02:00 UTC) or the table is filled twice. Search does not read the documents yet.

### People-search backfill (stage 2 of accent-insensitive search)

- The API fills and verifies the people-search documents itself, one throttled batch at a time across the fleet (`services/peopleSearchBackfill.service.ts`), and marks them ready after a pass that finds nothing to write. Search does not read them yet.
- It is on by default. Set the repository variable `PEOPLE_SEARCH_BACKFILL=off` and run Deploy to AWS to pause it; clear it and deploy to resume.
- It starts no batch from 2026-11-30 01:59 to 07:00 UTC, nor in the windows of `PEOPLE_SEARCH_BACKFILL_BLOCKED_UTC` (for example `13:00-21:00`).
- Pace: 100 source rows a batch, at most 300 written documents and about 2 MiB of server WAL a second; every failed batch rests 30 s, doubling to 10 minutes. It also waits while commits queue for the standbys or a standby lags (as far as its role can see).

### People-search documents (stage 1 of accent-insensitive search; nothing reads them yet)

- Migration 0267 (`pre`) adds `people_search_documents`, `people_search_places` and `people_search_backfills`, their indexes built while the tables are empty. 0268 (`pre`) adds the fold function and the triggers that keep the documents equal to `users` and `user_locations` (`db/schema/peopleSearchTriggers.ts`). No row of an existing table changes.
- From then on, an insert and a change of a searched value also write a document, in the same transaction. Existing rows are filled by the backfill of the next stage.

### The file retention pass (draft; deleting production rows is the owner's decision)

- `scripts/file-retention.ts` (dry run unless `--apply --confirm=delete-file-retention-rows`; in production the `file-retention.yml` ECS one-shot) walks `files` by primary key in bounded windows, inside 01:00-07:00 UTC, backing off and stopping when batches get slow, resumable from the `lastFileId` it prints. Steps: `tombstoneRenditions` (a tombstone's `file_variants` and `file_sources` rows, after making sure its variant directories are owed a delete), `unusedRenditions` (all but one ladder rendition ROW per directory of an image of an account or application unused for 30 days; the objects stay and the rest render again on first read), and the opt-in `federationCacheExpiry` (a media-cache entry cached more than 90 days ago that nothing holds, tombstoned and purged). Nothing referenced, nothing an open claim holds, no original, no video/audio rendition and no other platform namespace is ever touched (`services/fileRetention.service.ts`).
- `FILE_IMAGE_EAGER_VARIANTS` (comma-separated ladder rungs; unset = the whole ladder, unchanged) lets an image upload render only some rungs eagerly; the others render on their first request.

### The Oxy Keychain, step 1: the server (ADR 0063)

- Six tables (`keychain_vaults`, `keychain_roster_entries`, `keychain_members`, `keychain_wraps`, `keychain_items`, `keychain_enrollments`; migration 0242), all under the vault and the vault under the account (`ON DELETE CASCADE`); a member's device session is `ON DELETE SET NULL` (orphaned, served nothing). Enrollments are swept a day after they expire.
- Routes under `/keychain` (`docs/identity/keychain.md`): the vault and its signed roster, wraps, enrollments with a compared code, items synced by revision with tombstones, and the reset. Every route is a personal account acting as itself through a device session, first-party or the platform's `host.self` token. The server verifies the roster's JCS bodies, Ed25519 signatures (strict; usable keys only), chain and signer rules (a `remove` or `recovery` followed at once by a `generation`, as the SDK's `verifyRoster`), the wraps and the enrollment commitment on every write, in one transaction under the vault's lock.
- `DELETE /keychain` needs a fresh `reset_keychain` re-verification, or, on an account with a linked root, a one-use root proof (`keychain_reset`, from `POST /identity/proof-challenge`).
- Account deletion deletes the keychain too (an archived account keeps its row, so the cascade alone would not).

### Device sign-ins handed to third parties before #2215 are ended (owner step)

- `scripts/revoke-third-party-device-signins.ts` (dry run unless `--apply`; `--auth-sessions-only` for the precise record alone; prints counts only) finds every device (QR) sign-in a non-official application received before #2215 (claimed `auth_sessions`, and, since those are swept an hour after their deadline, the `"<application> App"` session and `device_added` trail entry every approval wrote; a label an official application also produces is skipped) and ends its claim-only device: every account signed out of it, its restore secrets, join codes and background secret revoked, its sessions ended and announced, one `device_removed` entry on each affected account's security trail. Idempotent. Run as a one-off task from the API image.

### No backup on record means no upload without the person (owner's decision, 2026-11-07)

- `POST /identity/backup` where the account has NO backup row (never made, or deleted before deletions were recorded) stores nothing without `optIn: true` (409 `IDENTITY_BACKUP_OPT_IN_REQUIRED`, asking an older Commons to update). Re-sealing a backup the account has, current or superseded, needs no opt-in.
- `POST /auth/rotate/complete` supersedes the backup whatever its envelope version (a version 1 backup was deleted), so the rotation's re-seal still finds the row and the replaced key keeps an off-device copy until it lands.

### Security (device sign-in is an official application's only)

- **A third party never claims the shared session.** `POST /auth/session/create` without an `oauth` binding answers `403 third_party_device_sign_in_denied` for an application that is not official (`isTrustedApplication`); every approval (`/session/authorize/:token`, `/session/authorize-code/:code`, the key-signed Commons approval) re-reads the registry and mints nothing for one, and `POST /auth/session/claim` refuses an application demoted since approval and ends the session it minted. A third party gets the QR only through the OAuth-bound request, which finalizes into a scoped code. Before this, its approved device sign-in was claimed as an unbound session plus a device restore secret, which passed `requireFirstPartyDeviceAccess` (identity backup, key history, the device lane).
- **`POST /accounts/:id/switch` refuses a third-party bearer** (`requireFirstPartyDeviceAccess`, was `refuseApplicationToken`): the switch mints a shared session for the managed account.
- **The identity backup's writes are audited.** `POST`/`DELETE /identity/backup` log `identity.backup.write` on every attempt, refusals included (action, status, account, session prefix, the bearer's application; no locator, ciphertext, hint or IP), and a write that succeeded is on the account's security trail (`backup_created`, or `security_settings_changed` on `identity_backup`).

### A backup the person deleted stays deleted (owner's decision, 2026-11-07)

- `DELETE /identity/backup` records the deletion on the account (`identity_backup_opt_outs`, migration 0241, pre-deploy, additive) in the transaction that deletes the backup. `GET /identity/backup/status` answers `{ exists: false, optedOut: true }` until the person creates one again, on every device.
- `POST /identity/backup` over a deletion stores nothing without the person's `optIn: true` (409 `IDENTITY_BACKUP_OPTED_OUT`); with it, the backup is stored and the record removed in one transaction. Both writers take the account's backup advisory lock first. Account deletion removes the record.

### Security (round-7 review of the FairCoin identity receive)

- **R7-1: only first-party sessions write the identity backup.** `POST` and `DELETE /identity/backup` mount `requireFirstPartyDeviceAccess`: an application token (`app_token_device_access_denied`) and a third-party or unregistered application's session (`third_party_device_access_denied`) are refused. `version` is at most `IDENTITY_BACKUP_MAX_VERSION` (2); a stored row above it (planted before the bound) no longer blocks a legitimate upload.
- **R7-2: a superseded backup is replaced only with its acknowledgement.** `POST /identity/backup` takes `replacesLookupId`; over a superseded backup the upsert replaces it only when its sha256 is the stored locator hash, else 409 `IDENTITY_BACKUP_SUPERSEDED` with the backup kept. `GET /identity/backup/status` answers a superseded backup as `{ exists: false, superseded: true, publicKeyHint, createdAt }`.
- **A re-link cannot race the key-history claim (R7, info).** Every writer that decides what a key is (sign-up, `/auth/link` and the link flow, rotation, the organization key, `POST /identity/key-history/claim` and the backfill) takes `pg_advisory_xact_lock` on the key (`lockIdentityKeys`, `services/organizationKeyHistory.ts`) in its transaction before its checks; the claim and the backfill read the evidence and insert in one transaction, and a rotation checks the new key again under the lock.

### Security (round-6 review of the FairCoin identity receive)

- **R6-5: a root replaced before the key history can be claimed.** `POST /identity/key-history/claim` (first-party device access, personal accounts) adds a key to `personal_identity_key_retirements` only when the caller signs with it AND Oxy's own records prove it was this account's identity key: verified, self-issued `signed_records` the account wrote with it (`services/personalKeyEvidence.ts`). Never a key that is any account's live root or identity key, an organization's, in another account's history, or shown by another account's records too. `scripts/backfill-personal-key-retirements.ts` (dry run by default, `--apply`; counts only) applies the same rules to every personal account: an owner step.
- **R6-8: a rotation keeps a backup that carries retired keys.** `POST /auth/rotate/complete` marks a version-2 backup `superseded_at` (migration 0240, pre-deploy) instead of deleting it; version 1 is deleted as before. `GET /identity/backup/status` reads a superseded backup as none, `GET /identity/backup/:lookupId` serves it with `superseded: true`, an upload replaces it (a lower version is refused as before) and clears the mark.
- **R6-9: a backup is sealed only under the current root.** `POST /identity/backup` answers 409 when `publicKeyHint` (16+ characters) is not the prefix of the account's current root, canonical spelling; an account without a root is not checked.

### Changed (the platform's own Settings changes the account's security)

ADR 0058: an application token naming the platform's own application
(`req.oxyToken.host.self`, OxyOS's Settings) may make the account's own security
writes under `/users/me` (reauth, password, authenticator, email, sign-in
methods) with each write's reauth unchanged; one that signs other sessions out
keeps the platform's session. Every other application token, and every app token
on everything else (deletion, linking, keys, identity proofs, families, sessions,
devices), is still refused with `app_token_device_access_denied`.

### Fixed (an application token manages no session or device)

ADR 0058: every route outside `/session/device/*` that ends, lists, renames or
creates sessions or devices refuses an application token (`host` claim) with
`403 app_token_device_access_denied` (`refuseApplicationToken`): `/session/sessions`,
`/session/logout*`, `/session/device/{sessions,logout-all,name}`, `/devices/*`,
`POST /accounts/:id/switch`, `POST /auth/session/authorize-code/:code`,
`POST /auth/oauth/authorize`, `POST /auth/mcp/oauth/authorize`,
`DELETE /auth/mcp/oauth/grants/:id`.

### Changed (the encrypted identity backup is never downgraded)

`POST /identity/backup` refuses (409, the stored backup kept) an upload whose
envelope `version` is LOWER than the stored one, in the same upsert statement,
so an older Commons cannot replace a version-2 backup (which carries the
person's retired keys) with one that drops them. Same or higher versions
replace it as before. No migration: `identity_backups.version` already exists.

### Added (the platform holds the Oxy session)

ADR 0058, accepted 2026-11-06. A platform's own password sign-in (`platformClient`
on `POST /auth/signin/password` and `/auth/signin/second-factor`, checked against
the registry's new `platformHost` before any account lookup or password work) gets
a PLATFORM credential (`device_credentials.platform`, `platform_application_id`),
retires the device proof it presented and replaces the account's session.
`POST /session/device/app-token` mints with it a five-minute token of the shared
session named for the attested application (`azp` + `host`; OxyOS desktop entry
ids in `application_oxyos_entries`). Every API re-checks the platform credential
and the application live; `/session/device/*` refuses such a token
(`app_token_device_access_denied`), the socket gives it no device room,
`/session/validate-header` names its application and platform, `/apps/assertions`
has `oxyos` and `astro` lanes, and Kaana terms may accept it
(`sharedSessionAttribution` is now a set). The seed declares OxyOS's
`platformHost`, the desktop entry ids of Dropsea, Atlas, Allo and Inbox, and
retires OxyOS's `tauri://localhost` (`retiredRedirectUris`). Migrations
`0236_platform_held_session`, `0237_platform_credential_index`,
`0238_validate_platform_credentials` (all `pre`).

### Fixed

`POST /session/device/token` (and `/background-token`, and the activation's
token) answers `expiresAt` as the access token's own `exp`, not the session's
sliding expiry (ADR 0058 step 0).

### Added (an organization has its own identity key)

Organization identity keys (ADR 0061). A claimed, active organization can have a
secp256k1 key of its own, published as its DID `#key-1`: the key Peable derives
its FairCoin receive addresses from. Its owners and admins (effective role, ADR
0056) read it with `GET /accounts/:id/identity-key` and create or replace it with
`POST /accounts/:id/identity-key/challenge` and `POST /accounts/:id/identity-key`,
signed by their own root and the new key (and the current key when they hold it;
replacing without it is allowed and recorded). The key, its history
(`organization_identity_keys`, migration `0232_organization_identity_keys`), the
challenge burn and a security activity commit together; a key an organization
ever had is never any account's again. The key signs nobody in: `POST
/auth/challenge`, `/auth/verify`, the signed approval of an auth session and
`/auth/rotate/*` now refuse a non-personal account. `docs/identity/organization-keys.md`.

### Added (OTA updates publish from GitHub Actions with no stored secret)

GitHub trusted publishing (ADR 0057). An application trusts the GitHub
repositories allowed to publish its OTA updates, each pinned to the repository's
name AND numeric id, an exact ref (default `refs/heads/main`) and optionally one
workflow file (migration `0231_github_trusted_publishers`). Oxy's own
applications declare them in code (`trustedPublishers` in
`seedOxyApplicationsSpecs.ts`, 18 apps declared; the seed makes the stored set
exactly the declaration); a third-party application manages them at
`GET|POST /applications/:appId/trusted-publishers` and
`DELETE /applications/:appId/trusted-publishers/:publisherId` under the
credential permissions, and writes to an Oxy application's are refused
`409 FIRST_PARTY_TRUSTED_PUBLISHERS_IN_CODE`. A job then exchanges its GitHub
Actions OIDC token at `POST /auth/service-token/github-actions`
(`{ clientId, token }`): RS256 against GitHub's JWKS, exact issuer, `aud` this
API's origin, `push`/`workflow_dispatch` only. The answer is the credential
path's five-minute service token with exactly `updates:publish` and
`credentialId: tp_<publisher id>`; the live resolver re-reads the publisher, its
application and owner on every request, so deleting a publisher stops its tokens
at once.

### Fixed (a known external account resolves without asking its source again)

`POST /federation/identities/resolve` re-fetched the source actor on every call,
even for a handle Oxy already held, and answered 404 whenever that fetch failed.
bird.makeup answers 404 for a freshly mirrored account on most requests, so an X
account Oxy had just created (`elctrixr@x.com`, 2026-11-04) was "not found" by
Mention's search on most later tries, each taking 1–4 s. A known handle is now
answered from the registry, as profile reads already were, and its source is
re-verified in the background once a day old. An `actorUri`, an unknown handle, an
Instagram account (its Meta proof is decided at fetch time) and a never-verified
legacy row still fetch. A failed discovery through bird.makeup is no longer
remembered as an unresolvable handle: that 404 says nothing about the account, and
remembering it made the profile page answer "not found" for five minutes.

### Added (an MCP resource server asks which of its own permissions the person holds)

`POST /auth/mcp/oauth/app-permissions` (service credential, body `{ token }`)
answers `roles/me`'s contract, `{ applicationId, userId, permissions }`, for the
person behind a live MCP access token. `roles/me` needs a session and an MCP
request has none, so a website could only decide who gets its admin MCP tools
from an `OXY_ADMIN_USER_IDS` allow-list. The proof is introspection's: the token
must be for a resource the calling application registered (`401 invalid_grant`
otherwise), the application is that one — there is no parameter to name
another — and the person is the token's `sub`, whichever member account the
connection is acting as. What the person holds comes from the same resolver as
`roles/me` — `resolveApplicationPermissions`, now the one function both routes
call — so the two answers cannot diverge. Read live; `Cache-Control: no-store`.
No new scope. `OxyServer.appPermissionsFor(context.request)` (`@oxy.so/core`)
reads it.

### Changed (Oxy's own applications hold operator keys by role — ADR 0056)

A first-party application declares its operator keys in the first-party registry
(`operatorPermissions` in `src/scripts/seedOxyApplicationsSpecs.ts`), each naming
the owning account's roles that hold it, and `seed-oxy-applications.ts` applies
it: new keys declared, keys whose roles changed retired and declared again, keys
missing from code retired, every per-person grant on the application revoked.
`GET /applications/:appId/roles/me` (`permissionsHeldBy`) answers live grants
plus the keys the person's effective role over the owning account holds.
`PUT /roles/permissions` and `POST /roles/grants` on an application whose type is
not `third_party` answer `409 FIRST_PARTY_ROLES_IN_CODE`; third-party
applications are unchanged. `GET /roles/permissions` items carry
`heldByAccountRoles`. Migration `0228` adds
`application_role_permissions.held_by_account_roles` (pre-deploy, additive).
GoWay, CrowdSource, the website, Syra, Mercaria and Homiio declare their keys,
held by the owning organization's owners and admins.

### Changed (Oxy One billing speaks `@peable.to/sdk` 1.0)

The personal billing services call Peable through SDK 1.0's generated methods
(`(…pathParams, params?, options?)`): `billing.cancelAtPeriodEnd(id, {}, { idempotencyKey })`
and `billing.retrieveCheckoutOperation(idempotencyKey, identity)`, with the
recovered source still compared field by field against the frozen checkout. An
observation is the SDK's verified `WebhookEvent`: `constructEvent` already
checks the signature, the timestamp window and the `billing.observation.updated`
payload, so the local re-parse — strict about an envelope that had gained
`livemode`, `api_version` and `request`, and therefore refusing every real
delivery — is gone. The unused `createPeablePersonalBilling` wrapper is removed.
The SDK now retries network failures, 5xx and 429 twice under the same
`Idempotency-Key` and bounds each attempt at 80 s.

### Added (`GET /accounts/:id` says what the caller may do: `callerAccess`)

`GET /accounts/:id` — and the `PATCH` and `move` answers that return the same
node — carries `callerAccess: { role, permissions, status: 'active', source }`,
the caller's EFFECTIVE access in the `AccountAccessGrant` contract shape: the
answer `requireAccountPermission` itself gates on. `callerMembership` could not
say it for `self` (a person's own account, or an autonomous account operating
itself): no membership row exists there, so it is `null` and a client reading
`callerMembership.permissions` concluded that an owner could do nothing.
`OxyServer.accountAccessFor` (`@oxy.so/core` 7.17.0) reads this field. Lists and
trees are unchanged.

### Fixed (an unknown Bluesky account is discovered by its handle)

Discovering an external account by handle only tried WebFinger, which Bluesky
does not speak, so a Bluesky account Oxy had never stored could not be found:
`GET /profiles/username/frenteamplio.info@bsky.social` answered 404 and
`POST /federation/identities/resolve` found nothing, while a known one resolved.
A `<local>@bsky.social` handle now resolves to its DID through the AppView's
`com.atproto.identity.resolveHandle`, and the identity is accepted only when the
profile fetched by that DID names the same account back. `normalizeExternalHandle`
also accepts a bare atproto handle (`frenteamplio.info`, `alice.bsky.social`), and
the identity resolve accepts a DID in `handle`.

### Changed (people search ranks by relevance; `GET /profiles/search` takes `type` and `kind`)

`GET /profiles/search`, `GET /search` and `POST /users/search` ordered their
matches native-first and then by reputation alone, so a query for `nate` put
`notasdenate` and `nateiserntest` above the account named exactly `nate`, and
remote actors that matched only in their bio above `natehill@…`. All three now
apply one order (`peopleSearchOrder(term)`, `utils/profileQuery.ts`), before
paging: relevance tier (exact username or federated handle, username prefix,
exact name, name or name-word prefix, substring of username or name, anything
else such as the description), then native before federated WITHIN a tier,
reputation, the shorter username, and `id`. A federated actor whose handle IS
the query therefore outranks a local account that only contains it. `POST
/users/search` had no ORDER BY at all; its five rows are now the five best. The
match set and the gates are unchanged, and no index is needed: the tier is
computed over the already-matched rows (measured +7 ms on 3,333 matches).

`GET /profiles/search` also accepts `type` (`local`, `federated`, `agent`,
`automated`) and `kind` (`personal`, `organization`, …): only rows whose own
`type` / `kind` equals the value, counted in `total`; an unknown value is a
400. `type=local` is "Oxy accounts only" (a messaging app's new-chat picker)
and skips remote fediverse discovery.

### Fixed (an upload's cleanup can no longer delete the object of a row being committed)

A large upload or import that failed (`fileUploadSession.fail`,
`fileIngest.discardStaging`) or finished on another key
(`finalizeLargeUpload`) deleted its leftover keys after asking, OUTSIDE the
content-hash lock, whether a live row named them — in that exact spelling,
originals only. The insert that makes a key a row's takes that lock, so a
cleanup racing it (a second verifier after a lease lapsed, a discard during a
retry's finalize) could not see the row and deleted the object it was about to
name: an `active` file with no bytes, a permanent 404. Every such delete now goes
through `deleteObjectsNoLiveRowUses` (`accountStorageDeletion.worker.ts`):
checked and deleted under the lock, against both spellings and renditions, as
the storage-deletion worker does. A census test names every direct delete of
stored bytes. `S3Service.moveFile` and `deleteMultipleFiles`, unguarded and
unused, are gone. The same class of check-then-delete outside a lock, in the
storage model before #1441/#1444/#1445, is how 53 rows lost their objects before
the move to R2 (oxy-infra runbook 61).

### Added (`lost`: a file whose bytes are gone for good, ADR 0043 D13)

`files.status` admits `lost` (migration `0200`, `pre`) and `file.lost` joins the
file events. `assetService.markFileLost` moves a live row there only when its
object is absent in both spellings, under the content-hash lock, after
re-fetching a federated copy; a federation cache entry is refused (its service
evicts and re-caches it). The row, name, metadata and references stay; the owner
sees it in the library as lost (`GET /assets`, `GET /assets/:id`), every using
application gets `file.lost`, the CDN forgets it, and the owner deletes it with
a plain delete. Lookups that mean "a row holding these bytes"
(`findLiveFileBySha256ForOwner`, the storage source, the by-sha256 service
lookup, the twin search) take live statuses only, so a re-upload is a new file.
Changing a lost file's visibility or writing bytes to it is `409 FILE_LOST`.
`scripts/mark-lost-files.ts` is the operator's entry (report by default,
`APPLY=true` to mark).

### Fixed (every ended session is announced, and every task forgets it at once)

Every write that ends a session goes through `services/sessionRevocation.service.ts`
(`deactivateSessionRows`, then `announceSessionRevocations` /
`announceUserSessionsRevoked` once it committed); a census test fails the build
on a writer that does not. Each announcement goes on Valkey to every API task,
which drops the session from its in-memory `sessionCache` tier — before this,
another task kept validating a logged-out session for up to five minutes — and
relays it on the new `/service-events` Socket.IO namespace to every connected
Oxy backend, whose `@oxy.so/core` validation cache now depends on it.
`/service-events` admits only internal-tier service tokens whose owner may
operate, closes each socket when its token expires, and sends a heartbeat every
5 s only while the task's own Valkey round trip works.

Newly covered by an announcement and a cache drop: agent-key revocation (its
sessions were deactivated but left in every task's cache) and supervision
enrollment of sessions operated by the child. Archiving an account now also
ends every session that speaks as it or is operated by it.

### Fixed (`reclassify-federated-accounts` cannot be held by one row)

`mapWithConcurrency` waits for every row it started, so one actor fetch that
never settled held its batch, and the run, forever (it stalled three times in
production with no log, no summary and no query). Each actor fetch, which is
read-only, now gets a 120 s deadline (`ROW_FETCH_DEADLINE_MS`): past it the row
is refused as `fetch_timeout` and the batch moves on. `--apply` registers the
profile it already fetched (`federationService.registerFetchedActorProfile`,
the persistence half of `resolveExternalActorIdentity`) instead of fetching the
actor a second time with no deadline, so the write is never raced against a
timer. A `progress` line per batch (scanned, changed, refused, last id) makes a
stall attributable.

### Fixed (stripping tags from remote text is linear)

`sanitizePlainText` tested every `<` against the rest of the text when no `>`
followed it: quadratic, so a 2 MiB remote actor document of unclosed `<` would
hold the event loop for minutes, where no deadline can fire. Same output, now
linear.

### Fixed (every upstream body read has a deadline)

Bodies fetched with `safeFetch` were read by nine hand-rolled readers that
capped the bytes but not the time; `safeFetch`'s deadline ends at the response
headers, so a server that sent its headers and stalled could hold a read open
(the domain-proof `/.well-known/oxy-domain` check passed no other deadline at
all). Every read now goes through `@oxy.so/core/server`'s `readResponseBody` /
`readResponseJson` with an explicit whole-body `timeoutMs`: federation JSON
(WebFinger, actors, Bluesky profiles) 10 s, federated avatars and repair
downloads 15 s, the email image proxy, Instagram Graph, the Meta profile proof
and the files-webhook challenge 10 s, the domain proof 5 s, play-session key
authorization 3 s, linked accounts 15 s. A federated avatar whose body stalls
or breaks off is now a transient transport failure (retried), no longer a
permanent `too_large`. The unused `utils/boundedBody.ts` is gone.

### Changed (a multipart upload is at most 90 MiB, refused as JSON 413 `USE_PRESIGNED_UPLOAD`)

`POST /assets/upload` and `POST /assets/:id/upload-direct` buffered a file of
any size in memory. They now take at most 90 MiB
(`ASSET_MULTIPART_FILE_MAX_BYTES`): over it, 413 `USE_PRESIGNED_UPLOAD` with
`details.maxBytes`, telling the client to upload by `/assets/init`, a
presigned PUT and `/assets/complete`. The proxy api.oxy.so moves behind
refuses any body over 100 MB with an HTML 413 of its own; this answers first,
in Oxy's shape. `@oxy.so/core`'s `assets.upload` already sends nothing over
64 MiB this way. No first-party caller sends more (ALB logs, 14 days: no
end-user request over 50 MB). Multer's other refusals (an unexpected field)
are 400 instead of 500.

### Changed (`/assets/complete` answers every field `/assets/upload` does)

Its `file` now also carries `ext`, `visibility` and `metadata`, so a client
maps a presigned upload to the same `UploadedAsset` a multipart one returns.
Additive.

### Fixed (an idle `/v1/realtime` session outlives the proxies)

The edge never pinged a realtime customer, while a session may sit idle for
its `idleTimeoutMs` (two minutes by default): longer than the load balancer's
60 s idle timeout and the CDN proxy's 100 s, so an idle session's socket was
cut under it. The edge now pings every customer every 25 s from the upgrade
on (`REALTIME_HEARTBEAT_INTERVAL_MS`) and terminates one that left the
previous ping unanswered; its session detaches as for any lost customer.

### Changed (no reconciliation session's items are ever one delete)

A commit and a release used to delete the session's items in one statement:
for Homiio's ~2 million listing photos, a single 2M-row delete on the shared
database. They now only end the session; its terminal status is all
`sweepEndedReconciliations` needs, and the large-upload worker deletes the
items in bounded batches, as it already did for sessions that expired open.
Responses are unchanged.

### Fixed (reference reconciliation items outlived their sessions)

A reconciliation session that ended without deleting its items — one that
expired `open` and was retired by the next `begin`, or by nobody — kept them
until the expiry sweep removed the session a day later, and then in ONE
cascading statement. Production held 4,475,000 such items (~1.5 GB) of 120
`abandoned` sessions on 2026-10-20. The large-upload worker now retires every
session that expired `open` and deletes the items of every ended session
(`sweepEndedReconciliations`): two statements of 5,000 a pass on each task,
through the items' primary key in its own order (without the `ORDER BY` the
planner scanned the whole table), `SKIP LOCKED`, 15 s statement timeout.
`open` and `committing` sessions are never touched.

### Fixed (the asset-variant queue holds a bounded window — migration `0193`, pre)

Every upload added a rendition job to BullMQ, so a bulk import made the queue the
whole backlog: on 2026-10-20 398,416 jobs (~380 MB) filled the 384 MB
noeviction node, every Redis write failed (workers could not even complete a
job), and the worker loop logged ~1,600 errors a second. The backlog now lives
in Postgres (`file_rendition_requests`, one row per file awaiting renditions,
settled by the job that builds it — only while it is still the newest request).
An upload adds its job directly only while the queue is under 2,000; the worker
fleet's scheduler (one pass at a time, advisory lock) tops it up to 1,000 from
the oldest requests at a lower priority, leases them for 30 minutes (a job lost
with Redis is found again), and takes any job beyond the bound back into the
table — which drains the existing backlog with no manual step. Completed and
failed jobs are no longer kept in Redis. The worker pauses on a Redis error and
resumes after a bounded exponential backoff (BullMQ retries a failing script
with no delay), and every error stream is logged as a once-a-minute summary.
`QueueDepth` is the queue's real depth (waiting, prioritized, delayed);
`OldestWaitingJobAgeSeconds` is the oldest request's age, wherever it waits;
`PendingRenditionRequests` is new.

### Fixed (the application storage observation — migration `0192`, pre)

The lifecycle sweep's storage observation (ADR 0043 D2) read every live
application file's heap row and ran a correlated sum over `file_variants` per
row; on production (2.19M application files, 7.5M renditions) one run took over
two hours. It also ran after its run was marked completed, outside the lease,
so the next hour's run started another — three at once on the shared database,
slowing every Oxy product. Now it reads only indexes that carry `size`
(`files_application_live_bytes_idx`, and `size` added to
`file_variants_file_id_type_idx` and `files_owner_application_id_created_at_idx`
— built `CONCURRENTLY` out of band; the migration swaps them in), runs inside
the run's lease, and each statement is cancelled after 4 minutes. Measured on
production: "stored" 13 s, "added" 4 ms for an hour's window.
`applicationStoredBytes` (`GET /applications/:appId/storage`) uses the same index-only form;
its response is unchanged.

### Added (`POST /apps/invitations/email`, scope `invitations:email` — migrations `0186`, `0187`)

An application can have Oxy send ONE fixed-template invitation email for it —
"{inviter} invited you to {resource} on {application}", with a single link — to
an address that may hold no Oxy account. Service tokens only, and the new
`invitations:email` scope is privileged (staff grant it per application; the
seed grants it to Nilo). Oxy reads the inviter's name from `inviterUserId`; the
link must be https on one of the application's registered redirect origins; the
resource name is plain text (≤ 100 characters, no link-shaped text, no control
or bidi characters) and escaped. `Idempotency-Key` is required and scoped to
the application. The suppression list applies, and three durable budgets: one
invitation per recipient per application an hour, fifty per inviter per
application a day, a thousand per application a day (429 with `Retry-After`).
English and Spanish (`locale`), styled from the Bloom email tokens.

`application_invitation_emails` (`0187`, pre) is the claim, the budget ledger
and the delivery state in one row; the message is rendered at delivery and not
stored, and rows are swept after thirty days. Delivered by the request that
accepted it, retried and adopted by the email maintenance pass on the ladder a
user's mail uses. `0186` (pre) only widens the three scope CHECKs.

### Removed (the retired deployment approval columns, migration `0184`)

`inference_deployments.scoped_execution` and `private_auto_source_approval` are
dropped, after the image stops reading them (`post`). The two disabled
2026-10-05 Jev rows that still carried them go first, with their current
routing scorecards; `inference_deployments_revision_provider_scope_key` is now
a plain unique key, and the Private Auto key and check are gone.

### Changed (`@kaana.ai/contracts` 7.0.0)

Oxy now reads Kaana with the contract Kaana itself runs (7.0.0, up from
4.4.1). The authorization request no longer carries `canonicalInputSha256`
(it is refused as an unknown member by the schema), so the grant's
`source-approval-not-granted` refusal is deleted with it.

### Removed (the old edge's decisions route)

`POST /v1/decisions` is gone. It had refused every request
(`decisions-served-by-kaana`) since decisions became a `kaana.ai/v1` grant
operation (oxy#1809), and no caller was left: zero requests in the 24 hours
before removal. The edge's decisions-only branches (completion check, retry
suppression, input budget, output-price rule) went with it.

### Changed (a reconciliation session holds up to 5,000,000 pairs — ADR 0043 D6)

A session held at most 500,000 pairs while its commit had to finish inside a
request. Since migration `0183` the commit runs under a lease however long it
takes, so the cap is 5,000,000: an entity type of a few million uses (Homiio's
~2 million listing photos) reconciles as one session instead of answering 413.

### Fixed (a dry-run reconciliation releases its session — ADR 0043 D6)

A dry-run commit left its session open for an hour, so every SDK's next
reconciliation of that entity type was refused with 409
`RECONCILIATION_IN_PROGRESS` (68 such sessions were open in production). It now
releases the session (`abandoned`, its items deleted) once it has its counts;
the real run is a new session, as every SDK already sends.

### Changed (a reference reconciliation's commit runs under a lease — ADR 0043 D6)

Migration `0183_reconcile_commit_lease` (pre). A commit of a large inventory
outlasted the load balancer's 60 seconds; it now runs under a lease renewed
after every batch. `POST …/reconcile/:sessionId/commit` takes `{ background:
true }` and answers 202 while the commit runs; `GET …/reconcile/:sessionId`
reads its `status`, `result` and `error`. A commit whose task dies is resumed by
the large-upload worker. Without `background` the request waits, as before. A
page, and `POST`/`DELETE /assets/service/references`, accept a `fileId` up to
256 characters (it was 64), so an id that names no file is that pair's answer
(`refused`, `not_found`) instead of failing the whole page or batch with 400.

### Added (ADR 0043 — who owns a file, who uses it, and when it goes away)

The whole of `docs/adr/0043-application-owned-files.md` (stages 1–4c; its
"Release runbook" gives the deploy order). Migrations `0170`–`0176` (pre),
`0177_drop_file_links` (post) and, for stage 4c,
`0180_file_access_streams_ingests` (pre).

- An application can own files (`/assets/service/app`, `files:app:*`);
  third-party applications' files count toward their developer's plan.
- `file_references` replaces `file_links`: applications register and reconcile
  their own uses (`/assets/service/references`, `…/reconcile`).
- The lifecycle sweep (report → enforce) collects applications' unused files;
  only `active` files are served; owners' trash (`POST /assets/:id/trash`,
  `GET /assets?status=trash`).
- Import by URL (`/assets/service/app/import`, `/service/user-media/import`),
  application deletion by typed name (D8), file events to a verified endpoint
  (D9).
- Content claims and the takedown (`/content-claims`, blocked bytes refused
  everywhere with 451), the owner's counter-notice
  (`POST /content-claims/counter-notices`).
- Large, any-type, resumable uploads verified by hash
  (`/assets/service/{app,user-media}/uploads`), adoption
  (`POST /assets/service/app/adopt`), non-media served as sandboxed
  attachments, profile avatars referenced, per-application storage growth
  metrics, cross-task file-cache invalidation over Redis.
- Stage 4c: private person-owned media from a service (`x-visibility` on
  `/assets/service/user-media`); a person's revocable consent for an
  application to read their file (`file_access_grants`; `GET`/`DELETE
  /assets/:id/access…`), which `/service/linked-url` now honours; audio
  renditions (an AAC HLS ladder, waveform peaks, a 30-second preview, optional
  loudness normalization); per-play, revocable play sessions with on-the-fly
  AES-128 and product key authorization (`/assets/service/streams`,
  `/assets/streams/…`); recording targets a LiveKit egress uploads into
  (`/assets/service/{app,user-media}/recording-targets`, the SigV4
  `/assets/recording-ingest`); large imports by URL in the background (`202`,
  `…/imports/:importId`); SVG accepted only as its sanitized document and
  served inline under a sandboxing CSP.
- A play session's rendition allow-list (migration
  `0182_play_session_renditions`, pre): `POST /assets/service/streams {
  renditions: ['hls_a64', 'hls_a128'] }` lists only those rungs in the master
  and answers 404 for any other rung's playlist, segment or key, with a key per
  allowed rung; 409 `STREAM_RENDITIONS_NOT_READY` when none is ready. Without
  it, the whole ladder as before.
- The blocked-content email links the owner to the website's counter-notice
  form with the reference filled in
  (`https://oxy.so/transparency/legal/counter-notice/?reference=…`), with
  legal@oxy.so kept as the fallback.

### Added (a service asks whether a person may act for an account)

- `GET /internal/accounts/:accountId/access/:userId` → always 200
  `{ accountId, kind, access: { role, permissions, status, source } | null }`:
  the effective access `accountService` resolves for every other membership
  check (direct, inherited, a personal account's own owner), `null` for no
  active membership, an archived, unknown or unclaimed directory account.
  Behind `/internal`'s service-token and trust gates plus the new privileged
  scope `accounts:membership:read`; 600/minute per calling application; each
  answer logged with caller, account and outcome, never the person. It is how
  Mention and Oxy Move publish to a channel (which nobody may act AS) on a
  member's behalf with no session of theirs.
- Migration `0166` (deploy phase `pre`) widens the three scope CHECKs by that
  one value. It grants nothing.

### Fixed (an embeddings batch is held to the context per input, not in total)

- `POST /internal/kaana/v1/authorizations` for `embeddings` compared the batch's
  TOTAL estimate with the route's context window, so Clarity's 128 chunks of
  2,000 characters (64,128 estimated tokens) were refused
  `context_length_exceeded` by a 32,000-token model that embeds each chunk on
  its own. The route is now held to the smallest the largest input can be (the
  batch's mean; exact for one input). The total still answers to the pilot's
  `maxInputTokens` and prices the request.
- `inference.grant.refused` names `reason: 'route-context'` or `'route-output'`
  when no route fits, where it named none.

### Changed (the public app record is cacheable)

- `GET /auth/oauth/client/:clientId` answers `Cache-Control: public, max-age=60`
  on a 200, the dynamic origin registry's own refresh interval. Every Oxy app reads
  it on each cold boot; a reload now reuses it. A 404 stays uncached.

### Added (a bot account carries a 3D avatar character)

- `users.character` (nullable `jsonb`, migration `0159`, deploy phase `pre`) and
  `users_character_kind_check`: only a `bot` row may carry one. The "every bot
  has one" constraint follows the backfill of bots minted before the column.
- `POST /accounts` with `kind: 'bot'` stores the `character` it is given or, when
  none, `avatarCharacterFor(username)`; any other kind refuses one (400).
  `PATCH /accounts/:id` replaces it (`account:update`, as for every field).
- `character` rides the user DTOs for `kind: 'bot'` only (`userIdentityFields` is
  the one definer; personal payloads do not grow): `formatUserResponse`,
  `UserService.formatUserResponse` and the recommendation rows.

### Changed

- `isAgent` on recommendation rows is `kind === 'bot'` (`deriveIsAgent`), where it
  was `type === 'agent'` and so was never true for the bots Alia mints. `type:
  'agent'` still means a remote/automation actor resolved by `PUT /users/resolve`.

### Fixed (a send's Idempotency-Key, and a delivery the relay took)

- `POST /email/messages` refuses an `Idempotency-Key` reused for a DIFFERENT
  message (recipients, subject, body, the parent it replies to, attachments)
  with `422 VALIDATION_ERROR`, `details: { reason: "idempotency_key_reused",
  id, messageId, deliveryState, scheduledAt }` — the send the key already made
  and where it stands (`scheduled` with its time, `sending`, `retrying`,
  `sent`, `failed`, `cancelled`, or `unknown` for one from before deliveries
  were recorded), so a client that restored the key after a crash tells the
  user the truth rather than assuming it left. A repeat of a send that was
  cancelled is refused the same way, never answered 202. It
  used to answer with the first send's acceptance and then delete the second
  request's draft, losing it. A repeat of the same message still answers with
  the first send, and the draft is deleted only once the message is filed in
  Sent. Only what the client chose is compared, normalised as the Sent row
  stores it: threading is the `inReplyTo` it named, never the `References`
  derived from that parent (a retry after the parent changed or was deleted is
  still a retry), and a read-receipt request is not part of it.
- A `scheduledAt` send under a key takes the same outbox claim, in the
  transaction that files it: a double press of Schedule, or Schedule racing
  Send now, files and sends ONE message (both used to file a row and both went
  out under the same Message-ID). The claim waits, invisible to the outbox
  worker, until the send falls due. It is the message's, not the outbox's:
  `GET /email/outbox` does not list it and its retry and cancel routes (and
  the Alia tools over them) refuse it. A scheduled message is cancelled by
  taking it out of Sent or deleting it, and every path that does so — delete,
  move, bulk move, snooze, blocking its sender (Sent mail moves to Junk),
  deleting the folder it is in, deleting the account's mail — cancels its
  claim in the same transaction through one helper (`unscheduleMessages`),
  and only if it is still scheduled under the row lock: a message the due job
  sent meanwhile stays sent, never marked cancelled. One that stays is unscheduled and its
  delivery reads `failed`/`cancelled`, so restoring it sends nothing; the due
  job also sends only what is still in Sent, and a retry of a cancelled
  scheduled message is refused as cancelled (`409`), not "already being
  delivered". Rows scheduled before this are compared with their Sent row,
  and read `cancelled` once unscheduled. There is deliberately no unique index on
  `messages(user_id, message_id)`: the claim makes a send leave once, and the
  index would refuse inbound mail delivered twice (`docs/EMAIL.md`).
- The parent a reply threads under is the earliest of the user's copies of it,
  not whichever an unordered `limit 1` returned.
- A repeat waits at most 5 s on the first request's claim and then answers
  `503 SERVICE_UNAVAILABLE` (`details.retryable: true`); the client retries
  with the same key. The claim's transaction also ends its own session after
  15 s idle, so a first request whose task stopped answering frees its claim
  instead of holding a pooled connection on every repeat until keepalive.
- A delivery the relay accepted is marked `sent` before anything else is
  recorded. A send claimed before Sent copies were filed first, whose Sent copy
  then did not fit the quota, was never marked and went out again every time
  the outbox worker re-adopted it (about every 10 minutes).
- The outbox worker adopts an abandoned delivery only while it has attempts
  left; one without is settled as `failed` (`retries_exhausted`) rather than
  re-sent without end.

### Fixed (a repeated send always names its Sent row)

- `POST /email/messages` claims the send and files its Sent copy in ONE
  transaction. A repeat of the same `Idempotency-Key` that raced the first
  used to answer 202 with `id: null` while the first was still filing, and was
  told the message was accepted even when the first was then refused (a full
  mailbox) and nothing was filed or sent — after which the controller deleted
  the draft. The repeat now waits on the claim: it answers with the filed row,
  or, if the first was refused, makes the attempt itself.

### Changed (Kaana owns provider keys and routing, ADR 0038)

- A provider's synced routes are funded at the best tier AVAILABLE among all
  its enabled Kaana keys: any available promotional grant keeps them
  `promotional_credit`, because Kaana walks the provider's key pool cheapest
  first. A second key no longer collapses the provider into `standard_payg`.
- A route the Pro/Ultra promotional lane admits (ADR 0037) is signed with
  `maxFundingTier: "credit"` (contract set 3.8.0), so Kaana never serves it on
  a paid key; a usage report naming a dearer tier logs
  `inference.edge.funding_ceiling_breached`.

### Changed (a sent message shows whether it left)

- `POST /email/messages` files the message in Sent and answers 202 **before**
  it talks to a relay; delivery follows on the same task, under the outbox
  claim's lease, and the outbox worker retries or adopts it. The answer adds
  `id` (the Sent row) and `delivery`; `message` is `Message accepted for
  delivery`. `queued` stays for older clients and is true only when an earlier
  attempt under the same key already failed. A server with no relay at all
  still answers 503 before filing anything.
- Every message read carries `delivery` (`sending`, `retrying`, `sent`,
  `failed`, with `attempts`, `nextAttemptAt`, the relay's `error` and a typed
  `errorCode`) on a message the user sent; received mail has none. It is the
  message's `email_outbox` row, linked by `message_row_id` (migration 0157 adds
  `error_code` and an index). Each change emits `email:changed` with reason
  `delivery`.
- `POST /email/messages/:messageId/delivery/retry` delivers a failed message
  again with a fresh budget, refusing (400) a recipient suppressed since.
- An SES permanent bounce marks the sender's Sent copy `failed` / `bounced`.
- A scheduled send is handed to the outbox when it falls due, so it is tracked
  and retried like any other instead of re-sent every minute.

### Changed (Inbox mail integrity)

- **Breaking for clients sending a row id:** `POST /email/messages` and
  `POST /email/drafts` answer 400 unless `inReplyTo` and every `references`
  entry is an RFC 5322 Message-ID (`<id@host>`). `sendMessageForUser` enforces
  the same for Alia tickets and MCP. When the sender holds the parent, the
  server derives `References` from the parent's chain.
- `Idempotency-Key` sends take a durable claim (an `email_outbox` row) before
  the relay is contacted, so a retry of the same key on any task returns the
  first outcome instead of sending again. `queued: true` now also covers "the
  first attempt is still in flight".
- Inbound mail from all three paths goes through `parseInboundMime`: the AMP
  (`text/x-amp-html`) and Apple Watch alternative bodies are no longer stored as
  an attachment named "attachment".
- Every user message carries `X-Oxy-Sent-Id`; the relay-assigned Message-ID
  (SES) is kept as `messages.relay_message_id` and threads replies; a user's own
  message coming back is linked by `messages.sent_copy_of` and shown once in its
  conversation (migration 0121, pre).
- One-off operations: `src/scripts/purge-alternative-body-attachments.ts` and
  `src/scripts/repair-reply-row-id-threading.ts`, each `--dry-run` / `--apply`.

### Added

- Instagram Graph fallback: `*@instagram.com` handles whose kilogram bridge
  resolution fails (429, timeout, refusal) resolve through Meta Graph API
  Business Discovery as protocol `instagram-graph`, actor
  `instagram-graph:<igUserId>`; `POST /federation/identities/resolve` accepts
  `protocol: 'instagram-graph'` for Instagram handles (400 otherwise). Runs
  whenever `META_GRAPH_ACCESS_TOKEN` and a numeric `META_IG_BUSINESS_ACCOUNT_ID`
  are set and is inert otherwise; there is no enable switch, and the Graph API
  version is pinned in code (`v23.0`). See `docs/identity/external-identities.md`.

### Changed

- URL slash trimming (`nodeRegistry`, `mcpOAuth`, `config/cdn`) no longer uses
  `/\/+$/`, which backtracks polynomially on a long run of slashes
  (`utils/slashes.ts`).

### Removed

- **Breaking:** the last staff hands on people's standing —
  `POST /reputation/moderation/incidents/:incidentId/reconcile`,
  `GET /reputation/moderation/incidents/:incidentId/effects` and
  `POST /civic/personhood/:userId/recompute`, and the staff view of another
  person's `GET /reputation/moderation/standing/:userId` (now the subject's
  alone). Personhood already recomputes on every vouch, attestation and audit
  outcome. Moderation needs no reconciliation at all: applying a newer
  revision reverses the one it supersedes in the same transaction, and an
  appeal reverses a consequence (strike, compensating entry, effect) in one
  transaction, so no half-applied state can exist to repair.
- **Breaking:** reputation staff routes — `POST /reputation/rules`,
  `POST /reputation/transactions/:id/reverse`, `POST /reputation/transactions/:id/void`,
  `POST /reputation/:userId/recalculate`, `GET /reputation/disputes`,
  `POST /reputation/disputes/:id/resolve` — and disputes (`POST /reputation/disputes`,
  `GET /reputation/:userId/disputes`). Staff get no special view of a balance,
  a ledger or influence weights. `POST /reputation/award` takes a service token only.
- Reputation rules are code (`src/services/reputationRules.ts`, versioned);
  `GET /reputation/rules` returns `{ version, rules }`. Migration
  `0119_reputation_rules_in_code` (post-deploy) drops `reputation_rules` and
  `reputation_disputes`.
- `GET /auth/lookup/:username`, `GET /accounts/:id/children`,
  `GET /users/me/data` (use `GET /users/me/export`) and the
  `/accounts/service/channels*` provisioning routes with their
  `accounts:provision` scope.

### Fixed

- A reversed confirmed report no longer counts toward report accuracy through
  its compensating entry.

## 2.0.0

### Licence: this package moves to the Breathe License 1.0

**Breaking, and a genuine narrowing rather than paperwork.** `@oxy.so/api` is now
licensed under the Breathe License 1.0, identifier `LicenseRef-Breathe-1.0`. The
code, the API surface and the behaviour are unchanged in this release; it exists
to carry the licence change.

What changes for you:

- **Non commercial use stays free**, perpetually and irrevocably while you comply.
- **Commercial use now requires a paid licence.** The trigger is revenue, and it
  includes purely internal use inside a business that earns revenue.
- **If you deploy it, you publish the corresponding source.** That binds everyone,
  including paying customers, and cannot be bought out of.
- **Attribution is required of everyone** and cannot be waived.
- **Cooperatives, nonprofits, educational institutions, public bodies and worker
  owned businesses pay no fee.**

This is **source available, not open source**. It fails clause 6 of the Open
Source Definition because commercial use is conditional on payment. Automated
licence scanners report it as unknown, and GitHub shows it as "Other".

**Nothing here is retroactive, and it could not be.** `@oxy.so/api@1.0.3` was published
under MIT and stays MIT forever for anyone who has it. They may keep
using it, commercially, at no charge, indefinitely, and may fork it. A licence
change binds future versions only.

### `@oxy.so/db` had to move too

The Breathe License is **not compatible with the GPL or the AGPL**, in either
direction. `@oxy.so/api` imports `@oxy.so/db` in process, and `@oxy.so/db` was
`AGPL-3.0-only`, so relicensing this package alone would have produced a
combination distributable under neither licence. Oxy owns both, so this is a
decision rather than a negotiation, but it IS a decision the migration plan
never made: `@oxy.so/db` postdates that analysis and sits in no layer.

### `NOTICE` now carries real third party obligations

Attribution binds everyone under this licence, so `NOTICE` matters here in a way
it did not before. It records the bundled **GPL-3.0-or-later ffmpeg** binary (an
`optionalDependency` invoked as a separate process, which is aggregation rather
than linking, plus the source offer the GPL requires), the
**LGPL-3.0-or-later** native imaging library sharp loads, with its relinking
statement, and the elections on `node-forge`, `jszip` and `@zone-eu/mailsplit`,
where the alternative in each case is a GPL licence this package cannot accept.

**The standing rule that follows:** if anyone ever links ffmpeg, or any other GPL
library, INTO this process, the combination becomes a GPL derivative and this
package can no longer be distributed under these terms at all.

The major is bumped rather than the change being slipped into a patch. A licence
narrowing must never reach anyone through a routine install.

### Added

- A `LICENSE` carrying the full Breathe License text with its Parameters filled
  in, and a `NOTICE`.

### Still outstanding

- The Licensor's jurisdiction of incorporation, registration number and the
  governing law are **visible placeholders**. They are not guesses, and must be
  filled in before the commercial arm can invoice.
