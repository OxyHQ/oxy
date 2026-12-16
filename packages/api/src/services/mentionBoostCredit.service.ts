import {
  OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS,
  OXY_ONE_BUSINESS_BOOST_EQUIVALENTS,
  MENTION_BUSINESS_BOOST_GRANT_CAPABILITY,
  type MentionBoostCreditBalance,
  type MentionBoostCreditConsumeRequest,
  type MentionBoostCreditReceipt,
  type MentionBoostCreditResolveRequest,
} from '@oxy.so/contracts';
import { uuidv7 } from '@oxy.so/db';
import { and, asc, eq, gt, inArray, lte, min, sql } from '@oxy.so/db/drizzle';
import { getDb, type Transaction } from '../config/postgres';
import { accountMembers } from '../db/schema/accountMembers';
import {
  mentionBoostCreditEquivalents as equivalents,
  mentionBoostCreditEvents as events,
  mentionBoostCreditGrants as grants,
  mentionBoostCreditReceipts as receipts,
} from '../db/schema/mentionBoostCredits';
import { accessOfferSegments } from '../db/schema/productAccess';
import { users } from '../db/schema/users';
import { resolveEffectivePermissions } from '../utils/accountRoles';
import { ApiError } from '../utils/error';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';

/**
 * The Business Mention Boost allowance (Terms of Service, section 25.6.3): grant, balance and debit.
 *
 * Oxy grants; Mention spends. Mention reads the balance, debits it under the checkout
 * key before any card charge, and reports the verified outcome of the card part. Nothing
 * here talks to a payment provider. Money never moves: a debit lowers a grant's
 * `available` and raises `held`, and the same statement set keeps
 * `totalUnits = availableUnits + heldUnits + settledUnits + expiredUnits` (a database check), so no sequence of
 * calls can create or lose allowance.
 *
 * - Eligible: a live member of an organisation who may manage its billing, where the
 *   organisation holds the `mention:business_boost_grant` capability in the access
 *   ledger, i.e. an ACTIVE paid Business subscription. Resolved from Oxy's own records on
 *   every call; nothing the caller names counts.
 * - One grant per subscription and allowance month, issued on first use (`ensureGrant`),
 *   so a retry never grants twice. Months are anchored at the subscription's first paid
 *   segment, so renewals, annual billing and upgrades neither skip nor repeat a month.
 * - The original USD allowance has one balance. Every supported checkout currency
 *   draws down that balance at its fixed equivalent for the allowance month.
 * - A grant expires with its month; unspent balance is moved to `expired` when next
 *   touched. A held debit keeps its original grant: restoring it after the month ended
 *   expires it instead, so it can never fund a later month.
 */

/** The shared Peable billing namespace the access ledger already enforces. */
const MENTION_PRODUCT = MENTION_BUSINESS_BOOST_GRANT_CAPABILITY.productId;
const CAPABILITY_KEY = MENTION_BUSINESS_BOOST_GRANT_CAPABILITY.key;
const MAX_ORGANISATIONS = 25;

type Grant = typeof grants.$inferSelect;
type Receipt = typeof receipts.$inferSelect;
type SpendableGrant = Grant & { equivalentMinorUnits: number; unitsPerMinorUnit: number };

const configuredEquivalents = Object.entries(OXY_ONE_BUSINESS_BOOST_EQUIVALENTS).map(
  ([currency, amountMinorUnits]) => ({ currency, amountMinorUnits }),
);

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  while (right !== BigInt(0)) [left, right] = [right, left % right];
  return left;
}

/** A common integer denominator preserves exact debits from every currency. */
function totalAllowanceUnits() {
  let units = BigInt(1);
  for (const { amountMinorUnits } of configuredEquivalents) {
    if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits <= 0)
      throw new Error('Invalid Business Boost currency equivalent');
    const amount = BigInt(amountMinorUnits);
    units = (units / greatestCommonDivisor(units, amount)) * amount;
  }
  if (units > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('Business Boost currency equivalents exceed the ledger precision');
  return Number(units);
}

const allowanceUnits = totalAllowanceUnits();

export interface BoostCreditDependencies {
  now?: Date;
}

function fail(status: number, code: string): never {
  throw new ApiError(status, code, code);
}

