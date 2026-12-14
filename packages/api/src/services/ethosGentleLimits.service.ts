/**
 * The gentle limits Oxy owns for accounts with a NEGATIVE Ethos.
 *
 * Only following lives here (the follow graph is Oxy's). Posting rate, links
 * and direct messages are enforced where they happen, from the standing read.
 *
 * Inert by construction: while Ethos scoring is off the first question
 * ({@link isEthosScoringEnabled}) answers no and nothing else is read. At an
 * Ethos of 0 or more there is no limit at all.
 */

import { and, asc, eq, gte } from 'drizzle-orm';

import type { Database } from '../config/postgres';
import { followRelationships } from '../db/schema/followRelationships';
import { RateLimitedError } from '../utils/error';
import { ETHOS_NEGATIVE_FOLLOWS_PER_DAY } from '../utils/ethosThresholds.constants';
import { isEthosScoringEnabled, readSignedBalance } from './ethosStanding.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Refuse (429, with when to retry) a NEW follow from an account whose Ethos is
 * below 0 that would pass {@link ETHOS_NEGATIVE_FOLLOWS_PER_DAY} new follows
 * in the last 24 hours. Does nothing for anyone else.
 *
 * Call it inside the follow's own transaction, under the per-follower lock, so
 * two concurrent follows cannot both pass the count.
 */
export async function assertNegativeEthosMayFollow(
  db: Pick<Database, 'select'>,
  followerUserId: string,
  /** How many new follows this call would add. */
  adding = 1,
  now: Date = new Date(),
): Promise<void> {
  if (!(await isEthosScoringEnabled(db))) return;
  if ((await readSignedBalance(followerUserId, db)) >= 0) return;

  const since = new Date(now.getTime() - DAY_MS);
  const recent = await db
    .select({ createdAt: followRelationships.createdAt })
    .from(followRelationships)
    .where(
      and(
        eq(followRelationships.followerUserId, followerUserId),
        gte(followRelationships.createdAt, since),
      ),
    )
    .orderBy(asc(followRelationships.createdAt))
    .limit(ETHOS_NEGATIVE_FOLLOWS_PER_DAY);
  if (recent.length + adding <= ETHOS_NEGATIVE_FOLLOWS_PER_DAY) return;

  // The oldest of the window leaves it first: that is when a slot opens.
  const opensAt = (recent[0]?.createdAt.getTime() ?? now.getTime()) + DAY_MS;
  throw new RateLimitedError(
    `While your Ethos is below 0 you can follow up to ${ETHOS_NEGATIVE_FOLLOWS_PER_DAY} new accounts a day.`,
    { retryAfterSeconds: (opensAt - now.getTime()) / 1000 },
  );
}
