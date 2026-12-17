/**
 * The daily Ethos threshold job: measure the distribution of the ACTIVE
 * accounts' Ethos, decide what the published formula does to each threshold,
 * store it, and tell the people who would lose a feature.
 *
 * The rules are `utils/ethosThresholds.ts`; the constants are
 * `utils/ethosThresholds.constants.ts`; the formula in words is
 * `docs/ethos/dynamic-thresholds.md`.
 *
 * ## Inert while scoring is off
 *
 * With `ethos_standing_settings.scoring_enabled` false the run MEASURES and
 * writes its history row (so the numbers exist the day scoring is switched on)
 * and does nothing else: no threshold row is written or moved, nobody is
 * notified, and nothing is gated, because nothing reads a threshold while
 * scoring is off.
 *
 * ## Notices
 *
 * A raise is stored as `pending`, effective seven days later, and everyone who
 * is active and sits in `[current, pending)` is told. Each run, while a raise is
 * pending, tells whoever has newly come to sit there or was beyond the run's
 * cap; one notice per person per announcement, by the notification's unique key.
 */

import { and, asc, desc, eq, gt, gte, inArray, sql } from '@oxy.so/db/drizzle';

import { getDb, type Database } from '../config/postgres';
import { ethosBalances } from '../db/schema/ethosBalances';
import { ethosThresholdHistory, ethosThresholds } from '../db/schema/ethosThresholds';
import { notifications } from '../db/schema/notifications';
import { sessions } from '../db/schema/sessions';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import {
  ETHOS_ACTIVE_WINDOW_DAYS,
  ETHOS_THRESHOLD_FEATURES,
  ETHOS_THRESHOLD_MIN_RUN_GAP_MS,
  ETHOS_THRESHOLD_NOTIFY_MAX_PER_RUN,
  ETHOS_THRESHOLD_NOTIFY_PAGE_SIZE,
  ETHOS_THRESHOLD_PERCENTILES,
  type EthosThresholdFeature,
} from '../utils/ethosThresholds.constants';
import {
  planThresholdUpdate,
  type PendingThreshold,
  type ThresholdPlan,
  type ThresholdState,
} from '../utils/ethosThresholds';
import { isEthosScoringEnabled, isEthosScoringEnabledFor } from './ethosScoring.service';
import { readThresholdStates } from './ethosStanding.service';
import { pushSystemNotification } from './systemNotificationPush.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Ethos of every ACTIVE account, as the formula defines active. */
function activeAccounts(db: Pick<Database, 'select'>, since: Date) {
  return and(
    eq(users.accountStatus, 'active'),
    eq(users.type, 'local'),
    // A personal account is a root: organizations and managed projects hang under one.
    sql`${users.parentAccountId} is null`,
    inArray(
      users.id,
      db.select({ id: sessions.userId }).from(sessions).where(gte(sessions.lastActiveAt, since)),
    ),
  );
}

/** What one run measured. */
export interface ThresholdMeasurement {
  activePopulation: number;
  percentiles: Record<EthosThresholdFeature, number>;
}

/**
 * The size of the active population and the percentile of its Ethos each
 * feature asks for: the smallest balance that at least that share of active
 * accounts is at or below (`percentile_disc`). An account the ledger never
 * touched counts at 0.
 */
export async function measureActiveDistribution(
  now: Date,
  db: Database = getDb(),
): Promise<ThresholdMeasurement> {
  const since = new Date(now.getTime() - ETHOS_ACTIVE_WINDOW_DAYS * DAY_MS);
  const total = sql`coalesce(${ethosBalances.total}, 0)`;
  // The fractions are constants of this module, never input.
  const at = (feature: EthosThresholdFeature) =>
    sql<
      number | null
    >`percentile_disc(${sql.raw(String(ETHOS_THRESHOLD_PERCENTILES[feature] / 100))}) within group (order by ${total})`;
  const [row] = await db
    .select({
      population: sql<number>`count(*)::int`,
      links: at('links'),
      dmStrangers: at('dmStrangers'),
      createCommunity: at('createCommunity'),
    })
    .from(users)
    .leftJoin(ethosBalances, eq(ethosBalances.userId, users.id))
    .where(activeAccounts(db, since));
  return {
    activePopulation: row?.population ?? 0,
    percentiles: {
      links: row?.links ?? 0,
      dmStrangers: row?.dmStrangers ?? 0,
      createCommunity: row?.createCommunity ?? 0,
    },
  };
}

