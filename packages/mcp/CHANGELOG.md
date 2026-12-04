# Changelog: `@oxy.so/mcp`

## 1.5.1

### Fixed

- A client that keeps its tool list can now tell that it changed. `createCatalogMcpHttpService` reports `serverInfo.version` as `<catalog version>+<digest of the listed tools>` (names, descriptions, schemas, annotations and `_meta`, `extraTools` included) instead of the catalogue version alone, which stayed the same when tools were added.
- The stateless transports no longer advertise `tools.listChanged: true`: they have no stream to send the notification on.

### Added

- `toolSurfaceVersion` and `declareStaticToolList`, for a stateless server that builds its own `McpServer`.

## 1.5.0

### Added

- `selectAccount` on `registerCatalogWithMcp` and `createCatalogMcpHttpService`: one catalogue call can act as another member of the same connection (ADR 0020). The app proves the member's live authority; the adapter refuses an account the connection does not report, and binds `principal.activeAccountId`, `authorize` and the handler to the selected one. Without it nothing changes.
- `extraTools` (`McpExtraTool`): server tools outside the app catalogue, such as listing, linking and switching the connection's accounts. They require a live token and no catalogue capability.

## 1.4.3

- Depends on `@oxy.so/contracts` 7.

## 1.4.2

### Fixed

- The public catalogue MCP transport no longer answers `403 Origin is not allowed` before authentication. An unlisted `Origin` (every non-browser MCP client, such as Grok) got no OAuth challenge and never reached login. Origin now only decides which browser origins receive CORS headers; Bearer authentication and the pinned Host remain the gates. `configureCors` (internal transport) is unchanged.

## 1.4.1

### Changed

- Depends on `@modelcontextprotocol/sdk` ^1.32.2 (was ^1.32.1). No code change.

## 1.4.0

### Added

- Inject the shared authenticated Oxy transport for catalogue registration, introspection, connections and audit requests. Authentication and refresh stay with core; explicit external credential callbacks remain supported.

### Fixed

- Reject redirects and omit ambient cookies on authority calls.

### Changed

- Require patched Zod 4.6.7 for collection validation.
- Package against contracts 6.

## 1.3.1

### Fixed

- Depends on `@oxy.so/contracts ^5.0.0`; 1.3.0 was published with `^4.21.0`,
  which apps on contracts 5 could only satisfy with an override.

## 1.3.0

### Added

- `registerCapabilityCatalog(catalog, options)`: register the catalogue this
  process serves at startup and get back the binding
  `createInternalCatalogMcpHttpService` requires. It refuses a registration
  whose version or digest is not this catalogue's. This is Mention's
  `catalog-registration.ts`, lifted so every app has one copy.
- `capabilityCatalogDigest(catalog)`: the digest Oxy and the internal transport
  both compute.

### Changed

- `OxyMcpRequestError.message` carries Oxy's `{ error, message }` refusal text
  (bounded) when there is no OAuth `error_description`, instead of only the
  code.

## 1.2.0

### Added

- `InternalMcpRefusedError` from `createInternalCatalogMcpClient`: the app
  refused the call before it ran, so the operation did NOT happen — the MCP
  connection failed (the call was never sent) or the call came back 4xx (not
  408) or 503. Every other failure may follow a committed effect and stays a
  plain error the caller must treat as an unknown outcome. Alia read Mention's
  not-ready lane (503) as "outcome unknown" for every read until this.

## 0.6.0

### Added

- `McpConnectionState`, `mcpConnectionStateSchema` and `mcpConnectionStateFrom`:
  the account set one MCP connection may act as, as Oxy reports it on
  introspection (ADR 0020).
- `requestOxyMcpAccountLink` and `selectOxyMcpConnectionAccount` — the two
  connection calls a resource server makes on behalf of a live token: mint the
  single-use link that adds another account, and act as a member.
- `postOxyServiceJson` / `OxyMcpRequestError` for service-authenticated Oxy calls,
  shared with introspection.

### Changed

- `McpPrincipal` gains `activeAccountId` and `connection`. `accountId` is still
  the account the TOKEN is bound to; `activeAccountId` is the member to serve,
  and equals `accountId` on a connection that was never widened.
- `createCatalogMcpHttpService` binds an app's authorization decision to
  `activeAccountId`, so a catalog app serves the selected member.

## 0.1.0

### Added

- Canonical app-catalog adaptation to MCP tools with matching input and output
  schemas.
- OAuth protected-resource validation with exact resource, audience, account
  and live-authorization checks.
