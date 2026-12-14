#!/usr/bin/env bun
/**
 * Write a Cloudflare Pages `_headers` file for an Oxy HTML app.
 *
 * Runs AFTER the app's build, against the directory that is about to be
 * deployed, because the CSP it writes is DERIVED from the HTML in that
 * directory: any inline `<script>` the build emits is allowed by hash. Running
 * it before the build (against `public/`) cannot see that HTML, so the app
 * ships a policy that forbids its own generated script — which is exactly how
 * `accounts.oxy.so` lost hydration: Expo's `web.output: 'static'` emits
 * `globalThis.__EXPO_ROUTER_HYDRATE__=true;` inline, CSP blocked it, and the
 * client threw away the server-rendered markup on every visit with nothing but
 * a console error to show for it.
 *
 * Per-app CSP extensions come from the caller package (cwd): `oxy.pages-headers.json`
 * when they are plain data, or `oxy.pages-headers.ts` (default export, the same
 * options) when they are composed from another package's declaration — an app
 * embedding the Gemies SDK composes `withGemiesSdkCsp` from `@gemies/sdk/csp` rather
 * than copying its origins. Both at once is refused. Hashes are never written there
 * by hand — see {@link buildOxyPagesHeaders}.
 *
 * Usage (from an app package, after the build):
 *   bun ../core/scripts/writePagesHeaders.ts dist
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildOxyPagesHeaders,
  type OxyCspExtensions,
  type OxyPagesHeadersOptions,
} from '../src/server/securityHeaders.ts';

interface PagesHeadersConfig {
  csp?: OxyCspExtensions;
  hsts?: boolean;
  sensitive?: boolean;
  noindex?: boolean;
  immutable?: string[];
}

async function loadConfig(): Promise<OxyPagesHeadersOptions> {
  const jsonPath = resolve(process.cwd(), 'oxy.pages-headers.json');
  const modulePath = resolve(process.cwd(), 'oxy.pages-headers.ts');
  if (existsSync(jsonPath) && existsSync(modulePath)) {
    process.stderr.write(
      'writePagesHeaders: both oxy.pages-headers.json and oxy.pages-headers.ts exist; keep one.\n',
    );
    process.exit(1);
  }
  const raw: PagesHeadersConfig | undefined = existsSync(modulePath)
    ? ((await import(pathToFileURL(modulePath).href)) as { default: PagesHeadersConfig }).default
    : existsSync(jsonPath)
      ? (JSON.parse(readFileSync(jsonPath, 'utf8')) as PagesHeadersConfig)
      : undefined;
  if (raw === undefined) return {};
  return {
    csp: raw.csp,
    hsts: raw.hsts,
    sensitive: raw.sensitive,
    noindex: raw.noindex,
    immutable: raw.immutable,
  };
}

/**
 * Every `.html` file under the deploy directory, at any depth: a static Expo
 * export writes one per route, and a route that is not scanned is a route whose
 * inline script is not allowed.
 */
function findHtmlFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...findHtmlFiles(path));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) {
      found.push(path);
    }
  }
  return found;
}

const NOT_FOUND_HTML =
  '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title>\n';

/**
 * The directory an `immutable` pattern covers: only `/<dir>/*` (any depth), the
 * shape a nested `404.html` can answer for. Anything else is refused, because
 * its misses would still get the shell.
 */
function immutablePrefix(pattern: string): string {
  const match = /^\/((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+)\/\*$/.exec(pattern);
  if (!match) {
    process.stderr.write(
      `writePagesHeaders: immutable pattern ${JSON.stringify(pattern)} must be a directory, ` +
        "'/<dir>/*', so a 404.html can answer its misses.\n",
    );
    process.exit(1);
  }
  return match[1] as string;
}

/**
 * Workers Static Assets in `single-page-application` mode answer EVERY miss with
 * `index.html` and ignore a nested `404.html` (measured with `wrangler dev`), so
 * an immutable rule there would keep the shell a year under a missing script's
 * name. Such an app needs a Worker that turns the miss into a 404 first; until
 * then `immutable` is refused for it.
 */
function refuseSpaFallbackHost(): void {
  const wrangler = resolve(process.cwd(), 'wrangler.toml');
  if (!existsSync(wrangler)) return;
  const toml = readFileSync(wrangler, 'utf8')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  if (/not_found_handling\s*=\s*["']single-page-application["']/.test(toml)) {
    process.stderr.write(
      'writePagesHeaders: `immutable` is refused for a Workers Static Assets app in ' +
        'single-page-application mode: it answers a missing hashed file with index.html (200), ' +
        'which the rule would keep for a year. Serve misses as 404 first.\n',
    );
    process.exit(1);
  }
}

const outputDir = resolve(process.cwd(), process.argv[2] ?? 'dist');

// Vacuity floor. Both of these look identical to a clean run otherwise: pointed
// at a directory the build does not write, this would happily create it, write
// a `_headers` nobody serves, and exit 0 — leaving the deployed origin with NO
// security headers at all. "Scanned nothing, found nothing to allow" must be a
// failure, not a pass.
if (!existsSync(outputDir)) {
  process.stderr.write(
    `writePagesHeaders: ${outputDir} does not exist. Run this AFTER the build, ` +
      'pointed at the directory being deployed.\n',
  );
  process.exit(1);
}

const htmlFiles = findHtmlFiles(outputDir);
if (htmlFiles.length === 0) {
  process.stderr.write(
    `writePagesHeaders: no .html found under ${outputDir}. Either the build produced ` +
      'no HTML or this is not the deploy directory; refusing to write a policy derived ' +
      'from nothing.\n',
  );
  process.exit(1);
}

const config = await loadConfig();
const immutablePrefixes = (config.immutable ?? []).map(immutablePrefix);
if (immutablePrefixes.length > 0) refuseSpaFallbackHost();

const outputPath = join(outputDir, '_headers');
writeFileSync(
  outputPath,
  buildOxyPagesHeaders({
    ...config,
    html: htmlFiles.map((file) => readFileSync(file, 'utf8')),
  }),
  'utf8',
);
process.stdout.write(`Wrote ${outputPath} (scanned ${htmlFiles.length} HTML file(s))\n`);

// A content-hashed name the deploy does not have (an old tab asking for the last
// release's chunk, or one fetched just before a rollback) must be a real 404.
// Pages answers an unmatched path with the CLOSEST `404.html`, and the SPA
// fallback (`index.html`, 200) only outside a directory that has one, so this
// file keeps the shell from being served, and kept a year, under a script's name.
// Measured with `wrangler pages dev`: a miss under the prefix answers 404 with
// `Cache-Control: no-store`, a real file keeps its immutable rule, and a deep link
// elsewhere still gets the shell.
for (const prefix of immutablePrefixes) {
  const notFound = join(outputDir, prefix, '404.html');
  if (existsSync(notFound)) continue;
  mkdirSync(join(outputDir, prefix), { recursive: true });
  writeFileSync(notFound, NOT_FOUND_HTML, 'utf8');
  process.stdout.write(`Wrote ${notFound} (misses under /${prefix}/ answer 404)\n`);
}
