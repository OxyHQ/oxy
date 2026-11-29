/**
 * Fills `people_search_documents` and `people_search_places` for the rows that
 * existed before their triggers, verifies them, and marks them ready.
 *
 * ## One pass writes what disagrees; a pass that writes nothing proves they agree
 *
 * A pass walks `users` and then `user_locations` by primary key and hands each
 * batch to the fill functions (`peopleSearchTriggers.ts`), which find the rows
 * whose document is missing or disagrees, lock only those, write them through
 * the same function the triggers use, and say how many. The first pass fills;
 * the next one verifies and repairs; the documents are ready after a whole pass
 * that wrote nothing, with every trigger enabled and every index valid. Rows
 * created or changed behind a pass are the triggers' work, so nothing is
 * missed. A pass that finds nothing locks and writes no source row.
 *
 * ## Gentle on a shared database
 *
 * The database is shared with other services, and filling costs more than the
 * documents: each batch locks the source rows it writes for, which dirties them
 * too, until it commits.
 *
 * - One batch runs at a time across the whole fleet: it holds the state row
 *   (`FOR UPDATE SKIP LOCKED`), and the state row says when the next may start,
 *   so adding API tasks adds no load.
 * - After a batch it rests for the longest of: a floor, several times what the
 *   batch took with its COMMIT (and so any wait for replicas), the time its
 *   writes are allowed at {@link WRITES_PER_SECOND}, and the time the WAL the
 *   server wrote meanwhile is allowed at {@link WAL_BYTES_PER_SECOND}. The WAL
 *   position is the server's, so other writers' volume lengthens the rest too.
 * - Every failed batch rests, longer each time in a row. The rest is committed
 *   to the state row before the batch runs, and replaced by the pace when it
 *   succeeds, so even a batch that takes its process down leaves it behind. The
 *   process rests too, for when the database takes no write. A statement that
 *   runs out of time also halves the next batch.
 * - It gives way to writers: a short `lock_timeout` makes it, never them, the
 *   one that backs off; a short `statement_timeout` bounds how long it holds a row.
 * - It rests while commits queue for the standbys or a standby falls behind: the
 *   limits of oxy-infra runbook 30 §4 for bulk work on the shared cluster, as far
 *   as the server shows them to this role (its own sessions' waits; standby lag
 *   only with `pg_monitor`). CPU and request latency are not visible from here.
 *   It starts no parallel workers.
 * - It starts no batch in a blocked time window or with
 *   `PEOPLE_SEARCH_BACKFILL=off` (`config/peopleSearchFlags.ts`). Progress is in
 *   the state row, so it resumes where it stopped.
 */

import { sqlStateOf } from '@oxy.so/db';
import { asc, eq, gt, sql } from 'drizzle-orm';
import {
  peopleSearchBackfillBlocked,
  peopleSearchBackfillEnabled,
} from '../config/peopleSearchFlags';
import { getDb, type Transaction } from '../config/postgres';
import { peopleSearchBackfills, type PeopleSearchBackfillStage } from '../db/schema/peopleSearch';
import {
  PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION,
  PEOPLE_SEARCH_DOCUMENTS_VERSION,
  PEOPLE_SEARCH_PLACES_FILL_FUNCTION,
  PEOPLE_SEARCH_TRIGGERS,
} from '../db/schema/peopleSearchTriggers';
import { userLocations } from '../db/schema/userLocations';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import { type PeriodicJob, schedulePeriodicJob } from '../utils/periodicJobs';

