/**
 * Statements of reasons — DSA art. 17.
 *
 * Whenever content is removed, disabled, demoted or geo-restricted, or an
 * account limited, suspended or terminated, the person it is about is told what
 * was restricted, on what ground, whether by a machine, a jury or an authority,
 * and how to contest it. Every such statement is stored HERE, once, and never
 * edited: the table is the audit record (the DSA transparency database, a
 * court, a regulator), the notification and the email are delivered from it.
 *
 * Two tables:
 *
 *  - `statements_of_reasons` — the statement. **Immutable**: a trigger refuses
 *    DELETE and every UPDATE except the two foreign keys going to NULL when
 *    the account or the application they name is deleted (`SET NULL`). The
 *    statement then survives anonymised, which is what an audit needs.
 *  - `statement_of_reasons_events` — what happened to it afterwards (a contest
 *    opened, decided, the restriction lifted, a withheld notice released).
 *    Append-only for the same reason.
 *
 * Who writes one: Oxy's own flows (a content claim, an authority order, a
 * repeat-infringer suspension) and any first-party application through
 * `POST /moderation/statements` (`routes/moderationStatements.ts`).
 * `services/statementsOfReasons/statementOfReasons.service.ts` is the only
 * writer. The design is in `docs/moderation/legal-flows-design.md`.
 *
 * ## Idempotency
 *
 * `(source_application_id, idempotency_key)` is unique (a NULL application
 * counts as one value), so a caller that retries after a timeout gets the
 * statement it already wrote. `request_digest` is the digest of the request:
 * the same key with a different request is a conflict, never a silent reuse.
 *
 * ## The notice
 *
 * `notice` says whether the person is told now (`deliver`), later
 * (`delayed`, at `deliver_after`) or not at all (`withheld`): an authority
 * order may forbid or delay telling the person (DSA art. 9(5) and 10(5) leave
 * that to the order). The statement is stored either way, so the audit record
 * is complete; only its delivery waits.
 */

import { sql } from '@oxy.so/db/drizzle';
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import {
  type STATEMENT_CONTEST_KINDS,
  STATEMENT_DECISION_BASES,
  STATEMENT_EVENT_TYPES,
  STATEMENT_GROUND_KINDS,
  STATEMENT_NOTICE_MODES,
  STATEMENT_RESTRICTION_TYPES,
  STATEMENT_TRIGGERS,
  type StatementContestHandler,
  type StatementRedressView,
} from '@oxy.so/contracts';
import { createdAt, generatedId, inList, timestamptz } from '@oxy.so/db';
import { applications } from './applications';
import { users } from './users';

/** What a statement records about the content it restricted. */
export interface StatementContentRef {
  applicationId: string | null;
  entityType: string;
  entityId: string;
  fileIds: string[];
}

/** How the statement says the person can contest, as stored. */
export interface StatementContestRecord {
  kind: (typeof STATEMENT_CONTEST_KINDS)[number];
  handler: StatementContestHandler;
  url: string | null;
  deadlineAt: string | null;
  /** Opaque to Oxy; returned only to the application that wrote the statement. */
  reference: Record<string, string> | null;
}

