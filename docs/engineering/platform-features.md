# Platform features and their contracts

> Moved out of `AGENTS.md` unchanged. The one-line rules stay there.

## Workspaces (2026-06-15)

**Models in `packages/api/src/models/`:**
- `Workspace` (collection `workspaces`): `type` personal|team, `slug`, `ownerId`. Personal workspace is MANDATORY — created automatically for every user, NOT renamable (PATCH rejects rename for `type:'personal'`), cannot be deleted.
- `WorkspaceMember` (collection `workspacemembers`): `workspaceId`+`userId` unique; `role` owner|admin|member|viewer.

**Routes:** `packages/api/src/routes/workspaces.ts` at `/workspaces`. `GET /workspaces` calls `ensurePersonalWorkspace` UNCONDITIONALLY so every user always has a Personal workspace. RBAC via `requireWorkspacePermission`.

**Application scoping:** `Application.workspaceId` is REQUIRED. `GET /applications?workspaceId=` filters by workspace; access granted if workspace member OR `ApplicationMember`.

**SDK (today):** workspaces became the account graph — `oxy.accounts` (`list`/`get`/`create`/`update`/`archive`, `members.*`, `transferOwnership`) and `oxy.apps.list(accountId)` in `@oxy.so/core`.

**Bot accounts carry a 3D avatar `character`** (`users.character`, `avatarCharacterSchema` in `@oxy.so/contracts`): generated at `POST /accounts` (`avatarCharacterFor(username)`) unless the caller names one, replaced with `PATCH /accounts/:id`, emitted on the user DTOs for `kind: 'bot'` ONLY (`userIdentityFields`). `isAgent` is `kind === 'bot'`; `type: 'agent'` is the federation-resolve actor flavour, a different thing.

The public projection must carry `character` through both `publicUserColumns` and `toPublicUserView`, including self reads that reuse it. On 2026-10-31, two real bot profiles had stored characters but returned no character publicly because only the SELECT contained it. `profilesCharacter.test.ts` exercises database → projection → serializer → username/resolve/search HTTP plus public/self/batch reads; malformed payloads, old NULLs and non-bots remain without a character. Never synthesize a look on the read path to hide missing data.

**Production "Oxy" team workspace:** `_id 6a2f9d8989b795cfdfac350f`, slug `oxy`, owned by user `oxy` (`_id 69b2d3df5d12f58c9800d651`, username `oxy`, email `hello@oxy.so` — DISTINCT from the human account `nate`, `_id 6981c9178fcdefaf81988ffb`, `nate@oxy.so`). All 12 official Applications assigned to it. Migration `scripts/migrate-workspaces.ts` ran (idempotent).

## Ethos by Oxy — the Oxy Trust ledger (#217 + #219, 2026-06-16)

**Ethos** is the Oxy ecosystem's standing system, called *Reputation* until 2026-12-14; the former names remain as deprecated aliases (see [docs/ethos](../ethos/README.md)).

**Full hard replacement of the karma system. NO back-compat. Karma collections (`karmas`, `karmarules`) NOT auto-dropped — manual drop after migration verification.**

### API models (`packages/api/src/models/`)
- `EthosTransaction` (table `ethos_transactions`): ledger; `status` active|reversed|voided; `category` content|social|trust|moderation|physical|penalty|other; `sourceActionId` for idempotency.
- `EthosBalance` (table `ethos_balances`): cached per-user; `total`, `positive`, `negative`, `breakdown`, `reliability`, `trustTier`, `influence`; recalculated on demand.
- `EthosDispute` (removed with disputes): dispute lifecycle for contested transactions.
- `EthosRule` (now rules in code): configurable award rules (replaces `KarmaRule`).
- **Deleted:** `Karma.ts`, `KarmaRule.ts`, `karma.controller.ts`, `karma.routes.ts`, `karma.schemas.ts`, the `KARMA` const, `UserStatistics.karma` field.

### Service (`packages/api/src/services/ethos.service.ts`)
Single source of truth. Key methods:
- `award(input)` — rule-driven, respects cooldown, idempotent on `(applicationId, sourceActionId)` via sparse partial-unique index.
- `reverseTransaction(id)` — marks original `reversed` + inserts compensating `-points active` txn → nets to zero. Never deletes.
- `voidTransaction(id)` — excludes from balance without compensating txn.
- `recalculateBalance(userId)` — aggregates `active`-only txns → total/positive/negative/breakdown + reliability + trustTier + influence.
- `getBalance(userId)`, `getInfluence(userId, context)`, `createDispute`, `resolveDispute`.

### Routes (`/ethos`)
- `GET /leaderboard`, `GET /rules`, `POST /rules` (staff)
- `GET /:userId/balance`, `POST /award` (service-token OR staff; regular users 403; service-token resolves `applicationId`/`credentialId` from `req.serviceApp`)
- `GET /:userId/transactions`, `GET /:userId/influence?context=default|report|moderation|ranking`
- `POST /transactions/:id/reverse` (staff), `POST /transactions/:id/void` (staff)
- `POST /:userId/recalculate` (staff)
- `POST /disputes`, `GET /disputes` (staff queue), `GET /:userId/disputes`, `POST /disputes/:id/resolve` (staff)

### Constants (`packages/api/src/utils/ethos.constants.ts`)
- Trust tiers (top-down): `restricted` (total<0 OR abuseScore>=0.5) → `verified` (User.verified) → `high_trust` (total>=500) → `trusted` (total>=100) → `new`.
- Influence clamped [0.1, 3.0]; base=clamp(0.1+total/500); moderation factor map: `{restricted:0, new:0.5, trusted:1.0, high_trust:1.25, verified:1.5}`; restricted floors ALL weights to 0.1.
- Reliability source keys: `report_confirmed`/`report_rejected`; abuseScore smoothing window=5.

### Rate-limit prefixes (Ethos)
`rl:ethos:read:`, `rl:ethos:award:`, `rl:ethos:admin:`, `rl:ethos:dispute:`

