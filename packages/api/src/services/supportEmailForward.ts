/**
 * What Gemies receives for one email to a support address
 * (`POST /support/inbound-email`): read from the stored message when it is
 * delivered, so the outbox never holds a second copy of a customer's words.
 *
 * `from` is what the header says and proves nothing about who wrote.
 */

import { and, asc, eq, inArray } from '@oxy.so/db/drizzle';
import { z } from 'zod';
import type { NormalizedAppEvent } from '@oxy.so/contracts';
import { emailHtmlToText } from '../capabilities/inbox.emailView';
import { getDb } from '../config/postgres';
import { messageAttachments } from '../db/schema/messageAttachments';
import { messages } from '../db/schema/messages';

/** A failure no retry can change: the outbox dead-letters it on the first attempt. */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDeliveryError';
  }
}

export const SUPPORT_EMAIL_MAX_TEXT = 100_000;
export const SUPPORT_EMAIL_MAX_REFERENCES = 50;
const MAX_SUBJECT = 900;
const MAX_NAME = 200;
const MAX_HEADER = 998;
const MAX_MESSAGE_ID = 998;
const MAX_ATTACHMENTS = 50;
const MAX_FILENAME = 255;
const MAX_CONTENT_TYPE = 200;

interface SupportEmailAddress {
  address: string;
  name: string;
}

export interface SupportInboundEmail {
  eventId: string;
  to: string;
  receivedAt: string;
  message: {
    messageId: string;
    inReplyTo: string | null;
    references: string[];
    from: SupportEmailAddress;
    replyTo: SupportEmailAddress | null;
    subject: string;
    text: string;
    date: string;
    headers: Record<string, string>;
    attachments: { filename: string; contentType: string; size: number }[];
  };
}

const eventDataSchema = z.object({ messageId: z.string().min(1), to: z.string().min(1) });

/** At most `max` UTF-16 units, never ending in half of a surrogate pair. */
function cap(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}

/** The `<id>` of a Message-ID header value, without a comment around it. */
function messageIdToken(value: string): string {
  return /<[^\s<>]+>/.exec(value)?.[0] ?? value.trim().split(/\s/)[0];
}

/**
 * The ids a message answers, without the ones no mail client wrote: Gemies refuses
 * the whole email over one malformed field, and a broken reference is no reason to.
 */
function threadIds(values: string[]): string[] {
  return values.map(messageIdToken).filter((id) => id.length >= 3 && id.length <= MAX_MESSAGE_ID);
}

const replyToSchema = z.string().email().max(254);

/** The root of the thread and its most recent ids: what threading needs when a list is cut. */
function capReferences(references: string[]): string[] {
  return references.length <= SUPPORT_EMAIL_MAX_REFERENCES
    ? references
    : [references[0], ...references.slice(1 - SUPPORT_EMAIL_MAX_REFERENCES)];
}

/**
 * SES replaces the Message-ID of what we send (`relayMessageId.ts`), so a
 * customer's answer names an id only the Sent copy knows. Each one is given back
 * as the id the message was sent under, which is the one Gemies stored.
 */
async function originalMessageIds(userId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ relayMessageId: messages.relayMessageId, messageId: messages.messageId })
    .from(messages)
    .where(and(eq(messages.userId, userId), inArray(messages.relayMessageId, ids)));
  return new Map(
    rows.flatMap((row) => (row.relayMessageId ? [[row.relayMessageId, row.messageId]] : [])),
  );
}

/** A stored header that mailparser had parsed: JSON for a structured one, text otherwise. */
function parsedHeader(value: string | undefined): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const contentTypeSchema = z.object({ value: z.string() });
const returnPathSchema = z.object({ value: z.array(z.object({ address: z.string() })) });
const listSchema = z.object({
  id: z.object({ id: z.string().optional(), name: z.string().optional() }).optional(),
  unsubscribe: z.object({ mail: z.string().optional(), url: z.string().optional() }).optional(),
});

/**
 * The headers that say a message was not written by a person, under their own
 * names. mailparser folds every `List-*` header into one `list` object and parses
 * `Return-Path` and `Content-Type`, so those are put back together here. An
 * empty `Return-Path` (a bounce) is `<>`.
 */
