/**
 * The vouch-responsibility cascade.
 *
 * When a person is proven fake by a FIRM fact (a failed personhood audit, or a
 * reversed personhood award; never an unresolved report), everyone who staked a
 * signed vouch on them loses reputation, and so do the people who vouched for
 * those people, further attenuated by distance:
 *
 *     penalty = stake x 0.5^(depth - 1),  depth 1..3,  never more than the stake
 *
 * ## What forms the graph
 *
 * Only `personhood_vouches`: signed, staked, consented. List endorsements never
 * carry responsibility. A vouch counts if it was live AT THE OFFENCE: created
 * before it and either still active or ended after it, so withdrawing once the
 * subject is exposed exempts nobody.
 *
 * ## Exactly once per (decision, person)
 *
 * Each penalty row carries `caused_by` (the decision: the reversed personhood
 * transaction, or the audit's validation request) and `depth`. A partial unique
 * index on `(caused_by, user_id)` makes a second row impossible, so a retry, a
 * diamond (two paths to one person) or a cycle cannot double-charge. The graph
 * walk keeps, per person, the STRONGEST penalty over every edge it saw; a person
 * is expanded once, at their shallowest depth.
 *
 * ## Bounded
 *
 * One indexed query per level (`subject_user_id IN (frontier)`), at most
 * {@link VOUCH_CASCADE_MAX_FANOUT} vouchers followed per person (highest stake
 * first), at most {@link VOUCH_CASCADE_MAX_NODES} people per decision, and no
 * person loses more than {@link VOUCH_CASCADE_WINDOW_CAP} points to cascades in
 * {@link VOUCH_CASCADE_WINDOW_MS}. Rows are written in one transaction with one
 * balance recalculation per person.
 *
 * ## Reversible
 *
 * {@link reverseVouchCascade} appends a compensating row per penalty (the ledger
 * stays append-only) and is what `reputationService.afterReversal` runs when a
 * cascade row is overturned. The vouch edges the cascade marked `slashed` stay
 * `slashed`: restoring a staked signature is the voucher's decision, not ours.
 *
 * ## Privacy
 *
 * A penalty row is readable by its owner alone. It names the decision's
 * reference and the depth, never the proven-fake person or the chain between
 * them; its `reason` says what happened and how to appeal.
 */

import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { getDb } from '../../config/postgres';
import { personhoodVouches } from '../../db/schema/personhoodVouches';
import { reputationTransactions } from '../../db/schema/reputationTransactions';
import { reputationService, type ReviewInput } from '../reputation.service';
import { findReputationRule } from '../reputationRules';
import { logBackgroundFailure } from '../../utils/databaseReadOnly';
import {
  VOUCH_CASCADE_MAX_DEPTH,
  VOUCH_CASCADE_MAX_FANOUT,
  VOUCH_CASCADE_MAX_NODES,
  VOUCH_CASCADE_SLASHED_ACTION,
  VOUCH_CASCADE_WINDOW_CAP,
  VOUCH_CASCADE_WINDOW_MS,
  vouchCascadePenalty,
} from '../../utils/reputation.constants';
import { logger } from '../../utils/logger';

export interface VouchCascadeEvent {
  /** The root decision. Part of the idempotency key `cascade:{eventId}:{userId}`. */
  eventId: string;
  /** The person proven fake. Never penalised by the cascade itself. */
  subjectUserId: string;
  /** When the offence was established: only vouches live then are followed. */
  offenceAt: Date;
}

export interface PlannedPenalty {
  userId: string;
  depth: number;
  stake: number;
  points: number;
}

export interface VouchCascadePlan {
  penalties: PlannedPenalty[];
  /** The live vouch edges the walk crossed, to mark `slashed`. */
  edgeIds: string[];
}

interface EdgeRow {
  id: string;
  voucherUserId: string;
  subjectUserId: string;
  stakeAmount: number;
  status: string;
}

/**
 * Walk the vouch graph breadth-first from the proven-fake subject. Pure reads:
 * one query per level.
 */
