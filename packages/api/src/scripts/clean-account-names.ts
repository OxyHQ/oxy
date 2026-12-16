#!/usr/bin/env bun
/**
 * One-time clean of every stored account name by today's rule (owner, 2026-12-12): a person's
 * name is a real name (`@oxy.so/core` `personName.ts`), so `⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ
 * (Ben Royce)` becomes `VOTE cynicism acceptance Ben Royce`.
 *
 * Why it exists: new names are held to the rule as they are written (a native edit is refused,
 * a synced name is cleaned on every sync), but names stored before it keep their superscripts,
 * fancy fonts and emoji until someone edits or re-syncs them.
 *
 * Every row, native and federated, any status: each of `name_first`, `name_last` and
 * `name_display` goes through `cleanAccountName` by the row's `kind` — the very function every
 * write path uses — so a cleaned row is byte-identical to one written today. A person's name
 * by the person rule; every other kind (organization, channel, bot, …) by the title rule, which
 * this run leaves as it was for a title already clean. A part that cleans to nothing is stored
 * as NULL, and apps show the handle.
 *
 *   - Dry run (DEFAULT): writes nothing; prints the counts and every change it would make.
 *   - Apply: each changed row is written only if its name still is what was read (a row the
 *     person edited meanwhile is skipped and counted), then its user cache is invalidated and
 *     the change broadcast, so Mention and every other app drop their copy.
 *   - Resumable: rows go in id order; the summary's `after` is the cursor to pass back.
 *   - Time-budgeted: it stops cleanly after TIME_BUDGET_MS (default 40 min), between batches,
 *     with `done: false`, so a run never outlives the workflow that started it.
 *
 * Run (inside the oxy-api image, working dir /app):
 *   bun run packages/api/src/scripts/clean-account-names.ts            # dry run
 *   bun run packages/api/src/scripts/clean-account-names.ts --apply
 *
 * Env:
 *   DATABASE_URL    Postgres (required)
 *   DRY_RUN=false   Same as --apply; anything else is a dry run
 *   BATCH_SIZE      Rows per batch (default 500)
 *   AFTER           Resume after this user id (also `--after=<id>`)
 *   TIME_BUDGET_MS  Stop after this long (default 2400000)
 *   EXAMPLES        Changes printed in full (default all; 0 prints counts only)
 *   REDIS_URL       Enables the cache invalidation broadcast (apply)
 */

import type { AccountKind } from '@oxy.so/contracts';
import { and, asc, eq, gt, isNull, type SQL } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../config/postgres';
import { closeRedis, getRedisClient } from '../config/redis';
import { users } from '../db/schema/users';
import { cleanAccountName } from '../utils/displayNameSanitize';
import userCache from '../utils/userCache';

export const DEFAULT_TIME_BUDGET_MS = 40 * 60 * 1000;

const NAME_COLUMNS = ['nameFirst', 'nameLast', 'nameDisplay'] as const;
type NameColumn = (typeof NAME_COLUMNS)[number];
type NameValues = Record<NameColumn, string | null>;

export interface CleanAccountNamesResult {
  apply: boolean;
  scanned: number;
  /** Rows whose name the rule changes. */
  changed: number;
  /** Changed rows by `<type>/<kind>` (`federated/personal`, `local/personal`, …). */
  byAccount: Record<string, number>;
  /** Changed rows left with no name at all (apps show the handle). */
  emptied: number;
  /** Rows written (apply). */
  written: number;
  /** Rows whose name changed between the read and the write; left for the next run. */
  changedConcurrently: number;
  /** Resume cursor: the last user id visited. */
  after: string;
  /** Whether every row was visited (false when the time budget ran out first). */
  done: boolean;
}

