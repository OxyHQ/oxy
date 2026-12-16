/**
 * `/topics` against a REAL Postgres.
 *
 * Covers staff authorization, and proves the write side by reading the row
 * back — asserting a mocked call's ARGUMENTS would pass just as happily against
 * an update that matched no row.
 *
 * Two further risk surfaces: the response body (`_id`, no `__v`, `description` a string) and
 * the weighted OR-semantics search.
 *
 * MOCKED: the session `authMiddleware`, so a test can be staff or not without
 * minting a session, and the live-registry lookup of a service workload. A
 * service's token is really signed and goes through the real
 * `serviceAuthMiddleware`. Every topic row is real.
 */

import express from 'express';
import http from 'http';
import { eq, inArray } from '@oxy.so/db/drizzle';

const mockAuthMiddleware = jest.fn();

jest.mock('../../middleware/auth', () => ({
  ...jest.requireActual('../../middleware/auth'),
  authMiddleware: (...args: unknown[]) => mockAuthMiddleware(...args),
}));
jest.mock('../../services/liveServiceTokenAuthority.service', () => ({
  resolveLiveServiceTokenAuthority: async (payload: { authority?: string }) => ({
    principal: { authority: payload.authority },
    payload,
  }),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { signServiceTokenEd25519 } from '../../config/serviceTokenSigning';
import { topicPairCounts, topicRelations, topicVolumes } from '../../db/schema/topicRelations';
import { followTargets } from '../../db/schema/followTargets';
import { topics } from '../../db/schema/topics';
import topicsRouter from '../topics.routes';
import { topicService } from '../../services/TopicService';

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

function requestJson(
  target: http.Server,
  method: string,
  path: string,
  payload?: unknown,
  bearer?: string,
): Promise<JsonResponse> {
  const address = target.address();
  if (address === null || typeof address === 'string') {
    return Promise.reject(new Error('server not listening on a TCP port'));
  }
  const { port } = address;
  const body = payload === undefined ? '' : JSON.stringify(payload);

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: raw.length > 0 ? JSON.parse(raw) : {} });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

let server: http.Server;
let currentIsStaff = false;

/** Names this file inserted, removed between tests so none leaks into another. */
const insertedNames: string[] = [];

async function seedTopic(
  fields: Partial<typeof topics.$inferInsert> & { name: string; slug: string },
): Promise<string> {
  const [row] = await getDb()
    .insert(topics)
    .values({ displayName: fields.name, type: 'topic', source: 'seed', ...fields })
    .returning({ id: topics.id });
  insertedNames.push(fields.name);
  return row.id;
}

async function clearSeeded(): Promise<void> {
  const names = insertedNames.splice(0);
  if (names.length > 0) {
    await getDb().delete(topics).where(inArray(topics.name, names));
  }
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/topics', topicsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await clearSeeded();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  await closePostgres();
});

beforeEach(async () => {
  jest.clearAllMocks();
  await clearSeeded();
  currentIsStaff = false;
  mockAuthMiddleware.mockImplementation(
    (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { _id: 'user-id', id: 'user-id', isStaff: currentIsStaff };
      next();
    },
  );
});

describe('/topics write authorization', () => {
  it('rejects topic resolution for authenticated non-staff users', async () => {
    const res = await requestJson(server, 'POST', '/topics/resolve', {
      names: [{ name: 'Poisoned topic', type: 'topic' }],
    });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'Forbidden' });

    // The refusal must be a refusal to WRITE, not merely a refused response.
    const [row] = await getDb()
      .select({ id: topics.id })
      .from(topics)
      .where(eq(topics.name, 'poisoned topic'))
      .limit(1);
    expect(row).toBeUndefined();
  });

  it('allows staff users to resolve topic names', async () => {
    currentIsStaff = true;
    insertedNames.push('poisoned topic');

    const res = await requestJson(server, 'POST', '/topics/resolve', {
      names: [{ name: 'Poisoned topic', type: 'topic' }],
    });

    expect(res.status).toBe(200);
    // Keyed by the LOWERCASED name, and the row is really there.
    expect(res.body.topics).toMatchObject({ 'poisoned topic': { slug: 'poisoned-topic' } });

    const [row] = await getDb()
      .select({ name: topics.name, slug: topics.slug, source: topics.source })
      .from(topics)
      .where(eq(topics.name, 'poisoned topic'))
      .limit(1);
    expect(row).toEqual({ name: 'poisoned topic', slug: 'poisoned-topic', source: 'ai' });
  });

  it('rejects metadata updates for authenticated non-staff users', async () => {
    await seedTopic({ name: 'technology', slug: 'technology', displayName: 'Tech' });

    const res = await requestJson(server, 'PATCH', '/topics/technology', {
      displayName: 'Defaced',
      description: 'Poisoned global metadata',
    });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'Forbidden' });

    const [row] = await getDb()
      .select({ displayName: topics.displayName, description: topics.description })
      .from(topics)
      .where(eq(topics.slug, 'technology'))
      .limit(1);
    expect(row).toEqual({ displayName: 'Tech', description: null });
  });

  it('allows staff users to update topic metadata', async () => {
    await seedTopic({ name: 'technology', slug: 'technology', displayName: 'Tech' });
    currentIsStaff = true;

    const res = await requestJson(server, 'PATCH', '/topics/technology', {
      displayName: 'Technology',
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ slug: 'technology', displayName: 'Technology' });

    const [row] = await getDb()
      .select({ displayName: topics.displayName })
      .from(topics)
      .where(eq(topics.slug, 'technology'))
      .limit(1);
    expect(row).toEqual({ displayName: 'Technology' });
  });

  it('ignores a field outside the update whitelist', async () => {
    await seedTopic({ name: 'technology', slug: 'technology', displayName: 'Tech' });
    currentIsStaff = true;

    const res = await requestJson(server, 'PATCH', '/topics/technology', {
      displayName: 'Technology',
      slug: 'hijacked',
      isActive: false,
    });

    expect(res.status).toBe(200);
    const [row] = await getDb()
      .select({ slug: topics.slug, isActive: topics.isActive })
      .from(topics)
      .where(eq(topics.displayName, 'Technology'))
      .limit(1);
    expect(row).toEqual({ slug: 'technology', isActive: true });
  });
});

