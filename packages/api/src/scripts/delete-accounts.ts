#!/usr/bin/env node
/**
 * Delete personal accounts by operator decision — the SAME workflow
 * `DELETE /users/me` runs (`services/accountDeletion.service.ts`): financial
 * holds first, then every optional datum, then the row deleted (or archived
 * when financial records must be kept), with the `account.deleted` event for
 * relying parties in the same transaction.
 *
 * ONLY for STRANDED accounts — ones whose owner cannot delete them from the
 * app because they have nothing left to sign in with, e.g. the passkey-only
 * test accounts once passkeys were removed (ADR 0030). An account its owner
 * can delete is never this script's to delete: no staff override. The
 * owner's approval is the operator's responsibility; this script enforces
 * what it may touch:
 *
 * - each argument is a username (case-insensitive) or an account id, and must
 *   name exactly one account;
 * - only `type = 'local'`, `kind = 'personal'`, `account_status = 'active'`
 *   accounts — never a federated, agent, automated or managed account, and
 *   never one already closed;
 * - never an account with an email (its owner deletes it with an emailed
 *   code), and never one with a key (its owner deletes it by signing with the
 *   key) unless `--allow-key` is given. `--allow-key` is ONLY for accounts Oxy
 *   itself created — test, emulator and E2E identities, and key registrations
 *   abandoned before choosing a username — never a person's account;
 * - a live subscription, in-flight reservation or live BYOK connection refuses
 *   that account, as the route does, and so does a pending checkout, which only
 *   the running API can verify at Peable;
 * - ANY refusal in the PLAN stops the whole run before anything is deleted.
 *   All-or-nothing covers the plan only: each deletion then re-reads its row
 *   under `FOR UPDATE` and refuses if anything the plan checked changed since
 *   (the run stops there; accounts already deleted stay deleted, and the
 *   report says which).
 *
 * DRY-RUN BY DEFAULT: without `--confirm` it prints what it would do and
 * changes nothing. Output is JSON on stdout (ids and usernames only).
 *
 * Run (inside the oxy-api image, working dir /app, as a one-off ECS task on the
 * live task definition with only `command` overridden):
 *   node packages/api/dist/scripts/delete-accounts.js alice bob            # dry run
 *   node packages/api/dist/scripts/delete-accounts.js alice bob --confirm  # delete
 *   node packages/api/dist/scripts/delete-accounts.js <id> --allow-key      # a keyed test account
 *
 * Env: DATABASE_URL (and the API's usual env: Redis, S3 for mailbox data).
 */

import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../config/postgres';
import { closeRedis } from '../config/redis';
import { users } from '../db/schema/users';
import { describeAccountFinancialHolds } from '../services/accountFinancialHolds.service';
import {
  assertAccountDeletable,
  deleteAccount,
  type AccountDeletionResult,
} from '../services/accountDeletion.service';
import { logger } from '../utils/logger';
import { resolveOperatorAccount } from '../utils/resolveUserIdentifier';

export interface DeleteAccountsArgs {
  identifiers: string[];
  confirm: boolean;
  /** Also plan accounts with a key (test identities Oxy created); never ones with an email. */
  allowKey: boolean;
}

const USAGE = 'Usage: delete-accounts <username|id>... [--allow-key] [--confirm]';