export async function planVouchCascade(event: VouchCascadeEvent): Promise<VouchCascadePlan> {
  const best = new Map<string, PlannedPenalty>();
  const expanded = new Set<string>([event.subjectUserId]);
  const edgeIds = new Set<string>();
  let frontier: string[] = [event.subjectUserId];

  for (let depth = 1; depth <= VOUCH_CASCADE_MAX_DEPTH && frontier.length > 0; depth += 1) {
    const rows: EdgeRow[] = await getDb()
      .select({
        id: personhoodVouches.id,
        voucherUserId: personhoodVouches.voucherUserId,
        subjectUserId: personhoodVouches.subjectUserId,
        stakeAmount: personhoodVouches.stakeAmount,
        status: personhoodVouches.status,
      })
      .from(personhoodVouches)
      .where(
        and(
          inArray(personhoodVouches.subjectUserId, frontier),
          // Live at the offence: made before it, and not ended before it.
          lte(personhoodVouches.createdAt, event.offenceAt),
          or(
            eq(personhoodVouches.status, 'active'),
            gt(personhoodVouches.updatedAt, event.offenceAt),
          ),
        ),
      );

    // Strongest stake first, so the fan-out cap drops the smallest.
    rows.sort((a, b) => b.stakeAmount - a.stakeAmount);
    const perSubject = new Map<string, number>();
    const next: string[] = [];

    for (const row of rows) {
      const followed = perSubject.get(row.subjectUserId) ?? 0;
      if (followed >= VOUCH_CASCADE_MAX_FANOUT) continue;
      perSubject.set(row.subjectUserId, followed + 1);
      if (row.voucherUserId === event.subjectUserId) continue;

      const points = vouchCascadePenalty(row.stakeAmount, depth);
      if (points > 0) {
        const known = best.get(row.voucherUserId);
        if (!known) {
          if (best.size >= VOUCH_CASCADE_MAX_NODES) continue;
          best.set(row.voucherUserId, {
            userId: row.voucherUserId,
            depth,
            stake: row.stakeAmount,
            points,
          });
        } else if (points > known.points) {
          known.depth = depth;
          known.stake = row.stakeAmount;
          known.points = points;
        }
      }
      if (row.status === 'active') edgeIds.add(row.id);
      if (!expanded.has(row.voucherUserId) && best.has(row.voucherUserId)) {
        expanded.add(row.voucherUserId);
        next.push(row.voucherUserId);
      }
    }
    frontier = next;
  }

  return { penalties: [...best.values()], edgeIds: [...edgeIds] };
}

/** Points each of `userIds` already lost to cascades inside the window (positive). */
async function lossInWindow(userIds: string[]): Promise<Map<string, number>> {
  const since = new Date(Date.now() - VOUCH_CASCADE_WINDOW_MS);
  const rows = await getDb()
    .select({
      userId: reputationTransactions.userId,
      lost: sql<number>`coalesce(-sum(${reputationTransactions.points}), 0)::int`,
    })
    .from(reputationTransactions)
    .where(
      and(
        inArray(reputationTransactions.userId, userIds),
        eq(reputationTransactions.actionType, VOUCH_CASCADE_SLASHED_ACTION),
        eq(reputationTransactions.status, 'active'),
        lt(reputationTransactions.points, 0),
        gt(reputationTransactions.createdAt, since),
      ),
    )
    .groupBy(reputationTransactions.userId);
  return new Map(rows.map((row) => [row.userId, row.lost]));
}

const CASCADE_REASON =
  'A person you vouched for, directly or through others, was proven not to be a real person. ' +
  'Your loss is capped at the stake you put up.';

/**
 * Run one cascade end to end and return the people penalised. Safe to retry: a
 * person already penalised for this `eventId` is skipped.
 */
