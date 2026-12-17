/**
 * `moderation_directives` — what Oxy tells an application to do with content
 * the application hosts and Oxy does not: a post taken down after a DMCA notice,
 * a post an authority's order geo-restricts, the undoing of either.
 *
 * Oxy Files' own bytes never need one (`file.blocked` already reaches the
 * application with its references). A directive is for the rest — a Mention
 * post, text included — and it is how the "no one reviews" rule reaches an
 * application: the application reads its directives (`GET
 * /moderation/directives?after=<id>`, a cursor, at most every minute), acts, and
 * acknowledges (`POST …/:id/ack`), and an acknowledgement is what lets Oxy
 * confirm the effect to an authority and learn who to tell.
 *
 * ## Append-only, versioned
 *
 * A directive is never edited or deleted: the state of an entity is its latest
 * directive, a `restore` names the one it undoes (`supersedes_id`). A trigger
 * refuses everything but the application's acknowledgement (`acked_at`, `ack`)
 * and the statement id Oxy fills in once the author is known. There is NO
 * retention sweep: the feed is the application's source of truth and the record
 * of what Oxy ordered.
 */

import { sql } from '@oxy.so/db/drizzle';
import { type AnyPgColumn, check, index, jsonb, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { MODERATION_DIRECTIVE_ACTIONS } from '@oxy.so/contracts';
import { createdAt, generatedId, inList, timestamptz } from '@oxy.so/db';
import { applications } from './applications';
import { statementsOfReasons } from './statementsOfReasons';

export interface ModerationDirectiveAckRecord {
  outcome: 'applied' | 'already' | 'not_found';
  appliedAt: string | null;
  authorUserId: string | null;
  fileIds: string[];
}

export const moderationDirectives = pgTable(
  'moderation_directives',
  {
    /** uuid v7: time-ordered, and the feed's cursor. */
    id: generatedId(),
    /** The application that must act. `CASCADE`: an application that is gone has nothing to enforce. */
    applicationId: text()
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    action: text({ enum: MODERATION_DIRECTIVE_ACTIONS }).notNull(),
    /** In the application's own namespace; `account` for an account. */
    entityType: text().notNull(),
    entityId: text().notNull(),
    /** ISO 3166-1 alpha-2 codes a `geo_restrict` applies in; NULL for the others. */
    scopeCountries: text().array(),
    /** What caused it: `content_claim`, `authority_order`. */
    sourceType: text().notNull(),
    sourceId: text().notNull(),
    /** The statement the author is told with; set when it exists. `SET NULL` never fires (statements are not deleted). */
    statementId: text().references(() => statementsOfReasons.id, { onDelete: 'set null' }),
    effectiveAt: timestamptz().notNull(),
    expiresAt: timestamptz(),
    /** The directive a `restore` undoes. */
    supersedesId: text().references((): AnyPgColumn => moderationDirectives.id, {
      onDelete: 'restrict',
    }),
    ackedAt: timestamptz(),
    ack: jsonb().$type<ModerationDirectiveAckRecord>(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'moderation_directives_action_check',
      sql`${t.action} in (${sql.raw(inList(MODERATION_DIRECTIVE_ACTIONS))})`,
    ),
    // Territory iff it is a territorial restriction; a restore names what it undoes.
    check(
      'moderation_directives_scope_check',
      sql`(${t.action} = 'geo_restrict') = (${t.scopeCountries} is not null) and (${t.scopeCountries} is null or cardinality(${t.scopeCountries}) between 1 and 250)`,
    ),
    check(
      'moderation_directives_supersedes_check',
      sql`(${t.action} = 'restore') = (${t.supersedesId} is not null)`,
    ),
    check('moderation_directives_ack_check', sql`(${t.ackedAt} is null) = (${t.ack} is null)`),
    // The feed: one application's directives after a cursor, oldest first.
    index('moderation_directives_application_id_idx').on(t.applicationId, t.id),
    // "Is anything still restricting this entity": the latest directive per entity.
    index('moderation_directives_entity_idx').on(t.applicationId, t.entityType, t.entityId, t.id),
    // Audit joins from the thing that caused it.
    index('moderation_directives_source_idx').on(t.sourceType, t.sourceId),
    // Directives an application has not yet acknowledged.
    index('moderation_directives_unacked_idx')
      .on(t.applicationId, t.id)
      .where(sql`${t.ackedAt} is null`),
  ],
);

export type ModerationDirectiveRow = typeof moderationDirectives.$inferSelect;
