/**
 * A support agent's reply, sent to the customer from the support address
 * (`POST /support/email`, called by Gemies).
 *
 * It is ordinary mail of the mailbox that receives that address: accepted into
 * `email_outbox`, filed in its Sent folder, delivered and retried like any
 * message a person writes there (`emailDelivery.service.ts`). So the people who
 * read the mailbox see what was answered, a bounce shows on that copy, and the
 * copy is what maps the id SES gives the message back to Gemies' own when the
 * customer answers (`supportEmailForward.ts`).
 *
 * The sender is never the caller's choice: only a support address, with replies
 * to itself. It is written by a person, so it carries no `Auto-Submitted`.
 */

import { sql } from '@oxy.so/db/drizzle';
import { resolveInboxUsername, supportAddressOf } from '../config/email.config';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import type { SupportEmailBody } from '../schemas/supportEmail.schemas';
import { ServiceUnavailableError, ValidationError } from '../utils/error';
import { escapeHtml } from './accountEmail.mail';
import { acceptOutboundMessage } from './emailDelivery.service';
import { findSendClaim } from './emailOutbox.service';
import { findSuppressed } from './emailSuppression.service';
import { isOutboundRelayConfigured, missingRelayError } from './smtp.outbound';

const DEFAULT_FROM_NAME = 'Oxy Support';

/** The account whose mailbox receives (and so sends) a support address. */
async function supportMailboxOwner(supportAddress: string): Promise<string> {
  const username = resolveInboxUsername(supportAddress);
  const [owner] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
    .limit(1);
  if (!owner) throw new ServiceUnavailableError('The support mailbox is not available');
  return owner.id;
}

/** The reply as html: its paragraphs and line breaks, and nothing else. */
export function supportEmailHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

/**
 * Accept one reply; its delivery follows, with retries. A repeat of the key
 * answers the first acceptance and sends nothing.
 *
 * 422 `details.reason`: `sender_not_allowed`, `recipient_not_allowed` (the
 * support address itself, which would come back as a new ticket),
 * `recipient_suppressed`, `idempotency_key_reused`. 503: no relay is configured,
 * or the support mailbox does not exist.
 */
export async function acceptSupportEmail(input: {
  /** The calling application, from the verified service token. */
  applicationId: string;
  idempotencyKey: string;
  email: SupportEmailBody;
}): Promise<{ replayed: boolean }> {
  if (!isOutboundRelayConfigured()) throw missingRelayError();
  const { email } = input;

  const sender = supportAddressOf(email.from);
  if (sender !== email.from) {
    throw new ValidationError('from must be a support address', { reason: 'sender_not_allowed' });
  }
  if (supportAddressOf(email.to.address)) {
    throw new ValidationError('A support address cannot be answered from itself', {
      reason: 'recipient_not_allowed',
    });
  }

  const userId = await supportMailboxOwner(sender);
  // The mailbox owner's own clients choose keys in the same space.
  const idempotencyKey = `support:${input.applicationId}:${input.idempotencyKey}`;
  const claimed = await findSendClaim(userId, idempotencyKey);
  if (claimed && claimed.messageId !== email.messageId) {
    throw new ValidationError(
      'This Idempotency-Key was already used for a different message. Send this one with a new key.',
      { reason: 'idempotency_key_reused' },
    );
  }
  if (!claimed) {
    // A repeat is answered even if the first send has since bounced: nothing leaves.
    const [suppressed] = await findSuppressed(userId, [email.to.address]);
    if (suppressed) {
      throw new ValidationError('Mail to this address was refused before, so none is sent', {
        reason: 'recipient_suppressed',
        suppression: suppressed.reason,
      });
    }
  }

  const { replayed } = await acceptOutboundMessage({
    userId,
    from: { name: email.fromName || DEFAULT_FROM_NAME, address: sender },
    replyTo: { address: sender },
    to: [email.to],
    subject: email.subject,
    text: email.text,
    html: supportEmailHtml(email.text),
    inReplyTo: email.inReplyTo ?? undefined,
    references: email.references,
    messageId: email.messageId,
    idempotencyKey,
  });
  return { replayed };
}
