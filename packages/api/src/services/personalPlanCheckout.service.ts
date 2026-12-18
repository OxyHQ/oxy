import { createHash } from 'node:crypto';
import { uuidv7 } from '@oxy.so/db';
import { and, eq, gt, inArray, or } from '@oxy.so/db/drizzle';
import {
  personalPlanCheckoutRequestSchema,
  productPlanCheckoutRequestSchema,
  type ProductPlanCheckoutRequest,
  personalPlanCheckoutResultSchema,
  type PersonalPlanCheckoutRequest,
  type PersonalPlanCheckoutResult,
  type StandalonePlusProduct,
  standalonePlusProduct,
} from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction } from '../config/postgres';
import { assertBillingDatabaseNamespace } from '../config/billingNamespace';
import {
  users,
  accountClosureFences,
  accessSubscriptionSources,
  accessOfferBenefits,
  accessOfferSegments,
  personalPlanCheckoutIntents,
} from '../db/schema';
import { isUkVatCountry } from '../config/ukVatArea';
import { ApiError, ConflictError } from '../utils/error';
import {
  loadProductBillingCatalogue,
  productBillingCatalogueSchema,
  productBillingPriceSchema,
  type ProductBillingCatalogue,
} from './productBillingCatalogue.service';
import {
  isStandalonePlusOffer,
  mentionPlusFirstRenewal,
  mentionPlusTermsVersion,
  plusIncludedInOxyOne,
  plusSwitchUnavailable,
  standalonePlusIncludedIn,
} from './mentionPlusCheckoutPolicy';
import { isOneOfferPurchasable } from './oxyOneAudienceGate';
import type { MentionPlusCheckoutReview } from '../schemas/billing.schemas';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';

/** The provider binding frozen once for one checkout intent: who sells, who
 * pays (the provider customer) and where the payer returns. Tax and totals are
 * the provider's, computed when it prices the order. */
export interface PersonalCheckoutSnapshot {
  applicationId: string;
  merchantId: string;
  subjectAccountId: string;
  customerId: string;
  offerId: string;
  offerVersion: number;
  priceId: string;
  mode: string;
  environment: string;
  returnUrl: string;
}
export interface PersonalCheckoutInput {
  intentId: string;
  idempotencyKey: string;
  subjectAccountId: string;
  offerId: string;
  offerVersion: number;
  priceId: string;
  amountMinorUnits: number;
  currency: string;
  providerAccountRef: string;
  mode: string;
  environment: string;
  interval: 'month' | 'year';
  trial: 'none';
  snapshot?: PersonalCheckoutSnapshot;
}
export interface PersonalCheckoutProvider {
  kind: 'synthetic' | 'peable';
  /** Verify Oxy One can switch the person from `product`'s standalone Plus source. */
  verifyPlusSwitch?(
    sourceId: string,
    subjectAccountId: string,
    product: StandalonePlusProduct,
  ): Promise<void>;
  prepare?(input: PersonalCheckoutInput): Promise<PersonalCheckoutSnapshot>;
  /** Re-read the owning provider before exposing a saved payment URL. */
  validateExistingCheckout?(snapshot: PersonalCheckoutSnapshot, sessionId: string): Promise<void>;
  create(input: PersonalCheckoutInput): Promise<{
    sessionId: string;
    checkoutUrl: string;
    expiresAt?: string;
  }>;
}
function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
/** The approved price frozen at reservation, independent of the current catalogue. */
function frozenPrice(intent: typeof personalPlanCheckoutIntents.$inferSelect) {
  return productBillingPriceSchema.parse({
    priceId: intent.priceId,
    provider: intent.priceProvider,
    providerAccountId: intent.providerAccountRef,
    mode: intent.mode,
    environment: intent.environment,
    offerId: intent.offerId,
    offerVersion: intent.offerVersion,
    validFrom: intent.priceValidFrom.toISOString(),
    validUntil: intent.priceValidUntil?.toISOString() ?? null,
    currency: intent.currency,
    amountMinorUnits: intent.amountMinorUnits,
    interval: intent.billingInterval,
    offerKind: intent.offerKind,
    kind: intent.priceKind,
  });
}
/** The person's live sources of `origin` that grant one of these products' standalone Plus: at
 * most two, enough to tell one from several. */
