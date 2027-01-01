/**
 * The directory-merge operator script against a REAL Postgres: only an operator
 * holding `accounts.moderate` may decide; the dry run is answered by the
 * service's own code and writes nothing; a merge records the operator as the
 * reviewer exactly as the staff route does; and whatever the service refuses
 * stops the run before anything is merged.
 */

import { randomUUID } from 'node:crypto';
import { desc, eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { organizationDirectoryAudit, organizationProfiles, users } from '../../db/schema';
import * as roles from '../../services/applicationRoles.service';
import * as directory from '../../services/organization-directory.service';
import {
  parseMergeDirectoryArgs,
  runDirectoryMerges,
  type MergeDirectoryArgs,
} from '../merge-directory-organizations';
import {
  ACCOUNTS_MODERATE_PERMISSION,
  OXY_ACCOUNTS_APPLICATION_ID,
} from '../seedOxyApplicationsSpecs';

jest.setTimeout(60_000);

const REASON = 'duplicate directory entry, same business';

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
afterEach(() => {
  jest.restoreAllMocks();
});

async function person() {
  const username = `op${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const [row] = await getDb()
    .insert(users)
    .values({ kind: 'personal', username })
    .returning({ id: users.id });
  return { id: row.id, username };
}

const organization = (name: string) =>
  directory.createNeutralOrganization({ name, organizationType: 'business' });

function keyHolders(...holders: string[]): void {
  jest.spyOn(roles, 'resolveApplicationPermissions').mockImplementation(async (appId, userId) => ({
    applicationId: appId,
    userId,
    permissions:
      appId === OXY_ACCOUNTS_APPLICATION_ID && holders.includes(userId)
        ? [ACCOUNTS_MODERATE_PERMISSION]
        : [],
  }));
}

async function profile(accountId: string) {
  const [row] = await getDb()
    .select({
      status: organizationProfiles.status,
      mergedIntoAccountId: organizationProfiles.mergedIntoAccountId,
    })
    .from(organizationProfiles)
    .where(eq(organizationProfiles.accountId, accountId));
  return row;
}

async function mergeAudit(accountId: string) {
  return getDb()
    .select()
    .from(organizationDirectoryAudit)
    .where(eq(organizationDirectoryAudit.accountId, accountId))
    .orderBy(desc(organizationDirectoryAudit.createdAt));
}

const args = (
  operator: string,
  pairs: [string, string][],
  confirm = false,
): MergeDirectoryArgs => ({
  operator,
  reason: REASON,
  confirm,
  pairs: pairs.map(([source, target]) => ({ source, target })),
});

describe('parseMergeDirectoryArgs', () => {
  it('needs an operator, a reason and source=target pairs, and is a dry run unless --confirm', () => {
    expect(
      parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup', 'a=b', 'c=d']),
    ).toEqual({
      pairs: [
        { source: 'a', target: 'b' },
        { source: 'c', target: 'd' },
      ],
      operator: 'nate',
      reason: 'dup',
      confirm: false,
    });
    expect(
      parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup', 'a=b', '--confirm'])
        .confirm,
    ).toBe(true);
    expect(() => parseMergeDirectoryArgs(['--reason', 'dup', 'a=b'])).toThrow(/operator/);
    expect(() => parseMergeDirectoryArgs(['--operator', 'nate', 'a=b'])).toThrow(/reason/);
    expect(() => parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup'])).toThrow(
      /at least one/,
    );
    expect(() => parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup', 'a'])).toThrow(
      /not <source>=<target>/,
    );
    expect(() =>
      parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup', 'a=b=c']),
    ).toThrow(/not <source>=<target>/);
    expect(() =>
      parseMergeDirectoryArgs(['--operator', 'nate', '--reason', 'dup', 'a=b', '--force']),
    ).toThrow(/Unknown option/);
  });
});

describe('runDirectoryMerges', () => {
  it('refuses the whole run when the operator does not hold accounts.moderate', async () => {
    const operator = await person();
    const source = await organization('Dup Co');
    const target = await organization('Dup Co Original');
    keyHolders();

    const report = await runDirectoryMerges(
      args(operator.username, [[source.accountId, target.accountId]], true),
    );

    expect(report.operator).toBeNull();
    expect(report.aborted?.reason).toMatch(/does not hold accounts\.moderate/);
    expect((await profile(source.accountId)).status).toBe('active');
  });

  it('dry-runs through the service and writes nothing', async () => {
    const operator = await person();
    const source = await organization('Dry Dup');
    const target = await organization('Dry Original');
    keyHolders(operator.id);

    const report = await runDirectoryMerges(
      args(operator.username, [[source.accountId, target.accountId]]),
    );

    expect(report.plan.refused).toEqual([]);
    expect(report.plan.planned.map((entry) => [entry.source.id, entry.target.id])).toEqual([
      [source.accountId, target.accountId],
    ]);
    expect(report.merged).toEqual([]);
    expect(await profile(source.accountId)).toEqual({
      status: 'active',
      mergedIntoAccountId: null,
    });
    expect(await mergeAudit(source.accountId)).toEqual([]);
  });

  it('merges with --confirm, recording the operator as reviewer and the reason as evidence', async () => {
    const operator = await person();
    const first = await organization('Conf Dup One');
    const second = await organization('Conf Dup Two');
    const originalOne = await organization('Conf Original One');
    const originalTwo = await organization('Conf Original Two');
    keyHolders(operator.id);

    const report = await runDirectoryMerges(
      args(
        operator.username,
        [
          [first.accountId, originalOne.accountId],
          [second.accountId, originalTwo.accountId],
        ],
        true,
      ),
    );

    expect(report.aborted).toBeUndefined();
    expect(report.merged.map((entry) => entry.source.id)).toEqual([
      first.accountId,
      second.accountId,
    ]);
    expect(await profile(first.accountId)).toEqual({
      status: 'merged',
      mergedIntoAccountId: originalOne.accountId,
    });
    expect(await profile(second.accountId)).toEqual({
      status: 'merged',
      mergedIntoAccountId: originalTwo.accountId,
    });
    const [audit] = await mergeAudit(first.accountId);
    expect(audit).toMatchObject({
      action: 'merged',
      actorUserId: operator.id,
      evidenceReference: REASON,
      relatedAccountId: originalOne.accountId,
    });
  });

  it('refuses what the service refuses, and a refusal stops every merge in the run', async () => {
    const operator = await person();
    const claimant = await person();
    const claimed = await organization('Claimed Co');
    const fine = await organization('Fine Dup');
    const original = await organization('Original');
    const claim = await directory.submitOrganizationClaim(claimed.accountId, claimant.id, 'mine');
    await directory.reviewOrganizationClaim(claim.id, operator.id, 'approved', 'verified');
    keyHolders(operator.id);

    const report = await runDirectoryMerges(
      args(
        operator.username,
        [
          [fine.accountId, original.accountId],
          [claimed.accountId, original.accountId],
        ],
        true,
      ),
    );

    expect(report.plan.refused).toEqual([
      {
        pair: { source: claimed.accountId, target: original.accountId },
        reason: expect.stringMatching(/^conflict: Only an unclaimed organization/),
      },
    ]);
    expect(report.merged).toEqual([]);
    expect((await profile(fine.accountId)).status).toBe('active');
    expect((await profile(claimed.accountId)).status).toBe('active');
  });

  it('refuses a person account, a missing account, a self-merge, a chain and a repeated source', async () => {
    const operator = await person();
    const somebody = await person();
    const a = await organization('Chain A');
    const b = await organization('Chain B');
    const c = await organization('Chain C');
    keyHolders(operator.id);

    const report = await runDirectoryMerges(
      args(operator.username, [
        [somebody.id, b.accountId],
        ['no-such-org', b.accountId],
        [a.accountId, a.accountId],
        [a.accountId, b.accountId],
        [b.accountId, c.accountId],
        [a.accountId, c.accountId],
      ]),
    );

    expect(report.plan.refused.map((entry) => entry.reason)).toEqual([
      expect.stringMatching(/^source: not an organization account/),
      'source: no such account',
      'source and target are the same organization',
      // b is a target of a=b, so b=c would merge a chain the plan cannot see
      'source is also a target in this run; merge chains are separate runs',
      'source appears in more than one pair',
    ]);
    expect(report.plan.planned.map((entry) => entry.pair)).toEqual([
      { source: a.accountId, target: b.accountId },
    ]);
  });

  it('resolves usernames as well as ids', async () => {
    const operator = await person();
    const source = await organization('Named Dup');
    const target = await organization('Named Original');
    const [names] = await getDb()
      .select({ source: users.username })
      .from(users)
      .where(eq(users.id, source.accountId));
    keyHolders(operator.id);

    const report = await runDirectoryMerges(
      args(operator.id, [[names.source ?? source.accountId, target.accountId]]),
    );

    expect(report.plan.refused).toEqual([]);
    expect(report.plan.planned).toHaveLength(1);
  });
});
