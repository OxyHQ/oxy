import { inviteGuardian, acceptInvitation } from '../supervision.service';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { userAuthMethods } from '../../db/schema/userAuthMethods';
import { accountClosureFences } from '../../db/schema/accountClosureFences';
import { mcpOauthGrants, mcpOauthRefreshTokens } from '../../db/schema/mcpOAuth';
import { accountMembers } from '../../db/schema/accountMembers';
import type { AgentKeyBinding } from '../agentKeyAuthority.service';
import type { AppCapabilityCatalog } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appCapabilityCatalogRegistrations } from '../../db/schema/agency';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import {
  MCP_REFRESH_RETRY_GRACE_SECONDS,
  McpOAuthError,
  authorizeMcpConnection,
  exchangeMcpAuthorizationCode,
  introspectMcpAccessToken,
  refreshMcpAccessToken,
  registerMcpClient,
  resolveMcpResource,
  resolveLiveMcpAccessToken,
} from '../mcpOAuth.service';

const keyPair = generateKeyPairSync('ed25519');
const originalKeyId = process.env.CAPABILITY_TICKET_SIGNING_KEY_ID;
const originalPrivateKey = process.env.CAPABILITY_TICKET_SIGNING_PRIVATE_KEY;
const originalApiUrl = process.env.OXY_API_URL;

beforeAll(async () => {
  process.env.CAPABILITY_TICKET_SIGNING_KEY_ID = 'mcp-oauth-test';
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

async function fixture() {
  const [owner] = await insertAccountFixtures({ color: 'teal' }, { id: users.id });
  const appSlug = `mcp-${randomUUID()}`;
  const resource = `https://${appSlug}.example.test`;
  const [application] = await getDb()
    .insert(applications)
    .values({
      name: `MCP resource ${randomUUID()}`,
      ownerAccountId: owner.id,
      status: 'active',
      isInternal: true,
      scopes: ['catalogs:write'],
      capabilities: [`catalog:${appSlug}`],
    })
    .returning({ id: applications.id });
  const [credential] = await getDb()
    .insert(applicationCredentials)
    .values({
      applicationId: application.id,
      name: 'MCP service credential',
      publicKey: `oxy_dk_${randomUUID()}`,
      secretHash: 'test-only-secret-hash',
      type: 'service',
      environment: 'production',
      scopes: ['catalogs:write'],
      status: 'active',
    })
    .returning({ id: applicationCredentials.id });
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
      digest: '0'.repeat(64),
      signature: 'test-signature',
      registeredByApplicationId: application.id,
      registeredByCredentialId: credential.id,
      deployedAt: new Date(),
      active: true,
    });
  const redirectUri = 'http://127.0.0.1:43123/oauth/callback';
  const client = await registerMcpClient({
    clientName: 'MCP test client',
    redirectUris: [redirectUri],
    grantTypes: ['authorization_code', 'refresh_token'],
  });
  return {
    ownerId: owner.id,
    applicationId: application.id,
    resource,
    redirectUri,
    client,
    descriptor: await resolveMcpResource(resource),
  };
}

