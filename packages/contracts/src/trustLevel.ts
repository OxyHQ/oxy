import { z } from 'zod';

// A leaf module on purpose: `userResponse` and `reputation` import each other's
// neighbours, so the level lives where neither can form a cycle through it.

/**
 * The trust LEVEL: how much reputation an account has earned, as a small
 * ordered number apps can draw (a badge shade) without reading the total.
 *
 * Derived ONLY from the reputation total. Being a verified real person, being
 * staff, paying, or being a founder does not move it, and nobody can set it:
 * it is recomputed on every balance write and mirrored onto `users`.
 *
 *   0 — no reputation yet, or a restricted account. A restricted account reads
 *       as 0 on purpose: the level never says WHY it is 0, so it cannot be
 *       used to single anyone out (the sanction marker stays private).
 *   1…4 — the thresholds in {@link TRUST_LEVEL_MIN_TOTALS}; level 3 and 4 are
 *       the `trusted` and `high_trust` tier floors.
 */
export const TRUST_LEVELS = [0, 1, 2, 3, 4] as const;

export type TrustLevel = (typeof TRUST_LEVELS)[number];

/** Smallest reputation total for level 1, 2, 3 and 4 (index = level − 1). */
export const TRUST_LEVEL_MIN_TOTALS = [1, 25, 100, 500] as const;

export const trustLevelSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

export function deriveTrustLevel(total: number, restricted: boolean): TrustLevel {
  if (restricted) return 0;
  let level = 0;
  for (const min of TRUST_LEVEL_MIN_TOTALS) {
    if (total >= min) level += 1;
  }
  return level as TrustLevel;
}
