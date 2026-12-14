/**
 * Post-deploy smoke gate for auth.oxy.so (third-party OAuth IdP).
 *
 * Runs AFTER the `oxy-auth` Cloudflare Pages deploy and hits the LIVE host using
 * ONLY public, unauthenticated endpoints (no cookies, no secrets). It asserts the
 * post-FedCM-deletion contract so a broken deploy turns the workflow RED instead
 * of silently breaking sign-in for the whole ecosystem.
 *
 * The IdP is a static SPA plus ONE Pages Functions directory, `functions/hub/*`
 * (the browser DeviceSession hub — issue #937 Phase 5, ADR 0003). It still
 * enumerates device accounts through the SAME device-first SDK path every app
 * uses (`useDeviceSwitcher`), so the bespoke chooser-feed Pages Function deleted
 * in the 2c cutover has not come back and is not probed here.
 *
 * The hub routes are deliberately NOT probed either: every one of them is a
 * `POST` behind three CSRF gates, so a request this script could make is one the
 * edge must refuse — a check whose only passing answer is 403 says nothing about
 * whether the layer works. Verifying the hub means driving a real browser, which
 * is not what a post-deploy curl gate is for.
 *
 * What it catches:
 *   - SPA renders blank / build totally broken   → `/`, `/login`, `/authorize` lose the SPA root marker.
 *   - `/authorize` not routed at all             → a PKCE-bound authorize URL stops answering 200 with the SPA shell.
 *   - `/device` not served                        → the link `codea login` prints stops answering 200 with the SPA shell.
 *   - the email link's page not served            → `/email-signin` loses the SPA shell.
 *   - FedCM manifest NOT removed                  → `/.well-known/web-identity` still serves the FedCM config JSON.
 *   - the browser bridge not served              → `/bridge` answers the SPA shell (or nothing) instead of its own tiny page.
 *
 * What it CANNOT catch, despite an earlier comment here claiming otherwise: a
 * client-side render failure such as #784. See {@link checkAuthorizeWithPkce}.
 *
 * Usage:
 *   bun run packages/auth/scripts/smoke-idp.ts
 *   SMOKE_TARGET=https://auth.oxy.so bun run packages/auth/scripts/smoke-idp.ts
 *
 * Exit code is non-zero if ANY assertion fails. No external dependencies — uses
 * only `fetch` and the standard runtime so it runs identically in CI and locally.
 */

/** Host under test. Configurable so it can target a custom-domain too. */
const PRIMARY_TARGET = (process.env.SMOKE_TARGET || 'https://auth.oxy.so').replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 15000;
/** The single DOM marker the Vite SPA mounts into (`packages/auth/index.html`). */
const SPA_ROOT_MARKER = 'id="root"';

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: CheckResult[] = [];

/** Standard-out / standard-error are this CLI gate's intended output channel. */
function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

