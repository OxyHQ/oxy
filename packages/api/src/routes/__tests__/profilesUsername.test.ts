/**
 * `GET /profiles/username/:username` against a REAL Postgres.
 *
 * The route is the ecosystem's public profile-by-handle lookup, so this suite
 * pins two things that the previous mock-shaped version could not:
 *
 *  1. **The eligibility gate** — archived and `restricted`-tier accounts are
 *     404, and a local hit never reaches federation discovery. Previously the
 *     suite asserted that `User.findOne` had been called with a particular
 *     regex; the route builds no regex any more, and a query-shape assertion
 *     could never have told a working gate from a broken one anyway.
 *  2. **The wire shape** — the FULL emitted body, field for field, parsed
 *     against `@oxy.so/contracts`' `userResponseSchema`. Every ecosystem app
 *     consumes this object; a dropped field is the expensive defect here.
 *
 * Only the two network/identity edges are mocked: the auth middleware (so a
 * viewer can be chosen) and `federationService.resolveAndUpsert` (WebFinger).
 * `isFediverseHandle`, `validate`, the serializer and every query are REAL.
 */

import { PALETTE_ENGINE } from '@oxy.so/bloom-language/paint-engine';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { randomUUID } from 'node:crypto';
import { userResponseSchema, safeParseContract } from '@oxy.so/contracts';

/** Set by a test before the request; read by the mocked optional-auth middleware. */
let currentViewerId: string | undefined;

const mockResolveAndUpsert = jest.fn();

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (req: { user?: { _id: string } }, _res: unknown, next: () => void) => {
    if (currentViewerId) req.user = { _id: currentViewerId };
    next();
  },
  resolveViewerId: () => currentViewerId,
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { ethosBalances } from '../../db/schema/ethosBalances';
import { userFollows } from '../../db/schema/userFollows';
import { userLinkedAccounts } from '../../db/schema/userLinkedAccounts';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { federationService } from '../../services/federation.service';
import profilesRouter from '../profiles';

interface JsonResponse {
  status: number;
  location?: string;
  raw: string;
  body: { message?: string; data?: Record<string, unknown> | null };
}

let server: http.Server;

function get(path: string): Promise<JsonResponse> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method: 'GET', host: '127.0.0.1', port: address.port, path },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            raw,
            body: raw.startsWith('{') ? JSON.parse(raw) : {},
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function lookup(username: string): Promise<JsonResponse> {
  return get(`/profiles/username/${encodeURIComponent(username)}`);
}

/** Insert a `users` row, returning its generated id. */
async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb().insert(users).values(fields).returning({ id: users.id });
  return row.id;
}

/** A username no other suite sharing this database can collide with. */
function handle(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/profiles', profilesRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await closePostgres();
});

beforeEach(() => {
  currentViewerId = undefined;
  mockResolveAndUpsert.mockReset();
  jest
    .spyOn(federationService, 'resolveAndUpsert')
    .mockImplementation((...args) => mockResolveAndUpsert(...args));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /profiles/username/:username — eligibility gate', () => {
  it('404s a restricted-tier local account without attempting federation discovery', async () => {
    const username = handle('abuser');
    await account({ username, accountStatus: 'active', ethosTier: 'restricted' });

    const res = await lookup(username);

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/not found/i);
    expect(mockResolveAndUpsert).not.toHaveBeenCalled();
  });

  it('404s an archived local account without attempting federation discovery', async () => {
    const username = handle('gone');
    await account({ username, accountStatus: 'archived', ethosTier: 'trusted' });

    const res = await lookup(username);

    expect(res.status).toBe(404);
    expect(mockResolveAndUpsert).not.toHaveBeenCalled();
  });

  it('404s a username that matches no row', async () => {
    const res = await lookup(handle('nobody'));

    expect(res.status).toBe(404);
  });

  it('never serves a different account for a handle with characters stripped out (#1116)', async () => {
    const name = handle('alice');
    await account({ username: name });

    for (const coerced of [
      `${name.slice(0, 3)} ${name.slice(3)}`,
      `${name}!`,
      name.split('').join('!'),
    ]) {
      const res = await lookup(coerced);
      expect(res.status).toBe(404);
      expect(res.raw).not.toContain(name);
    }
    expect((await lookup(name)).status).toBe(200);
  });

  it('rejects a username shorter than the 3-character minimum', async () => {
    const res = await lookup('ab');

    expect(res.status).toBe(400);
  });
});

