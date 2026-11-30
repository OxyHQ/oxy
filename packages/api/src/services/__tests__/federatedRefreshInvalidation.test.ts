/**
 * A federated refresh publishes `oxy:user:invalidate` only when it changed
 * something another app can read — against a REAL Postgres.
 *
 * `userCache.invalidate` is the publisher (`utils/userCache.ts`), so each call of
 * the mock below is one event on the wire. Every case registers the source once
 * (an account is born: one event), then refreshes it:
 *  - with the identical source profile: NO event;
 *  - with one consumer-visible field changed: exactly ONE event, for the account;
 *  - with several fields changed at once: still ONE event.
 *
 * The rows are read back where the change is in a column, so a write that did
 * not land cannot pass as "unchanged".
 *
 * MOCKED: `userCache` (the publisher, asserted), the asset services (never
 * reached: no avatar URL is given), and Clarity (profile links).
 */

const mockCacheInvalidate = jest.fn();

process.env.AWS_ACCESS_KEY_ID ||= 'test-access-key';
process.env.AWS_SECRET_ACCESS_KEY ||= 'test-secret-key';
process.env.R2_BUCKET ||= 'test-bucket';

jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: mockCacheInvalidate },
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../assetService', () => ({
  __esModule: true,
  AssetService: class {},
}));
jest.mock('../s3Service', () => ({
  __esModule: true,
  createS3Service: jest.fn(() => ({})),
}));
// The Meta first-party proof (Instagram/Threads) answers "refused": no network.
jest.mock('../federation/metaFirstPartyProof.service', () => ({
  ...jest.requireActual('../federation/metaFirstPartyProof.service'),
  fetchMetaFirstPartyProfilePair: jest.fn(async (input: { sourceAcct: string }) => ({
    status: 'refused',
    sourceAcct: input.sourceAcct,
    reason: 'upstream_unavailable',
  })),
}));
jest.mock('../clarityLinkDocuments.service', () => {
  const actual = jest.requireActual('../clarityLinkDocuments.service');
  return { ...actual, resolveLinkDocuments: jest.fn(), readLinkDocuments: jest.fn() };
});

import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { externalIdentities, externalIdentityActors } from '../../db/schema/externalIdentities';
import { users } from '../../db/schema/users';
import { readLinkDocuments, resolveLinkDocuments } from '../clarityLinkDocuments.service';
import { federationService } from '../federation.service';
import type { ExternalActorProfile } from '../federation/externalIdentityPolicy';

const resolveLinksMock = resolveLinkDocuments as jest.MockedFunction<typeof resolveLinkDocuments>;
const readLinksMock = readLinkDocuments as jest.MockedFunction<typeof readLinkDocuments>;

const DOMAIN = 'mastodon.social';
let counter = 0;

/** A source profile for a fresh, uniquely named account. */
function nextProfile(): ExternalActorProfile {
  counter += 1;
  const local = `refresh${Date.now().toString(36)}${counter}`;
  return {
    actorUri: `https://${DOMAIN}/users/${local}`,
    domain: DOMAIN,
    username: `${local}@${DOMAIN}`,
    transportAcct: `${local}@${DOMAIN}`,
    protocol: 'activitypub',
    displayName: 'Ada Source',
    bio: 'the bio',
    links: [{ title: 'Site', url: 'https://ada.test/' }],
    evidenceLinks: [],
  };
}

let fetchSpy: jest.SpyInstance;

/** Resolve `profile` as the source answering right now. */
async function refresh(profile: ExternalActorProfile) {
  fetchSpy.mockResolvedValue({ ok: true, profile, document: {} });
  return federationService.resolveExternalActorIdentity(profile.actorUri, profile.transportAcct);
}

/** Register the source, then forget the birth event. Returns the account id. */
async function registered(profile: ExternalActorProfile): Promise<string> {
  const result = await refresh(profile);
  if (!result) throw new Error('registration did not resolve');
  // An account is born: that is a change, and it is published.
  expect(mockCacheInvalidate).toHaveBeenCalledWith(result.externalIdentity.userId);
  mockCacheInvalidate.mockClear();
  return result.externalIdentity.userId;
}

