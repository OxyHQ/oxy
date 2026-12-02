// Jest setup for API package
const dotenv = require('dotenv');
dotenv.config({ path: '.env.test', quiet: true });

// The suite's environment, defined once for every run: CI and a local
// `bun run test` see the same values. They used to live only in the CI job's
// `env:`, so locally every test that mints a session failed with "Token secrets
// are not configured" and read as broken on main. Test-only values, never real
// secrets; a value already in the environment (or `.env.test`) wins.
const TEST_ENVIRONMENT = {
  ACCESS_TOKEN_SECRET: 'test_access_token_secret_minimum_32_characters',
  REFRESH_TOKEN_SECRET: 'test_refresh_token_secret_minimum_32_characters',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test_aws_access_key',
  AWS_SECRET_ACCESS_KEY: 'test_aws_secret_key',
  // Oxy Files' store (ADR 0047): a local endpoint no unit test reaches.
  R2_BUCKET: 'test-bucket',
  R2_ENDPOINT: 'http://127.0.0.1:9000',
  R2_ACCESS_KEY_ID: 'test_r2_access_key',
  R2_SECRET_ACCESS_KEY: 'test_r2_secret_key',
  // Tests that write authority rows read them back live (utils/authorityCache.ts).
  OXY_AUTHORITY_CACHE_TTL_MS: '0',
};
for (const [name, value] of Object.entries(TEST_ENVIRONMENT)) {
  process.env[name] ??= value;
}

// No test reaches past this machine. `fetch` to anything but a loopback host
// rejects at once, as a network failure does (a TypeError), instead of going out.
// Why: the federation suites (usersResolve, metaIdentityProofDiscovery,
// instagramGraphFallback) reached production. A source profile with links runs
// `replaceSourceProfileLinks`, whose Clarity client is an `OxyServer` on
// `OXY_API_URL ?? 'https://api.oxy.so'` that first mints a workload token there:
// a challenge and a signed exchange per call, bounded at 15 s and shared by every
// caller in the file. Production answered in milliseconds most of the time; when
// it did not (a deploy, an edge hiccup), the waiting test passed Jest's 10 s limit
// and every later test in the file waited on the same exchange (#2444's merge
// group twice, 2026-12-01). The answer was a refusal either way (these test AWS
// credentials sign nothing production accepts), so refusing here keeps each
// suite's outcome and drops its dependence on production. A test that needs a
// remote answer mocks `fetch` (or the client) itself; that replaces this guard.
const LOOPBACK_HOST = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\]|::1)$/i;
const realFetch = globalThis.fetch;
globalThis.fetch = function hermeticFetch(input, init) {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  let url;
  try {
    url = new URL(href);
  } catch {
    return realFetch(input, init);
  }
  // Only the network is refused: `data:` and `blob:` URLs (a WASM module loaded
  // inline, for one) never leave the process.
  const network = url.protocol === 'http:' || url.protocol === 'https:';
  if (network && !LOOPBACK_HOST.test(url.hostname)) {
    return Promise.reject(
      new TypeError(
        `fetch failed: the API test suite does not reach ${url.origin} (jest.setup.cjs)`,
      ),
    );
  }
  return realFetch(input, init);
};

// Mock jsonwebtoken
jest.mock('jsonwebtoken', () => ({
  sign: jest.fn(() => 'mock-jwt-token'),
  verify: jest.fn(() => ({ userId: 'test-user-id', sessionId: 'test-session-id' })),
}));

// Mock socket.io
jest.mock('socket.io', () => ({
  Server: jest.fn(() => ({
    on: jest.fn(),
    emit: jest.fn(),
    to: jest.fn(() => ({ emit: jest.fn() })),
  })),
}));

// Set test timeout
jest.setTimeout(10000);