describe('/topics writes by a service', () => {
  const serviceToken = (authority: 'first_party' | 'external') => {
    const now = Math.floor(Date.now() / 1_000);
    return signServiceTokenEd25519({
      type: 'service',
      appId: 'app-mention',
      appName: 'Mention',
      ownerAccountId: 'account-oxy',
      environment: 'production',
      iss: 'oxy-auth',
      aud: 'oxy-api',
      iat: now,
      exp: now + 300,
      ...(authority === 'first_party'
        ? { authority, tier: 'internal', credentialId: `wl_${'a'.repeat(24)}` }
        : { authority, tier: 'external', credentialId: 'cred', scopes: ['user:read'] }),
    });
  };

  it('lets an Oxy service resolve, report and update, without a session', async () => {
    const id = await seedTopic({
      name: 'pedro sánchez',
      slug: 'pedro-sanchez',
      displayName: 'Pedro Sánchez',
      type: 'entity',
    });
    insertedNames.push('svc new topic');
    const bearer = serviceToken('first_party');
    const call = (method: string, path: string, payload: unknown) =>
      requestJson(server, method, path, payload, bearer);

    const resolved = await call('POST', '/topics/resolve', {
      names: [
        { name: 'Svc New Topic', type: 'topic' },
        { name: ' ', type: 'topic' },
        { name: 'Pedro Sanchez', type: 'entity' },
      ],
    });
    expect(resolved.status).toBe(200);
    // Position by position, even when the topic is called something else.
    expect(resolved.body.results).toMatchObject([{ slug: 'svc-new-topic' }, null, { _id: id }]);

    const observed = await call('POST', '/topics/observations', {
      source: 'test',
      items: [{ topics: [{ topicId: id }] }],
    });
    expect(observed.body).toEqual({ items: 1, unknownTopics: 0 });

    expect((await call('PATCH', '/topics/pedro-sanchez', { description: 'A person' })).status).toBe(
      200,
    );
    expect(mockAuthMiddleware).not.toHaveBeenCalled();
  });

  it('refuses an external application', async () => {
    const res = await requestJson(
      server,
      'POST',
      '/topics/resolve',
      { names: [{ name: 'Poisoned topic', type: 'topic' }] },
      serviceToken('external'),
    );
    expect(res.status).toBe(403);
    const rows = await getDb().select().from(topics).where(eq(topics.name, 'poisoned topic'));
    expect(rows).toHaveLength(0);
  });
});

