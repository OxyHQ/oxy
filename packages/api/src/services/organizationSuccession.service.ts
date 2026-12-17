/**
 * What happens to the organizations a person solely owns when they delete their
 * personal account (OxyHQ/oxy#2602, point 6).
 *
 * ## What used to happen
 *
 * `account_members.member_user_id` is `ON DELETE CASCADE`, so the deleted
 * person's membership rows vanished with them and an organization they alone
 * owned was left with NO active owner: nobody able to administer it, bill it or
 * delete it, and no endpoint able to give the ownership back (`transferOwnership`
 * needs an existing owner). `parent_account_id` is `SET NULL`, so the
 * organization itself survived. A retained (archived) person kept their rows, so
 * they stayed its "owner" while resolving to no access anywhere.
 *
 * ## The rule now
 *
 * Deleting a person is NEVER blocked by an organization. Every non-personal
 * account the person is the ONLY active owner of is settled in the SAME
 * transaction as their deletion, so "at least one active owner always remains, or
 * the account is gone" cannot be broken by a crash in the middle:
 *
 * - the person may have decided (`organizations` in the delete body): `transfer`
 *   to a named active member, or `delete` (close the organization with them);
 * - otherwise the default applies: with another active member the organization
 *   is handed to the best one (an admin first, else the longest standing); with
 *   nobody else it is closed.
 *
 * "Closing" is what an organization's own delete has always been: ARCHIVED
 * (`accountStatus = 'archived'`, no access anywhere), never hard-deleted — so a
 * retained financial record is never lost and no `RESTRICT` can refuse it. It
 * records the same `account.deleted` event (`retained: true`) as
 * `AccountService.archiveAccount`, once per closed account, deletes the
 * account's applications and records its storage for deletion. Unlike that
 * route it does not refuse for a live subscription or a held reservation: those
 * are the person's to settle for THEMSELVES (`assertAccountDeletable`); an
 * organization's must not hold the person's erasure hostage.
 *
 * "Active owner" means a DIRECT active `owner` row of an active person, plus
 * authority inherited from an ancestor's inheriting owner row: an account whose
 * parent still has another owner is not ownerless and is not listed.
 *
 * ## Names (documented here because the check returns one)
 *
 * An organization carries ONE legal name (`organization_profiles.legalName`,
 * never overridden per application) and an optional global display name
 * (`users.nameDisplay`) that every application shows by default; an
 * application with a profile surface may override the display name for itself
 * (`app_profiles`). This module returns only the public display name.
 */

import { and, eq, inArray, or } from '@oxy.so/db/drizzle';
import { executeRows } from '@oxy.so/db';
import {
  DELETION_CHECK_MAX_TRANSFER_CANDIDATES,
  ORGANIZATION_DELETION_ERROR_CODES,
  type DeletionCheckResponse,
  type DeletionTransferCandidate,
  type OrganizationDeletionChoices,
  type SoleOwnedOrganization,
} from '@oxy.so/contracts';
import { sql } from '@oxy.so/db/drizzle';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../config/postgres';
import { accountClosureFences } from '../db/schema/accountClosureFences';
import { accountMembers } from '../db/schema/accountMembers';
import { sessions } from '../db/schema/sessions';
import { users } from '../db/schema/users';
import { accountNameParts, composeDisplayName } from '../utils/displayName';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { recordAccountDeletedEvent } from './accountEvents.service';
import { recordAccountStorageDeletion } from './accountStorageDeletion.service';
import {
  deleteAccountApplications,
  invalidateDeletedApplicationFiles,
  type DeletedApplicationContent,
} from './applicationDeletion.service';
import {
  announceSessionRevocations,
  announceUserSessionsRevoked,
  deactivateSessionRows,
  type RevokedSession,
} from './sessionRevocation.service';
import fileCache from '../utils/fileCache';
import userCache from '../utils/userCache';

/** What became of one sole-owned account. */
export type OrganizationOutcome =
  | { accountId: string; outcome: 'transferred'; toUserId: string }
  | { accountId: string; outcome: 'closed' };

/** What a settled deletion leaves for the caller to announce once it committed. */
export interface OrganizationSuccessionResult {
  outcomes: OrganizationOutcome[];
  revokedSessions: RevokedSession[];
  closedAccountIds: string[];
  deletedApplications: DeletedApplicationContent[];
  storageFileIds: string[];
}

interface AccountRowSql extends Record<string, unknown> {
  id: string;
  kind: string;
  username: string | null;
  name_first: string | null;
  name_last: string | null;
  name_display: string | null;
}

