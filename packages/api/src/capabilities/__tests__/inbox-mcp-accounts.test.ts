/**
 * Several accounts on one Inbox MCP connection (ADR 0020), end to end: real
 * OAuth grant and tokens, real link approval, real Inbox HTTP MCP, handlers,
 * domain and SQL. No email is sent and nothing leaves the process.
 */
const mockSend = jest.fn(() => {
  throw new Error('Unexpected outbound email');
});
jest.mock('../../services/senderAvatar.service', () => ({
  getAvatarPathsBatch: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../../services/aiLabeling.service', () => ({
  aiLabelingService: { enqueueClassification: jest.fn() },
}));
jest.mock('../../services/cardExtraction.service', () => ({
  cardExtractionService: { extractAndUpdate: jest.fn() },
}));
jest.mock('../../services/smtp.outbound', () => ({
  __esModule: true,
  smtpOutbound: { send: mockSend, sendRaw: mockSend, sendMdn: mockSend },
  default: {},
}));
jest.mock('../../services/emailPushDelivery.service', () => ({ sendInboxEmailPush: jest.fn() }));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { unlinkFile: jest.fn() },
}));

import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq, isNull } from '@oxy.so/db/drizzle';
import express from 'express';

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { accountMembers } from '../../db/schema/accountMembers';
import {
  appCapabilityCatalogRegistrations,
  capabilityIdempotencyKeys,
} from '../../db/schema/agency';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { mailboxes } from '../../db/schema/mailboxes';
import { mcpOauthGrants } from '../../db/schema/mcpOAuth';
import { users } from '../../db/schema/users';
import { approveMcpAccountLink } from '../../services/mcpConnection.service';
import {
  authorizeMcpConnection,
  exchangeMcpAuthorizationCode,
  registerMcpClient,
  resolveMcpResource,
} from '../../services/mcpOAuth.service';
import { insertMessageRows } from '../../../test-support/messageRows';
import { createInboxMcpHttpService } from '../inbox-mcp-http';
import { INBOX_CAPABILITY_CATALOG } from '../inbox.catalog';

const resource = 'https://mcp.inbox.oxy.so';
const keyPair = generateKeyPairSync('ed25519');
const environment = {
  CAPABILITY_TICKET_SIGNING_KEY_ID: 'inbox-accounts-test',
  CAPABILITY_TICKET_SIGNING_PRIVATE_KEY: keyPair.privateKey
    .export({ format: 'pem', type: 'pkcs8' })
    .toString(),
  OXY_API_URL: 'https://api.oxy.so',
  OXY_AUTH_URL: 'https://auth.oxy.so',
};
const previousEnvironment = Object.fromEntries(
  Object.keys(environment).map((key) => [key, process.env[key]]),
);

let server: Server;
let port: number;

