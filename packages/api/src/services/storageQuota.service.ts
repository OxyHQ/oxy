import { withContentHashLock } from './contentHashLock';
import { and, eq, sql } from '@oxy.so/db/drizzle';
import type { DatabaseOrTransaction, Transaction } from '../config/postgres';
import { randomUUID } from 'crypto';
import type { FileOwnerColumns, FileRecord, NewFileVariant } from '../types/file.types';
import { applications, files, fileVariants, storageAccountUsage, users } from '../db/schema';
import { FILE_LIVE_STATUSES, FILE_LIVE_STATUS_SQL_LIST } from '../db/schema/files';
import { resolveUserSubscriptionPlan } from '../utils/subscriptionPlan';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import {
  loadProductBillingCatalogue,
  type ProductBillingCatalogue,
} from './productBillingCatalogue.service';
import {
  readLapsedQuotaGrace,
  readSubjectProductAccess,
  registerProductAccessConfiguration,
} from './productAccessPersistence.service';
import { RENDITIONS_OF_F, ROW_BYTES } from './applicationStorageObservation';
import { SEED_APPS, type SeedAppSpec } from '../scripts/seedOxyApplicationsSpecs';

/**
 * Storage units, as the site advertises them: DECIMAL (1 GB = 1,000,000,000
 * bytes), so "Go, 20 GB" is exactly 20,000,000,000 bytes in the ledger
 * (`storage_bytes`, unit `byte`, `@oxy.so/contracts` `products/one.ts`). Only the
 * pre-One legacy floors below are binary (GiB/TiB), because they always were.
 */
export const STORAGE_GB = 1_000_000_000;
/** What an account with no Oxy One plan stores: the advertised "Free, 2 GB". */
export const FREE_STORAGE_BYTES = 2 * STORAGE_GB;
/** The pre-One free allowance (15 GiB), kept for accounts created before the cutover. */
export const GRANDFATHERED_FREE_STORAGE_BYTES = 15 * 1024 ** 3;
/**
 * Accounts created BEFORE this instant keep {@link GRANDFATHERED_FREE_STORAGE_BYTES}
 * for good; later accounts get {@link FREE_STORAGE_BYTES}. Nobody's capacity shrinks:
 * the 2 GB figure only ever applies to an account that never had more.
 */
export const STORAGE_FREE_TIER_CUTOVER = new Date('2026-12-02T17:00:00.000Z');
/**
 * Admission control starts counting against a quota on an account that used to
 * be unmetered, so every grandfathered account may grow up to
 * {@link TRANSITION_STORAGE_FACTOR} x its floor until this instant (90 days
 * after the cutover). It exists for the accounts that already hold more than
 * the floor (measured in production at go-live: one, at about 20 GiB); nothing is
 * deleted before, during or after it, and past it such an account simply cannot
 * add bytes until it is back under its quota.
 */
export const STORAGE_TRANSITION_ENDS_AT = new Date('2027-03-03T00:00:00.000Z');
export const TRANSITION_STORAGE_FACTOR = 2;
/**
 * What an Oxy application's own content account may store (`contentAccountIds`
 * in the application registry): a first-party tier for the product's catalog
 * (Mention Watch's films and their renditions), not a person's plan. Admission
 * still counts every byte against it, renditions included; a bucket's physical
 * limit is not this.
 */
export const FIRST_PARTY_CONTENT_STORAGE_BYTES = 1000 * STORAGE_GB;

/**
 * {@link FIRST_PARTY_CONTENT_STORAGE_BYTES} for an account a first-party
 * application declares as its content account, else 0.
 */
export function firstPartyContentStorageBytes(
  userId: string,
  applications: readonly Pick<SeedAppSpec, 'type' | 'contentAccountIds'>[] = SEED_APPS,
): number {
  return applications.some(
    (app) => app.type === 'first_party' && app.contentAccountIds?.includes(userId),
  )
    ? FIRST_PARTY_CONTENT_STORAGE_BYTES
    : 0;
}

/**
 * Whether `accountId` is a content account of the first-party application `applicationId`
 * (`contentAccountIds`): an organization the application runs whose files are the product's, which
 * the application may therefore manage as its own (`PUT /assets/service/user-media/:id/countries`).
 */
