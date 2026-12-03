# Oxy authentication — canonical entry

Start here. Where any other page disagrees with this tree, this tree wins; where
this tree disagrees with the code, the code wins and the page is a bug.

Authentication documentation used to live in several places that each described
a different year — root docs, package READMEs, wiki copies, and plan documents
written before the thing they planned existed. Some promised sign-in-once
behaviour while others documented, correctly, that a new origin starts signed
out. This page exists so there is one place that is answerable for being right.

## Own products and external connections

[First-party platform access](./first-party-platform-access.md) is the canonical
integration rule: own Oxy apps do not request scopes, consent or per-app agent
access levels. External account connections remain OAuth-scoped and revocable.
[ADR 0049](../adr/0049-first-party-platform-authority.md) and its migration
tracker distinguish the accepted contract from deployed behavior.

## The model in five nouns

An **identity** is a cryptographic human identity controlled by its owner's root key, held in Commons ([ADR 0024](../adr/0024-one-oxy-account-root-holders.md)); an account without a key has no identity root and signs in by email ([ADR 0030](../adr/0030-email-code-password-authenticator.md)).
A **principal** is a personal account or autonomous bot authenticated onto a
device or browser profile ([ADR 0032](../adr/0032-autonomous-account-agent-keys.md)). An **account** is the subject an application acts as. A **device
session** is the server's record of one device, its principals, and their
contexts. A **device account context** is one principal acting as one account —
the globally switchable unit, and the thing `contextId` names.

Full definitions, the reason the pair rather than the account is the unit, and
the five distinct meanings of "sign out":
[principals-and-account-contexts.md](./principals-and-account-contexts.md).

## What is built

