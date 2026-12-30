/**
 * Orders from public authorities — DSA art. 9 (against illegal content) and art. 10
 * (information about a recipient). Design: docs/moderation/legal-flows-design.md §2.
 *
 *  - `authority_orders` — the order: who sent it (the registry entry of the operator's
 *    verified mailbox, never a body field), what it says, its legal basis, territory,
 *    deadline, whether the person may be told, and where it stands. Applied by the system
 *    alone; nobody at Oxy reviews it.
 *  - `authority_order_targets` — each piece of content it names and what became of it.
 *  - `authority_order_events` — the append-only log (a trigger refuses an edit).
 *  - `file_geo_restrictions` — an Oxy file restricted in some countries (or everywhere,
 *    `*`), enforced at serving time by the cloud Worker (`workers/cloud`).
 *
 * The authority's contact is its operator's verified mailbox and is SEALED
 * (`utils/secretBox.ts`, context `authority-order|<id>|contact`).
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, check, index, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import {
  AUTHORITY_CALLBACK_CONTACT_SOURCES,
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_NOTICE_MODES,
  AUTHORITY_ORDER_STATES,
  AUTHORITY_VERIFICATION_STATUSES,
} from '@oxy.so/contracts';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { applications } from './applications';
import { authorities } from './authorities';
import { files } from './files';
import { statementsOfReasons } from './statementsOfReasons';
import { users } from './users';

export const AUTHORITY_ORDER_TARGET_RESOLUTIONS = ['file', 'app_resource', 'unresolved'] as const;
export const AUTHORITY_ORDER_EVENT_TYPES = [
  'received',
  'acknowledged',
  'target_resolved',
  'applied',
  'directive_issued',
  'directive_acked',
  'user_notified',
  'user_notice_withheld',
  'user_notice_released',
  'effect_confirmed',
  'information_provided',
  'rejected',
  'failed',
  'pending_verification',
  'verification_updated',
  'callback_confirmed',
  'authority_registered',
  'needs_information',
  'information_supplemented',
  'legal_notified',
] as const;

export const authorityOrders = pgTable(
  'authority_orders',
  {
    id: generatedId(),
    /** `ORD-XXXX-XXXX`, what the authority and Oxy quote. */
    reference: text().notNull(),
    kind: text({ enum: AUTHORITY_ORDER_KINDS }).notNull(),
    /**
     * The registered authority (`authorities`) the sender's mailbox belongs to; NULL while the sender
     * is not one Oxy knows (the order waits, `pending_verification`). `RESTRICT`: an order keeps its authority.
     */
    authorityId: text().references(() => authorities.id, { onDelete: 'restrict' }),
    /** The authority's name and country: the registry's, or — for an unknown sender — what the sender says it is. */
    authorityName: text().notNull(),
    memberState: text().notNull(),
    /** The operator who submitted it. `SET NULL`: the order outlives the account. */
    submittedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    /** The operator's verified mailbox, sealed: where the acknowledgement and the confirmation go. */
    contactEmailCiphertext: text().notNull(),
    /** The authority's own reference; `(authority_id, order_reference)` is the order's identity. */
    orderReference: text().notNull(),
    /** Art. 9(2) / 10(2) elements; NULL while the sender has not stated them (`needs_information`). */
    legalBasis: text(),
    reasons: text(),
    redressInformation: text(),
    /** The `AUTHORITY_ORDER_ELEMENTS` codes still missing; empty once the order is complete. */
    missingElements: text().array().notNull().default(sql`'{}'::text[]`),
    issuedAt: timestamptz(),
    receivedAt: timestamptz().notNull(),
    deadlineAt: timestamptz(),
    /** The countries the order covers (ISO codes, `*` for everywhere). */
    territorialScope: text().array(),
    action: text({ enum: AUTHORITY_ORDER_ACTIONS }).notNull(),
    worldwideJustification: text(),
    userNotice: text({ enum: AUTHORITY_ORDER_NOTICE_MODES }).notNull().default('allowed'),
    notifyAfter: timestamptz(),
    /** Art. 10: the recipient, and what the order asks for. */
    informationSubjectUserId: text().references(() => users.id, { onDelete: 'set null' }),
    informationRequested: text(),
    // ---- who sent it (docs/moderation/legal-flows-design.md §2.4) ---------------------------------
    /** The sender's mailbox domain: what the order is checked against, and how a pending order finds its authority. */
    senderEmailDomain: text().notNull(),
    verificationStatus: text({ enum: AUTHORITY_VERIFICATION_STATUSES })
      .notNull()
      .default('unverified'),
    /** The sender's domain is an official government domain (suffix list in code, or a registered coordinator's own). */
    senderDomainOfficial: boolean().notNull().default(false),
    /** …and is one of the authority's own allowed domains. */
    senderDomainMatchesAuthority: boolean().notNull().default(false),
    /** An eIDAS qualified signature on the order was validated. Nothing sets it today: no validator is wired. */
    eidasSignatureValid: boolean().notNull().default(false),
    eidasEvidenceRef: text(),
    /**
     * The callback: made through the authority's PUBLISHED contact (`callback_contact_url`, copied from
     * the registry), confirmed by the service identified in `callback_confirmed_by`. The contact is
     * never taken from the order: `callback_contact_source` can only be `registry`.
     */
    callbackConfirmedAt: timestamptz(),
    callbackConfirmedBy: text(),
    callbackContactUrl: text(),
    callbackContactSource: text({ enum: AUTHORITY_CALLBACK_CONTACT_SOURCES }),
    callbackNote: text(),
    state: text({ enum: AUTHORITY_ORDER_STATES }).notNull().default('received'),
    rejectedReason: text(),
    appliedAt: timestamptz(),
    confirmedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('authority_orders_reference_key').on(t.reference),
    // The order's identity: the authority's own reference, per authority — or, while the sender is unknown, per mailbox domain.
    uniqueIndex('authority_orders_authority_order_key').on(
      sql`coalesce(${t.authorityId}, 'sender:' || ${t.senderEmailDomain})`,
      t.orderReference,
    ),
    check(
      'authority_orders_kind_check',
      sql`${t.kind} in (${sql.raw(inList(AUTHORITY_ORDER_KINDS))})`,
    ),
    check(
      'authority_orders_state_check',
      sql`${t.state} in (${sql.raw(inList(AUTHORITY_ORDER_STATES))}) and (${t.state} = 'rejected') = (${t.rejectedReason} is not null)`,
    ),
    check(
      'authority_orders_action_check',
      sql`${t.action} in (${sql.raw(inList(AUTHORITY_ORDER_ACTIONS))}) and (${t.action} = 'remove') = (${t.worldwideJustification} is not null)`,
    ),
    check(
      'authority_orders_notice_check',
      sql`${t.userNotice} in (${sql.raw(inList(AUTHORITY_ORDER_NOTICE_MODES))}) and (${t.userNotice} = 'delayed') = (${t.notifyAfter} is not null)`,
    ),
    check(
      'authority_orders_information_check',
      sql`${t.informationRequested} is null or ${t.kind} = 'information'`,
    ),
    check(
      'authority_orders_scope_check',
      sql`${t.territorialScope} is null or cardinality(${t.territorialScope}) between 1 and 60`,
    ),
    check(
      'authority_orders_verification_check',
      sql`${t.verificationStatus} in (${sql.raw(inList(AUTHORITY_VERIFICATION_STATUSES))})`,
    ),
    // The callback goes through the registry's published contact, never one from the order.
    check(
      'authority_orders_callback_check',
      sql`(${t.callbackConfirmedAt} is null) = (${t.callbackContactSource} is null) and (${t.callbackConfirmedAt} is null) = (${t.callbackContactUrl} is null) and (${t.callbackConfirmedAt} is null) = (${t.callbackConfirmedBy} is null) and (${t.callbackConfirmedAt} is null or ${t.authorityId} is not null)`,
    ),
    // An order that is acted on is verified and complete.
    check(
      'authority_orders_applied_check',
      sql`${t.state} not in ('applying', 'applied', 'confirmed') or (${t.verificationStatus} = 'verified' and cardinality(${t.missingElements}) = 0)`,
    ),
    // A pending order finds its authority by the sender's domain.
    index('authority_orders_sender_domain_idx')
      .on(t.senderEmailDomain)
      .where(sql`${t.authorityId} is null`),
    index('authority_orders_authority_id_idx')
      .on(t.authorityId)
      .where(sql`${t.authorityId} is not null`),
    // The sweep: orders still being carried out.
    index('authority_orders_open_idx')
      .on(t.updatedAt)
      .where(sql`${t.state} in ('received', 'applying', 'applied')`),
    // The orders waiting on a verification or on the sender.
    index('authority_orders_waiting_idx')
      .on(t.updatedAt)
      .where(sql`${t.state} in ('pending_verification', 'needs_information')`),
    index('authority_orders_authority_received_idx').on(t.authorityId, t.receivedAt.desc()),
    index('authority_orders_submitted_by_user_id_idx')
      .on(t.submittedByUserId)
      .where(sql`${t.submittedByUserId} is not null`),
    index('authority_orders_information_subject_idx')
      .on(t.informationSubjectUserId)
      .where(sql`${t.informationSubjectUserId} is not null`),
  ],
);

