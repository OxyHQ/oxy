/** The public Accounts routes. Expo's route groups and native token flow
 * are implementation details. They are never addresses on this origin. */
export const managementPages = new Map([
  ['/', '/index.html'],
  ['/devices', '/devices/index.html'],
  ...[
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
  ].map((name) => [`/${name}`, `/${name}.html`]),
]);
export const devicePage = '/devices/[deviceId].html';
export const identityPages = new Set([
  '/login',
  '/authorize',
  '/device',
  '/mcp/link',
  '/email-signin',
]);
export const identityPage = '/web/identity/index.html';
export const bridgePage = '/bloom/web/bridge.html';
const moved = new Map([
  ['/auth/login', '/login'],
  ['/auth/authorize', '/authorize'],
  ['/auth/device', '/device'],
  ['/auth/mcp/link', '/mcp/link'],
  ['/settings', '/security'],
  ['/settings/sessions', '/security'],
]);

// Decode one segment at a time so encoded separators cannot select another
// route, origin, security policy or static directory.
function pathnameOf(url) {
  try {
    const segments = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (
      segments.some(
        (segment) =>
          /[/\\]/.test(segment) ||
          [...segment].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
      )
    )
      return null;
    if (!segments.at(-1)) segments.pop();
    if (segments.some((segment) => !segment)) return null;
    return `/${segments.join('/')}`;
  } catch {
    return null;
  }
}

function isAsset(pathname) {
  return (
    pathname === '/favicon.ico' ||
    pathname === '/social-image.jpg' ||
    /^\/(?:assets|_expo|_identity)\//.test(pathname)
  );
}

/** Pages are a closed set. An asset miss can never fall back to the SPA and
 * an identity page can never inherit the management app's script sources. */
export function createAccountsWorker(policies) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const path = pathnameOf(url);
      const redirect = moved.get(path);
      const target = redirect ?? path;
      const sensitive =
        identityPages.has(target) || target === '/bridge' || target?.startsWith('/_identity/');
      const policy = sensitive ? policies.identity : policies.management;
      const head = request.method === 'HEAD';

      function answer(body, status, extras = {}) {
        return new Response(head ? null : body, { status, headers: { ...policy, ...extras } });
      }

      function error(status, text) {
        return answer(text, status, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex',
        });
      }

      if (!head && request.method !== 'GET') return error(405, 'Method not allowed');
      if (!path) return error(404, 'Not found');
      if (redirect) return answer(null, 301, { location: redirect + url.search });

      if (isAsset(path)) {
        // Expo's dynamic chunks include brackets, e.g. [deviceId]-hash.js.
        // Give ASSETS the canonical spelling so a module preload never has
        // to follow its directory redirect.
        const assetUrl = new URL(url);
        assetUrl.pathname = path.split('/').map(encodeURIComponent).join('/');
        const asset = await env.ASSETS.fetch(new Request(assetUrl, request));
        if (asset.status === 404 || asset.headers.get('content-type')?.startsWith('text/html')) {
          return error(404, 'Not found');
        }
        const headers = new Headers(asset.headers);
        for (const [name, value] of Object.entries(policy)) {
          if (name !== 'cache-control' && name !== 'content-security-policy')
            headers.set(name, value);
        }
        if (
          (asset.status === 200 || asset.status === 304) &&
          /^\/(?:_expo\/static|_identity)\/.*-[a-f0-9]{8,}\.[^/]+$/i.test(path)
        ) {
          headers.set('cache-control', 'public, max-age=31536000, immutable');
        }
        return new Response(head ? null : asset.body, { status: asset.status, headers });
      }

      const file =
        path === '/bridge'
          ? bridgePage
          : identityPages.has(path)
            ? identityPage
            : /^\/devices\/[^/]+$/.test(path)
              ? devicePage
              : managementPages.get(path);
      if (!file) return error(404, 'Not found');

      // No query, cookies, authorization or conditional request reach ASSETS.
      // The browser keeps the exact address, including the OAuth state.
      const page = await env.ASSETS.fetch(new Request(new URL(file, url)));
      if (page.status !== 200 || !page.headers.get('content-type')?.startsWith('text/html')) {
        return error(503, 'Page unavailable');
      }
      return answer(page.body, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': sensitive ? 'no-cache, no-transform' : 'no-cache',
      });
    },
  };
}
