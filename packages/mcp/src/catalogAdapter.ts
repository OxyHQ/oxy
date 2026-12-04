import type { AppCapabilityCatalog, CatalogTool } from '@oxy.so/contracts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';
import { jsonObjectSchemaToZod, type JsonSchema } from './jsonSchema';
import {
  mcpPrincipalFromAuthInfo,
  type McpPrincipal,
  type McpTokenValidationOptions,
} from './oauth';

type McpRequestContext = RequestHandlerExtra<ServerRequest, ServerNotification>;

export interface CatalogInvocationContext {
  readonly appId: string;
  readonly tool: CatalogTool;
  readonly principal: McpPrincipal;
  readonly request: McpRequestContext;
}

export interface CatalogToolResult {
  structuredContent?: Record<string, unknown>;
  content?: CallToolResult['content'];
  isError?: boolean;
}

export type CatalogToolHandler = (
  input: Readonly<Record<string, unknown>>,
  context: CatalogInvocationContext,
) => Promise<CatalogToolResult>;

export type CatalogToolHandlers = Readonly<Record<string, CatalogToolHandler>>;

export interface CatalogMcpToolDefinition {
  tool: CatalogTool;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  handler: CatalogToolHandler;
}

/**
 * A tool of this server that is not part of the app catalogue, such as the
 * connection's account controls. It needs a live token but no catalogue
 * capability, and always sees the connection's own active account.
 */
export interface McpExtraTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: ToolAnnotations;
  handler: (
    input: Readonly<Record<string, unknown>>,
    context: Pick<CatalogInvocationContext, 'appId' | 'principal' | 'request'>,
  ) => Promise<CatalogToolResult>;
}

export type CatalogMcpAuthorizationDecision =
  | Readonly<{ allowed: true; effectiveAccountId: string }>
  | Readonly<{ allowed: false; reason: string }>;