export const authorityOrderTargets = pgTable(
  'authority_order_targets',
  {
    id: generatedId(),
    /** `RESTRICT`: an order with a trail is never deleted. */
    orderId: text()
      .notNull()
      .references(() => authorityOrders.id, { onDelete: 'restrict' }),
    url: text().notNull(),
    resolution: text({ enum: AUTHORITY_ORDER_TARGET_RESOLUTIONS }).notNull(),
    fileId: text().references(() => files.id, { onDelete: 'set null' }),
    applicationId: text().references(() => applications.id, { onDelete: 'set null' }),
    entityType: text(),
    entityId: text(),
    /** The directive that told the application (kept by id: directives are never edited). */
    directiveId: text(),
    /** Who wrote the page, from the application's acknowledgement. */
    authorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    statementId: text().references(() => statementsOfReasons.id, { onDelete: 'restrict' }),
    enforcedAt: timestamptz(),
    /** Why a target was not enforced (an unresolved URL, a page the application did not hold). */
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'authority_order_targets_resolution_check',
      sql`${t.resolution} in (${sql.raw(inList(AUTHORITY_ORDER_TARGET_RESOLUTIONS))}) and (${t.resolution} = 'app_resource') = (${t.entityType} is not null and ${t.entityId} is not null)`,
    ),
    index('authority_order_targets_order_id_idx').on(t.orderId),
    index('authority_order_targets_directive_id_idx')
      .on(t.directiveId)
      .where(sql`${t.directiveId} is not null`),
    index('authority_order_targets_file_id_idx').on(t.fileId).where(sql`${t.fileId} is not null`),
    index('authority_order_targets_application_id_idx')
      .on(t.applicationId)
      .where(sql`${t.applicationId} is not null`),
    index('authority_order_targets_author_user_id_idx')
      .on(t.authorUserId)
      .where(sql`${t.authorUserId} is not null`),
    index('authority_order_targets_statement_id_idx')
      .on(t.statementId)
      .where(sql`${t.statementId} is not null`),
  ],
);

