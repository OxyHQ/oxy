import { logger } from '../../utils/logger';
import { UNRESOLVABLE_HANDLE_TTL_SECONDS } from '../federation/unresolvableHandles';
/**
 * Federation Service — resolveAndUpsert fast + eventually-fresh, against a REAL
 * Postgres.
 *
 * Covers the Bluesky-style refresh contract:
 *  - A FRESH cached federated user is returned immediately with NO remote
 *    WebFinger / actor fetch / avatar download (never blocks the caller).
 *  - A STALE cached user is still returned immediately, but schedules a
 *    background refresh that re-fetches the actor, downloads the avatar, writes
 *    the new file id to the user, and invalidates the user cache.
 *  - The background refresh is throttled (storm guard): a second resolve within
 *    the min-interval does not launch another refresh.
 *  - A failing background refresh never throws out of resolveAndUpsert.
 *
 * ## Why every write assertion reads the row back
 *
 * Drizzle keys `set()` by column PROPERTY and silently ignores an unknown key,
 * so a write keyed by a dotted path like `'name.first'` writes NOTHING and
 * throws NOTHING. An assertion on the write's PAYLOAD would pass anyway. Every
 * write assertion below therefore reads the row back and checks `name_first`
 * really moved — the same row `routes/federation.ts` and `routes/profiles.ts`
 * read.
 *
 * The storm guard uses module-level state keyed by actor URI, which persists
 * across tests in this file. Each test therefore uses a UNIQUE handle/actor so
 * the in-flight set and last-attempt map never collide between cases.
 *
 * MOCKED, because each is a collaborator this file is not about: `userCache`
 * (invalidation is asserted, not exercised), the asset/S3 services (federated
 * avatar storage), and `safeFetch` (all outbound traffic).
 */

const mockCacheInvalidate = jest.fn();
const mockAssetFileContentExists = jest.fn();
const mockAssetUploadFileDirect = jest.fn();
const mockAssetDeleteFile = jest.fn();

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

// AssetService / S3 are reached when federated avatar storage is verified or
// repaired. Keep the mock stateful so tests can exercise both usable and
// missing local storage without touching AWS.
jest.mock('../assetService', () => ({
  __esModule: true,
  AssetService: class {
    fileContentExists(...args: unknown[]) {
      return mockAssetFileContentExists(...args);
    }

    uploadFileDirect(...args: unknown[]) {
      return mockAssetUploadFileDirect(...args);
    }

    deleteFile(...args: unknown[]) {
      return mockAssetDeleteFile(...args);
    }
  },
}));
jest.mock('../s3Service', () => ({
  __esModule: true,
  createS3Service: jest.fn(() => ({})),
}));

// All outbound federation traffic now goes through @oxy.so/core/server's
// DNS-pinned safeFetch. Mock it so tests drive the response (and assert the
// SSRF guard rejects private/non-https targets) without real network I/O.
const mockSafeFetch = jest.fn();
const mockAcquireAvatarOriginLease = jest.fn(() => Promise.resolve(0));
const mockClearAvatarOriginFailures = jest.fn(() => Promise.resolve());
const mockRecordAvatarOriginRateLimit = jest.fn(() => Promise.resolve(30_000));
class FakeSsrfRejection extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SsrfRejection';
  }
}
jest.mock('@oxy.so/core/server', () => ({
  __esModule: true,
  ...jest.requireActual('@oxy.so/core/server'),
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
  SsrfRejection: FakeSsrfRejection,
}));
jest.mock('../federation/avatarFetchBackpressure', () => ({
  acquireAvatarOriginLease: (...args: unknown[]) => mockAcquireAvatarOriginLease(...args),
  clearAvatarOriginFailures: (...args: unknown[]) => mockClearAvatarOriginFailures(...args),
  recordAvatarOriginRateLimit: (...args: unknown[]) => mockRecordAvatarOriginRateLimit(...args),
}));

import { Readable } from 'stream';
import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { externalIdentities, externalIdentityActors } from '../../db/schema/externalIdentities';
import { federationService, isOwnFederationDomain } from '../federation.service';

/**
 * Build a fake SafeFetchResult whose `.response` is a real Node Readable stream
 * (what safeFetch yields), so the service's streaming/byte-cap readers run for
 * real against controlled bytes.
 */
function makeSafeFetchResult(
  status: number,
  headers: Record<string, string>,
  body: Buffer | string = Buffer.alloc(0),
): {
  status: number;
  headers: Record<string, string>;
  finalUrl: string;
  response: Readable & { destroy: () => void };
} {
  const buffer = typeof body === 'string' ? Buffer.from(body) : body;
  const stream = Readable.from([buffer]) as Readable & { destroy: () => void };
  return { status, headers, finalUrl: 'https://cdn.example/final', response: stream };
}

const DOMAIN = 'mastodon.social';
const NEW_AVATAR_URL = 'https://cdn.example/avatar-new.png';

let actorCounter = 0;

interface Fixture {
  handle: string;
  actorUri: string;
  domain: string;
}

function nextFixture(domain: string = DOMAIN): Fixture {
  actorCounter += 1;
  const local = `alice${actorCounter}`;
  return {
    handle: `${local}@${domain}`,
    actorUri: `https://${domain}/users/${local}`,
    domain,
  };
}

/**
 * Insert a cached federated actor exactly as `resolveAndUpsert` would find one.
 *
 * Rows are NEVER deleted afterwards: the throwaway database is shared by the
 * whole run, and suites that bracket a global COUNT (`platformStats`) assume
 * counts only grow — a cleanup delete makes the service's count fall below the
 * bracket's floor and fails a suite this file has nothing to do with. Every
 * fixture is uniquely named instead, so nothing here depends on the table's
 * contents.
 *
 * `updated_at` is written EXPLICITLY: the staleness decision reads it, and the
 * column's `defaultNow()` would otherwise pin every fixture to "just written"
 * and make the stale cases untestable.
 */
async function seedFederatedUser(
  fx: Fixture,
  ageMs: number,
  over: Partial<typeof users.$inferInsert> = {},
): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({
      type: 'federated',
      username: fx.handle,
      federationActorUri: fx.actorUri,
      federationDomain: fx.domain,
      avatar: 'stored-file-id',
      updatedAt: new Date(Date.now() - ageMs),
      ...over,
    })
    .returning({ id: users.id });
  if (
    (!over.username || over.username.toLowerCase() === fx.handle.toLowerCase()) &&
    !over.federationDomain
  ) {
    await getDb()
      .insert(externalIdentities)
      .values({ canonicalAcct: fx.handle.toLowerCase(), userId: row.id, network: fx.domain });
    await getDb()
      .insert(externalIdentityActors)
      .values({
        actorUri: fx.actorUri,
        canonicalAcct: fx.handle.toLowerCase(),
        transportAcct: `${fx.handle.split('@')[0].toLowerCase()}@${new URL(fx.actorUri).hostname.replace(/^www\./, '')}`,
        protocol: 'activitypub',
      });
  }
  return row.id;
}