/** Calendar month arithmetic in UTC with end-of-month clamping, keeping the time of day. */
export function addUtcMonths(date: Date, months: number): Date {
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      month,
      Math.min(lastDay, date.getUTCDate()),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

/** The allowance month of an anchored subscription that contains `now`. */
export function allowanceMonth(anchor: Date, now: Date): { start: Date; end: Date } | undefined {
  if (now < anchor) return undefined;
  let k =
    (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    now.getUTCMonth() -
    anchor.getUTCMonth();
  while (k > 0 && addUtcMonths(anchor, k) > now) k--;
  while (addUtcMonths(anchor, k + 1) <= now) k++;
  return { start: addUtcMonths(anchor, k), end: addUtcMonths(anchor, k + 1) };
}

interface ActiveBusinessSubscription {
  organisationId: string;
  subscriptionSourceId: string;
  offerId: string;
  offerVersion: number;
  anchor: Date;
}

/** Organisations whose billing this payer may spend. Direct memberships only. */
async function billingOrganisations(tx: Transaction, payerAccountId: string) {
  const rows = await tx
    .select({
      organisationId: accountMembers.accountId,
      role: accountMembers.role,
      grants: accountMembers.permissionGrants,
      revokes: accountMembers.permissionRevokes,
    })
    .from(accountMembers)
    .innerJoin(users, eq(users.id, accountMembers.accountId))
    .where(
      and(
        eq(accountMembers.memberUserId, payerAccountId),
        eq(accountMembers.status, 'active'),
        eq(users.kind, 'organization'),
        eq(users.accountStatus, 'active'),
      ),
    )
    .orderBy(asc(accountMembers.accountId))
    .limit(MAX_ORGANISATIONS);
  return rows
    .filter((row) =>
      resolveEffectivePermissions(row.role, row.grants, row.revokes).includes('billing:manage'),
    )
    .map((row) => row.organisationId);
}

/** Active Business subscriptions of an organisation, read from the access ledger. */
async function activeSubscriptions(
  tx: Transaction,
  organisationId: string,
  now: Date,
): Promise<ActiveBusinessSubscription[]> {
  let snapshot: Awaited<ReturnType<typeof readSubjectProductGrantSnapshot>>;
  try {
    snapshot = await readSubjectProductGrantSnapshot(organisationId, MENTION_PRODUCT, now, tx);
  } catch (error) {
    // Mention is not registered in the ledger here: nobody holds the capability.
    if (error instanceof ApiError && error.code === 'PRODUCT_ACCESS_NOT_CONFIGURED') return [];
    throw error;
  }
  const granted = new Set(
    snapshot.access.capabilities.find((entry) => entry.key === CAPABILITY_KEY)?.grantIds ?? [],
  );
  const live = snapshot.grants.filter((grant) => granted.has(grant.id) && !grant.revokedAt);
  if (!live.length) return [];
  const segmentIds = [...new Set(live.map((grant) => grant.sourceSegmentId))];
  const segments = await tx
    .select({ id: accessOfferSegments.id, subscriptionId: accessOfferSegments.subscriptionId })
    .from(accessOfferSegments)
    .where(inArray(accessOfferSegments.id, segmentIds));
  const sourceIds = [...new Set(segments.map((segment) => segment.subscriptionId))];
  const anchors = await tx
    .select({
      subscriptionId: accessOfferSegments.subscriptionId,
      anchor: min(accessOfferSegments.periodStart),
    })
    .from(accessOfferSegments)
    .where(inArray(accessOfferSegments.subscriptionId, sourceIds))
    .groupBy(accessOfferSegments.subscriptionId);
  return sourceIds.flatMap((subscriptionSourceId) => {
    const anchor = anchors.find((row) => row.subscriptionId === subscriptionSourceId)?.anchor;
    const owned = segments.filter((segment) => segment.subscriptionId === subscriptionSourceId);
    const grant = live.find((value) =>
      owned.some((segment) => segment.id === value.sourceSegmentId),
    );
    if (!anchor || !grant) return [];
    return [
      {
        organisationId,
        subscriptionSourceId,
        offerId: grant.offerId,
        offerVersion: grant.offerVersion,
        anchor: new Date(anchor),
      },
    ];
  });
}

/** Move whatever a finished month left unspent to `expired`, once, with its event. */
async function expireDueGrants(tx: Transaction, organisationId: string, now: Date) {
  const due = await tx
    .select({ id: grants.id, available: grants.availableUnits })
    .from(grants)
    .where(
      and(
        eq(grants.organisationId, organisationId),
        lte(grants.periodEnd, now),
        gt(grants.availableUnits, 0),
      ),
    )
    .for('update');
  for (const { id, available } of due) {
    await tx
      .update(grants)
      .set({
        expiredUnits: sql`${grants.expiredUnits} + ${available}`,
        availableUnits: sql`${grants.availableUnits} - ${available}`,
      })
      .where(eq(grants.id, id));
    await tx.insert(events).values({
      id: uuidv7(),
      grantId: id,
      kind: 'expired',
      units: available,
      occurredAt: now,
    });
  }
}

async function ensureGrant(
  tx: Transaction,
  subscription: ActiveBusinessSubscription,
  now: Date,
): Promise<Grant | undefined> {
  const month = allowanceMonth(subscription.anchor, now);
  if (!month) return undefined;
  const [created] = await tx
    .insert(grants)
    .values({
      id: uuidv7(),
      organisationId: subscription.organisationId,
      subscriptionSourceId: subscription.subscriptionSourceId,
      offerId: subscription.offerId,
      offerVersion: subscription.offerVersion,
      periodStart: month.start,
      periodEnd: month.end,
      usdAmountMinorUnits: OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS,
      totalUnits: allowanceUnits,
      availableUnits: allowanceUnits,
    })
    .onConflictDoNothing({ target: [grants.subscriptionSourceId, grants.periodStart] })
    .returning();
  if (created) {
    await tx
      .insert(equivalents)
      .values(configuredEquivalents.map((equivalent) => ({ grantId: created.id, ...equivalent })));
    await tx.insert(events).values({
      id: uuidv7(),
      grantId: created.id,
      kind: 'issued',
      units: created.totalUnits,
      occurredAt: now,
    });
    return created;
  }
  const [grant] = await tx
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.subscriptionSourceId, subscription.subscriptionSourceId),
        eq(grants.periodStart, month.start),
      ),
    );
  return grant;
}

