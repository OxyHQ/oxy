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
 * missed. A pass that finds nothing locks and writes no row.
 *
 * ## Gentle on a shared database
 *
 * One batch runs at a time across the whole fleet: it holds the state row
 * (`FOR UPDATE SKIP LOCKED`), and the state row says when the next may start, so
 * adding API tasks adds no load. After each batch it rests several times as long
 * as the batch took, and far longer after a slow one. It gives way to writers:
 * a short `lock_timeout` makes it, never them, the one that backs off.
 * `PEOPLE_SEARCH_BACKFILL=off` pauses it; progress is in the state row, so it
 * resumes where it stopped.
 */

import { sqlStateOf } from '@oxy.so/db';
import { asc, eq, gt, sql } from 'drizzle-orm';
import { peopleSearchBackfillEnabled } from '../config/peopleSearchFlags';
import { getDb, type Transaction } from '../config/postgres';
import { peopleSearchBackfills, type PeopleSearchBackfillStage } from '../db/schema/peopleSearch';
import {
  PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION,
  PEOPLE_SEARCH_FOLD_VERSION,
  PEOPLE_SEARCH_PLACES_FILL_FUNCTION,
  PEOPLE_SEARCH_TRIGGERS,
} from '../db/schema/peopleSearchTriggers';
import { userLocations } from '../db/schema/userLocations';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import { type PeriodicJob, schedulePeriodicJob } from '../utils/periodicJobs';

/** Source rows per batch. */
const BATCH_SIZE = 200;
/** The shortest rest between two batches. */
const MIN_PAUSE_MS = 100;
/** The rest after a batch, as a multiple of its duration: busy at most a fifth of the time. */
const PAUSE_FACTOR = 4;
/** A batch slower than this says the database is busy. */
const SLOW_BATCH_MS = 2_000;
/** The first rest after a slow or blocked batch; doubles for each one in a row. */
const BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
/** Passes after which one that still writes means something is wrong. */
const EXPECTED_PASSES = 3;
const SUSPECT_PASS_PAUSE_MS = 60 * 60 * 1000;
/** A batch yields to any writer well before Postgres would look for a deadlock (1 s). */
const LOCK_TIMEOUT = '500ms';
const STATEMENT_TIMEOUT = '30s';
/** SQLSTATEs of a batch that lost to a writer: lock_not_available, deadlock_detected. */
const LOST_TO_A_WRITER = new Set(['55P03', '40P01']);

/** How often each task looks for work, and how long one look may keep working. */
const TICK_INTERVAL_MS = 5_000;
const FIRST_TICK_DELAY_MS = 60_000;
const TICK_BUDGET_MS = 10_000;
const PROGRESS_LOG_EVERY_BATCHES = 250;

export interface PeopleSearchBackfillOptions {
  batchSize?: number;
  minPauseMs?: number;
  pauseFactor?: number;
}

export type PeopleSearchBackfillStep =
  /** A batch ran and committed; the next may start after `pauseMs`. */
  | { status: 'ran'; stage: PeopleSearchBackfillStage; written: number; pauseMs: number }
  /** The documents are complete and verified. */
  | { status: 'ready' }
  /** Another task holds the state, or the next batch is not due yet. */
  | { status: 'waiting'; waitMs: number | null }
  /** A writer held what the batch needed; it rolled back and rests. */
  | { status: 'blocked' };

/** Slow or blocked batches in a row, in this process. */
let strikes = 0;

