/**
 * `app_profile_surfaces` — which Oxy applications show a profile of their own, and
 * which fields of it the person may override (OxyHQ/oxy#2602, "Accounts Center").
 *
 * Oxy owns identity: the username, the legal name (`name_first`/`name_last`) and
 * the DEFAULT public display name, avatar, bio and links. An application with a
 * surface row may additionally hold an override for the fields it declares here
 * (`app_profiles`), so one person can present differently in Mention and in Allo.
 * The legal name is never a field of any surface: no application overrides it.
 *
 * ## The registry decides what an application can hold
 *
 * `supports_*` is the single source of "which fields does this app have". The
 * server rejects a write that names a field the application does not support
 * (`FIELD_NOT_SUPPORTED_FOR_APP`), on the owner routes, the application routes
 * and every tool alike, and the resolver ignores an override whose field the
 * application no longer supports. An application with no row here, or a row with
 * every flag false, has no per-app profile at all and always shows the Oxy default.
 *
 * ## Seeded, never inferred
 *
 * The rows are written by migration `0295` for the applications that exist at that
 * moment (Mention: display name, avatar, bio, links; Allo: bio) and by
 * `ensureAppProfileSurfaces` for an application seeded later. Adding an
 * application's surface is a reviewed registry change, not a runtime decision.
 *
 * `CASCADE` from `applications`: a deleted application has no profile to show.
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, check, integer, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, updatedAt } from '@oxy.so/db';
import { applications } from './applications';

export const appProfileSurfaces = pgTable(
  'app_profile_surfaces',
  {
    applicationId: text()
      .primaryKey()
      .references(() => applications.id, { onDelete: 'cascade' }),
    supportsDisplayName: boolean().notNull().default(false),
    supportsAvatar: boolean().notNull().default(false),
    supportsBio: boolean().notNull().default(false),
    supportsLinks: boolean().notNull().default(false),
    /** Longest bio the application shows, in characters. NULL: the platform default. */
    bioMaxLength: integer(),
    /** Most links the application shows. NULL: the platform maximum. */
    linksMax: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'app_profile_surfaces_bio_max_length_check',
      sql`${t.bioMaxLength} is null or ${t.bioMaxLength} between 1 and 5000`,
    ),
    check(
      'app_profile_surfaces_links_max_check',
      sql`${t.linksMax} is null or ${t.linksMax} between 1 and 10`,
    ),
  ],
);

export type AppProfileSurfaceRow = typeof appProfileSurfaces.$inferSelect;