export interface CatalogMcpRegistrationOptions {
  authentication: Omit<McpTokenValidationOptions, 'accountId' | 'requiredScopes'>;
  /**
   * Lets one catalogue call act as another member of the same connection.
   * Return the account this call acts as. The app must prove the member's live
   * authority and throw otherwise; the adapter refuses any account the
   * connection does not report. `authorize` and the handler then see it as
   * `principal.activeAccountId`. Omitted: every call acts as the connection's
   * active account.
   */
  selectAccount?: (
    input: Readonly<Record<string, unknown>>,
    context: CatalogInvocationContext,
  ) => Promise<string>;
  extraTools?: readonly McpExtraTool[];
  /**
   * Performs the live app authorization and binds principal.activeAccountId to the
   * domain resource targeted by this invocation. It must fail closed.
   */
  authorize: (
    input: Readonly<Record<string, unknown>>,
    context: CatalogInvocationContext,
  ) => Promise<CatalogMcpAuthorizationDecision>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

export function normalizeToolResult(
  definition: Pick<CatalogMcpToolDefinition, 'outputSchema'> & {
    tool: Pick<CatalogTool, 'name'>;
  },
  result: CatalogToolResult,
): CallToolResult {
  let structuredContent = result.structuredContent;
  if (structuredContent !== undefined && definition.outputSchema && result.isError !== true) {
    structuredContent = requireRecord(
      definition.outputSchema.parse(structuredContent),
      `${definition.tool.name} structured content`,
    );
  }

  const content =
    result.content ??
    (structuredContent === undefined
      ? []
      : [{ type: 'text' as const, text: JSON.stringify(structuredContent) }]);

  return {
    content,
    ...(structuredContent === undefined ? {} : { structuredContent }),
    ...(result.isError === undefined ? {} : { isError: result.isError }),
  };
}

export function createCatalogMcpToolDefinitions(
  catalog: AppCapabilityCatalog,
  handlers: CatalogToolHandlers,
): CatalogMcpToolDefinition[] {
  return catalog.tools
    .filter((tool) => tool.exposure.includes('mcp'))
    .map((tool) => {
      const handler = handlers[tool.name];
      if (!handler) throw new Error(`Missing MCP handler for catalog tool ${tool.name}`);
      return {
        tool,
        inputSchema: jsonObjectSchemaToZod(tool.inputSchema),
        outputSchema: tool.outputSchema ? jsonObjectSchemaToZod(tool.outputSchema) : undefined,
        handler,
      };
    });
}

/** The principal one call acts as, once the app has selected its account. */
function principalActingAs(principal: McpPrincipal, accountId: string): McpPrincipal {
  if (accountId === principal.activeAccountId) return principal;
  if (!principal.connection?.accounts.some((account) => account.account_id === accountId)) {
    throw new Error('MCP authorization denied: the account is not part of this connection');
  }
  return Object.freeze({ ...principal, activeAccountId: accountId });
}

/** How `tools/list` describes a catalogue tool, beside its name and schemas. */
function catalogToolListing(catalog: AppCapabilityCatalog, tool: CatalogTool) {
  return {
    description: tool.description,
    annotations: {
      readOnlyHint: tool.effect === 'read',
      destructiveHint: tool.effect !== 'read' && tool.rollback === 'none',
      idempotentHint: tool.idempotency !== 'none',
    },
    _meta: {
      'oxy/appId': catalog.appId,
      'oxy/toolVersion': tool.version,
      'oxy/requiredCapabilities': tool.requiredCapabilities,
      'oxy/resourceTypes': tool.resourceTypes,
    },
  };
}

/** The same for a tool outside the catalogue. */
function extraToolListing(catalog: AppCapabilityCatalog, tool: McpExtraTool) {
  return {
    description: tool.description,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    _meta: { 'oxy/appId': catalog.appId },
  };
}

/** Every tool a server registered from these inputs lists, as source data. */
export function listedMcpTools(
  catalog: AppCapabilityCatalog,
  extraTools: readonly McpExtraTool[] = [],
) {
  return [
    ...catalog.tools
      .filter((tool) => tool.exposure.includes('mcp'))
      .map((tool) => ({
        name: tool.name,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        ...catalogToolListing(catalog, tool),
      })),
    ...extraTools.map((tool) => ({
      name: tool.name,
      inputSchema: tool.inputSchema,
      ...extraToolListing(catalog, tool),
    })),
  ];
}

export function registerCatalogWithMcp(
  server: McpServer,
  catalog: AppCapabilityCatalog,
  handlers: CatalogToolHandlers,
  options: CatalogMcpRegistrationOptions,
): void {
  for (const definition of createCatalogMcpToolDefinitions(catalog, handlers)) {
    server.registerTool(
      definition.tool.name,
      {
        ...catalogToolListing(catalog, definition.tool),
        inputSchema: definition.inputSchema,
        ...(definition.outputSchema ? { outputSchema: definition.outputSchema } : {}),
      },
      async (untrustedInput, request): Promise<CallToolResult> => {
        const input = requireRecord(
          definition.inputSchema.parse(untrustedInput),
          `${definition.tool.name} input`,
        );
        const principal = mcpPrincipalFromAuthInfo(request.authInfo, {
          ...options.authentication,
          requiredScopes: definition.tool.requiredCapabilities,
        });
        let context = Object.freeze({
          appId: catalog.appId,
          tool: definition.tool,
          principal,
          request,
        });
        if (options.selectAccount) {
          const accountId = await options.selectAccount(input, context);
          context = Object.freeze({
            ...context,
            principal: principalActingAs(principal, accountId),
          });
        }
        const authorization = await options.authorize(input, context);
        if (!authorization.allowed) {
          throw new Error(`MCP authorization denied: ${authorization.reason}`);
        }
        // The acting account, not the token's own: a connection may cover several
        // accounts, and the app must serve exactly the member Oxy selected.
        if (authorization.effectiveAccountId !== context.principal.activeAccountId) {
          throw new Error('MCP authorization account binding mismatch');
        }
        return normalizeToolResult(definition, await definition.handler(input, context));
      },
    );
  }
  for (const tool of options.extraTools ?? []) {
    const inputSchema = jsonObjectSchemaToZod(tool.inputSchema);
    server.registerTool(
      tool.name,
      { ...extraToolListing(catalog, tool), inputSchema },
      async (untrustedInput, request): Promise<CallToolResult> => {
        const input = requireRecord(inputSchema.parse(untrustedInput), `${tool.name} input`);
        const principal = mcpPrincipalFromAuthInfo(request.authInfo, options.authentication);
        return normalizeToolResult(
          { tool },
          await tool.handler(input, Object.freeze({ appId: catalog.appId, principal, request })),
        );
      },
    );
  }
}
