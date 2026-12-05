/**
 * Prepared statements for a drizzle handle on postgres.js: opt-in, per pool.
 *
 * ## Why drizzle's queries cost two round trips
 *
 * drizzle's postgres.js session sends every query through
 * `client.unsafe(sql, params, { prepare: false })` (a statement is prepared
 * only when the caller names it with drizzle's `.prepare('name')`). postgres.js
 * sends an unprepared statement that has parameters as two flights: Parse and
 * Describe, then, once the server has said what the parameter types are, Bind
 * and Execute. So every parameterised drizzle query costs two round trips, and
 * a query issued inside a transaction waits for both.
 *
 * A prepared statement pays that once per connection. postgres.js keeps a map
 * of the statements each connection has prepared, keyed by SQL text and
 * parameter types; the next time the same statement runs on that connection
 * it sends Bind and Execute alone, one round trip.
 *
 * ## What {@link preparingClient} changes, and what it keeps
 *
 * It hands drizzle a view of the pool whose `unsafe` (and the `unsafe` of
 * every transaction and savepoint it opens) sends a parameterised drizzle
 * query with `prepare: true`. Everything else is kept as it was:
 *
 * - **The plans.** An unprepared statement is planned for its own parameter
 *   values every time. A prepared one may, after five runs, be switched by the
 *   server to a generic plan that ignores them, which can be slower on skewed
 *   data. So the pool's connections start with
 *   `plan_cache_mode = force_custom_plan` (a caller's own `plan_cache_mode`
 *   wins): the server still plans every run for its values, as before; what is
 *   saved is the round trip and the parse. The setting is the SESSION's, so
 *   it also reaches the statements inside PL/pgSQL functions and triggers run
 *   on these connections, which `auto` could otherwise switch to a generic
 *   plan: they too are planned per run (more planning, never a worse plan). A
 *   function that wants otherwise says so itself (`SET plan_cache_mode` on
 *   the function, as oxy-api's `external_identity_group_members` does).
 * - **The pool's scheduling.** postgres.js lets a further query be written
 *   onto a connection behind a prepared one before it has answered
 *   (pipelining), which an unprepared one never allowed. Each prepared query
 *   here is marked so its connection takes nothing else until it has answered,
 *   exactly as before: a query waits for the first free connection rather than
 *   queueing behind a slow one.
 * - **What the server holds.** postgres.js never deallocates a statement while
 *   its connection lives. So the pool admits at most `maxStatements` distinct
 *   statements (SQL text plus parameter type shape) for preparing, each the
 *   second time it is met, first come, first served; a statement met only once,
 *   or past the bound, runs unprepared, as before. No
 *   connection can hold more than that many. Statements are admitted rather
 *   than evicted because postgres.js offers no way to deallocate one on every
 *   connection: an LRU here would forget statements the server still holds.
 *   A `where id in (...)` list of each distinct length is a distinct statement,
 *   which is what the bound is for.
 * - **The rows.** The same statement text is sent with the same parameter
 *   values and serialised by the same postgres.js serialisers, and the rows are
 *   parsed by the same parsers (the column types of a prepared statement come
 *   from its first Describe, and the server refuses to run one whose result
 *   types have changed since). `__tests__/prepared.live.test.ts` holds jsonb,
 *   json, arrays, bigint, numeric, timestamptz, enums and bytea byte-identical
 *   prepared and unprepared.
 *
 * ## When a migration changes a statement's result type
 *
 * The server refuses to run a prepared statement whose result columns have
 * changed type since it was prepared (`0A000`, "cached plan must not change
 * result type"; adding a column changes the result of a `select *`, and
 * changing a column's type changes any statement that returns it). drizzle's
 * own queries name every column, so adding one does not touch them; a raw
 * `select *` through `db.execute` does. postgres.js drops the statement from
 * its map and runs the query again, prepared afresh:
 *
 * - outside a transaction this is invisible, the query answers, with the
 *   values it was given (postgres.js 3.x would bind them serialised twice;
 *   every client this package builds is guarded, `retryGuard.ts`). The
 *   statement it replaces stays on that server connection, unused, until the
 *   connection closes;
 * - inside one, the first error has already aborted the transaction, so the
 *   transaction fails once with that `0A000`, and the next one on that
 *   connection prepares the statement afresh and succeeds. Unprepared, it
 *   would have answered. This is the one behaviour this option changes, once
 *   per connection per affected statement, after a migration that changes a
 *   result type while the old code is still serving.
 *
 * A related one, with no error to retry on: a statement's PARAMETER types are
 * fixed when it is prepared. After a migration widens a column (`integer` to
 * `bigint`), a connection that prepared a statement binding that column keeps
 * binding the old type, so a value only the wider type admits fails on it
 * (`22003`) until the connection is recycled (`max_lifetime`, `idle_timeout`)
 * or the pool restarts. Code that writes such values ships after the widening,
 * on fresh connections; a widening applied while that code already runs
 * (a post-rollout migration phase) needs a restart of the pool's tasks.
 *
 * ## Where it must not be used
 *
 * A named statement lives on one server connection. Behind a pooler in
 * transaction mode (PgBouncer) consecutive transactions may land on different
 * server connections, where the statement does not exist. So
 * {@link assertPreparedStatementsAllowed} refuses a connection to a pooler's
 * port, and `Bun.SQL` (`driver: 'bun-sql'`) is refused separately, because a
 * prepared `Bun.SQL` statement double-encodes every `jsonb()` write (see
 * `BunSqlClientOptions.prepare`).
 */