### Migration
There is none, and there is nothing pending. Karma was hard-replaced by the ethos ledger (b28f886b, PRs #217/#219), and there was no karma data to move. `scripts/migrate-karma-to-reputation.ts` was therefore a documented no-op against production and has been deleted. Do not re-add a "balances read 0 until the migration runs" note: it was never true after b28f886b, and the data it would have read no longer exists.

### Types (`@oxy.so/contracts` — `src/ethos.ts`)
**`@oxy.so/contracts` owns the whole ethos type family** — the closed value sets (`ETHOS_CATEGORIES`, `TRUST_TIERS`, `ETHOS_TRANSACTION_STATUSES`, `ETHOS_TARGET_ENTITY_TYPES`, `ETHOS_DISPUTE_STATUSES`, `ETHOS_INFLUENCE_CONTEXTS`), the response entities (`EthosTransaction`, `EthosBalanceSummary` / `EthosBalance` / `EthosBalanceView`, `EthosBalanceBreakdown`, `EthosInfluence`, `EthosReliability`, `EthosDispute`, `EthosRule`, `EthosLeaderboardUser` / `EthosLeaderboardEntry`, `EthosInfluenceResult`, `ReverseEthosTransactionResult`), the write-endpoint request schemas + input types, and the `isFullEthosBalance` narrowing guard. `@oxy.so/core` declares NONE of them and re-exports NONE of them; every consumer imports from `@oxy.so/contracts` directly.
- The API's Drizzle schema enums (`EthosTransaction`/`EthosRule`/`EthosDispute`/`EthosBalance`/`User`) and its `validate({ body })` schemas import the SAME tuples/schemas, so a value set cannot be widened on one side only. `packages/api/src/utils/ethos.constants.ts` keeps only the numeric TUNABLES.
- Each serializer in `packages/api/src/routes/ethos.routes.ts` builds a `const dto: <ContractType>` (compile-time guard: a missing field, an undeclared field, or a `Date` where the wire promises an ISO string all fail `tsc` and name the field) and returns `schema.parse(dto)` (runtime guard). Do NOT loosen a serializer's return type back to `Record<string, unknown>` — that is exactly what let the `/:userId/balance` view split diverge from the SDK type silently.

### SDK (`@oxy.so/core` — `oxy.ethos`)
- Read-only for people: `balance(userId?)` (no id = the signed-in user's full balance), `transactions(userId?, { limit, offset })`, `leaderboard({ limit, offset })`, `rules()`, `influence(userId?, context?)`.
- Awards come only from apps, server-side: `OxyServer.ethos.award` (service token with `ethos:write`), which sweeps `GET:/ethos/`.
- Nobody at Oxy moves a person's ethos by hand: there are no staff rule edits, reversals, voids, recalculations or disputes in the SDK.
- **Deleted:** karma mixin + `KarmaRule`/`KarmaHistory`/`KarmaLeaderboardEntry`/`KarmaAwardRequest` types + `User.karma` field + `UserStats.karmaScore`.
- **SEMVER NOTE:** the karma removal was a breaking change. Peer ranges in `@oxy.so/services` were updated at publish time.

### Services (`@oxy.so/services`) — Trust screens
- 4 screens renamed Karma*→Trust* + About/FAQ under `src/ui/screens/trust/`.
- **BREAKING `RouteName` change:** removed `KarmaCenter|KarmaLeaderboard|KarmaRewards|KarmaRules|AboutKarma|KarmaFAQ`; added `TrustCenter|TrustLeaderboard|TrustRewards|TrustRules|AboutTrust|TrustFAQ`. Consumers calling `showBottomSheet('Karma...')` MUST migrate. `test-app-expo` already migrated.

## API: userCache Invalidation Rule

**Every** API route that modifies user state (`updateUserProfile`, `PATCH /privacy/:id/privacy`, `PUT /users/:userId/privacy`, etc.) MUST call `userCache.invalidate(userId)` after the write. Skipping this causes the in-memory cache to return stale pre-write data on the next `getUserBySession`, silently reverting client updates.

Every `rateLimit()` call MUST also pass a unique `prefix` (see "Rate Limiting" below) — the factory in `packages/api/src/middleware/rateLimiter.ts` enforces it as required.

## Rate Limiting (api)

All limiters use `rate-limit-redis` with a shared ioredis client. The factory `rateLimit({ windowMs, max, prefix, ... })` in `packages/api/src/middleware/rateLimiter.ts` requires a unique `prefix` per limiter instance.

**Why unique prefixes are mandatory** (commit `ef222ecc`): without a per-instance `prefix`, every `rate-limit-redis` store writes to the same default Redis key. When a request passes through the global limiter AND a route-specific limiter, the same key is incremented twice and `rate-limit-redis` throws `ERR_ERL_DOUBLE_COUNT`, halving the effective budget. Each limiter MUST own its own key namespace.

**Convention**: `rl:<scope>:` where scope identifies the limiter purpose.

**Prefixes in use:**
- `rl:general:` — global limiter (1000 / 15min)
- `rl:idp:service:` — IdP worker server-to-server READ budget (`/session/validate/*`, 20000 / 15min prod)
- `rl:cdn:` — the public by-id resolver behind `cloud.oxy.so/<id>` (`/cdn/*`, per visitor, 20000 / 15min prod). `isCdnResolverPath` exempts it from `rl:general` and `slowDown`; the Worker names the visitor with Cloudflare's same-zone `x-real-ip` (`workers/cloud/src/visitor.ts`), so `oxyTrustProxy` reads the visitor, not the Worker
- `rl:service:credential:` — a verified service credential, keyed `<appId>:<surface>` (`serviceBudgetKey`, 60000 / 15min prod per surface). The surfaces (`ServiceWorkloadSurface` in `security.ts`) are `api`, `auth` (introspection), `federation-signing` and `federation-lookup`, so one kind of an app's traffic cannot starve another. The two federation surfaces are counted under `rl:federation:service:` at the `/federation` mount instead, with the same key (hashed address for anything without a service credential)
- `rl:auth:` — broad auth routes (`authRateLimiter`, 300 / 15min)
- `rl:user:` — user routes (`userRateLimiter`, 200 / 15min)
- `rl:auth:challenge:`, `rl:auth:verify:`, `rl:auth:refresh:`, `rl:auth:lookup:`, `rl:auth:session-claim:`, `rl:auth:oauth-authorize:`, `rl:auth:oauth-consent:`, `rl:auth:oauth-token:`, `rl:auth:login:`, `rl:auth:client-lookup:`
- `rl:auth:service-token:` (per `appId:credentialId`, charged only after the secret is verified, 30 / 5min), `rl:auth:service-token-address:` (per-address flood ceiling before authentication, 600 / 5min), `rl:auth:service-token-workload:`, `rl:auth:service-token-github-actions:` (per hashed address, 120 / 5min, ADR 0057) — the service-token mint. `isServiceTokenMintPath` exempts it from `rl:general`, `rl:auth` and `slowDown`, because every service mints from the cluster's one NAT address with no bearer yet
- `rl:inference:catalogue:` (per address, anonymous/public viewers) and `rl:inference:catalogue:service:` (per `appId:credentialId`); likewise `rl:inference:reporting:*` / `rl:inference:routing:*` with `service-*` twins — an application credential skips the address bucket for its own (`utils/serviceRateLimitKey.ts`)
- `rl:session:device-token:` — the zero-cookie device-secret mint (`POST /session/device/token`, `packages/api/src/routes/sessionDevice.ts`)
- `rl:apps:authorized:read:`, `rl:apps:authorized:revoke:` — connected-apps (`AppGrant`) surface; `rl:auth:grants:read:`, `rl:auth:grants:revoke:` — OAuth grant management
- `rl:contacts:discover:` (200 hashes/request, 5 req/min/user)
- `rl:social-auth:`
- `rl:email:inbound:` (+ `rl:email:inbound:rcpt:`), `rl:email:proxy:` — the inbound webhook is verified and charged to its own budgets before the global limiters, which skip it (`isEmailInboundWebhookPath`)
- `rl:userdata:write:`
- `rl:ethos:read:`, `rl:ethos:award:`, `rl:ethos:admin:`, `rl:ethos:dispute:`
- `rl:auth:session-approve-info:`, `rl:auth:session-authorize-signed:` — Commons QR handoff endpoints
- `rl:auth:session-finalize:` — OAuth-bound Commons approval finalize (issue #691 Phase 3, `POST /auth/session/finalize/:sessionToken`); `rl:auth:session-deliver:` — automatic push delivery (Phase 4, bearer-required); `rl:auth:session-opened:` — delivery-opened progress ping (Phase 4, no bearer)
- `rl:identity:export:` (5/hr — signed data export), `rl:identity:domainreq:`, `rl:identity:domainverify:` — domain verification
- `rl:civic:attest:` (real-life QR attestation), `rl:civic:validate:` (jury vote submit), `rl:civic:vouch:` (personhood vouch/withdraw), `rl:civic:credential:` (credential issue/revoke)
- `rl:transparency:read:` — public transparency-log reads (`GET /transparency/*`, 600 / 15min)
- `rl:updates:manifest:` (public expo-updates manifest poll), `rl:updates:publish:`, `rl:updates:read:` — Oxy Updates admin surface

## Federation (`@oxy.so/federation`)

`packages/federation` → `@oxy.so/federation` (published to npm — `package.json` is the version source of truth, not this file) is the app-agnostic ActivityPub identity + follow engine substrate: the network-connector contract, normalized cross-network DTOs, HTTP signatures, the local-actor builder, and remote-actor resolution. The isomorphic `.` entry stays free of Express and database drivers so it can be imported anywhere; the runnable engine (signed fetch, delivery transport, webfinger/actor/inbox routers) lives under the separate `./node` subpath so it never enters isomorphic bundles. Mention is the connector consumer; oxy-api imports only pure functions off the isomorphic entry — host canonicalisation (`canonicalFederationHost`, `isSameFederationHost`), the upstream-URL parser (`federatedUsernameFromUpstreamUrl`), and HTTP-signature signing (`signRequest`) — never the connector contract or the `./node` Express routers.

**Bridge relabelling — the mechanism ships here, the trust entries never do.** An account republished by a bridge (e.g. `@wired@bird.makeup`, mirroring X's `@wired`) is re-labelled onto the network it actually came from. `createBridgeRelabeller(entries)` — the derivation engine, the network vocabulary (`FEDERATION_NETWORKS`: x, instagram, bluesky), and the bidirectional upstream-profile-URL rule (`upstreamProfileUrl` / `parseUpstreamProfileUrl`, ONE declaration read forwards to render a link and backwards to recognise a pasted one) — ships with ZERO bridge entries. Which operators may be trusted to re-attribute somebody's account is a moderation judgement each consuming app commits and answers for; `entries` is a parameter, never baked in. Mention's own reviewed list lives in `Mention/packages/backend/src/connectors/activitypub/federationBridgePolicy.ts` (see that repo's `AGENTS.md`).
- `relabel: 'enabled' | 'pending_dedup'` per entry — relabelling MANUFACTURES duplicates (two bridges of one network start rendering the identical handle), so an entry can be committed and reviewed while staying inert until its collision set is measured and any pre-existing duplicates are merged.
- An empty derived handle is refused, never merged: it is the signature of a BROKEN derivation rule, not an unusual account, and merging on it would collapse every actor on a domain onto one person.
- FEP-fffd `proxyOf` (`readProxyDeclarations`, `upstreamHandleFromProxyOf`) is parsed for every actor but is only ever a derivation SOURCE inside a reviewed bridge entry — never honoured globally, because it is a claim an untrusted remote actor makes about its OWN identity (any actor on any instance can publish a `proxyOf` naming anyone). `authoritative` on a declaration defaults to `false` when absent and is read as `=== true`, never by truthiness — it is the one bit separating "this actor IS that account" from "this actor is one copy of it." Nothing in production ingests it yet (only two Nostr bridges publish it, and Nostr npubs have no `@handle@domain` form to relabel onto) — it exists so a future FEP-fffd bridge needs a reviewed entry, not new code.

**oxy-api adjudicates independently, with a second, deliberately un-consolidated trust list.** `PUT /users/resolve` binds a federated actor URI's host to the domain the caller asserts, so a service cannot vouch for a user on a host it does not own — a bridged identity is the one case those legitimately differ, and oxy-api decides for itself whether to believe a re-attribution via its OWN list, `packages/api/src/config/federationBridgeTrust.ts` (`bridgeVouchesForNetwork`), never importing Mention's. **This is not duplication and must not be "tidied" into one shared list.** Kept separate, drift fails CLOSED in both directions: an app derives for a bridge oxy-api does not trust → the resolve is refused and the actor keeps its bridge identity; oxy-api trusts a host no app derives for → nothing happens. Consolidating them would let a single unreviewed entry in either repository start re-attributing real people's writing — the redundancy is the safety mechanism, stated in comments at both this file and Mention's `federationBridgePolicy.ts` (two sites, so whoever next finds the same domains listed twice and reaches for the obvious tidy-up finds the reason first).

**Search by pasted profile URL.** Pasting an `x.com`, `instagram.com`, or `bsky.app` profile link into search now finds the account we hold under its federated handle (`nasa@x.com`) — previously unreachable by substring match, since we store the bridged identity, not the URL. `peopleSearchMatch` (`packages/api/src/utils/profileQuery.ts`) is the ONE chokepoint `/search`, `/profiles/search`, and `POST /users/search` all funnel through: when the pasted text parses as a network profile URL (via `federatedUsernameFromUpstreamUrl`, the SAME `FederationNetwork.storedUsername` rule the ingest path uses — never a second parsing rule, which is exactly how the Bluesky `.bsky.social`-suffix-dropping case would have silently diverged from ingest), the exact match REPLACES the fuzzy match rather than joining it, and a URL that parses but matches nobody returns zero rows rather than falling back to a fuzzy search. The URL is parsed only, never fetched — fetching a user-supplied URL from a search endpoint would be an SSRF surface for no benefit.

**People search ranking and filters.** `peopleSearchOrder(term)` (`packages/api/src/utils/profileQuery.ts`) is the ONE order `/profiles/search`, `/search` and `POST /users/search` apply, before `OFFSET`/`LIMIT`: relevance tier (`PEOPLE_SEARCH_TIERS`: exact username or federated handle local part, username prefix, exact name, name or name-word prefix, substring of username or name, anything else — description, location, a linked alias), then native before federated within a tier, ethos, shorter username, `id`. Relevance outranks origin on purpose: `nate@mstdn.social` beats `notasdenate` for `nate`, while `nate` (local) still beats `nate@mstdn.social`. The tier only orders the rows `peopleSearchMatch` admitted, so it needs no index. `GET /profiles/search?type=local` (or any `users.type`) and `&kind=personal` (any `users.kind`) narrow to the row's own values — both already on every result, so a filter reveals nothing new — and `type` other than `federated` skips remote discovery.

**People search ignores accents and letter forms.** `facu diaz` finds `Facu Díaz` and `judit` finds `Ｊｕｄｉｔ`. Folded text is STORED, not computed per query: `people_search_documents` (one per account) and `people_search_places` (one per saved place), kept by triggers on every write path (`packages/api/src/db/schema/peopleSearchTriggers.ts`: the versioned `people_search_fold_v1`, bounded input, never edit a released version). The API backfills and verifies existing rows itself, one throttled batch at a time (`services/peopleSearchBackfill.service.ts`; it starts no batch outside 02:00-06:00 UTC, set by `PEOPLE_SEARCH_BACKFILL_BLOCKED_WINDOWS` in `config/peopleSearchFlags.ts`). Search reads the documents only where that file's rollout is `enforce` AND the backfill marked them ready (today `off`; going to `shadow`, then `enforce`, is a reviewed code change, there is no environment variable); `shadow` serves the previous query and logs how the folded one compares (`peopleSearch.shadow`, never the term). A term is folded and then LIKE-escaped in SQL (folding turns fullwidth wildcards into live ones). The folded query (`utils/foldedPeopleSearch.ts`) matches, filters, ranks and pages on `people_search_documents` alone and reads `users` for the accounts of the page only; `/profiles/search` sends just the accounts that may be linked through the identity graph (`identityGroupCandidatesQuery`, which must stay a superset of what `external_identity_group_members` connects).

**Blocked-domain platform-data purge.** `POST /federation/domain-purge` (service auth, under the `/federation` mount's existing `federationServiceLimiter`) removes the federated identities and mirrored media Oxy holds for a blocked domain — the platform-side counterpart to an app's own content purge. Safe by default (`dryRun` defaults `true`) and doubly gated for a real deletion: the caller must pass `dryRun:false` AND the deployment needs `FEDERATION_DOMAIN_PURGE_ENABLED=true` set, else 409 — arming the endpoint is an operator decision on THIS deployment, independent of whatever calls it. Bounded and resumable (`limit` actors per call, default 200; response carries `done`/`nextCursor`/`remaining`); a repeated or already-completed purge is a no-op. A caller only ever deletes files it recorded itself (`req.serviceApp.appId` from the service credential, never the request body) — a user row shared with another application is archived, not deleted, and the response names the apps that kept it. Driven today by Mention's `run-blocked-domain-purge.yml` ECS one-shot (in-VPC, `main`-only — see `~/Oxy/Mention/AGENTS.md`).

## Oxy Updates — self-hosted OTA (api + ship + console)

Self-hosted `expo-updates`-protocol OTA server, namespaced entirely under `/updates/v1` (`packages/api/src/server.ts`) so it never clashes with the rest of the API.

- **Public manifest endpoint** (`packages/api/src/routes/updates.ts`): `GET /updates/v1/apps/:clientId/manifest` — no auth; `:clientId` is an `ApplicationCredential.publicKey` (`oxy_dk_…`). Resolves `(channel, runtimeVersion, platform)` from expo-updates request headers and returns a signed `multipart/mixed` manifest or a `noUpdateAvailable` directive via `manifest.service.ts`.
- **Admin surface** (`packages/api/src/routes/updatesAdmin.ts`): channel/publish/rollback management, gated by the `Application`/role permission system (not a separate auth scheme).
- **Check counts** (`services/updates/checkCounts.service.ts`, table `update_check_counts`): every manifest check of a known app adds one to its (application, runtime version, `expo-current-update-id`, day) row; a counter, never a log, with no device key, IP or user, and `unknown` for an update id that is absent or not a UUID. Read with `GET /updates/v1/check-counts?applicationId=&days=` (at most 90, the retention), gated like the other admin reads (`updates:manage` from the owning account's roles, or the app's own service token), and for these counts alone a first-party sibling's token: an application in Oxy's registry owned by the same account (Gemies' backend reading the Gemies and Alia apps): how many checks still come from an old update before an API change it depends on ships.
- **Models** (`packages/api/src/models/`): `AppUpdate`, `UpdateAsset`, `UpdateChannel`.
- **Services** (`packages/api/src/services/updates/`): `manifest.service.ts`, `publish.service.ts`, `signing.service.ts` (code-signing; throws `CodeSigningNotConfiguredError` when keys aren't set up — see the keygen script), `assetKeys.ts`.
- **Publishing CLI:** `@oxy.so/ship` (`packages/ship`, bin `oxy-ship`) parses an `expo export` output, hashes assets, and publishes to a channel via the admin API — see `packages/ship/README.md` It authenticates only by GitHub trusted publishing (`POST /auth/service-token/github-actions`, ADR 0057): no stored secret.
- **Console UI:** per-app Updates tab at `packages/console/src/routes/_layout/apps/$appId/updates.tsx` (+ `components/apps/updates-section.tsx`).

**General limiter threshold** (commit `641cea67`): raised 150 → **1000 / 15min**. The 150 ceiling was below a single authenticated user's normal traffic (feed scroll + socket fallback polling + profile loads + device-secret token mints). Per-endpoint limiters (`authRateLimiter` 300, `userRateLimiter` 200, `checkLimiter` 10/min, etc.) remain the relevant defense-in-depth. **Do NOT lower the general limiter below 1000 without measuring real production traffic.**

## Contact Discovery (api + core)

- Endpoint: `POST /contacts/discover` — accepts `{ hashedEmails: string[], hashedPhones: string[] }` (SHA-256 on client before sending; no PII stored server-side)
- Rate limited: 200 hashes per request, 5 requests/min/user
- Core namespace: `oxy.contacts.discover(hashedEmails, hashedPhones)`
- `User` model has `hashedEmail`, `hashedPhone`, `phone` fields; `hashedEmail` / `hashedPhone` auto-computed via pre-validate hook

## Accounts App Patterns (packages/accounts — "Accounts by Oxy")

**Post-PR #415: Accounts is KEYLESS and management-only.** All identity creation, key management, recovery phrase, backup, and key-based flows moved to `packages/commons`. Accounts signs in via the shared `OxyAccountDialog` from `@oxy.so/services` — email (code or link), an optional password and authenticator, or "Continue with Oxy" / the Commons QR (ADR 0030). Its security settings manage the password, the authenticator and its backup codes, and linking Commons (services panels over `routes/accountSecurity.ts` and `/identity/link`). Account deletion is the services' `DeleteAccount` screen (Bloom account center; a code emailed for the deletion, ADR 0030 D6); a Commons account deletes in Commons (`commons://delete-account`).

- **i18n**: `LocaleProvider` + `useTranslation` hook in `packages/accounts/lib/i18n/`; 11 locales (EN + ES fully populated); device locale via `Intl.DateTimeFormat().resolvedOptions().locale` (no `expo-localization` native module needed)
- **Typed routes**: `typedRoutes: true` in `app.json` — all `router.push()` calls must use typed path strings, no `as any` casts
- **Error boundaries**: at root, `(tabs)`, and `(auth)` layout levels using an `ErrorFallback` component
- **Activity History**: `/(tabs)/activity.tsx` using `GET /security/activity` with infinite scroll
- **Font**: do NOT set `fontFamily: 'Inter-*'` — Bloom's `Text` names Inter itself, and a raw `Text`/`TextInput` gets it from `@oxy.so/app-preset`'s Metro config (`metro/base-font/`; `Text.defaultProps` does nothing under React 19)
- **expo-router v56**: no `@react-navigation/*` direct imports; synthesize `{ type: 'OPEN_DRAWER' }` payloads inline
- **`(auth)` routing** (session-only gate): `(auth)`↔`(tabs)` now keys **purely on session** — `needsAuth = isAuthResolved ? !isAuthenticated : true`. No `hasIdentity`/`KeyManager` in routing. `(auth)/index.tsx`: session resolved + authenticated → `/(tabs)`; not authenticated → sign-in. Always clean up timers from entrance animations.
- **Username step**: use `useUpdateProfile().run()`, NOT `oxyServices.users.updateMe()` directly — it shows at once on `User` and the session, and settles with the server's answer. Stable initial value via lazy `useState` initializer (no `useEffect` reset on remount).
- **`useUpdatePrivacySettings`**: a bloom-data action. Its optimistic layer merges only the requested fields; the server's answer is merged over them, the server winning where it spoke; a failure drops exactly that layer and reads the settings again. Do not read the settings again after a success: the merged answer is the truth, and a re-read would race it.
- **Web sign-in**: same in-app `OxyAccountDialog` as native — no redirects. No web identity creation (Commons is native-only; Accounts web is management after sign-in only).
- **Shared modules** (use these, don't re-duplicate): `utils/relative-time.ts` + `hooks/useRelativeTime.ts` (i18n-aware relative time); `utils/device-utils.ts` (getDeviceIcon, getDeviceDisplayName, DeviceRecord, groupDevicesByType); `hooks/useAvatarUrl.ts`; `hooks/useDebounce.ts`; `constants/payments.ts` (FAIRCOIN_WALLET_URL); `constants/drawer-screens.ts` (typed DrawerScreenConfig[] — lives in `constants/` NOT `app/` so expo-router doesn't register it as a route); `constants/styles.ts` (`floatingPosition`: `Platform.select({ web: 'fixed', default: 'absolute' })` for floating action bar / FAB — used by `(tabs)/_layout.tsx` + `components/ui/bottom-action-bar.tsx`).
- **Shared UI components** (use these, don't re-duplicate): `components/ui/empty-state-card.tsx` — `EmptyStateCard` (icon + title + subtitle, optional `subtitleColor?`) — single shared empty-state used by security + payments sections (replaced 3 duplicated inline empty states); `components/ui/circle-icon-badge.tsx` — `CircleIconBadge` (36dp circular icon wrapper) — shared across identity cards, payments info, home actions; `components/ui/quick-action-button.tsx` — accepts `size?` prop (default 48) — reused by `bottom-action-bar` and `home-bottom-actions` (home footer no longer hand-rolls badge buttons).
- **God-screen decomposition**: section components under `components/sections/` (+ shared `GroupedItem`/`PrioritizedGroupedItem` types in `components/sections/types.ts`), `components/security/`, `components/home/`, `components/payments/`; hooks under `hooks/home/*`; identity auto-sync in `hooks/identity/useIdentitySync.ts`; pure helpers `utils/security-recommendations.ts`, `utils/payment-utils.ts`.
- **`payments.tsx`**: reads `timestamp` field (NOT `createdAt`) for payment/transaction dates.
- **Removed unused deps**: `@radix-ui/react-tabs`, `react-responsive`, `@lottiefiles/dotlottie-react-native`, `expo-symbols`. KEEP `expo-document-picker` + `expo-image-manipulator` (lazy-loaded optional peers of `@oxy.so/services`) and `@lottiefiles/dotlottie-react` (hard-required by web lottie export).

## Commons App (packages/commons — "Commons by Oxy", PR #415)

**NATIVE-ONLY identity vault — no web build, no Cloudflare Pages project.** All key/identity UX from Accounts has been extracted here.

- **Bundle**: `so.oxy.commons`, scheme `commons`/`oxycommons`, package name `commons`
- **Purpose**: Hello Human onboarding, create/import identity, recovery phrase, encrypted backup, key display, biometric sign-in, QR scanner + approval screens for "Sign in with Oxy"
- **Metro config** (MANDATORY): mirrors `packages/accounts/metro.config.js` exactly — the Bloom single-instance `resolveRequest` rewrite is required to prevent duplicate React context crashes
- **Pinned native deps**: match accounts / whatever the current Expo SDK bundles — `package.json` is the source of truth, do not hardcode versions here; honor root `overrides`
- **Routing**: bidirectional Stack guard; `useOnboardingStatus` with `hasIdentity` gate is correct here (Commons legitimately owns the identity gate). Native-only: Hello Human → welcome → create/import → vault group `(vault)`. No web entry variants or web blockers.
- **Onboarding gate is LOCAL-FIRST — never key it on session/network state.** `useOnboardingStatus` decides routing PURELY from local reads (`KeyManager.getIdentityStatus()` + an offline-safe onboarding-complete milestone); `isAuthResolved` / the SDK's cold-boot loading flag must never gate, delay, or downgrade that local verdict (an active session is only consulted as an earlier, authoritative override, never a routing precondition). `'none'` (welcome/auto-create) requires a positive `absent` verdict AND no identity marker — a marker-backed `lost` verdict routes to the recover-identity screen, and `unavailable` (storage threw) routes to a neutral retry surface, never to welcome/create. The create/import preflight uses `KeyManager.getIdentityStatus({ bypassCache: true })` plus the marker to decide whether it's safe to generate a new identity — do not reintroduce a cached `getPublicKey()` preflight for this decision.
- **For account management**: Commons deep-links to `accounts://` (Accounts). Accounts deep-links to `commons://` for key/backup/recovery/delete.
- **Delete account flow**: `commons://delete-account` — key-signed deletion via `KeyManager.getPublicKey()` → sign `delete:${publicKey}:${ts}` → `DELETE /users/me`. Strict order: `deleteAccount` → `purgeIdentity` (primary AND backup, success-only) → `signOutAll`; local-purge failure is non-fatal.
- **Recovery phrase**: mandatory acknowledgement screen at `/(auth)/create-identity/recovery-phrase` before identity creation completes; persistent reminder in Security screen until acknowledged.
- **CI wiring**: `packages/commons` added to root bun workspaces + `commons:*` scripts. No Cloudflare Pages deploy job. Ships via EAS only.
- **A0 prereqs:** Commons' `oxy_dk_…` `ApplicationCredential` (clientId) is registered in production → `packages/commons/constants/oxy.ts` (overridable via `EXPO_PUBLIC_OXY_CLIENT_ID`), minted/reconciled idempotently by `bun run register:commons-clients` (`packages/api/scripts/register-commons-clients.ts`), which also UNIONs the staff-only `identity:approval` capability onto Commons' `Application` record — the deploy step that makes its installs eligible push-delivery targets for `POST /auth/session/deliver/:authorizeCode` (issue #691 Phase 4). **Still pending:** a real EAS project ID (`packages/commons/app.config.js` `projectId` is still empty).

### On-device testing safety

**Never `pm clear`, Clear storage or uninstall Commons on a device holding a real identity.** Every Oxy Android app has its own UID (no `android:sharedUserId` since oxy#1388 Phase 2), so the Android Keystore that wraps Commons' copies of the identity (expo-secure-store primary, backup and phrase slots; the androidx-encrypted identity signer store) belongs to Commons alone. `adb shell pm clear so.oxy.commons`, *Settings › Apps › Commons › Storage › Clear storage* and an uninstall all wipe it. Commons then restores the identity silently from the Block Store device backup where Google Play services exist ([device-backup.md](../identity/device-backup.md)); otherwise only the recovery phrase (or the phrase-keyed encrypted backup) brings it back. Commons is self-custody: there is no server-side copy of the private key.

**Sibling apps are isolated.** Clearing, reinstalling or updating Mention, Accounts, Allo or any other Oxy app cannot touch Commons' Keystore; that app just loses its own session and gets it back from Commons / the device-session hosts. This is the #1388 property: verify it holds (Clear storage on a sibling, reopen Commons, no recovery screen).

**Verification recipe:** `adb shell dumpsys package <id>` and read the **`appId=`** field (NOT `userId=`, which never appears): every Oxy package shows its own numeric appId, and `grep sharedUser` returns nothing. Diff `so.oxy.commons`'s own `lastUpdateTime` before and after a test as proof the real identity's package was never touched.

Rule: test identity/SSO flows on the EMULATOR, or on a physical device holding only a disposable test identity you can recreate. Ship real Commons updates to real devices ONLY through the store / EAS update channel — never a developer `adb install -r` / `expo run:android` of Commons on a device with a real identity. See also "Android release signing — shared keychain" in `~/Oxy/AGENTS.md`: every Oxy app must still carry the one ecosystem certificate, because the signature permissions and Commons' caller check depend on it.

## Commons Civic Identity Layer — Oxy ID (Fases 0–4)

**Concept:** Commons by Oxy (`packages/commons`, native-only) is the user-facing UI for their **"Oxy ID"** — a self-sovereign civic identity built on DID + cryptographic keys + verifiable ethos + credentials + proof-of-personhood. The civic ENGINE lives server-side in `packages/api/src/services/civic/` + `packages/api/src/routes/civic.ts`. Ownership is proven by CRYPTO (per-subject hash-chained signed records), not by Oxy granting it. There is **zero "DNI"** terminology anywhere — the canonical name is "Oxy ID".

**Civic contracts:** `packages/contracts/src/civic.ts` — Zod schemas + inferred types for all civic surfaces. Consumed as `workspace:*` by api/core/services. **NOT published to npm.** Do not bump `@oxy.so/contracts` version for civic-only additions until Fases 0–4 are deployed and stable.

### Fase 0 — Signed Records v2 (hash chain)

- **Envelope v2** (`version:2, seq, prev, collection, rkey`): adds sequential ledger semantics on top of the v1 signing envelope. `seq` = monotone counter per `(subject, collection)`; `prev` = SHA-256 of the previous envelope JSON (or null for the first). Forms a per-subject, per-collection hash chain.
- **`RepoHead`** model (collection `repoheads`): one document per `(subject, collection)`, stores `seq + envelopeHash` — O(1) head lookup without scanning the chain.
- **`SignedRecord.nsid`** — the column name for `collection` is `nsid` (Namespaced Identifier, e.g. `app.oxy.card`, `app.oxy.credential`). Use `nsid` in queries; `collection` is the schema/SDK alias.
- **`signedRecordSigningInput` / `canonicalize`** from `packages/core/src/crypto/canonicalJson.ts` — signing input is `canonicalize(envelopeWithoutSignature)`. Used identically by client and server.
- **`verifyEnvelope` branching** in `packages/api/src/services/signedRecord.service.ts`: issuer === subject → self-signed (verify against subject's current VM); issuer === `OXY_DID` → custodial (verify via `verifySecret`-gated Oxy key); else → untrusted, reject.

### Fase 1 — Oxy Trust Civic Engine (ethos via attestations)

Ethos awards are NEVER self-issued. The flow: users generate signed attestation payloads client-side → civic service evaluates quorum/rules → calls `ethosService.award(...)` in-process with `emitAttestation:true` → awards are appended to the ledger as Oxy-signed `ethos_attestation` records.

**Award weights (civic categories):**
| Action | Points | Category |
|--------|--------|----------|
| `real_life_attested` | +25 | `physical` |
| `peer_validated` | +8 | `trust` |
| `validation_correct` | +3 | `trust` |
| `validation_incorrect` | -10 | `trust` |
| `personhood_vouched` | +5 | `trust` |
| `vouch_slashed` | -20 | `penalty` |

**Trust tiers** (same as base ethos): new → trusted (≥100) → high_trust (≥500) → verified (`User.verified`) → restricted (total<0 or abuseScore≥0.5).

### Fase 2 — Anti-gaming (real-life QR attestation + validator jury)

**Real-life QR attestation:** B opens Commons and scans A's `oxycommons://attest?subject=…&ctx=…&nonce=…&exp=…` QR. Commons shows A's public card, biometric-gates B's approval, then B signs an attestation on-device and POSTs to `POST /civic/attest`. Server verifies both signatures, checks exclusion rules, and awards `real_life_attested`.

**Validator jury:** contested or fresh attestations queue for random jury review. Selection: weighted-reservoir algorithm with `rngSeed` stored in the `ValidationRequest` document for audit. Graph/device/IP exclusion via `packages/api/src/services/civic/graphExclusion.ts` (rejects validators who share a device fingerprint, IP range, or have previously interacted with the subject). Affinity throttle prevents any pair from repeatedly validating each other. Quorum tally → `peer_validated` award; reversal of a prior vote → `vouch_slashed` penalty.

**Key files:**
- `packages/api/src/services/civic/graphExclusion.ts` — exclusion predicate
- `packages/api/src/services/civic/jury.service.ts` — weighted-reservoir selection, quorum, slash
- `packages/api/src/routes/civic.ts` — all civic endpoints (`/civic/*`)

### Real-Life Attestation transport — QR only

- The ONLY transport is the attest QR: `buildAttestQrPayload` → `oxycommons://attest?subject=…&ctx=…&nonce=…&exp=…` (raw query keys, there is NO `payload=` wrapper). A shows it, B scans it — in-app via `(scan)/index.tsx`, or from the system camera, which deep-links straight into `(scan)/attest`.
- **NFC/HCE was removed (2026-07-22).** It carried byte-for-byte the same payload, could only ever emit on Android (Apple gives no HCE to third-party apps), and forced a patch of the abandoned `react-native-hce` (dead `jcenter()` repos vs Gradle 9). Do NOT reintroduce it without owning the native module — `react-native-hce` is not an option. Design: `docs/superpowers/specs/2026-07-21-remove-nfc-hce-design.md`.
- Card feedback: the `attestGlow` SharedValue is threaded through `TiltContext` into the Skia canvas, driven by the `civic:attested` socket event to room `user:<subjectUserId>` emitted by `POST /civic/attestations` (payload `{byUserId, recordId, points, at, subjectUserId}` — clients drop malformed payloads whole and scope the effect to the active identity).
- Deploy-order rule: the api must deploy before a Commons build that requires new `civic:attested` payload fields ships (old api + new client = events dropped by the strict whitelist).

### Fase 3 — Proof of Personhood

**Mechanism:** multi-signal web-of-trust combining signed personhood vouches + real-life attestations + biometric confirmation.

**`utils/personhoodDerive.ts`:** evidence scoring formula — `evidence = 0.50 × vouches + 0.35 × realLife + 0.15 × biometric`; threshold θ = 0.60; if evidence ≥ θ, sets `User.verified = true` → ethos tier becomes `verified`.

**Vouch staking:** `POST /civic/vouch` — voucher signs a `personhood_vouch` record on-device; stake is burned if the vouch is later reversed (sets `vouch_slashed` penalty). `POST /civic/vouch/withdraw` — explicit withdrawal before system reversal avoids the slash penalty.

**Sybil clustering:** `packages/api/src/services/sybil.service.ts` — graph clustering on shared device fingerprints, IP ranges, and attestation patterns. Flagged clusters receive reduced evidence weight.

**Random audits:** reuse the Fase 2 jury mechanism on a random sample of verified users. Audit failure triggers `vouch_slashed` cascade on all vouches that user issued.

**`User.isSeedVerifier`:** bootstrap field on the `User` model. Set manually for the first batch of trusted users to seed the web-of-trust (required before personhood flows can propagate). Pending: populate seed verifiers in production.

### Fase 4 — Verifiable Credentials

**Collection NSID:** `app.oxy.credential`. One signed record per credential; `rkey` = credential UUID (unique per holder DID).

**Issuers:**
- **User-issued (self-signed):** `issuer === subject`. For personal attestations, claims about oneself.
- **Org-issued:** `issuer` = an Application's DID (Oxy key signing on behalf of the Application). Requires Application to be `type:'internal'` or `isOfficial`.

**`verifyCredential` checks (order):**
1. Parse and verify the outer signed envelope against the issuer DID's CURRENT active verification method (rejects if key was rotated/unlinked since issuance).
2. Check `credential.status` — rejects if `revoked`.
3. Check `credential.expiresAt` — rejects if past.
4. Returns parsed credential claims on success.

**Routes:** `packages/api/src/routes/civic.ts` at `/civic/credentials/` — `POST /issue`, `GET /list/:holderDid`, `GET /my`, `POST /verify`, `DELETE /revoke/:rkey`.

### Commons Nav (Oxy ID UI)

`packages/commons` tab structure — 3 NativeTabs:

| Tab | Route group | Content |
|-----|-------------|---------|
| ID (default) | `(id)` | Oxy ID card + DID + verifications + domain badges |
| Ethos | `(ethos)` | Standing hero + Skia composition donut + civic-duty CTA + signed activity ledger |
| Settings | `(settings)` | Trust & verification → Proof of personhood → Credentials |

- Active tab tint = `colors.text`; indicator/ripple = `primarySubtle`; background = `card`.
- **Scan FAB:** Bloom `Fab` on the ID landing screen opens `app/(scan)/` as a `fullScreenModal` — handles both `oxycommons://attest` (real-life attestation) and `oxycommons://approve` (sign-in handoff).
- **Ethos screen:** `components/ethos/*` — standing hero, Skia composition donut (shows breakdown arc per category), civic-duty CTA (prompts next action to grow standing), signed activity ledger (reads `GET /ethos/:userId/transactions` + `GET /civic/attest/history`).
- **QR schemes:** ALL use `oxycommons://` — `oxycommons://card` (share identity card), `oxycommons://attest?subject=…&ctx=…&nonce=…&exp=…` (real-life attestation), `oxycommons://approve?v=1&code=<authorizeCode>&...` (sign-in handoff). `oxydni://` scheme is removed entirely.


## No-IP invariant

Threat model: state-actor harassment of users. The platform must **never persist a user IP address** — raw, hashed, or geo-derived (country included, e.g. `cf-ipcountry`) — in the database, logs (pino fields), metrics metadata, or response DTOs. Salted hashes of the IPv4 space are brute-forceable by anyone with server access, so hashing is NOT an acceptable at-rest form.

- Removed entirely: `SecurityActivity.ipAddress`, `Session.deviceInfo.{ipAddress,location}`, `ApiKeyUsage.ipAddress`, the IP input to `deriveStableDeviceId`, IP-based anomaly detection (`detectRapidIPChanges`), and the civic `shared_ip` anti-sybil signal (`graphExclusion.ts` — device-fingerprint/interaction-history/affinity-throttle only now).
- **Anonymous rate-limit keys are the one place IPs may be touched, and only transiently:** they MUST go through `hashedIpKey` (`packages/api/src/utils/ipKey.ts` — HMAC(`DEVICE_ID_SALT`), IPv6 /56-bucketed) and live only as a Redis key with the limiter's normal TTL. Never key a limiter on raw `req.ip`.
- **The gate:** `scripts/check-no-raw-ip-keys.mjs` (CI job `Raw Client IP Guard`) censuses every `packages/*/src` with the TypeScript parser — not a regex, because most textual `req.ip` hits on this tree are comments — and refuses any read of `ip`/`ips`/`remoteAddress` or a forwarded-client-IP header that is not on its allow-list, and any such read inside a `rateLimit`/`slowDown` options object at all. Its allow-list is exact in both directions and names the residue. It is also what found the last raw key outside oxy-api — `packages/protocol/src/node/rateLimit.ts`, which keyed its in-process window map on a bare `req.ip ?? 'unknown'`; that is now hashed (below), so no live gap remains.
- **A limiter keyed on a principal must be mounted AFTER the middleware that resolves one, and must `skip` when it cannot.** `/store` writes shipped with `keyGenerator: (req) => req.user?._id?.toString() ?? req.ip ?? 'unknown'` mounted *before* `authMiddleware` on all nine write routes, so `req.user` was undefined every time the key was computed: the `?? req.ip` arm was not a fallback, it was the only branch that ever ran. Every store write minted a Redis key holding a raw client IP, and one office network shared one 20-per-minute budget — the exact outcome the limiter's own comment said keying on the account was there to prevent. An `?? req.ip` behind an unresolved principal is never a fallback; drop the IP arm and `skip` instead (`packages/api/src/routes/store.ts`, covered by `routes/__tests__/storeWriteLimiterKey.test.ts`). The same census found the shape three more times in `packages/api/src/routes/nodes.ts` (`nodeReadLimiter`, `nodeAdminLimiter`, `nodeManagedLimiter`), where the fallback WAS `hashedIpKey` — so no IP leaked and the failure was purely the dead per-user budget, everyone behind one NAT egress sharing one bucket. Fixed identically, and covered by `routes/__tests__/nodeLimiterOrdering.test.ts`.
- **"In memory" is not an exemption to the invariant.** `packages/protocol/src/node/rateLimit.ts` (the self-hosted / managed node's own limiter, in the PUBLISHED `@oxy.so/protocol`) keyed its in-process window `Map` on a raw `req.ip ?? 'unknown'` — never Redis, never disk, the mildest form of the problem and still the form. It now keys on `clientRateLimitKey`, an HMAC under a 256-bit salt drawn from `randomBytes` at module load and held only in memory. The salt is deliberately EPHEMERAL: a rate-limit window is short-lived and process-local, so nothing needs a key that survives a restart or means anything on another node — which makes a per-process salt both sufficient and better than a configured one (nothing to distribute, nothing to rotate, nothing to leak, and the mapping dies with the process). A node operator supplies no salt and cannot. Note the reach: `@oxy.so/protocol` is published, so this lands for consumers only on its next publish.
- **The one sanctioned exception:** inbound-email `Received:` headers (third-party SMTP sender IPs, not Oxy users) stored in `Message.headers` — standard email practice, owner-approved.
- Do NOT re-add IP capture "for security" (audit trails, anomaly detection, sybil resistance, etc.) — this was a deliberate trade-off, not an oversight. Design + rollout: `docs/superpowers/specs/2026-07-14-no-ip-storage-design.md`.

## Account invitations

`oxy.accounts.invitations` is the shared Console / Accounts / Services contract:
`create(accountId, { email, role, inherit? })`, `list(accountId)`,
`resend(accountId, invitationId)`, `cancel(accountId, invitationId)`,
`preview(token)` and `accept(token, selectedUserId)`. Email is delivery metadata,
not an identity constraint. The authenticated personal account shown on the
acceptance screen receives the membership only after confirmation; the server
requires the selected id to match the verified session subject.

The separate `account_invitations` rows hold hashed, seven-day, single-use tokens.
The email points to `https://accounts.oxy.so/invitation#<token>`: the token stays
out of request URLs, referrers and persistent query caches. Resending rotates the
secret; cancellation and consumption serialize on the invitation row. Acceptance
locks the inviter's membership rows and rechecks the role's full permission set
inside the same transaction that creates the membership. Existing active grants
are never overwritten. Expired invitations remain manageable for thirty days.
Mail delivery errors are surfaced; the manager can resend the retained row.

Nobody is added to an account without their consent. The direct add,
`POST /accounts/:id/members`, is retired: it answers 410 Gone with code
`MEMBER_ADD_RETIRED` and `details.replacement: "POST /accounts/:id/invitations"`.
`accounts.members.invite` was removed in core 5.2.0. Alia (OxyHQ/Alia#824) and
Mercaria (OxyHQ/Mercaria#1106) moved to invitations first. An app still on
services before 11.10.0 gets the 410 from its members screen until it upgrades.
Apply migration 0178 before rollout. SMTP delivery and the public acceptance URL
require an environment smoke test; automated tests use the real database and a mocked mail transport.

## Public follow-list ordering

`GET /users/:id/followers`, `/following`, and `/mutuals` must not expose the
chronology of relationships. `paginateActiveFollowUserIds` in
`packages/api/src/services/user.service.ts` orders by a deterministic hash of
counterparty account identity, then identity to resolve hash collisions, before
pagination. Follow timestamps and re-following do not affect an account's place.
`sort=stable` is the default; `recent` and `oldest` are deprecated compatibility
aliases with the same result. There is no public chronological override.

This preserves stable pagination for an unchanged graph, not snapshot isolation
across graph mutations. Public membership remains observable: comparing separate
snapshots can reveal additions/removals. Hashing determines presentation order;
it does not make public relationships secret. The query still filters by the
indexed edge owner, but must sort the eligible set instead of using the old
chronological covering index. Regression evidence: `user.service.followGraphSort.test.ts`
(reversed timestamps, replaced edge ids, re-follow, all sort aliases and three
list directions) and `user.service.graph.pg.test.ts` (pagination and visibility).


### Existing local bot characters

`packages/api/src/scripts/backfill-local-bot-characters.ts` repairs accounts that
predate character seeding: `kind = bot`, character NULL, no federation actor URI,
non-federated type, and non-archived status. This includes local automated bots;
`type` and `kind` are independent. It preserves every stored character and never
assigns a generated identity to a remote account. Seeds use the existing
`avatarCharacterFor(username)` creation policy.

Dry-run is a read-only transaction with a five-second statement limit and emits
the complete candidate inventory and SHA-256. Apply requires that exact hash,
locks candidates, compares the inventory again, and repeats eligibility plus
username in every conditional write. A stale review aborts the transaction.
Locks wait at most five seconds; statements at most fifteen. Configured Redis
must answer before writes; the normal identity invalidation runs after commit
and an ordered PING drains queued DEL/PUBLISH before process teardown. Without
Redis the report explicitly says local-only; it does not claim a broadcast.

Run dry-run in the deployed API environment and review its inventory before
`--apply --expected-hash=<sha256>`. The test suite uses its own migrated database
because this operation intentionally inventories all eligible accounts. Tests
cover existing/remote/archived/human exclusions, canonical seeds, idempotence,
concurrent character choice, lazy Redis readiness, command draining and failed
Redis before writes. Applying is an operational step, not a migration side effect.

For a reviewed one-shot before deployment, run
`node packages/api/scripts/prepare-local-bot-character-backfill.mjs --out=.local/avatar-backfill`.
It transpiles only that script, emits a SHA-checked gzip payload and an ECS command
array that imports the deployed image's existing `dist` dependencies. It performs
no service call, writes no container file and duplicates no repair logic. The
command budget is 6 KB, reserving 2 KB of ECS's 8 KB overrides limit. The same
generator accepts `--apply --expected-hash=<reviewed-inventory-hash>`; task launch
and inventory review remain separate operational actions.
