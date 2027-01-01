#!/usr/bin/env node
/**
 * Delete spam, junk and abusive accounts by MODERATION decision — the same
 * workflow `DELETE /users/me` and `delete-accounts.ts` run
 * (`services/accountDeletion.service.ts`): financial holds first, every
 * optional datum, the row deleted (or archived when financial records must be
 * kept), the `account.deleted` event relying parties erase from, and the
 * storage deletion of the account's uploads.
 *
 * `delete-accounts.ts` is for STRANDED accounts only and refuses any account
 * with an email or a key, because their owner can delete them. A spam or junk
 * signup has an owner who will never do that, so this path may take those —
 * and nothing else changes:
 *
 * - The decision is attributed to an OPERATOR (`--operator`, an id or a
 *   username) who must hold `accounts.moderate` on Oxy Accounts — the
 *   first-party key the owning organization's owners and admins hold
 *   (ADR 0056, `seedOxyApplicationsSpecs.ts`). It is read live through
 *   `resolveApplicationPermissions`, the same answer `roles/me` gives, once for
 *   the plan and again before every deletion. No list of operators, no grant.
 * - A `--reason` is required and is logged with every deletion.
 * - Only active local PERSONAL accounts, never a federated, bot, agent,
 *   organization or already-closed account (an organization's own lifecycle
 *   ends at archived; a bot is settled with its owner).
 * - Never the operator, a staff account, an account that itself holds
 *   `accounts.moderate`, or one that owns an application (a developer's
 *   applications are not a moderation call).
 * - Financial holds refuse it, exactly as the route does. That includes a live
 *   BYOK provider connection, which is the OWNER's to revoke — except, with
 *   `--resolve-provider-connections`, the ones stuck in custody reconciliation
 *   that the owner cannot revoke at all (a create Kaana never acknowledged).
 *   Those go through `resolveStuckProviderConnection`: Kaana is asked for the
 *   exact outcome first, a credential it holds is revoked with its
 *   acknowledgement, and one it has no record of is closed as never-in-custody,
 *   each with the operator and the reason on the connection's audit trail. A
 *   `ready` connection is never touched, and an account holding one stays
 *   refused. Needs Kaana's signed credential control (the API task's own env).
 * - ANY refusal in the plan stops the run before anything is deleted, and each
 *   deletion re-reads its row under `FOR UPDATE` first (`recheckPlannedAccount`).
 *
 * The trust boundary for RUNNING it is the same as `delete-accounts.ts`: a
 * one-off ECS task on the API's live task definition. What this adds is that a
 * deletion of somebody else's account is always a named key-holder's decision,
 * with its reason, in the logs.
 *
 * DRY-RUN BY DEFAULT: without `--confirm` it prints what it would do and
 * changes nothing. Output is JSON on stdout (ids and usernames only).
 *
 * Run (inside the oxy-api image, working dir /app):
 *   node packages/api/dist/scripts/moderation-delete-accounts.js \
 *     --operator nate --reason "spam burst 2026-12" <id>...            # dry run
 *   node packages/api/dist/scripts/moderation-delete-accounts.js \
 *     --operator nate --reason "spam burst 2026-12" <id>... --confirm  # delete
 *   ... --resolve-provider-connections   # also settle connections stuck in reconcile
 */

import { and, eq, ne } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../config/postgres';
import { closeRedis } from '../config/redis';
import { applications } from '../db/schema/applications';
import { users } from '../db/schema/users';
import { deleteAccount, type AccountDeletionResult } from '../services/accountDeletion.service';
import { resolveApplicationPermissions } from '../services/applicationRoles.service';
import {
  KaanaCredentialControlUnavailableError,
  requireKaanaCredentialControl,
  type KaanaCredentialControl,
} from '../services/kaanaCredentialControl';
import { logger } from '../utils/logger';
import { resolveOperatorAccount } from '../utils/resolveUserIdentifier';
import {
  planAccountDeletions,
  recheckPlannedAccount,
  type DeletionPlan,
  type DeletionPolicy,
  type RefusedDeletion,
} from './delete-accounts';
import {
  providerConnectionPlanner,
  resolveAccountProviderConnections,
  type ProviderConnectionPlans,
  type ResolvedProviderConnection,
} from './moderationProviderConnections';
import {
  ACCOUNTS_MODERATE_PERMISSION,
  OXY_ACCOUNTS_APPLICATION_ID,
} from './seedOxyApplicationsSpecs';

/** A moderation deletion may take an account with an email or a key; nothing else widens. */
const MODERATION_POLICY: DeletionPolicy = { allowKey: true, allowEmail: true };
const REASON_MIN_LENGTH = 3;
const REASON_MAX_LENGTH = 500;

