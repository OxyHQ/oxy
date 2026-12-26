/**
 * Shared Column Builders
 *
 * The handful of column shapes that repeat across every table. They exist so a
 * decision made once (ids are `text`, timestamps are `timestamptz`, `updated_at`
 * is maintained in the application) is expressed once and cannot drift table to
 * table.
 *
 * Nothing here is a wrapper for its own sake: each is used by many tables, and
 * each encodes a rule that a hand-written column could silently get wrong.
 */

import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { customType, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * The row type a named-column selection object produces.
 *
 * ```ts
 * const COLUMNS = { id: posts.id, language: posts.language } as const;
 * type Row = SelectedRow<typeof COLUMNS>;   // { id: string; language: string | null }
 * ```
 *
 * Exists because the obvious spelling is WRONG in the dangerous direction:
 * `column['_']['data']` is the non-null data type, so a hand-written
 * `{ [K in keyof T]: T[K]['_']['data'] }` silently declares every nullable
 * column non-nullable — a `null` then flows into code that was type-checked as
 * if it could not, and `tsc` never says a word. Nullability lives in the
 * separate `notNull` flag, which is what this reads.
 */
export type SelectedRow<T extends Record<string, PgColumn>> = {
  [K in keyof T]: T[K]['_']['notNull'] extends true ? T[K]['_']['data'] : T[K]['_']['data'] | null;
};

/**
 * `timestamptz`, always, handed back to TypeScript as a `Date`.
 *
 * `timestamp` WITHOUT a time zone would reinterpret the stored value in the
 * session's `TimeZone` on every read; a source `Date` is an absolute UTC
 * instant, so anything but `timestamptz` silently changes what the value means.
 */
export const timestamptz = () => timestamp({ withTimezone: true, mode: 'date' });

/**
 * `now()`, truncated to the precision a JavaScript `Date` can hold.
 *
 * ## Why the default is not plain `now()`
 *
 * `timestamptz` carries MICROSECONDS; a JS `Date` carries milliseconds. So a
 * value written by `now()` does not survive the round trip: a row stored at
 * `…179527` is read back as `…179`, and any keyset cursor built from that read
 * is comparing against a value SMALLER than the row it came from.
 *
 * Both directions break:
 *
 *  - ASC (`created_at > cursor`) matches the cursor's OWN row, so the page never
 *    advances.
 *  - DESC (`created_at < cursor`) excludes the anchor correctly but also every
 *    row between the truncated millisecond and the anchor's true microsecond, so
 *    rows sharing a millisecond with a page boundary are skipped silently.
 *
 * ## Why here, and not at each cursor
 *
 * Fixing it per keyset leaves the trap armed for the next one anyone writes, and
 * the alternative — truncating inside the comparison — cannot be done without
 * also truncating the ORDER BY, which makes every `created_at DESC` index
 * unusable and turns every feed page into a full sort. Removing the precision at
 * the source costs nothing and fixes every keyset, present and future.
 */
const nowAtJsPrecision = sql`date_trunc('milliseconds', now())`;

/**
 * `created_at` — set by the database on insert, never updated.
 */
export const createdAt = () => timestamptz().notNull().default(nowAtJsPrecision);

/**
 * `updated_at` — maintained by the APPLICATION on every `db.update()`.
 * Deliberately not a trigger: a trigger is invisible in this schema, and it
 * would also fire during backfill/maintenance writes and overwrite the
 * historical value the write exists to preserve.
 *
 * `$onUpdate` already produces a JS `Date`, so only the INSERT default needed
 * the truncation above — but both halves have to agree, or a row's `updated_at`
 * changes precision the first time it is touched.
 */
export const updatedAt = () =>
  timestamptz()
    .notNull()
    .default(nowAtJsPrecision)
    .$onUpdate(() => new Date());

/** Bytes in a UUID. */
const UUID_BYTES = 16;
/** Milliseconds of the v7 timestamp occupy the leading 48 bits. */
const UUID_V7_TIMESTAMP_BYTES = 6;

/** The 74 bits after the timestamp that are not the version or variant: the random part. */
const UUID_V7_RANDOM_BITS = 74n;
const UUID_V7_RANDOM_MAX = (1n << UUID_V7_RANDOM_BITS) - 1n;
/** The last id's millisecond and random part: the next one in the same millisecond counts on from it. */
let lastMilliseconds = -1;
let lastRandom = 0n;

function randomPart(bytes: Uint8Array): bigint {
  let value = BigInt(bytes[6] & 0x0f);
  value = (value << 8n) | BigInt(bytes[7]);
  value = (value << 6n) | BigInt(bytes[8] & 0x3f);
  for (let index = 9; index < UUID_BYTES; index += 1) value = (value << 8n) | BigInt(bytes[index]);
  return value;
}

/**
 * A RFC 9562 UUID version 7 — 48 bits of big-endian Unix milliseconds followed
 * by 74 bits of randomness, with the version and variant nibbles pinned.
 *
 * Monotonic within this process (RFC 9562 section 6.2, method 2): an id made in
 * the same millisecond as the one before (or after the clock stepped back) keeps
 * that millisecond and takes the previous random part plus a random step, so
 * every id sorts after the ones this process made before it. Why: rows written
 * in one transaction share their `created_at` (`now()` is the transaction's), and
 * a log read in `created_at, id` order came back in the random order of the ids
 * (an authority order's events, `received` … `legal_notified`, in a flaky test).
 *
 * Written here rather than taken from the `uuid` package: this package ships
 * both a CommonJS and an ESM build, and `uuid@14`'s package.json exports only
 * an ESM condition, so a `require()`-ing consumer cannot resolve it. Vendoring
 * twenty lines of spec avoids depending on a package whose major has to be
 * re-checked against every consumer's module system before it can be bumped.
 *
 * The time component makes ids k-sortable, so a b-tree primary-key index stays
 * append-mostly instead of scattering inserts across the whole keyspace the way
 * a v4 does.
 */
export function uuidv7(): string {
  const bytes = new Uint8Array(UUID_BYTES);
  randomFillSync(bytes);

  let milliseconds = Date.now();
  let random = randomPart(bytes);
  if (milliseconds <= lastMilliseconds) {
    // A step of 1 to 2^32, random, so the next id is not the last plus one.
    const step =
      BigInt(((bytes[12] << 24) | (bytes[13] << 16) | (bytes[14] << 8) | bytes[15]) >>> 0) + 1n;
    milliseconds = lastMilliseconds;
    random = lastRandom + step;
    if (random > UUID_V7_RANDOM_MAX) {
      // The millisecond's ids are spent: borrow the next one.
      milliseconds += 1;
      random = randomPart(bytes);
    }
  }
  lastMilliseconds = milliseconds;
  lastRandom = random;

  // Big-endian 48-bit millisecond timestamp. `Number` is exact to 2^53, and a
  // 48-bit millisecond count runs to the year 10889, so no precision is lost.
  let encoded = milliseconds;
  for (let index = UUID_V7_TIMESTAMP_BYTES - 1; index >= 0; index -= 1) {
    bytes[index] = encoded & 0xff;
    encoded = Math.floor(encoded / 256);
  }
  // The random part, around the version nibble (octet 6) and the variant bits (octet 8).
  let rest = random;
  for (let index = UUID_BYTES - 1; index >= 9; index -= 1) {
    bytes[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  bytes[8] = 0x80 | Number(rest & 0x3fn);
  rest >>= 6n;
  bytes[7] = Number(rest & 0xffn);
  rest >>= 8n;
  bytes[6] = 0x70 | Number(rest & 0x0fn);

  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Primary key: `text` holding a legacy 24-char hex id for every row that
 * predates uuid ids, and a uuid v7 for every row created since — see {@link isLiveEntityId} in `ids.ts` for the two shapes this schema
 * actually stores.
 *
 * The id is generated HERE rather than by a database `DEFAULT` because Postgres
 * 17 has no native `uuidv7()` (it lands in 18); the alternatives are the
 * `pg_uuidv7` extension or a hand-maintained plpgsql function, both of which
 * would have to be installed identically in dev, CI and RDS before the first
 * migration could run. Generating in the application also means the id is known
 * before the insert round-trip, so a row and its children can be built in one
 * batch.
 *
 * Rows inserted by raw SQL get no id — intended: a backfill supplies the
 * original id verbatim, which is exactly how every existing foreign key
 * survives.
 */
export const generatedId = () =>
  text()
    .primaryKey()
    .$defaultFn(() => uuidv7());

/**
 * `bytea` — raw bytes.
 *
 * postgres.js decodes `bytea` to a `Uint8Array`; every consumer works in
 * `Buffer`, which IS a `Uint8Array`, so writes pass straight through and reads
 * are wrapped once here rather than at each call site.
 */
export const bytea = customType<{ data: Buffer; driverData: Uint8Array }>({
  dataType: () => 'bytea',
  toDriver: (value) => value,
  fromDriver: (value) => Buffer.from(value),
});

/**
 * `tsvector` — full-text search.
 *
 * Drizzle has no built-in for it. Every use is a GENERATED column plus a GIN
 * index, never a value the application writes, so the TypeScript type is the
 * `string` Postgres renders it as and there is no `toDriver` direction to get
 * wrong. Declared here because "text search is `tsvector` + GIN" is a
 * schema-wide rule, not one table's detail — a `LIKE '%…%'` scan is not a text
 * index, it is a table scan wearing one's clothes.
 *
 * The generating expression MUST use the two-argument
 * `to_tsvector('<config>', …)` with a literal configuration: the one-argument
 * form reads `default_text_search_config` at runtime and is therefore STABLE,
 * which Postgres refuses in a generated column.
 */
export const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => 'tsvector',
});

/**
 * `geography` — a PostGIS point, always GENERATED from named `latitude` /
 * `longitude` columns and never written directly.
 *
 * drizzle-kit cannot emit the `(Point,4326)` typmod (its `parseType` quotes any
 * type name outside a hardcoded list, and `geography` is not on it as of
 * drizzle-kit 0.31.10), so the column is declared bare. The typmod would only
 * constrain WRITES, and a generated column has none; that the stored value
 * really is a Point at SRID 4326 is asserted against real rows in schema tests
 * instead.
 */
export const geography = customType<{ data: string; driverData: string }>({
  dataType: () => 'geography',
});

/**
 * A `const` tuple rendered as the value list of a SQL `in (...)`.
 *
 * Every closed value set in a schema built on these helpers is `text` plus a
 * CHECK derived from the SAME tuple that types the column, so the two cannot
 * drift. The values must be SQL literals rather than bound parameters — a
 * CHECK constraint cannot carry a parameter — which is why they are rendered
 * directly; the COLUMN itself is always interpolated as a drizzle Column so its
 * SQL name still comes from the casing setting rather than being spelled out
 * here.
 *
 * Safe only because every caller passes a locally-declared `as const` tuple of
 * identifier-shaped literals. It is not an escaping routine and must never be
 * handed a runtime value: a value containing a quote is interpolated verbatim,
 * not rejected.
 */
export function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/**
 * {@link inList} for a closed set of NUMBERS — unquoted, so `in (1, -1)`.
 *
 * The same drift argument applies and is why this exists rather than the CHECK
 * spelling its values out independently, where the tuple and the constraint can
 * silently stop agreeing with each other.
 *
 * Rendering is deliberately `join(', ')` so the emitted DDL is byte-identical to
 * what an already-applied migration contains — a cosmetic difference here would
 * make drizzle-kit propose a constraint drop/recreate for no change at all.
 *
 * Non-finite values are refused rather than rendered: `Infinity` and `NaN`
 * stringify to identifiers Postgres parses as column references, so an
 * unguarded one becomes a syntactically valid CHECK against a column that does
 * not exist — a migration failure far from its cause.
 */
export function numericInList(values: readonly number[]): string {
  return values
    .map((value) => {
      if (!Number.isFinite(value)) {
        throw new Error(
          `numericInList received ${String(value)}, which is not a SQL numeric literal — Postgres would parse it as a column reference`,
        );
      }
      return String(value);
    })
    .join(', ');
}

/**
 * A `const` tuple rendered as a SQL `array[…]::text[]` literal — the ARRAY
 * analogue of {@link inList}, for a `text[]` column whose elements come from a
 * closed value set. A CHECK written `<@` (containment) against this literal is
 * trivially satisfied by an empty array.
 *
 * Same safety contract as {@link inList}: `const` tuples only, never a runtime
 * value.
 */
export function textArrayLiteral(values: readonly string[]): string {
  return `array[${inList(values)}]::text[]`;
}
