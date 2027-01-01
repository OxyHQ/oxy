#!/usr/bin/env bun
/**
 * Probe the CSP the live Accounts Worker serves, including any edge rules
 * between the Worker and the browser. Only public unauthenticated GETs.
 * For local verification set SMOKE_TARGET to the local Worker origin.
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

// The Expo document includes its own inline bootstrap. An empty match
// would make this hash check vacuous.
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

record(
  'serves the Expo management app and its versioned entry',
  /src="\/_expo\/static\/js\/web\/entry-[a-f0-9]+\.js"/.test(html) && html.includes('id="root"'),
  '',
);

process.stdout.write(
  failed ? '\nAccounts CSP smoke gate FAILED\n' : '\nAccounts CSP smoke gate OK\n',
);
process.exit(failed ? 1 : 0);
