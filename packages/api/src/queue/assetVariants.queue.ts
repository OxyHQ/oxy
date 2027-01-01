/**
 * Background rendition work: the producer the API uses and the worker that
 * drains it.
 *
 * The queue is the Postgres table `file_rendition_requests`
 * (`services/renditionRequests.ts`): a producer writes one row per file, and a
 * standalone worker process claims rows straight from it, so sharp and ffmpeg
 * never compete with the API's HTTP health checks.
 *
 * ## Two kinds of slot
 *
 * A worker runs {@link LIGHT_CONCURRENCY} light jobs (image renditions, header
 * probes — mostly waiting on storage) and {@link HEAVY_CONCURRENCY} encoder job
 * (a video ladder or audio, `renditionNeedsEncoder`) at once. An hour-long film
 * holds only the encoder slot, so it never delays a picture.
 *
 * ## Long jobs survive
 *
 * A claim lasts {@link CLAIM_MS} and is renewed every {@link HEARTBEAT_MS} while
 * the job runs, however long that is. A task holding a large encode is protected
 * from scale-in and deployments for the longest window ECS allows, and asks for
 * it again when ECS refuses (`services/taskProtection.ts`, `taskProtectionHold.ts`):
 * a rolling deployment makes ECS refuse RENEWALS, so the first window must outlast
 * the encode. The protection is released when the job ends or fails. A worker told to
 * stop hands its claims back at once; one that is killed loses them when they
 * run out. Either way another worker picks the job up.
 *
 * ## Failures
 *
 * A failed job is due again after an exponential backoff and is given up on
 * after {@link MAX_ATTEMPTS} claims (logged, counted as `PermanentJobFailures`).
 * A single rendition a client asks for is still rendered on read.
 *
 * Without a queue (no `QUEUE_REDIS_URL` outside production: local development and
 * tests) the producer drains its own requests one at a time, in process.
 */

import type { MetricDefinition } from '@oxy.so/telemetry/metrics';
import { findFileById } from '../services/fileRepository';
import {
  claimRenditionRequests,
  extendRenditionClaims,
  oldestRenditionRequestAt,
  recordRenditionRequest,
  releaseRenditionClaim,
  renditionBacklog,
  type RenditionBacklog,
  type RenditionClaim,
  type RenditionLane,
  retryRenditionRequest,
  settleRenditionRequest,
} from '../services/renditionRequests';
import { renditionNeedsEncoder } from '../services/renditionPlan';
import { s3Service } from '../services/s3ServiceSingleton';
import { TaskProtectionHold } from '../services/taskProtectionHold';
import { VariantService } from '../services/variantService';
import { observeAssetJob } from '../services/workerActivity.service';
import { emfPublisher } from '../utils/emfPublishers';
import { logger } from '../utils/logger';
import { getAssetVariantQueueUrl } from './connection';

/**
 * The rendition pipeline, built on FIRST USE and over `s3ServiceSingleton`, not
 * `assetServiceSingleton`: `assetService.ts` imports this module, so the
 * singleton would resolve to a half-initialised class at boot.
 */
let variantService: VariantService | null = null;

function getVariantService(): VariantService {
  variantService ??= new VariantService(s3Service);
  return variantService;
}

/** The `QueueName` dimension of every series; oxy-infra's alarms and scaling read it. */
const QUEUE_NAME = 'asset-variants';
const METRIC_NAMESPACE = 'Oxy/Queues';
/** The `Service` dimension: only the worker process publishes these. */
export const ASSET_VARIANT_METRIC_SERVICE = 'oxy-asset-variant-worker';

const gauge = (name: string, unit: MetricDefinition['unit']): MetricDefinition => ({
  name,
  unit,
  kind: 'gauge',
  dimensionSets: [['QueueName']],
});
const PENDING_RENDITION_REQUESTS = gauge('PendingRenditionRequests', 'Count');
const OLDEST_WAITING_JOB_AGE = gauge('OldestWaitingJobAgeSeconds', 'Seconds');
/** The task count the backlog calls for; oxy-infra's scaling policy sets exactly it. */
const WANTED_WORKERS = gauge('WantedRenditionWorkers', 'Count');
const PERMANENT_JOB_FAILURES: MetricDefinition = {
  name: 'PermanentJobFailures',
  unit: 'Count',
  kind: 'sum',
  dimensionSets: [['QueueName']],
};