beforeAll(async () => {
  Object.assign(process.env, environment);
  await connectPostgres();
  await registerInboxResource();
  const app = express();
  const service = createInboxMcpHttpService();
  app.all(service.mcpPath, (req, res) => {
    void service.handleMcp(req, res);
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await unregisterInboxResource();
  await closePostgres();
  for (const [key, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterEach(() => {
  expect(mockSend).not.toHaveBeenCalled();
});

/** An account with one email of its own. */
async function account(label: string, kind: 'personal' | 'organization' = 'personal') {
  const username = `${label}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const [user] = await insertAccountFixtures(
    { color: 'teal', username, kind, nameDisplay: `Display ${label}` },
    { id: users.id },
  );
  const [mailbox] = await getDb()
    .insert(mailboxes)
    .values({ userId: user.id, name: `Fixture ${label}`, path: `fixture-${label}` })
    .returning({ id: mailboxes.id });
  const [message] = await insertMessageRows([
    {
      userId: user.id,
      mailboxId: mailbox.id,
      messageId: `<${randomUUID()}@example.test>`,
      fromAddress: 'synthetic@example.test',
      subject: `Private ${label}`,
      text: `Body ${label}`,
      size: 10,
      date: new Date(),
    },
  ]);
  return { id: user.id, email: `${username}@oxy.so`, emailId: message.id };
}

type Account = Awaited<ReturnType<typeof account>>;

/** Register Inbox once: the HTTP service resolves its resource application once. */
async function registerInboxResource() {
  const owner = await account('registrar');
  await unregisterInboxResource();
  const [application] = await getDb()
    .insert(applications)
    .values({
      name: `Inbox MCP ${randomUUID()}`,
      ownerAccountId: owner.id,
      status: 'active',
      isInternal: true,
      scopes: ['catalogs:write'],
      capabilities: [`catalog:${INBOX_CAPABILITY_CATALOG.appId}`],
    })
    .returning({ id: applications.id });
  const [credential] = await getDb()
    .insert(applicationCredentials)
    .values({
      applicationId: application.id,
      name: 'Inbox service credential',
      publicKey: `oxy_dk_${randomUUID()}`,
      secretHash: 'test-only-secret-hash',
      type: 'service',
      environment: 'production',
      scopes: ['catalogs:write'],
      status: 'active',
    })
    .returning({ id: applicationCredentials.id });
  await getDb()
    .insert(appCapabilityCatalogRegistrations)
    .values({
      appSlug: INBOX_CAPABILITY_CATALOG.appId,
      version: INBOX_CAPABILITY_CATALOG.version,
      audience: INBOX_CAPABILITY_CATALOG.audience,
      catalog: INBOX_CAPABILITY_CATALOG,
      digest: '0'.repeat(64),
      signature: 'test-signature',
      registeredByApplicationId: application.id,
      registeredByCredentialId: credential.id,
      deployedAt: new Date(),
      active: true,
    });
}

async function unregisterInboxResource() {
  await getDb()
    .delete(appCapabilityCatalogRegistrations)
    .where(eq(appCapabilityCatalogRegistrations.appSlug, INBOX_CAPABILITY_CATALOG.appId));
}

/** A connector that holds tokens for `origin` only. */
async function connect(origin: Account) {
  const redirectUri = 'http://127.0.0.1:43123/oauth/callback';
  const client = await registerMcpClient({
    clientName: 'Test assistant',
    redirectUris: [redirectUri],
    grantTypes: ['authorization_code', 'refresh_token'],
  });
  const verifier = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
  const authorization = await authorizeMcpConnection({
    principalUserId: origin.id,
    effectiveAccountId: origin.id,
    client,
    descriptor: await resolveMcpResource(resource),
    redirectUri,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    scopes: ['email.read', 'email.organize'],
  });
  const tokens = await exchangeMcpAuthorizationCode({
    code: authorization.code,
    clientId: client.clientId,
    redirectUri,
    codeVerifier: verifier,
    resource,
  });
  return tokens.access_token;
}

interface Reply {
  result?: {
    isError?: boolean;
    structuredContent?: { data?: unknown };
    content?: Array<{ text?: string }>;
    tools?: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
  };
}

function rpc(token: string, method: string, params: Record<string, unknown>): Promise<Reply> {
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          host: new URL(resource).host,
          authorization: `Bearer ${token}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const call = (token: string, name: string, input: Record<string, unknown> = {}) =>
  rpc(token, 'tools/call', { name, arguments: input });

async function data(token: string, name: string, input: Record<string, unknown> = {}) {
  const reply = await call(token, name, input);
  if (!reply.result?.structuredContent || reply.result.isError) {
    throw new Error(`${name} did not succeed: ${JSON.stringify(reply)}`);
  }
  return reply.result.structuredContent.data;
}

async function refusal(token: string, name: string, input: Record<string, unknown>) {
  const reply = await call(token, name, input);
  expect(reply.result?.isError).toBe(true);
  return reply.result?.content?.[0]?.text ?? '';
}

/** The person opens the link signed in as `principal`, acting as `member`. */
async function link(token: string, member: Account, principal: Account = member) {
  const issued = (await data(token, 'linkAccount')) as { linkUrl: string };
  const url = new URL(issued.linkUrl);
  expect(`${url.origin}${url.pathname}`).toBe('https://auth.oxy.so/mcp/link');
  await approveMcpAccountLink({
    secret: url.searchParams.get('intent') ?? '',
    principalUserId: principal.id,
    effectiveAccountId: member.id,
  });
}

it('offers the account tools and an optional accountId on every Inbox tool', async () => {
  const token = await connect(await account('listing'));
  const tools = (await rpc(token, 'tools/list', {})).result?.tools ?? [];
  const inbox = INBOX_CAPABILITY_CATALOG.tools.filter((tool) => tool.exposure.includes('mcp'));

  expect(tools.map((tool) => tool.name).sort()).toEqual(
    [...inbox.map((tool) => tool.name), 'linkAccount', 'listAccounts', 'switchAccount'].sort(),
  );
  for (const tool of inbox) {
    const listed = tools.find((entry) => entry.name === tool.name);
    expect(listed?.inputSchema.properties).toHaveProperty('accountId');
  }
});

it('adds a second account and serves each one per call, keeping the default', async () => {
  const origin = await account('origin');
  const second = await account('second');
  const token = await connect(origin);

  await expect(data(token, 'listAccounts')).resolves.toEqual([
    {
      accountId: origin.id,
      email: origin.email,
      displayName: 'Display origin',
      isActive: true,
      isOrigin: true,
    },
  ]);

  await link(token, second);
  await expect(data(token, 'listAccounts')).resolves.toEqual([
    expect.objectContaining({ accountId: origin.id, isActive: true, isOrigin: true }),
    expect.objectContaining({
      accountId: second.id,
      email: second.email,
      isActive: false,
      isOrigin: false,
    }),
  ]);

  // Linking moves nothing: the default is still the origin.
  await expect(data(token, 'readEmail', { emailId: origin.emailId })).resolves.toMatchObject({
    text: 'Body origin',
  });
  await expect(refusal(token, 'readEmail', { emailId: second.emailId })).resolves.toContain(
    'Email not found',
  );

  // One call as the other account, by id and by address.
  for (const accountId of [second.id, second.email.toUpperCase()]) {
    await expect(
      data(token, 'readEmail', { emailId: second.emailId, accountId }),
    ).resolves.toMatchObject({ text: 'Body second' });
  }
  await expect(
    refusal(token, 'readEmail', { emailId: origin.emailId, accountId: second.id }),
  ).resolves.toContain('Email not found');
  await expect(data(token, 'readEmail', { emailId: origin.emailId })).resolves.toMatchObject({
    text: 'Body origin',
  });

  // Switching changes the default; accountId still reaches the origin.
  await expect(data(token, 'switchAccount', { accountId: second.email })).resolves.toEqual([
    expect.objectContaining({ accountId: origin.id, isActive: false }),
    expect.objectContaining({ accountId: second.id, isActive: true }),
  ]);
  await expect(data(token, 'readEmail', { emailId: second.emailId })).resolves.toMatchObject({
    text: 'Body second',
  });
  await expect(
    data(token, 'readEmail', { emailId: origin.emailId, accountId: origin.email }),
  ).resolves.toMatchObject({ text: 'Body origin' });
});

it('never reaches an account outside the connection', async () => {
  const origin = await account('member');
  const stranger = await account('stranger');
  const token = await connect(origin);
  // The stranger is on somebody else's connection to the same resource.
  const other = await account('other');
  const otherToken = await connect(other);
  await link(otherToken, stranger);
  const current = await connect(origin);

  for (const accountId of [stranger.id, stranger.email, 'nobody@oxy.so', randomUUID()]) {
    for (const [name, input] of [
      ['readEmail', { emailId: stranger.emailId, accountId }],
      ['switchAccount', { accountId }],
    ] as const) {
      const text = await refusal(current, name, input);
      expect(text).toContain('not connected to this connector');
      expect(text).not.toContain('Body stranger');
    }
  }
});

it('fails closed when the approver loses authority over a linked account', async () => {
  const origin = await account('owner');
  const operator = await account('operator');
  const shared = await account('shared', 'organization');
  await getDb()
    .insert(accountMembers)
    .values({ accountId: shared.id, memberUserId: operator.id, role: 'admin', status: 'active' });
  const token = await connect(origin);
  await link(token, shared, operator);
  await expect(
    data(token, 'readEmail', { emailId: shared.emailId, accountId: shared.id }),
  ).resolves.toMatchObject({ text: 'Body shared' });

  await getDb().delete(accountMembers).where(eq(accountMembers.accountId, shared.id));

  await expect(
    refusal(token, 'readEmail', { emailId: shared.emailId, accountId: shared.id }),
  ).resolves.toContain('can no longer operate it');
  await expect(refusal(token, 'switchAccount', { accountId: shared.email })).resolves.toContain(
    'can no longer operate it',
  );
});

it('refuses an account whose own grant is narrower than the tool or revoked', async () => {
  const origin = await account('wide');
  const second = await account('narrow');
  const token = await connect(origin);
  await link(token, second);
  const ownGrant = and(
    eq(mcpOauthGrants.effectiveAccountId, second.id),
    isNull(mcpOauthGrants.revokedAt),
  );

  await getDb()
    .update(mcpOauthGrants)
    .set({ scopes: ['email.read'] })
    .where(ownGrant);
  await expect(
    refusal(token, 'archiveEmail', {
      emailId: second.emailId,
      accountId: second.id,
      idempotencyKey: 'narrow',
    }),
  ).resolves.toContain('without email.organize');

  await getDb().update(mcpOauthGrants).set({ revokedAt: new Date() }).where(ownGrant);
  await expect(
    refusal(token, 'readEmail', { emailId: second.emailId, accountId: second.id }),
  ).resolves.toContain('not connected to this connector');
});

it('keeps idempotency keys and effects per account', async () => {
  const origin = await account('keyone');
  const second = await account('keytwo');
  const token = await connect(origin);
  await link(token, second);
  const idempotencyKey = 'same-key-both-accounts';

  await expect(
    data(token, 'archiveEmail', { emailId: origin.emailId, idempotencyKey }),
  ).resolves.toMatchObject({ id: origin.emailId });
  await expect(
    data(token, 'archiveEmail', {
      emailId: second.emailId,
      accountId: second.id,
      idempotencyKey,
    }),
  ).resolves.toMatchObject({ id: second.emailId });

  // A retry is refused for the account that used the key, however it is named.
  for (const input of [
    { emailId: origin.emailId },
    { emailId: origin.emailId, accountId: origin.id },
    { emailId: second.emailId, accountId: second.email },
  ]) {
    await expect(refusal(token, 'archiveEmail', { ...input, idempotencyKey })).resolves.toContain(
      'already been used',
    );
  }
  for (const effectiveAccountId of [origin.id, second.id]) {
    await expect(
      getDb()
        .select({ tool: capabilityIdempotencyKeys.tool })
        .from(capabilityIdempotencyKeys)
        .where(eq(capabilityIdempotencyKeys.effectiveAccountId, effectiveAccountId)),
    ).resolves.toEqual([{ tool: 'archiveEmail' }]);
  }
});
