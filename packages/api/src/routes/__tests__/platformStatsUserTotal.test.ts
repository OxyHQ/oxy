/**
 * `cachedTotalUsers` — what oxy-api's public `GET /` now reads instead of
 * counting every user on every hit. It must be the exact count, shared by
 * concurrent callers, and at most the platform stats' freshness (2 s) old.
 */

const counts: number[] = [];
let total = 41;

jest.mock('../../config/postgres', () => ({
  getDb: () => ({
    select: () => ({
      from: async () => {
        counts.push(Date.now());
        return [{ n: total }];
      },
    }),
  }),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { cachedTotalUsers } from '../platform-stats';

describe('cachedTotalUsers', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-29T16:00:00Z'), doNotFake: ['nextTick'] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('counts once for concurrent callers and serves that count for 2 s', async () => {
    counts.length = 0;
    total = 41;
    const answers = await Promise.all([cachedTotalUsers(), cachedTotalUsers(), cachedTotalUsers()]);
    expect(answers).toEqual([41, 41, 41]);
    expect(counts).toHaveLength(1);

    total = 42;
    jest.setSystemTime(new Date('2026-11-29T16:00:01.900Z'));
    await expect(cachedTotalUsers()).resolves.toBe(41);
    expect(counts).toHaveLength(1);

    jest.setSystemTime(new Date('2026-11-29T16:00:02.100Z'));
    await expect(cachedTotalUsers()).resolves.toBe(42);
    expect(counts).toHaveLength(2);
  });
});
