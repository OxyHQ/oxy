import { isSupervised } from './supervisionPolicy.service';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, inArray, isNotNull, isNull, sql } from '@oxy.so/db/drizzle';
import {
  issueMcpAccessToken,
  validateMcpAccessTokenClaims,
  verifyMcpAccessTokenSignature,
  type McpAccessTokenClaims,
} from '@oxy.so/mcp';
import type {
  CatalogTool,
  McpOAuthClientApplication,
  McpOAuthConsentResponse,
  PublicApplicationResponse,
} from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../config/postgres';
import { capabilityTicketSigningConfig } from '../config/capabilityTicketSigning';
import {
  mcpOauthAccessTokens,
  mcpOauthAuthorizationCodes,
  mcpOauthClients,
  mcpOauthGrants,
  mcpOauthRefreshTokens,
  type McpOauthClientRow,
  type McpOauthGrantRow,
} from '../db/schema/mcpOAuth';
import { applications } from '../db/schema/applications';
import { users } from '../db/schema/users';
import accountService from './account.service';
import {
  readLiveAgentKey,
  lockLiveAgentKeyForAuthorization,
  type AgentKeyBinding,
} from './agentKeyAuthority.service';
import { listActiveCapabilityCatalogs } from './capabilityCatalog.service';
import {
  resolveMcpConnectionContext,
  revokeMcpConnectionMemberships,
  type McpActiveAccountActor,
  type McpConnectionState,
} from './mcpConnection.service';
import { composeDisplayName } from '../utils/displayName';
import { serializePublicApplication } from '../utils/serializeApplication';
import { trimTrailingSlashes } from '../utils/slashes';

export const MCP_AUTHORIZATION_CODE_TTL_SECONDS = 5 * 60;
export const MCP_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const MCP_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
/**
 * How long after a refresh token is spent the same token may be presented once
 * more without being treated as theft. Refresh tokens rotate, so a client whose
 * refresh response was lost (a 502 or a dropped connection after the server had
 * already committed) holds only the spent token and can do nothing but retry
 * with it. Within this window, and only while nobody has used the token issued
 * in reply, that retry is answered with a fresh pair; after it, or once the
 * successor has been used, a spent token is a replay and revokes the grant.
 */
export const MCP_REFRESH_RETRY_GRACE_SECONDS = 5 * 60;

const AUTHORIZATION_CODE_PREFIX = 'oxy_mac_';
const REFRESH_TOKEN_PREFIX = 'oxy_mrt_';
const CLIENT_ID_PREFIX = 'oxy_mcp_';

export class McpOAuthError extends Error {
  constructor(
    public readonly code:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'invalid_scope'
      | 'unsupported_grant_type'
      | 'access_denied',
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'McpOAuthError';
  }
}

export interface McpResourceDescriptor {
  readonly appSlug: string;
  readonly audience: string;
  readonly resource: string;
  readonly scopes: readonly string[];
  readonly registeredByApplicationId: string;
  readonly application: PublicApplicationResponse;
  readonly tools: readonly CatalogTool[];
}

export interface McpTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
  resource: string;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function opaque(prefix: string): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

function equalStrings(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function canonicalMcpResource(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpOAuthError('invalid_request', 'resource must be an absolute URI');
  }
  const loopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new McpOAuthError('invalid_request', 'resource must use HTTPS outside local development');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new McpOAuthError(
      'invalid_request',
      'resource cannot contain credentials, query or fragment',
    );
  }
  const pathname = url.pathname === '/' ? '' : trimTrailingSlashes(url.pathname);
  return `${url.origin}${pathname}`;
}

export function normalizeMcpScopes(value: string | readonly string[] | undefined): string[] {
  const source: readonly string[] = typeof value === 'string' ? value.split(/\s+/) : (value ?? []);
  return [...new Set(source.map((scope) => scope.trim()).filter(Boolean))].sort();
}

export function validateMcpRedirectUri(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpOAuthError('invalid_request', 'redirect_uri must be an absolute URI');
  }
  const loopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.hash || url.username || url.password) {
    throw new McpOAuthError(
      'invalid_request',
      'redirect_uri cannot contain credentials or a fragment',
    );
  }
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new McpOAuthError(
      'invalid_request',
      'redirect_uri must use HTTPS or an HTTP loopback address',
    );
  }
  return value;
}

export function mcpRedirectUriAllowed(client: McpOauthClientRow, redirectUri: string): boolean {
  return client.redirectUris.some((registered) => equalStrings(registered, redirectUri));
}