function logError(line: string): void {
  process.stderr.write(`${line}\n`);
}

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  const tag = ok ? 'PASS' : 'FAIL';
  log(`  [${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
}

interface FetchOutcome {
  status: number;
  contentType: string;
  body: string;
  headers: Headers;
  error?: string;
}

async function probe(url: string, init?: RequestInit): Promise<FetchOutcome> {
  try {
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await res.text();
    return {
      status: res.status,
      contentType: res.headers.get('content-type') || '',
      body,
      headers: res.headers,
    };
  } catch (err) {
    return {
      status: 0,
      contentType: '',
      body: '',
      headers: new Headers(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Parse a JSON body, returning `null` (never throwing) on invalid JSON. */
function parseJson(body: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(body) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A SPA HTML page MUST be 200 and contain the SPA root marker. */
async function checkSpaPage(hostBase: string, path: string): Promise<void> {
  const out = await probe(`${hostBase}${path}`, { headers: { Accept: 'text/html' } });
  if (out.error) {
    record(`SPA ${path}`, false, `request failed: ${out.error}`);
    return;
  }
  if (out.status !== 200) {
    record(`SPA ${path}`, false, `expected 200, got ${out.status}`);
    return;
  }
  if (!out.body.includes(SPA_ROOT_MARKER)) {
    record(`SPA ${path}`, false, `missing SPA root marker (${SPA_ROOT_MARKER}) — build broken?`);
    return;
  }
  record(`SPA ${path}`, true, '200 + root marker present');
}

/**
 * A PKCE-bound authorize URL must still be SERVED. That is all this proves, and
 * it is worth being precise about, because this check was once believed to cover
 * the blank-page bug in #784 and covers none of it:
 *
 *  - the marker it looks for lives in `index.html`, which the static host
 *    returns for every route whether or not React then dies on the client;
 *  - `oxy_dk_smoke_client` is not a registered application, and the authorize
 *    page redirects an unresolvable client to `/login` well before it reaches
 *    the Commons lane. Using a REAL client id here would not help either — it
 *    would create a live authorization request against production on every
 *    deploy — so the substitution is deliberate, not an oversight.
 *
 * The render itself is covered where it can actually be observed, against a real
 * production bundle: `lib/__tests__/authorize-surface-bundle.test.ts`.
 */
async function checkAuthorizeWithPkce(hostBase: string): Promise<void> {
  const params = new URLSearchParams({
    client_id: 'oxy_dk_smoke_client',
    redirect_uri: 'https://app.example.com/callback',
    response_type: 'code',
    scope: 'openid profile',
    state: 'smoke-state',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
  });
  const path = `/authorize?${params.toString()}`;
  await checkSpaPage(hostBase, path);
}

/**
 * The device approval link a CLI prints must still be SERVED. Same limit as
 * {@link checkAuthorizeWithPkce}: the static host answers every path with
 * `index.html`, so this proves the deploy is up, not that the page renders —
 * that is `components/__tests__/device-page.test.tsx`. The code is well-formed
 * but minted by nobody; a curl runs no JavaScript, so no approval lookup reaches
 * the API from here.
 */
async function checkDeviceApproval(hostBase: string): Promise<void> {
  await checkSpaPage(hostBase, `/device?user_code=${'0'.repeat(32)}`);
}

/**
 * `/bridge` is its OWN page (`bridge.html`, ADR 0029 D2) — a few KB with no
 * React, which every Oxy app opens from its first sign-in press to join the
 * browser's device. If the host answered the SPA shell here instead, the window
 * would boot the whole IdP and never answer. A curl runs no JavaScript, so this
 * proves the page is served, not that it answers; `lib/__tests__/bridge.test.ts`
 * covers the answer.
 */
async function checkBridgePage(hostBase: string): Promise<void> {
  const out = await probe(`${hostBase}/bridge`, { headers: { Accept: 'text/html' } });
  if (out.error) {
    record('bridge page', false, `request failed: ${out.error}`);
    return;
  }
  if (out.status !== 200) {
    record('bridge page', false, `expected 200, got ${out.status}`);
    return;
  }
  if (out.body.includes(SPA_ROOT_MARKER) || !/\/assets\/bridge-[^"]+\.js/.test(out.body)) {
    record('bridge page', false, 'served the SPA shell, not bridge.html');
    return;
  }
  record('bridge page', true, '200 + its own entry, not the SPA');
}

/**
 * The FedCM manifest MUST be GONE. `GET /.well-known/web-identity` no longer has
 * a handler, so it falls through to the SPA (or 404) — anything EXCEPT a valid
 * `200 application/json` FedCM config with `provider_urls` is a pass. A regression
 * that re-adds the endpoint (200 JSON + provider_urls) fails.
 */
async function checkWebIdentityGone(hostBase: string): Promise<void> {
  const out = await probe(`${hostBase}/.well-known/web-identity`, {
    headers: { Accept: 'application/json' },
  });
  if (out.error) {
    record('web-identity removed', false, `request failed: ${out.error}`);
    return;
  }
  const json = out.contentType.includes('application/json') ? parseJson(out.body) : null;
  if (out.status === 200 && json && Array.isArray(json.provider_urls)) {
    record(
      'web-identity removed',
      false,
      'FedCM manifest is STILL served (provider_urls present) — endpoint not deleted',
    );
    return;
  }
  record(
    'web-identity removed',
    true,
    `no FedCM manifest (status ${out.status}, ${out.contentType || 'no content-type'})`,
  );
}

/**
 * auth.oxy.so is a SENSITIVE origin (ADR 0024 D1): its CSP must NOT allow the
 * Cloudflare Insights beacon or any analytics host, and must keep `'self'`
 * scripts and framing denied. A deploy that brings third-party measurement back
 * to the page where people sign in fails here.
 */
async function checkSecurityHeaders(hostBase: string): Promise<void> {
  const out = await probe(`${hostBase}/`, { headers: { Accept: 'text/html' } });
  if (out.error) {
    record('security headers', false, `request failed: ${out.error}`);
    return;
  }
  const csp = out.headers.get('content-security-policy') || '';
  if (!csp) {
    record('security headers', false, 'missing Content-Security-Policy header');
    return;
  }
  const missing: string[] = [];
  for (const forbidden of ['cloudflareinsights.com', 'posthog.com']) {
    if (csp.includes(forbidden)) missing.push(`no ${forbidden} (sensitive origin)`);
  }
  if (!csp.includes("script-src 'self'")) missing.push("'self' in script-src");
  if (out.headers.get('x-frame-options')?.toUpperCase() !== 'DENY') {
    missing.push('X-Frame-Options: DENY');
  }
  // The rest of the holder policy (ADR 0028 D2): this origin opens roots.
  if (!csp.includes("form-action 'none'")) missing.push("form-action 'none'");
  if (out.headers.get('referrer-policy') !== 'no-referrer')
    missing.push('Referrer-Policy: no-referrer');
  if (!out.headers.get('permissions-policy')?.includes('publickey-credentials-get=()')) {
    missing.push('Permissions-Policy with WebAuthn off (ADR 0030)');
  }
  // The third-party OAuth popup reports back to its opener; COOP would sever it.
  if (out.headers.get('cross-origin-opener-policy')) missing.push('NO Cross-Origin-Opener-Policy');
  if (missing.length > 0) {
    record('security headers', false, `missing: ${missing.join('; ')}`);
    return;
  }
  record(
    'security headers',
    true,
    'strict CSP (no beacon or analytics hosts), X-Frame-Options and the holder policy present',
  );
}

/**
 * Sign-in and consent screens have no place in search results: every address
 * answers `X-Robots-Tag: noindex`, and the pages say so in their head.
 */
async function checkNoindex(hostBase: string): Promise<void> {
  for (const path of ['/', '/login', '/authorize?client_id=x', '/device', '/bridge']) {
    const out = await probe(`${hostBase}${path}`, { headers: { Accept: 'text/html' } });
    const header = out.headers.get('x-robots-tag') ?? '';
    const meta = out.body.includes('<meta name="robots" content="noindex"');
    record(
      `noindex ${path}`,
      header.includes('noindex') && meta,
      `X-Robots-Tag: ${header || 'missing'}, meta robots ${meta ? 'present' : 'missing'}`,
    );
  }
}

/**
 * `/robots.txt` is a real text file that lets crawlers in: the noindex above is
 * only read by a crawler that is allowed to fetch the page.
 */
async function checkRobotsTxt(hostBase: string): Promise<void> {
  const out = await probe(`${hostBase}/robots.txt`);
  const ok =
    out.status === 200 &&
    out.contentType.startsWith('text/plain') &&
    /^Allow: \/$/m.test(out.body) &&
    !/^Disallow:[ \t]*\S/m.test(out.body);
  record('robots.txt', ok, `${out.status} ${out.contentType || 'no content-type'}`);
}

async function run(): Promise<void> {
  log(`\nauth.oxy.so smoke gate — target: ${PRIMARY_TARGET}\n`);

  await checkSpaPage(PRIMARY_TARGET, '/login');
  await checkSpaPage(PRIMARY_TARGET, '/authorize');
  await checkSpaPage(PRIMARY_TARGET, '/email-signin');
  await checkAuthorizeWithPkce(PRIMARY_TARGET);
  await checkDeviceApproval(PRIMARY_TARGET);
  await checkBridgePage(PRIMARY_TARGET);
  await checkWebIdentityGone(PRIMARY_TARGET);
  await checkSecurityHeaders(PRIMARY_TARGET);
  await checkNoindex(PRIMARY_TARGET);
  await checkRobotsTxt(PRIMARY_TARGET);

  const failed = results.filter((r) => !r.ok);
  log(
    `\n${failed.length === 0 ? 'OK' : 'FAILED'}: ${results.length - failed.length}/${results.length} checks passed.`,
  );
  if (failed.length > 0) {
    logError(`\n${failed.length} assertion(s) failed:`);
    for (const f of failed) {
      logError(`  - ${f.name}: ${f.detail}`);
    }
    process.exit(1);
  }
}

run().catch((err) => {
  logError(`auth smoke gate crashed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
