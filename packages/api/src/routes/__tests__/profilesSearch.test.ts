import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
/**
 * `GET /profiles/search` against a REAL Postgres.
 *
 * People search is a PUBLIC, unauthenticated surface, so three properties are
 * load-bearing and each is asserted against stored rows rather than against a
 * query object:
 *
 *  - **The gate.** Archived, `restricted`-tier and private accounts must not
 *    appear — including via the federated prepend, which re-reads the resolved
 *    actor and re-applies the same predicate.
 *  - **The order.** Relevance tier first (exact handle, username prefix, name
 *    exact, name prefix, substring, description), then native before
 *    federated, most-reputable first, shorter username, `id` as the FINAL
 *    tiebreaker. The last key is what makes the order STRICT, and a
 *    strict order is what makes offset pagination safe; a page that repeats one
 *    row while skipping another corrupts an infinite scroll with no error.
 *  - **The total.** `count(*) over ()` is evaluated before `LIMIT`, so it
 *    describes the whole match set, not the page.
 *
 * The old suite read `$match` / `$sort` stages back out of a mocked
 * `User.aggregate` — it asserted a pipeline was BUILT a certain way and never
 * that a row was excluded.
 *
 * Every test scopes itself with a unique token so the shared test database
 * (other suites seed users too) cannot influence a result.
 *
 * The `/profiles/resolve` cases this file also carried moved to
 * `profilesResolve.test.ts`, which owns that route end to end.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { userResponseSchema, safeParseContract } from '@oxy.so/contracts';

const mockResolveAndUpsert = jest.fn();

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveViewerId: (): string | undefined => undefined,
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { federationService } from '../../services/federation.service';
import profilesRouter from '../profiles';
import { registerExternalIdentity } from '../../services/externalIdentityRegistry.service';

interface SearchResponse {
  status: number;
  raw: string;
  body: {
    data?: Array<Record<string, unknown>>;
    pagination?: { total: number; limit: number; offset: number; hasMore: boolean };
  };
}

let server: http.Server;

function search(query: string, params: Record<string, string> = {}): Promise<SearchResponse> {
  const address = server.address() as AddressInfo;
  const queryString = new URLSearchParams({ query, ...params });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'GET',
        host: '127.0.0.1',
        port: address.port,
        path: `/profiles/search?${queryString.toString()}`,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            raw,
            body: raw.length > 0 ? JSON.parse(raw) : {},
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await insertAccountFixtures(fields, { id: users.id });
  return row.id;
}

/** A search term no row seeded by another test or suite can match. */
function token(): string {
  return `t${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function ids(res: SearchResponse): string[] {
  return (res.body.data ?? []).map((row) => row.id as string);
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
  mockResolveAndUpsert.mockReset();
  mockResolveAndUpsert.mockResolvedValue(null);
  jest
    .spyOn(federationService, 'resolveAndUpsert')
    .mockImplementation((...args) => mockResolveAndUpsert(...args));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /profiles/search — discoverability gate', () => {
  it('excludes an archived account while returning an active one that matches identically', async () => {
    const term = token();
    const visible = await account({ username: `active${term}` });
    await account({ username: `archived${term}`, accountStatus: 'archived' });

    const res = await search(term);

    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([visible]);
    expect(res.body.pagination?.total).toBe(1);
  });

  it('excludes a restricted-tier account while returning trusted and default-tier matches', async () => {
    const term = token();
    const trusted = await account({ username: `trusted${term}`, reputationTier: 'trusted' });
    const untiered = await account({ username: `untiered${term}` });
    await account({ username: `restricted${term}`, reputationTier: 'restricted' });

    const res = await search(term);

    expect(ids(res).sort()).toEqual([trusted, untiered].sort());
    expect(res.body.pagination?.total).toBe(2);
  });

  it('excludes a private account while returning a public one', async () => {
    const term = token();
    const publicUser = await account({ username: `public${term}` });
    await account({ username: `private${term}`, privacyIsPrivateAccount: true });

    const res = await search(term);

    expect(ids(res)).toEqual([publicUser]);
  });

  it('returns an empty page and total 0 when every match is gated out', async () => {
    const term = token();
    await account({ username: `archived${term}`, accountStatus: 'archived' });
    await account({ username: `restricted${term}`, reputationTier: 'restricted' });
    await account({ username: `private${term}`, privacyIsPrivateAccount: true });

    const res = await search(term);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.pagination?.total).toBe(0);
  });
});

describe('GET /profiles/search — account kind', () => {
  /**
   * PINS THE ECOSYSTEM-WIDE PRODUCT DECISION, ON THIS SURFACE.
   *
   * People search is BLIND to `users.kind` — `peopleSearchPredicate` has no kind
   * clause, so a bot and an organization are returned beside people here. Until
   * this case existed, every people-search test in the API seeded only
   * `personal` rows, which meant adding a kind clause (removing every bot,
   * organization and channel from every search surface at once) was a change CI
   * could not see. The mechanism is pinned in
   * `utils/__tests__/profileQuery.test.ts`; this pins that THIS ROUTE still runs
   * it, so a per-surface divergence fails too.
   *
   * This is the surface `@oxy.so/core`'s `searchProfiles` calls, so it is the one
   * every consuming app's people search resolves through.
   *
   * The private bot is the control: without it, "the bot came back" is also what
   * a route that had stopped applying the gate would produce.
   */
  it('returns bots, organizations and channels beside people', async () => {
    const term = token();
    const person = await account({ username: `person${term}`, kind: 'personal' });
    const bot = await account({ username: `bot${term}`, kind: 'bot' });
    const org = await account({ username: `org${term}`, kind: 'organization' });
    const channel = await account({ username: `channel${term}`, kind: 'channel' });
    await account({ username: `privbot${term}`, kind: 'bot', privacyIsPrivateAccount: true });

    const res = await search(term);

    expect(res.status).toBe(200);
    expect(ids(res).sort()).toEqual([person, bot, org, channel].sort());
    expect(res.body.pagination?.total).toBe(4);
  });
});

describe('GET /profiles/search — match surface', () => {
  it('matches on username, first name, last name and description — but not bio', async () => {
    const term = token();
    const byUsername = await account({ username: `u${term}` });
    const byFirst = await account({ username: `a${token()}`, nameFirst: `First${term}` });
    const byLast = await account({ username: `b${token()}`, nameLast: `Last${term}` });
    const byDescription = await account({
      username: `c${token()}`,
      description: `about ${term} here`,
    });
    const byBioOnly = await account({ username: `d${token()}`, bio: `bio mentions ${term}` });

    const res = await search(term);

    const returned = ids(res);
    expect(returned.sort()).toEqual([byUsername, byFirst, byLast, byDescription].sort());
    expect(returned).not.toContain(byBioOnly);
  });

  it('matches a partial word, as the unanchored regex it replaced did', async () => {
    const term = token();
    const id = await account({ username: `prefix${term}suffix` });

    const res = await search(term.slice(0, 8));

    expect(ids(res)).toContain(id);
  });

  it('is case-insensitive', async () => {
    const term = token();
    const id = await account({ username: `Mixed${term.toUpperCase()}` });

    const res = await search(term.toLowerCase());

    expect(ids(res)).toEqual([id]);
  });

  it('treats a LIKE wildcard in the query as a literal character', async () => {
    const term = token();
    const literal = await account({ username: `a%b${term}` });
    await account({ username: `axxb${term}` });

    const res = await search(`a%b${term}`);

    // If `%` widened the pattern, `axxb…` would match too.
    expect(ids(res)).toEqual([literal]);
  });

  it('400s an empty query', async () => {
    const res = await search('   ');

    expect(res.status).toBe(400);
  });

  it('finds a bridged account when the query is a pasted upstream profile URL', async () => {
    const marker = token();
    const bridged = await account({ username: `${marker}@x.com`, type: 'federated' });
    await account({
      username: `other${token()}`,
      description: `see https://x.com/${marker} for more`,
    });

    expect(ids(await search(`https://x.com/${marker}?s=20&t=abc`))).toEqual([bridged]);
    expect(ids(await search(`https://twitter.com/${marker}`))).toEqual([bridged]);
    expect(ids(await search(`https://mobile.x.com/${marker}`))).toEqual([bridged]);
  });
});