/** The label of each feature in the notice a person reads. */
const FEATURE_LABEL: Record<EthosThresholdFeature, string> = {
  links: 'posting links',
  dmStrangers: 'messaging people who do not follow you',
  createCommunity: 'creating communities',
};

/** The notification's own key: one per feature per announcement. */
export function thresholdNoticeKey(feature: EthosThresholdFeature, effectiveAt: Date): string {
  return `ethos-threshold:${feature}:${effectiveAt.toISOString().slice(0, 10)}`;
}

/** How many residency checks run at once while filtering a page of people to tell. */
const SCORED_CHECK_CONCURRENCY = 20;

/** The people of `page` that Ethos scoring applies to. */
async function filterScored<T extends { id: string }>(page: readonly T[]): Promise<T[]> {
  const kept: T[] = [];
  for (let i = 0; i < page.length; i += SCORED_CHECK_CONCURRENCY) {
    const chunk = page.slice(i, i + SCORED_CHECK_CONCURRENCY);
    const flags = await Promise.all(chunk.map((person) => isEthosScoringEnabledFor(person.id)));
    chunk.forEach((person, index) => {
      if (flags[index]) kept.push(person);
    });
  }
  return kept;
}

/**
 * Tell the active accounts that would lose `feature` when `pending` takes
 * effect (balance from `current` up to, not including, `pending.value`).
 * Returns how many were told in this call. Each person is told once per
 * announcement.
 */
export async function notifyThresholdRaise(
  feature: EthosThresholdFeature,
  current: number,
  pending: PendingThreshold,
  now: Date,
  db: Database = getDb(),
): Promise<number> {
  const since = new Date(now.getTime() - ETHOS_ACTIVE_WINDOW_DAYS * DAY_MS);
  const key = thresholdNoticeKey(feature, pending.effectiveAt);
  const date = pending.effectiveAt.toISOString().slice(0, 10);
  let told = 0;
  let after = '';

  while (told < ETHOS_THRESHOLD_NOTIFY_MAX_PER_RUN) {
    const page = await db
      .select({ id: users.id, balance: sql<number>`coalesce(${ethosBalances.total}, 0)` })
      .from(users)
      .leftJoin(ethosBalances, eq(ethosBalances.userId, users.id))
      .where(
        and(
          activeAccounts(db, since),
          gt(users.id, after),
          sql`coalesce(${ethosBalances.total}, 0) >= ${current}`,
          sql`coalesce(${ethosBalances.total}, 0) < ${pending.value}`,
        ),
      )
      .orderBy(asc(users.id))
      .limit(ETHOS_THRESHOLD_NOTIFY_PAGE_SIZE);
    if (page.length === 0) break;
    after = page[page.length - 1].id;

    // Only people scoring applies to are told: while the EU/EEA is closed on
    // CrowdSource's side that is only those known to live outside it.
    const scored = await filterScored(page);
    if (scored.length === 0) {
      if (page.length < ETHOS_THRESHOLD_NOTIFY_PAGE_SIZE) break;
      continue;
    }

    const created = await db
      .insert(notifications)
      .values(
        scored.map((person) => ({
          recipientId: person.id,
          // A `system` notification is about the recipient's own account.
          actorId: person.id,
          type: 'system' as const,
          entityId: key,
          entityType: 'app' as const,
          title: 'Ethos: a minimum is changing',
          message: `From ${date}, ${FEATURE_LABEL[feature]} will need an Ethos of at least ${pending.value}. Yours is ${person.balance}. Nothing else changes, and you can still post. Earning Ethos before then keeps it.`,
        })),
      )
      .onConflictDoNothing({
        target: [
          notifications.recipientId,
          notifications.actorId,
          notifications.type,
          notifications.entityId,
        ],
      })
      .returning({
        id: notifications.id,
        recipientId: notifications.recipientId,
        title: notifications.title,
        message: notifications.message,
      });
    told += created.length;
    for (const notice of created) {
      if (notice.title === null || notice.message === null) continue;
      // Delivery is best effort and never blocks the run.
      void pushSystemNotification({
        notificationId: notice.id,
        recipientId: notice.recipientId,
        title: notice.title,
        message: notice.message,
      });
    }
    if (page.length < ETHOS_THRESHOLD_NOTIFY_PAGE_SIZE) break;
  }
  return told;
}

export interface ThresholdRunResult {
  /** Why nothing ran, when nothing did. */
  skipped: 'too_soon' | null;
  scoringEnabled: boolean;
  measurement: ThresholdMeasurement | null;
  plans: Partial<Record<EthosThresholdFeature, ThresholdPlan>>;
  notified: number;
}

