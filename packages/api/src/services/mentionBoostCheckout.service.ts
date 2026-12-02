import { integerCheck, safeNumberCheck, urlCheck } from '@oxy.so/contracts';
import { uuidv7 } from '@oxy.so/db';
import type { Peable } from '@peable.to/sdk';
import { and, asc, eq, gt, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { type BillingNamespace, assertBillingDatabaseNamespace } from '../config/billingNamespace';
import { getDb, type Transaction } from '../config/postgres';
import { mentionBoostCheckoutIntents as intents } from '../db/schema/mentionBoostCheckoutIntents';
import { accountClosureFences } from '../db/schema/accountClosureFences';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import { ApiError } from '../utils/error';
import { ensurePeableBillingCustomer } from './peableBillingCustomer.service';
import { assertPeableBillingMerchant } from './peableBillingWorkload.service';
import { peableReference } from './peablePersonalBilling.service';

const MINIMUM_MINOR_UNITS = 500;
const MAXIMUM_MINOR_UNITS = 50_000;
const SESSION_WINDOW_SECONDS = 23 * 60 * 60;
// Peable requires a new session to have at least 30 minutes remaining.
const MINIMUM_CREATE_WINDOW_SECONDS = 35 * 60;
const INTENT_PREFIX = 'mention_boost_';
const ITEM_NAME = 'Mention Boost top-up';
const termsVersionSchema = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
export const BOOST_WITHDRAWAL_WINDOW_MS = 14 * 86_400_000;

export const boostOperationKey = z.string().regex(/^[A-Za-z0-9_-]{8,160}$/);
export const mentionBoostCheckoutParamsSchema = z
  .object({ operationKey: boostOperationKey })
  .strict();
export const mentionBoostCheckoutRequestSchema = z
  .object({
    postId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
    amount: z
      .number()
      .positive()
      .refine((value) => /^\d+(?:\.\d{1,2})?$/.test(String(value))),
    currency: z.literal('EUR'),
    political: z.literal(false),
    idempotencyKey: boostOperationKey,
    review: z
      .object({
        immediateStart: z.literal(true),
        termsVersion: termsVersionSchema,
        amountMinorUnits: z.number().check(integerCheck()).check(safeNumberCheck()).positive(),
        currency: z.literal('EUR'),
      })
      .strict(),
  })
  .strict();

type CheckoutRequest = z.infer<typeof mentionBoostCheckoutRequestSchema>;

export const mentionBoostConfigurationSchema = z
  .object({
    returnUrl: z
      .string()
      .check(urlCheck())
      .refine((value) => new URL(value).protocol === 'https:'),
    faircoinWithdrawalsApproved: z.literal(true),
    taxCode: z.string().regex(/^txcd_[A-Za-z0-9_]+$/),
    minAmountMinorUnits: z
      .number()
      .check(integerCheck())
      .min(MINIMUM_MINOR_UNITS)
      .max(MAXIMUM_MINOR_UNITS)
      .default(MINIMUM_MINOR_UNITS),
    maxAmountMinorUnits: z
      .number()
      .check(integerCheck())
      .min(MINIMUM_MINOR_UNITS)
      .max(MAXIMUM_MINOR_UNITS)
      .default(MAXIMUM_MINOR_UNITS),
  })
  .strict()
  .refine((value) => value.minAmountMinorUnits <= value.maxAmountMinorUnits);

export interface BoostRuntimeConfiguration {
  merchantId: string;
  applicationId: string;
  namespace: BillingNamespace;
  purchasesEnabled: boolean;
  eventsEnabled: boolean;
  recoveryEnabled: boolean;
  mentionBoost?: z.infer<typeof mentionBoostConfigurationSchema>;
}

export type BoostCheckoutIntent = typeof intents.$inferSelect;
type Intent = BoostCheckoutIntent;
type Session = Awaited<ReturnType<Peable['checkout']['sessions']['retrieve']>>;

function checkoutUnavailable() {
  return new ApiError(503, 'Boost checkout unavailable', 'CHECKOUT_NOT_CONFIGURED');
}

function result(intent: Intent, checkoutUrl?: string) {
  return {
    state: intent.state,
    intentId: intent.id,
    operationKey: intent.operationKey,
    accountId: intent.accountId,
    postId: intent.postId,
    amount: intent.amountMinorUnits / 100,
    currency: intent.currency,
    ...(intent.paidAt
      ? {
          paidAt: intent.paidAt.toISOString(),
          withdrawalDeadline: new Date(
            intent.paidAt.getTime() + BOOST_WITHDRAWAL_WINDOW_MS,
          ).toISOString(),
        }
      : {}),
    ...(intent.state === 'pending' && checkoutUrl ? { checkoutUrl } : {}),
  };
}

export function assertBoostSession(intent: Intent, session: Session, expectedSessionId?: string) {
  if (
    !/^cs_[A-Za-z0-9_]+$/.test(session.id) ||
    (expectedSessionId && session.id !== expectedSessionId) ||
    (intent.providerSessionId && session.id !== intent.providerSessionId) ||
    session.client_reference_id !== `${INTENT_PREFIX}${intent.id}` ||
    session.mode !== 'payment' ||
    session.ui_mode !== 'hosted' ||
    session.livemode !== (intent.mode === 'live') ||
    !intent.customerId ||
    peableReference(session.customer) !== intent.customerId ||
    session.connected_account !== null ||
    session.currency !== intent.currency ||
    session.amount_subtotal !== String(intent.amountMinorUnits) ||
    session.amount_total !== String(intent.amountMinorUnits) ||
    session.expires_at * 1000 !== intent.providerExpiresAt.getTime() ||
    session.automatic_tax.enabled !== true
  )
    throw new Error('Peable Boost session binding differs');
}

function hostedUrl(session: Session) {
  const url = new URL(session.url ?? '');
  if (
    url.origin !== 'https://checkout.peable.to' ||
    url.username ||
    url.password ||
    url.pathname !== `/c/${session.id}` ||
    !new URLSearchParams(url.hash.slice(1)).get('cs')?.startsWith(`${session.id}_secret_`)
  )
    throw new Error('Peable Boost checkout URL differs');
  return url.href;
}

export function createMentionBoostCheckout(
  client: Peable,
  configuration: BoostRuntimeConfiguration,
  clock: () => Date = () => new Date(),
) {
  const { namespace, merchantId, applicationId } = configuration;
  const purchaseConfiguration = () => {
    const version = termsVersionSchema.safeParse(process.env.BILLING_MENTION_BOOST_TERMS_VERSION);
    return process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED === 'true' &&
      configuration.purchasesEnabled &&
      configuration.eventsEnabled &&
      configuration.recoveryEnabled &&
      configuration.mentionBoost &&
      version.success
      ? { ...configuration.mentionBoost, termsVersion: version.data }
      : undefined;
  };
  let recoveryCursor: string | undefined;

  function assertBinding(intent: Intent) {
    if (
      intent.merchantId !== merchantId ||
      intent.applicationId !== applicationId ||
      intent.mode !== namespace.mode ||
      intent.environment !== namespace.environment
    )
      throw new Error('Peable Boost merchant binding differs');
  }

  async function findOperation(accountId: string, key: string) {
    const [intent] = await getDb()
      .select()
      .from(intents)
      .where(and(eq(intents.accountId, accountId), eq(intents.operationKey, key)));
    return intent;
  }

  async function findIntent(id: string) {
    const [intent] = await getDb().select().from(intents).where(eq(intents.id, id));
    return intent;
  }

  async function recoverSession(intent: Intent, customerId: string) {
    // The intent and customer are persisted before the create. Find a session
    // whose response was lost, even after Peable's idempotency cache expires.
    const sessions = client.checkout.sessions.list({
      customer: customerId,
      created: { gte: Math.floor(intent.createdAt.getTime() / 1000) - 60 },
      limit: 100,
    });
    let match: Session | undefined;
    for await (const session of sessions) {
      if (session.client_reference_id !== `${INTENT_PREFIX}${intent.id}`) continue;
      if (match) throw new Error('Peable Boost sessions are ambiguous');
      match = session;
    }
    return match;
  }

  async function observe(intent: Intent, session: Session, expectedSessionId?: string) {
    assertBoostSession(intent, session, expectedSessionId);
    let state: Intent['state'] = 'pending';
    if (session.status === 'complete' && session.payment_status === 'paid') {
      if (session.automatic_tax.status !== 'complete' || !peableReference(session.payment_intent))
        throw new Error('Peable Boost settlement is incomplete');
      state = 'fulfilled';
    } else if (session.status === 'expired') {
      state = 'closed';
    } else if (session.status === 'complete' && session.payment_status === 'unpaid') {
      const paymentId = peableReference(session.payment_intent);
      if (paymentId) {
        const payment = await client.paymentIntents.retrieve(paymentId);
        if (payment.id !== paymentId) throw new Error('Peable Boost payment binding differs');
        if (payment.status === 'canceled') state = 'closed';
      }
    }
    const [updated] = await getDb()
      .update(intents)
      .set({ state, providerSessionId: session.id, paidAt: state === 'fulfilled' ? clock() : null })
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
      throw new Error('Peable Boost session changed');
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
    const canCreate = () =>
      allowCreate && !!purchaseConfiguration() && now() + MINIMUM_CREATE_WINDOW_SECONDS < expiresAt;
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
      if (!current) throw new Error('Boost checkout intent disappeared');
      if (current.state !== 'pending') return result(current);
      intent = current;
      customerId = intent.customerId;
    }
    const expiredBeforeLookup = now() >= expiresAt;
    let session = intent.providerSessionId
      ? await client.checkout.sessions.retrieve(intent.providerSessionId)
      : customerId && (await recoverSession(intent, customerId));
    if (!session && customerId && canCreate()) {
      const created = await client.checkout.sessions.create(
        {
          mode: 'payment',
          contact_collection: 'merchant_account',
          customer: customerId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: intent.currency,
                unit_amount: String(intent.amountMinorUnits),
                tax_behavior: 'inclusive',
                product_data: { name: ITEM_NAME, tax_code: intent.taxCode },
              },
            },
          ],
          automatic_tax: { enabled: true },
          client_reference_id: `${INTENT_PREFIX}${intent.id}`,
          success_url: intent.returnUrl,
          cancel_url: intent.returnUrl,
          expires_at: expiresAt,
        },
        { idempotencyKey: `mention-boost-checkout:${intent.id}` },
      );
      // A replayed create response can predate settlement.
      session = await client.checkout.sessions.retrieve(created.id);
      if (session.id !== created.id) throw new Error('Peable Boost session changed');
    }
    if (!session) {
      if (!expiredBeforeLookup) return result(intent);
      const [closed] = await getDb()
        .update(intents)
        .set({ state: 'closed' })
        .where(
          and(
            eq(intents.id, intent.id),
            eq(intents.state, 'pending'),
            isNull(intents.providerSessionId),
          ),
        )
        .returning();
      const current = closed ?? (await findIntent(intent.id));
      if (!current) throw new Error('Boost checkout intent disappeared');
      return result(current);
    }
    const current = await observe(intent, session);
    const url =
      allowCreate &&
      purchaseConfiguration() &&
      current.state === 'pending' &&
      session.status === 'open' &&
      session.expires_at > now()
        ? hostedUrl(session)
        : undefined;
    return result(current, url);
  }

  return {
    information() {
      const boost = purchaseConfiguration();
      if (!boost) throw checkoutUnavailable();
      return {
        termsVersion: boost.termsVersion,
        currency: 'EUR',
        minAmountMinorUnits: boost.minAmountMinorUnits,
        maxAmountMinorUnits: boost.maxAmountMinorUnits,
      };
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
          logger.warn('Mention Boost checkout recovery deferred', { intentId: intent.id });
        }
        recoveryCursor = intent.id;
      }
      if (pending.length < 50) recoveryCursor = undefined;
    },
    async start(accountId: string, request: CheckoutRequest) {
      await assertBillingDatabaseNamespace(getDb(), namespace);
      const amountMinorUnits = Math.round(request.amount * 100);
      if (request.review.amountMinorUnits !== amountMinorUnits)
        throw new ApiError(409, 'Boost checkout review changed', 'CHECKOUT_REVIEW_CHANGED');
      const key = request.idempotencyKey;
      let intent = await findOperation(accountId, key);
      if (!intent) {
        const boost = purchaseConfiguration();
        if (!boost) throw checkoutUnavailable();
        if (request.review.termsVersion !== boost.termsVersion)
          throw new ApiError(409, 'Boost checkout review changed', 'CHECKOUT_REVIEW_CHANGED');
        if (
          !Number.isSafeInteger(amountMinorUnits) ||
          amountMinorUnits < boost.minAmountMinorUnits ||
          amountMinorUnits > boost.maxAmountMinorUnits
        )
          throw new ApiError(422, 'Boost amount outside configured bounds', 'INVALID_BOOST_AMOUNT');
        const created = await getDb().transaction(async (tx) => {
          const account = await lockBoostBillingAccount(tx, accountId);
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
              operationKey: key,
              accountId,
              postId: request.postId,
              amountMinorUnits,
              currency: request.currency,
              merchantId,
              applicationId,
              ...namespace,
              returnUrl: boost.returnUrl,
              taxCode: boost.taxCode,
              immediateStartTermsVersion: boost.termsVersion,
              immediateStartAcceptedAt: now,
              createdAt: now,
              providerExpiresAt: new Date(
                (Math.floor(now.getTime() / 1000) + SESSION_WINDOW_SECONDS) * 1000,
              ),
            })
            .onConflictDoNothing({ target: [intents.accountId, intents.operationKey] })
            .returning();
          return row;
        });
        intent = created ?? (await findOperation(accountId, key));
      }
      if (!intent) throw new Error('Boost checkout intent disappeared');
      if (
        intent.postId !== request.postId ||
        intent.amountMinorUnits !== amountMinorUnits ||
        intent.currency !== request.currency
      )
        throw new ApiError(409, 'Boost checkout terms differ', 'IDEMPOTENCY_CONFLICT');
      if (intent.immediateStartTermsVersion !== request.review.termsVersion)
        throw new ApiError(409, 'Boost checkout review changed', 'CHECKOUT_REVIEW_CHANGED');
      return reconcile(intent, true);
    },
    async status(accountId: string, key: string) {
      await assertBillingDatabaseNamespace(getDb(), namespace);
      const intent = await findOperation(accountId, key);
      if (!intent) throw new ApiError(404, 'Boost checkout not found', 'CHECKOUT_NOT_FOUND');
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

/** The account-closure fence takes the same row lock before checking holds. */
export async function lockBoostBillingAccount(tx: Transaction, accountId: string) {
  const [account] = await tx
    .select({ kind: users.kind, status: users.accountStatus, email: users.email, type: users.type })
    .from(users)
    .where(eq(users.id, accountId))
    .for('update');
  const [fence] = await tx
    .select()
    .from(accountClosureFences)
    .where(eq(accountClosureFences.accountId, accountId));
  if (
    account?.kind !== 'personal' ||
    account.status !== 'active' ||
    account.type !== 'local' ||
    fence
  )
    throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
  return account;
}
