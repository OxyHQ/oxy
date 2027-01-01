/**
 * The signed-in account's advance notice of a Terms & Privacy Policy change, an
 * answer (`data/answer.ts`) keyed by the account and session it was read for.
 */
import type { OxyServices } from '@oxy.so/core';
import { answerSource } from './answer';
import { sdkRead } from './readOptions';

export const termsNoticeState = answerSource('oxy.terms-notice', {
  ...sdkRead,
  key: (_oxy: OxyServices, accountId: string, sessionId: string) => `${accountId}:${sessionId}`,
  load: (_request, oxy, _accountId, _sessionId) => oxy.termsNotice.get(),
  // Long enough that moving between screens costs nothing; short enough that a
  // notice closed in another app goes away here too.
  stale: 5 * 60_000,
});