export function isApplicationContentAccount(
  applicationId: string,
  accountId: string,
  applications: readonly Pick<SeedAppSpec, 'id' | 'type' | 'contentAccountIds'>[] = SEED_APPS,
): boolean {
  return applications.some(
    (app) =>
      app.id === applicationId &&
      app.type === 'first_party' &&
      app.contentAccountIds?.includes(accountId),
  );
}

/** After a downgrade or lapse the previous quota still admits uploads for this long. */
export const STORAGE_DOWNGRADE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/** The free allowance for an account created at `createdAt` (unknown: the larger, never shrink). */
export function freeStorageBytes(createdAt: Date | null | undefined): number {
  return !createdAt || createdAt < STORAGE_FREE_TIER_CUTOVER
    ? GRANDFATHERED_FREE_STORAGE_BYTES
    : FREE_STORAGE_BYTES;
}
/** The pre-ledger limit: the free allowance, or a legacy paid plan's own (never below it). */
export function legacyStorageLimit(plan: string, createdAt?: Date | null): number {
  const free = freeStorageBytes(createdAt);
  return plan === 'business'
    ? Math.max(free, 5 * 1024 ** 4)
    : plan === 'pro'
      ? Math.max(free, 2 * 1024 ** 4)
      : free;
}

/** How an account's limit is made up; `limitBytes` is what admission enforces. */
export interface StorageCapacityDetail {
  /** What admission enforces now: the largest of the sources below. */
  limitBytes: number;
  /** The account's standing quota (free allowance, legacy plan or Oxy One plan): what it OWNS. */
  standingBytes: number;
  /** The Oxy One / ledger quota in force now (0 when none). */
  entitledBytes: number;
  /** The first-party content tier of an Oxy application's own content account (0 for any other). */
  firstPartyContentBytes: number;
  /** A quota that lapsed within the downgrade window (0 when none) and when that window closes. */
  downgradeGraceBytes: number;
  downgradeGraceEndsAt: Date | null;
  /** The go-live transition ceiling for a grandfathered account (0 when not in force). */
  transitionBytes: number;
  transitionEndsAt: Date | null;
}

