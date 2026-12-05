# @oxy.so/mcp

Shared MCP catalogue, HTTP and OAuth resource transport for Oxy products and
external integrations.

An own product uses its `OxyServer` workload transport for catalogue registration,
central introspection, account connection operations and audit/event posts:

```ts
import { OxyServer } from '@oxy.so/core/server';
import { registerCapabilityCatalog, postOxyServiceJson } from '@oxy.so/mcp';

const oxyApiUrl = 'https://api.oxy.so';
const oxy = new OxyServer({ baseURL: oxyApiUrl });
const transport = oxy.createServiceClient({ baseURL: oxyApiUrl, audience: 'oxy-api' });

const binding = await registerCapabilityCatalog(catalog, { oxyApiUrl, transport });
await postOxyServiceJson(event, { endpoint: `${oxyApiUrl}/capabilities/audit`, transport });
```

The transport owns authentication, token renewal and recipient binding. MCP
helpers do not mint tokens or run a second refresh loop. Keep the transport for
the process lifetime and dispose it during shutdown. A local process can give
`OxyServer` the optional temporary IAM provider from `@oxy.so/core/server/aws`.

`introspectOxyMcpAccessToken`, `requestOxyMcpAccountLink`,
`selectOxyMcpConnectionAccount` and `createCatalogMcpHttpService` accept the same
`transport` option. `createCatalogMcpHttpService` also supports its existing
`introspectToken` callback for a colocated authority.

External callers retain `getServiceToken`, optional `invalidateServiceToken`
and an optional `fetch`. This lane cannot be combined with `transport`. Oxy
still decides whether the presented external credential may use the endpoint.
All authority reads are uncached; redirects and ambient cookies are disabled.
Resource scopes on third-party MCP connections remain enforced.

## Several accounts on one connection

A connection can hold several accounts (ADR 0020). A catalogue server acts as the
connection's active account unless it passes `selectAccount`, which names the
account for one call: prove that member's live authority there and throw
otherwise. The adapter accepts only accounts the connection reports and binds
`principal.activeAccountId` to the choice, so authorization, idempotency and audit
follow the account actually used. `extraTools` registers the tools a person needs
to manage the set (list, link, switch) beside the catalogue, without adding them
to it. A remote resource server builds them on `requestOxyMcpAccountLink` and
`selectOxyMcpConnectionAccount`.

## Clients that keep the tool list

Some clients run `initialize` on every session and `tools/list` only when
`initialize` answers differently. Both HTTP transports are stateless, so they
declare `tools.listChanged: false`, and the public one reports
`serverInfo.version` as `<catalog version>+<digest of the listed tools>`. A
server that builds its own `McpServer` uses `toolSurfaceVersion` and
`declareStaticToolList` for the same two things.

