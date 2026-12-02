import { and, asc, eq, gt, or, sql } from 'drizzle-orm';
import { OXY_ONE_APP_SUBSCRIPTIONS } from '@oxy.so/contracts';
import { type DatabaseOrTransaction, getDb, type Transaction } from '../config/postgres';
import { accessProducts, accountClosureFences } from '../db/schema';
import {
  oneCreditAllocations,
  oneCreditOperations,
  oneCreditTopUps,
} from '../db/schema/oneCredits';
import { ConflictError, NotFoundError } from '../utils/error';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';
import { lockSubscriptionCreditAccount } from './subscriptionCreditLedger.service';

const HOLD_MS = 24 * 60 * 60 * 1000;
const tiers = Object.values(OXY_ONE_APP_SUBSCRIPTIONS.alia.tiers)
  .filter((tier) => tier !== null)
  .map((tier) => tier.toLowerCase());

export async function readOneCreditTerms(userId: string, db: DatabaseOrTransaction, now: Date) {
  const products = await db
    .select({ id: accessProducts.id })
    .from(accessProducts)
    .where(or(eq(accessProducts.id, 'oxy_one'), eq(accessProducts.id, 'alia')));
  if (products.length !== 2) return null;

  const one = await readSubjectProductGrantSnapshot(userId, 'oxy_one', now, db);
  const capabilities = one.grants.filter(
    (grant) =>
      grant.origin === 'bundle' &&
      grant.benefit.kind === 'capability' &&
      tiers.includes(grant.benefit.key),
  );
  if (capabilities.length === 0) return null;

  const alia = await readSubjectProductGrantSnapshot(userId, 'alia', now, db);
  const terms = capabilities.flatMap((capability) => {
    const sameSegment = (grant: typeof capability) =>
      grant.sourceSegmentId === capability.sourceSegmentId;
    const monthly = alia.grants.find(
      (grant) =>
        sameSegment(grant) &&
        grant.benefit.kind === 'quota' &&
        grant.benefit.key === 'monthly_credits' &&
        grant.benefit.unit === 'alia_credit',
    );
    const discount = one.grants.find(
      (grant) =>
        sameSegment(grant) &&
        grant.benefit.kind === 'quota' &&
        grant.benefit.key === 'credit_pack_discount' &&
        grant.benefit.unit === 'percent',
    );
    if (
      monthly?.benefit.kind !== 'quota' ||
      discount?.benefit.kind !== 'quota' ||
      monthly.benefit.included < 1 ||
      discount.benefit.included > 100
    )
      return [];
    return [
      {
        grantId: monthly.id,
        offerId: monthly.offerId,
        offerVersion: monthly.offerVersion,
        periodStart: monthly.period.start,
        periodEnd: monthly.period.end,
        included: monthly.benefit.included,
        planId: capability.benefit.key,
        creditPackDiscount: discount.benefit.included,
      },
    ];
  });
  if (terms.length !== 1 || capabilities.length !== 1)
    throw new ConflictError('Oxy One credit terms are incomplete or overlap');
  return terms[0];
}

/** UTC calendar anniversary, clamped for a purchase made on February 29. */
export function oneTopUpExpiration(purchasedAt: Date): Date {
  const expiresAt = new Date(purchasedAt);
  expiresAt.setUTCFullYear(purchasedAt.getUTCFullYear() + 1);
  if (expiresAt.getUTCMonth() !== purchasedAt.getUTCMonth()) expiresAt.setUTCDate(0);
  return expiresAt;
}

export function oneCreditPackPrice(price: number, discount: number): number {
  return Math.round((price * (100 - discount)) / 100);
}

type OperationIdentity = Pick<
  typeof oneCreditOperations.$inferInsert,
  'userId' | 'lane' | 'operationId'
>;
type CreditSource = {
  monthlyGrantId?: string;
  topUpReceiptId?: string;
  remaining: number;
};
type Terms = NonNullable<Awaited<ReturnType<typeof readOneCreditTerms>>>;

function byOperation({ userId, lane, operationId }: OperationIdentity) {
  return and(
    eq(oneCreditOperations.userId, userId),
    eq(oneCreditOperations.lane, lane),
    eq(oneCreditOperations.operationId, operationId),
  );
}