/** Light jobs at once in one task. Each mostly waits on storage and the database. */
export const LIGHT_CONCURRENCY = 8;
/** Encoder jobs at once in one task: ffmpeg already uses every core it gets. */
export const HEAVY_CONCURRENCY = 1;
/** Claims a request may take before it is given up on. */
export const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 30_000;
/** How long a claim holds without a heartbeat: what a killed task delays its job by. */
export const CLAIM_MS = 2 * 60_000;
export const HEARTBEAT_MS = 30_000;
/** How long an idle pool waits before looking again: what an upload waits at most. */
export const IDLE_POLL_MS = 1_000;
const ERROR_BACKOFF_MAX_MS = 60_000;
const METRIC_INTERVAL_MS = 60_000;
/** Below this an encode takes about as long as moving it would, so it is not protected. */
export const PROTECTED_ENCODE_MIN_BYTES = 32 * 1024 * 1024;
/**
 * After a protected encode, how long the task takes no other one, so ECS can
 * stop it if a deployment or a scale-in has been waiting for it.
 */
export const HEAVY_REST_MS = 30_000;
/** ECS kills a stopping task 30 s after SIGTERM. */
const SHUTDOWN_GRACE_MS = 20_000;
/** Light requests one task works through in about a minute or two. */
export const LIGHT_BACKLOG_PER_WORKER = 1_000;
/** The service's autoscaling ceiling (oxy-infra `autoscaling.tf`). */
export const MAX_WORKERS = 8;
const ERROR_SUMMARY_INTERVAL_MS = 60_000;

/**
 * One error stream, logged as a summary at most once per interval: the first
 * occurrence at once, then how many followed and the latest message.
 */
export class ThrottledErrorLog {
  private suppressed = 0;
  private lastLoggedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly message: string,
    private readonly intervalMs = ERROR_SUMMARY_INTERVAL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  note(err: unknown, context: Record<string, unknown> = {}): void {
    const at = this.now();
    if (at - this.lastLoggedAt < this.intervalMs) {
      this.suppressed += 1;
      return;
    }
    logger.error(this.message, {
      component: 'assetVariants',
      error: err instanceof Error ? err.message : String(err),
      suppressedSinceLastLog: this.suppressed,
      ...context,
    });
    this.suppressed = 0;
    this.lastLoggedAt = at;
  }
}

/**
 * The task count a backlog calls for: enough for the light work, and one per
 * encode plus a spare, so images keep a task that is not encoding.
 */
export function wantedWorkers({ light, heavy }: RenditionBacklog): number {
  const wanted = Math.max(
    1,
    Math.ceil(light / LIGHT_BACKLOG_PER_WORKER),
    heavy > 0 ? heavy + 1 : 0,
  );
  return Math.min(wanted, MAX_WORKERS);
}

/* -------------------------------------------------------------------------- */
/*  Worker                                                                    */
/* -------------------------------------------------------------------------- */

interface Running {
  claim: RenditionClaim;
  done: Promise<void>;
  /** The claim is over (concluded, or handed back): the job no longer writes to it. */
  released: boolean;
}

interface Pool {
  heavy: boolean;
  concurrency: number;
  running: Set<Running>;
  /** Wakes the loop before its idle wait is over. */
  wake: () => void;
  loop: Promise<void>;
}

let pools: Pool[] = [];
let heartbeat: NodeJS.Timeout | null = null;
let metrics: NodeJS.Timeout | null = null;
let stopping = false;
/** The scale-in protection of the running encode (`services/taskProtectionHold.ts`). */
const encodeProtection = new TaskProtectionHold();
let claimErrors = new ThrottledErrorLog('Asset variant requests could not be claimed');
let settleErrors = new ThrottledErrorLog('Asset variant request could not be settled');

function publishPermanentFailure(claim: RenditionClaim, error: string): void {
  logger.error('Asset variant job failed', {
    component: 'assetVariants',
    fileId: claim.fileId,
    attempts: claim.attempts,
    gaveUp: true,
    error,
  });
  const publisher = emfPublisher(METRIC_NAMESPACE, ASSET_VARIANT_METRIC_SERVICE);
  publisher?.record(PERMANENT_JOB_FAILURES, 1, { QueueName: QUEUE_NAME });
  // Immediately: the alarm pages on a single datapoint.
  publisher?.flush();
}

/** Write what became of a job, once: nothing after it touches the claim. */
async function finish(running: Running, write: () => Promise<void>): Promise<void> {
  if (running.released) return;
  running.released = true;
  await conclude(write);
}

/** A write to the queue that fails leaves the claim to run out. */
async function conclude(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    settleErrors.note(error);
  }
}

