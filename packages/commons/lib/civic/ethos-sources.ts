/**
 * Derive a "ethos by source" view from the canonical balance breakdown.
 *
 * Oxy Trust weights ethos by HOW it was earned. The API returns a flat
 * per-category `breakdown`; Commons re-buckets it into the four civic sources a
 * citizen cares about, ordered strongest → weakest:
 *
 *   - `realLife`  (HIGH)    ← `physical`            — a counterpart scanned your
 *                                                     Oxy ID and signed for it
 *   - `peerCivic` (MEDIUM)  ← `trust`               — validated by a random jury
 *   - `apps`      (LOW)     ← `content` + `social`  — earned inside apps
 *   - `penalties` (PENALTY) ← `penalties`           — the absolute sum of debits
 *
 * This is a pure re-shaping of `EthosBalance.breakdown` — the schema is NOT
 * changed (per the plan, the source split is derived client-side). The
 * authoritative lifetime total still comes from `EthosBalance.total`, which
 * also folds in `moderation` (not surfaced as its own civic source in Fase 1).
 */

import type { EthosBalanceBreakdown } from '@oxy.so/contracts';

/** A civic ethos source key (drives the `civic.ethos.sources.*` i18n). */
export type EthosSourceKey = 'realLife' | 'peerCivic' | 'apps' | 'penalties';

/** How strongly a source counts (drives the `civic.ethos.weight.*` i18n). */
export type EthosSourceWeight = 'high' | 'medium' | 'low' | 'penalty';

/** A single derived ethos source row. */
export interface EthosSource {
  key: EthosSourceKey;
  weight: EthosSourceWeight;
  /** Signed points contributed by this source (penalties are reported as a
   *  positive magnitude — the breakdown already sums debits as an absolute). */
  points: number;
}

/**
 * Re-bucket an ethos `breakdown` into the four ordered civic sources.
 *
 * @param breakdown - The per-category sums from `getMyEthosBalance()`.
 * @returns Four sources in strongest → weakest order (`realLife`, `peerCivic`,
 *   `apps`, `penalties`).
 */
export function deriveEthosSources(breakdown: EthosBalanceBreakdown): EthosSource[] {
  return [
    { key: 'realLife', weight: 'high', points: breakdown.physical },
    { key: 'peerCivic', weight: 'medium', points: breakdown.trust },
    { key: 'apps', weight: 'low', points: breakdown.content + breakdown.social },
    { key: 'penalties', weight: 'penalty', points: breakdown.penalties },
  ];
}
