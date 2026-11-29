/**
 * The functions and triggers that keep `people_search_documents` and
 * `people_search_places` (see `peopleSearch.ts`) equal to the rows they project.
 *
 * Schema SUPPORT, not a table — imported directly, never re-exported from
 * `schema/index.ts`, like `mailboxCounters.ts`. drizzle-kit cannot emit a
 * function or a trigger, so the DDL is hand-written and its authoritative text
 * lives HERE; `drizzle/0268_people_search_triggers.sql` carries it verbatim,
 * and `__tests__/peopleSearchTriggers.test.ts` fails if the two differ.
 *
 * ## Why a trigger
 *
 * People search reads only the documents, so a write path that forgets them
 * makes an account unfindable under its new name, with no error. A trigger is
 * the one place no write path can skip: the services, the federated profile
 * refresh, a script, `psql`, and the image that predates these tables. It fires
 * only when a searched value changes, so an update of anything else costs one
 * comparison. A deleted row takes its document with it (`ON DELETE CASCADE`).
 *
 * ## One definition of a document, one writer
 *
 * `people_search_account_documents_v1(ids)` says what the documents of those
 * accounts are; `people_search_accounts_put_v1(ids)` stores that and reports how
 * many rows it had to change. Its caller must hold the source rows: a trigger
 * does, by having written them. The backfill calls
 * `people_search_accounts_fill_v1(ids)`, which finds the rows whose document is
 * missing or wrong, locks exactly those, in id order, `FOR NO KEY UPDATE`, and
 * only then puts them. So it cannot store an older name over a newer one: a
 * concurrent writer either committed before the lock (its values are the ones
 * read) or waits for this transaction and then rewrites the document itself. A
 * pass over complete documents locks and writes nothing. Saved places have the
 * same three functions.
 *
 * ## The fold
 *
 * `people_search_fold_v1` is how two spellings of one name come out equal:
 *
 *   - compatibility forms (NFKD): fullwidth, mathematical and circled letters,
 *     ligatures;
 *   - the accents of the generic combining blocks, composed or not, and the
 *     decoration drawn with the same characters;
 *   - the stroked letters Unicode does not decompose, and dotless i;
 *   - case; and a newline becomes a space, which is what leaves the newline free
 *     to separate fields in `search_text`.
 *
 * Only those combining blocks are removed, never all of `\p{M}`: kana voicing
 * marks, Indic vowel signs and the like tell one letter from another. The closing
 * NFC puts Hangul syllables and voiced kana back together.
 *
 * ITS COST AND ITS OUTPUT ARE BOUNDED. `normalize()` orders a run of combining
 * marks in quadratic time and cannot be interrupted, so the fold reads at most
 * {@link PEOPLE_SEARCH_FOLD_MAX_CHARS} characters and normalises them in pieces
 * of {@link PEOPLE_SEARCH_FOLD_CHUNK_CHARS}. No value, however it was built,
 * costs more than that many small pieces. An all-ASCII value skips
 * normalisation altogether.
 *
 * It is pure core Postgres (13+, in a UTF8 database): no extension.
 *
 * ## Changing the fold
 *
 * Never edit a `_v1` function once released: rows already written would disagree
 * with new terms. Add `_v2` functions and triggers in a new migration, bump
 * `PEOPLE_SEARCH_FOLD_VERSION`, and let the backfill rewrite the old rows.
 */

/** The fold version these functions produce, stored on every row they write. */
export const PEOPLE_SEARCH_FOLD_VERSION = 1;

/** Characters of one value the fold reads; the rest is not searchable. */
export const PEOPLE_SEARCH_FOLD_MAX_CHARS = 10_000;

/** Characters normalised at once. */
export const PEOPLE_SEARCH_FOLD_CHUNK_CHARS = 500;

/** Characters of a source name or place field the fold is given. */
const FIELD_INPUT_CHARS = 640;

/**
 * Characters a folded name or place field keeps. A fold can lengthen text many
 * times over, and these are b-tree keys, which have a size limit.
 */
export const PEOPLE_SEARCH_FIELD_CHARS = 320;

/** The fold of one value. */
export const PEOPLE_SEARCH_FOLD_FUNCTION = 'people_search_fold_v1';
/** What the documents of the given accounts are. */
export const PEOPLE_SEARCH_ACCOUNT_DOCUMENTS_FUNCTION = 'people_search_account_documents_v1';
/** What the documents of the given saved places are. */
export const PEOPLE_SEARCH_PLACE_DOCUMENTS_FUNCTION = 'people_search_place_documents_v1';
/** Stores the documents of accounts the caller holds locked. */
export const PEOPLE_SEARCH_ACCOUNTS_PUT_FUNCTION = 'people_search_accounts_put_v1';
/** Stores the documents of saved places the caller holds locked. */
export const PEOPLE_SEARCH_PLACES_PUT_FUNCTION = 'people_search_places_put_v1';
/** Finds, locks and stores the missing or wrong documents of accounts. */
export const PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION = 'people_search_accounts_fill_v1';
/** Finds, locks and stores the missing or wrong documents of saved places. */
export const PEOPLE_SEARCH_PLACES_FILL_FUNCTION = 'people_search_places_fill_v1';
const ACCOUNTS_SYNC_FUNCTION = 'people_search_accounts_sync_v1';
const PLACES_SYNC_FUNCTION = 'people_search_places_sync_v1';

