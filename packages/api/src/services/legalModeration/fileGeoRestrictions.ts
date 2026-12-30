/**
 * Territorial restriction of an Oxy file, enforced at serving time.
 *
 * `cloud.oxy.so` is a Cloudflare Worker over R2 (`workers/cloud`) and the Worker knows each
 * request's country (`request.cf.country`); the API behind its ALB does not. So the restriction
 * is written ON the public objects as R2 user metadata, the Worker reads it from the object — and
 * from the cached copy, which keeps it as a response header — and answers 451 to a viewer the
 * marker refuses. Private and unlisted files are not served by the Worker (only by the owner or a
 * grant) and carry no territorial rule.
 *
 * Two kinds of restriction, one record (`file_geo_restrictions`), one pair of markers:
 *
 *   `block`  `geo-block: DE,FR` (or `*`): not served in those countries. An authority's order.
 *   `allow`  `geo-allow: US,CA`: served ONLY in those countries. An application limiting its OWN
 *            file (`setApplicationFileCountries`).
 *
 * A viewer whose country the Worker cannot place (`XX`, Tor's `T1`, none) is refused whenever
 * either marker stands on the object: it fails closed.
 *
 * This module is what makes the objects say so. It is idempotent, and the sweep re-applies it so a
 * rendition made after the restriction (a new size of an image, the rest of a video's HLS ladder)
 * cannot stay unrestricted: hourly for an authority's order, and whenever a rendition became ready
 * or the file changed after the objects were last marked for an application's.
 *
 * Objects are content-addressed and shared by every file holding the same bytes, so an object
 * carries what ALL the restrictions on those bytes say together: the countries every `block`
 * names, and the countries every `allow` list has in common.
 */

import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from '@oxy.so/db/drizzle';
import { GEO_RESTRICTION_WORLDWIDE } from '@oxy.so/contracts';
import { applyPublicPrefix, isServedPublicly } from '../../config/cdn';
import { getDb, type DatabaseOrTransaction } from '../../config/postgres';
import { fileGeoRestrictions, files } from '../../db/schema';
import type { FileRecord } from '../../types/file.types';
import { logger } from '../../utils/logger';
import { mapWithConcurrency } from '../../utils/mapWithConcurrency';
import { assetService } from '../assetServiceSingleton';
import { findFileById, findFilesByIds } from '../fileRepository';
import { isHlsRenditionVariant, playlistSiblingKey, playlistUris } from '../hlsPlaylist';
import { s3Service } from '../s3ServiceSingleton';
import { getCdnInvalidationQueue } from '../cdnInvalidation';
import { MAX_URLS_PER_REQUEST, cdnUrlForKey } from '../cdnPurge';

/** The metadata keys the Worker reads (R2 lowercases user metadata keys). */
export const GEO_BLOCK_METADATA_KEY = 'geo-block';
export const GEO_ALLOW_METADATA_KEY = 'geo-allow';

/** `file_geo_restrictions.kind`. */
export type GeoRestrictionKind = 'block' | 'allow';

/** The `source_type` of a restriction an application put on its own file; its `source_id` is the application. */
export const APPLICATION_RESTRICTION_SOURCE = 'application';

/** How long a restriction of an authority goes unchecked before the sweep looks at its objects again. */
export const GEO_RECONCILE_MS = 60 * 60 * 1000;

/** Objects marked at once. A film's ladder is some thousands of segments. */
export const GEO_MARK_CONCURRENCY = 16;

/** How many files of an application the sweep marks in one tick; a film is thousands of objects. */
export const APPLICATION_GEO_SWEEP_LIMIT = 3;

/** The countries an application may name in one list (`file_geo_restrictions_countries_check`). */
export const APPLICATION_COUNTRIES_MAX = 60;

type RestrictionShape = { kind?: string | null; countries: readonly string[] };

/** Record a restriction of `fileIds` in `countries` (`*` for everywhere). Idempotent per (source, file). */
export async function recordFileGeoRestrictions(
  db: DatabaseOrTransaction,
  input: {
    fileIds: readonly string[];
    countries: readonly string[];
    sourceType: string;
    sourceId: string;
  },
): Promise<void> {
  if (input.fileIds.length === 0) return;
  await db
    .insert(fileGeoRestrictions)
    .values(
      input.fileIds.map((fileId) => ({
        fileId,
        kind: 'block' as const,
        countries: [...input.countries],
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      })),
    )
    .onConflictDoNothing();
}

