/**
 * One-time credit packs an Oxy product sells on Oxy's own Peable merchant
 * (docs/products/credit-packs.md). Oxy is the seller and receives the whole
 * payment. Prices, switches and the product binding come from the billing
 * catalogue; the selling product grants the credits once an order reads
 * `fulfilled`.
 */
import { uuidv7 } from '@oxy.so/db';
import type { Peable } from '@peable.to/sdk';
import { and, asc, eq, gt, isNull, or } from '@oxy.so/db/drizzle';
import { type BillingNamespace, assertBillingDatabaseNamespace } from '../config/billingNamespace';
import { isEuVatCountry } from '../config/euVatArea';
import { isUkVatCountry } from '../config/ukVatArea';
import { type DatabaseOrTransaction, getDb } from '../config/postgres';
import { applications } from '../db/schema/applications';
import { creditPackCheckoutIntents as intents } from '../db/schema/creditPackCheckoutIntents';
import { users } from '../db/schema/users';
import {
  CUSTOM_CREDIT_PACK_ID,
  type CreditPackCheckoutRequest,
  type CreditPackProduct,
  type CreditPackPublication,
  customCreditAmountMinorUnits,
} from '../schemas/creditPacks.schemas';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { ensurePeableBillingCustomer } from './peableBillingCustomer.service';
import { assertPeableBillingMerchant } from './peableBillingWorkload.service';
import {
  MINIMUM_CREATE_WINDOW_SECONDS,
  SESSION_WINDOW_SECONDS,
  type CheckoutSession,
  assertOneTimeSession,
  expireOpenSession,
  findSessionByReference,
  hostedCheckoutUrl,
  lockPersonalBillingAccount,
  readSessionSettlement,
} from './peableOneTimeOrder.service';
import { peableReference } from './peablePersonalBilling.service';
import { productAccessNotConfigured } from './productAccessPersistence.service';
import {
  type ProductBillingCatalogue,
  loadProductBillingCatalogue,
} from './productBillingCatalogue.service';

const INTENT_PREFIX = 'credit_pack_';
const LABEL = 'credit pack';

type Intent = typeof intents.$inferSelect;
type ClosedReason = NonNullable<Intent['closedReason']>;

export interface CreditPackRuntimeConfiguration {
  merchantId: string;
  applicationId: string;
  namespace: BillingNamespace;
  purchasesEnabled: boolean;
  eventsEnabled: boolean;
  recoveryEnabled: boolean;
}

function checkoutUnavailable() {
  return new ApiError(503, 'Credit purchases are unavailable', 'PURCHASES_UNAVAILABLE');
}

/** The catalogue's product must name an active application and its owner. */
async function assertRegisteredSeller(
  db: DatabaseOrTransaction,
  catalogue: ProductBillingCatalogue,
  productId: string,
): Promise<void> {
  const product = catalogue.products.find((value) => value.id === productId);
  if (!product) throw productAccessNotConfigured();
  const [row] = await db
    .select({
      status: applications.status,
      ownerAccountId: applications.ownerAccountId,
      ownerStatus: users.accountStatus,
    })
    .from(applications)
    .innerJoin(users, eq(applications.ownerAccountId, users.id))
    .where(eq(applications.id, product.applicationId));
  if (
    row?.status !== 'active' ||
    row.ownerStatus !== 'active' ||
    row.ownerAccountId !== product.ownerAccountId
  )
    throw productAccessNotConfigured();
}

/** What a client may be shown. Packs stay listed while purchases are off. */
export function creditPackPublication(
  productId: string,
  entry: CreditPackProduct | undefined,
  sellable: boolean,
): CreditPackPublication {
  const purchase = entry?.purchasesEnabled && sellable ? 'available' : 'unavailable';
  return {
    schemaVersion: 1,
    productId,
    purchase,
    euPurchase:
      purchase === 'available' && entry?.euConsumerChargesEnabled ? 'available' : 'unavailable',
    currency: 'EUR',
    taxTreatment: 'inclusive',
    termsVersion: entry?.termsVersion ?? null,
    packs: entry?.packs ?? [],
    customAmount: entry?.customAmount ?? null,
  };
}

