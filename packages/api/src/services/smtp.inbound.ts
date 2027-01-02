/**
 * SMTP Inbound Server
 *
 * Receives incoming email from the internet using the `smtp-server` library.
 * Validates recipients against Oxy users, runs spam checks via Rspamd,
 * parses MIME with `mailparser`, and stores messages through the email service.
 */

import {
  SMTPServer,
  type SMTPServerSession,
  type SMTPServerAddress,
  type SMTPServerDataStream,
} from 'smtp-server';
import { sql } from '@oxy.so/db/drizzle';
import {
  SMTP_INBOUND_CONFIG,
  EMAIL_DOMAIN,
  extractUsername,
  extractAliasTag,
  resolveInboxUsername,
} from '../config/email.config';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { emailService } from './email.service';
import { fallbackMessageId, parseInboundMime } from './inboundMime';
import { spamService } from './spam.service';
import { logger } from '../utils/logger';
import fs from 'fs';

let smtpServer: SMTPServer | null = null;

/**
 * The account a `RCPT TO` address belongs to, or `null` when there is none.
 *
 * Called by {@link handleRcptTo}. It and the handlers below are module
 * functions rather than closures inside `new SMTPServer({...})` so they are
 * reachable without booting a TLS listener — `startSmtpInbound` refuses to run
 * without readable certificates.
 *
 * The match is written `lower(btrim(username)) = lower(btrim($1))`, the
 * EXPRESSION `users_lower_username_key` is built on and the same spelling the
 * Cloudflare-webhook path uses (`routes/emailInbound.ts`). An exact-equality
 * match against a lower-cased address would reject mail to `Nate@oxy.so` for an
 * account stored as `Nate` while the webhook path delivered it — the two
 * inbound routes must agree.
 *
 * Only `id` is selected. `users` is in `db/schema/protectedColumns.ts`, and a
 * bare `select()` here would pull the raw phone, the contact-discovery hashes
 * and the refresh token into an SMTP handler.
 */
export async function findRecipientAccountId(emailAddress: string): Promise<string | null> {
  const username = resolveInboxUsername(emailAddress.toLowerCase());
  if (!username) {
    return null;
  }

  const [account] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
    .limit(1);

  return account?.id ?? null;
}

/**
 * An error `smtp-server` answers with `code`.
 *
 * The library reads the reply code from `err.responseCode` and falls back to
 * its own default (550 at `RCPT TO`, 450 at `DATA`); a code written into the
 * message is sent as text after that default, so `'550 …'` at `DATA` went out
 * as `450 550 …` — a temporary failure the sender retried.
 */
export function smtpError(code: number, text: string): Error & { responseCode: number } {
  return Object.assign(new Error(text), { responseCode: code });
}

/**
 * `RCPT TO`: accept an address that belongs to an Oxy account.
 *
 * An unknown address is refused for good (550); a lookup that failed is
 * temporary (451), so the sender tries again rather than bouncing.
 */
export async function handleRcptTo(
  address: SMTPServerAddress,
  _session: SMTPServerSession,
  callback: (err?: Error | null) => void,
): Promise<void> {
  try {
    const emailAddr = address.address.toLowerCase();

    if (!extractUsername(emailAddr)) {
      return callback(smtpError(550, 'Recipient rejected: not our domain'));
    }

    const accountId = await findRecipientAccountId(emailAddr);
    if (!accountId) {
      return callback(smtpError(550, `Recipient not found: ${emailAddr}`));
    }

    callback();
  } catch (error) {
    logger.error('SMTP RCPT TO error', error instanceof Error ? error : new Error(String(error)));
    callback(smtpError(451, 'Temporary error, try again later'));
  }
}

/**
 * `DATA`: spam-check, parse and store the message for every recipient.
 *
 * Past the server's `size` limit `smtp-server` keeps emitting the bytes and
 * only flags `stream.sizeExceeded`; the stream is drained without buffering
 * the rest and the message refused with 552.
 */
