/**
 * Mail to the support address, from `storeIncomingMessage` to Gemies, against a
 * REAL Postgres and the REAL outbox worker. Only the transport to Gemies, the
 * asset service (S3) and the delivery side effects are faked.
 */

const mockTransportFetch = jest.fn();
const mockCreateServiceClient = jest.fn(() => ({ fetch: mockTransportFetch, dispose: jest.fn() }));
jest.mock('../../capabilities/inbox-service-client', () => ({
  inboxServiceClient: () => ({ createServiceClient: mockCreateServiceClient }),
  requiredInboxServiceClient: () => ({ createServiceClient: mockCreateServiceClient }),
}));
jest.mock('../assetServiceSingleton', () => ({ assetService: {} }));
jest.mock('../senderAvatar.service', () => ({
  getAvatarPathsBatch: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../aiLabeling.service', () => ({
  aiLabelingService: { enqueueClassification: jest.fn().mockReturnValue(true) },
}));
jest.mock('../cardExtraction.service', () => ({
  cardExtractionService: { extractAndUpdate: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../emailPushDelivery.service', () => ({
  sendInboxEmailPush: jest.fn().mockResolvedValue(undefined),
}));
const mockWarn = jest.fn();
jest.mock('../../utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: (...args: unknown[]) => mockWarn(...args),
    error: jest.fn(),
  },
}));

import { randomUUID } from 'node:crypto';
import { and, eq, isNull, like } from '@oxy.so/db/drizzle';
import { buildSupportEmailEvent } from '../../capabilities/inbox.events';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { files } from '../../db/schema/files';
import { messageAttachments } from '../../db/schema/messageAttachments';
import { messages } from '../../db/schema/messages';
import { normalizedAppEventOutbox } from '../../db/schema/normalizedAppEventOutbox';
import { users } from '../../db/schema/users';
import { insertMessageRows } from '../../../test-support/messageRows';
import { emailService } from '../email.service';
import { parseInboundMime } from '../inboundMime';
import { runNormalizedEventOutboxBatch } from '../normalizedAppEventOutbox.worker';
import {
  automationHeaders,
  buildSupportInboundEmail,
  PermanentDeliveryError,
  SUPPORT_EMAIL_MAX_TEXT,
} from '../supportEmailForward';

const unique = () => randomUUID().replace(/-/g, '');
let account: { id: string; username: string };

type Incoming = Parameters<typeof emailService.storeIncomingMessage>[0];

function incoming(overrides: Partial<Incoming> = {}): Incoming {
  return {
    recipientUsername: account.username,
    recipientAddress: 'support@oxy.so',
    from: { name: 'Alice', address: 'alice@example.com' },
    to: [{ address: 'support@oxy.so' }],
    subject: 'I cannot sign in',
    text: 'The private body',
    messageId: `<${unique()}@example.com>`,
    date: new Date('2026-12-30T10:00:00.000Z'),
    headers: {},
    rawSize: 1000,
    ...overrides,
  };
}

async function queued(messageRowId: string) {
  const rows = await getDb()
    .select()
    .from(normalizedAppEventOutbox)
    .where(like(normalizedAppEventOutbox.eventId, `${messageRowId}:%`));
  return new Map(rows.map((row) => [row.event.type, row]));
}

function eventFor(messageRowId: string) {
  return buildSupportEmailEvent({
    ownerAccountId: account.id,
    mailboxId: 'mailbox',
    messageId: messageRowId,
    supportAddress: 'support@oxy.so',
    receivedAt: new Date(),
  });
}

/** Deliver everything due, answering the support endpoint with `status`. */
async function drain(status: number, leaseMs = 0) {
  mockTransportFetch.mockImplementation(async (url: string) =>
    String(url).endsWith('/support/inbound-email')
      ? new Response(null, { status })
      : new Response(null, { status: 202 }),
  );
  return runNormalizedEventOutboxBatch({ ownerId: `w-${unique()}`, batchSize: 500, leaseMs });
}

const supportCalls = () =>
  mockTransportFetch.mock.calls.filter(([url]) => String(url).endsWith('/support/inbound-email'));

