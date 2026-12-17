/**
 * Fill `storage_account_usage` for the accounts that stored bytes before its
 * triggers existed, one short transaction per account. Admission reconciles a
 * missing account itself, so this only moves that work off requests; it is safe
 * to run while the API serves, and to run again.
 */
import { sql, type SQL } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { FILE_LIVE_STATUS_SQL_LIST } from '../db/schema/files';
import { logger } from '../utils/logger';

export interface StorageUsageBackfillResult {
  accounts: number;
  failed: number;
}

/** Account ids after `after`, from each place an account can own stored bytes. */
const SOURCES: ((after: string, limit: number) => SQL)[] = [
  (after, limit) => sql`select distinct f.owner_user_id as id from files f
    where f.owner_user_id > ${after} and f.status in (${sql.raw(FILE_LIVE_STATUS_SQL_LIST)})
    order by 1 limit ${limit}`,
  (after, limit) => sql`select distinct a.owner_account_id as id from applications a
    where a.type = 'third_party' and a.owner_account_id > ${after} order by 1 limit ${limit}`,
  (after, limit) => sql`select distinct r.account_id as id from storage_byte_reservations r
    where r.cleaned_at is null and r.account_id > ${after} order by 1 limit ${limit}`,
];

export async function backfillStorageUsage(
  options: {
    /** Recompute rows that were already computed, to repair them. */
    all?: boolean;
    concurrency?: number;
    batch?: number;
    onProgress?: (result: StorageUsageBackfillResult) => void;
  } = {},
): Promise<StorageUsageBackfillResult> {
  const { all = false, concurrency = 4, batch = 500, onProgress } = options;
  const result: StorageUsageBackfillResult = { accounts: 0, failed: 0 };
  const one = async (accountId: string) => {
    // A writer holding the same account can deadlock with the reconcile; retry.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await getDb().execute(
          all
            ? sql`select storage_usage_reconcile(${accountId})`
            : sql`select storage_usage_lock(${accountId})`,
        );
        result.accounts++;
        return;
      } catch (error) {
        if (attempt === 3) {
          result.failed++;
          logger.warn('Storage usage backfill failed for an account', {
            accountId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  };
  for (const source of SOURCES) {
    let after = '';
    for (;;) {
      const rows = await getDb().execute<{ id: string }>(source(after, batch));
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      const queue = rows.map((row) => row.id);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          for (let id = queue.shift(); id !== undefined; id = queue.shift()) await one(id);
        }),
      );
      onProgress?.({ ...result });
    }
  }
  return result;
}