export function automationHeaders(stored: Record<string, string>): Record<string, string> {
  const found: Record<string, string | undefined> = {
    'auto-submitted': stored['auto-submitted'],
    precedence: stored.precedence,
    'x-auto-response-suppress': stored['x-auto-response-suppress'],
  };

  const list = listSchema.safeParse(parsedHeader(stored.list));
  if (list.success) {
    const { id, unsubscribe } = list.data;
    found['list-id'] = id?.id ? `<${id.id}>` : id?.name;
    found['list-unsubscribe'] =
      [
        unsubscribe?.mail && `<mailto:${unsubscribe.mail}>`,
        unsubscribe?.url && `<${unsubscribe.url}>`,
      ]
        .filter(Boolean)
        .join(', ') || undefined;
  }

  const returnPath = returnPathSchema.safeParse(parsedHeader(stored['return-path']));
  if (returnPath.success) found['return-path'] = returnPath.data.value[0]?.address || '<>';

  const contentType = contentTypeSchema.safeParse(parsedHeader(stored['content-type']));
  if (contentType.success) found['content-type'] = contentType.data.value;

  return Object.fromEntries(
    Object.entries(found).flatMap(([name, value]) =>
      value ? [[name, cap(value, MAX_HEADER)]] : [],
    ),
  );
}

/**
 * The payload for one queued support email.
 *
 * Permanent failures: the message was deleted before it was forwarded, or its
 * body is encrypted at rest and cannot be read here. The human mailbox has it
 * (or had it) either way.
 */
export async function buildSupportInboundEmail(
  event: NormalizedAppEvent,
): Promise<SupportInboundEmail> {
  const data = eventDataSchema.safeParse(event.data);
  if (!data.success) throw new PermanentDeliveryError('The support email event names no message');
  const { messageId: rowId, to } = data.data;
  const db = getDb();
  // `text`, `html` and `headers` are protected columns; naming them is the opt-in.
  const [row] = await db
    .select({
      messageId: messages.messageId,
      inReplyTo: messages.inReplyTo,
      references: messages.references,
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      replyToAddress: messages.replyToAddress,
      replyToName: messages.replyToName,
      subject: messages.subject,
      text: messages.text,
      html: messages.html,
      headers: messages.headers,
      encrypted: messages.encrypted,
      date: messages.date,
      receivedAt: messages.receivedAt,
    })
    .from(messages)
    .where(and(eq(messages.id, rowId), eq(messages.userId, event.accountId)))
    .limit(1);
  if (!row) throw new PermanentDeliveryError('The support email is no longer stored');

  const text = row.text?.trim() ? row.text : row.html ? emailHtmlToText(row.html) : '';
  if (row.encrypted && !text) {
    throw new PermanentDeliveryError('The support email is encrypted at rest and cannot be read');
  }

  const attachments = await db
    .select({
      filename: messageAttachments.name,
      contentType: messageAttachments.contentType,
      size: messageAttachments.size,
    })
    .from(messageAttachments)
    .where(eq(messageAttachments.messageId, rowId))
    .orderBy(asc(messageAttachments.ord))
    .limit(MAX_ATTACHMENTS);

  const inReplyTo = threadIds(row.inReplyTo ? [row.inReplyTo] : [])[0] ?? null;
  const references = threadIds(row.references);
  const originals = await originalMessageIds(event.accountId, [
    ...new Set(inReplyTo ? [inReplyTo, ...references] : references),
  ]);
  const replyTo = replyToSchema.safeParse(row.replyToAddress);
  const original = (id: string) => originals.get(id) ?? id;

  return {
    eventId: event.eventId,
    to,
    receivedAt: row.receivedAt.toISOString(),
    message: {
      messageId: messageIdToken(row.messageId),
      inReplyTo: inReplyTo ? original(inReplyTo) : null,
      references: capReferences([...new Set(references.map(original))]),
      from: { address: row.fromAddress, name: cap(row.fromName ?? '', MAX_NAME) },
      replyTo: replyTo.success
        ? { address: replyTo.data, name: cap(row.replyToName ?? '', MAX_NAME) }
        : null,
      subject: cap(row.subject, MAX_SUBJECT),
      text: cap(text, SUPPORT_EMAIL_MAX_TEXT),
      date: row.date.toISOString(),
      headers: automationHeaders(row.headers),
      attachments: attachments.map((attachment) => ({
        filename: cap(attachment.filename, MAX_FILENAME),
        contentType: cap(attachment.contentType, MAX_CONTENT_TYPE),
        size: attachment.size,
      })),
    },
  };
}
