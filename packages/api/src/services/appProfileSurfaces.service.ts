/**
 * The profile surfaces Oxy's own applications are seeded with (OxyHQ/oxy#2602).
 *
 * Migration `0296` writes these rows for the applications that exist when it runs;
 * {@link ensureAppProfileSurfaces} writes the same rows for an application seeded
 * later (it is called at the end of the application seed), so the registry never
 * depends on which ran first. Both are insert-if-absent: a surface staff adjusted by
 * hand is never overwritten.
 *
 * Mention holds a display name, an avatar, a bio and links; Allo a bio. Every other
 * application has no surface (no per-app profile) until it is added here in a
 * reviewed change. The legal name is not a surface field for any application.
 */

import { inArray } from '@oxy.so/db/drizzle';
import { getDb, type Database } from '../config/postgres';
import { appProfileSurfaces } from '../db/schema/appProfileSurfaces';
import { applications } from '../db/schema/applications';
import { ALLO_APPLICATION_ID, MENTION_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';

export interface AppProfileSurfaceSeed {
  applicationId: string;
  supportsDisplayName: boolean;
  supportsAvatar: boolean;
  supportsBio: boolean;
  supportsLinks: boolean;
}

export const APP_PROFILE_SURFACE_SEEDS: readonly AppProfileSurfaceSeed[] = [
  {
    applicationId: MENTION_APPLICATION_ID,
    supportsDisplayName: true,
    supportsAvatar: true,
    supportsBio: true,
    supportsLinks: true,
  },
  {
    applicationId: ALLO_APPLICATION_ID,
    supportsDisplayName: false,
    supportsAvatar: false,
    supportsBio: true,
    supportsLinks: false,
  },
];

/**
 * Insert the seeded surfaces whose application row exists and that have none yet.
 * Returns how many rows were written. Safe to run any number of times, and a no-op
 * on a database where the applications are not seeded.
 */
export async function ensureAppProfileSurfaces(db: Database = getDb()): Promise<number> {
  const present = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      inArray(
        applications.id,
        APP_PROFILE_SURFACE_SEEDS.map((seed) => seed.applicationId),
      ),
    );
  const known = new Set(present.map((row) => row.id));
  const rows = APP_PROFILE_SURFACE_SEEDS.filter((seed) => known.has(seed.applicationId));
  if (rows.length === 0) return 0;
  const inserted = await db
    .insert(appProfileSurfaces)
    .values(rows)
    .onConflictDoNothing({ target: appProfileSurfaces.applicationId })
    .returning({ id: appProfileSurfaces.applicationId });
  return inserted.length;
}
