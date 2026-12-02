import { createdAt, timestamptz } from '@oxy.so/db';
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, unique } from 'drizzle-orm/pg-core';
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
 * Business subscription (Annex D6.3). The amount is stored in the payer's settlement
 * currency from the fixed equivalents table and is never converted. Boost-only: nothing
 * but a Mention workload debit moves it, there is no transfer, cash-out or rollover.
 *
 * `amount = available + held + settled + expired` always (the check below), so a debit,
 * a restore and an expiry can each be applied in one statement and none can create or
 * lose money. Issuance is idempotent per subscription and month (`..._period_key`).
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
    currency: text().notNull(),
    amountMinorUnits: integer().notNull(),
    availableMinorUnits: integer().notNull(),
    heldMinorUnits: integer().notNull().default(0),
    settledMinorUnits: integer().notNull().default(0),
    expiredMinorUnits: integer().notNull().default(0),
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
    check('mention_boost_credit_grants_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('mention_boost_credit_grants_period', sql`${t.periodEnd} > ${t.periodStart}`),
    check(
      'mention_boost_credit_grants_conserved',
      sql`${t.amountMinorUnits} > 0
        and ${t.availableMinorUnits} >= 0 and ${t.heldMinorUnits} >= 0
        and ${t.settledMinorUnits} >= 0 and ${t.expiredMinorUnits} >= 0
        and ${t.amountMinorUnits} = ${t.availableMinorUnits} + ${t.heldMinorUnits} + ${t.settledMinorUnits} + ${t.expiredMinorUnits}`,
    ),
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
        and (${t.creditMinorUnits} = 0 or ${t.grantId} is not null)`,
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
    amountMinorUnits: integer().notNull(),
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
    check('mention_boost_credit_events_amount', sql`${t.amountMinorUnits} > 0`),
  ],
);
