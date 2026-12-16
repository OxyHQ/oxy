/**
 * An applicant's request that a jury look again at an aid denial (ADR 0072).
 * One per decision; the appeal is its second round.
 *
 * The case data (what the applicant included and the jury's findings) is
 * cleared 30 days after the final jury decision. The outcome stays, with the
 * decision it is about.
 */
import { sql } from '@oxy.so/db/drizzle';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import { AID_REVIEW_STATUSES, type AidJuryDecision } from '@oxy.so/contracts';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';
import { aidDecisions } from './aidDecisions';
import { users } from './users';

export const aidReviews = pgTable(
  'aid_reviews',
  {
    /** Also the caller's key on the jury side, so a resend opens no second case. */
    id: generatedId(),
    decisionId: text()
      .notNull()
      .references(() => aidDecisions.id, { onDelete: 'cascade' }),
    applicantAccountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    consentVersion: text().notNull(),
    consentedAt: timestamptz().notNull(),
    activity: jsonb().$type<string[]>(),
    /** The jury service's id of the case; null until it has received it. */
    remoteReviewId: text(),
    status: text({ enum: AID_REVIEW_STATUSES }).notNull().default('sending'),
    round: integer().notNull().default(1),
    jury: jsonb().$type<AidJuryDecision[]>().notNull().default([]),
    appealableUntil: timestamptz(),
    /** When the worker next asks the jury service; null when nothing can change. */
    syncAfter: timestamptz(),
    /** When the case data is cleared; null while a jury may still decide. */
    deleteDataAfter: timestamptz(),
    dataDeletedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('aid_reviews_status_check', sql`${t.status} in ('sending', 'in_review', 'decided')`),
    check('aid_reviews_round_check', sql`${t.round} in (1, 2)`),
    check(
      'aid_reviews_remote_check',
      sql`${t.status} = 'sending' or ${t.remoteReviewId} is not null`,
    ),
    uniqueIndex('aid_reviews_decision_key').on(t.decisionId),
    index('aid_reviews_applicant_idx').on(t.applicantAccountId),
    index('aid_reviews_sync_idx').on(t.syncAfter).where(sql`${t.syncAfter} is not null`),
    index('aid_reviews_delete_idx')
      .on(t.deleteDataAfter)
      .where(sql`${t.deleteDataAfter} is not null`),
  ],
);
