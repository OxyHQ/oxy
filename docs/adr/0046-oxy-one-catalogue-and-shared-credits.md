# 0046 — Oxy One catalogue and shared credits

Status: product direction accepted by Nate on 2026-10-17; commercial rollout pending.

Superseded in part by [ADR 0076](0076-peable-is-the-commerce-platform-oxy-keeps-identity.md): the product-access ledger as the access answer, the oxy-infra catalogue and oxy-held orders and credits move to Peable (Peable ADR 0027); they stay in force until its migration phases move each reader, and are deleted in its phase 6.

## Decision

The `/one` catalogue in the Website repository supplies Oxy One's personal,
family, creator and business plans, including monthly/annual prices, monthly
allowances, storage and product tier mappings. The shared display definitions
now live in `@oxy.so/contracts` (`products/one.ts`). Money remains integer USD
minor units. Family allowances are shared, not multiplied by member count;
business includes a base plus per-seat terms. Annual quotes round each billable
line before totaling it, matching Website.

The included product set covers Alia, Mention, Inbox, Noted, Clarity, Homiio
and Mercaria according to the audience/tier mappings. Each product keeps
its own tier names and enforces actual capabilities on its server. A label or
client-side selection never grants access.

Nate explicitly confirmed that Oxy One credits must serve both Alia and the Oxy
API. This supersedes ADR 0033's product decision excluding API credits. It does
not authorize two independent balances for the same allowance: fulfillment,
consumption, replay, refund and expiry must conserve one shared allowance. The
existing API exclusion remains a runtime safety boundary until that atomic
cross-product path is implemented and validated.

On 2026-12-02 Nate approved using Alia's existing priced-request conversion
for both products. The consumer prices the billable model usage in USD using
its admission's immutable catalogue terms. Alia excludes the input it adds
itself. The shared function in `@oxy.so/contracts` divides by USD 0.001 per
credit, rounds to nine decimal places to remove floating-point noise, then
rounds up to a whole credit with a minimum of one for a chargeable request.
The conversion applies to the shared product allowance. Unpriced Alia work
keeps its existing fallback. The Oxy API requires atomic admission, settlement
and release against the shared ledger before drawing from this allowance.

Personal grants expire at the end of their UTC monthly window on either
billing cadence. A spend allocates the current monthly grant first and then
paid packs in purchase order. Each pack expires on the UTC anniversary of
payment, even if the subscriber has since cancelled. Releasing a reservation
returns capacity only to its original sources within their respective windows.

## Current implementation and remaining work

Bloom's neutral `SubscriptionPlans` supplies presentation; the SDK's `OxyOne`
route supplies Oxy content and navigation. Catalogue preview is available now.
The purchase action is disabled, as requested for preview, and no existing
subscription or allowance is changed.

Commercial activation is not complete. The Peable adapter is pinned to the old
29.99 USD monthly offer and refuses production purchases. It needs the expanded
versioned mappings, shared credit accounting, supported annual/family/business
lifecycle semantics and verified fiscal configuration. See
`docs/products/oxy-one-launch-readiness.md`.
Existing product integrations cannot be assumed to support all new tier mappings:
Alia's adapter currently selects one configured plan; Mention uses its specific
mono capability; Noted uses shared storage. Inbox/Clarity/Homiio/Mercaria
need their corresponding product mappings and capability enforcement verified.
No new app entitlements, live prices, subscriptions, migrations or deployments
were activated by the preview work.

## As built: native Orbit billing (2026-11-04)

Peable retired its Stripe-Billing proxy, so the adapter no longer exists in its
signed-quote/invoice-authority form. Plans are Orbit catalog rows (one product,
one tax-inclusive recurring price and one feature per benefit, created by
`packages/api/scripts/sync-peable-catalogue.ts`), checkout is a native
`subscription`-mode Checkout Session on Peable's own checkout, management is
native cancellation plus Peable's customer portal, and paid periods and refunds
are read from native invoices and their payments, woken by Peable webhooks. Oxy's
product-access ledger stays the access answer: it carries what Peable's flat
per-customer entitlements cannot (quota windows, credit attribution, refund and
closure fences, ancestor inheritance); the Orbit features mirror its benefits.
Nothing was enabled: production has no runtime, no bound price and purchases off.

## Single plan definition (2026-12-03)

The plan terms have one home: `@oxy.so/contracts`, `products/one.ts`. The billing catalogue
offers, the accounts UI and the Website all read it, and Annex D of the published Terms is its
legal source (`oneAnnexD.test.ts` pins the two). The Business Mention Boost allowance (Annex
D6.3) and the Creator and Business offers are in `docs/products/mention-business-boost-credit.md`;
they are published but not purchasable.
