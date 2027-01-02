# ADR 0076 — Peable is the commerce platform; Oxy keeps identity

- Status: accepted
- Date: 2026-12-18
- Decision: the owner, 2026-12-18 ("Quiero que Peable (Orbit) sea como Stripe"), in
  [Peable ADR 0027](https://github.com/OxyHQ/Peable/blob/main/docs/adr/0027-peable-is-the-payments-platform-for-every-oxy-app.md),
  which asks oxy for this ADR (its phase 0).
- Supersedes in part: [0033](0033-subscription-credit-and-product-billing.md) and
  [0046](0046-oxy-one-catalogue-and-shared-credits.md), their billing parts (below).
- Builds on: [0056](0056-first-party-operator-authority.md) (operator access from
  declared roles) and [0066](0066-first-party-services-act-for-people-without-permissions.md)
  (first-party services act for people through `actsForPeople`).

## Context

oxy-api decides what Oxy's own apps sell: it holds the plans (`STANDALONE_PLUS_PRODUCTS`,
`products/one.ts`), the catalogue in oxy-infra, the credit-pack orders, the shared Oxy One
credits and the product-access ledger that ADR 0046 kept as "the access answer". Peable only
takes the money. So a price change needs an oxy-infra change and an oxy-api deploy, each app
learns of a payment second-hand (Gemies polls, Mention asks oxy on every request), access
lives in two places that must agree, and a third-party merchant cannot use what Oxy's apps use.

Peable ADR 0027 makes Peable the one payments platform for every Oxy app, used the way a
merchant uses Stripe: products, prices, checkout, entitlements, credits and webhooks all in
Peable. Oxy keeps identity only. Two things in oxy have to change for that, and both are
contracts between Oxy products, so they are decided here.

## Decision

1. **Oxy keeps identity, Peable keeps commerce.** Oxy says who a person is, which account pays,
   and which service calls for whom. Product, plan, order, entitlement and credit state live in
   Peable. Peable's entitlements are the only answer to "does this person have X", and Peable's
   credit balances the only answer to "how many credits".

2. **An app's own place on Peable is declared in the registry.** A first-party application
   that sells declares, in its entry in `packages/api/src/scripts/seedOxyApplicationsSpecs.ts`:

   ```ts
   commerce: { merchant: 'oxy', app: '<scope>' }
   ```

   It means: this application sells on the one Peable merchant "Oxy" (the application `Oxy`,
   `e3d486b7-…`), inside its own app scope. In that scope it manages its products and prices,
   spends its own credit types, registers its webhook endpoint and receives events about its
   objects, and nothing outside it. This plays the part of a Stripe restricted key, but it is
   derived from the registry, so no key exists. Peable resolves the merchant and the scope from
   the verified caller (the attested workload, ADR 0026) and this declaration, through Oxy
   introspection; never from a header. Like `actsForPeople`, it is read at runtime, never seeded,
   and changed only in a reviewed diff.

   How a receiver reads it: Oxy's live introspection of a FIRST-PARTY workload's service token
   (`routes/resourceIntrospection.ts`) answers `commerce` when the application's registry entry
   declares one (`declaredCommerce`), and `@oxy.so/core`'s `middleware.service()` puts it on
   `req.serviceApp.commerce` (`firstPartyCommerceSchema`, `@oxy.so/contracts`). It is never a
   token claim and never on an external credential, a key or a session: a malformed one, or one
   on anything but a live first-party principal, refuses the request rather than admitting it
   without the declaration.

   The rules (`commerceDeclarationProblems`, `utils/firstPartyCommerce.ts`; the registry test
   fails on any of them):
   - only a `first_party` application declares it, and only an entry with its exact `id`;
   - `merchant` is exactly `'oxy'`; third parties have their own merchant and no declaration;
   - `app` is a lowercase slug, `^[a-z][a-z0-9_]{1,31}$` (`gemies`, `mention`, `oxy_one`);
   - an app scope belongs to one application in the whole registry.

   Mention is the first to declare one, for its paid Boost. Each app declares its scope in the
   migration phase of Peable ADR 0027 that moves it. The `Oxy` application itself is the merchant, an `internal`
   entry, and declares no scope; who owns `oxy_one` is settled in phase 3.