/** The trigger names, so the test asserting their existence names one thing. */
export const PEOPLE_SEARCH_TRIGGERS = {
  accountInsert: 'users_people_search_insert',
  accountUpdate: 'users_people_search_update',
  placeInsert: 'user_locations_people_search_insert',
  placeUpdate: 'user_locations_people_search_update',
} as const;

/** One piece of a value, folded. `translate` also turns a newline into a space. */
const foldPiece = (piece: string): string =>
  `lower(translate(normalize(regexp_replace(normalize(${piece}, NFKD), '[\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f]', '', 'g'), NFC), E'øØłŁđĐħĦŧŦı\\n', 'oollddhhtti '))`;

const FOLD_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_FOLD_FUNCTION}(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN (
  SELECT CASE
    WHEN octet_length(body.value) = char_length(body.value)
      THEN lower(translate(body.value, E'\\n', ' '))
    WHEN char_length(body.value) <= ${PEOPLE_SEARCH_FOLD_CHUNK_CHARS}
      THEN ${foldPiece('body.value')}
    ELSE (
      SELECT string_agg(
        ${foldPiece(`substr(body.value, piece.start, ${PEOPLE_SEARCH_FOLD_CHUNK_CHARS})`)},
        '' ORDER BY piece.start)
      FROM generate_series(1, char_length(body.value), ${PEOPLE_SEARCH_FOLD_CHUNK_CHARS}) AS piece(start)
    )
  END
  FROM (SELECT left(value, ${PEOPLE_SEARCH_FOLD_MAX_CHARS}) AS value) AS body
)`;

/** A source name or place field, folded, trimmed and cut; NULL when nothing is left. */
const foldField = (column: string): string =>
  `nullif(left(btrim(${PEOPLE_SEARCH_FOLD_FUNCTION}(left(${column}, ${FIELD_INPUT_CHARS}))), ${PEOPLE_SEARCH_FIELD_CHARS}), '')`;

const ACCOUNT_DOCUMENTS_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_ACCOUNT_DOCUMENTS_FUNCTION}(account_ids text[])
RETURNS SETOF people_search_documents
LANGUAGE sql STABLE AS $$
  SELECT account.id, ${PEOPLE_SEARCH_FOLD_VERSION}::smallint,
         folded.username, folded.name_first, folded.name_last, folded.name_display,
         concat_ws(E'\\n', folded.username, folded.name_first, folded.name_last,
                   folded.name_display, folded.description)
  FROM users AS account
  CROSS JOIN LATERAL (
    SELECT ${foldField('account.username')} AS username,
           ${foldField('account.name_first')} AS name_first,
           ${foldField('account.name_last')} AS name_last,
           ${foldField('account.name_display')} AS name_display,
           nullif(left(${PEOPLE_SEARCH_FOLD_FUNCTION}(account.description), ${PEOPLE_SEARCH_FOLD_MAX_CHARS}), '') AS description
    -- Keeps the fold from being inlined, and so repeated, at each reference.
    OFFSET 0
  ) AS folded
  WHERE account.id = ANY (account_ids)
$$`;

const PLACE_DOCUMENTS_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_PLACE_DOCUMENTS_FUNCTION}(location_ids text[])
RETURNS SETOF people_search_places
LANGUAGE sql STABLE AS $$
  SELECT place.id, place.user_id, ${PEOPLE_SEARCH_FOLD_VERSION}::smallint,
         concat_ws(E'\\n', ${foldField('place.name')}, ${foldField('place.city')},
                   ${foldField('place.country')})
  FROM user_locations AS place
  WHERE place.id = ANY (location_ids)
$$`;

const ACCOUNTS_PUT_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_ACCOUNTS_PUT_FUNCTION}(account_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  INSERT INTO people_search_documents AS document
  SELECT * FROM ${PEOPLE_SEARCH_ACCOUNT_DOCUMENTS_FUNCTION}(account_ids)
  ON CONFLICT (user_id) DO UPDATE SET
    fold_version = excluded.fold_version,
    username = excluded.username,
    name_first = excluded.name_first,
    name_last = excluded.name_last,
    name_display = excluded.name_display,
    search_text = excluded.search_text
  WHERE document IS DISTINCT FROM excluded;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$`;

