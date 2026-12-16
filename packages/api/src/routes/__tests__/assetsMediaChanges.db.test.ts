/**
 * `GET /assets/service/media-changes` over a real Postgres: a relying app learns
 * of each published rung of a video it uses, and of nothing else.
 */
jest.mock('../../server', () => ({ __esModule: true, emitSessionUpdate: jest.fn() }));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/auth', () => ({
  ...jest.requireActual('../../middleware/auth'),
  serviceAuthMiddleware: (
    req: { headers: Record<string, string>; serviceApp?: unknown },
    _res: unknown,
    next: () => void,
  ) => {
    req.serviceApp = { appId: req.headers['x-test-app'], authority: 'first_party' };
    next();
  },
}));
import express from 'express';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, fileMediaChanges, users } from '../../db/schema';
import {
  deleteVariantsByIds,
  insertFile,
  insertFileReference,
  upsertVariant,
  upsertVariantSet,
} from '../../services/fileRepository';
import assetsRouter from '../assets';
import { errorHandler } from '../../middleware/errorHandler';

const server = express().use(express.json()).use('/assets', assetsRouter).use(errorHandler);

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});

async function owner(): Promise<string> {
  const [row] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  return row.id;
}

async function application(): Promise<string> {
  const [row] = await getDb()
    .insert(applications)
    .values({ name: 'Relying app', ownerAccountId: await owner(), status: 'active' })
    .returning({ id: applications.id });
  return row.id;
}

async function video(): Promise<string> {
  const sha256 = randomBytes(32).toString('hex');
  const file = await insertFile({
    sha256,
    mime: 'video/mp4',
    ext: 'mp4',
    size: 1_000,
    status: 'active',
    visibility: 'public',
    storageKey: `public/content/${sha256}`,
    ownerUserId: await owner(),
  });
  return file.id;
}

function reference(fileId: string, applicationId: string) {
  return insertFileReference(fileId, { applicationId, entityType: 'post', entityId: fileId });
}

function publish(fileId: string, type: string) {
  return upsertVariantSet(fileId, [{ type, key: `public/${fileId}/${type}`, readyAt: new Date() }]);
}

/** Put a file's change in the past, outside the feed's overlap window. */
async function age(fileId: string, seconds: number): Promise<void> {
  await getDb()
    .update(fileMediaChanges)
    .set({ changedAt: sql`date_trunc('milliseconds', now() - make_interval(secs => ${seconds}))` })
    .where(eq(fileMediaChanges.fileId, fileId));
}

async function changes(applicationId: string, query: Record<string, string> = {}) {
  const response = await request(server)
    .get('/assets/service/media-changes')
    .set('x-test-app', applicationId)
    .query(query);
  expect(response.status).toBe(200);
  const data = response.body.data as {
    changes: { id: string }[];
    cursor: string;
    hasMore: boolean;
  };
  return { ...data, ids: data.changes.map((change) => change.id) };
}

it('lists a published ladder to the apps using the file, and again for a later rung', async () => {
  const [user, other] = [await application(), await application()];
  const fileId = await video();
  await reference(fileId, user);
  await publish(fileId, 'thumb');
  expect((await changes(user)).ids).toEqual([]);

  await publish(fileId, 'hls_master');
  await age(fileId, 3_600);
  const first = await changes(user);
  expect(first.ids).toEqual([fileId]);
  expect((await changes(other)).ids).toEqual([]);
  expect((await changes(user, { cursor: first.cursor })).ids).toEqual([]);

  await publish(fileId, 'hls_master');
  expect((await changes(user, { cursor: first.cursor })).ids).toEqual([fileId]);
});

it('lists a caption track written on its own, and its removal', async () => {
  const app = await application();
  const fileId = await video();
  await reference(fileId, app);
  const track = await upsertVariant(fileId, {
    type: 'captions_es',
    key: `public/${fileId}/captions_es`,
    readyAt: new Date(),
  });
  expect((await changes(app)).ids).toEqual([fileId]);

  await age(fileId, 3_600);
  const before = await changes(app);
  await deleteVariantsByIds(fileId, [track.id]);
  expect((await changes(app, { cursor: before.cursor })).ids).toEqual([fileId]);
});

it('lists a change published before the app first referenced the file', async () => {
  const app = await application();
  const fileId = await video();
  await publish(fileId, 'hls_master');
  await age(fileId, 3_600);
  const before = await changes(app);
  expect(before.ids).toEqual([]);

  await reference(fileId, app);
  expect((await changes(app, { cursor: before.cursor })).ids).toEqual([fileId]);
});

it('pages in the order of the changes', async () => {
  const app = await application();
  const files = [await video(), await video(), await video()];
  for (const [index, fileId] of files.entries()) {
    await reference(fileId, app);
    await publish(fileId, 'hls_master');
    await age(fileId, 3_600 - index);
  }

  const first = await changes(app, { limit: '2' });
  expect(first).toMatchObject({ ids: files.slice(0, 2), hasMore: true });
  const second = await changes(app, { limit: '2', cursor: first.cursor });
  expect(second).toMatchObject({ ids: files.slice(2), hasMore: false });
});

it('refuses a cursor it did not make', async () => {
  const response = await request(server)
    .get('/assets/service/media-changes')
    .set('x-test-app', await application())
    .query({ cursor: 'nonsense' });
  expect(response.status).toBe(400);
});
