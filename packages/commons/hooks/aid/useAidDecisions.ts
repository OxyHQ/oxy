import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useOxy } from '@oxy.so/services';
import type { AidDecision } from '@oxy.so/contracts';

/** Every aid query starts with this and the account it belongs to. */
export const aidDecisionsKey = (accountId: string | null) =>
  ['aid', accountId, 'decisions'] as const;

/**
 * The signed-in person's aid decisions, newest first. Always read from Oxy: a
 * decision is never shown from a stale copy as if it still stood.
 */
export function useAidDecisions(): UseQueryResult<AidDecision[]> {
  const { oxyServices, user } = useOxy();
  const accountId = user?.id ?? oxyServices?.session.userId ?? null;

  return useQuery<AidDecision[]>({
    queryKey: aidDecisionsKey(accountId),
    queryFn: () => {
      if (!oxyServices) {
        throw new Error('OxyServices not initialized');
      }
      return oxyServices.aid.decisions();
    },
    enabled: Boolean(oxyServices) && Boolean(accountId),
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
}
