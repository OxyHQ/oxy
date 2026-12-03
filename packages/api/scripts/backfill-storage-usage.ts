#!/usr/bin/env bun
/**
 * One-shot for migration 0284: compute `storage_account_usage` for every account
 * that already stores bytes. Safe while the API serves, and to run again.
 *
 *   bun packages/api/scripts/backfill-storage-usage.ts          # rows never computed
 *   bun packages/api/scripts/backfill-storage-usage.ts --all    # recompute every row
 *
 * Env: DATABASE_URL (required).
 */
import { closePostgres, connectPostgres } from '../src/config/postgres';
import { backfillStorageUsage } from '../src/services/storageUsageBackfill.service';
import { logger } from '../src/utils/logger';

async function main(): Promise<void> {
  await connectPostgres();
  try {
    let reported = 0;
    const result = await backfillStorageUsage({
      all: process.argv.includes('--all'),
      onProgress: (progress) => {
        if (progress.accounts - reported < 5_000) return;
        reported = progress.accounts;
        logger.info('Storage usage backfill progress', { ...progress });
      },
    });
    process.stdout.write(`STORAGE_USAGE_BACKFILL=${JSON.stringify(result)}\n`);
    if (result.failed) process.exitCode = 1;
  } finally {
    await closePostgres();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    logger.error(
      'Storage usage backfill failed',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}