beforeAll(async () => {
  await connectPostgres();
  const username = `sup${unique().slice(0, 10)}`;
  const [row] = await getDb()
    .insert(users)
    .values({ username, color: 'teal' })
    .returning({ id: users.id });
  account = { id: row.id, username };
});

beforeEach(async () => {
  jest.clearAllMocks();
  await getDb()
    .delete(normalizedAppEventOutbox)
    .where(isNull(normalizedAppEventOutbox.processedAt));
});

afterAll(async () => {
  await closePostgres();
});

describe('queuing', () => {
  it.each(['support@oxy.so', 'support+billing@oxy.so'])(
    'queues a forward for %s beside the unchanged Inbox events, without the body',
    async (recipientAddress) => {
      const stored = await emailService.storeIncomingMessage(incoming({ recipientAddress }));
      const events = await queued(stored.id);
      expect([...events.keys()].sort()).toEqual([
        'email_needs_reply',
        'new_email',
        'support_email',
      ]);
      const row = events.get('support_email');
      expect(row?.eventId).toBe(`${stored.id}:support_email`);
      expect(row?.event.data).toEqual({ messageId: stored.id, to: 'support@oxy.so' });
      expect(JSON.stringify(row?.event)).not.toContain('private body');
    },
  );

  it.each([
    ['another alias', { recipientAddress: 'legal@oxy.so' }],
    ['the mailbox itself', { recipientAddress: 'oxy@oxy.so' }],
    ['no envelope address', { recipientAddress: undefined }],
    ['spam', { spamScore: 5 }],
  ])('queues none for %s', async (_case, overrides) => {
    const stored = await emailService.storeIncomingMessage(incoming(overrides));
    const events = await queued(stored.id);
    expect(events.has('support_email')).toBe(false);
    expect(events.has('new_email')).toBe(true);
  });

  it('files the message exactly as it does for an address that is not forwarded', async () => {
    const shape = async (recipientAddress: string) => {
      const stored = await emailService.storeIncomingMessage(
        incoming({ recipientAddress, aliasTag: 'billing' }),
      );
      const { id, _id, messageId, receivedAt, createdAt, updatedAt, threadId, ...rest } =
        stored as typeof stored & Record<string, unknown>;
      return rest;
    };
    expect(await shape('support+billing@oxy.so')).toEqual(await shape('legal+billing@oxy.so'));
  });

  it('queues a message first stored through another address of the mailbox, once', async () => {
    const mail = incoming({ recipientAddress: 'oxy@oxy.so' });
    const stored = await emailService.storeIncomingMessage(mail);
    expect((await queued(stored.id)).has('support_email')).toBe(false);

    for (let i = 0; i < 2; i++) {
      const again = await emailService.storeIncomingMessage({
        ...mail,
        recipientAddress: 'support@oxy.so',
      });
      expect(again.id).toBe(stored.id);
    }
    expect((await queued(stored.id)).size).toBe(3);
  });

  it('does not forward a redelivery of a message that was filed as spam', async () => {
    const mail = incoming({ spamScore: 9 });
    const stored = await emailService.storeIncomingMessage(mail);
    await emailService.storeIncomingMessage({ ...mail, spamScore: 0 });
    expect((await queued(stored.id)).has('support_email')).toBe(false);
  });
});

