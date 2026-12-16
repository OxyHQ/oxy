/**
 * The daily Ethos threshold job, against a REAL Postgres.
 *
 * The population is built so the formula's answer is known: 1,200 active
 * accounts, a quarter each at Ethos 0, 2, 4 and 6, so the 20th percentile is 0
 * and the 30th and 40th are 2. The job's own clock (`now`) sits a year ahead of
 * the real time, which leaves every account other suites left in the worker's
 * database outside the 30-day active window.
 *
 * What it proves:
 *  - with scoring off the job measures and records and moves, writes and
 *    notifies NOTHING (the inert guarantee);
 *  - with scoring on a raise is only announced, people who would lose the
 *    feature are told exactly once, and it applies after the seven days;
 *  - a decrease applies at once and a second run in the same day is refused.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, like, sql } from '@oxy.so/db/drizzle';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const readStatus = jest.fn();
jest.mock('../identitySignals/crowdSource', () => ({
  readCrowdSourceEthosStatus: (...args: unknown[]) => readStatus(...args),
}));
// Every active account counts as known to live outside the EEA.
jest.mock('../identitySignals/derive', () => ({
  deriveIdentitySignals: jest.fn().mockResolvedValue({ residency: 'outside', outside: {} }),
}));
jest.mock('../systemNotificationPush.service', () => ({
  pushSystemNotification: jest.fn().mockResolvedValue({ targeted: 0, accepted: 0 }),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { ethosBalances } from '../../db/schema/ethosBalances';
import { ethosThresholdHistory, ethosThresholds } from '../../db/schema/ethosThresholds';
import { notifications } from '../../db/schema/notifications';
import { sessions } from '../../db/schema/sessions';
import { users } from '../../db/schema/users';
import {
  ETHOS_ACTIVE_WINDOW_DAYS,
  ETHOS_THRESHOLD_NOTICE_DAYS,
} from '../../utils/ethosThresholds.constants';
import { resetEthosScoringCache } from '../ethosScoring.service';
import {
  measureActiveDistribution,
  runEthosThresholdJob,
  thresholdNoticeKey,
} from '../ethosThresholds.service';

const DAY = 24 * 60 * 60 * 1000;
const BASE = new Date(Date.now() + 400 * DAY);
const GROUPS = [0, 2, 4, 6] as const;
const PER_GROUP = 300;

const accountIds: string[] = [];
const byBalance = new Map<number, string[]>();

async function createAccounts(count: number, overrides: Partial<typeof users.$inferInsert> = {}) {
  const rows = await getDb()
    .insert(users)
    .values(Array.from({ length: count }, () => ({ ...overrides })))
    .returning({ id: users.id });
  accountIds.push(...rows.map((row) => row.id));
  return rows.map((row) => row.id);
}

async function sessionFor(userIds: string[], lastActiveAt: Date) {
  await getDb()
    .insert(sessions)
    .values(
      userIds.map((userId) => {
        const token = randomUUID();
        return {
          sessionId: `s-${token}`,
          userId,
          deviceId: `d-${token}`,
          deviceType: 'mobile',
          platform: 'ios',
          accessToken: `at-${token}`,
          refreshToken: `rt-${token}`,
          expiresAt: new Date(lastActiveAt.getTime() + DAY),
          lastActiveAt,
        };
      }),
    );
}

/**
 * What CrowdSource's status says: `true`/`false` for active, `null` for
 * unreadable (the call fails), as it is when CrowdSource is down.
 */
function setScoring(active: boolean | null) {
  resetEthosScoringCache();
  if (active === null) readStatus.mockRejectedValue(new Error('CrowdSource unreachable'));
  else readStatus.mockResolvedValue({ active, euEeaEnabled: false });
}

async function thresholdRow(feature: 'links' | 'dmStrangers' | 'createCommunity') {
  const [row] = await getDb()
    .select()
    .from(ethosThresholds)
    .where(eq(ethosThresholds.feature, feature));
  return row;
}

async function noticesFor(feature: 'links' | 'dmStrangers' | 'createCommunity') {
  return getDb()
    .select({ recipientId: notifications.recipientId, message: notifications.message })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, 'system'),
        like(notifications.entityId, `ethos-threshold:${feature}:%`),
      ),
    );
}

