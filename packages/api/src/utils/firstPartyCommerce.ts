/**
 * What an Oxy application may do on Peable AS ITSELF (ADR 0076, Peable ADR 0027 D3).
 *
 * Every first-party product sells on one Peable merchant, "Oxy". An application
 * that sells declares `commerce: { merchant: 'oxy', app: '<scope>' }` in its
 * first-party registry entry (`scripts/seedOxyApplicationsSpecs.ts`): it works on
 * that merchant inside its own app scope (its products, prices, credit types,
 * webhook endpoint and events). Peable reads the declaration through Oxy
 * introspection, from the verified caller, never from a header; it mints no key.
 * What the application does FOR A PERSON on Peable is an `actsForPeople` entry
 * naming Peable (ADR 0066), not this.
 *
 * Data only: no database, no env access. The registry is code, so what an
 * application may sell is reviewed in the diff that changes it.
 */

/** The one Peable merchant Oxy's own products sell on. */
export const OXY_COMMERCE_MERCHANT = 'oxy';

export type CommerceMerchant = typeof OXY_COMMERCE_MERCHANT;

/** An app scope: a lowercase slug, 2 to 32 characters, starting with a letter. */
export const COMMERCE_APP_SCOPE_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

/** One application's place on the Oxy merchant. */
export interface FirstPartyCommerce {
  /** Always the Oxy merchant; a third party has its own merchant and no declaration. */
  readonly merchant: CommerceMerchant;
  /** The app scope Peable confines the application to (`gemies`, `mention`, `oxy_one`). */
  readonly app: string;
}

/** The registry entry fields this module reads; kept structural so it never imports the registry. */
export interface CommerceDeclaringApplication {
  readonly id?: string;
  readonly name: string;
  readonly type: string;
  readonly commerce?: FirstPartyCommerce;
}

/**
 * Every reason the registry's `commerce` declarations are invalid, or none.
 * Rules: only a `first_party` application with its exact `id` declares; the
 * merchant is exactly `oxy`; the app scope matches {@link COMMERCE_APP_SCOPE_PATTERN};
 * no two applications share an app scope.
 */
export function commerceDeclarationProblems(
  applications: readonly CommerceDeclaringApplication[],
): string[] {
  const problems: string[] = [];
  const scopeOwners = new Map<string, string>();
  for (const application of applications) {
    const commerce = application.commerce;
    if (commerce === undefined) continue;
    const label = `"${application.name}"`;
    if (application.type !== 'first_party') {
      problems.push(
        `${label} is ${application.type}: only a first_party application declares commerce`,
      );
    }
    if (application.id === undefined) {
      problems.push(`${label} has no exact id: only an entry with its exact id declares commerce`);
    }
    if (commerce.merchant !== OXY_COMMERCE_MERCHANT) {
      problems.push(
        `${label} names the merchant "${String(commerce.merchant)}": the only one is "oxy"`,
      );
    }
    if (typeof commerce.app !== 'string' || !COMMERCE_APP_SCOPE_PATTERN.test(commerce.app)) {
      problems.push(
        `${label} names the app scope "${String(commerce.app)}": not a lowercase slug (${COMMERCE_APP_SCOPE_PATTERN.source})`,
      );
      continue;
    }
    const owner = scopeOwners.get(commerce.app);
    if (owner !== undefined) {
      problems.push(`${label} names the app scope "${commerce.app}", already "${owner}"'s`);
    } else {
      scopeOwners.set(commerce.app, application.name);
    }
  }
  return problems;
}