/** Issue each eligible subscription's monthly allowance once. */
async function eligibleGrants(tx: Transaction, payerAccountId: string, now: Date) {
  const organisations = await billingOrganisations(tx, payerAccountId);
  const found: Grant[] = [];
  for (const organisationId of organisations) {
    await expireDueGrants(tx, organisationId, now);
    for (const subscription of await activeSubscriptions(tx, organisationId, now)) {
      const grant = await ensureGrant(tx, subscription, now);
      if (grant && grant.periodEnd > now) found.push(grant);
    }
  }
  return found;
}

function projectedBalance(available: number, unitsPerMinorUnit: number) {
  return Number(BigInt(available) / BigInt(unitsPerMinorUnit));
}

/** Rank by spendable balance in the requested currency, then earliest expiry. */
function rank(a: SpendableGrant, b: SpendableGrant) {
  return (
    Number(b.availableUnits >= b.unitsPerMinorUnit) -
      Number(a.availableUnits >= a.unitsPerMinorUnit) ||
    a.periodEnd.getTime() - b.periodEnd.getTime() ||
    a.id.localeCompare(b.id)
  );
}

async function chooseGrant(tx: Transaction, found: Grant[], currency: string) {
  if (!found.length) return undefined;
  const matching = await tx
    .select()
    .from(equivalents)
    .where(
      and(
        eq(equivalents.currency, currency),
        inArray(
          equivalents.grantId,
          found.map((grant) => grant.id),
        ),
      ),
    );
  const valuations = new Map(
    matching.map((equivalent) => [equivalent.grantId, equivalent.amountMinorUnits]),
  );
  const spendable = found.flatMap((grant) => {
    const equivalentMinorUnits = valuations.get(grant.id);
    if (equivalentMinorUnits === undefined) return [];
    const unitsPerMinorUnit = grant.totalUnits / equivalentMinorUnits;
    if (!Number.isSafeInteger(unitsPerMinorUnit) || unitsPerMinorUnit <= 0)
      throw new Error('Invalid frozen Business Boost equivalent');
    return [{ ...grant, equivalentMinorUnits, unitsPerMinorUnit }];
  });
  if (!spendable.length) fail(422, 'BOOST_CREDIT_CURRENCY_UNSUPPORTED');
  return spendable.sort(rank)[0];
}

