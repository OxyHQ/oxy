import { and, eq, inArray, isNull, lte, or, sql } from '@oxy.so/db/drizzle';
import type { Peable } from '@peable.to/sdk';
import {
  standalonePlusOfferIds,
  standalonePlusProduct,
  standalonePlusProductOfOffer,
} from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { assertBillingDatabaseNamespace } from '../config/billingNamespace';
import {
  accessProviderEvents,
  accessProviderPeriods,
  mentionPlusWithdrawals,
  personalPlanCheckoutIntents,
  users,
} from '../db/schema';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { sendMentionPlusWithdrawalAcknowledgement } from './mentionPlusWithdrawal.mail';
import { peableReference } from './peablePersonalBilling.service';
import {
  voidMentionPlusSwitchCredit,
  withMentionPlusSettlement,
} from './peableMentionPlusSwitch.service';
import {
  type PeablePersonalPaidContext,
  readOwnedPeableSubscription,
  readPaidInvoice,
  reconcilePeablePersonalSubscriptionState,
} from './peablePersonalEvidence.service';

const dayMs = 86_400_000;
const windowMs = 14 * dayMs;
const retryMs = 60_000;

type Withdrawal = typeof mentionPlusWithdrawals.$inferSelect;
type Billing = {
  client: Peable;
  contextFor(sourceId: string): Promise<PeablePersonalPaidContext>;
};

/** Charge only for elapsed service, rounded once in the invoice's minor units. */
export function proratedWithdrawalRefund(
  paid: number,
  start: Date,
  end: Date,
  requestedAt: Date,
): number {
  const full = BigInt(end.getTime() - start.getTime());
  if (full <= BigInt(0)) throw new Error('Invalid paid period');
  const elapsed = BigInt(
    Math.max(0, Math.min(Number(full), requestedAt.getTime() - start.getTime())),
  );
  const twiceElapsed = BigInt(2) * elapsed;
  const charge = (BigInt(paid) * twiceElapsed + full) / (BigInt(2) * full);
  return paid - Number(charge);
}

/**
 * What a subscriber gets back on withdrawing within 14 days. Charging for the
 * service already used is allowed only against the express request to start
 * it immediately, stored on the checkout intent; without that record the whole
 * amount paid comes back.
 */
export function withdrawalRefundMinorUnits(
  paid: number,
  immediateStartAcceptedAt: Date | null,
  start: Date,
  end: Date,
  requestedAt: Date,
): number {
  return immediateStartAcceptedAt ? proratedWithdrawalRefund(paid, start, end, requestedAt) : paid;
}

/**
 * The account's first payments for a standalone Plus it bought for itself: every product's
 * (`@oxy.so/contracts` products/plus), or only `productId`'s. One table and one window for all of
 * them (`mention_plus_withdrawals` keeps Allo Plus withdrawals too: its rows name a source, never a
 * product).
 */
function plusOfferIds(productId?: string): string[] {
  if (productId === undefined) return standalonePlusOfferIds();
  const product = standalonePlusProduct(productId);
  return product ? [product.offers.month.offerId, product.offers.year.offerId] : [];
}

async function initialPlusPayments(accountId: string, productId?: string) {
  const offerIds = plusOfferIds(productId);
  if (!offerIds.length) return [];
  const db = getDb();
  const namespace = await assertBillingDatabaseNamespace(db);
  const rows = await db
    .select({
      sourceId: accessProviderPeriods.sourceId,
      invoiceId: accessProviderPeriods.invoiceId,
      periodStart: accessProviderPeriods.periodStart,
      periodEnd: accessProviderPeriods.periodEnd,
      paidAt: sql<string>`${accessProviderEvents.payload}->>'eventCreatedAt'`,
      offerId: personalPlanCheckoutIntents.offerId,
      amount: personalPlanCheckoutIntents.amountMinorUnits,
      immediateStartAcceptedAt: personalPlanCheckoutIntents.immediateStartAcceptedAt,
    })
    .from(personalPlanCheckoutIntents)
    .innerJoin(
      accessProviderPeriods,
      and(
        eq(accessProviderPeriods.sourceId, personalPlanCheckoutIntents.fulfilledSourceId),
        eq(accessProviderPeriods.invoiceId, personalPlanCheckoutIntents.initialInvoiceId),
        eq(accessProviderPeriods.priceId, personalPlanCheckoutIntents.priceId),
        eq(accessProviderPeriods.payerAccountId, accountId),
        eq(accessProviderPeriods.beneficiaryAccountId, accountId),
      ),
    )
    .innerJoin(
      accessProviderEvents,
      and(
        eq(accessProviderEvents.evidenceId, accessProviderPeriods.id),
        eq(accessProviderEvents.provider, accessProviderPeriods.provider),
        eq(accessProviderEvents.providerAccountRef, accessProviderPeriods.providerAccountRef),
        eq(accessProviderEvents.mode, accessProviderPeriods.mode),
        eq(accessProviderEvents.environment, accessProviderPeriods.environment),
        eq(
          accessProviderEvents.eventId,
          sql`'peable-read:' || ${accessProviderPeriods.invoiceId} || ':' || ${accessProviderPeriods.lineId}`,
        ),
      ),
    )
    .where(
      and(
        eq(personalPlanCheckoutIntents.subjectAccountId, accountId),
        eq(personalPlanCheckoutIntents.mode, namespace.mode),
        eq(personalPlanCheckoutIntents.environment, namespace.environment),
        eq(personalPlanCheckoutIntents.priceProvider, 'peable'),
        eq(personalPlanCheckoutIntents.offerKind, 'individual'),
        eq(personalPlanCheckoutIntents.state, 'fulfilled'),
        inArray(personalPlanCheckoutIntents.offerId, offerIds),
      ),
    );
  return rows.map((row) => {
    const serviceStart = Math.max(row.periodStart.getTime(), Date.parse(row.paidAt));
    return { ...row, serviceStart, deadline: serviceStart + windowMs };
  });
}

