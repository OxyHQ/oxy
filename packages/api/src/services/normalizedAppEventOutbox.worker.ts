import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { normalizedAppEventSchema, type NormalizedAppEvent } from '@oxy.so/contracts';
import { and, asc, eq, inArray, isNull, lt, or, sql } from '@oxy.so/db/drizzle';
import { getApiRole } from '../config/apiRole';
import { getDb, type Database } from '../config/postgres';
import { normalizedAppEventOutbox } from '../db/schema/normalizedAppEventOutbox';
import {
  inboxServiceClient,
  requiredInboxServiceClient,
} from '../capabilities/inbox-service-client';
import { logger } from '../utils/logger';
import { logBackgroundFailure } from '../utils/databaseReadOnly';
import { tracedFetch } from '../utils/tracedFetch';
import { ALIA_APPLICATION_ID } from '../config/firstPartyApplications';
import { SUPPORT_EMAIL_EVENT_TYPE } from '../capabilities/inbox.events';
import { buildSupportInboundEmail, PermanentDeliveryError } from './supportEmailForward';

export const NORMALIZED_EVENT_OUTBOX_MAX_ATTEMPTS = 12;
export const NORMALIZED_EVENT_OUTBOX_LEASE_MS = 60_000;
const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const MAX_RECORDED_ERROR_LENGTH = 500;

export type NormalizedEventDelivery = (event: NormalizedAppEvent) => Promise<void>;

function aliaApiUrl(): string {
  return (process.env.ALIA_API_URL ?? 'https://api.gemies.ai').replace(/\/$/, '');
}

/**
 * POST one outbox delivery to Gemies and answer its status. The shared v2
 * transport owns mint, recipient binding and the one safe 401 refresh.
 */
