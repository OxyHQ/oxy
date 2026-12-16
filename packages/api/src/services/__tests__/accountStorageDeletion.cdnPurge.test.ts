/**
 * The CDN purge a deleted account's media is owed (`cloud.oxy.so` caches public
 * objects for a year), against a REAL Postgres. The object store and the
 * Cloudflare purge are in-memory fakes: nothing real is deleted or purged.
 *
 * What is proved: URLs go out batched under Cloudflare's per-request ceiling; a
 * failing purge never leaves objects undeleted and is retried until done;
 * partial progress survives; a re-run purges nothing twice that matters and
 * breaks nothing; and bytes a live asset still uses are never purged.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { eq, inArray } from '@oxy.so/db/drizzle';
import { getAssetCdnUrl } from '../../config/cdn';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { files } from '../../db/schema/files';
import { fileVariants } from '../../db/schema/fileVariants';
import {
  storageObjectDeletionPurges,
  storageObjectDeletions,
} from '../../db/schema/storageObjectDeletions';
import { users } from '../../db/schema/users';
import { recordAccountStorageDeletion } from '../accountStorageDeletion.service';
import {
  countPendingCdnPurges,
  countPendingStorageDeletions,
  runStorageDeletionBatch,
  storageDeletionBackoffMs,
  type StorageDeletionStore,
} from '../accountStorageDeletion.worker';
import { MAX_URLS_PER_REQUEST, PurgeError, type CdnUrlPurger } from '../cdnPurge';
import { logger } from '../../utils/logger';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

jest.setTimeout(60_000);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  jest.clearAllMocks();
});

class FakeBucket implements StorageDeletionStore {
  readonly objects = new Set<string>();

  put(...keys: string[]) {
    for (const key of keys) this.objects.add(key);
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async listKeys(prefix: string, maxKeys: number): Promise<string[]> {
    return [...this.objects]
      .filter((key) => key.startsWith(prefix))
      .sort()
      .slice(0, maxKeys);
  }
}

/** Cloudflare, as far as the worker can tell: accepts or refuses a request of URLs. */
class FakePurger implements CdnUrlPurger {
  enabled = true;
  readonly requests: string[][] = [];
  /** 1-based request numbers that fail (every other request succeeds). */
  failRequests = new Set<number>();
  failAlways = false;
  private attempted = 0;

  async purgeUrls(urls: readonly string[]): Promise<void> {
    this.attempted += 1;
    if (this.failAlways || this.failRequests.has(this.attempted)) {
      throw new PurgeError('Cloudflare purge answered 503: try later', 503);
    }
    this.requests.push([...urls]);
  }

  get purgedUrls(): string[] {
    return this.requests.flat();
  }
}

const sha = () => randomBytes(32).toString('hex');
const cdn = (key: string) => `${getAssetCdnUrl()}/${key.replace(/^public\//, '')}`;

async function createUser(prefix: string) {
  const suffix = randomUUID().slice(0, 8);
  const [user] = await getDb()
    .insert(users)
    .values({ username: `${prefix}-${suffix}`, email: `${prefix}-${suffix}@example.test` })
    .returning({ id: users.id });
  if (!user) throw new Error('user not inserted');
  return user.id;
}

async function createAsset(
  ownerUserId: string,
  options: {
    sha256?: string;
    storageKey?: string;
    visibility?: 'private' | 'public' | 'unlisted';
  } = {},
) {
  const sha256 = options.sha256 ?? sha();
  const storageKey = options.storageKey ?? `content/2026/09/${sha256.slice(0, 2)}/${sha256}.jpg`;
  const [file] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 10,
      mime: 'image/jpeg',
      ext: 'jpg',
      storageKey,
      status: 'active',
      ...(options.visibility ? { visibility: options.visibility } : {}),
      ownerUserId,
    })
    .returning({ id: files.id });
  if (!file) throw new Error('asset not inserted');
  return { id: file.id, sha256, storageKey };
}

/**
 * An account with one public asset, deleted: its storage is recorded for
 * deletion. With `variants` the asset has an HLS rendition, so its variant
 * directory is a second target (a prefix) beside the original.
 */
async function deletedAccount(options: { variants?: boolean } = {}) {
  const person = await createUser('erased');
  const asset = await createAsset(person, { visibility: 'public' });
  const directory = `variants/2026/09/${asset.sha256.slice(0, 2)}/${asset.sha256}/`;
  if (options.variants) {
    await getDb()
      .insert(fileVariants)
      .values({ fileId: asset.id, type: 'hls_master', key: `public/${directory}hls_master.m3u8` });
  }
  await getDb().transaction(async (tx) => {
    await recordAccountStorageDeletion(tx, person, { removeAssetRows: false });
    await tx.delete(users).where(eq(users.id, person));
  });
  await parkOtherRows(person);
  return { person, asset, directory };
}

