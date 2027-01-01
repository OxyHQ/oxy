#!/usr/bin/env node
/**
 * Merge duplicate business-directory organizations into their canonical entries
 * by MODERATION decision — the same `mergeOrganizations` the staff route
 * `POST /organizations/{accountId}/merge` calls
 * (`services/organization-directory.service.ts`), never a second implementation:
 * every refusal the service has (a claimed source, one that is not active, a
 * target that is not active or inactive, an operating account with members,
 * applications, sessions, credentials or a pending claim) applies unchanged, and
 * the merge writes the same `organization_directory_audit` row, with the
 * operator as the reviewer and `--reason` as the evidence reference.
 *
 * Who may run it. The service itself decides nothing about authority: it
 * records `actorUserId` and trusts its caller. The route's authority is a live
 * staff personal session (`staffDecision`); this script's is the moderation
 * operator the sibling `moderation-delete-accounts.ts` uses — `--operator`, an
 * id or a username, an active local personal account that holds
 * `accounts.moderate` on Oxy Accounts (the first-party key the owning
 * organization's owners and admins hold, ADR 0056), read live through
 * `resolveApplicationPermissions` for the plan and again before every merge.
 * No list of operators, no grant. Its trust boundary is the same one-off ECS
 * task on the API's live task definition.
 *
 * What it takes: `<source>=<target>` pairs, each side an account id or a
 * username; both must be organization accounts. An account may not be both a
 * source and a target (nor a source twice) in one run: the plan cannot see the
 * effect of an earlier merge, so a chain is two runs.
 *
 * DRY-RUN BY DEFAULT: without `--confirm` every pair is run through the
 * service's own code inside a transaction that is rolled back, so the answer is
 * exactly what `--confirm` would do and nothing is written. ANY refusal in the
 * plan stops the run before anything is merged. Output is JSON on stdout (ids
 * and usernames only).
 *
 * Run (inside the oxy-api image, working dir /app):
 *   node packages/api/dist/scripts/merge-directory-organizations.js \
 *     --operator nate --reason "duplicate directory entries, 2026-12" \
 *     <source>=<target>...            # dry run
 *   node packages/api/dist/scripts/merge-directory-organizations.js \
 *     --operator nate --reason "duplicate directory entries, 2026-12" \
 *     <source>=<target>... --confirm  # merge
 */

import { closePostgres, connectPostgres } from '../config/postgres';
import { closeRedis } from '../config/redis';
import {
  mergeOrganizations,
  OrganizationDirectoryError,
} from '../services/organization-directory.service';
import { logger } from '../utils/logger';
import { resolveOperatorAccount } from '../utils/resolveUserIdentifier';
import { resolveModerationOperator, type ModerationOperator } from './moderation-delete-accounts';

const REASON_MIN_LENGTH = 3;
const REASON_MAX_LENGTH = 500;

export interface MergePair {
  source: string;
  target: string;
}

export interface MergeDirectoryArgs {
  pairs: MergePair[];
  operator: string;
  reason: string;
  confirm: boolean;
}

const USAGE =
  'Usage: merge-directory-organizations --operator <username|id> --reason <text> <source>=<target>... [--confirm]';

/** `argv` without the node binary and script path. */
export function parseMergeDirectoryArgs(argv: readonly string[]): MergeDirectoryArgs {
  const pairs: MergePair[] = [];
  let operator = '';
  let reason = '';
  let confirm = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--confirm') {
      confirm = true;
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
      const [source, target, ...rest] = arg.split('=').map((part) => part.trim());
      if (!source || !target || rest.length > 0) {
        throw new Error(`"${arg}" is not <source>=<target>. ${USAGE}`);
      }
      pairs.push({ source, target });
    }
  }
  if (!operator) throw new Error(`Name the operator. ${USAGE}`);
  if (reason.length < REASON_MIN_LENGTH || reason.length > REASON_MAX_LENGTH) {
    throw new Error(
      `Give a reason of ${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters. ${USAGE}`,
    );
  }
  if (pairs.length === 0) throw new Error(`Name at least one <source>=<target> pair. ${USAGE}`);
  return { pairs, operator, reason, confirm };
}

export interface MergeAccount {
  id: string;
  username: string | null;
}

export interface PlannedMerge {
  pair: MergePair;
  source: MergeAccount;
  target: MergeAccount;
}

export interface RefusedMerge {
  pair: MergePair;
  reason: string;
}

export interface MergePlan {
  planned: PlannedMerge[];
  refused: RefusedMerge[];
}

async function resolveOrganization(
  identifier: string,
  role: 'source' | 'target',
): Promise<MergeAccount | { reason: string }> {
  const resolved = await resolveOperatorAccount(identifier);
  if ('reason' in resolved) return { reason: `${role}: ${resolved.reason}` };
  const { account } = resolved;
  if (account.kind !== 'organization') {
    return { reason: `${role}: not an organization account (kind=${account.kind})` };
  }
  return { id: account.id, username: account.username };
}

