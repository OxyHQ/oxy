# Homiio+

Homiio+ is Homiio's own subscription, sold on its own the way Mention Plus and Allo Plus are:
one product, one capability, one checkout, one withdrawal path. Unlike Allo Plus, the paid Oxy One
Personal plans (Go, Pro, Max, Ultra) also include it, so a person can hold Homiio+ from two
sources: the standalone offer and Oxy One. Both grant the same `homiio` product's `plus` capability.

## Identities (`@oxy.so/contracts`, `products/plus.ts`)

`STANDALONE_PLUS_PRODUCTS` declares every standalone Plus once:

| | Mention Plus | Allo Plus | Homiio+ |
| --- | --- | --- | --- |
| product | `mention` | `allo` | `homiio` |
| capability | `plus` | `plus` | `plus` |
| monthly offer | `mention_plus_monthly` v1 | `allo_plus_monthly` v1 | `homiio_plus_monthly` v1 |
| annual offer | `mention_plus_annual` v1 | `allo_plus_annual` v1 | `homiio_plus_annual` v1 |

The name a person reads is **Homiio+**, Homiio's own word. Homiio's app shows the shared Plus UI
with `HOMIIO_PLUS` (`packages/services/ui/OxyAccountCenter/PlusAPI.bloom`, checkout store
`homiio.plus.checkout`), the same `PlusScreen`, `PlusCheckoutSheet` and `PlusSettings` as Mention and
Allo.

They are public ids, never a price. Homiio's application (`HOMIIO_APPLICATION_ID`,
`6a2f851751b784a86fd0e922`) owns the `homiio` product and registers it at boot
(`oxyOneAccessRegistration.service.ts`); its registry entry declares `oxy:product-access` read
(ADR 0066), so Homiio's backend reads a person's grants on
`GET /v1/products/homiio/access/:accountId/service-grants`. That answer already lists every
source: a person with both sees one `plus` capability backed by two grants (`origin` `individual`
and `bundle`), and keeps Homiio+ while either is active.

## One billing path for every standalone Plus

| | route |
| --- | --- |
| Plans (public) | `GET /billing/product-plans/homiio` |
| Review: terms version, first renewals | `GET /billing/product-plans/homiio/checkout` |
| Checkout with the payer's review | `POST /billing/product-plans/homiio/checkout` |
| Withdrawals (14 days) | `GET`/`POST /billing/product-plans/homiio/withdrawals` |
| Cancel, portal | `POST /billing/product-subscriptions/cancel`, `/portal` |

The same handlers as Mention Plus and Allo Plus; nothing in the API names Homiio. Withdrawals share
the `mention_plus_withdrawals` table and the 16-language acknowledgement, which names the product.

## With Oxy One

- A person whose Oxy One plan already grants Homiio+ cannot buy it again: the checkout refuses
  with a 409 (`Homiio+ access already exists`). Mention Plus answers the same case with its own
  code, `MENTION_PLUS_INCLUDED_IN_OXY_ONE`; that check is still Mention's only.
- A person who pays for Homiio+ on its own and then buys Oxy One is not switched yet: the
  switch that credits the remaining Plus period and cancels it (`peableMentionPlusSwitch`) handles
  Mention Plus only, so both subscriptions would keep billing. Generalise that switch to every
  standalone Plus an Oxy One plan includes before Homiio+ goes on sale.

## Price

Proposed by the owner, pending confirmation: **10 USD a month**, and the annual at twelve monthly
payments less 20%, **96 USD a year**. The price is not in code; it is set only in the reviewed
catalogue below.

## Not on sale until the owner sets the price

Nothing in code sells Homiio+. It goes on sale only through the reviewed runtime configuration
in OxyHQ/oxy-infra, the same files and runbook as Mention Plus (runbook 51,
`docs/runbooks/51-billing-runtime-bindings.md`). **None of these steps is done.**

1. Create the two Orbit prices: `scripts/sync-peable-catalogue.ts --kind existing_product`
   (dry run, then `--apply`) against a catalogue that declares the product and its offers.
2. `terraform-uswest2/config/mention-plus-catalogue.json` (SSM
   `/oxy/oxy-api/BILLING_PRODUCT_CATALOGUE`, mounted as `BILLING_PRODUCT_CATALOGUE_FILE`):
   - `products[]`: `{ "schemaVersion": 1, "id": "homiio", "ownerAccountId": <Homiio application's owner>, "applicationId": "6a2f851751b784a86fd0e922" }`
     (if the catalogue already declares `homiio` for Oxy One, keep that one entry);
   - `offers[]`: `homiio_plus_monthly` and `homiio_plus_annual`, version 1, `individual`, benefit
     `{ "kind": "capability", "productId": "homiio", "key": "plus" }`;
   - `prices[]`: each offer's Orbit price — **the amount is set here** (`amountMinorUnits`,
     `currency`, `interval`);
   - `productPlans[]`: the two offers with their display `price` (the same amounts, USD, tax
     inclusive) — **this publishes them**; without these entries
     `GET /billing/product-plans/homiio` answers `purchase: unavailable` with no plan.
3. `terraform-uswest2/config/personal-plans-runtime.json` (`OXY_ONE_PEABLE_RUNTIME`): the two
   offers' `providerPriceId`s.
4. Plan and apply only those two SSM parameters, then reload oxy-api (runbook 51), and verify
   `GET https://api.oxy.so/billing/product-plans/homiio`.

The annual price must be twelve monthly payments less 20% (the apps refuse any other annual total,
as for Mention Plus). Homiio+ is sold under the same reviewed terms switch as Mention Plus
(`BILLING_MENTION_PLUS_*` in oxy's `deploy-aws.yml`); confirm the published terms cover Homiio+
before publishing it.
