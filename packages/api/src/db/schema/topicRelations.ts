/**
 * What the shared topic catalogue learns from content (oxy ADR 0060).
 *
 * Three tables, one direction of flow: products REPORT observations, Oxy COUNTS
 * them, and a batch DERIVES the relations from the counts.
 *
 * - `topic_volumes` — how many items carried each topic, per reporting source.
 * - `topic_pair_counts` — how many items carried BOTH topics of a pair, per
 *   source. The pair is stored once, ordered `topic_a < topic_b`, so there is no
 *   `(a, b)` / `(b, a)` duplicate to keep in step; a CHECK enforces the order.
 * - `topic_relations` — the top-K related topics per topic with a score. Derived
 *   and disposable: it is rebuilt from the two tables above, never written by a
 *   request, and a rebuild may delete any row in it.
 *
 * Counters are keyed by the topic the reporter named and never rewritten when two
 * topics are later recognised as one; the canonical topic is resolved when the
 * relations are rebuilt. That is what makes a merge reversible.
 *
 * `source` is a free identifier of the reporting product (`mention`, a news app),
 * not a closed set: a new product must not need a migration to start reporting.
 * It is bounded by a length CHECK so a bad caller cannot fill the key space.
 *
 * `topic_merges` is the ledger of the automatic merges (ADR 0060): one row per
 * decision, kept after it is undone, so the history of a pair is never lost and
 * a recently reverted pair is not merged again at once.
 *
 * Deleting a topic cascades to its counters and relations: a counter for a topic
 * that no longer exists is not evidence of anything.
 */

import { sql } from '@oxy.so/db/drizzle';
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';
import { TOPIC_OBSERVATION_SOURCE_MAX_LENGTH } from '@oxy.so/contracts';
import { topics } from './topics';

export const topicVolumes = pgTable(
  'topic_volumes',
  {
    topicId: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    source: text().notNull(),
    items: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'topic_volumes_pkey', columns: [t.topicId, t.source] }),
    check('topic_volumes_items_check', sql`${t.items} >= 0`),
    check(
      'topic_volumes_source_check',
      sql`char_length(${t.source}) between 1 and ${sql.raw(String(TOPIC_OBSERVATION_SOURCE_MAX_LENGTH))}`,
    ),
  ],
);

export const topicPairCounts = pgTable(
  'topic_pair_counts',
  {
    topicA: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    topicB: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    source: text().notNull(),
    items: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'topic_pair_counts_pkey', columns: [t.topicA, t.topicB, t.source] }),
    // The primary key serves lookups by `topic_a`. `topic_b` needs its own index:
    // the rebuild reads a topic's pairs from either side, and a foreign key is not
    // indexed by Postgres on its own.
    index('topic_pair_counts_topic_b_idx').on(t.topicB),
    check('topic_pair_counts_order_check', sql`${t.topicA} < ${t.topicB}`),
    check('topic_pair_counts_items_check', sql`${t.items} >= 1`),
    check(
      'topic_pair_counts_source_check',
      sql`char_length(${t.source}) between 1 and ${sql.raw(String(TOPIC_OBSERVATION_SOURCE_MAX_LENGTH))}`,
    ),
  ],
);

export const topicRelations = pgTable(
  'topic_relations',
  {
    topicId: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    relatedTopicId: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    /** The weaker direction of the Beta-posterior conditional, in (0, 1). */
    score: doublePrecision().notNull(),
    /** Items that carried both topics, summed over sources. */
    cooccurrence: integer().notNull(),
    /** When the batch that produced this row ran. One value per rebuild. */
    computedAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ name: 'topic_relations_pkey', columns: [t.topicId, t.relatedTopicId] }),
    // `related` is "this topic's strongest relations": one indexed read, already ordered.
    index('topic_relations_topic_score_idx').on(t.topicId, sql`${t.score} desc`),
    index('topic_relations_related_topic_idx').on(t.relatedTopicId),
    check('topic_relations_not_self_check', sql`${t.topicId} <> ${t.relatedTopicId}`),
    check('topic_relations_score_check', sql`${t.score} > 0 and ${t.score} <= 1`),
    check('topic_relations_cooccurrence_check', sql`${t.cooccurrence} >= 1`),
  ],
);

/** How a merge decision ended up. */
export const TOPIC_MERGE_STATUSES = ['active', 'reverted'] as const;

/** Why a live merge was undone. */
export const TOPIC_MERGE_REVERT_REASONS = [
  'evidence-dropped',
  'ambiguous',
  'too-little-evidence',
] as const;

export const topicMerges = pgTable(
  'topic_merges',
  {
    id: generatedId(),
    /** The topic that was folded into another. Its own row is untouched. */
    topicId: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    /** The canonical topic it was folded into. */
    intoTopicId: text()
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    status: text({ enum: TOPIC_MERGE_STATUSES }).notNull().default('active'),
    /** Context similarity at the time of the decision, in [0, 1]. */
    score: doublePrecision().notNull(),
    /** What the decision rested on: shared neighbours, the volumes, the thresholds. */
    evidence: jsonb().notNull(),
    mergedAt: timestamptz().notNull(),
    revertedAt: timestamptz(),
    revertReason: text({ enum: TOPIC_MERGE_REVERT_REASONS }),
    /** The score at the last re-check, so the ledger shows a merge weakening before it is undone. */
    lastScore: doublePrecision(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One live merge per topic: `merged_into_id` can only point one way.
    uniqueIndex('topic_merges_one_active_idx').on(t.topicId).where(sql`${t.status} = 'active'`),
    index('topic_merges_into_topic_idx').on(t.intoTopicId),
    // "Was this pair reverted recently?" is the cooldown check.
    index('topic_merges_reverted_idx').on(t.revertedAt).where(sql`${t.status} = 'reverted'`),
    check('topic_merges_status_check', sql`${t.status} in (${sql.raw("'active', 'reverted'")})`),
    check(
      'topic_merges_revert_reason_check',
      sql`${t.revertReason} is null or ${t.revertReason} in (${sql.raw("'evidence-dropped', 'ambiguous', 'too-little-evidence'")})`,
    ),
    check(
      'topic_merges_reverted_consistent_check',
      sql`(${t.status} = 'active' and ${t.revertedAt} is null and ${t.revertReason} is null) or (${t.status} = 'reverted' and ${t.revertedAt} is not null)`,
    ),
    check('topic_merges_not_self_check', sql`${t.topicId} <> ${t.intoTopicId}`),
    check('topic_merges_score_check', sql`${t.score} >= 0 and ${t.score} <= 1`),
  ],
);
