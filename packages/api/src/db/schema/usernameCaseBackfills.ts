/**
 * `username_case_backfills` — the usernames that were lowercased, as they were (ADR 0074).
 *
 * Every username is lowercase. Eight accounts predated that rule and held a capital
 * (`Viacheslav`, `LuisSantos`, …); migration `0321_lowercase_usernames` lowercased them and
 * wrote one row here for each, in the same statement, so the change can be read back and,
 * if it ever had to be, undone:
 *
 * ```sql
 * update users u set username = b.original_username
 *   from username_case_backfills b
 *  where b.user_id = u.id and u.username = b.username;
 * ```
 *
 * (That UPDATE would trip `users_username_lowercase_check`, which is the point: undoing it
 * means dropping the constraint first, deliberately.)
 *
 * It is a record, not a lookup. Nothing reads it at runtime: a request for the old
 * spelling is answered by a 301 to the lowercase URL, and the old spelling is not held for
 * anybody (it is not a name, only a way of writing one). It goes with the account:
 * deleting the user deletes the row.
 */

import { check, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { sql } from '@oxy.so/db/drizzle';
import { createdAt } from '@oxy.so/db';
import { users } from './users';

export const usernameCaseBackfills = pgTable(
  'username_case_backfills',
  {
    /** The account whose username was lowercased: one row per account, ever. */
    userId: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The username as it was stored, with its capitals. */
    originalUsername: text().notNull(),
    /** The username it became. */
    username: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // The row records a change of case and nothing else.
    check(
      'username_case_backfills_case_only_check',
      sql`${t.username} = lower(${t.originalUsername}) and ${t.originalUsername} <> ${t.username}`,
    ),
  ],
);