describe('GET /profiles/search — leading @ handling', () => {
  it('strips a single leading @ so a handle-style query matches the stored username', async () => {
    const term = token();
    const stored = `${term}.bsky.social@bsky.social`;
    const id = await account({ username: stored });

    const res = await search(`@${stored}`);

    expect(ids(res)).toContain(id);
  });

  it('finds a Bluesky account by the handle Bluesky shows for it', async () => {
    const term = token();
    const id = await account({ username: `${term}@bsky.social`, type: 'federated' });

    expect(ids(await search(`@${term}.bsky.social`))[0]).toBe(id);
    expect(ids(await search(`${term}.bsky.social`))[0]).toBe(id);
  });

  it('preserves a mid-string @ — it is the user@host separator, not a prefix', async () => {
    const term = token();
    const withHost = await account({ username: `${term}@mastodon.social` });
    await account({ username: `${term}nohost` });

    const res = await search(`@${term}@mastodon.social`);

    expect(ids(res)).toEqual([withHost]);
  });
});

describe('GET /profiles/search — accents and letter forms', () => {
  it.each(['facu diaz', 'facu d\u00edaz', 'FACU D\u00cdAZ', '@\uff26\uff41\uff43\uff55 Diaz'])(
    'finds an accented display name typed as %s',
    async (term) => {
      const marker = token();
      const id = await account({ nameDisplay: `Facu D\u00edaz${marker}` });

      const res = await search(`${term}${marker}`);

      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([id]);
      expect(res.body.pagination?.total).toBe(1);
    },
  );
});

