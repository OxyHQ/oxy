import { OXY_ONE_PERSONAL_PLANS } from '@oxy.so/contracts';
import { connectPostgres, closePostgres, getDb } from '../../config/postgres';
import { billingTransactions } from '../../db/schema';
import { oneCreditTopUps } from '../../db/schema/oneCredits';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { grantOneCreditFixture, registerOneCreditFixture } from '../__fixtures__/oneCreditFixture';
import {
  oneTopUpExpiration,
  readOneCreditBalance,
  reserveOneCredits,
  settleOneCredits,
} from '../oneCredits.service';

beforeAll(async () => {
  await connectPostgres();
  await registerOneCreditFixture();
});
afterAll(closePostgres);

async function pack(userId: string, credits: number, purchasedAt: Date) {
  const [receipt] = await getDb()
    .insert(billingTransactions)
    .values({
      userId,
      type: 'credit_purchase',
      amountMinorUnits: 500,
      currency: 'usd',
      credits,
      status: 'completed',
    })
    .returning();
  await getDb()
    .insert(oneCreditTopUps)
    .values({
      receiptId: receipt.id,
      userId,
      credits,
      purchasedAt,
      expiresAt: oneTopUpExpiration(purchasedAt),
    });
}

it('serializes competing product lanes, replays a hold and settlement once, and rejects changed terms', async () => {
  const userId = await accessAccount();
  await grantOneCreditFixture(userId, 'Go');
  const included = OXY_ONE_PERSONAL_PLANS.Go.monthlyCredits;
  const operations = [
    { lane: 'alia' as const, operationId: 'alia-turn', userId },
    { lane: 'oxy_api' as const, operationId: 'api-turn', userId },
  ];
  const results = await Promise.all(operations.map((op) => reserveOneCredits(op, included)));
  expect(results.sort()).toEqual(['insufficient', 'reserved']);
  // Determine which lane won from the identically scoped, idempotent retry.
  const retries = await Promise.all(operations.map((op) => reserveOneCredits(op, included)));
  const winner = operations[retries.indexOf('reserved')];
  expect(await readOneCreditBalance(userId)).toMatchObject({
    productAllowance: { planId: 'go', remaining: 0, reserved: included, consumed: 0 },
  });
  await expect(reserveOneCredits(winner, included - 1)).rejects.toThrow('Conflicting');
  expect(await settleOneCredits(winner, included - 1)).toBe(included - 1);
  expect(await settleOneCredits(winner, included - 1)).toBe(included - 1);
  await expect(settleOneCredits(winner, 0)).rejects.toThrow('Conflicting');
  expect(await readOneCreditBalance(userId)).toMatchObject({
    productAllowance: { remaining: 1, reserved: 0, consumed: included - 1 },
  });
});

it('spends monthly first, then the oldest paid pack, and never restores expired credits', async () => {
  const userId = await accessAccount();
  await grantOneCreditFixture(userId, 'Pro');
  const included = OXY_ONE_PERSONAL_PLANS.Pro.monthlyCredits;
  const now = new Date();
  const old = new Date(now);
  old.setUTCFullYear(now.getUTCFullYear() - 1);
  old.setUTCMinutes(now.getUTCMinutes() + 1);
  await pack(userId, 20, old);
  await pack(userId, 50, new Date(+now - 1000));
  const operation = { userId, lane: 'alia' as const, operationId: 'first' };
  expect(await reserveOneCredits(operation, included + 30)).toBe('reserved');
  expect(await readOneCreditBalance(userId)).toMatchObject({
    productAllowance: { reserved: included, remaining: 0 },
    topUpCredits: 40,
  });
  expect(await settleOneCredits(operation, included + 10)).toBe(included + 10);
  expect(await readOneCreditBalance(userId)).toMatchObject({ topUpCredits: 60 });

  const release = { ...operation, operationId: 'refund' };
  expect(await reserveOneCredits(release, 11)).toBe('reserved');
  const afterExpiry = () => new Date(+now + 120_000);
  expect(await settleOneCredits(release, 0, afterExpiry)).toBe(0);
  expect(await settleOneCredits(release, 0, afterExpiry)).toBe(0);
  expect(await reserveOneCredits({ ...operation, operationId: 'too-much' }, 51, afterExpiry)).toBe(
    'insufficient',
  );
  expect(await reserveOneCredits({ ...operation, operationId: 'exact' }, 50, afterExpiry)).toBe(
    'reserved',
  );
});

it('starts each monthly grant with a fresh allowance and rejects account-crossing settlement', async () => {
  const userId = await accessAccount();
  const other = await accessAccount();
  const now = new Date();
  const boundary = new Date(+now + 60_000).toISOString();
  await grantOneCreditFixture(userId, 'Max', {
    start: new Date(+now - 60_000).toISOString(),
    end: boundary,
  });
  await grantOneCreditFixture(userId, 'Max', {
    start: boundary,
    end: new Date(+now + 120_000).toISOString(),
  });
  const included = OXY_ONE_PERSONAL_PLANS.Max.monthlyCredits;
  const previous = { userId, lane: 'alia' as const, operationId: 'earlier-window' };
  expect(await reserveOneCredits(previous, included - 1)).toBe('reserved');
  await expect(settleOneCredits({ ...previous, userId: other }, 1)).rejects.toThrow('unavailable');
  expect(await settleOneCredits(previous, included - 1)).toBe(included - 1);
  const next = { ...previous, lane: 'oxy_api' as const, operationId: 'next-window' };
  const afterBoundary = () => new Date(boundary);
  expect(await reserveOneCredits(next, included + 1, afterBoundary)).toBe('insufficient');
  expect(await reserveOneCredits(next, included, afterBoundary)).toBe('reserved');
});

it('expires a leap-day purchase on the following UTC February anniversary', () => {
  expect(oneTopUpExpiration(new Date('2024-02-29T04:05:06.000Z')).toISOString()).toBe(
    '2025-02-28T04:05:06.000Z',
  );
});