beforeAll(async () => {
  await connectPostgres();
  for (const balance of GROUPS) {
    const ids = await createAccounts(PER_GROUP);
    byBalance.set(balance, ids);
    await sessionFor(ids, new Date(BASE.getTime() - DAY));
    const withRow = ids.filter(() => balance > 0);
    if (withRow.length > 0) {
      await getDb()
        .insert(ethosBalances)
        .values(withRow.map((userId) => ({ userId, total: balance })));
    }
  }
  // Not active, so never counted: archived, a stale session, no session, an organization.
  const [archived] = await createAccounts(1, { accountStatus: 'archived' });
  await sessionFor([archived], new Date(BASE.getTime() - DAY));
  const [stale] = await createAccounts(1);
  await sessionFor([stale], new Date(BASE.getTime() - (ETHOS_ACTIVE_WINDOW_DAYS + 5) * DAY));
  await createAccounts(1);
  const [parent] = byBalance.get(0) ?? [];
  const [organization] = await createAccounts(1, { parentAccountId: parent });
  await sessionFor([organization], new Date(BASE.getTime() - DAY));
});

afterAll(async () => {
  await getDb().delete(ethosThresholdHistory);
  await getDb().delete(ethosThresholds);
  // The accounts take their balances, sessions and notifications with them.
  for (let i = 0; i < accountIds.length; i += 500) {
    await getDb()
      .delete(users)
      .where(inArray(users.id, accountIds.slice(i, i + 500)));
  }
  await closePostgres();
});

beforeEach(async () => {
  await getDb().delete(ethosThresholdHistory);
  await getDb().delete(ethosThresholds);
  setScoring(false);
  await getDb().delete(notifications).where(like(notifications.entityId, 'ethos-threshold:%'));
});

describe('measureActiveDistribution', () => {
  it('counts only active accounts and reads the percentiles of their Ethos', async () => {
    const measured = await measureActiveDistribution(BASE);
    expect(measured.activePopulation).toBe(GROUPS.length * PER_GROUP);
    // 25% sit at 0: the 20th percentile is 0, the 30th and 40th are the next group.
    expect(measured.percentiles).toEqual({ links: 0, dmStrangers: 2, createCommunity: 2 });
  });
});

describe('the daily run while scoring is OFF', () => {
  it.each([
    ['no settings row', null],
    ['a settings row that says off', false],
  ] as const)(
    'with %s: measures and records, moves and notifies nothing',
    async (_name, enabled) => {
      setScoring(enabled);

      const result = await runEthosThresholdJob(BASE);

      expect(result.scoringEnabled).toBe(false);
      expect(result.notified).toBe(0);
      expect(await getDb().select().from(ethosThresholds)).toHaveLength(0);
      expect(
        await getDb()
          .select()
          .from(notifications)
          .where(like(notifications.entityId, 'ethos-threshold:%')),
      ).toHaveLength(0);

      const history = await getDb().select().from(ethosThresholdHistory);
      expect(history).toHaveLength(3);
      for (const row of history) {
        expect(row.scoringEnabled).toBe(false);
        expect(row.action).toBe('inert');
        expect(row.activePopulation).toBe(GROUPS.length * PER_GROUP);
        expect(row.currentAfter).toBe(0);
        expect(row.pendingAfter).toBeNull();
        expect(row.notified).toBe(0);
      }
      expect(history.find((row) => row.feature === 'dmStrangers')?.measuredValue).toBe(2);
    },
  );

  it('leaves a pending raise exactly as it was, past its date', async () => {
    const effectiveAt = new Date(BASE.getTime() - DAY);
    await getDb().insert(ethosThresholds).values({
      feature: 'links',
      currentValue: 1,
      pendingValue: 2,
      pendingEffectiveAt: effectiveAt,
    });

    await runEthosThresholdJob(BASE);

    const row = await thresholdRow('links');
    expect(row.currentValue).toBe(1);
    expect(row.pendingValue).toBe(2);
    expect(row.pendingEffectiveAt?.getTime()).toBe(effectiveAt.getTime());
  });
});