describe('GET /profiles/search — ordering and pagination stability', () => {
  it('orders NATIVE accounts before FEDERATED ones in the same tier, regardless of rank', async () => {
    const term = token();
    const federatedHighRank = await account({
      username: `fed${term}`,
      type: 'federated',
      reputationRankWeight: 3,
    });
    const nativeLowRank = await account({ username: `nat${term}`, reputationRankWeight: 0.1 });

    const res = await search(term);

    expect(ids(res)).toEqual([nativeLowRank, federatedHighRank]);
  });

  it('orders by reputation rank descending within a tier', async () => {
    const term = token();
    const low = await account({ username: `low${term}`, reputationRankWeight: 0.2 });
    const high = await account({ username: `high${term}`, reputationRankWeight: 2.5 });
    const middle = await account({ username: `mid${term}`, reputationRankWeight: 1 });

    const res = await search(term);

    expect(ids(res)).toEqual([high, middle, low]);
  });

  it('breaks a full tie on id ascending, so the total order is STRICT', async () => {
    const term = token();
    const first = await account({ username: `a${term}`, reputationRankWeight: 1 });
    const second = await account({ username: `b${term}`, reputationRankWeight: 1 });
    const third = await account({ username: `c${term}`, reputationRankWeight: 1 });

    const res = await search(term);

    // Ascending id, not insertion order: uuid v7 ids minted in the same
    // millisecond order by their random tail. Lowercase hex sorts as uuid does.
    expect(ids(res)).toEqual([first, second, third].sort());
  });

  it('pages without duplicating or skipping a row across two offsets', async () => {
    const term = token();
    const seeded: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      seeded.push(await account({ username: `p${index}${term}`, reputationRankWeight: 1 }));
    }

    const page1 = await search(term, { limit: '3', offset: '0' });
    const page2 = await search(term, { limit: '3', offset: '3' });

    expect(ids(page1)).toHaveLength(3);
    expect(ids(page2)).toHaveLength(3);
    expect([...ids(page1), ...ids(page2)]).toEqual([...seeded].sort());
  });

  it('reports the total over the WHOLE match set, not the page', async () => {
    const term = token();
    for (let index = 0; index < 5; index += 1) {
      await account({ username: `n${index}${term}` });
    }

    const res = await search(term, { limit: '2', offset: '0' });

    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toEqual({ total: 5, limit: 2, offset: 0, hasMore: true });
  });
});