async function plusSources(
  db: DatabaseOrTransaction,
  subjectAccountId: string,
  namespace: { mode: string; environment: string },
  origin: 'individual' | 'bundle',
  products: readonly StandalonePlusProduct[],
) {
  if (!products.length) return [];
  return db
    .selectDistinct({ id: accessSubscriptionSources.id, productId: accessOfferBenefits.productId })
    .from(accessSubscriptionSources)
    .innerJoin(
      accessOfferSegments,
      eq(accessOfferSegments.subscriptionId, accessSubscriptionSources.id),
    )
    .innerJoin(
      accessOfferBenefits,
      and(
        eq(accessOfferBenefits.offerId, accessOfferSegments.offerId),
        eq(accessOfferBenefits.offerVersion, accessOfferSegments.offerVersion),
      ),
    )
    .where(
      and(
        eq(accessSubscriptionSources.beneficiaryAccountId, subjectAccountId),
        eq(accessSubscriptionSources.mode, namespace.mode),
        eq(accessSubscriptionSources.environment, namespace.environment),
        eq(accessOfferSegments.origin, origin),
        eq(accessOfferBenefits.kind, 'capability'),
        or(
          ...products.map((product) =>
            and(
              eq(accessOfferBenefits.productId, product.productId),
              eq(accessOfferBenefits.key, product.capabilityKey),
            ),
          ),
        ),
        inArray(accessSubscriptionSources.status, [
          'active',
          'trialing',
          'past_due',
          'unpaid',
          'paused',
          'incomplete',
        ]),
      ),
    )
    .limit(2);
}