/** The columns a write assertion reads back. */
async function storedUser(userId: string) {
  const [row] = await getDb()
    .select({
      id: users.id,
      type: users.type,
      username: users.username,
      nameFirst: users.nameFirst,
      bio: users.bio,
      description: users.description,
      avatar: users.avatar,
      color: users.color,
      actorUri: users.federationActorUri,
      domain: users.federationDomain,
      lastResolvedAt: users.federationLastResolvedAt,
      lastAvatarFetchedAt: users.federationLastAvatarFetchedAt,
      avatarETag: users.federationAvatarETag,
      avatarLastModified: users.federationAvatarLastModified,
      unavailableAt: users.federationUnavailableAt,
      unavailableReason: users.federationUnavailableReason,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** The row for an actor URI, which is what the upsert keys on. */
async function storedByActorUri(actorUri: string) {
  const [row] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.federationActorUri, actorUri))
    .limit(1);
  if (!row) return null;
  return storedUser(row.id);
}

const FRESH_AGE_MS = 60 * 1000; // 1 minute — well under the 24h stale window
const STALE_AGE_MS = 48 * 60 * 60 * 1000; // 48h — older than STALE_MS (24h)

function mockUploadedFile(fileId: string) {
  return { id: fileId };
}

function resetAssetMocks(): void {
  mockAssetFileContentExists.mockResolvedValue(true);
  mockAssetUploadFileDirect.mockResolvedValue(mockUploadedFile('uploaded-file-id'));
  mockAssetDeleteFile.mockResolvedValue(undefined);
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

/**
 * The service's two fire-and-forget workers. Both are private; the spies below
 * call straight through and exist only to CAPTURE the promise each scheduled
 * job returns.
 */
interface BackgroundWorkers {
  refreshFederatedUser(...args: unknown[]): Promise<void>;
  downloadAvatarForUser(...args: unknown[]): Promise<void>;
}
let refreshWorkerSpy: jest.SpyInstance<Promise<void>, unknown[]>;
let avatarWorkerSpy: jest.SpyInstance<Promise<void>, unknown[]>;

beforeEach(() => {
  const workers = federationService as unknown as BackgroundWorkers;
  refreshWorkerSpy = jest.spyOn(workers, 'refreshFederatedUser');
  avatarWorkerSpy = jest.spyOn(workers, 'downloadAvatarForUser');
});

afterEach(async () => {
  // A job must never outlive its test: it would write rows and call spies
  // after the next test's `clearAllMocks`.
  await settleBackgroundWork();
  refreshWorkerSpy.mockRestore();
  avatarWorkerSpy.mockRestore();
});

/**
 * Wait until every background job scheduled so far has FINISHED, by awaiting
 * the jobs themselves.
 *
 * Both schedulers start their job synchronously, so once the call that
 * schedules one returns, its promise is already in `mock.results`. This used to
 * poll the row for one field instead, and that was a race: `refreshFederatedUser`
 * writes `name_first` in `registerExternalIdentity` BEFORE it reads the stored
 * validators and calls `downloadAndStoreAvatar`, so a poll keyed on the name
 * could return while the avatar download had not happened yet (CI, 2026-09-25:
 * "Number of calls: 0"). The same shape hid behind every cache-invalidation
 * assertion, which runs after the write a poll saw. The poll also gave up
 * silently after a second, so a slow runner failed on a later assertion.
 *
 * Loops because a job may schedule another; the trailing flush lets the
 * scheduler's `.finally` clear its in-flight entry, which the storm-guard test
 * depends on.
 */
async function settleBackgroundWork(): Promise<void> {
  let awaited = 0;
  for (;;) {
    const jobs = [refreshWorkerSpy, avatarWorkerSpy].flatMap((spy) =>
      spy.mock.results.map((result) => result.value as Promise<void>),
    );
    if (jobs.length === awaited) return;
    awaited = jobs.length;
    await Promise.allSettled(jobs);
    await flushMicrotasks();
  }
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('FederationService.resolveAndUpsert (fast + eventually-fresh)', () => {
  let webfingerSpy: jest.SpyInstance;
  let actorSpy: jest.Mock;
  let actorResultSpy: jest.SpyInstance;
  let avatarSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    resetAssetMocks();
    mockAcquireAvatarOriginLease.mockResolvedValue(0);
    mockRecordAvatarOriginRateLimit.mockResolvedValue(30_000);
    webfingerSpy = jest.spyOn(federationService, 'resolveWebFingerResource');
    // The resolve path reads the source through `fetchActorProfileResult`; the
    // tests script the profile it yields (null: the source refused).
    actorSpy = jest.fn();
    actorResultSpy = jest
      .spyOn(federationService, 'fetchActorProfileResult')
      .mockImplementation(async (...args: [string, string?]) => {
        const fetched = await actorSpy(...args);
        return fetched
          ? { ok: true as const, profile: fetched }
          : {
              ok: false as const,
              failure: {
                operation: 'resolve_external_identity' as const,
                phase: 'actor_fetch' as const,
                reason: 'http_status' as const,
                httpStatus: 404,
              },
            };
      });
    avatarSpy = jest
      .spyOn(federationService, 'downloadAndStoreAvatar')
      .mockResolvedValue({ fileId: 'new-file-id', notModified: false, color: '#ee4b16' });
  });

  afterEach(() => {
    webfingerSpy.mockRestore();
    actorResultSpy.mockRestore();
    avatarSpy.mockRestore();
  });

  it('returns a fresh cached user immediately without any remote I/O', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue(null);

    const userId = await seedFederatedUser(fx, FRESH_AGE_MS);

    const result = await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();

    // The cached row is handed back as the account document — `_id` is the
    // account id, which is what every caller re-reads by.
    expect(result?._id).toBe(userId);
    expect(result?.username).toBe(fx.handle);
    expect(mockAssetFileContentExists).toHaveBeenCalledWith('stored-file-id');
    expect(webfingerSpy).not.toHaveBeenCalled();
    expect(actorSpy).not.toHaveBeenCalled();
    expect(avatarSpy).not.toHaveBeenCalled();
    expect(mockCacheInvalidate).not.toHaveBeenCalled();
  });

  it('returns an archived cached user without scheduling background refresh', async () => {
    const fx = nextFixture();
    const userId = await seedFederatedUser(fx, STALE_AGE_MS, { accountStatus: 'archived' });

    const result = await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();

    expect(result?._id).toBe(userId);
    expect(webfingerSpy).not.toHaveBeenCalled();
    expect(actorSpy).not.toHaveBeenCalled();
    expect(avatarSpy).not.toHaveBeenCalled();
    expect(mockCacheInvalidate).not.toHaveBeenCalled();
  });

  it('returns the stale user immediately and runs a background refresh that updates avatar/name/bio + invalidates cache', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Updated',
      avatarUrl: NEW_AVATAR_URL,
      bio: 'fresh bio',
    });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS);

    const result = await federationService.resolveAndUpsert(fx.handle);
    expect(result?._id).toBe(userId); // returned synchronously, before the refresh resolves

    await settleBackgroundWork();

    expect(actorSpy).toHaveBeenCalledWith(fx.actorUri, fx.handle);
    expect(avatarSpy).toHaveBeenCalledWith(
      NEW_AVATAR_URL,
      'stored-file-id',
      { etag: undefined, lastModified: undefined },
      userId,
    );

    // The ROW, not the call payload. A write keyed by the dotted path
    // `'name.first'` instead of the `nameFirst` property writes nothing here,
    // and this assertion is what says so.
    const row = await storedUser(userId);
    expect(row).toMatchObject({
      nameFirst: 'Alice Updated',
      bio: 'fresh bio',
      description: 'fresh bio',
      avatar: 'new-file-id',
    });
    expect(row?.lastResolvedAt).toBeInstanceOf(Date);
    expect(mockCacheInvalidate).toHaveBeenCalledWith(userId);
  });

  it('clears a stale bio when the remote actor profile is legitimately empty', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Updated',
      avatarUrl: undefined,
      bio: '',
    });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS, { bio: 'stale bridge boilerplate' });

    await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();

    const row = await storedUser(userId);
    expect(row?.bio).toBeNull();
    expect(row?.description).toBeNull();
  });

  it('clears the unavailable tombstone on a successful background refresh', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Back',
      avatarUrl: undefined,
      bio: undefined,
    });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationUnavailableAt: new Date(),
      federationUnavailableReason: 'gone',
    });

    await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();

    // Clearing is a write of NULL — "available" is what NULL means on these two
    // columns.
    const row = await storedUser(userId);
    expect(row?.unavailableAt).toBeNull();
    expect(row?.unavailableReason).toBeNull();
  });

  it('returns a fresh cached user but refreshes in the background when its stored avatar object is missing', async () => {
    const fx = nextFixture();
    mockAssetFileContentExists.mockResolvedValue(false);
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Repaired',
      avatarUrl: NEW_AVATAR_URL,
      bio: 'repaired bio',
    });

    const userId = await seedFederatedUser(fx, FRESH_AGE_MS);

    const result = await federationService.resolveAndUpsert(fx.handle);
    expect(result?._id).toBe(userId);

    await settleBackgroundWork();

    expect(mockAssetFileContentExists).toHaveBeenCalledWith('stored-file-id');
    expect(actorSpy).toHaveBeenCalledWith(fx.actorUri, fx.handle);
    expect(avatarSpy).toHaveBeenCalledWith(
      NEW_AVATAR_URL,
      'stored-file-id',
      { etag: undefined, lastModified: undefined },
      userId,
    );
    expect((await storedUser(userId))?.nameFirst).toBe('Alice Repaired');
  });

  it('replays the STORED conditional-request validators on a background refresh', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Conditional',
      avatarUrl: NEW_AVATAR_URL,
      bio: undefined,
    });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationAvatarETag: '"etag-stored"',
      federationAvatarLastModified: 'Wed, 21 Oct 2025 07:28:00 GMT',
    });

    await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();

    // The validators live in `federation_avatar_etag` /
    // `federation_avatar_last_modified` COLUMNS, not on the account document's
    // `federation` key (which carries only actorUri/domain). Reading them off
    // that key would compile — through the index signature — and be `undefined`
    // forever, turning every background refresh into an unconditional
    // re-download of an unchanged image.
    expect(avatarSpy).toHaveBeenCalledWith(
      NEW_AVATAR_URL,
      'stored-file-id',
      { etag: '"etag-stored"', lastModified: 'Wed, 21 Oct 2025 07:28:00 GMT' },
      userId,
    );
  });

  it('throttles repeated background refreshes for the same actor (storm guard)', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice',
      avatarUrl: NEW_AVATAR_URL,
      bio: 'bio',
    });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS);
    await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();
    expect(actorSpy).toHaveBeenCalledTimes(1);

    // Second resolve within REFRESH_MIN_INTERVAL_MS must NOT launch another
    // refresh. The row is aged back so staleness ALONE would schedule one —
    // otherwise this would pass for the wrong reason.
    await getDb()
      .update(users)
      .set({ updatedAt: new Date(Date.now() - STALE_AGE_MS) })
      .where(eq(users.id, userId));

    await federationService.resolveAndUpsert(fx.handle);
    await settleBackgroundWork();
    expect(actorSpy).toHaveBeenCalledTimes(1);
  });

  it('does the first-time blocking fetch when no cached user exists', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice',
      avatarUrl: NEW_AVATAR_URL,
      bio: 'bio',
    });

    const result = await federationService.resolveAndUpsert(fx.handle);
    const userId = result?._id ?? '';

    expect(webfingerSpy).toHaveBeenCalledWith(fx.handle);
    expect(actorSpy).toHaveBeenCalledWith(fx.actorUri, fx.handle);
    await settleBackgroundWork();
    expect(avatarSpy).toHaveBeenCalledWith(
      NEW_AVATAR_URL,
      undefined,
      { etag: undefined, lastModified: undefined },
      userId,
    );

    const row = await storedUser(userId);
    expect(row).toMatchObject({
      type: 'federated',
      username: fx.handle,
      actorUri: fx.actorUri,

      domain: fx.domain,
      nameFirst: 'Alice',
      bio: 'bio',
      description: 'bio',
      avatar: 'new-file-id',
      // A federated account wears its avatar's colour.
      color: '#ee4b16',
      unavailableAt: null,
      unavailableReason: null,
    });
    expect(row?.lastResolvedAt).toBeInstanceOf(Date);
    expect(mockCacheInvalidate).toHaveBeenCalledWith(userId);

    // Identity returns promptly; the shared avatar worker fills media later.
    expect((await storedUser(userId))?.avatar).toBe('new-file-id');
  });

  it('upserts onto the EXISTING row when the actor URI is already known', async () => {
    const fx = nextFixture();
    // Seeded under a DIFFERENT username/domain, so the cached-user lookup
    // misses and the insert path is taken — it must then collide on
    // `users_federation_actor_uri_key` and update rather than duplicate.
    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      username: `stale-${actorCounter}@elsewhere.example`,
      federationDomain: 'elsewhere.example',
    });

    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockResolvedValue({
      actorUri: fx.actorUri,
      transportAcct: fx.handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      domain: fx.domain,
      username: fx.handle,
      displayName: 'Alice Moved',
      avatarUrl: undefined,
      bio: undefined,
    });

    const result = await federationService.resolveAndUpsert(fx.handle);

    // One row, updated — never a second row for the same actor.
    expect(result?._id).toBe(userId);
    expect(await storedByActorUri(fx.actorUri)).toMatchObject({
      id: userId,
      username: fx.handle,
      domain: fx.domain,
      nameFirst: 'Alice Moved',
    });
  });

  it('keeps the canonical WebFinger handle when the actor is served from www', async () => {
    actorCounter += 1;
    const handle = `mosseri${actorCounter}@threads.net`;
    const actorUri = `https://www.threads.net/ap/users/mosseri${actorCounter}/`;

    webfingerSpy.mockResolvedValue({ actorUri, subjectAcct: handle });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: 'threads.net',
      username: handle,
      transportAcct: handle,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Adam Mosseri',
      avatarUrl: undefined,
      bio: 'Threads profile',
    });

    await federationService.resolveAndUpsert(`@${handle}`);

    expect(webfingerSpy).toHaveBeenCalledWith(handle);
    expect(actorSpy).toHaveBeenCalledWith(actorUri, handle);
    expect(await storedByActorUri(actorUri)).toMatchObject({
      type: 'federated',
      username: handle,
      actorUri,
      domain: 'threads.net',
    });
  });

  it('ignores a WebFinger subject that does not resolve back to the same actor', async () => {
    actorCounter += 1;
    const requestedHandle = `attacker${actorCounter}@evil.example`;
    const spoofedHandle = `victim${actorCounter}@trusted.example`;
    const actorUri = `https://evil.example/users/attacker${actorCounter}`;

    webfingerSpy.mockImplementation(async (acct: string) => {
      if (acct === requestedHandle) {
        return { actorUri, subjectAcct: spoofedHandle };
      }
      if (acct === spoofedHandle) {
        return { actorUri: 'https://trusted.example/users/victim', subjectAcct: spoofedHandle };
      }
      return null;
    });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: 'evil.example',
      username: requestedHandle,
      transportAcct: requestedHandle,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Evil Attacker',
      avatarUrl: undefined,
      bio: 'not a trusted.example user',
    });

    await federationService.resolveAndUpsert(requestedHandle);

    expect(webfingerSpy).toHaveBeenCalledWith(requestedHandle);
    expect(webfingerSpy).toHaveBeenCalledWith(spoofedHandle);
    expect(actorSpy).toHaveBeenCalledWith(actorUri, requestedHandle);
    // The stored row keeps the REQUESTED identity, never the spoofed subject.
    expect(await storedByActorUri(actorUri)).toMatchObject({
      username: requestedHandle,

      domain: 'evil.example',
    });
  });

  it('uses the WebFinger subject when the requested handle is a www alias', async () => {
    actorCounter += 1;
    const requestedHandle = `mosseri${actorCounter}@www.threads.net`;
    const canonicalHandle = `mosseri${actorCounter}@threads.net`;
    const actorUri = `https://www.threads.net/ap/users/mosseri${actorCounter}/alias`;

    webfingerSpy.mockResolvedValue({ actorUri, subjectAcct: canonicalHandle });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: 'threads.net',
      username: canonicalHandle,
      transportAcct: canonicalHandle,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Adam Mosseri',
      avatarUrl: undefined,
      bio: 'Threads profile',
    });

    await federationService.resolveAndUpsert(`@${requestedHandle}`);

    expect(webfingerSpy).toHaveBeenCalledWith(requestedHandle);
    expect(actorSpy).toHaveBeenCalledWith(actorUri, canonicalHandle);
    expect(await storedByActorUri(actorUri)).toMatchObject({
      type: 'federated',
      username: canonicalHandle,

      actorUri,
      domain: 'threads.net',
    });
  });

  it('finds a cached actor whose stored username differs only by CASE', async () => {
    const fx = nextFixture();
    const userId = await seedFederatedUser(fx, FRESH_AGE_MS, {
      username: fx.handle.toUpperCase(),
    });

    const result = await federationService.resolveAndUpsert(fx.handle);

    // The lookup is written against the expression `users_username_key` is
    // built on (`lower(btrim(username))`). A plain `username = $1` is
    // correct-looking, case-SENSITIVE, and would miss this row — then upsert a
    // duplicate actor beside it.
    expect(result?._id).toBe(userId);
    expect(webfingerSpy).not.toHaveBeenCalled();
  });

  it('does not repeat a failed discovery of an unknown handle within the window', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue(null);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect(await federationService.resolveAndUpsert(fx.handle)).toBeNull();
      expect(await federationService.resolveAndUpsert(fx.handle)).toBeNull();
      expect(webfingerSpy).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + UNRESOLVABLE_HANDLE_TTL_SECONDS * 1000 + 1);
      webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
      actorSpy.mockResolvedValue(null);
      expect(await federationService.resolveAndUpsert(fx.handle)).toBeNull();
      expect(webfingerSpy).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('serves a just-discovered bridged account on every handle form, without asking the bridge again', async () => {
    actorCounter += 1;
    const local = `elctrix${actorCounter}`;
    const actorUri = `https://bird.makeup/users/${local}`;
    webfingerSpy.mockResolvedValue({ actorUri, subjectAcct: `${local}@bird.makeup` });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: 'x.com',
      username: `${local}@x.com`,
      transportAcct: `${local}@bird.makeup`,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Rita',
      bio: '',
    });

    const discovered = await federationService.resolveExternalIdentity({
      handle: `@${local.toUpperCase()}@X.com`,
    });
    expect(discovered?.externalIdentity).toMatchObject({
      canonicalAcct: `${local}@x.com`,
      actorUri,
    });

    // bird.makeup now answers 404, as it does for most requests to a fresh mirror.
    webfingerSpy.mockResolvedValue(null);
    actorSpy.mockResolvedValue(null);
    webfingerSpy.mockClear();
    actorSpy.mockClear();
    for (const handle of [`@${local}@x.com`, `${local.toUpperCase()}@x.com`]) {
      const resolved = await federationService.resolveExternalIdentity({ handle });
      expect(resolved?.user.id).toBe(discovered?.user.id);
    }
    expect(webfingerSpy).not.toHaveBeenCalled();
    expect(actorSpy).not.toHaveBeenCalled();
  });

  it('does not remember a failed discovery through a bridge whose 404 is intermittent', async () => {
    actorCounter += 1;
    const local = `flaky${actorCounter}`;
    const actorUri = `https://bird.makeup/users/${local}`;
    webfingerSpy.mockResolvedValueOnce(null);
    expect(await federationService.resolveAndUpsert(`${local}@x.com`)).toBeNull();

    webfingerSpy.mockResolvedValue({ actorUri, subjectAcct: `${local}@bird.makeup` });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: 'x.com',
      username: `${local}@x.com`,
      transportAcct: `${local}@bird.makeup`,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Flaky',
      bio: '',
    });
    expect((await federationService.resolveAndUpsert(`${local}@x.com`))?.username).toBe(
      `${local}@x.com`,
    );
  });

  it('registers the routed bridge of an account first seen through another bridge', async () => {
    actorCounter += 1;
    const local = `twobridges${actorCounter}`;
    const other = `https://mastox.eu/users/${local}`;
    const routed = `https://bird.makeup/users/${local}`;
    const profileOf = (actorUri: string, host: string) => ({
      actorUri,
      domain: 'x.com',
      username: `${local}@x.com`,
      transportAcct: `${local}@${host}`,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Two Bridges',
      bio: '',
    });
    webfingerSpy.mockImplementation(async (acct: string) =>
      acct === `${local}@bird.makeup` ? { actorUri: routed, subjectAcct: acct } : null,
    );
    actorSpy.mockImplementation(async (actorUri: string) =>
      actorUri === other
        ? profileOf(other, 'mastox.eu')
        : actorUri === routed
          ? profileOf(routed, 'bird.makeup')
          : null,
    );

    await federationService.resolveExternalIdentity({ actorUri: other });

    const transports = async () =>
      (
        await getDb()
          .select({ actorUri: externalIdentityActors.actorUri })
          .from(externalIdentityActors)
          .where(eq(externalIdentityActors.canonicalAcct, `${local}@x.com`))
      )
        .map((row) => row.actorUri)
        .sort();
    for (let attempt = 0; attempt < 50 && (await transports()).length < 2; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await transports()).toEqual([routed, other].sort());
  });

  it('never consults the failed-discovery cache for a handle it already stores', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue(null);
    expect(await federationService.resolveAndUpsert(fx.handle)).toBeNull();
    const userId = await seedFederatedUser(fx, FRESH_AGE_MS);
    expect((await federationService.resolveAndUpsert(fx.handle))?._id).toBe(userId);
  });

  it('never throws out of resolveAndUpsert when the background refresh rejects', async () => {
    const fx = nextFixture();
    webfingerSpy.mockResolvedValue({ actorUri: fx.actorUri, subjectAcct: fx.handle });
    actorSpy.mockRejectedValue(new Error('remote down'));

    const userId = await seedFederatedUser(fx, STALE_AGE_MS);

    const result = await federationService.resolveAndUpsert(fx.handle);
    expect(result?._id).toBe(userId);
    await settleBackgroundWork();

    expect(mockCacheInvalidate).not.toHaveBeenCalled();
    // The cached row survives a failed refresh untouched.
    expect((await storedUser(userId))?.avatar).toBe('stored-file-id');
  });

  it('returns a relabelled identity resolved by bridge handle without clobbering username/domain', async () => {
    actorCounter += 1;
    const bridgeDomain = 'bird.makeup';
    const networkDomain = 'x.com';
    const local = `wired${actorCounter}`;
    const bridgeHandle = `${local}@${bridgeDomain}`;
    const relabelledHandle = `${local}@${networkDomain}`;
    const actorUri = `https://${bridgeDomain}/users/${local}`;

    webfingerSpy.mockResolvedValue({ actorUri, subjectAcct: bridgeHandle });
    actorSpy.mockResolvedValue({
      actorUri,
      domain: bridgeDomain,
      username: bridgeHandle,
      transportAcct: bridgeHandle,
      protocol: 'activitypub',
      evidenceLinks: [],
      displayName: 'Wired',
      bio: 'bridge bio',
    });

    const userId = await seedFederatedUser(
      { handle: relabelledHandle, actorUri, domain: networkDomain },
      FRESH_AGE_MS,
    );

    const result = await federationService.resolveAndUpsert(bridgeHandle);
    await settleBackgroundWork();

    expect(result?._id).toBe(userId);
    expect(result?.username).toBe(relabelledHandle);
    expect(actorSpy).not.toHaveBeenCalled();

    const row = await storedUser(userId);
    expect(row?.username).toBe(relabelledHandle);
    expect(row?.domain).toBe(networkDomain);
  });

  // ----------------------------------------------------------------------
  // Own-domain guard: `<localpart>@oxy.so` is a NON-ENTITY. On Oxy's own apex
  // the only valid identity is the bare local handle (`nate`); the
  // domain-qualified form `@nate@oxy.so` must never resolve and must never be
  // surfaced, so it can't look like a second representation of the local user.
  // Resolution short-circuits to null BEFORE any DB lookup, WebFinger/actor
  // fetch, or upsert.
  // ----------------------------------------------------------------------

  it('returns null for an own-domain handle without any WebFinger or upsert', async () => {
    actorCounter += 1;
    const ownHandle = `nate${actorCounter}@oxy.so`;

    const result = await federationService.resolveAndUpsert(ownHandle);

    expect(result).toBeNull();
    expect(webfingerSpy).not.toHaveBeenCalled();
    expect(actorSpy).not.toHaveBeenCalled();
    // No `type: 'federated'` shadow row was minted for the own-apex handle.
    // Scoped to THIS handle rather than to the whole apex: the throwaway
    // database is shared by the run, so a global absence would be asserting
    // something about other suites.
    const [shadow] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, ownHandle))
      .limit(1);
    expect(shadow).toBeUndefined();
  });

  it('short-circuits an own-domain handle regardless of a leading @ or letter case', async () => {
    const result = await federationService.resolveAndUpsert('@NATE@oxy.so');

    expect(result).toBeNull();
    expect(webfingerSpy).not.toHaveBeenCalled();
    expect(actorSpy).not.toHaveBeenCalled();
  });
});