describe('/topics response shape', () => {
  it('serves `_id` and a string `description`, and never `__v`', async () => {
    await seedTopic({ name: 'gardening', slug: 'gardening', displayName: 'Gardening' });

    const res = await requestJson(server, 'GET', '/topics/gardening');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      name: 'gardening',
      slug: 'gardening',
      displayName: 'Gardening',
      // The wire always carries `description` as a string; the column is NULL.
      // A client doing `description.length` must not crash.
      description: '',
      isActive: true,
    });
    expect(typeof res.body._id).toBe('string');
    expect(res.body).not.toHaveProperty('__v');
    // Optional columns that are NULL are ABSENT — not `null`.
    expect(res.body).not.toHaveProperty('icon');
    expect(res.body).not.toHaveProperty('parentTopicId');
  });

  it('overlays a locale translation onto displayName and description', async () => {
    await seedTopic({
      name: 'cooking',
      slug: 'cooking',
      displayName: 'Cooking',
      description: 'Food',
      translations: { es: { displayName: 'Cocina', description: 'Comida' } },
    });

    const res = await requestJson(server, 'GET', '/topics/cooking?locale=es');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ displayName: 'Cocina', description: 'Comida' });
  });

  it('rejects an unknown `type` with the value set the column accepts', async () => {
    const res = await requestJson(server, 'GET', '/topics?type=not-a-type');

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'INVALID_TYPE' });
    expect(String(res.body.message)).toContain('category, topic, entity');
  });
});

describe('/topics search — OR terms, weighted rank', () => {
  it('matches on ANY term, not all of them', async () => {
    await seedTopic({
      name: 'urban gardening',
      slug: 'urban-gardening',
      displayName: 'Urban Gardening',
    });
    await seedTopic({
      name: 'quantum physics',
      slug: 'quantum-physics',
      displayName: 'Quantum Physics',
    });

    const res = await requestJson(server, 'GET', '/topics/search?q=gardening%20physics');

    expect(res.status).toBe(200);
    const names = (res.body.topics as Array<{ name: string }>).map((t) => t.name);
    // `plainto_tsquery` builds AND. Search is OR, so BOTH rows must come back —
    // an AND query would return zero here and look like "no match".
    expect(names).toEqual(expect.arrayContaining(['urban gardening', 'quantum physics']));
  });

  it('ranks a name hit above a description-only hit (weights 10 vs 1)', async () => {
    await seedTopic({
      name: 'ceramics',
      slug: 'ceramics',
      displayName: 'Ceramics',
      description: 'unrelated',
    });
    await seedTopic({
      name: 'sculpture',
      slug: 'sculpture',
      displayName: 'Sculpture',
      description: 'about ceramics and clay',
    });

    const results = await topicService.search('ceramics', 10);
    const ranked = results.map((t) => t.name).filter((n) => n === 'ceramics' || n === 'sculpture');

    // Postgres's DEFAULT ts_rank weights order the fields the same way but with
    // different ratios; this is here so ranking with them instead of the
    // normalized `{1,5,8,10}` is visible rather than silent.
    expect(ranked[0]).toBe('ceramics');
  });

  it('matches an alias, stemmed under the same configuration as the query', async () => {
    await seedTopic({
      name: 'bicycles',
      slug: 'bicycles',
      displayName: 'Bicycles',
      aliases: ['cycling', 'bike riding'],
    });

    const results = await topicService.search('cycling', 10);

    // `array_to_tsvector` alone emits each element as a VERBATIM lexeme with no
    // stemming, so an alias vector built that way can never match a stemmed
    // query term. Re-tokenizing is what makes this pass.
    expect(results.map((t) => t.name)).toContain('bicycles');
  });

  it('returns nothing for a stop-words-only query', async () => {
    await seedTopic({ name: 'anything', slug: 'anything', displayName: 'Anything' });

    expect(await topicService.search('the a of', 10)).toEqual([]);
  });
});

describe('TopicService.findOrCreate', () => {
  it('is idempotent — a second call returns the first row untouched', async () => {
    insertedNames.push('astronomy');

    const first = await topicService.findOrCreate('Astronomy', 'category', 'manual');
    const second = await topicService.findOrCreate('  ASTRONOMY  ', 'topic', 'ai');

    expect(second._id).toBe(first._id);
    // `$setOnInsert` semantics: the existing row keeps its ORIGINAL type and
    // source. An `on conflict do update` would have overwritten both.
    expect(second.type).toBe('category');
    expect(second.source).toBe('manual');
  });
});

describe('GET /topics/categories on a migrated database', () => {
  // The taxonomy ships as migration 0271, not as test data: a database that has
  // only run its migrations must already serve it, or every product's topic
  // picker renders an empty grid (ADR 0060, decision 1).
  it('serves the editorial categories, sorted, and translates them on request', async () => {
    const res = await requestJson(server, 'GET', '/topics/categories');
    expect(res.status).toBe(200);

    const list = res.body.categories as Array<{ slug: string; displayName: string }>;
    expect(list.length).toBeGreaterThanOrEqual(24);
    expect(list.map((c) => c.displayName)).toEqual(
      [...list.map((c) => c.displayName)].sort((a, b) => a.localeCompare(b)),
    );
    expect(list.map((c) => c.slug)).toEqual(expect.arrayContaining(['music', 'tech', 'sports']));

    const es = await requestJson(server, 'GET', '/topics/categories?locale=es');
    const spanish = es.body.categories as Array<{ slug: string; displayName: string }>;
    expect(spanish.find((c) => c.slug === 'music')?.displayName).toBe('Música');
  });
});

