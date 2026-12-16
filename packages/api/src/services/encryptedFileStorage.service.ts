/**
 * A person's end-to-end encrypted files, by the application they came from
 * (`utils/encryptedFiles.ts`).
 *
 * Nobody but its app can open an encrypted file (Allo's chat attachments: the
 * key is only in the message), so it is not one of the person's files to
 * browse: `GET /assets` leaves it out of the library and the trash. Its bytes
 * still count toward their storage, so `GET /storage/usage` shows each
 * application's encrypted files as ONE item (`encryptedFiles`), and
 * `DELETE /storage/encrypted/:application` frees that space
 * (`AssetService.freeEncryptedStorage`).
 *
 * ## Which application an upload came from
 *
 * Recorded at upload as the server-owned `metadata.encryptedApplicationId`, the
 * first of:
 *
 * 1. the application the session is bound to (a third party's own session);
 * 2. the application an application token names (ADR 0058, `host`);
 * 3. the active application that registered the request's `Origin` (a page
 *    cannot set it);
 * 4. the application the client names (`app`: its public client id, or the
 *    application id), when active. The shared device session every Oxy app
 *    uses cannot say which app it is, as for a session's file reference
 *    (`resolveSessionReferenceApplication`).
 *
 * Else none: the file is grouped as unattributed. The record only groups the
 * person's OWN files and scopes deleting them, so a client naming another app
 * can misfile nothing but its own person's uploads.
 */

import { and, eq, inArray, sql, type SQL } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { applications, files } from '../db/schema';
import { applicationWebOrigins } from '../db/schema/applicationRecognition';
import { ENCRYPTED_FILE_APPLICATION_KEY } from '../utils/encryptedFiles';
import { resolveApplicationIdFromClientId } from '../utils/resolveApplicationFromClientId';
import { encryptedFileCondition } from './fileRepository';

/** The statuses an encrypted file holds space in and "free up space" deletes: not a blocked one (held under a claim). */
export const ENCRYPTED_FILE_FREEABLE_STATUSES = ['active', 'trash'] as const;

/** The path segment of `DELETE /storage/encrypted/:application` naming the files no application was recorded for. */
export const UNATTRIBUTED_ENCRYPTED_FILES = 'unattributed';

/** What an upload request says about the application it came from. */
export interface EncryptedUploadCaller {
  /** `oxyToken.applicationId`: the application the session is bound to. */
  boundApplicationId?: string | null;
  /** `oxyToken.host.applicationId`: the application an application token names. */
  hostApplicationId?: string | null;
  /** The request's `Origin` header. */
  origin?: string | null;
  /** The client's own `app`: a public client id or an application id. */
  claimed?: string | null;
}

/** The longest `app` a client may name (a client id or an application id). */
const MAX_CLAIMED_APPLICATION_LENGTH = 200;

/** The active application that registered `origin` as one of its web origins, if any. */
async function activeApplicationForOrigin(origin: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ id: applications.id })
    .from(applicationWebOrigins)
    .innerJoin(applications, eq(applications.id, applicationWebOrigins.applicationId))
    .where(and(eq(applicationWebOrigins.origin, origin), eq(applications.status, 'active')))
    .limit(1);
  return row?.id ?? null;
}

/** The active application whose id is `id`, if any. */
async function activeApplicationById(id: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, id), eq(applications.status, 'active')))
    .limit(1);
  return row?.id ?? null;
}

/** The application an encrypted upload came from (see the module header), or null when nothing says. */
export async function resolveEncryptedUploadApplication(
  caller: EncryptedUploadCaller,
): Promise<string | null> {
  if (caller.boundApplicationId) return caller.boundApplicationId;
  if (caller.hostApplicationId) return caller.hostApplicationId;
  if (caller.origin) {
    const fromOrigin = await activeApplicationForOrigin(caller.origin);
    if (fromOrigin) return fromOrigin;
  }
  const claimed = caller.claimed?.trim();
  if (claimed && claimed.length <= MAX_CLAIMED_APPLICATION_LENGTH) {
    return (
      (await resolveApplicationIdFromClientId(claimed)) ?? (await activeApplicationById(claimed))
    );
  }
  return null;
}

