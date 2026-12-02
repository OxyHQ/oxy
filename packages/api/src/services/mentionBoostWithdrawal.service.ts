import { integerCheck, isoDateTime } from '@oxy.so/contracts';
import type { Peable, TaxTransaction } from '@peable.to/sdk';
import { and, eq, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { assertBillingDatabaseNamespace } from '../config/billingNamespace';
import { getDb } from '../config/postgres';
import { mentionBoostCheckoutIntents as intents } from '../db/schema/mentionBoostCheckoutIntents';
import { mentionBoostWithdrawals as withdrawals } from '../db/schema/mentionBoostWithdrawals';
import { users } from '../db/schema/users';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import {
  BOOST_WITHDRAWAL_WINDOW_MS,
  type BoostCheckoutIntent,
  type BoostRuntimeConfiguration,
  assertBoostSession,
  boostOperationKey,
  lockBoostBillingAccount,
} from './mentionBoostCheckout.service';
import { sendMentionBoostWithdrawalAcknowledgement } from './mentionBoostWithdrawal.mail';
import { assertPeableBillingMerchant } from './peableBillingWorkload.service';
import { peableReference } from './peablePersonalBilling.service';

const RETRY_MS = 60_000;
const MANUAL_RETRY_MS = 3_600_000;
const MICROS_PER_CENT = 10_000;

export const mentionBoostWithdrawalRequestSchema = z
  .object({
    operationKey: boostOperationKey,
    withdrawalId: boostOperationKey,
    undeliveredAmountMicros: z.number().check(integerCheck()).min(1).max(500_000_000),
    requestedAt: z.string().check(isoDateTime()),
  })
  .strict();

type WithdrawalRequest = z.infer<typeof mentionBoostWithdrawalRequestSchema>;
type Withdrawal = typeof withdrawals.$inferSelect;

function withdrawalReference(intentId: string) {
  return `oxy-mention-boost-withdrawal:${intentId}`;
}

/** Treasury records a reversal after the receiving wallet has repaid the
 * payer. The original sale, reversal and gross amount must all match. */
async function readFairCoinReversal(client: Peable, row: Withdrawal, intent: BoostCheckoutIntent) {
  let original: TaxTransaction | undefined;
  let reversal: TaxTransaction | undefined;
  const transactions = client.tax.transactions.list({
    created: { gte: Math.floor(intent.createdAt.getTime() / 1000) - 60 },
    limit: 100,
  });
  for await (const transaction of transactions) {
    if (transaction.rail !== 'faircoin') continue;
    if (transaction.type === 'transaction' && transaction.reference === intent.providerSessionId)
      original = transaction;
    if (transaction.type === 'reversal' && transaction.reference === withdrawalReference(intent.id))
      reversal = transaction;
    if (original && reversal) break;
  }
  if (!original || !reversal) return undefined;
  if (
    reversal.reversal_of !== original.id ||
    original.calculation.currency !== intent.currency ||
    original.calculation.livemode !== (intent.mode === 'live') ||
    original.calculation.amount_total !== String(intent.amountMinorUnits) ||
    reversal.reversal?.amount_total !== String(-row.refundAmountMinorUnits)
  )
    throw new Error('Boost withdrawal tax reversal differs');
  return reversal.id;
}

export function createMentionBoostWithdrawals(
  client: Peable,
  configuration: BoostRuntimeConfiguration,
  clock: () => Date = () => new Date(),
) {
  const { namespace } = configuration;
  const matchesMerchant = and(
    eq(intents.merchantId, configuration.merchantId),
    eq(intents.applicationId, configuration.applicationId),
    eq(intents.mode, namespace.mode),
    eq(intents.environment, namespace.environment),
  );

  async function acknowledge(row: Withdrawal, accountId: string) {
    if (row.acknowledgedAt) return;
    const [account] = await getDb()
      .select({ email: users.email, languages: users.languages })
      .from(users)
      .where(eq(users.id, accountId));
    if (!account?.email) throw new Error('Boost acknowledgement address unavailable');
    await sendMentionBoostWithdrawalAcknowledgement(account.email, account.languages, row);
    await getDb()
      .update(withdrawals)
      .set({ acknowledgedAt: clock() })
      .where(eq(withdrawals.intentId, row.intentId));
  }

  async function settle(row: Withdrawal, intent: BoostCheckoutIntent) {
    if (row.state === 'refunded' || (row.state === 'manual_review' && row.refundId)) return;
    const scope = and(eq(withdrawals.intentId, row.intentId), eq(withdrawals.state, row.state));
    const db = getDb();
    if (row.state === 'manual_review') {
      await assertPeableBillingMerchant(client, configuration);
      const reversalId = await readFairCoinReversal(client, row, intent);
      if (reversalId)
        await db.update(withdrawals).set({ state: 'refunded', refundId: reversalId }).where(scope);
      return;
    }

    if (!row.refundAmountMinorUnits) {
      await db.update(withdrawals).set({ state: 'refunded' }).where(scope);
      return;
    }
    if (!intent.providerSessionId || intent.state !== 'fulfilled')
      throw new Error('Boost withdrawal checkout unavailable');
    await assertPeableBillingMerchant(client, configuration);
    const session = await client.checkout.sessions.retrieve(intent.providerSessionId);
    assertBoostSession(intent, session, intent.providerSessionId);
    const paymentId = peableReference(session.payment_intent);
    if (session.status !== 'complete' || session.payment_status !== 'paid' || !paymentId)
      throw new Error('Boost withdrawal checkout is unpaid');
    const payment = await client.paymentIntents.retrieve(paymentId);
    if (
      payment.id !== paymentId ||
      payment.livemode !== (namespace.mode === 'live') ||
      payment.status !== 'succeeded' ||
      peableReference(payment.customer) !== intent.customerId ||
      payment.connected_account !== null
    )
      throw new Error('Boost withdrawal payment differs');
    if (payment.rail === 'faircoin') {
      // The merchant wallet must return the original coins. The gateway may
      // record the tax reversal once the treasury operator confirms repayment.
      await db.update(withdrawals).set({ state: 'manual_review' }).where(scope);
      logger.warn('Mention Boost withdrawal requires treasury settlement', { intentId: intent.id });
      return;
    }
    if (
      payment.rail !== 'card' ||
      payment.amount_received !== String(intent.amountMinorUnits) ||
      payment.currency !== intent.currency
    )
      throw new Error('Boost withdrawal payment amount differs');
    const externalRef = withdrawalReference(intent.id);
    const refund = row.refundId
      ? await client.refunds.retrieve(row.refundId)
      : await client.refunds.create(
          {
            payment_intent: payment.id,
            external_ref: externalRef,
            amount: String(row.refundAmountMinorUnits),
            reason: 'requested_by_customer',
          },
          { idempotencyKey: externalRef },
        );
    if (
      (row.refundId && refund.id !== row.refundId) ||
      refund.external_ref !== externalRef ||
      refund.livemode !== payment.livemode ||
      peableReference(refund.payment_intent) !== payment.id ||
      refund.amount !== String(row.refundAmountMinorUnits) ||
      refund.currency !== intent.currency
    )
      throw new Error('Boost withdrawal refund differs');
    const state =
      refund.status === 'succeeded'
        ? 'refunded'
        : refund.status === 'pending'
          ? 'pending'
          : 'manual_review';
    await db.update(withdrawals).set({ refundId: refund.id, state }).where(scope);
    if (state === 'manual_review')
      logger.warn('Mention Boost withdrawal refund requires review', { intentId: intent.id });
  }

  return {
    async request(accountId: string, request: WithdrawalRequest) {
      const db = getDb();
      await assertBillingDatabaseNamespace(db, namespace);
      const requestedAt = new Date(request.requestedAt);
      const now = clock();
      const row = await db.transaction(async (tx) => {
        await lockBoostBillingAccount(tx, accountId);
        const [intent] = await tx
          .select()
          .from(intents)
          .where(
            and(
              matchesMerchant,
              eq(intents.accountId, accountId),
              eq(intents.operationKey, request.operationKey),
            ),
          );
        if (!intent?.paidAt || intent.state !== 'fulfilled')
          throw new ApiError(404, 'Withdrawal unavailable', 'WITHDRAWAL_UNAVAILABLE');
        const [existing] = await tx
          .select()
          .from(withdrawals)
          .where(eq(withdrawals.intentId, intent.id));
        if (existing) {
          if (
            existing.withdrawalId !== request.withdrawalId ||
            existing.requestedAt.getTime() !== requestedAt.getTime() ||
            existing.undeliveredAmountMicros !== request.undeliveredAmountMicros
          )
            throw new ApiError(409, 'Boost withdrawal terms differ', 'IDEMPOTENCY_CONFLICT');
          return existing;
        }
        if (
          requestedAt < intent.paidAt ||
          requestedAt > new Date(now.getTime() + RETRY_MS) ||
          requestedAt.getTime() >= intent.paidAt.getTime() + BOOST_WITHDRAWAL_WINDOW_MS ||
          request.undeliveredAmountMicros > intent.amountMinorUnits * MICROS_PER_CENT
        )
          throw new ApiError(404, 'Withdrawal unavailable', 'WITHDRAWAL_UNAVAILABLE');
        const [recorded] = await tx
          .insert(withdrawals)
          .values({
            intentId: intent.id,
            withdrawalId: request.withdrawalId,
            requestedAt,
            undeliveredAmountMicros: request.undeliveredAmountMicros,
            refundAmountMinorUnits: Math.floor(
              (request.undeliveredAmountMicros + MICROS_PER_CENT / 2) / MICROS_PER_CENT,
            ),
            retryAfter: now,
          })
          .returning();
        return recorded;
      });
      return {
        operationKey: request.operationKey,
        withdrawalId: row.withdrawalId,
        requestedAt: row.requestedAt.toISOString(),
        refundAmountMinorUnits: row.refundAmountMinorUnits,
        currency: 'EUR',
        state: row.state,
      };
    },
    async recover() {
      const now = clock();
      const due = and(
        lte(withdrawals.retryAfter, now),
        or(
          isNull(withdrawals.acknowledgedAt),
          eq(withdrawals.state, 'pending'),
          and(eq(withdrawals.state, 'manual_review'), isNull(withdrawals.refundId)),
        ),
      );
      const db = getDb();
      const candidates = await db
        .select({
          intent: intents,
          state: withdrawals.state,
          acknowledgedAt: withdrawals.acknowledgedAt,
        })
        .from(withdrawals)
        .innerJoin(intents, eq(intents.id, withdrawals.intentId))
        .where(and(due, matchesMerchant))
        .orderBy(withdrawals.retryAfter)
        .limit(10);
      if (candidates.length) await assertBillingDatabaseNamespace(db, namespace);
      for (const { intent, state, acknowledgedAt } of candidates) {
        const delay = state === 'manual_review' && acknowledgedAt ? MANUAL_RETRY_MS : RETRY_MS;
        const [claimed] = await db
          .update(withdrawals)
          .set({ retryAfter: new Date(clock().getTime() + delay) })
          .where(and(eq(withdrawals.intentId, intent.id), due))
          .returning();
        if (!claimed) continue;
        const outcomes = await Promise.allSettled([
          acknowledge(claimed, intent.accountId),
          settle(claimed, intent),
        ]);
        if (outcomes.some((outcome) => outcome.status === 'rejected'))
          logger.warn('Mention Boost withdrawal work deferred', { intentId: intent.id });
      }
    },
  };
}
