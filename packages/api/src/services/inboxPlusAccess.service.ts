/**
 * Inbox Plus, read from Oxy's product-access ledger (ADR 0033).
 *
 * Oxy One's Pro, Max and Ultra personal plans grant the `inbox:plus`
 * capability (`@oxy.so/contracts`, products/one.ts). The ledger is the source
 * of truth; this module only asks it. Rules:
 *
 *  - Fail closed. Any failure — an unregistered `inbox` product, a refused
 *    read, an attribution mismatch — is "no Plus". A paid capability is never
 *    granted on an error or a guess.
 *  - A grant is cached briefly per account, in this process only, so the hot
 *    paths (every send, every attachment) cost one ledger read per window. A
 *    refund or revocation therefore bites within {@link INBOX_PLUS_CACHE_MS}.
 *    A clean "no" is never cached, so a purchase takes effect on the next
 *    request. A failed read is cached as "no" for the same window, so an
 *    outage of the ledger is not amplified into a read per request.
 *  - Nothing the client sends participates. The account id comes from the
 *    authenticated session on the server.
 */
import { logger } from '../utils/logger';
import { ApiError } from '../utils/error';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';

export const INBOX_PRODUCT_ID = 'inbox';
export const INBOX_PLUS_CAPABILITY = 'plus';
export const INBOX_PLUS_CACHE_MS = 30_000;
const CACHE_MAX_ENTRIES = 10_000;

type Entry = { granted: boolean; expiresAt: number };
const cache = new Map<string, Entry>();

export function clearInboxPlusCache(): void {
  cache.clear();
}

async function readLedger(accountId: string): Promise<boolean> {
  const { access } = await readSubjectProductGrantSnapshot(accountId, INBOX_PRODUCT_ID);
  if (access.subjectAccountId !== accountId || access.productId !== INBOX_PRODUCT_ID) {
    throw new Error('Inbox Plus entitlement attribution differs');
  }
  return access.capabilities.some(
    ({ key, grantIds }) => key === INBOX_PLUS_CAPABILITY && grantIds.length > 0,
  );
}

/** Whether the ledger currently grants `accountId` Inbox Plus. Never throws. */
export async function hasInboxPlus(accountId: string): Promise<boolean> {
  const now = Date.now();
  const hit = cache.get(accountId);
  if (hit && hit.expiresAt > now) return hit.granted;

  let granted = false;
  try {
    granted = await readLedger(accountId);
    if (!granted) {
      cache.delete(accountId);
      return false;
    }
  } catch (error) {
    // An unconfigured product is the expected state until `inbox` is
    // registered in the ledger; it is not worth a warning per request.
    const context = {
      accountId,
      error: error instanceof Error ? error.message : String(error),
    };
    const message = 'Inbox Plus ledger read failed; treating the account as not entitled';
    if (error instanceof ApiError && error.code === 'PRODUCT_ACCESS_NOT_CONFIGURED')
      logger.debug(message, context);
    else logger.warn(message, context);
  }
  if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  cache.set(accountId, { granted, expiresAt: now + INBOX_PLUS_CACHE_MS });
  return granted;
}
