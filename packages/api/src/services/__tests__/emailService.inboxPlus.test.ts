/**
 * Which quota an account gets, against a REAL Postgres: the account's own
 * subscription and the ledger's `inbox:plus` grant are two sources and either
 * entitles. Plus gets the pro-level limits; Business is never lowered; a
 * failing ledger is "free", never a grant.
 */
jest.mock('../senderAvatar.service', () => ({
  getAvatarPathsBatch: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../assetServiceSingleton', () => ({ assetService: { unlinkFile: jest.fn() } }));
const mockPlus = jest.fn();
jest.mock('../inboxPlusAccess.service', () => ({
  hasInboxPlus: (...args: unknown[]) => mockPlus(...args),
}));

import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { EMAIL_QUOTAS } from '../../config/email.config';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { billingSubscriptions } from '../../db/schema/billingSubscriptions';
import { users } from '../../db/schema/users';
import { emailService } from '../email.service';

const unique = () => randomUUID().replace(/-/g, '');

async function account(): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username: `plus${unique().slice(0, 10)}`, color: 'teal' })
    .returning({ id: users.id });
  await emailService.ensureMailboxes(row.id);
  return row.id;
}

async function subscribe(userId: string, planName: string, status = 'active') {
  await getDb()
    .insert(billingSubscriptions)
    .values({
      userId,
      stripeCustomerId: `cus_${unique()}`,
      stripeSubscriptionId: `sub_${unique()}`,
      stripePriceId: `price_${planName}`,
      status: status as 'active',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      planName,
      planCreditsPerMonth: 0,
      planPriceMinorUnits: 0,
    });
}

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(() => mockPlus.mockReset().mockResolvedValue(false));

describe('quota plan', () => {
  it('is free without a subscription or a ledger grant', async () => {
    const q = await emailService.getQuotaUsage(await account());
    expect(q).toMatchObject({ plan: 'free', limit: EMAIL_QUOTAS.free.storage });
  });

  it('is plus, with the pro-level limits, on a ledger grant alone', async () => {
    mockPlus.mockResolvedValue(true);
    const userId = await account();
    expect(await emailService.getQuotaUsage(userId)).toMatchObject({
      plan: 'plus',
      limit: EMAIL_QUOTAS.pro.storage,
    });
    expect((await emailService.sendPreflight(userId)).tier).toBe('pro');
    expect(mockPlus).toHaveBeenCalledWith(userId);
  });

  it('keeps the existing subscription as a second source, and skips the ledger for it', async () => {
    const userId = await account();
    await subscribe(userId, 'Pro');
    expect(await emailService.getQuotaUsage(userId)).toMatchObject({
      plan: 'pro',
      limit: EMAIL_QUOTAS.pro.storage,
    });
    expect(mockPlus).not.toHaveBeenCalled();
  });

  it('never lowers Business when the ledger also grants Plus', async () => {
    mockPlus.mockResolvedValue(true);
    const userId = await account();
    await subscribe(userId, 'Business');
    expect(await emailService.getQuotaUsage(userId)).toMatchObject({
      plan: 'business',
      limit: EMAIL_QUOTAS.business.storage,
    });
  });

  it('ignores a subscription that is not active, and a ledger that says no', async () => {
    const userId = await account();
    await subscribe(userId, 'Pro', 'canceled');
    expect(await emailService.getQuotaUsage(userId)).toMatchObject({ plan: 'free' });
    await getDb().delete(billingSubscriptions).where(eq(billingSubscriptions.userId, userId));
  });
});
