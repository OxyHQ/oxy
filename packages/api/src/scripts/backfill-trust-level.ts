#!/usr/bin/env bun
/**
 * One-time backfill: set `users.trust_level` from `reputation_balances.total`
 * for accounts whose balance was last written before the column existed.
 * `recalculateBalance` keeps it current from then on.
 *
 * Idempotent; only writes rows whose level differs. A user without a balance
 * row has no reputation, so level 0 (the column default) is already right.
 *
 * Env: DATABASE_URL (required), BATCH_SIZE (default 500), DRY_RUN=true.
 */
import { deriveTrustLevel } from '@oxy.so/contracts';
import { eq, gt } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../config/postgres';
import { reputationBalances } from '../db/schema/reputationBalances';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';

async function main(): Promise<void> {
  const batchSize = Number(process.env.BATCH_SIZE) || 500;
  const dryRun = process.env.DRY_RUN === 'true';
  await connectPostgres();
  const db = getDb();
  let scanned = 0;
  let updated = 0;
  let lastUserId = '';

  for (;;) {
    const rows = await db
      .select({
        userId: reputationBalances.userId,
        total: reputationBalances.total,
        trustTier: reputationBalances.trustTier,
        trustLevel: users.trustLevel,
      })
      .from(reputationBalances)
      .innerJoin(users, eq(users.id, reputationBalances.userId))
      .where(lastUserId ? gt(reputationBalances.userId, lastUserId) : undefined)
      .orderBy(reputationBalances.userId)
      .limit(batchSize);
    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      const level = deriveTrustLevel(row.total, row.trustTier === 'restricted');
      if (level === row.trustLevel) continue;
      updated += 1;
      if (!dryRun) {
        await db.update(users).set({ trustLevel: level }).where(eq(users.id, row.userId));
      }
    }
    lastUserId = rows[rows.length - 1].userId;
  }

  logger.info('trust level backfill finished', { scanned, updated, dryRun });
}

main()
  .catch((error) => {
    logger.error('trust level backfill failed', { error });
    process.exitCode = 1;
  })
  .finally(() => closePostgres());
