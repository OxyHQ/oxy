#!/usr/bin/env bun
/**
 * Post-deploy smoke gate for accounts.oxy.so: every inline script the origin
 * SERVES is allowed by the CSP the origin SERVES.
 *
 * Why a live gate when the Bloom Worker derives the hashes from the build's own
 * page (`web.security`, Bloom ADR 0013)? Because that only guarantees they agree
 * at the Worker. Everything after it is unguarded: an edge rule that replaces the
 * header. A blocked inline script leaves a working-looking app (the page
 * still boots from its entry module) with the theme painted late and the
 * strings catalog missing; the only symptom is a console error nobody is
 * looking at. That is what this turns red.
 *
 * Public, unauthenticated GET only. No cookies, no secrets.
 *
 * Usage:
 *   bun run packages/accounts/bloom/scripts/smoke-csp.ts
 *   SMOKE_TARGET=https://accounts.oxy.so bun run packages/accounts/bloom/scripts/smoke-csp.ts
 */

import { cspSourcesFor, extractInlineScripts, inlineScriptCspHash } from '@oxy.so/core/server';

const TARGET = (process.env.SMOKE_TARGET || 'https://accounts.oxy.so').replace(/\/+$/, '');
const REQUEST_TIMEOUT_MS = 15000;

let failed = false;

/** Standard-out / standard-error are this CLI gate's intended output channel. */
function record(name: string, ok: boolean, detail: string): void {
  if (!ok) failed = true;
  const line = `  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}\n`;
  (ok ? process.stdout : process.stderr).write(line);
}

process.stdout.write(`Accounts CSP smoke gate → ${TARGET}\n`);

const response = await fetch(`${TARGET}/`, {
  redirect: 'manual',
  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
});
const html = await response.text();
const policy = response.headers.get('content-security-policy') ?? '';

record('serves HTML', response.status === 200 && html.length > 0, `status ${response.status}`);
record('serves a Content-Security-Policy', policy.length > 0, policy ? '' : 'header absent');

// `script-src-elem` is what the browser reports for an inline <script> element;
// it is undefined in this policy, so enforcement falls back to `script-src`.
// Read both, in that order, rather than assuming which one the policy defines.
const elemSources = cspSourcesFor(policy, 'script-src-elem');
const scriptSources = elemSources.length > 0 ? elemSources : cspSourcesFor(policy, 'script-src');

const inlineScripts = extractInlineScripts(html);

// Vacuity floor. "0 inline scripts, 0 of them blocked" is the same PASS as a
// correctly-hashed policy, so a build that stops writing its inline scripts
// (the Bloom page's theme prepaint, boot guard and strings catalog) would
// silently retire this gate. Removing it must be a decision, not a
// side effect.
record(
  'served HTML contains at least one inline script',
  inlineScripts.length > 0,
  `found ${inlineScripts.length}`,
);

for (const [index, source] of inlineScripts.entries()) {
  const hash = inlineScriptCspHash(source);
  const allowed = scriptSources.includes(hash);
  record(
    `inline script #${index + 1} is allowed by hash`,
    allowed,
    `${hash} ${allowed ? 'present in' : 'MISSING from'} script-src`,
  );
}

// Negative control for the check above. `includes(hash)` would also be
// satisfied by a policy containing every conceivable source, or by a parser
// that returned the whole header as one token — this asserts the check can
// still say no.
record(
  'a hash the build did not derive is NOT allowed',
  !scriptSources.includes(inlineScriptCspHash('/* never shipped */')),
  'control hash correctly absent',
);

// Ask Alia loads the voice worklets (script + wasm) from gemies.ai and talks to the
// Gemies API over HTTP and its voice socket; if the policy drops either, the header
// button still renders and the sheet silently fails to start. The unrelated origins
// are the negative controls.
// EXACT token membership in a directive's source list (already split on `;` and
// whitespace by `cspSourcesFor`) -- never a substring test on the header.
const hasToken = (sources: readonly string[], token: string): boolean =>
  sources.some((source) => source === token);
const connectSources = cspSourcesFor(policy, 'connect-src');
record(
  'script-src allows the Gemies web origin and WebAssembly',
  hasToken(scriptSources, 'https://gemies.ai') && hasToken(scriptSources, "'wasm-unsafe-eval'"),
  '',
);
record(
  'connect-src allows the Gemies API and its voice socket',
  hasToken(connectSources, 'https://api.gemies.ai') &&
    hasToken(connectSources, 'wss://api.gemies.ai') &&
    !hasToken(connectSources, 'https://api.not-gemies.example'),
  '',
);

// The effect, not just the header: the page boots the Bloom app, whose inline
// scripts the hashes are for (the theme's prepaint runs before the first paint).
record(
  "the served HTML is the Bloom app's page (its entry module and root)",
  html.includes('/entry.js') && html.includes('id="root"'),
  '',
);

process.stdout.write(
  failed ? '\nAccounts CSP smoke gate FAILED\n' : '\nAccounts CSP smoke gate OK\n',
);
process.exit(failed ? 1 : 0);