export async function startPersonalPlanCheckout(
  subjectAccountId: string,
  raw: PersonalPlanCheckoutRequest,
  dependencies: {
    catalogue?: ProductBillingCatalogue;
    provider?: PersonalCheckoutProvider;
    now?: Date;
    /** Selected by the dedicated authenticated product route, never provider metadata. */
    productId?: string;
    /** What the payer reviewed and accepted for a product's standalone Plus (`@oxy.so/contracts` products/plus). */
    plusReview?: MentionPlusCheckoutReview;
  } = {},
): Promise<PersonalPlanCheckoutResult> {
  const request = personalPlanCheckoutRequestSchema.parse(raw);
  if (request.expectedSubjectAccountId !== subjectAccountId)
    throw new ApiError(403, 'Signed-in subject changed', 'SUBJECT_CHANGED');
  // Great Britain is blocked until Oxy has a UK VAT registration.
  if (request.country && isUkVatCountry(request.country))
    throw new ApiError(
      403,
      'Purchases are unavailable in your country yet',
      'PURCHASES_UNAVAILABLE_IN_COUNTRY',
    );
  // Creator and Business are published ahead of any sale (`oxyOneAudienceGate`).
  if (!isOneOfferPurchasable(request.offerId))
    return { state: 'unconfigured', reason: 'offer_unconfigured' };
  // No intent is reserved without the explicitly configured Peable authority.
  // Unrelated Stripe credentials never substitute for fiscal/FX evidence.
  if (!dependencies.provider) {
    const catalogue = productBillingCatalogueSchema.parse(
      dependencies.catalogue ?? (await loadProductBillingCatalogue()),
    );
    const published = (
      dependencies.productId
        ? catalogue.productPlans.filter((p) => p.productId === dependencies.productId)
        : catalogue.personalPlans
    ).some(
      (value) => value.offerId === request.offerId && value.offerVersion === request.offerVersion,
    );
    return {
      state: 'unconfigured',
      reason: published ? 'provider_unconfigured' : 'offer_unconfigured',
    };
  }
  const namespace = await assertBillingDatabaseNamespace(getDb());
  const idempotencyHash = hash(request.idempotencyKey);
  const [prior] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(
      and(
        eq(personalPlanCheckoutIntents.subjectAccountId, subjectAccountId),
        eq(personalPlanCheckoutIntents.mode, namespace.mode),
        eq(personalPlanCheckoutIntents.environment, namespace.environment),
        eq(personalPlanCheckoutIntents.idempotencyHash, idempotencyHash),
      ),
    );
  if (prior && (prior.offerId !== request.offerId || prior.offerVersion !== request.offerVersion))
    throw new ConflictError('Checkout idempotency key was reused for another selection');
  if (prior && prior.offerKind !== (dependencies.productId ? 'individual' : 'bundle'))
    throw new ConflictError('Checkout kind differs from original selection');
  // A prior intent owns its frozen selection even after the catalogue changes.
  const catalogue = productBillingCatalogueSchema.parse(
    dependencies.catalogue ?? (await loadProductBillingCatalogue()),
  );
  const published = (
    dependencies.productId
      ? catalogue.productPlans.filter((p) => p.productId === dependencies.productId)
      : catalogue.personalPlans
  ).find(
    (value) => value.offerId === request.offerId && value.offerVersion === request.offerVersion,
  );
  if (!published && !prior) return { state: 'unconfigured', reason: 'offer_unconfigured' };
  if (published && !published.price && !prior)
    return { state: 'unconfigured', reason: 'price_unconfigured' };
  if (!dependencies.provider && !prior)
    return { state: 'unconfigured', reason: 'provider_unconfigured' };
  if (process.env.NODE_ENV !== 'test' && dependencies.provider?.kind !== 'peable')
    throw new ApiError(
      503,
      'Consumer checkout provider is unconfigured',
      'CHECKOUT_NOT_CONFIGURED',
    );
  const now = dependencies.now ?? new Date();
  const prices = catalogue.prices.filter(
    (value) =>
      value.offerId === request.offerId &&
      value.offerVersion === request.offerVersion &&
      (!published?.price ||
        (value.amountMinorUnits === published.price.amountMinorUnits &&
          value.currency.toUpperCase() === published.price.currency &&
          value.interval === published.price.interval)) &&
      value.kind === (dependencies.productId ? 'existing_product' : 'oxy_one') &&
      value.offerKind === (dependencies.productId ? 'individual' : 'bundle') &&
      value.provider === 'peable' &&
      value.mode === namespace.mode &&
      value.environment === namespace.environment &&
      Date.parse(value.validFrom) <= now.getTime() &&
      (value.validUntil === null || Date.parse(value.validUntil) > now.getTime()),
  );
  if (!prior && prices.length === 0) return { state: 'unconfigured', reason: 'price_unconfigured' };
  if (!prior && prices.length !== 1)
    throw new ConflictError('Approved checkout price selection is ambiguous');
  const price = prior ? frozenPrice(prior) : prices[0];
  const review = dependencies.plusReview;
  // Every standalone Plus (Mention's, Allo's) is sold only on the payer's review of its terms and price.
  const plus = dependencies.productId ? standalonePlusProduct(dependencies.productId) : undefined;
  if (plus) {
    if (
      !review ||
      review.termsVersion !== mentionPlusTermsVersion() ||
      review.amountMinorUnits !== price.amountMinorUnits ||
      review.currency !== price.currency.toUpperCase() ||
      (!prior && review.renewalDate !== mentionPlusFirstRenewal(now, price.interval))
    )
      throw new ConflictError(
        `Review the current ${plus.displayName} terms and price before checkout`,
      );
  }
  // The database refuses anything else; fail here with a domain error first.
  const offerKind = price.offerKind,
    priceKind = price.kind;
  if (
    offerKind !== (dependencies.productId ? 'individual' : 'bundle') ||
    priceKind !== (dependencies.productId ? 'existing_product' : 'oxy_one') ||
    (!dependencies.productId && price.currency !== 'usd')
  )
    throw new ConflictError('Approved checkout price is not a personal bundle price');
  const requestHash = hash(
    JSON.stringify({
      offerId: request.offerId,
      offerVersion: request.offerVersion,
      providerAccountRef: price.providerAccountId,
      priceId: price.priceId,
      amountMinorUnits: price.amountMinorUnits,
      currency: price.currency,
      ...(price.interval === 'year' ? { interval: price.interval } : {}),
      ...(review ? { immediateStartTermsVersion: review.termsVersion } : {}),
    }),
  );
  // A bundle replaces each standalone Plus it includes that the person pays for on their own: the
  // one checkout switches from that subscription, crediting its unused time, so it is never billed
  // beside Oxy One. A Plus the bundle does not include (Allo's) is left alone.
  const includedPlus =
    offerKind === 'bundle'
      ? standalonePlusIncludedIn(
          catalogue.offers.find(
            (offer) => offer.id === request.offerId && offer.version === request.offerVersion,
          )?.benefits ?? [],
        )
      : [];
  const switchedPlus = (sources: { productId: string }[]) =>
    includedPlus.filter((product) =>
      sources.some(({ productId }) => productId === product.productId),
    );
  let switchFromSourceId: string | undefined;
  let switchFrom: StandalonePlusProduct | undefined;
  if (offerKind === 'bundle' && !prior) {
    const sources = await plusSources(
      getDb(),
      subjectAccountId,
      namespace,
      'individual',
      includedPlus,
    );
    if (sources.length) {
      const [product] = switchedPlus(sources);
      if (sources.length !== 1 || !product || !dependencies.provider.verifyPlusSwitch)
        throw plusSwitchUnavailable(switchedPlus(sources));
      await dependencies.provider.verifyPlusSwitch(sources[0].id, subjectAccountId, product);
      switchFromSourceId = sources[0].id;
      switchFrom = product;
    }
  }
  const intent = await getDb().transaction(async (tx) => {
    // Account closure and all checkout intents serialize on the same account row.
    const [account] = await tx
      .select({ kind: users.kind, status: users.accountStatus, email: users.email })
      .from(users)
      .where(eq(users.id, subjectAccountId))
      .for('update');
    const fences = await tx
      .select({ id: accountClosureFences.accountId })
      .from(accountClosureFences)
      .where(eq(accountClosureFences.accountId, subjectAccountId));
    if (account?.kind !== 'personal' || account.status !== 'active' || fences.length)
      throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
    if (review && !account.email)
      throw new ApiError(
        409,
        'An account email is required for billing notices',
        'BILLING_EMAIL_REQUIRED',
      );
    const scope = and(
      eq(personalPlanCheckoutIntents.subjectAccountId, subjectAccountId),
      eq(personalPlanCheckoutIntents.mode, namespace.mode),
      eq(personalPlanCheckoutIntents.environment, namespace.environment),
    );
    const [prior] = await tx
      .select()
      .from(personalPlanCheckoutIntents)
      .where(and(scope, eq(personalPlanCheckoutIntents.idempotencyHash, idempotencyHash)));
    if (prior) {
      if (prior.requestHash !== requestHash)
        throw new ConflictError('Checkout idempotency key was reused for another selection');
      return prior;
    }
    if (plus && dependencies.productId) {
      const { grants } = await readSubjectProductGrantSnapshot(
        subjectAccountId,
        dependencies.productId,
        now,
        tx,
      );
      const plusGrants = grants.filter(
        ({ benefit }) => benefit.kind === 'capability' && benefit.key === plus.capabilityKey,
      );
      // Oxy One includes Mention Plus and Homiio+: a plan that already grants it, or is still
      // settling, is never sold a second time.
      if (
        plusGrants.some(({ origin }) => origin === 'bundle') ||
        (await plusSources(tx, subjectAccountId, namespace, 'bundle', [plus])).length
      )
        throw plusIncludedInOxyOne(plus);
      if (plusGrants.length) throw new ConflictError(`${plus.displayName} access already exists`);
    }
    const [pending] = await tx
      .select({ id: personalPlanCheckoutIntents.id })
      .from(personalPlanCheckoutIntents)
      .where(and(scope, inArray(personalPlanCheckoutIntents.state, ['reserved', 'pending'])));
    if (pending) throw new ConflictError('A personal bundle checkout is already pending');
    const [held] = await tx
      .select({ id: accessSubscriptionSources.id })
      .from(accessSubscriptionSources)
      .innerJoin(
        accessOfferSegments,
        eq(accessOfferSegments.subscriptionId, accessSubscriptionSources.id),
      )
      .where(
        and(
          eq(accessSubscriptionSources.beneficiaryAccountId, subjectAccountId),
          eq(accessSubscriptionSources.mode, namespace.mode),
          eq(accessSubscriptionSources.environment, namespace.environment),
          eq(accessOfferSegments.origin, offerKind),
          dependencies.productId
            ? inArray(
                accessOfferSegments.offerId,
                catalogue.offers
                  .filter(
                    (offer) =>
                      offer.kind === 'individual' &&
                      offer.benefits.some(
                        (benefit) => benefit.productId === dependencies.productId,
                      ),
                  )
                  .map((offer) => offer.id),
              )
            : undefined,
          gt(accessSubscriptionSources.periodEnd, now),
          inArray(accessSubscriptionSources.status, [
            'active',
            'trialing',
            'past_due',
            'unpaid',
            'paused',
            'incomplete',
          ]),
        ),
      );
    if (held) throw new ConflictError('A personal bundle subscription already exists');
    if (offerKind === 'bundle') {
      const sources = await plusSources(
        tx,
        subjectAccountId,
        namespace,
        'individual',
        includedPlus,
      );
      if (sources.length !== (switchFromSourceId ? 1 : 0) || sources[0]?.id !== switchFromSourceId)
        throw plusSwitchUnavailable(
          includedPlus.filter(
            (product) => product === switchFrom || switchedPlus(sources).includes(product),
          ),
        );
    }
    const [created] = await tx
      .insert(personalPlanCheckoutIntents)
      .values({
        id: uuidv7(),
        subjectAccountId,
        ...namespace,
        idempotencyHash,
        requestHash,
        offerId: request.offerId,
        offerVersion: request.offerVersion,
        providerAccountRef: price.providerAccountId,
        offerKind,
        priceId: price.priceId,
        priceProvider: price.provider,
        priceKind,
        currency: price.currency,
        amountMinorUnits: price.amountMinorUnits,
        billingInterval: price.interval,
        switchFromSourceId,
        priceValidFrom: new Date(price.validFrom),
        priceValidUntil: price.validUntil === null ? null : new Date(price.validUntil),
        ...(review
          ? {
              immediateStartTermsVersion: review.termsVersion,
              immediateStartAcceptedAt: now,
            }
          : {}),
        state: 'reserved',
      })
      .returning();
    return created;
  });
  return resumePersonalPlanCheckout(intent.id, {
    provider: dependencies.provider,
    now: dependencies.now,
  });
}

