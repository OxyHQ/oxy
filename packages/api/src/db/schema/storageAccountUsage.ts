/**
 * The bytes each metered account stores, materialized so admission reads one row
 * instead of summing `files` and `file_variants` on every write.
 *
 * ONLY the database writes it: the triggers of migration 0284 apply every change
 * to `files`, `file_variants`, open `storage_byte_reservations` and an
 * application's owner or type, in the transaction that makes it, and
 * `storage_usage_reconcile` recomputes one account from its own indexed rows.
 * A row whose `backfilled_at` is NULL holds only the changes seen since the
 * triggers were installed, and is reconciled before it is first read
 * (`storage_usage_lock`).
 */
import { bigint, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { timestamptz, updatedAt } from '@oxy.so/db';
export const storageAccountUsage = pgTable('storage_account_usage', {
  accountId: text().primaryKey(), // no FK: reservations outlive a deleted account
  /** Live rows the account is metered for, plus their renditions. */
  fileBytes: bigint({ mode: 'number' }).notNull().default(0),
  /** Open reservations no live row or rendition stores yet. */
  pendingBytes: bigint({ mode: 'number' }).notNull().default(0),
  /** When the row was last computed from the account's own rows. */
  backfilledAt: timestamptz(),
  updatedAt: updatedAt(),
});