describe('GET /profiles/search — relevance tiers', () => {
  /**
   * One row per tier, seeded WORST tier first and with reputation INVERTED
   * (the worst match has the highest rank weight), so neither insertion order,
   * id order nor reputation can produce the expected order — only the tier can.
   */
  it('ranks exact handle, username prefix, name exact, name prefix, substring, description', async () => {
    const term = token();
    const description = await account({
      username: `d${token()}`,
      description: `writes about ${term} daily`,
      reputationRankWeight: 9,
    });
    const substring = await account({ username: `zz${term}zz`, reputationRankWeight: 8 });
    const nameWord = await account({
      username: `w${token()}`,
      nameDisplay: `Notas de ${term}`,
      reputationRankWeight: 7,
    });
    const namePrefix = await account({
      username: `p${token()}`,
      nameDisplay: `${term}son`,
      reputationRankWeight: 6.5,
    });
    const nameExact = await account({
      username: `n${token()}`,
      nameDisplay: term.toUpperCase(),
      reputationRankWeight: 6,
    });
    const fedPrefix = await account({
      username: `${term}hill@remote.example`,
      type: 'federated',
      reputationRankWeight: 5,
    });
    const localPrefix = await account({ username: `${term}isern`, reputationRankWeight: 4 });
    const fedExact = await account({
      username: `${term}@remote.example`,
      type: 'federated',
      reputationRankWeight: 3,
    });
    const localExact = await account({ username: term, reputationRankWeight: 0.1 });

    const res = await search(term);

    expect(ids(res)).toEqual([
      localExact,
      // A federated handle whose local part IS the term outranks every weaker
      // local match: relevance first, origin only within a tier.
      fedExact,
      localPrefix,
      fedPrefix,
      nameExact,
      // Both tier 3 (a name, or a later word of it, starts with the term):
      // within one tier the higher rank weight comes first.
      nameWord,
      namePrefix,
      substring,
      description,
    ]);
    expect(res.body.pagination?.total).toBe(9);
  });

  it('treats a leading @ and letter case as the same exact handle', async () => {
    const term = token();
    const prefix = await account({ username: `${term}a`, reputationRankWeight: 5 });
    const exact = await account({ username: term.toUpperCase(), reputationRankWeight: 0.1 });

    expect(ids(await search(`@${term}`))).toEqual([exact, prefix]);
  });

  it('ranks a full federated handle query as exact for that actor', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    const longer = await account({
      username: `${term}@remote.example.org`,
      type: 'federated',
      reputationRankWeight: 5,
    });
    const exact = await account({ username: handle, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: exact });

    expect(ids(await search(handle))).toEqual([exact, longer]);
  });

  it('puts the shorter username first when tier, origin and rank are equal', async () => {
    const term = token();
    const longer = await account({ username: `${term}diggitydawg`, reputationRankWeight: 1 });
    const shorter = await account({ username: `${term}hill`, reputationRankWeight: 1 });

    expect(ids(await search(term))).toEqual([shorter, longer]);
  });

  it('pages across tier boundaries without duplicating or skipping a row', async () => {
    const term = token();
    const expected = [
      await account({ username: term }),
      await account({ username: `${term}@remote.example`, type: 'federated' }),
      await account({ username: `${term}x` }),
      await account({ username: `u${token()}`, nameFirst: term }),
      await account({ username: `y${term}` }),
      await account({ username: `v${token()}`, description: `on ${term}` }),
    ];

    const pages = [];
    for (let offset = 0; offset < expected.length; offset += 2) {
      pages.push(...ids(await search(term, { limit: '2', offset: String(offset) })));
    }

    expect(pages).toEqual(expected);
  });
});