interface MemberRowSql extends Record<string, unknown> {
  account_id: string;
  member_user_id: string;
  role: string;
  username: string | null;
  name_first: string | null;
  name_last: string | null;
  name_display: string | null;
  total: string | number;
}

function publicName(row: {
  username: string | null;
  name_first: string | null;
  name_last: string | null;
  name_display: string | null;
}): string | null {
  return (
    composeDisplayName({
      name: accountNameParts({
        nameFirst: row.name_first,
        nameLast: row.name_last,
        nameDisplay: row.name_display,
      }),
    }) ??
    row.username ??
    null
  );
}

/**
 * Every active non-personal account `userId` is the only active owner of, one
 * statement; `lock` takes the account rows `FOR UPDATE` (inside a transaction)
 * so two owners leaving at once cannot each see the other as "another owner".
 */
async function loadSoleOwnedAccounts(
  executor: DatabaseOrTransaction,
  userId: string,
  lock: boolean,
): Promise<AccountRowSql[]> {
  return executeRows<AccountRowSql>(
    executor,
    sql`
      select u.id, u.kind, u.username, u.name_first, u.name_last, u.name_display
        from account_members am
        join users u on u.id = am.account_id
       where am.member_user_id = ${userId}
         and am.role = 'owner'
         and am.status = 'active'
         and u.kind <> 'personal'
         and u.account_status = 'active'
         and not exists (
           select 1
             from account_members o
             join users ou on ou.id = o.member_user_id
            where o.account_id = am.account_id
              and o.role = 'owner'
              and o.status = 'active'
              and o.member_user_id <> am.member_user_id
              and ou.account_status = 'active'
         )
         and not exists (
           select 1
             from user_ancestors ua
             join account_members o on o.account_id = ua.ancestor_id
             join users ou on ou.id = o.member_user_id
            where ua.user_id = am.account_id
              and o.role = 'owner'
              and o.status = 'active'
              and o.inherit
              and o.member_user_id <> am.member_user_id
              and ou.account_status = 'active'
         )
       order by u.id
       ${lock ? sql`for update of u` : sql``}
    `,
  );
}

/**
 * The best candidates per account, in ONE statement: active personal members
 * other than `userId`, admins first, then the longest standing, `limit` each,
 * with the account's full count of such members.
 */
async function loadCandidates(
  executor: DatabaseOrTransaction,
  userId: string,
  accountIds: readonly string[],
  limit: number,
): Promise<MemberRowSql[]> {
  if (accountIds.length === 0) return [];
  return executeRows<MemberRowSql>(
    executor,
    sql`
      select ranked.account_id, ranked.member_user_id, ranked.role, ranked.username,
             ranked.name_first, ranked.name_last, ranked.name_display, ranked.total
        from (
          select am.account_id, am.member_user_id, am.role,
                 u.username, u.name_first, u.name_last, u.name_display,
                 count(*) over (partition by am.account_id) as total,
                 row_number() over (
                   partition by am.account_id
                   order by (am.role = 'admin') desc,
                            coalesce(am.joined_at, am.created_at) asc,
                            am.member_user_id asc
                 ) as rank
            from account_members am
            join users u on u.id = am.member_user_id
           where am.account_id = any(${sql.param([...accountIds])}::text[])
             and am.status = 'active'
             and am.member_user_id <> ${userId}
             and u.kind = 'personal'
             and u.account_status = 'active'
        ) ranked
       where ranked.rank <= ${limit}
       order by ranked.account_id, ranked.rank
    `,
  );
}

function assemble(
  accounts: readonly AccountRowSql[],
  members: readonly MemberRowSql[],
): SoleOwnedOrganization[] {
  const byAccount = new Map<string, MemberRowSql[]>();
  for (const member of members) {
    const list = byAccount.get(member.account_id) ?? [];
    list.push(member);
    byAccount.set(member.account_id, list);
  }
  return accounts.map((account) => {
    const rows = byAccount.get(account.id) ?? [];
    const transferCandidates: DeletionTransferCandidate[] = rows.map((row) => ({
      userId: row.member_user_id,
      displayName: publicName(row),
      role: row.role,
    }));
    return {
      accountId: account.id,
      kind: account.kind,
      displayName: publicName(account),
      otherOwners: 0,
      otherMembers: rows.length > 0 ? Number(rows[0]?.total ?? 0) : 0,
      transferCandidates,
    };
  });
}

/**
 * `GET /users/me/deletion-check`: the accounts the person is the ONLY active
 * owner of and could decide about. A constant number of statements however many
 * accounts they own.
 */