import type postgres from 'postgres';

/**
 * How many distinct statements a pool prepares by default. oxy-api's database
 * (2026-12-01, `pg_stat_statements`, four days) ran 1,039 distinct statements,
 * 87 of which carried 90% of the calls and 275 99%; Mention's, the busiest,
 * ran 1,803 (89 and 486). A statement held prepared costs the server about
 * 22 KB per connection (PostgreSQL 17, custom plans, an oxy-api-shaped join),
 * so this bounds each connection at about 5.5 MB. The busiest statements are
 * also the first a process meets twice, so first come, first served keeps them.
 */
export const DEFAULT_MAX_PREPARED_STATEMENTS = 250;

/**
 * Ports a connection pooler listens on in transaction mode, where a named
 * statement does not survive from one transaction to the next: PgBouncer
 * (PlanetScale's pooled port) and Supavisor's.
 */
export const POOLER_PORTS: readonly number[] = [6432, 6543];

/** The `preparedStatements` option's object form. */
export interface PreparedStatementsOptions {
  /**
   * The most distinct statements (SQL text plus parameter type shape) the pool
   * prepares; any further statement runs unprepared. Bounds what each server
   * connection holds. Default {@link DEFAULT_MAX_PREPARED_STATEMENTS}.
   */
  readonly maxStatements?: number;
  /**
   * Called once, the first time a statement is turned away because the pool
   * has admitted `maxStatements`, so a deployment can see that its bound is
   * too small for its workload.
   */
  readonly onLimitReached?: (maxStatements: number) => void;
}

/** `true`, `false`, or the options; `true` means the defaults. */
export type PreparedStatementsSetting = boolean | PreparedStatementsOptions;

/** Which statements a pool prepares: the first `maxStatements` it meets. */
export interface StatementBudget {
  readonly maxStatements: number;
  /** Whether `query` with these parameters may be sent prepared. */
  admit(query: string, params: readonly unknown[]): boolean;
  /** How many distinct statements have been admitted. */
  readonly admitted: number;
}

/**
 * The parameter type shape postgres.js keys its statement map on, or a finer
 * one. postgres.js names a statement by the SQL text and the types it infers
 * from the JavaScript values (`inferType` in its `types.js`): a Date, bytes, a
 * boolean, a bigint, an array by its first element, everything else untyped.
 * Telling apart at least what it tells apart is what makes
 * `maxStatements` a bound on the statements each connection holds.
 */
