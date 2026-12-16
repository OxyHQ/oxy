/**
 * Deletes the S3 objects a deleted account's uploads occupied
 * (`storage_object_deletions`, OxyHQ/Mention#1178).
 *
 * At least once, and convergent. A row is claimed under a lease, its target is
 * deleted in every spelling no live asset uses (the base key, its CDN `public/`
 * copy), and the row is completed. S3's DeleteObject answers success for a key that is already
 * gone, so a re-run after a crash, or a second task racing a lapsed lease,
 * deletes nothing twice and fails on nothing. A failure is retried with
 * exponential backoff (1 minute doubling, capped at 6 hours) and never
 * dead-lettered: giving up would leave the person's bytes stored with no record
 * that they are owed a delete.
 *
 * ## The CDN purge
 *
 * Public objects are cached at the `cloud.oxy.so` edge for up to a year, so a
 * deleted object stays visible there until its URL is purged. The worker owes
 * that purge as durably as the delete (`storage_object_deletion_purges`):
 *
 *  1. BEFORE it deletes an object whose key is `public/…`, the object's
 *     `cloud.oxy.so` URL is recorded as owed (a variant directory is recorded
 *     page by page as it is listed, since the keys are gone once deleted).
 *  2. The object is deleted, in every spelling no live asset uses.
 *  3. The owed URLs are purged, {@link MAX_URLS_PER_REQUEST} to a request, and
 *     each is forgotten as Cloudflare accepts its batch.
 *  4. Only then is the row completed. A purge that fails leaves the remaining
 *     URLs recorded and the row retrying on the usual backoff — the objects are
 *     already gone, so a failing purge never leaves bytes stored, and a retry
 *     purges instead of re-deleting.
 *
 * A spelling a live asset still uses (`retained_shared`) is never deleted, so
 * its URL is never recorded and never purged: a content-addressed URL shared
 * by identical bytes keeps serving the other owner's file from the edge. Only
 * the spelling this worker deleted is purged (the bare key is never served by
 * the CDN, so deleting it owes nothing; its `public/` copy, when this
 * deletion owns it, does).
 *
 * ## The shared-content guard
 *
 * Storage is content-addressed (`content/<y>/<m>/<pp>/<sha256>.<ext>`) and
 * shared: every owner's row for the same bytes points at the same objects. Before
 * deleting, the worker asks which SPELLINGS of the target (the bare key, its
 * `public/` copy) a LIVE asset with that content still uses, deletes only the
 * others, and completes as `retained_shared` when it kept one. The bytes kept
 * are then that other owner's upload, not the deleted one's
 * ({@link storageSpellingsInUse}).
 *
 * ## The evidence hold (ADR 0043 D10)
 *
 * Bytes an OPEN content claim names — a target it resolved, or a hash it
 * blocked — are evidence: the reviewer must be able to see them, and a
 * reinstatement must be able to serve them again. Whatever tombstoned the row
 * (its owner, an account's or an application's deletion, the lifecycle's
 * purge), the worker then keeps the bare spelling, still deletes a `public/`
 * copy nobody serves (taken-down content must not stay on the CDN), and
 * DEFERS the row: it comes back every {@link EVIDENCE_HOLD_RECHECK_MS} and is
 * worked off normally once no open claim holds the bytes. Not a failure: the
 * attempt count is unchanged.
 */

import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from '@oxy.so/db/drizzle';
import { applyPublicPrefix, isPublicKey, stripPublicPrefix } from '../config/cdn';
import { getDb, type Database, type DatabaseOrTransaction } from '../config/postgres';
import { FILE_LIVE_STATUSES, files } from '../db/schema/files';
import { fileVariants } from '../db/schema/fileVariants';
import {
  storageObjectDeletionPurges,
  storageObjectDeletions,
  type StorageObjectDeletionOutcome,
  type StorageObjectDeletionRow,
} from '../db/schema/storageObjectDeletions';
import { logger } from '../utils/logger';
import { logBackgroundFailure } from '../utils/databaseReadOnly';
import { withContentHashLock } from './contentHashLock';
import { isHeldAsEvidence } from './contentClaims/contentBlocklist';
import { s3Service } from './s3ServiceSingleton';
import { getCdnInvalidationQueue } from './cdnInvalidation';
import { MAX_URLS_PER_REQUEST, cdnUrlForKey, type CdnUrlPurger } from './cdnPurge';