async function rowsFor(accountId: string) {
  return getDb()
    .select()
    .from(storageObjectDeletions)
    .where(eq(storageObjectDeletions.accountId, accountId));
}

async function owedFor(accountId: string): Promise<string[]> {
  const ids = (await rowsFor(accountId)).map((row) => row.id);
  if (ids.length === 0) return [];
  const owed = await getDb()
    .select({ url: storageObjectDeletionPurges.url })
    .from(storageObjectDeletionPurges)
    .where(inArray(storageObjectDeletionPurges.deletionId, ids));
  return owed.map((row) => row.url).sort();
}

/** Only this account's rows are claimable, so parallel suites never interfere. */
async function parkOtherRows(accountId: string) {
  const others = await getDb()
    .select({ id: storageObjectDeletions.id, accountId: storageObjectDeletions.accountId })
    .from(storageObjectDeletions);
  const ids = others.filter((row) => row.accountId !== accountId).map((row) => row.id);
  if (ids.length > 0) {
    await getDb()
      .update(storageObjectDeletions)
      .set({ nextAttemptAt: new Date(Date.now() + 365 * 24 * 3600 * 1000) })
      .where(inArray(storageObjectDeletions.id, ids));
  }
}

/** A public video's variant directory: a playlist plus `segments` HLS segments. */
function hlsObjects(directory: string, segments: number): string[] {
  return [
    `public/${directory}hls_master.m3u8`,
    ...Array.from(
      { length: segments },
      (_, i) => `public/${directory}seg_${String(i).padStart(4, '0')}.ts`,
    ),
  ];
}