/** The account's recorded withdrawals and the ones it may still declare, of every standalone Plus or `productId`'s. */
export async function listMentionPlusWithdrawals(
  accountId: string,
  now = new Date(),
  productId?: string,
) {
  await assertBillingDatabaseNamespace(getDb());
  const payments = await initialPlusPayments(accountId, productId);
  const sources = new Set(payments.map((payment) => payment.sourceId));
  const recorded = await getDb()
    .select({
      sourceId: mentionPlusWithdrawals.sourceId,
      requestedAt: mentionPlusWithdrawals.requestedAt,
    })
    .from(mentionPlusWithdrawals)
    .where(eq(mentionPlusWithdrawals.accountId, accountId));
  const result = recorded
    // A product's list holds its own sources only (a recorded row always has its first payment).
    .filter(({ sourceId }) => productId === undefined || sources.has(sourceId))
    .map(({ sourceId, requestedAt }) => ({
      sourceId,
      requestedAt: requestedAt.toISOString() as string | null,
    }));
  const withdrawn = new Set(recorded.map((row) => row.sourceId));
  for (const payment of payments) {
    if (!withdrawn.has(payment.sourceId) && payment.deadline > now.getTime())
      result.push({ sourceId: payment.sourceId, requestedAt: null });
  }
  return result;
}

/** Record a withdrawal from `sourceId`, a standalone Plus of the account's (of `productId` when named). */
export async function requestMentionPlusWithdrawal(
  accountId: string,
  sourceId: string,
  now = new Date(),
  productId?: string,
) {
  const db = getDb();
  await assertBillingDatabaseNamespace(db);
  const owned = and(
    eq(mentionPlusWithdrawals.sourceId, sourceId),
    eq(mentionPlusWithdrawals.accountId, accountId),
  );
  const [existing] = await db.select().from(mentionPlusWithdrawals).where(owned);
  if (existing) return existing;
  const payments = (await initialPlusPayments(accountId, productId)).filter(
    (row) => row.sourceId === sourceId,
  );
  const [payment] = payments;
  if (
    payments.length !== 1 ||
    !Number.isFinite(payment.deadline) ||
    now.getTime() >= payment.deadline
  )
    throw new ApiError(404, 'Withdrawal unavailable', 'WITHDRAWAL_UNAVAILABLE');
  const [recorded] = await db
    .insert(mentionPlusWithdrawals)
    .values({
      sourceId,
      accountId,
      invoiceId: payment.invoiceId,
      requestedAt: now,
      retryAfter: now,
      refundMinorUnits: withdrawalRefundMinorUnits(
        payment.amount,
        payment.immediateStartAcceptedAt,
        new Date(payment.serviceStart),
        payment.periodEnd,
        now,
      ),
    })
    .onConflictDoNothing()
    .returning();
  if (recorded) return recorded;
  const [winner] = await db.select().from(mentionPlusWithdrawals).where(owned);
  if (!winner) throw new Error('Withdrawal ownership differs');
  return winner;
}

async function acknowledge(row: Withdrawal) {
  if (row.acknowledgedAt) return;
  const [account] = await getDb()
    .select({ email: users.email, languages: users.languages })
    .from(users)
    .where(eq(users.id, row.accountId));
  if (!account?.email) throw new Error('Billing acknowledgement address unavailable');
  // The Plus the source is (its first payment's offer): the acknowledgement names it.
  const [intent] = await getDb()
    .select({ offerId: personalPlanCheckoutIntents.offerId })
    .from(personalPlanCheckoutIntents)
    .where(
      and(
        eq(personalPlanCheckoutIntents.fulfilledSourceId, row.sourceId),
        eq(personalPlanCheckoutIntents.subjectAccountId, row.accountId),
      ),
    )
    .limit(1);
  const product = intent && standalonePlusProductOfOffer(intent.offerId);
  if (!product) throw new Error('Withdrawal subscription product unavailable');
  await sendMentionPlusWithdrawalAcknowledgement(
    account.email,
    account.languages,
    row,
    product.displayName,
  );
  await getDb()
    .update(mentionPlusWithdrawals)
    .set({ acknowledgedAt: new Date() })
    .where(eq(mentionPlusWithdrawals.sourceId, row.sourceId));
}

