/**
 * `app_profiles` — one person's optional override of their profile in ONE
 * application (OxyHQ/oxy#2602).
 *
 * The primary key is `(user_id, application_id)`: at most one override per person
 * per application. **No row means every field is `'oxy'`** — the application shows
 * the Oxy default, exactly as before this table existed — so there is no backfill
 * and nothing to keep in step for an account that never customised anything.
 *
 * ## Per field: a value and a source
 *
 * `display_name`, `avatar`, `bio` and `links` each carry a `*_source`:
 *
 * - `'oxy'` (default): the application shows the Oxy default. The stored value is
 *   kept NULL, so a person who switches back and forth never has a stale override.
 * - `'app'`: the application shows `value`, and falls back to the Oxy default when
 *   it is blank (an empty override never blanks a profile).
 *
 * Only fields the application's surface supports (`app_profile_surfaces`) are ever
 * written or read; the legal name is not a field here and never will be.
 *
 * ## Privacy (legal requirement)
 *
 * This table IS the mapping "this account has a profile in that application". It is
 * returned only to the account itself (Accounts → Profiles) and, for one row, to
 * the application that row belongs to. No public endpoint, feed, event, actor
 * document or error shape may reveal that two applications' profiles belong to the
 * same account. `link_to_other_profiles` is the per-application opt-in that would
 * let a public surface say so; it defaults to `false` and Phase 1 emits nothing from it.
 *
 * `version` increments on every write and is the optimistic-concurrency token
 * (`If-Match`) and the cache key of the resolved profile.
 *
 * `avatar` names a file the person owns, like `users.avatar`; it carries no foreign
 * key for the same reason (it may also name a not-yet-promoted upload).
 */

import { sql } from '@oxy.so/db/drizzle';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from '@oxy.so/db/drizzle/pg-core';
import { createdAt, updatedAt } from '@oxy.so/db';
import { applications } from './applications';
import { users } from './users';

/** Where a field's displayed value comes from. */
export const APP_PROFILE_FIELD_SOURCES = ['oxy', 'app'] as const;

export type AppProfileFieldSource = (typeof APP_PROFILE_FIELD_SOURCES)[number];

function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/** One link of an override: the owner's URL and optional title. */
export interface AppProfileStoredLink {
  url: string;
  title?: string;
}

export const appProfiles = pgTable(
  'app_profiles',
  {
    /** `CASCADE`: deleting the account deletes every override it holds. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** `CASCADE`: a deleted application has no profile left to override. */
    applicationId: text()
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    displayName: text(),
    avatar: text(),
    bio: text(),
    /** Array of `{ url, title? }`, at most 10. The shape is the owner's, not Clarity's. */
    links: jsonb().$type<AppProfileStoredLink[]>(),
    displayNameSource: text({ enum: APP_PROFILE_FIELD_SOURCES }).notNull().default('oxy'),
    avatarSource: text({ enum: APP_PROFILE_FIELD_SOURCES }).notNull().default('oxy'),
    bioSource: text({ enum: APP_PROFILE_FIELD_SOURCES }).notNull().default('oxy'),
    linksSource: text({ enum: APP_PROFILE_FIELD_SOURCES }).notNull().default('oxy'),
    /** The privacy opt-in (default off). Nothing in Phase 1 emits a cross-app link from it. */
    linkToOtherProfiles: boolean().notNull().default(false),
    /** Starts at 1 on insert, +1 per write. The `If-Match` token. */
    version: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.applicationId] }),
    // The referencing side of `application_id`: without it deleting an application scans the table.
    index('app_profiles_application_id_idx').on(t.applicationId),
    check('app_profiles_version_check', sql`${t.version} >= 1`),
    check(
      'app_profiles_display_name_source_check',
      sql`${t.displayNameSource} in (${sql.raw(inList(APP_PROFILE_FIELD_SOURCES))})`,
    ),
    check(
      'app_profiles_avatar_source_check',
      sql`${t.avatarSource} in (${sql.raw(inList(APP_PROFILE_FIELD_SOURCES))})`,
    ),
    check(
      'app_profiles_bio_source_check',
      sql`${t.bioSource} in (${sql.raw(inList(APP_PROFILE_FIELD_SOURCES))})`,
    ),
    check(
      'app_profiles_links_source_check',
      sql`${t.linksSource} in (${sql.raw(inList(APP_PROFILE_FIELD_SOURCES))})`,
    ),
    check(
      'app_profiles_links_shape_check',
      sql`${t.links} is null or (jsonb_typeof(${t.links}) = 'array' and jsonb_array_length(${t.links}) <= 10)`,
    ),
  ],
);

export type AppProfileRow = typeof appProfiles.$inferSelect;