export const STORAGE_DELETION_LEASE_MS = 5 * 60_000;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_POLL_INTERVAL_MS = 30_000;
/** Keys listed per page, and pages per prefix per attempt: 20,000 objects before a row yields. */
const LIST_PAGE_SIZE = 1000;
export const STORAGE_DELETION_MAX_LIST_ROUNDS = 20;
const MAX_RECORDED_ERROR_LENGTH = 500;
/** How often a row whose bytes an open claim holds is looked at again. */
export const EVIDENCE_HOLD_RECHECK_MS = 6 * 60 * 60 * 1000;
const EVIDENCE_HOLD_NOTE = 'Held as evidence by an open content claim; retried when it closes';

/** Delay before attempt `attempts + 1`, after `attempts` failures. */
export function storageDeletionBackoffMs(attempts: number): number {
  const exponent = Math.max(attempts - 1, 0);
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(exponent, 20), MAX_BACKOFF_MS);
}

/** The object store, narrowed to what this worker does. S3's own delete is idempotent. */
export interface StorageDeletionStore {
  deleteObject(key: string): Promise<void>;
  listKeys(prefix: string, maxKeys: number): Promise<string[]>;
}

const defaultStore: StorageDeletionStore = {
  deleteObject: (key) => s3Service.deleteFile(key),
  listKeys: async (prefix, maxKeys) =>
    (await s3Service.listFiles(prefix, maxKeys)).map((item) => item.key),
};

export interface StorageDeletionBatchOptions {
  ownerId: string;
  /** Work off exactly these rows (a delete draining what it just recorded). */
  ids?: readonly string[];
  batchSize?: number;
  leaseMs?: number;
  store?: StorageDeletionStore;
  /** Purges `cloud.oxy.so` URLs (Cloudflare). Defaults to the process-wide purge queue's sender. */
  purger?: CdnUrlPurger;
  now?: () => Date;
}

export interface StorageDeletionBatchResult {
  claimed: number;
  deleted: number;
  retainedShared: number;
  /** Deferred: an open content claim holds the bytes (see the header). */
  heldAsEvidence: number;
  failed: number;
  /** `cloud.oxy.so` URLs Cloudflare accepted a purge for in this batch. */
  cdnUrlsPurged: number;
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_RECORDED_ERROR_LENGTH
    ? `${message.slice(0, MAX_RECORDED_ERROR_LENGTH)}…`
    : message;
}

function claimableRows(
  db: Database,
  now: Date,
  claimedBefore: Date,
  limit: number,
  ids?: readonly string[],
) {
  return db
    .select({ id: storageObjectDeletions.id })
    .from(storageObjectDeletions)
    .where(
      and(
        ids === undefined ? undefined : inArray(storageObjectDeletions.id, [...ids]),
        isNull(storageObjectDeletions.completedAt),
        // Due-time applies to the sweep, never to rows named by id. A delete drains
        // the rows it JUST recorded, whose `next_attempt_at` is the database's
        // `now()` — microsecond precision, on the database's clock — while `now`
        // here is a JavaScript Date, truncated to the millisecond, on this
        // process's clock. Recorded and drained within one millisecond (or with
        // the database clock a hair ahead), the row read as "not due yet" and the
        // drain claimed nothing: the purge silently waited for the next sweep, and
        // a test waiting on it hung until its timeout.
        ids === undefined ? lte(storageObjectDeletions.nextAttemptAt, now) : undefined,
        or(
          isNull(storageObjectDeletions.claimedAt),
          lt(storageObjectDeletions.claimedAt, claimedBefore),
        ),
      ),
    )
    .orderBy(asc(storageObjectDeletions.nextAttemptAt))
    .limit(limit)
    .for('update', { skipLocked: true });
}

const LIVE_STATUSES = [...FILE_LIVE_STATUSES];

