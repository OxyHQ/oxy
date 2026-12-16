import { timestamptz } from '@oxy.so/db';
import { bigint, index, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { accessSubscriptionSources } from './productAccess';
import { users } from './users';

/** Customer declarations and retryable acknowledgement/refund work. */
export const mentionPlusWithdrawals = pgTable(
  'mention_plus_withdrawals',
  {
    sourceId: text()
      .primaryKey()
      .references(() => accessSubscriptionSources.id, { onDelete: 'restrict' }),
    accountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    invoiceId: text().notNull(),
    requestedAt: timestamptz().notNull(),
    refundMinorUnits: bigint({ mode: 'number' }).notNull(),
    refundId: text(),
    settledAt: timestamptz(),
    acknowledgedAt: timestamptz(),
    retryAfter: timestamptz().notNull(),
  },
  (t) => [index('mention_plus_withdrawal_retry_idx').on(t.retryAfter)],
);
