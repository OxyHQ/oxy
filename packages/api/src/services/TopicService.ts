/**
 * Topic taxonomy service.
 *
 * ## The text search
 *
 * Search runs against a WEIGHTED text index
 * (`{name: 10, displayName: 8, aliases: 5, description: 1}`) and sorts by rank.
 * Two properties matter, and neither is what the obvious Postgres spelling
 * gives you:
 *
 * 1. **The weights.** `ts_rank`'s DEFAULT weight array is `{0.1, 0.2, 0.4, 1.0}`,
 *    which orders the four fields the same way but does not reproduce these
 *    RATIOS. {@link SEARCH_RANK_WEIGHTS} is `{1, 5, 8, 10}` normalized,
 *    passed explicitly — see the note in `db/schema/topics.ts`, which says
 *    outright that ranking with the defaults compiles, runs, and quietly
 *    returns a different order.
 * 2. **OR semantics.** A multi-word search is OR over its terms.
 *    `plainto_tsquery` / `websearch_to_tsquery` both build AND, so using either
 *    directly would make a two-word query answer a strictly NARROWER question
 *    while looking correct.
 *    {@link searchTsQuery} therefore lets `plainto_tsquery` do the parsing,
 *    stemming and stop-word removal and then rewrites its `&` connectives to
 *    `|`. That rewrite is exact rather than approximate: `plainto_tsquery`
 *    emits nothing but quoted lexemes joined by `&`, and `&` cannot appear
 *    inside a lexeme because the parser drops it as a non-word character.
 *
 * A stop-words-only query produces the empty tsquery, which `@@` never matches,
 * so the result is empty.
 *
 * ## Normalization is re-applied HERE
 *
 * `topics.name` / `.slug` are stored trimmed and lower-cased, Postgres has no
 * column-level counterpart (`schema/CONVENTIONS.md`), and they are compared as
 * stored. {@link TopicService.findOrCreate} is the only writer
 * of either, so it is the one place that must keep normalizing.
 */