function typeTag(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return 'd';
  if (value instanceof Uint8Array) return 'u';
  if (typeof value === 'boolean') return 'b';
  if (typeof value === 'bigint') return 'i';
  if (Array.isArray(value)) return `[${typeTag(value[0])}`;
  if (typeof value === 'object' && 'type' in value) return `p${String(value.type)}`;
  return '';
}

/** How many statements met once a budget remembers, as a multiple of its bound. */
const SEEN_ONCE_FACTOR = 4;

/**
 * A budget of {@link PreparedStatementsOptions.maxStatements} distinct
 * statements. A statement is admitted the SECOND time the pool meets it: one
 * that runs once (a query built with values inlined, a one-off report) never
 * takes a place a repeated one could use. Its first run is unprepared, as it
 * always was.
 */
export function createStatementBudget(options: PreparedStatementsOptions = {}): StatementBudget {
  const maxStatements = options.maxStatements ?? DEFAULT_MAX_PREPARED_STATEMENTS;
  if (!Number.isSafeInteger(maxStatements) || maxStatements < 1) {
    throw new Error(
      `@oxy.so/db: preparedStatements.maxStatements must be a whole number >= 1, got ${maxStatements}.`,
    );
  }
  const admitted = new Set<string>();
  // Statements met once and not yet admitted. Bounded too: emptied when full,
  // which at worst makes a statement wait for two more sightings.
  const seenOnce = new Set<string>();
  let reported = false;
  return {
    maxStatements,
    get admitted() {
      return admitted.size;
    },
    admit(query, params) {
      const key = `${params.map(typeTag).join(',')}\u0000${query}`;
      if (admitted.has(key)) return true;
      if (admitted.size >= maxStatements) {
        if (!reported) {
          reported = true;
          options.onLimitReached?.(maxStatements);
        }
        return false;
      }
      if (seenOnce.delete(key)) {
        admitted.add(key);
        return true;
      }
      if (seenOnce.size >= maxStatements * SEEN_ONCE_FACTOR) seenOnce.clear();
      seenOnce.add(key);
      return false;
    },
  };
}

/** The settings postgres.js resolved for a pool, to the extent this module reads them. */
interface ResolvedSettings {
  readonly port?: unknown;
  readonly prepare?: unknown;
}

/**
 * Refuse `preparedStatements` where a named statement would not survive, from
 * the settings postgres.js itself RESOLVED for `client` (`client.options`), so
 * every way of naming them counts, whichever wins: the URL (one host or
 * several), the `host: 'h:6432'` and `port` options, `PGPORT`; and preparing
 * turned off by `prepare: false`, `no_prepare`, `?prepare=false` or
 * `PGPREPARE` (which postgres.js keeps as the STRING `'false'`).
 *
 * Refused: a pooler's port ({@link POOLER_PORTS}), where consecutive
 * transactions may run on different server connections; and a pool that does
 * not prepare at all, where the option would silently do nothing.
 *
 * A pooler on another port cannot be recognised from here. Turning the option
 * on is the caller's statement that the connection goes straight to the
 * server (or through a session-mode pooler, where a connection keeps its
 * server connection).
 */
export function assertPreparedStatementsAllowed(client: postgres.Sql): void {
  const settings = (client as unknown as { options: ResolvedSettings }).options;
  const ports = [settings.port].flat().map(Number);
  const pooled = ports.find((port) => POOLER_PORTS.includes(port));
  if (pooled !== undefined) {
    throw new Error(
      `@oxy.so/db: preparedStatements is refused on port ${pooled}, a connection pooler's. ` +
        'Behind a transaction-mode pooler consecutive transactions may run on different ' +
        'server connections, where a statement prepared on another does not exist. Connect ' +
        'to the server directly, or leave preparedStatements off.',
    );
  }
  if (settings.prepare === false || String(settings.prepare).toLowerCase() === 'false') {
    throw new Error(
      '@oxy.so/db: preparedStatements conflicts with the pool turning preparing off ' +
        '(prepare: false, no_prepare, ?prepare=false or PGPREPARE), which keeps every ' +
        'statement unprepared. Drop one of the two.',
    );
  }
  if (isPostgresJs4(client)) {
    throw new Error(
      '@oxy.so/db: preparedStatements is not supported on postgres.js 4.x yet. This mode is ' +
        'built on postgres.js 3.x semantics (one query in flight per connection, the ' +
        'error shapes of a refused or vanished statement) that 4.x changes. Leave ' +
        'preparedStatements off, or install postgres.js 3.x.',
    );
  }
}