/** The `geo-block` value: the union of the block lists, `*` winning. `null` when no block stands. */
export function geoBlockValue(restrictions: readonly RestrictionShape[]): string | null {
  const all = new Set(
    restrictions
      .filter((restriction) => restriction.kind !== 'allow')
      .flatMap((restriction) => restriction.countries),
  );
  if (all.size === 0) return null;
  if (all.has(GEO_RESTRICTION_WORLDWIDE)) return GEO_RESTRICTION_WORLDWIDE;
  return [...all].sort().join(',');
}

/**
 * The `geo-allow` value: the countries EVERY allow list names. `null` when no allow list stands;
 * the empty string when the lists have nothing in common (nobody may be served).
 */
export function geoAllowValue(restrictions: readonly RestrictionShape[]): string | null {
  const lists = restrictions
    .filter((restriction) => restriction.kind === 'allow')
    .map((restriction) => new Set(restriction.countries));
  const [first, ...rest] = lists;
  if (!first) return null;
  const common = [...first].filter((country) => rest.every((list) => list.has(country)));
  return common.sort().join(',');
}

/**
 * What the objects of a file must carry: one marker per key, `null` for a marker to remove. An
 * allow list nobody is on, or a block of everywhere, is written as the block `*` alone.
 */
export function geoMarkers(restrictions: readonly RestrictionShape[]): {
  block: string | null;
  allow: string | null;
} {
  const block = geoBlockValue(restrictions);
  const allow = geoAllowValue(restrictions);
  if (block === GEO_RESTRICTION_WORLDWIDE || allow === '') {
    return { block: GEO_RESTRICTION_WORLDWIDE, allow: null };
  }
  return { block, allow };
}

/** Whether an S3 error means the object is not there. */
function isMissingObject(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  return name === 'NoSuchKey' || name === 'NotFound' || status === 404;
}

/**
 * Every object the CDN may serve for `file`: the original, each rendition, and the segments of
 * each HLS rendition playlist. Segments are not rendition rows — the playlist is their only record
 * (`hlsPlaylist.ts`) — so the playlist is read to name them; a playlist that is gone names none.
 */
export async function servedObjectKeys(file: FileRecord): Promise<string[]> {
  const keys = new Set<string>([file.storageKey, ...file.variants.map((variant) => variant.key)]);
  for (const variant of file.variants) {
    if (!isHlsRenditionVariant(variant.type)) continue;
    let playlist: string;
    try {
      playlist = (await s3Service.downloadBuffer(applyPublicPrefix(variant.key))).toString('utf8');
    } catch (error) {
      if (isMissingObject(error)) continue;
      throw error;
    }
    for (const uri of playlistUris(playlist)) {
      // A segment is the playlist's sibling, named by a bare file name (RFC 8216 §4.3.4.2).
      if (uri.includes('/') || uri.includes(':') || uri.startsWith('.')) continue;
      keys.add(playlistSiblingKey(variant.key, uri));
    }
  }
  return [...keys].map(applyPublicPrefix);
}

/** Files being marked by this process, so the sweep and a request never mark one at once. */
const marking = new Set<string>();

/**
 * Make the public objects of `fileIds` carry what the restrictions on their bytes say. Never
 * throws; answers how many files were marked. A file already being marked here is left to that
 * run, and a restriction recorded after a run read its list stays unapplied for the next.
 */
export async function applyGeoRestrictions(
  fileIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  let applied = 0;
  for (const file of await findFilesByIds([...fileIds])) {
    if (marking.has(file.id)) continue;
    marking.add(file.id);
    try {
      if (await markFile(file, now)) applied += 1;
    } catch (error) {
      logger.error(
        '[GeoRestriction] A file’s objects could not be marked; the sweep retries',
        error instanceof Error ? error : new Error(String(error)),
        { fileId: file.id },
      );
    } finally {
      marking.delete(file.id);
    }
  }
  return applied;
}

/** How often a run re-reads the restrictions to be sure none changed while it marked. */
const MARK_ATTEMPTS = 3;

/** The restrictions standing on `sha256`, active and lifted-but-not-yet-applied, from every copy. */
async function readSharing(sha256: string) {
  return getDb()
    .select({
      id: fileGeoRestrictions.id,
      fileId: fileGeoRestrictions.fileId,
      kind: fileGeoRestrictions.kind,
      countries: fileGeoRestrictions.countries,
      liftedAt: fileGeoRestrictions.liftedAt,
      appliedAt: fileGeoRestrictions.appliedAt,
    })
    .from(fileGeoRestrictions)
    .innerJoin(files, eq(files.id, fileGeoRestrictions.fileId))
    .where(and(eq(files.sha256, sha256), inArray(files.status, ['active', 'trash'])));
}

