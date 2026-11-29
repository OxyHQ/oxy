/**
 * The folding people search compares under: how two spellings of one name come
 * out equal. Nothing stored changes; only comparisons and index keys do.
 *
 * Folded away:
 *   - compatibility forms (NFKD): fullwidth `Ｊｕｄｉｔ`, mathematical `𝐉𝐮𝐝𝐢𝐭`,
 *     circled letters, ligatures (`ﬁ`);
 *   - accents on Latin, Greek and Cyrillic letters, composed or not (`Díaz` →
 *     `diaz`, `niño` → `nino`), and the decoration drawn with the same
 *     combining characters (`J̶u̶d̶i̶t̶`);
 *   - the stroked letters Unicode does not decompose (`ø ł đ ħ ŧ`, dotless `ı`);
 *   - case.
 *
 * Only the combining blocks listed below are removed, never all of `\p{M}`:
 * kana voicing marks, Indic vowel signs and the like tell one letter from
 * another. The closing NFC puts Hangul syllables and voiced kana back
 * together, so `か` does not match inside `が`.
 *
 * Pure core Postgres (`normalize`, PG13+, in a UTF8 database), every function
 * IMMUTABLE, so it is legal in an index expression with no extension and no
 * helper function — see `schema/CONVENTIONS.md`. The query side and the index
 * side are built here and nowhere else: Postgres uses an expression index only
 * for the very expression it was built on. CHANGING ANYTHING BELOW changes that
 * expression, so it needs new indexes in a new migration.
 */

import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';

/** Combining blocks removed after decomposition, as a regex character class body. */
const COMBINING_MARKS =
  '\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f';

/** Letters with no decomposition, and what each folds to, position by position. */
const UNDECOMPOSED_LETTERS = 'øØłŁđĐħĦŧŦı';
const UNDECOMPOSED_FOLDS = 'oollddhhtti';

const COMBINING_MARKS_IN_JS = new RegExp(`[${COMBINING_MARKS}]`, 'g');

/** The whole folding of a text value. References `value` once. */
export function foldSearchText(value: SQLWrapper): SQL {
  return sql`lower(translate(normalize(regexp_replace(normalize(${value}, NFKD), ${sql.raw(`'[${COMBINING_MARKS}]', '', 'g'`)}), NFC), ${sql.raw(`'${UNDECOMPOSED_LETTERS}', '${UNDECOMPOSED_FOLDS}'`)}))`;
}

/**
 * {@link foldSearchText} for a column: the same result, skipping the
 * normalisation for an all-ASCII value (as many bytes as characters), which has
 * nothing to fold but case. This is the INDEXED shape — compare a column with it
 * and nothing else.
 */
export function foldSearchColumn(column: SQLWrapper): SQL {
  return sql`case when octet_length(${column}) = char_length(${column}) then lower(${column}) else ${foldSearchText(column)} end`;
}

/**
 * How much of a folded value the short-term prefix indexes key on. Folding can
 * lengthen text many times over (one `ﷺ` decomposes to eighteen characters) and
 * a b-tree entry has a size limit that would fail the INSERT, so the key is cut.
 * It only has to exceed the longest term the prefix branch compares.
 */
const PREFIX_KEY_LENGTH = 64;

/** The key of one short-term prefix index, and what the prefix match compares. */
export function peopleSearchPrefixKey(column: SQLWrapper): SQL {
  return sql`left(btrim(${foldSearchColumn(column)}), ${sql.raw(String(PREFIX_KEY_LENGTH))})`;
}

/** A search term, folded as the columns are and bound as a parameter. */
export function foldedSearchTerm(term: string): SQL {
  return sql`btrim(${foldSearchText(sql`${term}::text`)})`;
}

/**
 * {@link foldedSearchTerm} escaped to be a LITERAL inside a LIKE pattern.
 *
 * Escaped AFTER folding, in the database: folding turns `％`, `＿` and `＼` into
 * `%`, `_` and `\`, so a term escaped first would carry live wildcards.
 */
export function foldedLikeLiteral(term: string): SQL {
  return sql`replace(replace(replace(${foldedSearchTerm(term)}, ${sql.raw(String.raw`'\', '\\'`)}), ${sql.raw(String.raw`'%', '\%'`)}), ${sql.raw(String.raw`'_', '\_'`)})`;
}

/**
 * The folded term as the application sees it, for choosing a query shape (its
 * length, whether it holds a space) before the query runs. Never for comparing:
 * the database folds what it compares, and this skips what changes neither
 * answer (case, the stroked letters, which fold one for one).
 */
export function searchTermShape(term: string): string {
  return term
    .normalize('NFKD')
    .replace(COMBINING_MARKS_IN_JS, '')
    .normalize('NFC')
    .replace(/^ +| +$/g, '');
}