describe('delivery', () => {
  it('posts the stored message to Gemies under the event id', async () => {
    const mail = incoming({
      replyTo: { name: 'Team', address: 'team@example.com' },
      inReplyTo: '<parent@example.com>',
      references: ['<root@example.com>', '<parent@example.com>'],
    });
    const stored = await emailService.storeIncomingMessage(mail);
    const [file] = await getDb()
      .insert(files)
      .values({
        sha256: unique(),
        size: 123,
        mime: 'application/pdf',
        ext: 'pdf',
        storageKey: `assets/${unique()}`,
        originalName: 'bill.pdf',
        ownerUserId: account.id,
      })
      .returning({ id: files.id });
    await getDb().insert(messageAttachments).values({
      messageId: stored.id,
      ord: 0,
      fileId: file.id,
      name: 'bill.pdf',
      contentType: 'application/pdf',
      size: 123,
      isInline: false,
    });

    await drain(200);

    expect(mockCreateServiceClient).toHaveBeenCalledWith({
      baseURL: 'https://api.gemies.ai',
      audience: 'oxy-service:6a2f851751b784a86fd0e934',
    });
    const [[url, init]] = supportCalls();
    expect(url).toBe('https://api.gemies.ai/support/inbound-email');
    expect(init.headers['idempotency-key']).toBe(`${stored.id}:support_email`);
    expect(JSON.parse(init.body)).toEqual({
      eventId: `${stored.id}:support_email`,
      to: 'support@oxy.so',
      receivedAt: expect.stringMatching(/^\d{4}-.*Z$/),
      message: {
        messageId: mail.messageId,
        inReplyTo: '<parent@example.com>',
        references: ['<root@example.com>', '<parent@example.com>'],
        from: { address: 'alice@example.com', name: 'Alice' },
        replyTo: { address: 'team@example.com', name: 'Team' },
        subject: 'I cannot sign in',
        text: 'The private body',
        date: '2026-12-30T10:00:00.000Z',
        headers: {},
        attachments: [{ filename: 'bill.pdf', contentType: 'application/pdf', size: 123 }],
      },
    });
    const events = await queued(stored.id);
    for (const row of events.values()) expect(row.processedAt).toBeInstanceOf(Date);
    // The Inbox events still go where they always went, and nothing else does.
    const webhook = mockTransportFetch.mock.calls.filter(([to]) =>
      String(to).endsWith('/webhooks/oxy'),
    );
    expect(webhook.map(([, sent]) => JSON.parse(sent.body).type).sort()).toEqual([
      'email_needs_reply',
      'new_email',
    ]);
  });

  it.each([400, 401, 403, 404, 409, 422])('dead-letters a %s at once', async (status) => {
    const stored = await emailService.storeIncomingMessage(incoming());
    await drain(status);
    const row = (await queued(stored.id)).get('support_email');
    expect(row).toMatchObject({ attempts: 1, processedAt: null });
    expect(row?.failedAt).toBeInstanceOf(Date);
    expect(row?.lastError).toBe(`Gemies refused a support email (${status})`);

    await drain(200);
    expect(supportCalls()).toHaveLength(1);
  });

  it.each([408, 429, 500, 503])('retries a %s', async (status) => {
    const stored = await emailService.storeIncomingMessage(incoming());
    await drain(status);
    expect((await queued(stored.id)).get('support_email')).toMatchObject({
      attempts: 1,
      failedAt: null,
      processedAt: null,
    });
    await drain(200);
    expect((await queued(stored.id)).get('support_email')?.processedAt).toBeInstanceOf(Date);
  });

  it('keeps retrying an ordinary Inbox event that is answered 4xx', async () => {
    const stored = await emailService.storeIncomingMessage(
      incoming({ recipientAddress: 'legal@oxy.so' }),
    );
    mockTransportFetch.mockImplementation(async () => new Response(null, { status: 404 }));
    await runNormalizedEventOutboxBatch({ ownerId: 'w', batchSize: 500, leaseMs: 0 });
    expect((await queued(stored.id)).get('new_email')).toMatchObject({
      attempts: 1,
      failedAt: null,
      lastError: 'Alia rejected inbox event (404)',
    });
  });

  it('never logs the body', async () => {
    await emailService.storeIncomingMessage(incoming());
    await drain(503);
    expect(mockWarn).toHaveBeenCalled();
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('private body');
  });
});

