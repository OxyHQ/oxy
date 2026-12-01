import type { SQL } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { DATABASE_CASING } from './casing';
import {
  type QueryLimits,
  openPostgresClient,
  resolveQueryLimits,
  withStatementTimeout,
} from './client';
import {
  type PreparedStatementsSetting,
  assertPreparedStatementsAllowed,
  createStatementBudget,
  preparingClient,
  withCustomPlans,
} from './prepared';
import {
  type BunSqlClient,
  type BunSqlClientOptions,
  type OxyBunSqlDatabase,
  bunSqlDrizzle,
  openBunSqlClient,
} from './driver';

/**
 * The narrowest thing a mechanism in this package needs: something that can run
 * a drizzle SQL chunk and hand back rows.
 *
 * Declared structurally rather than as `PostgresJsDatabase<typeof schema>`,
 * because that type names the CONSUMER's schema and nothing in a shared package
 * may. A transaction handle satisfies it as readily as a pool does, which is
 * what lets a sweep or a gate run inside one — verified directly: both a real
 * `PostgresJsDatabase` and the `tx` handle inside `db.transaction(cb)` type-check
 * as `SqlExecutor` (see `__tests__/database.test.ts`).
 *
 * ## Why `migrate/*` does NOT take one of these
 *
 * Everything under `migrate/` takes a raw driver client (`RawSqlClient`, which
 * a postgres.js `Sql` and a `Bun.SQL` both satisfy) instead, and that is a
 * decision rather than an oversight — do not "unify" the two. Migration-time
 * code runs before a drizzle handle over the caller's schema is meaningful at
 * all, owns its own single-use connection, and needs `unsafe()` for DDL that
 * cannot take a bound parameter (`CREATE EXTENSION`, `CREATE DATABASE`).
 * `SqlExecutor` exists so a sweep or a gate can run inside a caller's
 * TRANSACTION; a migrator has no such requirement.
 *
 * `execute` is deliberately NOT generic on this method. drizzle's own
 * `PgDatabase.execute<TRow>()` returns `PgRaw<PgQueryResultKind<...>>` — a
 * concrete class with private fields, not a plain `Promise<TRow[]>` — so no
 * hand-written `execute<T>(query): Promise<T[]>` can ever structurally match
 * it: TypeScript rejects the assignment on `T` alone (`'T' could be
 * instantiated with an arbitrary type`), and constraining `T` to
 * `Record<string, unknown>` does not fix this, because a generic-method
 * comparison also fails once the source's `T` and the target's `T` are
 * required to unify as arbitrary-but-matching subtypes rather than the exact
 * same type. Fixing the return type to `Record<string, unknown>[]` (still a
 * plain array — `postgres.js`'s `RowList<T>` is `T & Iterable<...> &
 * ResultQueryMeta<...>`, so it structurally IS a `T[]`) removes the
 * conflict entirely: no generic left to disagree over. Row typing at the call
 * site is recovered via {@link executeRows}, a generic FUNCTION rather than a
 * generic METHOD — the shape drizzle's own `execute<TRow>` uses is simply not
 * reachable from a plain interface, but a caller-side assertion is, and it's
 * the same trust boundary drizzle's own generic already relies on (nothing
 * validates `TRow` against the query at runtime, on either side).
 */
export interface SqlExecutor {
  execute(query: SQL): Promise<Record<string, unknown>[]>;
}

/**
 * Run a query through an executor and assert the row shape the caller already
 * knows the query returns — the same trust boundary drizzle's own
 * `db.execute<TRow>()` relies on, recovered here because {@link SqlExecutor}
 * cannot carry a generic method (see its doc comment for why). Nothing here
 * validates `TRow` against the query; a caller asking for the wrong shape gets
 * a wrong TYPE, not a caught error.
 */
export async function executeRows<TRow extends Record<string, unknown>>(
  executor: SqlExecutor,
  query: SQL,
): Promise<TRow[]> {
  return (await executor.execute(query)) as TRow[];
}

