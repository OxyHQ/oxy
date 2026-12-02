import {
  businessBoostGrantMinorUnits,
  MENTION_BUSINESS_BOOST_GRANT_CAPABILITY,
  type MentionBoostCreditBalance,
  type MentionBoostCreditConsumeRequest,
  type MentionBoostCreditReceipt,
  type MentionBoostCreditResolveRequest,
} from '@oxy.so/contracts';
import { uuidv7 } from '@oxy.so/db';
import { and, asc, desc, eq, gt, inArray, lte, min, sql } from 'drizzle-orm';
import { getDb, type Transaction } from '../config/postgres';
import { accountMembers } from '../db/schema/accountMembers';
import {
  mentionBoostCreditEvents as events,
  mentionBoostCreditGrants as grants,
  mentionBoostCreditReceipts as receipts,
} from '../db/schema/mentionBoostCredits';
import { accessOfferSegments } from '../db/schema/productAccess';
import { accessProviderPeriods } from '../db/schema/productProviderEvidence';
import { users } from '../db/schema/users';
import { resolveEffectivePermissions } from '../utils/accountRoles';
import { ApiError } from '../utils/error';
import {
  loadProductBillingCatalogue,
  type ProductBillingCatalogue,
} from './productBillingCatalogue.service';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';

/**
 * The Business Mention Boost allowance (Annex D6.3): grant, balance and debit.
 *
 * Oxy grants; Mention spends. Mention reads the balance, debits it under the checkout
 * key before any card charge, and reports the verified outcome of the card part. Nothing
 * here talks to a payment provider. Money never moves: a debit lowers a grant's
 * `available` and raises `held`, and the same statement set keeps
 * `amount = available + held + settled + expired` (a database check), so no sequence of
 * calls can create or lose allowance.
 *
 * - Eligible: a live member of an organisation who may manage its billing, where the
 *   organisation holds the `mention:business_boost_grant` capability in the access
 *   ledger, i.e. an ACTIVE paid Business subscription. Resolved from Oxy's own records on
 *   every call; nothing the caller names counts.
 * - One grant per subscription and allowance month, issued on first use (`ensureGrant`),
 *   so a retry never grants twice. Months are anchored at the subscription's first paid
 *   segment, so renewals, annual billing and upgrades neither skip nor repeat a month.
 * - The amount is the fixed equivalent for the subscription's settlement currency
 *   (`businessBoostGrantMinorUnits`); no exchange rate is read, ever.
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

export interface BoostCreditDependencies {
  catalogue?: ProductBillingCatalogue;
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
  segmentIds: string[];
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
        segmentIds: owned.map((segment) => segment.id),
        anchor: new Date(anchor),
      },
    ];
  });
}

/**
 * The currency the subscription settles in: the catalogue price its latest paid line used,
 * else the offer's only price. Ambiguity or no price is an explicit refusal, never a guess.
 */
async function settlementCurrency(
  tx: Transaction,
  subscription: ActiveBusinessSubscription,
  catalogue: ProductBillingCatalogue,
): Promise<string | undefined> {
  const bindings = catalogue.prices.filter(
    (price) =>
      price.offerId === subscription.offerId &&
      price.offerVersion === subscription.offerVersion &&
      price.provider === 'peable',
  );
  const [paid] = await tx
    .select({ priceId: accessProviderPeriods.priceId })
    .from(accessProviderPeriods)
    .where(inArray(accessProviderPeriods.segmentId, subscription.segmentIds))
    .orderBy(desc(accessProviderPeriods.periodEnd))
    .limit(1);
  const matches = paid ? bindings.filter((price) => price.priceId === paid.priceId) : bindings;
  const currencies = new Set(matches.map((price) => price.currency.toUpperCase()));
  return currencies.size === 1 ? [...currencies][0] : undefined;
}

/** Move whatever a finished month left unspent to `expired`, once, with its event. */
async function expireDueGrants(tx: Transaction, organisationId: string, now: Date) {
  const due = await tx
    .select({ id: grants.id, available: grants.availableMinorUnits })
    .from(grants)
    .where(
      and(
        eq(grants.organisationId, organisationId),
        lte(grants.periodEnd, now),
        gt(grants.availableMinorUnits, 0),
      ),
    )
    .for('update');
  for (const { id, available } of due) {
    await tx
      .update(grants)
      .set({
        expiredMinorUnits: sql`${grants.expiredMinorUnits} + ${available}`,
        availableMinorUnits: sql`${grants.availableMinorUnits} - ${available}`,
      })
      .where(eq(grants.id, id));
    await tx.insert(events).values({
      id: uuidv7(),
      grantId: id,
      kind: 'expired',
      amountMinorUnits: available,
      occurredAt: now,
    });
  }
}

async function ensureGrant(
  tx: Transaction,
  subscription: ActiveBusinessSubscription,
  currency: string,
  amount: number,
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
      currency,
      amountMinorUnits: amount,
      availableMinorUnits: amount,
    })
    .onConflictDoNothing({ target: [grants.subscriptionSourceId, grants.periodStart] })
    .returning();
  if (created)
    await tx.insert(events).values({
      id: uuidv7(),
      grantId: created.id,
      kind: 'issued',
      amountMinorUnits: amount,
      occurredAt: now,
    });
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

