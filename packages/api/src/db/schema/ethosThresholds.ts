/**
 * Ethos' dynamic thresholds: the settings of the standing read, the thresholds
 * in force with the raise waiting out its notice, and the history of every
 * daily run.
 *
 * The formula these hold the outcome of is published
 * (`docs/ethos/dynamic-thresholds.md`); its constants live in
 * `utils/ethosThresholds.constants.ts`.
 *
 * ## `ethos_standing_settings` — no row means off
 *
 * The one switch of the standing read: whether Ethos scoring binds anything
 * Oxy serves (`canPost`, `features`) and whether the daily job may move a
 * threshold or notify anybody. No row means OFF, the state of a database nothing
 * has activated. A named person writes the row at the same activation as
 * CrowdSource's `ethos_settings` (docs/ethos/standing.md#activation); there is no
 * environment variable.
 *
 * ## `ethos_thresholds` — one row per feature, written by the daily job alone
 *
 * `current_value` is what a person is held to now. A raise is stored as
 * `pending_value` with `pending_effective_at` and only becomes current once that
 * date has passed. The CHECKs say so: a pending value is always HIGHER than the
 * current one (a decrease never waits), and both pending columns are present or
 * both absent.
 *
 * ## `ethos_threshold_history` — append-only
 *
 * One row per feature per run, including the runs that moved nothing: what was
 * measured, what the formula wanted, what was done. It is the audit of the
 * published formula.
 *
 * Nothing here names a person: the job reads balances and writes aggregates and
 * thresholds.
 */

import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';
import { ETHOS_THRESHOLD_FEATURES } from '../../utils/ethosThresholds.constants';
import { ETHOS_THRESHOLD_ACTIONS } from '../../utils/ethosThresholds';

function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

export const ethosStandingSettings = pgTable(
  'ethos_standing_settings',
  {
    /** Always `ethos`: the table holds exactly one row. */
    id: text().primaryKey(),
    /** Ethos scoring binds `canPost` and `features`, and the job may move thresholds. */
    scoringEnabled: boolean().notNull().default(false),
    /** The Oxy account that last wrote the row. Plain text: it names no FK on purpose, an audit trail survives the account. */
    updatedBy: text(),
    updatedAt: updatedAt(),
  },
  (t) => [check('ethos_standing_settings_singleton_check', sql`${t.id} = 'ethos'`)],
);

export const ethosThresholds = pgTable(
  'ethos_thresholds',
  {
    feature: text({ enum: ETHOS_THRESHOLD_FEATURES }).primaryKey(),
    currentValue: integer().notNull(),
    pendingValue: integer(),
    pendingEffectiveAt: timestamptz(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'ethos_thresholds_feature_check',
      sql`${t.feature} in (${sql.raw(inList(ETHOS_THRESHOLD_FEATURES))})`,
    ),
    check('ethos_thresholds_current_nonnegative_check', sql`${t.currentValue} >= 0`),
    check(
      'ethos_thresholds_pending_pair_check',
      sql`(${t.pendingValue} is null) = (${t.pendingEffectiveAt} is null)`,
    ),
    // A decrease applies at once, so only a RAISE is ever pending.
    check(
      'ethos_thresholds_pending_raise_check',
      sql`${t.pendingValue} is null or ${t.pendingValue} > ${t.currentValue}`,
    ),
  ],
);

export const ethosThresholdHistory = pgTable(
  'ethos_threshold_history',
  {
    id: generatedId(),
    feature: text({ enum: ETHOS_THRESHOLD_FEATURES }).notNull(),
    computedAt: timestamptz().notNull(),
    /** Whether scoring was on in this run. A run with it off only measures. */
    scoringEnabled: boolean().notNull(),
    activePopulation: integer().notNull(),
    /** The percentile of the active distribution, as measured. */
    measuredValue: integer().notNull(),
    /** The measured value after the floor and the cap. */
    targetValue: integer().notNull(),
    action: text({ enum: ETHOS_THRESHOLD_ACTIONS }).notNull(),
    currentAfter: integer().notNull(),
    pendingAfter: integer(),
    pendingEffectiveAtAfter: timestamptz(),
    /** People told in this run that they would lose the feature. */
    notified: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('ethos_threshold_history_feature_computed_at_idx').on(t.feature, t.computedAt.desc()),
    check(
      'ethos_threshold_history_feature_check',
      sql`${t.feature} in (${sql.raw(inList(ETHOS_THRESHOLD_FEATURES))})`,
    ),
    check(
      'ethos_threshold_history_action_check',
      sql`${t.action} in (${sql.raw(inList(ETHOS_THRESHOLD_ACTIONS))})`,
    ),
  ],
);

export type EthosThresholdRow = typeof ethosThresholds.$inferSelect;
export type EthosThresholdHistoryRow = typeof ethosThresholdHistory.$inferSelect;