export async function resolveMcpResource(resource: string): Promise<McpResourceDescriptor> {
  const canonical = canonicalMcpResource(resource);
  const registrations = await listActiveCapabilityCatalogs();
  const registration = registrations.find((entry) => {
    const registered = entry.catalog.externalMcp?.resource;
    return registered !== undefined && canonicalMcpResource(registered) === canonical;
  });
  if (!registration?.catalog.externalMcp) {
    throw new McpOAuthError('invalid_request', 'resource is not a registered Oxy MCP server');
  }
  const [application] = await getDb()
    .select({
      id: applications.id,
      name: applications.name,
      description: applications.description,
      icon: applications.icon,
      websiteUrl: applications.websiteUrl,
      privacyPolicyUrl: applications.privacyPolicyUrl,
      termsUrl: applications.termsUrl,
      type: applications.type,
      isOfficial: applications.isOfficial,
      isInternal: applications.isInternal,
      scopes: applications.scopes,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, registration.registeredByApplicationId),
        eq(applications.status, 'active'),
      ),
    )
    .limit(1);
  if (!application) {
    throw new McpOAuthError('invalid_request', 'resource application is not active');
  }
  const tools = registration.catalog.tools.filter((tool) => tool.exposure.includes('mcp'));
  const scopes = [...new Set(tools.flatMap((tool) => tool.requiredCapabilities))].sort();
  return {
    appSlug: registration.appSlug,
    audience: registration.audience,
    resource: canonicalMcpResource(registration.catalog.externalMcp.resource),
    scopes,
    registeredByApplicationId: registration.registeredByApplicationId,
    application: serializePublicApplication(application),
    tools,
  };
}

/**
 * Resolve an explicit scope request from an MCP client against the resource's
 * registered ceiling, the same rule every external OAuth request follows
 * (ADR 0031): unknown or unregistered scopes are dropped, and a request whose
 * intersection is empty is refused. Clients commonly request the union of
 * every scope the issuer advertises, so the request must not fail merely
 * because part of it belongs to another Oxy resource. The consent screen shows
 * exactly the scopes this returns.
 */
export function resolveMcpRequestedScopes(
  requested: readonly string[],
  descriptor: McpResourceDescriptor,
): string[] {
  const normalized = normalizeMcpScopes(requested);
  if (normalized.length === 0) {
    throw new McpOAuthError('invalid_scope', 'At least one MCP scope is required');
  }
  const supported = new Set(descriptor.scopes);
  const resolved = normalized.filter((scope) => supported.has(scope));
  if (resolved.length === 0) {
    throw new McpOAuthError(
      'invalid_scope',
      'None of the requested scopes are supported by this MCP resource',
    );
  }
  return resolved;
}

function assertScopesAllowed(
  requested: readonly string[],
  descriptor: McpResourceDescriptor,
): void {
  if (requested.length === 0) {
    throw new McpOAuthError('invalid_scope', 'At least one MCP scope is required');
  }
  const supported = new Set(descriptor.scopes);
  const denied = requested.filter((scope) => !supported.has(scope));
  if (denied.length > 0) {
    throw new McpOAuthError('invalid_scope', `Unsupported MCP scopes: ${denied.join(' ')}`);
  }
}

export async function grantAccountAuthorityHolds(
  grant: Pick<McpOauthGrantRow, 'principalUserId' | 'effectiveAccountId'> &
    Partial<Pick<McpOauthGrantRow, 'authMethodId'>>,
): Promise<boolean> {
  if ((await isSupervised(grant.principalUserId)) || (await isSupervised(grant.effectiveAccountId)))
    return false;
  if (grant.authMethodId) {
    if (
      !(await readLiveAgentKey({
        authMethodId: grant.authMethodId,
        authMethodOwnerId: grant.principalUserId,
      }))
    )
      return false;
    if (grant.principalUserId === grant.effectiveAccountId) return true;
  } else {
    const [actor] = await getDb()
      .select({ kind: users.kind })
      .from(users)
      .where(eq(users.id, grant.principalUserId));
    if (!actor || actor.kind === 'bot') return false;
  }
  const access = await accountService.resolveEffectiveAccess(
    grant.principalUserId,
    grant.effectiveAccountId,
  );
  return access?.permissions.includes('account:act_as') ?? false;
}

