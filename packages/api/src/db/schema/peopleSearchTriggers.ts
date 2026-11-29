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
 * ## One writer, used by the trigger and the backfill
 *
 * `people_search_accounts_write_v1(ids)` and `people_search_places_write_v1(ids)`
 * recompute the documents of those source rows and report how many rows they had
 * to change. Each first locks the source rows, in id order,
 * `FOR NO KEY UPDATE`, and only then reads them in a new statement. So the
 * backfill cannot overwrite a newer document with an older name: a concurrent
 * writer either committed before the lock (its values are the ones read) or
 * waits for this transaction and then rewrites the document itself.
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
/** Recomputes the documents of the given accounts. */
export const PEOPLE_SEARCH_ACCOUNTS_WRITE_FUNCTION = 'people_search_accounts_write_v1';
/** Recomputes the documents of the given saved places. */
export const PEOPLE_SEARCH_PLACES_WRITE_FUNCTION = 'people_search_places_write_v1';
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

const ACCOUNTS_WRITE_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_ACCOUNTS_WRITE_FUNCTION}(account_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  PERFORM 1 FROM users WHERE id = ANY (account_ids) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  INSERT INTO people_search_documents AS document
    (user_id, fold_version, username, name_first, name_last, name_display, search_text)
  SELECT account.id, ${PEOPLE_SEARCH_FOLD_VERSION},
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
  ON CONFLICT (user_id) DO UPDATE SET
    fold_version = excluded.fold_version,
    username = excluded.username,
    name_first = excluded.name_first,
    name_last = excluded.name_last,
    name_display = excluded.name_display,
    search_text = excluded.search_text
  WHERE (document.fold_version, document.username, document.name_first,
         document.name_last, document.name_display, document.search_text)
    IS DISTINCT FROM
        (excluded.fold_version, excluded.username, excluded.name_first,
         excluded.name_last, excluded.name_display, excluded.search_text);
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$`;

const PLACES_WRITE_DDL = `CREATE FUNCTION ${PEOPLE_SEARCH_PLACES_WRITE_FUNCTION}(location_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  PERFORM 1 FROM user_locations WHERE id = ANY (location_ids) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  INSERT INTO people_search_places AS document (location_id, user_id, fold_version, search_text)
  SELECT place.id, place.user_id, ${PEOPLE_SEARCH_FOLD_VERSION},
         concat_ws(E'\\n', ${foldField('place.name')}, ${foldField('place.city')},
                   ${foldField('place.country')})
  FROM user_locations AS place
  WHERE place.id = ANY (location_ids)
  ON CONFLICT (location_id) DO UPDATE SET
    user_id = excluded.user_id,
    fold_version = excluded.fold_version,
    search_text = excluded.search_text
  WHERE (document.user_id, document.fold_version, document.search_text)
    IS DISTINCT FROM (excluded.user_id, excluded.fold_version, excluded.search_text);
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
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
  ACCOUNTS_WRITE_DDL,
  PLACES_WRITE_DDL,
  syncDdl(ACCOUNTS_SYNC_FUNCTION, PEOPLE_SEARCH_ACCOUNTS_WRITE_FUNCTION),
  syncDdl(PLACES_SYNC_FUNCTION, PEOPLE_SEARCH_PLACES_WRITE_FUNCTION),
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