export async function handleData(
  stream: SMTPServerDataStream,
  session: SMTPServerSession,
  callback: (err?: Error | null) => void,
): Promise<void> {
  try {
    // Collect the raw message into a buffer
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      if (stream.sizeExceeded) continue;
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    if (stream.sizeExceeded) {
      return callback(smtpError(552, 'Message exceeds fixed maximum message size'));
    }
    const rawMessage = Buffer.concat(chunks);

    // Spam check
    const spamResult = await spamService.check(rawMessage);
    if (spamService.shouldReject(spamResult.score)) {
      logger.info('Rejected spam message', {
        score: spamResult.score,
        from: session.envelope.mailFrom,
      });
      return callback(smtpError(550, 'Message rejected as spam'));
    }

    // Parse MIME
    const mime = await parseInboundMime(rawMessage);

    // Deliver to each recipient
    const recipients = session.envelope.rcptTo || [];
    for (const rcpt of recipients) {
      const recipientAddr = rcpt.address.toLowerCase();
      const username = resolveInboxUsername(recipientAddr);
      if (!username) continue;

      const aliasTag = extractAliasTag(recipientAddr);

      const mailFrom = session.envelope.mailFrom as { address: string } | false;
      const senderAddress = mime.from?.address || (mailFrom ? mailFrom.address : '');
      await emailService.storeIncomingMessage({
        recipientUsername: username,
        recipientAddress: recipientAddr,
        from: {
          name: mime.from?.name || '',
          address: senderAddress,
        },
        replyTo: mime.replyTo,
        to: mime.to,
        cc: mime.cc,
        subject: mime.subject,
        text: mime.text,
        html: mime.html,
        messageId: mime.messageId || fallbackMessageId(rawMessage),
        inReplyTo: mime.inReplyTo,
        references: mime.references,
        date: mime.date || new Date(),
        headers: mime.headers,
        attachments: mime.attachments,
        spamScore: spamResult.score,
        spamAction: spamResult.action,
        aliasTag: aliasTag ?? undefined,
        rawSize: rawMessage.length,
      });
    }

    callback();
  } catch (error) {
    logger.error(
      'SMTP data processing error',
      error instanceof Error ? error : new Error(String(error)),
    );
    callback(smtpError(451, 'Message processing failed'));
  }
}

/**
 * Create and start the SMTP inbound server.
 */
export function startSmtpInbound(): SMTPServer {
  let tlsOptions:
    | {
        key: Buffer;
        cert: Buffer;
        minVersion: 'TLSv1.2';
        ciphers: string;
        sigalgs: string;
      }
    | undefined;

  if (SMTP_INBOUND_CONFIG.tls.key && SMTP_INBOUND_CONFIG.tls.cert) {
    try {
      tlsOptions = {
        key: fs.readFileSync(SMTP_INBOUND_CONFIG.tls.key),
        cert: fs.readFileSync(SMTP_INBOUND_CONFIG.tls.cert),
        minVersion: 'TLSv1.2' as const,
        ciphers: [
          'ECDHE-ECDSA-AES256-GCM-SHA384',
          'ECDHE-RSA-AES256-GCM-SHA384',
          'ECDHE-ECDSA-AES128-GCM-SHA256',
          'ECDHE-RSA-AES128-GCM-SHA256',
          'DHE-RSA-AES256-GCM-SHA384',
          'DHE-RSA-AES128-GCM-SHA256',
        ].join(':'),
        // Keep STARTTLS on forward-secret TLS 1.2+ suites and SHA-256+ signatures.
        sigalgs: [
          'ecdsa_secp256r1_sha256',
          'ecdsa_secp384r1_sha384',
          'rsa_pss_rsae_sha256',
          'rsa_pss_rsae_sha384',
          'rsa_pss_rsae_sha512',
          'rsa_pkcs1_sha256',
          'rsa_pkcs1_sha384',
          'rsa_pkcs1_sha512',
        ].join(':'),
      };
    } catch (err) {
      logger.error('SMTP TLS certs could not be loaded; refusing to start plaintext SMTP inbound', {
        keyPath: SMTP_INBOUND_CONFIG.tls.key,
        certPath: SMTP_INBOUND_CONFIG.tls.cert,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!tlsOptions) {
    throw new Error(
      'SMTP inbound requires readable SMTP_TLS_KEY and SMTP_TLS_CERT to advertise STARTTLS',
    );
  }

  smtpServer = new SMTPServer({
    name: EMAIL_DOMAIN,
    banner: SMTP_INBOUND_CONFIG.banner,
    size: SMTP_INBOUND_CONFIG.maxMessageSize,
    disabledCommands: ['AUTH'],
    authOptional: true,
    secure: false,
    ...tlsOptions,

    onRcptTo: handleRcptTo,
    onData: handleData,
  });

  smtpServer.on('error', (err: Error) => {
    const code = (err as NodeJS.ErrnoException).code;
    if (
      code === 'ERR_SSL_NO_SUITABLE_SIGNATURE_ALGORITHM' ||
      code === 'ECONNRESET' ||
      err.message?.includes('SSL routines')
    ) {
      logger.warn('SMTP TLS handshake issue', { code, message: err.message });
    } else {
      logger.error('SMTP server error', err);
    }
  });

  smtpServer.listen(SMTP_INBOUND_CONFIG.port, SMTP_INBOUND_CONFIG.host, () => {
    logger.info('SMTP inbound server started', {
      port: SMTP_INBOUND_CONFIG.port,
      host: SMTP_INBOUND_CONFIG.host,
    });
  });

  return smtpServer;
}

/**
 * Gracefully shut down the SMTP server.
 */
export function stopSmtpInbound(): Promise<void> {
  return new Promise((resolve) => {
    if (smtpServer) {
      smtpServer.close(() => {
        logger.info('SMTP inbound server stopped');
        smtpServer = null;
        resolve();
      });
    } else {
      resolve();
    }
  });
}
