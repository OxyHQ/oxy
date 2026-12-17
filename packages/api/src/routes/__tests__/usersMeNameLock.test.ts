/**
 * `PUT /users/me` on an account whose name is verified (`users.name_verified_at`,
 * OxyHQ/oxy#2602): a changed first/last name answers 400 with the stable code
 * `NAME_VERIFIED_LOCKED` and the field, an echo of the whole profile and a
 * displayName edit succeed, the owner reads `nameVerifiedAt`, and the PUBLIC profile
 * never carries it.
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
jest.mock('../../services/appProfileEvents.service', () => ({
  announceAppProfileOverrideChange: jest.fn().mockResolvedValue(undefined),
  announceDefaultProfileChange: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import usersRouter from '../users';

jest.setTimeout(60_000);

const VERIFIED_AT = new Date('2026-03-01T10:00:00.000Z');

let server: http.Server;

async function person(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [row] = await getDb()
    .insert(users)
    .values({ username: `nl${suffix}`, email: `nl-${suffix}@example.test`, ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function storedName(id: string) {
  const [row] = await getDb()
    .select({ first: users.nameFirst, last: users.nameLast, display: users.nameDisplay })
    .from(users)
    .where(eq(users.id, id));
  return row;
}

function request(
  method: 'GET' | 'PUT',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const address = server.address() as AddressInfo;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
          : {},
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
    if (payload) req.write(payload);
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

describe('PUT /users/me with a verified name', () => {
  it('answers 400 NAME_VERIFIED_LOCKED with the field for a changed name', async () => {
    const me = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      nameVerifiedAt: VERIFIED_AT,
    });
    currentUserId = me;

    const res = await request('PUT', '/users/me', { name: { first: 'Grace', last: 'Lovelace' } });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('NAME_VERIFIED_LOCKED');
    expect(JSON.stringify(res.body)).toContain('name.first');
    expect(await storedName(me)).toEqual({ first: 'Ada', last: 'Lovelace', display: null });
  });

  it('accepts the whole profile echoed back with a displayName edit, and returns nameVerifiedAt', async () => {
    const me = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      nameVerifiedAt: VERIFIED_AT,
    });
    currentUserId = me;

    const res = await request('PUT', '/users/me', {
      name: { first: 'Ada', last: 'Lovelace', displayName: 'Countess' },
      bio: 'Mathematician',
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ nameVerifiedAt: VERIFIED_AT.toISOString() });
    expect(await storedName(me)).toEqual({ first: 'Ada', last: 'Lovelace', display: 'Countess' });
  });

  it('lets an unverified account rename itself and reports nameVerifiedAt: null', async () => {
    const me = await person({ nameFirst: 'Ada', nameLast: 'Lovelace' });
    currentUserId = me;

    const res = await request('PUT', '/users/me', { name: { first: 'Grace', last: 'Hopper' } });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ nameVerifiedAt: null });
    expect(await storedName(me)).toEqual({ first: 'Grace', last: 'Hopper', display: null });
  });

  it('never puts nameVerifiedAt on the public profile of the account', async () => {
    const me = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      nameVerifiedAt: VERIFIED_AT,
    });
    currentUserId = undefined;

    const res = await request('GET', `/users/${me}`);

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('nameVerifiedAt');
    expect(JSON.stringify(res.body)).not.toContain(VERIFIED_AT.toISOString());
  });
});