async function writeThreshold(
  db: Pick<Database, 'insert'>,
  feature: EthosThresholdFeature,
  state: ThresholdState,
  now: Date,
): Promise<void> {
  const values = {
    feature,
    currentValue: state.current,
    pendingValue: state.pending?.value ?? null,
    pendingEffectiveAt: state.pending?.effectiveAt ?? null,
    updatedAt: now,
  };
  await db
    .insert(ethosThresholds)
    .values(values)
    .onConflictDoUpdate({
      target: ethosThresholds.feature,
      set: {
        currentValue: values.currentValue,
        pendingValue: values.pendingValue,
        pendingEffectiveAt: values.pendingEffectiveAt,
        updatedAt: now,
      },
    });
}

function sameState(a: ThresholdState, b: ThresholdState): boolean {
  return (
    a.current === b.current &&
    a.pending?.value === b.pending?.value &&
    a.pending?.effectiveAt.getTime() === b.pending?.effectiveAt.getTime()
  );
}

/**
 * One daily run. Never throws for the caller's sake except on the database
 * itself failing; the scheduler logs it and tries again tomorrow.
 */
export async function runEthosThresholdJob(now: Date = new Date()): Promise<ThresholdRunResult> {
  const db = getDb();

  const [latest] = await db
    .select({
      computedAt: ethosThresholdHistory.computedAt,
      scoringEnabled: ethosThresholdHistory.scoringEnabled,
    })
    .from(ethosThresholdHistory)
    .orderBy(desc(ethosThresholdHistory.computedAt))
    .limit(1);
  if (latest && now.getTime() - latest.computedAt.getTime() < ETHOS_THRESHOLD_MIN_RUN_GAP_MS) {
    return {
      skipped: 'too_soon',
      scoringEnabled: false,
      measurement: null,
      plans: {},
      notified: 0,
    };
  }

  const scoringEnabled = await isEthosScoringEnabled();
  const measurement = await measureActiveDistribution(now, db);
  const states = await readThresholdStates(db);
  const stored = new Set(
    (await db.select({ feature: ethosThresholds.feature }).from(ethosThresholds)).map(
      (row) => row.feature,
    ),
  );

  const plans: Partial<Record<EthosThresholdFeature, ThresholdPlan>> = {};
  for (const feature of ETHOS_THRESHOLD_FEATURES) {
    plans[feature] = planThresholdUpdate({
      feature,
      state: states[feature],
      raw: measurement.percentiles[feature],
      activePopulation: measurement.activePopulation,
      scoringEnabled,
      previousRunScoringEnabled: latest?.scoringEnabled ?? false,
      now,
    });
  }

  // The thresholds move in one transaction, and only while scoring is on.
  if (scoringEnabled) {
    await db.transaction(async (tx) => {
      for (const feature of ETHOS_THRESHOLD_FEATURES) {
        const plan = plans[feature];
        if (!plan) continue;
        if (!stored.has(feature) || !sameState(plan.next, states[feature])) {
          await writeThreshold(tx, feature, plan.next, now);
        }
      }
    });
  }

  // People are told only while scoring is on, about any raise now pending.
  const notifiedBy: Partial<Record<EthosThresholdFeature, number>> = {};
  let notified = 0;
  if (scoringEnabled && measurement.activePopulation > 0) {
    for (const feature of ETHOS_THRESHOLD_FEATURES) {
      const next = plans[feature]?.next;
      if (!next?.pending) continue;
      try {
        const told = await notifyThresholdRaise(feature, next.current, next.pending, now, db);
        notifiedBy[feature] = told;
        notified += told;
      } catch (error) {
        logger.error(
          'Ethos threshold notice failed; the next run continues it',
          error instanceof Error ? error : new Error(String(error)),
          { feature },
        );
      }
    }
  }

  await db.insert(ethosThresholdHistory).values(
    ETHOS_THRESHOLD_FEATURES.map((feature) => {
      const plan = plans[feature] as ThresholdPlan;
      return {
        feature,
        computedAt: now,
        scoringEnabled,
        activePopulation: measurement.activePopulation,
        measuredValue: measurement.percentiles[feature],
        targetValue: plan.target,
        action: plan.action,
        currentAfter: plan.next.current,
        pendingAfter: plan.next.pending?.value ?? null,
        pendingEffectiveAtAfter: plan.next.pending?.effectiveAt ?? null,
        notified: notifiedBy[feature] ?? 0,
      };
    }),
  );

  return { skipped: null, scoringEnabled, measurement, plans, notified };
}
