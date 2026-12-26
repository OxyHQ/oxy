/**
 * `update_check_counts` — how many manifest checks Oxy Updates answered per
 * (application, runtime version, update the device runs, day). A counter, never
 * a log: one row per key and day, incremented on each check. Nothing of the
 * device is stored (no device key, IP, user or header beyond the two below), so
 * an operator can see how many checks still come from an old update and nothing
 * about who sends them.
 *
 * `update_id` is the `expo-current-update-id` the device sent, or `unknown` when
 * it sent none or not a UUID: a value the public endpoint cannot be made to
 * multiply rows with.
 */
import { sql } from '@oxy.so/db/drizzle';
import { check, date, index, integer, pgTable, text, unique } from '@oxy.so/db/drizzle/pg-core';
import { generatedId, timestamptz } from '@oxy.so/db';
import { applications } from './applications';

/** How long the counts are kept: long enough to follow a rollout to its end. */
export const UPDATE_CHECK_COUNT_RETENTION_SECONDS = 90 * 86400;

export const updateCheckCounts = pgTable(
  'update_check_counts',
  {
    id: generatedId(),
    /** `CASCADE` — the counts of an application that no longer exists describe nothing. */
    applicationId: text()
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    runtimeVersion: text().notNull(),
    updateId: text().notNull(),
    day: date({ mode: 'string' }).notNull(),
    count: integer().notNull().default(1),
    lastAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    check('update_check_counts_count_check', sql`${t.count} >= 1`),
    unique('update_check_counts_key').on(t.applicationId, t.runtimeVersion, t.updateId, t.day),
    index('update_check_counts_last_at_idx').on(t.lastAt),
  ],
);