export function toReceipt(receipt: Receipt): MentionBoostCreditReceipt {
  return {
    consumptionId: receipt.id,
    checkoutKey: receipt.checkoutKey,
    billingPeriodId: receipt.grantId,
    currency: receipt.currency,
    creditAmountMinorUnits: receipt.creditMinorUnits,
    checkoutAmountMinorUnits: receipt.amountMinorUnits - receipt.creditMinorUnits,
    grantUsdAmountMinorUnits: receipt.grantUsdAmountMinorUnits,
    grantEquivalentMinorUnits: receipt.grantEquivalentMinorUnits,
    state: receipt.state,
  };
}

async function findReceipt(tx: Transaction, payerAccountId: string, checkoutKey: string) {
  const [receipt] = await tx
    .select()
    .from(receipts)
    .where(and(eq(receipts.payerAccountId, payerAccountId), eq(receipts.checkoutKey, checkoutKey)));
  return receipt;
}

function replay(receipt: Receipt, request: MentionBoostCreditConsumeRequest) {
  if (
    receipt.requestedPeriodId !== request.billingPeriodId ||
    receipt.amountMinorUnits !== request.amountMinorUnits ||
    receipt.currency !== request.currency
  )
    fail(409, 'IDEMPOTENCY_CONFLICT');
  return toReceipt(receipt);
}

/** The payer's current allowance in the requested checkout currency. */
export async function readBoostCreditBalance(
  payerAccountId: string,
  currency: string,
  deps: BoostCreditDependencies = {},
): Promise<MentionBoostCreditBalance> {
  const now = deps.now ?? new Date();
  return getDb().transaction(async (tx) => {
    const grant = await chooseGrant(tx, await eligibleGrants(tx, payerAccountId, now), currency);
    return grant
      ? {
          remainingAmountMinorUnits: projectedBalance(
            grant.availableUnits,
            grant.unitsPerMinorUnit,
          ),
          currency,
          billingPeriodId: grant.id,
          periodEndsAt: grant.periodEnd.toISOString(),
        }
      : { remainingAmountMinorUnits: 0, currency, billingPeriodId: null, periodEndsAt: null };
  });
}

/**
 * Debit the allowance for one contribution, before any card charge. Idempotent on payer and
 * checkout key: a replay returns the stored receipt, whatever the balance or month is now.
 */
export async function consumeBoostCredit(
  payerAccountId: string,
  request: MentionBoostCreditConsumeRequest,
  deps: BoostCreditDependencies = {},
): Promise<MentionBoostCreditReceipt> {
  const now = deps.now ?? new Date();
  return getDb().transaction(async (tx) => {
    const existing = await findReceipt(tx, payerAccountId, request.checkoutKey);
    if (existing) return replay(existing, request);

    const chosen = await chooseGrant(
      tx,
      await eligibleGrants(tx, payerAccountId, now),
      request.currency,
    );
    if ((chosen?.id ?? null) !== request.billingPeriodId) fail(409, 'BOOST_CREDIT_PERIOD_CHANGED');
    // Row lock: concurrent debits of one grant serialize here, and the balance is re-read under it.
    const [locked] = chosen
      ? await tx.select().from(grants).where(eq(grants.id, chosen.id)).for('update')
      : [undefined];
    const credit =
      locked && chosen
        ? Math.min(
            projectedBalance(locked.availableUnits, chosen.unitsPerMinorUnit),
            request.amountMinorUnits,
          )
        : 0;
    const debitUnits = credit * (chosen?.unitsPerMinorUnit ?? 0);
    const covered = credit === request.amountMinorUnits;
    const state = credit > 0 && !covered ? 'held' : 'settled';
    const [receipt] = await tx
      .insert(receipts)
      .values({
        id: uuidv7(),
        payerAccountId,
        checkoutKey: request.checkoutKey,
        requestedPeriodId: request.billingPeriodId,
        grantId: locked?.id ?? null,
        amountMinorUnits: request.amountMinorUnits,
        currency: request.currency,
        creditMinorUnits: credit,
        creditUnits: debitUnits,
        grantUsdAmountMinorUnits: locked?.usdAmountMinorUnits ?? null,
        grantEquivalentMinorUnits: chosen?.equivalentMinorUnits ?? null,
        state,
        createdAt: now,
        resolvedAt: state === 'held' ? null : now,
      })
      .onConflictDoNothing({ target: [receipts.payerAccountId, receipts.checkoutKey] })
      .returning();
    if (!receipt) {
      // A concurrent identical request won the key; answer from its receipt.
      const winner = await findReceipt(tx, payerAccountId, request.checkoutKey);
      if (!winner) fail(409, 'IDEMPOTENCY_CONFLICT');
      return replay(winner, request);
    }
    if (locked && credit > 0) {
      await tx
        .update(grants)
        .set({
          availableUnits: sql`${grants.availableUnits} - ${debitUnits}`,
          ...(covered
            ? { settledUnits: sql`${grants.settledUnits} + ${debitUnits}` }
            : { heldUnits: sql`${grants.heldUnits} + ${debitUnits}` }),
        })
        .where(eq(grants.id, locked.id));
      const kinds = covered ? (['held', 'settled'] as const) : (['held'] as const);
      await tx.insert(events).values(
        kinds.map((kind) => ({
          id: uuidv7(),
          grantId: locked.id,
          receiptId: receipt.id,
          kind,
          units: debitUnits,
          occurredAt: now,
        })),
      );
    }
    return toReceipt(receipt);
  });
}