function joinOperation() {
  return and(
    eq(oneCreditAllocations.userId, oneCreditOperations.userId),
    eq(oneCreditAllocations.lane, oneCreditOperations.lane),
    eq(oneCreditAllocations.operationId, oneCreditOperations.operationId),
  );
}

async function readBalances(tx: Transaction, userId: string, terms: Terms | null, now: Date) {
  const packs = await tx
    .select()
    .from(oneCreditTopUps)
    .where(and(eq(oneCreditTopUps.userId, userId), gt(oneCreditTopUps.expiresAt, now)))
    .orderBy(asc(oneCreditTopUps.purchasedAt), asc(oneCreditTopUps.receiptId));
  const usage = await tx
    .select({
      monthlyGrantId: oneCreditAllocations.monthlyGrantId,
      receiptId: oneCreditAllocations.topUpReceiptId,
      reserved: sql<number>`coalesce(sum(case when ${oneCreditOperations.status} = 'held'
      and ${oneCreditOperations.heldUntil} > ${now.toISOString()}::timestamptz
      then ${oneCreditAllocations.credits} else 0 end), 0)::float8`,
      consumed: sql<number>`coalesce(sum(case when ${oneCreditOperations.status} = 'settled'
      then ${oneCreditAllocations.charged} else 0 end), 0)::float8`,
    })
    .from(oneCreditAllocations)
    .innerJoin(oneCreditOperations, joinOperation())
    .leftJoin(oneCreditTopUps, eq(oneCreditAllocations.topUpReceiptId, oneCreditTopUps.receiptId))
    .where(
      and(
        eq(oneCreditAllocations.userId, userId),
        or(
          terms ? eq(oneCreditAllocations.monthlyGrantId, terms.grantId) : undefined,
          gt(oneCreditTopUps.expiresAt, now),
        ),
      ),
    )
    .groupBy(oneCreditAllocations.monthlyGrantId, oneCreditAllocations.topUpReceiptId);
  const bySource = new Map(usage.map((row) => [row.monthlyGrantId ?? row.receiptId, row]));
  const monthly = terms ? bySource.get(terms.grantId) : undefined;
  const reserved = monthly?.reserved ?? 0;
  const consumed = monthly?.consumed ?? 0;
  const sources: CreditSource[] = terms
    ? [{ monthlyGrantId: terms.grantId, remaining: terms.included - reserved - consumed }]
    : [];
  const topUpSources = packs.map((pack) => {
    const row = bySource.get(pack.receiptId);
    return {
      topUpReceiptId: pack.receiptId,
      remaining: pack.credits - (row?.reserved ?? 0) - (row?.consumed ?? 0),
    };
  });
  sources.push(...topUpSources);
  if (sources.some(({ remaining }) => !Number.isSafeInteger(remaining) || remaining < 0))
    throw new Error('Oxy One credit allocations exceed their source');
  return {
    sources,
    productAllowance: terms
      ? {
          source: 'oxy_one' as const,
          ...terms,
          reserved,
          consumed,
          remaining: terms.included - reserved - consumed,
        }
      : null,
    topUpCredits: topUpSources.reduce((sum, pack) => sum + pack.remaining, 0),
  };
}

async function lockOpenAccount(tx: Transaction, userId: string) {
  const { account } = await lockSubscriptionCreditAccount(tx, userId);
  const [closure] = await tx
    .select({ id: accountClosureFences.accountId })
    .from(accountClosureFences)
    .where(eq(accountClosureFences.accountId, userId));
  if (account?.status !== 'active' || closure)
    throw new NotFoundError('Credit account is unavailable');
}

export async function readOneCreditBalance(userId: string) {
  return getDb().transaction(async (tx) => {
    await lockOpenAccount(tx, userId);
    const now = new Date();
    const terms = await readOneCreditTerms(userId, tx, now);
    const { productAllowance, topUpCredits } = await readBalances(tx, userId, terms, now);
    if (!productAllowance) return { productAllowance: null, topUpCredits };
    const { grantId: _grantId, ...allowance } = productAllowance;
    return { productAllowance: allowance, topUpCredits };
  });
}

function allocate(sources: CreditSource[], amount: number) {
  const allocations: Array<Omit<CreditSource, 'remaining'> & { credits: number }> = [];
  let remaining = amount;
  for (const { remaining: available, ...source } of sources) {
    const credits = Math.min(available, remaining);
    if (credits > 0) allocations.push({ ...source, credits });
    remaining -= credits;
    if (remaining === 0) break;
  }
  return { allocations, remaining };
}

