# Allo Plus

Allo Plus is Allo's own subscription, sold on its own (no Oxy One plan includes it) the way
Mention Plus is: one product, one capability, one checkout, one withdrawal path.

## Identities (`@oxy.so/contracts`, `products/plus.ts`)

`STANDALONE_PLUS_PRODUCTS` declares every standalone Plus once:

| | Mention Plus | Allo Plus |
| --- | --- | --- |
| product | `mention` | `allo` |
| capability | `plus` | `plus` |
| monthly offer | `mention_plus_monthly` v1 | `allo_plus_monthly` v1 |
| annual offer | `mention_plus_annual` v1 | `allo_plus_annual` v1 |

They are public ids, never a price. Allo's application (`ALLO_APPLICATION_ID`,
`6a2f851751b784a86fd0e92b`) owns the `allo` product; its registry entry declares
`oxy:product-access` read (ADR 0066), so Allo's backend reads a person's grant on
`GET /v1/products/allo/access/:accountId/service-grants`.

## One billing path for every standalone Plus

| | route |
| --- | --- |
| Plans (public) | `GET /billing/product-plans/:productId` |
| Review: terms version, first renewals | `GET /billing/product-plans/:productId/checkout` |
| Checkout with the payer's review | `POST /billing/product-plans/:productId/checkout` |
| Withdrawals (14 days) | `GET`/`POST /billing/product-plans/:productId/withdrawals` |
| Cancel, portal | `POST /billing/product-subscriptions/cancel`, `/portal` |

`/billing/mention-plus/checkout` and `/billing/mention-plus/withdrawals` stay as Mention's
names for the same handlers. Withdrawals of every standalone Plus share the
`mention_plus_withdrawals` table (a row names a source, never a product) and the 16-language
acknowledgement, which names the product.

## Not on sale until the owner sets the price

Nothing in code sells Allo Plus. It goes on sale only through the reviewed runtime configuration
in OxyHQ/oxy-infra, the same files and runbook as Mention Plus (runbook 51,
`docs/runbooks/51-billing-runtime-bindings.md`):

1. Create the two Orbit prices: `scripts/sync-peable-catalogue.ts --kind existing_product`
   (dry run, then `--apply`) against a catalogue that declares the product and its offers.
2. `terraform-uswest2/config/mention-plus-catalogue.json` (SSM
   `/oxy/oxy-api/BILLING_PRODUCT_CATALOGUE`, mounted as `BILLING_PRODUCT_CATALOGUE_FILE`):
   - `products[]`: `{ "schemaVersion": 1, "id": "allo", "ownerAccountId": <Allo application's owner>, "applicationId": "6a2f851751b784a86fd0e92b" }`;
   - `offers[]`: `allo_plus_monthly` and `allo_plus_annual`, version 1, `individual`, benefit
     `{ "kind": "capability", "productId": "allo", "key": "plus" }`;
   - `prices[]`: each offer's Orbit price — **the amount is set here** (`amountMinorUnits`,
     `currency`, `interval`);
   - `productPlans[]`: the two offers with their display `price` (the same amounts, USD, tax
     inclusive) — **this publishes them**; without these entries
     `GET /billing/product-plans/allo` answers `purchase: unavailable` with no plan.
3. `terraform-uswest2/config/personal-plans-runtime.json` (`OXY_ONE_PEABLE_RUNTIME`): the two
   offers' `providerPriceId`s.
4. Plan and apply only those two SSM parameters, then reload oxy-api (runbook 51), and verify
   `GET https://api.oxy.so/billing/product-plans/allo`.

The annual price must be twelve monthly payments less 20% (the apps refuse any other annual total,
as for Mention Plus). Allo Plus is sold under the same reviewed terms switch as Mention Plus
(`BILLING_MENTION_PLUS_*` in oxy's `deploy-aws.yml`); confirm the published terms cover Allo Plus
before publishing it.
