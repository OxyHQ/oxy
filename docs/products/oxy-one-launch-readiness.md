# Oxy personal billing readiness and historical handoffs

## Oxy One Personal catalogue rehearsal (2026-12-02)

The `oxy-central-billing` workload resolved to Oxy Central Billing's production
merchant, `merch_e78538355d2d3c5be4da912a`. The app's only active workload binding
was for `production`, so the existing role could not reach a non-production
merchant under Peable ADR 0017.

The sandbox gate ran against Peable's native HTTP gateway at revision
`22eb6662`, bound to loopback with a disposable migrated PostgreSQL database
and synthetic service authentication. Oxy's SDK and catalogue sync performed a
dry run, applied eight recurring prices in test mode, and retrieved each price
to verify its amount, cadence, USD currency and inclusive tax treatment.
The second dry run reported no changes. The test also verified that both
standalone Mention prices stayed identical and One reused `mention:plus`.
Peable returned Homiio and Mention Plus on Go, with Clarity and Inbox Plus
added on Pro, Max and Ultra, for both cadences.

| Personal tier | Monthly USD | Annual USD | Disposable monthly price ID | Disposable annual price ID |
| --- | ---: | ---: | --- | --- |
| Go | 15.00 | 144.00 | `price_c7d32f1ace38ae3515c76a9b` | `price_1388d02ad7d13f6260fe0fed` |
| Pro | 29.99 | 287.90 | `price_fe3529aa828fac838e984801` | `price_aaa7ce05e4a58ea924c41b99` |
| Max | 99.00 | 950.40 | `price_ae3a5def7847f293ffff8fe5` | `price_b652da5cadb770568d9e3aee` |
| Ultra | 400.00 | 3,840.00 | `price_eb521a1906d41077bd173670` | `price_25d88b9b05f992a55ef0da94` |

Free has no Peable price. Production rollout uses the live sync's returned
bindings with `oxyOnePurchasesEnabled: false`; the standalone purchase switch is
independent. The shared benefit mapping is `OXY_ONE_PERSONAL_BENEFITS` in
`packages/contracts/src/products/one.ts`.