/** The ids `userCache.invalidate` was called with, in order. */
function published(): string[] {
  return mockCacheInvalidate.mock.calls.map((call) => call[0] as string);
}

async function storedUser(userId: string) {
  const [row] = await getDb()
    .select({
      nameFirst: users.nameFirst,
      nameDisplay: users.nameDisplay,
      bio: users.bio,
      pronouns: users.pronouns,
      kind: users.kind,
      avatar: users.avatar,
      unavailableAt: users.federationUnavailableAt,
      lastResolvedAt: users.federationLastResolvedAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  return row;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  jest.clearAllMocks();
  fetchSpy = jest.spyOn(federationService, 'fetchActorProfileResult');
  // Clarity knows every URL; a document id is derived from it, as the real
  // service keeps one document per canonical URL.
  resolveLinksMock.mockImplementation(async (urls) => ({
    documents: new Map(
      urls.map((url) => [url, { id: `doc:${url}`, canonicalUrl: url, faviconUrl: null }]),
    ),
    pending: [],
  }));
  readLinksMock.mockResolvedValue(new Map());
});

afterEach(() => {
  fetchSpy.mockRestore();
});

describe('federated refresh: publishes only what changed', () => {
  it('an identical refresh publishes nothing, though it re-verified the source', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    const before = await storedUser(userId);

    await refresh({ ...profile });
    await refresh({ ...profile });

    expect(published()).toEqual([]);
    // The refresh did run and write: only the clock moved.
    const after = await storedUser(userId);
    expect(after.lastResolvedAt?.getTime()).toBeGreaterThan(before.lastResolvedAt?.getTime() ?? 0);
    expect({ ...after, lastResolvedAt: null }).toEqual({ ...before, lastResolvedAt: null });
  });

  it.each([
    ['the display name', { displayName: 'Ada Renamed' }],
    ['the bio', { bio: 'a new bio' }],
    ['the bio, cleared', { bio: '' }],
    ['the pronouns', { pronouns: 'she_her' as const }],
    ['the account kind', { actor: { type: 'Group' } }],
    ['a profile link', { links: [{ title: 'Site', url: 'https://ada.test/new' }] }],
    ['a profile link title', { links: [{ title: 'Homepage', url: 'https://ada.test/' }] }],
    [
      'the link order',
      {
        links: [
          { title: 'Two', url: 'https://two.test/' },
          { title: 'Site', url: 'https://ada.test/' },
        ],
      },
    ],
    ['the links, all removed', { links: [] }],
    ['the source claims (evidence links)', { evidenceLinks: ['https://instagram.com/ada'] }],
    ['the stable id, first learned', { stableId: 'stable-ada' }],
    ['the transport account', { transportAcct: 'ada-relay@relay.test' }],
  ] satisfies [string, Partial<ExternalActorProfile>][])(
    'a change of %s publishes exactly one event for the account',
    async (_label, change) => {
      const profile = nextProfile();
      const userId = await registered(profile);

      await refresh({ ...profile, ...change });

      expect(published()).toEqual([userId]);
    },
  );

  it('the changed column really moved (display name, bio, pronouns, kind)', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);

    await refresh({
      ...profile,
      displayName: 'Ada Renamed',
      bio: 'a new bio',
      pronouns: 'she_her',
      actor: { type: 'Group' },
    });

    // Several fields in ONE refresh: one event, not one per field or per id.
    expect(published()).toEqual([userId]);
    const row = await storedUser(userId);
    expect(row.bio).toBe('a new bio');
    expect(row.kind).not.toBe('personal');
    expect(row.nameDisplay ?? row.nameFirst).toBe('Ada Renamed');
  });

  it('several changes at once publish one event', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);

    await refresh({
      ...profile,
      displayName: 'Ada Again',
      bio: 'again',
      links: [{ title: 'Other', url: 'https://other.test/' }],
      evidenceLinks: ['https://instagram.com/ada'],
    });

    expect(published()).toEqual([userId]);
  });

  it('clearing the unavailable tombstone publishes', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    await getDb()
      .update(users)
      .set({ federationUnavailableAt: new Date(), federationUnavailableReason: 'gone' })
      .where(eq(users.id, userId));

    await refresh(profile);

    expect(published()).toEqual([userId]);
    expect((await storedUser(userId)).unavailableAt).toBeNull();
  });

  it('clearing a legacy remote-URL avatar publishes', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    await getDb()
      .update(users)
      .set({ avatar: 'https://cdn.example/legacy.png' })
      .where(eq(users.id, userId));

    await refresh(profile);

    expect(published()).toEqual([userId]);
    expect((await storedUser(userId)).avatar).toBeNull();
  });

  it('a change made by another writer since the last refresh is put back, and published', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    // Someone else wrote the row (and published their own event); the source
    // still says otherwise, so this refresh changes it back.
    await getDb().update(users).set({ bio: 'edited elsewhere' }).where(eq(users.id, userId));

    await refresh(profile);

    expect(published()).toEqual([userId]);
    expect((await storedUser(userId)).bio).toBe('the bio');
  });

  it('a source actor row written elsewhere is compared too', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    await getDb()
      .update(externalIdentityActors)
      .set({ transportAcct: 'someone-else@relay.test' })
      .where(eq(externalIdentityActors.actorUri, profile.actorUri));

    await refresh(profile);

    expect(published()).toEqual([userId]);
  });

  it('an identity row written elsewhere is compared too', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    await getDb()
      .update(externalIdentities)
      .set({ evidenceLinks: ['https://instagram.com/someone'] })
      .where(eq(externalIdentities.canonicalAcct, profile.username));

    await refresh(profile);

    expect(published()).toEqual([userId]);
  });

  it('links Clarity is still fetching are not written, and an otherwise identical refresh publishes nothing', async () => {
    const profile = nextProfile();
    await registered(profile);
    resolveLinksMock.mockResolvedValueOnce({
      documents: new Map(),
      pending: [{ url: 'https://ada.test/new', status: 'queued' }],
    });

    await refresh({ ...profile, links: [{ title: 'Site', url: 'https://ada.test/new' }] });

    expect(published()).toEqual([]);
  });

  it('fails open: a links write that failed publishes', async () => {
    const profile = nextProfile();
    const userId = await registered(profile);
    resolveLinksMock.mockRejectedValueOnce(new Error('clarity down'));

    await refresh(profile);

    expect(published()).toEqual([userId]);
  });

  describe('Instagram and Threads: the Meta proof is not compared, so they always publish', () => {
    // Routed-transport discovery for these networks runs in the background;
    // it must not reach the network (nor outlive the test).
    let webfingerSpy: jest.SpyInstance;
    beforeEach(() => {
      webfingerSpy = jest
        .spyOn(federationService, 'resolveWebFingerResource')
        .mockResolvedValue(null);
    });
    afterEach(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      webfingerSpy.mockRestore();
    });

    function metaProfile(network: 'threads.net' | 'instagram.com', stableId?: string) {
      counter += 1;
      const local = `meta${Date.now().toString(36)}${counter}`;
      return {
        ...nextProfile(),
        actorUri: `https://bridge.example/meta/${network}/${local}`,
        domain: network,
        username: `${local}@${network}`,
        transportAcct: `${local}@bridge.example`,
        links: [],
        ...(stableId ? { stableId } : {}),
      };
    }

    it('an identical Threads refresh still publishes one event', async () => {
      const profile = metaProfile('threads.net');
      await refresh(profile);
      const userId = published()[0];
      mockCacheInvalidate.mockClear();

      await refresh({ ...profile });

      expect(published()).toEqual([userId]);
    });

    it('a deferred Instagram owner refresh (nothing registered) still publishes', async () => {
      const profile = metaProfile('instagram.com', `instagram:pk:${Date.now()}`);
      await refresh(profile);
      const userId = published()[0];
      mockCacheInvalidate.mockClear();

      // The pinned identity has no current owner observation: registration defers.
      expect(await refresh({ ...profile, displayName: 'Changed' })).toBeNull();

      expect(published()).toEqual([userId]);
    });
  });
});
