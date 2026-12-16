import { and, asc, eq, like, sql, type SQL } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { files } from '../db/schema/files';
import { VariantService } from '../services/variantService';
import { s3Service } from '../services/s3ServiceSingleton';
import type { S3Service } from '../services/s3Service';
import { logger } from '../utils/logger';

/** Videos read per page. */
const PAGE_SIZE = 100;
/** Probes in flight at once: each is a few range reads of one original. */
const DEFAULT_CONCURRENCY = 2;
/** A progress line every this many pages, so the log stays readable. */
const PROGRESS_EVERY_PAGES = 10;

export interface VideoCandidate {
  id: string;
  /** Its creation time at the column's full (microsecond) precision, ISO 8601. */
  createdAt: string;
}

export interface VideoMetadataProbeResult {
  scanned: number;
  probed: number;
  /** Probed but not describable (no video stream, no size): left as it was. */
  undescribed: number;
  failed: number;
  /** Creation time of the last video read: pass it as AFTER to resume. */
  resumeAfterTime: string | null;
  reachedEnd: boolean;
}

/**
 * A live video whose original was never probed: no `metadata.video.codec`.
 * A federated copy served as stored was never probed before
 * `extractSourceMetadataOnly` ran for it (`skipsVideoLadder`), so most are those.
 */
function unprobedVideo(): SQL {
  return and(
    like(files.mime, 'video/%'),
    eq(files.status, 'active'),
    sql`${files.storageKey} is not null`,
    sql`(${files.metadata} -> 'video' ->> 'codec') is null`,
    // Probed and found to hold no video stream: nothing more to learn.
    sql`(${files.metadata} -> 'video' ->> 'noVideoStream') is distinct from 'true'`,
  ) as SQL;
}

/** A creation time at the column's full precision: a JS Date would cut microseconds and re-read the last row. */
const CREATED_AT_TEXT = sql<string>`to_char(${files.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * The next page after (time, id), oldest first. The range on `created_at` is
 * what lets `files_created_at_idx` drive it; the row comparison is the exact
 * keyset within one instant.
 */
async function nextCandidates(
  after: { time: string; id: string } | null,
  afterTime: Date | null,
): Promise<VideoCandidate[]> {
  const keyset = after
    ? sql`${files.createdAt} >= ${after.time}::timestamptz
        and (${files.createdAt}, ${files.id}) > (${after.time}::timestamptz, ${after.id})`
    : afterTime
      ? sql`${files.createdAt} >= ${afterTime.toISOString()}::timestamptz`
      : undefined;
  return getDb()
    .select({ id: files.id, createdAt: CREATED_AT_TEXT })
    .from(files)
    .where(and(unprobedVideo(), keyset))
    .orderBy(asc(files.createdAt), asc(files.id))
    .limit(PAGE_SIZE);
}

/** How many videos are still unprobed, for a dry run. */
async function countCandidates(afterTime: Date | null): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(files)
    .where(
      and(
        unprobedVideo(),
        afterTime ? sql`${files.createdAt} >= ${afterTime.toISOString()}::timestamptz` : undefined,
      ),
    );
  return row?.count ?? 0;
}

/** Run `work` over `items` with at most `limit` in flight. */
async function inPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await work(item);
      }
    }),
  );
}

/**
 * Probe the videos whose original was never probed and record what they are
 * (`metadata.video`: codec, audio codec, duration, size, bitrate; and
 * `metadata.media`), without encoding anything: ffprobe reads each original's
 * header through a presigned URL, by range. Oldest first, at most
 * `concurrency` at once, stopping after the page that crosses `maxSeconds`
 * with the time to resume from. A probed video leaves the candidate set, so a
 * rerun from any earlier time skips it.
 */
export async function probeVideoMetadataBacklog(
  options: {
    dryRun?: boolean;
    afterTime?: string;
    maxSeconds?: number;
    concurrency?: number;
    s3?: S3Service;
    probe?: (fileId: string) => Promise<boolean>;
    list?: typeof nextCandidates;
    count?: typeof countCandidates;
    now?: () => number;
  } = {},
): Promise<VideoMetadataProbeResult> {
  const dryRun = options.dryRun ?? true;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8)
    throw new Error('concurrency must be 1–8');
  const afterTime = options.afterTime ? new Date(options.afterTime) : null;
  if (afterTime && Number.isNaN(afterTime.getTime()))
    throw new Error('AFTER must be an ISO 8601 time');
  const now = options.now ?? Date.now;
  const startedAt = now();
  const list = options.list ?? nextCandidates;
  const result: VideoMetadataProbeResult = {
    scanned: 0,
    probed: 0,
    undescribed: 0,
    failed: 0,
    resumeAfterTime: afterTime?.toISOString() ?? null,
    reachedEnd: false,
  };

  if (dryRun) {
    result.scanned = await (options.count ?? countCandidates)(afterTime);
    result.reachedEnd = true;
    return result;
  }

  const variants = new VariantService(options.s3 ?? s3Service);
  const probe = options.probe ?? ((fileId: string) => variants.extractSourceMetadataOnly(fileId));
  let cursor: { time: string; id: string } | null = null;
  for (let page = 1; ; page++) {
    const candidates = await list(cursor, afterTime);
    if (candidates.length === 0) {
      result.reachedEnd = true;
      break;
    }
    await inPool(candidates, concurrency, async (candidate) => {
      try {
        if (await probe(candidate.id)) result.probed++;
        else result.undescribed++;
      } catch (error) {
        result.failed++;
        logger.warn('Video metadata probe failed', {
          fileId: candidate.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
    const last = candidates[candidates.length - 1];
    cursor = { time: last.createdAt, id: last.id };
    result.scanned += candidates.length;
    result.resumeAfterTime = last.createdAt;
    if (page % PROGRESS_EVERY_PAGES === 0)
      logger.info('Video metadata probe progress', { ...result });
    if (candidates.length < PAGE_SIZE) {
      result.reachedEnd = true;
      break;
    }
    if (options.maxSeconds !== undefined && now() - startedAt >= options.maxSeconds * 1000) break;
  }
  return result;
}