/** Which spellings of a target a live asset still uses: the bare key, and its CDN `public/` copy. */
export interface StorageSpellingsInUse {
  base: boolean;
  public: boolean;
}

/**
 * Which SPELLINGS of the target a LIVE asset with this content still uses.
 *
 * Rows are per owner and share content-addressed storage, and a key has two
 * spellings: the bare key and its CDN-reachable `public/` copy. They are
 * answered separately because one owner's PRIVATE row keeping the bare key must
 * not keep ANOTHER owner's deleted PUBLIC copy on the CDN — that would be both
 * owners' wishes violated at once (the deleter's bytes still public, the
 * private owner's content still public).
 *
 * For an object target `X`:
 *  - `X` is in use when a live row's original or rendition IS `X`;
 *  - `public/X` is in use when a live row's original or rendition is
 *    `public/X`, or when a SERVED public row (public AND `active`) keeps it at
 *    the bare `X` — a legacy public object whose CDN copy is the backfilled
 *    `public/X` (`assetService.getPublicCdnUrl`).
 *
 * For a variant directory `D` (`variants/<y>/<m>/<pp>/<sha>/`, which also holds
 * the HLS segments no `file_variants` row names) the answer is by visibility,
 * because renditions may be mid-generation with no row yet: `public/D` while a
 * SERVED public row has this content (renditions are written under the
 * spelling of the row's visibility), `D` while a live row that is not served
 * publicly has it — and either spelling while a live row's recorded rendition
 * sits under it.
 *
 * "Served", not merely public (ADR 0043 D5): a public row in `trash` has moved
 * its own objects to the bare spelling (`isServedPublicly`), and must not keep
 * a CDN copy alive on the strength of a visibility it is no longer served
 * with. A trashed row still holding a literal `public/` key keeps it — the row
 * names that object, and restoring it must find it.
 */
export async function storageSpellingsInUse(
  row: Pick<StorageObjectDeletionRow, 'kind' | 'target' | 'sha256'>,
  db: DatabaseOrTransaction = getDb(),
): Promise<StorageSpellingsInUse> {
  const live = and(eq(files.sha256, row.sha256), inArray(files.status, LIVE_STATUSES));
  const publicTarget = applyPublicPrefix(row.target);
  const isPublicRow = and(eq(files.visibility, 'public'), eq(files.status, 'active'));

  const exists = async (where: ReturnType<typeof and>, viaVariants: boolean): Promise<boolean> => {
    const query = viaVariants
      ? db
          .select({ id: files.id })
          .from(fileVariants)
          .innerJoin(files, eq(files.id, fileVariants.fileId))
          .where(where)
      : db.select({ id: files.id }).from(files).where(where);
    const [hit] = await query.limit(1);
    return hit !== undefined;
  };

  if (row.kind === 'prefix') {
    const under = (prefix: string) => sql`starts_with(${fileVariants.key}, ${prefix})`;
    return {
      base:
        (await exists(
          and(live, sql`not (${files.visibility} = 'public' and ${files.status} = 'active')`),
          false,
        )) || (await exists(and(live, under(row.target)), true)),
      public:
        (await exists(and(live, isPublicRow), false)) ||
        (await exists(and(live, under(publicTarget)), true)),
    };
  }

  return {
    base:
      (await exists(and(live, eq(files.storageKey, row.target)), false)) ||
      (await exists(and(live, eq(fileVariants.key, row.target)), true)),
    public:
      (await exists(and(live, eq(files.storageKey, publicTarget)), false)) ||
      (await exists(and(live, eq(fileVariants.key, publicTarget)), true)) ||
      (await exists(and(live, isPublicRow, eq(files.storageKey, row.target)), false)) ||
      (await exists(and(live, isPublicRow, eq(fileVariants.key, row.target)), true)),
  };
}

/** Whether a live asset with this content still uses ANY spelling of the target. */
export async function isStorageTargetInUse(
  row: Pick<StorageObjectDeletionRow, 'kind' | 'target' | 'sha256'>,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const inUse = await storageSpellingsInUse(row, db);
  return inUse.base || inUse.public;
}

