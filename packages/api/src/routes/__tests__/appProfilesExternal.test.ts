/**
 * The EXTERNAL service-credential lane of `/app-profiles/self/users/:userId`: a third
 * party's backend authenticates as its application with the scopes its credential holds.
 * It may read with `profile:read`; it can never write (only the person, or Oxy's own
 * delegation, edits a profile). The principal is injected where the credential lane
 * would put it, so this pins the route's decision, not the credential verification.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';

let principal: Record<string, unknown> | undefined;
jest.mock('../../middleware/userOrServiceAuth', () => ({
  userOrServiceAuthMiddleware: (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
    req.serviceApp = principal;
    next();
  },
}));
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/appProfileEvents.service', () => ({
  announceAppProfileOverrideChange: jest.fn(),
  announceDefaultProfileChange: jest.fn(),
}));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn() },
  s3Service: {},
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, appProfileSurfaces, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import { appAppProfilesRouter } from '../appProfiles';

const app = express();
app.use(express.json());
app.use('/app-profiles', appAppProfilesRouter);
app.use(errorHandler);

let appId: string;
let userId: string;

beforeAll(async () => {
  await connectPostgres();
  const [owner] = await getDb()
    .insert(users)
    .values({ username: `ext${randomUUID().slice(0, 8)}` })
    .returning({ id: users.id });
  userId = owner.id;
  const [row] = await getDb()
    .insert(applications)
    .values({ name: `External ${randomUUID()}`, ownerAccountId: owner.id, type: 'third_party' })
    .returning({ id: applications.id });
  appId = row.id;
  await getDb().insert(appProfileSurfaces).values({ applicationId: appId, supportsBio: true });
});
afterAll(closePostgres);

const url = () => `/app-profiles/self/users/${userId}`;

it('reads with profile:read, and not without it', async () => {
  principal = { authority: 'external', appId, credentialId: 'c1', scopes: ['profile:read'] };
  const read = await request(app).get(url());
  expect(read.status).toBe(200);
  expect(read.body.supports.bio).toBe(true);

  principal = { authority: 'external', appId, credentialId: 'c1', scopes: ['user:read'] };
  const refused = await request(app).get(url());
  expect(refused.status).toBe(403);
  expect(refused.body.message).toContain('profile:read');
});

it('can never write: not even with every profile scope', async () => {
  principal = {
    authority: 'external',
    appId,
    credentialId: 'c1',
    scopes: ['profile:read', 'profile:bio:write'],
  };
  const res = await request(app)
    .patch(url())
    .set('X-Oxy-User-Id', userId)
    .send({ bio: { source: 'app', value: 'x' } });
  expect(res.status).toBe(403);
});
