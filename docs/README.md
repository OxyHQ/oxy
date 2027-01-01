# oxy (formerly OxyHQServices) — Platform Documentation

Dependency health: [`@oxy.so/doctor`](../packages/doctor/README.md) is the
read-only CLI for local and CI checks; pair it with the dependabot and autobump update PRs.

Comprehensive developer documentation for the Oxy platform: the identity
provider, the SDK, the "Oxy ID" self-sovereign identity + civic layer, and the
decentralization (user data nodes) layer.

---

## What Oxy is, on one screen

oxy (`@oxy.so/sdk`, formerly OxyHQServices) is the platform layer for the whole Oxy ecosystem. It
is four things in one Bun-workspaces monorepo:

1. **An API + a device-first, zero-cookie session model.** `api.oxy.so` owns
   the server-side `DeviceSession` authority (which accounts are signed in on
   a device, which one is active), addressed by a `deviceId` + `deviceSecret`
   the client persists first-party (no cookies, no refresh-token family).
   Every web/native app restores its session through the shared SDK's
   device-first cold boot and stays in sync across apps via the
   `session_state` socket event. A person signs in inside each app's own
   dialog — an email code or link, an optional password and authenticator, or
   Commons ([ADR 0030](adr/0030-email-code-password-authenticator.md)).
   `auth.oxy.so` is the third-party OAuth authorize/consent IdP and the browser
   bridge — it is not a relying party and not the session authority.

2. **A client SDK.** `@oxy.so/core` (platform-agnostic client, `SessionClient`,
   `/server` middleware), `@oxy.so/services` (the single UI SDK — `OxyProvider`
   on web and Expo/RN), `@oxy.so/contracts` (Zod API contracts), and
   `@oxy.so/protocol` (signed-record/crypto substrate). Every Oxy app
   (Mention, Allo, Homiio, Syra, accounts, console) consumes these for
   auth, profiles, payments, and media — zero per-app session code.

3. **Oxy ID — self-sovereign identity.** Account-anchored `did:web` documents,
   cryptographically signed records on a per-user hash chain, verifiable
   credentials, proof-of-personhood, and signed data export. Surfaced through the
   native-only **Commons by Oxy** vault app.

4. **Decentralization — user data nodes.** A user can run their own
   `@oxy.so/node` server that *owns* their signed records; Oxy keeps a fast,
   always-available read copy and re-verifies everything it ingests. Reads never
   touch a node.

**Ecosystem roles (fixed 2026-09-10):** Kaana is the inference API; Oxy is the
platform and the Oxy Console, where every API key — Alia, Kaana, Mention — is
issued; Alia is the assistant, with its own permanent product API. Request
routing between them: [inference/request-routing.md](inference/request-routing.md).

The unifying thesis: **ownership comes from cryptography, not from Oxy granting
it.** A record signed in Commons verifies identically on Oxy, on a personal node,
and in any third-party verifier — using the exact same `@oxy.so/core` code.

---

Own applications and external connections follow
[First-party platform access](auth/first-party-platform-access.md) (ADR 0049).
Own products do not request app scopes or consent; account and resource
boundaries remain. Delivery is tracked separately in the
[migration ledger](architecture/first-party-integration-migration.md).

## Table of contents (this doc set)

