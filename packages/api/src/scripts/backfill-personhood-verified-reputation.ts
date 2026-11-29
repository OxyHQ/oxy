#!/usr/bin/env bun
/**
 * One-time backfill: award `personhood_verified` to accounts that were already
 * verified real people before the rule existed.
 *
 * `recomputePersonhood` awards it when `users.verified` flips to true, so every
 * account verified from now on earns it. Accounts that flipped earlier never
 * saw the rule; this gives them the same, once.
 *
 * Only accounts with PERSONHOOD EVIDENCE qualify: the candidate set is
 * `personhood_statuses.is_real_person` joined to `users.verified` on a personal
 * account. A `verified` flag with no personhood behind it (the legacy state
 * `revoke-account-verification.ts` exists to clear) earns nothing here.
 *
 * Idempotent: the ledger refuses a second `personhood_verified` for a person.
 * The candidate set is small (accounts with personhood evidence), read by
 * primary key in batches, so it is cheap on a database already short of IO.
 *
 * Run (inside the oxy-api image, working dir /app):
 *   bun run packages/api/src/scripts/backfill-personhood-verified-reputation.ts
 *
 * Env:
 *   DATABASE_URL   Postgres connection string (required, injected by ECS from SSM)
 *   BATCH_SIZE     Candidates per batch (default 200)
 *   DRY_RUN=true   Report who would be awarded without writing
 */

import { and, eq, gt, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../config/postgres';
import { personhoodStatuses } from '../db/schema/personhoodStatuses';
import { reputationTransactions } from '../db/schema/reputationTransactions';
import { users } from '../db/schema/users';
import { reputationService } from '../services/reputation.service';
import { PERSONHOOD_VERIFIED_ACTION } from '../utils/reputation.constants';
import { logger } from '../utils/logger';

interface BackfillStats {
  scanned: number;
  awarded: number;
  alreadyEarned: number;
  errors: number;
}

async function backfillPersonhoodVerifiedReputation(): Promise<BackfillStats> {
  const stats: BackfillStats = { scanned: 0, awarded: 0, alreadyEarned: 0, errors: 0 };
  const batchSize = Number(process.env.BATCH_SIZE) || 200;
  const dryRun = process.env.DRY_RUN === 'true';
  if (dryRun) logger.info('DRY RUN — no writes will be performed');

  let lastUserId = '';
  for (;;) {
    const candidates = await getDb()
      .select({ userId: personhoodStatuses.userId })
      .from(personhoodStatuses)
      .where(
        lastUserId
          ? and(
              eq(personhoodStatuses.isRealPerson, true),
              gt(personhoodStatuses.userId, lastUserId),
            )
          : eq(personhoodStatuses.isRealPerson, true),
      )
      .orderBy(personhoodStatuses.userId)
      .limit(batchSize);
    if (candidates.length === 0) break;

    const ids = candidates.map((row) => row.userId);
    lastUserId = ids[ids.length - 1];
    const verifiedIds = new Set(
      (
        await getDb()
          .select({ id: users.id })
          .from(users)
          .where(and(inArray(users.id, ids), eq(users.verified, true)))
      ).map((row) => row.id),
    );
    const earnedIds = new Set(
      (
        await getDb()
          .select({ userId: reputationTransactions.userId })
          .from(reputationTransactions)
          .where(
            and(
              inArray(reputationTransactions.userId, ids),
              eq(reputationTransactions.actionType, PERSONHOOD_VERIFIED_ACTION),
            ),
          )
      ).map((row) => row.userId),
    );

    for (const userId of ids) {
      stats.scanned += 1;
      if (!verifiedIds.has(userId)) continue;
      if (earnedIds.has(userId)) {
        stats.alreadyEarned += 1;
        continue;
      }
      if (dryRun) {
        stats.awarded += 1;
        continue;
      }
      try {
        await reputationService.award({
          userId,
          actionType: PERSONHOOD_VERIFIED_ACTION,
          sourceActionType: PERSONHOOD_VERIFIED_ACTION,
        });
        stats.awarded += 1;
      } catch (error) {
        stats.errors += 1;
        logger.error(
          'personhood_verified backfill award failed',
          error instanceof Error ? error : new Error(String(error)),
          { component: 'backfill', method: 'award', userId },
        );
      }
    }
  }
  return stats;
}

async function main(): Promise<void> {
  await connectPostgres();
  try {
    const startedAt = Date.now();
    const stats = await backfillPersonhoodVerifiedReputation();
    logger.info('personhood_verified backfill finished', {
      ...stats,
      elapsedMs: Date.now() - startedAt,
    });
  } finally {
    await closePostgres();
  }
}

main().catch((error) => {
  logger.error('Backfill failed', error instanceof Error ? error : new Error(String(error)), {
    component: 'backfill',
    method: 'main',
  });
  process.exit(1);
});
