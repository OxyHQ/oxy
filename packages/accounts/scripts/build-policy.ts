/** Compile the two policies from Core against the documents this Worker
 * actually serves. A single static _headers file would also authorize the
 * assistant's sources on the identity pages. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildOxyPagesHeaders, extractInlineScripts } from '@oxy.so/core/server';
import managementOptions from '../oxy.pages-headers';
import { bridgePage, devicePage, identityPage, managementPages } from '../web/worker.mjs';

const root = resolve(import.meta.dirname, '..');
const html = (path: string) => readFileSync(resolve(root, 'dist', path.slice(1)), 'utf8');
const pages = [...managementPages.values(), devicePage].map(html);
const identity = [identityPage, bridgePage].map(html);

if (['_headers', '_redirects'].some((file) => existsSync(resolve(root, 'dist', file)))) {
  throw new Error('Accounts security headers and redirects belong to the Worker');
}
for (const page of pages) {
  if (!page.includes('id="root"') || !page.includes('/_expo/static/js/web/entry-')) {
    throw new Error('A management page is missing the Expo entry');
  }
}
for (const page of identity) {
  if (
    extractInlineScripts(page).length ||
    !page.includes('/_identity/chunk-') ||
    page.includes('/_expo/') ||
    /<base\b/i.test(page)
  ) {
    throw new Error('Expected an isolated, external identity entry');
  }
}
if (!identity[0]?.includes('id="root"') || identity[1]?.includes('id="root"')) {
  throw new Error('The bridge must be a standalone page without an app');
}

// Core emits a Cloudflare wildcard block. Reuse every header for its route
// class and reject new path-specific rules until this Worker implements them.
function headers(block: string): Record<string, string> {
  const [rule, ...lines] = block.trim().split('\n');
  if (rule !== '/*') throw new Error('Missing security headers');
  return Object.fromEntries(
    lines.map((line) => {
      const split = line.indexOf(':');
      if (split < 1 || !line.startsWith('  ')) throw new Error('Unexpected header rule');
      return [line.slice(0, split).trim().toLowerCase(), line.slice(split + 1).trim()];
    }),
  );
}

const policies = {
  management: headers(buildOxyPagesHeaders({ ...managementOptions, html: pages })),
  identity: headers(buildOxyPagesHeaders({ sensitive: true, noindex: true, html: identity })),
};
mkdirSync(resolve(root, 'web-build'), { recursive: true });
writeFileSync(resolve(root, 'web-build/policies.json'), JSON.stringify(policies));
