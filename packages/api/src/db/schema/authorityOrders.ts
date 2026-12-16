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
import { check, index, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import {
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_NOTICE_MODES,
  AUTHORITY_ORDER_STATES,
} from '@oxy.so/contracts';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { applications } from './applications';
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
] as const;

export const authorityOrders = pgTable(
  'authority_orders',
  {
    id: generatedId(),
    /** `ORD-XXXX-XXXX`, what the authority and Oxy quote. */
    reference: text().notNull(),
    kind: text({ enum: AUTHORITY_ORDER_KINDS }).notNull(),
    /** The registry entry (`config/authorityRegistry.ts`): its id, name and member state, as they were. */
    authorityId: text().notNull(),
    authorityName: text().notNull(),
    memberState: text().notNull(),
    /** The operator who submitted it. `SET NULL`: the order outlives the account. */
    submittedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    /** The operator's verified mailbox, sealed: where the acknowledgement and the confirmation go. */
    contactEmailCiphertext: text().notNull(),
    /** The authority's own reference; `(authority_id, order_reference)` is the order's identity. */
    orderReference: text().notNull(),
    legalBasis: text().notNull(),
    reasons: text().notNull(),
    issuedAt: timestamptz().notNull(),
    receivedAt: timestamptz().notNull(),
    deadlineAt: timestamptz(),
    /** The countries the order covers (ISO codes, `*` for everywhere). */
    territorialScope: text().array().notNull(),
    action: text({ enum: AUTHORITY_ORDER_ACTIONS }).notNull(),
    worldwideJustification: text(),
    userNotice: text({ enum: AUTHORITY_ORDER_NOTICE_MODES }).notNull().default('allowed'),
    notifyAfter: timestamptz(),
    /** Art. 10: the recipient, and what the order asks for. */
    informationSubjectUserId: text().references(() => users.id, { onDelete: 'set null' }),
    informationRequested: text(),
    state: text({ enum: AUTHORITY_ORDER_STATES }).notNull().default('received'),
    rejectedReason: text(),
    appliedAt: timestamptz(),
    confirmedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('authority_orders_reference_key').on(t.reference),
    uniqueIndex('authority_orders_authority_order_key').on(t.authorityId, t.orderReference),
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
      sql`(${t.kind} = 'information') = (${t.informationRequested} is not null)`,
    ),
    check('authority_orders_scope_check', sql`cardinality(${t.territorialScope}) between 1 and 60`),
    // The sweep: orders still being carried out.
    index('authority_orders_open_idx')
      .on(t.updatedAt)
      .where(sql`${t.state} in ('received', 'applying', 'applied')`),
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