/**
 * Delete objects an unfinished upload or import wrote — `keys`, which hold (or
 * were to hold) the bytes `sha256` — except any a LIVE row uses, checked and
 * deleted under the content-hash lock. The one way, outside this worker's
 * ledger, to delete an object that a live row could name.
 *
 * Why the lock and not a plain "does a row name it" read: the insert that makes
 * a key a live row's takes the same lock (`finalizeLargeUpload`, every upload
 * path). A read outside it cannot see that insert until it commits, so a
 * cleanup racing it — a failed attempt of the same upload session whose lease
 * another verifier took over, an import discarded while its retry finalizes —
 * deleted the object of the row that committed a moment later: an `active`
 * file whose bytes are gone, a permanent 404 nothing ever repairs. Under the
 * lock the insert either committed first (the object is kept) or runs after
 * the delete (and writes its own object).
 *
 * Each key is checked in its OWN spelling (bare or `public/`), against a live
 * row's original and its renditions ({@link storageSpellingsInUse}), not only
 * against `files.storage_key` in that exact spelling.
 */
export async function deleteObjectsNoLiveRowUses(
  sha256: string,
  keys: readonly string[],
  store: Pick<StorageDeletionStore, 'deleteObject'> = defaultStore,
): Promise<{ deleted: string[]; kept: string[] }> {
  const deleted: string[] = [];
  const kept: string[] = [];
  const unique = [...new Set(keys)];
  if (unique.length === 0) return { deleted, kept };
  await withContentHashLock(sha256, async (tx) => {
    for (const key of unique) {
      const inUse = await storageSpellingsInUse(
        { kind: 'object', target: stripPublicPrefix(key), sha256 },
        tx,
      );
      if (isPublicKey(key) ? inUse.public : inUse.base) {
        kept.push(key);
        continue;
      }
      await store.deleteObject(key);
      deleted.push(key);
    }
  });
  return { deleted, kept };
}

/** Records, durably, the keys whose CDN URLs are owed a purge, before they are deleted. */
type OweCdnPurge = (keys: readonly string[]) => Promise<void>;

/** Delete every key under a prefix, page by page. Throws when more remain after the round budget. */
async function deletePrefix(
  store: StorageDeletionStore,
  prefix: string,
  owe: OweCdnPurge,
): Promise<void> {
  for (let round = 0; round < STORAGE_DELETION_MAX_LIST_ROUNDS; round += 1) {
    const keys = await store.listKeys(prefix, LIST_PAGE_SIZE);
    if (keys.length === 0) return;
    // A listing is bounded by the prefix; this is the belt to that brace.
    const inside = keys.filter((key) => key.startsWith(prefix));
    // Recorded before the delete: once a key is gone no listing names it again.
    await owe(inside);
    for (const key of inside) await store.deleteObject(key);
  }
  if ((await store.listKeys(prefix, 1)).length > 0) {
    throw new Error(
      `Objects remain under ${prefix} after ${STORAGE_DELETION_MAX_LIST_ROUNDS} rounds; continuing next attempt`,
    );
  }
}

async function deleteSpellings(
  store: StorageDeletionStore,
  row: StorageObjectDeletionRow,
  inUse: StorageSpellingsInUse,
  owe: OweCdnPurge,
): Promise<void> {
  const spellings = [
    ...(inUse.base ? [] : [row.target]),
    ...(inUse.public ? [] : [applyPublicPrefix(row.target)]),
  ];
  for (const key of spellings) {
    if (row.kind === 'prefix') {
      await deletePrefix(store, key, owe);
    } else {
      await owe([key]);
      await store.deleteObject(key);
    }
  }
}

/** The owed-purge ledger rows of one deletion row, for a bounded read. */
function owedPurgeUrls(db: Database, deletionId: string, limit: number) {
  return db
    .select({ url: storageObjectDeletionPurges.url })
    .from(storageObjectDeletionPurges)
    .where(eq(storageObjectDeletionPurges.deletionId, deletionId))
    .orderBy(asc(storageObjectDeletionPurges.url))
    .limit(limit);
}

const OWE_CHUNK_SIZE = 500;