function result(intent: Intent, checkoutUrl?: string) {
  return {
    state: intent.state,
    ...(intent.closedReason ? { closedReason: intent.closedReason } : {}),
    intentId: intent.id,
    operationKey: intent.operationKey,
    accountId: intent.accountId,
    productId: intent.productId,
    packId: intent.packId,
    packVersion: intent.packVersion,
    credits: intent.credits,
    amountMinorUnits: intent.amountMinorUnits,
    currency: intent.currency,
    ...(intent.paidAt ? { paidAt: intent.paidAt.toISOString() } : {}),
    ...(intent.state === 'pending' && checkoutUrl ? { checkoutUrl } : {}),
  };
}

/** The order the payer reviewed, priced from the current catalogue. */
function quote(entry: CreditPackProduct, request: CreditPackCheckoutRequest) {
  if (request.packId === CUSTOM_CREDIT_PACK_ID) {
    const custom = entry.customAmount;
    if (!custom || request.packVersion !== custom.version)
      throw new ApiError(409, 'Credit offer changed', 'CHECKOUT_REVIEW_CHANGED');
    if (request.credits < custom.minCredits || request.credits > custom.maxCredits)
      throw new ApiError(422, 'Credit amount outside bounds', 'INVALID_CREDIT_AMOUNT');
    return {
      credits: request.credits,
      amountMinorUnits: customCreditAmountMinorUnits(custom, request.credits),
    };
  }
  const pack = entry.packs.find(
    (value) => value.packId === request.packId && value.version === request.packVersion,
  );
  if (!pack || pack.credits !== request.credits)
    throw new ApiError(409, 'Credit offer changed', 'CHECKOUT_REVIEW_CHANGED');
  return { credits: pack.credits, amountMinorUnits: pack.amountMinorUnits };
}

function itemName(credits: number) {
  return `${credits.toLocaleString('en-US')} credits`;
}