/** Every public copy of the same bytes: their renditions (a poster made on a sibling row) are objects too. */
async function publicCopiesOf(file: FileRecord): Promise<FileRecord[]> {
  const rows = await getDb()
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.sha256, file.sha256), inArray(files.status, ['active', 'trash'])));
  const copies = await findFilesByIds(rows.map((row) => row.id));
  return [file, ...copies.filter((copy) => copy.id !== file.id)].filter(isServedPublicly);
}

/**
 * Evict the edge copies of `keys` from `cloud.oxy.so`: a copy cached before an object carried (or
 * lost) a marker has none of it in its headers, and the Worker trusts what the copy says. A no-op
 * while the purge is unconfigured, as every purge is. Throws when Cloudflare refuses, so the file
 * is not counted as marked.
 */
async function purgeEdgeCopies(keys: readonly string[]): Promise<void> {
  const purger = getCdnInvalidationQueue();
  if (!purger.enabled) return;
  const urls = keys.map(cdnUrlForKey).filter((url): url is string => url !== null);
  for (let at = 0; at < urls.length; at += MAX_URLS_PER_REQUEST) {
    await purger.purgeUrls(urls.slice(at, at + MAX_URLS_PER_REQUEST));
  }
}

const signatureOf = (rows: readonly { id: string; liftedAt: Date | null }[]) =>
  rows
    .map((row) => `${row.id}:${row.liftedAt ? 'lifted' : 'active'}`)
    .sort()
    .join(',');

async function markFile(file: FileRecord, now: Date): Promise<boolean> {
  if (!isServedPublicly(file)) {
    // Nothing on the CDN to mark; the rule travels with the record if the file is made public later.
    return false;
  }
  const db = getDb();
  for (let attempt = 0; attempt < MARK_ATTEMPTS; attempt += 1) {
    // Whatever stands on the same bytes: the objects are shared by every file holding them.
    const sharing = await readSharing(file.sha256);
    const markers = geoMarkers(sharing.filter((row) => row.liftedAt === null));
    const keys = [
      ...new Set((await Promise.all((await publicCopiesOf(file)).map(servedObjectKeys))).flat()),
    ];
    const results = await mapWithConcurrency(keys, GEO_MARK_CONCURRENCY, (key) =>
      s3Service.setObjectMetadata(key, {
        [GEO_BLOCK_METADATA_KEY]: markers.block,
        [GEO_ALLOW_METADATA_KEY]: markers.allow,
      }),
    );
    // A restriction not yet applied has never had its edge copies evicted (nor, after a failed
    // purge, had them evicted again): all of them. Otherwise only the objects that changed.
    const own = sharing.filter((row) => row.fileId === file.id);
    const fresh = own.some((row) => row.appliedAt === null);
    await purgeEdgeCopies(fresh ? keys : keys.filter((_, index) => results[index] === 'changed'));
    assetService.refreshServedPaths(file);
    // Another process may have recorded, replaced or lifted a restriction while this one marked
    // (a sweep on another replica, a request): mark again against what stands now, so the last
    // writer of the objects always wrote the policy in force.
    if (signatureOf(await readSharing(file.sha256)) !== signatureOf(sharing)) continue;
    // Only the records this run read: one recorded, replaced or lifted meanwhile is not marked yet.
    const readActive = own.filter((row) => row.liftedAt === null).map((row) => row.id);
    const readLifted = own.filter((row) => row.liftedAt !== null && row.appliedAt === null);
    if (readActive.length > 0) {
      await db
        .update(fileGeoRestrictions)
        .set({ appliedAt: now })
        .where(
          and(inArray(fileGeoRestrictions.id, readActive), isNull(fileGeoRestrictions.liftedAt)),
        );
    }
    if (readLifted.length > 0) {
      await db
        .update(fileGeoRestrictions)
        .set({ appliedAt: now })
        .where(
          and(
            inArray(
              fileGeoRestrictions.id,
              readLifted.map((row) => row.id),
            ),
            isNotNull(fileGeoRestrictions.liftedAt),
          ),
        );
    }
    return true;
  }
  return false;
}

/** The sweep for an authority's orders: restrictions whose objects were never marked, or not checked for an hour. */
export async function reconcileGeoRestrictions(now: Date, limit = 100): Promise<number> {
  const due = await getDb()
    .selectDistinct({ fileId: fileGeoRestrictions.fileId })
    .from(fileGeoRestrictions)
    .where(
      and(
        eq(fileGeoRestrictions.kind, 'block'),
        isNull(fileGeoRestrictions.liftedAt),
        or(
          isNull(fileGeoRestrictions.appliedAt),
          lt(fileGeoRestrictions.appliedAt, new Date(now.getTime() - GEO_RECONCILE_MS)),
        ),
      ),
    )
    .limit(limit);
  return applyGeoRestrictions(
    due.map((row) => row.fileId),
    now,
  );
}