describe('the payload', () => {
  async function stored(values: Partial<typeof messages.$inferInsert>) {
    await emailService.ensureMailboxes(account.id);
    const inbox = await emailService.getMailboxBySpecialUse(account.id, '\\Inbox');
    if (!inbox) throw new Error('no Inbox');
    const [row] = await insertMessageRows([
      {
        userId: account.id,
        mailboxId: inbox.id,
        messageId: `<${unique()}@example.com>`,
        fromAddress: 'alice@example.com',
        subject: 's',
        size: 1,
        date: new Date(),
        receivedAt: new Date(),
        ...values,
      },
    ]);
    return row.id;
  }

  it('renders html as text when there is no text part', async () => {
    const id = await stored({ html: '<style>p{}</style><p>Hello <b>there</b></p><p>Bye</p>' });
    expect((await buildSupportInboundEmail(eventFor(id))).message.text).toBe('Hello there\n\nBye');
  });

  it('sends an empty text for a message with no body', async () => {
    const id = await stored({});
    expect((await buildSupportInboundEmail(eventFor(id))).message.text).toBe('');
  });

  it('cuts a long body without splitting a character', async () => {
    const id = await stored({ text: `${'a'.repeat(SUPPORT_EMAIL_MAX_TEXT - 1)}😀` });
    const { text } = (await buildSupportInboundEmail(eventFor(id))).message;
    expect(text).toBe('a'.repeat(SUPPORT_EMAIL_MAX_TEXT - 1));
  });

  it('keeps the root and the latest references of a long thread', async () => {
    const references = Array.from({ length: 80 }, (_, i) => `<r${i}@example.com>`);
    const id = await stored({ references });
    const sent = (await buildSupportInboundEmail(eventFor(id))).message.references;
    expect(sent).toEqual([references[0], ...references.slice(-49)]);
  });

  it('names our own message by the id it was sent under, not the one SES gave it', async () => {
    const relayMessageId = `<${unique()}@us-west-2.amazonses.com>`;
    const own = `<${randomUUID()}@oxy.so>`;
    await stored({ messageId: own, relayMessageId });
    const id = await stored({
      inReplyTo: relayMessageId,
      references: ['<root@example.com>', relayMessageId],
    });
    expect((await buildSupportInboundEmail(eventFor(id))).message).toMatchObject({
      inReplyTo: own,
      references: ['<root@example.com>', own],
    });
  });

  it('leaves out a malformed field rather than lose the email over it', async () => {
    const id = await stored({
      replyToAddress: 'not an address',
      inReplyTo: 'x',
      references: ['<ok@example.com> (a comment)', '', `<${'a'.repeat(1000)}@example.com>`],
      subject: 's'.repeat(2000),
      fromName: 'n'.repeat(500),
    });
    const { message } = await buildSupportInboundEmail(eventFor(id));
    expect(message).toMatchObject({
      replyTo: null,
      inReplyTo: null,
      references: ['<ok@example.com>'],
    });
    expect(message.subject).toHaveLength(900);
    expect(message.from.name).toHaveLength(200);
  });

  it('fails for good when the message is gone or its body is encrypted', async () => {
    await expect(buildSupportInboundEmail(eventFor('gone'))).rejects.toBeInstanceOf(
      PermanentDeliveryError,
    );
    const id = await stored({ encrypted: true, encryptedBody: 'ciphertext' });
    await expect(buildSupportInboundEmail(eventFor(id))).rejects.toThrow(/encrypted at rest/);
    await expect(buildSupportInboundEmail(eventFor(id))).rejects.toBeInstanceOf(
      PermanentDeliveryError,
    );
  });

  it('restores the automation headers the MIME parser folds', async () => {
    const mime = await parseInboundMime(
      [
        'Return-Path: <>',
        'From: a@b.c',
        'To: support@oxy.so',
        'Subject: x',
        'Auto-Submitted: auto-replied',
        'Precedence: bulk',
        'List-Id: News <news.example.com>',
        'List-Unsubscribe: <mailto:u@example.com>, <https://example.com/u>',
        'X-Auto-Response-Suppress: All',
        'X-Private: never forwarded',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'hi',
      ].join('\r\n'),
    );
    expect(automationHeaders(mime.headers)).toEqual({
      'return-path': '<>',
      'auto-submitted': 'auto-replied',
      precedence: 'bulk',
      'list-id': '<news.example.com>',
      'list-unsubscribe': '<mailto:u@example.com>, <https://example.com/u>',
      'x-auto-response-suppress': 'All',
      'content-type': 'text/plain',
    });
    expect(automationHeaders({ list: 'not json', 'content-type': '{' })).toEqual({});
  });
});

it('stores nothing and queues nothing when the transaction fails', async () => {
  const mail = incoming({ date: new Date('invalid') });
  await expect(emailService.storeIncomingMessage(mail)).rejects.toThrow();
  const rows = await getDb()
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.userId, account.id), eq(messages.messageId, mail.messageId)));
  expect(rows).toEqual([]);
});
