import { loadProductBillingCatalogue } from '../services/productBillingCatalogue.service';
import { storageCapacityDetail, reservedStorageBytes } from '../services/storageQuota.service';
import type { Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../config/postgres';
import { fileVariants, files } from '../db/schema';
import { resolveUserSubscriptionPlan } from '../utils/subscriptionPlan';
import type { AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';
import { storedMail } from '../services/folderCounts';
import { sendIfDatabaseReadOnly } from '../utils/databaseReadOnly';

const STORAGE_CATEGORIES = ['documents', 'photosVideos', 'recordings', 'other'] as const;
type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

/**
 * Which bucket a file counts towards, from its MIME type.
 *
 * A `CASE` ladder whose order matters — `application/` must not shadow
 * `video/`. `~` is case-sensitive.
 */
const CATEGORY = sql<StorageCategory>`case
  when ${files.mime} ~ '^(image|video)/' then 'photosVideos'
  when ${files.mime} ~ '^audio/' then 'recordings'
  when ${files.mime} ~ '^(text|application)/' then 'documents'
  else 'other'
end`;

/**
 * Bytes a file occupies INCLUDING its renditions.
 *
 * The renditions are their own table, so the inner sum is a correlated
 * subquery. `coalesce` matters: `sum` over no rows — or
 * over rows whose `size` is NULL, which a still-encoding rendition has — is
 * NULL, not 0, and `bigint + NULL` would make the whole file's contribution
 * vanish rather than count its original bytes.
 *
 * **The correlated reference is the dangerous part, and it was checked rather
 * than assumed.** A drizzle column interpolated into `sql` can render BARE when
 * its table is not in the statement's `FROM`, in which case
 * `where "file_id" = "id"` resolves BOTH names against `file_variants`, matches
 * nothing, and returns a plausible-looking total with the renditions silently
 * missing — no error (`CONVENTIONS.md`, "Trap, second guise"). Interpolating the
 * Column objects into a raw `sql` template with the outer `files` in scope
 * renders `"file_variants"."file_id" = "files"."id"`, fully qualified. The
 * behavioural guard is `__tests__/storage.controller.test.ts`, which adds a
 * rendition to an existing file and requires the total to MOVE.
 */
const TOTAL_BYTES = sql<string>`${files.size} + coalesce((
  select sum(${fileVariants.size})
  from ${fileVariants}
  where ${fileVariants.fileId} = ${files.id}
), 0)`;

export const getStorageUsage = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?._id?.toString() || req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const subscriptionPlan = await resolveUserSubscriptionPlan(userId);
    const catalogue = await loadProductBillingCatalogue();
    // The same capacity admission enforces, shown whether or not it is enforced
    // yet: the standing quota is what the account OWNS (free allowance, legacy
    // plan, Oxy One plan); a downgrade or go-live grace only raises what is
    // enforced, never what is shown as owned.
    const capacity = await storageCapacityDetail(getDb(), userId, catalogue);
    const totalLimitBytes = capacity.standingBytes;
    const reservedBytes = catalogue.storageAdapter
      ? (await reservedStorageBytes(getDb(), userId)).toString()
      : null;
    // Over quota never deletes anything: it only stops uploads that would add
    // bytes, and only once any grace has ended (`graceEndsAt`).
    const admittedBytes = reservedBytes === null ? null : BigInt(reservedBytes);
    const downgradeBinds =
      capacity.downgradeGraceEndsAt !== null &&
      capacity.downgradeGraceBytes >= capacity.transitionBytes;
    const graceEndsAt = downgradeBinds ? capacity.downgradeGraceEndsAt : capacity.transitionEndsAt;

    // `sum`/`count` over `bigint` come back as strings from postgres.js — a byte
    // total can exceed 2^53, so the driver refuses to guess. Parse once, here.
    const results = await getDb()
      .select({
        category: CATEGORY,
        bytes: sql<string>`sum(${TOTAL_BYTES})`,
        count: sql<string>`count(*)`,
      })
      .from(files)
      .where(and(eq(files.ownerUserId, userId), eq(files.status, 'active')))
      .groupBy(CATEGORY);

    const breakdown: Record<StorageCategory, { bytes: number; count: number }> = {
      documents: { bytes: 0, count: 0 },
      photosVideos: { bytes: 0, count: 0 },
      recordings: { bytes: 0, count: 0 },
      other: { bytes: 0, count: 0 },
    };

    for (const row of results) {
      breakdown[row.category] = { bytes: Number(row.bytes ?? 0), count: Number(row.count ?? 0) };
    }

    // The same message-size accounting as the mail quota, including all
    // folders. Attachments are already included in the stored message size.
    const mail = await storedMail(getDb(), userId);

    const totalUsedBytes =
      breakdown.documents.bytes +
      breakdown.photosVideos.bytes +
      breakdown.recordings.bytes +
      breakdown.other.bytes +
      mail.bytes;

    return res.json({
      plan: subscriptionPlan,
      totalUsedBytes,
      totalLimitBytes,
      quotaEnforcement: catalogue.storageAdapter ? 'metadata_admission' : 'unconfigured',
      reservedBytes,
      quota: {
        standingBytes: capacity.standingBytes,
        enforcedBytes: capacity.limitBytes,
        overQuota: admittedBytes !== null && admittedBytes > BigInt(capacity.standingBytes),
        uploadsBlocked: admittedBytes !== null && admittedBytes >= BigInt(capacity.limitBytes),
        graceKind: downgradeBinds ? 'downgrade' : graceEndsAt ? 'transition' : null,
        graceEndsAt: graceEndsAt ? graceEndsAt.toISOString() : null,
      },
      // Family usage remains separate until shared quota accounting is available.
      categories: {
        documents: breakdown.documents,
        mail,
        photosVideos: breakdown.photosVideos,
        recordings: breakdown.recordings,
        family: { bytes: 0, count: 0 },
        other: breakdown.other,
      },
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error(
      'Error computing storage usage',
      error instanceof Error ? error : new Error(String(error)),
    );
    return res.status(500).json({
      message: 'Error computing storage usage',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