/**
 * scheduleAvatarRefresh — off-request-path avatar download.
 *
 * The in-memory throttle map (_lastAvatarAttemptAt) is keyed by user id and
 * persists across tests in this process; each test seeds its own row, so its id
 * is unique and cross-test coalescing cannot happen.
 */
describe('FederationService.scheduleAvatarRefresh (off request path)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSafeFetch.mockReset();
    resetAssetMocks();
  });

  it('skips the forced re-download when lastAvatarFetchedAt is within the throttle window', async () => {
    const fx = nextFixture();
    const avatarSpy = jest
      .spyOn(federationService, 'downloadAndStoreAvatar')
      .mockResolvedValue({ fileId: 'should-not-be-used', notModified: false });

    // Persisted authority: avatar was fetched 1 minute ago — inside the 5min window.
    const userId = await seedFederatedUser(fx, FRESH_AGE_MS, {
      federationLastAvatarFetchedAt: new Date(Date.now() - 60 * 1000),
    });
    const before = await storedUser(userId);

    federationService.scheduleAvatarRefresh(
      userId,
      'https://cdn.example/avatar.png',
      'stored-file-id',
      { force: true },
    );
    await settleBackgroundWork();

    // Forced refresh inside the window is a no-op: no download, no write.
    expect(avatarSpy).not.toHaveBeenCalled();
    expect(mockCacheInvalidate).not.toHaveBeenCalled();
    expect(await storedUser(userId)).toEqual(before);

    avatarSpy.mockRestore();
  });

  it('on 304 Not Modified: skips re-upload, advances lastAvatarFetchedAt and publishes nothing', async () => {
    const fx = nextFixture();
    const avatarUrl = 'https://cdn.example/avatar-304.png';

    // No spy on downloadAndStoreAvatar — exercise the REAL conditional-request
    // logic against a mocked safeFetch that returns 304 for a conditional request.
    mockSafeFetch.mockImplementation(
      (_url: string, init?: { headers?: Record<string, string> }) => {
        // The stored validators must be replayed as conditional headers.
        expect(init?.headers?.['If-None-Match']).toBe('"etag-v1"');
        expect(init?.headers?.['If-Modified-Since']).toBe('Wed, 21 Oct 2025 07:28:00 GMT');
        return Promise.resolve(makeSafeFetchResult(304, {}));
      },
    );

    // Stale by time so a forced refresh actually runs, but with stored validators.
    const fetchedAt = new Date(Date.now() - 10 * 60 * 1000); // 10min ago, outside window
    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationLastAvatarFetchedAt: fetchedAt,
      federationAvatarETag: '"etag-v1"',
      federationAvatarLastModified: 'Wed, 21 Oct 2025 07:28:00 GMT',
    });

    federationService.scheduleAvatarRefresh(userId, avatarUrl, 'stored-file-id', { force: true });
    await settleBackgroundWork();

    expect(mockSafeFetch).toHaveBeenCalledTimes(1);

    // 304 → the avatar file id is UNCHANGED but the fetch clock advanced.
    const row = await storedUser(userId);
    expect(row?.avatar).toBe('stored-file-id');
    expect(row?.lastAvatarFetchedAt?.getTime()).toBeGreaterThan(fetchedAt.getTime());
    // Only the fetch clock moved: no app can see that, so no invalidation is
    // published (it used to be one `oxy:user:invalidate` per unchanged avatar).
    expect(mockCacheInvalidate).not.toHaveBeenCalled();
  });

  it('on 304 Not Modified with a missing local object: retries without validators and repairs the avatar file', async () => {
    const fx = nextFixture();
    const avatarUrl = 'https://cdn.example/avatar-repair.png';
    mockAssetFileContentExists.mockResolvedValue(false);
    mockAssetUploadFileDirect.mockResolvedValue(mockUploadedFile('repaired-file-id'));

    mockSafeFetch
      .mockImplementationOnce((_url: string, init?: { headers?: Record<string, string> }) => {
        expect(init?.headers?.['If-None-Match']).toBe('"etag-v1"');
        expect(init?.headers?.['If-Modified-Since']).toBe('Wed, 21 Oct 2025 07:28:00 GMT');
        return Promise.resolve(makeSafeFetchResult(304, {}));
      })
      .mockImplementationOnce((_url: string, init?: { headers?: Record<string, string> }) => {
        expect(init?.headers?.['If-None-Match']).toBeUndefined();
        expect(init?.headers?.['If-Modified-Since']).toBeUndefined();
        return Promise.resolve(
          makeSafeFetchResult(
            200,
            {
              'content-type': 'image/png',
              etag: '"etag-v2"',
              'last-modified': 'Thu, 22 Oct 2025 07:28:00 GMT',
            },
            Buffer.concat([
              Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
              Buffer.from('png-bytes'),
            ]),
          ),
        );
      });

    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationLastAvatarFetchedAt: new Date(Date.now() - 10 * 60 * 1000),
      federationAvatarETag: '"etag-v1"',
      federationAvatarLastModified: 'Wed, 21 Oct 2025 07:28:00 GMT',
    });

    federationService.scheduleAvatarRefresh(userId, avatarUrl, 'stored-file-id', { force: true });
    await settleBackgroundWork();

    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    expect(mockAssetFileContentExists).toHaveBeenCalledWith('stored-file-id');
    expect(mockAssetUploadFileDirect).toHaveBeenCalledWith(
      userId,
      expect.any(Buffer),
      'image/png',
      expect.stringMatching(/^federated-avatar-[a-f0-9]+\.png$/),
      'public',
      {
        source: 'federation',
        role: 'avatar',
        remoteUrl: avatarUrl,
      },
    );

    expect(await storedUser(userId)).toMatchObject({
      avatar: 'repaired-file-id',
      avatarETag: '"etag-v2"',
      avatarLastModified: 'Thu, 22 Oct 2025 07:28:00 GMT',
    });
    expect(mockCacheInvalidate).toHaveBeenCalledWith(userId);
  });

  it('advances the fetch clock but keeps the avatar when the download fails', async () => {
    const fx = nextFixture();
    const avatarSpy = jest
      .spyOn(federationService, 'downloadAndStoreAvatar')
      .mockResolvedValue({ fileId: null, notModified: false });

    const fetchedAt = new Date(Date.now() - 10 * 60 * 1000);
    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationLastAvatarFetchedAt: fetchedAt,
    });

    federationService.scheduleAvatarRefresh(
      userId,
      'https://cdn.example/broken.png',
      'stored-file-id',
      { force: true },
    );
    await settleBackgroundWork();

    // The clock advances so a forced refresh cannot hammer a broken remote on
    // every request, and the existing avatar is never clobbered with null.
    const row = await storedUser(userId);
    expect(row?.avatar).toBe('stored-file-id');
    expect(row?.lastAvatarFetchedAt?.getTime()).toBeGreaterThan(fetchedAt.getTime());
    // The avatar was kept as it was: nothing to publish.
    expect(mockCacheInvalidate).not.toHaveBeenCalled();

    avatarSpy.mockRestore();
  });

  /** Run one forced avatar refresh of a stale-clock user whose download answers `downloaded`. */
  async function refreshAvatarWith(
    downloaded: Awaited<ReturnType<typeof federationService.downloadAndStoreAvatar>>,
    over: Partial<typeof users.$inferInsert> = {},
  ) {
    const fx = nextFixture();
    const avatarSpy = jest
      .spyOn(federationService, 'downloadAndStoreAvatar')
      .mockResolvedValue(downloaded);
    const userId = await seedFederatedUser(fx, STALE_AGE_MS, {
      federationLastAvatarFetchedAt: new Date(Date.now() - 10 * 60 * 1000),
      ...over,
    });
    federationService.scheduleAvatarRefresh(
      userId,
      'https://cdn.example/a.png',
      storedAvatarFileIdOf(over.avatar),
      { force: true },
    );
    await settleBackgroundWork();
    avatarSpy.mockRestore();
    return userId;
  }
  function storedAvatarFileIdOf(avatar: string | null | undefined) {
    return avatar === undefined ? 'stored-file-id' : (avatar ?? undefined);
  }

  it('a new mirror publishes exactly one invalidation', async () => {
    const userId = await refreshAvatarWith({ fileId: 'a-new-file-id', notModified: false });

    expect((await storedUser(userId))?.avatar).toBe('a-new-file-id');
    expect(mockCacheInvalidate.mock.calls).toEqual([[userId]]);
  });

  it('a re-download the asset store deduplicated to the stored file publishes nothing', async () => {
    const userId = await refreshAvatarWith({ fileId: 'stored-file-id', notModified: false });

    expect((await storedUser(userId))?.avatar).toBe('stored-file-id');
    expect(mockCacheInvalidate).not.toHaveBeenCalled();
  });

  it('the same file with a new seed colour publishes once (the colour is visible)', async () => {
    const userId = await refreshAvatarWith(
      { fileId: 'stored-file-id', notModified: false, color: '#123456' },
      { avatar: 'stored-file-id', color: '#abcdef' },
    );

    expect((await storedUser(userId))?.color).toBe('#123456');
    expect(mockCacheInvalidate.mock.calls).toEqual([[userId]]);
  });

  it('a new file and a new colour in one refresh publish once', async () => {
    const userId = await refreshAvatarWith(
      { fileId: 'another-file-id', notModified: false, color: '#123456' },
      { avatar: 'stored-file-id', color: '#abcdef' },
    );

    expect(await storedUser(userId)).toMatchObject({ avatar: 'another-file-id', color: '#123456' });
    expect(mockCacheInvalidate.mock.calls).toEqual([[userId]]);
  });

  it('a failed download that clears a legacy remote-URL avatar publishes', async () => {
    const userId = await refreshAvatarWith(
      { fileId: null, notModified: false },
      { avatar: 'https://cdn.example/legacy.png' },
    );

    expect((await storedUser(userId))?.avatar).toBeNull();
    expect(mockCacheInvalidate.mock.calls).toEqual([[userId]]);
  });
});

