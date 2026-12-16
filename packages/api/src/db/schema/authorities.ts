/**
 * `authorities` — the public authorities that may send Oxy an order under DSA art. 9 or 10
 * (docs/moderation/legal-flows-design.md §2.1).
 *
 * Seeded from the European Commission's list of Digital Services Coordinators
 * (`config/authoritySeed.ts`, an idempotent upsert at boot) and extended when an authority Oxy
 * did not know is verified (`authority_orders` in `pending_verification`). A row is who the
 * authority IS to Oxy: its name, its country, the PUBLISHED contact page a callback goes
 * through, and the mailbox domains its operators may sign in with.
 *
 * ## Seeding grants nothing
 *
 * A row is `registered` but an authority may send nothing until a callback through its published
 * contact was recorded (`callback_confirmed_at`): orders are applied with nobody reviewing them,
 * so a mailbox on a listed domain is necessary and never sufficient.
 *
 * `allowed_email_domains` is NOT invented: it is the registrable domain of the authority's own
 * site, plus a reviewed list where the Commission's page names a subdomain or microsite
 * (`config/authoritySeed.ts` names the evidence for each).
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { AUTHORITY_KINDS, AUTHORITY_ORDER_KINDS } from '@oxy.so/contracts';
import { createdAt, inList, timestamptz, updatedAt } from '@oxy.so/db';

export const AUTHORITY_STATUSES = ['registered'] as const;

export const authorities = pgTable(
  'authorities',
  {
    /** A stable slug, e.g. `dsc-es`; part of an order's identity. Not generated: the seed names it. */
    id: text().primaryKey(),
    /** ISO 3166-1 alpha-2 of the member state. */
    country: text().notNull(),
    /** The authority's name in its own language, and in English. */
    name: text().notNull(),
    englishName: text().notNull(),
    /** The page the authority publishes about the service; a callback goes through what it names. */
    contactUrl: text().notNull(),
    /** The host of `contact_url`'s site. */
    websiteDomain: text().notNull(),
    /** Mailbox domains its operators sign in with (a subdomain of one counts). */
    allowedEmailDomains: text().array().notNull(),
    kind: text({ enum: AUTHORITY_KINDS }).notNull(),
    /** Which orders it may send. Art. 10 is off for the seeded coordinators. */
    orderKinds: text().array().notNull(),
    status: text({ enum: AUTHORITY_STATUSES }).notNull().default('registered'),
    /** Where the entry comes from, and when it was read. NULL for an authority registered by hand. */
    sourceUrl: text(),
    sourceFetchedAt: timestamptz(),
    /** When a callback through the published contact was recorded; NULL until then. */
    callbackConfirmedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('authorities_country_check', sql`${t.country} ~ '^[A-Z]{2}$'`),
    check('authorities_kind_check', sql`${t.kind} in (${sql.raw(inList(AUTHORITY_KINDS))})`),
    check('authorities_status_check', sql`${t.status} in (${sql.raw(inList(AUTHORITY_STATUSES))})`),
    check(
      'authorities_domains_check',
      sql`cardinality(${t.allowedEmailDomains}) >= 1 and array_to_string(${t.allowedEmailDomains}, ',') = lower(array_to_string(${t.allowedEmailDomains}, ','))`,
    ),
    check(
      'authorities_order_kinds_check',
      sql`${t.orderKinds} <@ array[${sql.raw(inList(AUTHORITY_ORDER_KINDS))}]::text[]`,
    ),
    index('authorities_country_idx').on(t.country),
  ],
);

export type AuthorityRow = typeof authorities.$inferSelect;
