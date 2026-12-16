/**
 * The privacy contract of per-application profiles (OxyHQ/oxy#2602, spec section 13).
 *
 * LEGAL RULE: no public surface may reveal that two application profiles belong to the
 * same Oxy account. One person holds overrides in two applications here (a Mention-like
 * one: display name, avatar, bio, links; an Allo-like one: bio) and keeps
 * `linkToOtherProfiles` off. Everything is asserted against the REAL routers, middleware
 * and Postgres; the only stubbed edges are the session lookup (the token identity is what
 * is under test), the rate limiter, Redis (a fake whose `publish` records the wire
 * payload) and the S3-backed asset service.
 *
 * Rules pinned (numbers follow the spec's "privacy rule 1-5"):
 *
 * 1. Anonymous public surfaces carry the Oxy defaults only: no override value, no app id,
 *    no application name, no `appProfiles`/`source`/`sameAs`/`linkToOtherProfiles`.
 *    Surfaces: `GET /profiles/username/:username`, `GET /profiles/search`,
 *    `POST /users/search`, `GET /users/:id`, followers and following lists,
 *    WebFinger and the ActivityPub actor. NodeInfo (`server.ts`, aggregate counts and
 *    static software metadata, no per-account field) is not mounted by any test harness
 *    and is covered by reading the handler.
 * 2. A verified caller application sees its OWN override and nothing of any other
 *    application's (value or hint), symmetrically, on EVERY surface that answers user
 *    profiles (by handle, by id, by ids, search, follow lists), the same values on each
 *    (`showAsCallerApplication`): Mention's header and its posts' authors, read by handle
 *    and by ids, once disagreed on the avatar. The federation documents (WebFinger, the
 *    ActivityPub actor) answer every caller with the Oxy defaults.
 * 3. `linkToOtherProfiles` is stored, owner-only and INERT in Phase 1: emitting any
 *    cross-profile link (`sameAs`, `alsoKnownAs`, ...) is deferred, so toggling it on in
 *    one application, then both, changes no public byte.
 * 4. The application route serves an application ITS OWN row only, answers "no surface",
 *    "unknown account" and "archived account" with one 404, and a person whose only
 *    override lives in another application is indistinguishable (body and database reads)
 *    from a person with none.
 * 5. Events: a `profile.updated` row, token and feed entry exist only for the application
 *    whose profile changed and carry `userId`, `fields`, `occurredAt`; the shared Redis
 *    broadcast carries no application id; the owner-only list is `no-store` and never lists
 *    another account's rows; the public profile varies on the caller and sets no
 *    shared-cache lifetime; the legal name is never added to any new output.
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
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn().mockResolvedValue(undefined) },
  s3Service: {},
}));
jest.mock('../../services/federation/avatarDownload', () => ({
  ...jest.requireActual('../../services/federation/avatarDownload'),
  getAssetService: () => ({ getFile: async () => null }),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const mockRedisPublish = jest.fn().mockResolvedValue(1);
const fakeRedis = {
  status: 'ready',
  publish: (...args: unknown[]) => mockRedisPublish(...args),
  del: jest.fn().mockResolvedValue(1),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue('OK'),
};
jest.mock('../../config/redis', () => ({
  __esModule: true,
  ...jest.requireActual('../../config/redis'),
  getRedisClient: () => fakeRedis,
}));

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { OXY_USER_INVALIDATION_CHANNEL } from '@oxy.so/contracts';
import { and, eq, inArray, sql } from '@oxy.so/db/drizzle';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { signServiceTokenEd25519 } from '../../config/serviceTokenSigning';
import {
  accountEventDeliveries,
  accountEvents,
  appProfiles,
  applicationAccountRegistrations,
  applications,
  userFollows,
  users,
} from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import {
  ALLO_APPLICATION_ID,
  MENTION_APPLICATION_ID,
} from '../../scripts/seedOxyApplicationsSpecs';
import { recordQueries } from '../../services/__fixtures__/queryRecorder';
import { PROFILE_UPDATED_EVENT_URI } from '../../services/accountEvents.service';
import {
  announceDefaultProfileChange,
  PROFILE_EVENTS_APPLICATION_CAPABILITY,
} from '../../services/appProfileEvents.service';
import { ensureAppProfileSurfaces } from '../../services/appProfileSurfaces.service';
import { findStoredOverride } from '../../services/appProfiles.service';
import { getUserActor } from '../../services/federation.service';
import { aliasesForUser } from '../../services/linkedAccounts/linkedAccounts.service';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { isFederatableUser, isPermanentlyGoneActor } from '../../utils/profileQuery';
import { accountNameColumns } from '../../utils/publicUserProjection';
import type { AccessTokenIdentity } from '../../utils/sessionUtils';
import accountEventsRouter from '../accountEvents';
import { appAppProfilesRouter, ownerAppProfilesRouter } from '../appProfiles';
import profilesRouter from '../profiles';
import { createWebfingerHandler } from '../webfinger';
import usersRouter from '../users';

jest.setTimeout(120_000);

/** One distinctive token in every override value, so a leak is found by substring. */
const S = `zq${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const MENTION_VALUES = {
  displayName: `Stage-${S}`,
  avatar: `mention-avatar-${S}`,
  bio: `A-side bio ${S}`,
  link: `https://mention.example.test/${S}`,
};
const ALLO_VALUES = { bio: `B-side bio ${S}` };
const LEGAL = { first: `Zzyzx${S}`, last: `Quuxington${S}` };
const DEFAULTS = {
  displayName: 'Public Zed',
  avatar: 'default-avatar-file',
  bio: 'Oxy default bio',
};
const FEDERATION_DOMAIN = 'oxy.so';

const app = express();
app.use(express.json());
app.use('/profiles', profilesRouter);
app.use('/users/me/app-profiles', ownerAppProfilesRouter);
app.use('/users', usersRouter);
app.use('/app-profiles', appAppProfilesRouter);
app.use('/account-events', accountEventsRouter);

/**
 * The federation handlers exactly as `server.ts` wires them (the file itself is the
 * whole platform and cannot be mounted here): the same projection, the same shared
 * discoverability predicate and the real WebFinger handler / `getUserActor`.
 */
