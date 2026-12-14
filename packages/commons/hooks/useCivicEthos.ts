/**
 * React Query wrapper around the SIGNED-IN user's ethos balance, plus the
 * derived "by source" view the civic ethos screen renders.
 *
 * `oxyServices.getMyEthosBalance()` returns the canonical balance (total,
 * per-category breakdown, trust tier, influence, reliability). It is the
 * subject-view read, and deliberately so: the API serves `breakdown` /
 * `influence` / `reliability` ONLY to the balance's own subject and to platform
 * staff, and this screen renders all three. Asking for them by user id
 * (`getEthosBalance(id)`) would compile but come back without them for
 * anyone but yourself.
 *
 * The source split (Real life / Peer-civic / Apps / Penalties) is derived
 * client-side from `breakdown` via `deriveEthosSources` — the schema is not
 * changed. Offline-first by the same `civic`-namespaced React Query mechanism as
 * `useCivicCard`.
 */

import { useMemo } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useOxy } from '@oxy.so/services';
import type { EthosBalance } from '@oxy.so/contracts';
import { deriveEthosSources, type EthosSource } from '@/lib/civic/ethos-sources';

const BALANCE_STALE_TIME_MS = 5 * 60 * 1000;
const BALANCE_GC_TIME_MS = 24 * 60 * 60 * 1000;

/**
 * Query the signed-in user's own ethos balance.
 *
 * @param userId - The signed-in account's id, or `null` (query disabled). Scopes
 *   the cache entry so a switched account does not read the previous one's
 *   snapshot; the READ itself always resolves whoever the SDK is authenticated
 *   as, so no id is passed to it.
 */
export function useCivicEthos(userId: string | null): UseQueryResult<EthosBalance> {
  const { oxyServices } = useOxy();

  return useQuery<EthosBalance>({
    queryKey: ['civic', 'ethos', userId],
    queryFn: () => {
      if (!oxyServices) {
        throw new Error('OxyServices not initialized');
      }
      return oxyServices.ethos.balance();
    },
    enabled: Boolean(oxyServices) && Boolean(userId),
    staleTime: BALANCE_STALE_TIME_MS,
    gcTime: BALANCE_GC_TIME_MS,
  });
}

/**
 * The four ordered civic ethos sources derived from a balance, or `null`
 * until a balance has resolved. Memoized so the screen's list identity is
 * stable across re-renders.
 */
export function useEthosSources(balance: EthosBalance | undefined): EthosSource[] | null {
  return useMemo(() => (balance ? deriveEthosSources(balance.breakdown) : null), [balance]);
}
