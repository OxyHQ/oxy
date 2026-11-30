/**
 * The link-document cache shared across oxy-api tasks through Redis.
 *
 * What must hold: a document is served for at most the one lifetime it has
 * always had (counted from when Clarity answered, whichever task asked), a
 * profile read on another task reuses what one task already read or resolved,
 * and Redis being absent, slow, failing or holding a bad entry only ever means
 * "ask Clarity", never a different answer.
 */
type Entry = { value: string; px: number };

const store = new Map<string, Entry>();
const mockRedis = {
  status: 'ready',
  mget: jest.fn(async (keys: string[]) => keys.map((key) => store.get(key)?.value ?? null)),
  pipeline: jest.fn(() => {
    const ops: Array<() => void> = [];
    const pipeline = {
      set: (key: string, value: string, mode: string, px: number) => {
        ops.push(() => {
          if (mode !== 'PX') throw new Error(`unexpected mode ${mode}`);
          store.set(key, { value, px });
        });
        return pipeline;
      },
      exec: jest.fn(async () => {
        for (const op of ops) op();
        return [];
      }),
    };
    return pipeline;
  }),
};
let redisAvailable = true;

jest.mock('../../config/redis', () => ({
  getRedisClient: () => (redisAvailable ? mockRedis : null),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const documentsGet = jest.fn();
const indexingResolve = jest.fn();
jest.mock('@clarity.surf/sdk/server', () => ({
  clarityForOxyService: () => ({
    documents: { get: documentsGet },
    indexing: { resolve: indexingResolve },
  }),
}));
jest.mock('@oxy.so/core/server', () => ({ OxyServer: class {} }));
jest.mock('@oxy.so/core/server/aws', () => ({ createAwsWorkloadCredentialProvider: () => ({}) }));

type Service = typeof import('../clarityLinkDocuments.service');

const TEN_MINUTES = 10 * 60 * 1000;
const KEY = (id: string) => `clarity:link-document:v1:${id}`;

const clarityDocument = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  canonicalUrl: `https://${id}.test/`,
  title: `Title of ${id}`,
  description: `About ${id}`,
  faviconUrl: `https://clarity.test/favicon/${id}`,
  ...extra,
});

type Sdk = typeof import('@clarity.surf/sdk');

/**
 * A fresh module per call: its process tier starts empty, as on another task.
 * The SDK comes from the same isolated registry, so its error class is the one
 * the service checks with `instanceof`.
 */
function freshTask(): Service & { ClarityError: Sdk['ClarityError'] } {
  let service: Service | undefined;
  let sdk: Sdk | undefined;
  jest.isolateModules(() => {
    service = jest.requireActual('../clarityLinkDocuments.service') as Service;
    sdk = jest.requireActual('@clarity.surf/sdk') as Sdk;
  });
  if (!service || !sdk) throw new Error('module did not load');
  return { ...service, ClarityError: sdk.ClarityError };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

let now = 1_800_000_000_000;
let clock: jest.SpyInstance<number, []>;

beforeEach(() => {
  store.clear();
  redisAvailable = true;
  mockRedis.status = 'ready';
  mockRedis.mget.mockClear();
  mockRedis.pipeline.mockClear();
  documentsGet.mockReset();
  indexingResolve.mockReset();
  now = 1_800_000_000_000;
  clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  clock.mockRestore();
});

it('serves a document another task read from Clarity, without asking Clarity again', async () => {
  documentsGet.mockResolvedValue(clarityDocument('doc-a'));
  const taskA = freshTask();
  const first = await taskA.readLinkDocuments(['doc-a']);
  await flush();
  expect(documentsGet).toHaveBeenCalledTimes(1);
  expect(store.get(KEY('doc-a'))?.px).toBe(TEN_MINUTES);

  const taskB = freshTask();
  const second = await taskB.readLinkDocuments(['doc-a']);
  expect(documentsGet).toHaveBeenCalledTimes(1);
  expect(second.get('doc-a')).toEqual(first.get('doc-a'));
});

it('serves a document a resolve on another task fetched (a federated refresh, then the read)', async () => {
  indexingResolve.mockResolvedValue({
    data: [{ url: 'https://doc-r.test/', document: clarityDocument('doc-r') }],
  });
  const refreshing = freshTask();
  const { documents } = await refreshing.resolveLinkDocuments(['https://doc-r.test/'], 2000);
  await flush();

  const reading = freshTask();
  const read = await reading.readLinkDocuments(['doc-r']);
  expect(documentsGet).not.toHaveBeenCalled();
  expect(read.get('doc-r')).toEqual(documents.get('https://doc-r.test/'));
});

it('keeps the lifetime counted from when Clarity answered, not from when another task read it', async () => {
  documentsGet.mockResolvedValue(clarityDocument('doc-a', { title: 'old' }));
  await freshTask().readLinkDocuments(['doc-a']);
  await flush();

  now += TEN_MINUTES - 1000;
  const taskB = freshTask();
  expect((await taskB.readLinkDocuments(['doc-a'])).get('doc-a')?.title).toBe('old');
  expect(documentsGet).toHaveBeenCalledTimes(1);

  // One second later the original lifetime is over everywhere, including the
  // copy task B took from Redis: both tiers ask Clarity again.
  now += 1000;
  documentsGet.mockResolvedValue(clarityDocument('doc-a', { title: 'new' }));
  expect((await taskB.readLinkDocuments(['doc-a'])).get('doc-a')?.title).toBe('new');
  expect(documentsGet).toHaveBeenCalledTimes(2);
});

it('reads Clarity exactly as before when Redis is absent', async () => {
  redisAvailable = false;
  documentsGet.mockResolvedValue(clarityDocument('doc-a'));
  await freshTask().readLinkDocuments(['doc-a']);
  await freshTask().readLinkDocuments(['doc-a']);
  expect(documentsGet).toHaveBeenCalledTimes(2);
  expect(mockRedis.mget).not.toHaveBeenCalled();
});

it('asks Clarity when the Redis read fails', async () => {
  store.set(KEY('doc-a'), {
    value: JSON.stringify({ document: clarityDocument('doc-a'), expiresAt: now + TEN_MINUTES }),
    px: TEN_MINUTES,
  });
  mockRedis.mget.mockRejectedValueOnce(new Error('connection reset'));
  documentsGet.mockResolvedValue(clarityDocument('doc-a'));
  const read = await freshTask().readLinkDocuments(['doc-a']);
  expect(documentsGet).toHaveBeenCalledTimes(1);
  expect(read.get('doc-a')).toEqual(clarityDocument('doc-a'));
});

it('asks Clarity when Redis does not answer within the read budget', async () => {
  clock.mockRestore();
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  try {
    mockRedis.mget.mockImplementationOnce(() => new Promise(() => {}));
    documentsGet.mockResolvedValue(clarityDocument('doc-a'));
    const pending = freshTask().readLinkDocuments(['doc-a']);
    await jest.advanceTimersByTimeAsync(50);
    const read = await pending;
    expect(documentsGet).toHaveBeenCalledTimes(1);
    expect(read.get('doc-a')).toEqual(clarityDocument('doc-a'));
  } finally {
    jest.useRealTimers();
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  }
});

it.each([
  ['not JSON', 'not json'],
  ['another id', JSON.stringify({ document: clarityDocument('doc-z'), expiresAt: 0 })],
  [
    'an expired entry',
    JSON.stringify({ document: clarityDocument('doc-a'), expiresAt: 1_800_000_000_000 }),
  ],
  [
    'an expiry beyond one lifetime',
    JSON.stringify({
      document: clarityDocument('doc-a'),
      expiresAt: 1_800_000_000_000 + TEN_MINUTES + 1,
    }),
  ],
  ['no canonical URL', JSON.stringify({ document: { id: 'doc-a' }, expiresAt: 1_800_000_060_000 })],
])('ignores an entry that is %s and asks Clarity', async (_label, value) => {
  store.set(KEY('doc-a'), { value, px: TEN_MINUTES });
  documentsGet.mockResolvedValue(clarityDocument('doc-a'));
  const read = await freshTask().readLinkDocuments(['doc-a']);
  expect(documentsGet).toHaveBeenCalledTimes(1);
  expect(read.get('doc-a')).toEqual(clarityDocument('doc-a'));
});

it('still answers a document Clarity no longer has as null, and does not cache it', async () => {
  const task = freshTask();
  documentsGet.mockRejectedValue(new task.ClarityError('gone', 'document_not_found', 404, 'req-1'));
  const read = await task.readLinkDocuments(['doc-gone']);
  await flush();
  expect(read.get('doc-gone')).toBeNull();
  expect(store.has(KEY('doc-gone'))).toBe(false);
});

it('mixes tiers in one read: process, shared, and Clarity', async () => {
  documentsGet.mockImplementation(async (id: string) => clarityDocument(id));
  const task = freshTask();
  await task.readLinkDocuments(['doc-local']);
  await flush();
  store.set(KEY('doc-shared'), {
    value: JSON.stringify({ document: clarityDocument('doc-shared'), expiresAt: now + 60_000 }),
    px: 60_000,
  });
  documentsGet.mockClear();

  const read = await task.readLinkDocuments(['doc-local', 'doc-shared', 'doc-new']);
  expect(documentsGet).toHaveBeenCalledTimes(1);
  expect(documentsGet).toHaveBeenCalledWith('doc-new');
  expect(mockRedis.mget).toHaveBeenLastCalledWith([KEY('doc-shared'), KEY('doc-new')]);
  expect([...read.keys()].sort()).toEqual(['doc-local', 'doc-new', 'doc-shared']);
});
