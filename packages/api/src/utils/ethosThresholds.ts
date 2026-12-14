/**
 * The pure rules of Ethos' dynamic thresholds: what a daily run decides, and
 * what a person's standing is under the thresholds in force.
 *
 * No I/O here. The published formula (`docs/ethos/dynamic-thresholds.md`) is
 * exactly this file plus the constants; the job (`ethosThresholds.service.ts`)
 * only measures the distribution and stores what this decides.
 */

import {
  ETHOS_STANDING_TIERS,
  ETHOS_THRESHOLD_CAPS,
  ETHOS_THRESHOLD_FEATURES,
  ETHOS_THRESHOLD_FLOOR,
  ETHOS_THRESHOLD_MAX_DAILY_STEP,
  ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION,
  ETHOS_THRESHOLD_NOTICE_DAYS,
  ETHOS_TIER_TRUSTED_MIN,
  type EthosStandingTier,
  type EthosThresholdFeature,
} from './ethosThresholds.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A raised threshold waiting out its notice. */
export interface PendingThreshold {
  value: number;
  effectiveAt: Date;
}

/** The thresholds of one feature as stored. */
export interface ThresholdState {
  current: number;
  pending: PendingThreshold | null;
}

/** What one run did to one feature's threshold. Mirrors the history table. */
export const ETHOS_THRESHOLD_ACTIONS = [
  /** Scoring is off: measured and recorded, nothing moved. */
  'inert',
  /** Too few active accounts for a percentile to mean anything. */
  'small_population',
  /** The target equals the threshold in force and nothing was waiting. */
  'unchanged',
  /** A decrease, applied at once. */
  'lowered',
  /** A raise announced: stored as pending, people who would lose it notified. */
  'raise_announced',
  /** A pending raise that is still wanted, but now lower; its notice date is kept. */
  'pending_lowered',
  /** A pending raise that is still wanted as it is; nothing changed. */
  'pending_kept',
  /** A pending raise nobody wants any more (the target fell back); dropped. */
  'pending_cancelled',
  /** A pending raise whose notice ended: now the threshold in force. */
  'raise_applied',
  /** A pending raise that came due while scoring was off: announced again from today. */
  'raise_reannounced',
] as const;

export type EthosThresholdAction = (typeof ETHOS_THRESHOLD_ACTIONS)[number];

export interface ThresholdPlanInput {
  feature: EthosThresholdFeature;
  state: ThresholdState;
  /** The percentile of the active distribution, as measured. */
  raw: number;
  activePopulation: number;
  scoringEnabled: boolean;
  /** Whether the run before this one found scoring on. */
  previousRunScoringEnabled: boolean;
  now: Date;
}

export interface ThresholdPlan {
  action: EthosThresholdAction;
  /** The target after the floor and the cap, before the daily step. */
  target: number;
  next: ThresholdState;
  /** Whether people who would lose the feature must be notified of `next.pending`. */
  announce: boolean;
}

/** `value` held to `[floor, cap]`. */
export function clampThreshold(feature: EthosThresholdFeature, value: number): number {
  return Math.min(
    ETHOS_THRESHOLD_CAPS[feature],
    Math.max(ETHOS_THRESHOLD_FLOOR, Math.trunc(value)),
  );
}

/** The day a raise announced at `now` takes effect. */
export function effectiveAtFor(now: Date): Date {
  return new Date(now.getTime() + ETHOS_THRESHOLD_NOTICE_DAYS * DAY_MS);
}

/**
 * What one daily run does to one feature's threshold.
 *
 *  - Scoring off, or a population too small: nothing moves (`inert`,
 *    `small_population`). Nothing is announced either.
 *  - A pending raise whose notice ended is applied first.
 *  - The target is `clamp(percentile, floor, cap)`, approached by at most
 *    {@link ETHOS_THRESHOLD_MAX_DAILY_STEP} a day.
 *  - Down is immediate. Up is only ever announced: it becomes the threshold in
 *    force {@link ETHOS_THRESHOLD_NOTICE_DAYS} days later, and a raise already
 *    announced is never pushed higher or later, so the notice anybody was given
 *    stays true.
 */
