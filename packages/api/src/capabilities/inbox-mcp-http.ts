import { createCatalogMcpHttpService } from '@oxy.so/mcp';

import { introspectMcpAccessToken, resolveMcpResource } from '../services/mcpOAuth.service';
import { logger } from '../utils/logger';
import { createInboxMcpAccounts } from './inbox.accounts';
import { INBOX_MCP_CATALOG, INBOX_MCP_HANDLERS } from './inbox.handlers';

/**
 * Browser origins allowed to read Inbox MCP responses over CORS. There is no built-in
 * list: MCP clients are server-side or native and need no CORS grant, and the transport
 * does not refuse unlisted origins (see `applyCorsHeaders` in `@oxy.so/mcp`).
 */
export function parseInboxMcpAllowedOrigins(configured?: string): string[] {
  return [
    ...new Set(
      (configured ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  ];
}

export function createInboxMcpHttpService() {
  const resource = INBOX_MCP_CATALOG.externalMcp?.resource;
  if (!resource) throw new Error('Inbox catalog is missing its external MCP resource');

  let applicationId: Promise<string> | undefined;
  const registeredApplicationId = async (): Promise<string> => {
    applicationId ??= resolveMcpResource(resource)
      .then((descriptor) => descriptor.registeredByApplicationId)
      .catch((error: unknown) => {
        applicationId = undefined;
        throw error;
      });
    return applicationId;
  };

  const accounts = createInboxMcpAccounts(registeredApplicationId);

  return createCatalogMcpHttpService({
    catalog: INBOX_MCP_CATALOG,
    handlers: INBOX_MCP_HANDLERS,
    authorizationServer: process.env.OXY_API_URL ?? 'https://api.oxy.so',
    introspectToken: async (token) => {
      const result = await introspectMcpAccessToken(token, await registeredApplicationId());
      // The connection block rides along with the claims so the transport can
      // build a principal that knows which member account to serve.
      return result ? { ...result.claims, connection: result.connection } : null;
    },
    allowedOrigins: parseInboxMcpAllowedOrigins(process.env.INBOX_MCP_ALLOWED_ORIGINS),
    extraTools: accounts.tools,
    selectAccount: accounts.selectAccount,
    authorize: async (_input, context) => ({
      allowed: true,
      effectiveAccountId: context.principal.activeAccountId,
    }),
    logger: {
      error(message, error) {
        logger.error(message, error);
      },
    },
    serverName: 'inbox-mcp',
  });
}

/**
 * True when a request's Host is the Inbox external MCP resource. That host is served
 * by this same API app, so the root authorization-server metadata must not be answered
 * there: it names `api.oxy.so` as issuer, and RFC 8414 requires the issuer to match
 * the origin it was fetched from. Clients get the issuer from protected-resource
 * metadata instead, as they do for Mention's MCP host.
 */
export function isInboxMcpResourceHost(host: string | undefined): boolean {
  const resource = INBOX_MCP_CATALOG.externalMcp?.resource;
  if (!resource || !host) return false;
  return new URL(resource).host === host.toLowerCase();
}
