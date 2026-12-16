/**
 * The upload gate of an account's limitation (`account_limitations`): the one
 * check every path that stores a file reaches, next to the blocked-bytes check
 * (`fileRepository.insertFile`). It reads only the schema, so the file layer
 * can import it without the services that create limitations.
 */

import { and, eq, gt, isNull, sql } from '@oxy.so/db/drizzle';
import { getDb, type DatabaseOrTransaction } from '../../config/postgres';
import { accountLimitations } from '../../db/schema/copyrightStrikes';
import { ApiError } from '../../utils/error';

export const UPLOADS_SUSPENDED_CODE = 'ACCOUNT_UPLOAD_SUSPENDED';

/** This account may not upload until `endsAt`, for a reason its statement of reasons gives. */
export class UploadsSuspendedError extends ApiError {
  constructor(endsAt: Date) {
    super(
      403,
      'Uploads from this account are suspended after repeated copyright claims. You can read why, and appeal, in your statement of reasons.',
      UPLOADS_SUSPENDED_CODE,
      { until: endsAt.toISOString() },
    );
    this.name = 'UploadsSuspendedError';
  }
}

/** The end of the account's current upload suspension, or null. */
export async function activeUploadSuspensionEnd(
  userId: string,
  db: DatabaseOrTransaction = getDb(),
  now: Date = new Date(),
): Promise<Date | null> {
  const [row] = await db
    .select({ endsAt: sql<Date>`max(${accountLimitations.endsAt})` })
    .from(accountLimitations)
    .where(
      and(
        eq(accountLimitations.userId, userId),
        eq(accountLimitations.kind, 'upload_suspension'),
        isNull(accountLimitations.liftedAt),
        gt(accountLimitations.endsAt, now),
      ),
    );
  return row?.endsAt ? new Date(row.endsAt) : null;
}

/** Refuse a store by an account whose uploads are suspended. */
export async function assertUploadsNotSuspended(
  userId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const endsAt = await activeUploadSuspensionEnd(userId, db);
  if (endsAt) throw new UploadsSuspendedError(endsAt);
}