export function planThresholdUpdate(input: ThresholdPlanInput): ThresholdPlan {
  const { feature, state, raw, now } = input;
  const target = clampThreshold(feature, raw);
  const unchanged = (action: EthosThresholdAction): ThresholdPlan => ({
    action,
    target,
    next: state,
    announce: false,
  });

  if (!input.scoringEnabled) return unchanged('inert');
  if (input.activePopulation < ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION) {
    return unchanged('small_population');
  }

  let { current, pending } = state;
  let applied = false;

  if (pending && pending.effectiveAt.getTime() <= now.getTime()) {
    if (!input.previousRunScoringEnabled) {
      // It came due while nothing was being enforced: the people told about it
      // were told when it could not have taken effect. Say it again, from today.
      const next = { current, pending: { value: pending.value, effectiveAt: effectiveAtFor(now) } };
      return { action: 'raise_reannounced', target, next, announce: true };
    }
    current = pending.value;
    pending = null;
    applied = true;
  }

  if (target < current) {
    const lowered = Math.max(target, current - ETHOS_THRESHOLD_MAX_DAILY_STEP);
    return {
      action: 'lowered',
      target,
      next: { current: lowered, pending: null },
      announce: false,
    };
  }

  if (target === current) {
    if (applied) {
      return { action: 'raise_applied', target, next: { current, pending: null }, announce: false };
    }
    return {
      action: pending ? 'pending_cancelled' : 'unchanged',
      target,
      next: { current, pending: null },
      announce: false,
    };
  }

  // target > current: a raise, never faster than the daily step.
  const proposed = Math.min(target, current + ETHOS_THRESHOLD_MAX_DAILY_STEP);
  if (!pending) {
    return {
      action: applied ? 'raise_applied' : 'raise_announced',
      target,
      next: { current, pending: { value: proposed, effectiveAt: effectiveAtFor(now) } },
      announce: true,
    };
  }
  if (proposed < pending.value) {
    return {
      action: 'pending_lowered',
      target,
      next: { current, pending: { value: proposed, effectiveAt: pending.effectiveAt } },
      announce: false,
    };
  }
  return { action: 'pending_kept', target, next: { current, pending }, announce: false };
}

/** A threshold row with the notice date as an ISO string, as the API serves it. */
export interface PublicThreshold {
  current: number;
  pending: { value: number; effectiveAt: string } | null;
}

export function toPublicThreshold(state: ThresholdState): PublicThreshold {
  return {
    current: state.current,
    pending: state.pending
      ? { value: state.pending.value, effectiveAt: state.pending.effectiveAt.toISOString() }
      : null,
  };
}

/**
 * The tier of a signed balance.
 *
 *  - `negative`: below 0.
 *  - `trusted`: from {@link ETHOS_TIER_TRUSTED_MIN}.
 *  - `established`: above 0 and at or above the `links` threshold in force,
 *    that is, past the bar for the first extra.
 *  - `new`: everything else, including every account at its starting 0.
 *
 * A description of where a balance sits, never a gate by itself: what a person
 * may do is `features` and `canPost`.
 */
export function deriveEthosTier(balance: number, linksThreshold: number): EthosStandingTier {
  if (balance < 0) return 'negative';
  if (balance >= ETHOS_TIER_TRUSTED_MIN) return 'trusted';
  if (balance > 0 && balance >= linksThreshold) return 'established';
  return 'new';
}

export type EthosFeatureAccess = Record<EthosThresholdFeature, boolean>;

/**
 * What the standing allows. With scoring off every answer is yes: that is the
 * inert default, and the only thing a consumer that cannot reach this API
 * assumes too. With scoring on, an extra is open at a balance at or above the
 * threshold in force, and posting is closed only below 0.
 */
export function deriveEthosAccess(input: {
  scoringEnabled: boolean;
  balance: number;
  current: Readonly<Record<EthosThresholdFeature, number>>;
}): { canPost: boolean; features: EthosFeatureAccess } {
  const features = {} as EthosFeatureAccess;
  for (const feature of ETHOS_THRESHOLD_FEATURES) {
    features[feature] = !input.scoringEnabled || input.balance >= input.current[feature];
  }
  return { canPost: !input.scoringEnabled || input.balance >= 0, features };
}

/** Whether `value` is one of the standing tiers. */
export function isEthosStandingTier(value: unknown): value is EthosStandingTier {
  return (ETHOS_STANDING_TIERS as readonly unknown[]).includes(value);
}

/** The thresholds in force before any run: the floor for every feature. */
export function initialThresholdState(): ThresholdState {
  return { current: ETHOS_THRESHOLD_FLOOR, pending: null };
}