export const statementsOfReasons = pgTable(
  'statements_of_reasons',
  {
    id: generatedId(),
    /** `SOR-XXXX-XXXX`, what the person quotes. */
    reference: text().notNull(),
    /** The first-party application that wrote it; NULL when Oxy itself did (or the application is gone). */
    sourceApplicationId: text().references(() => applications.id, { onDelete: 'set null' }),
    idempotencyKey: text().notNull(),
    requestDigest: text().notNull(),
    /** The person it is about; NULL once the account is deleted. */
    subjectUserId: text().references(() => users.id, { onDelete: 'set null' }),
    restrictionType: text({ enum: STATEMENT_RESTRICTION_TYPES }).notNull(),
    trigger: text({ enum: STATEMENT_TRIGGERS }).notNull(),
    decisionBasis: text({ enum: STATEMENT_DECISION_BASES }).notNull(),
    detectionAutomated: boolean().notNull(),
    decisionAutomated: boolean().notNull(),
    groundKind: text({ enum: STATEMENT_GROUND_KINDS }).notNull(),
    groundCode: text().notNull(),
    legalGround: text(),
    termsGround: text(),
    facts: text().notNull(),
    contentSummary: text(),
    contentRef: jsonb().$type<StatementContentRef>(),
    /** ISO 3166-1 alpha-2 codes the restriction applies in; NULL = worldwide. */
    territorialScope: text().array(),
    effectiveAt: timestamptz().notNull(),
    expiresAt: timestamptz(),
    contest: jsonb().$type<StatementContestRecord>().notNull(),
    redress: jsonb().$type<StatementRedressView[]>().notNull(),
    /** What produced it: `content_claim`, `authority_order`, `crowdsource_decision`, … */
    sourceType: text().notNull(),
    sourceId: text().notNull(),
    notice: text({ enum: STATEMENT_NOTICE_MODES }).notNull().default('deliver'),
    deliverAfter: timestamptz(),
    language: text().notNull().default('en'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('statements_of_reasons_reference_key').on(t.reference),
    uniqueIndex('statements_of_reasons_idempotency_key').on(
      sql`coalesce(${t.sourceApplicationId}, '')`,
      t.idempotencyKey,
    ),
    check(
      'statements_of_reasons_restriction_type_check',
      sql`${t.restrictionType} in (${sql.raw(inList(STATEMENT_RESTRICTION_TYPES))})`,
    ),
    check(
      'statements_of_reasons_trigger_check',
      sql`${t.trigger} in (${sql.raw(inList(STATEMENT_TRIGGERS))})`,
    ),
    check(
      'statements_of_reasons_decision_basis_check',
      sql`${t.decisionBasis} in (${sql.raw(inList(STATEMENT_DECISION_BASES))})`,
    ),
    check(
      'statements_of_reasons_ground_kind_check',
      sql`${t.groundKind} in (${sql.raw(inList(STATEMENT_GROUND_KINDS))})`,
    ),
    check(
      'statements_of_reasons_notice_check',
      sql`${t.notice} in (${sql.raw(inList(STATEMENT_NOTICE_MODES))}) and (${t.notice} = 'delayed') = (${t.deliverAfter} is not null)`,
    ),
    // A statement cites the law for illegal content and the terms for a terms violation.
    check(
      'statements_of_reasons_ground_check',
      sql`(${t.groundKind} = 'illegal_content' and ${t.legalGround} is not null) or (${t.groundKind} = 'terms_violation' and ${t.termsGround} is not null)`,
    ),
    // An automated decision is the only one a machine took; the other bases are people.
    check(
      'statements_of_reasons_automation_check',
      sql`(${t.decisionBasis} = 'automated') = ${t.decisionAutomated}`,
    ),
    // An authority's decision is redressed before the authority, never appealed to a jury.
    check(
      'statements_of_reasons_authority_contest_check',
      sql`(${t.decisionBasis} = 'authority') = (${t.contest}->>'kind' = 'authority_redress')`,
    ),
    check(
      'statements_of_reasons_content_check',
      sql`(left(${t.restrictionType}, 8) = 'account_') = (${t.contentRef} is null)`,
    ),
    check(
      'statements_of_reasons_scope_check',
      sql`${t.territorialScope} is null or cardinality(${t.territorialScope}) between 1 and 250`,
    ),
    // The person's own list, newest first.
    index('statements_of_reasons_subject_created_idx')
      .on(t.subjectUserId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.subjectUserId} is not null`),
    // Audit joins from the thing that caused it.
    index('statements_of_reasons_source_idx').on(t.sourceType, t.sourceId),
    // The FK probe an application's deletion runs (SET NULL).
    index('statements_of_reasons_source_application_idx')
      .on(t.sourceApplicationId)
      .where(sql`${t.sourceApplicationId} is not null`),
  ],
);

export const statementOfReasonsEvents = pgTable(
  'statement_of_reasons_events',
  {
    id: generatedId(),
    /** `RESTRICT`: a statement with a history is never deleted (it never is). */
    statementId: text()
      .notNull()
      .references(() => statementsOfReasons.id, { onDelete: 'restrict' }),
    type: text({ enum: STATEMENT_EVENT_TYPES }).notNull(),
    /** Caller-chosen, so a retried event is the same event. */
    idempotencyKey: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'statement_of_reasons_events_type_check',
      sql`${t.type} in (${sql.raw(inList(STATEMENT_EVENT_TYPES))})`,
    ),
    uniqueIndex('statement_of_reasons_events_idempotency_key').on(t.statementId, t.idempotencyKey),
    index('statement_of_reasons_events_statement_idx').on(t.statementId, t.createdAt, t.id),
  ],
);

export type StatementOfReasonsRow = typeof statementsOfReasons.$inferSelect;
export type StatementOfReasonsEventRow = typeof statementOfReasonsEvents.$inferSelect;