async function runClaim(pool: Pool, running: Running): Promise<void> {
  const { claim } = running;
  if (claim.attempts > MAX_ATTEMPTS) {
    // Every earlier claim ran out without an outcome: the job takes its worker
    // down with it.
    publishPermanentFailure(claim, 'no worker finished it');
    await finish(running, () => settleRenditionRequest(claim));
    return;
  }

  let protect = false;
  let startedAt = 0;
  try {
    const file = await findFileById(claim.fileId);
    if (!file) {
      await finish(running, () => settleRenditionRequest(claim));
      return;
    }
    if (!pool.heavy && renditionNeedsEncoder(file)) {
      await finish(running, () => releaseRenditionClaim(claim, { heavy: true }));
      return;
    }
    observeAssetJob(process.env.AWS_REGION);
    protect = pool.heavy && file.size >= PROTECTED_ENCODE_MIN_BYTES;
    if (protect) await encodeProtection.acquire();
    startedAt = Date.now();
    await getVariantService().generateVariants(claim.fileId);
    await finish(running, () => settleRenditionRequest(claim));
  } catch (error) {
    if (running.released) return;
    const message = error instanceof Error ? error.message : String(error);
    if (claim.attempts >= MAX_ATTEMPTS) {
      publishPermanentFailure(claim, message);
      await finish(running, () => settleRenditionRequest(claim));
      return;
    }
    logger.warn('Asset variant job failed, will retry', {
      component: 'assetVariants',
      fileId: claim.fileId,
      attempts: claim.attempts,
      error: message,
    });
    await finish(running, () =>
      retryRenditionRequest(claim, RETRY_BACKOFF_MS * 2 ** (claim.attempts - 1)),
    );
  } finally {
    if (protect) {
      await encodeProtection.release();
      if (Date.now() - startedAt >= HEAVY_REST_MS) await idle(pool, HEAVY_REST_MS);
    }
  }
}

/** Wait `ms`, or less if the pool is woken. */
function idle(pool: Pool, ms: number): Promise<void> {
  if (stopping) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      pool.wake = () => {};
      resolve();
    }
    pool.wake = done;
  });
}

/** Keep the pool full while there is work, and look again once a second when there is not. */
async function fillPool(pool: Pool): Promise<void> {
  let errorDelayMs = IDLE_POLL_MS;
  while (!stopping && pools.includes(pool)) {
    const free = pool.concurrency - pool.running.size;
    if (free === 0) {
      await Promise.race([...pool.running].map((running) => running.done));
      continue;
    }
    let claims: RenditionClaim[];
    try {
      claims = await claimRenditionRequests({
        heavy: pool.heavy,
        limit: free,
        leaseMs: CLAIM_MS,
      });
      errorDelayMs = IDLE_POLL_MS;
    } catch (error) {
      claimErrors.note(error, { retryInMs: errorDelayMs });
      await idle(pool, errorDelayMs);
      errorDelayMs = Math.min(errorDelayMs * 2, ERROR_BACKOFF_MAX_MS);
      continue;
    }
    if (stopping) {
      await Promise.all(claims.map((claim) => conclude(() => releaseRenditionClaim(claim))));
      return;
    }
    for (const claim of claims) {
      const running: Running = { claim, released: false, done: Promise.resolve() };
      pool.running.add(running);
      running.done = runClaim(pool, running).finally(() => {
        pool.running.delete(running);
      });
    }
    if (claims.length < free) await idle(pool, IDLE_POLL_MS);
  }
}

async function beat(): Promise<void> {
  const claims = pools.flatMap((pool) =>
    [...pool.running].filter((running) => !running.released).map((running) => running.claim),
  );
  await conclude(() => extendRenditionClaims(claims, CLAIM_MS));
  // A protection ECS has not given yet is asked for again, and a held one is renewed half way through.
  await encodeProtection.maintain();
}

/**
 * `PendingRenditionRequests` is the backlog, `OldestWaitingJobAgeSeconds` how
 * long its oldest request has waited, `WantedRenditionWorkers` what the service
 * is scaled to.
 */