/**
 * The sweep for the files an application limited to some countries, or released from the limit.
 * A file is due when its objects were never marked, when a rendition became ready or the file
 * changed after they were (a video's HLS ladder arrives rung by rung, after the upload), or when
 * its limit was lifted and the markers are still on. Nothing is re-read otherwise: a film is
 * thousands of objects.
 */
export async function reconcileApplicationGeoRestrictions(
  now: Date,
  limit = APPLICATION_GEO_SWEEP_LIMIT,
): Promise<number> {
  const db = getDb();
  const released = await releaseRestrictionsOfRemovedFiles(now);
  const due = await db
    .select({ fileId: fileGeoRestrictions.fileId })
    .from(fileGeoRestrictions)
    .innerJoin(files, eq(files.id, fileGeoRestrictions.fileId))
    .where(
      and(
        eq(fileGeoRestrictions.sourceType, APPLICATION_RESTRICTION_SOURCE),
        eq(files.visibility, 'public'),
        eq(files.status, 'active'),
        or(
          and(isNotNull(fileGeoRestrictions.liftedAt), isNull(fileGeoRestrictions.appliedAt)),
          and(
            isNull(fileGeoRestrictions.liftedAt),
            or(
              isNull(fileGeoRestrictions.appliedAt),
              gt(files.updatedAt, fileGeoRestrictions.appliedAt),
              // A rendition of ANY copy of the bytes: they share the objects and the markers.
              sql`exists (
                select 1 from file_variants v join files c on c.id = v.file_id
                where c.sha256 = ${files.sha256}
                  and c.status in ('active', 'trash')
                  and v.ready_at > ${fileGeoRestrictions.appliedAt}
              )`,
            ),
          ),
        ),
      ),
    )
    // In no fixed order: a file that cannot be marked (an object over 5 GiB) must not hold the places of the others.
    .groupBy(fileGeoRestrictions.fileId)
    .orderBy(sql`random()`)
    .limit(limit);
  return (
    released +
    (await applyGeoRestrictions(
      due.map((row) => row.fileId),
      now,
    ))
  );
}

/**
 * A file an application limited was deleted (or left service): its limit no longer stands, but the
 * objects it shared with another owner's copy of the same bytes still carry it. Mark the surviving
 * public copies again, from what stands without it, and only then lift the record.
 */
async function releaseRestrictionsOfRemovedFiles(now: Date, limit = 20): Promise<number> {
  const db = getDb();
  const removed = await db
    .select({ id: fileGeoRestrictions.id, sha256: files.sha256 })
    .from(fileGeoRestrictions)
    .innerJoin(files, eq(files.id, fileGeoRestrictions.fileId))
    .where(
      and(
        eq(fileGeoRestrictions.sourceType, APPLICATION_RESTRICTION_SOURCE),
        isNull(fileGeoRestrictions.liftedAt),
        notInArray(files.status, ['active', 'trash']),
      ),
    )
    .limit(limit);
  let released = 0;
  for (const shaGroup of new Set(removed.map((row) => row.sha256))) {
    const survivors = await db
      .select({ id: files.id })
      .from(files)
      .where(
        and(eq(files.sha256, shaGroup), eq(files.status, 'active'), eq(files.visibility, 'public')),
      );
    const marked = await applyGeoRestrictions(
      survivors.map((row) => row.id),
      now,
    );
    if (marked < survivors.length) continue; // retried next tick
    await db
      .update(fileGeoRestrictions)
      .set({ liftedAt: now, appliedAt: now })
      .where(
        and(
          inArray(
            fileGeoRestrictions.id,
            removed.filter((row) => row.sha256 === shaGroup).map((row) => row.id),
          ),
          isNull(fileGeoRestrictions.liftedAt),
        ),
      );
    released += 1;
  }
  return released;
}

/** Whether a file has an active territorial restriction (for tests and the audit). */
export async function isGeoRestricted(fileId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: fileGeoRestrictions.id })
    .from(fileGeoRestrictions)
    .where(
      and(
        eq(fileGeoRestrictions.fileId, fileId),
        isNull(fileGeoRestrictions.liftedAt),
        isNotNull(fileGeoRestrictions.countries),
      ),
    )
    .limit(1);
  return row !== undefined;
}

