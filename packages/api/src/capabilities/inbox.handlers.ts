import { createHash } from 'node:crypto';
import type { AppCapabilityCatalog, CatalogTool } from '@oxy.so/contracts';
import type {
  CatalogInvocationContext,
  CatalogToolHandler,
  CatalogToolHandlers,
} from '@oxy.so/mcp';

import {
  finalizeCapabilityEffectFor,
  reserveCapabilityEffectFor,
} from '../services/capabilityRuntimeStore.service';
import { ApiError, BadRequestError, ConflictError } from '../utils/error';
import { INBOX_CAPABILITY_CATALOG } from './inbox.catalog';
import { INBOX_TOOLS, type InboxToolInput, type InboxToolResult } from './inbox.tools';

/**
 * The external Inbox MCP adapter: OAuth-bound MCP calls onto the same tool
 * functions Alia's capability tickets reach (`inbox.tools.ts`).
 *
 * MCP adds two arguments. `accountId` makes one call act as another account of
 * the same connection (`inbox.accounts.ts` proves it may; by the time a handler
 * runs, `principal.activeAccountId` is the account to serve). The other is the
 * retry key. Over HTTP it is the
 * `Idempotency-Key` header, so the catalog no longer asks the model for it; an
 * MCP tool call has no per-call headers, so for every tool that requires one
 * the MCP view of the catalog declares a REQUIRED `idempotencyKey` argument —
 * the contract external MCP clients have always had. It stays required rather
 * than derived: a key derived from the arguments would refuse a deliberate
 * second identical send forever, and a random one would protect nothing, so
 * only the client can say which calls are retries of the same action.
 */

export const INBOX_ACCOUNT_ARGUMENT = 'accountId';
export const inboxAccountReference = {
  type: 'string',
  minLength: 1,
  maxLength: 255,
} as const;
const accountArgument = {
  ...inboxAccountReference,
  description:
    'Which connected email account THIS ONE call acts as: an account id or email address from ' +
    "listAccounts. Omit it to use the connection's active account, the default. Change the " +
    'default with switchAccount; connect another account with linkAccount. Ids of emails, ' +
    'mailboxes and files belong to one account, so pass the same value on follow-up calls. ' +
    '(`mailbox` is a folder, not an account.)',
} as const;

const IDEMPOTENCY_ARGUMENT = 'idempotencyKey';
const idempotencyArgument = {
  type: 'string',
  minLength: 1,
  maxLength: 255,
  description:
    'A key you generate once for this action (a UUID, for example) and reuse only when retrying ' +
    'the SAME action. A key already used is refused instead of acting twice.',
} as const;

function withTransportArguments(tool: CatalogTool): CatalogTool {
  if (!tool.exposure.includes('mcp')) return tool;
  const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
  for (const reserved of [INBOX_ACCOUNT_ARGUMENT, IDEMPOTENCY_ARGUMENT]) {
    if (Object.prototype.hasOwnProperty.call(properties, reserved)) {
      throw new Error(`Inbox tool ${tool.name} must not declare the reserved ${reserved} argument`);
    }
  }
  const required = Array.isArray(tool.inputSchema.required)
    ? (tool.inputSchema.required as string[])
    : [];
  const retryable = tool.idempotency === 'required';
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...properties,
        [INBOX_ACCOUNT_ARGUMENT]: accountArgument,
        ...(retryable ? { [IDEMPOTENCY_ARGUMENT]: idempotencyArgument } : {}),
      },
      ...(retryable ? { required: [...required, IDEMPOTENCY_ARGUMENT] } : {}),
    },
  };
}

/**
 * The catalog as MCP clients see it: the canonical one plus MCP's account and
 * retry-key arguments.
 */
export const INBOX_MCP_CATALOG: AppCapabilityCatalog = Object.freeze({
  ...INBOX_CAPABILITY_CATALOG,
  tools: INBOX_CAPABILITY_CATALOG.tools.map(withTransportArguments),
});

async function executeEffect(
  tool: string,
  idempotencyKey: string,
  context: CatalogInvocationContext,
  execute: () => Promise<InboxToolResult>,
): Promise<InboxToolResult> {
  const identity = {
    effectiveAccountId: context.principal.activeAccountId,
    appSlug: INBOX_CAPABILITY_CATALOG.appId,
    tool,
    keyHash: createHash('sha256').update(idempotencyKey).digest('hex'),
  } as const;
  const reserved = await reserveCapabilityEffectFor({
    ...identity,
    authorizationId: `mcp:${context.principal.clientId}`,
  });
  if (!reserved) {
    throw new ConflictError('This idempotency key has already been used');
  }

  try {
    const result = await execute();
    await finalizeCapabilityEffectFor({ ...identity, statusCode: 200 });
    return result;
  } catch (error) {
    await finalizeCapabilityEffectFor({
      ...identity,
      statusCode: error instanceof ApiError ? error.statusCode : 500,
    });
    throw error;
  }
}

function handlerFor(tool: CatalogTool): CatalogToolHandler {
  const run = INBOX_TOOLS[tool.name];
  if (!run) throw new Error(`Inbox MCP tool ${tool.name} has no implementation`);
  // An MCP connection acts as one whole account; mailbox-scoped authority
  // exists only for capability tickets.
  if (tool.idempotency !== 'required') {
    return async (rawInput, context) => {
      const { [INBOX_ACCOUNT_ARGUMENT]: _account, ...input } = rawInput;
      return {
        structuredContent: await run(input, { accountId: context.principal.activeAccountId }),
      };
    };
  }
  return async (rawInput, context) => {
    const {
      [INBOX_ACCOUNT_ARGUMENT]: _account,
      [IDEMPOTENCY_ARGUMENT]: idempotencyKey,
      ...input
    } = rawInput;
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0) {
      throw new BadRequestError(`${IDEMPOTENCY_ARGUMENT} is required`);
    }
    const accountId = context.principal.activeAccountId;
    return {
      structuredContent: await executeEffect(tool.name, idempotencyKey, context, () =>
        run(input as InboxToolInput, { accountId, idempotencyKey }),
      ),
    };
  };
}

export const INBOX_MCP_HANDLERS: CatalogToolHandlers = Object.freeze(
  Object.fromEntries(
    INBOX_MCP_CATALOG.tools
      .filter(({ exposure }) => exposure.includes('mcp'))
      .map((tool) => [tool.name, handlerFor(tool)]),
  ),
);
