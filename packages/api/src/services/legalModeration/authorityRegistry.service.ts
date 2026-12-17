/**
 * The `authorities` table: seeding it from the Commission's list, and reading it for the order
 * intake (docs/moderation/legal-flows-design.md §2.1).
 */

import { isNotNull } from '@oxy.so/db/drizzle';
import type { AuthorityOrderKind } from '@oxy.so/contracts';
import type { AuthorityEntry } from '../../config/authorityRegistry';
import {
  AUTHORITY_SEED,
  AUTHORITY_SEED_FETCHED_AT,
  AUTHORITY_SEED_SOURCE_URL,
} from '../../config/authoritySeed';
import { getDb, type DatabaseOrTransaction } from '../../config/postgres';
import { type AuthorityRow, authorities } from '../../db/schema';
import { logger } from '../../utils/logger';

export function authorityEntryOf(row: AuthorityRow): AuthorityEntry {
  // The Commission's list is the evidence for a coordinator's own domain: only the seeded rows carry its URL.
  const commissionListed = row.kind === 'dsc' && row.sourceUrl === AUTHORITY_SEED_SOURCE_URL;
  return {
    id: row.id,
    name: row.name,
    memberState: row.country,
    kind: row.kind,
    contactUrl: row.contactUrl,
    callbackConfirmedAt: row.callbackConfirmedAt,
    emailDomains: row.allowedEmailDomains,
    websiteDomain: row.websiteDomain,
    commissionListed,
    // For a seeded coordinator the allowed domains ARE the listed hosts (the boot upsert rewrites them every start).
    listedHosts: commissionListed ? row.allowedEmailDomains : undefined,
    orderKinds: row.orderKinds as AuthorityOrderKind[],
  };
}

/**
 * Upsert the Commission's coordinators. Idempotent: running it again changes nothing, and running it
 * after the seed data changed brings the rows to it. It never touches what the callback recorded or
 * an authority that is not in the seed.
 */
export async function seedAuthorityRegistry(
  db: DatabaseOrTransaction = getDb(),
): Promise<{ upserted: number }> {
  for (const entry of AUTHORITY_SEED) {
    const values = {
      id: entry.id,
      country: entry.country,
      name: entry.name,
      englishName: entry.englishName,
      contactUrl: entry.contactUrl,
      websiteDomain: entry.websiteDomain,
      allowedEmailDomains: [...entry.allowedEmailDomains],
      kind: entry.kind,
      orderKinds: [...entry.orderKinds],
      status: 'registered' as const,
      sourceUrl: AUTHORITY_SEED_SOURCE_URL,
      sourceFetchedAt: AUTHORITY_SEED_FETCHED_AT,
    };
    await db
      .insert(authorities)
      .values(values)
      .onConflictDoUpdate({
        target: authorities.id,
        set: {
          country: values.country,
          name: values.name,
          englishName: values.englishName,
          contactUrl: values.contactUrl,
          websiteDomain: values.websiteDomain,
          allowedEmailDomains: values.allowedEmailDomains,
          kind: values.kind,
          orderKinds: values.orderKinds,
          status: values.status,
          sourceUrl: values.sourceUrl,
          sourceFetchedAt: values.sourceFetchedAt,
          updatedAt: new Date(),
        },
      });
  }
  logger.info('[Authorities] Registry seeded', { entries: AUTHORITY_SEED.length });
  return { upserted: AUTHORITY_SEED.length };
}

/** Every registered authority. */
export async function loadAuthorityRegistry(
  db: DatabaseOrTransaction = getDb(),
): Promise<AuthorityEntry[]> {
  return (await db.select().from(authorities)).map(authorityEntryOf);
}

/**
 * The authorities that may send an order NOW: those a callback through their published contact
 * was recorded for. A seeded coordinator is not one until then.
 */
export async function loadIntakeRegistry(
  db: DatabaseOrTransaction = getDb(),
): Promise<AuthorityEntry[]> {
  return (
    await db.select().from(authorities).where(isNotNull(authorities.callbackConfirmedAt))
  ).map(authorityEntryOf);
}