export async function checkDeletionOrganizations(userId: string): Promise<DeletionCheckResponse> {
  const db = getDb();
  const accounts = await loadSoleOwnedAccounts(db, userId, false);
  const members = await loadCandidates(
    db,
    userId,
    accounts.map((account) => account.id),
    DELETION_CHECK_MAX_TRANSFER_CANDIDATES,
  );
  return { ownedOrganizations: assemble(accounts, members) };
}

/**
 * Refuse, with a 400 and a stable code, a decision that cannot be carried out,
 * BEFORE anything is destroyed or any one-time factor is spent: an account the
 * person does not solely own, or a transfer to somebody who is not an active
 * member of it. Read-only.
 */
export async function assertOrganizationChoicesValid(
  userId: string,
  choices: OrganizationDeletionChoices | undefined,
): Promise<void> {
  const entries = Object.entries(choices ?? {});
  if (entries.length === 0) return;
  const db = getDb();
  const owned = new Set((await loadSoleOwnedAccounts(db, userId, false)).map((row) => row.id));
  for (const [accountId] of entries) {
    if (!owned.has(accountId)) {
      throw new ApiError(
        400,
        'You are not the only owner of one of the organizations named in the request.',
        ORGANIZATION_DELETION_ERROR_CODES.notSoleOwned,
        { accountId },
      );
    }
  }
  const transfers = entries.flatMap(([accountId, choice]) =>
    choice.action === 'transfer' ? [{ accountId, toUserId: choice.toUserId }] : [],
  );
  if (transfers.length === 0) return;
  const valid = await activeMemberPairs(db, userId, transfers);
  for (const transfer of transfers) {
    if (!valid.has(`${transfer.accountId}:${transfer.toUserId}`)) {
      throw new ApiError(
        400,
        'The person you chose to take over an organization is not an active member of it.',
        ORGANIZATION_DELETION_ERROR_CODES.invalidTransferTarget,
        { accountId: transfer.accountId },
      );
    }
  }
}

/** The `accountId:userId` pairs among `pairs` that are active personal members other than `userId`. */
async function activeMemberPairs(
  executor: DatabaseOrTransaction,
  userId: string,
  pairs: ReadonlyArray<{ accountId: string; toUserId: string }>,
): Promise<Set<string>> {
  const rows = await executor
    .select({ accountId: accountMembers.accountId, memberUserId: accountMembers.memberUserId })
    .from(accountMembers)
    .innerJoin(users, eq(users.id, accountMembers.memberUserId))
    .where(
      and(
        inArray(accountMembers.accountId, [...new Set(pairs.map((pair) => pair.accountId))]),
        inArray(accountMembers.memberUserId, [...new Set(pairs.map((pair) => pair.toUserId))]),
        eq(accountMembers.status, 'active'),
        eq(users.kind, 'personal'),
        eq(users.accountStatus, 'active'),
      ),
    );
  const present = new Set(rows.map((row) => `${row.accountId}:${row.memberUserId}`));
  return new Set(
    pairs
      .filter((pair) => pair.toUserId !== userId)
      .map((pair) => `${pair.accountId}:${pair.toUserId}`)
      .filter((key) => present.has(key)),
  );
}

/** Take `userId` off `accountId`: every one of their rows there is `removed` (revocation is always allowed). */
async function removeLeavingMember(tx: Transaction, accountId: string, userId: string) {
  await tx
    .update(accountMembers)
    .set({ status: 'removed' })
    .where(and(eq(accountMembers.accountId, accountId), eq(accountMembers.memberUserId, userId)));
}

/**
 * Promote `toUserId` to owner of `accountId` by the same rule as
 * `AccountService.transferOwnership` (the promoted row's per-member deltas are
 * cleared, because an owner row can never be edited again). Returns whether an
 * active membership was promoted.
 */
async function promoteToOwner(tx: Transaction, accountId: string, toUserId: string) {
  const promoted = await tx
    .update(accountMembers)
    .set({ role: 'owner', permissionGrants: [], permissionRevokes: [] })
    .where(
      and(
        eq(accountMembers.accountId, accountId),
        eq(accountMembers.memberUserId, toUserId),
        eq(accountMembers.status, 'active'),
      ),
    )
    .returning({ id: accountMembers.id });
  return promoted.length > 0;
}

/**
 * Close one account with the person, inside their transaction: the archive
 * `AccountService.archiveAccount` performs, minus its refusal for live
 * financial holds (see the module comment).
 */
