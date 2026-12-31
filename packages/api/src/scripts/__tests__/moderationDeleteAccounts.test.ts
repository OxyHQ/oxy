/**
 * The moderation deletion path's gate, against a REAL Postgres: only an
 * operator holding `accounts.moderate` may decide, it may take an account with
 * an email (which `delete-accounts.ts` never does), and it still refuses what
 * moderation must not touch. The deletion workflow itself has the route's and
 * `deleteAccounts.test.ts`'s tests; its side systems are stubbed as there.
 */

import { randomUUID } from 'node:crypto';
import { inArray } from '@oxy.so/db/drizzle';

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
    });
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
});
