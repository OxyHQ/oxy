import { createdAt, timestamptz } from '@oxy.so/db';
import { sql } from '@oxy.so/db/drizzle';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import { users } from './users';

/**
 * A one-time credit-pack order. The payer, price, credits, terms consent and
 * provider binding are frozen when it is created; only a provider readback
 * settles it. The selling product grants the credits from `fulfilled`.
 */
export const creditPackCheckoutIntents = pgTable(
  'credit_pack_checkout_intents',
  {
    id: text().primaryKey(),
    accountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    productId: text().notNull(),
    operationKey: text().notNull(),
    packId: text().notNull(),
    packVersion: integer().notNull(),
    credits: integer().notNull(),
    amountMinorUnits: integer().notNull(),
    currency: text({ enum: ['EUR', 'USD'] }).notNull(),
    /** The billing country the payer declared before the order. */
    declaredCountry: text().notNull(),
    euConsumerChargesEnabled: boolean().notNull(),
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
    closedReason: text({ enum: ['unpaid', 'country_unavailable', 'country_manual_refund'] }),
    /** The refund of a paid order that may not be sold in its billing country. */
    refundId: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('credit_pack_checkout_operation').on(t.accountId, t.productId, t.operationKey),
    uniqueIndex('credit_pack_checkout_session')
      .on(t.providerSessionId)
      .where(sql`${t.providerSessionId} is not null`),
    index('credit_pack_checkout_pending').on(t.id).where(sql`${t.state} = 'pending'`),
    check(
      'credit_pack_checkout_amount',
      sql`${t.currency} in ('EUR', 'USD') and ${t.amountMinorUnits} > 0 and ${t.credits} > 0 and ${t.packVersion} > 0`,
    ),
    check(
      'credit_pack_checkout_binding',
      sql`${t.providerSessionId} is null or ${t.customerId} is not null`,
    ),
    check(
      'credit_pack_checkout_state',
      sql`${t.state} in ('pending', 'closed', 'fulfilled') and (${t.state} = 'fulfilled') = (${t.paidAt} is not null) and (${t.state} = 'closed') = (${t.closedReason} is not null) and (${t.paidAt} is null or ${t.providerSessionId} is not null)`,
    ),
    check(
      'credit_pack_checkout_closed_reason',
      sql`${t.closedReason} is null or ${t.closedReason} in ('unpaid', 'country_unavailable', 'country_manual_refund')`,
    ),
  ],
);
