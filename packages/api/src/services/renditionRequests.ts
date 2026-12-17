/**
 * The rendition queue (`file_rendition_requests`): which files still need their
 * rendition work done, and which of them a worker holds right now.
 *
 * Postgres IS the queue. Workers claim rows straight from it
 * (`FOR UPDATE SKIP LOCKED`), keep their claim alive with a heartbeat while they
 * work, and delete the row when the work is done. There is no second queue in
 * front of it: the BullMQ window that used to sit there admitted one background
 * job at a time fleet-wide, so on 2026-12-13 the workers were 94% idle with 1.6M
 * requests waiting.
 *
 * One row per file, so asking again while a request waits or runs is free.
 *
 *  - `lane` orders the work: `fresh` (what someone just added), then `repair`,
 *    then `bulk` (media that arrives in floods and is rendered on first read).
 *  - `heavy` says the work needs an encoder (a video ladder, audio). Those rows
 *    have their own worker slots, so an hour-long film never holds up images.
 *  - `enqueued_until` is the claim: NULL or past means due. A worker that dies
 *    without releasing it (a killed task) loses it when it runs out, and the
 *    request is claimed again.
 *  - `attempts` counts claims, so work that kills its worker every time is given
 *    up on instead of looping.
 */

import { and, asc, eq, inArray, isNull, lt, or, sql } from '@oxy.so/db/drizzle';
import { type DatabaseOrTransaction, getDb } from '../config/postgres';
import { FEDERATION_MEDIA_CACHE_PURPOSE } from '../constants/federationCache';
import { fileRenditionRequests } from '../db/schema';
import type { FileRecord } from '../types/file.types';

export type RenditionLane = 'fresh' | 'repair' | 'bulk';

/** Claimed in this order: a lane is only reached once the ones before are empty. */
export const RENDITION_LANES: readonly RenditionLane[] = ['fresh', 'repair', 'bulk'];

export interface RenditionRequest {
  fileId: string;
  /** Millisecond precision, so it compares equal after a round trip through JS. */
  requestedAt: Date;
}

export interface RenditionClaim extends RenditionRequest {
  /** How many times this request has been claimed, this one included. */
  attempts: number;
}

export interface RenditionBacklog {
  /** Requests with no encoding to do, claimed ones included. */
  light: number;
  /** Requests that need an encoder, claimed ones included. */
  heavy: number;
}

/** Now, at millisecond precision — what `requested_at` holds. */
const NOW_MS = sql`date_trunc('milliseconds', now())`;

function fromNow(ms: number) {
  return sql`now() + make_interval(secs => ${ms / 1000})`;
}

/**
 * The lane a file's rendition request belongs in. Media fetched from other
 * servers (the federation media cache, durable federated post media and avatars)
 * and images an application imports by URL arrive in floods (100-200k a day) and
 * are rendered on first read, so their requests are `bulk`. Everything a person
 * uploads, and every video or audio an application imports (a film catalogue
 * entry, not a flood), is `fresh`.
 */
export function renditionLaneFor(
  file: Pick<FileRecord, 'purpose' | 'metadata' | 'mime'>,
): RenditionLane {
  if (file.purpose === FEDERATION_MEDIA_CACHE_PURPOSE) return 'bulk';
  const source = file.metadata?.source;
  if (source === 'federation') return 'bulk';
  if (source === 'import' && file.mime.startsWith('image/')) return 'bulk';
  return 'fresh';
}

/**
 * Record that `fileId` needs its renditions (re)built. A newer request replaces
 * an older one, so the worker already running the old one does not settle it.
 * That worker's claim is left in place: two workers never build one file at the
 * same time, and the newer request becomes due when the older run ends.
 */
export async function recordRenditionRequest(
  fileId: string,
  { lane = 'fresh', heavy = false }: { lane?: RenditionLane; heavy?: boolean } = {},
  db: DatabaseOrTransaction = getDb(),
): Promise<RenditionRequest> {
  const [row] = await db
    .insert(fileRenditionRequests)
    .values({ fileId, requestedAt: NOW_MS, lane, heavy })
    .onConflictDoUpdate({
      target: fileRenditionRequests.fileId,
      set: { requestedAt: NOW_MS, lane, heavy, attempts: 0 },
    })
    .returning({
      fileId: fileRenditionRequests.fileId,
      requestedAt: fileRenditionRequests.requestedAt,
    });
  return row;
}

/**
 * Claim up to `limit` due requests of one weight, lane by lane, oldest first
 * within a lane. Rows another worker is claiming are skipped, never waited on.
 */
