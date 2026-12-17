/**
 * What an Oxy aid program decided about a person (ADR 0071). A row is never
 * edited: a changed decision is a new row that names the one it supersedes.
 *
 * There is no column for ethos, civic standing or vouches, and there must
 * never be one: they do not decide who receives aid (EU AI Act art. 5; GDPR
 * art. 22). `aidEthosBoundary.test.ts` pins this.
 */
import { sql } from '@oxy.so/db/drizzle';
import {
  type AnyPgColumn,
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import { AID_OUTCOMES, type AidRule } from '@oxy.so/contracts';
import { createdAt, generatedId } from '@oxy.so/db';
import { users } from './users';

export const aidDecisions = pgTable(
  'aid_decisions',
  {
    id: generatedId(),
    programKey: text().notNull(),
    programName: text().notNull(),
    applicantAccountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    outcome: text({ enum: AID_OUTCOMES }).notNull(),
    criteriaVersion: text().notNull(),
    /** The need criteria applied, as they read then: a snapshot, never a join. */
    rules: jsonb().$type<AidRule[]>().notNull(),
    reason: text().notNull(),
    /** BCP 47 language of the reason and the rules: a review draws jurors who read it. */
    language: text().notNull(),
    /**
     * The Oxy staff person who signed. Required for a denial: no program or
     * formula denies alone (GDPR art. 22). Not a foreign key, because the
     * signature outlives the staff account.
     */
    signedByAccountId: text(),
    supersedesDecisionId: text().references((): AnyPgColumn => aidDecisions.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    check('aid_decisions_outcome_check', sql`${t.outcome} in ('granted', 'denied')`),
    check(
      'aid_decisions_denial_signed_check',
      sql`${t.outcome} <> 'denied' or ${t.signedByAccountId} is not null`,
    ),
    check('aid_decisions_rules_check', sql`jsonb_array_length(${t.rules}) >= 1`),
    index('aid_decisions_applicant_idx').on(t.applicantAccountId, t.createdAt),
    uniqueIndex('aid_decisions_supersedes_key').on(t.supersedesDecisionId),
  ],
);