async function settle(row: Withdrawal, { client, contextFor }: Billing, now: Date) {
  if (row.settledAt) return;
  const scope = eq(mentionPlusWithdrawals.sourceId, row.sourceId);
  const context = await contextFor(row.sourceId);
  const product = standalonePlusProductOfOffer(context.offerId);
  if (context.accountId !== row.accountId || context.origin !== 'individual' || !product)
    throw new Error('Withdrawal subscription ownership differs');
  const invoice = await readPaidInvoice(client, context, row.invoiceId, now);
  if (
    'status' in invoice ||
    !invoice.paymentIntentId ||
    row.refundMinorUnits > Number(invoice.amountPaid)
  )
    throw new Error('Withdrawal paid invoice differs');
  const payment = await client.paymentIntents.retrieve(invoice.paymentIntentId);
  if (
    payment.id !== invoice.paymentIntentId ||
    payment.livemode !== (context.mode === 'live') ||
    payment.status !== 'succeeded' ||
    payment.amount_received !== invoice.amountPaid ||
    payment.currency.toUpperCase() !== 'USD' ||
    payment.metadata.invoice !== invoice.invoiceId ||
    peableReference(payment.customer) !== context.customerId
  )
    throw new Error('Withdrawal payment ownership differs');
  await withMentionPlusSettlement(row.sourceId, async (tx) => {
    const [current] = await tx.select().from(mentionPlusWithdrawals).where(scope);
    if (!current || current.settledAt) return;
    let subscription = await readOwnedPeableSubscription(client, context);
    if (subscription.status !== 'canceled') {
      await client.subscriptions.cancel(subscription.id, { invoice_now: false, prorate: false });
      subscription = await readOwnedPeableSubscription(client, context);
    }
    if (subscription.status !== 'canceled') throw new Error('Withdrawal cancellation unconfirmed');
    if (row.refundMinorUnits) {
      // `oxy-mention-plus-withdrawal:<source>` for Mention Plus, as every refund before Allo Plus.
      const externalRef = `oxy-${product.productId}-plus-withdrawal:${row.sourceId}`;
      const refund = current.refundId
        ? await client.refunds.retrieve(current.refundId)
        : await client.refunds.create(
            {
              payment_intent: payment.id,
              external_ref: externalRef,
              amount: String(row.refundMinorUnits),
              reason: 'requested_by_customer',
            },
            { idempotencyKey: externalRef },
          );
      if (
        refund.external_ref !== externalRef ||
        refund.livemode !== payment.livemode ||
        peableReference(refund.payment_intent) !== payment.id ||
        refund.amount !== String(row.refundMinorUnits) ||
        refund.currency.toLowerCase() !== payment.currency.toLowerCase()
      )
        throw new Error('Withdrawal refund differs');
      await tx.update(mentionPlusWithdrawals).set({ refundId: refund.id }).where(scope);
      if (refund.status !== 'succeeded') return;
    }
    await voidMentionPlusSwitchCredit(client, context, row.sourceId, row.invoiceId, tx);
    await tx.update(mentionPlusWithdrawals).set({ settledAt: now }).where(scope);
  });
  await reconcilePeablePersonalSubscriptionState(client, context, row.sourceId);
}

/** Short database lease prevents duplicate workers. Provider refund identity
 * remains stable even if a worker crashes after the provider accepts it. */
export async function processMentionPlusWithdrawals(billing: Billing, now = new Date()) {
  await assertBillingDatabaseNamespace(getDb());
  const pending = and(
    lte(mentionPlusWithdrawals.retryAfter, now),
    or(isNull(mentionPlusWithdrawals.acknowledgedAt), isNull(mentionPlusWithdrawals.settledAt)),
  );
  const db = getDb();
  const candidates = await db
    .select({ sourceId: mentionPlusWithdrawals.sourceId })
    .from(mentionPlusWithdrawals)
    .where(pending)
    .orderBy(mentionPlusWithdrawals.retryAfter)
    .limit(10);
  for (const { sourceId } of candidates) {
    const [claimed] = await db
      .update(mentionPlusWithdrawals)
      .set({ retryAfter: new Date(now.getTime() + retryMs) })
      .where(and(eq(mentionPlusWithdrawals.sourceId, sourceId), pending))
      .returning();
    if (!claimed) continue;
    const outcomes = await Promise.allSettled([
      acknowledge(claimed),
      settle(claimed, billing, now),
    ]);
    if (outcomes.some((outcome) => outcome.status === 'rejected'))
      logger.warn('Plus withdrawal work deferred', { sourceId });
  }
}
