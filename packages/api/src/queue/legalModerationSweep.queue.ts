/**
 * The legal-moderation sweep: one scheduled tick, many small jobs.
 *
 * The flows of `docs/moderation/legal-flows-design.md` all end in "at time T,
 * do X unless Y happened first" — a delayed statement is released, a DMCA
 * counter-notice's content is restored on the tenth business day, a jury's
 * verdict is read, an authority order is retried. Each of those is a REAL
 * scheduled state in the database (a timestamp column and a conditional write),
 * and this module is only the clock that visits them:
 *
 *   - **BullMQ path** (`REDIS_URL` set): one repeatable job deduped by a stable
 *     scheduler id, so exactly ONE schedule exists across the fleet, and one
 *     worker runs each tick.
 *   - **In-process fallback** (no `REDIS_URL`, local dev and tests): an unref'd
 *     interval.
 *
 * Fleet-wide scheduling is a nicety, not the guarantee. Every task is
 * idempotent and claims its work with a conditional write on the state it
 * leaves, so a task that runs twice, or on two replicas, does its work once, and
 * a missed tick only delays work that was already due.
 *
 * A task that throws is logged and does not stop the others.
 */

import { Queue, Worker, type Job } from 'bullmq';
import { logger } from '../utils/logger';
import { COMPLETED_JOBS_RETENTION, FAILED_JOBS_RETENTION } from './constants';
import { getQueueConnectionOptions } from './connection';
import { isQueueEnabled } from './queueManager';

/** Queue name. BullMQ rejects `:` in queue names — use dashes. */
const QUEUE_NAME = 'legal-moderation-sweep';
const SCHEDULER_ID = 'legal-moderation-sweep-tick';
const JOB_NAME = 'legal-moderation-sweep-tick';

/**
 * How often the sweep ticks. A minute is the bound on how late a statutory date
 * is honoured and on how long a delayed notice waits past its time.
 */
export const LEGAL_MODERATION_SWEEP_INTERVAL_MS = 60 * 1000;

export interface LegalSweepTask {
  /** A stable name for the logs and the metrics. */
  name: string;
  run(now: Date): Promise<unknown>;
}

const tasks: LegalSweepTask[] = [];

/** Add a task to the tick; registering the same name twice replaces it. */
export function registerLegalSweepTask(task: LegalSweepTask): void {
  const at = tasks.findIndex((existing) => existing.name === task.name);
  if (at >= 0) tasks[at] = task;
  else tasks.push(task);
}

/** The registered task names, in order. */
export function legalSweepTaskNames(): string[] {
  return tasks.map((task) => task.name);
}

/**
 * Run every task once. Never throws: a task's failure is logged and the next
 * tick retries it.
 */
export async function runLegalModerationSweep(now: Date = new Date()): Promise<void> {
  for (const task of [...tasks]) {
    try {
      const result = await task.run(now);
      if (typeof result === 'number' && result > 0) {
        logger.info('[LegalSweep] Task did work', { task: task.name, count: result });
      }
    } catch (error) {
      logger.error(
        '[LegalSweep] Task failed',
        error instanceof Error ? error : new Error(String(error)),
        { task: task.name },
      );
    }
  }
}

let queue: Queue | null = null;
let worker: Worker | null = null;
let fallbackTimer: ReturnType<typeof setInterval> | null = null;

function startFallback(): void {
  if (fallbackTimer) return;
  fallbackTimer = setInterval(() => {
    void runLegalModerationSweep();
  }, LEGAL_MODERATION_SWEEP_INTERVAL_MS);
  // Never hold the event loop open: an interval on a module singleton hangs Jest and delays shutdown.
  fallbackTimer.unref?.();
}

async function teardownQueue(): Promise<void> {
  const w = worker;
  const q = queue;
  worker = null;
  queue = null;
  try {
    await w?.close();
    await q?.close();
  } catch (err) {
    logger.error(
      'Legal moderation sweep queue teardown failed',
      err instanceof Error ? err : new Error(String(err)),
    );
  }
}

/** Start the sweep: BullMQ when Redis is configured, otherwise the in-process interval. Never throws. */
export async function startLegalModerationSweepJobs(): Promise<void> {
  if (!isQueueEnabled()) {
    startFallback();
    logger.info('Legal moderation sweep using in-process interval fallback (REDIS_URL unset)');
    return;
  }

  try {
    queue = new Queue(QUEUE_NAME, {
      connection: getQueueConnectionOptions(),
      defaultJobOptions: {
        removeOnComplete: COMPLETED_JOBS_RETENTION,
        removeOnFail: FAILED_JOBS_RETENTION,
      },
    });
    queue.on('error', (err: Error) =>
      logger.error('Legal moderation sweep queue error', { error: err.message }),
    );
    worker = new Worker(
      QUEUE_NAME,
      async (_job: Job) => {
        await runLegalModerationSweep();
      },
      { connection: getQueueConnectionOptions() },
    );
    worker.on('error', (err: Error) =>
      logger.error('Legal moderation sweep worker error', { error: err.message }),
    );
    await queue.upsertJobScheduler(
      SCHEDULER_ID,
      { every: LEGAL_MODERATION_SWEEP_INTERVAL_MS },
      { name: JOB_NAME },
    );
    logger.info('Legal moderation sweep started via BullMQ (durable, fleet-wide scheduling)', {
      tasks: legalSweepTaskNames(),
    });
  } catch (err) {
    logger.error(
      'Legal moderation sweep BullMQ setup failed — falling back to in-process interval',
      err instanceof Error ? err : new Error(String(err)),
    );
    await teardownQueue();
    startFallback();
  }
}

/** Stop the sweep (test teardown / graceful shutdown). */
export async function stopLegalModerationSweepJobs(): Promise<void> {
  if (fallbackTimer) {
    clearInterval(fallbackTimer);
    fallbackTimer = null;
  }
  await teardownQueue();
}
