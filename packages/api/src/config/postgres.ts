/**
 * PostgreSQL Connection
 *
 * Drizzle ORM over postgres.js (`drizzle-orm/postgres-js`). Runtime-agnostic:
 * the same code path serves the Node production server, `bun --watch` in dev,
 * and jest.
 *
 * Connect once at boot, then read the handle synchronously from anywhere via
 * `getDb()`.
 */

import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { logger } from '../utils/logger';
import { ConfigurationError, getEnvNumber } from './env';
import {
  DEFAULT_POOL_STATEMENT_TIMEOUT_MS,
  type PreparedStatementsOptions,
  createDatabase,
  resolveQueryLimits,
} from '@oxy.so/db';
import * as schema from '../db/schema';
import { assertPersistedBillingNamespace, readPersistedBillingNamespace } from './billingNamespace';

/**
 * Connection-pool defaults, overridable per deployment. Kept deliberately
 * small: a Postgres connection is a server-side PROCESS,
 * not a thread, so an oversized pool costs the database real memory. Raise
 * deliberately, against a measurement.
 */
const DEFAULT_MAX_POOL_SIZE = 20;
/** Seconds a pooled connection may sit unused before it is closed. */
const DEFAULT_IDLE_TIMEOUT_SECONDS = 30;
/** Seconds to wait for a new connection before failing the query. */
const DEFAULT_CONNECT_TIMEOUT_SECONDS = 10;
/** Seconds a pooled connection may live before it is recycled. */
const DEFAULT_MAX_LIFETIME_SECONDS = 1800;
/** Seconds `closePostgres` waits for in-flight queries before forcing the socket shut. */
const CLOSE_TIMEOUT_SECONDS = 5;

export type Database = PostgresJsDatabase<typeof schema>;

/**
 * An open transaction on that pool — the handle `db.transaction(async (tx) => …)`
 * passes its callback.
 *
 * DERIVED from `Database` rather than written out, so it cannot drift from the
 * schema or from drizzle's generics when either changes.
 */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Either handle. A write that must be able to JOIN a caller's transaction takes
 * this: a `Transaction` is not assignable to `Database` (it has no `$client`),
 * so a helper typed only as `Database` silently forces its caller to run outside
 * the transaction — which is how a guarded write loses its atomicity with the
 * work it is supposed to be atomic WITH.
 */
export type DatabaseOrTransaction = Database | Transaction;

/**
 * How many distinct statements the API's pool prepares. oxy-api ran 1,039 in
 * four days (2026-12-01, `pg_stat_statements`); 275 carried 99% of the calls,
 * so the package default (250) is below its working set. At about 22 KB per
 * statement per connection, 400 bounds a connection at about 9 MB.
 */
export const API_MAX_PREPARED_STATEMENTS = 400;

/**
 * Prepared statements (`@oxy.so/db`'s `prepared.ts`): a warm parameterised
 * query costs one round trip instead of two, every run still planned for its
 * own values. Read strictly, so a typo fails the boot instead of silently
 * meaning something else:
 *
 * - `PG_PREPARED_STATEMENTS`: `true`/`1` on, `false`/`0` off; unset or empty
 *   is off. Nothing turns it on by default: enabling it is setting `true` on a
 *   task (oxy-api's in oxy-infra), and `false` (or removing it) turns it off.
 * - `PG_MAX_PREPARED_STATEMENTS`, read only when it is on: a whole number;
 *   `0` turns it off; unset or empty is {@link API_MAX_PREPARED_STATEMENTS}.
 */
export function preparedStatementsFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): (PreparedStatementsOptions & { maxStatements: number }) | false {
  const flag = environment.PG_PREPARED_STATEMENTS?.trim().toLowerCase() ?? '';
  if (!['', 'true', '1', 'false', '0'].includes(flag)) {
    throw new ConfigurationError(
      `PG_PREPARED_STATEMENTS must be true, false, 1 or 0, got ${JSON.stringify(flag)}.`,
    );
  }
  if (flag !== 'true' && flag !== '1') return false;
  const bound = environment.PG_MAX_PREPARED_STATEMENTS?.trim() ?? '';
  if (bound !== '' && !/^\d+$/.test(bound)) {
    throw new ConfigurationError(
      `PG_MAX_PREPARED_STATEMENTS must be a whole number (0 turns preparing off), got ${JSON.stringify(bound)}.`,
    );
  }
  const maxStatements = bound === '' ? API_MAX_PREPARED_STATEMENTS : Number(bound);
  if (maxStatements === 0) return false;
  return {
    maxStatements,
    onLimitReached: (limit: number) =>
      logger.warn('Postgres prepared-statement bound reached; further statements run unprepared', {
        maxStatements: limit,
      }),
  };
}

let db: Database | null = null;
let client: postgres.Sql | null = null;
let billingDeclaration: string | null = null;

/**
 * Open the connection pool. Call once during startup, before serving traffic.
 *
 * Idempotent: a second call returns the existing handle rather than opening a
 * second pool.
 *
 * @throws {ConfigurationError} When `DATABASE_URL` is unset — a startup
 *   misconfiguration; fail fast and loudly rather than degrade.
 */
