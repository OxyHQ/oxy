import type { CatalogMcpRegistrationOptions, McpExtraTool, McpPrincipal } from '@oxy.so/mcp';
import { inArray } from '@oxy.so/db/drizzle';

import { getDb } from '../config/postgres';
import { resolveEmailAddress } from '../config/email.config';
import { users } from '../db/schema/users';
import {
  createMcpAccountLinkIntent,
  requireMcpConnectionMember,
  resolveMcpConnectionState,
  setMcpConnectionActiveAccount,
} from '../services/mcpConnection.service';
import { resolveLiveMcpAccessToken } from '../services/mcpOAuth.service';
import { accountNameParts, composeDisplayName } from '../utils/displayName';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/error';
import { accountNameColumns } from '../utils/publicUserProjection';
import { INBOX_ACCOUNT_ARGUMENT, inboxAccountReference } from './inbox.handlers';

/**
 * The accounts of one Inbox MCP connection (ADR 0020).
 *
 * MCP clients key a connector by server URL, so a person has ONE Inbox
 * connection however many accounts they run. These tools let the model list
 * that connection's accounts, hand out a link to add one and change which one
 * is the default; `selectAccount` makes a single call act as one of them. Oxy's
 * connection service owns the set and every authority decision. This runs in
 * the authority's own process, so it calls the service instead of the
 * `/auth/mcp/oauth/connections/*` routes a remote resource server uses.
 */

type ToolRequest = Parameters<McpExtraTool['handler']>[1]['request'];

interface AccountProfile {
  email?: string;
  displayName?: string;
}

async function accountProfiles(
  accountIds: readonly string[],
): Promise<Map<string, AccountProfile>> {
  const rows = await getDb()
    .select({ id: users.id, username: users.username, ...accountNameColumns })
    .from(users)
    .where(inArray(users.id, [...accountIds]));
  return new Map(
    rows.map((row) => {
      const displayName = composeDisplayName({ name: accountNameParts(row) });
      return [
        row.id,
        {
          ...(row.username ? { email: resolveEmailAddress(row.username) } : {}),
          ...(displayName ? { displayName } : {}),
        },
      ];
    }),
  );
}

function memberIds(principal: McpPrincipal): string[] {
  return (
    principal.connection?.accounts.map((account) => account.account_id) ?? [
      principal.activeAccountId,
    ]
  );
}

/**
 * The member an account id or email address names. Only this connection's
 * accounts are looked up, so the answer says nothing about any other account.
 */
async function resolveMember(candidates: readonly string[], reference: unknown): Promise<string> {
  const wanted = typeof reference === 'string' ? reference.trim() : '';
  if (candidates.includes(wanted)) return wanted;
  const profiles = await accountProfiles(candidates);
  const match = candidates.find(
    (id) => profiles.get(id)?.email?.toLowerCase() === wanted.toLowerCase(),
  );
  if (!match) {
    throw new NotFoundError(
      'That account is not connected to this connector. Call listAccounts to see the connected ' +
        'accounts, or linkAccount to add one.',
    );
  }
  return match;
}

export function createInboxMcpAccounts(applicationId: () => Promise<string>): {
  tools: readonly McpExtraTool[];
  selectAccount: NonNullable<CatalogMcpRegistrationOptions['selectAccount']>;
} {
  /** The live grant behind the token this request presented: the connection's origin. */
  const originGrant = async (request: ToolRequest) => {
    const token = request.authInfo?.token;
    const resolved = token ? await resolveLiveMcpAccessToken(token, await applicationId()) : null;
    if (!resolved) throw new UnauthorizedError('The MCP access token is invalid or revoked');
    return resolved.grant;
  };

  const listAccounts = async (request: ToolRequest) => {
    const connection = await resolveMcpConnectionState(await originGrant(request));
    const profiles = await accountProfiles(connection.accounts.map((a) => a.account_id));
    return {
      structuredContent: {
        data: connection.accounts.map((account) => ({
          accountId: account.account_id,
          ...profiles.get(account.account_id),
          isActive: account.account_id === connection.active_account_id,
          isOrigin: account.is_origin,
        })),
      },
    };
  };

  const noArguments = { type: 'object', properties: {}, additionalProperties: false } as const;

  const tools: readonly McpExtraTool[] = [
    {
      name: 'listAccounts',
      description:
        'List the email accounts connected to this connector, with each account id and address. ' +
        '`isActive` marks the default: every tool acts as it unless the call passes `accountId`. ' +
        '`isOrigin` marks the account the connector was first authorized with. Call this before ' +
        'working with a particular address.',
      inputSchema: noArguments,
      annotations: { readOnlyHint: true },
      handler: (_input, { request }) => listAccounts(request),
    },
    {
      name: 'linkAccount',
      description:
        'Connect ANOTHER email account to this connector, keeping the ones already connected. ' +
        'Returns a single-use link the person opens in a browser, signed in as the account to ' +
        'add. Use this instead of reconnecting the connector, which replaces the current ' +
        'authorization.',
      inputSchema: noArguments,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      handler: async (_input, { request }) => {
        const grant = await originGrant(request);
        const intent = await createMcpAccountLinkIntent({ grant, scopes: grant.scopes });
        return {
          structuredContent: {
            data: {
              linkUrl: intent.link_url,
              expiresInSeconds: intent.expires_in,
              instructions:
                'Give this link to the person. They open it, sign in or switch to the account ' +
                'they want to add, and approve. It works once. Then call listAccounts to confirm.',
            },
          },
        };
      },
    },
    {
      name: 'switchAccount',
      description:
        'Change the default (active) account of this connector, the one every later call acts ' +
        'as when it passes no `accountId`. To act as another account for a single call, pass ' +
        '`accountId` to that tool instead.',
      inputSchema: {
        type: 'object',
        properties: {
          [INBOX_ACCOUNT_ARGUMENT]: {
            ...inboxAccountReference,
            description: 'The account id or email address, from listAccounts.',
          },
        },
        required: [INBOX_ACCOUNT_ARGUMENT],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      handler: async (input, { principal, request }) => {
        const accountId = await resolveMember(memberIds(principal), input[INBOX_ACCOUNT_ARGUMENT]);
        await setMcpConnectionActiveAccount({ grant: await originGrant(request), accountId });
        return listAccounts(request);
      },
    },
  ];

  return {
    tools,
    selectAccount: async (input, { principal, tool, request }) => {
      const reference = input[INBOX_ACCOUNT_ARGUMENT];
      if (reference === undefined) return principal.activeAccountId;
      const accountId = await resolveMember(memberIds(principal), reference);
      const member = await requireMcpConnectionMember(await originGrant(request), accountId);
      const missing = tool.requiredCapabilities.filter(
        (capability) => !member.grant.scopes.includes(capability),
      );
      if (missing.length > 0) {
        throw new ForbiddenError(
          `That account was connected without ${missing.join(', ')}. ` +
            'Add it again with linkAccount to grant it.',
        );
      }
      return accountId;
    },
  };
}
