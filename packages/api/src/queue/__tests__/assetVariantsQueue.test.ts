/**
 * The rendition worker and producer against a REAL Postgres queue. The encoding
 * itself and the storage behind it are faked; claims, retries and hand-backs are
 * real rows.
 *
 * What a green build cannot tell you, asserted here:
 *  - a running encode never delays a picture (separate slots);
 *  - a job that keeps failing is given up on, not looped;
 *  - a stopping worker hands an encode back at once, without spending an
 *    attempt, and lets quick jobs finish;
 *  - a large encode protects its task from scale-in, and lets it go after.
 */

import { randomBytes } from 'node:crypto';
import { inArray, sql } from '@oxy.so/db/drizzle';

/** Per file: what the fake pipeline does with it. Absent: succeeds at once. */
const mockBehaviour = new Map<string, () => Promise<void>>();
const mockGenerateVariants = jest.fn(async (fileId: string) => {
  await mockBehaviour.get(fileId)?.();
});
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = (fileId: string) => mockGenerateVariants(fileId);
  },
}));
jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: {} }));
const mockProtection = jest.fn(async (_enabled: boolean) => true);
jest.mock('../../services/taskProtection', () => ({
  setTaskProtection: (enabled: boolean) => mockProtection(enabled),
  TASK_PROTECTION_MINUTES: 2_880,
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileRenditionRequests, files, users } from '../../db/schema';
import { recordRenditionRequest } from '../../services/renditionRequests';
import {
  CLAIM_MS,
  enqueueAssetVariantGeneration,
  MAX_ATTEMPTS,
  MAX_WORKERS,
  PROTECTED_ENCODE_MIN_BYTES,
  startAssetVariantProducer,
  startAssetVariantWorker,
  stopAssetVariantProducer,
  stopAssetVariantWorker,
  wantedWorkers,
} from '../assetVariants.queue';

jest.setTimeout(60_000);

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(async () => {
  await getDb().delete(fileRenditionRequests);
  mockBehaviour.clear();
  mockGenerateVariants.mockClear();
  mockProtection.mockClear();
});
afterEach(async () => {
  await stopAssetVariantWorker(0);
  await stopAssetVariantProducer();
  await getDb().delete(fileRenditionRequests);
});

async function file({ mime = 'image/png', size = 10 } = {}): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const sha256 = randomBytes(32).toString('hex');
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size,
      mime,
      ext: mime.split('/')[1],
      ownerUserId: owner.id,
      status: 'active',
      storageKey: `content/2026/12/${sha256.slice(0, 2)}/${sha256}`,
      originalName: 'x',
    })
    .returning({ id: files.id });
  return row.id;
}

