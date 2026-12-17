/**
 * Ethos' standing read: whether scoring binds anything, the thresholds in force,
 * and one person's standing under them.
 *
 * ## Inert by construction
 *
 * Whether scoring is on is CrowdSource's to say (`ethosScoring.service.ts`), and
 * anything unreadable means OFF: a gate that cannot find out whether scoring is
 * on must not bind anyone. With it off, {@link getEthosStanding}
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

import {
  statementAppealUrl,
  type EthosStanding,
  type EthosThresholds,
  type EthosThresholdsByFeature,
} from '@oxy.so/contracts';
import { and, desc, eq, isNull, lt } from '@oxy.so/db/drizzle';

import { getDb, type Database } from '../config/postgres';
import { ethosBalances } from '../db/schema/ethosBalances';
import { moderationEffects } from '../db/schema/moderationEffects';
import { statementsOfReasons } from '../db/schema/statementsOfReasons';
import {
  ethosStandingSettings,
  ethosThresholdHistory,
  ethosThresholds,
} from '../db/schema/ethosThresholds';
import { users } from '../db/schema/users';
import { NotFoundError } from '../utils/error';
import {
  ETHOS_ACTIVE_WINDOW_DAYS,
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
import { isEthosScoringEnabled, isEthosScoringEnabledFor } from './ethosScoring.service';

type DbHandle = Pick<Database, 'select'>;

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
    isEthosScoringEnabled(),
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

/**
 * The statement of reasons behind a negative balance, or null when no moderation
 * decision is behind it.
 *
 * A standing is a sum, not a case, and Mention has exactly one place to appeal:
 * the screen of ONE decision (`/moderation/appeal/<statementId>`). The one
 * decision a person can contest is the one that cost them points: an applied,
 * unreversed conduct effect (`moderation_effects`) whose `decisionId` is the
 * `sourceId` of the statement Mention filed for that same CrowdSource decision.
 * The newest such decision wins. A balance that sits below zero for any other
 * reason (a vouch cascade, a manual entry) has no statement to open and gets none.
 */
export async function readStandingAppealStatementId(
  userId: string,
  db: DbHandle = getDb(),
): Promise<string | null> {
  const [row] = await db
    .select({ id: statementsOfReasons.id })
    .from(moderationEffects)
    .innerJoin(
      statementsOfReasons,
      and(
        eq(statementsOfReasons.sourceType, 'crowdsource_decision'),
        eq(statementsOfReasons.sourceId, moderationEffects.decisionId),
        eq(statementsOfReasons.subjectUserId, moderationEffects.principalId),
      ),
    )
    .where(
      and(
        eq(moderationEffects.principalId, userId),
        eq(moderationEffects.status, 'applied'),
        isNull(moderationEffects.reversedAt),
        lt(moderationEffects.points, 0),
      ),
    )
    .orderBy(
      desc(moderationEffects.appliedAt),
      desc(statementsOfReasons.createdAt),
      desc(statementsOfReasons.id),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * `GET /ethos/:userId/standing` for the account `userId` (already resolved to an id).
 *
 * `appealUrl` is the appeal screen of the decision that closed posting, or null:
 * a threshold is a rule applied to everyone alike and is not appealed, and there
 * is no appeals address without a decision (see {@link readStandingAppealStatementId}).
 */
export async function getEthosStanding(userId: string): Promise<EthosStanding> {
  const db = getDb();
  const [scoringEnabled, states, balance] = await Promise.all([
    isEthosScoringEnabledFor(userId),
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
  const appealStatementId = canPost ? null : await readStandingAppealStatementId(userId, db);
  return {
    userId,
    scoringEnabled,
    balance,
    tier: deriveEthosTier(balance, states.links.current),
    canPost,
    features,
    thresholds: publicThresholds(states),
    appealUrl: appealStatementId ? statementAppealUrl(appealStatementId) : null,
  };
}