async function postToGemies(path: string, eventId: string, body: unknown): Promise<Response> {
  const transport = requiredInboxServiceClient().createServiceClient({
    baseURL: aliaApiUrl(),
    audience: `oxy-service:${ALIA_APPLICATION_ID}`,
  });
  try {
    const response = await tracedFetch(
      `${aliaApiUrl()}${path}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': eventId },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
      transport,
    );
    await response.body?.cancel();
    return response;
  } finally {
    transport.dispose();
  }
}

export async function deliverNormalizedAppEvent(event: NormalizedAppEvent): Promise<void> {
  const parsed = normalizedAppEventSchema.parse(event);
  const response = await postToGemies('/webhooks/oxy', parsed.eventId, parsed);
  if (!response.ok) throw new Error(`Alia rejected ${parsed.appId} event (${response.status})`);
}

/**
 * Hand one support email to Gemies, built from the stored message. Gemies
 * answers a 4xx for an email it will never take, so that is final; 408 and 429
 * are not about the email, and are retried like a 5xx.
 */
export async function deliverSupportEmail(event: NormalizedAppEvent): Promise<void> {
  const email = await buildSupportInboundEmail(event);
  const { status, ok } = await postToGemies('/support/inbound-email', email.eventId, email);
  if (ok) return;
  const message = `Gemies refused a support email (${status})`;
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    throw new PermanentDeliveryError(message);
  }
  throw new Error(message);
}

/** Every event of this outbox goes to Gemies; only the endpoint depends on the type. */
export function deliverInboxEvent(event: NormalizedAppEvent): Promise<void> {
  return event.type === SUPPORT_EMAIL_EVENT_TYPE
    ? deliverSupportEmail(event)
    : deliverNormalizedAppEvent(event);
}

export interface NormalizedEventOutboxBatchOptions {
  ownerId: string;
  batchSize?: number;
  leaseMs?: number;
  deliver?: NormalizedEventDelivery;
}

export interface NormalizedEventOutboxBatchResult {
  claimed: number;
  processed: number;
  failed: number;
  deadLettered: number;
}

function claimableInboxEvents(db: Database, claimedBefore: Date, limit: number) {
  return db
    .select({ id: normalizedAppEventOutbox.id })
    .from(normalizedAppEventOutbox)
    .where(
      and(
        eq(normalizedAppEventOutbox.appId, 'inbox'),
        isNull(normalizedAppEventOutbox.processedAt),
        isNull(normalizedAppEventOutbox.failedAt),
        or(
          isNull(normalizedAppEventOutbox.claimedAt),
          lt(normalizedAppEventOutbox.claimedAt, claimedBefore),
        ),
      ),
    )
    .orderBy(asc(normalizedAppEventOutbox.createdAt))
    .limit(limit)
    .for('update', { skipLocked: true });
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_RECORDED_ERROR_LENGTH
    ? `${message.slice(0, MAX_RECORDED_ERROR_LENGTH)}…`
    : message;
}

export async function runNormalizedEventOutboxBatch(
  options: NormalizedEventOutboxBatchOptions,
): Promise<NormalizedEventOutboxBatchResult> {
  const db = getDb();
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const leaseMs = options.leaseMs ?? NORMALIZED_EVENT_OUTBOX_LEASE_MS;
  const claimed = await db
    .update(normalizedAppEventOutbox)
    .set({
      claimedAt: new Date(),
      claimedBy: options.ownerId,
      attempts: sql`${normalizedAppEventOutbox.attempts} + 1`,
    })
    .where(
      inArray(
        normalizedAppEventOutbox.id,
        claimableInboxEvents(db, new Date(Date.now() - leaseMs), batchSize),
      ),
    )
    .returning({
      id: normalizedAppEventOutbox.id,
      eventId: normalizedAppEventOutbox.eventId,
      event: normalizedAppEventOutbox.event,
      attempts: normalizedAppEventOutbox.attempts,
    });

  const result: NormalizedEventOutboxBatchResult = {
    claimed: claimed.length,
    processed: 0,
    failed: 0,
    deadLettered: 0,
  };

  for (const row of claimed) {
    if (row.attempts > NORMALIZED_EVENT_OUTBOX_MAX_ATTEMPTS) {
      await db
        .update(normalizedAppEventOutbox)
        .set({
          failedAt: new Date(),
          lastError: sql`coalesce(${normalizedAppEventOutbox.lastError}, 'Attempt limit reached')`,
        })
        .where(
          and(
            eq(normalizedAppEventOutbox.id, row.id),
            eq(normalizedAppEventOutbox.claimedBy, options.ownerId),
            isNull(normalizedAppEventOutbox.processedAt),
          ),
        );
      result.deadLettered += 1;
      continue;
    }

    try {
      await (options.deliver ?? deliverInboxEvent)(normalizedAppEventSchema.parse(row.event));
    } catch (error) {
      const deadLetter =
        error instanceof PermanentDeliveryError ||
        row.attempts >= NORMALIZED_EVENT_OUTBOX_MAX_ATTEMPTS;
      await db
        .update(normalizedAppEventOutbox)
        .set({
          lastError: describeError(error),
          ...(deadLetter ? { failedAt: new Date() } : {}),
        })
        .where(
          and(
            eq(normalizedAppEventOutbox.id, row.id),
            eq(normalizedAppEventOutbox.claimedBy, options.ownerId),
            isNull(normalizedAppEventOutbox.processedAt),
          ),
        );
      result.failed += 1;
      if (deadLetter) result.deadLettered += 1;
      logger.warn('[NormalizedEventOutbox] Inbox delivery failed', {
        eventId: row.eventId,
        attempts: row.attempts,
        deadLetter,
        error: describeError(error),
      });
      continue;
    }

    const acknowledged = await db
      .update(normalizedAppEventOutbox)
      .set({
        processedAt: new Date(),
        lastError: null,
      })
      .where(
        and(
          eq(normalizedAppEventOutbox.id, row.id),
          eq(normalizedAppEventOutbox.claimedBy, options.ownerId),
          isNull(normalizedAppEventOutbox.processedAt),
        ),
      )
      .returning({ id: normalizedAppEventOutbox.id });
    if (acknowledged.length === 1) result.processed += 1;
  }

  return result;
}

const WORKER_OWNER_ID = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await runNormalizedEventOutboxBatch({ ownerId: WORKER_OWNER_ID });
  } catch (error) {
    logBackgroundFailure('[NormalizedEventOutbox] Inbox batch failed', error);
  } finally {
    tickInFlight = false;
  }
}

/**
 * Runs in the `platform` role only: the outbox drains in exactly one service, or
 * every event would be delivered twice. The `inbosh` role never starts it.
 */
export function startNormalizedEventOutboxWorker(): boolean {
  if (getApiRole() !== 'platform') {
    logger.info('[NormalizedEventOutbox] Inbox worker runs in the platform role only');
    return false;
  }
  // Validate retired configuration immediately; provider resolution happens at mint.
  inboxServiceClient();
  if (timer) return true;
  const intervalMs = DEFAULT_POLL_INTERVAL_MS;
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  logger.info('[NormalizedEventOutbox] Inbox worker started', {
    ownerId: WORKER_OWNER_ID,
    intervalMs,
  });
  return true;
}

export function stopNormalizedEventOutboxWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  logger.info('[NormalizedEventOutbox] Inbox worker stopped', { ownerId: WORKER_OWNER_ID });
}