async function rowOf(id: string) {
  const [row] = await getDb()
    .select()
    .from(fileRenditionRequests)
    .where(inArray(fileRenditionRequests.fileId, [id]));
  return row;
}

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A job that runs until the case finishes it. */
function held(fileId: string): { started: () => boolean; finish: () => void } {
  let finish = () => {};
  let started = false;
  mockBehaviour.set(fileId, () => {
    started = true;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  return { started: () => started, finish: () => finish() };
}

describe('the worker', () => {
  it('builds what is queued and removes the request', async () => {
    const ids = await Promise.all(Array.from({ length: 20 }, () => file()));
    for (const id of ids) await recordRenditionRequest(id, { lane: 'bulk' });

    await startAssetVariantWorker();

    await until(async () => (await Promise.all(ids.map(rowOf))).every((row) => !row));
    expect(mockGenerateVariants.mock.calls.map(([id]) => id).sort()).toEqual([...ids].sort());
  });

  it('builds pictures while an encode runs', async () => {
    const film = await file({ mime: 'video/webm' });
    const encode = held(film);
    await recordRenditionRequest(film, { heavy: true });
    await startAssetVariantWorker();
    await until(encode.started);

    const picture = await file();
    await recordRenditionRequest(picture);

    await until(async () => !(await rowOf(picture)));
    expect(await rowOf(film)).toBeDefined();
    encode.finish();
    await until(async () => !(await rowOf(film)));
  });

  it('moves an encode it meets in a light slot to the encoder slot', async () => {
    const film = await file({ mime: 'video/webm' });
    // Queued by a writer that did not say it is heavy.
    await recordRenditionRequest(film);
    const encode = held(film);

    await startAssetVariantWorker();

    await until(encode.started);
    expect(await rowOf(film)).toMatchObject({ heavy: true, attempts: 1 });
    encode.finish();
    await until(async () => !(await rowOf(film)));
  });

  it('delays a failed job and gives up after its last attempt', async () => {
    const id = await file();
    mockBehaviour.set(id, () => Promise.reject(new Error('boom')));
    await recordRenditionRequest(id);
    await startAssetVariantWorker();

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      // Due again after the backoff, which is shorter than a claim.
      await until(async () => {
        const row = await rowOf(id);
        const wait = (row?.enqueuedUntil?.getTime() ?? 0) - Date.now();
        return row?.attempts === attempt && wait > 0 && wait < CLAIM_MS - 20_000;
      });
      // Its backoff passes.
      await getDb()
        .update(fileRenditionRequests)
        .set({ enqueuedUntil: sql`now() - interval '1 second'` });
    }

    await until(async () => !(await rowOf(id)));
    expect(mockGenerateVariants).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('does not run work that never ended on any earlier claim', async () => {
    const id = await file();
    await recordRenditionRequest(id);
    await getDb().update(fileRenditionRequests).set({ attempts: MAX_ATTEMPTS });

    await startAssetVariantWorker();

    await until(async () => !(await rowOf(id)));
    expect(mockGenerateVariants).not.toHaveBeenCalled();
  });

  it('protects its task during a large encode and releases it after', async () => {
    const film = await file({ mime: 'video/webm', size: PROTECTED_ENCODE_MIN_BYTES });
    const encode = held(film);
    await recordRenditionRequest(film, { heavy: true });
    await startAssetVariantWorker();

    await until(encode.started);
    expect(mockProtection.mock.calls).toEqual([[true]]);
    encode.finish();
    await until(() => mockProtection.mock.calls.length === 2);
    expect(mockProtection.mock.calls[1]).toEqual([false]);
  });

  it('on stop, hands an encode back and lets a quick job finish', async () => {
    const film = await file({ mime: 'video/webm' });
    const picture = await file();
    const encode = held(film);
    const resize = held(picture);
    await recordRenditionRequest(film, { heavy: true });
    await recordRenditionRequest(picture);
    await startAssetVariantWorker();
    await until(() => encode.started() && resize.started());

    const stopped = stopAssetVariantWorker(10_000);
    await until(async () => (await rowOf(film)).enqueuedUntil === null);
    resize.finish();
    await stopped;

    expect(await rowOf(film)).toMatchObject({ attempts: 0, enqueuedUntil: null });
    expect(await rowOf(picture)).toBeUndefined();
    // The encode's process dies with the task; if it did end first it writes nothing.
    encode.finish();
  });
});

describe('the producer', () => {
  it('in production writes the request with its lane and weight', async () => {
    const id = await file({ mime: 'video/webm' });
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await startAssetVariantProducer();
    } finally {
      process.env.NODE_ENV = env;
    }

    enqueueAssetVariantGeneration(id, { lane: 'fresh', heavy: true });

    await until(async () => Boolean(await rowOf(id)));
    expect(await rowOf(id)).toMatchObject({ lane: 'fresh', heavy: true });
    expect(mockGenerateVariants).not.toHaveBeenCalled();
  });
});

describe('wantedWorkers', () => {
  it('follows the light backlog, adds a spare beside encodes, and stays in range', () => {
    expect(wantedWorkers({ light: 0, heavy: 0 })).toBe(1);
    expect(wantedWorkers({ light: 2_500, heavy: 0 })).toBe(3);
    expect(wantedWorkers({ light: 0, heavy: 2 })).toBe(3);
    expect(wantedWorkers({ light: 1_600_000, heavy: 400 })).toBe(MAX_WORKERS);
  });
});
