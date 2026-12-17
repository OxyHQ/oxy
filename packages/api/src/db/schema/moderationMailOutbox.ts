/**
 * `moderation_mail_outbox` — the emails the legal moderation flows send: a
 * statement of reasons to the person it is about, the acknowledgement and the
 * confirmation of an authority order to the authority, a DMCA notice's missing
 * elements to the claimant.
 *
 * Written in the transaction of the change the email announces, sent by
 * `services/legalModeration/moderationMail.worker.ts` at least once, with
 * backoff, dead-lettered after {@link MODERATION_MAIL_MAX_ATTEMPTS} — the shape
 * of `content_claim_notifications`.
 *
 * ## Addresses
 *
 * A person's address is read from `users` at send time and never copied here
 * (`to_user_id`). An external address (an authority's contact, a claimant who
 * has no account) is SEALED (`utils/secretBox.ts`, context
 * `moderation-mail|<id>`) in `to_address_ciphertext`; exactly one of the two is
 * set (CHECK). The body is rendered when the row is written, so the text a
 * person was sent is the text on record.
 *
 * ## Retention
 *
 * A sent or dead-lettered row is swept ninety days after it was written
 * (`db/expiry.ts`): far past the retry window, long enough for support. The
 * statement itself, which is the legal record, is in `statements_of_reasons`.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, integer, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, inList, timestamptz } from '@oxy.so/db';
import { users } from './users';

/** Why an email is sent. */
export const MODERATION_MAIL_PURPOSES = [
  'statement_of_reasons',
  'statement_event',
  'authority_order_acknowledgement',
  'authority_order_effect',
  'authority_order_rejected',
  'dmca_notice_incomplete',
  'dmca_claimant_update',
  'repeat_infringer_warning',
  'authority_order_user_notice',
  'authority_order_needs_information',
  'authority_order_legal_notice',
] as const;

export type ModerationMailPurpose = (typeof MODERATION_MAIL_PURPOSES)[number];

/** 12 attempts at 1, 2, 4 … minutes capped at 6 h: about a day and a half. */
export const MODERATION_MAIL_MAX_ATTEMPTS = 12;

/** How long a sent or dead-lettered row is kept. */
export const MODERATION_MAIL_RETENTION_SECONDS = 90 * 24 * 60 * 60;

export const moderationMailOutbox = pgTable(
  'moderation_mail_outbox',
  {
    id: generatedId(),
    purpose: text({ enum: MODERATION_MAIL_PURPOSES }).notNull(),
    /** The account told. `CASCADE`: nobody left to tell. */
    toUserId: text().references(() => users.id, { onDelete: 'cascade' }),
    /** An external recipient's address, sealed. */
    toAddressCiphertext: text(),
    subject: text().notNull(),
    bodyText: text().notNull(),
    /** What this email is about, for support: `statement`, `authority_order`, `content_claim`. */
    subjectType: text().notNull(),
    subjectRefId: text().notNull(),
    /** Earliest time it may be sent (a delayed notice). */
    sendAfter: timestamptz().notNull().default(sql`now()`),
    attempts: integer().notNull().default(0),
    /** Earliest time the next try may run, after a failure's backoff (written from the worker's clock). */
    nextAttemptAt: timestamptz().notNull().default(sql`now()`),
    claimedAt: timestamptz(),
    claimedBy: text(),
    sentAt: timestamptz(),
    failedAt: timestamptz(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'moderation_mail_outbox_purpose_check',
      sql`${t.purpose} in (${sql.raw(inList(MODERATION_MAIL_PURPOSES))})`,
    ),
    // One recipient, either an account or a sealed address.
    check(
      'moderation_mail_outbox_recipient_check',
      sql`(${t.toUserId} is not null) <> (${t.toAddressCiphertext} is not null)`,
    ),
    check('moderation_mail_outbox_attempts_check', sql`${t.attempts} >= 0`),
    // The worker's claim: due, unfinished rows in due order.
    index('moderation_mail_outbox_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null and ${t.failedAt} is null`),
    index('moderation_mail_outbox_subject_idx').on(t.subjectType, t.subjectRefId),
    index('moderation_mail_outbox_to_user_idx')
      .on(t.toUserId)
      .where(sql`${t.toUserId} is not null`),
    // The expiry sweep's range predicate (`db/expiry.ts`).
    index('moderation_mail_outbox_created_at_idx').on(t.createdAt),
  ],
);

export type ModerationMailOutboxRow = typeof moderationMailOutbox.$inferSelect;