export async function claimRenditionRequests(
  { heavy, limit, leaseMs }: { heavy: boolean; limit: number; leaseMs: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<RenditionClaim[]> {
  const claims: RenditionClaim[] = [];
  for (const lane of RENDITION_LANES) {
    if (claims.length >= limit) break;
    // `due` is MATERIALIZED so the limit is applied once: as a plain subquery
    // the planner may run it again per updated row and claim more than asked.
    const rows = await db.execute<{ file_id: string; requested_at: string; attempts: number }>(sql`
      with due as materialized (
        select file_id from ${fileRenditionRequests}
         where lane = ${lane}
           and ${heavy ? sql`heavy` : sql`not heavy`}
           and (enqueued_until is null or enqueued_until < now())
         order by requested_at, file_id
         limit ${limit - claims.length}
         for update skip locked
      )
      update ${fileRenditionRequests} as r
         set enqueued_until = ${fromNow(leaseMs)}, attempts = r.attempts + 1
        from due
       where r.file_id = due.file_id
      returning r.file_id, r.requested_at, r.attempts`);
    for (const row of rows) {
      claims.push({
        fileId: row.file_id,
        requestedAt: new Date(row.requested_at),
        attempts: row.attempts,
      });
    }
  }
  return claims;
}

/** Keep the claims of work still running. */
export async function extendRenditionClaims(
  claims: readonly RenditionRequest[],
  leaseMs: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  if (claims.length === 0) return;
  await db
    .update(fileRenditionRequests)
    .set({ enqueuedUntil: fromNow(leaseMs) })
    .where(
      inArray(
        fileRenditionRequests.fileId,
        claims.map((claim) => claim.fileId),
      ),
    );
}

function sameRequest(request: RenditionRequest) {
  return and(
    eq(fileRenditionRequests.fileId, request.fileId),
    eq(fileRenditionRequests.requestedAt, request.requestedAt),
  );
}

/** A newer request replaced the one a worker held: it is due now. */
async function releaseSuperseding(fileId: string, db: DatabaseOrTransaction): Promise<void> {
  await db
    .update(fileRenditionRequests)
    .set({ enqueuedUntil: null })
    .where(eq(fileRenditionRequests.fileId, fileId));
}

/**
 * The work a claim carried is done, or given up on. Deletes the row only if it
 * still holds that request: a newer one (the file's content was replaced while
 * the worker ran) stays and is built again.
 */
export async function settleRenditionRequest(
  request: RenditionRequest,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const deleted = await db
    .delete(fileRenditionRequests)
    .where(sameRequest(request))
    .returning({ fileId: fileRenditionRequests.fileId });
  if (deleted.length === 0) await releaseSuperseding(request.fileId, db);
}

/** The work failed: due again after `retryInMs`. */
export async function retryRenditionRequest(
  request: RenditionRequest,
  retryInMs: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const updated = await db
    .update(fileRenditionRequests)
    .set({ enqueuedUntil: fromNow(retryInMs) })
    .where(sameRequest(request))
    .returning({ fileId: fileRenditionRequests.fileId });
  if (updated.length === 0) await releaseSuperseding(request.fileId, db);
}

/**
 * Hand a claim back untouched: the worker is shutting down, or the work belongs
 * to another kind of slot (`heavy`). The claim does not count as an attempt.
 */
export async function releaseRenditionClaim(
  request: RenditionRequest,
  { heavy }: { heavy?: boolean } = {},
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const updated = await db
    .update(fileRenditionRequests)
    .set({
      enqueuedUntil: null,
      attempts: sql`greatest(${fileRenditionRequests.attempts} - 1, 0)`,
      ...(heavy === undefined ? {} : { heavy }),
    })
    .where(sameRequest(request))
    .returning({ fileId: fileRenditionRequests.fileId });
  if (updated.length === 0) await releaseSuperseding(request.fileId, db);
}

/** How many files are waiting for rendition work, by weight. */
export async function renditionBacklog(
  db: DatabaseOrTransaction = getDb(),
): Promise<RenditionBacklog> {
  const [row] = await db
    .select({
      light: sql<number>`(count(*) filter (where not ${fileRenditionRequests.heavy}))::int`,
      heavy: sql<number>`(count(*) filter (where ${fileRenditionRequests.heavy}))::int`,
    })
    .from(fileRenditionRequests);
  return { light: row?.light ?? 0, heavy: row?.heavy ?? 0 };
}

/**
 * When the oldest request no worker holds was made: how long work has waited.
 * A film being encoded for two hours is not waiting.
 */
export async function oldestRenditionRequestAt(
  db: DatabaseOrTransaction = getDb(),
): Promise<Date | null> {
  const [row] = await db
    .select({ requestedAt: fileRenditionRequests.requestedAt })
    .from(fileRenditionRequests)
    .where(
      or(
        isNull(fileRenditionRequests.enqueuedUntil),
        lt(fileRenditionRequests.enqueuedUntil, sql`now()`),
      ),
    )
    .orderBy(asc(fileRenditionRequests.requestedAt), asc(fileRenditionRequests.fileId))
    .limit(1);
  return row?.requestedAt ?? null;
}