describe('GET /profiles/search — type and kind filters', () => {
  it('type=local returns only Oxy accounts and counts only them', async () => {
    const term = token();
    const local = await account({ username: `${term}local` });
    await account({ username: `${term}@remote.example`, type: 'federated' });
    const agent = await account({ username: `${term}agent`, type: 'agent' });

    const res = await search(term, { type: 'local' });

    expect(ids(res)).toEqual([local]);
    expect(res.body.pagination?.total).toBe(1);
    // The control: without the filter all three match.
    expect(ids(await search(term))).toHaveLength(3);
    expect(ids(await search(term, { type: 'agent' }))).toEqual([agent]);
  });

  it('type=local never runs remote discovery, even for a fediverse handle', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    const remote = await account({ username: `stored${term}remote`, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle, { type: 'local' });

    expect(mockResolveAndUpsert).not.toHaveBeenCalled();
    expect(ids(res)).toEqual([]);
  });

  it('type=federated still prepends the resolved actor', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    const remote = await account({ username: `stored${term}remote`, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    expect(ids(await search(handle, { type: 'federated' }))).toEqual([remote]);
  });

  it('kind keeps only that kind, and also gates the federated prepend', async () => {
    const term = token();
    const person = await account({ username: `${term}person`, kind: 'personal' });
    const bot = await account({ username: `${term}bot`, kind: 'bot' });

    expect(ids(await search(term, { kind: 'personal' }))).toEqual([person]);
    expect(ids(await search(term, { kind: 'bot' }))).toEqual([bot]);

    const handle = `${term}@remote.example`;
    const community = await account({
      username: `stored${term}community`,
      type: 'federated',
      kind: 'community',
    });
    mockResolveAndUpsert.mockResolvedValue({ _id: community });

    expect(ids(await search(handle, { kind: 'personal' }))).not.toContain(community);
    expect(ids(await search(handle, { kind: 'community' }))).toEqual([community]);
  });

  it('combines type and kind, and keeps the private-account gate', async () => {
    const term = token();
    const localPerson = await account({ username: `${term}a` });
    await account({ username: `${term}b`, kind: 'bot' });
    await account({ username: `${term}c@remote.example`, type: 'federated' });
    await account({ username: `${term}d`, privacyIsPrivateAccount: true });

    const res = await search(term, { type: 'local', kind: 'personal' });

    expect(ids(res)).toEqual([localPerson]);
    expect(res.body.pagination?.total).toBe(1);
  });

  it('400s an unknown type or kind instead of silently ignoring it', async () => {
    expect((await search('anything', { type: 'remote' })).status).toBe(400);
    expect((await search('anything', { kind: 'robot' })).status).toBe(400);
  });
});

describe('GET /profiles/search — federated prepend', () => {
  it('prepends a live resolved actor at the FRONT, ahead of the native page', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    // The native's username CONTAINS the queried handle, so the page query
    // returns it on its own merits and the assertion is about relative order.
    const native = await account({ username: `native${handle}` });
    // The resolved actor is stored under a username the page query cannot
    // match, so the prepend is the only path by which it can appear.
    const remote = await account({ username: `stored${term}remote`, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle);

    expect(mockResolveAndUpsert).toHaveBeenCalledWith(handle);
    expect(ids(res)[0]).toBe(remote);
    expect(ids(res)).toContain(native);
  });

  it('does NOT prepend an actor that resolves as restricted', async () => {
    const handle = `${token()}@remote.example`;
    const remote = await account({
      username: null,
      type: 'federated',
      reputationTier: 'restricted',
    });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle);

    expect(ids(res)).not.toContain(remote);
    expect(res.body.pagination?.total).toBe(0);
  });

  it('does NOT prepend an actor that resolves as archived', async () => {
    const handle = `${token()}@remote.example`;
    const remote = await account({ username: null, type: 'federated', accountStatus: 'archived' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle);

    expect(ids(res)).not.toContain(remote);
  });

  it('does NOT prepend an actor that resolves as a private account', async () => {
    const handle = `${token()}@remote.example`;
    const remote = await account({
      username: null,
      type: 'federated',
      privacyIsPrivateAccount: true,
    });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle);

    expect(ids(res)).not.toContain(remote);
  });

  it('never returns more than limit rows once a prepend lands', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    for (let index = 0; index < 3; index += 1) {
      await account({ username: `n${index}${handle}` });
    }
    const remote = await account({ username: `r${term}stored`, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle, { limit: '3' });

    expect(res.body.data).toHaveLength(3);
    expect(ids(res)[0]).toBe(remote);
  });

  it('does not duplicate an actor already present in the page', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    const remote = await account({ username: handle, type: 'federated' });
    mockResolveAndUpsert.mockResolvedValue({ _id: remote });

    const res = await search(handle);

    expect(ids(res)).toEqual([remote]);
    expect(res.body.pagination?.total).toBe(1);
  });

  it('never calls federation discovery for a plain (non-handle) query', async () => {
    const term = token();
    await account({ username: `plain${term}` });

    await search(term);

    expect(mockResolveAndUpsert).not.toHaveBeenCalled();
  });

  it('survives a discovery failure and still returns the local page', async () => {
    const term = token();
    const handle = `${term}@remote.example`;
    const native = await account({ username: `native${handle}` });
    mockResolveAndUpsert.mockRejectedValue(new Error('webfinger unreachable'));

    const res = await search(handle);

    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([native]);
  });
});

