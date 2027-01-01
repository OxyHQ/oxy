/**
 * An account that declared (or retired) role permissions on an application it
 * owns can be deleted through the one deletion workflow — against a REAL
 * Postgres. Side systems are stubbed as in
 * `scripts/__tests__/moderationDeleteAccounts.test.ts`; what is under test is
 * the database shape `deleteAccount`'s final transaction meets.
 *
 * ## The shape that failed in production (23503)
 *
 * `DELETE FROM users` cascades to the owner's applications, and their
 * `application_role_permissions` rows cascade with them, while the same row's
 * `declared_by_user_id` and `retired_by_user_id` are each `ON DELETE SET NULL`
 * on the same `users` row. PostgreSQL fires those referential triggers in
 * trigger-NAME order, and the names embed the constraint's OID, so the order is
 * a property of the database, not of the schema. When both SET NULL updates run
 * BEFORE the owner cascade, the second update touches a row version the
 * transaction already wrote, which makes PostgreSQL re-check the row's
 * `application_id` foreign key — after the application is gone in the same
 * statement: "Key (application_id) is not present in table applications". A
 * database whose OIDs sort the other way never shows it.
 *
 * The fixture therefore FORCES the failing order by renaming the constraint
 * triggers on `users` (restored afterwards), so the test does not depend on the
 * OIDs of the database it happens to run on.
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';

jest.mock('../email.service', () => ({
  emailService: { deleteAllUserData: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../session.service', () => ({
  __esModule: true,
  default: { deactivateAllUserSessions: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../deviceSession.service', () => ({
  __esModule: true,
  default: { purgeAccountFromAllDevices: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../user.service', () => ({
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
import {
  applicationRoleGrants,
  applicationRolePermissions,
} from '../../db/schema/applicationRoles';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import { accountClosureFences } from '../../db/schema/accountClosureFences';
import { logger } from '../../utils/logger';
import { deleteAccount } from '../accountDeletion.service';
import * as applicationDeletion from '../applicationDeletion.service';

jest.setTimeout(60_000);

beforeAll(connectPostgres);
afterAll(closePostgres);

interface UsersTrigger {
  readonly tgname: string;
  readonly conname: string;
}

/** The referential triggers on `users` that the deletion races: the owner cascade and the SET NULLs. */
async function racingUsersTriggers(): Promise<UsersTrigger[]> {
  return getDb().execute<UsersTrigger>(sql`
    select t.tgname, c.conname
    from pg_trigger t join pg_constraint c on c.oid = t.tgconstraint
    where t.tgrelid = 'users'::regclass and c.contype = 'f'
      and (c.conname = 'applications_owner_account_id_users_id_fk'
        or c.conname = 'applications_created_by_user_id_users_id_fk'
        or c.conname like 'application_role_permissions_%_by_user_id_users_id_fk')`);
}

/**
 * Make the SET NULL triggers sort BEFORE the owner cascade — the order that
 * failed in production. Returns what restores the original names.
 */
async function forceSetNullBeforeOwnerCascade(): Promise<() => Promise<void>> {
  const original = await racingUsersTriggers();
  const renamed: Array<[from: string, to: string]> = original.map((trigger, index) => [
    trigger.tgname,
    `RI_ConstraintTrigger_${trigger.conname.startsWith('applications_owner') ? 'z' : 'a'}_forced${index}`,
  ]);
  for (const [from, to] of renamed) {
    await getDb().execute(sql.raw(`alter trigger "${from}" on users rename to "${to}"`));
  }
  return async () => {
    for (const [from, to] of renamed) {
      await getDb().execute(sql.raw(`alter trigger "${to}" on users rename to "${from}"`));
    }
  };
}

async function ownerWithDeclaredRoles(options: { retire: boolean; grantTo?: boolean }) {
  const tag = randomUUID().replace(/-/g, '').slice(0, 10);
  const [owner] = await getDb()
    .insert(users)
    .values({ username: `own${tag}`, email: `own${tag}@example.test` })
    .returning({ id: users.id });
  const [app] = await getDb()
    .insert(applications)
    .values({ name: `Roles ${tag}`, ownerAccountId: owner.id, createdByUserId: owner.id })
    .returning({ id: applications.id });
  const [live] = await getDb()
    .insert(applicationRolePermissions)
    .values({
      applicationId: app.id,
      key: 'reports.review',
      description: 'Review reports',
      declaredByUserId: owner.id,
    })
    .returning({ id: applicationRolePermissions.id });
  let retiredId: string | undefined;
  if (options.retire) {
    const [retired] = await getDb()
      .insert(applicationRolePermissions)
      .values({
        applicationId: app.id,
        key: 'reports.delete',
        description: 'Delete reports',
        declaredByUserId: owner.id,
        retiredAt: new Date(),
        retiredByUserId: owner.id,
      })
      .returning({ id: applicationRolePermissions.id });
    retiredId = retired.id;
  }
  if (options.grantTo) {
    await getDb()
      .insert(applicationRoleGrants)
      .values({ permissionId: live.id, userId: owner.id, grantedByUserId: owner.id });
  }
  return {
    ownerId: owner.id,
    appId: app.id,
    permissionIds: [live.id, retiredId].filter(Boolean) as string[],
  };
}