export function createCreditPackCheckout(
  client: Peable,
  configuration: CreditPackRuntimeConfiguration,
  clock: () => Date = () => new Date(),
  loadCatalogue: () => Promise<ProductBillingCatalogue> = loadProductBillingCatalogue,
) {
  const { namespace, merchantId, applicationId } = configuration;
  const runtimeSellable = () =>
    configuration.purchasesEnabled && configuration.eventsEnabled && configuration.recoveryEnabled;
  let recoveryCursor: string | undefined;

  async function catalogueEntry(productId: string) {
    const catalogue = await loadCatalogue();
    return {
      catalogue,
      entry: catalogue.creditPacks.find((value) => value.productId === productId),
    };
  }

  /** The product's current entry, only while a new payment may be taken for it. */
  async function saleEntry(productId: string) {
    const { catalogue, entry } = await catalogueEntry(productId);
    if (!entry?.purchasesEnabled || !runtimeSellable()) return undefined;
    await assertRegisteredSeller(getDb(), catalogue, productId);
    return entry;
  }

  function assertBinding(intent: Intent) {
    if (
      intent.merchantId !== merchantId ||
      intent.applicationId !== applicationId ||
      intent.mode !== namespace.mode ||
      intent.environment !== namespace.environment
    )
      throw new Error('Peable credit pack merchant binding differs');
  }

  async function findOperation(accountId: string, productId: string, key: string) {
    const [intent] = await getDb()
      .select()
      .from(intents)
      .where(
        and(
          eq(intents.accountId, accountId),
          eq(intents.productId, productId),
          eq(intents.operationKey, key),
        ),
      );
    return intent;
  }

  async function findIntent(id: string) {
    const [intent] = await getDb().select().from(intents).where(eq(intents.id, id));
    return intent;
  }

  /** Return a paid order that may not be sold where it was billed. */
  async function refundBlockedPayment(
    intent: Intent,
    session: CheckoutSession,
  ): Promise<{ closedReason: ClosedReason; refundId: string | null }> {
    const paymentId = peableReference(session.payment_intent);
    if (!paymentId) throw new Error('Peable credit pack settlement is incomplete');
    const payment = await client.paymentIntents.retrieve(paymentId);
    if (
      payment.id !== paymentId ||
      payment.livemode !== (namespace.mode === 'live') ||
      payment.status !== 'succeeded' ||
      peableReference(payment.customer) !== intent.customerId ||
      payment.connected_account !== null
    )
      throw new Error('Peable credit pack payment differs');
    if (payment.rail !== 'card') {
      // Only the receiving wallet can return coins: Treasury settles it by hand.
      logger.error('Credit pack payment needs a manual country refund', { intentId: intent.id });
      return { closedReason: 'country_manual_refund', refundId: null };
    }
    const reference = `oxy-credit-pack-country:${intent.id}`;
    const refund = await client.refunds.create(
      {
        payment_intent: payment.id,
        external_ref: reference,
        amount: String(intent.amountMinorUnits),
        reason: 'requested_by_customer',
      },
      { idempotencyKey: reference },
    );
    if (
      refund.external_ref !== reference ||
      peableReference(refund.payment_intent) !== payment.id ||
      refund.amount !== String(intent.amountMinorUnits) ||
      refund.currency !== intent.currency
    )
      throw new Error('Peable credit pack refund differs');
    if (refund.status !== 'succeeded' && refund.status !== 'pending') {
      logger.error('Credit pack country refund requires review', { intentId: intent.id });
      return { closedReason: 'country_manual_refund', refundId: refund.id };
    }
    return { closedReason: 'country_unavailable', refundId: refund.id };
  }

  async function observe(intent: Intent, session: CheckoutSession, expectedSessionId?: string) {
    assertOneTimeSession(
      { ...intent, reference: `${INTENT_PREFIX}${intent.id}` },
      session,
      LABEL,
      expectedSessionId,
    );
    const settlement = await readSessionSettlement(client, session, LABEL);
    let change: Partial<typeof intents.$inferInsert> = {};
    if (settlement === 'closed') change = { state: 'closed', closedReason: 'unpaid' };
    if (settlement === 'paid') {
      const billingCountry = session.customer_details?.address?.country;
      if (billingCountry && isUkVatCountry(billingCountry)) {
        change = await refundBlockedPayment(intent, session);
        change = { state: 'closed', ...change };
      } else if (intent.euConsumerChargesEnabled) {
        change = { state: 'fulfilled', paidAt: clock() };
      } else {
        if (!billingCountry) throw new Error('Peable credit pack billing country is missing');
        change = isEuVatCountry(billingCountry)
          ? { state: 'closed', ...(await refundBlockedPayment(intent, session)) }
          : { state: 'fulfilled', paidAt: clock() };
      }
    }
    const [updated] = await getDb()
      .update(intents)
      .set({ ...change, providerSessionId: session.id })
      .where(
        and(
          eq(intents.id, intent.id),
          eq(intents.state, 'pending'),
          or(isNull(intents.providerSessionId), eq(intents.providerSessionId, session.id)),
        ),
      )
      .returning();
    const current = updated ?? (await findIntent(intent.id));
    if (!current || current.providerSessionId !== session.id)
      throw new Error('Peable credit pack session changed');
    return current;
  }

  /** Peable holds no session for this order, so nobody can pay it. */
  async function closeWithoutSession(intent: Intent) {
    const [closed] = await getDb()
      .update(intents)
      .set({ state: 'closed', closedReason: 'unpaid' })
      .where(
        and(
          eq(intents.id, intent.id),
          eq(intents.state, 'pending'),
          isNull(intents.providerSessionId),
        ),
      )
      .returning();
    const current = closed ?? (await findIntent(intent.id));
    if (!current) throw new Error('Credit pack intent disappeared');
    return current;
  }

  async function reconcile(initial: Intent, allowCreate: boolean) {
    assertBinding(initial);
    if (initial.state !== 'pending') return result(initial);
    await assertPeableBillingMerchant(client, configuration);
    let intent = initial;
    let customerId = intent.customerId;
    const now = () => Math.floor(clock().getTime() / 1000);
    // Frozen expiry caps the replay period below Peable's 24-hour key lifetime.
    const expiresAt = Math.floor(intent.providerExpiresAt.getTime() / 1000);
    const selling = allowCreate && !!(await saleEntry(intent.productId));
    const canCreate = () => selling && now() + MINIMUM_CREATE_WINDOW_SECONDS < expiresAt;
    if (!customerId && canCreate()) {
      const resolved = await ensurePeableBillingCustomer(client, configuration, intent.accountId);
      const [updated] = await getDb()
        .update(intents)
        .set({ customerId: resolved })
        .where(
          and(eq(intents.id, intent.id), eq(intents.state, 'pending'), isNull(intents.customerId)),
        )
        .returning();
      const current = updated ?? (await findIntent(intent.id));
      if (!current) throw new Error('Credit pack intent disappeared');
      if (current.state !== 'pending') return result(current);
      intent = current;
      customerId = intent.customerId;
    }
    const expiredBeforeLookup = now() >= expiresAt;
    let session = intent.providerSessionId
      ? await client.checkout.sessions.retrieve(intent.providerSessionId)
      : customerId &&
        (await findSessionByReference(client, {
          customerId,
          createdAt: intent.createdAt,
          reference: `${INTENT_PREFIX}${intent.id}`,
          label: LABEL,
        }));
    if (!session && customerId && canCreate()) {
      const created = await client.checkout.sessions.create(
        {
          mode: 'payment',
          contact_collection: 'merchant_account',
          billing_address_collection: 'required',
          customer: customerId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: intent.currency,
                unit_amount: String(intent.amountMinorUnits),
                tax_behavior: 'inclusive',
                product_data: { name: itemName(intent.credits), tax_code: intent.taxCode },
              },
            },
          ],
          automatic_tax: { enabled: true },
          client_reference_id: `${INTENT_PREFIX}${intent.id}`,
          success_url: intent.returnUrl,
          cancel_url: intent.returnUrl,
          expires_at: expiresAt,
          metadata: {
            oxy_product_id: 'gemies_credits',
            oxy_offer_id: intent.packId,
          },
          payment_intent_data: {
            metadata: {
              oxy_product_id: 'gemies_credits',
              oxy_offer_id: intent.packId,
            },
          },
        },
        { idempotencyKey: `credit-pack-checkout:${intent.id}` },
      );
      // A replayed create response can predate settlement.
      session = await client.checkout.sessions.retrieve(created.id);
      if (session.id !== created.id) throw new Error('Peable credit pack session changed');
    }
    if (!session) {
      if (!expiredBeforeLookup) return result(intent);
      return result(await closeWithoutSession(intent));
    }
    const current = await observe(intent, session);
    const url =
      selling && current.state === 'pending' && session.status === 'open' && expiresAt > now()
        ? hostedCheckoutUrl(session, LABEL)
        : undefined;
    return result(current, url);
  }

  return {
    async publication(productId: string) {
      const { catalogue, entry } = await catalogueEntry(productId);
      let sellable = runtimeSellable();
      if (sellable && entry?.purchasesEnabled) {
        try {
          await assertRegisteredSeller(getDb(), catalogue, productId);
        } catch {
          logger.error('Credit pack product is not configured', { productId });
          sellable = false;
        }
      }
      return creditPackPublication(productId, entry, sellable);
    },
    async recover() {
      const pending = await getDb()
        .select()
        .from(intents)
        .where(
          and(
            eq(intents.state, 'pending'),
            eq(intents.merchantId, merchantId),
            eq(intents.applicationId, applicationId),
            eq(intents.mode, namespace.mode),
            eq(intents.environment, namespace.environment),
            recoveryCursor ? gt(intents.id, recoveryCursor) : undefined,
          ),
        )
        .orderBy(asc(intents.id))
        .limit(50);
      if (pending.length) await assertBillingDatabaseNamespace(getDb(), namespace);
      for (const intent of pending) {
        try {
          await reconcile(intent, false);
        } catch {
          logger.warn('Credit pack checkout recovery deferred', { intentId: intent.id });
        }
        recoveryCursor = intent.id;
      }
      if (pending.length < 50) recoveryCursor = undefined;
    },
    /** The account is closing: call off each order it did not pay. One whose
     * payment is already moving stays `pending`. */
    async releaseUnpaid(accountId: string) {
      const pending = await getDb()
        .select()
        .from(intents)
        .where(and(eq(intents.accountId, accountId), eq(intents.state, 'pending')))
        .orderBy(asc(intents.id));
      if (pending.length) await assertBillingDatabaseNamespace(getDb(), namespace);
      for (const intent of pending) {
        // Adopts a session whose response was lost, and records what it settled.
        await reconcile(intent, false);
        const current = await findIntent(intent.id);
        if (current?.state !== 'pending') continue;
        if (!current.providerSessionId) {
          await closeWithoutSession(current);
          continue;
        }
        await expireOpenSession(client, current.providerSessionId);
        await reconcile(current, false);
      }
    },
    async start(accountId: string, productId: string, request: CreditPackCheckoutRequest) {
      await assertBillingDatabaseNamespace(getDb(), namespace);
      // GB blocks at all times, before any intent creation or resumption.
      if (isUkVatCountry(request.country))
        throw new ApiError(
          403,
          'Purchases are unavailable in your country yet',
          'PURCHASES_UNAVAILABLE_IN_COUNTRY',
        );
      const key = request.idempotencyKey;
      let intent = await findOperation(accountId, productId, key);
      if (!intent) {
        const entry = await saleEntry(productId);
        if (!entry) throw checkoutUnavailable();
        if (!entry.euConsumerChargesEnabled && isEuVatCountry(request.country))
          throw new ApiError(
            403,
            'Purchases are unavailable in your country yet',
            'PURCHASES_UNAVAILABLE_IN_COUNTRY',
          );
        const order = quote(entry, request);
        if (
          request.review.termsVersion !== entry.termsVersion ||
          request.review.amountMinorUnits !== order.amountMinorUnits
        )
          throw new ApiError(409, 'Credit checkout review changed', 'CHECKOUT_REVIEW_CHANGED');
        const created = await getDb().transaction(async (tx) => {
          const account = await lockPersonalBillingAccount(tx, accountId);
          if (!account.email)
            throw new ApiError(
              403,
              'A billing contact email is required',
              'BILLING_EMAIL_REQUIRED',
            );
          const now = clock();
          const [row] = await tx
            .insert(intents)
            .values({
              id: uuidv7(),
              accountId,
              productId,
              operationKey: key,
              packId: request.packId,
              packVersion: request.packVersion,
              credits: order.credits,
              amountMinorUnits: order.amountMinorUnits,
              currency: entry.currency,
              declaredCountry: request.country,
              euConsumerChargesEnabled: entry.euConsumerChargesEnabled,
              merchantId,
              applicationId,
              ...namespace,
              returnUrl: entry.returnUrl,
              taxCode: entry.taxCode,
              immediateStartTermsVersion: entry.termsVersion,
              immediateStartAcceptedAt: now,
              createdAt: now,
              providerExpiresAt: new Date(
                (Math.floor(now.getTime() / 1000) + SESSION_WINDOW_SECONDS) * 1000,
              ),
            })
            .onConflictDoNothing({
              target: [intents.accountId, intents.productId, intents.operationKey],
            })
            .returning();
          return row;
        });
        intent = created ?? (await findOperation(accountId, productId, key));
      }
      if (!intent) throw new Error('Credit pack intent disappeared');
      if (
        intent.packId !== request.packId ||
        intent.packVersion !== request.packVersion ||
        intent.credits !== request.credits ||
        intent.amountMinorUnits !== request.review.amountMinorUnits ||
        intent.declaredCountry !== request.country
      )
        throw new ApiError(409, 'Credit checkout terms differ', 'IDEMPOTENCY_CONFLICT');
      if (intent.immediateStartTermsVersion !== request.review.termsVersion)
        throw new ApiError(409, 'Credit checkout review changed', 'CHECKOUT_REVIEW_CHANGED');
      return reconcile(intent, true);
    },
    async status(accountId: string, productId: string, key: string) {
      await assertBillingDatabaseNamespace(getDb(), namespace);
      const intent = await findOperation(accountId, productId, key);
      if (!intent) throw new ApiError(404, 'Credit order not found', 'CHECKOUT_NOT_FOUND');
      return reconcile(intent, false);
    },
    async receive(reference: string, sessionId: string) {
      if (!reference.startsWith(INTENT_PREFIX)) return false;
      const intent = await findIntent(reference.slice(INTENT_PREFIX.length));
      if (!intent) return true;
      assertBinding(intent);
      if (intent.state !== 'pending') return true;
      await assertPeableBillingMerchant(client, configuration);
      const session = await client.checkout.sessions.retrieve(sessionId);
      await observe(intent, session, sessionId);
      return true;
    },
  };
}
