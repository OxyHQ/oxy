/**
 * The external MCP OAuth HTTP contract against real Postgres. The service-level
 * suite owns token lifecycle races; this suite proves the public wire format and
 * the authenticated consent/introspection edges use those bindings unchanged.
 */

import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mcpOAuthConsentResponseSchema, type AppCapabilityCatalog } from '@oxy.so/contracts';
import { and, eq } from '@oxy.so/db/drizzle';
import express from 'express';
import request from 'supertest';

let principalUserId = '';
let approvingSessionId = '';
import { sessions } from '../../db/schema/sessions';
let serviceApplicationId = '';
let serviceCredentialId = '';

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: {
      oxyToken?: Record<string, unknown>;
      sessionId?: string;
      user?: { _id: string; id: string };
    },
    _res: unknown,
    next: () => void,
  ) => {
    req.sessionId = approvingSessionId;
    req.user = { _id: principalUserId, id: principalUserId };
    req.oxyToken = {
      principalUserId,
      subjectAccountId: principalUserId,
      applicationId: null,
    };
    next();
  },
  serviceAuthMiddleware: (
    req: { serviceApp?: Record<string, unknown> },
    _res: unknown,
    next: () => void,
  ) => {
    req.serviceApp = {
      appId: serviceApplicationId,
      credentialId: serviceCredentialId,
      ownerAccountId: principalUserId,
      environment: 'production',
      scopes: ['catalogs:write'],
    };
    next();
  },
}));

jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// `roles/me` is mounted beside the MCP routes so the two answers can be compared.
jest.mock('../../middleware/operator', () => ({
  resolveOperatorId: async () => principalUserId,
  resolveSubjectId: () => principalUserId,
}));

