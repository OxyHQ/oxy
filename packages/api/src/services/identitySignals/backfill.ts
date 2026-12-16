/**
 * Marks the accounts that predate the outbox's triggers. It sends nothing: it
 * derives each candidate and marks those CrowdSource has not heard what is true
 * about, for the API's worker to send and retry. Rerunning marks only what is
 * still owed. The summary is counts; no id or fact leaves this function.
 */

import { and, asc, count, eq, gt, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { creditPackCheckoutIntents } from '../../db/schema/creditPackCheckoutIntents';
import { identitySignalOutbox as outbox } from '../../db/schema/identitySignalOutbox';
import { postalAddresses } from '../../db/schema/postalAddresses';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import { deriveIdentitySignals, identitySignalDigest } from './derive';

const PAGE_SIZE = 200;

export interface IdentitySignalBackfillSummary {
  dryRun: boolean;
  /** Active local personal accounts: `outsideEea + insideEea + unknown + failed`. */
  people: number;
  outsideEea: number;
  /** A stored country is in the EEA: nothing is sent about them. */
  insideEea: number;
  /** No residency known either way: nothing is sent about them. */
  unknown: number;
  underFourteen: number;
  ageUnknown: number;
  withLinkedAccounts: number;
  /** CrowdSource may hold "outside" for them and they no longer are. */
  toTakeBack: number;
  alreadySent: number;
  /** Marked for the worker (what would be, on a dry run). */
  marked: number;
  failed: number;
}

export async function backfillIdentitySignals(options: {
  dryRun: boolean;
  now?: Date;
}): Promise<IdentitySignalBackfillSummary> {
  const db = getDb();
  const now = options.now ?? new Date();
  const summary: IdentitySignalBackfillSummary = {
    dryRun: options.dryRun,
    people: 0,
    outsideEea: 0,
    insideEea: 0,
    unknown: 0,
    underFourteen: 0,
    ageUnknown: 0,
    withLinkedAccounts: 0,
    toTakeBack: 0,
    alreadySent: 0,
    marked: 0,
    failed: 0,
  };
  // Without a stored country nobody can be outside, and nothing was ever sent
  // about an account that has no outbox row.
  const candidate = sql`(
    exists (select 1 from ${postalAddresses} where ${postalAddresses.userId} = ${users.id})
    or exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})
    or exists (select 1 from ${creditPackCheckoutIntents}
      where ${creditPackCheckoutIntents.accountId} = ${users.id})
    or exists (select 1 from ${outbox} where ${outbox.userId} = ${users.id})
  )`;

  const person = and(eq(users.type, 'local'), eq(users.kind, 'personal'));
  const [total] = await db
    .select({ people: count() })
    .from(users)
    .where(and(person, eq(users.accountStatus, 'active')));
  summary.people = total?.people ?? 0;

  let after = '';
  for (;;) {
    const page = await db
      .select({
        id: users.id,
        dateOfBirth: users.dateOfBirth,
        reportedOutside: outbox.reportedOutside,
        sentDigest: outbox.sentDigest,
      })
      .from(users)
      .leftJoin(outbox, eq(outbox.userId, users.id))
      .where(and(gt(users.id, after), person, candidate))
      .orderBy(asc(users.id))
      .limit(PAGE_SIZE);

    for (const account of page) {
      after = account.id;
      try {
        const { outside, residency } = await deriveIdentitySignals(account.id, now);
        if (residency === 'inside') summary.insideEea += 1;
        if (outside) {
          summary.outsideEea += 1;
          if (outside.underFourteen) summary.underFourteen += 1;
          if (!account.dateOfBirth) summary.ageUnknown += 1;
          if (outside.linkedUserIds.length > 0) summary.withLinkedAccounts += 1;
          if (identitySignalDigest(outside) === account.sentDigest) {
            summary.alreadySent += 1;
            continue;
          }
        } else {
          if (!account.reportedOutside) continue;
          summary.toTakeBack += 1;
        }
        if (!options.dryRun) await db.execute(sql`select identity_signals_mark_v1(${account.id})`);
        summary.marked += 1;
      } catch {
        // The error may name the account. The count fails the run, and a rerun
        // picks up exactly what is still owed.
        summary.failed += 1;
      }
    }
    if (page.length < PAGE_SIZE) break;
  }
  // Everybody else, including those with no country stored at all.
  summary.unknown = Math.max(
    0,
    summary.people - summary.outsideEea - summary.insideEea - summary.failed,
  );
  return summary;
}
