/**
 * What `moderation-delete-accounts.ts --resolve-provider-connections` does about
 * an account's BYOK provider connections, kept apart from the script so the
 * script only names the step.
 *
 * `deleteAccount` refuses an account while Kaana may still hold one of its
 * credentials (`accountFinancialHolds`), and for an ordinary account that is the
 * owner's decision: only they can revoke. A junk account's owner never will, and
 * a connection whose create never got an answer from Kaana cannot be revoked by
 * anyone through the owner routes (`custody-reconcile`: no handle to revoke,
 * and the plaintext needed to replay the create is gone).
 * `resolveStuckProviderConnection` is the operator path for exactly those; this
 * module plans it (a read, plus Kaana's signed outcome lookup) and runs it.
 *
 * It settles only what the service can honestly settle. A connection that is
 * `ready` — the owner's live credential — is never touched here, and an account
 * holding one stays refused, exactly as without the flag.
 */

import { asc, and, eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { inferenceProviderConnections } from '../db/schema/inferenceProviderConnections';
import { providerCustodyOutstanding } from '../services/accountFinancialHolds.service';
import {
  inspectStuckProviderConnection,
  resolveStuckProviderConnection,
  type StuckConnectionOperator,
} from '../services/inferenceProviderConnection.service';
import type { KaanaCredentialControl } from '../services/kaanaCredentialControl';

/** One connection that still holds an account, and what resolving it would do. Ids and enums only. */
export interface ProviderConnectionPlanEntry {
  connectionId: string;
  provider: string;
  environment: string;
  scopeKind: string;
  status: string;
  custodyState: string;
  /** `would-abandon`, `would-revoke-at-kaana`, `would-replay-revoke`, or why it may not be resolved. */
  preview: string;
}

const RESOLVABLE_PREVIEWS: ReadonlySet<string> = new Set([
  'would-abandon',
  'would-revoke-at-kaana',
  'would-replay-revoke',
]);

/** The plan for each account the run looked at, keyed by account id. */
export type ProviderConnectionPlans = Record<string, ProviderConnectionPlanEntry[]>;

/**
 * Settles-callback for `planAccountDeletions`, and where what it found is kept.
 * Reads only (plus Kaana's signed outcome lookup, which changes nothing).
 */
export function providerConnectionPlanner(control: KaanaCredentialControl): {
  plans: ProviderConnectionPlans;
  settles: (accountId: string) => Promise<string[]>;
} {
  const plans: ProviderConnectionPlans = {};
  return {
    plans,
    settles: async (accountId) => {
      const rows = await getDb()
        .select({
          id: inferenceProviderConnections.id,
          provider: inferenceProviderConnections.provider,
          environment: inferenceProviderConnections.environment,
          scopeKind: inferenceProviderConnections.scopeKind,
          status: inferenceProviderConnections.status,
          custodyState: inferenceProviderConnections.custodyState,
        })
        .from(inferenceProviderConnections)
        .where(
          and(
            eq(inferenceProviderConnections.ownerAccountId, accountId),
            providerCustodyOutstanding,
          ),
        )
        .orderBy(asc(inferenceProviderConnections.id));
      const entries: ProviderConnectionPlanEntry[] = [];
      const resolvable: string[] = [];
      for (const row of rows) {
        const preview = await inspectStuckProviderConnection(row.id, control);
        entries.push({
          connectionId: row.id,
          provider: row.provider,
          environment: row.environment,
          scopeKind: row.scopeKind,
          status: row.status,
          custodyState: row.custodyState,
          preview: preview.status,
        });
        if (RESOLVABLE_PREVIEWS.has(preview.status)) resolvable.push(row.id);
      }
      if (entries.length > 0) plans[accountId] = entries;
      return resolvable;
    },
  };
}

export interface ResolvedProviderConnection {
  connectionId: string;
  /** `abandoned` or `revoked` when it was settled; otherwise why it was not. */
  result: string;
}

/**
 * Resolve every connection the plan listed for the account. Stops at the first
 * that is not settled, so the account is never deleted over one that is not.
 */
export async function resolveAccountProviderConnections(
  entries: readonly ProviderConnectionPlanEntry[],
  operator: StuckConnectionOperator,
  control: KaanaCredentialControl,
): Promise<{ resolved: ResolvedProviderConnection[]; failed: ResolvedProviderConnection | null }> {
  const resolved: ResolvedProviderConnection[] = [];
  for (const entry of entries) {
    const outcome = await resolveStuckProviderConnection(
      { connectionId: entry.connectionId, operator },
      control,
    );
    const result = { connectionId: entry.connectionId, result: outcome.status };
    resolved.push(result);
    if (outcome.status !== 'abandoned' && outcome.status !== 'revoked') {
      return { resolved, failed: result };
    }
  }
  return { resolved, failed: null };
}
