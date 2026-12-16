/**
 * The only writer of `topic_volumes` and `topic_pair_counts` (oxy ADR 0060,
 * decision 5).
 *
 * A product reports ITEMS — a post, an episode, a listing — each with the topics
 * it carries. Nothing here creates a topic, calls a model or recomputes a
 * relation: it counts, in bulk, and the relation rebuild reads the counts later.
 *
 * ## What one item may contribute
 *
 * At most {@link MAX_TOPICS_PER_ITEM} topics (the heaviest, `pairsFromItem`), so
 * a single long item adds at most 28 pairs. Counting is per ITEM: a topic named
 * twice in one item still counts once, and a pair counts once however many
 * times its two topics co-occur inside the item.
 *
 * ## Two statements per call, never one per pair
 *
 * The batch is folded in memory into a volume per topic and a count per pair,
 * then written with one multi-row `insert … on conflict do update set items =
 * items + excluded.items` per table, in chunks. A single statement may not touch
 * a row twice, which the fold guarantees.
 *
 * ## Unknown topics
 *
 * A topic id that does not exist is dropped, and so is every pair that names it,
 * rather than failing the whole batch on a foreign key: a product may report a
 * topic that was deleted since it resolved it, and one stale id must not lose a
 * batch of good counts. The count of dropped ids is returned so a caller can see
 * it.
 *
 * ## Delivery is at-least-once
 *
 * Counters add, so a retried batch counts twice. A caller reports an item once,
 * when it first has its topics, and does not retry a call that returned.
 */

import { inArray, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { topicPairCounts, topicVolumes } from '../../db/schema/topicRelations';
import { topics } from '../../db/schema/topics';
import { keepHeaviest, pairsOf } from './relatedness';

/** Items one call may carry. Bounds the statement size and the in-memory fold. */
export const MAX_ITEMS_PER_OBSERVATION = 500;

/** Topics one item may contribute (ADR 0060 decision 5). */
export const MAX_TOPICS_PER_ITEM = 8;

/** Rows per insert statement; far below the 65535 bind-parameter limit. */
const ROWS_PER_STATEMENT = 2_000;

export interface ObservedItem {
  readonly topics: readonly { readonly topicId: string; readonly weight?: number }[];
}

export interface ObservationResult {
  /** Items that carried at least one known topic. */
  readonly items: number;
  /** Distinct topic ids that did not exist and were ignored. */
  readonly unknownTopics: number;
  readonly volumesWritten: number;
  readonly pairsWritten: number;
}

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

class TopicObservationService {
  async observe(source: string, items: readonly ObservedItem[]): Promise<ObservationResult> {
    const db = getDb();

    const requested = new Set<string>();
    for (const item of items) for (const t of item.topics) requested.add(t.topicId);
    if (requested.size === 0) {
      return { items: 0, unknownTopics: 0, volumesWritten: 0, pairsWritten: 0 };
    }

    const known = new Set<string>();
    for (const ids of chunk([...requested], ROWS_PER_STATEMENT)) {
      const rows = await db.select({ id: topics.id }).from(topics).where(inArray(topics.id, ids));
      for (const row of rows) known.add(row.id);
    }

    const volumes = new Map<string, number>();
    const pairs = new Map<string, { a: string; b: string; items: number }>();
    let countedItems = 0;

    for (const item of items) {
      const weighted = item.topics
        .filter((t) => known.has(t.topicId))
        .map((t) => ({ topic: t.topicId, weight: t.weight ?? 1 }));
      if (weighted.length === 0) continue;
      countedItems += 1;

      // The topics the item counts are exactly the ones its pairs are built from,
      // so a volume and the pairs under it can never disagree.
      const kept = keepHeaviest(weighted, MAX_TOPICS_PER_ITEM);
      for (const topic of kept) volumes.set(topic, (volumes.get(topic) ?? 0) + 1);
      for (const [a, b] of pairsOf(kept)) {
        const key = `${a}\u0000${b}`;
        const entry = pairs.get(key);
        if (entry) entry.items += 1;
        else pairs.set(key, { a, b, items: 1 });
      }
    }

    for (const rows of chunk([...volumes], ROWS_PER_STATEMENT)) {
      await db
        .insert(topicVolumes)
        .values(rows.map(([topicId, count]) => ({ topicId, source, items: count })))
        .onConflictDoUpdate({
          target: [topicVolumes.topicId, topicVolumes.source],
          set: { items: sql`${topicVolumes.items} + excluded.items`, updatedAt: sql`now()` },
        });
    }
    for (const rows of chunk([...pairs.values()], ROWS_PER_STATEMENT)) {
      await db
        .insert(topicPairCounts)
        .values(rows.map((p) => ({ topicA: p.a, topicB: p.b, source, items: p.items })))
        .onConflictDoUpdate({
          target: [topicPairCounts.topicA, topicPairCounts.topicB, topicPairCounts.source],
          set: { items: sql`${topicPairCounts.items} + excluded.items`, updatedAt: sql`now()` },
        });
    }

    return {
      items: countedItems,
      unknownTopics: requested.size - known.size,
      volumesWritten: volumes.size,
      pairsWritten: pairs.size,
    };
  }
}

export const topicObservationService = new TopicObservationService();
