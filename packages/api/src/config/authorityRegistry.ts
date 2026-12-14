/**
 * The public authorities that may send Oxy an order under DSA art. 9 or 10
 * (docs/moderation/legal-flows-design.md §2.1).
 *
 * Orders are applied the moment they arrive, with nobody reviewing them, so WHO MAY SEND ONE is
 * the control. An order is accepted only from an Oxy account whose verified mailbox is on one
 * of an entry's `emailDomains`: no key, token or secret to issue, lose or rotate — the
 * officer signs in with their official mailbox like anyone (an Oxy account's email is only
 * ever set by proving it: the sign-up code, `accountEmailChange.service.ts`), and the
 * acknowledgement and the confirmation go to that same mailbox, so they cannot be redirected.
 *
 * Adding an authority is a pull request that Legal reviews: an access-list change, not the
 * review of a case. **Legal supplies the entries** — the Commission's list of Digital Services
 * Coordinators and the courts and agencies each member state designates. Until an entry is
 * added for an authority, its orders are refused with `AUTHORITY_NOT_REGISTERED`.
 */

import type { AuthorityKind, AuthorityOrderKind } from '@oxy.so/contracts';

export interface AuthorityEntry {
  /** A stable id, e.g. `es-cnmc`; it is part of an order's identity. */
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 of the member state the authority belongs to. */
  memberState: string;
  kind: AuthorityKind;
  /** Mailbox domains an operator of this authority signs in with (a subdomain counts). */
  emailDomains: readonly string[];
  /** Which orders it may send. */
  orderKinds: readonly AuthorityOrderKind[];
}

/** Entries are added by Legal's reviewed pull request; none is guessed here. */
export const AUTHORITY_REGISTRY: readonly AuthorityEntry[] = [];

/** The email's domain, lowercased; null for anything that is not an address. */
function domainOf(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return email
    .slice(at + 1)
    .trim()
    .toLowerCase();
}

/** The entry whose domain the mailbox is on (exactly, or as a subdomain of it). */
export function findAuthorityForEmail(
  email: string | null | undefined,
  registry: readonly AuthorityEntry[] = AUTHORITY_REGISTRY,
): AuthorityEntry | null {
  const domain = email ? domainOf(email) : null;
  if (!domain) return null;
  for (const entry of registry) {
    for (const allowed of entry.emailDomains) {
      const wanted = allowed.toLowerCase();
      if (domain === wanted || domain.endsWith(`.${wanted}`)) return entry;
    }
  }
  return null;
}
