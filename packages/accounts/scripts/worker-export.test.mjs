/**
 * Run against the release export. Never contact a live Worker, account or API.
 * Check exact destinations as well as their HTTP status. A fallback shell must
 * not be able to pass as a working identity page or a device detail screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspSourcesFor, extractInlineScripts, inlineScriptCspHash } from '@oxy.so/core/server';
import worker from '../web/entry.mjs';

const dist = resolve(import.meta.dirname, '../dist');
const origin = 'https://accounts.oxy.so';
const pages = [
  'activity',
  'agency',
  'data',
  'family',
  'invitation',
  'managed-accounts',
  'payments',
  'personal-info',
  'search',
  'security',
  'sharing',
  'storage',
];
const identity = ['/login', '/authorize', '/device', '/email-signin', '/mcp/link', '/bridge'];

// The isolated linker can leave Gemies' TypeScript sources outside the app's
// peer lookup path. Only tsc needs the hint. Verify it against the entry Expo
// resolves from Accounts' installed Services package, including after upgrades.
test('the Gemies peer for typechecking matches the installed React Native client', () => {
  const root = resolve(import.meta.dirname, '..');
  const config = JSON.parse(readFileSync(resolve(root, 'tsconfig.check.json'), 'utf8'));
  const manifest = fileURLToPath(import.meta.resolve('@oxy.so/services/package.json'));
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const entry = pkg.exports['./ui/client']['react-native'];
  const paths = config.compilerOptions.paths['@oxy.so/services/ui/client'];
  assert.deepEqual(
    paths.map((path) => realpathSync(resolve(root, path))),
    [realpathSync(resolve(dirname(manifest), entry))],
  );
});

async function get(path, method = 'GET', fixture) {
  const files = [];
  const ASSETS = {
    async fetch(request) {
      files.push(request);
      if (fixture) return fixture;
      const file = dist + new URL(request.url).pathname;
      if (!existsSync(file)) return new Response('Missing', { status: 404 });
      const type = file.endsWith('.html') ? 'text/html' : 'text/javascript';
      return new Response(readFileSync(file), { headers: { 'content-type': type } });
    },
  };
  const request = new Request(origin + path, { method, headers: { cookie: 'test=fixture' } });
  const response = await worker.fetch(request, { ASSETS });
  return { response, files };
}

function checkHeaders(response) {
  const { headers } = response;
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert(headers.get('strict-transport-security').includes('includeSubDomains'));
  assert.equal(headers.has('cross-origin-opener-policy'), false);
  const policy = headers.get('content-security-policy') ?? '';
  assert.deepEqual(cspSourcesFor(policy, 'frame-ancestors'), ["'none'"]);
  const scripts = cspSourcesFor(policy, 'script-src');
  assert(!scripts.includes("'unsafe-inline'"));
  assert(!scripts.includes("'unsafe-eval'"));
  return { scripts, policy };
}

test('every management URL selects its Expo document and permits only the emitted inline code', async () => {
  const routes = new Map([
    ['/', '/index.html'],
    ['/devices', '/devices/index.html'],
    ['/devices/fixture', '/devices/[deviceId].html'],
    ...pages.map((name) => [`/${name}`, `/${name}.html`]),
  ]);
  // All management pages share a policy. Only their emitted inline code
  // and these exact script sources belong in its script-src directive.
  const expectedScripts = new Set([
    "'self'",
    'https://static.cloudflareinsights.com',
    'https://gemies.ai',
    "'wasm-unsafe-eval'",
  ]);
  for (const file of routes.values()) {
    const html = readFileSync(dist + file, 'utf8');
    for (const script of extractInlineScripts(html)) {
      expectedScripts.add(inlineScriptCspHash(script));
    }
  }
  for (const [path, file] of routes) {
    const { response, files } = await get(path);
    assert.equal(response.status, 200);
    assert.deepEqual(
      files.map((req) => req.url),
      [origin + file],
    );
    const { scripts } = checkHeaders(response);
    assert.deepEqual(new Set(scripts), expectedScripts, `Unexpected script-src on ${path}`);
    const html = await response.text();
    assert(html.includes('/_expo/static/js/web/entry-'));
    assert(!html.includes('/_identity/'));
    const inline = extractInlineScripts(html);
    assert(inline.length > 0);
    for (const script of inline) assert(scripts.includes(inlineScriptCspHash(script)));
  }
});

test('identity documents and the opener bridge are isolated from Expo, analytics and third party scripts', async () => {
  const entries = new Set();
  for (const path of identity) {
    const { response, files } = await get(`${path}?state=example&client_id=fixture`);
    assert.equal(response.status, 200);
    assert.equal(files.length, 1);
    assert.equal(
      new URL(files[0].url).pathname,
      path === '/bridge' ? '/web/bridge/index.html' : '/web/identity/index.html',
    );
    assert.equal(new URL(files[0].url).search, '');
    assert.equal(files[0].headers.has('cookie'), false);
    const { scripts, policy } = checkHeaders(response);
    assert.deepEqual(scripts, ["'self'"]);
    assert.doesNotMatch(policy, /gemies|insights|posthog|eval/i);
    for (const name of ['base-uri', 'form-action']) {
      assert.deepEqual(cspSourcesFor(policy, name), ["'none'"]);
    }
    assert(response.headers.get('permissions-policy').includes('publickey-credentials-get=()'));
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert(response.headers.get('cache-control').includes('no-transform'));
    const html = await response.text();
    assert.equal(html.includes('id="root"'), path !== '/bridge');
    assert(!html.includes('/_expo/'));
    assert.equal(extractInlineScripts(html).length, 0);
    const entry = html.match(/src="(\/_identity\/chunk-[a-f0-9]+\.js)"/)?.[1];
    if (!entry) throw new Error(`Missing identity entry for ${path}`);
    entries.add(entry);
    const { response: script } = await get(entry);
    assert.equal(script.status, 200);
    assert(script.headers.get('cache-control').includes('immutable'));
    assert(script.headers.get('content-type').includes('javascript'));
    await script.body?.cancel();
  }
  assert.equal(entries.size, 2);
});

test('legacy routes redirect to the same origin preserving the original query', async () => {
  const moved = {
    '/auth/login': '/login',
    '/auth/authorize': '/authorize',
    '/auth/device': '/device',
    '/auth/mcp/link': '/mcp/link',
    '/settings': '/security',
    '/settings/sessions': '/security',
  };
  const query = '?state=a%2Bb&state=c%3D&redirect_uri=https%3A%2F%2Fapp.example%2Fx';
  for (const [from, to] of Object.entries(moved)) {
    const { response, files } = await get(from + query);
    assert.equal(files.length, 0);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), to + query);
  }
});

test('HEAD uses the corresponding policy and has no body', async () => {
  for (const path of ['/security/', '/authorize/', '/bridge', '/missing']) {
    const { response } = await get(path, 'HEAD');
    assert.equal(response.status, path === '/missing' ? 404 : 200);
    assert.equal(response.body, null);
    assert.equal(
      response.headers.get('referrer-policy'),
      (await get(path)).response.headers.get('referrer-policy'),
    );
  }
});

test('unpublished Expo and Vite paths, malformed routes and writes never reach the assets', async () => {
  for (const path of [
    '/scan-qr',
    '/(tabs)/authorize',
    '/index.html',
    '/authorize.html',
    '/web/identity/index.html',
    '/web/bridge/index.html',
    '/bloom/web/bridge.html',
    '/unknown',
    '/.well-known/web-identity',
    '/devices/x/y',
    '/devices/%2Fexample',
    '/devices/%5Cexample',
    '/devices/%00',
    '/devices/%FF',
    '//authorize',
  ]) {
    const { response, files } = await get(path);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(files.length, 0);
  }
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const { response, files } = await get('/authorize', method);
    assert.equal(response.status, 405);
    assert.equal(files.length, 0);
  }
});

test('the device detail preload reaches ASSETS without a redirect', async () => {
  const asset = new Response('export {}', { headers: { 'content-type': 'text/javascript' } });
  const path = '/_expo/static/js/web/[deviceId]-12345678.js';
  const { response, files } = await get(path, 'GET', asset);
  assert.equal(response.status, 200);
  assert.equal(new URL(files[0].url).pathname, encodeURI(path));
  assert.match(response.headers.get('cache-control'), /immutable/);
});

test('fail closed if assets are missing, of the wrong kind or fall back to HTML', async () => {
  for (const response of [new Response('gone', { status: 404 }), new Response('not a page')]) {
    const result = await get('/bridge', 'GET', response);
    assert.equal(result.response.status, 503);
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
  }
  const html = new Response('<html>', { headers: { 'content-type': 'text/html' } });
  for (const path of ['/_expo/absent.js', '/_identity/missing.js']) {
    const { response } = await get(path, 'GET', html.clone());
    assert.equal(response.status, 404);
    assert(!(await response.text()).includes('<html>'));
  }
});