describe('the daily run while scoring is ON', () => {
  it('announces a raise, tells exactly the people who would lose it, and changes nothing yet', async () => {
    setScoring(true);

    const result = await runEthosThresholdJob(BASE);

    expect(result.scoringEnabled).toBe(true);
    // links: the percentile is 0, so nothing is asked of anybody.
    expect((await thresholdRow('links')).currentValue).toBe(0);
    expect((await thresholdRow('links')).pendingValue).toBeNull();
    expect(await noticesFor('links')).toHaveLength(0);

    // dmStrangers and createCommunity: raised by one step, pending, not in force.
    const dm = await thresholdRow('dmStrangers');
    expect(dm.currentValue).toBe(0);
    expect(dm.pendingValue).toBe(1);
    expect(dm.pendingEffectiveAt?.getTime()).toBe(
      BASE.getTime() + ETHOS_THRESHOLD_NOTICE_DAYS * DAY,
    );

    // Those at 0 would lose it; nobody at 2 or more does.
    const told = await noticesFor('dmStrangers');
    expect(told.map((notice) => notice.recipientId).sort()).toEqual(
      [...(byBalance.get(0) ?? [])].sort(),
    );
    expect(told[0].message).toContain('at least 1');
    expect(told[0].message).toContain('Yours is 0');
    expect(result.notified).toBe(PER_GROUP * 2);

    const history = await getDb().select().from(ethosThresholdHistory);
    expect(history.find((row) => row.feature === 'dmStrangers')?.action).toBe('raise_announced');
    expect(history.find((row) => row.feature === 'links')?.action).toBe('unchanged');
  });

  it('tells nobody twice, and keeps the announced date while the raise stays wanted', async () => {
    setScoring(true);
    await runEthosThresholdJob(BASE);
    const announced = (await thresholdRow('dmStrangers')).pendingEffectiveAt;

    const second = await runEthosThresholdJob(new Date(BASE.getTime() + 21 * 60 * 60 * 1000));

    expect(second.skipped).toBeNull();
    expect(second.notified).toBe(0);
    expect(await noticesFor('dmStrangers')).toHaveLength(PER_GROUP);
    expect((await thresholdRow('dmStrangers')).pendingEffectiveAt?.getTime()).toBe(
      announced?.getTime(),
    );
  });

  it('applies the raise once the notice has ended, and announces the next step', async () => {
    setScoring(true);
    await runEthosThresholdJob(BASE);

    const later = new Date(BASE.getTime() + (ETHOS_THRESHOLD_NOTICE_DAYS + 1) * DAY);
    await sessionFor([accountIds[0]], later); // keeps the window around the later run populated
    await runEthosThresholdJob(later);

    const dm = await thresholdRow('dmStrangers');
    expect(dm.currentValue).toBe(1);
    // The target is 2: one more step, announced afresh.
    expect(dm.pendingValue).toBe(2);
    expect(dm.pendingEffectiveAt?.getTime()).toBe(
      later.getTime() + ETHOS_THRESHOLD_NOTICE_DAYS * DAY,
    );
    // Those at 0 had the extra taken at 1; the next notice is for people at 1 only, so nobody new here.
    const key = thresholdNoticeKey('dmStrangers', dm.pendingEffectiveAt as Date);
    const fresh = await getDb().select().from(notifications).where(eq(notifications.entityId, key));
    expect(fresh).toHaveLength(0);
  });

  it('applies a decrease at once', async () => {
    setScoring(true);
    await getDb()
      .insert(ethosThresholds)
      .values({
        feature: 'dmStrangers',
        currentValue: 4,
        pendingValue: 5,
        pendingEffectiveAt: new Date(BASE.getTime() + DAY),
      });

    await runEthosThresholdJob(BASE);

    const dm = await thresholdRow('dmStrangers');
    expect(dm.currentValue).toBe(3);
    expect(dm.pendingValue).toBeNull();
    expect(await noticesFor('dmStrangers')).toHaveLength(0);
  });

  it('refuses a second run within the day', async () => {
    setScoring(true);
    await runEthosThresholdJob(BASE);

    const again = await runEthosThresholdJob(new Date(BASE.getTime() + 60 * 60 * 1000));

    expect(again.skipped).toBe('too_soon');
    expect(
      await getDb().select({ n: sql<number>`count(*)::int` }).from(ethosThresholdHistory),
    ).toEqual([{ n: 3 }]);
  });
});