export interface ModerationDeleteArgs {
  identifiers: string[];
  operator: string;
  reason: string;
  confirm: boolean;
  /** Also settle provider connections stuck in custody reconciliation before deleting. */
  resolveProviderConnections?: boolean;
}

const USAGE =
  'Usage: moderation-delete-accounts --operator <username|id> --reason <text> <username|id>... [--resolve-provider-connections] [--confirm]';

/** `argv` without the node binary and script path. */
export function parseModerationDeleteArgs(argv: readonly string[]): ModerationDeleteArgs {
  const identifiers: string[] = [];
  let operator = '';
  let reason = '';
  let confirm = false;
  let resolveProviderConnections = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--confirm') {
      confirm = true;
    } else if (arg === '--resolve-provider-connections') {
      resolveProviderConnections = true;
    } else if (arg === '--operator' || arg === '--reason') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} needs a value. ${USAGE}`);
      }
      index += 1;
      if (arg === '--operator') operator = value.trim();
      else reason = value.trim();
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option ${arg}. ${USAGE}`);
    } else if (arg.trim()) {
      identifiers.push(arg.trim());
    }
  }
  if (!operator) throw new Error(`Name the operator. ${USAGE}`);
  if (reason.length < REASON_MIN_LENGTH || reason.length > REASON_MAX_LENGTH) {
    throw new Error(
      `Give a reason of ${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters. ${USAGE}`,
    );
  }
  if (identifiers.length === 0) throw new Error(`Name at least one account. ${USAGE}`);
  return {
    identifiers,
    operator,
    reason,
    confirm,
    ...(resolveProviderConnections && { resolveProviderConnections }),
  };
}

async function holdsModerationKey(userId: string): Promise<boolean> {
  const answer = await resolveApplicationPermissions(OXY_ACCOUNTS_APPLICATION_ID, userId);
  return answer?.permissions.includes(ACCOUNTS_MODERATE_PERMISSION) ?? false;
}

export interface ModerationOperator {
  id: string;
  username: string | null;
}

/** The operator, or why the run may not be attributed to them. Reads only. */
export async function resolveModerationOperator(
  identifier: string,
): Promise<ModerationOperator | { reason: string }> {
  const resolved = await resolveOperatorAccount(identifier);
  if ('reason' in resolved) return { reason: `operator: ${resolved.reason}` };
  const { account } = resolved;
  if (
    account.type !== 'local' ||
    account.kind !== 'personal' ||
    account.accountStatus !== 'active'
  ) {
    return { reason: 'operator: not an active local personal account' };
  }
  if (!(await holdsModerationKey(account.id))) {
    return { reason: `operator: does not hold ${ACCOUNTS_MODERATE_PERMISSION} on Oxy Accounts` };
  }
  return { id: account.id, username: account.username };
}

/** Why moderation may not take this planned account, beyond the shared plan's rules. */
async function moderationRefusal(accountId: string, operatorId: string): Promise<string | null> {
  if (accountId === operatorId) return 'is the operator';
  const [row] = await getDb()
    .select({ isStaff: users.isStaff })
    .from(users)
    .where(eq(users.id, accountId))
    .limit(1);
  if (row?.isStaff) return 'is a staff account';
  const [owned] = await getDb()
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.ownerAccountId, accountId), ne(applications.status, 'deleted')))
    .limit(1);
  if (owned) return 'owns an application';
  if (await holdsModerationKey(accountId)) return `holds ${ACCOUNTS_MODERATE_PERMISSION}`;
  return null;
}

/** The shared plan, narrowed by the moderation rules. Reads only. */
export async function planModerationDeletions(
  identifiers: readonly string[],
  operator: ModerationOperator,
  settlesProviderConnections?: DeletionPolicy['settlesProviderConnections'],
): Promise<DeletionPlan> {
  const plan = await planAccountDeletions(identifiers, {
    ...MODERATION_POLICY,
    settlesProviderConnections,
  });
  const planned: DeletionPlan['planned'] = [];
  const refused: RefusedDeletion[] = [...plan.refused];
  for (const entry of plan.planned) {
    const reason = await moderationRefusal(entry.id, operator.id);
    if (reason) refused.push({ identifier: entry.identifier, reason });
    else planned.push(entry);
  }
  return { planned, refused };
}