/**
 * Record the verified outcome of the card part of a held debit. `paid` makes the debit
 * final. `never_paid` restores it to the grant it came from, and only while it is still
 * held; a settled debit is never restored (a withdrawal or refund cannot reach here).
 * Works for the original payer and key whatever the grant's month or eligibility is now.
 */
export async function resolveBoostCredit(
  payerAccountId: string,
  request: MentionBoostCreditResolveRequest,
  deps: BoostCreditDependencies = {},
): Promise<MentionBoostCreditReceipt> {
  const now = deps.now ?? new Date();
  return getDb().transaction(async (tx) => {
    const [receipt] = await tx
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.payerAccountId, payerAccountId),
          eq(receipts.checkoutKey, request.checkoutKey),
        ),
      )
      .for('update');
    if (!receipt) fail(404, 'BOOST_CREDIT_NOT_FOUND');
    if (receipt.state !== 'held') {
      // Replays agree with what happened; a different outcome is refused.
      if (receipt.state === 'released' && request.outcome === 'never_paid')
        return toReceipt(receipt);
      if (receipt.state === 'settled' && request.outcome === 'paid') return toReceipt(receipt);
      fail(409, receipt.state === 'settled' ? 'BOOST_CREDIT_SETTLED' : 'IDEMPOTENCY_CONFLICT');
    }
    if (!receipt.grantId) fail(409, 'IDEMPOTENCY_CONFLICT');
    const [grant] = await tx
      .select()
      .from(grants)
      .where(eq(grants.id, receipt.grantId))
      .for('update');
    if (!grant) fail(409, 'IDEMPOTENCY_CONFLICT');
    const credit = receipt.creditUnits;
    const ended = grant.periodEnd <= now;
    if (request.outcome === 'paid') {
      await tx
        .update(grants)
        .set({
          heldUnits: sql`${grants.heldUnits} - ${credit}`,
          settledUnits: sql`${grants.settledUnits} + ${credit}`,
        })
        .where(eq(grants.id, grant.id));
    } else {
      await tx
        .update(grants)
        .set({
          heldUnits: sql`${grants.heldUnits} - ${credit}`,
          // The month is over: the restored amount is gone with it, not moved to a later grant.
          ...(ended
            ? { expiredUnits: sql`${grants.expiredUnits} + ${credit}` }
            : { availableUnits: sql`${grants.availableUnits} + ${credit}` }),
        })
        .where(eq(grants.id, grant.id));
    }
    const kind = request.outcome === 'paid' ? 'settled' : 'released';
    await tx.insert(events).values([
      {
        id: uuidv7(),
        grantId: grant.id,
        receiptId: receipt.id,
        kind,
        units: credit,
        occurredAt: now,
      },
      ...(kind === 'released' && ended
        ? [
            {
              id: uuidv7(),
              grantId: grant.id,
              receiptId: receipt.id,
              kind: 'expired' as const,
              units: credit,
              occurredAt: now,
            },
          ]
        : []),
    ]);
    const [resolved] = await tx
      .update(receipts)
      .set({ state: kind, resolvedAt: now })
      .where(and(eq(receipts.id, receipt.id), eq(receipts.state, 'held')))
      .returning();
    return toReceipt(resolved);
  });
}
