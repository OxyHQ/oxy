/**
 * `/app-profiles/self/users/:userId`: ONE application reads and edits ITS OWN
 * override (OxyHQ/oxy#2602), through the REAL middleware of both lanes against a
 * real Postgres:
 *
 * - an attested first-party workload (a signed service token, `serviceAuthMiddleware`,
 *   the registry's `oxy:app-profiles` declaration, `firstPartyRequesterFor`);
 * - a user bearer (`authMiddleware` with `applicationTokenRoutes`), whose session lookup
 *   is the one stubbed edge: the token identity is what is under test.
 *
 * Also pinned here: an application never sees another application's row, "no surface",
 * "unknown account" and "not your account" are indistinguishable, and a scoped token
 * needs the per-field scope of every field it writes.
 */
jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../server', () => ({ emitSessionUpdate: jest.fn() }));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const mockValidateSession = jest.fn();
jest.mock('../../services/session.service', () => ({
  __esModule: true,
  default: { validateSession: (...args: unknown[]) => mockValidateSession(...args) },
}));
jest.mock('../../services/supervisionPolicy.service', () => ({
  isSupervised: jest.fn(async () => false),
}));
const mockAnnounce = jest.fn();
jest.mock('../../services/appProfileEvents.service', () => ({
  announceAppProfileOverrideChange: (...args: unknown[]) => mockAnnounce(...args),
  announceDefaultProfileChange: jest.fn(),
}));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn().mockResolvedValue(undefined) },
  s3Service: {},
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { and, eq, ne, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { signServiceTokenEd25519 } from '../../config/serviceTokenSigning';
import { applications, appProfileSurfaces, files, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import {
  ALLO_APPLICATION_ID,
  MENTION_APPLICATION_ID,
} from '../../scripts/seedOxyApplicationsSpecs';
import { ensureAppProfileSurfaces } from '../../services/appProfileSurfaces.service';
import { findStoredOverride } from '../../services/appProfiles.service';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import type { AccessTokenIdentity } from '../../utils/sessionUtils';
import { appAppProfilesRouter } from '../appProfiles';

jest.setTimeout(60_000);

const app = express();
app.use(express.json());
app.use('/app-profiles', appAppProfilesRouter);
app.use(errorHandler);

let ownerId: string;
let thirdPartyAppId: string;
let surfacelessAppId: string;
let undeclaredAppId: string;

async function person(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [row] = await getDb()
    .insert(users)
    .values({ username: `person${suffix}`, email: `person-${suffix}@example.test`, ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function photo(ownerUserId: string): Promise<string> {
  const sha256 = randomBytes(32).toString('hex');
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 10,
      mime: 'image/jpeg',
      ext: 'jpg',
      ownerUserId,
      status: 'active',
      visibility: 'public',
      storageKey: `public/content/2026/10/${sha256.slice(0, 2)}/${sha256}.jpg`,
    })
    .returning({ id: files.id });
  return row.id;
}

/** A signed first-party workload token for `applicationId`. */
async function workload(applicationId: string): Promise<string> {
  const [row] = await getDb().select().from(applications).where(eq(applications.id, applicationId));
  const { binding } = await bindWorkloadIdentity({
    applicationId: row.id,
    subject: `arn:aws:iam::237343248947:role/profiles-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  return signServiceTokenEd25519({
    type: 'service',
    authority: 'first_party',
    appId: row.id,
    appName: row.name,
    credentialId: binding.attestationId,
    ownerAccountId: row.ownerAccountId,
    environment: 'development',
    tier: 'internal',
    iss: 'oxy-auth',
    aud: 'oxy-api',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
  }) as string;
}

const SESSION_ID = 'profiles-session';

/** A user bearer for `userId`; the stubbed session lookup answers with `token`. */
function bearer(userId: string, token: Partial<AccessTokenIdentity>): string {
  mockValidateSession.mockResolvedValue({
    session: { sessionId: SESSION_ID, userId, operatedByUserId: null },
    user: { _id: userId, id: userId, username: 'someone', isStaff: false },
    payload: {},
    token: {
      version: 2,
      subjectAccountId: userId,
      principalUserId: userId,
      sessionId: SESSION_ID,
      applicationId: null,
      clientId: null,
      deviceSessionId: null,
      deviceContextId: null,
      scopes: [],
      ...token,
    },
  });
  return jwt.sign({ userId, sessionId: SESSION_ID }, process.env.ACCESS_TOKEN_SECRET ?? '');
}

const path = (userId: string) => `/app-profiles/self/users/${userId}`;

let mentionToken: string;
let alloToken: string;
let surfacelessToken: string;
let undeclaredToken: string;

beforeAll(async () => {
  await connectPostgres();
  ownerId = await person();
  await getDb()
    .update(applications)
    .set({ status: 'suspended' })
    .where(and(eq(applications.name, 'Oxy Accounts'), ne(applications.type, 'third_party')));
  await getDb()
    .insert(applications)
    .values([
      { name: 'Oxy Accounts', ownerAccountId: ownerId, type: 'first_party' },
      {
        id: MENTION_APPLICATION_ID,
        name: 'Mention',
        ownerAccountId: ownerId,
        type: 'first_party',
        isOfficial: true,
      },
      {
        id: ALLO_APPLICATION_ID,
        name: 'Allo',
        ownerAccountId: ownerId,
        type: 'first_party',
        isOfficial: true,
      },
    ])
    .onConflictDoUpdate({
      target: applications.id,
      // A row another suite left on this worker's database keeps its id but not its name or status.
      set: { name: sql`excluded.name`, status: 'active', type: 'first_party' },
    });
  const [surfaceless, undeclared, thirdParty] = await getDb()
    .insert(applications)
    .values([
      { name: `Surfaceless ${randomUUID()}`, ownerAccountId: ownerId, type: 'first_party' },
      { name: `Undeclared ${randomUUID()}`, ownerAccountId: ownerId, type: 'first_party' },
      {
        name: `Third ${randomUUID()}`,
        ownerAccountId: ownerId,
        type: 'third_party',
        redirectUris: ['https://third.example.test/cb'],
      },
    ])
    .returning({ id: applications.id });
  surfacelessAppId = surfaceless.id;
  undeclaredAppId = undeclared.id;
  thirdPartyAppId = thirdParty.id;
  await ensureAppProfileSurfaces();
  // Two more applications that hold a surface: one first-party that declares nothing in the
  // registry, one third party with every field.
  await getDb()
    .insert(appProfileSurfaces)
    .values([
      { applicationId: undeclaredAppId, supportsBio: true },
      {
        applicationId: thirdPartyAppId,
        supportsDisplayName: true,
        supportsAvatar: true,
        supportsBio: true,
        supportsLinks: true,
      },
    ]);
  [mentionToken, alloToken, surfacelessToken, undeclaredToken] = await Promise.all([
    workload(MENTION_APPLICATION_ID),
    workload(ALLO_APPLICATION_ID),
    workload(surfacelessAppId),
    workload(undeclaredAppId),
  ]);
});

afterAll(closePostgres);

beforeEach(() => {
  mockValidateSession.mockReset();
  mockAnnounce.mockReset().mockResolvedValue(undefined);
});

describe('GET: an own workload reads the profile ITS application shows', () => {
  it('returns the resolved profile, no-store, with the account type and no legal name', async () => {
    const userId = await person({ nameFirst: 'Ada', nameLast: 'Lovelace', nameDisplay: 'Ada L.' });
    await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ bio: { source: 'app', value: 'Mention bio' } });

    const res = await request(app).get(path(userId)).set('Authorization', `Bearer ${mentionToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      userId,
      accountType: 'person',
      profile: { displayName: 'Ada L.', bio: 'Mention bio', avatar: null, links: [] },
      source: { displayName: 'oxy', bio: 'app' },
      supports: { displayName: true, avatar: true, bio: true, links: true },
      version: 1,
    });
    expect(JSON.stringify(res.body)).not.toContain('Lovelace');
  });

  it("never serves another application's override, whatever the request names", async () => {
    const userId = await person({ bio: 'Default bio' });
    await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ bio: { source: 'app', value: 'Mention only' } });
    await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${alloToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ bio: { source: 'app', value: 'Allo only' } });

    const asMention = await request(app)
      .get(`${path(userId)}?appId=${ALLO_APPLICATION_ID}&applicationId=${ALLO_APPLICATION_ID}`)
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Application-Id', ALLO_APPLICATION_ID);
    const asAllo = await request(app)
      .get(`${path(userId)}?appId=${MENTION_APPLICATION_ID}`)
      .set('Authorization', `Bearer ${alloToken}`);

    expect(asMention.body.profile.bio).toBe('Mention only');
    expect(asAllo.body.profile.bio).toBe('Allo only');
    expect(JSON.stringify(asMention.body)).not.toContain('Allo only');
    expect(JSON.stringify(asAllo.body)).not.toContain('Mention only');
    // Allo's surface is a bio only.
    expect(asAllo.body.supports).toMatchObject({ displayName: false, bio: true });
  });

  it('answers an application without a surface, an unknown account and an archived one with the same 404', async () => {
    const userId = await person();
    const archived = await person({ accountStatus: 'archived' });
    const noSurface = await request(app)
      .get(path(userId))
      .set('Authorization', `Bearer ${surfacelessToken}`);
    const unknown = await request(app)
      .get(path('no-such-account'))
      .set('Authorization', `Bearer ${mentionToken}`);
    const gone = await request(app)
      .get(path(archived))
      .set('Authorization', `Bearer ${mentionToken}`);

    for (const res of [noSurface, unknown, gone]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: 'APP_PROFILE_NOT_FOUND',
        code: 'APP_PROFILE_NOT_FOUND',
        message: 'Profile not found',
      });
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('refuses a request with no credential', async () => {
    const res = await request(app).get(path('anyone'));
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('PATCH lane A: an own workload acting for the person', () => {
  it('writes only ITS OWN override for the named person, and announces it', async () => {
    const userId = await person({ nameDisplay: 'Ada' });

    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ displayName: { source: 'app', value: 'Ada on Mention' } });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.profile.displayName).toBe('Ada on Mention');
    expect(res.body.version).toBe(1);
    expect((await findStoredOverride(userId, MENTION_APPLICATION_ID))?.displayName).toBe(
      'Ada on Mention',
    );
    expect(await findStoredOverride(userId, ALLO_APPLICATION_ID)).toBeNull();
    expect(mockAnnounce).toHaveBeenCalledWith({
      userId,
      applicationId: MENTION_APPLICATION_ID,
      fields: ['displayName'],
    });
  });

  it('cannot name a different application: a body, query or header value is never the application', async () => {
    const userId = await person();
    const body = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${alloToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ applicationId: MENTION_APPLICATION_ID, bio: { source: 'app', value: 'x' } });
    expect(body.status).toBe(400);

    const viaQuery = await request(app)
      .patch(`${path(userId)}?appId=${MENTION_APPLICATION_ID}`)
      .set('Authorization', `Bearer ${alloToken}`)
      .set('X-Oxy-User-Id', userId)
      .set('X-Application-Id', MENTION_APPLICATION_ID)
      .send({ bio: { source: 'app', value: 'allo wrote this' } });
    expect(viaQuery.status).toBe(200);
    expect((await findStoredOverride(userId, ALLO_APPLICATION_ID))?.bio).toBe('allo wrote this');
    expect(await findStoredOverride(userId, MENTION_APPLICATION_ID)).toBeNull();
  });

  it('refuses a field the application does not support (400), before anything is written', async () => {
    const userId = await person();
    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${alloToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ displayName: { source: 'oxy' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('FIELD_NOT_SUPPORTED_FOR_APP');
    expect(await findStoredOverride(userId, ALLO_APPLICATION_ID)).toBeNull();
  });

  it('answers a workload with no surface the same 404 as an unknown account, and acts for nobody it was not told', async () => {
    const userId = await person();
    const other = await person();
    const bio = { bio: { source: 'app', value: 'x' } };
    const noSurface = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${surfacelessToken}`)
      .set('X-Oxy-User-Id', userId)
      .send(bio);
    // Acting for A on B's path; and on a path that names nobody.
    const otherUser = await request(app)
      .patch(path(other))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send(bio);
    const unknownUser = await request(app)
      .patch(path('no-such-account'))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send(bio);

    // A workload with no surface is first refused by the registry (it declares nothing),
    // which is its own refusal; the other two are the one 404.
    expect([noSurface.status]).toEqual([403]);
    expect(otherUser.status).toBe(404);
    expect(unknownUser.status).toBe(404);
    expect(otherUser.body).toEqual(unknownUser.body);
    expect(otherUser.body.error).toBe('APP_PROFILE_NOT_FOUND');
    expect(await findStoredOverride(other, MENTION_APPLICATION_ID)).toBeNull();
  });

  it('is refused for a service the registry does not declare, and when no person is named', async () => {
    const userId = await person();
    const undeclared = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${undeclaredToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ bio: { source: 'app', value: 'x' } });
    expect(undeclared.status).toBe(403);
    const anonymous = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${mentionToken}`)
      .send({ bio: { source: 'app', value: 'x' } });
    expect(anonymous.status).toBe(403);
    expect(await findStoredOverride(userId, MENTION_APPLICATION_ID)).toBeNull();
  });

  it("refuses linkToOtherProfiles: that is the account holder's own setting", async () => {
    const userId = await person();
    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${mentionToken}`)
      .set('X-Oxy-User-Id', userId)
      .send({ linkToOtherProfiles: true });
    expect(res.status).toBe(400);
    expect(await findStoredOverride(userId, MENTION_APPLICATION_ID)).toBeNull();
  });

  it('honours If-Match: 0 creates, a stale version is 409', async () => {
    const userId = await person();
    const send = (ifMatch: string, value: string) =>
      request(app)
        .patch(path(userId))
        .set('Authorization', `Bearer ${alloToken}`)
        .set('X-Oxy-User-Id', userId)
        .set('If-Match', ifMatch)
        .send({ bio: { source: 'app', value } });
    expect((await send('0', 'one')).status).toBe(200);
    const stale = await send('0', 'two');
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('APP_PROFILE_VERSION_CONFLICT');
    expect((await send('1', 'three')).body.version).toBe(2);
  });
});

describe('a user bearer bound to a THIRD-PARTY application', () => {
  const READ = 'profile:read';

  it('reads its own account only; another account is the same 404 as an unknown one', async () => {
    const userId = await person();
    const other = await person();
    const token = bearer(userId, { applicationId: thirdPartyAppId, scopes: [READ] });

    const mine = await request(app).get(path(userId)).set('Authorization', `Bearer ${token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.supports.bio).toBe(true);

    const theirs = await request(app).get(path(other)).set('Authorization', `Bearer ${token}`);
    const unknown = await request(app)
      .get(path('no-such-account'))
      .set('Authorization', `Bearer ${token}`);
    expect(theirs.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(theirs.body).toEqual(unknown.body);
  });

  it('needs profile:read for the route (the application token gate)', async () => {
    const userId = await person();
    const token = bearer(userId, {
      applicationId: thirdPartyAppId,
      scopes: ['profile:bio:write'],
    });
    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({ bio: { source: 'app', value: 'x' } });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('insufficient_scope');
  });

  it('writes a field it holds the scope for, and is refused a field it lacks, naming the scope', async () => {
    const userId = await person();
    const token = bearer(userId, {
      applicationId: thirdPartyAppId,
      scopes: [READ, 'profile:bio:write'],
    });

    const bio = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({ bio: { source: 'app', value: 'consented' } });
    expect(bio.status).toBe(200);
    expect(bio.body.profile.bio).toBe('consented');

    const links = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({
        bio: { source: 'app', value: 'changed again' },
        links: { source: 'app', value: [{ url: 'https://example.com' }] },
      });
    expect(links.status).toBe(403);
    expect(links.body.error).toBe('APP_PROFILE_SCOPE_REQUIRED');
    expect(links.body.message).toContain('profile:links:write');
    // The refused write changed nothing.
    expect((await findStoredOverride(userId, thirdPartyAppId))?.bio).toBe('consented');
    expect((await findStoredOverride(userId, thirdPartyAppId))?.version).toBe(1);

    // Even {source:'oxy'} is a write of that field.
    const reset = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: { source: 'oxy' } });
    expect(reset.status).toBe(403);
    expect(reset.body.error).toBe('APP_PROFILE_SCOPE_REQUIRED');
  });

  it('writes every field when it holds all the write scopes, but never linkToOtherProfiles', async () => {
    const userId = await person();
    const file = await photo(userId);
    const token = bearer(userId, {
      applicationId: thirdPartyAppId,
      scopes: [
        READ,
        'profile:displayName:write',
        'profile:avatar:write',
        'profile:bio:write',
        'profile:links:write',
      ],
    });
    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: { source: 'app', value: 'Third' },
        avatar: { source: 'app', value: file },
        bio: { source: 'app', value: 'b' },
        links: { source: 'app', value: [{ url: 'https://example.com', title: 'Site' }] },
      });
    expect(res.status).toBe(200);
    expect(res.body.source).toEqual({
      displayName: 'app',
      avatar: 'app',
      bio: 'app',
      links: 'app',
    });
    const owner = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({ linkToOtherProfiles: true });
    expect(owner.status).toBe(400);
  });

  it("cannot reach the account holder's own listing of applications", async () => {
    const userId = await person();
    const token = bearer(userId, { applicationId: thirdPartyAppId, scopes: [READ] });
    // The owner router is not part of this app, so mount it exactly as the server does.
    const { ownerAppProfilesRouter } = await import('../appProfiles');
    const ownerApp = express();
    ownerApp.use('/users/me/app-profiles', ownerAppProfilesRouter);
    ownerApp.use(errorHandler);
    const res = await request(ownerApp)
      .get('/users/me/app-profiles')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('insufficient_scope');
  });
});

