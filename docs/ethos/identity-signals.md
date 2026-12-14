# CrowdSource identity signals

CrowdSource scores a person in a closed EU/EEA only when Oxy reports that they
live outside it. Oxy sends
`PUT /v1/reputation/subjects/{userId}/identity-signals`; the contract is
CrowdSource's `docs/reputation/integration.md#identity-signals-oxy`.

## What is sent

Only for a local, active, personal account.

| Field | From | When unknown |
| --- | --- | --- |
| `outsideEea` | The rule below | Never `true` |
| `underFourteen` | `users.date_of_birth` | Omitted. The legacy `birthday` text is not read |
| `linkedUserIds` | Live `user_linked_accounts`, as the federated accounts the external-identity registry holds for them (at most 50) | Empty; derived again daily while a link is unregistered |

`outsideEea: true` needs both:

1. A residency statement outside the EEA: the declared billing country of a paid
   credit order, the default postal address, or a "home" profile place.
2. No stored country (any order, address or place) inside the EEA or
   unclassifiable.

Inside is the EU 27, Iceland, Liechtenstein and Norway (with the French outermost
regions and Åland). The United Kingdom and Switzerland are outside
(`config/eeaResidency.ts`). Phone numbers, languages, time zones and IPs are not
read.

An account that stops qualifying after being reported gets
`{"outsideEea": false}`. An account never reported gets nothing: CrowdSource
already treats it as inside. Neither a country nor a date of birth is sent or
logged.

## How it is sent

- Database triggers (`db/schema/identitySignalTriggers.ts`) mark
  `identity_signal_outbox` in the transaction that changes a date of birth,
  account kind or status, address, profile place, checkout or link.
- The API's worker (`services/identitySignals/worker.ts`) derives the current
  facts and sends them with `@crowdsource.you/core`, as the API's own workload.
  An unchanged signal is not resent. Failures back off to 6 hours and are never
  dropped; `403 region_not_eligible` is.
- A fourteenth birthday and a link registered later write nothing, so the row
  carries the time to derive again.
- Nothing about erasure: CrowdSource learns of it from `account.deleted`.

## Before CrowdSource accepts anything

Done by a person with CrowdSource authority; nothing in this repository does it.

1. The API's workload is bound to the application of its task role
   (`oxy-oxy-api-task`, currently Oxy Inbox, `6a37b3e61ddfd195b656819b`). That
   Oxy application needs an active tenant in CrowdSource.
2. Name that tenant's CrowdSource `app_…` id as `identitySourceApplicationId`
   (CrowdSource `docs/reputation/activation.md`, step 1).

Until then sends answer `401`/`403` and wait.

## Backfill

Accounts that predate the triggers: run **Backfill CrowdSource identity signals**
(`.github/workflows/backfill-identity-signals.yml`) after the release is
deployed, with `dry_run` first. It prints counts (`people`, `outsideEea`,
`insideEea`, `unknown`, and what it marks) and marks the outbox; the worker sends.

## Before the EU/EEA is enabled

CrowdSource's activation step 3 needs `underFourteen` and `linkedUserIds` for
people inside the EEA. Oxy does not send those today; add that before the switch.
