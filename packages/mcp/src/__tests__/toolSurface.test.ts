import type { AppCapabilityCatalog, CatalogTool } from '@oxy.so/contracts';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpExtraTool } from '../catalogAdapter';
import { createCatalogMcpHttpService } from '../httpTransport';
import { toolSurfaceVersion } from '../toolSurface';

const ISSUER = 'http://127.0.0.1:3999';
const resource = 'http://127.0.0.1:3998';

const search: CatalogTool = {
  name: 'searchNotes',
  version: '1.0.0',
  description: 'Search notes.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  capabilityPackage: 'read',
  requiredCapabilities: ['notes.read'],
  resourceTypes: ['noted_account'],
  effect: 'read',
  idempotency: 'none',
  rollback: 'none',
  exposure: ['mcp'],
  limitKeys: [],
  invocation: { method: 'GET', path: '/notes' },
};
const read: CatalogTool = {
  ...search,
  name: 'readNote',
  invocation: { method: 'GET', path: '/notes/one' },
};
const accounts: McpExtraTool = {
  name: 'listAccounts',
  description: 'List the accounts.',
  inputSchema: { type: 'object', additionalProperties: false },
  handler: async () => ({ content: [] }),
};

/** What a client sees from `initialize` and `tools/list` on one service. */
async function advertised(tools: CatalogTool[], extraTools?: McpExtraTool[]) {
  const catalog: AppCapabilityCatalog = {
    schemaVersion: '1',
    appId: 'noted',
    version: '1.2.0',
    audience: 'oxy-noted-api',
    internalBaseUrl: 'http://127.0.0.1:3001',
    accountResourceType: 'noted_account',
    externalMcp: { resource },
    tools,
    events: [],
  };
  const now = Math.floor(Date.now() / 1000);
  const service = createCatalogMcpHttpService({
    catalog,
    handlers: Object.fromEntries(tools.map((tool) => [tool.name, async () => ({ content: [] })])),
    extraTools,
    authorizationServer: ISSUER,
    introspectToken: async () => ({
      iss: ISSUER,
      sub: 'account-1',
      aud: catalog.audience,
      resource,
      client_id: 'client-1',
      scope: 'notes.read',
      jti: 'token-1',
      iat: now,
      exp: now + 600,
      account_id: 'account-1',
    }),
    authorize: async () => ({ allowed: false, reason: 'unused' }),
  });
  const server = createServer((request, response) => {
    void service.handleMcp(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const rpc = <T>(method: string, params: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
      const call = httpRequest(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          method: 'POST',
          path: '/mcp',
          headers: {
            host: new URL(resource).host,
            authorization: 'Bearer token',
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (response) => {
          let data = '';
          response.on('data', (chunk) => {
            data += chunk;
          });
          response.on('end', () => resolve((JSON.parse(data) as { result: T }).result));
        },
      );
      call.on('error', reject);
      call.end(body);
    });
  try {
    const initialized = await rpc<{
      capabilities: { tools?: { listChanged?: boolean } };
      serverInfo: { version: string };
    }>('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'surface-test', version: '1.0.0' },
    });
    const listed = await rpc<{ tools: Array<{ name: string }> }>('tools/list', {});
    return {
      version: initialized.serverInfo.version,
      listChanged: initialized.capabilities.tools?.listChanged,
      names: listed.tools.map((tool) => tool.name),
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('the tool surface a stateless server advertises', () => {
  it('names the listed tools in the version and promises no list notification', async () => {
    const first = await advertised([search, read], [accounts]);

    expect(first.version).toMatch(/^1\.2\.0\+[0-9a-f]{12}$/);
    expect(first.listChanged).toBe(false);
    expect(first.names).toEqual(['searchNotes', 'readNote', 'listAccounts']);
  });

  it('keeps the version while the listed tools are the same', async () => {
    const { version } = await advertised([search, read], [accounts]);
    const sameTools = await advertised(
      [read, search, { ...search, name: 'internalOnly', exposure: ['internal'] }],
      [{ ...accounts, handler: async () => ({ content: [], isError: true }) }],
    );

    expect(sameTools.version).toBe(version);
  });

  it('changes the version when anything a client lists changes', async () => {
    const versions = [
      await advertised([search], [accounts]),
      await advertised([search]),
      await advertised([search, read], [accounts]),
      await advertised([{ ...search, description: 'Search all notes.' }], [accounts]),
      await advertised(
        [
          {
            ...search,
            inputSchema: {
              type: 'object',
              properties: { accountId: { type: 'string' } },
              additionalProperties: false,
            },
          },
        ],
        [accounts],
      ),
      await advertised([{ ...search, outputSchema: { type: 'object' } }], [accounts]),
      await advertised([{ ...search, effect: 'write' }], [accounts]),
      await advertised([search], [{ ...accounts, description: 'List every account.' }]),
      await advertised([search], [{ ...accounts, annotations: { readOnlyHint: true } }]),
    ].map(({ version }) => version);

    expect(new Set(versions).size).toBe(versions.length);
  });

  it('ignores the order tools and their fields are given in', () => {
    expect(
      toolSurfaceVersion('1.0.0', [
        { name: 'b', description: 'B' },
        { name: 'a', description: 'A' },
      ]),
    ).toBe(
      toolSurfaceVersion('1.0.0', [
        { description: 'A', name: 'a' },
        { description: 'B', name: 'b' },
      ]),
    );
  });
});