import {
  and,
  asc,
  countDistinct,
  eq,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import type { SelectedRow } from '@oxy.so/db';
import { topicRelations } from '../db/schema/topicRelations';
import { normalizeName, slugify } from './topics/topicNames';
import { topics, type TOPIC_SOURCES, type TOPIC_TYPES } from '../db/schema/topics';

/** The `topics.type` closed value set, derived from the column itself. */
export type TopicType = (typeof TOPIC_TYPES)[number];
/** The `topics.source` closed value set, derived from the column itself. */
export type TopicSource = (typeof TOPIC_SOURCES)[number];

/** A locale's overlay for {@link TopicService.localizeTopics}. */
export interface TopicTranslation {
  displayName: string;
  description?: string;
}

/**
 * A topic as every `/topics` response serialises it.
 *
 * `_id` rather than `id`, and no `id` alongside it, because the routes served
 * `.lean()` documents: `.lean()` bypasses the model's `toJSON` transform, so
 * the wire has always carried `_id` and never the `id` virtual. Preserved
 * verbatim — the apps consuming `/topics` are not being rebuilt for this port.
 *
 * `__v` is the one field deliberately dropped: it is forbidden by the migration
 * contract, it was always `0`, and it carries no information a client can act
 * on.
 */
export interface TopicRecord {
  _id: string;
  name: string;
  slug: string;
  displayName: string;
  description: string;
  type: TopicType;
  source: TopicSource;
  aliases: string[];
  parentTopicId?: string;
  icon?: string;
  image?: string;
  isActive: boolean;
  translations?: Record<string, TopicTranslation>;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * `{name: 10, displayName: 8, aliases: 5, description: 1}` normalized,
 * ordered `{D, C, B, A}` as `ts_rank` requires — so `A` (weight 1.0) is `name`,
 * matching the `setweight` order the generated `search_vector` is built with.
 */
const SEARCH_RANK_WEIGHTS = '{0.1, 0.5, 0.8, 1.0}';

/** English, spelled as a LITERAL configuration. */
const SEARCH_CONFIGURATION = 'english';

/** Every column a `/topics` response reads. */
const TOPIC_COLUMNS = {
  id: topics.id,
  name: topics.name,
  slug: topics.slug,
  displayName: topics.displayName,
  description: topics.description,
  type: topics.type,
  source: topics.source,
  aliases: topics.aliases,
  parentTopicId: topics.parentTopicId,
  mergedIntoId: topics.mergedIntoId,
  icon: topics.icon,
  image: topics.image,
  isActive: topics.isActive,
  translations: topics.translations,
  createdAt: topics.createdAt,
  updatedAt: topics.updatedAt,
} as const;

type TopicRow = SelectedRow<typeof TOPIC_COLUMNS>;

/**
 * `translations` is `jsonb`, so it arrives as a plain object or NULL. A value that is not an
 * object is rejected by `topics_translations_object_check` at write time, so
 * the only shapes reachable here are "object" and "absent".
 */
function toTranslations(value: unknown): Record<string, TopicTranslation> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, TopicTranslation>;
}

/**
 * Row → wire document.
 *
 * NULL becomes ABSENT for the four optionals — a client that iterates keys, or
 * spreads the object, must not see `icon: null` where it expects nothing.
 *
 * `description` is the one exception and it is deliberate: the wire always
 * carries a string, so a NULL is coalesced to `''` rather than dropped. Dropping it would break `topic.description.length` at
 * every caller.
 */
function toTopicRecord(row: TopicRow): TopicRecord {
  return {
    _id: row.id,
    name: row.name,
    slug: row.slug,
    displayName: row.displayName,
    description: row.description ?? '',
    type: row.type,
    source: row.source,
    aliases: row.aliases,
    ...(row.parentTopicId !== null ? { parentTopicId: row.parentTopicId } : {}),
    ...(row.icon !== null ? { icon: row.icon } : {}),
    ...(row.image !== null ? { image: row.image } : {}),
    isActive: row.isActive,
    ...(toTranslations(row.translations) ? { translations: toTranslations(row.translations) } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The OR-semantics tsquery for a user-supplied search string. See the header
 * for why the connective is rewritten rather than the query hand-built.
 */
function searchTsQuery(query: string): SQL<unknown> {
  return sql`replace(plainto_tsquery(${SEARCH_CONFIGURATION}, ${query})::text, '&', '|')::tsquery`;
}

/** The search rank, with {@link SEARCH_RANK_WEIGHTS}. */
function searchRank(query: string): SQL<number> {
  return sql<number>`ts_rank(${sql.raw(`'${SEARCH_RANK_WEIGHTS}'::float4[]`)}, ${topics.searchVector}, ${searchTsQuery(query)})`;
}

interface ListOptions {
  type?: TopicType;
  query?: string;
  limit?: number;
  offset?: number;
}

class TopicService {
  /**
   * Find or create one topic. See {@link TopicService.resolveMany}: this is the
   * single-name case of it, so the two cannot resolve a name differently.
   */
  async findOrCreate(
    name: string,
    type: TopicType,
    source: TopicSource,
    displayName?: string,
  ): Promise<TopicRecord> {
    const resolved = await this.resolveMany([{ name, type, displayName }], source);
    const topic = resolved.get(normalizeName(name));
    if (!topic) throw new Error(`Topic "${normalizeName(name)}" could not be created or resolved`);
    return topic;
  }

  /**
   * Batch resolve/create topics. Deduplicates input names and returns a
   * Map keyed by the lower-cased, trimmed input name.
   */
  async resolveNames(
    names: Array<{ name: string; type: TopicType }>,
    source: TopicSource = 'ai',
  ): Promise<Map<string, TopicRecord>> {
    return this.resolveMany(names, source);
  }

  /**
   * The one resolution path: ONE read for every name, ONE insert for the ones
   * nobody has, and one re-read only for the rows a concurrent writer won.
   *
   * A name resolves to an existing topic when ANY of these hold, in this order:
   *
   * 1. the stored `name` equals it (the identity);
   * 2. its URL handle equals the stored `slug` — `Pedro Sánchez` and
   *    `pedro sanchez` are one topic, and so are `Node.js` and `node js`;
   * 3. it is one of a topic's `aliases` — how a name the catalogue has learned
   *    (or an editor has said) means another topic reaches that topic.
   *
   * An existing topic is returned untouched, whatever `type` the caller asked
   * for: the type is decided once, when the topic is created.
   *
   * `on conflict do nothing` with no target swallows a name OR slug race, and the
   * follow-up read finds the winner; under READ COMMITTED the insert has already
   * waited for a concurrent inserter to commit, so the winner is visible.
   */
  private async resolveMany(
    entries: Array<{ name: string; type: TopicType; displayName?: string }>,
    source: TopicSource,
  ): Promise<Map<string, TopicRecord>> {
    const wanted = new Map<string, { type: TopicType; displayName?: string; slug: string }>();
    for (const entry of entries) {
      const name = normalizeName(entry.name);
      if (name && !wanted.has(name)) {
        wanted.set(name, { type: entry.type, displayName: entry.displayName, slug: slugify(name) });
      }
    }
    const result = new Map<string, TopicRecord>();
    if (wanted.size === 0) return result;

    const db = getDb();
    const names = [...wanted.keys()];
    const slugs = [...new Set([...wanted.values()].map((w) => w.slug))];

    const findExisting = async (lookup: string[], lookupSlugs: string[]) => {
      const rows = await db
        .select(TOPIC_COLUMNS)
        .from(topics)
        .where(
          or(
            inArray(topics.name, lookup),
            inArray(topics.slug, lookupSlugs),
            sql`${topics.aliases} && ${sql.param(lookup)}::text[]`,
          ),
        )
        // Oldest first, then id: when an alias is claimed twice, the answer is the
        // same on every call instead of whichever row the planner reached first.
        .orderBy(asc(topics.createdAt), asc(topics.id));
      const byName = new Map(rows.map((r) => [r.name, r]));
      const bySlug = new Map<string, TopicRow>();
      const byAlias = new Map<string, TopicRow>();
      for (const row of rows) {
        if (!bySlug.has(row.slug)) bySlug.set(row.slug, row);
        for (const alias of row.aliases) if (!byAlias.has(alias)) byAlias.set(alias, row);
      }
      return { byName, bySlug, byAlias };
    };

    const resolveFrom = (found: Awaited<ReturnType<typeof findExisting>>, pending: string[]) => {
      const missing: string[] = [];
      const hits = new Map<string, TopicRow>();
      for (const name of pending) {
        const hit =
          found.byName.get(name) ??
          found.bySlug.get((wanted.get(name) as { slug: string }).slug) ??
          found.byAlias.get(name);
        if (hit) hits.set(name, hit);
        else missing.push(name);
      }
      return { missing, hits };
    };

    /** A merged topic answers with the canonical one it was folded into. */
    const settle = async (hits: Map<string, TopicRow>): Promise<void> => {
      const targets = [
        ...new Set([...hits.values()].flatMap((r) => (r.mergedIntoId ? [r.mergedIntoId] : []))),
      ];
      const canonical = new Map<string, TopicRow>();
      if (targets.length > 0) {
        const rows = await db.select(TOPIC_COLUMNS).from(topics).where(inArray(topics.id, targets));
        for (const row of rows) canonical.set(row.id, row);
      }
      for (const [name, row] of hits) {
        const target = row.mergedIntoId ? canonical.get(row.mergedIntoId) : undefined;
        result.set(name, toTopicRecord(target ?? row));
      }
    };

    const first = resolveFrom(await findExisting(names, slugs), names);
    await settle(first.hits);
    const missing = first.missing;
    if (missing.length === 0) return result;

    // Two new names may share a handle (`Pedro Sánchez`, `pedro sanchez`): the
    // first creates it, the rest resolve to it on the re-read below.
    const firstBySlug = new Map<string, string>();
    for (const name of missing) {
      const slug = (wanted.get(name) as { slug: string }).slug;
      if (!firstBySlug.has(slug)) firstBySlug.set(slug, name);
    }
    const creating = [...firstBySlug.values()];

    await db
      .insert(topics)
      .values(
        creating.map((name) => {
          const w = wanted.get(name) as { type: TopicType; displayName?: string; slug: string };
          return {
            name,
            slug: w.slug,
            displayName: w.displayName ?? name.charAt(0).toUpperCase() + name.slice(1),
            type: w.type,
            source,
            // NULL is the column's "absent", and `toTopicRecord` coalesces it to
            // `''` on the way out.
            description: null,
            aliases: [],
            isActive: true,
          };
        }),
      )
      .onConflictDoNothing();

    const second = resolveFrom(await findExisting(missing, [...firstBySlug.keys()]), missing);
    await settle(second.hits);
    const stillMissing = second.missing;
    if (stillMissing.length > 0) {
      throw new Error(`Topic "${stillMissing[0]}" could not be created or resolved`);
    }
    return result;
  }

  /**
   * The topics most related to `slug`, strongest first: one indexed read of the
   * derived `topic_relations` rows. Empty (not an error) for a topic nothing has
   * been learned about yet, and `null` only when the topic does not exist.
   * Inactive topics are never offered.
   */
  async getRelated(
    slug: string,
    limit = 20,
  ): Promise<Array<{ topic: TopicRecord; score: number; cooccurrence: number }> | null> {
    const db = getDb();
    const [row] = await db
      .select({ id: topics.id, mergedIntoId: topics.mergedIntoId })
      .from(topics)
      .where(and(eq(topics.slug, slug), eq(topics.isActive, true)))
      .limit(1);
    if (!row) return null;
    // A merged topic answers with the relations of the topic it was folded into.
    const source = { id: row.mergedIntoId ?? row.id };

    const rows = await db
      .select({
        ...TOPIC_COLUMNS,
        score: topicRelations.score,
        cooccurrence: topicRelations.cooccurrence,
      })
      .from(topicRelations)
      .innerJoin(topics, eq(topics.id, topicRelations.relatedTopicId))
      .where(
        and(
          eq(topicRelations.topicId, source.id),
          eq(topics.isActive, true),
          isNull(topics.mergedIntoId),
        ),
      )
      .orderBy(sql`${topicRelations.score} desc`, asc(topics.id))
      .limit(limit);
    return rows.map(({ score, cooccurrence, ...row }) => ({
      topic: toTopicRecord(row),
      score,
      cooccurrence,
    }));
  }

  /**
   * Full-text search across name, displayName, aliases, and description.
   */
  async search(query: string, limit = 20): Promise<TopicRecord[]> {
    if (!query || !query.trim()) return [];

    const rows = await getDb()
      .select(TOPIC_COLUMNS)
      .from(topics)
      .where(
        and(
          eq(topics.isActive, true),
          isNull(topics.mergedIntoId),
          sql`${topics.searchVector} @@ ${searchTsQuery(query)}`,
        ),
      )
      .orderBy(sql`${searchRank(query)} desc`)
      .limit(limit);

    return rows.map(toTopicRecord);
  }

  /**
   * All active category topics sorted alphabetically by displayName.
   */
  async getCategories(): Promise<TopicRecord[]> {
    const rows = await getDb()
      .select(TOPIC_COLUMNS)
      .from(topics)
      .where(
        and(eq(topics.type, 'category'), eq(topics.isActive, true), isNull(topics.mergedIntoId)),
      )
      .orderBy(asc(topics.displayName));

    return rows.map(toTopicRecord);
  }

  /**
   * Paginated topic list with optional type filter and text search.
   */
  async list(options: ListOptions = {}): Promise<{ topics: TopicRecord[]; total: number }> {
    const { type, query, limit = 50, offset = 0 } = options;
    const hasQuery = Boolean(query && query.trim());

    const filters: SQL[] = [eq(topics.isActive, true), isNull(topics.mergedIntoId)];
    if (type) filters.push(eq(topics.type, type));
    if (hasQuery && query) {
      filters.push(sql`${topics.searchVector} @@ ${searchTsQuery(query)}`);
    }
    const where = and(...filters);

    const db = getDb();
    // Two statements — `total` is the size of the whole filtered set, not of the page.
    const [rows, [counted]] = await Promise.all([
      hasQuery && query
        ? db
            .select(TOPIC_COLUMNS)
            .from(topics)
            .where(where)
            .orderBy(sql`${searchRank(query)} desc`)
            .offset(offset)
            .limit(limit)
        : db
            .select(TOPIC_COLUMNS)
            .from(topics)
            .where(where)
            .orderBy(asc(topics.displayName))
            .offset(offset)
            .limit(limit),
      db
        .select({ total: countDistinct(topics.id) })
        .from(topics)
        .where(where),
    ]);

    return { topics: rows.map(toTopicRecord), total: counted?.total ?? 0 };
  }

  /**
   * Retrieve a single topic by its slug.
   */
  async getBySlug(slug: string): Promise<TopicRecord | null> {
    const [row] = await getDb()
      .select(TOPIC_COLUMNS)
      .from(topics)
      .where(and(eq(topics.slug, slug), eq(topics.isActive, true)))
      .limit(1);
    if (!row) return null;
    // A merged topic is served as the topic it was folded into, so a link or a
    // follow made on the old slug keeps working.
    if (row.mergedIntoId) {
      const [canonical] = await getDb()
        .select(TOPIC_COLUMNS)
        .from(topics)
        .where(and(eq(topics.id, row.mergedIntoId), eq(topics.isActive, true)))
        .limit(1);
      if (canonical) return toTopicRecord(canonical);
    }
    return toTopicRecord(row);
  }

  /**
   * Update the editable metadata of a topic, addressed by slug.
   *
   * Lives here rather than in the route so the `topics` table has ONE writer
   * module.
   *
   * The caller supplies an explicit whitelist of columns; there is no spread of
   * a request body anywhere on this path.
   */
  async updateBySlug(
    slug: string,
    update: Partial<
      Pick<
        typeof topics.$inferInsert,
        'description' | 'translations' | 'icon' | 'image' | 'aliases' | 'displayName'
      >
    >,
  ): Promise<TopicRecord | null> {
    const [row] = await getDb()
      .update(topics)
      .set(update)
      .where(and(eq(topics.slug, slug), eq(topics.isActive, true)))
      .returning(TOPIC_COLUMNS);
    return row ? toTopicRecord(row) : null;
  }

  /**
   * Overlay translations for a given locale onto the displayName and
   * description fields. Returns new objects — does not mutate the input.
   */
  localizeTopics(records: TopicRecord[], locale: string): TopicRecord[] {
    if (!locale) return records;

    return records.map((topic) => {
      const translation = topic.translations?.[locale];
      if (!translation) return topic;

      return {
        ...topic,
        displayName: translation.displayName ?? topic.displayName,
        description: translation.description ?? topic.description,
      };
    });
  }
}

export const topicService = new TopicService();
export default topicService;