/** `argv` without the node binary and script path. */
export function parseDeleteAccountsArgs(argv: readonly string[]): DeleteAccountsArgs {
  const identifiers: string[] = [];
  let confirm = false;
  let allowKey = false;
  for (const arg of argv) {
    if (arg === '--confirm') {
      confirm = true;
    } else if (arg === '--allow-key') {
      allowKey = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option ${arg}. ${USAGE}`);
    } else if (arg.trim()) {
      identifiers.push(arg.trim());
    }
  }
  if (identifiers.length === 0) {
    throw new Error(`Name at least one account. ${USAGE}`);
  }
  return { identifiers, confirm, allowKey };
}

export interface PlannedDeletion {
  identifier: string;
  id: string;
  username: string | null;
  /** `delete` removes the row; `archive` keeps it for retained financial records. */
  outcome: 'delete' | 'archive';
  /** Empty, never-used wallets the deletion removes with the account. */
  emptyWalletsRemoved: number;
  retainedRecords: { table: string; column: string; rows: number }[];
}

export interface RefusedDeletion {
  identifier: string;
  reason: string;
}

export interface DeletionPlan {
  planned: PlannedDeletion[];
  refused: RefusedDeletion[];
}

/**
 * What a plan may take beyond a stranded account. This script's own command line
 * only ever sets `allowKey`; `allowEmail` is for the moderation path
 * (`moderation-delete-accounts.ts`), which sets it only after checking that a
 * named operator holds `accounts.moderate` (ADR 0056).
 */
export interface DeletionPolicy {
  allowKey?: boolean;
  allowEmail?: boolean;
  /**
   * Provider connections the caller will settle BEFORE it deletes — the ids it
   * answers for an account are not holds in this plan (moderation resolves
   * connections stuck in custody reconciliation:
   * `moderation-delete-accounts.ts`). The deletion itself re-checks the holds,
   * so a connection that is not actually settled by then still refuses it.
   */
  settlesProviderConnections?: (accountId: string) => Promise<readonly string[]>;
}

/** Resolve and check every identifier. Reads only. */
export async function planAccountDeletions(
  identifiers: readonly string[],
  { allowKey = false, allowEmail = false, settlesProviderConnections }: DeletionPolicy = {},
): Promise<DeletionPlan> {
  const planned: PlannedDeletion[] = [];
  const refused: RefusedDeletion[] = [];
  const seen = new Set<string>();

  for (const identifier of identifiers) {
    const resolved = await resolveOperatorAccount(identifier);
    if ('reason' in resolved) {
      refused.push({ identifier, reason: resolved.reason });
      continue;
    }
    const { account } = resolved;
    if (seen.has(account.id)) continue;
    seen.add(account.id);

    if (account.type !== 'local' || account.kind !== 'personal') {
      refused.push({
        identifier,
        reason: `not a local personal account (type=${account.type}, kind=${account.kind})`,
      });
      continue;
    }
    if (account.accountStatus !== 'active') {
      refused.push({ identifier, reason: `account is ${account.accountStatus}` });
      continue;
    }
    if (account.publicKey && !allowKey) {
      refused.push({
        identifier,
        reason:
          'has a key: the owner can delete it with their key (--allow-key for a test identity)',
      });
      continue;
    }
    if (account.email?.trim() && !allowEmail) {
      refused.push({
        identifier,
        reason: 'has an email: the owner can delete it with an email code',
      });
      continue;
    }

    const holds = await describeAccountFinancialHolds(account.id);
    if (holds.pendingCheckoutIntentIds.length > 0) {
      // Only the running API can ask Peable whether it was paid.
      refused.push({ identifier, reason: 'has a pending checkout: the owner can delete it' });
      continue;
    }
    const settled = new Set(await (settlesProviderConnections?.(account.id) ?? []));
    const remainingConnections = holds.liveProviderConnections.filter((id) => !settled.has(id));
    try {
      assertAccountDeletable({
        ...holds,
        liveProviderConnections: remainingConnections,
        hasLiveProviderConnection: remainingConnections.length > 0,
      });
    } catch (error) {
      refused.push({ identifier, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }

    planned.push({
      identifier,
      id: account.id,
      username: account.username,
      outcome: holds.blocksHardDelete ? 'archive' : 'delete',
      emptyWalletsRemoved: holds.blocksHardDelete ? 0 : holds.disposableWalletIds.length,
      retainedRecords: holds.retainedRecords.map((record) => ({ ...record })),
    });
  }

  return { planned, refused };
}

export interface DeleteAccountsReport {
  confirm: boolean;
  plan: DeletionPlan;
  /** Only with `--confirm` and no refusal in the plan. */
  results: { id: string; username: string | null; result: AccountDeletionResult }[];
  /** An account that changed between the plan and its deletion; the run stopped there. */
  aborted?: RefusedDeletion;
}

/**
 * Re-read the planned account under a row lock and say why it may no longer
 * be deleted, or `null` when it is still exactly what the plan checked: an
 * active local personal account with no email unless `allowEmail`, and no key
 * unless `allowKey`.
 */
export async function recheckPlannedAccount(
  planned: PlannedDeletion,
  { allowKey = false, allowEmail = false }: DeletionPolicy = {},
): Promise<string | null> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({
        username: users.username,
        email: users.email,
        publicKey: users.publicKey,
        type: users.type,
        kind: users.kind,
        accountStatus: users.accountStatus,
      })
      .from(users)
      .where(eq(users.id, planned.id))
      .for('update')
      .limit(1);
    if (!row) return 'no longer exists';
    if (row.type !== 'local' || row.kind !== 'personal')
      return 'is no longer a local personal account';
    if (row.accountStatus !== 'active') return `is now ${row.accountStatus}`;
    if (row.publicKey && !allowKey) return 'has a key now';
    if (row.email?.trim() && !allowEmail) return 'has an email now';
    if (row.username !== planned.username) return 'changed its username';
    return null;
  });
}

/**
 * Plan, and — only with `confirm` and nothing refused — delete each planned
 * account through the one deletion workflow.
 */
export async function runAccountDeletions(args: DeleteAccountsArgs): Promise<DeleteAccountsReport> {
  const plan = await planAccountDeletions(args.identifiers, { allowKey: args.allowKey });
  const report: DeleteAccountsReport = { confirm: args.confirm, plan, results: [] };
  if (!args.confirm || plan.refused.length > 0) return report;

  for (const account of plan.planned) {
    const changed = await recheckPlannedAccount(account, { allowKey: args.allowKey });
    if (changed) {
      report.aborted = {
        identifier: account.identifier,
        reason: `changed since the plan: ${changed}`,
      };
      return report;
    }
    const result = await deleteAccount(account.id, account.username);
    report.results.push({ id: account.id, username: account.username, result });
  }
  return report;
}

async function main(): Promise<void> {
  const args = parseDeleteAccountsArgs(process.argv.slice(2));
  await connectPostgres();
  try {
    const report = await runAccountDeletions(args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.plan.refused.length > 0) {
      process.stdout.write('Refused: nothing was deleted.\n');
      process.exitCode = 1;
    } else if (report.aborted) {
      process.stdout.write(
        `Stopped: ${report.results.length} account(s) deleted before an account changed.\n`,
      );
      process.exitCode = 1;
    } else if (!args.confirm) {
      process.stdout.write('Dry run: nothing was deleted. Re-run with --confirm to delete.\n');
    }
  } finally {
    await closePostgres();
    await closeRedis();
  }
}

// Guarded so the functions can be exercised by tests without the runner.
if (require.main === module) {
  main()
    .catch((error: unknown) => {
      logger.error(
        '[delete-accounts] failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      process.exitCode = 1;
    })
    .finally(() => {
      // A lingering handle (a mail or cache client) must not keep a one-off task alive.
      process.exit();
    });
}