async function findFederatableUserByUsername(username: string) {
  const [row] = await getDb()
    .select({
      id: users.id,
      username: users.username,
      ...accountNameColumns,
      avatar: users.avatar,
      bio: users.bio,
      description: users.description,
      kind: users.kind,
      type: users.type,
      accountStatus: users.accountStatus,
      ethosTier: users.ethosTier,
      fediverseSharing: users.privacyFediverseSharing,
    })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
    .limit(1);
  if (!row) return undefined;
  return { ...row, privacySettings: { fediverseSharing: row.fediverseSharing } };
}
app.get(
  '/.well-known/webfinger',
  createWebfingerHandler({
    domain: FEDERATION_DOMAIN,
    isOwnFederationDomain: (domain) => domain === FEDERATION_DOMAIN,
    findUserByUsername: findFederatableUserByUsername,
    isFederatableUser,
    isGoneUser: isPermanentlyGoneActor,
    logger: { error: jest.fn() },
  }),
);
app.get('/ap/users/:username', async (req, res) => {
  const user = await findFederatableUserByUsername(req.params.username);
  if (!user || !isFederatableUser(user)) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const actor = await getUserActor({
    username: user.username,
    name: { first: user.nameFirst, last: user.nameLast, displayName: user.nameDisplay },
    avatar: user.avatar,
    bio: user.bio,
    description: user.description,
    kind: user.kind,
    alsoKnownAs: await aliasesForUser(user.id),
  });
  res.setHeader('Content-Type', 'application/activity+json');
  res.setHeader('Cache-Control', 'max-age=1800');
  res.json(actor);
});
app.use(errorHandler);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function person(fields: Partial<typeof users.$inferInsert> = {}) {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
  const [row] = await getDb()
    .insert(users)
    .values({
      username: `priv${suffix}`,
      email: `priv-${suffix}@example.test`,
      nameFirst: LEGAL.first,
      nameLast: LEGAL.last,
      nameDisplay: DEFAULTS.displayName,
      bio: DEFAULTS.bio,
      description: DEFAULTS.bio,
      avatar: DEFAULTS.avatar,
      ...fields,
    })
    .returning({ id: users.id, username: users.username });
  return { id: row.id, username: row.username ?? '' };
}

/** A person with overrides in BOTH applications, as the spec's scenario describes. */
async function personWithTwoOverrides() {
  const owner = await person();
  await getDb()
    .insert(appProfiles)
    .values([
      {
        userId: owner.id,
        applicationId: MENTION_APPLICATION_ID,
        displayName: MENTION_VALUES.displayName,
        displayNameSource: 'app',
        avatar: MENTION_VALUES.avatar,
        avatarSource: 'app',
        bio: MENTION_VALUES.bio,
        bioSource: 'app',
        links: [{ url: MENTION_VALUES.link, title: 'Me' }],
        linksSource: 'app',
        linkToOtherProfiles: false,
      },
      {
        userId: owner.id,
        applicationId: ALLO_APPLICATION_ID,
        bio: ALLO_VALUES.bio,
        bioSource: 'app',
        linkToOtherProfiles: false,
      },
    ]);
  return owner;
}