3. **What an app does on Peable for a person is an `actsForPeople` entry on Peable.** Opening a
   checkout as the person, reading their entitlements, reserving their credits: the app declares
   `{ on: PEABLE_APPLICATION_ID, effect, purpose }` and sends `actingFor`, exactly as ADR 0066
   says for any Oxy receiver. Oxy checks it live and records it for the person; the person is
   never asked, and the off switch is the product's. The existing receiver rule already admits
   Peable (another registered application's exact id); Mention's is the first such entry (its
   Boost payments and the receipts of memberships).

4. **Oxy Console holds every key and credential.** Applications, API keys and credentials are
   issued, listed, rotated and revoked only in Oxy Console. Peable stores none and mints none: no
   `sk_`, `rk_` or `pk_`. A third party authenticates to Peable with its Console application
   credential, scoped for payments. Peable defines the payment-scope vocabulary in its contract
   (today `payments:read|write`, finer ones as needed); Console grants those scopes on the
   credential. If a client integration needs a public identifier, it is the application's public
   client id from Console. Operator access to the Oxy merchant in Orbit comes from application
   roles held by the Oxy organization's owners and admins (ADR 0056), never per-person grants.

5. **Only the paying account benefits.** An entitlement or a credit belongs to the Oxy account
   that paid. Nothing is inherited from a parent account, a family or an organization. Family
   plans, child accounts and business seats come later, each as its own plan with its own ADR.

6. **The inference money lane follows in its own ADR.** `/billing/accounts/*`, account balances,
   auto-recharge and Kaana top-ups (ADR 0014, 0065) are not moved by this ADR. The owner scheduled
   them right after Peable ADR 0027's phase 6, onto Peable's credits.

## What this supersedes

From ADR 0033 and ADR 0046, the billing parts:
- the product-access ledger as the access answer (0046 "As built");
- the catalogue in oxy-infra and its sync (`sync-peable-catalogue.ts`, the `/oxy/oxy-api` catalogue
  parameters), and `products/one.ts` as the home of plan terms (Annex D comes from Orbit);
- oxy-held orders (credit-pack checkout intents) and oxy-held credits (subscription and shared
  Oxy One credits, 0033 P1 to P3).

Those parts **stay in force until Peable ADR 0027's migration phases move each reader**: each
phase runs Peable in shadow, reaches a zero-difference parity report, switches one reader, and
only then stops the old writer. Until phase 6 oxy keeps consuming Peable's events and writing
its ledger, so switching a reader back is a revert. In **phase 6** the superseded code, tables,
SDK methods and infrastructure are deleted. The rest of 0033 and 0046 (the plan shapes, what
each tier includes, the arithmetic for period credits) carries over as Peable's catalogue and
credit rules.

## Consequences

- The registry gains one declaration kind (`commerce`) and one new use of an existing one
  (`actsForPeople` on Peable). Both are additive; nothing reads `commerce` until Peable's app
  scopes exist (Peable ADR 0027 phase 0).
- oxy-api gets smaller: no product, plan, order or credit state once phase 6 lands.
- A new product, price or credit pack becomes an Orbit change on the Oxy merchant, not an oxy
  deploy.
- A Peable outage now blocks purchases and paid-feature checks for every app; apps cache an
  entitlement answer for at most 60 s and paid features fail closed (Peable ADR 0027 D5).

## Rejected

- **One Peable merchant per Oxy app.** It splits the merchant of record, the tax registrations,
  the customer per person and the one customer portal, and breaks cross-product grants (Oxy One
  includes Mention Plus).
- **Peable keys for first-party apps.** A key would be a permission Oxy grants itself, which ADR
  0066 removed; and a second place where credentials live, which Console exists to prevent.
- **Keeping an oxy read-through of access.** A second answer to "has Plus" is the problem this
  removes.