export interface CleanAccountNamesOptions {
  apply?: boolean;
  batchSize?: number;
  after?: string;
  timeBudgetMs?: number;
  /** How many changes to print in full; the rest are only counted. */
  examples?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/** The name columns of a row cleaned by its kind's rule, a part with nothing left as NULL. */
export function cleanedNameColumns(row: NameValues & { kind: AccountKind }): NameValues {
  const clean = (value: string | null) =>
    value === null ? null : cleanAccountName(value, row.kind) || null;
  return {
    nameFirst: clean(row.nameFirst),
    nameLast: clean(row.nameLast),
    nameDisplay: clean(row.nameDisplay),
  };
}

/** `column` still holds `value` (NULL compared as NULL). */
function stillHolds(column: NameColumn, value: string | null): SQL {
  return value === null ? isNull(users[column]) : eq(users[column], value);
}

export async function cleanAccountNames(
  opts: CleanAccountNamesOptions = {},
): Promise<CleanAccountNamesResult> {
  const apply = opts.apply === true;
  const batchSize = opts.batchSize ?? 500;
  const log = opts.log ?? (() => undefined);
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  let examples = opts.examples ?? Number.POSITIVE_INFINITY;
  const result: CleanAccountNamesResult = {
    apply,
    scanned: 0,
    changed: 0,
    byAccount: {},
    emptied: 0,
    written: 0,
    changedConcurrently: 0,
    after: opts.after ?? '',
    done: false,
  };

  while (now() < deadline) {
    const rows = await getDb()
      .select({
        id: users.id,
        type: users.type,
        kind: users.kind,
        nameFirst: users.nameFirst,
        nameLast: users.nameLast,
        nameDisplay: users.nameDisplay,
      })
      .from(users)
      .where(result.after ? gt(users.id, result.after) : undefined)
      .orderBy(asc(users.id))
      .limit(batchSize);
    if (rows.length === 0) {
      result.done = true;
      break;
    }

    for (const row of rows) {
      result.scanned += 1;
      const next = cleanedNameColumns(row);
      if (NAME_COLUMNS.every((column) => next[column] === row[column])) continue;

      result.changed += 1;
      const account = `${row.type}/${row.kind}`;
      result.byAccount[account] = (result.byAccount[account] ?? 0) + 1;
      if (NAME_COLUMNS.every((column) => next[column] === null)) result.emptied += 1;

      if (apply) {
        const updated = await getDb()
          .update(users)
          .set(next)
          .where(and(eq(users.id, row.id), ...NAME_COLUMNS.map((c) => stillHolds(c, row[c]))))
          .returning({ id: users.id });
        if (updated.length === 0) {
          result.changedConcurrently += 1;
          continue;
        }
        result.written += 1;
        userCache.invalidate(row.id);
      }
      if (examples > 0) {
        examples -= 1;
        log(
          JSON.stringify({
            userId: row.id,
            account,
            action: apply ? 'cleaned' : 'would_clean',
            from: {
              nameFirst: row.nameFirst,
              nameLast: row.nameLast,
              nameDisplay: row.nameDisplay,
            },
            to: next,
          }),
        );
      }
    }

    result.after = rows[rows.length - 1].id;
    const { scanned, changed, written, after } = result;
    log(JSON.stringify({ progress: { scanned, changed, written, after } }));
  }
  return result;
}

/** Wait (bounded) for the shared Redis client, so every invalidation is broadcast. */
async function redisReady(timeoutMs = 15_000): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) return false;
  const deadline = Date.now() + timeoutMs;
  while (redis.status !== 'ready' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return redis.status === 'ready';
}

/** The report IS the output of this one-shot: one JSON line per change, then a summary. */
function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function nonNegativeInt(value: string | undefined): number | undefined {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply =
    argv.includes('--apply') || (process.env.DRY_RUN ?? '').trim().toLowerCase() === 'false';
  const afterArg = argv.find((value) => value.startsWith('--after='))?.slice('--after='.length);
  await connectPostgres();
  try {
    // Apply refuses to write names other apps cannot hear about.
    if (apply && process.env.REDIS_URL && !(await redisReady())) {
      throw new Error('Redis was not ready, so the cache invalidations could not be broadcast');
    }
    const result = await cleanAccountNames({
      apply,
      batchSize: nonNegativeInt(process.env.BATCH_SIZE) || undefined,
      after: afterArg ?? process.env.AFTER ?? undefined,
      timeBudgetMs: nonNegativeInt(process.env.TIME_BUDGET_MS) || undefined,
      examples: nonNegativeInt(process.env.EXAMPLES),
      log: print,
    });
    print(JSON.stringify({ summary: result }));
  } finally {
    // An invalidation opens a persistent Redis socket.
    try {
      await closePostgres();
    } finally {
      await closeRedis();
    }
  }
}

if (require.main === module) {
  void main()
    .catch((err: unknown) => {
      console.error(
        `Account name clean failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    })
    .then(async () => {
      await Promise.all(
        [process.stdout, process.stderr].map(
          (stream) =>
            new Promise<void>((resolve) => {
              stream.write('', () => resolve());
            }),
        ),
      );
      process.exit(process.exitCode ?? 0);
    });
}
