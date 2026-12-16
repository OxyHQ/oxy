/**
 * An authority as the order intake reads it, and how a mailbox is matched to one
 * (docs/moderation/legal-flows-design.md §2.1).
 *
 * The authorities themselves are rows of `authorities`: the European Commission's Digital Services
 * Coordinators, seeded by `config/authoritySeed.ts` (an idempotent upsert at boot), and any
 * authority registered after a verification. Orders are applied with nobody reviewing them, so WHO
 * MAY SEND ONE is the control: an order is accepted only from an Oxy account whose verified mailbox
 * is on one of an authority's `emailDomains`, and only once a callback through the authority's
 * PUBLISHED contact was recorded. There is no key, token or secret to issue, lose or rotate — the
 * officer signs in with their official mailbox like anyone (an Oxy account's email is only ever
 * set by proving it: the sign-up code, `accountEmailChange.service.ts`).
 */

import type { AuthorityKind, AuthorityOrderKind } from '@oxy.so/contracts';

export interface AuthorityEntry {
  /** A stable id, e.g. `dsc-es`; it is part of an order's identity. */
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 of the member state the authority belongs to. */
  memberState: string;
  kind: AuthorityKind;
  /** The published page a callback goes through (never a contact taken from an order). */
  contactUrl?: string;
  /** When a callback through it was recorded; null until then. */
  callbackConfirmedAt?: Date | null;
  /** Mailbox domains an operator of this authority signs in with (a subdomain counts). */
  emailDomains: readonly string[];
  /** Which orders it may send. */
  orderKinds: readonly AuthorityOrderKind[];
}

/** The email's domain, lowercased; null for anything that is not an address. */
export function emailDomainOf(email: string): string | null {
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
  registry: readonly AuthorityEntry[],
): AuthorityEntry | null {
  const domain = email ? emailDomainOf(email) : null;
  if (!domain) return null;
  for (const entry of registry) {
    for (const allowed of entry.emailDomains) {
      const wanted = allowed.toLowerCase();
      if (domain === wanted || domain.endsWith(`.${wanted}`)) return entry;
    }
  }
  return null;
}