export async function connectPostgres(): Promise<Database> {
  if (db) {
    assertPersistedBillingNamespace(billingDeclaration);
    return db;
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new ConfigurationError(
      'DATABASE_URL is not set. See .env.example, or start a local Postgres ' +
        'with: docker compose -f docker-compose.dev.yml up -d postgres',
    );
  }

  const maxPoolSize = getEnvNumber('PG_MAX_POOL_SIZE', DEFAULT_MAX_POOL_SIZE);
  // `statement_timeout` on every connection, and the client-side deadline that
  // destroys a connection the server has gone silent on, both from
  // `@oxy.so/db` (see its `client.ts`). A one-shot that legitimately runs
  // longer statements raises PG_STATEMENT_TIMEOUT_MS on its task (the deadline
  // follows it); 0 lifts both.
  const limits = resolveQueryLimits({
    statementTimeoutMs: getEnvNumber('PG_STATEMENT_TIMEOUT_MS', DEFAULT_POOL_STATEMENT_TIMEOUT_MS),
    queryDeadlineMs: process.env.PG_QUERY_DEADLINE_MS
      ? getEnvNumber('PG_QUERY_DEADLINE_MS', 0)
      : undefined,
  });
  const preparedStatements = preparedStatementsFromEnvironment(process.env);
  // `createDatabase` builds the handle with `DATABASE_CASING`: drizzle applies
  // `casing` at RUNTIME when building SQL, drizzle-kit applies it at GENERATE
  // time when emitting DDL, and they must agree or queries reference columns
  // the migrations never created.
  const { db: candidate, client: instanceClient } = createDatabase({
    databaseUrl: url,
    schema,
    ...limits,
    preparedStatements,
    client: {
      max: maxPoolSize,
      idle_timeout: getEnvNumber('PG_IDLE_TIMEOUT_SECONDS', DEFAULT_IDLE_TIMEOUT_SECONDS),
      connect_timeout: getEnvNumber('PG_CONNECT_TIMEOUT_SECONDS', DEFAULT_CONNECT_TIMEOUT_SECONDS),
      max_lifetime: getEnvNumber('PG_MAX_LIFETIME_SECONDS', DEFAULT_MAX_LIFETIME_SECONDS),
      onnotice: (notice) => logger.debug('Postgres notice', { notice: notice.message }),
    },
  });

  // postgres.js connects lazily, so constructing the pool proves nothing. Issue
  // a real round trip here so an unreachable/misconfigured database fails during
  // startup instead of on the first user request — and only publish the handle
  // once that round trip succeeded.
  try {
    await instanceClient`select 1`;
  } catch (error) {
    await instanceClient.end({ timeout: CLOSE_TIMEOUT_SECONDS });
    throw error;
  }

  try {
    billingDeclaration = await readPersistedBillingNamespace(candidate);
    assertPersistedBillingNamespace(billingDeclaration);
  } catch (error) {
    await instanceClient.end({ timeout: CLOSE_TIMEOUT_SECONDS });
    throw error;
  }
  client = instanceClient;
  db = candidate;

  logger.info('Connected to PostgreSQL successfully', {
    maxPoolSize,
    ...limits,
    preparedStatements: preparedStatements ? preparedStatements.maxStatements : false,
  });
  assertPersistedBillingNamespace(billingDeclaration);
  return db;
}

/**
 * The connection opened by `connectPostgres()`.
 *
 * @throws {ConfigurationError} If called before `connectPostgres()` resolved —
 *   a programming error (a query issued before startup finished), not a
 *   runtime condition to recover from.
 */
export function getDb(): Database {
  if (!db) {
    throw new ConfigurationError(
      'PostgreSQL is not connected. Call connectPostgres() during startup ' +
        'before issuing queries.',
    );
  }
  assertPersistedBillingNamespace(billingDeclaration);
  return db;
}

/**
 * Whether `connectPostgres()` has published a handle.
 *
 * SYNCHRONOUS and cheap, so a hot synchronous caller (the CORS origin
 * registry's background refresh gate) can ask "is there a pool at all?"
 * without a round trip. It is deliberately NOT a liveness check: a pool can
 * exist while the server is unreachable. Anything that must know the database
 * ANSWERS — the health endpoint, the startup gate — uses
 * {@link checkPostgresHealth}, which issues a real query.
 */
export function isPostgresConnected(): boolean {
  return db !== null;
}

/**
 * Whether the database answers a trivial query right now. Backs `GET /health`.
 *
 * Never throws: an unreachable database is a health-check RESULT, not an error
 * for the caller to handle.
 */
export async function checkPostgresHealth(): Promise<boolean> {
  const instanceClient = client;
  if (!instanceClient) return false;
  try {
    await instanceClient`select 1`;
    return true;
  } catch (error) {
    logger.error('Postgres health check failed:', error);
    return false;
  }
}

/**
 * Close the pool (for shutdown hooks). Safe to call when never connected.
 */
export async function closePostgres(): Promise<void> {
  const instanceClient = client;
  if (!instanceClient) return;
  client = null;
  db = null;
  await instanceClient.end({ timeout: CLOSE_TIMEOUT_SECONDS });
}
