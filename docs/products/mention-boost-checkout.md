# Mention Boost checkout

## Business Boost credit for direct Mention checkout

This contract is for the Business grant follow-up. Oxy issues the monthly
allowance through the Business subscription. Mention verifies the payer and
post, then creates the one-time Peable order for the amount still payable.
The allowance applies only to Boost, expires at the monthly period end, and
has no rollover or cash value. The grant's configured amount and fixed currency
equivalent are authoritative.

The credit endpoints use the registered Mention workload and the payer's
`actingFor` account under `oxy:mention-boost`. Oxy resolves the payer's eligible
Business organisation and grant. Spending requires active membership with
`billing:manage` and an active Business subscription in the access ledger.

Mention sells the Boost itself, on Peable: its own product, checkout, webhook and
refunds, in its app scope on the Oxy merchant
([ADR 0076](../adr/0076-peable-is-the-commerce-platform-oxy-keeps-identity.md),
[Mention's Boost](https://github.com/OxyHQ/Mention/blob/main/docs/boost.md)). Oxy has
no Boost checkout.

`GET /billing/mention-boost-credits?currency=EUR` reads the current allowance
in the requested checkout currency. The response has these fields.

| Field | Value |
| --- | --- |
| `remainingAmountMinorUnits` | Nonnegative integer. Zero for a payer with no eligible Business grant. |
| `currency` | The requested ISO currency code. |
| `billingPeriodId` | Opaque monthly period ID, or `null` when the payer has no grant. |
| `periodEndsAt` | UTC ISO timestamp, or `null` when the payer has no grant. |

`POST /billing/mention-boost-credits/consume` takes `checkoutKey`,
`billingPeriodId`, `amountMinorUnits`, and `currency`. Use the period returned
by the read, including `null`, and the same checkout key used for the
contribution and Peable order. Persist those inputs before dispatch. A consume
is required even when the read shows zero so the payment uses a durable
allocation and can detect a grant issued between the two requests.

```json
{
  "consumptionId": "opaque-receipt-id",
  "checkoutKey": "mention-contribution-id",
  "billingPeriodId": "opaque-monthly-period-id",
  "currency": "EUR",
  "creditAmountMinorUnits": 700,
  "checkoutAmountMinorUnits": 399,
  "grantUsdAmountMinorUnits": 5000,
  "grantEquivalentMinorUnits": 4600,
  "state": "held"
}
```

Oxy debits the smaller of the remaining allowance and requested amount in the
transaction that records the receipt. The two returned amounts add up to the
requested amount. The receipt freezes the original USD allowance and its full
equivalent in the checkout currency. These values are `null` for a payer
without an eligible grant. Mixed funding starts `held`. Fully covered and zero-credit
receipts start `settled`, which describes the Oxy credit allocation. A positive
`checkoutAmountMinorUnits` still requires verified payment from Peable.

A replay for the same payer and checkout key returns the recorded split and
current state, including after rollover or a lost response. If the period,
currency or amount differs from that receipt, return `409 IDEMPOTENCY_CONFLICT`.
Before a receipt exists, a stale period returns `409 BOOST_CREDIT_PERIOD_CHANGED`
and a checkout currency missing from the grant's fixed equivalents returns
`422 BOOST_CREDIT_CURRENCY_UNSUPPORTED`. Verify the allocation before opening
payment. USD and EUR orders spend from the same monthly balance.

`POST /billing/mention-boost-credits/resolve` takes `checkoutKey` and `outcome`
to reconcile a held allocation. Mention verifies the exact Peable order and
its outcome before calling it.

| Outcome | Effect |
| --- | --- |
| `paid` | Marks the hold `settled`. Mention can then apply the mixed-funded top-up. |
| `never_paid` | Marks the hold `released` after verified terminal nonpayment. Any restored amount goes to the original grant and expires with it. |

Repeating a resolution is idempotent. `never_paid` for a settled allocation
returns `409 BOOST_CREDIT_SETTLED`. A lost response or elapsed local deadline
leaves the hold in place while Mention verifies the provider outcome. A released
receipt closes its original checkout key.

On withdrawal, only the proportional Peable-paid share of the undelivered
balance can be refunded, rounded half up to the nearest minor unit. Boost
credit is never restored on withdrawal.