/** A recorder of owed purges for one deletion row; records nothing while purging is unconfigured. */
function oweCdnPurgesFor(db: Database, deletionId: string, purger: CdnUrlPurger): OweCdnPurge {
  return async (keys) => {
    if (!purger.enabled) return;
    const urls = [...new Set(keys.map(cdnUrlForKey).filter((url): url is string => url !== null))];
    for (let i = 0; i < urls.length; i += OWE_CHUNK_SIZE) {
      await db
        .insert(storageObjectDeletionPurges)
        .values(urls.slice(i, i + OWE_CHUNK_SIZE).map((url) => ({ deletionId, url })))
        .onConflictDoNothing();
    }
  };
}

let warnedPurgeUnconfigured = false;

/**
 * Purge every URL owed to one deletion row, {@link MAX_URLS_PER_REQUEST} to a
 * request, forgetting each batch once Cloudflare accepted it, so a failure
 * half-way keeps exactly what is still owed. Throws on the first failure.
 * Returns how many URLs were purged. Safe to repeat: purging a URL is
 * idempotent, and nothing is owed once the rows are gone.
 */
async function drainCdnPurges(
  db: Database,
  deletionId: string,
  purger: CdnUrlPurger,
): Promise<number> {
  if (!purger.enabled) {
    if (!warnedPurgeUnconfigured) {
      warnedPurgeUnconfigured = true;
      logger.warn(
        '[StorageDeletion] CDN purge is not configured: deleted public objects stay cached at the cloud.oxy.so edge until they expire',
      );
    }
    return 0;
  }
  let purged = 0;
  for (;;) {
    const batch = (await owedPurgeUrls(db, deletionId, MAX_URLS_PER_REQUEST)).map((r) => r.url);
    if (batch.length === 0) return purged;
    await purger.purgeUrls(batch);
    await db
      .delete(storageObjectDeletionPurges)
      .where(
        and(
          eq(storageObjectDeletionPurges.deletionId, deletionId),
          inArray(storageObjectDeletionPurges.url, batch),
        ),
      );
    purged += batch.length;
  }
}