export async function runVouchCascade(event: VouchCascadeEvent): Promise<PlannedPenalty[]> {
  const plan = await planVouchCascade(event);
  const rule = findReputationRule(VOUCH_CASCADE_SLASHED_ACTION);
  if (!rule) throw new Error('vouch_cascade_slashed has no rule');

  const userIds = plan.penalties.map((p) => p.userId);
  let applied: PlannedPenalty[] = [];

  if (userIds.length > 0) {
    const already = await getDb()
      .select({ userId: reputationTransactions.userId })
      .from(reputationTransactions)
      .where(
        and(
          eq(reputationTransactions.causedBy, event.eventId),
          inArray(reputationTransactions.userId, userIds),
          isNull(reputationTransactions.reversedTransactionId),
        ),
      );
    const done = new Set(already.map((row) => row.userId));
    const fresh = plan.penalties.filter((p) => !done.has(p.userId));
    const lost = await lossInWindow(fresh.map((p) => p.userId));

    const rows = fresh
      .map((p) => ({
        penalty: p,
        points: Math.min(
          p.points,
          Math.max(0, VOUCH_CASCADE_WINDOW_CAP - (lost.get(p.userId) ?? 0)),
        ),
      }))
      .filter((row) => row.points > 0);

    if (rows.length > 0) {
      await getDb().transaction(async (tx) => {
        const inserted = await tx
          .insert(reputationTransactions)
          .values(
            rows.map(({ penalty, points }) => ({
              userId: penalty.userId,
              points: -points,
              actionType: VOUCH_CASCADE_SLASHED_ACTION,
              category: rule.category,
              sourceActionId: `cascade:${event.eventId}:${penalty.userId}`,
              sourceActionType: 'vouch_cascade',
              status: 'active' as const,
              reason: CASCADE_REASON,
              causedBy: event.eventId,
              depth: penalty.depth,
              metadata: {
                appealReference: event.eventId,
                appeal:
                  'Contact Oxy support quoting appealReference. If the decision is overturned the penalty is reversed in full.',
                stake: penalty.stake,
                depth: penalty.depth,
              },
            })),
          )
          .onConflictDoNothing()
          .returning({ userId: reputationTransactions.userId });
        const landed = new Set(inserted.map((row) => row.userId));
        applied = rows.filter((row) => landed.has(row.penalty.userId)).map((row) => row.penalty);
        for (const userId of landed) {
          await reputationService.recalculateBalance(userId, tx);
        }
      });
    }
  }

  // The crossed edges stop counting toward anyone's personhood.
  if (plan.edgeIds.length > 0) {
    await getDb()
      .update(personhoodVouches)
      .set({ status: 'slashed' })
      .where(
        and(inArray(personhoodVouches.id, plan.edgeIds), eq(personhoodVouches.status, 'active')),
      );
  }

  const { recomputePersonhood } = await import('./personhood.service.js');
  for (const userId of new Set([event.subjectUserId, ...userIds])) {
    try {
      await recomputePersonhood(userId);
    } catch (error) {
      logger.warn('Personhood recompute after a vouch cascade failed (non-fatal)', {
        component: 'civic.vouchCascade',
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return applied;
}

/**
 * Compensate every still-active penalty of one cascade. Idempotent: a second
 * call finds nothing left to reverse. Returns how many penalties were reversed.
 */
export async function reverseVouchCascade(eventId: string, review: ReviewInput): Promise<number> {
  const open = await getDb()
    .select({ id: reputationTransactions.id, userId: reputationTransactions.userId })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.causedBy, eventId),
        isNotNull(reputationTransactions.depth),
        isNull(reputationTransactions.reversedTransactionId),
        eq(reputationTransactions.status, 'active'),
      ),
    );
  if (open.length === 0) return 0;

  await getDb().transaction(async (tx) => {
    for (const row of open) {
      await reputationService.reverseTransaction(row.id, review, tx);
    }
  });

  const { recomputePersonhood } = await import('./personhood.service.js');
  for (const { userId } of open) {
    try {
      await recomputePersonhood(userId);
    } catch (error) {
      logBackgroundFailure('Personhood recompute after a cascade reversal failed', error, {
        component: 'civic.vouchCascade',
        userId,
      });
    }
  }
  return open.length;
}

const running = new Set<Promise<unknown>>();

/**
 * Run a cascade off the request path. Fire and forget: the caller never waits
 * and a failure is logged, never thrown. A retry of the same event is safe.
 */
export function scheduleVouchCascade(event: VouchCascadeEvent): void {
  const job = runVouchCascade(event)
    .catch((error: unknown) => {
      logBackgroundFailure('Vouch cascade failed', error, {
        component: 'civic.vouchCascade',
        eventId: event.eventId,
      });
    })
    .finally(() => running.delete(job));
  running.add(job);
}

/** Resolves once every scheduled cascade has finished (tests, graceful shutdown). */
export async function settleVouchCascades(): Promise<void> {
  while (running.size > 0) await Promise.allSettled([...running]);
}
