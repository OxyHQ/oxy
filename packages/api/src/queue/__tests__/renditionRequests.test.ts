/**
 * The rendition queue against a REAL Postgres: `file_rendition_requests` as the
 * thing workers claim from directly.
 *
 *  - claims are exclusive, lane by lane and oldest first, split by weight;
 *  - a claim runs out unless it is renewed, so a killed worker's job is claimed
 *    again;
 *  - settling, retrying and handing back only touch the request the claim
 *    carried: one made while it ran stays, due at once.
 *
 * The test database is shared with other files in this worker, so every case
 * starts from an empty request table.
 */

import { randomBytes } from 'node:crypto';
import { inArray, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileRenditionRequests, files, users } from '../../db/schema';
import {
  claimRenditionRequests,
  extendRenditionClaims,
  oldestRenditionRequestAt,
  recordRenditionRequest,
  releaseRenditionClaim,
  renditionBacklog,
  retryRenditionRequest,
  settleRenditionRequest,
} from '../../services/renditionRequests';

jest.setTimeout(60_000);

const LEASE_MS = 60_000;
const light = (limit: number) => claimRenditionRequests({ heavy: false, limit, leaseMs: LEASE_MS });
const heavy = (limit: number) => claimRenditionRequests({ heavy: true, limit, leaseMs: LEASE_MS });

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(async () => {
  await getDb().delete(fileRenditionRequests);
});
afterEach(async () => {
  await getDb().delete(fileRenditionRequests);
});

async function fileIds(count: number): Promise<string[]> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const rows = await getDb()
    .insert(files)
    .values(
      Array.from({ length: count }, () => {
        const sha256 = randomBytes(32).toString('hex');
        return {
          sha256,
          size: 10,
          mime: 'image/png',
          ext: 'png',
          ownerUserId: owner.id,
          status: 'active' as const,
          storageKey: `content/2026/10/${sha256.slice(0, 2)}/${sha256}.png`,
          originalName: 'x.png',
        };
      }),
    )
    .returning({ id: files.id });
  return rows.map((row) => row.id);
}

async function rowOf(id: string) {
  const [row] = await getDb()
    .select()
    .from(fileRenditionRequests)
    .where(inArray(fileRenditionRequests.fileId, [id]));
  return row;
}

/** Request `ids` in that order, each a millisecond after the previous. */
async function requestInOrder(
  ids: readonly string[],
  lane: 'fresh' | 'repair' | 'bulk' = 'fresh',
  base = Date.now() - 60_000,
): Promise<void> {
  await getDb()
    .insert(fileRenditionRequests)
    .values(ids.map((fileId, i) => ({ fileId, requestedAt: new Date(base + i), lane })));
}

describe('claiming', () => {
  it('takes fresh before repair before bulk, oldest first, up to the limit', async () => {
    const [bulk, repair, older, newer] = await fileIds(4);
    await requestInOrder([bulk], 'bulk', Date.now() - 600_000);
    await requestInOrder([repair], 'repair', Date.now() - 300_000);
    await requestInOrder([older, newer], 'fresh');

    expect((await light(3)).map((claim) => claim.fileId)).toEqual([older, newer, repair]);
    expect((await light(3)).map((claim) => claim.fileId)).toEqual([bulk]);
    expect(await light(3)).toEqual([]);
  });

  it('never gives one request to two claimers', async () => {
    const ids = await fileIds(40);
    await requestInOrder(ids, 'bulk');

    const claims = (await Promise.all(Array.from({ length: 8 }, () => light(8)))).flat();

    expect(claims.map((claim) => claim.fileId).sort()).toEqual([...ids].sort());
  });

  it('keeps encodes for the encoder slots', async () => {
    const [picture, film] = await fileIds(2);
    await recordRenditionRequest(picture);
    await recordRenditionRequest(film, { heavy: true });

    expect((await light(10)).map((claim) => claim.fileId)).toEqual([picture]);
    expect((await heavy(10)).map((claim) => claim.fileId)).toEqual([film]);
    expect(await renditionBacklog()).toEqual({ light: 1, heavy: 1 });
  });

  it('gives a claim back to the queue once it runs out, counting the attempts', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [first] = await light(1);
    expect(first.attempts).toBe(1);
    expect(await light(1)).toEqual([]);

    // The worker was killed: nothing renews the claim.
    await getDb()
      .update(fileRenditionRequests)
      .set({ enqueuedUntil: sql`now() - interval '1 second'` });

    expect((await light(1))[0]).toMatchObject({ fileId: id, attempts: 2 });
  });

  it('does not count claimed work as waiting', async () => {
    const [running, waiting] = await fileIds(2);
    await requestInOrder([running, waiting]);
    expect(await light(1)).toHaveLength(1);

    expect(await oldestRenditionRequestAt()).toEqual((await rowOf(waiting)).requestedAt);
  });

  it('renews a claim that is still running', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [claim] = await light(1);
    await getDb()
      .update(fileRenditionRequests)
      .set({ enqueuedUntil: sql`now() - interval '1 second'` });

    await extendRenditionClaims([claim], LEASE_MS);

    expect(await light(1)).toEqual([]);
  });
});

describe('ending a claim', () => {
  it('settles the request it carried', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [claim] = await light(1);

    await settleRenditionRequest(claim);

    expect(await rowOf(id)).toBeUndefined();
  });

  it('leaves a request made while it ran, unclaimed until then and due after', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [claim] = await light(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await recordRenditionRequest(id);
    // Two workers never build one file at once.
    expect(await light(1)).toEqual([]);

    await settleRenditionRequest(claim);

    const [next] = await light(1);
    expect(next).toMatchObject({ fileId: id, attempts: 1 });
    expect(next.requestedAt.getTime()).toBeGreaterThan(claim.requestedAt.getTime());
  });

  it('delays a retry', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [claim] = await light(1);

    await retryRenditionRequest(claim, 60_000);

    expect(await light(1)).toEqual([]);
    expect((await rowOf(id)).enqueuedUntil?.getTime()).toBeGreaterThan(Date.now() + 30_000);
  });

  it('a hand-back costs no attempt and can move the work to the encoder slots', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    const [claim] = await light(1);

    await releaseRenditionClaim(claim, { heavy: true });

    expect(await rowOf(id)).toMatchObject({ heavy: true, attempts: 0, enqueuedUntil: null });
  });

  it('is removed with its file', async () => {
    const [id] = await fileIds(1);
    await recordRenditionRequest(id);
    await getDb()
      .delete(files)
      .where(inArray(files.id, [id]));
    expect(await rowOf(id)).toBeUndefined();
  });
});