/** Source rows per batch. Those written for stay locked until it commits. */
const BATCH_SIZE = 100;
/** The shortest rest between two batches. */
const MIN_PAUSE_MS = 100;
/** The rest after a batch, as a multiple of its duration: busy at most a fifth of the time. */
const PAUSE_FACTOR = 4;
/** Documents written per second, at most. */
const WRITES_PER_SECOND = 300;
/** The WAL per second the backfill keeps under: about half of the server's usual rate. */
const WAL_BYTES_PER_SECOND = 2 * 1024 * 1024;
/** The longest rest the WAL written during one batch can ask for. */
const MAX_WAL_PAUSE_MS = 30_000;
/** A batch slower than this says the database is busy. */
const SLOW_BATCH_MS = 2_000;
/** The first rest after a slow or failed batch; doubles for each one in a row. */
const BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
/** Passes after which one that still writes means something is wrong. */
const EXPECTED_PASSES = 3;
const SUSPECT_PASS_PAUSE_MS = 60 * 60 * 1000;
/** A batch yields to any writer well before Postgres would look for a deadlock (1 s). */
const LOCK_TIMEOUT_MS = 500;
/** The longest one statement of a batch may run, and so hold the rows it locked. */
const STATEMENT_TIMEOUT_MS = 3_000;
/** Sessions seen waiting for a standby to confirm their commit, above which no batch starts. */
const MAX_SYNC_REP_WAITERS = 5;
/** Standby replay lag above which no batch starts. */
const MAX_REPLICA_LAG_SECONDS = 5;
/** The most a batch is halved after statements that ran out of time. */
const MAX_HALVINGS = 10;
/** SQLSTATEs of a batch that lost to a writer: lock_not_available, deadlock_detected. */
const LOST_TO_A_WRITER = new Set(['55P03', '40P01']);
/** SQLSTATE `query_canceled`, which is how a statement timeout arrives. */
const QUERY_CANCELED = '57014';

/** How often each task looks for work, and how long one look may keep working. */
const TICK_INTERVAL_MS = 5_000;
const FIRST_TICK_DELAY_MS = 60_000;
const TICK_BUDGET_MS = 10_000;
const PROGRESS_LOG_INTERVAL_MS = 60_000;

export interface PeopleSearchBackfillOptions {
  batchSize?: number;
  minPauseMs?: number;
  pauseFactor?: number;
  writesPerSecond?: number;
  walBytesPerSecond?: number;
  backoffMs?: number;
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  maxSyncRepWaiters?: number;
}

export interface PeopleSearchBackfillRunOptions extends PeopleSearchBackfillOptions {
  budgetMs?: number;
  progressLogIntervalMs?: number;
  /** Aborts when the process is stopping: no further batch starts and no rest is waited out. */
  signal?: AbortSignal;
  /** The clock the blocked time windows are read against. */
  now?: () => Date;
}

export type PeopleSearchBackfillStep =
  /** A batch ran and committed; the next may start after `pauseMs`. */
  | {
      status: 'ran';
      stage: PeopleSearchBackfillStage;
      pass: number;
      written: number;
      totalWritten: number;
      pauseMs: number;
    }
  /** The documents are complete and verified. */
  | { status: 'ready' }
  /** Another task holds the state, the next batch is not due, or the database is busy. */
  | { status: 'waiting'; waitMs: number | null }
  /** A writer held what the batch needed; it rolled back and rests. */
  | { status: 'blocked' }
  /** The batch failed for another reason; it rolled back and rests. */
  | { status: 'failed'; pauseMs: number };

export type PeopleSearchBackfillRun =
  | PeopleSearchBackfillStep
  /** `PEOPLE_SEARCH_BACKFILL` says not to run. */
  | { status: 'paused' }
  /** A blocked time window. */
  | { status: 'window' }
  /** The process is stopping. */
  | { status: 'stopped' };

/** Slow or failed batches in a row, in this process. */
let strikes = 0;
/** No batch before this (`performance.now()`), whether or not the state row took the rest. */
let restingUntil = 0;
/** How many times the batch is halved. */
let halvings = 0;
let inBlockedWindow = false;
let unreadableWalReported = false;
const progress = { loggedAt: Number.NEGATIVE_INFINITY, batches: 0, written: 0 };

export function resetPeopleSearchBackfillForTests(): void {
  strikes = 0;
  restingUntil = 0;
  halvings = 0;
  inBlockedWindow = false;
  unreadableWalReported = false;
  Object.assign(progress, { loggedAt: Number.NEGATIVE_INFINITY, batches: 0, written: 0 });
}

/** The rest the next slow or failed batch asks for. */
function nextBackoff(options: PeopleSearchBackfillOptions): number {
  return Math.min((options.backoffMs ?? BACKOFF_MS) * 2 ** strikes, MAX_BACKOFF_MS);
}