export const authorityOrderEvents = pgTable(
  'authority_order_events',
  {
    id: generatedId(),
    orderId: text()
      .notNull()
      .references(() => authorityOrders.id, { onDelete: 'restrict' }),
    type: text({ enum: AUTHORITY_ORDER_EVENT_TYPES }).notNull(),
    /** The operator, when a person did it; no foreign key — a trail keeps its actor. */
    actorUserId: text(),
    /** Closed facts: target ids, counts, outcomes — never the contact address or the order's text. */
    details: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'authority_order_events_type_check',
      sql`${t.type} in (${sql.raw(inList(AUTHORITY_ORDER_EVENT_TYPES))})`,
    ),
    index('authority_order_events_order_id_idx').on(t.orderId, t.createdAt, t.id),
  ],
);

/** A file restricted in some countries (`countries`), or everywhere (`*`). */
export const fileGeoRestrictions = pgTable(
  'file_geo_restrictions',
  {
    id: generatedId(),
    fileId: text()
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    /**
     * What `countries` means: `block` — not served in those countries (`*`: anywhere), an
     * authority's order; `allow` — served ONLY in those countries, an application limiting its own
     * file (`geo-block` and `geo-allow` on the objects, `fileGeoRestrictions.ts`).
     */
    kind: text().notNull().default('block'),
    countries: text().array().notNull(),
    sourceType: text().notNull(),
    sourceId: text().notNull(),
    /** When the objects last carried the restriction (the Worker reads it from them). */
    appliedAt: timestamptz(),
    liftedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'file_geo_restrictions_countries_check',
      sql`cardinality(${t.countries}) between 1 and 60`,
    ),
    check('file_geo_restrictions_kind_check', sql`${t.kind} in ('block', 'allow')`),
    uniqueIndex('file_geo_restrictions_source_file_key').on(t.sourceType, t.sourceId, t.fileId),
    index('file_geo_restrictions_file_id_active_idx')
      .on(t.fileId)
      .where(sql`${t.liftedAt} is null`),
    index('file_geo_restrictions_unapplied_idx')
      .on(t.createdAt)
      .where(sql`${t.liftedAt} is null and ${t.appliedAt} is null`),
  ],
);

export type AuthorityOrderRow = typeof authorityOrders.$inferSelect;
export type AuthorityOrderTargetRow = typeof authorityOrderTargets.$inferSelect;
export type FileGeoRestrictionRow = typeof fileGeoRestrictions.$inferSelect;