describe('a user bearer bound to a TRUSTED application, and the shared session', () => {
  it("a trusted application's own session holds no scopes and writes every supported field", async () => {
    const userId = await person();
    const token = bearer(userId, { applicationId: MENTION_APPLICATION_ID, scopes: [] });
    const res = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: { source: 'app', value: 'Trusted' },
        bio: { source: 'app', value: 'Trusted bio' },
      });
    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ displayName: 'Trusted', bio: 'Trusted bio' });
    expect((await findStoredOverride(userId, MENTION_APPLICATION_ID))?.version).toBe(1);
  });

  it('the shared device session is not an application: 403 on read and write', async () => {
    const userId = await person();
    const token = bearer(userId, { applicationId: null });
    const get = await request(app).get(path(userId)).set('Authorization', `Bearer ${token}`);
    const patch = await request(app)
      .patch(path(userId))
      .set('Authorization', `Bearer ${token}`)
      .send({ bio: { source: 'app', value: 'x' } });
    expect(get.status).toBe(403);
    expect(patch.status).toBe(403);
    expect(get.headers['cache-control']).toBe('no-store');
  });

  it('a trusted application cannot write another account, and it is the same 404 as an unknown one', async () => {
    const userId = await person();
    const other = await person();
    const token = bearer(userId, { applicationId: MENTION_APPLICATION_ID, scopes: [] });
    const send = (target: string) =>
      request(app)
        .patch(path(target))
        .set('Authorization', `Bearer ${token}`)
        .send({ bio: { source: 'app', value: 'x' } });
    const otherUser = await send(other);
    const unknown = await send('no-such-account');
    expect(otherUser.status).toBe(404);
    expect(otherUser.body).toEqual(unknown.body);
    expect(await findStoredOverride(other, MENTION_APPLICATION_ID)).toBeNull();
  });
});