| Area | Page | State |
|---|---|---|
| Device session, device-first transport | [device-session.md](./device-session.md) | shipped |
| Principals, contexts, the directory | [principals-and-account-contexts.md](./principals-and-account-contexts.md) | shipped |
| Tokens and credentials (v2 claims) | [tokens-and-credentials.md](./tokens-and-credentials.md) | shipped |
| Opt-in live session-row validation and rollout | [live-session-authority.md](./live-session-authority.md) | opt-in |
| Published client compatibility during rollout | [published-client-compatibility.md](./published-client-compatibility.md) | published tarballs checked; UI adoption gate |
| Oxy services acting for people (declared, no permissions) | [first-party-delegation.md](./first-party-delegation.md) | ADR 0066; consumers migrating |
| Retiring own requester proofs and tasks | [first-party-tasks.md](./first-party-tasks.md) | superseded by ADR 0066; removed when their last callers move |
| Third-party integration | [integration-guide.md](./integration-guide.md) | shipped |
| The IdP's own shape | [README.md](./README.md) | shipped |
| The native cross-app device credential | [../SESSION-ARCHITECTURE.md](../SESSION-ARCHITECTURE.md) § Cold boot | built, not verified on a device |
| The account switcher on the directory | [principals-and-account-contexts.md](./principals-and-account-contexts.md) | shipped |
| Application roles: app-declared permissions, held by org role (Oxy's own apps, ADR 0056) or granted in Oxy (third-party), read by the app's backend | [application-roles.md](./application-roles.md) | built, not deployed |
| App assertions: which Oxy app a request comes from (ADR 0045) | [app-assertions.md](./app-assertions.md) | built, not deployed; needs the operator inputs listed there |
| The SDK's session host: a platform (OxyOS, Astro) holds the session, apps take its token (ADR 0058 decision 1) | [../SESSION-ARCHITECTURE.md](../SESSION-ARCHITECTURE.md) § Session host | SDK built (core 7.34.0, services 14.11.0); the server mint is ADR 0058 decision 2 |
| Terms and Privacy Policy change: acceptance at sign-up and the notice email | [terms-change-notice.md](./terms-change-notice.md) | in-app notice retired; email not sent |

## Why it is shaped this way

The decisions, each with the alternatives that were rejected and why — read
these before proposing a change to the model:

- [ADR 0001 — a device holds principals, and principals hold account contexts](../adr/0001-multi-principal-device-model.md)
- [ADR 0002 — one globally active context, activated through one endpoint](../adr/0002-global-account-context.md)
- [ADR 0003 — the browser DeviceSession hub](../adr/0003-browser-device-session-hub.md) (superseded: never deployed, deleted)
- [ADR 0004 — one headless `OxyRuntime` behind one public `OxyProvider`](../adr/0004-single-oxy-runtime-provider.md)
- [ADR 0024 — one Oxy account: `auth.oxy.so` is the web entry, the root lives in user-controlled holders](../adr/0024-one-oxy-account-root-holders.md)
- [ADR 0029 — one Oxy session: the dialog in every app, one browser session](../adr/0029-one-oxy-session.md)
- [ADR 0030 — email, code, password and authenticator; passkeys removed](../adr/0030-email-code-password-authenticator.md)

## What is NOT built yet

Stated here rather than left for a reader to infer from silence. Each is an
accepted gap with a named reason, not an oversight:

- **An account without a key signs in by email** ([ADR 0030](../adr/0030-email-code-password-authenticator.md),
  changing 0029 D1/D3): a 6-digit code or a link (which approves only the
  browser that asked), an optional password and an optional authenticator, all
  inside every app's dialog; there is no passkey and no web identity carrier.
  Sign-up, deletion and linking Commons are services panels, confirmed with an
  emailed code. Commons is the self-custody way. The accepted differences of
  `auth.oxy.so` from a minimal host — the full SDK graph,
  `style-src 'unsafe-inline'` for react-native-web, no release manifest yet —
  are listed in ADR 0028.
  Inventory, invariants and open items: [holders-and-recovery.md](../identity/holders-and-recovery.md).

- **The native shared DeviceSession credential is BUILT and UNVERIFIED ON A
  DEVICE.** A sibling official app's `deviceId` + `deviceSecret` now lives in a
  dedicated cross-app slot — its own `keychainService` inside the approved access
  group on iOS; on Android the device-session hosts (Commons, Accounts), reached
  through the signature-protected `OxyDeviceSession` provider — and the cold
  boot's `shared-device-adopt` step joins it before falling back to
  `commons-proof-signin`. That is what separates the self-custody identity key from
  ordinary session transport: an ordinary app never needs identity-key access.

  **What has not happened is a device run.** There is no gradle job in CI (the
  Kotlin compiles in a local Commons prebuild, and the identity host's crypto has
  a JVM unit test against `vectors.json`), and a real ContentProvider needs an instrumented
  test — so the Android and manifest invariants are held by source-level gates
  that run on every `bun run test` instead, each mutation-tested. Those gates
  read source; they cannot tell you the broker answers on a phone.

  Deliberately still out of scope: the identity vault is excluded from both the
  mirror and the adoption (a background persist inside the vault must not decide
  which session five other apps boot into), and `commons-proof-signin` (Commons
  signs a server challenge; the key never leaves it) is retained as the
  last-resort recovery lane for devices where nothing has published a
  credential yet.
- **A third-party OAuth token exchange carries no `deviceId`/`deviceSecret`**
  (#954). Its session is an isolated grant on its own derived device, and its
  lifetime is the access token: the zero-cookie mint lane's whole proof is a
  `deviceSecret`, so there is nothing to re-mint from, the 401 lane ends it
  loudly and the app runs the OAuth flow again. Only a trusted (official) app
  gets the pair.

## Rules that keep biting

- `contextId` is **not stable across a removal** — a removed-but-still-reachable
  pair comes back under a new id at an unchanged revision. Never persist one.
- Switchability is `available` alone. `available || onDevice` is wrong in both
  directions: it hides organizations the person has not used on this device yet,
  and offers rows the server refuses and heals away.
- `available` folds in principal liveness: a principal whose own personal
  session has died makes **every** context of theirs unavailable, delegated ones
  with live sessions included.
- Commons (`sessionMode: 'identity'`) never follows the switch and never gains a
  switcher. `switchToAccount` / `switchSession` throw there.

## Historical plans

`docs/architecture/` holds design documents that predate the current model —
including a transport proposal and an audit written before this work. They are
kept for provenance and are **not** current. Read them as history, and read the
ADRs above for what was actually decided.