const PLACES_PUT_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_PLACES_PUT_FUNCTION}(location_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  INSERT INTO people_search_places AS document
  SELECT * FROM ${PEOPLE_SEARCH_PLACE_DOCUMENTS_FUNCTION}(location_ids)
  ON CONFLICT (location_id) DO UPDATE SET
    user_id = excluded.user_id,
    fold_version = excluded.fold_version,
    search_text = excluded.search_text
  WHERE document IS DISTINCT FROM excluded;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$`;

/**
 * The backfill's writer: it locks, and so writes to, only the source rows whose
 * document is missing or wrong. A pass over complete documents reads and writes
 * nothing.
 */
const fillDdl = (
  name: string,
  source: string,
  documents: string,
  key: string,
  compute: string,
  put: string,
): string => `CREATE FUNCTION ${name}(source_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  present text[];
  behind text[];
BEGIN
  SELECT coalesce(array_agg(document.${key}), '{}') INTO present
  FROM ${documents} AS document WHERE document.${key} = ANY (source_ids);
  SELECT array_agg(source.id) INTO behind
  FROM ${source} AS source
  WHERE source.id = ANY (source_ids) AND source.id <> ALL (present);
  -- Only the documents that exist are computed here; a missing one is computed
  -- once, by the put. One statement, one snapshot: a document and its source are
  -- read as they were committed together, so a difference is real.
  SELECT behind || array_agg(document.${key}) INTO behind
  FROM ${compute}(present) AS computed
  JOIN ${documents} AS document ON document.${key} = computed.${key}
  WHERE document IS DISTINCT FROM computed;
  IF behind IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM ${source} WHERE id = ANY (behind) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  RETURN ${put}(behind);
END $$`;

const syncDdl = (name: string, write: string): string => `CREATE FUNCTION ${name}() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ${write}(ARRAY[NEW.id]);
  RETURN NULL;
END $$`;

/** The functions, in the order the migration creates them. */
export const PEOPLE_SEARCH_FUNCTION_DDL: readonly string[] = [
  FOLD_DDL,
  ACCOUNT_DOCUMENTS_DDL,
  PLACE_DOCUMENTS_DDL,
  ACCOUNTS_PUT_DDL,
  PLACES_PUT_DDL,
  fillDdl(
    PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION,
    'users',
    'people_search_documents',
    'user_id',
    PEOPLE_SEARCH_ACCOUNT_DOCUMENTS_FUNCTION,
    PEOPLE_SEARCH_ACCOUNTS_PUT_FUNCTION,
  ),
  fillDdl(
    PEOPLE_SEARCH_PLACES_FILL_FUNCTION,
    'user_locations',
    'people_search_places',
    'location_id',
    PEOPLE_SEARCH_PLACE_DOCUMENTS_FUNCTION,
    PEOPLE_SEARCH_PLACES_PUT_FUNCTION,
  ),
  syncDdl(ACCOUNTS_SYNC_FUNCTION, PEOPLE_SEARCH_ACCOUNTS_PUT_FUNCTION),
  syncDdl(PLACES_SYNC_FUNCTION, PEOPLE_SEARCH_PLACES_PUT_FUNCTION),
];

const changed = (columns: readonly string[]): string =>
  columns.map((column) => `OLD.${column} IS DISTINCT FROM NEW.${column}`).join('\n  OR ');

const insertTrigger = (name: string, table: string, run: string): string =>
  `CREATE TRIGGER ${name} AFTER INSERT ON ${table}
FOR EACH ROW EXECUTE FUNCTION ${run}()`;

// A `WHEN` and not `UPDATE OF`: it also sees a value an earlier trigger changed.
const updateTrigger = (
  name: string,
  table: string,
  columns: readonly string[],
  run: string,
): string =>
  `CREATE TRIGGER ${name} AFTER UPDATE ON ${table}
FOR EACH ROW WHEN (${changed(columns)})
EXECUTE FUNCTION ${run}()`;

/** The triggers, one statement each. */
export const PEOPLE_SEARCH_TRIGGER_DDL: readonly string[] = [
  insertTrigger(PEOPLE_SEARCH_TRIGGERS.accountInsert, 'users', ACCOUNTS_SYNC_FUNCTION),
  updateTrigger(
    PEOPLE_SEARCH_TRIGGERS.accountUpdate,
    'users',
    ['username', 'name_first', 'name_last', 'name_display', 'description'],
    ACCOUNTS_SYNC_FUNCTION,
  ),
  insertTrigger(PEOPLE_SEARCH_TRIGGERS.placeInsert, 'user_locations', PLACES_SYNC_FUNCTION),
  updateTrigger(
    PEOPLE_SEARCH_TRIGGERS.placeUpdate,
    'user_locations',
    ['user_id', 'name', 'city', 'country'],
    PLACES_SYNC_FUNCTION,
  ),
];
