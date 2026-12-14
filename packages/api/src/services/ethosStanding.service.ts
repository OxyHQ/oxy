/**
 * Ethos' standing read: whether scoring binds anything, the thresholds in force,
 * and one person's standing under them.
 *
 * ## Inert by construction
 *
 * {@link isEthosScoringEnabled} is the one question every gate asks. No settings
 * row means OFF, and so does a read that fails: a gate that cannot find out
 * whether scoring is on must not bind anyone. With it off, {@link getEthosStanding}
 * answers `canPost: true` and every feature `true` whatever the balance, which is
 * what every consumer assumes when it cannot reach this service at all.
 *
 * ## The balance is the signed total
 *
 * Read straight from `ethos_balances.total`, negative included. It deliberately
 * shares nothing with the public balance view or with any helper that hides a
 * negative total: a gate on a clamped number could never find a negative
 * account. An account with no balance row has the 0 every account starts at;
 * the read never creates a row.
 */

import type { EthosStanding, EthosThresholds, EthosThresholdsByFeature } from '@oxy.so/contracts';
import { desc, eq } from 'drizzle-orm';

import { getDb, type Database } from '../config/postgres';
import { ethosBalances } from '../db/schema/ethosBalances';
import {
  ethosStandingSettings,
  ethosThresholdHistory,
  ethosThresholds,
} from '../db/schema/ethosThresholds';
import { users } from '../db/schema/users';
import { NotFoundError } from '../utils/error';
import { logger } from '../utils/logger';
import {
  ETHOS_APPEAL_URL,
  ETHOS_ACTIVE_WINDOW_DAYS,
  ETHOS_STANDING_SETTINGS_ID,
  ETHOS_THRESHOLD_CAPS,
  ETHOS_THRESHOLD_FEATURES,
  ETHOS_THRESHOLD_FLOOR,
  ETHOS_THRESHOLD_MAX_DAILY_STEP,
  ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION,
  ETHOS_THRESHOLD_NOTICE_DAYS,
  ETHOS_THRESHOLD_PERCENTILES,
  type EthosThresholdFeature,
} from '../utils/ethosThresholds.constants';
import {
  deriveEthosAccess,
  deriveEthosTier,
  initialThresholdState,
  toPublicThreshold,
  type ThresholdState,
} from '../utils/ethosThresholds';

type DbHandle = Pick<Database, 'select'>;

/**
 * Whether Ethos scoring binds anything. False when the row is absent, when the
 * flag is off, and when the read fails.
 */
export async function isEthosScoringEnabled(db: DbHandle = getDb()): Promise<boolean> {
  try {
    const [row] = await db
      .select({ scoringEnabled: ethosStandingSettings.scoringEnabled })
      .from(ethosStandingSettings)
      .where(eq(ethosStandingSettings.id, ETHOS_STANDING_SETTINGS_ID))
      .limit(1);
    return row?.scoringEnabled === true;
  } catch (error) {
    logger.warn('Ethos standing: scoring switch unreadable, treating scoring as off', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** The thresholds as stored; a feature the job has never written is at the floor. */
export async function readThresholdStates(
  db: DbHandle = getDb(),
): Promise<Record<EthosThresholdFeature, ThresholdState>> {
  const rows = await db.select().from(ethosThresholds);
  const byFeature = new Map(rows.map((row) => [row.feature, row]));
  const states = {} as Record<EthosThresholdFeature, ThresholdState>;
  for (const feature of ETHOS_THRESHOLD_FEATURES) {
    const row = byFeature.get(feature);
    states[feature] = row
      ? {
          current: row.currentValue,
          pending:
            row.pendingValue !== null && row.pendingEffectiveAt !== null
              ? { value: row.pendingValue, effectiveAt: row.pendingEffectiveAt }
              : null,
        }
      : initialThresholdState();
  }
  return states;
}

function publicThresholds(
  states: Record<EthosThresholdFeature, ThresholdState>,
): EthosThresholdsByFeature {
  return {
    links: toPublicThreshold(states.links),
    dmStrangers: toPublicThreshold(states.dmStrangers),
    createCommunity: toPublicThreshold(states.createCommunity),
  };
}

/** `GET /ethos/thresholds`: what is in force, what is waiting, the formula, when it was measured. */
export async function getEthosThresholds(): Promise<EthosThresholds> {
  const db = getDb();
  const [scoringEnabled, states, [latest]] = await Promise.all([
    isEthosScoringEnabled(db),
    readThresholdStates(db),
    db
      .select({ computedAt: ethosThresholdHistory.computedAt })
      .from(ethosThresholdHistory)
      .orderBy(desc(ethosThresholdHistory.computedAt))
      .limit(1),
  ]);
  return {
    scoringEnabled,
    thresholds: publicThresholds(states),
    formula: {
      percentiles: { ...ETHOS_THRESHOLD_PERCENTILES },
      floor: ETHOS_THRESHOLD_FLOOR,
      caps: { ...ETHOS_THRESHOLD_CAPS },
      maxDailyStep: ETHOS_THRESHOLD_MAX_DAILY_STEP,
      noticeDays: ETHOS_THRESHOLD_NOTICE_DAYS,
      activeWindowDays: ETHOS_ACTIVE_WINDOW_DAYS,
      minActivePopulation: ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION,
    },
    computedAt: latest?.computedAt.toISOString() ?? null,
  };
}

/**
 * The SIGNED balance of an account, or 404 when it does not exist. An account
 * the ledger has never touched is at 0. Reads only: it creates no row.
 */
export async function readSignedBalance(userId: string, db: DbHandle = getDb()): Promise<number> {
  const [row] = await db
    .select({ id: users.id, total: ethosBalances.total })
    .from(users)
    .leftJoin(ethosBalances, eq(ethosBalances.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw new NotFoundError('User not found');
  return row.total ?? 0;
}

/** `GET /ethos/:userId/standing` for the account `userId` (already resolved to an id). */
export async function getEthosStanding(userId: string): Promise<EthosStanding> {
  const db = getDb();
  const [scoringEnabled, states, balance] = await Promise.all([
    isEthosScoringEnabled(db),
    readThresholdStates(db),
    readSignedBalance(userId, db),
  ]);
  const { canPost, features } = deriveEthosAccess({
    scoringEnabled,
    balance,
    current: {
      links: states.links.current,
      dmStrangers: states.dmStrangers.current,
      createCommunity: states.createCommunity.current,
    },
  });
  const restricted = !canPost || Object.values(features).some((open) => !open);
  return {
    userId,
    scoringEnabled,
    balance,
    tier: deriveEthosTier(balance, states.links.current),
    canPost,
    features,
    thresholds: publicThresholds(states),
    appealUrl: restricted ? ETHOS_APPEAL_URL : null,
  };
}