async function permissionRows(appId: string) {
  return getDb()
    .select({ id: applicationRolePermissions.id })
    .from(applicationRolePermissions)
    .where(eq(applicationRolePermissions.applicationId, appId));
}

describe('deleting an account that declared role permissions on its own application', () => {
  it('hard-deletes it, its application and the vocabulary with it', async () => {
    const { ownerId, appId } = await ownerWithDeclaredRoles({ retire: true, grantTo: true });
    const restore = await forceSetNullBeforeOwnerCascade();
    try {
      const result = await deleteAccount(ownerId, null);
      expect(result.retained).toBe(false);
    } finally {
      await restore();
    }
    expect(await getDb().select({ id: users.id }).from(users).where(eq(users.id, ownerId))).toEqual(
      [],
    );
    expect(await permissionRows(appId)).toEqual([]);
  });

  it('(control) still deletes in the natural trigger order of this database', async () => {
    const { ownerId, appId } = await ownerWithDeclaredRoles({ retire: true, grantTo: true });

    const result = await deleteAccount(ownerId, null);

    expect(result.retained).toBe(false);
    expect(await getDb().select({ id: users.id }).from(users).where(eq(users.id, ownerId))).toEqual(
      [],
    );
    expect(await permissionRows(appId)).toEqual([]);
  });
});

describe('a deletion whose final transaction fails', () => {
  afterEach(() => jest.restoreAllMocks());

  it('leaves the account closing, says so, and the same call finishes it', async () => {
    const { ownerId, appId } = await ownerWithDeclaredRoles({ retire: true });
    const logged = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
    jest
      .spyOn(applicationDeletion, 'deleteAccountApplicationRoleVocabulary')
      .mockRejectedValueOnce(new Error('simulated failure in the final transaction'));

    await expect(deleteAccount(ownerId, null)).rejects.toThrow(/simulated failure/);

    // Nothing of the account was removed, the fence stays, and the failure names the account.
    expect(
      await getDb().select({ id: users.id }).from(users).where(eq(users.id, ownerId)),
    ).toHaveLength(1);
    expect(
      await getDb()
        .select()
        .from(accountClosureFences)
        .where(eq(accountClosureFences.accountId, ownerId)),
    ).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith(
      expect.stringMatching(/failed after closure began/),
      expect.any(Error),
      expect.objectContaining({ userId: ownerId }),
    );

    // The steps before it are idempotent: running it again completes the deletion.
    const result = await deleteAccount(ownerId, null);
    expect(result.retained).toBe(false);
    expect(await getDb().select({ id: users.id }).from(users).where(eq(users.id, ownerId))).toEqual(
      [],
    );
    expect(await permissionRows(appId)).toEqual([]);
  });
});

describe('the class of table that failed', () => {
  it('is exactly application_role_permissions: two SET NULL user columns on a row its application cascades', async () => {
    // A row that an application's deletion cascades AND that names a user twice through
    // ON DELETE SET NULL is the shape that is rewritten twice by one `DELETE FROM users`
    // and then re-checked against a parent that is already gone. A new table of that
    // shape must be added to `deleteAccountApplicationRoleVocabulary`'s kind of step.
    const rows = await getDb().execute<{ tbl: string }>(sql`
      select u.conrelid::regclass::text as tbl
      from pg_constraint u
      join pg_constraint a on a.conrelid = u.conrelid and a.contype = 'f'
        and a.confrelid = 'applications'::regclass and a.confdeltype = 'c'
      where u.contype = 'f' and u.confrelid = 'users'::regclass and u.confdeltype = 'n'
      group by u.conrelid
      having count(*) >= 2
      order by 1`);
    expect(rows.map((row) => row.tbl)).toEqual(['application_role_permissions']);
  });
});
