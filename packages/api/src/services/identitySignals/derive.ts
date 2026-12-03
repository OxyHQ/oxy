/**
 * What Oxy knows about an account that CrowdSource's identity signal states
 * (`docs/reputation/identity-signals.md`). Derived from the current rows on
 * every call and never stored, so it cannot go stale. Nothing here logs.
 */

import { createHash } from 'node:crypto';
import { ageInYears } from '@oxy.so/contracts';
import { eq } from 'drizzle-orm';
import { eeaRegionOf, type Region } from '../../config/eeaResidency';
import { getDb } from '../../config/postgres';
import { creditPackCheckoutIntents } from '../../db/schema/creditPackCheckoutIntents';
import { postalAddresses } from '../../db/schema/postalAddresses';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import { federatedUserIdOf, listLinkedAccounts } from '../linkedAccounts/linkedAccounts.service';

/** CrowdSource scores nobody under this age down. */
const NO_DEDUCTIONS_BELOW_AGE_YEARS = 14;
/** The most linked ids one signal may carry (CrowdSource's contract). */
export const MAX_LINKED_USER_IDS = 50;
/** How soon an account with a link not yet in the registry is derived again. */
const UNRESOLVED_LINK_RECHECK_MS = 24 * 60 * 60 * 1000;

/**
 * `outside` the EEA is KNOWN; `inside` means a stored country is in it; anything
 * else is `unknown`.
 */
export type Residency = 'inside' | 'outside' | 'unknown';

/**
 * Whether the account is KNOWN to live outside the EEA.
 *
 * Only a statement about where the person lives or pays from can establish it:
 * the billing country of a paid order, their default postal address, a "home"
 * place on their profile. Every other country Oxy holds for them can only take
 * it away: one stored value inside the EEA, or one that cannot be classified,
 * and the account is not reported outside. No statement at all is not outside
 * either. Phone numbers, languages and time zones are not residency and are
 * not read.
 */
export async function residencyOf(userId: string): Promise<Residency> {
  const db = getDb();
  const [orders, addresses, places] = await Promise.all([
    db
      .select({
        country: creditPackCheckoutIntents.declaredCountry,
        state: creditPackCheckoutIntents.state,
      })
      .from(creditPackCheckoutIntents)
      .where(eq(creditPackCheckoutIntents.accountId, userId)),
    db
      .select({ country: postalAddresses.country, isDefault: postalAddresses.isDefault })
      .from(postalAddresses)
      .where(eq(postalAddresses.userId, userId)),
    db
      .select({
        code: userLocations.countryCode,
        name: userLocations.country,
        type: userLocations.type,
      })
      .from(userLocations)
      .where(eq(userLocations.userId, userId)),
  ]);
  const stored: { region: Region | null; isResidency: boolean }[] = [
    ...orders.map((order) => ({
      region: eeaRegionOf(order.country),
      isResidency: order.state === 'fulfilled',
    })),
    ...addresses.map((address) => ({
      region: eeaRegionOf(address.country),
      isResidency: address.isDefault,
    })),
    ...places.map((place) => ({
      region: eeaRegionOf(place.code, place.name),
      isResidency: place.type === 'home',
    })),
  ];
  if (stored.some(({ region }) => region === 'inside')) return 'inside';
  const outside =
    stored.every(({ region }) => region !== 'unknown') &&
    stored.some(({ region, isResidency }) => isResidency && region === 'outside');
  return outside ? 'outside' : 'unknown';
}

/** A complete signal about an account outside the EEA, or the taking back of one. */
export type IdentitySignal =
  | { outsideEea: true; underFourteen?: boolean; linkedUserIds: string[] }
  | { outsideEea: false };

export interface DerivedIdentitySignals {
  /** `null` for an account that is nobody's own live account. */
  residency: Residency | null;
  /** `null` when the account is not known to live outside the EEA. */
  outside: Extract<IdentitySignal, { outsideEea: true }> | null;
  /** When the same rows would derive something else, with no write to announce it. */
  recheckAt: Date | null;
}

function notOutside(residency: Residency | null): DerivedIdentitySignals {
  return { residency, outside: null, recheckAt: null };
}

/** The instant `ageInYears` first answers 14 for this date of birth. */
function fourteenthBirthday(dateOfBirth: string): Date {
  const [year, month, day] = dateOfBirth.split('-').map(Number);
  return new Date(Date.UTC(year + NO_DEDUCTIONS_BELOW_AGE_YEARS, month - 1, day));
}

/**
 * The linked ids of a person: the federated accounts Oxy holds for the external
 * accounts they have proven are theirs. A registry failure throws, because a
 * signal REPLACES the whole set and a partial one would remove links.
 */
async function linkedUserIdsOf(userId: string): Promise<{ ids: string[]; unresolved: boolean }> {
  const links = await listLinkedAccounts(userId);
  const resolved = await Promise.all(links.map(federatedUserIdOf));
  const ids = new Set(resolved.filter((id): id is string => id !== null && id !== userId));
  return {
    ids: [...ids].sort().slice(0, MAX_LINKED_USER_IDS),
    unresolved: resolved.includes(null),
  };
}

export async function deriveIdentitySignals(
  userId: string,
  now: Date = new Date(),
): Promise<DerivedIdentitySignals> {
  const [account] = await getDb()
    .select({
      kind: users.kind,
      type: users.type,
      status: users.accountStatus,
      dateOfBirth: users.dateOfBirth,
    })
    .from(users)
    .where(eq(users.id, userId));
  // Only a person's own live account has a residency to report.
  if (account?.kind !== 'personal' || account.type !== 'local' || account.status !== 'active')
    return notOutside(null);
  const residency = await residencyOf(userId);
  if (residency !== 'outside') return notOutside(residency);

  const links = await linkedUserIdsOf(userId);
  // No date of birth: the field is omitted, because neither answer is known.
  const underFourteen = account.dateOfBirth
    ? ageInYears(account.dateOfBirth, now) < NO_DEDUCTIONS_BELOW_AGE_YEARS
    : undefined;
  const rechecks = [
    ...(underFourteen && account.dateOfBirth ? [fourteenthBirthday(account.dateOfBirth)] : []),
    ...(links.unresolved ? [new Date(now.getTime() + UNRESOLVED_LINK_RECHECK_MS)] : []),
  ];
  return {
    residency,
    outside: {
      outsideEea: true,
      ...(underFourteen === undefined ? {} : { underFourteen }),
      linkedUserIds: links.ids,
    },
    recheckAt: rechecks.sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
  };
}

/** What identifies a signal CrowdSource already has. Key order is fixed above. */
export function identitySignalDigest(signal: IdentitySignal): string {
  return createHash('sha256').update(JSON.stringify(signal)).digest('hex');
}
