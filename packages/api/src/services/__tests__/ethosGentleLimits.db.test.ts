/**
 * The negative-Ethos follow limit, against a REAL Postgres, through the same
 * entry the account routes use (`followAccounts`).
 *
 * The guarantees: nothing is limited while scoring is off, whatever the balance;
 * with it on only an account BELOW 0 is limited (an account at exactly 0 is not);
 * a refusal writes nothing; and the window rolls.
 */

import { eq, inArray } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { ethosBalances } from '../../db/schema/ethosBalances';
import { ethosStandingSettings } from '../../db/schema/ethosThresholds';
import { followRelationships } from '../../db/schema/followRelationships';
import { users } from '../../db/schema/users';
import {
  ETHOS_NEGATIVE_FOLLOWS_PER_DAY,
  ETHOS_STANDING_SETTINGS_ID,
} from '../../utils/ethosThresholds.constants';
import { RateLimitedError } from '../../utils/error';
import { assertNegativeEthosMayFollow } from '../ethosGentleLimits.service';
import { followAccounts } from '../followCommand.service';

const LIMIT = ETHOS_NEGATIVE_FOLLOWS_PER_DAY;
const created: string[] = [];

async function accounts(count: number, total?: number): Promise<string[]> {
  const rows = await getDb()
    .insert(users)
    .values(Array.from({ length: count }, () => ({})))
    .returning({ id: users.id });
  const ids = rows.map((row) => row.id);
  created.push(...ids);
  if (total !== undefined) {
    await getDb()
      .insert(ethosBalances)
      .values(ids.map((userId) => ({ userId, total })));
  }
  return ids;
}

async function scoring(enabled: boolean | null) {
  await getDb().delete(ethosStandingSettings);
  if (enabled !== null) {
    await getDb()
      .insert(ethosStandingSettings)
      .values({ id: ETHOS_STANDING_SETTINGS_ID, scoringEnabled: enabled });
  }
}

async function followCount(followerId: string): Promise<number> {
  const rows = await getDb()
    .select({ id: followRelationships.id })
    .from(followRelationships)
    .where(eq(followRelationships.followerUserId, followerId));
  return rows.length;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await getDb().delete(ethosStandingSettings);
  if (created.length > 0) await getDb().delete(users).where(inArray(users.id, created));
  await closePostgres();
});

beforeEach(() => scoring(null));

describe('while scoring is OFF', () => {
  it.each([
    ['no settings row', null],
    ['a settings row that says off', false],
  ] as const)('with %s: an account at -500 follows without any limit', async (_n, enabled) => {
    await scoring(enabled);
    const [follower] = await accounts(1, -500);
    const targets = await accounts(LIMIT + 5);

    await followAccounts({ followerId: follower, followedIds: targets });

    expect(await followCount(follower)).toBe(LIMIT + 5);
  });
});

describe('while scoring is ON', () => {
  beforeEach(() => scoring(true));

  it('lets an account below 0 follow up to the daily limit', async () => {
    const [follower] = await accounts(1, -1);
    const targets = await accounts(LIMIT);

    await followAccounts({ followerId: follower, followedIds: targets });

    expect(await followCount(follower)).toBe(LIMIT);
  });

  it('refuses the follow past the limit with a 429 and a wait, and writes nothing', async () => {
    const [follower] = await accounts(1, -1);
    await followAccounts({ followerId: follower, followedIds: await accounts(LIMIT) });
    const [extra] = await accounts(1);

    const refusal = await followAccounts({ followerId: follower, followedIds: [extra] }).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(RateLimitedError);
    expect((refusal as RateLimitedError).retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(await followCount(follower)).toBe(LIMIT);
  });

  it('refuses a batch that would pass the limit as a whole', async () => {
    const [follower] = await accounts(1, -1);

    await expect(
      followAccounts({ followerId: follower, followedIds: await accounts(LIMIT + 1) }),
    ).rejects.toBeInstanceOf(RateLimitedError);

    expect(await followCount(follower)).toBe(0);
  });

  it.each([0, 3, 250])('does not limit an account at %i', async (total) => {
    const [follower] = await accounts(1, total);

    await followAccounts({ followerId: follower, followedIds: await accounts(LIMIT + 5) });

    expect(await followCount(follower)).toBe(LIMIT + 5);
  });

  it('does not limit an account the ledger has never touched (at 0)', async () => {
    const [follower] = await accounts(1);

    await followAccounts({ followerId: follower, followedIds: await accounts(LIMIT + 5) });

    expect(await followCount(follower)).toBe(LIMIT + 5);
  });

  it('lets the window roll: a day later the same account may follow again', async () => {
    const [follower] = await accounts(1, -1);
    await followAccounts({ followerId: follower, followedIds: await accounts(LIMIT) });

    const later = new Date(Date.now() + 25 * 60 * 60 * 1000);

    await expect(
      assertNegativeEthosMayFollow(getDb(), follower, 1, later),
    ).resolves.toBeUndefined();
    await expect(assertNegativeEthosMayFollow(getDb(), follower, 1)).rejects.toBeInstanceOf(
      RateLimitedError,
    );
  });
});