describe('GET /profiles/username/:username — wire shape', () => {
  it('emits the complete public profile DTO and parses against the shared contract', async () => {
    const username = handle('nate');
    const id = await account({
      username,
      nameFirst: 'Nate',
      nameLast: 'Isern',
      avatar: 'file_123',
      color: 'orange',
      bio: 'hello',
      description: 'desc',
      verified: true,
      type: 'local',
      accountStatus: 'active',
      ethosTier: 'trusted',
    });
    // Two real follow edges, so `_count` is a MEASUREMENT rather than a default.
    const follower = await account({ username: handle('follower') });
    const followed = await account({ username: handle('followed') });
    await getDb()
      .insert(userFollows)
      .values([
        { followerId: follower, followedId: id },
        { followerId: id, followedId: followed },
      ]);
    // A real ethos snapshot, so `ethosTotal` is read rather than defaulted.
    await getDb().insert(ethosBalances).values({ userId: id, total: 42 });

    const [stored] = await getDb()
      .select({ createdAt: users.createdAt, updatedAt: users.updatedAt })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      id,
      username,
      name: { displayName: 'Nate Isern', first: 'Nate', last: 'Isern', full: 'Nate Isern' },
      avatar: 'file_123',
      verified: true,
      bio: 'hello',
      description: 'desc',
      color: 'orange',
      // The colour's palette, solved where it was saved (`color_palettes`).
      colorPalette: expect.objectContaining({
        engine: PALETTE_ENGINE,
        recipe: { preset: 'orange' },
      }),
      linksMetadata: [],
      pronouns: 'unspecified',
      createdAt: stored.createdAt.toISOString(),
      updatedAt: stored.updatedAt.toISOString(),
      // Public since consuming apps began ranking accounts by standing. It is
      // the ONE gate column the serializer emits; see `publicUserProjection`.
      ethosTier: 'trusted',
      // Deprecated: the former names, sent beside the new ones.
      reputationTier: 'trusted',
      trustLevel: 0,
      // floor(42 / 10): the stored total reaches the wire only as the score.
      trustScore: 4,
      type: 'local',
      kind: 'personal',
      isFederated: false,
      fediverseSharing: true,
      // The account's lock, public like `fediverseSharing` (people see it on the profile).
      isPrivateAccount: false,
      externalIdentities: [],
      redirectedUserIds: [],
      // Linked-account aliases (`docs/identity/linked-accounts.md`); none here.
      alsoKnownAs: [],
      _count: { followers: 1, following: 1 },
      ethosTotal: 42,
      reputationTotal: 42,
    });
    expect(safeParseContract(userResponseSchema, res.body.data)).not.toBeNull();
  });

  it("emits a private account's lock, and none of its other privacy settings", async () => {
    const username = handle('locked');
    await account({ username, privacyIsPrivateAccount: true, privacyHideLastSeen: true });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data?.isPrivateAccount).toBe(true);
    expect(res.body.data).not.toHaveProperty('privacySettings');
    expect(res.body.data).not.toHaveProperty('hideLastSeen');
    expect(safeParseContract(userResponseSchema, res.body.data)).not.toBeNull();
  });

  it('omits name.displayName for an account with no real name', async () => {
    const username = handle('nameless');
    await account({ username });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data?.name).toEqual({});
  });

  it('emits the federation subdocument and isFederated for a federated actor', async () => {
    const username = handle('remote');
    await account({
      username,
      type: 'federated',
      federationActorUri: `https://remote.example/users/${username}`,
      federationDomain: 'remote.example',
    });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data?.type).toBe('federated');
    expect(res.body.data?.isFederated).toBe(true);
    expect(res.body.data?.federation).toEqual({
      actorUri: `https://remote.example/users/${username}`,
      domain: 'remote.example',
    });
  });

  it('never emits a protected column, even when the row carries one', async () => {
    const username = handle('secretive');
    await account({
      username,
      email: `${username}@oxy.so`,
      phone: '+34600000000',
      refreshToken: 'rt_secret_value',
      publicKey: `04${randomUUID().replace(/-/g, '')}`,
      emailSignature: 'sent from my oxy',
      autoForwardTo: 'elsewhere@example.com',
    });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    for (const field of [
      'email',
      'phone',
      'refreshToken',
      'publicKey',
      'hashedEmail',
      'hashedPhone',
    ]) {
      expect(res.body.data).not.toHaveProperty(field);
    }
    expect(res.raw).not.toContain(`${username}@oxy.so`);
    expect(res.raw).not.toContain('+34600000000');
    expect(res.raw).not.toContain('rt_secret_value');
    expect(res.raw).not.toContain('elsewhere@example.com');
  });

  it('emits standing, but never the other gate columns it reads', async () => {
    const username = handle('gated');
    await account({ username, accountStatus: 'active', ethosTier: 'high_trust' });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    // `ethosTier` is the deliberate exception: consuming apps rank accounts
    // and have no other way to ask what standing one has. Publishing it discloses
    // nothing a reader could not already infer, because the punitive tier never
    // reaches this route — `discoverableUserPredicate()` drops `restricted` rows
    // before the serializer runs, leaving `new | trusted | high_trust | verified`.
    expect(res.body.data?.ethosTier).toBe('high_trust');
    // The other two stay read-only gates, and this is the assertion that keeps
    // them that way.
    expect(res.body.data).not.toHaveProperty('accountStatus');
    expect(res.body.data).not.toHaveProperty('privacySettings');
  });

  it('never emits a restricted account at all, so its tier cannot leak', async () => {
    const username = handle('sanctioned');
    await account({ username, accountStatus: 'active', ethosTier: 'restricted' });

    // The discoverability gate, not the serializer, is what makes publishing the
    // tier safe — so it is asserted here rather than assumed above.
    expect((await lookup(username)).status).toBe(404);
  });
});

