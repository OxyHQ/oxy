/**
 * Copyright strikes and what the repeat-infringer policy does with them
 * (`repeatInfringerPolicy.ts`; docs/moderation/legal-flows-design.md §3.5).
 *
 * Every function that changes a strike takes the caller's transaction, so a
 * strike moves with the claim event that moved it. {@link applyRepeatInfringerPolicy}
 * is the only place a consequence is decided, and a consequence is told to the
 * person with a statement of reasons (an upload suspension) or an email (the
 * warning), never silently.
 */

import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, sql } from '@oxy.so/db/drizzle';
import type { StatementOfReasonsCreate } from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../../config/postgres';
import { accountLimitations, copyrightStrikes, type CopyrightStrikeRow } from '../../db/schema';
import { logger } from '../../utils/logger';
import { queueModerationMail } from '../legalModeration/moderationMail.service';
import { createStatement } from '../legalModeration/statementOfReasons.service';
import {
  juryDeadline,
  repeatInfringerAction,
  uncontestedDeadline,
  windowStart,
} from './repeatInfringerPolicy';

/** A takedown counts against `userId`: pending until it is decided. Idempotent per (claim, account). */
export async function recordStrike(
  tx: Transaction,
  input: { userId: string; claimId: string; now: Date },
): Promise<void> {
  await tx
    .insert(copyrightStrikes)
    .values({
      userId: input.userId,
      claimId: input.claimId,
      decideAfter: uncontestedDeadline(input.now),
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoNothing();
}

/** The owner contested: the strike now waits for the jury, with its grace. */
export async function contestStrike(
  tx: Transaction,
  input: { userId: string; claimId: string; counterNoticeId: string; now: Date },
): Promise<void> {
  await tx
    .update(copyrightStrikes)
    .set({
      counterNoticeId: input.counterNoticeId,
      decideAfter: juryDeadline(input.now),
      updatedAt: input.now,
    })
    .where(
      and(
        eq(copyrightStrikes.claimId, input.claimId),
        eq(copyrightStrikes.userId, input.userId),
        eq(copyrightStrikes.status, 'pending'),
      ),
    );
}

export type StrikeResolution =
  | { status: 'confirmed'; reason: 'uncontested' | 'suit_filed' | 'jury_violation' }
  | { status: 'reversed'; reason: 'jury_no_violation' | 'jury_timeout' };

/**
 * Decide a strike. A pending strike takes either; a CONFIRMED one can still be
 * reversed by a jury (a late verdict), and a reversed one stays reversed.
 * Returns the strike's account when it changed (so the caller applies the policy).
 */
export async function resolveStrike(
  tx: Transaction,
  input: { claimId: string; userId?: string; resolution: StrikeResolution; now: Date },
): Promise<string[]> {
  const allowedFrom: ('pending' | 'confirmed')[] =
    input.resolution.status === 'reversed' ? ['pending', 'confirmed'] : ['pending'];
  const updated = await tx
    .update(copyrightStrikes)
    .set({
      status: input.resolution.status,
      reason: input.resolution.reason,
      confirmedAt: input.resolution.status === 'confirmed' ? input.now : null,
      reversedAt: input.resolution.status === 'reversed' ? input.now : null,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(copyrightStrikes.claimId, input.claimId),
        input.userId ? eq(copyrightStrikes.userId, input.userId) : undefined,
        inArray(copyrightStrikes.status, allowedFrom),
      ),
    )
    .returning({ userId: copyrightStrikes.userId });
  return updated.map((row) => row.userId);
}

/** The account's confirmed strikes in the policy's window. */
export async function confirmedStrikes(
  userId: string,
  now: Date,
  db: DatabaseOrTransaction = getDb(),
): Promise<CopyrightStrikeRow[]> {
  return db
    .select()
    .from(copyrightStrikes)
    .where(
      and(
        eq(copyrightStrikes.userId, userId),
        eq(copyrightStrikes.status, 'confirmed'),
        gte(copyrightStrikes.confirmedAt, windowStart(now)),
      ),
    );
}

/**
 * Apply the policy to an account after one of its strikes was confirmed: a
 * warning email at the warning threshold, an upload suspension (with its
 * statement of reasons, contestable before a jury) at the suspension thresholds.
 * Idempotent: the same count and the same suspension write nothing twice.
 */
export async function applyRepeatInfringerPolicy(
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const pushed = await getDb().transaction(async (tx): Promise<(() => void) | undefined> => {
    const strikes = await confirmedStrikes(userId, now, tx);
    const action = repeatInfringerAction(strikes.length);
    if (action.kind === 'none') return undefined;

    if (action.kind === 'warn') {
      await queueModerationMail(tx, {
        purpose: 'repeat_infringer_warning',
        subject: 'Warning: copyright claims against your content',
        paragraphs: [
          'Hi,',
          `Copyright claims against content you uploaded have now been confirmed ${strikes.length} times. This is a warning: if it happens again, uploads from your account will be suspended.`,
          'A claim is confirmed when you do not answer it, when the claimant proves they started a court action, or when a jury of people agrees with it. If you believe a removal was a mistake, send a counter-notice from the link in the statement we sent you for that removal.',
        ],
        subjectType: 'content_claim',
        subjectRefId: strikes[0]?.claimId ?? userId,
        toUserId: userId,
      });
      return undefined;
    }

    const ends = new Date(now.getTime() + action.days * 24 * 60 * 60 * 1000);
    const strikeIds = strikes.map((strike) => strike.id).sort();
    // The same strikes already carry an active limitation: nothing more to decide or say.
    const active = await tx
      .select({ strikeIds: accountLimitations.strikeIds })
      .from(accountLimitations)
      .where(
        and(
          eq(accountLimitations.userId, userId),
          isNull(accountLimitations.liftedAt),
          gt(accountLimitations.endsAt, now),
        ),
      );
    if (active.some((row) => strikeIds.every((id) => row.strikeIds.includes(id)))) return undefined;

    const statement = await createStatement(
      {
        idempotencyKey: `repeat-infringer:${userId}:${strikeIds.join(',')}`.slice(0, 200),
        subjectUserId: userId,
        restrictionType: 'account_limited',
        trigger: 'repeat_infringer',
        decisionBasis: 'automated',
        detectionAutomated: true,
        decisionAutomated: true,
        ground: {
          kind: 'terms_violation',
          code: 'repeat_infringer',
          terms:
            'Oxy’s repeat-infringer policy (17 U.S.C. § 512(i)): accounts with repeatedly confirmed copyright claims lose the ability to upload.',
        },
        facts: `Copyright claims against your content were confirmed ${strikes.length} times in the last two years. Uploads from your account are suspended for ${action.days} days. Your existing content is not affected.`,
        territorialScope: null,
        effectiveAt: now.toISOString(),
        expiresAt: ends.toISOString(),
        contest: { kind: 'jury_appeal', handler: 'oxy' },
        sourceType: 'copyright_strikes',
        sourceId: strikeIds[0] ?? userId,
        language: 'en',
      } as StatementOfReasonsCreate,
      { sourceApplicationId: null, internal: true, now },
      tx,
    );
    await tx.insert(accountLimitations).values({
      userId,
      kind: 'upload_suspension',
      startsAt: now,
      endsAt: ends,
      statementId: statement.id,
      strikeIds,
      createdAt: now,
    });
    logger.info('[Dmca] Uploads suspended', {
      userId,
      days: action.days,
      strikes: strikeIds.length,
    });
    return statement.pushed;
  });
  pushed?.();
}

/**
 * The sweep: decide the pending strikes whose default is due. Uncontested →
 * confirmed; contested and still undecided by the jury → reversed. Returns how
 * many it decided.
 */
export async function decideDueStrikes(now: Date, limit = 100): Promise<number> {
  const due = await getDb()
    .select({
      id: copyrightStrikes.id,
      claimId: copyrightStrikes.claimId,
      userId: copyrightStrikes.userId,
      contested: sql<boolean>`${copyrightStrikes.counterNoticeId} is not null`,
    })
    .from(copyrightStrikes)
    .where(and(eq(copyrightStrikes.status, 'pending'), lte(copyrightStrikes.decideAfter, now)))
    .limit(limit);
  let decided = 0;
  const confirmedFor = new Set<string>();
  for (const strike of due) {
    const changed = await getDb().transaction((tx) =>
      resolveStrike(tx, {
        claimId: strike.claimId,
        userId: strike.userId,
        resolution: strike.contested
          ? { status: 'reversed', reason: 'jury_timeout' }
          : { status: 'confirmed', reason: 'uncontested' },
        now,
      }),
    );
    if (changed.length > 0) {
      decided += 1;
      if (!strike.contested) confirmedFor.add(strike.userId);
    }
  }
  for (const userId of confirmedFor) await applyRepeatInfringerPolicy(userId, now);
  return decided;
}

/** Whether a claim has a strike counting against any account (for tests and the audit). */
export async function claimHasStrike(claimId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: copyrightStrikes.id })
    .from(copyrightStrikes)
    .where(and(eq(copyrightStrikes.claimId, claimId), isNotNull(copyrightStrikes.userId)))
    .limit(1);
  return row !== undefined;
}