jest.mock('../../config/dynamicOriginRegistry', () => ({
  __esModule: true,
  refreshOriginRegistry: async () => {},
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appCapabilityCatalogRegistrations } from '../../db/schema/agency';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import {
  applicationRoleGrants,
  applicationRolePermissions,
} from '../../db/schema/applicationRoles';
import { blocks } from '../../db/schema/blocks';
import { mcpOauthGrants } from '../../db/schema/mcpOAuth';
import { userFollows } from '../../db/schema/userFollows';
import { users } from '../../db/schema/users';
import applicationsRouter from '../applications';
import mcpOAuthRouter, { mcpOAuthDiscoveryRouter } from '../mcpOAuth';

const keyPair = generateKeyPairSync('ed25519');
const originalKeyId = process.env.CAPABILITY_TICKET_SIGNING_KEY_ID;
const originalPrivateKey = process.env.CAPABILITY_TICKET_SIGNING_PRIVATE_KEY;
const originalApiUrl = process.env.OXY_API_URL;

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(mcpOAuthDiscoveryRouter);
app.use('/auth/mcp/oauth', mcpOAuthRouter);
app.use('/applications', applicationsRouter);

async function fixture(): Promise<{
  resource: string;
  redirectUri: string;
  resourceAppName: string;
  appId: string;
}> {
  const username = `mcp-owner-${randomUUID()}`;
  const [owner] = await getDb()
    .insert(users)
    .values({
      username,
      nameDisplay: 'Route Test Workspace',
      color: 'teal',
    })
    .returning({ id: users.id });
  principalUserId = owner.id;
  approvingSessionId = randomUUID();
  await getDb()
    .insert(sessions)
    .values({
      sessionId: approvingSessionId,
      userId: owner.id,
      deviceId: randomUUID(),
      deviceType: 'web',
      platform: 'web',
      accessToken: randomUUID(),
      refreshToken: randomUUID(),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  const appSlug = `mcp-route-${randomUUID()}`;
  const resource = `https://${appSlug}.example.test`;
  const resourceAppName = `MCP route resource ${randomUUID()}`;
  const [application] = await getDb()
    .insert(applications)
    .values({
      name: resourceAppName,
      ownerAccountId: owner.id,
      status: 'active',
      isInternal: true,
      scopes: ['catalogs:write'],
      capabilities: [`catalog:${appSlug}`],
    })
    .returning({ id: applications.id });
  serviceApplicationId = application.id;
  const [credential] = await getDb()
    .insert(applicationCredentials)
    .values({
      applicationId: application.id,
      name: 'MCP route service credential',
      publicKey: `oxy_dk_${randomUUID()}`,
      secretHash: 'test-only-secret-hash',
      type: 'service',
      environment: 'production',
      scopes: ['catalogs:write'],
      status: 'active',
    })
    .returning({ id: applicationCredentials.id });
  serviceCredentialId = credential.id;
  const catalog: AppCapabilityCatalog = {
    schemaVersion: '1',
    appId: appSlug,
    version: '1.0.0',
    audience: `${appSlug}-api`,
    internalBaseUrl: 'https://api.example.test',
    accountResourceType: 'account',
    externalMcp: { resource },
    tools: [
      {
        name: 'readResource',
        version: '1.0.0',
        description: 'Read the selected account resource.',
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: { type: 'object' },
        capabilityPackage: 'read',
        requiredCapabilities: ['resource.read'],
        resourceTypes: ['account'],
        effect: 'read',
        idempotency: 'none',
        rollback: 'none',
        exposure: ['mcp'],
        limitKeys: [],
        invocation: { method: 'GET', path: '/resource' },
      },
      {
        name: 'updateResource',
        version: '1.0.0',
        description: 'Update the selected account resource.',
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: { type: 'object' },
        capabilityPackage: 'create',
        requiredCapabilities: ['resource.write'],
        resourceTypes: ['account'],
        effect: 'write',
        idempotency: 'required',
        rollback: 'supported',
        exposure: ['mcp'],
        limitKeys: [],
        invocation: { method: 'PATCH', path: '/resource' },
      },
    ],
    events: [],
  };
  await getDb()
    .insert(appCapabilityCatalogRegistrations)
    .values({
      appSlug,
      version: catalog.version,
      audience: catalog.audience,
      catalog,
      digest: '1'.repeat(64),
      signature: 'test-signature',
      registeredByApplicationId: application.id,
      registeredByCredentialId: credential.id,
      deployedAt: new Date(),
      active: true,
    });
  return {
    resource,
    redirectUri: 'http://127.0.0.1:43123/oauth/callback',
    resourceAppName,
    appId: appSlug,
  };
}

beforeAll(async () => {
  process.env.CAPABILITY_TICKET_SIGNING_KEY_ID = 'mcp-oauth-route-test';
  process.env.CAPABILITY_TICKET_SIGNING_PRIVATE_KEY = keyPair.privateKey
    .export({
      format: 'pem',
      type: 'pkcs8',
    })
    .toString();
  process.env.OXY_API_URL = 'https://api.oxy.so';
  await connectPostgres();
});

afterAll(async () => {
  if (originalKeyId === undefined) delete process.env.CAPABILITY_TICKET_SIGNING_KEY_ID;
  else process.env.CAPABILITY_TICKET_SIGNING_KEY_ID = originalKeyId;
  if (originalPrivateKey === undefined) delete process.env.CAPABILITY_TICKET_SIGNING_PRIVATE_KEY;
  else process.env.CAPABILITY_TICKET_SIGNING_PRIVATE_KEY = originalPrivateKey;
  if (originalApiUrl === undefined) delete process.env.OXY_API_URL;
  else process.env.OXY_API_URL = originalApiUrl;
  await closePostgres();
});

it('publishes discovery and completes a resource-bound public-client flow', async () => {
  const input = await fixture();
  const discovery = await request(app).get('/.well-known/oauth-authorization-server');
  expect(discovery.status).toBe(200);
  expect(discovery.body).toMatchObject({
    issuer: 'https://api.oxy.so',
    authorization_endpoint: 'https://auth.oxy.so/authorize',
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    resource_parameter_supported: true,
  });
  expect(discovery.body.scopes_supported).toContain('resource.read');

  const registration = await request(app)
    .post('/auth/mcp/oauth/register')
    .send({
      client_name: 'Route test MCP client',
      redirect_uris: [input.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  expect(registration.status).toBe(201);
  const clientId = registration.body.client_id as string;
  expect(clientId).toMatch(/^oxy_mcp_/);
  expect(registration.body).not.toHaveProperty('client_secret');

  const wrongRedirect = await request(app)
    .get(`/auth/mcp/oauth/client/${encodeURIComponent(clientId)}`)
    .query({ resource: input.resource, redirectUri: 'https://wrong.example/callback' });
  expect(wrongRedirect.status).toBe(400);

  const client = await request(app)
    .get(`/auth/mcp/oauth/client/${encodeURIComponent(clientId)}`)
    .query({ resource: input.resource, redirectUri: input.redirectUri });
  expect(client.status).toBe(200);
  expect(client.body.application).toMatchObject({
    clientId,
    name: 'Route test MCP client',
    scopes: ['resource.read', 'resource.write'],
    type: 'third_party',
    isInternal: false,
  });
  expect(client.body.application).not.toHaveProperty('redirectUris');

  const consent = await request(app)
    .get('/auth/mcp/oauth/consent')
    .set('authorization', 'Bearer user-session')
    .query({
      clientId,
      redirectUri: input.redirectUri,
      resource: input.resource,
      scope: 'resource.read resource.write',
      accountId: principalUserId,
    });
  expect(consent.status).toBe(200);
  expect(mcpOAuthConsentResponseSchema.parse(consent.body)).toMatchObject({
    consentRequired: true,
    context: {
      client: { clientId, name: 'Route test MCP client' },
      account: { id: principalUserId, displayName: 'Route Test Workspace' },
      resource: {
        appId: input.appId,
        uri: input.resource,
        application: { name: input.resourceAppName },
      },
      capabilities: ['resource.read', 'resource.write'],
      writeActions: [
        {
          name: 'updateResource',
          version: '1.0.0',
          description: 'Update the selected account resource.',
          requiredCapabilities: ['resource.write'],
          effect: 'write',
        },
      ],
    },
  });

  const verifier = 'r'.repeat(64);
  const authorization = await request(app)
    .post('/auth/mcp/oauth/authorize')
    .set('authorization', 'Bearer user-session')
    .send({
      responseType: 'code',
      clientId,
      redirectUri: input.redirectUri,
      resource: input.resource,
      scope: 'resource.read resource.write',
      accountId: principalUserId,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
      state: 'client-state',
    });
  expect(authorization.status).toBe(200);
  expect(authorization.body).toMatchObject({ state: 'client-state' });
  expect(typeof authorization.body.code).toBe('string');

  const token = await request(app).post('/auth/mcp/oauth/token').type('form').send({
    grant_type: 'authorization_code',
    code: authorization.body.code,
    client_id: clientId,
    redirect_uri: input.redirectUri,
    code_verifier: verifier,
    resource: input.resource,
  });
  expect(token.status).toBe(200);
  expect(token.headers['cache-control']).toBe('no-store');
  expect(token.body).toMatchObject({
    token_type: 'Bearer',
    scope: 'resource.read resource.write',
    resource: input.resource,
  });

  const introspection = await request(app)
    .post('/auth/mcp/oauth/introspect')
    .set('authorization', 'Bearer service-token')
    .send({ token: token.body.access_token });
  expect(introspection.status).toBe(200);
  expect(introspection.body).toMatchObject({
    active: true,
    sub: principalUserId,
    account_id: principalUserId,
    client_id: clientId,
    resource: input.resource,
  });
  expect(introspection.body).not.toHaveProperty('active_account_actor');

  await getDb()
    .update(applicationCredentials)
    .set({ status: 'revoked', revokedAt: new Date() })
    .where(eq(applicationCredentials.id, serviceCredentialId));
  const afterServiceRevocation = await request(app)
    .post('/auth/mcp/oauth/introspect')
    .set('authorization', 'Bearer service-token')
    .send({ token: token.body.access_token });
  expect(afterServiceRevocation.status).toBe(401);
  expect(afterServiceRevocation.body).toMatchObject({ error: 'invalid_client' });
});

it('rejects insecure remote redirect URIs at dynamic registration', async () => {
  const response = await request(app)
    .post('/auth/mcp/oauth/register')
    .send({
      client_name: 'Insecure MCP client',
      redirect_uris: ['http://client.example/callback'],
      token_endpoint_auth_method: 'none',
    });
  expect(response.status).toBe(400);
  expect(response.body).toMatchObject({ error: 'invalid_request' });
});

it('requires the selected account and never presents an unrequested write action', async () => {
  const input = await fixture();
  const registration = await request(app)
    .post('/auth/mcp/oauth/register')
    .send({
      client_name: 'Read-only MCP client',
      redirect_uris: [input.redirectUri],
      token_endpoint_auth_method: 'none',
    });
  const clientId = registration.body.client_id as string;

  const readOnlyConsent = await request(app)
    .get('/auth/mcp/oauth/consent')
    .set('authorization', 'Bearer user-session')
    .query({
      clientId,
      redirectUri: input.redirectUri,
      resource: input.resource,
      scope: 'resource.read',
      accountId: principalUserId,
    });
  expect(readOnlyConsent.status).toBe(200);
  expect(readOnlyConsent.body.context).toMatchObject({
    account: { id: principalUserId },
    resource: { appId: input.appId, uri: input.resource },
    capabilities: ['resource.read'],
    writeActions: [],
  });

  const mismatchedAccount = await request(app)
    .get('/auth/mcp/oauth/consent')
    .set('authorization', 'Bearer user-session')
    .query({
      clientId,
      redirectUri: input.redirectUri,
      resource: input.resource,
      scope: 'resource.read',
      accountId: 'another-account',
    });
  expect(mismatchedAccount.status).toBe(403);
  expect(mismatchedAccount.body).toMatchObject({ error: 'access_denied' });
});

it('grants only the resource scopes from a request that names other Oxy scopes too', async () => {
  const input = await fixture();
  const registration = await request(app)
    .post('/auth/mcp/oauth/register')
    .send({
      client_name: 'Union scope MCP client',
      redirect_uris: [input.redirectUri],
      token_endpoint_auth_method: 'none',
    });
  const clientId = registration.body.client_id as string;
  const query = {
    clientId,
    redirectUri: input.redirectUri,
    resource: input.resource,
    accountId: principalUserId,
  };

  const mixed = await request(app)
    .get('/auth/mcp/oauth/consent')
    .set('authorization', 'Bearer user-session')
    .query({ ...query, scope: 'resource.read commerce.search email.send' });
  expect(mixed.status).toBe(200);
  expect(mixed.body.context.capabilities).toEqual(['resource.read']);

  const unsupported = await request(app)
    .get('/auth/mcp/oauth/consent')
    .set('authorization', 'Bearer user-session')
    .query({ ...query, scope: 'commerce.search email.send' });
  expect(unsupported.status).toBe(400);
  expect(unsupported.body).toMatchObject({ error: 'invalid_scope' });
});

/** Register a client and run the consent + code exchange for the fixture's owner. */
async function issueAccessToken(
  input: Awaited<ReturnType<typeof fixture>>,
  scope = 'resource.read',
): Promise<string> {
  const registration = await request(app)
    .post('/auth/mcp/oauth/register')
    .send({
      client_name: 'Viewer graph MCP client',
      redirect_uris: [input.redirectUri],
      token_endpoint_auth_method: 'none',
    });
  const clientId = registration.body.client_id as string;
  const verifier = 'v'.repeat(64);
  const authorization = await request(app)
    .post('/auth/mcp/oauth/authorize')
    .set('authorization', 'Bearer user-session')
    .send({
      responseType: 'code',
      clientId,
      redirectUri: input.redirectUri,
      resource: input.resource,
      scope,
      accountId: principalUserId,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
    });
  expect(authorization.status).toBe(200);
  const token = await request(app).post('/auth/mcp/oauth/token').type('form').send({
    grant_type: 'authorization_code',
    code: authorization.body.code,
    client_id: clientId,
    redirect_uri: input.redirectUri,
    code_verifier: verifier,
    resource: input.resource,
  });
  expect(token.status).toBe(200);
  return token.body.access_token as string;
}

describe('POST /auth/mcp/oauth/connections/viewer-graph', () => {
  it('answers the connected account its own blocks, only for the resource this service registered', async () => {
    const input = await fixture();
    const viewerId = principalUserId;
    const [blocked] = await getDb()
      .insert(users)
      .values({
        username: `mcp-blocked-${randomUUID()}`,
        nameDisplay: 'Blocked account',
        color: 'teal',
      })
      .returning({ id: users.id });
    await getDb().insert(blocks).values({ userId: viewerId, blockedId: blocked.id });
    const accessToken = await issueAccessToken(input);

    const graph = await request(app)
      .post('/auth/mcp/oauth/connections/viewer-graph')
      .set('authorization', 'Bearer service-token')
      .send({ token: accessToken });
    expect(graph.status).toBe(200);
    expect(graph.headers['cache-control']).toBe('no-store');
    expect(graph.body.account_id).toBe(viewerId);
    expect(graph.body.graph).toMatchObject({ blockedIds: [blocked.id], restrictedIds: [] });

    // A different application's service credential cannot read this viewer's
    // graph with the token: the resource belongs to the fixture's application.
    const owningApplicationId = serviceApplicationId;
    await fixture();
    const foreign = await request(app)
      .post('/auth/mcp/oauth/connections/viewer-graph')
      .set('authorization', 'Bearer service-token')
      .send({ token: accessToken });
    expect(foreign.status).toBe(401);
    expect(foreign.body).toMatchObject({ error: 'invalid_grant' });
    expect(foreign.body).not.toHaveProperty('graph');
    serviceApplicationId = owningApplicationId;
    principalUserId = viewerId;

    // Revoking the grant ends the read on the very next call.
    await getDb()
      .update(mcpOauthGrants)
      .set({ revokedAt: new Date() })
      .where(eq(mcpOauthGrants.effectiveAccountId, viewerId));
    const revoked = await request(app)
      .post('/auth/mcp/oauth/connections/viewer-graph')
      .set('authorization', 'Bearer service-token')
      .send({ token: accessToken });
    expect(revoked.status).toBe(401);
    expect(revoked.body).not.toHaveProperty('graph');
  });

  it('refuses a token that is not a live MCP access token', async () => {
    await fixture();
    const response = await request(app)
      .post('/auth/mcp/oauth/connections/viewer-graph')
      .set('authorization', 'Bearer service-token')
      .send({ token: 'not-a-token' });
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ error: 'invalid_grant' });
  });
});

describe('POST /auth/mcp/oauth/app-permissions', () => {
  /** Declare `key` on `applicationId` and grant it to `userId`; returns the grant id. */
  async function grantRole(applicationId: string, userId: string, key: string): Promise<string> {
    const [permission] = await getDb()
      .insert(applicationRolePermissions)
      .values({ applicationId, key, description: `Test permission ${key}` })
      .returning({ id: applicationRolePermissions.id });
    const [grant] = await getDb()
      .insert(applicationRoleGrants)
      .values({ permissionId: permission.id, userId })
      .returning({ id: applicationRoleGrants.id });
    return grant.id;
  }

  async function declareRole(applicationId: string, key: string): Promise<void> {
    await getDb()
      .insert(applicationRolePermissions)
      .values({ applicationId, key, description: `Test permission ${key}` });
  }

  function appPermissions(token: string) {
    return request(app)
      .post('/auth/mcp/oauth/app-permissions')
      .set('authorization', 'Bearer service-token')
      .send({ token });
  }

  it("answers the token's person with the calling application's live grants only", async () => {
    const input = await fixture();
    const personId = principalUserId;
    const owningApplicationId = serviceApplicationId;
    const owningCredentialId = serviceCredentialId;
    const grantId = await grantRole(owningApplicationId, personId, 'site.content.manage');
    await declareRole(owningApplicationId, 'site.billing.manage');
    const accessToken = await issueAccessToken(input);

    // Another application's grant to the same person is never part of the answer.
    await fixture();
    await grantRole(serviceApplicationId, personId, 'other.content.manage');
    serviceApplicationId = owningApplicationId;
    serviceCredentialId = owningCredentialId;
    principalUserId = personId;

    const held = await appPermissions(accessToken);
    expect(held.status).toBe(200);
    expect(held.headers['cache-control']).toBe('no-store');
    expect(held.body).toEqual({
      applicationId: owningApplicationId,
      userId: personId,
      permissions: ['site.content.manage'],
    });

    // A revoked role grant is gone on the very next call.
    await getDb()
      .update(applicationRoleGrants)
      .set({ revokedAt: new Date(), revokedByUserId: personId })
      .where(eq(applicationRoleGrants.id, grantId));
    const revoked = await appPermissions(accessToken);
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({
      applicationId: owningApplicationId,
      userId: personId,
      permissions: [],
    });
  });

  it("is roles/me's answer: the same resolver, the same permissions for the same person", async () => {
    const input = await fixture();
    const personId = principalUserId;
    const applicationId = serviceApplicationId;
    const grantId = await grantRole(applicationId, personId, 'site.content.manage');
    await grantRole(applicationId, personId, 'site.billing.manage');
    // A key held by role over the owning account (ADR 0056): the fixture's
    // application is owned by the person's own account, so they are its owner.
    await getDb()
      .insert(applicationRolePermissions)
      .values({
        applicationId,
        key: 'site.desk.operate',
        description: 'Role-held test permission',
        heldByAccountRoles: ['owner', 'admin'],
      });
    const accessToken = await issueAccessToken(input);

    const compare = async () => {
      const session = await request(app)
        .get(`/applications/${applicationId}/roles/me`)
        .set('authorization', 'Bearer user-session');
      const mcp = await appPermissions(accessToken);
      expect(session.status).toBe(200);
      expect(mcp.status).toBe(200);
      expect(mcp.body).toEqual(session.body);
      return mcp.body.permissions as string[];
    };
    expect(await compare()).toEqual([
      'site.billing.manage',
      'site.content.manage',
      'site.desk.operate',
    ]);

    await getDb()
      .update(applicationRoleGrants)
      .set({ revokedAt: new Date(), revokedByUserId: personId })
      .where(eq(applicationRoleGrants.id, grantId));
    expect(await compare()).toEqual(['site.billing.manage', 'site.desk.operate']);
  });

  it("refuses another application's service, a revoked grant and a non-token", async () => {
    const input = await fixture();
    const personId = principalUserId;
    const owningApplicationId = serviceApplicationId;
    const owningCredentialId = serviceCredentialId;
    await grantRole(owningApplicationId, personId, 'site.content.manage');
    const accessToken = await issueAccessToken(input);

    // The token's resource belongs to the fixture's application: another
    // application's credential learns nothing about its grants.
    await fixture();
    const foreign = await appPermissions(accessToken);
    expect(foreign.status).toBe(401);
    expect(foreign.body).toMatchObject({ error: 'invalid_grant' });
    expect(foreign.body).not.toHaveProperty('permissions');
    serviceApplicationId = owningApplicationId;
    serviceCredentialId = owningCredentialId;
    principalUserId = personId;

    const garbage = await appPermissions('not-a-token');
    expect(garbage.status).toBe(401);
    expect(garbage.body).toMatchObject({ error: 'invalid_grant' });

    await getDb()
      .update(mcpOauthGrants)
      .set({ revokedAt: new Date() })
      .where(eq(mcpOauthGrants.effectiveAccountId, personId));
    const revoked = await appPermissions(accessToken);
    expect(revoked.status).toBe(401);
    expect(revoked.body).toMatchObject({ error: 'invalid_grant' });
    expect(revoked.body).not.toHaveProperty('permissions');
  });

  it("answers for the token's person while the connection acts as a linked account", async () => {
    const input = await fixture();
    const personId = principalUserId;
    const personSessionId = approvingSessionId;
    const owningApplicationId = serviceApplicationId;
    await grantRole(owningApplicationId, personId, 'site.content.manage');
    const accessToken = await issueAccessToken(input);

    // Somebody else, holding a different key, links their own account.
    const [other] = await getDb()
      .insert(users)
      .values({ username: `mcp-linked-${randomUUID()}`, nameDisplay: 'Linked', color: 'teal' })
      .returning({ id: users.id });
    await grantRole(owningApplicationId, other.id, 'site.billing.manage');
    const intent = await request(app)
      .post('/auth/mcp/oauth/connections/link-intent')
      .set('authorization', 'Bearer service-token')
      .send({ token: accessToken });
    expect(intent.status).toBe(200);
    const secret = new URL(intent.body.link_url as string).searchParams.get('intent');
    principalUserId = other.id;
    approvingSessionId = randomUUID();
    await getDb()
      .insert(sessions)
      .values({
        sessionId: approvingSessionId,
        userId: other.id,
        deviceId: randomUUID(),
        deviceType: 'web',
        platform: 'web',
        accessToken: randomUUID(),
        refreshToken: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const approved = await request(app)
      .post('/auth/mcp/oauth/connections/link/approve')
      .set('authorization', 'Bearer user-session')
      .send({ intent: secret });
    expect(approved.status).toBe(200);
    principalUserId = personId;
    approvingSessionId = personSessionId;

    const switched = await request(app)
      .post('/auth/mcp/oauth/connections/active')
      .set('authorization', 'Bearer service-token')
      .send({ token: accessToken, account_id: other.id });
    expect(switched.status).toBe(200);
    expect(switched.body.connection.active_account_id).toBe(other.id);

    // The linked account lends its data, never its approver's operator keys.
    const held = await appPermissions(accessToken);
    expect(held.status).toBe(200);
    expect(held.body).toEqual({
      applicationId: owningApplicationId,
      userId: personId,
      permissions: ['site.content.manage'],
    });
  });
});

describe('POST /auth/mcp/oauth/connections/follow', () => {
  async function localUser(type: 'local' | 'federated' = 'local'): Promise<string> {
    const [row] = await getDb()
      .insert(users)
      .values({
        username: `mcp-follow-${randomUUID()}`,
        nameDisplay: 'Follow target',
        color: 'teal',
        type,
      })
      .returning({ id: users.id });
    return row.id;
  }

  async function follows(followerId: string, followedId: string): Promise<boolean> {
    const rows = await getDb()
      .select({ id: userFollows.id })
      .from(userFollows)
      .where(and(eq(userFollows.followerId, followerId), eq(userFollows.followedId, followedId)));
    return rows.length > 0;
  }

  function follow(body: Record<string, unknown>) {
    return request(app)
      .post('/auth/mcp/oauth/connections/follow')
      .set('authorization', 'Bearer service-token')
      .send(body);
  }

  it('moves the served account’s own follow edge for a consented write tool, idempotently', async () => {
    const input = await fixture();
    const viewerId = principalUserId;
    const target = await localUser();
    const token = await issueAccessToken(input, 'resource.read resource.write');

    const first = await follow({
      token,
      tool: 'updateResource',
      target_user_id: target,
      action: 'follow',
    });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      account_id: viewerId,
      target_user_id: target,
      action: 'follow',
      changed: true,
    });
    expect(await follows(viewerId, target)).toBe(true);

    const again = await follow({
      token,
      tool: 'updateResource',
      target_user_id: target,
      action: 'follow',
    });
    expect(again.body).toMatchObject({ changed: false });

    const undo = await follow({
      token,
      tool: 'updateResource',
      target_user_id: target,
      action: 'unfollow',
    });
    expect(undo.body).toMatchObject({ action: 'unfollow', changed: true });
    expect(await follows(viewerId, target)).toBe(false);
  });

  it('refuses a token whose consent does not cover a write tool', async () => {
    const input = await fixture();
    const viewerId = principalUserId;
    const target = await localUser();
    const readOnly = await issueAccessToken(input, 'resource.read');

    for (const tool of ['updateResource', 'readResource', 'not-a-tool']) {
      const response = await follow({
        token: readOnly,
        tool,
        target_user_id: target,
        action: 'follow',
      });
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: 'invalid_scope' });
    }
    expect(await follows(viewerId, target)).toBe(false);
  });

  it('refuses a federated target, the account itself, and another application', async () => {
    const input = await fixture();
    const viewerId = principalUserId;
    const token = await issueAccessToken(input, 'resource.read resource.write');
    const federated = await localUser('federated');

    const remote = await follow({
      token,
      tool: 'updateResource',
      target_user_id: federated,
      action: 'follow',
    });
    expect(remote.status).toBe(409);
    expect(await follows(viewerId, federated)).toBe(false);

    const self = await follow({
      token,
      tool: 'updateResource',
      target_user_id: viewerId,
      action: 'follow',
    });
    expect(self.status).toBe(400);

    const target = await localUser();
    const owningApplicationId = serviceApplicationId;
    await fixture();
    const foreign = await follow({
      token,
      tool: 'updateResource',
      target_user_id: target,
      action: 'follow',
    });
    expect(foreign.status).toBe(401);
    expect(await follows(viewerId, target)).toBe(false);
    serviceApplicationId = owningApplicationId;
    principalUserId = viewerId;
  });
});
