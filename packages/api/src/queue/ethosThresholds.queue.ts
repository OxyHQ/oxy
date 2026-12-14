/**
 * Daily Ethos threshold run scheduling.
 *
 * Mirrors `conductRiskExpiry.queue.ts`:
 *   - **BullMQ path** (`REDIS_URL` set): one repeatable job deduped by a stable
 *     scheduler id, so exactly ONE schedule exists across the fleet.
 *   - **In-process fallback** (no `REDIS_URL`): an unref'd interval.
 *
 * A thresholds run moves a threshold by at most one daily step, so the job
 * itself refuses a second run within 20 hours (`ETHOS_THRESHOLD_MIN_RUN_GAP_MS`):
 * a restart, a retry or a second scheduler can never move one twice in a day.
 * A missed run delays a decision by a day and loses nothing.
 *
 * The job is inert while Ethos scoring is off (`runEthosThresholdJob`).
 */

import { Queue, Worker, type Job } from 'bullmq';
import { runEthosThresholdJob } from '../services/ethosThresholds.service';
import { ETHOS_THRESHOLD_JOB_INTERVAL_MS } from '../utils/ethosThresholds.constants';
import { logger } from '../utils/logger';
import { getQueueConnectionOptions } from './connection';
import { isQueueEnabled } from './queueManager';
import { COMPLETED_JOBS_RETENTION, FAILED_JOBS_RETENTION } from './constants';

/** Queue name. BullMQ rejects `:` in queue names — use dashes. */
const QUEUE_NAME = 'ethos-thresholds';
const SCHEDULER_ID = 'ethos-thresholds-daily';
const JOB = 'ethos-thresholds-daily';

let queue: Queue | null = null;
let worker: Worker | null = null;
let fallbackTimer: ReturnType<typeof setInterval> | null = null;

/** Run once. Never throws: a failure is logged and tomorrow's run tries again. */
export async function runEthosThresholdsTick(): Promise<void> {
  try {
    await runEthosThresholdJob();
  } catch (err) {
    logger.error(
      'Ethos thresholds run failed',
      err instanceof Error ? err : new Error(String(err)),
      { component: 'ethosThresholds' },
    );
  }
}

function startFallback(): void {
  if (fallbackTimer) return;
  fallbackTimer = setInterval(() => {
    void runEthosThresholdsTick();
  }, ETHOS_THRESHOLD_JOB_INTERVAL_MS);
  // Never hold the event loop open.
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
      'Ethos thresholds queue teardown failed',
      err instanceof Error ? err : new Error(String(err)),
    );
  }
}

/** Start the daily run: BullMQ when Redis is configured, otherwise the in-process interval. */
export async function startEthosThresholdJobs(): Promise<void> {
  if (!isQueueEnabled()) {
    startFallback();
    logger.info('Ethos thresholds using in-process interval fallback (REDIS_URL unset)');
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
      logger.error('Ethos thresholds queue error', { error: err.message }),
    );

    worker = new Worker(
      QUEUE_NAME,
      async (_job: Job) => {
        await runEthosThresholdsTick();
      },
      { connection: getQueueConnectionOptions() },
    );
    worker.on('error', (err: Error) =>
      logger.error('Ethos thresholds worker error', { error: err.message }),
    );

    await queue.upsertJobScheduler(
      SCHEDULER_ID,
      { every: ETHOS_THRESHOLD_JOB_INTERVAL_MS },
      { name: JOB },
    );

    logger.info('Ethos thresholds started via BullMQ (durable, fleet-wide scheduling)');
  } catch (err) {
    logger.error(
      'Ethos thresholds BullMQ setup failed — falling back to in-process interval',
      err instanceof Error ? err : new Error(String(err)),
    );
    await teardownQueue();
    startFallback();
  }
}

/** Stop the run (test teardown / graceful shutdown). */
export async function stopEthosThresholdJobs(): Promise<void> {
  if (fallbackTimer) {
    clearInterval(fallbackTimer);
    fallbackTimer = null;
  }
  await teardownQueue();
}
