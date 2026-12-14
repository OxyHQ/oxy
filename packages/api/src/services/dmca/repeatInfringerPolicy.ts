/**
 * The repeat-infringer policy (17 U.S.C. § 512(i)(1)(A); DSA art. 23): what a
 * confirmed copyright strike costs an account.
 *
 * Policy, so CODE CONSTANTS and never configuration (docs/moderation/legal-flows-design.md
 * §3.5). A strike counts only once CONFIRMED; a takedown that anyone with a
 * well-formed notice can cause never limits an account by itself:
 *
 *   - 30 days with no counter-notice → confirmed (the owner was told and did not dispute it);
 *   - the claimant proves a suit for it → confirmed;
 *   - a jury upholds the notice → confirmed; a jury finds for the owner → reversed;
 *   - contested and the jury never answers within its grace → reversed.
 *
 * What confirmed strikes in the window cost: a warning (art. 23's prior warning),
 * then an upload suspension. Termination is never automatic.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const REPEAT_INFRINGER_POLICY = {
  /** A takedown the owner never answers becomes a confirmed strike after this many days. */
  uncontestedConfirmAfterDays: 30,
  /** A contested takedown's strike is reversed if no jury has decided after this many days. */
  juryGraceDays: 60,
  /** Confirmed strikes older than this stop counting. */
  windowDays: 730,
  /** The account is warned at this many confirmed strikes in the window. */
  warnAtConfirmed: 2,
  /** Each threshold suspends uploads for the matching number of days (the highest reached applies). */
  suspensions: [
    { atConfirmed: 3, days: 30 },
    { atConfirmed: 5, days: 90 },
  ],
  /** Termination of an account is never decided by the system. */
  terminateAutomatically: false,
} as const;

/** What the confirmed strikes in the window call for. */
export type RepeatInfringerAction =
  | { kind: 'none' }
  | { kind: 'warn'; confirmed: number }
  | { kind: 'suspend_uploads'; confirmed: number; days: number };

/** The consequence of `confirmed` confirmed strikes in the window. Pure. */
export function repeatInfringerAction(confirmed: number): RepeatInfringerAction {
  let reached: { atConfirmed: number; days: number } | null = null;
  for (const step of REPEAT_INFRINGER_POLICY.suspensions) {
    if (confirmed >= step.atConfirmed) reached = step;
  }
  if (reached) return { kind: 'suspend_uploads', confirmed, days: reached.days };
  if (confirmed >= REPEAT_INFRINGER_POLICY.warnAtConfirmed) return { kind: 'warn', confirmed };
  return { kind: 'none' };
}

export function windowStart(now: Date): Date {
  return new Date(now.getTime() - REPEAT_INFRINGER_POLICY.windowDays * DAY_MS);
}

export function uncontestedDeadline(from: Date): Date {
  return new Date(from.getTime() + REPEAT_INFRINGER_POLICY.uncontestedConfirmAfterDays * DAY_MS);
}

export function juryDeadline(from: Date): Date {
  return new Date(from.getTime() + REPEAT_INFRINGER_POLICY.juryGraceDays * DAY_MS);
}
