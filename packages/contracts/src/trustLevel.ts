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

/** The continuous trust score: an integer 0-100. */
export const trustScoreSchema = z.number().int().min(0).max(100);

/** Reputation points that make one percent of trust: 1000 points are 100%. */
export const TRUST_SCORE_POINTS_PER_PERCENT = 10;

/**
 * The trust SCORE: the continuous sibling of {@link deriveTrustLevel}, for apps
 * that draw a badge with a continuous input (fill, opacity) rather than a shade.
 *
 * Derived ONLY from the reputation total and linear: `floor(total / 10)`,
 * capped at 100 (9 -> 0, 10 -> 1, 100 -> 10, 500 -> 50, 1000+ -> 100). A badge
 * shows whenever the score is 1 or more. A restricted account or a total of 0 or
 * less reads as 0, for the same reason the level does: the score never says
 * WHY it is 0.
 */
export function deriveTrustScore(total: number, restricted: boolean): number {
  if (restricted || !(total > 0)) return 0;
  return Math.min(100, Math.floor(total / TRUST_SCORE_POINTS_PER_PERCENT));
}
