/**
 * `POST /support/email`, over real HTTP against a real Postgres, with the REAL
 * service-token middleware, workload binding, outbox and Sent filing. Only
 * nodemailer, the burst limiter and the logger are faked.
 */

process.env.SMTP_RELAY_HOST = 'email-smtp.us-west-2.amazonaws.com';
process.env.SMTP_RELAY_USER = 'user';
process.env.SMTP_RELAY_PASS = 'pass';

const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: {
    createTransport: () => ({
      sendMail: (...args: unknown[]) => mockSendMail(...args),
      close: jest.fn(),
    }),
  },
}));
jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const mockLog = jest.fn();
jest.mock('../../utils/logger', () => ({
  logger: {
    warn: (...args: unknown[]) => mockLog(...args),
    error: (...args: unknown[]) => mockLog(...args),
    info: (...args: unknown[]) => mockLog(...args),
    debug: (...args: unknown[]) => mockLog(...args),
  },
}));

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from '@oxy.so/db/drizzle';
import { ALIA_APPLICATION_ID } from '../../config/firstPartyApplications';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { signServiceTokenEd25519 } from '../../config/serviceTokenSigning';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { emailOutbox } from '../../db/schema/emailOutbox';
import { mailboxes } from '../../db/schema/mailboxes';
import { messages } from '../../db/schema/messages';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { processEmailOutbox } from '../../services/emailOutbox.worker';
import { recordSuppression } from '../../services/emailSuppression.service';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { resolveSenderUserId } from '../emailFeedback';
import supportEmailRouter from '../supportEmail';

const SES_ID = '010101a0e167f1da-aaaa-000000';
let server: http.Server;
let oxyId: string;
let gemies: string;
let otherOwnApp: string;
let external: string;

async function owner(username: string): Promise<string> {
  const [row] = await insertAccountFixtures(
    { username, kind: 'personal', accountStatus: 'active' },
    { id: users.id },
  );
  return row.id;
}

async function seedApp(id: string = randomUUID()) {
  const ownerAccountId = await owner(`u${randomUUID().replace(/-/g, '').slice(0, 16)}`);
  // Another suite on this worker's database may have filed the fixed id already.
  await getDb()
    .insert(applications)
    .values({
      id,
      name: `App ${randomUUID()}`,
      type: 'internal',
      status: 'active',
      scopes: ['user:read'],
      redirectUris: [],
      ownerAccountId,
    })
    .onConflictDoNothing();
  const [row] = await getDb()
    .select({ appId: applications.id, ownerAccountId: applications.ownerAccountId })
    .from(applications)
    .where(eq(applications.id, id));
  return row;
}

function sign(claims: Record<string, unknown>): string {
  const issuedAt = Math.floor(Date.now() / 1000);
  return signServiceTokenEd25519({
    type: 'service',
    appName: 'App',
    iss: 'oxy-auth',
    aud: 'oxy-api',
    iat: issuedAt,
    exp: issuedAt + 300,
    ...claims,
  } as Parameters<typeof signServiceTokenEd25519>[0]);
}

