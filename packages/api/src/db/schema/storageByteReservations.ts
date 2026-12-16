/** Durable owned-byte claims survive crashes and account deletion until cleanup. */
import { sql } from '@oxy.so/db/drizzle';
import { bigint, boolean, check, index, pgTable, text, unique } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, timestamptz } from '@oxy.so/db';
export const storageByteReservations = pgTable(
  'storage_byte_reservations',
  {
    id: generatedId(),
    accountId: text().notNull(), // intentionally no FK: account deletion must not lose cleanup
    sha256: text().notNull(),
    objectKey: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    kind: text({ enum: ['server', 'presigned'] }).notNull(),
    recoverAfter: timestamptz().notNull(),
    /** Recovery backoff is independent of the immutable upload admission lease. */
    retryAfter: timestamptz(),
    cleanedAt: timestamptz(),
    /**
     * Whether this hold is in its account's `pending_bytes`: open, and no live row
     * or rendition of the account stores it yet. Only the trigger writes it.
     */
    counted: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('storage_byte_reservation_account_key_unique').on(t.accountId, t.objectKey),
    index('storage_byte_reservation_recovery_idx').on(t.recoverAfter),
    // The holds a change to one of the account's files can settle or reopen.
    index('storage_byte_reservation_open_account_sha256_idx')
      .on(t.accountId, t.sha256)
      .where(sql`${t.cleanedAt} is null`),
    check('storage_byte_reservation_size_check', sql`${t.size} >= 0`),
    check('storage_byte_reservation_kind_check', sql`${t.kind} in ('server', 'presigned')`),
  ],
);
