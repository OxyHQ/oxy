# One-time credit packs

An Oxy product sells prepaid credits as one-time orders. Oxy is the seller and
merchant of record and receives the whole payment on its own Peable merchant:
no connected account and no application fee. The selling product grants the
credits once Oxy reads the order as paid. Gemies is the first product (EUR); Homiio
sells its file unlocks the same way (USD).

This is the Mention Boost order shape (`mention-boost-checkout.md`) with the
offer and its switches in the billing catalogue instead of a product-supplied
amount.

## Catalogue

`BILLING_PRODUCT_CATALOGUE_FILE` holds one `creditPacks[]` entry per product:

| Field | Meaning |
| --- | --- |
| `productId` | A `products[]` entry of the same catalogue. Its `applicationId` and `ownerAccountId` must match the active application, or the product is `PRODUCT_ACCESS_NOT_CONFIGURED`. |
| `currency` | `EUR` or `USD`: the one currency every pack and the custom amount of this product are priced and charged in. Gemies: `EUR`. |
| `taxCode` | A Peable Tax code. |
| `returnUrl` | Where the hosted checkout returns, paid or not. |
| `termsVersion` | Names the consent wording and terms the buyer accepts. |
| `purchasesEnabled` | The launch switch. `false`: no new order. |
| `euConsumerChargesEnabled` | Whether EU consumers may be charged. Keep `false` until the EU VAT registration (OSS) is in place. |
| `packs[]` | `packId`, `version`, `credits`, tax-inclusive `amountMinorUnits` (cents of the product's `currency`). |
| `customAmount` | `null`, or `version`, `minCredits`, `maxCredits` and the minor units of the product's `currency` per 1,000 credits. A total rounds up to one minor unit. |

A changed price or credit count is a new `version`.

## Routes

- `GET /billing/credit-packs/:productId` (public): `purchase` and `euPurchase`
  availability, the product's `currency`, `termsVersion`, the packs and the
  custom amount. Packs stay
  listed while purchases are off.
- `POST /billing/credit-packs/:productId/checkout` (the product's registered
  workload, `X-Oxy-User-Id`, `oxy:credit-packs` write): `packId` (or `custom`),
  `packVersion`, `credits`, `idempotencyKey`, the buyer's declared billing
  `country`, and `review` (`immediateStart: true`, `termsVersion`,
  `amountMinorUnits`, and the product's `currency`; any other currency is
  `409 CHECKOUT_REVIEW_CHANGED`). The buyer's consent time and terms
  version are stored on the order.
- `GET /billing/credit-packs/:productId/checkout/:operationKey` (same caller):
  `pending`, `fulfilled` (with `paidAt`) or `closed` (with `closedReason`).

Errors: `503 PURCHASES_UNAVAILABLE`, `403 PURCHASES_UNAVAILABLE_IN_COUNTRY`,
`403 BILLING_EMAIL_REQUIRED`, `409 CHECKOUT_REVIEW_CHANGED`,
`409 IDEMPOTENCY_CONFLICT`, `422 INVALID_CREDIT_AMOUNT`,
`503 PRODUCT_ACCESS_NOT_CONFIGURED`, `404 CHECKOUT_NOT_FOUND`.

The product grants credits only for `fulfilled`, once per operation key, after
matching the payer, pack, credits, amount and currency to its own order. A
browser return only prompts a status read.

## The order

The session is a one-time hosted Peable Checkout in the product's currency with an inline
tax-inclusive price, the product's tax code, `automatic_tax` and a required
billing address, tagged `oxy_product_id: <productId>_credits` (`gemies_credits`,
`homiio_credits`). Peable's signed checkout events and the recovery timer read the
session back; a delivery body is never applied. Switching purchases off stops
new orders and lets open ones settle.

## EU consumers while their charges are off

A declared EU billing country is refused before any order. A paid order whose
billing address is in the EU grants nothing: a card payment is refunded in full
(`closed`, `country_unavailable`); a FairCoin payment is logged for Treasury to
return (`country_manual_refund`).

## Switching it on

1. Publish the product's terms and set `termsVersion` to match the product's
   consent wording.
2. Set `purchasesEnabled: true` (and `euConsumerChargesEnabled: true` only once
   the EU VAT registration exists) in oxy-infra's billing catalogue, apply the
   SSM parameter and reload oxy-api, which reads it at task start.

The runtime itself must have `purchasesEnabled`, `eventsEnabled` and
`recoveryEnabled`.

## Sellers

The workload that may start and read a product's orders is named in
`config/creditPackSellers.ts` (`CREDIT_PACK_SELLERS`), and its registry entry
declares `oxy:credit-packs` write (ADR 0066):

| Product | Seller application | Currency |
| --- | --- | --- |
| `gemies` | Alia (`ALIA_APPLICATION_ID`), until the Gemies cut-over | `EUR` |
| `homiio` | Homiio (`HOMIIO_APPLICATION_ID`) | `USD` |

### Homiio's file unlock (not done)

Homiio sells one file unlock as a one-credit pack. Its `creditPacks[]` entry goes
in oxy-infra's billing catalogue later, with the coordinator's OK. **None of this is
in production yet.**

```json
{
  "productId": "homiio",
  "currency": "USD",
  "packs": [{ "packId": "file_1", "version": 1, "credits": 1, "amountMinorUnits": 499 }],
  "customAmount": null
}
```

The rest of that entry (`taxCode`, `returnUrl`, `termsVersion`, the two switches) is
Homiio's to set, and `homiio` must also be a `products[]` entry under Homiio's
application.

## Not covered yet

There is no in-product withdrawal or refund flow: a withdrawal is handled by
Oxy support, which refunds through Peable and removes the credits by hand.