describe('FederationService SSRF guards', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSafeFetch.mockReset();
    resetAssetMocks();
    mockAcquireAvatarOriginLease.mockResolvedValue(0);
    mockRecordAvatarOriginRateLimit.mockResolvedValue(30_000);
  });

  it('enforces https-only: an http avatar URL is rejected before reaching safeFetch', async () => {
    const result = await federationService.downloadAndStoreAvatar('http://cdn.example/avatar.png');

    expect(result).toEqual({
      fileId: null,
      notModified: false,
      failure: 'permanent',
      reason: 'not_https',
    });
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('drops an avatar when safeFetch rejects the target as a private/blocked address', async () => {
    mockSafeFetch.mockRejectedValue(new FakeSsrfRejection('hostname resolves to blocked range'));

    const result = await federationService.downloadAndStoreAvatar(
      'https://private.example/avatar.png',
    );

    expect(result).toEqual({
      fileId: null,
      notModified: false,
      failure: 'transient',
      reason: 'transport',
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('records a 429 cooldown from Retry-After and does not upload the response', async () => {
    const avatarUrl = 'https://limited.example/avatar.png';
    mockSafeFetch.mockResolvedValue(makeSafeFetchResult(429, { 'retry-after': '120' }));

    const result = await federationService.downloadAndStoreAvatar(avatarUrl);

    expect(result).toEqual({
      fileId: null,
      notModified: false,
      failure: 'transient',
      reason: 'rate_limited',
      httpStatus: 429,
    });
    expect(mockRecordAvatarOriginRateLimit).toHaveBeenCalledWith(avatarUrl, '120');
    expect(mockClearAvatarOriginFailures).not.toHaveBeenCalled();
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('defers a fetch while its remote origin is cooling down', async () => {
    const avatarUrl = 'https://limited.example/deferred.png';
    mockAcquireAvatarOriginLease.mockResolvedValue(45_000);

    const result = await federationService.downloadAndStoreAvatar(avatarUrl);

    expect(result).toEqual({
      fileId: null,
      notModified: false,
      failure: 'transient',
      reason: 'origin_cooldown',
    });
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('returns null from WebFinger when safeFetch rejects the resource host as private', async () => {
    mockSafeFetch.mockRejectedValue(new FakeSsrfRejection('literal ip in blocked range'));

    await expect(
      federationService.resolveWebFingerResource('alice@trusted.example'),
    ).resolves.toBeNull();

    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('rejects oversized avatars via the content-length pre-check before buffering or upload', async () => {
    mockSafeFetch.mockResolvedValue(
      makeSafeFetchResult(
        200,
        {
          'content-type': 'image/png',
          'content-length': String(26 * 1024 * 1024),
        },
        Buffer.alloc(64),
      ),
    );

    const result = await federationService.downloadAndStoreAvatar('https://cdn.example/huge.png');

    expect(result).toEqual({
      fileId: null,
      etag: undefined,
      lastModified: undefined,
      notModified: false,
      failure: 'permanent',
      reason: 'too_large',
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });

  it('rejects avatars whose streamed body exceeds the byte cap even without content-length', async () => {
    mockSafeFetch.mockResolvedValue(
      makeSafeFetchResult(200, { 'content-type': 'image/png' }, Buffer.alloc(26 * 1024 * 1024)),
    );

    const result = await federationService.downloadAndStoreAvatar(
      'https://cdn.example/streamed-huge.png',
    );

    expect(result).toEqual({
      fileId: null,
      etag: undefined,
      lastModified: undefined,
      notModified: false,
      failure: 'permanent',
      reason: 'too_large',
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(mockAssetUploadFileDirect).not.toHaveBeenCalled();
  });
});

describe('isOwnFederationDomain', () => {
  it('accepts the apex domain case-insensitively', () => {
    expect(isOwnFederationDomain('oxy.so')).toBe(true);
    expect(isOwnFederationDomain('OXY.SO')).toBe(true);
  });

  it('accepts a leading www. alias of the apex domain', () => {
    expect(isOwnFederationDomain('www.oxy.so')).toBe(true);
    expect(isOwnFederationDomain('WWW.OXY.SO')).toBe(true);
  });

  it('rejects unrelated domains', () => {
    expect(isOwnFederationDomain('mastodon.social')).toBe(false);
    expect(isOwnFederationDomain('www.mastodon.social')).toBe(false);
  });
});

/**
 * `fetchActorProfile` decides the handle a federated actor is STORED under, and
 * the upsert that follows keys on `federationActorUri`. So a hint the caller
 * did not have to prove is a rewrite of whichever existing actor it names.
 *
 * `verifiedAccountForResolution` only verifies the WebFinger subject when it
 * DISAGREES with the requested handle; when they agree it returns the requested
 * handle unchecked, and both sides are controlled by whoever hosts the
 * WebFinger endpoint. These cases pin that the hint must be vouched for by the
 * actor's own host before it can decide the stored identity.
 */
describe('FederationService.fetchActorProfile — the stored handle needs a vouched hint', () => {
  beforeEach(() => {
    mockSafeFetch.mockReset();
  });

  /** An actor document as a remote host would serve it. */
  function actorDoc(
    actorUri: string,
    preferredUsername: string,
    extra: Record<string, unknown> = {},
  ) {
    return JSON.stringify({
      id: actorUri,
      inbox: `${actorUri}/inbox`,
      preferredUsername,
      name: preferredUsername,
      ...extra,
    });
  }

  function serveActor(
    actorUri: string,
    preferredUsername: string,
    extra?: Record<string, unknown>,
  ) {
    // A fresh stream per request: a body is read once.
    mockSafeFetch.mockImplementation(async () =>
      makeSafeFetchResult(
        200,
        { 'content-type': 'application/activity+json' },
        actorDoc(actorUri, preferredUsername, extra),
      ),
    );
  }

  it('refuses a hint from a host the actor does not vouch for', async () => {
    // The attack: `evil.example` serves WebFinger for `victim@evil.example`
    // whose self link names a REAL actor on another host. Nothing verified that
    // handle, so it must not become the identity the actor is stored under —
    // the upsert keys on the actor URI and would relabel the real account.
    const actorUri = 'https://mastodon.social/users/victim';
    serveActor(actorUri, 'victim');

    const profile = await federationService.fetchActorProfile(actorUri, 'victim@evil.example');

    expect(profile).not.toBeNull();
    expect(profile?.username).toBe('victim@mastodon.social');
    expect(profile?.domain).toBe('mastodon.social');
  });

  it('honours a hint whose domain IS the actor host', async () => {
    // Positive control. Without this, a `fetchActorProfile` that had broken
    // into ignoring every hint would pass the case above and read as a fix.
    const actorUri = 'https://mastodon.social/users/alice';
    serveActor(actorUri, 'alice');

    const profile = await federationService.fetchActorProfile(actorUri, 'alice@mastodon.social');

    expect(profile?.username).toBe('alice@mastodon.social');
    expect(profile?.domain).toBe('mastodon.social');
  });

  it('returns the document it verified beside the profile, for the resolve answer', async () => {
    const actorUri = 'https://mastodon.social/users/carol';
    serveActor(actorUri, 'carol', { image: { type: 'Image', url: 'https://cdn.example/b.png' } });

    expect(await federationService.fetchActorProfileResult(actorUri)).toMatchObject({
      ok: true,
      document: {
        id: actorUri,
        inbox: `${actorUri}/inbox`,
        image: { url: 'https://cdn.example/b.png' },
      },
    });
  });

  it('derives a bridge identity from the actor Official assertion', async () => {
    // The case the hint exists for: `bird.makeup` republishes X accounts, and
    // `FEDERATION_BRIDGE_TRUST` records that this API accepts it as vouching
    // for `x.com`. The derived identity must survive, not collapse back to the
    // bridge copy.
    const actorUri = 'https://bird.makeup/users/nasa';
    serveActor(actorUri, 'nasa', {
      attachment: [
        { name: 'Official', value: '<a href="https://x.com/nasa" rel="me">Official</a>' },
      ],
    });

    const profile = await federationService.fetchActorProfile(actorUri, 'nasa@x.com');

    expect(profile?.username).toBe('nasa@x.com');
    expect(profile?.domain).toBe('x.com');
  });

  it('expands t.co links in the bio', async () => {
    const actorUri = 'https://bird.makeup/users/someone';
    const doc = actorDoc(actorUri, 'someone', {
      summary: 'site <a href="https://t.co/abc123">https://t.co/abc123</a>',
    });
    mockSafeFetch.mockImplementation(async (url: string) =>
      url === 'https://t.co/abc123'
        ? makeSafeFetchResult(301, { location: 'https://example.com/' })
        : makeSafeFetchResult(200, { 'content-type': 'application/activity+json' }, doc),
    );

    const profile = await federationService.fetchActorProfile(actorUri);

    expect(profile?.bio).toBe('site https://example.com/');
  });

  it('falls back to the actor document’s own webfinger field, not to a rejected hint', async () => {
    // Ordering matters: a rejected hint must behave exactly like an ABSENT one,
    // so the actor's self-asserted `webfinger` is next — never the hint.
    const actorUri = 'https://mastodon.social/users/bob';
    serveActor(actorUri, 'bob', { webfinger: 'bob@mastodon.social' });

    const profile = await federationService.fetchActorProfile(actorUri, 'bob@evil.example');

    expect(profile?.username).toBe('bob@mastodon.social');
    expect(profile?.domain).toBe('mastodon.social');
  });
});

describe('federation source failure diagnostics', () => {
  const uri = 'https://remote.example/users/diagnostic';
  beforeEach(() => {
    mockSafeFetch.mockReset();
    jest.mocked(logger.warn).mockClear();
    jest.mocked(logger.info).mockClear();
  });

  it.each([404, 429])(
    'classifies HTTP %i without changing nullable profile behavior',
    async (status) => {
      mockSafeFetch.mockImplementation(async () => makeSafeFetchResult(status, {}));
      expect(await federationService.fetchActorProfileResult(uri)).toEqual({
        ok: false,
        failure: {
          operation: 'resolve_external_identity',
          phase: 'actor_fetch',
          reason: 'http_status',
          actorUri: uri,
          httpStatus: status,
        },
      });
      expect(mockSafeFetch).toHaveBeenCalledTimes(1);
      expect(await federationService.fetchActorProfile(uri)).toBeNull();
    },
  );

  it('retries an intermittent bridge 404 before it counts, and still fails a mirror that stays gone', async () => {
    const bridged = 'https://bird.makeup/users/flaky';
    mockSafeFetch.mockResolvedValue(makeSafeFetchResult(404, {}));
    expect(await federationService.fetchActorProfileResult(bridged)).toMatchObject({
      ok: false,
      failure: { httpStatus: 404 },
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(3);
    mockSafeFetch.mockReset();
    mockSafeFetch
      .mockResolvedValueOnce(makeSafeFetchResult(404, {}))
      .mockResolvedValueOnce(makeSafeFetchResult(429, {}));
    expect(await federationService.fetchActorProfileResult(bridged)).toMatchObject({
      ok: false,
      failure: { httpStatus: 429 },
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not JSON', 'unreadable_document'],
    [JSON.stringify({ id: uri }), 'missing_actor_fields'],
    [JSON.stringify({ id: uri + '/different', inbox: uri + '/inbox' }), 'actor_id_mismatch'],
    [
      JSON.stringify({ id: uri, inbox: uri + '/inbox', preferredUsername: 'invalid@name' }),
      'identity_policy_rejected',
    ],
  ])('reports malformed source classification for %s', async (body, reason) => {
    mockSafeFetch.mockResolvedValue(makeSafeFetchResult(200, {}, body));
    expect(await federationService.fetchActorProfileResult(uri)).toMatchObject({
      ok: false,
      failure: { reason },
    });
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps failures isolated across simultaneous actor requests', async () => {
    const other = uri + '-other';
    mockSafeFetch.mockImplementation(async (url: string) =>
      makeSafeFetchResult(url === uri ? 404 : 429, {}),
    );
    const results = await Promise.all([
      federationService.fetchActorProfileResult(uri),
      federationService.fetchActorProfileResult(other),
    ]);
    expect(results).toMatchObject([
      { ok: false, failure: { actorUri: uri, httpStatus: 404 } },
      { ok: false, failure: { actorUri: other, httpStatus: 429 } },
    ]);
    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
  });

  it('never logs query secrets or raw transport exceptions', async () => {
    mockSafeFetch.mockRejectedValue(new Error('PRIVATE_EXCEPTION_PAYLOAD'));
    const result = await federationService.fetchActorProfileResult(
      uri + '?token=PRIVATE_QUERY#PRIVATE_FRAGMENT',
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { actorUri: uri, reason: 'transport_unavailable' },
    });
    const logs = JSON.stringify(jest.mocked(logger.warn).mock.calls);
    expect(logs).not.toContain('PRIVATE_');
    expect(logs).toContain('Federation identity resolution failed');
  });

  it('does not leak a selector query during the existing signed-fetch fallback', async () => {
    mockSafeFetch.mockImplementation(async () => makeSafeFetchResult(503, {}));
    expect(
      await federationService.fetchActorProfileResult(uri + '?token=PRIVATE_QUERY'),
    ).toMatchObject({
      ok: false,
      failure: { httpStatus: 503, actorUri: uri },
    });
    expect(
      JSON.stringify([jest.mocked(logger.warn).mock.calls, jest.mocked(logger.info).mock.calls]),
    ).not.toContain('PRIVATE_QUERY');
    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, '', 'webfinger_fetch', 'http_status'],
    [200, 'not JSON', 'webfinger_document', 'unreadable_document'],
    [200, '{}', 'webfinger_document', 'missing_self_link'],
  ])(
    'records WebFinger failure %s %s without changing its public return',
    async (status, body, phase, reason) => {
      mockSafeFetch.mockResolvedValue(makeSafeFetchResult(status, {}, body));
      expect(
        await federationService.resolveWebFingerResource('diagnostic@remote.example'),
      ).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        'Federation identity resolution failed',
        expect.objectContaining({
          operation: 'resolve_external_identity',
          acct: 'diagnostic@remote.example',
          phase,
          reason,
        }),
      );
    },
  );
});

describe('FederationService.resolveExternalIdentity — an unknown Bluesky handle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetAssetMocks();
  });

  /** Bluesky's AppView: `handle` resolves to `did`, whose profile names `handle` back. */
  function mockBluesky(handle: string, did: string, displayName = 'Frente') {
    mockSafeFetch.mockImplementation(async (url: string) => {
      const json = { 'content-type': 'application/json' };
      if (url.includes('com.atproto.identity.resolveHandle'))
        return new URL(url).searchParams.get('handle') === handle
          ? makeSafeFetchResult(200, json, JSON.stringify({ did }))
          : makeSafeFetchResult(400, json, '{}');
      if (url.includes('app.bsky.actor.getProfile'))
        return makeSafeFetchResult(200, json, JSON.stringify({ did, handle, displayName }));
      return makeSafeFetchResult(404, {});
    });
  }

  it.each([
    [
      'a custom-domain handle',
      (n: number) => `frente${n}.example`,
      (h: string) => `${h}@bsky.social`,
    ],
    [
      'a bsky.social handle',
      (n: number) => `frente${n}.bsky.social`,
      (h: string) => h.replace('.bsky.social', '@bsky.social'),
    ],
  ])('discovers %s through its DID', async (_label, makeHandle, acctOf) => {
    actorCounter += 1;
    const handle = makeHandle(actorCounter);
    const did = `did:plc:frente${actorCounter}`;
    mockBluesky(handle, did);

    for (const input of [handle, acctOf(handle)]) {
      const resolved = await federationService.resolveExternalIdentity({ handle: input });
      expect(resolved?.externalIdentity).toMatchObject({
        actorUri: did,
        canonicalAcct: acctOf(handle),
      });
    }
  });

  it("names an account whose handle does not verify by its DID, never Bluesky's shared sentinel", async () => {
    for (const did of [
      `did:plc:unverified${++actorCounter}`,
      `did:plc:unverified${++actorCounter}`,
    ]) {
      mockBluesky('handle.invalid', did);
      const resolved = await federationService.resolveExternalIdentity({ handle: did });
      expect(resolved?.externalIdentity.canonicalAcct).toBe(`${did}@bsky.social`);
    }
  });

  it('background-refreshes a stale cached Bluesky account through its DID', async () => {
    actorCounter += 1;
    const handle = `frente${actorCounter}.bsky.social`;
    const did = `did:plc:frente${actorCounter}`;
    mockBluesky(handle, did);
    const resolved = await federationService.resolveExternalIdentity({ handle });
    const userId = resolved?.externalIdentity.userId ?? '';
    await getDb()
      .update(users)
      .set({ updatedAt: new Date(Date.now() - STALE_AGE_MS) })
      .where(eq(users.id, userId));

    mockBluesky(handle, did, 'Frente Renamed');
    await federationService.resolveAndUpsert(handle);
    await settleBackgroundWork();

    expect((await storedUser(userId))?.nameFirst).toBe('Frente Renamed');
  });
});