/**
 * A drizzle handle over the consumer's own schema. Drizzle's own `drizzle()`
 * factory returns `PostgresJsDatabase<TSchema> & { $client: TClient }` (see
 * `drizzle-orm/postgres-js/driver.d.ts`) — the `$client` escape hatch back to
 * the underlying postgres.js client is really there at runtime, so the type
 * alias has to carry it too, or `createDatabase`'s declared return type lies
 * about what callers actually get back.
 */
export type OxyDatabase<TSchema extends Record<string, unknown>> = PostgresJsDatabase<TSchema> & {
  $client: postgres.Sql;
};

export interface CreateDatabaseOptions<TSchema extends Record<string, unknown>>
  extends QueryLimits {
  /**
   * Connection string for the database this handle talks to.
   *
   * Named `databaseUrl` to match `RunMigrationsOptions.databaseUrl`, so one
   * concept has one name across the package. (`CreateTestDatabaseOptions.adminUrl`
   * is genuinely a different thing — a MAINTENANCE-database URL a throwaway
   * database is created on — and keeps its own name for that reason.)
   */
  readonly databaseUrl: string;
  readonly schema: TSchema;
  /** The default driver. Omitting `driver` means exactly this. */
  readonly driver?: 'postgres-js';
  /**
   * postgres.js pool options. The caller owns pool sizing and idle/lifetime
   * timeouts; each option set here wins over this package's defaults
   * (`connect_timeout`, `keep_alive`, `connection.statement_timeout`). Set the
   * statement timeout with `statementTimeoutMs` rather than
   * `connection.statement_timeout`: only the former moves the query deadline
   * with it.
   */
  readonly client?: postgres.Options<Record<string, never>>;
  /**
   * Send drizzle's parameterised queries as prepared statements: one round
   * trip each, instead of two, once a connection has prepared the statement.
   * Off by default. `true` means the defaults; the object form bounds how
   * many distinct statements the pool prepares. Refused on a pooler's port and
   * with `client.prepare: false`. Plans, pool scheduling and rows stay as
   * they were; see `prepared.ts` for what changes and what does not.
   */
  readonly preparedStatements?: PreparedStatementsSetting;
}

/**
 * {@link createDatabase}'s options for Bun's built-in client — opt-in, Bun
 * only. Nothing here names a postgres.js type, and the handle it returns is
 * typed without one either.
 */
export interface CreateBunSqlDatabaseOptions<TSchema extends Record<string, unknown>>
  extends Pick<QueryLimits, 'statementTimeoutMs'> {
  /** As {@link CreateDatabaseOptions.databaseUrl}. */
  readonly databaseUrl: string;
  readonly schema: TSchema;
  readonly driver: 'bun-sql';
  /**
   * `Bun.SQL` pool options, under Bun's names; each one's postgres.js
   * equivalent is named on {@link BunSqlClientOptions}. The caller owns pool
   * sizing and timeouts.
   */
  readonly client?: BunSqlClientOptions;
  /**
   * Refused on `bun-sql`: a prepared `Bun.SQL` statement double-encodes every
   * `jsonb()` write (see {@link BunSqlClientOptions.prepare}).
   */
  readonly preparedStatements?: false;
}

/**
 * Build a drizzle handle and the client underneath it.
 *
 * Deliberately NOT a singleton: process lifecycle, health checks and shutdown
 * ordering differ per application, so each one keeps its own. What this
 * guarantees is the part that must NOT differ — that the handle is built with
 * `DATABASE_CASING`, so the SQL queries reference matches the SQL migrations
 * created.
 *
 * ## Drivers
 *
 * postgres.js by default, unchanged. `driver: 'bun-sql'` builds the handle on
 * Bun's built-in `Bun.SQL` through `drizzle-orm/bun-sql` instead — Bun only,
 * refused with a clear error under Node, and never chosen implicitly (see
 * `driver.ts`). Both return synchronously and both hand back `{ db, client }`;
 * shut the bun-sql client down with `client.close({ timeout })` where the
 * postgres.js one uses `client.end({ timeout })`. The bun-sql client is always
 * unprepared, because a prepared one double-encodes every `jsonb()` write (see
 * `BunSqlClientOptions.prepare`).
 *
 * ## Prepared statements
 *
 * `preparedStatements` (postgres.js only, off by default) sends drizzle's
 * parameterised queries prepared, one round trip each instead of two once a
 * connection has prepared the statement, with every connection planning each
 * run for its own values as before (`prepared.ts`).
 *
 * ## Limits
 *
 * The postgres.js pool is opened by `openPostgresClient` (`client.ts`), so it
 * starts every connection with `statement_timeout` (`statementTimeoutMs`,
 * default 5 minutes) and a client-side query deadline that destroys a
 * connection the server has gone silent on (`queryDeadlineMs`, derived from
 * the statement timeout). A `bun-sql` handle gets the statement timeout only:
 * `Bun.SQL` has no socket hook to hang the deadline on.
 */
