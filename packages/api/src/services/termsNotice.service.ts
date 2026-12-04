/**
 * A new account's acceptance of the Terms & Privacy Policy, in
 * `account_terms_notices`. The version is a constant of `@oxy.so/contracts`
 * (never configuration). The notice email to existing accounts is
 * `termsNoticeEmail.service.ts`.
 */

import { OXY_TERMS_VERSION } from '@oxy.so/contracts';
import type { DatabaseOrTransaction } from '../config/postgres';
import { accountTermsNotices } from '../db/schema/accountTermsNotices';

/**
 * A new account accepts the current version as it signs up, in the transaction
 * that creates it: it has nothing to be told.
 */
export async function recordSignupTermsAcceptance(
  db: DatabaseOrTransaction,
  accountId: string,
  now = new Date(),
): Promise<void> {
  await db.insert(accountTermsNotices).values({
    accountId,
    version: OXY_TERMS_VERSION,
    noticedAt: now,
    effectiveAt: now,
    acceptedAt: now,
  });
}