/**
 * Whether `client` was built by postgres.js 4.x, from the settings it resolved:
 * 4.x carries its clocks as `options.timers`, 3.x has no such setting.
 */
export function isPostgresJs4(client: postgres.Sql): boolean {
  const settings = Reflect.get(client, 'options');
  return (
    typeof settings === 'object' &&
    settings !== null &&
    typeof Reflect.get(settings, 'timers') === 'object' &&
    Reflect.get(settings, 'timers') !== null
  );
}

/** The server runtime parameters a preparing pool starts every connection with. */
export function withCustomPlans(
  connection: Partial<postgres.ConnectionParameters> | undefined,
): Partial<postgres.ConnectionParameters> {
  return { plan_cache_mode: 'force_custom_plan', ...connection };
}

/** postgres.js's `unsafe` options, including the internal hook used below. */
type UnsafeOptions = postgres.UnsafeQueryOptions & {
  /**
   * postgres.js (`connection.js`, `execute`) asks this after writing a query
   * whether the connection may take another before this one answers; `false`
   * keeps it from pipelining, which is what an unprepared query always did.
   * The same hook postgres.js's own `begin` uses to reserve its connection.
   */
  onexecute?: () => boolean;
  simple?: boolean;
};

const noPipelining = (): boolean => false;

type Unsafe = (query: string, params?: unknown, options?: UnsafeOptions) => unknown;
type Scoped = (...args: unknown[]) => unknown;

/**
 * The pool, as drizzle should see it: identical, except that a parameterised
 * query drizzle sends unprepared is sent prepared when `budget` admits it, in
 * the pool and in every transaction and savepoint opened on it.
 *
 * Only the query drizzle sends is changed: one with parameters, that did not
 * ask for the simple protocol and is not already prepared. `client` itself is
 * untouched, and the view reads `client.unsafe` at call time, so anything that
 * instruments the pool's own `unsafe` still sees every query.
 */
export function preparingClient(client: postgres.Sql, budget: StatementBudget): postgres.Sql {
  const wrap = (sql: object): postgres.Sql =>
    new Proxy(sql, {
      get(target, property, receiver) {
        if (property === 'unsafe') {
          const unsafe = Reflect.get(target, property, receiver) as Unsafe;
          return (...args: unknown[]) => {
            const [query, params, options] = args as [unknown, unknown, UnsafeOptions | undefined];
            if (
              typeof query === 'string' &&
              Array.isArray(params) &&
              params.length > 0 &&
              options?.prepare !== true &&
              options?.simple === undefined &&
              options?.onexecute === undefined &&
              budget.admit(query, params)
            ) {
              return unsafe(query, params, { ...options, prepare: true, onexecute: noPipelining });
            }
            return Reflect.apply(unsafe, target, args);
          };
        }
        if (property === 'begin' || property === 'savepoint') {
          const scoped = Reflect.get(target, property, receiver) as Scoped;
          return (...args: unknown[]) => {
            const last = args.length - 1;
            const callback = args[last];
            if (typeof callback === 'function') {
              args[last] = (inner: object) =>
                (callback as (sql: postgres.Sql) => unknown)(wrap(inner));
            }
            return Reflect.apply(scoped, target, args);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    }) as postgres.Sql;
  return wrap(client);
}
