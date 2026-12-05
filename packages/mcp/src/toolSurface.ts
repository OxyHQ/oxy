import { createHash } from 'node:crypto';
import { canonicalCapabilityJson } from '@oxy.so/contracts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * What a stateless server owes a client that keeps its tool list.
 *
 * Such a client may run `initialize` on every session and `tools/list` only when
 * something there tells it to. A stateless server has no stream to push
 * `notifications/tools/list_changed` on, so `initialize` is the only signal it
 * has: the version it reports there must name the tools it serves, and it must
 * not promise a notification it never sends.
 */

/**
 * `<version>+<digest of the served tools>`: it changes when anything a client
 * lists changes, and only then. Give each tool exactly what `tools/list`
 * describes it with (name, description, schemas, annotations, `_meta`).
 * Order does not count.
 */
export function toolSurfaceVersion(
  version: string,
  tools: ReadonlyArray<Readonly<{ name: string; [field: string]: unknown }>>,
): string {
  const listed = [...tools].sort((left, right) => left.name.localeCompare(right.name, 'en'));
  const digest = createHash('sha256').update(canonicalCapabilityJson(listed)).digest('hex');
  return `${version}+${digest.slice(0, 12)}`;
}

/**
 * Withdraw the `tools.listChanged` the SDK advertises for every server with a
 * tool. Call after registering the tools and before connecting.
 */
export function declareStaticToolList(server: McpServer): void {
  server.server.registerCapabilities({ tools: { listChanged: false } });
}