describe('GET /profiles/search — wire shape', () => {
  it('emits the complete public profile DTO for each row', async () => {
    const term = token();
    const id = await account({
      username: `shape${term}`,
      nameFirst: 'Shape',
      nameLast: 'Row',
      avatar: 'file_row',
      color: 'purple',
      bio: 'row bio',
      description: 'row description',
      verified: true,
    });
    const [stored] = await getDb()
      .select({ createdAt: users.createdAt, updatedAt: users.updatedAt })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);

    const res = await search(term);

    expect(res.body.data).toEqual([
      {
        id,
        username: `shape${term}`,
        name: { displayName: 'Shape Row', first: 'Shape', last: 'Row', full: 'Shape Row' },
        avatar: 'file_row',
        verified: true,
        bio: 'row bio',
        description: 'row description',
        color: 'purple',
        linksMetadata: [],
        pronouns: 'unspecified',
        createdAt: stored.createdAt.toISOString(),
        updatedAt: stored.updatedAt.toISOString(),
        // Standing is public; the other two gate columns are not. See
        // `publicUserProjection` on why publishing this one is safe.
        reputationTier: 'new',
        type: 'local',
        kind: 'personal',
        isFederated: false,
        fediverseSharing: true,
        _count: { followers: 0, following: 0 },
      },
    ]);
    expect(safeParseContract(userResponseSchema, res.body.data?.[0])).not.toBeNull();
  });
});

describe('GET /profiles/search — canonical identity pagination', () => {
  it('counts one proven person before pagination and restores separate sources after revocation', async () => {
    const term = token();
    const source = (network: string, other: string) => ({
      canonicalAcct: `${term}@${network}`,
      actorUri: `https://${network}/ap/users/${term}`,
      transportAcct: `${term}@${network}`,
      protocol: 'activitypub',
      stableId: `${network}:${term}`,
      profile: { displayName: term },
      evidenceLinks: [`https://${other}/${other === 'threads.net' ? '@' : ''}${term}`],
    });
    const instagram = source('instagram.com', 'threads.net');
    const first = await registerExternalIdentity(instagram);
    const linked = await registerExternalIdentity(source('threads.net', 'instagram.com'));
    // The canonical federated row's handle IS the term (relevance tier 0), so
    // the local account is given the exact username too: within one tier the
    // local account comes first, which is what fixes the page order here.
    const local = await account({ username: term });
    const page1 = await search(term, { limit: '1' });
    const page2 = await search(term, { limit: '1', offset: '1' });
    expect(ids(page1)).toEqual([local]);
    expect(ids(page2)).toEqual([linked.userId]);
    expect(page1.body.pagination?.total).toBe(2);
    expect(page2.body.pagination?.total).toBe(2);
    await getDb()
      .update(users)
      .set({ reputationTier: 'restricted' })
      .where(eq(users.id, first.userId));
    expect(ids(await search(term))).toEqual([local]);
    await getDb().update(users).set({ reputationTier: 'new' }).where(eq(users.id, first.userId));
    await registerExternalIdentity({ ...instagram, evidenceLinks: [] });
    expect((await search(term)).body.pagination?.total).toBe(3);
  });
});