export function personalCheckoutSnapshotFromIntent(
  intent: typeof personalPlanCheckoutIntents.$inferSelect,
): PersonalCheckoutSnapshot | undefined {
  if (!intent.customerRef) return undefined;
  if (!intent.applicationRef || !intent.returnUrl)
    throw new ConflictError('Stored checkout authority is incomplete');
  return {
    applicationId: intent.applicationRef,
    merchantId: intent.providerAccountRef,
    subjectAccountId: intent.subjectAccountId,
    customerId: intent.customerRef,
    offerId: intent.offerId,
    offerVersion: intent.offerVersion,
    priceId: intent.priceId,
    mode: intent.mode,
    environment: intent.environment,
    returnUrl: intent.returnUrl,
  };
}
function assertSnapshot(snapshot: PersonalCheckoutSnapshot, input: PersonalCheckoutInput) {
  if (
    !snapshot.applicationId ||
    !snapshot.customerId ||
    !snapshot.returnUrl ||
    new URL(snapshot.returnUrl).protocol !== 'https:' ||
    snapshot.merchantId !== input.providerAccountRef ||
    snapshot.subjectAccountId !== input.subjectAccountId ||
    snapshot.offerId !== input.offerId ||
    snapshot.offerVersion !== input.offerVersion ||
    snapshot.priceId !== input.priceId ||
    snapshot.mode !== input.mode ||
    snapshot.environment !== input.environment
  )
    throw new ConflictError('Prepared checkout authority differs');
}