| Doc | What it covers |
|---|---|
| [architecture/overview.md](architecture/overview.md) | Monorepo packages, dependency graph, build order, package boundaries, end-to-end request flow |
| [auth/README.md](auth/README.md) | Auth & session entry point: device-first model, sign-in surfaces, the IdP's role |
| [auth/device-session.md](auth/device-session.md) | DeviceSession API (`/session/device/*`), `session_state` socket sync, multi-account switching, `SessionClient` |
| [auth/integration-guide.md](auth/integration-guide.md) | "Sign in with Oxy" for third-party apps: Console registration, OAuth 2.0 + PKCE (SPA / server / native), `OxySignInButton`, consent, grant revocation |
| [auth/application-roles.md](auth/application-roles.md) | Application roles: an app declares its own permissions (`payments.operate`) and its backend gates on them with `requireAppPermission`; Oxy's own apps declare them in code, held by the owning org's roles (ADR 0056), third-party apps' owners grant them to people — no operator allow-lists in app environments |
| [identity/README.md](identity/README.md) | `did:web` documents (custodial ↔ self-sovereign), signed records (envelope v2, hash chain, `verifyEnvelope`), signed export, domain verification, "Sign in with Oxy" |
| [identity/instance-fetch.md](identity/instance-fetch.md) | Oxy's instance actor signs one ActivityPub GET for a first-party service (`federation:instance-fetch`), so Oxy Move can read authorized-fetch servers without a key |
| [identity/organization-directory.md](identity/organization-directory.md) | Canonical organization identity, neutral entries, reviewed claims and service ingestion |
| [identity/organization-keys.md](identity/organization-keys.md) | An organization's identity key (ADR 0061): its DID `#key-1` and Peable wallet key, created in Commons by owners and admins, replaceable without the old key, never a way to sign in |
| [identity/ios-keychain-access-groups.md](identity/ios-keychain-access-groups.md) | DECIDED and implemented (ADR 0062): the iOS keychain split — identity secrets only in Commons' group, the wallet's signing keys in the wallet group (Commons, Peable), public keys shared; the migration and the release order |
| [identity/account-events.md](identity/account-events.md) | Account deletion → relying parties: signed `account.deleted` Security Event Token, webhook push with retries, `GET /account-events` pull feed, retention |
| [identity/app-profiles.md](identity/app-profiles.md) | Per-application profile overrides (ADR 0073): the surface registry, the one resolver, owner and application routes, scopes, events, privacy |
| [ethos/README.md](ethos/README.md) | Oxy Trust ledger (tiers/influence), crypto-owned ethos, F2 real-life attestation + validator jury, F3 proof-of-personhood, F4 verifiable credentials |
| [ethos/identity-signals.md](ethos/identity-signals.md) | What Oxy tells CrowdSource about a person (outside the EEA, under 14, linked accounts), the outbox and worker, the backfill |
| [ethos/standing.md](ethos/standing.md) | How apps read what a person's Ethos allows (`GET /ethos/:userId/standing`, `GET /ethos/thresholds`): the true signed balance, tier, `canPost`, features, the inert default and failing open, and what stands between today and scoring on |
| [ethos/dynamic-thresholds.md](ethos/dynamic-thresholds.md) | The exact published formula for the minimum Ethos of extras (links, messaging strangers, communities): percentile of active accounts, floor, cap, daily step, 7-day notice. The page the terms cite |
| [moderation/legal-flows-design.md](moderation/legal-flows-design.md) | DSA art. 17 statements of reasons, DMCA § 512 notice-and-takedown with a statutory clock, DSA art. 9/10 authority orders; how a CrowdSource jury and the statutory timeline interact; the contract Mention implements |
| [nodes/README.md](nodes/README.md) | The data-node model, `@oxy.so/node` server, registration, Oxy→node export, node→Oxy ingest (verify/LWW/fork/counter-sign), managed vault |
| [inference/README.md](inference/README.md) | **Start here for inference.** The developer guide: exact model vs power level vs app default, who owns what (app / Alia / Oxy edge / Kaana), request examples, errors, glossary |
| [inference/status.md](inference/status.md) | The inference status board: what is built, where, and the remaining rollout gates |
| [inference/request-routing.md](inference/request-routing.md) | The canonical Kaana/Alia/Oxy boundary, product request paths, provider-key custody and cutover gates |
| [telemetry.md](telemetry.md) | Anonymous activity headers, 60-second cardinality, collector/realtime boundaries and privacy contract |
| [runbooks/README.md](runbooks/README.md) | Rotation and break-glass procedures for every credential Oxy issues — trigger, commands, how to verify the write took, rollback, and what to do when the normal path is unavailable. The AWS half stays in `oxy-infra`. |
| [architecture/oxy-auth-platform.md](architecture/oxy-auth-platform.md) | The auth platform master plan (phases, decisions, target architecture) |
| [CHANGELOG.md](CHANGELOG.md) | Chronological "what changed and why" for the whole F0→F5 + Oxy ID rename + Commons/Ethos UI initiative, with commit SHAs |