async function workloadToken(app: { appId: string; ownerAccountId: string }): Promise<string> {
  const { binding } = await bindWorkloadIdentity({
    applicationId: app.appId,
    subject: `arn:aws:iam::237343248947:role/support-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  return sign({
    authority: 'first_party',
    tier: 'internal',
    appId: app.appId,
    credentialId: binding.attestationId,
    ownerAccountId: app.ownerAccountId,
    environment: 'development',
  });
}

interface Answer {
  status: number;
  body: { accepted?: boolean; replayed?: boolean; details?: Record<string, unknown> };
}

function post(body: unknown, key: string | null, token = gemies): Promise<Answer> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'POST',
        host: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        path: '/support/email',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
          connection: 'close',
          ...(key === null ? {} : { 'idempotency-key': key }),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : {} }),
        );
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function reply(overrides: Record<string, unknown> = {}) {
  return {
    from: 'support@oxy.so',
    fromName: 'Oxy Support',
    to: { address: `c-${randomUUID().slice(0, 12)}@example.org`, name: 'Doe, Jane' },
    subject: 'Re: I cannot sign in',
    text: 'Hello <Jane>,\n\nTry again.\nThanks',
    messageId: `<${randomUUID()}@oxy.so>`,
    inReplyTo: '<customer@example.org>',
    references: ['<root@example.org>', '<customer@example.org>'],
    ...overrides,
  };
}

async function outboxOf(messageId: string) {
  return getDb().select().from(emailOutbox).where(eq(emailOutbox.messageId, messageId));
}

async function settled(messageId: string) {
  for (let i = 0; i < 100; i++) {
    const [row] = await outboxOf(messageId);
    if (row && row.status !== 'processing') return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${messageId} never settled`);
}

beforeAll(async () => {
  await connectPostgres();
  const [existing] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = 'oxy'`);
  oxyId = existing?.id ?? (await owner('oxy'));
  gemies = await workloadToken(await seedApp(ALIA_APPLICATION_ID));
  otherOwnApp = await workloadToken(await seedApp());

  const outsider = await seedApp();
  const [credential] = await getDb()
    .insert(applicationCredentials)
    .values({
      applicationId: outsider.appId,
      name: 'service',
      publicKey: `oxy_dk_${randomUUID().replace(/-/g, '')}`,
      type: 'service',
      environment: 'production',
    })
    .returning({ id: applicationCredentials.id });
  external = sign({
    appId: outsider.appId,
    credentialId: credential.id,
    ownerAccountId: outsider.ownerAccountId,
    environment: 'production',
    scopes: ['user:read'],
  });

  const app = express();
  app.use(express.json());
  app.use('/support', supportEmailRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSendMail.mockResolvedValue({ response: `250 Ok ${SES_ID}` });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closePostgres();
});

it('sends from the support address with the threading Gemies chose, and files it in Sent', async () => {
  const email = reply();
  const answer = await post(email, email.messageId);
  expect(answer).toEqual({ status: 202, body: { accepted: true, replayed: false } });
  expect((await settled(email.messageId)).status).toBe('sent');

  expect(mockSendMail).toHaveBeenCalledTimes(1);
  const [mail] = mockSendMail.mock.calls[0];
  expect(mail).toMatchObject({
    from: { name: 'Oxy Support', address: 'support@oxy.so' },
    replyTo: { name: '', address: 'support@oxy.so' },
    // An object: as a string, the comma in the name would make two recipients.
    to: [{ name: 'Doe, Jane', address: email.to.address }],
    subject: email.subject,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    references: email.references.join(' '),
    text: email.text,
    html: '<p>Hello &#60;Jane&#62;,</p>\n<p>Try again.<br>Thanks</p>',
  });
  expect(Object.keys(mail.headers).map((name) => name.toLowerCase())).not.toContain(
    'auto-submitted',
  );

  const [sent] = await getDb()
    .select({ use: mailboxes.specialUse, relayMessageId: messages.relayMessageId })
    .from(messages)
    .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
    .where(and(eq(messages.userId, oxyId), eq(messages.messageId, email.messageId)));
  expect(sent).toEqual({ use: '\\Sent', relayMessageId: `<${SES_ID}@us-west-2.amazonses.com>` });
  expect(JSON.stringify(mockLog.mock.calls)).not.toContain('Try again');
});

it('answers a repeat of the key without sending, even after the address bounced', async () => {
  const email = reply();
  await post(email, 'key-repeat');
  await settled(email.messageId);
  await recordSuppression({
    address: email.to.address,
    reason: 'bounce_permanent',
    source: 'ses',
  });
  expect(await post(email, 'key-repeat')).toEqual({
    status: 202,
    body: { accepted: true, replayed: true },
  });
  expect(mockSendMail).toHaveBeenCalledTimes(1);
  expect(await outboxOf(email.messageId)).toHaveLength(1);
});

it('sends once for concurrent requests with one key', async () => {
  const email = reply();
  const answers = await Promise.all(Array.from({ length: 4 }, () => post(email, 'key-race')));
  expect(answers.map((answer) => answer.status)).toEqual([202, 202, 202, 202]);
  expect(answers.filter((answer) => !answer.body.replayed)).toHaveLength(1);
  await settled(email.messageId);
  expect(mockSendMail).toHaveBeenCalledTimes(1);
});

it('refuses a key reused for another email', async () => {
  const email = reply();
  await post(email, 'key-reused');
  await settled(email.messageId);
  for (const other of [
    { ...email, text: 'Something else' },
    { ...email, messageId: `<${randomUUID()}@oxy.so>` },
  ]) {
    const answer = await post(other, 'key-reused');
    expect(answer.status).toBe(422);
    expect(answer.body.details?.reason).toBe('idempotency_key_reused');
  }
  expect(mockSendMail).toHaveBeenCalledTimes(1);
});

it('keeps the reply and retries it when the relay is down', async () => {
  mockSendMail.mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
  const email = reply();
  expect((await post(email, email.messageId)).status).toBe(202);
  expect(await settled(email.messageId)).toMatchObject({ status: 'failed', attempts: 1 });

  await getDb()
    .update(emailOutbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(emailOutbox.messageId, email.messageId));
  await processEmailOutbox();
  expect((await settled(email.messageId)).status).toBe('sent');
  const [first, second] = mockSendMail.mock.calls.map(([mail]) => mail);
  expect(second).toEqual(first);
});

it.each([
  ['a sender that is not a support address', { from: 'legal@oxy.so' }, 'sender_not_allowed'],
  ['a plus-tagged sender', { from: 'support+x@oxy.so' }, 'sender_not_allowed'],
  ['a sender on another domain', { from: 'support@example.org' }, 'sender_not_allowed'],
  ['itself as the recipient', { to: { address: 'support+a@oxy.so' } }, 'recipient_not_allowed'],
])('refuses %s', async (_case, overrides, reason) => {
  const answer = await post(reply(overrides), randomUUID());
  expect(answer.status).toBe(422);
  expect(answer.body.details?.reason).toBe(reason);
  expect(mockSendMail).not.toHaveBeenCalled();
});

it('refuses a suppressed recipient', async () => {
  const email = reply();
  await recordSuppression({ address: email.to.address, reason: 'bounce_permanent', source: 'ses' });
  const answer = await post(email, email.messageId);
  expect(answer.status).toBe(422);
  expect(answer.body.details?.reason).toBe('recipient_suppressed');
  expect(await outboxOf(email.messageId)).toHaveLength(0);
});

it.each([
  ['an id on another domain', { messageId: '<a@example.org>' }],
  ['an empty text', { text: ' \n' }],
  ['an unknown field', { bcc: 'x@example.org' }],
  ['a header line in a reference', { references: ['<a@b>\r\nBcc: x@example.org'] }],
])('answers 400 to %s', async (_case, overrides) => {
  expect((await post(reply(overrides), randomUUID())).status).toBe(400);
});

it('keeps a subject and a name on one header line', async () => {
  const email = reply({ subject: 'Re: a\r\nBcc: x@example.org' });
  await post(email, email.messageId);
  await settled(email.messageId);
  expect(mockSendMail.mock.calls[0][0].subject).toBe('Re: a Bcc: x@example.org');
});

it('attributes a bounce or complaint about support mail to the mailbox that sent it', async () => {
  expect(await resolveSenderUserId('Oxy Support <support@oxy.so>')).toBe(oxyId);
  expect(await resolveSenderUserId('noreply@oxy.so')).toBeNull();
});

it('requires an Idempotency-Key', async () => {
  expect((await post(reply(), null)).status).toBe(400);
});

it('is closed to every other caller', async () => {
  expect((await post(reply(), randomUUID(), otherOwnApp)).status).toBe(403);
  expect((await post(reply(), randomUUID(), external)).status).toBe(403);
  expect((await post(reply(), randomUUID(), 'not-a-token')).status).toBe(401);
  expect(mockSendMail).not.toHaveBeenCalled();
});