export interface ModerationDeleteReport {
  confirm: boolean;
  operator: ModerationOperator | null;
  reason: string;
  plan: DeletionPlan;
  /** With `--resolve-provider-connections`: each account's connections that hold it, and what happens to them. */
  providerConnections: ProviderConnectionPlans;
  results: {
    id: string;
    username: string | null;
    result: AccountDeletionResult;
    /** The provider connections settled just before the deletion; absent when there were none. */
    resolvedProviderConnections?: ResolvedProviderConnection[];
  }[];
  /** The operator could not be resolved or lost the key, or an account changed; the run stopped. */
  aborted?: RefusedDeletion;
}

/**
 * Check the operator, plan, and — only with `confirm` and nothing refused —
 * delete each planned account through the one deletion workflow.
 */
export async function runModerationDeletions(
  args: ModerationDeleteArgs,
  /** Kaana's signed credential control; resolved from the environment when needed and not given. */
  kaanaControl?: KaanaCredentialControl,
): Promise<ModerationDeleteReport> {
  const operator = await resolveModerationOperator(args.operator);
  if ('reason' in operator) {
    return {
      confirm: args.confirm,
      operator: null,
      reason: args.reason,
      plan: { planned: [], refused: [] },
      providerConnections: {},
      results: [],
      aborted: { identifier: args.operator, reason: operator.reason },
    };
  }
  let control: KaanaCredentialControl | undefined;
  if (args.resolveProviderConnections) {
    try {
      control = kaanaControl ?? requireKaanaCredentialControl();
    } catch (error) {
      if (!(error instanceof KaanaCredentialControlUnavailableError)) throw error;
      return {
        confirm: args.confirm,
        operator,
        reason: args.reason,
        plan: { planned: [], refused: [] },
        providerConnections: {},
        results: [],
        aborted: { identifier: args.operator, reason: error.message },
      };
    }
  }
  const planner = control ? providerConnectionPlanner(control) : undefined;
  const plan = await planModerationDeletions(args.identifiers, operator, planner?.settles);
  const report: ModerationDeleteReport = {
    confirm: args.confirm,
    operator,
    reason: args.reason,
    plan,
    providerConnections: planner?.plans ?? {},
    results: [],
  };
  if (!args.confirm || plan.refused.length > 0) return report;

  for (const account of plan.planned) {
    if (!(await holdsModerationKey(operator.id))) {
      report.aborted = {
        identifier: args.operator,
        reason: `operator no longer holds ${ACCOUNTS_MODERATE_PERMISSION}`,
      };
      return report;
    }
    const changed =
      (await recheckPlannedAccount(account, MODERATION_POLICY)) ??
      (await moderationRefusal(account.id, operator.id));
    if (changed) {
      report.aborted = {
        identifier: account.identifier,
        reason: `changed since the plan: ${changed}`,
      };
      return report;
    }
    let resolvedProviderConnections: ResolvedProviderConnection[] = [];
    const connectionPlan = report.providerConnections[account.id];
    if (control && connectionPlan) {
      const settled = await resolveAccountProviderConnections(
        connectionPlan,
        { accountId: operator.id, reason: args.reason },
        control,
      );
      resolvedProviderConnections = settled.resolved;
      logger.info('Provider connections settled by moderation decision', {
        userId: account.id,
        operatorId: operator.id,
        reason: args.reason,
        connections: settled.resolved,
      });
      if (settled.failed) {
        report.aborted = {
          identifier: account.identifier,
          reason: `provider connection ${settled.failed.connectionId} was not settled: ${settled.failed.result}`,
        };
        return report;
      }
    }
    const result = await deleteAccount(account.id, account.username);
    logger.info('Account deleted by moderation decision', {
      userId: account.id,
      username: account.username,
      operatorId: operator.id,
      reason: args.reason,
      retained: result.retained,
      accountEventId: result.accountEventId,
    });
    report.results.push({
      id: account.id,
      username: account.username,
      result,
      ...(resolvedProviderConnections.length > 0 && { resolvedProviderConnections }),
    });
  }
  return report;
}

async function main(): Promise<void> {
  const args = parseModerationDeleteArgs(process.argv.slice(2));
  await connectPostgres();
  try {
    const report = await runModerationDeletions(args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.operator === null) {
      process.stdout.write('Refused: the operator may not decide this. Nothing was deleted.\n');
      process.exitCode = 1;
    } else if (report.plan.refused.length > 0) {
      process.stdout.write('Refused: nothing was deleted.\n');
      process.exitCode = 1;
    } else if (report.aborted) {
      process.stdout.write(
        `Stopped: ${report.results.length} account(s) deleted before the run stopped.\n`,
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
        '[moderation-delete-accounts] failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      process.exitCode = 1;
    })
    .finally(() => {
      process.exit();
    });
}