export function createDatabase<TSchema extends Record<string, unknown>>(
  options: CreateDatabaseOptions<TSchema>,
): { db: OxyDatabase<TSchema>; client: postgres.Sql };
export function createDatabase<TSchema extends Record<string, unknown>>(
  options: CreateBunSqlDatabaseOptions<TSchema>,
): { db: OxyBunSqlDatabase<TSchema>; client: BunSqlClient };
export function createDatabase<TSchema extends Record<string, unknown>>(
  options: CreateDatabaseOptions<TSchema> | CreateBunSqlDatabaseOptions<TSchema>,
):
  | { db: OxyDatabase<TSchema>; client: postgres.Sql }
  | { db: OxyBunSqlDatabase<TSchema>; client: BunSqlClient } {
  if (options.driver === 'bun-sql') {
    // The type forbids it; this catches an untyped or cast caller.
    if ((options.preparedStatements as unknown) ?? false) {
      throw new Error(
        "@oxy.so/db: driver 'bun-sql' refuses preparedStatements. On a prepared statement " +
          'Bun.SQL JSON-encodes the text drizzle already serialised for a jsonb column. ' +
          "Use driver 'postgres-js' (the default) for prepared statements.",
      );
    }
    const { statementTimeoutMs } = resolveQueryLimits({
      statementTimeoutMs: options.statementTimeoutMs,
    });
    const connection = withStatementTimeout(statementTimeoutMs, options.client?.connection);
    const client = openBunSqlClient(options.databaseUrl, {
      ...options.client,
      ...(connection ? { connection: connection as BunSqlClientOptions['connection'] } : {}),
    });
    // `drizzle-orm/bun-sql` is loaded at runtime (see `driver.ts`), so its
    // return is untyped here; it IS a `BunSQLDatabase<TSchema>` with `$client`
    // attached, which `database.typetest.ts` holds equal to the declared type.
    const db = bunSqlDrizzle(client, {
      schema: options.schema,
      casing: DATABASE_CASING,
    }) as OxyBunSqlDatabase<TSchema>;
    return { db, client };
  }
  const prepared = options.preparedStatements ?? false;
  if (prepared === false) {
    const client = openPostgresClient(options.databaseUrl, options);
    return {
      db: drizzle(client, { schema: options.schema, casing: DATABASE_CASING }),
      client,
    };
  }
  const budget = createStatementBudget(prepared === true ? {} : prepared);
  const client = openPostgresClient(options.databaseUrl, {
    ...options,
    client: {
      ...options.client,
      connection: withCustomPlans(options.client?.connection),
    },
  });
  // Checked on what postgres.js resolved, so a URL, option or environment
  // variable that wins over another is the one checked. Nothing has connected
  // yet (postgres.js connects on the first query).
  try {
    assertPreparedStatementsAllowed(client);
  } catch (error) {
    void client.end({ timeout: 0 });
    throw error;
  }
  const db = drizzle(preparingClient(client, budget), {
    schema: options.schema,
    casing: DATABASE_CASING,
  });
  // drizzle keeps the view it was given as `$client`; a caller reaching for
  // the pool gets the pool itself, whose queries go exactly as they ask.
  db.$client = client;
  return { db, client };
}