function refusalOf(error: unknown): string {
  if (error instanceof OrganizationDirectoryError) return `${error.code}: ${error.message}`;
  throw error;
}

/**
 * Resolve every pair and run it through the service's own checks, rolled back.
 * Reads only.
 */
export async function planDirectoryMerges(
  pairs: readonly MergePair[],
  operator: ModerationOperator,
  reason: string,
): Promise<MergePlan> {
  const planned: PlannedMerge[] = [];
  const refused: RefusedMerge[] = [];
  const resolved: { pair: MergePair; source: MergeAccount; target: MergeAccount }[] = [];

  for (const pair of pairs) {
    const source = await resolveOrganization(pair.source, 'source');
    if ('reason' in source) {
      refused.push({ pair, reason: source.reason });
      continue;
    }
    const target = await resolveOrganization(pair.target, 'target');
    if ('reason' in target) {
      refused.push({ pair, reason: target.reason });
      continue;
    }
    if (source.id === target.id) {
      refused.push({ pair, reason: 'source and target are the same organization' });
      continue;
    }
    resolved.push({ pair, source, target });
  }

  const sources = new Set<string>();
  const targets = new Set(resolved.map((entry) => entry.target.id));
  for (const entry of resolved) {
    if (sources.has(entry.source.id)) {
      refused.push({ pair: entry.pair, reason: 'source appears in more than one pair' });
      continue;
    }
    sources.add(entry.source.id);
    if (targets.has(entry.source.id)) {
      refused.push({
        pair: entry.pair,
        reason: 'source is also a target in this run; merge chains are separate runs',
      });
      continue;
    }
    try {
      await mergeOrganizations(entry.source.id, entry.target.id, operator.id, reason, {
        dryRun: true,
      });
    } catch (error) {
      refused.push({ pair: entry.pair, reason: refusalOf(error) });
      continue;
    }
    planned.push(entry);
  }
  return { planned, refused };
}

export interface MergeDirectoryReport {
  confirm: boolean;
  operator: ModerationOperator | null;
  reason: string;
  plan: MergePlan;
  merged: { source: MergeAccount; target: MergeAccount }[];
  /** The operator could not be resolved or lost the key, or a merge was refused; the run stopped. */
  aborted?: { identifier: string; reason: string };
}

/**
 * Check the operator, plan, and — only with `confirm` and nothing refused —
 * merge each planned pair through the one service function.
 */
export async function runDirectoryMerges(args: MergeDirectoryArgs): Promise<MergeDirectoryReport> {
  const operator = await resolveModerationOperator(args.operator);
  if ('reason' in operator) {
    return {
      confirm: args.confirm,
      operator: null,
      reason: args.reason,
      plan: { planned: [], refused: [] },
      merged: [],
      aborted: { identifier: args.operator, reason: operator.reason },
    };
  }
  const plan = await planDirectoryMerges(args.pairs, operator, args.reason);
  const report: MergeDirectoryReport = {
    confirm: args.confirm,
    operator,
    reason: args.reason,
    plan,
    merged: [],
  };
  if (!args.confirm || plan.refused.length > 0) return report;

  for (const entry of plan.planned) {
    // The key is read again before every merge: it may be revoked mid-run.
    const current = await resolveModerationOperator(args.operator);
    if ('reason' in current || current.id !== operator.id) {
      report.aborted = {
        identifier: args.operator,
        reason: 'reason' in current ? current.reason : 'operator changed during the run',
      };
      return report;
    }
    try {
      await mergeOrganizations(entry.source.id, entry.target.id, operator.id, args.reason);
    } catch (error) {
      report.aborted = {
        identifier: `${entry.pair.source}=${entry.pair.target}`,
        reason: `changed since the plan: ${refusalOf(error)}`,
      };
      return report;
    }
    logger.info('Directory organization merged by moderation decision', {
      sourceId: entry.source.id,
      targetId: entry.target.id,
      operatorId: operator.id,
      reason: args.reason,
    });
    report.merged.push({ source: entry.source, target: entry.target });
  }
  return report;
}

async function main(): Promise<void> {
  const args = parseMergeDirectoryArgs(process.argv.slice(2));
  await connectPostgres();
  try {
    const report = await runDirectoryMerges(args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.operator === null) {
      process.stdout.write('Refused: the operator may not decide this. Nothing was merged.\n');
      process.exitCode = 1;
    } else if (report.plan.refused.length > 0) {
      process.stdout.write('Refused: nothing was merged.\n');
      process.exitCode = 1;
    } else if (report.aborted) {
      process.stdout.write(
        `Stopped: ${report.merged.length} organization(s) merged before the run stopped.\n`,
      );
      process.exitCode = 1;
    } else if (!args.confirm) {
      process.stdout.write('Dry run: nothing was merged. Re-run with --confirm to merge.\n');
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
        '[merge-directory-organizations] failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      process.exitCode = 1;
    })
    .finally(() => {
      process.exit();
    });
}
