# Oxy One shared storage

One storage quota per account, set by the product-access ledger (ADR 0033), for
every Oxy product that stores files (Files, Mention media, Inbox attachments,
Noted, and a third-party application's files on its developer's account, ADR
0043 D3). Noted+ is storage-only and draws from the same quota.

Code: `packages/api/src/services/storageQuota.service.ts` (capacity),
`productAccessPersistence.service.ts` (`readLapsedQuotaGrace`),
`controllers/storage.controller.ts` (what the account sees).

## Units

Decimal, as the site advertises: **1 GB = 1,000,000,000 bytes**. The ledger holds
`storage_bytes` (unit `byte`) on product `oxy_one`:

| Plan | Quota (bytes) |
| --- | --- |
| Free (no purchase) | 2,000,000,000 |
| Go | 20,000,000,000 |
| Pro | 100,000,000,000 |
| Max | 500,000,000,000 |
| Ultra | 2,000,000,000,000 |

The pre-One floors stay binary because they always were: 15 GiB free
(16,106,127,360 bytes), 2 TiB and 5 TiB for the legacy Stripe `pro`/`business`
plans. An account's limit is the **largest** of: its free allowance or legacy
plan, its ledger quota, and any grace below (`legacyCombination: maximum`).

## Free allowance and the grandfather rule

Accounts **created before 2026-12-02T17:00:00Z keep 15 GiB for good**; accounts
created after get the advertised 2 GB. Nobody's capacity shrinks, nothing is
deleted, and no account is asked to do anything. This was chosen over a
time-boxed grace for everyone because it is the non-destructive option and costs
almost nothing: a read-only production measurement on 2026-12-02 found 1,031,612
accounts, 35 above 2 GB of originals, none above 15 GiB of originals and **one**
above 15 GiB once renditions count (about 20 GiB).

Storage was unmetered until this adapter is enabled, so a grandfathered account
that already holds more than 15 GiB would be over quota on day one. Until
**2027-03-03** (90 days after the cutover date) every grandfathered account may grow
to **twice its floor (30 GiB)**; after that date it simply cannot add bytes
until it is back under 15 GiB (or buys a plan). The accounts page shows
`quota.graceKind: "transition"` and `quota.graceEndsAt`.

## Downgrade and lapse: 30-day grace

When a quota stops (a downgrade, a cancellation, a failed payment, a plan that
ran out), the **previous quota keeps admitting uploads for 30 days**. The window
starts when the grant lapsed: its paid period end, or, if the source stopped
granting earlier, the provider's last observation. During it the account shows
`quota.graceKind: "downgrade"` and `quota.graceEndsAt`.

After it, an account that is over its quota **keeps every byte**: reads,
downloads, deletes, renames and smaller replacements still work, and only an
upload or edit that would add bytes is refused (`413 STORAGE_QUOTA_EXCEEDED`).
There is no deletion path tied to quota.

Fences (ADR 0033): a refunded paid period has its grants revoked and **gives no
grace**; account closure stops product-access writes as before. A renewal is not
a downgrade: a lapsed period of the same quota adds nothing.

## What the account sees

`GET /storage/usage` keeps `totalLimitBytes` as the quota the account **owns**
(grace never inflates it) and adds `quota`:
`{ standingBytes, enforcedBytes, overQuota, uploadsBlocked, graceKind,
graceEndsAt }`. `overQuota` is usage above the owned quota; `uploadsBlocked` is
usage at or above what admission currently enforces.

## How usage is counted

`storage_account_usage` holds each account's `file_bytes` (live rows and their
renditions) and `pending_bytes` (open reservations nothing stores yet). Only the
triggers of migration `0284` write it, in the transaction that changes `files`,
`file_variants`, a reservation or an application's owner or type. Admission
locks that row, so it costs the same for any account; a row not yet computed is
reconciled from the account's own indexed rows first. To compute every account
ahead of its next upload, or to repair the table:
`bun packages/api/scripts/backfill-storage-usage.ts [--all]`.

An upload's hold commits before its object is written, and the write runs
outside every transaction: no usage row is locked across an S3 call.

## Activation

1. Deploy the API (adds the catalogue's `storageAdapter.unadmittedPhysicalPaths`
   field; the catalogue schema is strict, so the runtime config must not carry
   it before the API does).
2. Apply `oxy-infra` `terraform-uswest2/config/mention-plus-catalogue.json` with
   the `oxy_one` product and `storageAdapter`, then roll `oxy-api`. At boot the
   API registers the `oxy_one` product row (no offers), because an unregistered
   product fails every capacity read closed.
3. Before step 2 re-measure: no account created on or after the cutover should
   hold more than 2 GB, and no account should exceed 30 GiB.

`unadmittedPhysicalPaths: "allow"` is deliberate for production: video, audio
and PDF renditions and visibility relocation copies write to the bucket without
a byte reservation (`oxy-one-physical-storage-draft.md`). The default `refuse`
fails them with 503, which would stop every rendition for every account. They
derive from bytes admission already counted, and their rows count against the
quota once recorded.

Oxy One **purchases stay off** (`purchasesEnabled: false`); this change adds no
plan, price or offer, so only the free allowance and any existing ledger grants
apply until the One offers are published.