### Reading paths

- **New to the platform?** Start with [architecture/overview.md](architecture/overview.md),
  then [auth/README.md](auth/README.md).
- **Integrating auth into an Oxy app?** [auth/README.md](auth/README.md) +
  [auth/device-session.md](auth/device-session.md) — RPs mount `OxyProvider`
  with a registered `clientId` and are otherwise zero-config.
- **Integrating "Sign in with Oxy" into a third-party app?**
  [auth/integration-guide.md](auth/integration-guide.md) is the copy-paste
  OAuth + PKCE walkthrough.
- **Building against Oxy inference?** Start at the
  [developer guide](inference/README.md), then
  [inference/request-routing.md](inference/request-routing.md) for your
  feature's path and [inference/status.md](inference/status.md) for the
  status board. Verify the
  exact audience, catalogue route, signed Kaana binding and charging stage rather
  than inferring production reachability from merged code.
- **Working on Oxy ID / Commons / civic features?** Read
  [identity/README.md](identity/README.md) → [ethos/README.md](ethos/README.md)
  → [nodes/README.md](nodes/README.md), in that order — each builds on the prior.
- **Want the history?** [CHANGELOG.md](CHANGELOG.md) maps every phase to its
  commits.

---

## Reference docs (existing, deployment/ops focused)

These pre-existing documents cover infrastructure, email, and platform-specific
topics and remain authoritative for their areas:

- [ARCHITECTURE.md](ARCHITECTURE.md) — system architecture: identity vs auth, device-first sessions, DB schema
- [AUTHENTICATION.md](AUTHENTICATION.md) — auth integration guide (Expo, Web, Node, WebSockets)
- [SESSION-ARCHITECTURE.md](SESSION-ARCHITECTURE.md) — session architecture in depth
- [SERVICE_TOKENS.md](SERVICE_TOKENS.md) — own workload identity and external service credentials
- [INFRASTRUCTURE.md](INFRASTRUCTURE.md) — AWS resources (ECS, ALB, ECR, ElastiCache, RDS PostgreSQL)
- [DEPLOYMENT.md](DEPLOYMENT.md) — GitHub OIDC, ECS Fargate, env vars, Cloudflare Pages
- [REDIS.md](REDIS.md) — ElastiCache Valkey: rate limiting, Socket.IO adapter, caching

---

## Guides

- [npm-releases.md](npm-releases.md) — shipping a package: bump, merge, trusted publisher, a brand-new package
- [postgres-and-drizzle.md](postgres-and-drizzle.md) — the entity-id shapes and `isLiveEntityId`, migration locks, timeouts, Drizzle binding traps
- [android-signing-and-app-scaffolding.md](android-signing-and-app-scaffolding.md) — the one ecosystem Android release key and its fail-closed check, Android device discovery from WSL, `create-oxy-app`, and two `@oxy.so/core` publishing lessons
- [mongo-to-postgres-ports.md](mongo-to-postgres-ports.md) — the checklist for porting a domain off MongoDB

---

## Engineering notes (moved out of `AGENTS.md`)

`AGENTS.md` is one short page: what the repo is, the commands CI runs, each
non-negotiable rule as a single imperative line ending in a pointer into this
tree, and a "before touching X read Y" map. It is loaded into every agent
session and bounded by `scripts/check-agents-md-size.mjs` (`bun run
validate:agents-md`), so rationale, incidents, measurements and worked examples
live here, never there — a rule is added to `AGENTS.md` only with its evidence
already written up below. The mechanisms and evidence it used to restate:

