/**
 * `cachedTotalUsers` — what oxy-api's public `GET /` now reads instead of
 * counting every user on every hit. It must be the exact count, shared by
 * concurrent callers, and at most the platform stats' freshness (2 s) old.
 */

const counts: number[] = [];
const userCounts: number[] = [];
let total = 41;

jest.mock('../../config/postgres', () => {
  const { users } = jest.requireActual('../../db/schema/users');
  const answer = (table: unknown) => {
    if (table === users) {
      counts.push(Date.now());
      userCounts.push(Date.now());
    }
    return Promise.resolve([{ n: total }]);
  };
  return {
    getDb: () => ({
      select: () => ({
        // Awaited directly (a bare count) or narrowed with `.where` first.
        from: (table: unknown) => Object.assign(answer(table), { where: () => answer(undefined) }),
      }),
    }),
  };
});
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import express from 'express';
import request from 'supertest';
import platformStatsRoutes, { cachedTotalUsers } from '../platform-stats';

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

  it("shares one user count with the dashboard's refresh: no second scan within 2 s", async () => {
    userCounts.length = 0;
    total = 50;
    jest.setSystemTime(new Date('2026-11-29T17:00:00Z'));
    await expect(cachedTotalUsers()).resolves.toBe(50);

    jest.setSystemTime(new Date('2026-11-29T17:00:01Z'));
    const app = express();
    app.use('/platform-stats', platformStatsRoutes);
    const res = await request(app).get('/platform-stats');
    expect(res.status).toBe(200);
    expect(res.body.totalUsers).toBe(50);
    expect(userCounts).toHaveLength(1);
  });

  it("never serves a user count older than its own 2 s, even from the dashboard's cache", async () => {
    userCounts.length = 0;
    total = 60;
    jest.setSystemTime(new Date('2026-11-29T18:00:00Z'));
    await expect(cachedTotalUsers()).resolves.toBe(60);

    const app = express();
    app.use('/platform-stats', platformStatsRoutes);
    jest.setSystemTime(new Date('2026-11-29T18:00:01Z'));
    expect((await request(app).get('/platform-stats')).body.totalUsers).toBe(60);

    // The user count expires at 2 s; the dashboard's other counters at 3 s.
    total = 61;
    jest.setSystemTime(new Date('2026-11-29T18:00:02.500Z'));
    expect((await request(app).get('/platform-stats')).body.totalUsers).toBe(61);
  });
});
