/**
 * A `users` UPDATE that reports whether it changed anything a consumer can see.
 *
 * WHY — every `userCache.invalidate` publishes `oxy:user:invalidate`, and each
 * event costs every subscriber a re-read (Mention: an author check that reads
 * `/users/by-ids` and `/profiles/username`, plus cache evictions). A federated
 * refresh rewrites the whole source profile even when the source did not
 * change, and an avatar check that the host answers "not modified" advances a
 * clock. Publishing on those was ~3 events per identical refresh.
 *
 * HOW — the row is locked and read (`SELECT … FOR UPDATE`), written, and the
 * write's own `RETURNING` is compared with what was read: the values the
 * statement actually produced, not a prediction from the input. The lock is
 * taken at the spot the UPDATE would have taken it, so the lock order of the
 * surrounding transaction does not move.
 *
 * WHAT COUNTS — every column the write sets, except the bookkeeping clocks and
 * retry state below, which no Oxy read path serves to another app. A column
 * that is not listed counts as visible, so a new column added to a write
 * publishes until someone decides otherwise (fail open).
 */
import type { MetricDefinition } from '@oxy.so/telemetry/metrics';
import { getTableColumns, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DatabaseOrTransaction } from '../config/postgres';
import { users } from '../db/schema/users';
import { emfPublisher } from './emfPublishers';

type UserColumnName = keyof ReturnType<typeof getTableColumns<typeof users>>;

/**
 * Columns a write may move without any consumer being able to tell: write
 * timestamps, the source fetch clocks, the conditional-request validators and
 * the avatar retry debt. None is in the public projection
 * (`publicUserColumns`) or the account document (`readAccountDocument`).
 */
export const UNOBSERVED_USER_COLUMNS: ReadonlySet<string> = new Set<UserColumnName>([
  'updatedAt',
  'federationLastResolvedAt',
  'federationLastAvatarFetchedAt',
  'federationAvatarETag',
  'federationAvatarLastModified',
  'federationAvatarRetryAt',
  'federationAvatarAttempts',
  'federationAvatarFailure',
]);

/** The observed columns a `set` object writes, as a drizzle selection. */
export function observedUserColumns(set: Record<string, unknown>) {
  const all: Record<string, AnyPgColumn> = getTableColumns(users);
  const selection: Record<string, AnyPgColumn> = {};
  for (const key of Object.keys(set)) {
    if (UNOBSERVED_USER_COLUMNS.has(key) || set[key] === undefined) continue;
    const column = all[key];
    // A key that is not a column writes nothing (drizzle drops it); nothing to compare.
    if (column) selection[key] = column;
  }
  return selection;
}

/** Value equality of two rows as Postgres returned them (dates, arrays and jsonb included). */
export function sameObservedRow(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): boolean {
  if (!before || !after) return false;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (comparable(before[key]) !== comparable(after[key])) return false;
  }
  return true;
}

function comparable(value: unknown): string {
  // JSON.stringify turns a Date into its ISO string; undefined and null are both "no value".
  return JSON.stringify(value ?? null);
}

/** Outcome of {@link updateUserObserved}. */
export interface ObservedUserWrite {
  /** Whether a row matched `where` and was written. */
  written: boolean;
  /** Whether a column a consumer can see now holds a different value. True when unsure. */
  changed: boolean;
}

/**
 * Run `UPDATE users SET <set> WHERE <where>` in `tx` and report whether an
 * observed column changed. Must run inside a transaction: the `FOR UPDATE` read
 * and the write have to see the same row.
 */
export async function updateUserObserved(
  tx: DatabaseOrTransaction,
  where: SQL | undefined,
  set: Partial<Record<UserColumnName, unknown>>,
): Promise<ObservedUserWrite> {
  const observed = observedUserColumns(set);
  const write = tx.update(users).set(set as Partial<typeof users.$inferInsert>);
  if (Object.keys(observed).length === 0) {
    const rows = await write.where(where).returning({ id: users.id });
    return { written: rows.length > 0, changed: false };
  }
  const [before] = await tx.select(observed).from(users).where(where).for('update');
  const [after] = await write.where(where).returning(observed);
  if (!after) return { written: false, changed: false };
  return { written: true, changed: !sameObservedRow(before, after) };
}

/**
 * One federated write that decided whether to publish, by `Source`
 * (`refresh`: a source profile re-registered; `avatar`: the avatar worker;
 * `avatar_retry`: the retry sweep) and `Outcome` (`published` | `unchanged`).
 * `unchanged` is exactly the traffic this module removed from
 * `oxy:user:invalidate`; the sum is what used to be published.
 */
export const IDENTITY_WRITE_INVALIDATION_METRIC: MetricDefinition = {
  name: 'IdentityWriteInvalidation',
  unit: 'Count',
  kind: 'sum',
  dimensionSets: [['Source', 'Outcome']],
};

/** Count one decision (`Oxy/Identity`, Service `oxy-api`). Never throws; off ECS it records nothing. */
export function countIdentityWriteInvalidation(
  source: 'refresh' | 'avatar' | 'avatar_retry',
  published: boolean,
): void {
  try {
    emfPublisher('Oxy/Identity', 'oxy-api')?.record(IDENTITY_WRITE_INVALIDATION_METRIC, 1, {
      Source: source,
      Outcome: published ? 'published' : 'unchanged',
    });
  } catch {
    // Metrics never fail a write.
  }
}