**Mention themes retired (2026-12-03).** Mention retired its Plus themes
(Mention#2512) before One was published, so no One offer grants or advertises
`mention:mono_theme`; One includes Mention Plus (`mention:plus`) only. The
rehearsal prices above predate this.

## Native Orbit billing (current through 2026-11-06)

**This section supersedes every proxy-era description below** (signed tax quotes,
invoice authority, `billing.observation.updated`, checkout-operation recovery,
the FX-quoted FairCoin renewal rail and `/billing/peable/observations/:sourceId`).
Peable retired its Stripe-Billing proxy (`/v1/billing/*`); Oxy's personal-plan
runtime uses Peable's native engine (Peable ADR 0018) through `@peable.to/sdk`:

- **Catalog**: each published plan with an approved price is an Orbit product, a
  recurring tax-inclusive price at exactly that amount and cadence (lookup key
  `<offerId>_v<version>`) and one entitlement feature per benefit
  (`<productId>:<key>`, shared by every plan granting it, so One-includes-Plus is
  one feature). `scripts/sync-peable-catalogue.ts` creates them idempotently
  (dry run by default) and prints the catalogue `prices[]` / runtime `offers[]`
  binding. Run against production on 2026-11-04 (dry run, then `--apply`) for
  Mention Plus only: `price_c3b3da89b1c174dc77fc11f1` (599 USD/month) and
  `price_3df8a50ad8d3fe0f224bd2c9` (5750 USD/year), tax inclusive, on
  `merch_e78538355d2d3c5be4da912a`.
- **Checkout**: a Checkout Session in `subscription` mode for the account's native
  customer (`metadata.oxy_account_id`), `client_reference_id` = the intent. Orbit
  prices and taxes the order (Peable Tax, fail closed); Oxy refuses a session whose
  `amount_total` is not the approved price. The payer pays on Peable's own checkout.
- **Evidence**: paid periods come from authoritative reads of the native invoice
  (one subscription line, approved price, quantity one, totals that add up, paid)
  and subscription; refunds from the invoice payment's `amount_refunded`. Peable
  webhooks (`POST /billing/peable/events`, `PEABLE_PERSONAL_EVENT_TYPES`, verified
  with `OXY_ONE_PEABLE_WEBHOOK_SECRET`) only say which object to re-read.
- **Management**: cancellation is `subscriptions.update(cancel_at_period_end)`;
  everything else (payment methods, invoices, paying an open renewal) is Peable's
  customer portal, opened by `POST /billing/product-subscriptions/portal`.
- **Switching from Mention Plus**: the One checkout verifies the current paid
  Plus invoice and remaining value before opening. Once Oxy records the paid
  One grant for `mention:plus`, the worker cancels standalone Plus and credits
  the unused portion of its paid invoice through an Orbit credit note. The
  credit goes to the customer's USD invoice balance and is applied at renewal,
  starting with the next eligible invoice. Verified refunds reduce the paid
  value used for the calculation. A statutory withdrawal refund for that invoice
  replaces the switch credit. Checkout and invoice webhooks re-read Orbit, and
  recovery resumes unfinished switches using the cancellation marker and credit
  note on the original invoice.
- **Access** remains Oxy's product-access ledger (ADR 0033): grants, quota
  windows, refunds fences, closure fences and ancestor inheritance are not
  expressible as Peable active entitlements, which are flat per-customer lookup
  keys. The Orbit features mirror the same benefits so Peable's answer agrees.
- **Mention Plus purchases enabled (2026-11-06)**: the owner approved the
  Oxy Central Billing application's Peable Tax settings in Orbit at
  `2026-11-06T19:29:58.549Z`; a read-only workload check confirmed `active`.
  The settings default is `exclusive`, while both approved Mention Plus prices
  explicitly remain `inclusive`: `599` USD base units ($5.99/month) and
  `5750` USD base units ($57.50/year). The explicit price tax behavior controls these offers; the default
  must not be mistaken for adding tax to their advertised totals.
  [oxy-infra #432](https://github.com/OxyHQ/oxy-infra/pull/432), merged as
  `4fd41ff2`, enabled `purchasesEnabled`. The targeted
  [Terraform apply](https://github.com/OxyHQ/oxy-infra/actions/runs/42280495462)
  completed, and SSM readback confirmed purchases, events and recovery enabled.
  The existing running task definition `oxy-oxy-api:1265` was cloned to `1266`
  with identical containers to reload the runtime file. ECS reported the new
  rollout `COMPLETED`, with three running tasks out of three desired.
  A subsequent independent read of
  [`GET /billing/product-plans/mention`](https://api.oxy.so/billing/product-plans/mention)
  returned `purchase: available`, both approved offers, and `taxTreatment:
  inclusive` / `merchantTotal: final`.
- **Verification scope**: these are configuration, deployment and public
  catalogue checks. No live checkout, subscription or charge was created for
  this verification; they do not prove a live payment or entitlement grant.
  Approval of collection settings is not a claim about tax registrations or
  legal obligations. Oxy One has no approved price and remains unpurchasable;
  this activation is for standalone Mention Plus only. The native runtime
  continues to fail closed with `unavailable` if startup cannot complete and
  retries every minute.

## Operating company transition (2026-10-20)

Oxy Platforms, Inc. is the intended operating company and prospective Oxy One
invoice issuer. It was incorporated in Delaware on 2026-10-20 (a Delaware C
corporation; the incorporation record shows the file number), so incorporation is
complete; fiscal verification of the issuer record is a separate step. The current
draft names the new company with `approved: false`, no tax identifier, no reused
operator identity reference, and commercial activation disabled. The runtime
configuration requires the new legal name; deploying it requires a separately
verified issuer record and seller/processor bindings for the new entity.

**Owner confirmation (2026-11-05):** Oxy Platforms, Inc. is Oxy's legal entity
and the seller and invoice issuer for Oxy's own products. It owns Peable's live
Stripe account. This supersedes the 2026-10-07 statement that The Oxy
Collective, Inc. was the approved issuer. The confirmation names the entity
only. It does not establish a tax identifier, registrations or sale-country
coverage.

Existing licences and ownership notices remain unchanged: The Oxy Collective,
Inc. stays the licensor named in them. This change does not transfer software
or trademark ownership and does not replace historical invoice identities. Incorporation completion, issuer identity, tax registrations,
explicit sale-country coverage and the existing checkout acceptance gates must
be verified before enabling sales.


## 2026-10-11 inactive checkout review

Peable #118 is integrated at `6f13df1cc9bbbced6ea1990818de1a18e450e87e`; main CI passed. The next exact packages are `@peable.to/shared-types@0.3.3-oxy-one.0` and `@peable.to/sdk@0.2.6-oxy-one.0`, both under `oxy-one`. Publication is already authorized but still requires an existing authenticated local publisher; the cloud has no npm session. Compare registry downloads with the same locally verified artifacts actually published, not with another machine's archive hashes. Registry dependency adoption and final CI are pending in Oxy #1648; temporary tarballs prove integration only.

The full synthetic acceptance exercises Oxy HTTP → official SDK customer, signed quote and checkout → Peable HTTP/SQL fixture → signed initial invoice → atomic Oxy fulfillment. It proves neither real fiscal configuration nor live financial acceptance. Purchases remain disabled; fiscal roles/countries/tax service, FAIR renewal/grace, conversion and partial refunds remain commercial gates. I08 approval for Mercaria does not approve Oxy One fiscal policy.

**Operational gate:** when a checkout response is lost and its frozen quote expires, a reserved intent without a provider session remains indeterminate. The SDK currently has no operation-key lookup that proves whether the original checkout exists or is terminal. Do not release the reservation, erase its correlation, return an expired URL, or obtain a new quote under the old key. Pending/reserved intents block account closure under the shared account lock. The one exception is the account's own deletion: it looks the session up at Peable by the intent's `client_reference_id`, expires it or, when Peable holds none, closes the intent (`releaseUnpaidCheckouts`, `peablePersonalRuntime.service.ts`).

The remaining sections retain dated preparation history; their earlier package versions and unmounted-runtime statements are not current release instructions.

## 2026-10-07 continuation

The earlier six repository deliveries and the published Oxy/Peable candidate SDK versions are already deployed; their historical preparation sections below are not outstanding release tasks. Commercial activation remains disabled. The invoice issuer is **Oxy Platforms, Inc.**, which the owner confirmed on 2026-11-05 (see the operating company transition above). This section originally named The Oxy Collective, Inc., and that is superseded. This does not establish the seller's processor identifier, tax remitter, registrations or sale countries. The customer may choose manual monthly Faircoin renewal or automatic renewal with express consent, amount and periodicity limits, and verifiable revocation. No mandate is created. The detached `packages/api/config/drafts/oxy-one-commercial-decisions.json` records these decisions and the remaining policy dependencies; no runtime reads it.

`peablePersonalCheckout.service.ts` now exercises the published SDK's owned customer and recurring checkout operations, with exact merchant/application/namespace/offer/price binding, stable replay keys, monthly no-trial selection and bounded HTTPS session results. It deliberately refuses execution outside the test process. The default HTTP composition remains unconfigured because this SDK recurring processor has no complete authoritative inclusive-tax/seller/FAIR invoice contract. Removing the guard before that contract exists could create a charge that Oxy cannot validate. No fiscal or FX evidence is manufactured by the adapter.

The trusted invoice-authority callback must now state the payment method. A Faircoin paid observation cannot be validated through the card path and must carry current authoritative FX evidence. Seven targeted suites (36 tests) passed against disposable local PostgreSQL, including the opt-in actual SDK/Peable HTTP lifecycle fixture with simulated downstream/auth/tax evidence. These tests establish local transport, attribution, cancellation, refund and replay behavior; they do not establish Faircoin settlement or production acceptance.

The approved sales objective is worldwide. The detached proposal records `saleCountryObjective: "worldwide"` and `enabledSaleCountries: []`; no country or wildcard becomes commercially enabled. Country coverage, registrations and tax remittance still require verified configuration. The tax calculation provider has not been selected.

Peable's current source adds `FinalInvoiceAuthorityReader.read` and pinned verification keys, an owned SDK invoice-authority read, and signature/source/total/expiry verification. That interface reads evidence for an already-paid invoice; it does not calculate tax or establish country coverage. There is still no concrete trusted tax adapter wired at startup to determine a customer's location, apply the seller's verified country/registration rules and return an expiring inclusive tax quote before checkout. Production also needs the matching signed final evidence reader. Selecting a tax calculation service and supplying its reviewed configuration is necessary to implement those adapters. This does not select Stripe Tax or infer coverage from Stripe's recurring processor.

### SDK authority and inactive runtime composition

Oxy now supplies a concrete SDK reader: `createPeablePersonalEvidenceAuthority` calls `billing.retrieveFinalInvoiceAuthority` and checks every frozen source binding after the SDK verifies the signed envelope against deployment-pinned Ed25519 keys. Runtime additionally requires the configured seller and approved issuer identifier to match final invoice evidence. No signing key supplied by a response is trusted.

`bootstrap` initializes the runtime only when `OXY_ONE_PEABLE_RUNTIME_ENABLED=true`. Enabling requires a validated `OXY_ONE_PEABLE_RUNTIME_FILE`, an explicit reviewed `OXY_PEABLE_BILLING_AWS_PROFILE`, correct persisted database namespace, and matching authenticated merchant/application ownership. The file requires explicit observation/recovery flags, merchant/application/namespace/offer mappings, the approved issuer legal name and verified issuer/seller identifiers, pinned invoice/tax-quote verification keys and a bounded recovery interval. Observations additionally require `OXY_ONE_PEABLE_OBSERVATION_SECRET`. No configuration or credentials were installed or enabled by this change.

The mounted raw-body endpoint is `POST /billing/peable/observations/:sourceId`. Signature verification happens before source lookup; context comes from an existing locally attributed personal source and reviewed catalogue mapping. Verified events are wake-ups; fresh SDK reads decide current paid/refunded/subscription state. Failed reconciliation returns 503 for retry. Recovery periodically scans at most 50 owned source identifiers per batch with a wrapping cursor and awaits its outstanding batch on shutdown. First-purchase checkout discovery is not composed by this worker; it handles already-recorded sources.

The runtime schema requires `purchasesEnabled:false`; the HTTP purchase path remains unconfigured. Peable's checkout request still has no signed tax-quote binding, and Oxy has no trusted customer-location evidence resolver. Merely fetching a tax quote would not prove that checkout charged that quoted inclusive price. These require concrete protocol/adapter work before enabling purchases.

Candidate integration uses the actual packed Peable shared-types `0.3.2-oxy-one.0` and SDK `0.2.4-oxy-one.0` in ignored local dependencies. The tracked dependency remains published SDK `0.2.3-oxy-one.0`; it lacks the new method/configuration, so clean registry CI/adoption is blocked until an approved release and legitimate manifest/lock update. No registry integrity was fabricated and no shim or alternative payment HTTP client was introduced. Local tests exercise signed invoice authority through the packed SDK and Peable HTTP fixture, configured startup, signed observations, source isolation and recovery using disposable databases and synthetic downstream/tax/auth/signing material.

Publication of those candidate versions was subsequently approved, but the publishing environment returned `ENEEDAUTH` with its existing npm authentication. No publication, new token or account was created. The registry dependency and lockfile remain unchanged. Final local candidate validation passed 11 suites / 49 tests with no skips, including boot/health gates and signed SDK/HTTP runtime recovery. This is a draft source handoff with a registry adoption blocker, not a production deployment.

Approved terms: US$29.99 per month (2999 minor units), final consumer price including applicable purchase taxes, no trial, no annual offer; Alia Pro-level 10,000 credits per subscription month plus existing daily free refill; shared 100,000,000,000 bytes including Noted attachments; Mention mono; personal only. This document authorizes no operational changes. There is no live consumer checkout provider in this draft.

## Voice policy: preserve the existing product

Alia base revision f3608abb5ac1507b82366f757aa25d095908b5c4 serves `POST /v1/audio/speech` to every authenticated user. It checks input and optional message ownership, then calls `synthesizeSpeech` and uploads audio. It performs no subscription/capability lookup, credit admission or settlement. The UI gates voice calls on `voice-mode`, but that is not a server-side restriction on standalone speech/read-aloud. There is no evidence that a legacy balance is required by that endpoint. The draft's bundle-specific 503 introduced a restriction, including for users holding individual subscriptions; it is removed. Central snapshot staleness/conflict/overlap cannot change admission because this endpoint no longer uses the bundle as authority. This preserves existing product behavior, rather than treating standalone speech as a new monthly-credit benefit. The existing lane is unmetered in Alia credits; Oxy still measures inference internally. No claim is made that provider work costs nothing.

A voice call comprises device recognition, an ordinary credit-metered chat turn and standalone speech playback. Device recognition has no hosted inference charge. Episode speech remains within the existing show fixed-cost pipeline. ADR 0013 retires voice minutes; do not recreate a per-minute allowance.

The normal allocation reservation and settlement machinery **can** be reused if an explicitly approved future policy meters standalone speech. The technical gap is not a missing USD-to-credit conversion: `credit-price-snapshot.ts` already pins USD_PER_CREDIT=0.001, minimum/request=1 and formula version. Chat `CreditUsage`, `ModelPricing` and captured price books currently preserve only token quantities and input/output-per-million rates. They cannot correctly represent characters or request fees. Feeding characters as tokens or calling `finalizeCredits` with zero tokens would silently use a fallback/minimum, not a speech policy.

Available evidence: Oxy speech admission knows exact character count and one request (`inferenceEdge.service.ts: ceilingForOperation`); duration-priced routes without a sound ceiling are refused. Oxy generation records have request/account/application/environment attribution, exact unit quantities, pinned tariff/version or an unpriced state. V1 receipts additionally carry unit prices, exact billed amount/currency and platformFeeOnly. V2 internal records explicitly report customerCharge=not_charged and quoted/unpriced tariff. Alia's speech helper currently returns only audio, format and requestId. Tariff is not upstream cost, and billedAmount/platformFeeOnly cannot be assumed to be the Alia allowance basis. This is source evidence, not verification of an active provider, usable price or production scope.

If metering is later requested, the minimal consistent design is to reuse the approved credit formula with an immutable Oxy-pinned speech quote in the same allowance operation: exact requests/characters, USD unit rates/version and ceiling admitted before egress; stable upstream idempotency key; settle actual verified units through the existing fixed-count tracked finalizer; bind receipt/record to the same subject/app/environment/operation; retain holds on unknown completion and reconcile by request/idempotency key without another paid call. Reuse free/individual/bundle source selection and existing expiry/cancellation protections, not a separate balance. Unknown/unpriced/unsupported currencies must fail before new metered work, not receive a guessed price. Approval needed is whether standalone speech should consume Alia allowance at all, and if so whether the existing published tariff basis, rounding/minimum and treatment of request fees, failed/canceled work and cached replay apply. There is no reason to request this decision for the approved bundle launch while preserving existing standalone speech.

## Exact configuration still required

Oxy runtime reads only `BILLING_PRODUCT_CATALOGUE_FILE`. The detached `packages/api/config/drafts/oxy-one-personal.template.json` is not activated. Reviewed values must include existing registered Alia/storage/Mention product IDs, owner account IDs and application IDs; exact product/app ownership; offer `oxy_one_personal` version1; monthly_credits/alia_credit/maximum=10000; storage_bytes/byte/maximum=100000000000; mono_theme capability; storageAdapter legacyCombination=maximum; personalizationAdapter exact Mention capability. Noted uses the storage product rather than receiving another allowance. Do not use placeholders or infer IDs from names.

Alia `ALIA_OXY_PRODUCT_CREDIT_ADAPTER` must remain unset until reviewed, then name the same Alia product, quotaKey=monthly_credits, unit=alia_credit, combination=maximum, planId=pro. Existing authenticated request sessions authorize foreground reads. Background snapshot reads require an existing current production app credential and exact subject offline consent, intersecting user:read and acting-as:offline; enabling this draft creates no scopes/consent/credentials.

Oxy One requires Peable as its only payment platform, with Faircoin the primary method. Direct Stripe remains only for unrelated legacy flows; Oxy One price mappings reject that platform and Stripe invoice mapping excludes One. Peable source was inspected read-only at bbc478a7fe47230be0f757b4940ec88df3485008; SDK 0.2.2/shared-types 0.3.0 are pinned in the lock. Its one-off hosted checkout supports Faircoin (default) and USD/EUR cards, but it does not implement Faircoin recurring debit. Recurring billing is opt-in Stripe-backed downstream processing inside Peable, not a separate Oxy provider. No evidence supports PayPal or Google Pay in this revision. No EUR offer or Faircoin conversion price has been approved.

Peable main was rechecked twice and remains bbc478a7fe47230be0f757b4940ec88df3485008. Its customer/price/subscription binding ledger already establishes trusted app/merchant/environment/store ownership. The separate draft adds the real stored checkout reference to createCheckoutSession, retrieveCheckout against exact durable operation/customer/price bindings, and latestInvoiceId discovery. Completing checkout grants nothing.

The new payments:read-scoped retrievePaidInvoice reads authoritative invoice, one full non-prorated line, invoice-payment linkage and succeeded captured unrefunded undisputed charge. It refuses partial/out-of-band/credit-note/multiple/incomplete/unpaid evidence and wrong customer/subscription/price/mode; root/payment rechecks detect changes. Missing net/tax stays null. These are authenticated pull observations, not an atomic provider snapshot, current tax quote, seller setup, a current tax quote or proof of deployed monitoring. The latest inactive delivery/refund source is described below.

Oxy now wires exact personal Peable sources into named-source cancellation behind OXY_ONE_PEABLE_MANAGEMENT_FILE and the same reviewed OXY_PEABLE_BILLING_AWS_PROFILE. The unconfigured default performs no financial call. Review configuration must name exact merchant/app/physical namespace and offer/version/plan/price mappings; merchant retrieve proves workload identity, subscription retrieve proves Peable's persisted customer/store mapping, and source paid evidence/frozen offer/price/exact period are required. Local state reconciles separately with202 for accepted-but-unreconciled outcomes. No configuration or credential was created.

Accounts keeps a fresh action ID across retries and discards it after success/dismissal; account/session remount clears it. Core forwards it. Peable's existing billing_operations durably scopes replay to owner/request/action. Peable and Oxy reread actual cancellation rather than accept cached historical success. Cancel→resume→same-action retry reports reconciliation required; a new user action can cancel again within the same period. No new DB migration is required.

The Oxy paid-period bridge uses updated SDK reads with exact subject/customer/subscription/price/offer/period/environment, fresh observation and action-time tax evidence before the existing idempotent grant writer. It preserves individual sources and current cancellation/status. It remains unmounted and closed without a real final-invoice authority; current Peable does not supply that complete seller/tax/FX contract. Synthetic authority fixtures prove boundaries, not readiness. Published SDK0.2.2/shared-types0.3.0 do not contain added reads: publish new unused versions and update dependency+lock together before adoption; ignored dist/tarball overrides are test artifacts only.

Faircoin renewal decision: (1) explicitly customer-confirmed monthly invoices need a renewal/grace/lapse policy; (2) automatic device/wallet signing needs an explicitly authorized, revocable, capped mandate and approved security/custody design. Neither is selected or implemented. Peable already supports cohort-enabled fiat automatic renewal via downstream Stripe, but that does not satisfy primary Faircoin renewal by itself. No wallet seed, spending authority or debit was introduced.

Remaining activation work: implement the selected Faircoin mechanism after authorization; adopt released SDK contracts and compose the tested inactive delivery/refund adapters; supply authoritative inclusive tax/seller/issuer and expiring FX/rounding evidence; connect checkout and paid-period handling only after those gates. Paid-only reads cannot detect later refunds; the new invoice-state handler can revoke exact full-refunded periods. Minimal business/operational inputs are renewal authorization semantics, actual seller/issuer/tax configuration, authoritative FAIR conversion source/policy, registered IDs and existing credentials/cohort/price bindings. No rate or legal role is invented.

Unrelated direct Stripe flows remain platform architecture debt: API-credit subscription/credit checkout, credit cancellation/portal and legacy invoice/subscription webhook handling. They retain behavior and were not migrated in this One task.

Legacy/source fixture namespace guards use configured Stripe key mode and BILLING_PROCESSOR_ENVIRONMENT plus the database-wide oxy.billing_namespace declaration, never a session GUC. Test mode requires an explicit test/development process and test:test/staging/development database declaration; live production has the existing null declaration. Consumer HTTP checkout returns unconfigured before consulting that legacy Stripe namespace or writing an intent. A future Peable activation must bind its verified app/merchant/environment to the persisted physical namespace; do not derive Peable identity from a Stripe key. Do not alter database namespace or use live credentials during validation. Bucket exact origins/CORS, conditional/checksum semantics and trusted cleanup quiescence proof require existing authorized non-production resources. Recovery remains unwired pending proof and scheduling review. Candidate retry scheduling uses a separate nullable retry_after column (0150), with a five-minute deferral for unquiescent/failed candidates. Selection orders by coalesce(retry_after,recover_after), then ID, so attempted candidates move behind later due holds even when every run occurs after the backoff; upload recover_after leases are not extended. Cleanup errors are isolated and reported as failed, with backoffFailed if persisting the deferral also fails; bytes stay counted. Owner-stream admission checks existing files and exact account/SHA/size/server holds under a database-only hash lock before a second reservation. Matching content-prefix holds coalesce with short retries outside transactions; a stalled writer returns STORAGE_UPLOAD_IN_PROGRESS409 after a five-second retry window and retains its held bytes. Existing actual-PUT transactions still hold admission/hash locks during bounded network writes; this remains an operational database-pool/latency tradeoff, not new external I/O in the initial reservation section.

## SDK packages and adoption

Changed public packages are `@oxy.so/contracts` (local manifest4.10.0), `@oxy.so/core` (4.4.0), and `@oxy.so/services` (11.1.0). These numbers describe local source, **not** a newly published release; select new unused versions through the normal release process rather than overwrite a version. Contracts adds plan price, profile permission/presets and product contracts; Core exposes catalogue/subscription/grant snapshots, uncached current-user reads, reservedBytes:string|null and restricted presigned PUT. Publish verified Contracts first, then Core with a compatible dependency, then Services against those reviewed versions; verify existing protocol/telemetry dependencies are already obtainable at compatible published versions. `@oxy.so/services` adds and root-exports `usePersonalPlans` and `usePersonalPlanSubscriptions`; Accounts PersonalPlansCard imports both. Services therefore belongs explicitly in the release plan, with a new unused approved version, compatible Core/Contracts dependency declarations and regenerated lockfile. Existing published11.1.0 does not establish adoption of these source additions. Accounts is an application (`accounts`1.0.0), not a package release. Alia SDK voice API has not changed and requires no new SDK entitlement or automatic release.

Update manifests AND lockfiles together after actual SDK versions exist: Website root dependencies and overrides (currently Contracts4.9.0/Core4.2.0), Noted root deps/overrides and frontend/backend (4.9.0/4.2.0), Mention root catalog/Core direct pin and backend/frontend/shared-types/MCP catalog consumers (4.9.1/4.3.0), Alia root overrides and API/app (Contracts4.9.1/Core4.4.0). Alia SDK's existing Core peer range is not proof the new symbols are present. Oxy Accounts currently declares workspace Contracts, Core* and Services*. Its lockfile resolves Core and Services to `workspace:packages/core` and `workspace:packages/services`, and the installed Services path resolves to this workspace. Metro enables symlink/package-export resolution and searches app/root node_modules. Services exports use source for the react-native condition and freshly built lib for web import/require. Accounts `EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 bun run build` passed, exported37 HTML pages including /payments, and generated web bundle `entry-92431b5011361413f3882d8cf244da0b.js` contains both personal-plan-catalogue and personal-plan-sources query keys from the new hooks. This proves the local export bundles the updated workspace implementation; deployment must build this same reviewed workspace revision or resolve the new approved published Services artifact. No deployed Accounts image was inspected, and the mocks used by component tests do not prove deployment adoption. Do not ship ignored copied dist, private filesystem paths or claim old pins support the additions. Searches found no imports of the two new Services hooks in current Website, Mention, Noted or Alia source; those implementations call Core directly or use existing Services APIs. Their Services11.1.0 pins do not provide the new hooks and cannot be cited as adoption. They need the new Services release only when adopting its hooks or when verified dependency alignment requires it; any such change must update their current Services root deps/overrides/catalog and Alia app/Noted frontend pins. All consumer dependency trees must resolve one compatible Core/Contracts set; an old Services dependency must not introduce an incompatible duplicate. Regenerate each lock with the repo's Bun policy, check lockfile sync and validate published tarball ESM/CJS/types and native resolution. Full Alia installation currently fails on upstream libsignal tarball HTTP403; the source-focused checks do not replace a complete release build.

Local build and pack inspection passed for Contracts and Core: Contracts207 and Core585 tar entries, no unresolved workspace:/catalog: dependency literals, and all declared root/export targets present. Core package-format verification passed. Services full build and its postbuild tarball verifier also passed:2427 packed files,2092 under lib, all33 export targets present,252 declared modules in each JS format, no unsubstituted dependency protocol. Its account/session-isolation hook test passed. These local versioned tarballs are not authorized registry releases.

Local readiness commands: in each public package, build then `bun pm pack --destination <review-dir>` in the same command; Core `bun run verify:package` (also its postbuild hook), Services `bun run verify:package` (also its postbuild hook); inspect packed manifest for workspace:/catalog: literals and exported files. Never use npm pack, release-it, publish or publish --dry-run in this inactive task (release hooks can have side effects). Package publication and consumer version changes need publication authorization and registry access; they have not occurred.

## Migration and rollout order — approval required to execute

Reconcile actual deployed base and migration ledger read-only first; do not apply patches over an unknown database. Oxy additive pre entries are0147 personal checkout intents,0148 mono check widening,0149 durable storage reservations, and0150 recovery retry scheduling, in journal order. All candidate SQL/snapshots/journal must ship together. The retry field is separate from writer admission leases and does not authorize releasing held bytes. Alia adds0083 period allocations, then0084 queued operation identities;0083 depends on existing credit operations from0082. These candidates add no new post entries. Use each service's actual phase-aware migrator, not drizzle-kit and not the Oxy package convenience script's --phase=all. Alia requires explicit --target-database=<approved-name> and --phase=pre; all is only throwaway/genesis use. Existing pre/post ordering still applies to any older pending migration.

After approved package publication/adoption and successful clean builds, run approved additive pre migrations, roll out Oxy API with catalogue/adapters/checkout still inactive, then Alia API/background workers with adapter unset; deploy Accounts and Mention/Noted consumers against the verified API; Website can display reviewed editorial terms with purchase unavailable. Apply normal post phase only after healthy rollout. Configuration/offer/provider activation is a separate approval after operational proof; fresh configured video/HLS and unsupported copies remain blocked, so full approved storage usability must be reviewed before activation. No deployment, migration or configuration write is authorized by this handoff.

## Read-only operational verification

With existing authorized access (do not create credentials): inspect image/revision identifiers and migration ledgers; verify table/check/index presence without changing schema; compare namespace declarations without printing secret values; retrieve exact provider price/account/recurrence/tax fields read-only; inspect webhook registration/signature configuration and redacted historical terminal evidence. No test checkout, subscription or charge is a read-only check.

GET /billing/personal-plans must show the exact offer version/terms and purchase unavailable. Authorized GET /billing/product-subscriptions and exact product grant snapshots should preserve individual sources; unauthorized cross-account reads must reveal no data. Browser switching accounts must hide stale private data; do not persist or print users' responses. For storage, inspect aggregate active/trash/unclaimed-hold counts and age buckets, bucket conditional/checksum/CORS configuration and multipart inventory read-only. Backend reservedBytes is the **total** quota count, not extra bytes to add to totalUsedBytes. Successful PUT/cleanup or webhook replay proof requires explicitly approved non-production mutations and cannot be claimed from GETs. Do not enable recovery or silently expire presigned holds.

## Final inclusive tax contract

Approved display/catalogue: US$29.99/month including applicable taxes, monthly, no trial. SDK price requires taxTreatment=inclusive and merchantTotal=final; Accounts and Website localizations display the corresponding wording. No added merchant fee or hidden FX spread can increase the advertised USD merchant total. External wallet/network costs are separate and not assumed zero.

Review-only invoice contract requires gross=2999 USD, exact net+tax=gross, zero added merchant fee, actual seller/invoice issuer, authoritative customer location/rate/quote evidence, issue/expiry timestamps and optional expiring Faircoin base-unit/rounding evidence. No default tax rate, seller, jurisdiction, FAIR/USD rate or EUR price is supplied. Schema validation is not tax calculation. Payment processing alone does not make Peable merchant of record or tax remitter. Faircoin does not make the purchased service tax exempt. Refund adjustments require original invoice/tax/FX provenance and authoritative provider evidence before projection; the adapter does not fabricate or execute refunds.

Launch remains blocked until contracting seller/invoice issuer/tax configuration, authoritative tax calculation/rounding, collection and refund treatment, and current customer/location evidence are proved. Current Peable SDK does not return that complete evidence. No registrations, credentials, provider price/product creation or financial transactions are authorized.

Latest local verification: five Oxy API suites/38 tests passed, including exact Peable cancellation ownership/period/replay, inclusive invoice contract rejection cases, Peable-only One price binding, normalized paid-evidence/idempotency and checkout account isolation. API typecheck, Contracts/Core builds and Services build/postbuild package verification passed. Accounts four component tests/two edge checks and typecheck passed. Website 15-localization checks, typecheck, Vite build and network-blocked Chromium price/limit/layout checks passed. Screenshots use synthetic display data, not active provider evidence. Peable source tests were inspected, not run; no Peable source edits were made.

Latest follow-up validation: Peable shared-types/SDK builds/backend typecheck, full SDK144tests and billing HTTP/evidence/repository31tests passed with loopback synthetic provider responses and throwaway PostgreSQL. Packed CJS/ESM/strict NodeNext declarations expose seven billing methods. Oxy six API suites42tests, Core13billing tests, API/Accounts typechecks, five Accounts component tests plus two edge checks and Contracts/Core/Services builds passed. These are local source/artifact checks; authority fixtures are synthetic. Existing migrations ran only on throwaway test databases. No Peable DB schema change, financial call, production migration, deployment or publication occurred.

### Post-v4 inactive bridge review fixes

The paid-period adapter now obtains validation time after each awaited provider read and revalidates observation freshness, period eligibility and tax quote expiry immediately before invoking persistence. Its test clock is callable rather than a captured timestamp. Asynchronous fixtures cover a response observed after invocation and evidence becoming stale during the subsequent subscription read.

The server-only tax authority reader receives the exact fetched invoice/payment/customer/subscription/price/plan references plus the trusted merchant/app/mode/environment context, and must return that same source identity with its invoice authority. Every source field is compared before acceptance. This interface and identity comparison do not authenticate a tax issuer: a future implementation must obtain merchant/app context from authenticated gateway credentials and independently verify the authority's provenance. Browser metadata, a callback echo and TypeScript types cannot supply that trust. No production reader is configured or mounted.

Owned subscriptions in `past_due` or `unpaid` status may schedule cancellation with unchanged periods, just as active/trialing subscriptions can. This adapter does not grant access for those statuses; it preserves provider errors and does not reinterpret terminal subscription states as cancelable. Tests use local SDK fixtures, not provider acceptance.

These review fixes added no worker or migration. The next independent source slice below supplies inactive delivery/refund composition, the cross-repository lifecycle fixture and provider configuration discovery. Verified tax/FX authority remains unconfigured.


### Inactive recurring delivery and full-refund slice

Peable now defines the provider-neutral `billing.observation.updated` wake-up and `BillingInvoiceState` pull contract. A relay transfers existing durable private observations to the signed merchant webhook outbox, atomically with a delivery pointer. Its default is disabled and returns before schema access; no server boot or timer enables it. Candidate **0021 pre** adds that nullable pointer and widens the webhook event check. It was generated and applied only to throwaway test databases. Existing live one-off drain behavior remains unchanged; a future approved composition can supply recurring options explicitly.

The owned reader/resolver proves an invoice through its provider parent and an existing checkout-owned subscription, then independently checks approved cohort, merchant, customer, price, plan and namespace. Refund wake-ups resolve only previously proven charge/payment lineage. Discovery and observation reads are bounded; unknown references stay pending. Event amounts, metadata and arrival order never determine paid rights. The current downstream adapter remains Peable's existing platform-scoped Stripe implementation. This does not add Faircoin recurring billing or choose a renewal mechanism.

The cash invoice-state read exhausts refund receipts and accepts completed refunds only when they reconcile exactly to the captured charge's cumulative total. Pending/unknown receipts, disputes, credit notes, partial invoice payments, prorations or incomplete pages fail closed. Full refunds persist an immutable terminal fence even before activation, and revoke only grants for the exact paid invoice line under the same personal-account lock as grant creation; immutable period evidence and revoked grant rows remain. Another paid month and individual sources are preserved. Partial refunds return `review_required`: no proportional quota or retrospective tax/FX adjustment is invented.

Oxy's handler verifies signed raw bytes via the updated SDK, verifies the authenticated merchant/app/environment with `merchants.retrieve()`, and uses a server-owned source context. Invoice wakes re-read current SDK state; subscription wakes reconcile existing financial state without issuing grants. Paid-line replay now separately reconciles the later fresh subscription state, preserving cancellation. All handlers remain unmounted and need approved server composition, signing configuration and released SDK adoption. Type checks and callback identity comparisons are not legal tax authority verification.

Read-only discovery source inspects platform tax settings/registrations and exact owned invoice issuer/automatic-tax-account fields through the single existing downstream client. It whitelists fields and omits legal names, addresses and registration numbers. Provider `self`, tax settings `active` and listed registrations remain observations; actual contracting seller, legal issuer and tax remitter are explicitly `unverified`. Discovery was exercised only against synthetic local data; no real configuration was read or changed.

The opt-in **two-repository local lifecycle fixture** passes through actual Peable SDK HTTP calls, scoped billing/merchant routes, gateway PostgreSQL migration/outboxes, signed event verification and Oxy entitlement persistence. It covers owned checkout correlation; paid activation and replay; foreign account rejection; disabled relay; durable relay replay; signature rejection; named cancellation retaining the paid period; partial-refund review; exact completed full-refund revocation; old paid wake-up after refund; individual coexistence; lapse; a second paid month discovered from the existing subscription; and old-period refund replay preserving that newer month. Authentication, downstream provider, tax authority and periods are synthetic fixtures, not provider acceptance. See `oxy-one-local-lifecycle-fixture.md` for exact commands.

Outstanding operator/product facts: monthly customer-confirmed Faircoin invoices versus authorized automatic renewal (neither selected); actual seller/legal issuer/tax-remitter roles and registrations; approved service tax classification, customer-location evidence and tax calculation/rounding authority; exact original-invoice tax/refund treatment; authoritative expiring FAIR/USD conversion and rounding authority; partial-refund entitlement policy; approved merchant/app/mode/cohorts, immutable offer/version/provider price mapping and existing credential/signing configuration. No source default substitutes for any of these facts. Source implementation dependent on them remains blocked: Faircoin recurring mechanism and the real tax/FX authority reader. No commercial activation is enabled.

Validation for this slice: **120 Peable backend tests across 8 suites**, including real migration/schema gates, drain baseline, owner-bound HTTP, recurring/replay/refund/rollback and discovery; **146 SDK tests across 14 suites**; shared-types/SDK builds and Peable backend typecheck; packed **eight-method** CJS/ESM/strict NodeNext declarations. **104 Oxy API tests across 5 suites**, including the opt-in full lifecycle fixture and billing route regressions, plus API typecheck; **8 Accounts component tests + 2 edge checks** and Accounts typecheck. No live provider or production database was used.

## Focused review corrections (v6)

Candidate Oxy **0151 pre** stores immutable full-refund evidence by authenticated provider namespace and exact invoice/line identity. Refund-first and grant-first execution serialize on the personal account; paid activation checks the exact canonical financial segment fence. Replays retain evidence and cannot resurrect rights. Three real-writer barriers cover refund before activation, cancellation while paid persistence waits, and cancellation while subscription source lookup waits. Running the first two against the previous v5 services reproduced two active grants after refund and an older cancellation snapshot overwriting the newer flag; both now pass. Subscription observation time is captured immediately on read completion.

Refund receipts use the installed Stripe 22.4.0 / 2026-07-29.dahlia Refund shape, which has no livemode field. Mode trust comes from the authenticated platform scope and independently verified owned invoice, payment intent and charge, with exact receipt lineage/currency and exhaustive completed-total reconciliation. The typed realistic refund fixture and wrong-mode charge rejection pass.

Candidate Peable **0022 pre** adds durable retry-after deferral only for explicitly supplied recurring drain composition. A bounded pass defers unmatched/failed records after completion, without marking them processed; 50 blocked records no longer starve the later owned recurring and linked one-off events, and become retryable after the deferral. Default recurring operation remains off.

A delayed expired but previously recorded paid invoice is an exact immutable historical replay: it creates no grant and does not rewind current source state. An unrecorded expired invoice remains review-required. Cancellation authorizes the named owned source using its exact historical paid offer/price mapping and fresh authenticated SDK customer/subscription evidence, allowing a failed new renewal without granting the unpaid period. The full SDK/HTTP/SQL fixture covers both past-due and unpaid cancellation before and after source reconciliation, plus old unrefunded paid replay after the next renewal.

Current correction validation: 162 Oxy tests in eleven suites (52 service/integration and 110 billing/access route and resolver regressions); 122 Peable backend tests in eight files; API and backend TypeScript checks. Prior v5 SDK, packed public artifact and Accounts checks above remain valid because their sources are unchanged. Migrations were applied only by throwaway local test harnesses. Publication, live configuration, deployment and operator gates remain unchanged.

SDK audit follow-up: optional local billing-method augmentation is removed; the evidence bridge now imports actual public SDK invoice/method types. The installed registry0.2.2 lacks the new reads and cannot compile this updated bridge. Validation used candidate0.2.3-oxy-one.0/shared-types0.3.1-oxy-one.0 tarballs, not published adoption. Exact consumer manifest change and registry-lock clean-install plan are prepared separately, pending authorized release. See oxy-one-sdk-architecture-audit.md for every call, dependency, test-only proxy and remaining release gate.


## Configurable runtime and unresolved observation handling (2026-10-07)

The personal runtime now composes the Peable SDK authority reader, signed raw-body
observation endpoint and bounded source recovery at startup when explicitly
configured. Missing configuration leaves it disabled. Purchases remain disabled;
pre-checkout signed tax-quote binding and trusted location lookup are still missing.

Only completed reconciliation outcomes receive HTTP 200. `review_required`,
`not_recorded` and unknown outcomes receive HTTP 503, leaving the existing Peable
outbox delivery retryable. Recovery records the source as deferred and revisits it
on the next cursor cycle while continuing other sources. This is a retry repair,
not a durable manual-review queue per invoice; no refund policy is inferred.

The source requires the unpublished Peable SDK `0.2.4-oxy-one.0` and shared-types
`0.3.2-oxy-one.0` candidate APIs. Their immutable source snapshot is Peable
`b44d490792ab47618a74090ca53ce35e78f1da09`. Publication is authorized but npm
identity verification in this environment returns `ENEEDAUTH`. The consumer keeps
its current registry dependency until that release exists, so registry-only API
build remains blocked. Local candidate checks do not close publication or CI.

### Dedicated billing workload authority

The billing profile must resolve temporary AWS credentials for a separately reviewed
billing role bound in Oxy to the intended billing application. The existing oxy-api
ambient role is the Inbox principal and must not be borrowed for billing. Infrastructure
review must supply the actual role, trust policy, named profile configuration and Oxy
workload binding; this source change creates none of them. No application id or role
ARN is inferred from Mention or its product catalogue.

`OXY_PEABLE_BILLING_AWS_PROFILE` is required before runtime or management clients are
constructed. An explicitly selected profile uses the shared core AWS helper's profile
provider only: resolution failure does not fall back to environment, container or
instance credentials. A profile may explicitly configure an approved role credential
source. Session tokens and unexpired temporary credentials remain required. Legacy
`OXY_ONE_PEABLE_PUBLIC_KEY` and `OXY_ONE_PEABLE_SECRET` are rejected, including when a
profile is also present. Deployment composition may instead inject its own dedicated
OxyServer; that host remains owned by the caller.

Both runtime and management use `peableForOxyService`, then compare the retrieved
merchant id, application id and environment against reviewed configuration. A mismatch
fails closed. Runtime clients retain pinned invoice/tax verification keys; owned
clients and hosts are disposed during shutdown or failed initialization. Billing stays
disabled until the distinct authority, merchant, catalogue and tax prerequisites are
reviewed and installed. The hardened core package must pass its normal versioned
release before deployment adoption; an unpublished local core build is not a rollout.

The runtime's configured customer-location evidence map is a separate activation
limitation. This identity migration does not collect location evidence or make tax
configuration ready.

### Fiscal review evidence (read-only)

Around 2026-11-02 23:40 UTC, the live payment-provider account returned an empty
registration list (`has_more=false`), tax settings `pending` with `head_office`
missing, and monitoring with `computed_at=null` and no locations. These are
configuration observations, not a determination of the organization's legal
registrations or obligations. Registration status remains
`unknown_requires_verification`; the approved subscription prices include tax.
No provider settings or registrations were changed. Accounting can review the
concrete observations alongside the inactive
[`Mention Plus activation draft`](mention-plus-activation-draft.json).
