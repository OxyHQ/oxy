# Mention Boost checkout

Mention sells a one-time top-up for a post. Oxy is the merchant and receives the
entire payment. The post author receives no payout. Mention authenticates the
payer and applies its age, post eligibility and moderation rules before asking
Oxy to start an order.

## Workload contract

All four routes take the registered Mention workload's bearer and the payer's
`actingFor` account (`X-Oxy-User-Id`). Only an active local personal account can
pay. Starting a new order requires an account email for consumer notices. The
`oxy:mention-boost` write declaration also authorizes the status reads. The
API reads the declaration from code, so deploying it requires no application
seed. An environment that lacks Mention's registered application and workload
identity still needs the ordinary registration and workload binding.

- `GET /billing/mention-boost/checkout` returns `termsVersion`, `currency` (`EUR`),
  `minAmountMinorUnits` and `maxAmountMinorUnits`. The default range is €5–€500
  inclusive. The merchant may narrow it in runtime configuration.
- `POST /billing/mention-boost/checkout` starts or resumes an order. `amount`
  is in EUR major units with up to two fractional digits. `postId` is a local
  Mention post ID using letters, digits, underscores or hyphens, up to 160
  characters. The operation key is 8–160 characters from that same alphabet.
  Mention persists one key per contribution before dispatching.

```json
{
  "postId": "mention-post-id",
  "amount": 10.99,
  "currency": "EUR",
  "political": false,
  "idempotencyKey": "mention-contribution-id",
  "review": {
    "immediateStart": true,
    "termsVersion": "published-boost-terms-version",
    "amountMinorUnits": 1099,
    "currency": "EUR"
  }
}
```

Show a one-time order summary with the price and total including VAT/taxes.
Start the immediate-start acknowledgement unchecked. Use the published terms
for the customer's affirmative request to start delivery and acknowledgement
that withdrawal ends when Boost is fully delivered. The API checks the reviewed
amount and terms version before creating an order and stores the original
version and acceptance time on the intent. The Peable sheet collects the billing
location, computes and displays the included tax before payment and keeps the
total at the agreed price. Pass the reviewed total and currency as the sheet's
expected price. Customer-facing copy should refer to Peable or the payment
method without naming the underlying card processor.

Successful POST returns `state`, `intentId`, `operationKey`, `accountId`,
`postId`, `amount` and `currency`. An open `pending` order can also return
`checkoutUrl`, the same hosted source accepted by `PeableSheetCheckout` for
Plus. Treat its fragment as a payment capability and keep it out of logs.
`closed` means the order can no longer be paid. `fulfilled` includes `paidAt`
(first verified settlement) and `withdrawalDeadline` (14 days later, both UTC
ISO timestamps). A retry with changed order data is `409 IDEMPOTENCY_CONFLICT`.
A mismatched review is `409 CHECKOUT_REVIEW_CHANGED`. Amounts outside the
merchant's configured range return `422 INVALID_BOOST_AMOUNT`. Missing billing
email returns `403 BILLING_EMAIL_REQUIRED`. An unavailable runtime returns
`503 CHECKOUT_NOT_CONFIGURED`.

`GET /billing/mention-boost/checkout/:operationKey` returns the same state and
order data without a checkout URL. Unknown or differently owned operations
return `404 CHECKOUT_NOT_FOUND`. Mention should poll outstanding contributions
from its backend, including after the sheet is dismissed. Apply the top-up once
only after `fulfilled` and after matching the payer, post, amount, currency and
operation key to the original contribution. A browser callback only prompts a
check. Mention has no new Peable authority and Oxy sends no callback to Mention.

Oxy uses the existing signed Peable checkout events and recovery timer to
re-read the merchant's order. It only records settlement for a complete, paid
order bound to the frozen customer and exact tax-inclusive total. An async
payment still processing remains `pending`. After an interrupted response,
retry the same POST with the frozen review. Oxy can recover a created order by
its reference even after the provider's idempotency window. An operation never
creates a second checkout after its frozen expiry. Reserve a new contribution
only after the original is authoritatively closed.

## Withdrawal

When the payer confirms a withdrawal before the deadline and before delivery
finishes, Mention atomically stops spending that contribution and freezes its
remaining balance, the declaration time and a withdrawal ID. Keep the stop in
place while Oxy acknowledges and processes the request. Retry the identical
request from durable state after a failed handoff.

```json
{
  "operationKey": "mention-contribution-id",
  "withdrawalId": "mention-withdrawal-id",
  "undeliveredAmountMicros": 6005000,
  "requestedAt": "2026-12-02T18:00:00.000Z"
}
```

Send this to `POST /billing/mention-boost/withdrawals` as the payer. The original
authenticated Mention server time determines whether the claim was timely if
delivery to Oxy was delayed. Oxy checks the deadline and bounds the remainder
against the exact paid gross. One EUR is one million micros. The refund is
rounded once to the nearest cent, with half cents rounded up. Oxy returns
`operationKey`, `withdrawalId`, `requestedAt`, `refundAmountMinorUnits`,
`currency` and `state` (`pending`, `refunded` or `manual_review`). Replay the exact
POST for status. A conflicting replay returns `409 IDEMPOTENCY_CONFLICT` and an
ineligible request returns `404 WITHDRAWAL_UNAVAILABLE`.

Oxy queues the email acknowledgement independently of repayment. The existing
billing recovery timer retries both and submits one provider refund against the
original card payment using the durable external reference
`oxy-mention-boost-withdrawal:<intentId>`. A failed or canceled refund goes to
`manual_review`. Mention has already stopped delivery, so there is no recurring
payment agreement to cancel on the provider.

Peable offers FairCoin on every order. A FairCoin withdrawal also enters
`manual_review` because only Oxy's receiving wallet can return the coins.
Treasury needs an approved procedure to review these rows, return the
proportional amount to the verified original payer, and record the matching
Peable tax reversal on the original checkout sale using the same stable
external reference. Oxy reads back that reversal and marks the matching
withdrawal `refunded`. Verify the Treasury procedure and its tax reversal
in the test namespace before launch.

## Deployment

- Keep `BILLING_MENTION_BOOST_CHECKOUT_ENABLED=false` until rollout is approved.
  Set `BILLING_MENTION_BOOST_TERMS_VERSION` to the published version before
  enabling. Switching off creation still lets old orders settle and purchasers
  submit or check withdrawals while the runtime remains available.
- Use the existing `OXY_ONE_PEABLE_RUNTIME_ENABLED` and
  `OXY_ONE_PEABLE_RUNTIME_FILE` with `purchasesEnabled`, `eventsEnabled`, and
  `recoveryEnabled`. Keep the existing central billing workload profile,
  physically bound billing namespace, signed checkout webhook and outbound
  system email available. Confirm that the central merchant can use one-time
  EUR payment sessions, the configured HTTPS return URL, and refunds.
- Add `mentionBoost` to the runtime file with `returnUrl`, the approved Peable
  `taxCode`, and `faircoinWithdrawalsApproved: true` once Treasury is ready.
  Optional integer `minAmountMinorUnits` and `maxAmountMinorUnits` narrow
  the 500–50,000 range. Confirm the merchant's tax settings and applicable
  registrations in a test namespace. Peable prices the inline item from the
  frozen amount, so Boost requires no catalogue product, price or offer.
- Apply the API migration and deploy the API and Mention gateway before
  enabling checkout. Mention's own `BOOST_ENABLED` controls its feature.
