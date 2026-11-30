/**
 * What the shared topic catalogue learns, as one batch (oxy ADR 0060).
 *
 * Two steps over the counters products report, in this order, inside ONE
 * transaction that holds a fleet-wide advisory lock (every task schedules the run;
 * one at a time gets the lock, the others return `locked`):
 *
 * 1. **Rebuild the relations** (`topic_relations`): fold the pair counters onto
 *    canonical topics, score them with `relatedness.ts`, keep the top K per topic.
 *    The new rows replace the old ones in the same transaction, so a reader sees
 *    the previous set or the next, never half of either.
 * 2. **Evaluate the merges**: score the topics whose names allow it with
 *    `topicMerge.ts`, merge the clear cases and undo the live merges whose
 *    evidence is gone. A run that changes a merge rebuilds the relations once
 *    more, because they are read on canonical topics.
 *
 * ## Counters are never rewritten
 *
 * A merge is a pointer (`topics.merged_into_id`). The counters stay on the topic
 * a product named, and are FOLDED onto the canonical one here, in SQL, each run.
 * That is what makes a revert exact: clear the pointer and the next rebuild sees
 * the two topics apart again, with nothing to restore.
 *
 * ## The fold is an approximation, on purpose
 *
 * A canonical topic's volume is the sum of its members' volumes minus the items
 * that carried two of them (inclusion–exclusion to second order), and a folded
 * pair count is the sum of its members' counts, clamped to the smaller folded
 * volume. With three or more members of one topic that is slightly generous,
 * which only ever makes a relation look a little stronger, never invents one.
 */

import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { getEnvBoolean } from '../../config/env';
import { getDb } from '../../config/postgres';
import { topicMerges, topicRelations } from '../../db/schema/topicRelations';
import { topics } from '../../db/schema/topics';
import { logger } from '../../utils/logger';
import { type PeriodicJob, schedulePeriodicJob } from '../../utils/periodicJobs';
import {
  buildRelations,
  DEFAULT_MIN_COOCCURRENCE,
  DEFAULT_TOP_K,
  type CooccurrenceEdge,
} from './relatedness';
import {
  contextSimilarity,
  DEFAULT_MERGE_CONFIG,
  decideMerges,
  lexicalCandidates,
  type MergeConfig,
  type MergeTopic,
} from './topicMerge';

/** Advisory lock key: one learning run fleet-wide. */
const LEARNING_LOCK_NAMESPACE = 'oxy:topic-learning';

/** The longest one statement of a run may take. */
const LEARNING_STATEMENT_TIMEOUT = '120s';

/** After a failed run (a timeout on a starved database, most likely) the schedule rests this long. */
export const TOPIC_LEARNING_REST_AFTER_FAILURE_MS = 12 * 60 * 60 * 1000;

/** Rows per insert statement. */
const ROWS_PER_STATEMENT = 2_000;

/** The topic types a merge may touch; categories are an editorial list. */
const MERGEABLE_TYPES = ['topic', 'entity'] as const;

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

export interface LearningSummary {
  readonly status: 'ok' | 'locked';
  readonly relations: number;
  readonly merged: number;
  readonly reverted: number;
}

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

