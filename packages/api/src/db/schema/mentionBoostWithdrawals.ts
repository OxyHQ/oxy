import { timestamptz } from '@oxy.so/db';
import { sql } from '@oxy.so/db/drizzle';
import { check, index, integer, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { mentionBoostCheckoutIntents } from './mentionBoostCheckoutIntents';

export const mentionBoostWithdrawals = pgTable(
  'mention_boost_withdrawals',
  {
    intentId: text()
      .primaryKey()
      .references(() => mentionBoostCheckoutIntents.id, { onDelete: 'restrict' }),
    withdrawalId: text().notNull(),
    requestedAt: timestamptz().notNull(),
    undeliveredAmountMicros: integer().notNull(),
    refundAmountMinorUnits: integer().notNull(),
    refundId: text(),
    state: text({ enum: ['pending', 'refunded', 'manual_review'] })
      .notNull()
      .default('pending'),
    acknowledgedAt: timestamptz(),
    retryAfter: timestamptz().notNull(),
  },
  (t) => [
    index('mention_boost_withdrawal_retry')
      .on(t.retryAfter)
      .where(
        sql`${t.acknowledgedAt} is null or ${t.state} = 'pending' or (${t.state} = 'manual_review' and ${t.refundId} is null)`,
      ),
    check(
      'mention_boost_withdrawal_state',
      sql`${t.state} in ('pending', 'refunded', 'manual_review')`,
    ),
    check(
      'mention_boost_withdrawal_amount',
      sql`${t.undeliveredAmountMicros} between 1 and 500000000 and ${t.refundAmountMinorUnits} = (${t.undeliveredAmountMicros} + 5000) / 10000`,
    ),
  ],
);
