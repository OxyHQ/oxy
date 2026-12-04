import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useOxy } from '@oxy.so/services';
import { AID_REVIEW_CONSENT_VERSION, type AidReview } from '@oxy.so/contracts';

/** While a jury has not answered, an open screen asks again this often. */
const OPEN_CASE_REFETCH_MS = 60 * 1000;

const reviewKey = (accountId: string | null, decisionId: string) =>
  ['aid', accountId, 'review', decisionId] as const;

function useAidAccount() {
  const { oxyServices, user } = useOxy();
  const accountId = user?.id ?? oxyServices?.session.userId ?? null;
  const client = () => {
    if (!oxyServices) {
      throw new Error('OxyServices not initialized');
    }
    return oxyServices.aid;
  };
  return { accountId, client, ready: Boolean(oxyServices) && Boolean(accountId) };
}

/** The jury review of one denial, or null when none was asked for. */
export function useAidReview(decisionId: string): UseQueryResult<AidReview | null> {
  const { accountId, client, ready } = useAidAccount();
  return useQuery<AidReview | null>({
    queryKey: reviewKey(accountId, decisionId),
    queryFn: () => client().review(decisionId),
    enabled: ready && decisionId !== '',
    staleTime: 15 * 1000,
    refetchInterval: (query) =>
      query.state.data && query.state.data.status !== 'decided' ? OPEN_CASE_REFETCH_MS : false,
  });
}

/** Consent and ask for a jury. A failure may still have saved the request, so it re-reads. */
export function useRequestAidReview(
  decisionId: string,
): UseMutationResult<AidReview, Error, string[]> {
  const { accountId, client } = useAidAccount();
  const queries = useQueryClient();
  return useMutation<AidReview, Error, string[]>({
    mutationFn: (activity) =>
      client().requestReview(decisionId, {
        consentVersion: AID_REVIEW_CONSENT_VERSION,
        accepted: true,
        activity,
      }),
    onSuccess: (review) => queries.setQueryData(reviewKey(accountId, decisionId), review),
    onError: () => queries.invalidateQueries({ queryKey: reviewKey(accountId, decisionId) }),
  });
}

export function useAppealAidReview(
  decisionId: string,
): UseMutationResult<AidReview, Error, string> {
  const { accountId, client } = useAidAccount();
  const queries = useQueryClient();
  return useMutation<AidReview, Error, string>({
    mutationFn: (statement) => client().appealReview(decisionId, statement || undefined),
    onSuccess: (review) => queries.setQueryData(reviewKey(accountId, decisionId), review),
    onError: () => queries.invalidateQueries({ queryKey: reviewKey(accountId, decisionId) }),
  });
}