describe('the CDN purge of a deleted account', () => {
  it('purges the original, the playlist and every HLS segment, batched under the per-request limit', async () => {
    const { person, asset, directory } = await deletedAccount({ variants: true });
    const bucket = new FakeBucket();
    const segments = hlsObjects(directory, 249); // 250 variant objects + the original = 251 URLs
    bucket.put(`public/${asset.storageKey}`, asset.storageKey, ...segments);
    const purger = new FakePurger();

    const result = await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
    });

    const expected = [`public/${asset.storageKey}`, ...segments].map(cdn).sort();
    expect(result).toMatchObject({ claimed: 2, deleted: 2, failed: 0, cdnUrlsPurged: 251 });
    expect([...purger.purgedUrls].sort()).toEqual(expected);
    // One request for the original's row, then the directory's 250 in three.
    expect(purger.requests.length).toBe(1 + Math.ceil(250 / MAX_URLS_PER_REQUEST));
    for (const request of purger.requests) {
      expect(request.length).toBeGreaterThan(0);
      expect(request.length).toBeLessThanOrEqual(MAX_URLS_PER_REQUEST);
    }
    expect(purger.purgedUrls.every((url) => url.startsWith(`${getAssetCdnUrl()}/`))).toBe(true);
    expect(bucket.objects.size).toBe(0);
    expect(await owedFor(person)).toEqual([]);
    expect(await countPendingCdnPurges(person)).toBe(0);
    expect((await rowsFor(person)).every((row) => row.completedAt !== null)).toBe(true);
    expect(logger.info).toHaveBeenCalledWith(
      '[StorageDeletion] CDN purge complete',
      expect.objectContaining({ accountId: person, urls: expect.any(Number) }),
    );
  });

  it("purges the original's URL even when only the bare object is left in the bucket", async () => {
    const { person, asset } = await deletedAccount();
    const bucket = new FakeBucket();
    bucket.put(asset.storageKey); // bare spelling only
    const purger = new FakePurger();

    const result = await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });

    expect(result).toMatchObject({ claimed: 1, deleted: 1, cdnUrlsPurged: 1 });
    // The worker deletes both spellings and the `public/` one may still be
    // cached although the bucket no longer holds it, so its URL is purged. The
    // bare object has no URL of its own: the edge serves `public/<key>` at
    // `/<key>`, so one URL covers both spellings.
    expect(purger.purgedUrls).toEqual([cdn(`public/${asset.storageKey}`)]);
    expect(await owedFor(person)).toEqual([]);
  });

  it('a failed purge never leaves objects undeleted, keeps the URLs owed, and the row retries until done', async () => {
    const { person, asset, directory } = await deletedAccount({ variants: true });
    const bucket = new FakeBucket();
    const objects = [`public/${asset.storageKey}`, ...hlsObjects(directory, 4)];
    bucket.put(...objects);
    const purger = new FakePurger();
    purger.failAlways = true;
    const start = new Date();

    const failed = await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => start,
    });

    // Deletion first: every object is gone although the purge failed.
    expect(bucket.objects.size).toBe(0);
    expect(failed).toMatchObject({ claimed: 2, failed: 2, deleted: 0, cdnUrlsPurged: 0 });
    expect(await owedFor(person)).toEqual(objects.map(cdn).sort());
    const rows = await rowsFor(person);
    for (const row of rows) {
      expect(row).toMatchObject({ completedAt: null, outcome: null, attempts: 1, claimedBy: null });
      expect(row.lastError).toContain('CDN purge');
      expect(row.nextAttemptAt.getTime()).toBe(start.getTime() + storageDeletionBackoffMs(1));
    }
    expect(await countPendingStorageDeletions(person)).toBe(2);
    expect(logger.warn).toHaveBeenCalledWith(
      '[StorageDeletion] Delete failed; will retry',
      expect.objectContaining({ phase: 'cdn-purge', accountId: person }),
    );

    // Not due yet, then due: the retry only purges (nothing is left to delete).
    purger.failAlways = false;
    expect(
      (
        await runStorageDeletionBatch({
          ownerId: 'test-worker',
          store: bucket,
          purger,
          now: () => start,
        })
      ).claimed,
    ).toBe(0);
    const later = new Date(start.getTime() + storageDeletionBackoffMs(1) + 1);
    const retried = await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => later,
    });

    expect(retried).toMatchObject({ claimed: 2, deleted: 2, failed: 0, cdnUrlsPurged: 6 });
    expect([...purger.purgedUrls].sort()).toEqual(objects.map(cdn).sort());
    expect(await owedFor(person)).toEqual([]);
    expect(await countPendingStorageDeletions(person)).toBe(0);
    expect(
      (await rowsFor(person)).every((row) => row.lastError === null && row.attempts === 2),
    ).toBe(true);
  });

  it('keeps the progress of a purge that failed half-way and purges only what is left', async () => {
    const { person, asset, directory } = await deletedAccount({ variants: true });
    const bucket = new FakeBucket();
    const segments = hlsObjects(directory, 249); // 250 under the directory: 100 + 100 + 50
    bucket.put(...segments, `public/${asset.storageKey}`);
    const purger = new FakePurger();
    purger.failRequests.add(2); // the directory's second request is refused
    const start = new Date();

    await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => start,
    });

    // The original (one URL) and the directory's first batch went out; the rest is owed.
    const purgedFirst = purger.purgedUrls.length;
    const owedAfterFailure = await owedFor(person);
    expect(purgedFirst).toBeGreaterThan(0);
    expect(purgedFirst + owedAfterFailure.length).toBe(251);
    expect(owedAfterFailure.length).toBeGreaterThan(0);
    for (const url of purger.purgedUrls) expect(owedAfterFailure).not.toContain(url);

    const later = new Date(start.getTime() + storageDeletionBackoffMs(1) + 1);
    await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => later,
    });

    // Every URL was purged exactly once across both attempts.
    expect([...purger.purgedUrls].sort()).toEqual(
      [`public/${asset.storageKey}`, ...segments].map(cdn).sort(),
    );
    expect(new Set(purger.purgedUrls).size).toBe(purger.purgedUrls.length);
    expect(await owedFor(person)).toEqual([]);
    expect(await countPendingStorageDeletions(person)).toBe(0);
  });

  it('survives a throttled purge (429) the same way: owed, backed off, converged', async () => {
    const { person, asset } = await deletedAccount();
    const bucket = new FakeBucket();
    bucket.put(`public/${asset.storageKey}`);
    const throttle: CdnUrlPurger = {
      enabled: true,
      purgeUrls: async () => {
        throw new PurgeError('Too many requests', 429);
      },
    };
    await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger: throttle });
    expect(await countPendingCdnPurges(person)).toBe(1);

    const purger = new FakePurger();
    await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => new Date(Date.now() + 10 * 60_000),
    });
    expect(purger.purgedUrls).toEqual([cdn(`public/${asset.storageKey}`)]);
    expect(await countPendingCdnPurges(person)).toBe(0);
  });

  it('is idempotent: a converged row is not claimed again, and re-arming it breaks nothing', async () => {
    const { person, asset } = await deletedAccount();
    const bucket = new FakeBucket();
    bucket.put(`public/${asset.storageKey}`);
    const purger = new FakePurger();

    await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });
    expect(purger.requests.length).toBe(1);

    const again = await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });
    expect(again.claimed).toBe(0);
    expect(purger.requests.length).toBe(1);

    // A re-recorded deletion (`armStorageTargets`) re-arms the row: the objects
    // are already gone, the purge repeats harmlessly, and it converges again.
    await getDb()
      .update(storageObjectDeletions)
      .set({
        completedAt: null,
        outcome: null,
        claimedAt: null,
        claimedBy: null,
        nextAttemptAt: new Date(0),
      })
      .where(eq(storageObjectDeletions.accountId, person));
    const rerun = await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });
    expect(rerun).toMatchObject({ claimed: 1, failed: 0, cdnUrlsPurged: 1 });
    expect(await owedFor(person)).toEqual([]);
    expect(await countPendingStorageDeletions(person)).toBe(0);
    for (const request of purger.requests)
      expect(request.length).toBeLessThanOrEqual(MAX_URLS_PER_REQUEST);
  });

  it('records owed URLs once however often the same key is listed', async () => {
    const { person, asset } = await deletedAccount();
    const bucket = new FakeBucket();
    bucket.put(`public/${asset.storageKey}`);
    const purger = new FakePurger();
    purger.failAlways = true;
    const start = new Date();
    await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => start,
    });
    // The object is gone; the retry records the original's URL again.
    bucket.put(`public/${asset.storageKey}`);
    await runStorageDeletionBatch({
      ownerId: 'test-worker',
      store: bucket,
      purger,
      now: () => new Date(start.getTime() + storageDeletionBackoffMs(1) + 1),
    });
    expect(await owedFor(person)).toEqual([cdn(`public/${asset.storageKey}`)]);
  });

  describe('bytes another live asset still uses are not purged', () => {
    it('retained_shared: the live copy keeps its URL, nothing is deleted or purged', async () => {
      const { person, asset } = await deletedAccount();
      const other = await createUser('sharer');
      await createAsset(other, {
        sha256: asset.sha256,
        storageKey: `public/${asset.storageKey}`,
        visibility: 'public',
      });
      const bucket = new FakeBucket();
      bucket.put(asset.storageKey, `public/${asset.storageKey}`);
      const purger = new FakePurger();

      const result = await runStorageDeletionBatch({
        ownerId: 'test-worker',
        store: bucket,
        purger,
      });

      expect(result).toMatchObject({ claimed: 1, retainedShared: 1, deleted: 0 });
      // The bare spelling nobody uses goes (never at the edge); the `public/`
      // object a live asset serves stays, so its URL is not purged.
      expect(bucket.objects.has(`public/${asset.storageKey}`)).toBe(true);
      expect(purger.requests).toEqual([]);
      expect(purger.purgedUrls).not.toContain(cdn(`public/${asset.storageKey}`));
      expect(await owedFor(person)).toEqual([]);
      expect((await rowsFor(person))[0]).toMatchObject({ outcome: 'retained_shared' });
    });

    it('a legacy public row kept at the bare key still serves the `public/` copy: not purged', async () => {
      const { asset } = await deletedAccount();
      const other = await createUser('legacy-public');
      await createAsset(other, {
        sha256: asset.sha256,
        storageKey: asset.storageKey,
        visibility: 'public',
      });
      const bucket = new FakeBucket();
      bucket.put(asset.storageKey, `public/${asset.storageKey}`);
      const purger = new FakePurger();

      await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });

      expect(bucket.objects.has(`public/${asset.storageKey}`)).toBe(true);
      expect(purger.requests).toEqual([]);
    });

    it("a PRIVATE row on the bare key does not keep the deleted owner's public copy: that URL IS purged", async () => {
      const { person, asset } = await deletedAccount();
      const other = await createUser('private-sharer');
      await createAsset(other, {
        sha256: asset.sha256,
        storageKey: asset.storageKey,
        visibility: 'private',
      });
      const bucket = new FakeBucket();
      bucket.put(asset.storageKey, `public/${asset.storageKey}`);
      const purger = new FakePurger();

      const result = await runStorageDeletionBatch({
        ownerId: 'test-worker',
        store: bucket,
        purger,
      });

      expect(result).toMatchObject({ retainedShared: 1, cdnUrlsPurged: 1 });
      // The private object stays; the public copy is gone and purged from the edge.
      expect([...bucket.objects]).toEqual([asset.storageKey]);
      expect(purger.purgedUrls).toEqual([cdn(`public/${asset.storageKey}`)]);
      expect(await owedFor(person)).toEqual([]);
    });
  });

  it('records and purges nothing while purging is unconfigured, and still deletes the objects', async () => {
    const { person, asset } = await deletedAccount();
    const bucket = new FakeBucket();
    bucket.put(`public/${asset.storageKey}`);
    const purger = new FakePurger();
    purger.enabled = false;

    const result = await runStorageDeletionBatch({ ownerId: 'test-worker', store: bucket, purger });

    expect(result).toMatchObject({ claimed: 1, deleted: 1, failed: 0, cdnUrlsPurged: 0 });
    expect(bucket.objects.size).toBe(0);
    expect(purger.requests).toEqual([]);
    expect(await owedFor(person)).toEqual([]);
    expect(await countPendingStorageDeletions(person)).toBe(0);
  });
});
