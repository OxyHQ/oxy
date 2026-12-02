# Inbox Plus

Inbox Plus is the `plus` capability of the `inbox` product in Oxy's
product-access ledger (ADR 0033). Oxy One grants it on **Pro, Max and Ultra**
(`@oxy.so/contracts`, `OXY_ONE_APP_SUBSCRIPTIONS.inbox`: Free and Go get no
Inbox tier). Oxy One purchasing is disabled in production; nothing here turns
it on.

## What Plus gives

The email limits of the existing `pro` tier in `EMAIL_QUOTAS`
(`config/email.config.ts`), no new limits:

| | free | Plus (= pro) | business |
| --- | --- | --- | --- |
| mailbox storage | 5 GB | 50 GB | 200 GB |
| attachment size | 25 MB | 50 MB | 100 MB |
| sends per day | 100 | 1,000 | 10,000 |
| recipients per message | 50 | 100 | 500 |

The mailbox-storage row is the legacy per-tier figure. Oxy One's shared storage
quota is owned by the shared-storage work (`feat/oxy-one-shared-storage`); when
it lands, the storage resolution there replaces that row. Nothing in this change
implements a storage quota.

## Where it is enforced

Server side only, in oxy-api. `EmailService.resolvePlan` decides an account's
limits for every send, attachment check and quota read:

1. **The account's own subscription** (`billing_subscriptions`: `Pro` or
   `Business`, active or trialing) is read first, exactly as before. Existing
   subscribers are untouched.
2. **Otherwise the ledger.** `hasInboxPlus(accountId)`
   (`services/inboxPlusAccess.service.ts`) reads the account's grant snapshot for
   product `inbox` and is true only when capability `plus` has at least one live
   grant for exactly that account and product. The ledger is read directly,
   not over HTTP, so it is the same read Mention's service-grants reader makes.

Either source entitles; the larger tier wins. A Plus grant never lowers a Pro or
Business subscriber.

`GET /email/quota` additionally reports `plan` (`free`, `plus`, `pro`,
`business`) so a client can label the account. It is a label only: the Inbox
web/Android client never grants anything from it.

## Failure and caching

- Fail closed: any ledger failure (product not registered, read refused,
  attribution mismatch) means "no Plus", logged, never a grant. An unregistered
  `inbox` product logs at debug level, since that is the state before the ledger
  rows exist.
- A grant is cached in-process for 30 s per account, so sends cost one ledger
  read per window; a refund or revocation bites within 30 s. A clean "no" is
  never cached, so a purchase is effective on the next request. A failed read is
  cached as "no" for the same 30 s so a ledger outage is not turned into a read
  per request.

## Preconditions in the ledger (data, not code)

The `inbox` product must be registered (`access_products`: id `inbox`, the Inbox
application, the Oxy owner account) and the Oxy One Pro/Max/Ultra offers must
carry the `inbox:plus` capability. Both come from the reviewed product
catalogue (`BILLING_PRODUCT_CATALOGUE_FILE`, oxy-infra) and
`scripts/sync-peable-catalogue.ts`; until then every account resolves to its
subscription tier or free.