- [engineering/package-rules.md](engineering/package-rules.md) — the evidence behind every package boundary, build and runtime rule: the ambient-shim incident, the Hermes verification, the optional-peer resolver asymmetry, the peer-range upper bound, the pack/publish lifecycle table, the identity contract and coding standards
- [engineering/build-and-deploy.md](engineering/build-and-deploy.md) — AWS, the inbound email path, containers and the Dockerfile gotcha, the workspace and dependency graph, contract-first schemas, key entry points, published version notes; `#commands` holds the catalog, `bun pm pack`, `minimumReleaseAge` and the Jest / `bun test` split, `#architecture` the native-module version alignment
- [engineering/auth-and-identity.md](engineering/auth-and-identity.md) — the session contract, the application model, service tokens, the SSI layer, Sign in with Oxy, the Auth app
- [engineering/platform-features.md](engineering/platform-features.md) — workspaces, Oxy Trust, rate limiting, federation, OTA updates, contact discovery, the accounts and commons apps, civic identity, the no-IP invariant (`#no-ip-invariant`)
- [Expo and React](engineering/oxy-sdk-usage.md#expo-and-react) — JSX, NativeWind, Bloom components and the shared account UI
- [Historical Bloom migration plan](engineering/bloom-apps-migration.md) — archived design notes for console, accounts, auth and commons
- [engineering/sdk-patterns.md](engineering/sdk-patterns.md) — `HttpService`, Services' bloom-data stores and writes, `useSessionSocket`, the bottom-sheet and media patterns, `KeyManager` safety
- [engineering/local-dev-cursor-cloud.md](engineering/local-dev-cursor-cloud.md) — local infra, building shared libs, the end-to-end auth smoke test
- [engineering/per-owner-asset-rows.md](engineering/per-owner-asset-rows.md) — one live `files` row per owner per content hash, sharing storage: the model, the spelling-precise purge, `by-sha256`'s `ownerUserId`, migration 0124's measured lock profile, the rollout order and the cross-owner split script
- [engineering/file-country-restriction.md](engineering/file-country-restriction.md) — limiting an Oxy file to some countries: the `geo-block` / `geo-allow` markers the cloud Worker reads, fail-closed for an unknown viewer, the application API that limits its own content account's files, the sweep and its cost
- [engineering/measurement-traps.md](engineering/measurement-traps.md) — checks that run clean while measuring the wrong thing: what `origin/main..HEAD` actually compares, why `--theirs` is inverted during a rebase, and why a transforming query schema must parse its own output
- [engineering/account-query-migration-research.md](engineering/account-query-migration-research.md) — historical research (the mechanism went in Services 15.0.0): why changing `accountQueries` filters could overwrite persisted roots
- [engineering/package-namespace.md](engineering/package-namespace.md) — canonical npm names, package ownership and the clean `@oxy.so` scope boundary

---

## Audits (dated snapshots — provenance, not mechanism)

An audit records what was true at ONE commit, with `path:line` evidence. It is
never the mechanism doc: when it and the code disagree, the code is right and the
audit has aged. Each file names its commit in its own header.

- [audits/2026-08-15-account-and-application-ownership.md](audits/2026-08-15-account-and-application-ownership.md)
  — inference/billing attribution, `Application.ownerAccountId`, account-graph
  permissions and Console account switching, at `215b12fe` (OxyHQ/oxy#972
  workstream 1)
- [audits/2026-10-31-session-socket-actor-audit.md](audits/2026-10-31-session-socket-actor-audit.md)
  — HISTORICAL: a same-subject actor change delivered over the device socket leaves the old bearer,
  at `29ff6016d`; with its unbuilt [design](audits/2026-10-31-account-context-sync-design.md)
- [EMAIL.md](EMAIL.md) — native email (`username@oxy.so`), DKIM/SPF/DMARC, inbound webhook

For the authoritative rules and version matrix, see the repo
[`AGENTS.md`](../AGENTS.md).

---

## License

MIT (c) OxyHQ