export async function storageCapacityDetail(
  db: DatabaseOrTransaction,
  userId: string,
  catalogue: ProductBillingCatalogue,
  now: Date = new Date(),
): Promise<StorageCapacityDetail> {
  const [account] = await db
    .select({ createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const createdAt = account?.createdAt ?? null;
  const legacy = legacyStorageLimit(await resolveUserSubscriptionPlan(userId, db), createdAt);
  let entitledBytes = 0;
  let downgradeGraceBytes = 0;
  let downgradeGraceEndsAt: Date | null = null;
  const adapter = catalogue.storageAdapter;
  if (adapter) {
    const access = await readSubjectProductAccess(userId, adapter.productId, now, db);
    if (access.conflicts.some((value) => value.key === adapter.quotaKey))
      throw new ApiError(
        503,
        'Storage entitlement configuration conflicts',
        'STORAGE_ENTITLEMENT_CONFLICT',
      );
    const quota = access.quotas.find((value) => value.key === adapter.quotaKey);
    if (quota && quota.unit !== adapter.unit)
      throw new ApiError(503, 'Storage entitlement unit differs', 'STORAGE_ENTITLEMENT_CONFLICT');
    entitledBytes = quota?.included ?? 0;
    const lapsed = await readLapsedQuotaGrace(
      userId,
      adapter.productId,
      { key: adapter.quotaKey, unit: adapter.unit },
      STORAGE_DOWNGRADE_GRACE_MS,
      now,
      db,
    );
    if (lapsed) {
      downgradeGraceBytes = lapsed.included;
      downgradeGraceEndsAt = lapsed.graceEndsAt;
    }
  }
  const firstPartyContentBytes = firstPartyContentStorageBytes(userId);
  const standingBytes = Math.max(legacy, entitledBytes, firstPartyContentBytes);
  const transitionBytes =
    createdAt && createdAt < STORAGE_FREE_TIER_CUTOVER && now < STORAGE_TRANSITION_ENDS_AT
      ? GRANDFATHERED_FREE_STORAGE_BYTES * TRANSITION_STORAGE_FACTOR
      : 0;
  const limitBytes = Math.max(standingBytes, downgradeGraceBytes, transitionBytes);
  return {
    limitBytes,
    standingBytes,
    entitledBytes,
    firstPartyContentBytes,
    downgradeGraceBytes: downgradeGraceBytes > standingBytes ? downgradeGraceBytes : 0,
    downgradeGraceEndsAt: downgradeGraceBytes > standingBytes ? downgradeGraceEndsAt : null,
    transitionBytes: transitionBytes > standingBytes ? transitionBytes : 0,
    transitionEndsAt: transitionBytes > standingBytes ? STORAGE_TRANSITION_ENDS_AT : null,
  };
}
export async function storageCapacity(
  db: DatabaseOrTransaction,
  userId: string,
  catalogue: ProductBillingCatalogue,
  now: Date = new Date(),
) {
  return (await storageCapacityDetail(db, userId, catalogue, now)).limitBytes;
}
/**
 * Make sure the storage adapter's product is registered in the access ledger.
 * Capacity reads fail closed (503) for an unregistered product, so enabling the
 * adapter without its row would stop every upload. The registration is exactly
 * the catalogue's own product definition (no offers), idempotent, and refuses a
 * row that differs; it never throws.
 */
export async function ensureStorageProductRegistered(
  catalogue?: ProductBillingCatalogue,
): Promise<'unconfigured' | 'registered' | 'failed'> {
  try {
    const loaded = catalogue ?? (await loadProductBillingCatalogue());
    const adapter = loaded.storageAdapter;
    if (!adapter) return 'unconfigured';
    const product = loaded.products.find((value) => value.id === adapter.productId);
    if (!product) return 'failed';
    await registerProductAccessConfiguration({ products: [product], offers: [] });
    return 'registered';
  } catch (error) {
    logger.error(
      'Storage product registration failed',
      error instanceof Error ? error : new Error(String(error)),
    );
    return 'failed';
  }
}
/**
 * The account a file's bytes are metered against, or `null` when they are
 * metered against no one.
 *
 * - An account-owned file is metered against its owner.
 * - An APPLICATION-owned file (ADR 0043) depends on the application's type.
 *   A `third_party` application's files count toward its developer's storage
 *   plan — `applications.owner_account_id`, the billing principal of ADR 0007
 *   (D3); a transfer of the application moves them with it, because this is
 *   read live. Oxy's own applications (`first_party`, `internal`, `system`) are
 *   the platform, not a customer (D2): their files are attributed to no account
 *   and are observed instead ({@link applicationStoredBytes}).
 * - A system namespace is never metered.
 */
export async function storageAccountForOwner(
  db: DatabaseOrTransaction,
  owner: Partial<Pick<FileOwnerColumns, 'ownerUserId' | 'ownerApplicationId'>>,
): Promise<string | null> {
  if (owner.ownerUserId) return owner.ownerUserId;
  if (!owner.ownerApplicationId) return null;
  const [application] = await db
    .select({ ownerAccountId: applications.ownerAccountId, type: applications.type })
    .from(applications)
    .where(eq(applications.id, owner.ownerApplicationId))
    .limit(1);
  if (!application)
    throw new ApiError(404, 'Owning application not found', 'STORAGE_OWNER_NOT_FOUND');
  return isMeteredApplicationType(application.type) ? application.ownerAccountId : null;
}

/**
 * The one application type whose files are metered (ADR 0043 D3). Spelled as a
 * predicate so the SQL below and the lookup above cannot disagree.
 */
export const METERED_APPLICATION_TYPE = 'third_party';

function isMeteredApplicationType(type: string): boolean {
  return type === METERED_APPLICATION_TYPE;
}

/**
 * The account a physical-storage path must treat as METERED, or `null` when
 * the file is metered against no one (a system namespace, or one of Oxy's own
 * applications). Only its presence matters to
 * {@link assertPhysicalStoragePathSupported}.
 */
export async function meteredOwnerId(file: {
  ownerUserId: string | null;
  ownerApplicationId?: string | null;
}): Promise<string | null> {
  if (file.ownerUserId) return file.ownerUserId;
  if (!file.ownerApplicationId) return null;
  const { getDb } = await import('../config/postgres.js');
  return storageAccountForOwner(getDb(), file);
}

/**
 * What an account stores against its quota: its live rows and their renditions,
 * plus open holds nothing stores yet. Read from `storage_account_usage`, which
 * the database keeps (migration 0284); a row never computed is reconciled first.
 */
export async function reservedStorageBytes(
  db: DatabaseOrTransaction,
  userId: string,
): Promise<bigint> {
  const [row] = await db
    .select({
      bytes: sql<string>`${storageAccountUsage.fileBytes} + ${storageAccountUsage.pendingBytes}`,
      backfilledAt: storageAccountUsage.backfilledAt,
    })
    .from(storageAccountUsage)
    .where(eq(storageAccountUsage.accountId, userId));
  if (row?.backfilledAt) return BigInt(row.bytes);
  return db.transaction((tx) => lockStorageUsage(tx, userId));
}

/**
 * Lock an account's usage row until the transaction ends and answer what the
 * account stores. Every writer takes locks in one order: content hash, `files`
 * row, usage row, reservation row.
 */
export async function lockStorageUsage(tx: Transaction, accountId: string): Promise<bigint> {
  const [row] = await tx.execute<{ bytes: string }>(
    sql`select storage_usage_lock(${accountId}) as bytes`,
  );
  if (!row) throw new Error('Storage usage is unavailable');
  return BigInt(row.bytes);
}
/** What one application stores, as {@link applicationStoredBytes} reports it. */
export interface ApplicationStorageUsage {
  applicationId: string;
  /** Live (`active` + `trash`) rows the application owns. */
  files: number;
  /** Their bytes: originals plus every rendition, as the quota counts them. */
  bytes: number;
  /**
   * The account these bytes count against, or `null` when they count against
   * no one — Oxy's own applications (ADR 0043 D2).
   */
  meteredAccountId: string | null;
}

/**
 * Per-application stored bytes (ADR 0043 D2/D3): the observability half of the
 * decision not to meter Oxy's own applications, and the "shown per application
 * in the console" half of metering a third-party one. Counts exactly what
 * {@link reservedStorageBytes} counts for a metered owner — live rows and their
 * renditions; trash still holds its bytes.
 */
export async function applicationStoredBytes(
  db: DatabaseOrTransaction,
  applicationId: string,
): Promise<ApplicationStorageUsage> {
  // Index-only, as the storage observation measures it (`files_application_live_bytes_idx`
  // and a renditions probe per row): one of Oxy's applications holds millions of rows.
  const [row] = await db.execute<{ files: string; bytes: string }>(sql`
    select count(*) as files, coalesce(sum(${ROW_BYTES}), 0) as bytes
      from files f
      ${RENDITIONS_OF_F}
     where f.owner_application_id = ${applicationId}
       and f.status in (${sql.raw(FILE_LIVE_STATUS_SQL_LIST)})`);
  return {
    applicationId,
    // postgres.js decodes `count`/`sum` (int8/numeric) as strings.
    files: Number(row?.files ?? 0),
    bytes: Number(row?.bytes ?? 0),
    meteredAccountId: await storageAccountForOwner(db, { ownerApplicationId: applicationId }),
  };
}

/**
 * Metadata admission only. Call inside the transaction that writes originals or
 * variants, and do no external I/O in it: each owner's usage row stays locked
 * until it ends.
 */
export async function withStorageQuota<T>(
  tx: Transaction,
  ownerIds: (string | null | undefined)[],
  write: () => Promise<T>,
): Promise<T> {
  const catalogue = await loadProductBillingCatalogue();
  if (!catalogue.storageAdapter) return write();
  const owners = [...new Set(ownerIds.filter((id): id is string => !!id))].sort();
  const before = new Map<string, { bytes: bigint; limit: bigint }>();
  for (const owner of owners) {
    const limit = BigInt(await storageCapacity(tx, owner, catalogue));
    before.set(owner, { bytes: await lockStorageUsage(tx, owner), limit });
  }
  const result = await write();
  for (const owner of owners) {
    const usage = await reservedStorageBytes(tx, owner);
    const previous = before.get(owner);
    if (!previous) throw new Error('Storage admission snapshot is missing');
    // Downgrades never block deletions, smaller replacements or metadata-only edits.
    if (usage > previous.limit && usage > previous.bytes)
      throw new ApiError(413, 'Storage quota exceeded', 'STORAGE_QUOTA_EXCEEDED');
  }
  return result;
}

/**
 * Physical writers without complete byte admission fail closed when configured.
 * `meteredOwner` is {@link meteredOwnerId} of the file.
 */
export async function assertPhysicalStoragePathSupported(
  meteredOwner: string | null,
  path: string,
): Promise<void> {
  const adapter = meteredOwner ? (await loadProductBillingCatalogue()).storageAdapter : null;
  if (meteredOwner && adapter && adapter.unadmittedPhysicalPaths === 'refuse')
    throw new ApiError(
      503,
      `Storage admission is unavailable for ${path}`,
      'STORAGE_PHYSICAL_PATH_UNAVAILABLE',
    );
}
/**
 * Admit a rendition's bytes, then PUT it outside every transaction and lock.
 *
 * The committed hold is the admission: it is refused when the account has no
 * room, counts while the object is written, and stops counting when the variant
 * row stores the object.
 */
export async function uploadAdmittedVariant(
  file: FileRecord,
  variant: NewFileVariant,
  put: (key: string) => Promise<unknown>,
  remove: (key: string) => Promise<unknown>,
): Promise<NewFileVariant> {
  const accountId = (await loadProductBillingCatalogue()).storageAdapter
    ? await meteredOwnerId(file)
    : null;
  if (!accountId) {
    await put(variant.key);
    return variant;
  }
  const size = variant.size ?? Number.NaN;
  if (!Number.isSafeInteger(size) || size < 0)
    throw new ApiError(400, 'Variant size is invalid', 'STORAGE_INVALID_SIZE');
  const admitted = { ...variant, key: `${variant.key}.${randomUUID()}` };
  const {
    reserveStorageBytes,
    assertStorageReservationWritable,
    releaseUnwrittenStorageReservation,
  } = await import('./storageByteReservation.service.js');
  const reservation = await reserveStorageBytes({
    accountId,
    sha256: file.sha256,
    objectKey: admitted.key,
    size,
    kind: 'server',
  });
  const release = () =>
    withContentHashLock(file.sha256, (tx) =>
      releaseUnwrittenStorageReservation(tx, reservation.id),
    );
  const assertRecordable = async (tx: Transaction) => {
    const [current] = await tx.select().from(files).where(eq(files.id, file.id)).for('update');
    if (
      !current ||
      current.ownerUserId !== file.ownerUserId ||
      current.ownerApplicationId !== file.ownerApplicationId ||
      !FILE_LIVE_STATUSES.includes(current.status as (typeof FILE_LIVE_STATUSES)[number])
    )
      throw new ApiError(409, 'File changed during variant admission', 'STORAGE_FILE_CHANGED');
    const existing = await tx
      .select()
      .from(fileVariants)
      .where(and(eq(fileVariants.fileId, file.id), eq(fileVariants.type, variant.type)));
    if (existing.length)
      throw new ApiError(
        409,
        'Variant already exists; reuse its admitted object',
        'STORAGE_VARIANT_EXISTS',
      );
  };
  // Do not spend a PUT on a rendition that cannot be recorded.
  try {
    await withContentHashLock(file.sha256, assertRecordable);
  } catch (error) {
    await release(); // nothing was written
    throw error;
  }
  try {
    await put(admitted.key);
  } catch (error) {
    // The PUT may still be in flight: the hold stays counted for recovery.
    await remove(admitted.key);
    throw error;
  }
  try {
    await withContentHashLock(file.sha256, async (tx) => {
      await assertRecordable(tx);
      await assertStorageReservationWritable(tx, reservation.id);
      await tx
        .insert(fileVariants)
        .values({ ...admitted, fileId: file.id, readyAt: admitted.readyAt ?? new Date() });
    });
  } catch (error) {
    // The PUT finished, so removing its object is final and the hold can go.
    await remove(admitted.key);
    await release();
    throw error;
  }
  return admitted;
}