describe('topic observations', () => {
  const observe = (items: unknown, source = 'test') =>
    requestJson(server, 'POST', '/topics/observations', { source, items });

  async function seedMany(...names: string[]): Promise<string[]> {
    return Promise.all(names.map((n) => seedTopic({ name: n, slug: n })));
  }

  it('is staff or service only, and rejects a malformed body without writing', async () => {
    const [a] = await seedMany('obs-a');
    const refused = await observe([{ topics: [{ topicId: a }] }]);
    expect(refused.status).toBe(403);

    currentIsStaff = true;
    expect((await observe([])).status).toBe(400);
    expect((await observe([{ topics: [] }])).status).toBe(400);
    expect((await requestJson(server, 'POST', '/topics/observations', { items: [] })).status).toBe(
      400,
    );
    const rows = await getDb().select().from(topicVolumes).where(eq(topicVolumes.topicId, a));
    expect(rows).toHaveLength(0);
  });

  it('counts volumes and ordered pairs per item and accumulates across calls', async () => {
    const [a, b, c] = await seedMany('obs-x', 'obs-y', 'obs-z');
    currentIsStaff = true;

    const first = await observe([
      { topics: [{ topicId: a }, { topicId: b }, { topicId: b }] },
      { topics: [{ topicId: b }, { topicId: a }, { topicId: c }] },
    ]);
    expect(first.body).toEqual({ items: 2, unknownTopics: 0 });
    await observe([{ topics: [{ topicId: a }, { topicId: b }] }]);

    const volumes = await getDb()
      .select({ topicId: topicVolumes.topicId, items: topicVolumes.items })
      .from(topicVolumes)
      .where(inArray(topicVolumes.topicId, [a, b, c]));
    // A topic named twice in one item still counts once for that item.
    expect(Object.fromEntries(volumes.map((v) => [v.topicId, v.items]))).toEqual({
      [a]: 3,
      [b]: 3,
      [c]: 1,
    });

    const pairs = await getDb()
      .select()
      .from(topicPairCounts)
      .where(inArray(topicPairCounts.topicA, [a, b, c]));
    const [low, high] = a < b ? [a, b] : [b, a];
    expect(pairs.find((p) => p.topicA === low && p.topicB === high)?.items).toBe(3);
    expect(pairs.every((p) => p.topicA < p.topicB)).toBe(true);
    expect(pairs).toHaveLength(3);
  });

  it('keeps only the 8 heaviest topics of an item and ignores unknown ids', async () => {
    const ids = await seedMany(...Array.from({ length: 10 }, (_, i) => `obs-cap-${i}`));
    currentIsStaff = true;

    const res = await observe([
      {
        topics: [
          ...ids.map((topicId, i) => ({ topicId, weight: i + 1 })),
          { topicId: 'no-such-topic' },
        ],
      },
    ]);
    expect(res.body).toEqual({ items: 1, unknownTopics: 1 });

    const counted = await getDb()
      .select({ topicId: topicVolumes.topicId })
      .from(topicVolumes)
      .where(inArray(topicVolumes.topicId, ids));
    expect(counted.map((r) => r.topicId).sort()).toEqual(ids.slice(2).sort());
    const pairs = await getDb()
      .select()
      .from(topicPairCounts)
      .where(inArray(topicPairCounts.topicA, ids));
    expect(pairs).toHaveLength(28);
  });
});

describe('GET /topics/:slug/related', () => {
  it('returns the strongest related topics first, skips inactive ones, 404s an unknown slug', async () => {
    const [center, strong, weak, hidden] = await Promise.all(
      ['rel-center', 'rel-strong', 'rel-weak', 'rel-hidden'].map((n) =>
        seedTopic({ name: n, slug: n, isActive: n !== 'rel-hidden' }),
      ),
    );
    await getDb()
      .insert(topicRelations)
      .values([
        {
          topicId: center,
          relatedTopicId: weak,
          score: 0.1,
          cooccurrence: 3,
          computedAt: new Date(),
        },
        {
          topicId: center,
          relatedTopicId: strong,
          score: 0.6,
          cooccurrence: 9,
          computedAt: new Date(),
        },
        {
          topicId: center,
          relatedTopicId: hidden,
          score: 0.9,
          cooccurrence: 9,
          computedAt: new Date(),
        },
      ]);

    const res = await requestJson(server, 'GET', '/topics/rel-center/related');
    expect(res.status).toBe(200);
    const related = res.body.related as Array<{ topic: { slug: string }; score: number }>;
    expect(related.map((r) => r.topic.slug)).toEqual(['rel-strong', 'rel-weak']);
    expect(related[0]).toMatchObject({ score: 0.6, cooccurrence: 9 });

    expect((await requestJson(server, 'GET', '/topics/rel-strong/related')).body).toEqual({
      related: [],
    });
    expect((await requestJson(server, 'GET', '/topics/nope-nope/related')).status).toBe(404);
  });
});

