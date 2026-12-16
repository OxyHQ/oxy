/**
 * `/users/me/app-profiles`: the account holder's view of the profile each application
 * shows (OxyHQ/oxy#2602), through the real router and service against a REAL Postgres.
 *
 * Stubbed: the session middleware (the signed-in account is chosen per test), the rate
 * limiter, the asset singleton's best-effort `ensureOwnedAssetPublic` and the events
 * service (its own suite covers it; here only that it is called, and never fails a write).
 */

import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { and, eq, ne, sql } from '@oxy.so/db/drizzle';

let currentUserId: string | undefined;

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: { user?: { id: string } },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void,
  ) => {
    if (!currentUserId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = { id: currentUserId };
    next();
  },
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const mockEnsurePublic = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: (...args: unknown[]) => mockEnsurePublic(...args) },
  s3Service: {},
}));
const mockAnnounce = jest.fn();
jest.mock('../../services/appProfileEvents.service', () => ({
  announceAppProfileOverrideChange: (...args: unknown[]) => mockAnnounce(...args),
  announceDefaultProfileChange: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, fileReferences, files, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import {
  ALLO_APPLICATION_ID,
  MENTION_APPLICATION_ID,
} from '../../scripts/seedOxyApplicationsSpecs';
import {
  APP_PROFILE_AVATAR_ENTITY_TYPE,
  appProfileAvatarEntityId,
  findStoredOverride,
} from '../../services/appProfiles.service';
import { ensureAppProfileSurfaces } from '../../services/appProfileSurfaces.service';
import { PROFILE_AVATAR_ENTITY_TYPE } from '../../services/profileMediaReferences.service';
import { ownerAppProfilesRouter } from '../appProfiles';

jest.setTimeout(60_000);

const app = express();
app.use(express.json());
app.use('/users/me/app-profiles', ownerAppProfilesRouter);
app.use(errorHandler);

let accountsAppId: string;
let plainAppId: string;

async function person(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [row] = await getDb()
    .insert(users)
    .values({ username: `owner${suffix}`, email: `owner-${suffix}@example.test`, ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function photo(
  ownerUserId: string,
  status: 'active' | 'deleted' = 'active',
): Promise<string> {
  const sha256 = randomBytes(32).toString('hex');
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 10,
      mime: 'image/jpeg',
      ext: 'jpg',
      ownerUserId,
      status,
      visibility: 'public',
      storageKey: `public/content/2026/10/${sha256.slice(0, 2)}/${sha256}.jpg`,
    })
    .returning({ id: files.id });
  return row.id;
}

async function appReferences(userId: string, applicationId: string) {
  return getDb()
    .select({ fileId: fileReferences.fileId, createdByUserId: fileReferences.createdByUserId })
    .from(fileReferences)
    .where(
      and(
        eq(fileReferences.applicationId, accountsAppId),
        eq(fileReferences.entityType, APP_PROFILE_AVATAR_ENTITY_TYPE),
        eq(fileReferences.entityId, appProfileAvatarEntityId(userId, applicationId)),
      ),
    );
}

beforeAll(async () => {
  await connectPostgres();
  const ownerId = await person();
  await getDb()
    .update(applications)
    .set({ status: 'suspended' })
    .where(and(eq(applications.name, 'Oxy Accounts'), ne(applications.type, 'third_party')));
  const [accounts] = await getDb()
    .insert(applications)
    .values({ name: 'Oxy Accounts', ownerAccountId: ownerId, type: 'first_party' })
    .returning({ id: applications.id });
  accountsAppId = accounts.id;
  await getDb()
    .insert(applications)
    .values([
      { id: MENTION_APPLICATION_ID, name: 'Mention', ownerAccountId: ownerId, type: 'first_party' },
      { id: ALLO_APPLICATION_ID, name: 'Allo', ownerAccountId: ownerId, type: 'first_party' },
    ])
    .onConflictDoUpdate({
      target: applications.id,
      // A row another suite left on this worker's database keeps its id but not its name or status.
      set: { name: sql`excluded.name`, status: 'active', type: 'first_party' },
    });
  const [plain] = await getDb()
    .insert(applications)
    .values({ name: `Plain ${randomUUID()}`, ownerAccountId: ownerId, type: 'first_party' })
    .returning({ id: applications.id });
  plainAppId = plain.id;
  await ensureAppProfileSurfaces();
});

afterAll(closePostgres);

beforeEach(() => {
  currentUserId = undefined;
  mockAnnounce.mockReset().mockResolvedValue(undefined);
  mockEnsurePublic.mockClear();
});

const url = (appId = '') => `/users/me/app-profiles${appId ? `/${appId}` : ''}`;

describe('GET /users/me/app-profiles', () => {
  it('lists only applications whose surface supports a field, with the Oxy defaults and no override', async () => {
    currentUserId = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      nameDisplay: 'Ada L.',
      bio: 'Default bio',
    });

    const res = await request(app).get(url());

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const ids = res.body.profiles.map((profile: { appId: string }) => profile.appId);
    expect(ids).toContain(MENTION_APPLICATION_ID);
    expect(ids).toContain(ALLO_APPLICATION_ID);
    expect(ids).not.toContain(plainAppId);
    const mention = res.body.profiles.find(
      (profile: { appId: string }) => profile.appId === MENTION_APPLICATION_ID,
    );
    expect(mention).toMatchObject({
      name: 'Mention',
      supports: { displayName: true, avatar: true, bio: true, links: true },
      defaults: { displayName: 'Ada L.', bio: 'Default bio' },
      source: { displayName: 'oxy', avatar: 'oxy', bio: 'oxy', links: 'oxy' },
      effective: { displayName: 'Ada L.', bio: 'Default bio' },
      linkToOtherProfiles: false,
      version: 0,
    });
    const allo = res.body.profiles.find(
      (profile: { appId: string }) => profile.appId === ALLO_APPLICATION_ID,
    );
    expect(allo.supports).toMatchObject({
      displayName: false,
      avatar: false,
      bio: true,
      links: false,
    });
    // The legal name is never a field of any output.
    expect(JSON.stringify(res.body)).not.toContain('Lovelace');
    expect(JSON.stringify(res.body)).not.toMatch(/nameFirst|nameLast/);
  });

  it('is refused without a session, with no-store on the refusal too', async () => {
    const res = await request(app).get(url());
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('PATCH /users/me/app-profiles/:appId', () => {
  it('sets an override, shows it as effective, bumps the version and announces the change', async () => {
    const userId = await person({ nameDisplay: 'Ada', bio: 'Default bio' });
    currentUserId = userId;

    const res = await request(app)
      .patch(url(MENTION_APPLICATION_ID))
      .send({
        displayName: { source: 'app', value: '  Countess   of Lovelace ' },
        bio: { source: 'app', value: 'Mention <b>bio</b>' },
        links: {
          source: 'app',
          value: [
            { url: 'https://example.com/a', title: 'A' },
            { url: 'https://example.com/a' },
            { url: 'https://example.org' },
          ],
        },
      });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      appId: MENTION_APPLICATION_ID,
      version: 1,
      source: { displayName: 'app', bio: 'app', links: 'app', avatar: 'oxy' },
      defaults: { displayName: 'Ada', bio: 'Default bio' },
      effective: {
        displayName: 'Countess of Lovelace',
        bio: 'Mention bio',
        links: [
          { url: 'https://example.com/a', title: 'A' },
          { url: 'https://example.org', title: '' },
        ],
      },
    });
    expect(mockAnnounce).toHaveBeenCalledWith({
      userId,
      applicationId: MENTION_APPLICATION_ID,
      fields: ['displayName', 'bio', 'links'],
    });

    // The same row, read back through the list.
    const list = await request(app).get(url());
    const mention = list.body.profiles.find(
      (profile: { appId: string }) => profile.appId === MENTION_APPLICATION_ID,
    );
    expect(mention.version).toBe(1);
    expect(mention.override.displayName).toBe('Countess of Lovelace');
  });

  it('returns a field to the Oxy default with {source:"oxy"} and stores no value', async () => {
    const userId = await person({ nameDisplay: 'Ada' });
    currentUserId = userId;
    await request(app)
      .patch(url(MENTION_APPLICATION_ID))
      .send({ displayName: { source: 'app', value: 'Nickname' } });

    const res = await request(app)
      .patch(url(MENTION_APPLICATION_ID))
      .send({ displayName: { source: 'oxy' } });

    expect(res.status).toBe(200);
    expect(res.body.version).toBe(2);
    expect(res.body.source.displayName).toBe('oxy');
    expect(res.body.effective.displayName).toBe('Ada');
    expect((await findStoredOverride(userId, MENTION_APPLICATION_ID))?.displayName).toBeNull();
  });

  it('stores a blank value as an override that still shows the Oxy default', async () => {
    const userId = await person({ nameDisplay: 'Ada' });
    currentUserId = userId;

    const res = await request(app)
      .patch(url(MENTION_APPLICATION_ID))
      .send({ displayName: { source: 'app', value: '   ' } });

    expect(res.status).toBe(200);
    expect(res.body.source.displayName).toBe('app');
    expect(res.body.effective.displayName).toBe('Ada');
  });

  describe('optimistic concurrency', () => {
    it('If-Match 0 creates the row, then a stale version is a 409 that changes nothing', async () => {
      const userId = await person();
      currentUserId = userId;

      const created = await request(app)
        .patch(url(ALLO_APPLICATION_ID))
        .set('If-Match', '0')
        .send({ bio: { source: 'app', value: 'one' } });
      expect(created.status).toBe(200);
      expect(created.body.version).toBe(1);

      const stale = await request(app)
        .patch(url(ALLO_APPLICATION_ID))
        .set('If-Match', '0')
        .send({ bio: { source: 'app', value: 'two' } });
      expect(stale.status).toBe(409);
      expect(stale.body.error).toBe('APP_PROFILE_VERSION_CONFLICT');
      expect(stale.body.code).toBe('APP_PROFILE_VERSION_CONFLICT');
      expect(stale.headers['cache-control']).toBe('no-store');

      const quoted = await request(app)
        .patch(url(ALLO_APPLICATION_ID))
        .set('If-Match', '"1"')
        .send({ bio: { source: 'app', value: 'three' } });
      expect(quoted.status).toBe(200);
      expect(quoted.body.version).toBe(2);
      expect((await findStoredOverride(userId, ALLO_APPLICATION_ID))?.bio).toBe('three');
    });

    it('refuses a malformed If-Match and treats two concurrent first writes as one winner', async () => {
      const userId = await person();
      currentUserId = userId;

      const malformed = await request(app)
        .patch(url(ALLO_APPLICATION_ID))
        .set('If-Match', 'abc')
        .send({ bio: { source: 'app', value: 'x' } });
      expect(malformed.status).toBe(400);

      const [first, second] = await Promise.all([
        request(app)
          .patch(url(ALLO_APPLICATION_ID))
          .set('If-Match', '0')
          .send({ bio: { source: 'app', value: 'a' } }),
        request(app)
          .patch(url(ALLO_APPLICATION_ID))
          .set('If-Match', '0')
          .send({ bio: { source: 'app', value: 'b' } }),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
    });
  });

  describe('fields the application does not support', () => {
    it('Allo holds a bio only: displayName, avatar and links are refused, even as {source:"oxy"}', async () => {
      currentUserId = await person();
      for (const body of [
        { displayName: { source: 'app', value: 'x' } },
        { displayName: { source: 'oxy' } },
        { avatar: { source: 'oxy' } },
        { links: { source: 'app', value: [{ url: 'https://example.com' }] } },
        { bio: { source: 'app', value: 'ok' }, links: { source: 'oxy' } },
      ]) {
        const res = await request(app).patch(url(ALLO_APPLICATION_ID)).send(body);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('FIELD_NOT_SUPPORTED_FOR_APP');
      }
      const ok = await request(app)
        .patch(url(ALLO_APPLICATION_ID))
        .send({ bio: { source: 'app', value: 'allo bio' } });
      expect(ok.status).toBe(200);
      expect(ok.body.effective.bio).toBe('allo bio');
    });

    it('an application without a surface answers 404 to every write and reset', async () => {
      currentUserId = await person();
      const patch = await request(app)
        .patch(url(plainAppId))
        .send({ bio: { source: 'app', value: 'x' } });
      expect(patch.status).toBe(404);
      expect(patch.body.error).toBe('APP_PROFILE_NOT_FOUND');
      const reset = await request(app).delete(url(plainAppId));
      expect(reset.status).toBe(404);
      const unknown = await request(app)
        .patch(url('no-such-application'))
        .send({ bio: { source: 'app', value: 'x' } });
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual(patch.body);
    });
  });

  describe('value rules', () => {
    it('refuses an oversized bio, a too-long display name, a control character and unknown keys', async () => {
      currentUserId = await person();
      const cases = [
        { bio: { source: 'app', value: 'x'.repeat(501) } },
        { displayName: { source: 'app', value: 'n'.repeat(81) } },
        { displayName: { source: 'app', value: 'bad\u0007name' } },
        { bio: { source: 'app', value: 'nul\u0000' } },
        { nameFirst: 'Eve' },
        { displayName: { source: 'oxy', value: 'x' } },
        {},
      ];
      for (const body of cases) {
        const res = await request(app).patch(url(MENTION_APPLICATION_ID)).send(body);
        expect(res.status).toBe(400);
      }
    });

    it('refuses links that are not https, carry credentials or exceed the surface maximum', async () => {
      currentUserId = await person();
      for (const links of [
        [{ url: 'http://example.com' }],
        [{ url: 'javascript:alert(1)' }],
        [{ url: 'https://user:pass@example.com' }],
        [{ url: 'not a url' }],
        Array.from({ length: 11 }, (_unused, index) => ({ url: `https://example.com/${index}` })),
      ]) {
        const res = await request(app)
          .patch(url(MENTION_APPLICATION_ID))
          .send({ links: { source: 'app', value: links } });
        expect(res.status).toBe(400);
      }
    });
  });

  describe('avatar', () => {
    it('references the own live file under its own entity, replaces and removes it, and leaves the default avatar alone', async () => {
      const userId = await person();
      currentUserId = userId;
      const first = await photo(userId);
      const second = await photo(userId);
      // A default-avatar reference for the same file must survive every per-app change.
      await getDb().insert(fileReferences).values({
        fileId: first,
        applicationId: accountsAppId,
        entityType: PROFILE_AVATAR_ENTITY_TYPE,
        entityId: userId,
        createdByUserId: userId,
      });

      const set = await request(app)
        .patch(url(MENTION_APPLICATION_ID))
        .send({ avatar: { source: 'app', value: first } });
      expect(set.status).toBe(200);
      expect(set.body.effective.avatar).toBe(first);
      expect(await appReferences(userId, MENTION_APPLICATION_ID)).toEqual([
        { fileId: first, createdByUserId: userId },
      ]);
      expect(mockEnsurePublic).toHaveBeenCalledWith(first, userId);

      const replaced = await request(app)
        .patch(url(MENTION_APPLICATION_ID))
        .send({ avatar: { source: 'app', value: second } });
      expect(replaced.status).toBe(200);
      expect(
        (await appReferences(userId, MENTION_APPLICATION_ID)).map((row) => row.fileId),
      ).toEqual([second]);

      const cleared = await request(app)
        .patch(url(MENTION_APPLICATION_ID))
        .send({ avatar: { source: 'oxy' } });
      expect(cleared.status).toBe(200);
      expect(await appReferences(userId, MENTION_APPLICATION_ID)).toEqual([]);

      const defaults = await getDb()
        .select({ fileId: fileReferences.fileId })
        .from(fileReferences)
        .where(
          and(
            eq(fileReferences.entityType, PROFILE_AVATAR_ENTITY_TYPE),
            eq(fileReferences.entityId, userId),
          ),
        );
      expect(defaults).toEqual([{ fileId: first }]);
    });

    it("refuses a URL, another account's file, a deleted file and an unknown id alike", async () => {
      const userId = await person();
      const stranger = await person();
      currentUserId = userId;
      const foreign = await photo(stranger);
      const gone = await photo(userId, 'deleted');
      const answers: unknown[] = [];
      for (const value of ['https://example.com/me.png', foreign, gone, 'no-such-file']) {
        const res = await request(app)
          .patch(url(MENTION_APPLICATION_ID))
          .send({ avatar: { source: 'app', value } });
        expect(res.status).toBe(400);
        answers.push(res.body);
      }
      expect(new Set(answers.map((body) => JSON.stringify(body))).size).toBe(1);
      expect(await findStoredOverride(userId, MENTION_APPLICATION_ID)).toBeNull();
      expect(await appReferences(stranger, MENTION_APPLICATION_ID)).toEqual([]);
    });
  });

  it('lets only the account holder set linkToOtherProfiles', async () => {
    currentUserId = await person();
    const res = await request(app)
      .patch(url(ALLO_APPLICATION_ID))
      .send({ linkToOtherProfiles: true });
    expect(res.status).toBe(200);
    expect(res.body.linkToOtherProfiles).toBe(true);
    expect(res.body.version).toBe(1);
    // No effective value changed, so nothing is announced.
    expect(mockAnnounce).not.toHaveBeenCalled();
  });

  it('never fails the write when the announcement fails', async () => {
    currentUserId = await person();
    mockAnnounce.mockRejectedValue(new Error('redis down'));
    const res = await request(app)
      .patch(url(ALLO_APPLICATION_ID))
      .send({ bio: { source: 'app', value: 'still saved' } });
    expect(res.status).toBe(200);
    expect(res.body.effective.bio).toBe('still saved');
  });

  it("is owner-only: one account's session never reaches another account's rows", async () => {
    const mine = await person();
    const theirs = await person();
    currentUserId = theirs;
    await request(app)
      .patch(url(ALLO_APPLICATION_ID))
      .send({ bio: { source: 'app', value: 'theirs' } });

    currentUserId = mine;
    const list = await request(app).get(url());
    const allo = list.body.profiles.find(
      (profile: { appId: string }) => profile.appId === ALLO_APPLICATION_ID,
    );
    expect(allo.version).toBe(0);
    expect(JSON.stringify(list.body)).not.toContain('theirs');
  });
});

describe('DELETE /users/me/app-profiles/:appId', () => {
  it('deletes the override, drops its avatar reference and answers with the defaults at version 0', async () => {
    const userId = await person({ bio: 'Default bio' });
    currentUserId = userId;
    const file = await photo(userId);
    await request(app)
      .patch(url(MENTION_APPLICATION_ID))
      .send({
        bio: { source: 'app', value: 'Custom' },
        avatar: { source: 'app', value: file },
      });
    mockAnnounce.mockClear();

    const res = await request(app).delete(url(MENTION_APPLICATION_ID));

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      version: 0,
      source: { bio: 'oxy', avatar: 'oxy' },
      effective: { bio: 'Default bio', avatar: null },
    });
    expect(await findStoredOverride(userId, MENTION_APPLICATION_ID)).toBeNull();
    expect(await appReferences(userId, MENTION_APPLICATION_ID)).toEqual([]);
    expect(mockAnnounce).toHaveBeenCalledWith({
      userId,
      applicationId: MENTION_APPLICATION_ID,
      fields: expect.arrayContaining(['bio']),
    });

    // Idempotent: nothing left to announce.
    mockAnnounce.mockClear();
    expect((await request(app).delete(url(MENTION_APPLICATION_ID))).status).toBe(200);
    expect(mockAnnounce).not.toHaveBeenCalled();
  });
});