describe('GET /profiles/username/:username — one address per profile (ADR 0074)', () => {
  it('serves the profile at its lowercase address and sends a capital there with a 301', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
    const stored = `alice${suffix}`;
    const id = await account({ username: stored, nameFirst: 'Alice' });

    const canonical = await lookup(stored);
    const mixed = await lookup(`Alice${suffix}`);

    expect(canonical.status).toBe(200);
    expect(canonical.body.data?.id).toBe(id);
    expect(canonical.body.data?.username).toBe(stored);
    expect(mixed.status).toBe(301);
    expect(mixed.location).toBe(`/profiles/username/${stored}`);
  });
});

describe('GET /profiles/username/:username — alsoKnownAs', () => {
  it('lists the live ActivityPub links and nothing else', async () => {
    const username = handle('aliased');
    const id = await account({ username });
    const key = `${username}@mastodon.example`;
    await getDb()
      .insert(userLinkedAccounts)
      .values([
        {
          userId: id,
          network: 'activitypub',
          accountKey: key,
          actorUri: `https://mastodon.example/users/${username}`,
          handle: `@${key}`,
          host: 'mastodon.example',
          verifiedAt: new Date(),
        },
        {
          userId: id,
          network: 'activitypub',
          accountKey: `old-${key}`,
          actorUri: 'https://mastodon.example/users/old',
          handle: '@old',
          host: 'mastodon.example',
          verifiedAt: new Date(),
          revokedAt: new Date(),
        },
        {
          userId: id,
          network: 'atproto',
          accountKey: `did:plc:${username}`,
          actorUri: `did:plc:${username}`,
          handle: 'x.bsky.social',
          host: 'pds.example',
          verifiedAt: new Date(),
        },
      ]);
    const res = await lookup(username);
    expect(res.status).toBe(200);
    expect(res.body.data.alsoKnownAs).toEqual([`https://mastodon.example/users/${username}`]);
  });
});