class TopicLearningService {
  async run(
    options: { now?: Date; mergeConfig?: MergeConfig; minCooccurrence?: number } = {},
  ): Promise<LearningSummary> {
    const now = options.now ?? new Date();
    return getDb().transaction(async (tx) => {
      const [lock] = await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${LEARNING_LOCK_NAMESPACE}, 0)) as locked`,
      );
      if (lock?.locked !== true) return { status: 'locked', relations: 0, merged: 0, reverted: 0 };
      // Bounded, because this shares one database with every product: a statement
      // that runs long under load is abandoned, and the schedule rests (below).
      await tx.execute(
        sql`select set_config('statement_timeout', ${LEARNING_STATEMENT_TIMEOUT}, true)`,
      );

      let relations = await this.rebuildRelations(tx, now, options.minCooccurrence);
      const { merged, reverted } = await this.evaluateMerges(
        tx,
        now,
        options.mergeConfig ?? DEFAULT_MERGE_CONFIG,
      );
      if (merged + reverted > 0) {
        relations = await this.rebuildRelations(tx, now, options.minCooccurrence);
      }
      logger.info('topics.learning.run', { relations, merged, reverted });
      return { status: 'ok', relations, merged, reverted };
    });
  }

  /**
   * Replaces `topic_relations` with the relations the counters support now.
   * Returns the number of rows written.
   */
  async rebuildRelations(
    tx: Tx,
    computedAt: Date,
    minCooccurrence = DEFAULT_MIN_COOCCURRENCE,
  ): Promise<number> {
    // Counters folded onto canonical topics in SQL, so memory holds only the
    // pairs that can qualify, however many raw pairs exist.
    const pairRows = await tx.execute<{ a: string; b: string; co: number | string }>(sql`
      select least(f.ca, f.cb) as a, greatest(f.ca, f.cb) as b, sum(f.items) as co
      from (
        select coalesce(ta.merged_into_id, pc.topic_a) as ca,
               coalesce(tb.merged_into_id, pc.topic_b) as cb,
               pc.items
        from topic_pair_counts pc
        join topics ta on ta.id = pc.topic_a
        join topics tb on tb.id = pc.topic_b
      ) f
      where f.ca <> f.cb
      group by 1, 2
      having sum(f.items) >= ${minCooccurrence}
    `);

    const volumeRows = await tx.execute<{ topic_id: string; items: number | string }>(sql`
      select coalesce(t.merged_into_id, v.topic_id) as topic_id, sum(v.items) as items
      from topic_volumes v
      join topics t on t.id = v.topic_id
      group by 1
    `);
    // Items that carried two members of one canonical topic were counted once per
    // member in the sum above.
    const overlapRows = await tx.execute<{ topic_id: string; items: number | string }>(sql`
      select coalesce(ta.merged_into_id, pc.topic_a) as topic_id, sum(pc.items) as items
      from topic_pair_counts pc
      join topics ta on ta.id = pc.topic_a
      join topics tb on tb.id = pc.topic_b
      where coalesce(ta.merged_into_id, pc.topic_a) = coalesce(tb.merged_into_id, pc.topic_b)
      group by 1
    `);

    const volumes = new Map<string, number>();
    for (const row of volumeRows) volumes.set(row.topic_id, Number(row.items));
    for (const row of overlapRows) {
      volumes.set(row.topic_id, Math.max(1, (volumes.get(row.topic_id) ?? 0) - Number(row.items)));
    }

    const edges: CooccurrenceEdge[] = [];
    for (const row of pairRows) {
      const volumeA = volumes.get(row.a);
      const volumeB = volumes.get(row.b);
      if (volumeA === undefined || volumeB === undefined) continue;
      edges.push({
        a: row.a,
        b: row.b,
        count: Math.min(Number(row.co), volumeA, volumeB),
      });
    }
    const built = buildRelations(
      edges.filter((e) => e.count >= minCooccurrence),
      volumes,
      { minCooccurrence, topK: DEFAULT_TOP_K },
    );

    const rows = [...built].flatMap(([topicId, related]) =>
      related.map((r) => ({
        topicId,
        relatedTopicId: r.topic,
        score: r.score,
        cooccurrence: r.cooccurrence,
        computedAt,
      })),
    );
    for (const batch of chunk(rows, ROWS_PER_STATEMENT)) {
      await tx
        .insert(topicRelations)
        .values(batch)
        .onConflictDoUpdate({
          target: [topicRelations.topicId, topicRelations.relatedTopicId],
          set: {
            score: sql`excluded.score`,
            cooccurrence: sql`excluded.cooccurrence`,
            computedAt: sql`excluded.computed_at`,
          },
        });
    }
    // Whatever this run did not write is no longer supported by the counters.
    await tx.delete(topicRelations).where(ne(topicRelations.computedAt, computedAt));
    return rows.length;
  }

  /** Applies the merge algorithm to the catalogue. */
  async evaluateMerges(
    tx: Tx,
    now: Date,
    config: MergeConfig,
  ): Promise<{ merged: number; reverted: number }> {
    const live = await tx
      .select({
        id: topicMerges.id,
        topicId: topicMerges.topicId,
        intoTopicId: topicMerges.intoTopicId,
      })
      .from(topicMerges)
      .where(eq(topicMerges.status, 'active'));

    const named = await tx
      .select({ id: topics.id, type: topics.type, name: topics.name })
      .from(topics)
      .where(and(eq(topics.isActive, true), inArray(topics.type, [...MERGEABLE_TYPES])))
      .orderBy(asc(topics.id));

    // Only topics some name can merge into, or that are already merged, need their
    // neighbourhood read.
    const lexical = lexicalCandidates(named);
    const wanted = new Set<string>();
    for (const [source, targets] of lexical) {
      wanted.add(source);
      for (const t of targets) wanted.add(t);
    }
    for (const m of live) {
      wanted.add(m.topicId);
      wanted.add(m.intoTopicId);
    }
    if (wanted.size === 0) return { merged: 0, reverted: 0 };

    const ids = [...wanted];
    const mergeTopics = await this.loadMergeTopics(tx, ids, new Map(named.map((n) => [n.id, n])));

    const recent = await tx
      .select({
        topicId: topicMerges.topicId,
        intoTopicId: topicMerges.intoTopicId,
        revertedAt: topicMerges.revertedAt,
      })
      .from(topicMerges)
      .where(
        and(
          eq(topicMerges.status, 'reverted'),
          gt(topicMerges.revertedAt, new Date(now.getTime() - config.cooldownMs)),
        ),
      );

    const decisions = decideMerges({
      topics: mergeTopics,
      live,
      recentReverts: recent.flatMap((r) =>
        r.revertedAt
          ? [{ topicId: r.topicId, intoTopicId: r.intoTopicId, revertedAt: r.revertedAt }]
          : [],
      ),
      now,
      config,
    });

    const byId = new Map(mergeTopics.map((t) => [t.id, t]));
    const ledgerOf = new Map(live.map((m) => [m.topicId, m.id]));

    for (const r of decisions.revert) {
      const ledgerId = ledgerOf.get(r.topicId);
      if (!ledgerId) continue;
      const [row] = await tx
        .select({ evidence: topicMerges.evidence })
        .from(topicMerges)
        .where(eq(topicMerges.id, ledgerId))
        .limit(1);
      await tx
        .update(topicMerges)
        .set({ status: 'reverted', revertedAt: now, revertReason: r.reason, lastScore: r.score })
        .where(eq(topicMerges.id, ledgerId));
      await tx.update(topics).set({ mergedIntoId: null }).where(eq(topics.id, r.topicId));
      const alias = (row?.evidence as { aliasAdded?: string } | undefined)?.aliasAdded;
      if (alias) {
        await tx
          .update(topics)
          .set({ aliases: sql`array_remove(${topics.aliases}, ${alias})` })
          .where(eq(topics.id, r.intoTopicId));
      }
    }

    // Re-scoring is recorded for the merges that stay, so the ledger shows one
    // weakening before it is undone.
    const reverting = new Set(decisions.revert.map((r) => r.topicId));
    for (const m of live) {
      if (reverting.has(m.topicId)) continue;
      const source = byId.get(m.topicId);
      const target = byId.get(m.intoTopicId);
      if (!source || !target) continue;
      await tx
        .update(topicMerges)
        .set({ lastScore: contextSimilarity(source, target, config).score })
        .where(eq(topicMerges.id, m.id));
    }

    for (const d of decisions.merge) {
      const source = byId.get(d.topicId);
      const target = byId.get(d.intoTopicId);
      if (!source || !target) continue;
      const [targetRow] = await tx
        .select({ aliases: topics.aliases })
        .from(topics)
        .where(eq(topics.id, target.id))
        .limit(1);
      const addAlias = !(targetRow?.aliases ?? []).includes(source.name);
      await tx.insert(topicMerges).values({
        topicId: source.id,
        intoTopicId: target.id,
        status: 'active',
        score: d.score,
        lastScore: d.score,
        evidence: {
          sharedNeighbours: d.sharedNeighbours,
          volumes: { source: source.volume, target: target.volume },
          thresholds: {
            merge: config.mergeThreshold,
            unmerge: config.unmergeThreshold,
            margin: config.margin,
          },
          ...(addAlias ? { aliasAdded: source.name } : {}),
        },
        mergedAt: now,
      });
      await tx.update(topics).set({ mergedIntoId: target.id }).where(eq(topics.id, source.id));
      if (addAlias) {
        await tx
          .update(topics)
          .set({ aliases: sql`array_append(${topics.aliases}, ${source.name})` })
          .where(eq(topics.id, target.id));
      }
    }

    return { merged: decisions.merge.length, reverted: decisions.revert.length };
  }

  /**
   * Volume and neighbourhood of each wanted topic, from the RAW counters: a topic's
   * own context, not the merged view, so a live merge can be judged on what its
   * own content says. Neighbours are folded onto canonical topics.
   */
  private async loadMergeTopics(
    tx: Tx,
    ids: string[],
    names: Map<string, { id: string; type: string; name: string }>,
  ): Promise<MergeTopic[]> {
    const volumes = new Map<string, number>();
    for (const batch of chunk(ids, ROWS_PER_STATEMENT)) {
      const rows = await tx.execute<{ topic_id: string; items: number | string }>(sql`
        select topic_id, sum(items) as items from topic_volumes
        where topic_id = any(${sql.param(batch)}::text[]) group by topic_id
      `);
      for (const r of rows) volumes.set(r.topic_id, Number(r.items));
    }

    const canonical = new Map<string, string>();
    const merged = await tx
      .select({ id: topics.id, into: topics.mergedIntoId })
      .from(topics)
      .where(sql`${topics.mergedIntoId} is not null`);
    for (const m of merged) if (m.into) canonical.set(m.id, m.into);

    const contexts = new Map<string, Map<string, number>>();
    for (const batch of chunk(ids, ROWS_PER_STATEMENT)) {
      const rows = await tx.execute<{ topic_id: string; other: string; co: number | string }>(sql`
        select topic_id, other, sum(items) as co from (
          select topic_a as topic_id, topic_b as other, items from topic_pair_counts
            where topic_a = any(${sql.param(batch)}::text[])
          union all
          select topic_b as topic_id, topic_a as other, items from topic_pair_counts
            where topic_b = any(${sql.param(batch)}::text[])
        ) p group by topic_id, other
      `);
      for (const r of rows) {
        const volume = volumes.get(r.topic_id) ?? 0;
        if (volume === 0) continue;
        const neighbour = canonical.get(r.other) ?? r.other;
        const context = contexts.get(r.topic_id) ?? new Map<string, number>();
        context.set(neighbour, (context.get(neighbour) ?? 0) + Number(r.co) / volume);
        contexts.set(r.topic_id, context);
      }
    }

    return ids.flatMap((id) => {
      const named = names.get(id);
      if (!named) return [];
      return [
        {
          id,
          type: named.type,
          name: named.name,
          volume: volumes.get(id) ?? 0,
          context: contexts.get(id) ?? new Map<string, number>(),
        },
      ];
    });
  }
}

export const topicLearningService = new TopicLearningService();

/** How often the fleet relearns. Every task registers; the advisory lock lets one run. */
export const TOPIC_LEARNING_INTERVAL_MS = 6 * 60 * 60 * 1000;
const TOPIC_LEARNING_FIRST_RUN_DELAY_MS = 10 * 60 * 1000;

/**
 * Register the fleet-wide schedule. `TOPIC_LEARNING_ENABLED=false` is the off
 * switch: the counters keep filling, nothing is derived from them, and every
 * merge already made stays as it is.
 */
export function startTopicLearningSchedule(): PeriodicJob | undefined {
  if (!getEnvBoolean('TOPIC_LEARNING_ENABLED', true)) {
    logger.info('topics.learning.disabled');
    return undefined;
  }
  // A background job backs off when the database is already struggling: a failed
  // run is not retried at the next tick but after a long rest.
  let restUntil = 0;
  return schedulePeriodicJob({
    failureMessage: 'topics.learning.failed',
    intervalMs: TOPIC_LEARNING_INTERVAL_MS,
    firstRunDelayMs: TOPIC_LEARNING_FIRST_RUN_DELAY_MS,
    run: async () => {
      if (Date.now() < restUntil) return;
      try {
        await topicLearningService.run();
      } catch (error) {
        restUntil = Date.now() + TOPIC_LEARNING_REST_AFTER_FAILURE_MS;
        throw error;
      }
    },
  });
}
