import { and, eq, inArray, isNull, or, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import {
  inferenceDeploymentRoutingScores,
  inferenceDeployments,
  inferenceModelRevisions,
  KAANA_SYNC_AUTO_APPROVAL_POLICY_ID,
  LEGACY_INTERNAL_ALIA_AVAILABILITY_SCOPE,
  priceVersionUnitPrices,
} from '../db/schema';

export interface InferenceRoutingReadinessRow {
  readonly deploymentId: string | null;
  readonly modelRevisionId: string;
  /**
   * Written by the Kaana catalogue sync. A synced route carries only a `price`
   * score, which never expires; see {@link isPriceOnlyRoute}.
   */
  readonly synced: boolean;
  readonly currentPriceVersionId: string | null;
  readonly requestUnitPriceVersionId: string | null;
  readonly scorePriceVersionId: string | null;
  readonly price: number | null;
  readonly latency: number | null;
  readonly latencyMeasurementWindowEnd: Date | null;
  readonly latencyValidUntil: Date | null;
  readonly throughput: number | null;
  readonly throughputMeasurementWindowEnd: Date | null;
  readonly throughputValidUntil: Date | null;
  readonly balanced: number | null;
  readonly balancedValidUntil: Date | null;
}

export type InferenceRoutingReadinessAssessment =
  | { readonly status: 'empty' }
  | { readonly status: 'collision'; readonly collisions: readonly [string, number][] }
  | {
      readonly status: 'incomplete';
      readonly routes: readonly InferenceRoutingReadinessRow[];
    }
  | { readonly status: 'ready' };

/** The immutable billing version the edge would use for this route. */
const BILLING_PRICE_VERSION_ID = sql<string | null>`case
  when ${inferenceDeployments.availabilityScope} = 'byok_only'
    then ${inferenceDeployments.platformFeePriceVersionId}
  else ${inferenceDeployments.priceVersionId}
end`;

/** The exact selectable census the deploy gate evaluates. */
export async function readInferenceRoutingReadinessRows(): Promise<
  readonly InferenceRoutingReadinessRow[]
> {
  return getDb()
    .select({
      deploymentId: inferenceDeployments.internalRouteId,
      modelRevisionId: inferenceDeployments.modelRevisionId,
      synced: sql<boolean>`coalesce(${inferenceDeployments.autoApprovalPolicyId} = ${KAANA_SYNC_AUTO_APPROVAL_POLICY_ID}, false)`,
      currentPriceVersionId: BILLING_PRICE_VERSION_ID,
      requestUnitPriceVersionId: priceVersionUnitPrices.priceVersionId,
      scorePriceVersionId: inferenceDeploymentRoutingScores.priceVersionId,
      price: inferenceDeploymentRoutingScores.priceScore,
      latency: inferenceDeploymentRoutingScores.latencyScore,
      latencyMeasurementWindowEnd: inferenceDeploymentRoutingScores.latencyMeasurementWindowEnd,
      latencyValidUntil: inferenceDeploymentRoutingScores.latencyValidUntil,
      throughput: inferenceDeploymentRoutingScores.throughputScore,
      throughputMeasurementWindowEnd:
        inferenceDeploymentRoutingScores.throughputMeasurementWindowEnd,
      throughputValidUntil: inferenceDeploymentRoutingScores.throughputValidUntil,
      balanced: inferenceDeploymentRoutingScores.balancedScore,
      balancedValidUntil: inferenceDeploymentRoutingScores.balancedValidUntil,
    })
    .from(inferenceDeployments)
    .innerJoin(
      inferenceModelRevisions,
      eq(inferenceDeployments.modelRevisionId, inferenceModelRevisions.id),
    )
    .leftJoin(
      inferenceDeploymentRoutingScores,
      eq(inferenceDeployments.internalRouteId, inferenceDeploymentRoutingScores.deploymentId),
    )
    .leftJoin(
      priceVersionUnitPrices,
      and(
        eq(BILLING_PRICE_VERSION_ID, priceVersionUnitPrices.priceVersionId),
        eq(priceVersionUnitPrices.unit, 'requests'),
      ),
    )
    .where(
      and(
        inArray(inferenceDeployments.status, ['active', 'degraded']),
        eq(inferenceDeployments.permissionState, 'approved'),
        or(
          inArray(inferenceDeployments.availabilityScope, [
            'public_payg',
            'oxy_hosted',
            'platform_internal',
            'byok_only',
          ]),
          sql`${inferenceDeployments.availabilityScope} = ${LEGACY_INTERNAL_ALIA_AVAILABILITY_SCOPE}`,
        ),
        isNull(inferenceModelRevisions.retiredAt),
      ),
    );
}

/**
 * A synced route with no measured score: selectable under `optimiseFor:
 * 'price'` only, and refused with `missing-score` under any other objective
 * (docs/inference/catalogue.md#routing-a-synced-model). Its price score has no
 * validity window, so it has no expiry cliff. A reviewed route never qualifies:
 * reviewed routes carry all four scores.
 */
function isPriceOnlyRoute(route: InferenceRoutingReadinessRow): boolean {
  return (
    route.synced && route.latency === null && route.throughput === null && route.balanced === null
  );
}

/** Pure decision used by both the operator command and its non-vacuous tests. */
export function assessInferenceRoutingReadiness(
  rows: readonly InferenceRoutingReadinessRow[],
  now: Date,
  minimumValidUntil: Date,
): InferenceRoutingReadinessAssessment {
  if (rows.length === 0) return { status: 'empty' };

  const identityCounts = new Map<string, number>();
  for (const route of rows) {
    if (route.deploymentId !== null) {
      identityCounts.set(route.deploymentId, (identityCounts.get(route.deploymentId) ?? 0) + 1);
    }
  }
  const collisions = [...identityCounts.entries()].filter(([, count]) => count > 1);
  if (collisions.length > 0) return { status: 'collision', collisions };

  // Runtime refuses a model's COMPLETE route set when one candidate lacks the
  // requested score, so a price-only route beside a measured one would take the
  // measured route's latency, throughput and balanced ranking down with it.
  const measuredRevisions = new Set(
    rows.filter((route) => !isPriceOnlyRoute(route)).map((route) => route.modelRevisionId),
  );

  const incomplete = rows.filter(
    (route) =>
      route.deploymentId === null ||
      route.price === null ||
      route.currentPriceVersionId === null ||
      route.requestUnitPriceVersionId !== route.currentPriceVersionId ||
      route.scorePriceVersionId !== route.currentPriceVersionId ||
      (isPriceOnlyRoute(route)
        ? measuredRevisions.has(route.modelRevisionId)
        : isMeasuredEvidenceIncomplete(route, now, minimumValidUntil)),
  );
  return incomplete.length === 0
    ? { status: 'ready' }
    : { status: 'incomplete', routes: incomplete };
}

function isMeasuredEvidenceIncomplete(
  route: InferenceRoutingReadinessRow,
  now: Date,
  minimumValidUntil: Date,
): boolean {
  return (
    route.latency === null ||
    route.latencyMeasurementWindowEnd === null ||
    route.latencyMeasurementWindowEnd > now ||
    route.latencyValidUntil === null ||
    route.latencyValidUntil < minimumValidUntil ||
    route.throughput === null ||
    route.throughputMeasurementWindowEnd === null ||
    route.throughputMeasurementWindowEnd > now ||
    route.throughputValidUntil === null ||
    route.throughputValidUntil < minimumValidUntil ||
    route.balanced === null ||
    route.balancedValidUntil === null ||
    route.balancedValidUntil < minimumValidUntil
  );
}

/**
 * The earliest evidence expiry across a route set, with the route that owns it.
 *
 * Operator diagnostics only: the pass/fail decision stays in
 * {@link assessInferenceRoutingReadiness}. Reporting the cliff date on every run
 * lets a scheduled early-warning check say WHEN evidence lapses, not only that
 * it now falls inside the configured horizon.
 */
export function earliestInferenceRoutingEvidenceExpiry(
  rows: readonly InferenceRoutingReadinessRow[],
): { readonly deploymentId: string | null; readonly validUntil: Date } | undefined {
  let earliest: { deploymentId: string | null; validUntil: Date } | undefined;
  for (const route of rows) {
    if (isPriceOnlyRoute(route)) continue;
    for (const validUntil of [
      route.latencyValidUntil,
      route.throughputValidUntil,
      route.balancedValidUntil,
    ]) {
      if (validUntil === null) continue;
      if (earliest === undefined || validUntil < earliest.validUntil) {
        earliest = { deploymentId: route.deploymentId, validUntil };
      }
    }
  }
  return earliest;
}