describe('GET /profiles/username/:username — viewer relationship', () => {
  it('omits relationship entirely for an anonymous request', async () => {
    const username = handle('watched');
    await account({ username });

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('relationship');
  });

  it('reports real follow edges in both directions for an authenticated viewer', async () => {
    const username = handle('mutual');
    const target = await account({ username });
    const viewer = await account({ username: handle('viewer') });
    await getDb()
      .insert(userFollows)
      .values([
        { followerId: viewer, followedId: target },
        { followerId: target, followedId: viewer },
      ]);
    currentViewerId = viewer;

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data?.relationship).toEqual({ isFollowing: true, followsYou: true });
  });

  it('reports a one-directional edge as isFollowing without followsYou', async () => {
    const username = handle('oneway');
    const target = await account({ username });
    const viewer = await account({ username: handle('viewer') });
    await getDb().insert(userFollows).values({ followerId: viewer, followedId: target });
    currentViewerId = viewer;

    const res = await lookup(username);

    expect(res.body.data?.relationship).toEqual({ isFollowing: true, followsYou: false });
  });

  it('omits relationship on a self-view', async () => {
    const username = handle('self');
    const id = await account({ username });
    currentViewerId = id;

    const res = await lookup(username);

    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('relationship');
  });
});

describe('GET /profiles/username/:username — federated handle discovery', () => {
  it('resolves an unknown fediverse handle through WebFinger and returns the upserted row', async () => {
    const username = handle('discovered');
    const remoteHandle = `${username}@remote.example`;
    const id = await account({
      username: remoteHandle,
      nameFirst: 'Discovered',
      type: 'federated',
      federationActorUri: `https://remote.example/users/${username}`,
      federationDomain: 'remote.example',
    });
    // The row exists only AFTER discovery runs, which is what the upsert models:
    // the route re-reads by the id the service hands back.
    await getDb().update(users).set({ username: null }).where(eq(users.id, id));
    mockResolveAndUpsert.mockResolvedValue({ _id: id });

    const res = await lookup(remoteHandle);

    expect(mockResolveAndUpsert).toHaveBeenCalledWith(remoteHandle);
    expect(res.status).toBe(200);
    expect(res.body.data?.id).toBe(id);
    expect(res.body.data?.isFederated).toBe(true);
  });

  it('404s when discovery resolves an archived actor', async () => {
    const username = handle('deadactor');
    const remoteHandle = `${username}@remote.example`;
    const id = await account({
      username: null,
      type: 'federated',
      accountStatus: 'archived',
      federationActorUri: `https://remote.example/users/${username}`,
      federationDomain: 'remote.example',
    });
    mockResolveAndUpsert.mockResolvedValue({ _id: id });

    const res = await lookup(remoteHandle);

    expect(res.status).toBe(404);
  });

  it('404s when discovery fails outright', async () => {
    mockResolveAndUpsert.mockRejectedValue(new Error('webfinger unreachable'));

    const res = await lookup(`${handle('missing')}@remote.example`);

    expect(res.status).toBe(404);
  });

  it('sends a mixed-case fediverse handle to its lowercase address, without discovering anything', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
    const mixed = `Bridged${suffix}@Remote.Example`;
    mockResolveAndUpsert.mockResolvedValue(null);

    const res = await lookup(mixed);

    expect(res.status).toBe(301);
    expect(res.location).toBe(`/profiles/username/${encodeURIComponent(mixed.toLowerCase())}`);
    expect(mockResolveAndUpsert).not.toHaveBeenCalled();

    const lowercase = await lookup(mixed.toLowerCase());
    expect(lowercase.status).toBe(404);
    expect(mockResolveAndUpsert).toHaveBeenCalledWith(mixed.toLowerCase());
  });
});