describe('TopicService.resolveNames', () => {
  it('resolves by name, by accent-folded handle and by alias, creating only what is new', async () => {
    const id = await seedTopic({
      name: 'pedro sánchez',
      slug: 'pedro-sanchez',
      displayName: 'Pedro Sánchez',
      type: 'entity',
      aliases: ['sánchez presidente'],
    });
    insertedNames.push('brand new topic', 'ñandú', '東京');

    const out = await topicService.resolveNames([
      { name: 'Pedro Sánchez', type: 'topic' },
      { name: 'pedro sanchez', type: 'topic' },
      { name: 'Sánchez Presidente', type: 'topic' },
      { name: 'Brand New Topic', type: 'topic' },
      { name: 'Ñandú', type: 'topic' },
      { name: '東京', type: 'topic' },
    ]);

    expect(out.get('pedro sánchez')?._id).toBe(id);
    expect(out.get('pedro sanchez')?._id).toBe(id);
    expect(out.get('sánchez presidente')?._id).toBe(id);
    expect(out.get('brand new topic')).toMatchObject({ slug: 'brand-new-topic', type: 'topic' });
    // Accents fold into the handle instead of being dropped from it.
    expect(out.get('ñandú')?.slug).toBe('nandu');
    // A name with no latin letter still gets its own stable, unique handle.
    expect(out.get('東京')?.slug).toMatch(/^t-[0-9a-f]{12}$/);

    // Nothing was created for the three names that already meant a topic.
    const created = await getDb()
      .select({ name: topics.name })
      .from(topics)
      .where(inArray(topics.name, ['pedro sanchez', 'sánchez presidente']));
    expect(created).toHaveLength(0);
  });
});

describe('POST /topics/:slug/follow-target', () => {
  const target = (slug: string) => requestJson(server, 'POST', `/topics/${slug}/follow-target`);

  afterEach(async () => {
    await getDb()
      .delete(followTargets)
      .where(inArray(followTargets.canonicalUri, ['https://oxy.so/topics/ft-one']));
  });

  it('registers the target of an existing topic for any signed-in caller, once', async () => {
    await seedTopic({ name: 'ft-one', slug: 'ft-one', displayName: 'Follow One' });

    const first = await target('ft-one');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      uri: 'https://oxy.so/topics/ft-one',
      kind: 'oxy.topic',
      created: true,
    });

    const second = await target('ft-one');
    expect(second.body).toMatchObject({ id: first.body.id, created: false });

    const [row] = await getDb()
      .select({
        provider: followTargets.providerApplicationId,
        snapshot: followTargets.metadataSnapshot,
      })
      .from(followTargets)
      .where(eq(followTargets.canonicalUri, 'https://oxy.so/topics/ft-one'));
    // The platform owns it, and its snapshot is the topic's own name.
    expect(row).toEqual({ provider: null, snapshot: { name: 'Follow One', slug: 'ft-one' } });
  });

  it('keeps the snapshot in step with the topic, and never registers one for a topic that is not there', async () => {
    await seedTopic({ name: 'ft-one', slug: 'ft-one', displayName: 'Follow One' });
    await target('ft-one');
    await getDb().update(topics).set({ displayName: 'Renamed' }).where(eq(topics.slug, 'ft-one'));
    await target('ft-one');
    const [row] = await getDb()
      .select({ snapshot: followTargets.metadataSnapshot })
      .from(followTargets)
      .where(eq(followTargets.canonicalUri, 'https://oxy.so/topics/ft-one'));
    expect(row.snapshot).toMatchObject({ name: 'Renamed' });

    expect((await target('ft-missing')).status).toBe(404);
    const stray = await getDb()
      .select({ id: followTargets.id })
      .from(followTargets)
      .where(eq(followTargets.canonicalUri, 'https://oxy.so/topics/ft-missing'));
    expect(stray).toHaveLength(0);
  });
});