/**
 * The grant a payer may spend now, issued if this is the first use of the month. `undefined`
 * is "not eligible". An eligible subscription with no settlement currency or no approved
 * equivalent is a refusal, never a quiet zero.
 */
async function eligibleGrants(
  tx: Transaction,
  payerAccountId: string,
  deps: BoostCreditDependencies,
  now: Date,
): Promise<Grant[]> {
  const organisations = await billingOrganisations(tx, payerAccountId);
  const found: Grant[] = [];
  let catalogue = deps.catalogue;
  for (const organisationId of organisations) {
    await expireDueGrants(tx, organisationId, now);
    for (const subscription of await activeSubscriptions(tx, organisationId, now)) {
      catalogue ??= await loadProductBillingCatalogue();
      const currency = await settlementCurrency(tx, subscription, catalogue);
      const amount = currency ? businessBoostGrantMinorUnits(currency) : undefined;
      if (!currency || amount === undefined) fail(409, 'BOOST_CREDIT_CURRENCY_MISMATCH');
      const grant = await ensureGrant(tx, subscription, currency, amount, now);
      if (grant && grant.periodEnd > now) found.push(grant);
    }
  }
  return found;
}

/** Spend what expires first; an empty grant ranks last. Stable by id. */
function rank(a: Grant, b: Grant) {
  return (
    Number(b.availableMinorUnits > 0) - Number(a.availableMinorUnits > 0) ||
    a.periodEnd.getTime() - b.periodEnd.getTime() ||
    a.id.localeCompare(b.id)
  );
}

function chooseGrant(found: Grant[], currency: string): Grant | undefined {
  if (!found.length) return undefined;
  const matching = found.filter((grant) => grant.currency === currency);
  if (!matching.length) fail(409, 'BOOST_CREDIT_CURRENCY_MISMATCH');
  return matching.sort(rank)[0];
}

export function toReceipt(receipt: Receipt): MentionBoostCreditReceipt {
  return {
    consumptionId: receipt.id,
    checkoutKey: receipt.checkoutKey,
    billingPeriodId: receipt.grantId,
    currency: receipt.currency,
    creditAmountMinorUnits: receipt.creditMinorUnits,
    checkoutAmountMinorUnits: receipt.amountMinorUnits - receipt.creditMinorUnits,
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
    const grant = chooseGrant(await eligibleGrants(tx, payerAccountId, deps, now), currency);
    return grant
      ? {
          remainingAmountMinorUnits: grant.availableMinorUnits,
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

    const chosen = chooseGrant(
      await eligibleGrants(tx, payerAccountId, deps, now),
      request.currency,
    );
    if ((chosen?.id ?? null) !== request.billingPeriodId) fail(409, 'BOOST_CREDIT_PERIOD_CHANGED');
    // Row lock: concurrent debits of one grant serialize here, and the balance is re-read under it.
    const [locked] = chosen
      ? await tx.select().from(grants).where(eq(grants.id, chosen.id)).for('update')
      : [undefined];
    const credit = locked ? Math.min(locked.availableMinorUnits, request.amountMinorUnits) : 0;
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
          availableMinorUnits: sql`${grants.availableMinorUnits} - ${credit}`,
          ...(covered
            ? { settledMinorUnits: sql`${grants.settledMinorUnits} + ${credit}` }
            : { heldMinorUnits: sql`${grants.heldMinorUnits} + ${credit}` }),
        })
        .where(eq(grants.id, locked.id));
      const kinds = covered ? (['held', 'settled'] as const) : (['held'] as const);
      await tx.insert(events).values(
        kinds.map((kind) => ({
          id: uuidv7(),
          grantId: locked.id,
          receiptId: receipt.id,
          kind,
          amountMinorUnits: credit,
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
  deps: Pick<BoostCreditDependencies, 'now'> = {},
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
    const credit = receipt.creditMinorUnits;
    const ended = grant.periodEnd <= now;
    if (request.outcome === 'paid') {
      await tx
        .update(grants)
        .set({
          heldMinorUnits: sql`${grants.heldMinorUnits} - ${credit}`,
          settledMinorUnits: sql`${grants.settledMinorUnits} + ${credit}`,
        })
        .where(eq(grants.id, grant.id));
    } else {
      await tx
        .update(grants)
        .set({
          heldMinorUnits: sql`${grants.heldMinorUnits} - ${credit}`,
          // The month is over: the restored amount is gone with it, not moved to a later grant.
          ...(ended
            ? { expiredMinorUnits: sql`${grants.expiredMinorUnits} + ${credit}` }
            : { availableMinorUnits: sql`${grants.availableMinorUnits} + ${credit}` }),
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
        amountMinorUnits: credit,
        occurredAt: now,
      },
      ...(kind === 'released' && ended
        ? [
            {
              id: uuidv7(),
              grantId: grant.id,
              receiptId: receipt.id,
              kind: 'expired' as const,
              amountMinorUnits: credit,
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
