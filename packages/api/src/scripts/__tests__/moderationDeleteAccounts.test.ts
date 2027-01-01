/**
 * The moderation deletion path's gate, against a REAL Postgres: only an
 * operator holding `accounts.moderate` may decide, it may take an account with
 * an email (which `delete-accounts.ts` never does), it still refuses what
 * moderation must not touch, and it takes an application owner only with the
 * explicit `--with-applications`, deleting those applications with the account. The deletion workflow itself has the route's and
 * `deleteAccounts.test.ts`'s tests; its side systems are stubbed as there.
 */

import { randomUUID } from 'node:crypto';
import { eq, inArray } from '@oxy.so/db/drizzle';

jest.mock('../../services/email.service', () => ({
  emailService: { deleteAllUserData: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/session.service', () => ({
  __esModule: true,
  default: { deactivateAllUserSessions: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/deviceSession.service', () => ({
  __esModule: true,
  default: { purgeAccountFromAllDevices: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/user.service', () => ({
  userService: { purgeUserSocialGraph: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../utils/graphCache', () => ({
  __esModule: true,
  default: { get: jest.fn(), set: jest.fn(), invalidate: jest.fn() },
}));
jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applicationAccountRegistrations } from '../../db/schema/applicationAccountRegistrations';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import * as roles from '../../services/applicationRoles.service';
import { parseDeleteAccountsArgs, planAccountDeletions } from '../delete-accounts';
import { parseModerationDeleteArgs, runModerationDeletions } from '../moderation-delete-accounts';
import {
  ACCOUNTS_MODERATE_PERMISSION,
  OXY_ACCOUNTS_APPLICATION_ID,
} from '../seedOxyApplicationsSpecs';

jest.setTimeout(60_000);

function handle(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

async function account(
  values: Partial<typeof users.$inferInsert> = {},
): Promise<{ id: string; username: string }> {
  const username = values.username ?? handle('mod');
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', username, ...values })
    .returning({ id: users.id });
  return { id: row.id, username };
}

async function application(
  ownerAccountId: string,
  values: Partial<typeof applications.$inferInsert> = {},
): Promise<string> {
  const [row] = await getDb()
    .insert(applications)
    .values({ name: 'Probe app', ownerAccountId, ...values })
    .returning({ id: applications.id });
  return row.id;
}

async function applicationStatus(id: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, id));
  return row?.status;
}

async function exists(ids: string[]): Promise<string[]> {
  const rows = await getDb().select({ id: users.id }).from(users).where(inArray(users.id, ids));
  return rows.map((row) => row.id);
}

/** Who holds the key: what `resolveApplicationPermissions` answers for Oxy Accounts. */
function keyHolders(holders: Set<string>): void {
  jest.spyOn(roles, 'resolveApplicationPermissions').mockImplementation(async (appId, userId) => ({
    applicationId: appId,
    userId,
    permissions:
      appId === OXY_ACCOUNTS_APPLICATION_ID && holders.has(userId)
        ? [ACCOUNTS_MODERATE_PERMISSION]
        : [],
  }));
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('parseModerationDeleteArgs', () => {
  it('needs an operator, a reason and an account, and is a dry run unless --confirm', () => {
    expect(parseModerationDeleteArgs(['--operator', 'nate', '--reason', 'spam', 'x'])).toEqual({
      identifiers: ['x'],
      operator: 'nate',
      reason: 'spam',
      confirm: false,
      withApplications: false,
    });
    expect(
      parseModerationDeleteArgs([
        '--operator',
        'nate',
        '--reason',
        'spam',
        'x',
        '--with-applications',
      ]).withApplications,
    ).toBe(true);
    expect(() => parseModerationDeleteArgs(['--reason', 'spam', 'x'])).toThrow(/operator/);
    expect(() => parseModerationDeleteArgs(['--operator', 'nate', 'x'])).toThrow(/reason/);
    expect(() => parseModerationDeleteArgs(['--operator', 'nate', '--reason', 'spam'])).toThrow(
      /at least one account/,
    );
    expect(() => parseModerationDeleteArgs(['--operator', '--reason', 'spam', 'x'])).toThrow(
      /needs a value/,
    );
  });

  it('leaves delete-accounts.ts as strict as before: no option there takes an email', async () => {
    expect(() => parseDeleteAccountsArgs(['x', '--allow-email'])).toThrow(/Unknown option/);
    const withEmail = await account({ email: `${handle('m')}@example.com` });
    const plan = await planAccountDeletions([withEmail.id], { allowKey: true });
    expect(plan.refused).toEqual([
      { identifier: withEmail.id, reason: expect.stringMatching(/has an email/) },
    ]);
  });
});

describe('runModerationDeletions', () => {
  it('refuses the whole run when the operator does not hold accounts.moderate', async () => {
    const operator = await account();
    const target = await account({ email: `${handle('m')}@example.com` });
    keyHolders(new Set());

    const report = await runModerationDeletions({
      identifiers: [target.id],
      operator: operator.username,
      reason: 'spam',
      confirm: true,
      withApplications: false,
    });

    expect(report.operator).toBeNull();
    expect(report.aborted?.reason).toMatch(/does not hold accounts\.moderate/);
    expect(await exists([target.id])).toEqual([target.id]);
  });

  it('refuses what moderation must not take: the operator, staff, a key holder, a bot', async () => {
    const operator = await account();
    const staff = await account({ isStaff: true });
    const admin = await account();
    const bot = await account({ kind: 'bot' });
    keyHolders(new Set([operator.id, admin.id]));

    const report = await runModerationDeletions({
      identifiers: [operator.id, staff.id, admin.id, bot.id],
      operator: operator.id,
      reason: 'spam',
      confirm: true,
      withApplications: false,
    });

    expect(report.results).toEqual([]);
    expect(report.plan.refused).toEqual([
      { identifier: bot.id, reason: expect.stringMatching(/not a local personal/) },
      { identifier: operator.id, reason: 'is the operator' },
      { identifier: staff.id, reason: 'is a staff account' },
      { identifier: admin.id, reason: 'holds accounts.moderate' },
    ]);
    expect(await exists([operator.id, staff.id, admin.id, bot.id])).toHaveLength(4);
  });

  it('dry-runs, then deletes an account with an email and a key through the one workflow', async () => {
    const operator = await account();
    const spam = await account({
      email: `${handle('m')}@example.com`,
      publicKey: `04${randomUUID().replace(/-/g, '')}`,
    });
    keyHolders(new Set([operator.id]));

    const dry = await runModerationDeletions({
      identifiers: [spam.username],
      operator: operator.username,
      reason: 'spam',
      confirm: false,
      withApplications: false,
    });
    expect(dry.plan.planned.map((entry) => entry.id)).toEqual([spam.id]);
    expect(dry.results).toEqual([]);
    expect(JSON.stringify(dry)).not.toContain('@example.com');
    expect(await exists([spam.id])).toEqual([spam.id]);

    const report = await runModerationDeletions({
      identifiers: [spam.username],
      operator: operator.username,
      reason: 'spam',
      confirm: true,
      withApplications: false,
    });
    expect(report.operator).toEqual({ id: operator.id, username: operator.username });
    expect(report.results).toEqual([
      {
        id: spam.id,
        username: spam.username,
        result: expect.objectContaining({ retained: false }),
      },
    ]);
    expect(await exists([spam.id])).toEqual([]);
  });
  describe('an account that owns applications', () => {
    it('is refused unless the run says --with-applications, and nothing is deleted', async () => {
      const operator = await account();
      const owner = await account();
      const appId = await application(owner.id);
      keyHolders(new Set([operator.id]));

      const report = await runModerationDeletions({
        identifiers: [owner.id],
        operator: operator.id,
        reason: 'probe accounts',
        confirm: true,
        withApplications: false,
      });

      expect(report.results).toEqual([]);
      expect(report.plan.refused).toEqual([
        { identifier: owner.id, reason: expect.stringMatching(/^owns an application/) },
      ]);
      expect(await exists([owner.id])).toEqual([owner.id]);
      expect(await applicationStatus(appId)).toBe('active');
    });

    it('lists the applications in a dry run, then deletes them with the account', async () => {
      const operator = await account();
      const owner = await account();
      const first = await application(owner.id, { name: 'probe one' });
      const second = await application(owner.id, { name: 'probe two' });
      keyHolders(new Set([operator.id]));
      const run = (confirm: boolean) =>
        runModerationDeletions({
          identifiers: [owner.id],
          operator: operator.id,
          reason: 'probe accounts',
          confirm,
          withApplications: true,
        });

      const dry = await run(false);
      expect(dry.plan.refused).toEqual([]);
      expect(dry.plan.applications[owner.id]).toEqual(
        expect.arrayContaining([
          { id: first, name: 'probe one' },
          { id: second, name: 'probe two' },
        ]),
      );
      expect(dry.results).toEqual([]);
      expect(await exists([owner.id])).toEqual([owner.id]);
      expect(await applicationStatus(first)).toBe('active');

      const report = await run(true);
      expect(report.aborted).toBeUndefined();
      expect(report.results).toHaveLength(1);
      expect(await exists([owner.id])).toEqual([]);
      // Its applications were deleted first (their files tombstoned, ADR 0043 D8),
      // then their rows went with the account: none is left, none was transferred.
      expect(await applicationStatus(first)).toBeUndefined();
      expect(await applicationStatus(second)).toBeUndefined();
    });

    it('still refuses an official or internal application, and one other accounts use', async () => {
      const operator = await account();
      const official = await account();
      const internal = await account();
      const shared = await account();
      const user = await account();
      await application(official.id, { isOfficial: true });
      await application(internal.id, { isInternal: true });
      const sharedApp = await application(shared.id);
      await getDb()
        .insert(applicationAccountRegistrations)
        .values({ applicationId: sharedApp, userId: user.id });
      keyHolders(new Set([operator.id]));

      const report = await runModerationDeletions({
        identifiers: [official.id, internal.id, shared.id],
        operator: operator.id,
        reason: 'probe accounts',
        confirm: true,
        withApplications: true,
      });

      expect(report.results).toEqual([]);
      expect(report.plan.refused).toEqual([
        { identifier: official.id, reason: expect.stringMatching(/official or internal/) },
        { identifier: internal.id, reason: expect.stringMatching(/official or internal/) },
        { identifier: shared.id, reason: expect.stringMatching(/other accounts registered/) },
      ]);
      expect(await exists([official.id, internal.id, shared.id])).toHaveLength(3);
      expect(await applicationStatus(sharedApp)).toBe('active');
    });

    it('never widens what else moderation refuses: a staff owner stays', async () => {
      const operator = await account();
      const staff = await account({ isStaff: true });
      await application(staff.id);
      keyHolders(new Set([operator.id]));

      const report = await runModerationDeletions({
        identifiers: [staff.id],
        operator: operator.id,
        reason: 'probe accounts',
        confirm: true,
        withApplications: true,
      });

      expect(report.plan.refused).toEqual([{ identifier: staff.id, reason: 'is a staff account' }]);
      expect(await exists([staff.id])).toEqual([staff.id]);
    });
  });
});
