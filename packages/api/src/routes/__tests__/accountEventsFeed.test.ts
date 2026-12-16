/**
 * `GET /account-events` — the `types` filter of the pull feed (OxyHQ/oxy#2602).
 *
 * The default stays `account.deleted` only, so an application deployed before
 * `profile.updated` existed (its verifier throws on an unknown event) never reads
 * one it cannot parse; `types=profile.updated` opts in, and an application sees
 * only the events addressed to it. The real router over real Postgres; only the
 * service-token middleware (which sets the verified application id) and the rate
 * limiter are stubbed.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { inArray } from '@oxy.so/db/drizzle';

let callingApplication = '';

jest.mock('../../middleware/auth', () => ({
  serviceAuthMiddleware: (
    req: { serviceApp?: { appId: string } },
    _res: unknown,
    next: () => void,
  ) => {
    req.serviceApp = { appId: callingApplication };
    next();
  },
}));

jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import accountEventsRouter from '../accountEvents';
import { errorHandler } from '../../middleware/errorHandler';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { accountEvents } from '../../db/schema/accountEvents';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import {
  recordAccountDeletedEvent,
  recordProfileUpdatedEvents,
} from '../../services/accountEvents.service';

jest.setTimeout(60_000);

const signingKey = generateKeyPairSync('ed25519');
const savedEnv = { ...process.env };
let server: http.Server;

beforeAll(async () => {
  process.env.SERVICE_TOKEN_SIGNING_KEY_ID = 'account-events-feed-test';
  process.env.SERVICE_TOKEN_PRIVATE_KEY = signingKey.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  delete process.env.SERVICE_TOKEN_PUBLIC_JWKS;
  await connectPostgres();
  const app = express();
  app.use('/account-events', accountEventsRouter);
  app.use(errorHandler);
  server = await new Promise<http.Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.env = savedEnv;
  await closePostgres();
});

interface FeedBody {
  data?: { events: Array<{ eventId: string; type: string; fields?: string[] }> };
}

function get(query: string): Promise<{ status: number; body: FeedBody }> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: address.port, path: `/account-events${query}` }, (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: raw ? (JSON.parse(raw) as FeedBody) : {} }),
        );
      })
      .on('error', reject);
  });
}

/** The one element of a result the test just produced; a missing one fails the test loudly. */
function only<T>(items: readonly T[]): T {
  const [item] = items;
  if (item === undefined) throw new Error('expected one result');
  return item;
}

function eventsOf(response: { body: FeedBody }): NonNullable<FeedBody['data']>['events'] {
  if (!response.body.data) throw new Error('feed response has no data');
  return response.body.data.events;
}

async function seedWorld() {
  const suffix = randomUUID().slice(0, 8);
  const [owner] = await getDb()
    .insert(users)
    .values({ username: `feed-owner-${suffix}`, email: `feed-owner-${suffix}@example.test` })
    .returning({ id: users.id });
  const apps = await getDb()
    .insert(applications)
    .values([
      { name: `Feed A ${suffix}`, ownerAccountId: owner.id, type: 'first_party' },
      { name: `Feed B ${suffix}`, ownerAccountId: owner.id, type: 'third_party' },
    ])
    .returning({ id: applications.id });
  const [appA, appB] = apps.map((app) => app.id) as [string, string];
  const deleted = await getDb().transaction((tx) =>
    recordAccountDeletedEvent(tx, { userId: `gone-${suffix}`, username: 'gone', retained: false }),
  );
  const forA = only(
    await recordProfileUpdatedEvents(getDb(), {
      userId: `person-${suffix}`,
      targets: [{ applicationId: appA, fields: ['bio'] }],
    }),
  );
  const forB = only(
    await recordProfileUpdatedEvents(getDb(), {
      userId: `person-${suffix}`,
      targets: [{ applicationId: appB, fields: ['avatar'] }],
    }),
  );
  // The feed holds back events younger than its settle window.
  await getDb()
    .update(accountEvents)
    .set({ createdAt: new Date(Date.now() - 120_000) })
    .where(inArray(accountEvents.id, [deleted.eventId, forA.eventId, forB.eventId]));
  return { appA, appB, deletedId: deleted.eventId, forA: forA.eventId, forB: forB.eventId };
}

describe('GET /account-events types', () => {
  it('defaults to account.deleted only, so deployed consumers never see profile.updated', async () => {
    const world = await seedWorld();
    callingApplication = world.appA;

    const response = await get('');
    const { status } = response;

    expect(status).toBe(200);
    const ids = eventsOf(response).map((event) => event.eventId);
    expect(ids).toContain(world.deletedId);
    expect(ids).not.toContain(world.forA);
    expect(eventsOf(response).every((event) => event.type === 'account.deleted')).toBe(true);
  });

  it('serves profile.updated to the application it is addressed to, and to no other', async () => {
    const world = await seedWorld();

    callingApplication = world.appA;
    const a = await get('?types=profile.updated');
    expect(a.status).toBe(200);
    expect(eventsOf(a).map((event) => event.eventId)).toEqual([world.forA]);
    expect(only(eventsOf(a))).toMatchObject({ type: 'profile.updated', fields: ['bio'] });

    callingApplication = world.appB;
    const b = await get('?types=profile.updated');
    expect(eventsOf(b).map((event) => event.eventId)).toEqual([world.forB]);
    expect(only(eventsOf(b))).toMatchObject({ fields: ['avatar'] });
  });

  it('serves both types, oldest first, when both are asked for', async () => {
    const world = await seedWorld();
    callingApplication = world.appA;

    const response = await get('?types=account.deleted,profile.updated');

    const ids = eventsOf(response).map((event) => event.eventId);
    expect(ids).toEqual(expect.arrayContaining([world.deletedId, world.forA]));
    expect(ids).not.toContain(world.forB);
    expect(ids).toEqual([...ids].sort());
  });

  it('refuses an unknown type', async () => {
    callingApplication = randomUUID();
    expect((await get('?types=profile.updated,account.created')).status).toBe(400);
    expect((await get('?types=')).status).toBe(400);
  });
});