export async function runStorageDeletionBatch(
  options: StorageDeletionBatchOptions,
): Promise<StorageDeletionBatchResult> {
  const db = getDb();
  const now = options.now ?? (() => new Date());
  const batchSize =
    options.batchSize ?? (options.ids ? Math.max(options.ids.length, 1) : DEFAULT_BATCH_SIZE);
  const leaseMs = options.leaseMs ?? STORAGE_DELETION_LEASE_MS;
  const claimTime = now();

  const claimed = await db
    .update(storageObjectDeletions)
    .set({ claimedAt: claimTime, claimedBy: options.ownerId })
    .where(
      inArray(
        storageObjectDeletions.id,
        claimableRows(
          db,
          claimTime,
          new Date(claimTime.getTime() - leaseMs),
          batchSize,
          options.ids,
        ),
      ),
    )
    .returning();

  const result: StorageDeletionBatchResult = {
    claimed: claimed.length,
    deleted: 0,
    retainedShared: 0,
    heldAsEvidence: 0,
    failed: 0,
    cdnUrlsPurged: 0,
  };
  if (claimed.length === 0) return result;

  const store = options.store ?? defaultStore;
  const purger = options.purger ?? getCdnInvalidationQueue();
  const ownedBy = (id: string) =>
    and(
      eq(storageObjectDeletions.id, id),
      eq(storageObjectDeletions.claimedBy, options.ownerId),
      isNull(storageObjectDeletions.completedAt),
    );

  for (const row of claimed) {
    const attempts = row.attempts + 1;
    const owe = oweCdnPurgesFor(db, row.id, purger);
    let phase: 'delete' | 'cdn-purge' = 'delete';
    try {
      // Check and delete under the content-hash lock: an upload that makes these
      // bytes belong to a new live row takes the same lock around its insert, so
      // it either committed before the check (kept) or waits until the delete is
      // done (and then writes its own bytes).
      const outcome = await withContentHashLock(
        row.sha256,
        async (tx): Promise<StorageObjectDeletionOutcome | 'held'> => {
          const inUse = await storageSpellingsInUse(row, tx);
          if (await isHeldAsEvidence(row.sha256, tx)) {
            await deleteSpellings(store, row, { base: true, public: inUse.public }, owe);
            return 'held';
          }
          await deleteSpellings(store, row, inUse, owe);
          return inUse.base || inUse.public ? 'retained_shared' : 'deleted';
        },
      );
      // Outside the content-hash lock: the objects are deleted, and a slow or
      // failing Cloudflare must not hold it. A failure here backs the row off
      // with its remaining URLs still owed (the catch below).
      phase = 'cdn-purge';
      const purgedUrls = await drainCdnPurges(db, row.id, purger);
      result.cdnUrlsPurged += purgedUrls;
      if (purgedUrls > 0) {
        logger.info('[StorageDeletion] CDN purge complete', {
          id: row.id,
          accountId: row.accountId,
          kind: row.kind,
          outcome,
          urls: purgedUrls,
        });
      }
      if (outcome === 'held') {
        await db
          .update(storageObjectDeletions)
          .set({
            lastError: EVIDENCE_HOLD_NOTE,
            claimedAt: null,
            claimedBy: null,
            nextAttemptAt: new Date(now().getTime() + EVIDENCE_HOLD_RECHECK_MS),
          })
          .where(ownedBy(row.id));
        result.heldAsEvidence += 1;
        continue;
      }
      const completed = await db
        .update(storageObjectDeletions)
        .set({
          attempts,
          completedAt: now(),
          outcome,
          lastError: null,
        })
        .where(ownedBy(row.id))
        .returning({ id: storageObjectDeletions.id });
      if (completed.length === 1) {
        if (outcome === 'deleted') result.deleted += 1;
        else result.retainedShared += 1;
      }
    } catch (caught) {
      const error = describeError(caught);
      await db
        .update(storageObjectDeletions)
        .set({
          attempts,
          lastError: phase === 'cdn-purge' ? describeError(`CDN purge: ${error}`) : error,
          claimedAt: null,
          claimedBy: null,
          nextAttemptAt: new Date(now().getTime() + storageDeletionBackoffMs(attempts)),
        })
        .where(ownedBy(row.id));
      result.failed += 1;
      // The target is a content-addressed key: no name, no account content.
      logger.warn('[StorageDeletion] Delete failed; will retry', {
        id: row.id,
        accountId: row.accountId,
        kind: row.kind,
        phase,
        attempts,
        error,
      });
    }
  }

  return result;
}

/** `cloud.oxy.so` URLs whose purge is still owed, for the health surface and tests. */
export async function countPendingCdnPurges(accountId?: string): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(storageObjectDeletionPurges)
    .innerJoin(
      storageObjectDeletions,
      eq(storageObjectDeletions.id, storageObjectDeletionPurges.deletionId),
    )
    .where(accountId === undefined ? undefined : eq(storageObjectDeletions.accountId, accountId));
  return row?.count ?? 0;
}

/** Rows still owed a delete, for the health surface and tests. */
export async function countPendingStorageDeletions(accountId?: string): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(storageObjectDeletions)
    .where(
      and(
        isNull(storageObjectDeletions.completedAt),
        accountId === undefined ? undefined : eq(storageObjectDeletions.accountId, accountId),
      ),
    );
  return row?.count ?? 0;
}

const WORKER_OWNER_ID = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await runStorageDeletionBatch({ ownerId: WORKER_OWNER_ID });
  } catch (error) {
    logBackgroundFailure('[StorageDeletion] Batch failed', error);
  } finally {
    tickInFlight = false;
  }
}

/**
 * Always on: a deleted person's files left in the bucket is the defect this
 * exists to fix.
 */
export function startStorageDeletionWorker(): boolean {
  if (timer) return true;
  const intervalMs = Math.max(DEFAULT_POLL_INTERVAL_MS, 100);
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  logger.info('[StorageDeletion] Worker started', { ownerId: WORKER_OWNER_ID, intervalMs });
  return true;
}

export function stopStorageDeletionWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
