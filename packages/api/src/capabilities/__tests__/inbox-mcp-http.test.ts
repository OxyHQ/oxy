const mockCreateCatalogMcpHttpService = jest.fn();
const mockIntrospectMcpAccessToken = jest.fn();
const mockResolveMcpResource = jest.fn();
const mockLoggerError = jest.fn();

jest.mock('@oxy.so/mcp', () => ({
  createCatalogMcpHttpService: (...args: unknown[]) => mockCreateCatalogMcpHttpService(...args),
}));
jest.mock('../../services/mcpOAuth.service', () => ({
  introspectMcpAccessToken: (...args: unknown[]) => mockIntrospectMcpAccessToken(...args),
  resolveMcpResource: (...args: unknown[]) => mockResolveMcpResource(...args),
}));
// A marked stand-in for the MCP view of the catalog, so the test proves the
// service is built from THAT view (with MCP's retry-key argument), not the
// canonical catalog it derives from.
jest.mock('../inbox.handlers', () => ({
  INBOX_MCP_CATALOG: {
    ...jest.requireActual('../inbox.catalog').INBOX_CAPABILITY_CATALOG,
    version: 'mcp-view',
  },
  INBOX_MCP_HANDLERS: {},
}));
const mockAccounts = { tools: [], selectAccount: jest.fn() };
const mockCreateInboxMcpAccounts = jest.fn((_applicationId: () => Promise<string>) => mockAccounts);
// The account tools and per-call selection are `inbox-mcp-accounts.test.ts`.
jest.mock('../inbox.accounts', () => ({
  createInboxMcpAccounts: (applicationId: () => Promise<string>) =>
    mockCreateInboxMcpAccounts(applicationId),
}));
jest.mock('../../utils/logger', () => ({
  logger: { error: (...args: unknown[]) => mockLoggerError(...args) },
}));

import {
  createInboxMcpHttpService,
  isInboxMcpResourceHost,
  parseInboxMcpAllowedOrigins,
} from '../inbox-mcp-http';

describe('Inbox MCP HTTP service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.INBOX_MCP_ALLOWED_ORIGINS;
    delete process.env.OXY_API_URL;
    mockCreateCatalogMcpHttpService.mockImplementation((options) => ({ options }));
    mockResolveMcpResource.mockResolvedValue({ registeredByApplicationId: 'application-1' });
    mockIntrospectMcpAccessToken.mockResolvedValue({
      claims: { account_id: 'account-1', sub: 'user-1' },
      connection: {
        connection_id: 'connection-1',
        origin_account_id: 'account-1',
        active_account_id: 'account-2',
        accounts: [
          { account_id: 'account-1', is_origin: true, linked_at: '2026-01-01T00:00:00.000Z' },
          { account_id: 'account-2', is_origin: false, linked_at: '2026-02-01T00:00:00.000Z' },
        ],
      },
    });
  });

  afterAll(() => {
    delete process.env.INBOX_MCP_ALLOWED_ORIGINS;
    delete process.env.OXY_API_URL;
  });

  it('has no built-in origins and normalizes configured ones', () => {
    expect(parseInboxMcpAllowedOrigins()).toEqual([]);
    expect(
      parseInboxMcpAllowedOrigins(' https://example.com,https://chatgpt.com,,https://example.com '),
    ).toEqual(['https://example.com', 'https://chatgpt.com']);
  });

  it('adapts the canonical catalog and binds introspection to its registered app', async () => {
    process.env.OXY_API_URL = 'https://api.example.test';
    process.env.INBOX_MCP_ALLOWED_ORIGINS = 'https://client.example.test';
    createInboxMcpHttpService();

    expect(mockCreateCatalogMcpHttpService).toHaveBeenCalledTimes(1);
    const options = mockCreateCatalogMcpHttpService.mock.calls[0][0];
    expect(options).toMatchObject({
      catalog: expect.objectContaining({ appId: 'inbox', version: 'mcp-view' }),
      authorizationServer: 'https://api.example.test',
      allowedOrigins: ['https://client.example.test'],
      serverName: 'inbox-mcp',
    });

    expect(options.extraTools).toBe(mockAccounts.tools);
    expect(options.selectAccount).toBe(mockAccounts.selectAccount);
    await expect(mockCreateInboxMcpAccounts.mock.calls[0]![0]()).resolves.toBe('application-1');

    // The claims travel with the connection block so the transport can build a
    // principal that knows which member account to serve.
    await expect(options.introspectToken('access-token')).resolves.toMatchObject({
      account_id: 'account-1',
      connection: { active_account_id: 'account-2' },
    });
    await options.introspectToken('second-token');
    expect(mockResolveMcpResource).toHaveBeenCalledTimes(1);
    expect(mockResolveMcpResource).toHaveBeenCalledWith('https://mcp.inbox.oxy.so');
    expect(mockIntrospectMcpAccessToken).toHaveBeenNthCalledWith(
      1,
      'access-token',
      'application-1',
    );
    expect(
      await options.authorize(
        {},
        {
          principal: { accountId: 'account-1', activeAccountId: 'account-2' },
        },
      ),
    ).toEqual({
      allowed: true,
      effectiveAccountId: 'account-2',
    });

    const error = new Error('adapter failure');
    options.logger.error('failed', error);
    expect(mockLoggerError).toHaveBeenCalledWith('failed', error);
  });

  it('does not cache a failed resource lookup', async () => {
    mockResolveMcpResource
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ registeredByApplicationId: 'application-2' });
    createInboxMcpHttpService();
    const options = mockCreateCatalogMcpHttpService.mock.calls[0][0];

    await expect(options.introspectToken('first-token')).rejects.toThrow('temporary failure');
    await expect(options.introspectToken('second-token')).resolves.toMatchObject({
      account_id: 'account-1',
    });
    expect(mockResolveMcpResource).toHaveBeenCalledTimes(2);
    expect(mockIntrospectMcpAccessToken).toHaveBeenCalledWith('second-token', 'application-2');
  });
});

describe('isInboxMcpResourceHost', () => {
  it('matches only the Inbox MCP host, case-insensitively', () => {
    expect(isInboxMcpResourceHost('mcp.inbox.oxy.so')).toBe(true);
    expect(isInboxMcpResourceHost('MCP.Inbox.Oxy.so')).toBe(true);
    expect(isInboxMcpResourceHost('api.oxy.so')).toBe(false);
    expect(isInboxMcpResourceHost(undefined)).toBe(false);
  });
});