async function closeAccount(
  tx: Transaction,
  account: AccountRowSql,
  result: OrganizationSuccessionResult,
) {
  await tx
    .insert(accountClosureFences)
    .values({ accountId: account.id })
    .onConflictDoNothing({ target: accountClosureFences.accountId });
  await tx.update(users).set({ accountStatus: 'archived' }).where(eq(users.id, account.id));
  result.revokedSessions.push(
    ...(await deactivateSessionRows(
      tx,
      or(eq(sessions.userId, account.id), eq(sessions.operatedByUserId, account.id)),
    )),
  );
  await recordAccountDeletedEvent(tx, {
    userId: account.id,
    username: account.username,
    retained: true,
  });
  result.deletedApplications.push(...(await deleteAccountApplications(tx, account.id)));
  const storage = await recordAccountStorageDeletion(tx, account.id, { removeAssetRows: true });
  result.storageFileIds.push(...storage.fileIds);
  result.closedAccountIds.push(account.id);
  result.outcomes.push({ accountId: account.id, outcome: 'closed' });
}

/**
 * Settle every account `userId` solely owns, inside the transaction that deletes
 * or archives them. Never throws on account of an organization: a decision that
 * can no longer be carried out falls back to the default, and an organization
 * that cannot take the transfer (a disabled or unclaimed directory entry the
 * database refuses to give an owner) is closed instead. The caller has already
 * validated the person's decisions with {@link assertOrganizationChoicesValid};
 * this repeats the checks against locked rows, because time passed.
 */
export async function settleSoleOwnedOrganizations(
  tx: Transaction,
  userId: string,
  choices: OrganizationDeletionChoices | undefined,
): Promise<OrganizationSuccessionResult> {
  const result: OrganizationSuccessionResult = {
    outcomes: [],
    revokedSessions: [],
    closedAccountIds: [],
    deletedApplications: [],
    storageFileIds: [],
  };
  const accounts = await loadSoleOwnedAccounts(tx, userId, true);
  if (accounts.length === 0) return result;

  const candidates = await loadCandidates(
    tx,
    userId,
    accounts.map((account) => account.id),
    1,
  );
  const bestByAccount = new Map(candidates.map((row) => [row.account_id, row.member_user_id]));

  const requested = accounts.flatMap((account) => {
    const choice = choices?.[account.id];
    return choice?.action === 'transfer'
      ? [{ accountId: account.id, toUserId: choice.toUserId }]
      : [];
  });
  const validRequested =
    requested.length > 0 ? await activeMemberPairs(tx, userId, requested) : new Set<string>();

  for (const account of accounts) {
    const choice = choices?.[account.id];
    let toUserId: string | undefined;
    if (choice?.action === 'delete') {
      toUserId = undefined;
    } else if (
      choice?.action === 'transfer' &&
      validRequested.has(`${account.id}:${choice.toUserId}`)
    ) {
      toUserId = choice.toUserId;
    } else {
      toUserId = bestByAccount.get(account.id);
    }

    if (toUserId !== undefined) {
      const target = toUserId;
      const transferred = await tryTransfer(tx, account.id, userId, target);
      if (transferred) {
        result.outcomes.push({ accountId: account.id, outcome: 'transferred', toUserId: target });
        logger.info('Account ownership transferred on its owner deleting their account', {
          accountId: account.id,
          from: userId,
          to: target,
          chosen: choice?.action === 'transfer',
        });
        continue;
      }
    }
    await removeLeavingMember(tx, account.id, userId);
    await closeAccount(tx, account, result);
    logger.info('Account closed with its only owner', {
      accountId: account.id,
      owner: userId,
      chosen: choice?.action === 'delete',
    });
  }
  return result;
}

/**
 * The promotion and the leaving owner's removal as one savepoint: a refusal by
 * the database (an organization that no longer has operating authority) rolls
 * back both and answers `false`, leaving the transaction usable.
 */
async function tryTransfer(
  tx: Transaction,
  accountId: string,
  fromUserId: string,
  toUserId: string,
): Promise<boolean> {
  try {
    return await tx.transaction(async (savepoint) => {
      if (!(await promoteToOwner(savepoint, accountId, toUserId))) return false;
      await removeLeavingMember(savepoint, accountId, fromUserId);
      return true;
    });
  } catch (error) {
    logger.warn('Ownership could not be transferred on deletion; closing the account instead', {
      accountId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** Tell every cache what settling the person's organizations changed, once it committed. */
export function announceOrganizationSuccession(
  settled: OrganizationSuccessionResult | undefined,
): void {
  if (!settled) return;
  announceSessionRevocations(settled.revokedSessions);
  for (const accountId of settled.closedAccountIds) {
    announceUserSessionsRevoked(accountId);
    userCache.invalidate(accountId);
  }
  for (const outcome of settled.outcomes) {
    if (outcome.outcome === 'transferred') userCache.invalidate(outcome.accountId);
  }
  fileCache.invalidateMany(settled.storageFileIds);
  for (const content of settled.deletedApplications) invalidateDeletedApplicationFiles(content);
}