function backoffMs(): number {
  strikes += 1;
  return Math.min(BACKOFF_MS * 2 ** (strikes - 1), MAX_BACKOFF_MS);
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

async function batch(options: PeopleSearchBackfillOptions): Promise<PeopleSearchBackfillStep> {
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const minPauseMs = options.minPauseMs ?? MIN_PAUSE_MS;
  const pauseFactor = options.pauseFactor ?? PAUSE_FACTOR;
  const version = eq(peopleSearchBackfills.foldVersion, PEOPLE_SEARCH_FOLD_VERSION);

  return getDb().transaction(
    async (tx): Promise<PeopleSearchBackfillStep> => {
      await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`));
      await tx.execute(sql.raw(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`));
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
        .where(version)
        .for('update', { skipLocked: true });

      if (!state) {
        // Another task holds it, or it does not exist yet: create it then, and
        // start at once.
        const created = await tx
          .insert(peopleSearchBackfills)
          .values({ foldVersion: PEOPLE_SEARCH_FOLD_VERSION })
          .onConflictDoNothing()
          .returning({ foldVersion: peopleSearchBackfills.foldVersion });
        return { status: 'waiting', waitMs: created.length > 0 ? 0 : null };
      }
      if (state.readyAt) return { status: 'ready' };
      if (state.waitMs > 0) return { status: 'waiting', waitMs: state.waitMs };

      const started = performance.now();
      const ids = await sourceIds(tx, state.stage, state.cursor, batchSize);
      const written = await fillDocuments(tx, state.stage, ids);
      const duration = performance.now() - started;

      let pauseMs = Math.max(minPauseMs, Math.ceil(duration * pauseFactor));
      if (duration > SLOW_BATCH_MS) pauseMs = Math.max(pauseMs, backoffMs());
      else strikes = 0;

      const passWrites = state.passWrites + written;
      const next: Partial<typeof peopleSearchBackfills.$inferInsert> = {
        cursor: ids.at(-1) ?? state.cursor,
        passWrites,
        totalWrites: state.totalWrites + written,
      };
      let ready = false;
      if (ids.length < batchSize) {
        next.cursor = null;
        if (state.stage === 'accounts') {
          next.stage = 'places';
        } else {
          const passes = state.passes + 1;
          next.stage = 'accounts';
          next.passes = passes;
          next.passWrites = 0;
          ready = passWrites === 0 && (await documentsAreMaintained(tx));
          logger.info('People search backfill pass finished', {
            pass: passes,
            written: passWrites,
            ready,
          });
          if (!ready && passes >= EXPECTED_PASSES) {
            logger.error(
              'peopleSearch.backfill.not_converging',
              new Error(
                'A verification pass still had rows to write, or a trigger or index of the ' +
                  'people-search documents is disabled or invalid. Search keeps the previous query.',
              ),
              { pass: passes, written: passWrites },
            );
            pauseMs = Math.max(pauseMs, SUSPECT_PASS_PAUSE_MS);
          }
        }
      }

      await tx
        .update(peopleSearchBackfills)
        .set({
          ...next,
          nextBatchAt: sql`clock_timestamp() + make_interval(secs => ${pauseMs / 1000})`,
          ...(ready ? { readyAt: sql`clock_timestamp()` } : {}),
        })
        .where(version);

      if (ready) return { status: 'ready' };
      return { status: 'ran', stage: state.stage, written, pauseMs };
    },
    { isolationLevel: 'read committed' },
  );
}

/** One turn: at most one batch, run only if it is this task's to run and due. */
export async function runPeopleSearchBackfillBatch(
  options: PeopleSearchBackfillOptions = {},
): Promise<PeopleSearchBackfillStep> {
  try {
    return await batch(options);
  } catch (error) {
    if (!LOST_TO_A_WRITER.has(sqlStateOf(error) ?? '')) throw error;
    const pauseMs = backoffMs();
    await getDb()
      .update(peopleSearchBackfills)
      .set({ nextBatchAt: sql`clock_timestamp() + make_interval(secs => ${pauseMs / 1000})` })
      .where(eq(peopleSearchBackfills.foldVersion, PEOPLE_SEARCH_FOLD_VERSION));
    logger.warn('People search backfill gave way to a writer', { pauseMs });
    return { status: 'blocked' };
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * Work for at most `budgetMs`, resting as each batch asks. Returns the last
 * step, or `paused` when the flag says so.
 */
export async function runPeopleSearchBackfill(
  options: PeopleSearchBackfillOptions & { budgetMs?: number } = {},
): Promise<PeopleSearchBackfillStep | { status: 'paused' }> {
  const deadline = Date.now() + (options.budgetMs ?? TICK_BUDGET_MS);
  let batches = 0;
  for (;;) {
    if (!peopleSearchBackfillEnabled()) return { status: 'paused' };
    const step = await runPeopleSearchBackfillBatch(options);
    if (step.status === 'ready' || step.status === 'blocked') return step;
    const rest = step.status === 'ran' ? step.pauseMs : step.waitMs;
    if (rest === null || Date.now() + rest >= deadline) return step;
    if (step.status === 'ran') {
      batches += 1;
      if (batches % PROGRESS_LOG_EVERY_BATCHES === 0) {
        logger.info('People search backfill progress', { stage: step.stage, batches });
      }
    }
    await sleep(rest);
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
    run: async () => {
      if (complete) return;
      const step = await runPeopleSearchBackfill();
      if (step.status === 'ready') {
        complete = true;
        logger.info('People search documents are complete and verified');
      }
    },
  });
}
