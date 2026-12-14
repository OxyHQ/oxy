/**
 * The constants of Ethos' dynamic thresholds and of the standing read.
 *
 * Every number below is part of a PUBLISHED formula
 * (`docs/ethos/dynamic-thresholds.md`, cited by the terms under DSA art. 14).
 * Changing one is a change to what the terms say: it needs that document and
 * the notice period below, and it is a code change, never an environment
 * variable (docs/engineering/build-and-deploy.md#environment).
 */

import {
  ETHOS_STANDING_TIERS,
  ETHOS_THRESHOLD_FEATURES,
  type EthosStandingTier,
  type EthosThresholdFeature,
} from '@oxy.so/contracts';

/**
 * The extras a minimum Ethos is asked for, and the tiers of the standing read,
 * are owned by `@oxy.so/contracts` (the wire shape). Posting is NOT a feature:
 * it stays allowed at any Ethos of 0 or more, so an account at its starting 0
 * is never locked out of posting.
 */
export { ETHOS_STANDING_TIERS, ETHOS_THRESHOLD_FEATURES };
export type { EthosStandingTier, EthosThresholdFeature };

/**
 * The percentile of the ACTIVE-user Ethos distribution each feature asks for:
 * "above the bottom 20% / 30% / 40% of active people".
 *
 * Lower percentiles for the lighter extras (a link), higher for the one that
 * can affect others most (a community).
 */
export const ETHOS_THRESHOLD_PERCENTILES: Readonly<Record<EthosThresholdFeature, number>> =
  Object.freeze({ links: 20, dmStrangers: 30, createCommunity: 40 });

/**
 * The lowest a threshold can ever be. 0 is where every account starts and where
 * nobody has lost anything: the formula never asks for less than that, and a
 * threshold that stays at 0 changes nothing for anyone with an Ethos of 0 or more.
 */
export const ETHOS_THRESHOLD_FLOOR = 0;

/**
 * The most a threshold can ever ask for, however the distribution moves. A cap
 * keeps the bar reachable: the biggest single earning (`PERSONHOOD_VERIFIED_POINTS`
 * is 10, a real-life attestation 25) clears every one of these.
 */
export const ETHOS_THRESHOLD_CAPS: Readonly<Record<EthosThresholdFeature, number>> = Object.freeze({
  links: 5,
  dmStrangers: 10,
  createCommunity: 20,
});

/**
 * The most a threshold moves in one daily run, up or down. Together with the
 * notice period it makes the next days predictable: nothing can jump.
 */
export const ETHOS_THRESHOLD_MAX_DAILY_STEP = 1;

/**
 * How long a raised threshold is announced before it applies. Anyone who would
 * lose a feature is notified when it is announced; a decrease applies at once.
 */
export const ETHOS_THRESHOLD_NOTICE_DAYS = 7;

/** An account is ACTIVE when one of its sessions was used within this many days. */
export const ETHOS_ACTIVE_WINDOW_DAYS = 30;

/**
 * Below this many active accounts a percentile says nothing, so the job records
 * what it measured and moves no threshold.
 */
export const ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION = 1000;

/** How often the job runs. */
export const ETHOS_THRESHOLD_JOB_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * A run is skipped when the previous one was less than this long ago, so a
 * restart or a second scheduler can never move a threshold twice in a day.
 */
export const ETHOS_THRESHOLD_MIN_RUN_GAP_MS = 20 * 60 * 60 * 1000;

/** People notified per page while announcing a raise. */
export const ETHOS_THRESHOLD_NOTIFY_PAGE_SIZE = 500;

/** The most people one raise notifies in one run; the next daily run continues. */
export const ETHOS_THRESHOLD_NOTIFY_MAX_PER_RUN = 20_000;

/** The Ethos from which an account reads as `trusted`: the ledger's own `trusted` bar. */
export const ETHOS_TIER_TRUSTED_MIN = 100;

/**
 * Where a person goes to dispute their standing: the appeals entry on Mention
 * (https://mention.org).
 *
 * The screens are the moderation-appeal flow's (OxyHQ/Mention #3006 and #3005,
 * open when this was written). That flow defines `/moderation/appeal/<statementId>`
 * for ONE decision; a standing is not tied to one, so this is the id-less
 * `/moderation/appeals`, which is also the generic address Mention's own Ethos
 * gate (#3001) shows when Oxy names none. The page behind it belongs to the
 * appeals flow; this is only its address, a constant in code and no setting.
 */
export const ETHOS_APPEAL_URL = 'https://mention.org/moderation/appeals';

/**
 * The most new accounts an account with a NEGATIVE Ethos may follow in a
 * rolling 24 hours. Nobody at 0 or more is limited by this, and nothing is
 * limited while scoring is off.
 */
export const ETHOS_NEGATIVE_FOLLOWS_PER_DAY = 20;

/**
 * How long Oxy remembers CrowdSource's answer to "is Ethos on" (CrowdSource
 * serves it with `max-age=60`). A switch turned on or off reaches Oxy within
 * this.
 */
export const ETHOS_STATUS_CACHE_MS = 60_000;

/** How long Oxy remembers that the answer could not be read, before it asks again. */
export const ETHOS_STATUS_FAILURE_CACHE_MS = 10_000;

/** How long Oxy waits for CrowdSource's answer before reading it as "off". */
export const ETHOS_STATUS_TIMEOUT_MS = 3_000;