/** `metadata.encryptedApplicationId`, as SQL text (inlined, so a SELECT and its GROUP BY render alike). */
export const ENCRYPTED_FILE_APPLICATION_SQL = sql<
  string | null
>`${files.metadata}->>${sql.raw(`'${ENCRYPTED_FILE_APPLICATION_KEY}'`)}`;

/** The encrypted files of `applicationId` (null: those no application was recorded for). */
export function encryptedFilesOfApplication(applicationId: string | null): SQL {
  return applicationId === null
    ? sql`${ENCRYPTED_FILE_APPLICATION_SQL} is null`
    : sql`${ENCRYPTED_FILE_APPLICATION_SQL} = ${applicationId}`;
}

/** The person's encrypted files that hold space, of one application or all. */
export function freeableEncryptedFiles(ownerUserId: string, applicationId?: string | null): SQL {
  return and(
    eq(files.ownerUserId, ownerUserId),
    inArray(files.status, [...ENCRYPTED_FILE_FREEABLE_STATUSES]),
    encryptedFileCondition(),
    applicationId === undefined ? undefined : encryptedFilesOfApplication(applicationId),
  ) as SQL;
}

/** One application's encrypted files in a person's storage. */
export interface EncryptedStorageItem {
  /** The application they came from; null when none was recorded. */
  applicationId: string | null;
  /** Its display name in the registry; null when unattributed or no longer registered. */
  name: string | null;
  icon: string | null;
  bytes: number;
  count: number;
}

/**
 * The person's encrypted files by application, most bytes first (an unnamed
 * item after a named one of the same size). An
 * encrypted file has no renditions, so its bytes are its size.
 */
export async function encryptedStorageByApplication(
  ownerUserId: string,
): Promise<EncryptedStorageItem[]> {
  const db = getDb();
  const groups = await db
    .select({
      applicationId: ENCRYPTED_FILE_APPLICATION_SQL,
      bytes: sql<string>`sum(${files.size})`,
      count: sql<string>`count(*)`,
    })
    .from(files)
    .where(freeableEncryptedFiles(ownerUserId))
    .groupBy(ENCRYPTED_FILE_APPLICATION_SQL);
  if (groups.length === 0) return [];

  const ids = groups.flatMap((group) => (group.applicationId ? [group.applicationId] : []));
  const named = ids.length
    ? await db
        .select({ id: applications.id, name: applications.name, icon: applications.icon })
        .from(applications)
        .where(inArray(applications.id, ids))
    : [];
  const byId = new Map(named.map((row) => [row.id, row]));

  return groups
    .map((group) => {
      const app = group.applicationId ? byId.get(group.applicationId) : undefined;
      return {
        applicationId: group.applicationId ?? null,
        name: app?.name ?? null,
        icon: app?.icon ?? null,
        bytes: Number(group.bytes ?? 0),
        count: Number(group.count ?? 0),
      };
    })
    .sort(
      (a, b) =>
        b.bytes - a.bytes ||
        Number(a.name === null) - Number(b.name === null) ||
        (a.name ?? '').localeCompare(b.name ?? ''),
    );
}

/** Up to `limit` of the person's encrypted files of one application, oldest first, with their sizes. */
export async function freeableEncryptedFileIds(
  ownerUserId: string,
  applicationId: string | null,
  limit: number,
): Promise<{ id: string; size: number }[]> {
  return getDb()
    .select({ id: files.id, size: files.size })
    .from(files)
    .where(freeableEncryptedFiles(ownerUserId, applicationId))
    .orderBy(files.createdAt, files.id)
    .limit(limit);
}
