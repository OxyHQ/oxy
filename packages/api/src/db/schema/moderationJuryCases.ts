/**
 * `moderation_jury_cases` — Oxy's own cases sent to a CrowdSource jury: a copyright
 * counter-notice dispute and the appeal of a statement Oxy itself wrote (an account
 * limitation). Appeals of an APPLICATION's decisions are that application's: it holds the
 * CrowdSource case.
 *
 * A jury case never decides when content comes back — the statute does
 * (docs/moderation/legal-flows-design.md §3.3). It decides the consequences Oxy owns: whether
 * a copyright strike stands, whether an account limitation is lifted.
 *
 * The row holds no content: the case text is composed from the sealed claim and
 * counter-notice when it is sent, and a person's own appeal text is sealed here until then.
 * `id` is the idempotency key on the jury side, so a resend opens no second case.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, integer, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { contentClaimCounterNotices, contentClaims } from './contentClaims';
import { statementsOfReasons } from './statementsOfReasons';
import { users } from './users';

export const MODERATION_JURY_CASE_KINDS = ['copyright_counter_notice', 'statement_appeal'] as const;
export const MODERATION_JURY_CASE_STATUSES = ['sending', 'in_review', 'decided', 'failed'] as const;
export const MODERATION_JURY_OUTCOMES = ['violation', 'no_violation', 'inconclusive'] as const;

export type ModerationJuryOutcome = (typeof MODERATION_JURY_OUTCOMES)[number];

export const moderationJuryCases = pgTable(
  'moderation_jury_cases',
  {
    id: generatedId(),
    kind: text({ enum: MODERATION_JURY_CASE_KINDS }).notNull(),
    /** The person whose decision is reviewed. `CASCADE`: nobody left to rule for. */
    subjectUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    claimId: text().references(() => contentClaims.id, { onDelete: 'restrict' }),
    counterNoticeId: text().references(() => contentClaimCounterNotices.id, {
      onDelete: 'cascade',
    }),
    statementId: text().references(() => statementsOfReasons.id, { onDelete: 'restrict' }),
    /** The person's own words for an appeal, sealed; NULL otherwise. */
    appealCiphertext: text(),
    status: text({ enum: MODERATION_JURY_CASE_STATUSES }).notNull().default('sending'),
    /** CrowdSource's case id; null until it has received the report. */
    remoteCaseId: text(),
    outcome: text({ enum: MODERATION_JURY_OUTCOMES }),
    attempts: integer().notNull().default(0),
    /** When the sweep next acts on it (send or ask); NULL when nothing can change. */
    syncAfter: timestamptz(),
    decidedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'moderation_jury_cases_kind_check',
      sql`${t.kind} in (${sql.raw(inList(MODERATION_JURY_CASE_KINDS))})`,
    ),
    check(
      'moderation_jury_cases_status_check',
      sql`${t.status} in (${sql.raw(inList(MODERATION_JURY_CASE_STATUSES))}) and (${t.status} = 'decided') = (${t.outcome} is not null) and (${t.status} in ('sending', 'failed') or ${t.remoteCaseId} is not null)`,
    ),
    // What the case is about: a counter-notice, or a statement, exactly one.
    check(
      'moderation_jury_cases_subject_check',
      sql`(${t.kind} = 'copyright_counter_notice') = (${t.counterNoticeId} is not null) and (${t.kind} = 'statement_appeal') = (${t.statementId} is not null)`,
    ),
    uniqueIndex('moderation_jury_cases_counter_notice_key')
      .on(t.counterNoticeId)
      .where(sql`${t.counterNoticeId} is not null`),
    // One appeal per statement.
    uniqueIndex('moderation_jury_cases_statement_key')
      .on(t.statementId)
      .where(sql`${t.statementId} is not null`),
    index('moderation_jury_cases_sync_idx').on(t.syncAfter).where(sql`${t.syncAfter} is not null`),
    index('moderation_jury_cases_subject_user_id_idx').on(t.subjectUserId),
    index('moderation_jury_cases_claim_id_idx').on(t.claimId).where(sql`${t.claimId} is not null`),
  ],
);

export type ModerationJuryCaseRow = typeof moderationJuryCases.$inferSelect;
