/**
 * Rendition lanes by origin, and requests already satisfied, against a REAL
 * Postgres.
 *
 * 2026-11-29: one `fresh` lane held 618,297 requests, its head 4.3 days old,
 * almost all of it media other servers' posts carried (the federation media
 * cache and durable federated media). A person's upload waited behind all of
 * it. So:
 *  - media of federated origin is requested in `bulk`; what a person uploads
 *    stays `fresh` (`renditionLaneFor`, used by `assetService`);
 *  - a claimed image whose whole ladder on-demand rendering already made AFTER
 *    the request is settled by the scheduler instead of taking a worker slot;
 *    one rendered before the request (a replaced or relocated file) is built.
 */

import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';

jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: {} }));
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = jest.fn(() => Promise.resolve());
  },
}));

import { IMAGE_VARIANTS } from '@oxy.so/utils/image';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { FEDERATION_MEDIA_CACHE_PURPOSE } from '../../constants/federationCache';
import { fileRenditionRequests, fileVariants, files, users } from '../../db/schema';
import {
  recordRenditionRequest,
  renditionLaneFor,
  satisfiedImageRequests,
} from '../../services/renditionRequests';
import { runAssetVariantSchedulerPass } from '../assetVariants.queue';

jest.setTimeout(60_000);

const LADDER = Object.keys(IMAGE_VARIANTS);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

async function insertFile(mime = 'image/png'): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const sha256 = randomBytes(32).toString('hex');
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 10,
      mime,
      ext: mime.split('/')[1] ?? 'bin',
      ownerUserId: owner.id,
      status: 'active',
      visibility: 'public',
      storageKey: `content/2026/11/${sha256.slice(0, 2)}/${sha256}`,
      originalName: 'x',
    })
    .returning({ id: files.id });
  return row.id;
}

async function readyVariants(fileId: string, types: readonly string[], readyAt: Date) {
  await getDb()
    .insert(fileVariants)
    .values(
      types.map((type) => ({
        fileId,
        type,
        key: `public/variants/2026/11/aa/${fileId}/${type}.webp`,
        width: 1,
        height: 1,
        size: 1,
        readyAt,
      })),
    );
}

async function request(fileId: string, requestedAt: Date) {
  await getDb()
    .insert(fileRenditionRequests)
    .values({ fileId, requestedAt, lane: 'fresh' })
    .onConflictDoUpdate({ target: fileRenditionRequests.fileId, set: { requestedAt } });
  return { fileId, requestedAt };
}

describe('renditionLaneFor', () => {
  it('sends media of federated origin to bulk and keeps what a person uploads fresh', () => {
    expect(renditionLaneFor({ purpose: FEDERATION_MEDIA_CACHE_PURPOSE, metadata: {} })).toBe(
      'bulk',
    );
    expect(renditionLaneFor({ purpose: 'user', metadata: { source: 'federation' } })).toBe('bulk');
    expect(
      renditionLaneFor({ purpose: 'user', metadata: { source: 'federation', role: 'avatar' } }),
    ).toBe('bulk');
    // An application's import by URL (Homiio listings, Clarity's crawl).
    expect(
      renditionLaneFor({
        purpose: 'user',
        metadata: { source: 'import', sourceHost: 'photos.example', serviceAppId: 'app' },
      }),
    ).toBe('bulk');
    // A person's own upload, including one made through an application.
    expect(renditionLaneFor({ purpose: 'user', metadata: undefined })).toBe('fresh');
    expect(renditionLaneFor({ purpose: 'user', metadata: { serviceAppId: 'app' } })).toBe('fresh');
    expect(
      renditionLaneFor({ purpose: 'user', metadata: { image: { width: 1, height: 1 } } }),
    ).toBe('fresh');
    expect(renditionLaneFor({ purpose: 'user', metadata: {} })).toBe('fresh');
    expect(renditionLaneFor({ purpose: 'user', metadata: { source: 'upload' } })).toBe('fresh');
  });
});

describe('recordRenditionRequest lanes', () => {
  it('defaults to fresh and records the lane it is given, also on a repeat request', async () => {
    const userFile = await insertFile();
    const federatedFile = await insertFile();
    await recordRenditionRequest(userFile, null);
    await recordRenditionRequest(federatedFile, null, undefined, 'bulk');
    const lanes = async () =>
      Object.fromEntries(
        (
          await getDb()
            .select({ fileId: fileRenditionRequests.fileId, lane: fileRenditionRequests.lane })
            .from(fileRenditionRequests)
            .where(inArray(fileRenditionRequests.fileId, [userFile, federatedFile]))
        ).map((row) => [row.fileId, row.lane]),
      );
    expect(await lanes()).toEqual({ [userFile]: 'fresh', [federatedFile]: 'bulk' });
    // A person re-requesting a file (a replaced upload) puts it back in fresh.
    await recordRenditionRequest(federatedFile, null);
    expect((await lanes())[federatedFile]).toBe('fresh');
  });
});

describe('satisfiedImageRequests', () => {
  it('is only an image whose whole ladder was made after its request', async () => {
    const requestedAt = new Date(Date.now() - 60_000);
    const after = new Date(requestedAt.getTime() + 1_000);
    const before = new Date(requestedAt.getTime() - 1_000);

    const complete = await insertFile();
    await readyVariants(complete, LADDER, after);
    const stale = await insertFile();
    await readyVariants(stale, LADDER, before);
    const partial = await insertFile();
    await readyVariants(partial, LADDER.slice(0, -1), after);
    const video = await insertFile('video/mp4');
    await readyVariants(video, LADDER, after);
    const none = await insertFile();

    const requests = await Promise.all(
      [complete, stale, partial, video, none].map((id) => request(id, requestedAt)),
    );
    expect([...(await satisfiedImageRequests(requests))]).toEqual([complete]);
    expect((await satisfiedImageRequests([])).size).toBe(0);
  });
});

describe('the scheduler pass', () => {
  it('settles a claimed, already-satisfied image request instead of queueing it', async () => {
    // Oldest of all, so the pass claims it whatever else the shared database holds.
    const requestedAt = new Date('2000-01-01T00:00:00.000Z');
    const satisfied = await insertFile();
    await readyVariants(satisfied, LADDER, new Date('2000-01-01T00:00:01.000Z'));
    const needed = await insertFile();
    await request(satisfied, requestedAt);
    await request(needed, new Date('2000-01-01T00:00:00.001Z'));

    const added: Array<{ data: { fileId: string } }> = [];
    const queue = {
      getJob: async (jobId: string) =>
        added.find((job) => (job as { opts?: { jobId?: string } }).opts?.jobId === jobId),
      getJobCounts: (...types: string[]) =>
        Promise.resolve(Object.fromEntries(types.map((type) => [type, 0]))),
      getJobs: () => Promise.resolve([]),
      addBulk: (jobs: typeof added) => {
        added.push(...jobs);
        return Promise.resolve();
      },
    };
    const pass = await runAssetVariantSchedulerPass(
      queue as unknown as Parameters<typeof runAssetVariantSchedulerPass>[0],
    );

    expect(pass.satisfied).toBeGreaterThanOrEqual(1);
    expect(added.map((job) => job.data.fileId)).not.toContain(satisfied);
    expect(added.map((job) => job.data.fileId)).toContain(needed);
    const left = await getDb()
      .select({ fileId: fileRenditionRequests.fileId })
      .from(fileRenditionRequests)
      .where(eq(fileRenditionRequests.fileId, satisfied));
    expect(left).toEqual([]);
  });
});
