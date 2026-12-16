/**
 * The repeat-infringer policy's two tables (17 U.S.C. § 512(i); DSA art. 23).
 *
 *  - `copyright_strikes` — one per (claim, account): a takedown that counts against the
 *    account. It starts `pending`, and only a `confirmed` strike counts toward a
 *    consequence: a takedown nobody answered for 30 days, one the claimant proved a suit for,
 *    or one a jury upheld. A jury that found for the owner reverses it. A strike the jury
 *    never decided within its grace is reversed (the benefit of the doubt is the account's).
 *  - `account_limitations` — what the policy does with confirmed strikes: an upload
 *    suspension for a set time, refused at the one place a file is inserted
 *    (`fileRepository.insertFile`). Never an account termination: that is not automated.
 *
 * The thresholds and durations are code constants
 * (`services/dmca/repeatInfringerPolicy.ts`), never configuration.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { contentClaimCounterNotices, contentClaims } from './contentClaims';
import { statementsOfReasons } from './statementsOfReasons';
import { users } from './users';

export const COPYRIGHT_STRIKE_STATUSES = ['pending', 'confirmed', 'reversed'] as const;

/** Why a strike moved. */
export const COPYRIGHT_STRIKE_REASONS = [
  'uncontested',
  'suit_filed',
  'jury_violation',
  'jury_no_violation',
  'jury_timeout',
] as const;

export const ACCOUNT_LIMITATION_KINDS = ['upload_suspension'] as const;

export const copyrightStrikes = pgTable(
  'copyright_strikes',
  {
    id: generatedId(),
    /** `CASCADE`: a strike names a person, and an erased account has none. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** `RESTRICT`: a claim is never removed while a strike rests on it. */
    claimId: text()
      .notNull()
      .references(() => contentClaims.id, { onDelete: 'restrict' }),
    /** Set when the owner contested it. */
    counterNoticeId: text().references(() => contentClaimCounterNotices.id, {
      onDelete: 'set null',
    }),
    status: text({ enum: COPYRIGHT_STRIKE_STATUSES }).notNull().default('pending'),
    reason: text({ enum: COPYRIGHT_STRIKE_REASONS }),
    /** When a still-pending strike is decided by default (confirmed if uncontested, reversed if contested). */
    decideAfter: timestamptz().notNull(),
    confirmedAt: timestamptz(),
    reversedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('copyright_strikes_claim_id_user_id_key').on(t.claimId, t.userId),
    check(
      'copyright_strikes_status_check',
      sql`${t.status} in (${sql.raw(inList(COPYRIGHT_STRIKE_STATUSES))}) and (${t.status} = 'confirmed') = (${t.confirmedAt} is not null) and (${t.status} = 'reversed') = (${t.reversedAt} is not null) and (${t.status} = 'pending') = (${t.reason} is null)`,
    ),
    check(
      'copyright_strikes_reason_check',
      sql`${t.reason} is null or ${t.reason} in (${sql.raw(inList(COPYRIGHT_STRIKE_REASONS))})`,
    ),
    // The policy's count: this account's strikes by status.
    index('copyright_strikes_user_id_status_idx').on(t.userId, t.status),
    // The sweep: pending strikes whose default is due.
    index('copyright_strikes_decide_after_idx')
      .on(t.decideAfter)
      .where(sql`${t.status} = 'pending'`),
    index('copyright_strikes_counter_notice_id_idx')
      .on(t.counterNoticeId)
      .where(sql`${t.counterNoticeId} is not null`),
  ],
);

export const accountLimitations = pgTable(
  'account_limitations',
  {
    id: generatedId(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text({ enum: ACCOUNT_LIMITATION_KINDS }).notNull(),
    startsAt: timestamptz().notNull(),
    endsAt: timestamptz().notNull(),
    /** The statement of reasons the person was told with. */
    statementId: text().references(() => statementsOfReasons.id, { onDelete: 'restrict' }),
    /** The confirmed strikes that led to it. */
    strikeIds: text().array().notNull(),
    liftedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'account_limitations_kind_check',
      sql`${t.kind} in (${sql.raw(inList(ACCOUNT_LIMITATION_KINDS))})`,
    ),
    check('account_limitations_period_check', sql`${t.endsAt} > ${t.startsAt}`),
    // The upload gate: an account's limitation that is still in force.
    index('account_limitations_user_id_active_idx')
      .on(t.userId, t.endsAt)
      .where(sql`${t.liftedAt} is null`),
    index('account_limitations_statement_id_idx')
      .on(t.statementId)
      .where(sql`${t.statementId} is not null`),
  ],
);

export type CopyrightStrikeRow = typeof copyrightStrikes.$inferSelect;
export type AccountLimitationRow = typeof accountLimitations.$inferSelect;