// ---------------------------------------------------------------------------
// An application limiting its OWN files
// ---------------------------------------------------------------------------

/** What an application's own limit on a file amounts to, as the API answers it. */
export interface ApplicationFileCountries {
  fileId: string;
  /** The countries the file is served in; `null`: no limit from this application. */
  allowedCountries: string[] | null;
  /**
   * Whether every object the CDN serves for the file says so now: false while the objects are
   * being marked, and while a rendition made since is still to be.
   */
  applied: boolean;
}

/** How long a request waits for the objects to be marked before answering `applied: false`. */
export const APPLY_WAIT_MS = 20_000;

async function waitFor<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The limit `applicationId` put on `fileId`, which must be a live file of `accountId`: `null` for
 * any other file, so one that is not the account's cannot be told from one that does not exist.
 */
export async function readApplicationFileCountries(input: {
  applicationId: string;
  accountId: string;
  fileId: string;
}): Promise<ApplicationFileCountries | null> {
  const file = await findFileById(input.fileId);
  if (!file || file.ownerUserId !== input.accountId || file.status !== 'active') return null;
  const db = getDb();
  const [row] = await db
    .select()
    .from(fileGeoRestrictions)
    .where(applicationRestrictionOf(input.applicationId, file.id))
    .limit(1);
  if (!row || row.liftedAt !== null) {
    return {
      fileId: file.id,
      allowedCountries: null,
      applied: !isServedPublicly(file) || row === undefined || row.appliedAt !== null,
    };
  }
  const appliedAt = row.appliedAt;
  // A file that is not public has nothing on the CDN to mark; the sweep marks it once it is.
  const settled =
    !isServedPublicly(file) ||
    (appliedAt !== null &&
      file.updatedAt <= appliedAt &&
      file.variants.every((variant) => !variant.readyAt || new Date(variant.readyAt) <= appliedAt));
  return { fileId: file.id, allowedCountries: [...row.countries].sort(), applied: settled };
}

function applicationRestrictionOf(applicationId: string, fileId: string) {
  return and(
    eq(fileGeoRestrictions.sourceType, APPLICATION_RESTRICTION_SOURCE),
    eq(fileGeoRestrictions.sourceId, applicationId),
    eq(fileGeoRestrictions.fileId, fileId),
  );
}

/**
 * Limit a file of `accountId` to `countries` for `applicationId` (replacing the list it set before),
 * or, with `null`, release it from that limit. `null` back for a file that is not a live file of the
 * account. The objects are marked at once when that takes moments; otherwise the sweep finishes the
 * job and `applied` says so, which the caller reads again until it is true.
 */
export async function setApplicationFileCountries(input: {
  applicationId: string;
  accountId: string;
  fileId: string;
  countries: readonly string[] | null;
}): Promise<ApplicationFileCountries | null> {
  const file = await findFileById(input.fileId);
  if (!file || file.ownerUserId !== input.accountId || file.status !== 'active') return null;
  const db = getDb();
  const requested = input.countries === null ? null : [...new Set(input.countries)].sort();
  const changed = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(fileGeoRestrictions)
      .where(applicationRestrictionOf(input.applicationId, file.id))
      .for('update')
      .limit(1);
    if (requested === null) {
      if (!existing || existing.liftedAt !== null) return existing?.appliedAt === null;
      await tx
        .update(fileGeoRestrictions)
        .set({ liftedAt: new Date(), appliedAt: null })
        .where(eq(fileGeoRestrictions.id, existing.id));
      return true;
    }
    if (
      existing &&
      existing.liftedAt === null &&
      [...existing.countries].sort().join(',') === requested.join(',')
    ) {
      // The same list again: only what a failed or interrupted marking left is still to do.
      return existing.appliedAt === null;
    }
    // A new row, not an edit of the old one: a marking run in flight read the old row and must
    // not be able to count the new list as applied.
    if (existing)
      await tx.delete(fileGeoRestrictions).where(eq(fileGeoRestrictions.id, existing.id));
    await tx.insert(fileGeoRestrictions).values({
      fileId: file.id,
      kind: 'allow',
      countries: requested,
      sourceType: APPLICATION_RESTRICTION_SOURCE,
      sourceId: input.applicationId,
    });
    return true;
  });
  // Marking continues in the background should it outlast the wait; the sweep takes over if this process goes.
  if (changed) await waitFor(applyGeoRestrictions([file.id]), APPLY_WAIT_MS);
  return readApplicationFileCountries(input);
}
