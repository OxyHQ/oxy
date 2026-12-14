import type { EthosBalance, EthosBalanceSummary } from '@oxy.so/contracts';
import { OxyAuthenticationError } from '../../OxyServices.errors';
import { stubbedClient } from './helpers';

const full: EthosBalance = {
  userId: 'u1',
  total: 120,
  positive: 150,
  negative: -30,
  breakdown: { content: 80, social: 40, trust: 0, moderation: 0, physical: 0, penalties: 30 },
  trustTier: 'trusted',
  influence: { defaultWeight: 1, reportWeight: 1, moderationWeight: 1, rankingFeedbackWeight: 0.8 },
  reliability: { accurateReports: 2, rejectedReports: 0, reportAccuracyScore: 1, abuseScore: 0 },
  recalculatedAt: '2026-06-16T00:00:00.000Z',
  updatedAt: '2026-06-16T00:00:00.000Z',
};
const summary: EthosBalanceSummary = { userId: 'u1', total: 120, trustTier: 'trusted' };

describe('oxy.ethos', () => {
  describe('balance', () => {
    it('reads any user by id, URL-encoded, passing the public view through', async () => {
      const { oxy, request } = stubbedClient('me');
      request.mockResolvedValue(summary);
      await expect(oxy.ethos.balance('a/b')).resolves.toBe(summary);
      expect(request).toHaveBeenCalledWith('GET', '/ethos/a%2Fb/balance', undefined, {
        cache: true,
        cacheTTL: 120000,
      });
    });

    it('with no id reads the signed-in user, in full', async () => {
      const { oxy, request } = stubbedClient('u1');
      request.mockResolvedValue(full);
      await expect(oxy.ethos.balance()).resolves.toBe(full);
      expect(request).toHaveBeenCalledWith(
        'GET',
        '/ethos/u1/balance',
        undefined,
        expect.anything(),
      );
    });

    it('with no id throws when signed out, without a request', async () => {
      const { oxy, request } = stubbedClient();
      await expect(oxy.ethos.balance()).rejects.toBeInstanceOf(OxyAuthenticationError);
      expect(request).not.toHaveBeenCalled();
    });

    it('with no id throws when the server answered the public view', async () => {
      const { oxy, request } = stubbedClient('u1');
      request.mockResolvedValue(summary);
      await expect(oxy.ethos.balance()).rejects.toBeInstanceOf(OxyAuthenticationError);
    });
  });

  it('reads the leaderboard page and omits empty params', async () => {
    const { oxy, request } = stubbedClient();
    request.mockResolvedValue({
      data: [{ userId: 'u1' }],
      pagination: { total: 1, limit: 25, offset: 0, hasMore: false },
    });
    await expect(oxy.ethos.leaderboard()).resolves.toEqual([{ userId: 'u1' }]);
    expect(request).toHaveBeenLastCalledWith('GET', '/ethos/leaderboard', undefined, {
      cache: true,
      cacheTTL: 300000,
    });
    await oxy.ethos.leaderboard({ limit: 5, offset: 0 });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/ethos/leaderboard',
      { limit: 5, offset: 0 },
      expect.anything(),
    );
  });

  it('unwraps the rules with a long cache', async () => {
    const { oxy, request } = stubbedClient();
    request.mockResolvedValue({ rules: [{ id: 'r1' }] });
    await expect(oxy.ethos.rules()).resolves.toEqual([{ id: 'r1' }]);
    expect(request).toHaveBeenCalledWith('GET', '/ethos/rules', undefined, {
      cache: true,
      cacheTTL: 1800000,
    });
    request.mockResolvedValue({});
    await expect(oxy.ethos.rules()).resolves.toEqual([]);
  });

  it('reads the ledger, defaulting to the signed-in user', async () => {
    const { oxy, request } = stubbedClient('me');
    request.mockResolvedValue({
      data: [{ id: 't1' }],
      pagination: { total: 1, limit: 25, offset: 0, hasMore: false },
    });
    await expect(oxy.ethos.transactions()).resolves.toEqual([{ id: 't1' }]);
    expect(request).toHaveBeenLastCalledWith('GET', '/ethos/me/transactions', undefined, {
      cache: true,
      cacheTTL: 60000,
    });
    await oxy.ethos.transactions('u2', { limit: 10 });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/ethos/u2/transactions',
      { limit: 10 },
      expect.anything(),
    );
  });

  it('passes the influence context only when given', async () => {
    const { oxy, request } = stubbedClient('me');
    request.mockResolvedValue({ weight: 1 });
    await oxy.ethos.influence('u2', 'report');
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/ethos/u2/influence',
      { context: 'report' },
      { cache: true, cacheTTL: 120000 },
    );
    await oxy.ethos.influence();
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/ethos/me/influence',
      undefined,
      expect.anything(),
    );
  });

  it("exposes no way to edit anyone's standing", () => {
    const { oxy } = stubbedClient();
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(oxy.ethos));
    for (const forbidden of [
      'award',
      'upsertRule',
      'reverse',
      'void',
      'recalculate',
      'createDispute',
      'resolveDispute',
    ]) {
      expect(methods).not.toContain(forbidden);
    }
  });
  describe('standing and thresholds', () => {
    it('reads a standing by id, URL-encoded, without caching it', async () => {
      const { oxy, request } = stubbedClient('me');
      const standing = { userId: 'a/b', scoringEnabled: false, balance: -3 };
      request.mockResolvedValue(standing);
      await expect(oxy.ethos.standing('a/b')).resolves.toBe(standing);
      expect(request).toHaveBeenCalledWith('GET', '/ethos/a%2Fb/standing', undefined, undefined);
    });

    it("reads the signed-in user's standing by default and refuses when signed out", async () => {
      const { oxy, request } = stubbedClient('u1');
      request.mockResolvedValue({ userId: 'u1' });
      await oxy.ethos.standing();
      expect(request).toHaveBeenCalledWith('GET', '/ethos/u1/standing', undefined, undefined);
      const signedOut = stubbedClient();
      await expect(signedOut.oxy.ethos.standing()).rejects.toBeInstanceOf(OxyAuthenticationError);
      expect(signedOut.request).not.toHaveBeenCalled();
    });

    it('reads the public thresholds', async () => {
      const { oxy, request } = stubbedClient();
      const thresholds = { scoringEnabled: false };
      request.mockResolvedValue(thresholds);
      await expect(oxy.ethos.thresholds()).resolves.toBe(thresholds);
      expect(request).toHaveBeenCalledWith('GET', '/ethos/thresholds', undefined, {
        cache: true,
        cacheTTL: 60000,
      });
    });
  });
});