describe('external MCP OAuth authority', () => {
  it('binds code, token and introspection to the exact client, account and resource', async () => {
    const input = await fixture();
    const verifier = 'v'.repeat(64);
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const authorization = await authorizeMcpConnection({
      principalUserId: input.ownerId,
      effectiveAccountId: input.ownerId,
      client: input.client,
      descriptor: input.descriptor,
      redirectUri: input.redirectUri,
      codeChallenge,
      scopes: ['resource.read'],
    });

    await expect(
      exchangeMcpAuthorizationCode({
        code: authorization.code,
        clientId: input.client.clientId,
        redirectUri: input.redirectUri,
        codeVerifier: verifier,
        resource: 'https://other.example.test',
      }),
    ).rejects.toBeInstanceOf(McpOAuthError);

    const tokens = await exchangeMcpAuthorizationCode({
      code: authorization.code,
      clientId: input.client.clientId,
      redirectUri: input.redirectUri,
      codeVerifier: verifier,
      resource: input.resource,
    });
    const introspection = await introspectMcpAccessToken(tokens.access_token, input.applicationId);
    expect(introspection?.claims).toMatchObject({
      sub: input.ownerId,
      account_id: input.ownerId,
      client_id: input.client.clientId,
      resource: input.resource,
      aud: input.descriptor.audience,
      scope: 'resource.read',
    });
    // A connection that was never widened still reports itself, with the token's
    // own account as its only member and the one being acted as.
    expect(introspection?.connection).toMatchObject({
      origin_account_id: input.ownerId,
      active_account_id: input.ownerId,
      accounts: [{ account_id: input.ownerId, is_origin: true }],
    });
    await expect(
      introspectMcpAccessToken(tokens.access_token, 'other-application'),
    ).resolves.toBeNull();
  });

  async function issuedFirstTokens() {
    const input = await fixture();
    const verifier = 'r'.repeat(64);
    const authorization = await authorizeMcpConnection({
      principalUserId: input.ownerId,
      effectiveAccountId: input.ownerId,
      client: input.client,
      descriptor: input.descriptor,
      redirectUri: input.redirectUri,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      scopes: ['resource.read'],
    });
    const first = await exchangeMcpAuthorizationCode({
      code: authorization.code,
      clientId: input.client.clientId,
      redirectUri: input.redirectUri,
      codeVerifier: verifier,
      resource: input.resource,
    });
    const refresh = (token: string) =>
      refreshMcpAccessToken({
        refreshToken: token,
        clientId: input.client.clientId,
        resource: input.resource,
      });
    const live = async (accessToken: string) =>
      (await introspectMcpAccessToken(accessToken, input.applicationId)) !== null;
    const markSpent = (token: string, secondsAgo: number) =>
      getDb()
        .update(mcpOauthRefreshTokens)
        .set({ usedAt: new Date(Date.now() - secondsAgo * 1_000) })
        .where(
          eq(mcpOauthRefreshTokens.tokenHash, createHash('sha256').update(token).digest('hex')),
        );
    return { first, refresh, live, markSpent };
  }

  it('rotates refresh tokens', async () => {
    const { first, refresh, live } = await issuedFirstTokens();
    const second = await refresh(first.refresh_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    await expect(live(second.access_token)).resolves.toBe(true);
  });

  it('answers a retry of a spent refresh token whose reply was lost with a fresh pair', async () => {
    const { first, refresh, live } = await issuedFirstTokens();
    // The reply to this call never reaches the client...
    const lost = await refresh(first.refresh_token);
    // ...which retries with the only token it still holds.
    const retried = await refresh(first.refresh_token);
    expect(retried.refresh_token).not.toBe(lost.refresh_token);
    await expect(live(retried.access_token)).resolves.toBe(true);
    // The grant survived, and the client carries on from the pair it did receive.
    const next = await refresh(retried.refresh_token);
    await expect(live(next.access_token)).resolves.toBe(true);
  });

  it('retires the pair a lost reply carried when the spent token is retried', async () => {
    const { first, refresh, live } = await issuedFirstTokens();
    const lost = await refresh(first.refresh_token);
    const retried = await refresh(first.refresh_token);

    // Only one chain survives a retry: the lost pair is dead, the retried one lives.
    await expect(live(lost.access_token)).resolves.toBe(false);
    await expect(live(retried.access_token)).resolves.toBe(true);
    const next = await refresh(retried.refresh_token);
    await expect(live(next.access_token)).resolves.toBe(true);
  });

  it('revokes the whole grant when the pair a retry retired is presented', async () => {
    // Whoever holds the "lost" pair is not the client that retried: a stolen
    // spent token replayed in the grace window must not leave two live chains.
    const { first, refresh, live } = await issuedFirstTokens();
    const lost = await refresh(first.refresh_token);
    const retried = await refresh(first.refresh_token);

    await expect(refresh(lost.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(live(retried.access_token)).resolves.toBe(false);
    await expect(refresh(retried.refresh_token)).rejects.toMatchObject({
      code: 'invalid_grant',
    });
  });

  it('answers concurrent retries of one spent token with a single live chain', async () => {
    const { first, refresh, live } = await issuedFirstTokens();
    await refresh(first.refresh_token);
    const [parent] = await getDb()
      .select({ id: mcpOauthRefreshTokens.id })
      .from(mcpOauthRefreshTokens)
      .where(
        eq(
          mcpOauthRefreshTokens.tokenHash,
          createHash('sha256').update(first.refresh_token).digest('hex'),
        ),
      );

    const retries = await Promise.all(
      Array.from({ length: 4 }, () => refresh(first.refresh_token)),
    );

    const successors = await getDb()
      .select({ revokedAt: mcpOauthRefreshTokens.revokedAt })
      .from(mcpOauthRefreshTokens)
      .where(eq(mcpOauthRefreshTokens.parentTokenId, parent.id));
    expect(successors).toHaveLength(5);
    expect(successors.filter((row) => row.revokedAt === null)).toHaveLength(1);
    const liveAccess = await Promise.all(retries.map((pair) => live(pair.access_token)));
    expect(liveAccess.filter(Boolean)).toHaveLength(1);
  });

  it('refuses a replay of the spent token while its successor is being refreshed', async () => {
    // The successor's refresh holds its row and has not committed when the
    // replay of the spent parent arrives: the replay must not get a pair.
    const { first, refresh } = await issuedFirstTokens();
    const successor = await refresh(first.refresh_token);
    const successorHash = createHash('sha256').update(successor.refresh_token).digest('hex');

    let replay: Promise<unknown> | undefined;
    await getDb().transaction(async (tx) => {
      await tx
        .update(mcpOauthRefreshTokens)
        .set({ usedAt: new Date() })
        .where(eq(mcpOauthRefreshTokens.tokenHash, successorHash));
      replay = refresh(first.refresh_token).then(
        (pair) => ({ pair }),
        (error: unknown) => ({ error }),
      );
      // Long enough for the replay to reach the successor's locked row.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    await expect(replay).resolves.toMatchObject({ error: { code: 'invalid_grant' } });
  });

  it('revokes the whole grant when a spent refresh token is replayed after its successor was used', async () => {
    const { first, refresh, live } = await issuedFirstTokens();
    const second = await refresh(first.refresh_token);
    await refresh(second.refresh_token);

    await expect(refresh(first.refresh_token)).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    await expect(live(second.access_token)).resolves.toBe(false);
  });

  it('revokes the whole grant when a spent refresh token is replayed after the grace window', async () => {
    const { first, refresh, live, markSpent } = await issuedFirstTokens();
    const second = await refresh(first.refresh_token);
    await markSpent(first.refresh_token, MCP_REFRESH_RETRY_GRACE_SECONDS + 1);

    await expect(refresh(first.refresh_token)).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    await expect(live(second.access_token)).resolves.toBe(false);
  });
});

async function autonomousFixture() {
  const f = await fixture();
  await getDb().update(users).set({ kind: 'bot' }).where(eq(users.id, f.ownerId));
  const keys = await getDb()
    .insert(userAuthMethods)
    .values(
      ['A', 'B'].map((label) => ({
        userId: f.ownerId,
        type: 'agent_key' as const,
        methodPublicKey: `fixture-${randomUUID()}`,
        label,
        enrollmentMethod: 'governor' as const,
      })),
    )
    .returning({ id: userAuthMethods.id });
  const binding = (index: number): AgentKeyBinding => ({
    authMethodId: keys[index].id,
    authMethodOwnerId: f.ownerId,
  });
  const verifier = 'b'.repeat(64);
  const approve = (authMethod?: AgentKeyBinding, accountId = f.ownerId) =>
    authorizeMcpConnection({
      principalUserId: f.ownerId,
      effectiveAccountId: accountId,
      authMethod,
      client: f.client,
      descriptor: f.descriptor,
      redirectUri: f.redirectUri,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      scopes: ['resource.read'],
    });
  const exchange = (code: string) =>
    exchangeMcpAuthorizationCode({
      code,
      clientId: f.client.clientId,
      redirectUri: f.redirectUri,
      codeVerifier: verifier,
      resource: f.resource,
    });
  return { ...f, keys, binding, approve, exchange };
}

it('agent A revocation and B reapproval never rebind old MCP tokens or widen their scopes/resource', async () => {
  const f = await autonomousFixture();
  await expect(f.approve()).rejects.toMatchObject({ code: 'access_denied' });
  const a = await f.exchange((await f.approve(f.binding(0))).code);
  const original = await resolveLiveMcpAccessToken(a.access_token, f.applicationId);
  expect(original?.grant.authMethodId).toBe(f.keys[0].id);
  expect(original?.claims).toMatchObject({
    sub: f.ownerId,
    account_id: f.ownerId,
    resource: f.resource,
    scope: 'resource.read',
  });
  const pendingA = await f.approve(f.binding(0));
  await getDb()
    .update(userAuthMethods)
    .set({ revokedAt: new Date() })
    .where(eq(userAuthMethods.id, f.keys[0].id));
  await expect(f.exchange(pendingA.code)).rejects.toMatchObject({
    code: 'invalid_grant',
  });
  expect(await introspectMcpAccessToken(a.access_token, f.applicationId)).toBeNull();
  await expect(
    refreshMcpAccessToken({
      refreshToken: a.refresh_token,
      clientId: f.client.clientId,
      resource: f.resource,
    }),
  ).rejects.toMatchObject({ code: 'invalid_grant' });
  const b = await f.exchange((await f.approve(f.binding(1))).code);
  const replacement = await resolveLiveMcpAccessToken(b.access_token, f.applicationId);
  expect(replacement?.grant.id).not.toBe(original?.grant.id);
  expect(replacement?.grant.authMethodId).toBe(f.keys[1].id);
  expect(replacement?.claims).toMatchObject({
    sub: f.ownerId,
    account_id: f.ownerId,
    resource: f.resource,
    scope: 'resource.read',
  });
  expect(await introspectMcpAccessToken(a.access_token, f.applicationId)).toBeNull();
  expect(await resolveLiveMcpAccessToken(b.access_token, 'another-app')).toBeNull();
  const grants = await getDb()
    .select()
    .from(mcpOauthGrants)
    .where(eq(mcpOauthGrants.principalUserId, f.ownerId));
  expect(grants).toHaveLength(2);
  expect(grants.find((g) => g.authMethodId === f.keys[0].id)?.revokedAt).not.toBeNull();
  await getDb().insert(accountClosureFences).values({ accountId: f.ownerId });
  expect(await resolveLiveMcpAccessToken(b.access_token, f.applicationId)).toBeNull();
  await expect(f.approve(f.binding(1))).rejects.toMatchObject({
    code: 'access_denied',
  });
});

it('agent MCP acting as another account still requires current membership and exact principal ownership', async () => {
  const f = await autonomousFixture();
  const [org] = await insertAccountFixtures({ kind: 'organization' }, { id: users.id });
  await expect(f.approve(f.binding(0), org.id)).rejects.toMatchObject({
    code: 'access_denied',
  });
  await getDb().insert(accountMembers).values({
    accountId: org.id,
    memberUserId: f.ownerId,
    role: 'admin',
    status: 'active',
  });
  const tokens = await f.exchange((await f.approve(f.binding(0), org.id)).code);
  expect(
    (await resolveLiveMcpAccessToken(tokens.access_token, f.applicationId))?.claims,
  ).toMatchObject({ sub: f.ownerId, account_id: org.id });
  await expect(
    f.approve({ ...f.binding(0), authMethodOwnerId: org.id }, org.id),
  ).rejects.toMatchObject({ statusCode: 401 });
  const live = await resolveLiveMcpAccessToken(tokens.access_token, f.applicationId);
  if (!live) throw new Error('Expected live MCP authority');
  await expect(
    getDb()
      .update(mcpOauthGrants)
      .set({ principalUserId: org.id })
      .where(eq(mcpOauthGrants.id, live.grant.id)),
  ).rejects.toMatchObject({ cause: { code: '23503' } });
  await getDb().delete(accountMembers).where(eq(accountMembers.accountId, org.id));
  expect(await resolveLiveMcpAccessToken(tokens.access_token, f.applicationId)).toBeNull();
});

it('invalidates an existing adult MCP connection when its human principal enrolls in supervision', async () => {
  const f = await fixture();
  const verifier = 'v'.repeat(43);
  const approved = await authorizeMcpConnection({
    principalUserId: f.ownerId,
    effectiveAccountId: f.ownerId,
    client: f.client,
    descriptor: f.descriptor,
    redirectUri: f.redirectUri,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    scopes: ['resource.read'],
  });
  const tokens = await exchangeMcpAuthorizationCode({
    code: approved.code,
    clientId: f.client.clientId,
    redirectUri: f.redirectUri,
    codeVerifier: verifier,
    resource: f.resource,
  });
  expect(await resolveLiveMcpAccessToken(tokens.access_token, f.applicationId)).not.toBeNull();
  const [guardian] = await insertAccountFixtures({}, { id: users.id });
  await acceptInvitation((await inviteGuardian(f.ownerId, guardian.id)).id, guardian.id);
  expect(await resolveLiveMcpAccessToken(tokens.access_token, f.applicationId)).toBeNull();
});