function backoff(options: PeopleSearchBackfillOptions): number {
  const pauseMs = nextBackoff(options);
  strikes += 1;
  return pauseMs;
}

/** Bound every wait of a transaction of the backfill. */
async function boundTransaction(
  tx: Transaction,
  options: PeopleSearchBackfillOptions,
): Promise<void> {
  const lock = Math.ceil(options.lockTimeoutMs ?? LOCK_TIMEOUT_MS);
  const statement = Math.ceil(options.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS);
  await tx.execute(sql.raw(`set local lock_timeout = ${lock}`));
  await tx.execute(sql.raw(`set local statement_timeout = ${statement}`));
  await tx.execute(sql.raw('set local max_parallel_workers_per_gather = 0'));
}

/**
 * Bytes of WAL the server has ever written, or nothing where it cannot be read;
 * the other limits on the pace still apply then. Never read inside a batch's
 * transaction, where a failure could not be set aside.
 */
async function walPosition(): Promise<number | null> {
  try {
    const [row] = await getDb().execute<{ position: number }>(
      sql`select (pg_current_wal_lsn() - '0/0'::pg_lsn)::float8 as position`,
    );
    return row.position;
  } catch (error) {
    if (!unreadableWalReported) {
      unreadableWalReported = true;
      logger.warn('People search backfill cannot read the WAL position', {
        sqlState: sqlStateOf(error),
      });
    }
    return null;
  }
}

/**
 * What the server shows of its replication's health. A role without
 * `pg_monitor` sees the waits of its own sessions and no standby lag.
 */
async function databaseLoad(tx: Transaction) {
  const [row] = await tx.execute<{ syncRepWaiters: number; replicaLagSeconds: number | null }>(sql`
    select
      (select count(*)::int from pg_stat_activity
        where wait_event = 'SyncRep') as "syncRepWaiters",
      (select extract(epoch from max(replay_lag))::float8
        from pg_stat_replication) as "replicaLagSeconds"
  `);
  return row;
}

/** Hold every task's next batch back until at least `pauseMs` from now. */
async function postpone(pauseMs: number, options: PeopleSearchBackfillOptions): Promise<void> {
  await getDb().transaction(async (tx) => {
    await boundTransaction(tx, options);
    await tx
      .update(peopleSearchBackfills)
      .set({
        nextBatchAt: sql`greatest(${peopleSearchBackfills.nextBatchAt}, clock_timestamp() + make_interval(secs => ${pauseMs / 1000}))`,
      })
      .where(eq(peopleSearchBackfills.foldVersion, PEOPLE_SEARCH_DOCUMENTS_VERSION));
  });
}

/** Whether every trigger fires and every index of the documents can be used. */
async function documentsAreMaintained(tx: Transaction): Promise<boolean> {
  const triggers = Object.values(PEOPLE_SEARCH_TRIGGERS);
  const [row] = await tx.execute<{ triggers: number; invalid: number }>(sql`
    select
      (select count(*)::int from pg_trigger
        where tgname = any(${sql.param(triggers)}::text[]) and tgenabled in ('O', 'A')
          and tgrelid in ('users'::regclass, 'user_locations'::regclass)) as triggers,
      (select count(*)::int from pg_index
        where indrelid in ('people_search_documents'::regclass, 'people_search_places'::regclass)
          and not (indisvalid and indisready)) as invalid
  `);
  return row.triggers === triggers.length && row.invalid === 0;
}

/** The next batch of source ids of a stage, after the cursor. */
async function sourceIds(
  tx: Transaction,
  stage: PeopleSearchBackfillStage,
  cursor: string | null,
  limit: number,
): Promise<string[]> {
  const id = stage === 'accounts' ? users.id : userLocations.id;
  const table = stage === 'accounts' ? users : userLocations;
  const rows = await tx
    .select({ id })
    .from(table)
    .where(cursor === null ? undefined : gt(id, cursor))
    .orderBy(asc(id))
    .limit(limit);
  return rows.map((row) => row.id);
}

