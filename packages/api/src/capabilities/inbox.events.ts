import { normalizedAppEventSchema, type NormalizedAppEvent } from '@oxy.so/contracts';
import type { DatabaseOrTransaction } from '../config/postgres';
import { normalizedAppEventOutbox } from '../db/schema/normalizedAppEventOutbox';

function likelyNeedsResponse(input: {
  senderAddress: string;
  subject: string;
  headers: Record<string, string>;
}): string | null {
  const sender = input.senderAddress.toLowerCase();
  if (/\b(?:no-?reply|do-?not-?reply|notifications?)\b/.test(sender)) return null;
  const autoSubmitted = input.headers['auto-submitted']?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return null;
  if (/^(?:bulk|list|junk)$/i.test(input.headers.precedence ?? '')) return null;
  if (/\b(?:receipt|newsletter|notification|statement)\b/i.test(input.subject)) return null;
  return 'Direct non-automated incoming message';
}

export interface InboxMessageEventInput {
  ownerAccountId: string;
  mailboxId: string;
  messageId: string;
  senderAddress: string;
  subject: string;
  headers: Record<string, string>;
  receivedAt: Date;
  /**
   * The one-line preview Inbox already shows in its list (`buildSnippet`,
   * bounded to 140 characters). Carried so a subscriber can judge importance
   * without reading the message; never the body, never headers.
   */
  snippet: string;
  /** `inbox`, or `spam` when spam scoring filed it in Junk. */
  folder: 'inbox' | 'spam';
}

/** Longest snippet an event carries, whatever the caller passed. */
export const INBOX_EVENT_SNIPPET_MAX = 140;

export function buildInboxMessageEvents(input: InboxMessageEventInput): NormalizedAppEvent[] {
  const resource = {
    appId: 'inbox',
    effectiveAccountId: input.ownerAccountId,
    resourceType: 'mailbox',
    resourceId: input.mailboxId,
  } as const;
  const events: NormalizedAppEvent[] = [
    {
      eventId: `${input.messageId}:new_email`,
      appId: 'inbox',
      accountId: input.ownerAccountId,
      resource,
      type: 'new_email',
      occurredAt: input.receivedAt.toISOString(),
      data: {
        messageId: input.messageId,
        mailboxId: input.mailboxId,
        from: input.senderAddress,
        subject: input.subject,
        snippet: input.snippet.slice(0, INBOX_EVENT_SNIPPET_MAX),
        folder: input.folder,
      },
    },
  ];
  const reason = input.folder === 'spam' ? null : likelyNeedsResponse(input);
  if (reason) {
    events.push({
      eventId: `${input.messageId}:email_needs_reply`,
      appId: 'inbox',
      accountId: input.ownerAccountId,
      resource,
      type: 'email_needs_reply',
      occurredAt: input.receivedAt.toISOString(),
      data: { messageId: input.messageId, mailboxId: input.mailboxId, reason },
    });
  }
  return events.map((event) => normalizedAppEventSchema.parse(event));
}

/**
 * A non-spam message to a support address, to be handed to Gemies as a customer
 * ticket. Internal to Oxy's outbox: it never reaches `/webhooks/oxy` and is not in
 * the Inbox capability catalogue. It names the stored message and carries none
 * of it; `services/supportEmailForward.ts` reads the message at delivery.
 */
export const SUPPORT_EMAIL_EVENT_TYPE = 'support_email';

export interface SupportEmailEventInput {
  ownerAccountId: string;
  mailboxId: string;
  /** The stored row's id, not its RFC Message-ID. */
  messageId: string;
  /** The support address it was sent to, without a plus-tag. */
  supportAddress: string;
  receivedAt: Date;
}

export function buildSupportEmailEvent(input: SupportEmailEventInput): NormalizedAppEvent {
  return normalizedAppEventSchema.parse({
    eventId: `${input.messageId}:${SUPPORT_EMAIL_EVENT_TYPE}`,
    appId: 'inbox',
    accountId: input.ownerAccountId,
    resource: {
      appId: 'inbox',
      effectiveAccountId: input.ownerAccountId,
      resourceType: 'mailbox',
      resourceId: input.mailboxId,
    },
    type: SUPPORT_EMAIL_EVENT_TYPE,
    occurredAt: input.receivedAt.toISOString(),
    data: { messageId: input.messageId, to: input.supportAddress },
  });
}

/** Queue the forward of one stored message. Queuing it again is a no-op. */
export async function enqueueSupportEmailEvent(
  db: DatabaseOrTransaction,
  input: SupportEmailEventInput,
): Promise<void> {
  const event = buildSupportEmailEvent(input);
  await db
    .insert(normalizedAppEventOutbox)
    .values({ eventId: event.eventId, appId: event.appId, event })
    .onConflictDoNothing({ target: normalizedAppEventOutbox.eventId });
}

/** Insert both Inbox events on the transaction that stores the message. */
export async function enqueueInboxMessageEvents(
  db: DatabaseOrTransaction,
  input: InboxMessageEventInput,
): Promise<void> {
  const events = buildInboxMessageEvents(input);
  await db
    .insert(normalizedAppEventOutbox)
    .values(events.map((event) => ({ eventId: event.eventId, appId: event.appId, event })))
    .onConflictDoNothing({ target: normalizedAppEventOutbox.eventId });
}
