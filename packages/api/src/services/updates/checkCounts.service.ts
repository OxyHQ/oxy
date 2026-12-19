/**
 * Oxy Updates' manifest checks, counted (`update_check_counts`): how many checks
 * each (application, runtime version, update the device runs) made per day, so an
 * operator can tell how many devices still run an old update before changing what
 * that update depends on. A counter, never a log: no device key, IP or user.
 */
import { and, desc, eq, gte, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { updateCheckCounts } from '../../db/schema/updateCheckCounts';
import { logger } from '../../utils/logger';

/** The update id a check counts under when the device sent none, or not a UUID. */
export const UNKNOWN_UPDATE_ID = 'unknown';

/** The longest runtime version counted; a longer one is not a real app's and is not counted. */
const MAX_RUNTIME_VERSION_LENGTH = 64;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The key a check is counted under, or null for one that is not counted. */
export function updateCheckKey(input: {
  runtimeVersion: string;
  currentUpdateId?: string;
}): { runtimeVersion: string; updateId: string } | null {
  const runtimeVersion = input.runtimeVersion.trim();
  if (runtimeVersion.length === 0 || runtimeVersion.length > MAX_RUNTIME_VERSION_LENGTH)
    return null;
  const current = input.currentUpdateId?.trim();
  return {
    runtimeVersion,
    updateId: current && UUID.test(current) ? current.toLowerCase() : UNKNOWN_UPDATE_ID,
  };
}

/** Count one manifest check of a known application. */
export async function recordUpdateCheck(input: {
  applicationId: string;
  runtimeVersion: string;
  currentUpdateId?: string;
}): Promise<void> {
  const key = updateCheckKey(input);
  if (key === null) return;
  const day = new Date().toISOString().slice(0, 10);
  await getDb()
    .insert(updateCheckCounts)
    .values({ applicationId: input.applicationId, ...key, day })
    .onConflictDoUpdate({
      target: [
        updateCheckCounts.applicationId,
        updateCheckCounts.runtimeVersion,
        updateCheckCounts.updateId,
        updateCheckCounts.day,
      ],
      set: { count: sql`${updateCheckCounts.count} + 1`, lastAt: sql`now()` },
    });
}

/** Count a check without ever failing or delaying the manifest it answers. */
export function countUpdateCheck(input: {
  applicationId: string;
  runtimeVersion: string;
  currentUpdateId?: string;
}): void {
  recordUpdateCheck(input).catch((error: unknown) => {
    logger.warn('Could not count an update check', {
      applicationId: input.applicationId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/** An application's daily check counts over the last `days` days, newest day first. */
export async function listUpdateCheckCounts(
  applicationId: string,
  days: number,
): Promise<Array<{ day: string; runtimeVersion: string; updateId: string; count: number }>> {
  const since = new Date(Date.now() - (days - 1) * 86400 * 1000).toISOString().slice(0, 10);
  return getDb()
    .select({
      day: updateCheckCounts.day,
      runtimeVersion: updateCheckCounts.runtimeVersion,
      updateId: updateCheckCounts.updateId,
      count: updateCheckCounts.count,
    })
    .from(updateCheckCounts)
    .where(
      and(eq(updateCheckCounts.applicationId, applicationId), gte(updateCheckCounts.day, since)),
    )
    .orderBy(desc(updateCheckCounts.day), desc(updateCheckCounts.count));
}