/** Serialize approval with agent revocation; another key always creates a new grant. */
export async function reusableMcpGrant(
  tx: Transaction,
  input: {
    principalUserId: string;
    effectiveAccountId: string;
    clientRecordId: string;
    resource: string;
    authMethod?: AgentKeyBinding;
  },
  now: Date,
): Promise<McpOauthGrantRow | undefined> {
  if (input.authMethod)
    await lockLiveAgentKeyForAuthorization(tx, input.authMethod, input.principalUserId);
  else {
    const [actor] = await tx
      .select({ kind: users.kind })
      .from(users)
      .where(eq(users.id, input.principalUserId));
    if (!actor || actor.kind === 'bot')
      throw new McpOAuthError('access_denied', 'Agent proof is required', 403);
  }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`mcp-grant:${input.principalUserId}:${input.effectiveAccountId}:${input.clientRecordId}:${input.resource}`}, 0))`,
  );
  const [existing] = await tx
    .select()
    .from(mcpOauthGrants)
    .where(
      and(
        eq(mcpOauthGrants.principalUserId, input.principalUserId),
        eq(mcpOauthGrants.effectiveAccountId, input.effectiveAccountId),
        eq(mcpOauthGrants.clientRecordId, input.clientRecordId),
        eq(mcpOauthGrants.resource, input.resource),
        isNull(mcpOauthGrants.revokedAt),
      ),
    )
    .limit(1);
  if (existing && existing.authMethodId !== (input.authMethod?.authMethodId ?? null)) {
    await tx
      .update(mcpOauthGrants)
      .set({ revokedAt: now, updatedAt: now })
      .where(eq(mcpOauthGrants.id, existing.id));
    await revokeMcpConnectionMemberships(tx, existing.id, now);
    return undefined;
  }
  return existing;
}

const currentAccountAuthority = grantAccountAuthorityHolds;

export function newMcpClientId(): string {
  return `${CLIENT_ID_PREFIX}${randomBytes(24).toString('base64url')}`;
}

export async function findActiveMcpClient(clientId: string): Promise<McpOauthClientRow | null> {
  const [client] = await getDb()
    .select()
    .from(mcpOauthClients)
    .where(and(eq(mcpOauthClients.clientId, clientId), eq(mcpOauthClients.status, 'active')))
    .limit(1);
  return client ?? null;
}

export function mcpClientApplication(
  client: McpOauthClientRow,
  scopes: readonly string[],
): McpOAuthClientApplication {
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.clientName,
    ...(client.clientUri ? { websiteUrl: client.clientUri } : {}),
    type: 'third_party',
    isOfficial: false,
    isInternal: false,
    scopes: [...scopes],
  };
}

export async function registerMcpClient(input: {
  clientName: string;
  redirectUris: readonly string[];
  grantTypes: readonly string[];
  clientUri?: string;
  logoUri?: string;
}): Promise<McpOauthClientRow> {
  const [client] = await getDb()
    .insert(mcpOauthClients)
    .values({
      clientId: newMcpClientId(),
      clientName: input.clientName,
      redirectUris: [...input.redirectUris],
      grantTypes: [...input.grantTypes],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
      clientUri: input.clientUri ?? null,
      logoUri: input.logoUri ?? null,
      status: 'active',
      revokedAt: null,
    })
    .returning();
  if (!client) throw new Error('MCP OAuth client registration was not persisted');
  return client;
}

export async function mcpConsentRequired(input: {
  authMethod?: AgentKeyBinding;
  principalUserId: string;
  effectiveAccountId: string;
  client: McpOauthClientRow;
  descriptor: McpResourceDescriptor;
  scopes: readonly string[];
}): Promise<boolean> {
  assertScopesAllowed(input.scopes, input.descriptor);
  const [grant] = await getDb()
    .select({
      scopes: mcpOauthGrants.scopes,
      authMethodId: mcpOauthGrants.authMethodId,
    })
    .from(mcpOauthGrants)
    .where(
      and(
        eq(mcpOauthGrants.principalUserId, input.principalUserId),
        eq(mcpOauthGrants.effectiveAccountId, input.effectiveAccountId),
        eq(mcpOauthGrants.clientRecordId, input.client.id),
        eq(mcpOauthGrants.resource, input.descriptor.resource),
        isNull(mcpOauthGrants.revokedAt),
      ),
    )
    .limit(1);
  if (!grant || grant.authMethodId !== (input.authMethod?.authMethodId ?? null)) return true;
  const granted = new Set(grant.scopes);
  return input.scopes.some((scope) => !granted.has(scope));
}

export async function mcpConsentDetails(input: {
  authMethod?: AgentKeyBinding;
  principalUserId: string;
  effectiveAccountId: string;
  client: McpOauthClientRow;
  descriptor: McpResourceDescriptor;
  scopes: readonly string[];
}): Promise<McpOAuthConsentResponse> {
  assertScopesAllowed(input.scopes, input.descriptor);
  if (
    !(await currentAccountAuthority({
      principalUserId: input.principalUserId,
      effectiveAccountId: input.effectiveAccountId,
      authMethodId: input.authMethod?.authMethodId,
    }))
  ) {
    throw new McpOAuthError(
      'access_denied',
      'The approving user can no longer operate this account',
      403,
    );
  }
  const [account, consentRequired] = await Promise.all([
    getDb()
      .select({
        id: users.id,
        username: users.username,
        nameFirst: users.nameFirst,
        nameLast: users.nameLast,
        nameDisplay: users.nameDisplay,
        avatar: users.avatar,
      })
      .from(users)
      .where(eq(users.id, input.effectiveAccountId))
      .limit(1)
      .then((rows) => rows[0]),
    mcpConsentRequired(input),
  ]);
  if (!account) {
    throw new McpOAuthError('access_denied', 'The selected account is no longer active', 403);
  }
  const displayName = composeDisplayName({
    name: {
      first: account.nameFirst,
      last: account.nameLast,
      displayName: account.nameDisplay,
    },
    username: account.username,
  });
  const grantedCapabilities = new Set(input.scopes);
  const writeActions = input.descriptor.tools
    .filter((tool) => tool.effect !== 'read')
    .filter((tool) =>
      tool.requiredCapabilities.every((capability) => grantedCapabilities.has(capability)),
    )
    .map((tool) => ({
      name: tool.name,
      version: tool.version,
      description: tool.description,
      requiredCapabilities: tool.requiredCapabilities,
      effect: tool.effect,
    }));
  return {
    consentRequired,
    context: {
      client: mcpClientApplication(input.client, input.descriptor.scopes),
      account: {
        id: account.id,
        ...(displayName ? { displayName } : {}),
        ...(account.username ? { handle: account.username } : {}),
        ...(account.avatar ? { avatar: account.avatar } : {}),
      },
      resource: {
        appId: input.descriptor.appSlug,
        uri: input.descriptor.resource,
        application: input.descriptor.application,
      },
      capabilities: [...input.scopes],
      writeActions,
    },
  };
}

export async function authorizeMcpConnection(input: {
  authMethod?: AgentKeyBinding;
  principalUserId: string;
  effectiveAccountId: string;
  client: McpOauthClientRow;
  descriptor: McpResourceDescriptor;
  redirectUri: string;
  codeChallenge: string;
  scopes: readonly string[];
}): Promise<{ code: string; expiresIn: number }> {
  assertScopesAllowed(input.scopes, input.descriptor);
  if (!mcpRedirectUriAllowed(input.client, input.redirectUri)) {
    throw new McpOAuthError('invalid_request', 'redirect_uri is not registered for this client');
  }
  if (
    !(await currentAccountAuthority({
      principalUserId: input.principalUserId,
      effectiveAccountId: input.effectiveAccountId,
      authMethodId: input.authMethod?.authMethodId,
    }))
  ) {
    throw new McpOAuthError(
      'access_denied',
      'The approving user can no longer operate this account',
      403,
    );
  }

  const code = opaque(AUTHORIZATION_CODE_PREFIX);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + MCP_AUTHORIZATION_CODE_TTL_SECONDS * 1_000);
  await getDb().transaction(async (tx) => {
    const existing = await reusableMcpGrant(
      tx,
      {
        principalUserId: input.principalUserId,
        effectiveAccountId: input.effectiveAccountId,
        clientRecordId: input.client.id,
        resource: input.descriptor.resource,
        authMethod: input.authMethod,
      },
      now,
    );
    const scopes = normalizeMcpScopes([...(existing?.scopes ?? []), ...input.scopes]);
    const grant = existing
      ? (
          await tx
            .update(mcpOauthGrants)
            .set({
              scopes,
              audience: input.descriptor.audience,
              appSlug: input.descriptor.appSlug,
              lastUsedAt: now,
              updatedAt: now,
            })
            .where(eq(mcpOauthGrants.id, existing.id))
            .returning()
        )[0]
      : (
          await tx
            .insert(mcpOauthGrants)
            .values({
              principalUserId: input.principalUserId,
              authMethodId: input.authMethod?.authMethodId ?? null,
              effectiveAccountId: input.effectiveAccountId,
              clientRecordId: input.client.id,
              appSlug: input.descriptor.appSlug,
              resource: input.descriptor.resource,
              audience: input.descriptor.audience,
              scopes,
              lastUsedAt: now,
              revokedAt: null,
            })
            .returning()
        )[0];
    if (!grant) throw new Error('MCP OAuth grant was not persisted');
    await tx.insert(mcpOauthAuthorizationCodes).values({
      codeHash: sha256(code),
      grantId: grant.id,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      resource: input.descriptor.resource,
      scopes: [...input.scopes],
      usedAt: null,
      expiresAt,
    });
  });
  return { code, expiresIn: MCP_AUTHORIZATION_CODE_TTL_SECONDS };
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

async function issueTokenPair(
  db: DatabaseOrTransaction,
  grant: McpOauthGrantRow,
  client: McpOauthClientRow,
  scopes: readonly string[],
  refreshFamily?: { familyKey: string; parentTokenId: string },
): Promise<McpTokenResponse> {
  const signing = capabilityTicketSigningConfig();
  const issuer = (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, '');
  const issued = issueMcpAccessToken(
    {
      sub: grant.principalUserId,
      aud: grant.audience,
      resource: grant.resource,
      client_id: client.clientId,
      scope: normalizeMcpScopes(scopes).join(' '),
      account_id: grant.effectiveAccountId,
    },
    {
      privateKey: signing.privateKey,
      keyId: signing.keyId,
      issuer,
      ttlSeconds: MCP_ACCESS_TOKEN_TTL_SECONDS,
    },
  );
  const refreshToken = opaque(REFRESH_TOKEN_PREFIX);
  const refreshExpiresAt = new Date(Date.now() + MCP_REFRESH_TOKEN_TTL_SECONDS * 1_000);
  await db.insert(mcpOauthAccessTokens).values({
    jti: issued.claims.jti,
    grantId: grant.id,
    scopes: [...scopes],
    expiresAt: new Date(issued.claims.exp * 1_000),
    revokedAt: null,
  });
  await db.insert(mcpOauthRefreshTokens).values({
    tokenHash: sha256(refreshToken),
    grantId: grant.id,
    familyKey: refreshFamily?.familyKey ?? randomUUID(),
    parentTokenId: refreshFamily?.parentTokenId ?? null,
    scopes: [...scopes],
    usedAt: null,
    revokedAt: null,
    expiresAt: refreshExpiresAt,
  });
  return {
    access_token: issued.token,
    token_type: 'Bearer',
    expires_in: MCP_ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: normalizeMcpScopes(scopes).join(' '),
    resource: grant.resource,
  };
}

async function liveGrantContext(grantId: string): Promise<{
  grant: McpOauthGrantRow;
  client: McpOauthClientRow;
  descriptor: McpResourceDescriptor;
}> {
  const [grant] = await getDb()
    .select()
    .from(mcpOauthGrants)
    .where(and(eq(mcpOauthGrants.id, grantId), isNull(mcpOauthGrants.revokedAt)))
    .limit(1);
  if (!grant) throw new McpOAuthError('invalid_grant', 'The MCP authorization grant is inactive');
  const [client] = await getDb()
    .select()
    .from(mcpOauthClients)
    .where(and(eq(mcpOauthClients.id, grant.clientRecordId), eq(mcpOauthClients.status, 'active')))
    .limit(1);
  if (!client) throw new McpOAuthError('invalid_client', 'The MCP client is inactive', 401);
  const descriptor = await resolveMcpResource(grant.resource);
  if (descriptor.appSlug !== grant.appSlug || descriptor.audience !== grant.audience) {
    throw new McpOAuthError('invalid_grant', 'The MCP resource registration has changed');
  }
  assertScopesAllowed(grant.scopes, descriptor);
  if (!(await currentAccountAuthority(grant))) {
    throw new McpOAuthError(
      'invalid_grant',
      'The approving user can no longer operate this account',
    );
  }
  return { grant, client, descriptor };
}

export async function exchangeMcpAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string;
}): Promise<McpTokenResponse> {
  const [authorizationCode] = await getDb()
    .select()
    .from(mcpOauthAuthorizationCodes)
    .where(eq(mcpOauthAuthorizationCodes.codeHash, sha256(input.code)))
    .limit(1);
  if (!authorizationCode || authorizationCode.usedAt || authorizationCode.expiresAt <= new Date()) {
    throw new McpOAuthError(
      'invalid_grant',
      'Authorization code is invalid, expired, or already used',
    );
  }
  const context = await liveGrantContext(authorizationCode.grantId);
  if (
    !equalStrings(context.client.clientId, input.clientId) ||
    !equalStrings(authorizationCode.redirectUri, input.redirectUri) ||
    authorizationCode.resource !== canonicalMcpResource(input.resource) ||
    !equalStrings(authorizationCode.codeChallenge, pkceChallenge(input.codeVerifier))
  ) {
    throw new McpOAuthError('invalid_grant', 'Authorization code binding does not match');
  }

  return getDb().transaction(async (tx) => {
    const [claimed] = await tx
      .update(mcpOauthAuthorizationCodes)
      .set({ usedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(mcpOauthAuthorizationCodes.id, authorizationCode.id),
          isNull(mcpOauthAuthorizationCodes.usedAt),
          gt(mcpOauthAuthorizationCodes.expiresAt, new Date()),
        ),
      )
      .returning({ id: mcpOauthAuthorizationCodes.id });
    if (!claimed) throw new McpOAuthError('invalid_grant', 'Authorization code was already used');
    return issueTokenPair(tx, context.grant, context.client, authorizationCode.scopes);
  });
}

async function revokeGrant(
  db: DatabaseOrTransaction,
  grantId: string,
  when = new Date(),
): Promise<void> {
  await db
    .update(mcpOauthGrants)
    .set({ revokedAt: when, updatedAt: when })
    .where(and(eq(mcpOauthGrants.id, grantId), isNull(mcpOauthGrants.revokedAt)));
  await revokeMcpConnectionMemberships(db, grantId, when);
  await db
    .update(mcpOauthAccessTokens)
    .set({ revokedAt: when })
    .where(and(eq(mcpOauthAccessTokens.grantId, grantId), isNull(mcpOauthAccessTokens.revokedAt)));
  await db
    .update(mcpOauthRefreshTokens)
    .set({ revokedAt: when })
    .where(
      and(eq(mcpOauthRefreshTokens.grantId, grantId), isNull(mcpOauthRefreshTokens.revokedAt)),
    );
}

/**
 * A spent refresh token is a retry, not a replay, when it was spent moments ago,
 * is otherwise still valid, and no token issued from it has been used since: the
 * client that holds a successor would have moved on to it, so one that is still
 * presenting this token never received the reply.
 */
async function isRetryOfLostRefreshResponse(
  db: DatabaseOrTransaction,
  token: typeof mcpOauthRefreshTokens.$inferSelect,
): Promise<boolean> {
  const now = Date.now();
  if (
    !token.usedAt ||
    token.revokedAt ||
    token.expiresAt.getTime() <= now ||
    now - token.usedAt.getTime() > MCP_REFRESH_RETRY_GRACE_SECONDS * 1_000
  ) {
    return false;
  }
  const [successorInUse] = await db
    .select({ id: mcpOauthRefreshTokens.id })
    .from(mcpOauthRefreshTokens)
    .where(
      and(
        eq(mcpOauthRefreshTokens.parentTokenId, token.id),
        isNotNull(mcpOauthRefreshTokens.usedAt),
      ),
    )
    .limit(1);
  return !successorInUse;
}

/**
 * Retire the pair a lost reply carried before a retry is answered, so a spent
 * token never has two live successors. Without this, a stolen spent token
 * replayed inside the grace window gets a pair of its own beside the one the
 * real client holds, and the two chains then refresh independently: neither
 * ever presents a spent token, so reuse detection never fires.
 *
 * An access token has no link to its refresh token, but `issueTokenPair` writes
 * both in one transaction, so they share `created_at` (the transaction's
 * `now()`): that, within the grant, names the access token issued with each
 * retired refresh token.
 */
async function retireUnusedSuccessors(
  db: DatabaseOrTransaction,
  parent: typeof mcpOauthRefreshTokens.$inferSelect,
  when = new Date(),
): Promise<void> {
  const retired = await db
    .update(mcpOauthRefreshTokens)
    .set({ revokedAt: when })
    .where(
      and(
        eq(mcpOauthRefreshTokens.parentTokenId, parent.id),
        isNull(mcpOauthRefreshTokens.usedAt),
        isNull(mcpOauthRefreshTokens.revokedAt),
      ),
    )
    .returning({ createdAt: mcpOauthRefreshTokens.createdAt });
  if (retired.length === 0) return;
  await db
    .update(mcpOauthAccessTokens)
    .set({ revokedAt: when })
    .where(
      and(
        eq(mcpOauthAccessTokens.grantId, parent.grantId),
        isNull(mcpOauthAccessTokens.revokedAt),
        inArray(
          mcpOauthAccessTokens.createdAt,
          retired.map((row) => row.createdAt),
        ),
      ),
    );
}

export async function refreshMcpAccessToken(input: {
  refreshToken: string;
  clientId: string;
  resource: string;
}): Promise<McpTokenResponse> {
  const [refresh] = await getDb()
    .select()
    .from(mcpOauthRefreshTokens)
    .where(eq(mcpOauthRefreshTokens.tokenHash, sha256(input.refreshToken)))
    .limit(1);
  if (!refresh) throw new McpOAuthError('invalid_grant', 'Refresh token is invalid');
  const context = await liveGrantContext(refresh.grantId);
  if (
    !equalStrings(context.client.clientId, input.clientId) ||
    context.grant.resource !== canonicalMcpResource(input.resource)
  ) {
    throw new McpOAuthError('invalid_grant', 'Refresh token binding does not match');
  }

  const outcome = await getDb().transaction(async (tx) => {
    const [claimed] = await tx
      .update(mcpOauthRefreshTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(mcpOauthRefreshTokens.id, refresh.id),
          isNull(mcpOauthRefreshTokens.usedAt),
          isNull(mcpOauthRefreshTokens.revokedAt),
          gt(mcpOauthRefreshTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!claimed) {
      // Locked, so two retries of one spent token answer one after the other:
      // the second retires the pair the first issued instead of racing it.
      const [current] = await tx
        .select()
        .from(mcpOauthRefreshTokens)
        .where(eq(mcpOauthRefreshTokens.id, refresh.id))
        .limit(1)
        .for('update');
      if (current && (await isRetryOfLostRefreshResponse(tx, current))) {
        await retireUnusedSuccessors(tx, current);
        // Asked again, now that retiring has waited out any successor's refresh
        // still in flight (its row was locked): a successor that was spent
        // meanwhile makes this a replay, not a retry.
        if (await isRetryOfLostRefreshResponse(tx, current)) {
          return issueTokenPair(tx, context.grant, context.client, current.scopes, {
            familyKey: current.familyKey,
            parentTokenId: current.id,
          });
        }
      }
      // A spent token is a replay. So is a revoked one on a live grant: only a
      // retry retires a single token, and the client that retried never held
      // the pair it retired, so whoever presents that pair is not that client.
      if (current?.usedAt || current?.revokedAt) await revokeGrant(tx, refresh.grantId);
      return null;
    }
    return issueTokenPair(tx, context.grant, context.client, claimed.scopes, {
      familyKey: claimed.familyKey,
      parentTokenId: claimed.id,
    });
  });
  if (!outcome)
    throw new McpOAuthError('invalid_grant', 'Refresh token is expired, revoked, or reused');
  return outcome;
}

export async function revokeMcpToken(token: string, clientId: string): Promise<void> {
  if (token.startsWith(REFRESH_TOKEN_PREFIX)) {
    const [row] = await getDb()
      .select({
        grantId: mcpOauthRefreshTokens.grantId,
        registeredClientId: mcpOauthClients.clientId,
      })
      .from(mcpOauthRefreshTokens)
      .innerJoin(mcpOauthGrants, eq(mcpOauthGrants.id, mcpOauthRefreshTokens.grantId))
      .innerJoin(mcpOauthClients, eq(mcpOauthClients.id, mcpOauthGrants.clientRecordId))
      .where(eq(mcpOauthRefreshTokens.tokenHash, sha256(token)))
      .limit(1);
    if (row && equalStrings(row.registeredClientId, clientId))
      await revokeGrant(getDb(), row.grantId);
    return;
  }
  try {
    const signing = capabilityTicketSigningConfig();
    const claims = verifyMcpAccessTokenSignature(token, {
      resolvePublicKey: (keyId) => (keyId === signing.keyId ? signing.publicKey : undefined),
    });
    const [row] = await getDb()
      .select({
        id: mcpOauthAccessTokens.id,
        registeredClientId: mcpOauthClients.clientId,
      })
      .from(mcpOauthAccessTokens)
      .innerJoin(mcpOauthGrants, eq(mcpOauthGrants.id, mcpOauthAccessTokens.grantId))
      .innerJoin(mcpOauthClients, eq(mcpOauthClients.id, mcpOauthGrants.clientRecordId))
      .where(eq(mcpOauthAccessTokens.jti, claims.jti))
      .limit(1);
    if (row && equalStrings(row.registeredClientId, clientId)) {
      await getDb()
        .update(mcpOauthAccessTokens)
        .set({ revokedAt: new Date() })
        .where(eq(mcpOauthAccessTokens.id, row.id));
    }
  } catch {
    // RFC 7009 intentionally does not reveal whether the token existed.
  }
}

export async function revokeMcpGrant(input: {
  grantId: string;
  principalUserId: string;
  effectiveAccountId: string;
}): Promise<boolean> {
  const [grant] = await getDb()
    .select({ id: mcpOauthGrants.id })
    .from(mcpOauthGrants)
    .where(
      and(
        eq(mcpOauthGrants.id, input.grantId),
        eq(mcpOauthGrants.principalUserId, input.principalUserId),
        eq(mcpOauthGrants.effectiveAccountId, input.effectiveAccountId),
        isNull(mcpOauthGrants.revokedAt),
      ),
    )
    .limit(1);
  if (!grant) return false;
  await getDb().transaction(async (tx) => revokeGrant(tx, grant.id));
  return true;
}

export async function resolveLiveMcpAccessToken(
  token: string,
  callingApplicationId: string,
): Promise<{
  claims: McpAccessTokenClaims;
  grant: McpOauthGrantRow;
  client: McpOauthClientRow;
  descriptor: McpResourceDescriptor;
} | null> {
  try {
    const signing = capabilityTicketSigningConfig();
    const untrusted = verifyMcpAccessTokenSignature(token, {
      resolvePublicKey: (keyId) => (keyId === signing.keyId ? signing.publicKey : undefined),
    });
    const [row] = await getDb()
      .select({
        accessExpiresAt: mcpOauthAccessTokens.expiresAt,
        accessRevokedAt: mcpOauthAccessTokens.revokedAt,
        accessScopes: mcpOauthAccessTokens.scopes,
        grant: mcpOauthGrants,
        client: mcpOauthClients,
      })
      .from(mcpOauthAccessTokens)
      .innerJoin(mcpOauthGrants, eq(mcpOauthGrants.id, mcpOauthAccessTokens.grantId))
      .innerJoin(mcpOauthClients, eq(mcpOauthClients.id, mcpOauthGrants.clientRecordId))
      .where(eq(mcpOauthAccessTokens.jti, untrusted.jti))
      .limit(1);
    if (
      !row ||
      row.accessRevokedAt ||
      row.accessExpiresAt <= new Date() ||
      row.grant.revokedAt ||
      row.client.status !== 'active'
    )
      return null;
    const descriptor = await resolveMcpResource(row.grant.resource);
    if (
      descriptor.registeredByApplicationId !== callingApplicationId ||
      descriptor.appSlug !== row.grant.appSlug ||
      descriptor.audience !== row.grant.audience ||
      row.accessScopes.some((scope) => !descriptor.scopes.includes(scope)) ||
      !(await currentAccountAuthority(row.grant))
    )
      return null;
    const claims = validateMcpAccessTokenClaims(untrusted, {
      issuer: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
      audience: row.grant.audience,
      resource: row.grant.resource,
      accountId: row.grant.effectiveAccountId,
      maxTokenTtlSeconds: MCP_ACCESS_TOKEN_TTL_SECONDS,
      requiredScopes: row.accessScopes,
    });
    const claimScopes = normalizeMcpScopes(claims.scope);
    const storedScopes = normalizeMcpScopes(row.accessScopes);
    if (
      claimScopes.length !== storedScopes.length ||
      claimScopes.some((scope, index) => scope !== storedScopes[index])
    )
      return null;
    return { claims, grant: row.grant, client: row.client, descriptor };
  } catch {
    return null;
  }
}

export interface McpIntrospectionResult {
  claims: McpAccessTokenClaims;
  connection: McpConnectionState;
  activeAccountActor: McpActiveAccountActor;
}

export async function introspectMcpAccessToken(
  token: string,
  callingApplicationId: string,
): Promise<McpIntrospectionResult | null> {
  const resolved = await resolveLiveMcpAccessToken(token, callingApplicationId);
  if (!resolved) return null;
  try {
    return {
      claims: resolved.claims,
      ...(await resolveMcpConnectionContext(resolved.grant)),
    };
  } catch {
    return null;
  }
}
