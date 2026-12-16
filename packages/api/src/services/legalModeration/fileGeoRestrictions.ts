/**
 * Territorial restriction of an Oxy file, enforced at serving time.
 *
 * `cloud.oxy.so` is a Cloudflare Worker over R2 (`workers/cloud`) and the Worker knows each
 * request's country (`request.cf.country`); the API behind its ALB does not. So the restriction
 * is written ON the public objects as R2 user metadata (`geo-block: DE,FR`, or `*`), the Worker
 * reads it from the object — and from the cached copy, which keeps it as a response header — and
 * answers 451 to a viewer in a listed country. Private and unlisted files are not served by the
 * Worker (only by the owner or a grant) and carry no territorial rule.
 *
 * `file_geo_restrictions` is the record; this module is what makes the objects say so. It is
 * idempotent, and the sweep re-applies it hourly so a rendition made after the restriction (a
 * new size of an image) cannot stay unrestricted.
 */

import { and, eq, isNotNull, isNull, lt, or } from '@oxy.so/db/drizzle';
import { GEO_RESTRICTION_WORLDWIDE } from '@oxy.so/contracts';
import { applyPublicPrefix, isServedPublicly } from '../../config/cdn';
import { getDb, type DatabaseOrTransaction } from '../../config/postgres';
import { fileGeoRestrictions } from '../../db/schema';
import { logger } from '../../utils/logger';
import { assetService } from '../assetServiceSingleton';
import { findFilesByIds } from '../fileRepository';
import { s3Service } from '../s3ServiceSingleton';

/** The metadata key the Worker reads (R2 lowercases user metadata keys). */
export const GEO_BLOCK_METADATA_KEY = 'geo-block';

/** How long a restriction goes unchecked before the sweep looks at its objects again. */
export const GEO_RECONCILE_MS = 60 * 60 * 1000;

/** Record a restriction of `fileIds` in `countries` (`*` for everywhere). Idempotent per (source, file). */
export async function recordFileGeoRestrictions(
  db: DatabaseOrTransaction,
  input: {
    fileIds: readonly string[];
    countries: readonly string[];
    sourceType: string;
    sourceId: string;
  },
): Promise<void> {
  if (input.fileIds.length === 0) return;
  await db
    .insert(fileGeoRestrictions)
    .values(
      input.fileIds.map((fileId) => ({
        fileId,
        countries: [...input.countries],
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      })),
    )
    .onConflictDoNothing();
}

/** The value the Worker reads for a file: the union of its active restrictions, `*` winning. */
export function geoBlockValue(
  restrictions: readonly { countries: readonly string[] }[],
): string | null {
  const all = new Set(restrictions.flatMap((restriction) => restriction.countries));
  if (all.size === 0) return null;
  if (all.has(GEO_RESTRICTION_WORLDWIDE)) return GEO_RESTRICTION_WORLDWIDE;
  return [...all].sort().join(',');
}

/** Make the public objects of `fileIds` carry what their active restrictions say. Never throws. */
export async function applyGeoRestrictions(
  fileIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  let applied = 0;
  for (const file of await findFilesByIds([...fileIds])) {
    try {
      const restrictions = await getDb()
        .select({ id: fileGeoRestrictions.id, countries: fileGeoRestrictions.countries })
        .from(fileGeoRestrictions)
        .where(and(eq(fileGeoRestrictions.fileId, file.id), isNull(fileGeoRestrictions.liftedAt)));
      if (!isServedPublicly(file)) {
        // Nothing on the CDN to mark; the rule travels with the record if the file is made public later.
        continue;
      }
      const value = geoBlockValue(restrictions);
      for (const key of new Set([
        file.storageKey,
        ...file.variants.map((variant) => variant.key),
      ])) {
        await s3Service.setObjectMetadata(applyPublicPrefix(key), {
          [GEO_BLOCK_METADATA_KEY]: value,
        });
      }
      assetService.refreshServedPaths(file);
      await getDb()
        .update(fileGeoRestrictions)
        .set({ appliedAt: now })
        .where(and(eq(fileGeoRestrictions.fileId, file.id), isNull(fileGeoRestrictions.liftedAt)));
      applied += 1;
    } catch (error) {
      logger.error(
        '[GeoRestriction] A file’s objects could not be marked; the sweep retries',
        error instanceof Error ? error : new Error(String(error)),
        { fileId: file.id },
      );
    }
  }
  return applied;
}

/** The sweep: restrictions whose objects were never marked, or not checked for an hour. */
export async function reconcileGeoRestrictions(now: Date, limit = 100): Promise<number> {
  const due = await getDb()
    .selectDistinct({ fileId: fileGeoRestrictions.fileId })
    .from(fileGeoRestrictions)
    .where(
      and(
        isNull(fileGeoRestrictions.liftedAt),
        or(
          isNull(fileGeoRestrictions.appliedAt),
          lt(fileGeoRestrictions.appliedAt, new Date(now.getTime() - GEO_RECONCILE_MS)),
        ),
      ),
    )
    .limit(limit);
  return applyGeoRestrictions(
    due.map((row) => row.fileId),
    now,
  );
}

/** Whether a file has an active territorial restriction (for tests and the audit). */
export async function isGeoRestricted(fileId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: fileGeoRestrictions.id })
    .from(fileGeoRestrictions)
    .where(
      and(
        eq(fileGeoRestrictions.fileId, fileId),
        isNull(fileGeoRestrictions.liftedAt),
        isNotNull(fileGeoRestrictions.countries),
      ),
    )
    .limit(1);
  return row !== undefined;
}