async function fillDocuments(
  tx: Transaction,
  stage: PeopleSearchBackfillStage,
  ids: string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const fill =
    stage === 'accounts'
      ? PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION
      : PEOPLE_SEARCH_PLACES_FILL_FUNCTION;
  const [row] = await tx.execute<{ written: number }>(
    sql`select ${sql.raw(fill)}(${sql.param(ids)}::text[]) as written`,
  );
  return row.written;
}

const thisVersion = eq(peopleSearchBackfills.foldVersion, PEOPLE_SEARCH_DOCUMENTS_VERSION);

/**
 * The state row, locked. With `skipLocked`, nothing when another task holds it
 * or there is none yet; without, wait for it as long as `lock_timeout` allows.
 */
async function lockState(tx: Transaction, { skipLocked }: { skipLocked: boolean }) {
  const [state] = await tx
    .select({
      stage: peopleSearchBackfills.stage,
      cursor: peopleSearchBackfills.cursor,
      passes: peopleSearchBackfills.passes,
      passWrites: peopleSearchBackfills.passWrites,
      totalWrites: peopleSearchBackfills.totalWrites,
      readyAt: peopleSearchBackfills.readyAt,
      waitMs: sql<number>`greatest(0, ceil(extract(epoch from ${peopleSearchBackfills.nextBatchAt} - clock_timestamp()) * 1000))::int`,
    })
    .from(peopleSearchBackfills)
    .where(thisVersion)
    .for('update', skipLocked ? { skipLocked: true } : {});
  return state;
}

/**
 * Take the next batch if it is due and nobody holds it, by pushing it back for
 * as long as a failure would rest. Committed before the batch runs: whatever
 * ends it, that rest is already there for every task. Returns what to answer
 * instead when there is nothing to take.
 */
async function claim(
  options: PeopleSearchBackfillOptions,
): Promise<PeopleSearchBackfillStep | null> {
  return getDb().transaction(async (tx): Promise<PeopleSearchBackfillStep | null> => {
    await boundTransaction(tx, options);
    const state = await lockState(tx, { skipLocked: true });
    if (!state) {
      // Another task holds it, or it does not exist yet: create it then, and
      // start at once.
      const created = await tx
        .insert(peopleSearchBackfills)
        .values({ foldVersion: PEOPLE_SEARCH_DOCUMENTS_VERSION })
        .onConflictDoNothing()
        .returning({ foldVersion: peopleSearchBackfills.foldVersion });
      return { status: 'waiting', waitMs: created.length > 0 ? 0 : null };
    }
    if (state.readyAt) return { status: 'ready' };
    if (state.waitMs > 0) return { status: 'waiting', waitMs: state.waitMs };

    const load = await databaseLoad(tx);
    const busy =
      load.syncRepWaiters > (options.maxSyncRepWaiters ?? MAX_SYNC_REP_WAITERS) ||
      (load.replicaLagSeconds ?? 0) > MAX_REPLICA_LAG_SECONDS;
    const restMs = busy ? backoff(options) : nextBackoff(options);
    await tx
      .update(peopleSearchBackfills)
      .set({ nextBatchAt: sql`clock_timestamp() + make_interval(secs => ${restMs / 1000})` })
      .where(thisVersion);
    if (!busy) return null;
    logger.warn('People search backfill waits for a busy database', { ...load, pauseMs: restMs });
    return { status: 'waiting', waitMs: restMs };
  });
}

/** What a batch's transaction committed. */
interface Committed {
  step: Extract<PeopleSearchBackfillStep, { status: 'ran' }>;
  finishedPass: { pass: number; written: number; ready: boolean } | null;
}

/**
 * Run the claimed batch, or nothing when there is nothing left of it. It waits
 * for the state row: the claim already keeps other batches away, and one of them
 * may hold the row for the instant it takes to see that.
 */