/** Recover using the persisted authority and provider replay key, without browser input. */
export async function resumePersonalPlanCheckout(
  intentId: string,
  dependencies: { provider: PersonalCheckoutProvider; now?: Date },
): Promise<PersonalPlanCheckoutResult> {
  // Synthetic adapters never execute outside tests. Real adapters are opt-in.
  if (process.env.NODE_ENV !== 'test' && dependencies.provider?.kind !== 'peable')
    throw new ApiError(
      503,
      'Consumer checkout provider is unconfigured',
      'CHECKOUT_NOT_CONFIGURED',
    );
  const namespace = await assertBillingDatabaseNamespace(getDb());
  const clock = () => dependencies.now ?? new Date();
  const load = async () => {
    const [intent] = await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(
        and(
          eq(personalPlanCheckoutIntents.id, intentId),
          eq(personalPlanCheckoutIntents.mode, namespace.mode),
          eq(personalPlanCheckoutIntents.environment, namespace.environment),
        ),
      );
    if (!intent) throw new ConflictError('Checkout intent is unavailable');
    return intent;
  };
  let intent = await load();
  if (
    isStandalonePlusOffer(intent.offerId) &&
    (!intent.immediateStartTermsVersion ||
      intent.immediateStartTermsVersion !== mentionPlusTermsVersion()) &&
    (intent.state === 'reserved' || intent.state === 'pending')
  )
    return { state: 'unconfigured', reason: 'provider_unconfigured' };
  if (
    intent.state !== 'closed' &&
    intent.state !== 'fulfilled' &&
    intent.providerSessionId &&
    dependencies.provider.validateExistingCheckout
  ) {
    const snapshot = personalCheckoutSnapshotFromIntent(intent);
    if (!snapshot) throw new ConflictError('Checkout authority is unavailable');
    // The pending intent keeps its reservation on review or provider failure.
    // Never expose a cached URL or open a new payment from such an observation.
    await dependencies.provider.validateExistingCheckout(snapshot, intent.providerSessionId);
    intent = await load();
  }
  const terminal = (row: typeof intent): PersonalPlanCheckoutResult | undefined => {
    if (row.state === 'closed') return { state: 'closed', intentId: row.id };
    if (row.state === 'fulfilled') return { state: 'fulfilled', intentId: row.id };
    if (row.checkoutUrl)
      return personalPlanCheckoutResultSchema.parse({
        state: 'pending',
        intentId: row.id,
        ...(row.providerSessionExpiresAt && row.providerSessionExpiresAt <= clock()
          ? {}
          : { checkoutUrl: row.checkoutUrl }),
      });
    return undefined;
  };
  const existing = terminal(intent);
  if (existing) return existing;
  const input: PersonalCheckoutInput = {
    intentId,
    idempotencyKey: `personal-checkout:${intentId}`,
    subjectAccountId: intent.subjectAccountId,
    offerId: intent.offerId,
    offerVersion: intent.offerVersion,
    priceId: intent.priceId,
    amountMinorUnits: intent.amountMinorUnits,
    currency: intent.currency,
    providerAccountRef: intent.providerAccountRef,
    mode: intent.mode,
    environment: intent.environment,
    interval: intent.billingInterval,
    trial: 'none',
  };
  let snapshot = personalCheckoutSnapshotFromIntent(intent);
  if (!snapshot && dependencies.provider.prepare) {
    // Preparation can race. Only the first stored binding wins; a losing one is
    // never dispatched and never replaces the winner after timeout/restart.
    const prepared = await dependencies.provider.prepare(input);
    assertSnapshot(prepared, input);
    await getDb().transaction(async (tx) => {
      const [account] = await tx
        .select({ kind: users.kind, status: users.accountStatus })
        .from(users)
        .where(eq(users.id, intent.subjectAccountId))
        .for('update');
      const [fence] = await tx
        .select()
        .from(accountClosureFences)
        .where(eq(accountClosureFences.accountId, intent.subjectAccountId));
      if (account?.kind !== 'personal' || account.status !== 'active' || fence)
        throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
      const [current] = await tx
        .select()
        .from(personalPlanCheckoutIntents)
        .where(eq(personalPlanCheckoutIntents.id, intentId))
        .for('update');
      if (!current || current.state === 'closed') throw new ConflictError('Checkout closed');
      if (!current.customerRef && current.state !== 'fulfilled')
        await tx
          .update(personalPlanCheckoutIntents)
          .set({
            applicationRef: prepared.applicationId,
            customerRef: prepared.customerId,
            returnUrl: prepared.returnUrl,
          })
          .where(eq(personalPlanCheckoutIntents.id, intentId));
    });
    intent = await load();
    const result = terminal(intent);
    if (result) return result;
    snapshot = personalCheckoutSnapshotFromIntent(intent);
  }
  if (!snapshot && dependencies.provider.kind !== 'synthetic')
    throw new ConflictError('Checkout authority is unavailable');
  if (snapshot) assertSnapshot(snapshot, input);
  // Recheck closure before dispatch; no remote work runs under an account lock.
  const beforeDispatch = await getDb().transaction(async (tx) => {
    const [account] = await tx
      .select({ kind: users.kind, status: users.accountStatus })
      .from(users)
      .where(eq(users.id, intent.subjectAccountId))
      .for('update');
    const [fence] = await tx
      .select()
      .from(accountClosureFences)
      .where(eq(accountClosureFences.accountId, intent.subjectAccountId));
    if (account?.kind !== 'personal' || account.status !== 'active' || fence)
      throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
    const [current] = await tx
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.id, intentId))
      .for('update');
    if (!current) throw new ConflictError('Checkout intent is unavailable');
    return terminal(current);
  });
  if (beforeDispatch) return beforeDispatch;
  const session = await dependencies.provider.create({ ...input, snapshot });
  personalPlanCheckoutResultSchema.parse({
    state: 'pending',
    intentId,
    checkoutUrl: session.checkoutUrl,
  });
  if (
    !session.sessionId ||
    session.sessionId.length > 160 ||
    (session.expiresAt !== undefined && !Number.isFinite(Date.parse(session.expiresAt)))
  )
    throw new ConflictError('Provider session identity differs');
  await getDb().transaction(async (tx) => {
    const [account] = await tx
      .select({ status: users.accountStatus })
      .from(users)
      .where(eq(users.id, intent.subjectAccountId))
      .for('update');
    const [fence] = await tx
      .select()
      .from(accountClosureFences)
      .where(eq(accountClosureFences.accountId, intent.subjectAccountId));
    if (account?.status !== 'active' || fence)
      throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
    const [current] = await tx
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.id, intentId))
      .for('update');
    if (
      !current ||
      current.state === 'closed' ||
      (current.providerSessionId &&
        (current.providerSessionId !== session.sessionId ||
          current.checkoutUrl !== session.checkoutUrl ||
          current.providerSessionExpiresAt?.toISOString() !== session.expiresAt))
    )
      throw new ConflictError('Provider checkout replay differs');
    if (current.state !== 'fulfilled')
      await tx
        .update(personalPlanCheckoutIntents)
        .set({
          state: 'pending',
          providerSessionId: session.sessionId,
          checkoutUrl: session.checkoutUrl,
          providerSessionExpiresAt: session.expiresAt ? new Date(session.expiresAt) : null,
        })
        .where(eq(personalPlanCheckoutIntents.id, intentId));
  });
  intent = await load();
  return terminal(intent) ?? { state: 'pending', intentId };
}

