import { urlCheck, utf16MaxLength, utf16MinLength } from '@oxy.so/contracts';
import { getAuthWebOrigin } from '../config/env';
import { readSessionAgentBinding } from '../services/agentKeyAuthority.service';
import express, { type Request, type Response } from 'express';
import { and, desc, eq, isNull } from '@oxy.so/db/drizzle';
import { z } from 'zod';
import { mcpOAuthClientInfoResponseSchema, mcpOAuthConsentResponseSchema } from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { capabilityTicketSigningConfig } from '../config/capabilityTicketSigning';
import { mcpOauthClients, mcpOauthGrants } from '../db/schema/mcpOAuth';
import { users } from '../db/schema/users';
import { SEED_APPS } from '../scripts/seedOxyApplicationsSpecs';
import {
  authMiddleware,
  serviceAuthMiddleware,
  type AuthRequest,
  type ServiceAuthRequest,
} from '../middleware/auth';
import { refuseApplicationToken, requireSharedSession } from '../middleware/firstPartyDeviceAccess';
import { rateLimit } from '../middleware/rateLimiter';
import {
  McpOAuthError,
  authorizeMcpConnection,
  exchangeMcpAuthorizationCode,
  findActiveMcpClient,
  introspectMcpAccessToken,
  mcpClientApplication,
  mcpConsentDetails,
  mcpRedirectUriAllowed,
  normalizeMcpScopes,
  refreshMcpAccessToken,
  registerMcpClient,
  resolveLiveMcpAccessToken,
  resolveMcpRequestedScopes,
  resolveMcpResource,
  revokeMcpGrant,
  revokeMcpToken,
  validateMcpRedirectUri,
} from '../services/mcpOAuth.service';
import {
  approveMcpAccountLink,
  createMcpAccountLinkIntent,
  describeMcpAccountLinkIntent,
  resolveMcpConnectionState,
  setMcpConnectionActiveAccount,
} from '../services/mcpConnection.service';
import { userService } from '../services/user.service';
import graphCache from '../utils/graphCache';
import { listActiveCapabilityCatalogs } from '../services/capabilityCatalog.service';
import { resolveApplicationPermissions } from '../services/applicationRoles.service';
import { resolveLiveAgencyServicePrincipal } from '../services/agencyServicePrincipal.service';
import { logger } from '../utils/logger';
import { declaredDelegation, platformReceiver } from '../utils/firstPartyDelegation';

const router = express.Router();
export const mcpOAuthDiscoveryRouter = express.Router();

const issuer = (): string => (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, '');
const authorizationEndpoint = (): string =>
  new URL('/authorize', process.env.OXY_AUTH_URL ?? getAuthWebOrigin()).toString();

// These limiters key on the caller's IP. Every MCP client connection registers its own
// client and then reads it back, and every user of one MCP client (an AI app's backend,
// or a shared egress) leaves through a single address. The old ceilings (20
// registrations an hour, 90 reads a minute per address) were exhausted by a few
// dozen connections from one shared address, after which new connections failed with
// "We couldn't load the details of this request". Sized for that traffic; abuse is
// still bounded per address.
const registrationLimiter = rateLimit({
  prefix: 'rl:auth:mcp:register:',
  windowMs: 60 * 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 100 : 300,
});
const publicReadLimiter = rateLimit({
  prefix: 'rl:auth:mcp:public-read:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 300 : 600,
});
const authorizeLimiter = rateLimit({
  prefix: 'rl:auth:mcp:authorize:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 100 : 20,
});
const tokenLimiter = rateLimit({
  prefix: 'rl:auth:mcp:token:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 200 : 60,
});
/**
 * Connection calls arrive from an APP's backend, so every user of that app
 * shares one source address. Keyed by the calling service instead, like
 * introspection — an IP-keyed limit here would let one busy app's ordinary
 * traffic lock out its own users.
 */
const connectionLimiter = rateLimit({
  prefix: 'rl:auth:mcp:connections:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 1_200 : 600,
  keyGenerator: (request) => (request as ServiceAuthRequest).serviceApp?.appId ?? 'unknown',
});
const introspectionLimiter = rateLimit({
  prefix: 'rl:auth:mcp:introspect:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 12_000 : 6_000,
  keyGenerator: (request) => (request as ServiceAuthRequest).serviceApp?.appId ?? 'unknown',
});

