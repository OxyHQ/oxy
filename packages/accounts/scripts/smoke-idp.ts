/**
 * Public, unauthenticated GETs on Accounts identity routes. The Worker must
 * serve the isolated React entry on identity routes, the standalone bridge
 * on /bridge, and the sensitive policy on both. No sign-in is attempted.
 * Set SMOKE_TARGET to a local Worker origin to exercise these gates offline.
 */
const PRIMARY_TARGET = (process.env.SMOKE_TARGET || 'https://accounts.oxy.so').replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 15000;
/** The standalone bridge has no React root. */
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
  if (
    !out.body.includes(SPA_ROOT_MARKER) ||
    !/src="\/_identity\/chunk-[a-f0-9]+\.js"/.test(out.body) ||
    out.body.includes('/_expo/')
  ) {
    record(`SPA ${path}`, false, 'missing isolated identity entry');
    return;
  }
  record(`SPA ${path}`, true, '200 + root marker present');
}

/** The client is synthetic. A fetch checks routing without running the app. */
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

/** The code is well-formed but minted by nobody. */
async function checkDeviceApproval(hostBase: string): Promise<void> {
  await checkSpaPage(hostBase, `/device?user_code=${'0'.repeat(32)}`);
}

/** The popup must never boot a SPA before it answers its opener. */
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
  if (
    out.body.includes(SPA_ROOT_MARKER) ||
    !/src="\/_identity\/chunk-[a-f0-9]+\.js"/.test(out.body)
  ) {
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
 * The identity pages are SENSITIVE (ADR 0024 D1): its CSP must NOT allow the
 * Cloudflare Insights beacon or any analytics host, and must keep `'self'`
 * scripts and framing denied. A deploy that brings third-party measurement back
 * to the page where people sign in fails here.
 */
async function checkSecurityHeaders(hostBase: string, path: string): Promise<void> {
  const out = await probe(`${hostBase}${path}`, { headers: { Accept: 'text/html' } });
  if (out.error) {
    record(`security headers ${path}`, false, `request failed: ${out.error}`);
    return;
  }
  const csp = out.headers.get('content-security-policy') || '';
  if (!csp) {
    record(`security headers ${path}`, false, 'missing Content-Security-Policy header');
    return;
  }
  const missing: string[] = [];
  for (const forbidden of [
    'cloudflareinsights.com',
    'posthog.com',
    'gemies.ai',
    "'wasm-unsafe-eval'",
    "'unsafe-eval'",
  ]) {
    if (csp.includes(forbidden)) missing.push(`no ${forbidden} (sensitive origin)`);
  }
  if (!/(?:^|;\s*)script-src 'self'(?:;|$)/.test(csp)) missing.push("'self' in script-src");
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
    record(`security headers ${path}`, false, `missing: ${missing.join('; ')}`);
    return;
  }
  record(
    `security headers ${path}`,
    true,
    'strict CSP (no beacon or analytics hosts), X-Frame-Options and the holder policy present',
  );
}

async function run(): Promise<void> {
  log(`\naccounts.oxy.so identity provider smoke gate — target: ${PRIMARY_TARGET}\n`);

  await checkSpaPage(PRIMARY_TARGET, '/login');
  await checkSpaPage(PRIMARY_TARGET, '/authorize');
  await checkSpaPage(PRIMARY_TARGET, '/email-signin');
  await checkSpaPage(PRIMARY_TARGET, '/mcp/link');
  await checkAuthorizeWithPkce(PRIMARY_TARGET);
  await checkDeviceApproval(PRIMARY_TARGET);
  await checkBridgePage(PRIMARY_TARGET);
  await checkWebIdentityGone(PRIMARY_TARGET);
  for (const path of ['/login', '/authorize', '/device', '/email-signin', '/mcp/link', '/bridge']) {
    await checkSecurityHeaders(PRIMARY_TARGET, path);
  }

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