export async function publishAssetVariantQueueMetrics(): Promise<void> {
  try {
    const [backlog, oldest] = await Promise.all([renditionBacklog(), oldestRenditionRequestAt()]);
    const publisher = emfPublisher(METRIC_NAMESPACE, ASSET_VARIANT_METRIC_SERVICE);
    const labels = { QueueName: QUEUE_NAME };
    publisher?.record(PENDING_RENDITION_REQUESTS, backlog.light + backlog.heavy, labels);
    publisher?.record(
      OLDEST_WAITING_JOB_AGE,
      oldest ? Math.max(0, Math.floor((Date.now() - oldest.getTime()) / 1000)) : 0,
      labels,
    );
    publisher?.record(WANTED_WORKERS, wantedWorkers(backlog), labels);
    // Written now, not at the publisher's next tick: the alarms count one
    // datapoint a minute.
    publisher?.flush();
  } catch (error) {
    logger.error(
      'Failed to publish asset variant queue metrics',
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

/** Start the standalone consumer. */
export async function startAssetVariantWorker(): Promise<void> {
  if (pools.length > 0) return;
  stopping = false;
  claimErrors = new ThrottledErrorLog('Asset variant requests could not be claimed');
  settleErrors = new ThrottledErrorLog('Asset variant request could not be settled');
  pools = [
    { heavy: false, concurrency: LIGHT_CONCURRENCY },
    { heavy: true, concurrency: HEAVY_CONCURRENCY },
  ].map((options) => ({
    ...options,
    running: new Set<Running>(),
    wake: () => {},
    loop: Promise.resolve(),
  }));
  // Started once `pools` holds them: a loop runs for as long as its pool is there.
  for (const pool of pools) pool.loop = fillPool(pool);
  heartbeat = setInterval(() => void beat(), HEARTBEAT_MS);
  heartbeat.unref();
  await publishAssetVariantQueueMetrics();
  metrics = setInterval(() => void publishAssetVariantQueueMetrics(), METRIC_INTERVAL_MS);
  metrics.unref();
  logger.info('Asset variant worker started', {
    lightConcurrency: LIGHT_CONCURRENCY,
    heavyConcurrency: HEAVY_CONCURRENCY,
  });
}

/**
 * Stop claiming, hand encodes back at once (they cannot finish in the time ECS
 * gives), let light jobs finish, and hand back whatever still runs.
 */
export async function stopAssetVariantWorker(graceMs = SHUTDOWN_GRACE_MS): Promise<void> {
  stopping = true;
  if (metrics) clearInterval(metrics);
  metrics = null;
  const stopped = pools;
  for (const pool of stopped) pool.wake();

  const release = async (pool: Pool): Promise<void> => {
    await Promise.all(
      [...pool.running].map((running) =>
        finish(running, () => releaseRenditionClaim(running.claim)),
      ),
    );
  };
  await Promise.all(stopped.filter((pool) => pool.heavy).map(release));

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(
      stopped
        .filter((pool) => !pool.heavy)
        .map(async (pool) => {
          await pool.loop;
          await Promise.all([...pool.running].map((running) => running.done));
        }),
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs);
    }),
  ]);
  clearTimeout(timer);
  await Promise.all(stopped.filter((pool) => !pool.heavy).map(release));

  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  await encodeProtection.release();
  pools = [];
}

/* -------------------------------------------------------------------------- */
/*  Producer                                                                  */
/* -------------------------------------------------------------------------- */

/** `queue`: rows for the worker. `inline`: this process drains them itself. */
let producer: 'queue' | 'inline' | null = null;
let producerErrors = new ThrottledErrorLog('Asset variant request could not be queued');

const pending = new Set<string>();
const inFlight = new Set<string>();
let draining = false;
/**
 * Which start/stop cycle the current drain belongs to. A generation can hang (a
 * wedged ffmpeg), and a plain `draining` flag would then stay set forever;
 * stopping retires the parked drain instead.
 */
let epoch = 0;

/** Sequentially drain the in-process set — one file's rendition work at a time. */
async function drainInline(): Promise<void> {
  if (draining) return;
  draining = true;
  const myEpoch = epoch;
  try {
    while (pending.size > 0 && producer === 'inline' && myEpoch === epoch) {
      const fileId = pending.values().next().value as string;
      pending.delete(fileId);
      if (inFlight.has(fileId)) continue;
      inFlight.add(fileId);
      try {
        await getVariantService().generateVariants(fileId);
      } catch (error) {
        logger.error('In-process asset variant generation failed', {
          component: 'assetVariants',
          fileId,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        inFlight.delete(fileId);
      }
    }
  } finally {
    if (myEpoch === epoch) draining = false;
  }
}

/**
 * Ask for `fileId`'s rendition work — deduplicated, fire-and-forget. NEVER
 * throws into the caller and never waits for the work: an upload's response must
 * not depend on a transcode, and a queue write that fails must not fail an
 * upload that already stored its bytes.
 */
export function enqueueAssetVariantGeneration(
  fileId: string,
  options: { lane?: RenditionLane; heavy?: boolean } = {},
): void {
  if (producer === 'queue') {
    void recordRenditionRequest(fileId, options).catch((error: unknown) => {
      producerErrors.note(error, { fileId });
    });
    return;
  }
  if (producer !== 'inline' || pending.has(fileId) || inFlight.has(fileId)) return;
  pending.add(fileId);
  setImmediate(() => {
    void drainInline();
  });
}

/** Start the producer used by the HTTP process. */
export async function startAssetVariantProducer(): Promise<void> {
  producerErrors = new ThrottledErrorLog('Asset variant request could not be queued');
  const queued = process.env.NODE_ENV === 'production' || Boolean(getAssetVariantQueueUrl());
  producer = queued ? 'queue' : 'inline';
  logger.info(
    queued
      ? 'Asset variant requests go to the rendition worker'
      : 'Asset variant generation runs in process (no rendition worker configured)',
  );
}

/** Stop the producer. Safe to call whichever path ran. */
export async function stopAssetVariantProducer(): Promise<void> {
  producer = null;
  pending.clear();
  inFlight.clear();
  epoch += 1;
  draining = false;
}