/**
 * The viewer-graph read runs on the same cadence as introspection — once per
 * served request the resource server cannot answer from its own short cache —
 * so it gets introspection's per-application budget, not the connection
 * endpoints' (which serve rare, human-paced link and switch actions).
 */
const viewerGraphLimiter = rateLimit({
  prefix: 'rl:auth:mcp:viewer-graph:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 12_000 : 6_000,
  keyGenerator: (request) => (request as ServiceAuthRequest).serviceApp?.appId ?? 'unknown',
});

/**
 * The application-permissions read is asked on the same cadence as the viewer
 * graph — at most once per served request, usually from the SDK's short cache —
 * so it gets the same per-application budget.
 */
const appPermissionsLimiter = rateLimit({
  prefix: 'rl:auth:mcp:app-permissions:',
  windowMs: 60 * 1_000,
  max: process.env.NODE_ENV === 'development' ? 12_000 : 6_000,
  keyGenerator: (request) => (request as ServiceAuthRequest).serviceApp?.appId ?? 'unknown',
});

const httpsUrl = z
  .string()
  .trim()
  .check(utf16MaxLength(2_048))
  .check(urlCheck())
  .refine((value) => new URL(value).protocol === 'https:', {
    message: 'must use HTTPS',
  });

const clientRegistrationSchema = z
  .object({
    client_name: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(120)),
    redirect_uris: z
      .array(z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(2_048)))
      .min(1)
      .max(20),
    grant_types: z
      .array(z.enum(['authorization_code', 'refresh_token']))
      .default(['authorization_code', 'refresh_token']),
    response_types: z.array(z.literal('code')).default(['code']),
    token_endpoint_auth_method: z.literal('none').default('none'),
    client_uri: httpsUrl.optional(),
    logo_uri: httpsUrl.optional(),
  })
  .passthrough()
  .superRefine((value, context) => {
    if (!value.grant_types.includes('authorization_code')) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['grant_types'],
        message: 'authorization_code is required',
      });
    }
    if (new Set(value.redirect_uris).size !== value.redirect_uris.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['redirect_uris'],
        message: 'redirect_uris must be unique',
      });
    }
  });

const clientParamsSchema = z.object({ clientId: z.string().trim().check(utf16MinLength(1)) });
const clientQuerySchema = z.object({
  resource: z.string().trim().check(utf16MinLength(1)),
  redirectUri: z.string().trim().check(utf16MinLength(1)),
});
const consentQuerySchema = z.object({
  clientId: z.string().trim().check(utf16MinLength(1)),
  redirectUri: z.string().trim().check(utf16MinLength(1)),
  resource: z.string().trim().check(utf16MinLength(1)),
  scope: z.string().trim().check(utf16MinLength(1)),
  accountId: z.string().trim().check(utf16MinLength(1)),
});
const authorizeSchema = z
  .object({
    responseType: z.literal('code'),
    clientId: z.string().trim().check(utf16MinLength(1)),
    redirectUri: z.string().trim().check(utf16MinLength(1)),
    resource: z.string().trim().check(utf16MinLength(1)),
    scope: z.string().trim().check(utf16MinLength(1)),
    accountId: z.string().trim().check(utf16MinLength(1)),
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    codeChallengeMethod: z.literal('S256'),
    state: z.string().check(utf16MaxLength(1_024)).optional(),
  })
  .strict();
const tokenRequestSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().check(utf16MinLength(1)),
    client_id: z.string().check(utf16MinLength(1)),
    redirect_uri: z.string().check(utf16MinLength(1)),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    resource: z.string().check(utf16MinLength(1)),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string().check(utf16MinLength(1)),
    client_id: z.string().check(utf16MinLength(1)),
    resource: z.string().check(utf16MinLength(1)),
  }),
]);
const revokeSchema = z.object({
  token: z.string().check(utf16MinLength(1)),
  client_id: z.string().check(utf16MinLength(1)),
});
const connectionTokenSchema = z.object({ token: z.string().check(utf16MinLength(1)) }).strict();
const connectionAccountSchema = z
  .object({
    token: z.string().check(utf16MinLength(1)),
    account_id: z.string().trim().check(utf16MinLength(1)),
  })
  .strict();