async function commitBatch(options: PeopleSearchBackfillOptions): Promise<Committed | null> {
  const batchSize = Math.max(1, Math.floor((options.batchSize ?? BATCH_SIZE) / 2 ** halvings));

  return getDb().transaction(
    async (tx): Promise<Committed | null> => {
      await boundTransaction(tx, options);
      const state = await lockState(tx, { skipLocked: false });
      if (!state || state.readyAt) return null;

      const ids = await sourceIds(tx, state.stage, state.cursor, batchSize);
      const written = await fillDocuments(tx, state.stage, ids);

      // The part of the rest known before COMMIT; it holds even if this task
      // dies before it can lengthen it.
      let pauseMs = Math.max(
        options.minPauseMs ?? MIN_PAUSE_MS,
        Math.ceil((written * 1000) / (options.writesPerSecond ?? WRITES_PER_SECOND)),
      );
      const passWrites = state.passWrites + written;
      const next: Partial<typeof peopleSearchBackfills.$inferInsert> = {
        cursor: ids.at(-1) ?? state.cursor,
        passWrites,
        totalWrites: state.totalWrites + written,
      };
      let finishedPass: Committed['finishedPass'] = null;
      if (ids.length < batchSize) {
        next.cursor = null;
        if (state.stage === 'accounts') {
          next.stage = 'places';
        } else {
          const pass = state.passes + 1;
          next.stage = 'accounts';
          next.passes = pass;
          next.passWrites = 0;
          const ready = passWrites === 0 && (await documentsAreMaintained(tx));
          finishedPass = { pass, written: passWrites, ready };
          if (!ready && pass >= EXPECTED_PASSES) {
            pauseMs = Math.max(pauseMs, SUSPECT_PASS_PAUSE_MS);
          }
        }
      }

      await tx
        .update(peopleSearchBackfills)
        .set({
          ...next,
          nextBatchAt: sql`clock_timestamp() + make_interval(secs => ${pauseMs / 1000})`,
          ...(finishedPass?.ready ? { readyAt: sql`clock_timestamp()` } : {}),
        })
        .where(thisVersion);

      return {
        step: {
          status: 'ran',
          stage: state.stage,
          pass: state.passes + 1,
          written,
          totalWritten: state.totalWrites + written,
          pauseMs,
        },
        finishedPass,
      };
    },
    { isolationLevel: 'read committed' },
  );
}

function reportPass(pass: { pass: number; written: number; ready: boolean }): void {
  logger.info('People search backfill pass finished', pass);
  if (pass.ready || pass.pass < EXPECTED_PASSES) return;
  logger.error(
    'peopleSearch.backfill.not_converging',
    new Error(
      'A verification pass still had rows to write, or a trigger or index of the ' +
        'people-search documents is disabled or invalid. Search keeps the previous query.',
    ),
    { pass: pass.pass, written: pass.written },
  );
}

/** One batch, then the rest it asks for given what it really cost. */
async function batch(options: PeopleSearchBackfillOptions): Promise<PeopleSearchBackfillStep> {
  const instead = await claim(options);
  if (instead) return instead;

  const walBefore = await walPosition();
  const started = performance.now();
  const committed = await commitBatch(options);
  if (!committed) return { status: 'waiting', waitMs: null };

  const duration = performance.now() - started;
  const walAfter = await walPosition();
  halvings = Math.max(0, halvings - 1);

  let pauseMs = Math.max(
    committed.step.pauseMs,
    Math.ceil(duration * (options.pauseFactor ?? PAUSE_FACTOR)),
  );
  if (walBefore !== null && walAfter !== null) {
    const allowed =
      ((walAfter - walBefore) * 1000) / (options.walBytesPerSecond ?? WAL_BYTES_PER_SECOND);
    pauseMs = Math.max(pauseMs, Math.min(MAX_WAL_PAUSE_MS, Math.ceil(allowed - duration)));
  }
  if (duration > SLOW_BATCH_MS) pauseMs = Math.max(pauseMs, backoff(options));
  else strikes = 0;

  if (committed.finishedPass) reportPass(committed.finishedPass);
  if (committed.finishedPass?.ready) return { status: 'ready' };

  if (pauseMs > committed.step.pauseMs) {
    try {
      await postpone(pauseMs, options);
    } catch (error) {
      // The batch is committed; only the longer rest was not recorded.
      restingUntil = performance.now() + pauseMs;
      logger.warn('People search backfill could not record its rest', {
        sqlState: sqlStateOf(error),
        pauseMs,
      });
    }
  }
  return { ...committed.step, pauseMs };
}