function checkCredits(amount: number, minimum: number) {
  if (!Number.isSafeInteger(amount) || amount < minimum)
    throw new ConflictError('Invalid credit count');
}

export async function reserveOneCredits(
  identity: OperationIdentity,
  amount: number,
  clock?: () => Date,
) {
  checkCredits(amount, 1);
  return getDb().transaction(async (tx) => {
    await lockOpenAccount(tx, identity.userId);
    const now = clock?.() ?? new Date();
    const [existing] = await tx.select().from(oneCreditOperations).where(byOperation(identity));
    if (existing) {
      if (existing.reserved !== amount)
        throw new ConflictError('Conflicting credit reservation replay');
      if (existing.status !== 'held' || existing.heldUntil <= now)
        throw new ConflictError('Credit reservation is already closed');
      return 'reserved' as const;
    }
    const terms = await readOneCreditTerms(identity.userId, tx, now);
    const { sources } = await readBalances(tx, identity.userId, terms, now);
    if (sources.length === 0) return 'unavailable' as const;
    const { allocations, remaining } = allocate(sources, amount);
    if (remaining > 0) return 'insufficient' as const;
    await tx.insert(oneCreditOperations).values({
      ...identity,
      monthlyGrantId: terms?.grantId,
      reserved: amount,
      heldUntil: new Date(+now + HOLD_MS),
      status: 'held',
    });
    await tx
      .insert(oneCreditAllocations)
      .values(
        allocations.map((allocation, position) => ({ ...identity, ...allocation, position })),
      );
    return 'reserved' as const;
  });
}

export async function settleOneCredits(
  identity: OperationIdentity,
  amount: number,
  clock?: () => Date,
) {
  checkCredits(amount, 0);
  return getDb().transaction(async (tx) => {
    await lockSubscriptionCreditAccount(tx, identity.userId);
    const now = clock?.() ?? new Date();
    const [operation] = await tx.select().from(oneCreditOperations).where(byOperation(identity));
    if (!operation) throw new NotFoundError('Credit reservation is unavailable');
    if (operation.status !== 'held') {
      if (operation.requestedCharge !== amount)
        throw new ConflictError('Conflicting credit settlement replay');
      return operation.charged ?? 0;
    }
    if (amount > 0 && operation.heldUntil <= now)
      throw new ConflictError('Credit reservation has expired');

    const held = await tx
      .select()
      .from(oneCreditAllocations)
      .where(
        and(
          eq(oneCreditAllocations.userId, identity.userId),
          eq(oneCreditAllocations.lane, identity.lane),
          eq(oneCreditAllocations.operationId, identity.operationId),
        ),
      )
      .orderBy(asc(oneCreditAllocations.position));
    let remaining = amount;
    for (const row of held) {
      const charged = Math.min(row.credits, remaining);
      if (charged > 0) {
        await tx
          .update(oneCreditAllocations)
          .set({ charged })
          .where(
            and(
              eq(oneCreditAllocations.userId, identity.userId),
              eq(oneCreditAllocations.lane, identity.lane),
              eq(oneCreditAllocations.operationId, identity.operationId),
              eq(oneCreditAllocations.position, row.position),
            ),
          );
      }
      remaining -= charged;
    }
    if (remaining > 0) {
      const terms = await readOneCreditTerms(identity.userId, tx, now);
      const { sources } = await readBalances(
        tx,
        identity.userId,
        terms && terms.grantId === operation.monthlyGrantId ? terms : null,
        now,
      );
      const extra = allocate(sources, remaining);
      if (extra.allocations.length) {
        await tx.insert(oneCreditAllocations).values(
          extra.allocations.map((allocation, index) => ({
            ...identity,
            ...allocation,
            position: held.length + index,
            charged: allocation.credits,
          })),
        );
      }
      remaining = extra.remaining;
    }
    const charged = amount - remaining;
    await tx
      .update(oneCreditOperations)
      .set({
        status: amount === 0 ? 'refunded' : 'settled',
        requestedCharge: amount,
        charged,
      })
      .where(byOperation(identity));
    return charged;
  });
}
