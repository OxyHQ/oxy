import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
} from '@oxy.so/db/drizzle/pg-core';
import { sql } from '@oxy.so/db/drizzle';
import { timestamptz } from '@oxy.so/db';
import { billingTransactions } from './billingTransactions';
import { accessGrants } from './productAccess';
import { users } from './users';

export const oneCreditTopUps = pgTable(
  'one_credit_top_ups',
  {
    receiptId: text()
      .primaryKey()
      .references(() => billingTransactions.id, { onDelete: 'restrict' }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    credits: bigint({ mode: 'number' }).notNull(),
    purchasedAt: timestamptz().notNull(),
    expiresAt: timestamptz().notNull(),
  },
  (t) => [
    index('one_credit_top_ups_owner_idx').on(t.userId, t.expiresAt),
    check(
      'one_credit_top_ups_terms_check',
      sql`${t.credits} > 0 and ${t.expiresAt} > ${t.purchasedAt}`,
    ),
  ],
);

export const oneCreditOperations = pgTable(
  'one_credit_operations',
  {
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    lane: text({ enum: ['alia', 'oxy_api'] }).notNull(),
    operationId: text().notNull(),
    monthlyGrantId: text().references(() => accessGrants.id, { onDelete: 'restrict' }),
    reserved: bigint({ mode: 'number' }).notNull(),
    heldUntil: timestamptz().notNull(),
    status: text({ enum: ['held', 'settled', 'refunded'] }).notNull(),
    requestedCharge: bigint({ mode: 'number' }),
    charged: bigint({ mode: 'number' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.lane, t.operationId] }),
    check('one_credit_operations_lane_check', sql`${t.lane} in ('alia', 'oxy_api')`),
    check('one_credit_operations_reserved_check', sql`${t.reserved} > 0`),
    check(
      'one_credit_operations_state_check',
      sql`
      (${t.status} = 'held' and ${t.requestedCharge} is null and ${t.charged} is null)
      or (${t.status} = 'settled' and ${t.requestedCharge} is not null and ${t.charged} is not null and ${t.charged} between 0 and ${t.requestedCharge})
      or (${t.status} = 'refunded' and ${t.requestedCharge} is not null and ${t.charged} is not null and ${t.requestedCharge} = 0 and ${t.charged} = 0)
    `,
    ),
  ],
);

export const oneCreditAllocations = pgTable(
  'one_credit_allocations',
  {
    userId: text().notNull(),
    lane: text({ enum: ['alia', 'oxy_api'] }).notNull(),
    operationId: text().notNull(),
    position: bigint({ mode: 'number' }).notNull(),
    monthlyGrantId: text().references(() => accessGrants.id, { onDelete: 'restrict' }),
    topUpReceiptId: text().references(() => oneCreditTopUps.receiptId, { onDelete: 'restrict' }),
    credits: bigint({ mode: 'number' }).notNull(),
    charged: bigint({ mode: 'number' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.lane, t.operationId, t.position] }),
    foreignKey({
      name: 'one_credit_allocations_operation_fk',
      columns: [t.userId, t.lane, t.operationId],
      foreignColumns: [
        oneCreditOperations.userId,
        oneCreditOperations.lane,
        oneCreditOperations.operationId,
      ],
    }).onDelete('restrict'),
    index('one_credit_allocations_monthly_idx').on(t.monthlyGrantId),
    index('one_credit_allocations_top_up_idx').on(t.topUpReceiptId),
    check(
      'one_credit_allocations_source_check',
      sql`num_nonnulls(${t.monthlyGrantId}, ${t.topUpReceiptId}) = 1 and ${t.credits} > 0 and ${t.charged} between 0 and ${t.credits}`,
    ),
  ],
);
