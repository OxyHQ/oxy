/**
 * Which accounts may be shown as a trending person (oxy ADR 0068, ADR 0067).
 *
 * A product that surfaces someone because others mention them asks here first.
 * The answer is the eligible subset, never why an account is missing: no age,
 * no band, no privacy setting leaves this function.
 *
 * Eligible is ALL of: a local `personal` account (an organization, a bot or a
 * federated actor is not a person this answers for), discoverable (not archived,
 * not restricted), not a private account, a profile that is shown, accepting
 * mentions, and not a minor. A missing date of birth is NOT a minor: the
 * standard profile applies to an unknown age (ADR 0068, section 4), the same
 * reading `protectionsFor` gives it.
 */
import { and, eq, inArray } from '@oxy.so/db/drizzle';
import { ageBandOf } from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { peopleSearchPredicate } from '../utils/profileQuery';

/** The accounts among `accountIds` that may be shown as a trending person. */
export async function accountsEligibleForTrends(
  accountIds: readonly string[],
  at: Date = new Date(),
): Promise<Set<string>> {
  const unique = [...new Set(accountIds)];
  if (unique.length === 0) return new Set();
  const rows = await getDb()
    .select({ id: users.id, dateOfBirth: users.dateOfBirth })
    .from(users)
    .where(
      and(
        inArray(users.id, unique),
        eq(users.kind, 'personal'),
        eq(users.type, 'local'),
        eq(users.privacyProfileVisibility, true),
        eq(users.privacyAllowMentions, true),
        // Not archived, not restricted, and not a private account.
        peopleSearchPredicate(),
      ),
    );
  const eligible = new Set<string>();
  for (const row of rows) {
    if (row.dateOfBirth && ageBandOf(row.dateOfBirth, at) !== 'adult') continue;
    eligible.add(row.id);
  }
  return eligible;
}