const connectionFollowSchema = z
  .object({
    token: z.string().check(utf16MinLength(1)),
    tool: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(128)),
    target_user_id: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(128)),
    action: z.enum(['follow', 'unfollow']),
  })
  .strict();
const linkIntentSchema = z.object({ intent: z.string().trim().check(utf16MinLength(1)) }).strict();
const introspectSchema = z.object({ token: z.string().check(utf16MinLength(1)) }).strict();
const grantParamsSchema = z.object({ grantId: z.string().check(utf16MinLength(1)) });

function identity(request: AuthRequest): { principalUserId: string; effectiveAccountId: string } {
  if (!request.oxyToken)
    throw new McpOAuthError('access_denied', 'A current Oxy session is required', 401);
  return {
    principalUserId: request.oxyToken.principalUserId,
    effectiveAccountId: request.oxyToken.subjectAccountId,
  };
}

function sendMcpOAuthError(response: Response, error: unknown): void {
  if (error instanceof McpOAuthError) {
    response.status(error.status).json({ error: error.code, error_description: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    const parameter = error.issues[0]?.path.join('.') || 'request';
    response.status(400).json({
      error: 'invalid_request',
      error_description: `Invalid or missing parameter: ${parameter}`,
    });
    return;
  }
  logger.error(
    'MCP OAuth request failed',
    error instanceof Error ? error : new Error(String(error)),
    {
      component: 'mcp-oauth',
    },
  );
  response.status(500).json({
    error: 'server_error',
    error_description: 'The authorization server could not complete the request.',
  });
}

function parseForm(request: Request): Record<string, unknown> {
  if (!request.is('application/x-www-form-urlencoded')) {
    throw new McpOAuthError(
      'invalid_request',
      'The request must be application/x-www-form-urlencoded',
    );
  }
  return typeof request.body === 'object' && request.body !== null && !Array.isArray(request.body)
    ? (request.body as Record<string, unknown>)
    : {};
}

mcpOAuthDiscoveryRouter.get(
  '/.well-known/oauth-authorization-server',
  publicReadLimiter,
  async (_request, response) => {
    try {
      const registrations = await listActiveCapabilityCatalogs();
      const scopes = [
        ...new Set(
          registrations.flatMap((registration) =>
            registration.catalog.tools
              .filter((tool) => registration.catalog.externalMcp && tool.exposure.includes('mcp'))
              .flatMap((tool) => tool.requiredCapabilities),
          ),
        ),
      ].sort();
      response.set('cache-control', 'public, max-age=300, must-revalidate');
      response.json({
        issuer: issuer(),
        authorization_endpoint: authorizationEndpoint(),
        token_endpoint: `${issuer()}/auth/mcp/oauth/token`,
        registration_endpoint: `${issuer()}/auth/mcp/oauth/register`,
        revocation_endpoint: `${issuer()}/auth/mcp/oauth/revoke`,
        jwks_uri: `${issuer()}/auth/mcp/oauth/jwks`,
        scopes_supported: scopes,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        resource_parameter_supported: true,
        client_id_metadata_document_supported: false,
      });
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

router.get('/jwks', publicReadLimiter, (_request, response) => {
  const signing = capabilityTicketSigningConfig();
  response.set('cache-control', 'public, max-age=300, must-revalidate');
  response.json({ keys: [signing.publicJwk] });
});

router.post('/register', registrationLimiter, async (request, response) => {
  try {
    const parsed = clientRegistrationSchema.safeParse(request.body);
    if (!parsed.success)
      throw new McpOAuthError(
        'invalid_request',
        parsed.error.issues[0]?.message ?? 'Invalid client metadata',
      );
    const redirectUris = parsed.data.redirect_uris.map(validateMcpRedirectUri);
    const client = await registerMcpClient({
      clientName: parsed.data.client_name,
      redirectUris,
      grantTypes: parsed.data.grant_types,
      clientUri: parsed.data.client_uri,
      logoUri: parsed.data.logo_uri,
    });
    response.status(201).json({
      client_id: client.clientId,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1_000),
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: client.grantTypes,
      response_types: client.responseTypes,
      token_endpoint_auth_method: client.tokenEndpointAuthMethod,
      ...(client.clientUri ? { client_uri: client.clientUri } : {}),
      ...(client.logoUri ? { logo_uri: client.logoUri } : {}),
    });
  } catch (error) {
    sendMcpOAuthError(response, error);
  }
});

router.get('/client/:clientId', publicReadLimiter, async (request, response) => {
  try {
    const params = clientParamsSchema.parse(request.params);
    const query = clientQuerySchema.parse(request.query);
    const [client, descriptor] = await Promise.all([
      findActiveMcpClient(params.clientId),
      resolveMcpResource(query.resource),
    ]);
    if (!client)
      throw new McpOAuthError('invalid_client', 'MCP client is unknown or inactive', 404);
    if (!mcpRedirectUriAllowed(client, query.redirectUri)) {
      throw new McpOAuthError('invalid_request', 'redirect_uri is not registered for this client');
    }
    response.json(
      mcpOAuthClientInfoResponseSchema.parse({
        application: mcpClientApplication(client, descriptor.scopes),
      }),
    );
  } catch (error) {
    sendMcpOAuthError(response, error);
  }
});

router.get(
  '/consent',
  publicReadLimiter,
  authMiddleware,
  async (request: AuthRequest, response) => {
    try {
      const query = consentQuerySchema.parse(request.query);
      const current = identity(request);
      if (query.accountId !== current.effectiveAccountId) {
        throw new McpOAuthError(
          'access_denied',
          'The selected account does not match the active session',
          403,
        );
      }
      const [client, descriptor] = await Promise.all([
        findActiveMcpClient(query.clientId),
        resolveMcpResource(query.resource),
      ]);
      if (!client)
        throw new McpOAuthError('invalid_client', 'MCP client is unknown or inactive', 404);
      if (!mcpRedirectUriAllowed(client, query.redirectUri)) {
        throw new McpOAuthError(
          'invalid_request',
          'redirect_uri is not registered for this client',
        );
      }
      const scopes = resolveMcpRequestedScopes(normalizeMcpScopes(query.scope), descriptor);
      response.json(
        mcpOAuthConsentResponseSchema.parse(
          await mcpConsentDetails({
            ...current,
            authMethod: await readSessionAgentBinding(request.sessionId, current.principalUserId),
            client,
            descriptor,
            scopes,
          }),
        ),
      );
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

router.post(
  '/authorize',
  authorizeLimiter,
  authMiddleware,
  requireSharedSession,
  async (request: AuthRequest, response) => {
    try {
      const body = authorizeSchema.parse(request.body);
      const current = identity(request);
      if (body.accountId !== current.effectiveAccountId) {
        throw new McpOAuthError(
          'access_denied',
          'The selected account does not match the active session',
          403,
        );
      }
      const [client, descriptor] = await Promise.all([
        findActiveMcpClient(body.clientId),
        resolveMcpResource(body.resource),
      ]);
      if (!client)
        throw new McpOAuthError('invalid_client', 'MCP client is unknown or inactive', 404);
      const issued = await authorizeMcpConnection({
        ...current,
        authMethod: await readSessionAgentBinding(request.sessionId, current.principalUserId),
        client,
        descriptor,
        redirectUri: body.redirectUri,
        codeChallenge: body.codeChallenge,
        scopes: resolveMcpRequestedScopes(normalizeMcpScopes(body.scope), descriptor),
      });
      response.json({
        code: issued.code,
        expires_in: issued.expiresIn,
        ...(body.state ? { state: body.state } : {}),
      });
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

router.post('/token', tokenLimiter, async (request, response) => {
  try {
    const parsed = tokenRequestSchema.safeParse(parseForm(request));
    if (!parsed.success) {
      const unsupported =
        typeof request.body === 'object' &&
        request.body !== null &&
        (request.body as Record<string, unknown>).grant_type !== 'authorization_code' &&
        (request.body as Record<string, unknown>).grant_type !== 'refresh_token';
      throw new McpOAuthError(
        unsupported ? 'unsupported_grant_type' : 'invalid_request',
        parsed.error.issues[0]?.message ?? 'Invalid token request',
      );
    }
    const result =
      parsed.data.grant_type === 'authorization_code'
        ? await exchangeMcpAuthorizationCode({
            code: parsed.data.code,
            clientId: parsed.data.client_id,
            redirectUri: parsed.data.redirect_uri,
            codeVerifier: parsed.data.code_verifier,
            resource: parsed.data.resource,
          })
        : await refreshMcpAccessToken({
            refreshToken: parsed.data.refresh_token,
            clientId: parsed.data.client_id,
            resource: parsed.data.resource,
          });
    response.set('cache-control', 'no-store');
    response.set('pragma', 'no-cache');
    response.json(result);
  } catch (error) {
    sendMcpOAuthError(response, error);
  }
});

router.post('/revoke', tokenLimiter, async (request, response) => {
  try {
    const body = revokeSchema.parse(parseForm(request));
    await revokeMcpToken(body.token, body.client_id);
    response.status(200).end();
  } catch (error) {
    sendMcpOAuthError(response, error);
  }
});

router.post(
  '/introspect',
  serviceAuthMiddleware,
  introspectionLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      if (!request.serviceApp)
        throw new McpOAuthError('invalid_client', 'A live Oxy service credential is required', 401);
      const principal = await resolveLiveAgencyServicePrincipal(request.serviceApp);
      if (!principal)
        throw new McpOAuthError('invalid_client', 'The Oxy service credential is inactive', 401);
      const body = introspectSchema.parse(request.body);
      const result = await introspectMcpAccessToken(body.token, principal.applicationId);
      const needsActiveActor =
        principal.authority === 'first_party' &&
        declaredDelegation(
          SEED_APPS,
          principal.applicationId,
          platformReceiver('product-access'),
          'read',
        );
      response.json(
        result
          ? {
              active: true,
              ...result.claims,
              connection: result.connection,
              active_account_actor: needsActiveActor ? result.activeAccountActor : undefined,
            }
          : { active: false },
      );
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/**
 * The live grant behind a resource server's presented access token.
 *
 * Same proof as introspection — a live token for a resource this service
 * credential registered — because both connection endpoints act on the
 * connection that token drives.
 */
type ResolvedMcpToken = NonNullable<Awaited<ReturnType<typeof resolveLiveMcpAccessToken>>>;

async function connectionCallerGrant(
  request: ServiceAuthRequest,
  token: string,
): Promise<ResolvedMcpToken> {
  if (!request.serviceApp) {
    throw new McpOAuthError('invalid_client', 'A live Oxy service credential is required', 401);
  }
  const principal = await resolveLiveAgencyServicePrincipal(request.serviceApp);
  if (!principal)
    throw new McpOAuthError('invalid_client', 'The Oxy service credential is inactive', 401);
  const resolved = await resolveLiveMcpAccessToken(token, principal.applicationId);
  if (!resolved)
    throw new McpOAuthError('invalid_grant', 'The MCP access token is invalid or revoked', 401);
  return resolved;
}

/**
 * Mint the URL a person opens to connect ANOTHER account to this connection.
 *
 * The resource server asks on behalf of the token it is serving; it never
 * chooses the account. Which account joins is decided on the IdP, by whoever is
 * signed in there, and only for the scopes this connection already holds.
 */
router.post(
  '/connections/link-intent',
  serviceAuthMiddleware,
  connectionLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      const body = connectionTokenSchema.parse(request.body);
      const caller = await connectionCallerGrant(request, body.token);
      const intent = await createMcpAccountLinkIntent({
        grant: caller.grant,
        scopes: caller.grant.scopes,
      });
      response.set('cache-control', 'no-store');
      response.json(intent);
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/** Point the connection at one of its member accounts. */
router.post(
  '/connections/active',
  serviceAuthMiddleware,
  connectionLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      const body = connectionAccountSchema.parse(request.body);
      const caller = await connectionCallerGrant(request, body.token);
      const connection = await setMcpConnectionActiveAccount({
        grant: caller.grant,
        accountId: body.account_id,
      });
      response.set('cache-control', 'no-store');
      response.json({ connection });
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/**
 * The social graph of the account this connection is serving — the follows,
 * mutuals, blocks and restrictions the resource server needs to render that
 * account's own view of its content.
 *
 * `GET /users/me/graph` refuses to disclose blocks and restrictions to a
 * service credential, because `X-Oxy-User-Id` there is a bare header: any
 * service holding `user:read` could name any user. An MCP request has no Oxy
 * session to present instead — the connector's token is bound to the resource,
 * and the resource server must never forward it as a session. So the resource
 * server that registered the token's resource presents it HERE as proof, the
 * same proof introspection and the other connection endpoints take:
 *
 *   - the token is live, unrevoked, and for a resource THIS service credential's
 *     application registered (a token for another app's resource is refused);
 *   - the account is Oxy's choice, never the caller's: the connection's active
 *     member exactly as introspection reports it, so a resource server can read
 *     only the graph of the account the person connected and selected;
 *   - revoking the grant (or the member's authority) ends it on the next call.
 *
 * `account_id` is returned alongside, so the caller can refuse a graph for an
 * account other than the one it is serving instead of trusting it blindly.
 */
router.post(
  '/connections/viewer-graph',
  serviceAuthMiddleware,
  viewerGraphLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      const body = connectionTokenSchema.parse(request.body);
      const caller = await connectionCallerGrant(request, body.token);
      const connection = await resolveMcpConnectionState(caller.grant);
      const accountId = connection.active_account_id;
      let graph = await graphCache.get(accountId);
      if (!graph) {
        graph = await userService.getViewerGraph(accountId);
        await graphCache.set(accountId, graph);
      }
      response.set('cache-control', 'no-store');
      response.json({ account_id: accountId, graph });
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/**
 * Follow or unfollow a LOCAL Oxy account as the account this connection serves.
 *
 * A local account's follow graph is Oxy's, and only its owner may move it:
 * `POST /users/:id/follow` takes a user session, and `POST /federation/follow`
 * refuses a service credential that names a local follower. An MCP request has
 * neither a session nor a way to become one — so until now a connector could
 * follow a fediverse actor (the resource server owns that edge) and nobody on
 * Oxy itself.
 *
 * The person's consent is the connector's live token, and it is bounded three
 * ways, all checked here rather than trusted from the caller:
 *
 *   - the token is live and for a resource THIS service credential registered;
 *   - `tool` names a non-read tool in that resource's registered catalog, and
 *     the token holds every capability it requires — the same write action the
 *     person saw and approved on the consent screen;
 *   - the follower is the connection's active account, chosen by Oxy.
 *
 * The target must be a live LOCAL account. A federated actor is followed over
 * its own protocol by the resource server, which also records the remote edge;
 * moving only the Oxy half here would leave the two disagreeing.
 *
 * Idempotent in both directions, like the primitives it calls.
 */
router.post(
  '/connections/follow',
  serviceAuthMiddleware,
  connectionLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      const body = connectionFollowSchema.parse(request.body);
      const caller = await connectionCallerGrant(request, body.token);
      const tool = caller.descriptor.tools.find((entry) => entry.name === body.tool);
      const granted = new Set(normalizeMcpScopes(caller.claims.scope));
      if (
        !tool ||
        tool.effect === 'read' ||
        tool.requiredCapabilities.length === 0 ||
        !tool.requiredCapabilities.every((capability) => granted.has(capability))
      ) {
        throw new McpOAuthError(
          'invalid_scope',
          'The MCP access token does not authorize this action',
          403,
        );
      }
      const connection = await resolveMcpConnectionState(caller.grant);
      const followerId = connection.active_account_id;
      if (followerId === body.target_user_id) {
        throw new McpOAuthError('invalid_request', 'An account cannot follow itself', 400);
      }
      const [target] = await getDb()
        .select({ id: users.id, type: users.type, accountStatus: users.accountStatus })
        .from(users)
        .where(eq(users.id, body.target_user_id))
        .limit(1);
      if (!target || target.accountStatus === 'archived') {
        throw new McpOAuthError('invalid_request', 'That account does not exist', 404);
      }
      if (target.type === 'federated') {
        throw new McpOAuthError(
          'invalid_request',
          'A federated account is followed over its own protocol',
          409,
        );
      }
      const result =
        body.action === 'follow'
          ? await userService.followUser(followerId, target.id)
          : await userService.unfollowUser(followerId, target.id);
      response.set('cache-control', 'no-store');
      response.json({
        account_id: followerId,
        target_user_id: target.id,
        action: body.action,
        changed: 'created' in result ? result.created : result.removed,
      });
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/**
 * Which of the CALLING application's declared permissions (application roles,
 * `docs/auth/application-roles.md`) the person behind an MCP access token holds.
 *
 * `GET /applications/:appId/roles/me` answers this for a person in a session.
 * An MCP request carries no session — the connector's token is bound to the
 * resource and must never be forwarded as one — so the resource server presents
 * the token HERE, as it does for the viewer graph:
 *
 *   - the token is live, unrevoked, and for a resource THIS service credential's
 *     application registered; a token for another app's resource is refused;
 *   - the application is the one that registered the token's resource, which is
 *     the caller's own. There is no application parameter, so a service can
 *     never read another application's grants;
 *   - the person is the one who authorized the token (its `sub`), whichever
 *     member account the connection is acting as — as `roles/me` answers for the
 *     operator, never the account a session speaks as. A linked account lends
 *     the connection its data, never its approver's operator powers;
 *   - grants are read live. Revoking the grant, the token or the role ends it on
 *     the next call.
 *
 * The answer is `roles/me`'s, from the same resolver
 * (`resolveApplicationPermissions`), so the two can never disagree about what
 * a person holds and the SDK reads both one way.
 */
router.post(
  '/app-permissions',
  serviceAuthMiddleware,
  appPermissionsLimiter,
  async (request: ServiceAuthRequest, response) => {
    try {
      const body = connectionTokenSchema.parse(request.body);
      const caller = await connectionCallerGrant(request, body.token);
      // `resolveLiveMcpAccessToken` refused the token unless the resource's
      // application is the calling service's own. What the person holds is
      // `roles/me`'s own resolver: this route only establishes who and which.
      const answer = await resolveApplicationPermissions(
        caller.descriptor.registeredByApplicationId,
        caller.grant.principalUserId,
      );
      if (!answer) {
        throw new McpOAuthError('invalid_client', 'The resource application is not live', 401);
      }
      response.set('cache-control', 'no-store');
      response.json(answer);
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/** What the IdP renders before the person approves an account link. */
router.post(
  '/connections/link/describe',
  authorizeLimiter,
  authMiddleware,
  async (request: AuthRequest, response) => {
    try {
      const body = linkIntentSchema.parse(request.body);
      const current = identity(request);
      response.set('cache-control', 'no-store');
      response.json(
        await describeMcpAccountLinkIntent({
          secret: body.intent,
          effectiveAccountId: current.effectiveAccountId,
        }),
      );
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

/** Add the signed-in session's account to the connection that minted the link. */
router.post(
  '/connections/link/approve',
  authorizeLimiter,
  authMiddleware,
  requireSharedSession,
  async (request: AuthRequest, response) => {
    try {
      const body = linkIntentSchema.parse(request.body);
      const current = identity(request);
      response.set('cache-control', 'no-store');
      response.json(
        await approveMcpAccountLink({
          secret: body.intent,
          ...current,
          authMethod: await readSessionAgentBinding(request.sessionId, current.principalUserId),
        }),
      );
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

router.get('/grants', publicReadLimiter, authMiddleware, async (request: AuthRequest, response) => {
  try {
    const current = identity(request);
    const grants = await getDb()
      .select({
        id: mcpOauthGrants.id,
        appSlug: mcpOauthGrants.appSlug,
        resource: mcpOauthGrants.resource,
        scopes: mcpOauthGrants.scopes,
        clientId: mcpOauthClients.clientId,
        clientName: mcpOauthClients.clientName,
        createdAt: mcpOauthGrants.createdAt,
        lastUsedAt: mcpOauthGrants.lastUsedAt,
      })
      .from(mcpOauthGrants)
      .innerJoin(mcpOauthClients, eq(mcpOauthClients.id, mcpOauthGrants.clientRecordId))
      .where(
        and(
          eq(mcpOauthGrants.principalUserId, current.principalUserId),
          eq(mcpOauthGrants.effectiveAccountId, current.effectiveAccountId),
          isNull(mcpOauthGrants.revokedAt),
        ),
      )
      .orderBy(desc(mcpOauthGrants.lastUsedAt));
    response.json({ grants });
  } catch (error) {
    sendMcpOAuthError(response, error);
  }
});

router.delete(
  '/grants/:grantId',
  authorizeLimiter,
  authMiddleware,
  refuseApplicationToken,
  async (request: AuthRequest, response) => {
    try {
      const params = grantParamsSchema.parse(request.params);
      const current = identity(request);
      await revokeMcpGrant({ grantId: params.grantId, ...current });
      response.status(204).end();
    } catch (error) {
      sendMcpOAuthError(response, error);
    }
  },
);

export default router;
