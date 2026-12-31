# Business Boost allowance and the Creator and Business plans

Status: built, nothing enabled. Creator and Business are not purchasable.

Terms: section 25 of the published Terms of Service ([oxy.so/transparency/legal/terms](https://oxy.so/transparency/legal/terms/#section-26)):
25.2 plans and prices (Personal, Family, Creator, Business), 25.4 credits and 25.6.3 the Business Boost allowance.
Section 25 is the legal source. Nothing here changes it.

## One plan definition

`@oxy.so/contracts`, `products/one.ts`, is the only place plan terms live: name, monthly and
annual price (USD minor units), storage, monthly credits, extra-credit discount, included app
subscriptions, Business base plus per-seat, and the Boost allowance. Everything reads it
through `getOnePlanDefinitions`, `oneOfferDefinitions` and `businessBoostGrantMinorUnits`.
`products/__tests__/oneAnnexD.test.ts` holds the Terms of Service's plan tables verbatim and fails if the
definition drifts. When the Terms change, republish them first, then change the test and the
definition together; never edit the test to follow the code.

The website (`src/data/pricing.ts`) carried its own copy, which had drifted: Personal Go, Pro
and Max showed 5,000, 13,000 and 63,000 credits against the Terms of Service's 4,000, 10,000 and 50,000.
It now re-exports the definition. The authoritative source for credits is section 25 of the Terms of Service, and the
contracts definition equals it.

PR #2492 had raised the Personal credits in `one.ts` to 5,000, 13,000 and 63,000 (the same
numbers as the website). That contradicts the Terms of Service (section 25), so the definition is back to the
Terms' numbers. If the higher allowances are intended, republish the Terms first, then change the
three values and `oneAnnexD.test.ts` together.

### Published Personal offer versions

Personal credits are one set of figures everywhere: Go 4,000, Pro 10,000, Max 50,000 a month
(Free none, Ultra 200,000). Screens format them from the plan definition per locale; no string,
translation or Stripe/Orbit product text holds a literal figure.

Saved offers are immutable, so the 5,000 / 13,000 / 63,000 offers that sold between #2492 and the
Terms' figures were not edited: `oxy_one_personal_{go,pro,max}_{monthly,annual}@2` carry the Terms'
credits (otherwise identical, same prices) and are the only Personal offers on sale. The `@1`
Go, Pro and Max offers stay registered, retired from sale, so a subscription bought under them keeps
resolving on its v1 segment with the credits it paid for. A renewal of that subscription is billed
on the same provider price, so it still resolves to v1 until the subscriber changes plan or cancels;
moving those subscribers to v2 is a decision of the owner and a provider change, not a code or balance
change. Never edit, unregister or put a `validUntil` on a v1 binding while a v1 subscription exists.

`oxyOnePersonalCatalogue()` (`personalPlanCatalogue.ts`) emits both: the current offers at their
published version, and the retired v1 offers (in `offers` only, never in `personalPlans`), so the
emitted set matches what the runtime registered. A new change of allowance is a new version, never
an edit; `personalPlanCatalogue.test.ts` pins v2 to the plan definition and v1 to its historical
credits, and that v1 and v2 differ in the monthly credits alone. A credit grant reads the offer
version of the subscription's own segment, so a change of the definition never alters a balance or a
period already granted; a new definition applies only to purchases that resolve on a new version.

## Creator and Business offers

`oxyOneCreatorBusinessCatalogue()` builds, from the definition only, one bundle offer per paid
plan and cadence (`oxy_one_<audience>_<tier>_monthly|annual`, like `mention_plus_monthly`),
each with a tax-inclusive USD display price. The Peable catalogue sync turns them into Orbit
products, prices and features unchanged. Business seats are a per-seat line on the
subscription, and the Mercaria or Homiio choice is made on the organisation; the offers carry
the base benefits only.

They stay closed:

- `startPersonalPlanCheckout` refuses an offer id of an audience that is not in
  `OXY_ONE_OPEN_AUDIENCES` (empty, in `oxyOneAudienceGate.ts`), whatever the catalogue, the
  runtime or the provider hold. There is no environment variable: opening one is a reviewed
  code change.
- The public catalogue lists each as `purchasable: false` and never advertises a purchase for
  them.
- The accounts plans card offers no checkout button for a plan marked `purchasable: false`.

This gate is the only thing that keeps them closed in the personal checkout: since the annual
Personal offers it accepts any published USD bundle price, so the set must stay empty until the
owner says otherwise.

Before Business can open: the per-seat checkout line and its credit-pool mapping, the
Mercaria or Homiio choice, and a decision on the points below.

## The allowance (D6.3)

Each paid Business plan includes US$50 of Mention Boost a month, or the fixed equivalent in the
currency used for Boost checkout. It renews every month, including on annual billing. It
does not roll over, has no cash value, cannot be transferred, is not refunded when the plan
ends, and pays for Boost only. Mention adds no label to a boosted post.

- `OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS` (5000) is the one configured amount.
  `OXY_ONE_BUSINESS_BOOST_EQUIVALENTS` is the fixed table for supported checkout currencies.
  The grant freezes the table and the USD base when the allowance month is first used.
  A USD-sold subscription can use its allowance for an EUR Boost at the €46 equivalent.
- The grant records the capability `mention:business_boost_grant`, which only Business offers
  carry. It is held only while the organisation's Business subscription is active in the access
  ledger, so a canceled, past-due or revoked subscription holds no allowance.
- One row in `mention_boost_credit_grants` per subscription and allowance month, created the
  first time the allowance is used (`unique(subscription_source_id, period_start)`), so a retry
  or a race never grants twice. Months are anchored at the subscription's first paid segment, so
  renewals, annual billing and upgrades neither skip nor repeat a month.
- All currencies spend from one balance, tracked as integer shares of the original grant.
  The smallest common multiple of the frozen equivalents gives an exact debit per minor
  unit. Balance reads round down to whole minor units in the checkout currency and
  preserve fractional shares for subsequent spends. The database enforces conservation
  across the available, held, settled and expired balances. Unspent balance expires after
  month end. History is append only in `mention_boost_credit_events`.
- Eligible payer: an active member of an organisation, with `billing:manage` there, whose
  organisation holds an active Business subscription. Oxy resolves it on every call; nothing the
  caller sends counts. Spending the shared allowance is treated as a billing action. That is a
  product choice; say so if editors should be able to boost with it.
- A payer in several eligible organisations spends the earliest-expiring allowance that can
  fund at least one minor unit in the requested currency.

## The contract with Mention

The wire contract is the "Business Boost credit" section of
[`mention-boost-checkout.md`](./mention-boost-checkout.md). The schemas are exported from
`@oxy.so/contracts` (`mentionBoostCredit*Schema`) so Mention parses what Oxy sends. Routes:
`GET /billing/mention-boost-credits`, `POST .../consume`, `POST .../resolve`; receiver
`oxy:mention-boost`, the Mention workload acting for the payer.

Internal seam, in `mentionBoostCredit.service.ts`:

| Call | Does |
| --- | --- |
| `readBoostCreditBalance(payer, currency)` | live eligibility, lazy issuance, remaining balance |
| `consumeBoostCredit(payer, {checkoutKey, billingPeriodId, amountMinorUnits, currency})` | one transaction: replay by payer and key, or lock the grant and debit `min(projected available, amount)` |
| `resolveBoostCredit(payer, {checkoutKey, outcome})` | `paid` makes a held debit final; `never_paid` restores it to its original grant |

A debit with a card part starts `held`. Nothing releases it on a timer: only Mention's
verified `paid` or `never_paid` does, so a lost response cannot give the credit back for a
Boost that was delivered. A held receipt blocks closing the payer's account. Restoring a hold
after its month ended expires it instead; it never funds a later month.

## Spending authority

An active Business organisation member needs `billing:manage` to spend its
shared allowance. Business checkout remains closed until it has been built
and smoke-tested.
