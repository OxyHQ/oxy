/**
 * `PUT /users/me` keeps editing the DEFAULT profile: `bio` is accepted, and for one
 * release `bio` and its deprecated mirror `description` are written together with the
 * same sanitised value (OxyHQ/oxy#2602). A write that changed a presentation field also
 * announces it, best-effort, to the applications that show the Oxy default.
 *
 * Real router, `userService` and Postgres; stubbed: the session middleware, the rate
 * limiter, the asset singleton and the events service.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { eq } from '@oxy.so/db/drizzle';

let currentUserId: string | undefined;

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    if (currentUserId) req.user = { id: currentUserId };
    next();
  },
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn().mockResolvedValue(undefined) },
  s3Service: {},
}));
const mockAnnounceDefault = jest.fn();
jest.mock('../../services/appProfileEvents.service', () => ({
  announceAppProfileOverrideChange: jest.fn(),
  announceDefaultProfileChange: (...args: unknown[]) => mockAnnounceDefault(...args),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import usersRouter from '../users';

jest.setTimeout(60_000);

let server: http.Server;

async function person(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [row] = await getDb()
    .insert(users)
    .values({ username: `bio${suffix}`, email: `bio-${suffix}@example.test`, ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function stored(id: string) {
  const [row] = await getDb()
    .select({ bio: users.bio, description: users.description })
    .from(users)
    .where(eq(users.id, id));
  return row;
}

function putMe(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const address = server.address() as AddressInfo;
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: '/users/me',
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : {} }),
        );
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/users', usersRouter);
  app.use(errorHandler);
  server = app.listen(0);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  mockAnnounceDefault.mockReset().mockResolvedValue(undefined);
});

describe('PUT /users/me: bio and its description mirror', () => {
  it('writes the same sanitised value to both when bio is sent', async () => {
    const me = await person();
    currentUserId = me;

    const res = await putMe({ bio: 'Hello <b>there</b>' });

    expect(res.status).toBe(200);
    expect(await stored(me)).toEqual({ bio: 'Hello there', description: 'Hello there' });
    expect(res.body.data).toMatchObject({ bio: 'Hello there', description: 'Hello there' });
  });

  it('writes both when only the deprecated description is sent', async () => {
    const me = await person();
    currentUserId = me;

    await putMe({ description: 'Old client' });

    expect(await stored(me)).toEqual({ bio: 'Old client', description: 'Old client' });
  });

  it('lets bio win when both are sent and differ', async () => {
    const me = await person();
    currentUserId = me;

    await putMe({ bio: 'New', description: 'Old' });

    expect(await stored(me)).toEqual({ bio: 'New', description: 'New' });
  });

  it('clears both with a blank value, and leaves both alone when neither is sent', async () => {
    const me = await person({ bio: 'Kept', description: 'Kept' });
    currentUserId = me;

    await putMe({ username: `bio${randomUUID().slice(0, 8)}` });
    expect(await stored(me)).toEqual({ bio: 'Kept', description: 'Kept' });

    await putMe({ bio: '   ' });
    expect(await stored(me)).toEqual({ bio: null, description: null });
  });
});

describe('PUT /users/me announces a change of the default presentation', () => {
  it('maps bio, description, avatar, name and linksMetadata to the fields they change', async () => {
    const me = await person();
    currentUserId = me;

    await putMe({ bio: 'x', name: { first: 'Ada' }, linksMetadata: [] });
    expect(mockAnnounceDefault).toHaveBeenCalledWith({
      userId: me,
      fields: expect.arrayContaining(['bio', 'displayName', 'links']),
    });
    expect(mockAnnounceDefault.mock.calls[0][0].fields).toHaveLength(3);

    mockAnnounceDefault.mockClear();
    await putMe({ description: 'y', avatar: '' });
    expect(mockAnnounceDefault.mock.calls[0][0].fields.sort()).toEqual(['avatar', 'bio']);
  });

  it('announces nothing for an edit that touches no presentation field, and never fails the edit', async () => {
    const me = await person();
    currentUserId = me;

    await putMe({ pronouns: 'they_them' });
    expect(mockAnnounceDefault).not.toHaveBeenCalled();

    mockAnnounceDefault.mockRejectedValue(new Error('redis down'));
    const res = await putMe({ bio: 'saved anyway' });
    expect(res.status).toBe(200);
    expect((await stored(me)).bio).toBe('saved anyway');
  });
});