/**
 * One turn: at most one batch, run only if it is this task's to run and due.
 * It never throws: a batch that fails, for whatever reason, rests before the
 * next one. The other tasks rest by what its claim committed; this one rests in
 * the process too, which is all there is when the claim itself failed.
 */
export async function runPeopleSearchBackfillBatch(
  options: PeopleSearchBackfillOptions = {},
): Promise<PeopleSearchBackfillStep> {
  const local = Math.ceil(restingUntil - performance.now());
  if (local > 0) return { status: 'waiting', waitMs: local };
  try {
    return await batch(options);
  } catch (error) {
    const sqlState = sqlStateOf(error);
    const pauseMs = backoff(options);
    restingUntil = performance.now() + pauseMs;
    if (sqlState === QUERY_CANCELED) halvings = Math.min(halvings + 1, MAX_HALVINGS);
    if (LOST_TO_A_WRITER.has(sqlState ?? '')) {
      logger.warn('People search backfill gave way to a writer', { pauseMs });
      return { status: 'blocked' };
    }
    // The driver's own message: the wrapper's repeats the statement and its
    // parameters, which are account ids.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    logger.error(
      'peopleSearch.backfill.batch_failed',
      new Error(cause instanceof Error ? cause.message : String(cause)),
      { sqlState, pauseMs },
    );
    return { status: 'failed', pauseMs };
  }
}

/** A rest that ends early when the process is stopping. */
function rest(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Counted across turns, and logged at most once an interval. */
function reportProgress(
  step: Extract<PeopleSearchBackfillStep, { status: 'ran' }>,
  intervalMs: number,
): void {
  progress.batches += 1;
  progress.written += step.written;
  const now = performance.now();
  if (now - progress.loggedAt < intervalMs) return;
  logger.info('People search backfill progress', {
    stage: step.stage,
    pass: step.pass,
    batches: progress.batches,
    written: progress.written,
    totalWritten: step.totalWritten,
  });
  Object.assign(progress, { loggedAt: now, batches: 0, written: 0 });
}

/**
 * Work for at most `budgetMs`, resting as each batch asks, and say why it
 * stopped.
 */
export async function runPeopleSearchBackfill(
  options: PeopleSearchBackfillRunOptions = {},
): Promise<PeopleSearchBackfillRun> {
  const deadline = Date.now() + (options.budgetMs ?? TICK_BUDGET_MS);
  for (;;) {
    if (options.signal?.aborted) return { status: 'stopped' };
    if (!peopleSearchBackfillEnabled()) return { status: 'paused' };
    if (peopleSearchBackfillBlocked(options.now?.())) {
      if (!inBlockedWindow) logger.info('People search backfill waits out a blocked time window');
      inBlockedWindow = true;
      return { status: 'window' };
    }
    inBlockedWindow = false;

    const step = await runPeopleSearchBackfillBatch(options);
    if (step.status === 'ran') {
      reportProgress(step, options.progressLogIntervalMs ?? PROGRESS_LOG_INTERVAL_MS);
    } else if (step.status !== 'waiting') {
      return step;
    }
    const restMs = step.status === 'ran' ? step.pauseMs : step.waitMs;
    if (restMs === null || Date.now() + restMs >= deadline) return step;
    await rest(restMs, options.signal);
  }
}

/**
 * Every API task registers it; the state row lets one batch run at a time. Once
 * the documents are ready this task stops looking.
 */
export function startPeopleSearchBackfillSchedule(): PeriodicJob {
  let complete = false;
  return schedulePeriodicJob({
    failureMessage: 'People search backfill failed',
    intervalMs: TICK_INTERVAL_MS,
    firstRunDelayMs: FIRST_TICK_DELAY_MS,
    run: async (signal) => {
      if (complete) return;
      const step = await runPeopleSearchBackfill({ signal });
      if (step.status === 'ready') {
        complete = true;
        logger.info('People search documents are complete and verified');
      }
    },
  });
}