async function workload(applicationId: string): Promise<string> {
  const [row] = await getDb().select().from(applications).where(eq(applications.id, applicationId));
  const { binding } = await bindWorkloadIdentity({
    applicationId: row.id,
    subject: `arn:aws:iam::237343248947:role/privacy-${randomUUID()}`,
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

const SESSION_ID = 'privacy-session';

/** A user bearer for `userId`; the stubbed session lookup answers with it. */
function bearer(userId: string, token: Partial<AccessTokenIdentity> = {}): string {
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

type Caller = 'anonymous' | 'A' | 'B';
let tokenA = '';
let tokenB = '';
/** Application A (Mention-like) and B (Allo-like). */
const APP_A = MENTION_APPLICATION_ID;
const APP_B = ALLO_APPLICATION_ID;

function authorize(test: request.Test, caller: Caller): request.Test {
  if (caller === 'A') return test.set('Authorization', `Bearer ${tokenA}`);
  if (caller === 'B') return test.set('Authorization', `Bearer ${tokenB}`);
  return test;
}

let signingKey: ReturnType<typeof generateKeyPairSync>;
const savedEnv = { ...process.env };

beforeAll(async () => {
  signingKey = generateKeyPairSync('ed25519');
  process.env.SERVICE_TOKEN_SIGNING_KEY_ID = 'app-profiles-privacy-test';
  process.env.SERVICE_TOKEN_PRIVATE_KEY = signingKey.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  delete process.env.SERVICE_TOKEN_PUBLIC_JWKS;
  await connectPostgres();
  const operator = await person();
  await getDb()
    .insert(applications)
    .values([
      { id: APP_A, name: 'Mention', ownerAccountId: operator.id, type: 'first_party' },
      { id: APP_B, name: 'Allo', ownerAccountId: operator.id, type: 'first_party' },
    ])
    .onConflictDoUpdate({
      target: applications.id,
      // A row another suite left on this worker's database keeps its id but not its name or status.
      set: { name: sql`excluded.name`, status: 'active', type: 'first_party' },
    });
  // Both applications opted in to `profile:events`, so the tests prove B receives nothing of
  // A's writes even though it WOULD receive its own.
  await getDb()
    .update(applications)
    .set({ capabilities: [PROFILE_EVENTS_APPLICATION_CAPABILITY] })
    .where(inArray(applications.id, [APP_A, APP_B]));
  await ensureAppProfileSurfaces();
  [tokenA, tokenB] = await Promise.all([workload(APP_A), workload(APP_B)]);
});

afterAll(async () => {
  process.env = savedEnv;
  await closePostgres();
});

beforeEach(() => {
  mockValidateSession.mockReset();
  mockRedisPublish.mockClear();
});

// ---------------------------------------------------------------------------
// Public surfaces
// ---------------------------------------------------------------------------

interface World {
  owner: { id: string; username: string };
  /** Follows the owner, and is followed back, so both lists carry the owner's public row. */
  friend: { id: string; username: string };
}

interface Surface {
  name: string;
  call: (world: World, caller: Caller) => request.Test;
}

const PUBLIC_SURFACES: readonly Surface[] = [
  {
    name: 'GET /profiles/username/:username',
    call: (w, c) => authorize(request(app).get(`/profiles/username/${w.owner.username}`), c),
  },
  {
    name: 'GET /profiles/search',
    call: (w, c) =>
      authorize(request(app).get('/profiles/search').query({ query: w.owner.username }), c),
  },
  {
    name: 'POST /users/search',
    call: (w, c) =>
      authorize(request(app).post('/users/search').send({ query: w.owner.username }), c),
  },
  {
    name: 'GET /users/:id',
    call: (w, c) => authorize(request(app).get(`/users/${w.owner.id}`), c),
  },
  {
    name: 'POST /users/by-ids',
    call: (w, c) =>
      authorize(
        request(app)
          .post('/users/by-ids')
          .send({ ids: [w.owner.id, w.friend.id] }),
        c,
      ),
  },
  {
    name: "GET /users/:id/followers (the owner's row in a follower list)",
    call: (w, c) => authorize(request(app).get(`/users/${w.friend.id}/followers`), c),
  },
  {
    name: "GET /users/:id/following (the owner's row in a following list)",
    call: (w, c) => authorize(request(app).get(`/users/${w.friend.id}/following`), c),
  },
  {
    name: "GET /users/:id/followers (the owner's own followers)",
    call: (w, c) => authorize(request(app).get(`/users/${w.owner.id}/followers`), c),
  },
  {
    name: "GET /users/:id/following (the owner's own following)",
    call: (w, c) => authorize(request(app).get(`/users/${w.owner.id}/following`), c),
  },
  {
    name: 'GET /.well-known/webfinger',
    call: (w, c) =>
      authorize(
        request(app)
          .get('/.well-known/webfinger')
          .query({ resource: `acct:${w.owner.username}@${FEDERATION_DOMAIN}` }),
        c,
      ),
  },
  {
    name: 'GET /ap/users/:username (ActivityPub actor)',
    call: (w, c) => authorize(request(app).get(`/ap/users/${w.owner.username}`), c),
  },
];

async function buildWorld(): Promise<World> {
  const owner = await personWithTwoOverrides();
  const friend = await person();
  await getDb()
    .insert(userFollows)
    .values([
      { followerId: friend.id, followedId: owner.id },
      { followerId: owner.id, followedId: friend.id },
    ]);
  return { owner, friend };
}

/** Everything a response must never say, whoever asks: ids, names, keys of the feature. */
const FEATURE_HINTS: readonly RegExp[] = [
  new RegExp(APP_A, 'i'),
  new RegExp(APP_B, 'i'),
  /\bMention\b/,
  /\bAllo\b/,
  /appProfile/i,
  /app_profile/i,
  /"source"/,
  /sameAs/i,
  /linkToOtherProfiles/i,
  /applicationId/i,
];

function leaks(text: string, values: readonly string[]): string[] {
  const found = values.filter((value) => text.includes(value));
  for (const hint of FEATURE_HINTS) if (hint.test(text)) found.push(String(hint));
  return found;
}

const ALL_A_VALUES = Object.values(MENTION_VALUES);
const ALL_B_VALUES = Object.values(ALLO_VALUES);

describe('the leak detector itself', () => {
  it('finds a value and every hint of the feature, so an empty result means something', () => {
    expect(leaks(`x ${MENTION_VALUES.bio} y`, ALL_A_VALUES)).toEqual([MENTION_VALUES.bio]);
    for (const text of [
      `{"appProfiles":[]}`,
      `{"source":"app"}`,
      `{"sameAs":[]}`,
      `{"linkToOtherProfiles":true}`,
      `id ${APP_A}`,
      `on Mention`,
      `on Allo`,
    ])
      expect(leaks(text, [])).not.toEqual([]);
    expect(leaks('{"allowMentions":true,"bio":"Allow it"}', [])).toEqual([]);
  });
});

describe('1 and 2: the public surfaces', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  });

  describe.each(PUBLIC_SURFACES.map((surface) => [surface.name, surface] as const))(
    '%s',
    (_name, surface) => {
      it('anonymous: carries no override value, application id or hint of either application', async () => {
        const res = await surface.call(world, 'anonymous');
        expect(res.status).toBe(200);
        expect(leaks(res.text, [...ALL_A_VALUES, ...ALL_B_VALUES])).toEqual([]);
        // The surface really served an account (the test would otherwise prove nothing).
        expect(res.text).toMatch(/priv[0-9a-f]{10}/);
      });

      it("a verified application: never the other application's value, nor any hint it exists", async () => {
        const asA = await surface.call(world, 'A');
        const asB = await surface.call(world, 'B');
        expect(asA.status).toBe(200);
        expect(asB.status).toBe(200);
        expect(leaks(asA.text, ALL_B_VALUES)).toEqual([]);
        expect(leaks(asB.text, ALL_A_VALUES)).toEqual([]);
      });
    },
  );

  it("GET /profiles/username/:username shows the caller application's own override and nothing of the other's", async () => {
    const anonymous = (await request(app).get(`/profiles/username/${world.owner.username}`)).body
      .data;
    expect(anonymous.name.displayName).toBe(DEFAULTS.displayName);
    expect(anonymous.bio).toBe(DEFAULTS.bio);
    expect(anonymous.avatar).toBe(DEFAULTS.avatar);

    const asA = await authorize(
      request(app).get(`/profiles/username/${world.owner.username}`),
      'A',
    );
    expect(asA.body.data.name.displayName).toBe(MENTION_VALUES.displayName);
    expect(asA.body.data.avatar).toBe(MENTION_VALUES.avatar);
    expect(asA.body.data.bio).toBe(MENTION_VALUES.bio);
    expect(asA.body.data.links).toEqual([MENTION_VALUES.link]);
    // A's view holds nothing of B: B only has a bio, and A shows its own.
    expect(leaks(asA.text, ALL_B_VALUES)).toEqual([]);

    const asB = await authorize(
      request(app).get(`/profiles/username/${world.owner.username}`),
      'B',
    );
    expect(asB.body.data.bio).toBe(ALLO_VALUES.bio);
    expect(asB.body.data.description).toBe(ALLO_VALUES.bio);
    // B's surface is a bio: A's name, avatar and links never reach it.
    expect(asB.body.data.name.displayName).toBe(DEFAULTS.displayName);
    expect(asB.body.data.avatar).toBe(DEFAULTS.avatar);
    expect(leaks(asB.text, ALL_A_VALUES)).toEqual([]);
  });

  /** The owner's row wherever a response carries it, else `undefined`. */
  function ownerRow(body: unknown, ownerId: string): Record<string, unknown> | undefined {
    if (Array.isArray(body)) {
      for (const item of body) {
        const found = ownerRow(item, ownerId);
        if (found) return found;
      }
      return undefined;
    }
    if (body && typeof body === 'object') {
      const record = body as Record<string, unknown>;
      if (record.id === ownerId) return record;
      for (const value of Object.values(record)) {
        const found = ownerRow(value, ownerId);
        if (found) return found;
      }
    }
    return undefined;
  }

  const FEDERATION_SURFACES = new Set([
    'GET /.well-known/webfinger',
    'GET /ap/users/:username (ActivityPub actor)',
  ]);

  it('every surface answering user profiles shows a verified application the same override as the profile by handle', async () => {
    for (const caller of ['anonymous', 'A', 'B'] as const) {
      const byHandle = (await PUBLIC_SURFACES[0].call(world, caller)).body.data;
      for (const surface of PUBLIC_SURFACES.slice(1)) {
        if (FEDERATION_SURFACES.has(surface.name)) continue;
        const row = ownerRow((await surface.call(world, caller)).body, world.owner.id);
        if (!row) continue;
        expect({ surface: surface.name, caller, avatar: row.avatar, bio: row.bio }).toEqual({
          surface: surface.name,
          caller,
          avatar: byHandle.avatar,
          bio: byHandle.bio,
        });
        expect({
          surface: surface.name,
          caller,
          name: (row.name as { displayName?: string }).displayName,
        }).toEqual({
          surface: surface.name,
          caller,
          name: byHandle.name.displayName,
        });
      }
    }
  });

  it('the profile by handle and the batch by ids give an application the same avatar for the same account', async () => {
    for (const caller of ['anonymous', 'A', 'B'] as const) {
      const byHandle = await authorize(
        request(app).get(`/profiles/username/${world.owner.username}`),
        caller,
      );
      const byIds = await authorize(
        request(app)
          .post('/users/by-ids')
          .send({ ids: [world.owner.id] }),
        caller,
      );
      const [row] = byIds.body.data as Array<{ id: string; avatar?: string }>;
      expect(row.id).toBe(world.owner.id);
      expect(row.avatar).toBe(byHandle.body.data.avatar);
    }
    const asA = await authorize(
      request(app)
        .post('/users/by-ids')
        .send({ ids: [world.owner.id] }),
      'A',
    );
    expect(asA.body.data[0].avatar).toBe(MENTION_VALUES.avatar);
    expect(asA.headers.vary).toMatch(/Authorization/i);
  });

  it('the federation documents answer a verified application exactly as an anonymous caller', async () => {
    for (const surface of PUBLIC_SURFACES.filter((each) => FEDERATION_SURFACES.has(each.name))) {
      const anonymous = await surface.call(world, 'anonymous');
      for (const caller of ['A', 'B'] as const) {
        const res = await surface.call(world, caller);
        expect({ surface: surface.name, caller, body: res.body }).toEqual({
          surface: surface.name,
          caller,
          body: anonymous.body,
        });
      }
    }
  });

  it('the federated actor carries only the Oxy defaults and no cross-profile link', async () => {
    const res = await request(app).get(`/ap/users/${world.owner.username}`);
    expect(res.body.summary).toBe(DEFAULTS.bio);
    // The actor's name is the account's public display name, exactly as before the feature.
    expect(res.body.name).toBe(DEFAULTS.displayName);
    expect(res.body).not.toHaveProperty('sameAs');
    expect(res.body).not.toHaveProperty('alsoKnownAs');
    expect(res.text).not.toContain(LEGAL.last);
  });

  it('an application-bound user bearer is the same caller as its credential on every surface', async () => {
    const token = bearer(world.owner.id, { applicationId: APP_B });
    const viaBearer = await request(app)
      .get(`/profiles/username/${world.owner.username}`)
      .set('Authorization', `Bearer ${token}`);
    const viaCredential = await authorize(
      request(app).get(`/profiles/username/${world.owner.username}`),
      'B',
    );
    expect(viaBearer.text).toBe(viaCredential.text);
    expect(leaks(viaBearer.text, ALL_A_VALUES)).toEqual([]);
  });

  it('a request cannot name another application: a header, query or body value is never the caller', async () => {
    const res = await request(app)
      .get(`/profiles/username/${world.owner.username}`)
      .query({ appId: APP_A, applicationId: APP_A })
      .set('X-Application-Id', APP_A)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(res.body.data.bio).toBe(ALLO_VALUES.bio);
    expect(leaks(res.text, ALL_A_VALUES)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. linkToOtherProfiles is inert in Phase 1
// ---------------------------------------------------------------------------

describe('3: linkToOtherProfiles emits nothing in Phase 1', () => {
  it('toggling it on in one application, then both, changes no public byte for any caller', async () => {
    const world = await buildWorld();
    const callers: Caller[] = ['anonymous', 'A', 'B'];
    const snapshot = async () => {
      const taken: Record<string, string> = {};
      for (const surface of PUBLIC_SURFACES)
        for (const caller of callers)
          taken[`${surface.name} as ${caller}`] = (await surface.call(world, caller)).text;
      return taken;
    };
    const ownerToken = bearer(world.owner.id);
    const link = (appId: string, value: boolean) =>
      request(app)
        .patch(`/users/me/app-profiles/${appId}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ linkToOtherProfiles: value });

    const before = await snapshot();
    expect((await link(APP_A, true)).status).toBe(200);
    expect((await findStoredOverride(world.owner.id, APP_A))?.linkToOtherProfiles).toBe(true);
    expect((await findStoredOverride(world.owner.id, APP_B))?.linkToOtherProfiles).toBe(false);
    const oneOn = await snapshot();
    expect((await link(APP_B, true)).status).toBe(200);
    const bothOn = await snapshot();

    // Emission is deferred: the setting is stored and owner-readable, and nothing else moves.
    expect(oneOn).toEqual(before);
    expect(bothOn).toEqual(before);
    for (const text of Object.values(bothOn)) expect(text).not.toMatch(/sameAs/i);
    // Federation in particular gains no alias for the other profile.
    const actor = await request(app).get(`/ap/users/${world.owner.username}`);
    expect(actor.body).not.toHaveProperty('sameAs');
    expect(actor.body).not.toHaveProperty('alsoKnownAs');
  });
});

// ---------------------------------------------------------------------------
// 4. The application route
// ---------------------------------------------------------------------------

describe('4: /app-profiles/self/users/:userId', () => {
  const read = (userId: string, caller: Caller) =>
    authorize(request(app).get(`/app-profiles/self/users/${userId}`), caller);

  it("serves each application its own row and never the other's, whatever the request names", async () => {
    const world = await buildWorld();
    const asA = await authorize(
      request(app)
        .get(`/app-profiles/self/users/${world.owner.id}`)
        .query({ appId: APP_B, applicationId: APP_B })
        .set('X-Application-Id', APP_B),
      'A',
    );
    const asB = await authorize(
      request(app)
        .get(`/app-profiles/self/users/${world.owner.id}`)
        .query({ appId: APP_A })
        .set('X-Application-Id', APP_A),
      'B',
    );
    expect(asA.status).toBe(200);
    expect(asA.body.profile).toMatchObject({
      displayName: MENTION_VALUES.displayName,
      bio: MENTION_VALUES.bio,
      avatar: MENTION_VALUES.avatar,
    });
    expect(asB.body.profile).toMatchObject({
      displayName: DEFAULTS.displayName,
      bio: ALLO_VALUES.bio,
      avatar: DEFAULTS.avatar,
    });
    expect(leaks(asA.text.replaceAll('"source"', ''), ALL_B_VALUES)).toEqual([]);
    expect(leaks(asB.text.replaceAll('"source"', ''), ALL_A_VALUES)).toEqual([]);
    // The only places another application's existence could hide: its id, its name.
    for (const res of [asA, asB]) {
      expect(res.text).not.toContain(APP_A);
      expect(res.text).not.toContain(APP_B);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    // No legal name on a new surface.
    expect(asA.text).not.toContain(LEGAL.first);
    expect(asA.text).not.toContain(LEGAL.last);
    expect(asB.text).not.toContain(LEGAL.last);
  });

  it('a write by one application never touches or reveals the other', async () => {
    const world = await buildWorld();
    const res = await request(app)
      .patch(`/app-profiles/self/users/${world.owner.id}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Oxy-User-Id', world.owner.id)
      .send({ bio: { source: 'app', value: `B rewrote ${S}` } });
    expect(res.status).toBe(200);
    expect(leaks(res.text.replaceAll('"source"', ''), ALL_A_VALUES)).toEqual([]);
    expect((await findStoredOverride(world.owner.id, APP_A))?.bio).toBe(MENTION_VALUES.bio);
    expect((await findStoredOverride(world.owner.id, APP_A))?.version).toBe(1);
  });

  it('answers no surface, an unknown account and an archived one with the SAME 404', async () => {
    const world = await buildWorld();
    const surfaceless = await getDb()
      .insert(applications)
      .values({ name: `Surfaceless ${S}`, ownerAccountId: world.owner.id, type: 'first_party' })
      .returning({ id: applications.id });
    const surfacelessToken = await workload(surfaceless[0].id);
    const archived = await person({ accountStatus: 'archived' });

    // Warm every cache first so the counts compare the routes, not the first-call costs.
    await read(`no-such-account-${S}`, 'A');
    const noSurfaceRecorded = await recordQueries(() =>
      request(app)
        .get(`/app-profiles/self/users/${world.owner.id}`)
        .set('Authorization', `Bearer ${surfacelessToken}`),
    );
    const unknownRecorded = await recordQueries(() => read(`no-such-account-${S}`, 'A'));
    const goneRecorded = await recordQueries(() => read(archived.id, 'A'));
    const noSurface = noSurfaceRecorded.result;
    const unknown = unknownRecorded.result;
    const gone = goneRecorded.result;
    // Database work: an unknown and an archived account cost the same reads. A LIVE account asked
    // by an application with no surface costs one more (the account's links are loaded before the
    // surface is found missing); that tells the caller only that the account exists, which every
    // public profile endpoint already says, and nothing about any other application.
    expect(unknownRecorded.statements.length).toBe(goneRecorded.statements.length);
    expect(
      noSurfaceRecorded.statements.length - unknownRecorded.statements.length,
    ).toBeLessThanOrEqual(1);
    for (const recorded of [noSurfaceRecorded, unknownRecorded, goneRecorded])
      expect(
        recorded.statements.filter((statement) => statement.includes('"app_profiles"')).length,
      ).toBe(
        noSurfaceRecorded.statements.filter((statement) => statement.includes('"app_profiles"'))
          .length,
      );

    const observed = [noSurface, unknown, gone].map((res) => ({
      status: res.status,
      body: res.body,
      cacheControl: res.headers['cache-control'],
      contentType: res.headers['content-type'],
    }));
    expect(observed[0]).toEqual({
      status: 404,
      body: {
        error: 'APP_PROFILE_NOT_FOUND',
        code: 'APP_PROFILE_NOT_FOUND',
        message: 'Profile not found',
      },
      cacheControl: 'no-store',
      contentType: expect.stringContaining('application/json'),
    });
    expect(observed[1]).toEqual(observed[0]);
    expect(observed[2]).toEqual(observed[0]);
  });

  it('a person whose only override lives in another application looks exactly like a person with none', async () => {
    // Two accounts with identical defaults; only `onlyInB` holds an override, and only in B.
    const none = await person();
    const onlyInB = await person();
    await getDb().insert(appProfiles).values({
      userId: onlyInB.id,
      applicationId: APP_B,
      bio: ALLO_VALUES.bio,
      bioSource: 'app',
    });
    await read(none.id, 'A');
    await read(onlyInB.id, 'A');

    const [clean, other] = [
      await recordQueries(() => read(none.id, 'A')),
      await recordQueries(() => read(onlyInB.id, 'A')),
    ];
    const normalize = (text: string, id: string) => text.replaceAll(id, '<id>');
    expect(clean.result.status).toBe(200);
    expect(other.result.status).toBe(200);
    expect(normalize(other.result.text, onlyInB.id)).toBe(normalize(clean.result.text, none.id));
    expect(other.result.headers['cache-control']).toBe(clean.result.headers['cache-control']);
    // Same work for the database too: no extra or missing read betrays the other row.
    expect(other.statements.length).toBe(clean.statements.length);
    expect(other.statements.filter((s) => s.includes('"app_profiles"')).length).toBe(
      clean.statements.filter((s) => s.includes('"app_profiles"')).length,
    );
    // And neither tells A anything about B.
    expect(other.result.text).not.toContain(ALLO_VALUES.bio);
    expect(other.result.body.version).toBe(0);
    expect(other.result.body.source).toEqual({
      displayName: 'oxy',
      avatar: 'oxy',
      bio: 'oxy',
      links: 'oxy',
    });
  });

  it('refuses another account and an unknown one with one 404 for a user bearer', async () => {
    const world = await buildWorld();
    const stranger = await person();
    const token = bearer(stranger.id, { applicationId: APP_A });
    const other = await request(app)
      .get(`/app-profiles/self/users/${world.owner.id}`)
      .set('Authorization', `Bearer ${token}`);
    const unknown = await request(app)
      .get(`/app-profiles/self/users/no-such-account-${S}`)
      .set('Authorization', `Bearer ${token}`);
    expect(other.status).toBe(404);
    expect(other.body).toEqual(unknown.body);
    expect(other.text).not.toContain(MENTION_VALUES.bio);
  });
});

// ---------------------------------------------------------------------------
// 5. Events
// ---------------------------------------------------------------------------

async function backdate(eventIds: readonly string[]): Promise<void> {
  // The pull feed holds back events younger than its settle window.
  await getDb()
    .update(accountEvents)
    .set({ createdAt: new Date(Date.now() - 120_000) })
    .where(inArray(accountEvents.id, [...eventIds]));
}

function decodeToken(token: string): { aud: string; events: Record<string, unknown> } {
  const [, payload] = token.split('.');
  return JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8'));
}

async function eventRowsFor(userId: string) {
  return getDb()
    .select({
      id: accountEvents.id,
      type: accountEvents.type,
      username: accountEvents.username,
      retained: accountEvents.retained,
      fields: accountEvents.fields,
      applicationId: accountEventDeliveries.applicationId,
    })
    .from(accountEvents)
    .leftJoin(accountEventDeliveries, eq(accountEventDeliveries.eventId, accountEvents.id))
    .where(eq(accountEvents.userId, userId));
}

describe('5: events', () => {
  const feed = (caller: Caller, query = '?types=account.deleted,profile.updated') =>
    authorize(request(app).get(`/account-events${query}`), caller);

  it('an override write in A is recorded for A only, with nothing but userId, fields and a timestamp', async () => {
    const owner = await person();
    const ownerToken = bearer(owner.id);
    const res = await request(app)
      .patch(`/users/me/app-profiles/${APP_A}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ bio: { source: 'app', value: MENTION_VALUES.bio } });
    expect(res.status).toBe(200);

    const rows = await eventRowsFor(owner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'profile.updated',
      username: null,
      retained: false,
      fields: ['bio'],
      applicationId: APP_A,
    });
    expect(rows.filter((row) => row.applicationId === APP_B)).toEqual([]);
    await backdate(rows.map((row) => row.id));

    const forA = await feed('A');
    expect(forA.status).toBe(200);
    expect(forA.body.data.events).toHaveLength(1);
    const [item] = forA.body.data.events;
    expect(Object.keys(item).sort()).toEqual(
      ['eventId', 'fields', 'occurredAt', 'token', 'type', 'userId'].sort(),
    );
    expect(item).toMatchObject({ type: 'profile.updated', userId: owner.id, fields: ['bio'] });
    const token = decodeToken(item.token);
    expect(token.aud).toBe(APP_A);
    expect(Object.keys(token.events)).toEqual([PROFILE_UPDATED_EVENT_URI]);
    expect(Object.keys(token.events[PROFILE_UPDATED_EVENT_URI] as object).sort()).toEqual([
      'fields',
      'occurredAt',
      'userId',
    ]);
    // Neither the feed nor the signed token carries a value or B's id.
    const serialized = `${forA.text} ${JSON.stringify(token)}`;
    expect(serialized).not.toContain(MENTION_VALUES.bio);
    expect(serialized).not.toContain(APP_B);

    // B, which opted in to the same events, sees nothing of A's write: not by default,
    // not when it asks for profile.updated, not when it asks for everything.
    for (const query of ['', '?types=profile.updated', '?types=account.deleted,profile.updated']) {
      const forB = await feed('B', query);
      expect(forB.status).toBe(200);
      expect(
        forB.body.data.events.filter((e: { userId: string }) => e.userId === owner.id),
      ).toEqual([]);
      expect(forB.text).not.toContain(owner.id);
      expect(forB.text).not.toContain(MENTION_VALUES.bio);
    }
  });

  it('the shared Redis broadcast names no application and carries no value', async () => {
    const owner = await person();
    const ownerToken = bearer(owner.id);
    await request(app)
      .patch(`/users/me/app-profiles/${APP_A}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ displayName: { source: 'app', value: MENTION_VALUES.displayName } });
    await request(app)
      .patch(`/users/me/app-profiles/${APP_B}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ bio: { source: 'app', value: ALLO_VALUES.bio } });

    const published = mockRedisPublish.mock.calls.filter(
      (call) => call[0] === OXY_USER_INVALIDATION_CHANNEL,
    );
    expect(published.length).toBeGreaterThanOrEqual(2);
    for (const [, payload] of published) {
      const message = JSON.parse(String(payload)) as Record<string, unknown>;
      expect(
        Object.keys(message).every((key) => ['userId', 'reason', 'fields', 'at'].includes(key)),
      ).toBe(true);
      expect(message.userId).toBe(owner.id);
      for (const needle of [APP_A, APP_B, ...ALL_A_VALUES, ...ALL_B_VALUES])
        expect(String(payload)).not.toContain(needle);
    }
    expect(JSON.parse(String(published[0]?.[1])).fields).toEqual(['displayName']);
    expect(JSON.parse(String(published[1]?.[1])).fields).toEqual(['bio']);
  });

  it("each application's feed keeps only its own events when both applications are written", async () => {
    const owner = await person();
    const ownerToken = bearer(owner.id);
    await request(app)
      .patch(`/users/me/app-profiles/${APP_A}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ links: { source: 'app', value: [{ url: MENTION_VALUES.link, title: 'Me' }] } });
    await request(app)
      .patch(`/users/me/app-profiles/${APP_B}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ bio: { source: 'app', value: ALLO_VALUES.bio } });
    await backdate((await eventRowsFor(owner.id)).map((row) => row.id));

    const own = (events: Array<{ userId: string }>) => events.filter((e) => e.userId === owner.id);
    const forA = own((await feed('A', '?types=profile.updated')).body.data.events);
    const forB = own((await feed('B', '?types=profile.updated')).body.data.events);
    expect(forA.map((e: { fields: string[] }) => e.fields)).toEqual([['links']]);
    expect(forB.map((e: { fields: string[] }) => e.fields)).toEqual([['bio']]);
    expect(decodeToken(forA[0].token).aud).toBe(APP_A);
    expect(decodeToken(forB[0].token).aud).toBe(APP_B);
  });

  it("a change to the account's DEFAULTS tells each application only the fields it shows", async () => {
    // F overrides Mention's bio and is known to Allo only through the registration ledger.
    const person1 = await person();
    await getDb().insert(appProfiles).values({
      userId: person1.id,
      applicationId: APP_A,
      bio: MENTION_VALUES.bio,
      bioSource: 'app',
    });
    await getDb()
      .insert(applicationAccountRegistrations)
      .values({ applicationId: APP_B, userId: person1.id });

    await announceDefaultProfileChange({ userId: person1.id, fields: ['bio', 'displayName'] });

    const rows = await eventRowsFor(person1.id);
    const byApp = new Map(rows.map((row) => [row.applicationId, row.fields]));
    // A shows its own bio, so only the display name concerns it; B supports only the bio.
    expect(byApp.get(APP_A)).toEqual(['displayName']);
    expect(byApp.get(APP_B)).toEqual(['bio']);
    expect(rows).toHaveLength(2);
    await backdate(rows.map((row) => row.id));
    const forB = (await feed('B', '?types=profile.updated')).body.data.events.filter(
      (e: { userId: string }) => e.userId === person1.id,
    );
    expect(forB).toHaveLength(1);
    expect(JSON.stringify(forB)).not.toContain(MENTION_VALUES.bio);
  });
});

// ---------------------------------------------------------------------------
// 6. Owner-only
// ---------------------------------------------------------------------------

describe('6: owner-only endpoints', () => {
  it("the list is the caller's own: another account's session never sees the first one's rows", async () => {
    const holder = await personWithTwoOverrides();
    const stranger = await person();

    const mine = await request(app)
      .get('/users/me/app-profiles')
      .set('Authorization', `Bearer ${bearer(holder.id)}`);
    expect(mine.status).toBe(200);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect(mine.text).toContain(MENTION_VALUES.bio);
    expect(mine.text).toContain(ALLO_VALUES.bio);

    const theirs = await request(app)
      .get('/users/me/app-profiles')
      .set('Authorization', `Bearer ${bearer(stranger.id)}`);
    expect(theirs.status).toBe(200);
    expect(theirs.headers['cache-control']).toBe('no-store');
    for (const value of [...ALL_A_VALUES, ...ALL_B_VALUES])
      expect(theirs.text).not.toContain(value);
    // Every row is the stranger's own: nothing stored, version 0.
    for (const profile of theirs.body.profiles) {
      expect(profile.version).toBe(0);
      expect(profile.override).toBeDefined();
    }
    // The legal name is never listed.
    expect(mine.text).not.toContain(LEGAL.last);
    expect(mine.text).not.toContain(LEGAL.first);
  });

  it('the list reaches no other account by path: there is no route that names one', async () => {
    const holder = await personWithTwoOverrides();
    const stranger = await person();
    const token = bearer(stranger.id);
    for (const path of [
      `/users/${holder.id}/app-profiles`,
      `/users/me/app-profiles/${holder.id}`,
      `/users/${holder.id}/me/app-profiles`,
    ]) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.text).not.toContain(MENTION_VALUES.bio);
    }
  });

  it("an application credential cannot read or write the account holder's list", async () => {
    const holder = await personWithTwoOverrides();
    for (const caller of ['A', 'B'] as const) {
      const list = await authorize(request(app).get('/users/me/app-profiles'), caller);
      expect(list.status).toBeGreaterThanOrEqual(400);
      expect(list.text).not.toContain(holder.id);
      expect(list.text).not.toContain(MENTION_VALUES.bio);
      const write = await authorize(request(app).patch(`/users/me/app-profiles/${APP_A}`), caller)
        .set('X-Oxy-User-Id', holder.id)
        .send({ bio: { source: 'app', value: 'hijack' } });
      expect(write.status).toBeGreaterThanOrEqual(400);
    }
    expect((await findStoredOverride(holder.id, APP_A))?.bio).toBe(MENTION_VALUES.bio);
  });

  it('every owner response, success or refusal, is no-store', async () => {
    const holder = await personWithTwoOverrides();
    const token = bearer(holder.id);
    const auth = { Authorization: `Bearer ${token}` };
    const responses = [
      await request(app).get('/users/me/app-profiles').set(auth),
      await request(app).get('/users/me/app-profiles'),
      await request(app)
        .patch(`/users/me/app-profiles/${APP_B}`)
        .set(auth)
        .send({ bio: { source: 'app', value: ALLO_VALUES.bio } }),
      // Refusals: unsupported field, unknown application, stale version, bad body.
      await request(app)
        .patch(`/users/me/app-profiles/${APP_B}`)
        .set(auth)
        .send({ displayName: { source: 'oxy' } }),
      await request(app)
        .patch(`/users/me/app-profiles/${randomUUID()}`)
        .set(auth)
        .send({ bio: { source: 'oxy' } }),
      await request(app)
        .patch(`/users/me/app-profiles/${APP_B}`)
        .set(auth)
        .set('If-Match', '999')
        .send({ bio: { source: 'oxy' } }),
      await request(app).patch(`/users/me/app-profiles/${APP_B}`).set(auth).send({ nope: 1 }),
      await request(app).delete(`/users/me/app-profiles/${APP_B}`).set(auth),
    ];
    expect(responses.map((res) => res.status)).toEqual([200, 401, 200, 400, 404, 409, 400, 200]);
    for (const res of responses) expect(res.headers['cache-control']).toBe('no-store');
    // The refusal of an unknown application says nothing an owner could not know and never
    // names another application or its values.
    expect(responses[4].text).not.toContain(MENTION_VALUES.bio);
  });
});

// ---------------------------------------------------------------------------
// 7. Cache hygiene
// ---------------------------------------------------------------------------

describe('7: caches', () => {
  it('the public profile varies on the caller and offers no shared-cache lifetime or validator reuse', async () => {
    const world = await buildWorld();
    const url = `/profiles/username/${world.owner.username}`;
    const anonymous = await request(app).get(url);
    const asA = await authorize(request(app).get(url), 'A');
    const asB = await authorize(request(app).get(url), 'B');

    for (const res of [anonymous, asA, asB]) {
      expect(res.headers.vary?.toLowerCase()).toContain('authorization');
      const cacheControl = res.headers['cache-control'] ?? '';
      // Nothing that would let a shared cache store one caller's answer for another.
      expect(cacheControl).not.toMatch(/public|s-maxage|max-age=[1-9]|immutable/i);
      expect(res.headers['surrogate-control']).toBeUndefined();
      expect(res.headers['cdn-cache-control']).toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    // The three answers really differ, so the Vary is load-bearing.
    expect(new Set([anonymous.text, asA.text, asB.text]).size).toBe(3);

    // A validator minted for A's answer never turns into a 304 for anyone else's.
    const etagA = asA.headers.etag;
    expect(etagA).toBeDefined();
    for (const caller of ['anonymous', 'B'] as const) {
      const res = await authorize(request(app).get(url).set('If-None-Match', etagA), caller);
      expect(res.status).toBe(200);
      expect(leaks(res.text, ALL_A_VALUES)).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// 8. The legal name
// ---------------------------------------------------------------------------

describe('8: the legal name', () => {
  it('the public profile for an application differs from the anonymous one ONLY in the overridden fields', async () => {
    const world = await buildWorld();
    const url = `/profiles/username/${world.owner.username}`;
    const baseline = (await request(app).get(url)).body.data;
    const asA = (await authorize(request(app).get(url), 'A')).body.data;
    const asB = (await authorize(request(app).get(url), 'B')).body.data;

    const changed = (shown: Record<string, unknown>) =>
      Object.keys({ ...baseline, ...shown })
        .filter((key) => JSON.stringify(baseline[key]) !== JSON.stringify(shown[key]))
        .sort();
    expect(changed(asA)).toEqual([
      'avatar',
      'bio',
      'description',
      'links',
      'linksMetadata',
      'name',
    ]);
    expect(changed(asB)).toEqual(['bio', 'description']);
    // `name` differs by `displayName` alone: first, last and full are the baseline's, and no
    // key was added.
    for (const shown of [asA, asB]) {
      expect(Object.keys(shown.name).sort()).toEqual(Object.keys(baseline.name).sort());
      expect(shown.name.first).toBe(baseline.name.first);
      expect(shown.name.last).toBe(baseline.name.last);
      expect(shown.name.full).toBe(baseline.name.full);
    }
    expect(asA.name.displayName).toBe(MENTION_VALUES.displayName);
    expect(asB.name.displayName).toBe(baseline.name.displayName);
  });

  it('no NEW surface returns the legal name, even when the account has no explicit display name', async () => {
    // Without `nameDisplay` the public display name IS composed from the legal name, exactly as
    // `GET /profiles/username/:username` has always done; the new surfaces compose it the same
    // way and expose the composition only, never the parts.
    const owner = await person({ nameDisplay: null });
    await getDb().insert(appProfiles).values({
      userId: owner.id,
      applicationId: APP_A,
      bio: MENTION_VALUES.bio,
      bioSource: 'app',
    });
    const read = await authorize(request(app).get(`/app-profiles/self/users/${owner.id}`), 'A');
    expect(read.status).toBe(200);
    expect(read.body.profile.displayName).toBe(`${LEGAL.first} ${LEGAL.last}`);
    expect(Object.keys(read.body.profile).sort()).toEqual([
      'avatar',
      'bio',
      'displayName',
      'links',
    ]);
    expect(JSON.stringify(read.body)).not.toMatch(/nameFirst|nameLast|"first"|"last"|"full"/);

    const list = await request(app)
      .get('/users/me/app-profiles')
      .set('Authorization', `Bearer ${bearer(owner.id)}`);
    expect(JSON.stringify(list.body)).not.toMatch(/nameFirst|nameLast|"first"|"last"|"full"/);

    // The public profile still returns what it always did: the parts of the name.
    const publicProfile = (await request(app).get(`/profiles/username/${owner.username}`)).body
      .data;
    expect(publicProfile.name.first).toBe(LEGAL.first);
    const asA = (await authorize(request(app).get(`/profiles/username/${owner.username}`), 'A'))
      .body.data;
    expect(asA.name).toEqual(publicProfile.name);
  });

  it('the override cannot name the legal name: an unknown field is rejected, nothing is written', async () => {
    const owner = await person();
    const token = bearer(owner.id);
    for (const body of [
      { nameFirst: { source: 'app', value: 'X' } },
      { name: { source: 'app', value: 'X' } },
      { legalName: { source: 'app', value: 'X' } },
    ]) {
      const res = await request(app)
        .patch(`/users/me/app-profiles/${APP_A}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(await findStoredOverride(owner.id, APP_A)).toBeNull();
    const [row] = await getDb()
      .select({ first: users.nameFirst, last: users.nameLast })
      .from(users)
      .where(and(eq(users.id, owner.id)));
    expect(row).toEqual({ first: LEGAL.first, last: LEGAL.last });
  });
});