/** Trusted adapter observation only: never exposed as a browser cancellation endpoint.
 * A provider must prove the exact session is terminal and cannot charge before release.
 */
export async function closePersonalPlanCheckoutFromProvider(input: {
  intentId: string;
  subjectAccountId: string;
  mode: string;
  environment: string;
  providerAccountRef: string;
  providerSessionId: string;
  reason: 'expired' | 'canceled';
}) {
  return getDb().transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.subjectAccountId))
      .for('update');
    const [intent] = await tx
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.id, input.intentId))
      .for('update');
    if (
      !intent ||
      intent.subjectAccountId !== input.subjectAccountId ||
      intent.mode !== input.mode ||
      intent.environment !== input.environment ||
      intent.providerAccountRef !== input.providerAccountRef ||
      intent.providerSessionId !== input.providerSessionId ||
      intent.state === 'fulfilled'
    )
      throw new ConflictError('Terminal checkout observation differs');
    if (intent.state === 'closed' && intent.closedReason !== input.reason)
      throw new ConflictError('Terminal checkout observation differs');
    await tx
      .update(personalPlanCheckoutIntents)
      .set({ state: 'closed', closedReason: input.reason })
      .where(eq(personalPlanCheckoutIntents.id, intent.id));
  });
}

export async function startProductPlanCheckout(
  subjectAccountId: string,
  raw: ProductPlanCheckoutRequest,
  dependencies: Omit<
    NonNullable<Parameters<typeof startPersonalPlanCheckout>[2]>,
    'productId'
  > = {},
): Promise<PersonalPlanCheckoutResult> {
  const { productId, ...request } = productPlanCheckoutRequestSchema.parse(raw);
  const catalogue = productBillingCatalogueSchema.parse(
    dependencies.catalogue ?? (await loadProductBillingCatalogue()),
  );
  const offer = catalogue.offers.find(
    (o) => o.id === request.offerId && o.version === request.offerVersion,
  );
  if (
    offer?.kind !== 'individual' ||
    !offer.benefits.length ||
    offer.benefits.some((b) => b.productId !== productId)
  )
    return { state: 'unconfigured', reason: 'offer_unconfigured' };
  if (standalonePlusProduct(productId) && (!mentionPlusTermsVersion() || !dependencies.plusReview))
    return { state: 'unconfigured', reason: 'provider_unconfigured' };
  return startPersonalPlanCheckout(subjectAccountId, request, {
    ...dependencies,
    catalogue,
    productId,
  });
}
