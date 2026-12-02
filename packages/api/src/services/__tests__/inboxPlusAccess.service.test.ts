/**
 * Inbox Plus is read from the product-access ledger, and only the ledger: a
 * grant needs the `plus` capability with at least one live grant on the
 * `inbox` product for exactly this account. Every other answer — no
 * capability, an empty grant list, another account, another product, a failed
 * read, an unconfigured product — is "not entitled".
 */
const mockRead = jest.fn();
jest.mock('../productAccessPersistence.service', () => ({
  readSubjectProductGrantSnapshot: (...args: unknown[]) => mockRead(...args),
}));

import { ApiError } from '../../utils/error';
import { clearInboxPlusCache, hasInboxPlus, INBOX_PLUS_CACHE_MS } from '../inboxPlusAccess.service';

const snapshot = (
  over: { subjectAccountId?: string; productId?: string; capabilities?: unknown[] } = {},
) => ({
  access: {
    subjectAccountId: 'acct',
    productId: 'inbox',
    capabilities: [],
    quotas: [],
    ...over,
  },
  grants: [],
});
const plus = { key: 'plus', grantIds: ['g1'] };

beforeEach(() => {
  mockRead.mockReset();
  clearInboxPlusCache();
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-02T00:00:00Z'));
});
afterEach(() => jest.useRealTimers());

describe('hasInboxPlus', () => {
  it('reads the inbox product for the account and grants on a live plus grant', async () => {
    mockRead.mockResolvedValue(snapshot({ capabilities: [plus] }));
    await expect(hasInboxPlus('acct')).resolves.toBe(true);
    expect(mockRead).toHaveBeenCalledWith('acct', 'inbox');
  });

  it.each([
    ['no capabilities', snapshot()],
    [
      'a plus capability with no grants',
      snapshot({ capabilities: [{ key: 'plus', grantIds: [] }] }),
    ],
    ['another capability', snapshot({ capabilities: [{ key: 'pro', grantIds: ['g'] }] })],
    ['another account', snapshot({ subjectAccountId: 'other', capabilities: [plus] })],
    ['another product', snapshot({ productId: 'mention', capabilities: [plus] })],
  ])('refuses on %s', async (_name, reply) => {
    mockRead.mockResolvedValue(reply);
    await expect(hasInboxPlus('acct')).resolves.toBe(false);
  });

  it('fails closed on a refused read and on an unconfigured product, without throwing', async () => {
    mockRead.mockRejectedValueOnce(new Error('ledger down'));
    await expect(hasInboxPlus('a')).resolves.toBe(false);
    mockRead.mockRejectedValueOnce(
      new ApiError(
        503,
        'Product access configuration is unavailable',
        'PRODUCT_ACCESS_NOT_CONFIGURED',
      ),
    );
    await expect(hasInboxPlus('b')).resolves.toBe(false);
  });

  it('caches a grant for a short window, then reads again', async () => {
    mockRead.mockResolvedValue(snapshot({ capabilities: [plus] }));
    await hasInboxPlus('acct');
    await hasInboxPlus('acct');
    expect(mockRead).toHaveBeenCalledTimes(1);
    jest.setSystemTime(Date.now() + INBOX_PLUS_CACHE_MS + 1);
    mockRead.mockResolvedValue(snapshot());
    await expect(hasInboxPlus('acct')).resolves.toBe(false);
    expect(mockRead).toHaveBeenCalledTimes(2);
  });

  it('never caches a clean "no", so a purchase takes effect on the next request', async () => {
    mockRead.mockResolvedValueOnce(snapshot());
    await expect(hasInboxPlus('acct')).resolves.toBe(false);
    mockRead.mockResolvedValueOnce(snapshot({ capabilities: [plus] }));
    await expect(hasInboxPlus('acct')).resolves.toBe(true);
  });

  it('does not read the ledger per request during an outage', async () => {
    mockRead.mockRejectedValue(new Error('ledger down'));
    await hasInboxPlus('acct');
    await hasInboxPlus('acct');
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it('keeps accounts apart', async () => {
    mockRead.mockImplementation(async (account: string) =>
      snapshot({ subjectAccountId: account, capabilities: account === 'a' ? [plus] : [] }),
    );
    await expect(hasInboxPlus('a')).resolves.toBe(true);
    await expect(hasInboxPlus('b')).resolves.toBe(false);
  });
});
