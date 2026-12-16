import { createdAt, timestamptz } from '@oxy.so/db';
import { sql } from '@oxy.so/db/drizzle';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
} from '@oxy.so/db/drizzle/pg-core';
import { accessOffers, accessSubscriptionSources } from './productAccess';
import { users } from './users';

/** Every state a debit can be in. `held` waits for the payable remainder's verified outcome. */
export const MENTION_BOOST_CREDIT_RECEIPT_STATES = ['held', 'settled', 'released'] as const;
export const MENTION_BOOST_CREDIT_EVENT_KINDS = [
  'issued',
  'held',
  'settled',
  'released',
  'expired',
] as const;

/**
 * One organisation's Mention Boost allowance for one allowance month of one active
 * Business subscription (Terms of Service, section 25.6.3). All balances use the same integer units,
 * each representing a fixed share of the original USD allowance. Dividing the
 * total units by any frozen currency equivalent gives an exact debit per minor
 * unit. This keeps spending in one currency from rounding away another's balance.
 * Issuance is idempotent per subscription and month (`..._period_key`).
 */
export const mentionBoostCreditGrants = pgTable(
  'mention_boost_credit_grants',
  {
    id: text().primaryKey(),
    organisationId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    subscriptionSourceId: text()
      .notNull()
      .references(() => accessSubscriptionSources.id, { onDelete: 'restrict' }),
    offerId: text().notNull(),
    offerVersion: integer().notNull(),
    periodStart: timestamptz().notNull(),
    periodEnd: timestamptz().notNull(),
    usdAmountMinorUnits: integer().notNull(),
    totalUnits: bigint({ mode: 'number' }).notNull(),
    availableUnits: bigint({ mode: 'number' }).notNull(),
    heldUnits: bigint({ mode: 'number' }).notNull().default(0),
    settledUnits: bigint({ mode: 'number' }).notNull().default(0),
    expiredUnits: bigint({ mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    unique('mention_boost_credit_grants_period_key').on(t.subscriptionSourceId, t.periodStart),
    foreignKey({
      name: 'mention_boost_credit_grants_offer_fk',
      columns: [t.offerId, t.offerVersion],
      foreignColumns: [accessOffers.id, accessOffers.version],
    }).onDelete('restrict'),
    index('mention_boost_credit_grants_org_idx').on(t.organisationId, t.periodEnd),
    check('mention_boost_credit_grants_period', sql`${t.periodEnd} > ${t.periodStart}`),
    check(
      'mention_boost_credit_grants_conserved',
      sql`${t.usdAmountMinorUnits} > 0 and ${t.totalUnits} > 0
        and ${t.availableUnits} >= 0 and ${t.heldUnits} >= 0
        and ${t.settledUnits} >= 0 and ${t.expiredUnits} >= 0
        and ${t.totalUnits} = ${t.availableUnits} + ${t.heldUnits} + ${t.settledUnits} + ${t.expiredUnits}`,
    ),
  ],
);

/** The approved currency equivalents frozen for one allowance month. */
export const mentionBoostCreditEquivalents = pgTable(
  'mention_boost_credit_equivalents',
  {
    grantId: text()
      .notNull()
      .references(() => mentionBoostCreditGrants.id, { onDelete: 'restrict' }),
    currency: text().notNull(),
    amountMinorUnits: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.grantId, t.currency] }),
    check('mention_boost_credit_equivalents_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('mention_boost_credit_equivalents_amount', sql`${t.amountMinorUnits} > 0`),
  ],
);

/**
 * The durable answer to one Mention contribution (payer + checkout key). The split is
 * frozen when the row is written and never recomputed, so a replay after a lost response
 * or a month rollover returns the same numbers. A zero-credit receipt is recorded too.
 */
export const mentionBoostCreditReceipts = pgTable(
  'mention_boost_credit_receipts',
  {
    id: text().primaryKey(),
    payerAccountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** Mention's contribution id; Mention owns it, so there is nothing to reference. */
    checkoutKey: text().notNull(),
    /** The period the caller read (the grant's id), or null when it read none. */
    requestedPeriodId: text(),
    grantId: text().references(() => mentionBoostCreditGrants.id, { onDelete: 'restrict' }),
    amountMinorUnits: integer().notNull(),
    currency: text().notNull(),
    creditMinorUnits: integer().notNull(),
    creditUnits: bigint({ mode: 'number' }).notNull(),
    grantUsdAmountMinorUnits: integer(),
    grantEquivalentMinorUnits: integer(),
    state: text({ enum: MENTION_BOOST_CREDIT_RECEIPT_STATES }).notNull(),
    createdAt: createdAt(),
    resolvedAt: timestamptz(),
  },
  (t) => [
    unique('mention_boost_credit_receipts_key').on(t.payerAccountId, t.checkoutKey),
    index('mention_boost_credit_receipts_held_idx')
      .on(t.payerAccountId)
      .where(sql`${t.state} = 'held'`),
    check('mention_boost_credit_receipts_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'mention_boost_credit_receipts_split',
      sql`${t.amountMinorUnits} > 0 and ${t.creditMinorUnits} between 0 and ${t.amountMinorUnits}
        and ${t.creditUnits} >= 0 and (${t.creditMinorUnits} = 0) = (${t.creditUnits} = 0)
        and ((${t.grantId} is null and ${t.creditUnits} = 0 and ${t.grantUsdAmountMinorUnits} is null and ${t.grantEquivalentMinorUnits} is null)
          or (${t.grantId} is not null and ${t.grantUsdAmountMinorUnits} is not null and ${t.grantUsdAmountMinorUnits} > 0
            and ${t.grantEquivalentMinorUnits} is not null and ${t.grantEquivalentMinorUnits} > 0))`,
    ),
    check(
      'mention_boost_credit_receipts_state',
      sql`${t.state} in ('held', 'settled', 'released')
        and (${t.state} <> 'held' or (${t.creditMinorUnits} > 0 and ${t.creditMinorUnits} < ${t.amountMinorUnits}))
        and (${t.state} <> 'released' or ${t.creditMinorUnits} > 0)
        and ((${t.state} = 'held') = (${t.resolvedAt} is null))`,
    ),
  ],
);

/** Append-only history: issuance, each hold, settlement and restore, and expiry. */
export const mentionBoostCreditEvents = pgTable(
  'mention_boost_credit_events',
  {
    id: text().primaryKey(),
    grantId: text()
      .notNull()
      .references(() => mentionBoostCreditGrants.id, { onDelete: 'restrict' }),
    receiptId: text().references(() => mentionBoostCreditReceipts.id, { onDelete: 'restrict' }),
    kind: text({ enum: MENTION_BOOST_CREDIT_EVENT_KINDS }).notNull(),
    units: bigint({ mode: 'number' }).notNull(),
    occurredAt: timestamptz().notNull(),
  },
  (t) => [
    // At most one issuance and one expiry per grant; one event of a kind per receipt.
    unique('mention_boost_credit_events_once')
      .on(t.grantId, t.receiptId, t.kind)
      .nullsNotDistinct(),
    index('mention_boost_credit_events_grant_idx').on(t.grantId, t.occurredAt),
    check(
      'mention_boost_credit_events_kind',
      sql`${t.kind} in ('issued', 'held', 'settled', 'released', 'expired')`,
    ),
    check('mention_boost_credit_events_amount', sql`${t.units} > 0`),
  ],
);
