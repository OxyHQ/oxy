import { useState } from 'react';
import { skip } from '@oxy.so/bloom-data';
import type { TermsNotice } from '@oxy.so/contracts';
import { logger } from '@oxy.so/core';
import { useOxy } from '../../context/oxyRuntimeContext';
import { useAnswer } from '../../data/answer';
import { termsNoticeState } from '../../data/termsNotice';

export interface UseTermsNoticeResult {
  /** The account's notice; null while unread, signed out or when it takes none. */
  notice: TermsNotice | null;
  /** Whether there is something to tell the person now. */
  visible: boolean;
  /** Close the notice, recorded for the account on the server. */
  dismiss: () => Promise<void>;
}

/**
 * The signed-in personal account's advance notice of a Terms & Privacy Policy
 * change. `<TermsNoticeBanner />` draws it; use this hook to draw it yourself.
 */
export function useTermsNotice(): UseTermsNoticeResult {
  const { oxyServices, user, canUsePrivateApi, activeSessionId } = useOxy();
  const accountId =
    canUsePrivateApi && activeSessionId && user?.kind === 'personal' ? user.id : null;
  const view = useAnswer(
    termsNoticeState,
    ...(accountId && activeSessionId
      ? ([oxyServices, accountId, activeSessionId] as [typeof oxyServices, string, string])
      : [skip]),
  );
  // Closed here before the server has answered, for this account only.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  // The time the surface was mounted: a render never reads the clock.
  const [now] = useState(() => Date.now());

  const notice = accountId && view.status !== 'error' ? (view.value?.notice ?? null) : null;
  const visible =
    notice !== null &&
    notice.dismissedAt === null &&
    notice.acceptedAt === null &&
    Date.parse(notice.effectiveAt) > now &&
    closedFor !== accountId;

  const dismiss = async () => {
    if (!accountId || !notice) return;
    setClosedFor(accountId);
    try {
      await oxyServices.termsNotice.dismiss(notice.version);
      await view.refresh();
    } catch (error) {
      // Show it again: it is not recorded, and would come back on the next start.
      setClosedFor(null);
      logger.warn('Terms notice dismissal failed', { component: 'useTermsNotice' }, error);
    }
  };

  return { notice, visible, dismiss };
}
