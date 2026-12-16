/**
 * The folded text people search reads: one document per account, one per saved
 * place, and the state of the backfill that fills them.
 *
 * A search has to find a name however it is typed (`facu diaz` for `Facu Díaz`),
 * which means comparing both sides FOLDED. Folding in the query costs
 * microseconds per row, for every row a broad term matches, on every search; so
 * the folded text is STORED, and kept current by the triggers in
 * `peopleSearchTriggers.ts`, which no write path can skip.
 *
 * Side tables rather than columns on `users`:
 *
 *   - filling columns would rewrite every row of the hottest table in the
 *     database, through every one of its indexes; filling a side table only
 *     inserts;
 *   - nothing that selects a user row can leak or have to protect them;
 *   - the indexes are created while the tables are empty, so none has to be
 *     built over a large table.
 *
 * These rows are a PROJECTION of `users` and `user_locations`. Nothing else
 * writes them, they carry no timestamps of their own, and deleting the source
 * row deletes them.
 *
 * An account's document also carries what a search tests and orders by, so a
 * search reads this one table and fetches only the accounts of the page it
 * returns. Reading each matched account from `users` instead cost several times
 * more for a broad term, and let the planner scan the whole table.
 *
 * `fold_version` is the version of the document that produced a row: of the fold
 * and of the row's shape. A new one is a new set of functions and a new number;
 * the backfill rewrites rows of an older one.
 */

import { sql } from '@oxy.so/db/drizzle';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  smallint,
  text,
} from '@oxy.so/db/drizzle/pg-core';
import { createdAt, timestamptz, updatedAt } from '@oxy.so/db';
import { userLocations } from './userLocations';
import { users } from './users';

/**
 * What each account is searched by. Every value is folded; the four name columns
 * are trimmed and cut to a b-tree-safe length, and NULL when nothing is left.
 */
export const peopleSearchDocuments = pgTable(
  'people_search_documents',
  {
    userId: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    foldVersion: smallint().notNull(),
    username: text(),
    nameFirst: text(),
    nameLast: text(),
    nameDisplay: text(),
    /**
     * The four names above and the folded description, one per line. Folding
     * turns a newline inside a value (or a term) into a space, so a substring of
     * this column is always a substring of ONE field, and one `LIKE` answers
     * the whole substring question with nothing to re-check.
     */
    searchText: text().notNull(),
    // What a search tests and orders by, copied from the account. The defaults
    // are those of a row no search returns; every writer names them all.
    /** Not archived, not restricted, not private. */
    listable: boolean().notNull().default(false),
    /** `users.type`: a federated account ranks after a native one, and search filters by it. */
    type: text().notNull().default('local'),
    /** `users.kind`: search filters by it; an organization is also gated on its directory profile. */
    kind: text().notNull().default('personal'),
    rankWeight: doublePrecision().notNull().default(0),
    /** Characters of the username as stored, not folded; NULL without one. */
    usernameLength: integer(),
  },
  (t) => [
    index('people_search_documents_search_text_trgm_idx').using(
      'gin',
      sql`${t.searchText} gin_trgm_ops`,
    ),
    // A term under three characters has no trigram, so it matches by prefix.
    // `text_pattern_ops`: under a non-C collation a plain b-tree cannot answer
    // `LIKE 'ab%'`.
    index('people_search_documents_username_prefix_idx').on(t.username.op('text_pattern_ops')),
    index('people_search_documents_name_first_prefix_idx').on(t.nameFirst.op('text_pattern_ops')),
    index('people_search_documents_name_last_prefix_idx').on(t.nameLast.op('text_pattern_ops')),
    index('people_search_documents_name_display_prefix_idx').on(
      t.nameDisplay.op('text_pattern_ops'),
    ),
  ],
);

/** A saved place's folded name, city and country, one per line. */
export const peopleSearchPlaces = pgTable(
  'people_search_places',
  {
    locationId: text()
      .primaryKey()
      .references(() => userLocations.id, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    foldVersion: smallint().notNull(),
    searchText: text().notNull(),
  },
  (t) => [
    index('people_search_places_search_text_trgm_idx').using(
      'gin',
      sql`${t.searchText} gin_trgm_ops`,
    ),
    // The cascade from a deleted account looks the places up by this.
    index('people_search_places_user_id_idx').on(t.userId),
  ],
);

/** What a backfill pass walks, in order. */
export const PEOPLE_SEARCH_BACKFILL_STAGES = ['accounts', 'places'] as const;
export type PeopleSearchBackfillStage = (typeof PEOPLE_SEARCH_BACKFILL_STAGES)[number];

/**
 * One row per fold version: where its backfill stands, and — once a whole pass
 * has found nothing left to write — when the documents became complete.
 * `ready_at` is what lets search read them.
 */
export const peopleSearchBackfills = pgTable(
  'people_search_backfills',
  {
    foldVersion: smallint().primaryKey(),
    stage: text({ enum: PEOPLE_SEARCH_BACKFILL_STAGES }).notNull().default('accounts'),
    /** The last source id handled in this stage of this pass; NULL at its start. */
    cursor: text(),
    /** Completed passes over both stages. */
    passes: integer().notNull().default(0),
    /** Rows the current pass has written. A pass that ends at 0 verified the rest. */
    passWrites: bigint({ mode: 'number' }).notNull().default(0),
    /** Rows every pass has written. */
    totalWrites: bigint({ mode: 'number' }).notNull().default(0),
    /** No batch runs before this instant: the pace, shared by every API task. */
    nextBatchAt: timestamptz().notNull().defaultNow(),
    readyAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'people_search_backfills_stage_check',
      sql`${t.stage} in (${sql.raw(PEOPLE_SEARCH_BACKFILL_STAGES.map((stage) => `'${stage}'`).join(', '))})`,
    ),
  ],
);
