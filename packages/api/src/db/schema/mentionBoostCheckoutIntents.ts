import { createdAt, timestamptz } from '@oxy.so/db';
import { sql } from '@oxy.so/db/drizzle';
import { check, index, integer, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import { users } from './users';

/**
 * The retired Oxy-run Boost checkout's orders. Nothing reads or writes this table
 * or `mention_boost_withdrawals`: both were empty when the checkout was removed
 * (2027-01-02), and a later migration drops them.
 */
export const mentionBoostCheckoutIntents = pgTable(
  'mention_boost_checkout_intents',
  {
    id: text().primaryKey(),
    accountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    operationKey: text().notNull(),
    postId: text().notNull(),
    amountMinorUnits: integer().notNull(),
    currency: text({ enum: ['EUR'] }).notNull(),
    merchantId: text().notNull(),
    applicationId: text().notNull(),
    mode: text().notNull(),
    environment: text().notNull(),
    returnUrl: text().notNull(),
    taxCode: text().notNull(),
    customerId: text(),
    providerSessionId: text(),
    providerExpiresAt: timestamptz().notNull(),
    immediateStartTermsVersion: text().notNull(),
    immediateStartAcceptedAt: timestamptz().notNull(),
    paidAt: timestamptz(),
    state: text({ enum: ['pending', 'fulfilled', 'closed'] })
      .notNull()
      .default('pending'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('mention_boost_checkout_operation').on(t.accountId, t.operationKey),
    uniqueIndex('mention_boost_checkout_session')
      .on(t.providerSessionId)
      .where(sql`${t.providerSessionId} is not null`),
    index('mention_boost_checkout_pending').on(t.id).where(sql`${t.state} = 'pending'`),
    check(
      'mention_boost_checkout_eur',
      sql`${t.currency} = 'EUR' and ${t.amountMinorUnits} between 500 and 50000`,
    ),
    check(
      'mention_boost_checkout_binding',
      sql`${t.providerSessionId} is null or ${t.customerId} is not null`,
    ),
    check(
      'mention_boost_checkout_state',
      sql`${t.state} in ('pending', 'closed', 'fulfilled') and (${t.state} = 'fulfilled') = (${t.paidAt} is not null) and (${t.paidAt} is null or ${t.providerSessionId} is not null)`,
    ),
  ],
);
