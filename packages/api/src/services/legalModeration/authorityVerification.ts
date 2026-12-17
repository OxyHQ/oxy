/**
 * Who sent an authority order, and whether it may be acted on
 * (docs/moderation/legal-flows-design.md §2.4).
 *
 * An order is applied with nobody reviewing it, so its sender is established by AUTOMATED checks and
 * one callback record, never by a person reading a queue:
 *
 *  1. **The mailbox.** The sender's verified mailbox is on an OFFICIAL government domain AND on one
 *     of the authority's own allowed domains (`authorities.allowed_email_domains`). Official means a
 *     suffix of {@link OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES}, or a listed official site of a Digital
 *     Services Coordinator on the Commission's list, that exact domain or a subdomain of it, nothing
 *     wider (see {@link senderDomainIsOfficial}; the registry row's `source_url` is the evidence).
 *  2. **Or an eIDAS qualified signature** on the order. Nothing validates one today (no library in
 *     the repo checks a qualified signature against the EU trusted lists, and no paid service is
 *     used), so {@link validateEidasSignature} never answers valid and no order is ever marked so.
 *  3. **And the callback.** Someone called the authority back through the contact it PUBLISHES
 *     (`authorities.contact_url`) and it confirmed the order, recorded by a first-party service
 *     (`POST /authority-orders/internal/:id/callback`). The contact is never the order's: a request
 *     naming one is refused, and the record can only say its source is the registry.
 *
 * `verified` = (1 or 2) and 3. Anything less leaves the order `pending_verification`: nothing is
 * applied, nobody is told, the sender is acknowledged and legal@oxy.so is mailed.
 */

import type { AuthorityVerificationStatus } from '@oxy.so/contracts';
import { type AuthorityEntry, emailDomainOf } from '../../config/authorityRegistry';

/**
 * Mailbox domains that are official government domains by their suffix. A reviewed constant, not
 * configuration. `gouv.*` and `gov.*` are matched as a family: the label before a country code.
 */
export const OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES: readonly string[] = [
  'gob.es',
  'gouv.fr',
  'gov',
  'gov.uk',
  'europa.eu',
  'bund.de',
  'gv.at',
  'overheid.nl',
  'rijksoverheid.nl',
  'belgium.be',
  'fgov.be',
  'gouvernement.lu',
  'public.lu',
  'regeringen.se',
];

const GOV_FAMILY = /(?:^|\.)(?:gouv|gov)\.[a-z]{2,}$/;

/** Whether `domain` is an official government domain by its suffix. */
export function isOfficialGovernmentDomain(domain: string): boolean {
  const lower = domain.trim().toLowerCase();
  if (!lower) return false;
  if (
    OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES.some(
      (suffix) => lower === suffix || lower.endsWith(`.${suffix}`),
    )
  ) {
    return true;
  }
  return GOV_FAMILY.test(lower);
}

/** Whether `domain` is `allowed` or a subdomain of it. */
function underDomain(domain: string, allowed: string): boolean {
  const wanted = allowed.toLowerCase();
  return domain === wanted || domain.endsWith(`.${wanted}`);
}

/** Whether `domain` is one of the authority's own allowed domains (or under one). */
export function domainMatchesAuthority(domain: string, authority: AuthorityEntry): boolean {
  return authority.emailDomains.some((allowed) => underDomain(domain, allowed));
}

/**
 * Whether a sender's domain counts as official for this authority: a government suffix, or the own domain of
 * a Digital Services Coordinator on the Commission's list.
 *
 * The own-domain rule is Legal's (Legan) and deliberately narrow: the sender's domain must EQUAL one of the
 * coordinator's listed official sites (`listedHosts`: the hosts the Commission's page,
 * https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs, lists for it, without a leading `www.`; Belgium
 * lists two, `ibpt.be` and `bipt.be`) or be a SUBDOMAIN of one.
 * No parent domain (`bund.de` for `dsc.bund.de`), no registrable-domain widening, no edit distance or
 * other fuzzy match, and no other domain the coordinator might use. Whatever else a sender is stays
 * `pending_verification`.
 */
export function senderDomainIsOfficial(domain: string, authority: AuthorityEntry | null): boolean {
  if (isOfficialGovernmentDomain(domain)) return true;
  if (authority === null || authority.kind !== 'dsc' || authority.commissionListed !== true) {
    return false;
  }
  return (authority.listedHosts ?? []).some((host) => underDomain(domain, host));
}

/**
 * Validate an eIDAS qualified electronic signature on an order. NOT IMPLEMENTED: validating one needs
 * the EU trusted lists and a signature library the repo does not have, and a paid service is out of
 * bounds. It therefore answers `valid: false`, so the model never records what was not validated.
 */
export function validateEidasSignature(_evidence: unknown): {
  valid: false;
  reason: 'no_validator';
} {
  return { valid: false, reason: 'no_validator' };
}

export interface VerificationInput {
  senderEmail: string | null;
  /** The registered authority the sender's mailbox belongs to, or null (an unknown sender). */
  authority: AuthorityEntry | null;
  eidasSignatureValid: boolean;
  /** When a callback through the published contact was recorded for this order or its authority. */
  callbackConfirmedAt: Date | null;
}

export interface VerificationOutcome {
  senderDomain: string;
  senderDomainOfficial: boolean;
  senderDomainMatchesAuthority: boolean;
  status: AuthorityVerificationStatus;
  /** The order may be acted on (if it is complete). */
  verified: boolean;
}

/** The pure decision: what the checks say about a sender. */
export function evaluateVerification(input: VerificationInput): VerificationOutcome {
  const senderDomain = input.senderEmail ? (emailDomainOf(input.senderEmail) ?? '') : '';
  const matches =
    input.authority !== null &&
    senderDomain !== '' &&
    domainMatchesAuthority(senderDomain, input.authority);
  const official = senderDomain !== '' && senderDomainIsOfficial(senderDomain, input.authority);
  const identityEstablished = (official && matches) || input.eidasSignatureValid;
  const callback = input.callbackConfirmedAt !== null && input.authority !== null;

  let status: AuthorityVerificationStatus = 'unverified';
  if (identityEstablished && callback) status = 'verified';
  else if (callback) status = 'callback_confirmed';
  else if (input.eidasSignatureValid) status = 'eidas_signature_valid';
  else if (official && matches) status = 'email_domain_matched';

  return {
    senderDomain,
    senderDomainOfficial: official,
    senderDomainMatchesAuthority: matches,
    status,
    verified: status === 'verified',
  };
}
