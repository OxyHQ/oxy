/**
 * `GET /auth/oauth/client/:clientId` is never held back by the slowDown penalty.
 * It is the public client metadata read that every Oxy web app makes on each
 * page load (see `isPublicClientMetadataPath`).
 *
 * Under `bruteForceProtection`, each request from an address past 100 in the
 * window waited 500 ms before the handler ran, and the handler takes about 5 ms.
 * The route keeps its own per-address budgets in the shared store; the last
 * test pins that invariant.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bruteForceProtection, isPublicClientMetadataPath } from '../security';

/** 100 counted requests, then slowDown's penalty (500 ms outside development). */
const DELAY_AFTER = 100;

function get(server: http.Server, path: string, address: string, method = 'GET') {
  const { port } = server.address() as AddressInfo;
  return new Promise<{ status: number; ms: number }>((resolve, reject) => {
    const started = performance.now();
    const req = http.request(
      { method, host: '127.0.0.1', port, path, headers: { 'x-forwarded-for': address } },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, ms: performance.now() - started }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('bruteForceProtection and the public client metadata read', () => {
  let server: http.Server;

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(bruteForceProtection);
    app.all('/{*path}', (_req, res) => res.json({ ok: true }));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('never delays the metadata read, while other anonymous reads past the threshold still wait', async () => {
    const address = '203.0.113.41';
    // Spend the address's slowDown allowance on another anonymous read.
    for (let i = 0; i < DELAY_AFTER; i += 1) {
      await get(server, '/profiles/username/someone', address);
    }
    const penalised = await get(server, '/profiles/username/someone', address);
    expect(penalised.ms).toBeGreaterThanOrEqual(400);

    for (const path of [
      '/auth/oauth/client/oxy_dk_example',
      '/api/auth/oauth/client/oxy_dk_example',
    ]) {
      const read = await get(server, path, address);
      expect({ path, status: read.status }).toEqual({ path, status: 200 });
      expect(read.ms).toBeLessThan(250);
    }
  }, 30_000);

  it('skips only the GET/HEAD read of one client id', () => {
    expect(isPublicClientMetadataPath('GET', '/auth/oauth/client/oxy_dk_abc')).toBe(true);
    expect(isPublicClientMetadataPath('HEAD', '/auth/oauth/client/oxy_dk_abc')).toBe(true);
    expect(isPublicClientMetadataPath('GET', '/api/auth/oauth/client/oxy_dk_abc')).toBe(true);

    expect(isPublicClientMetadataPath('POST', '/auth/oauth/client/oxy_dk_abc')).toBe(false);
    expect(isPublicClientMetadataPath('GET', '/auth/oauth/client/')).toBe(false);
    expect(isPublicClientMetadataPath('GET', '/auth/oauth/client/a/b')).toBe(false);
    expect(isPublicClientMetadataPath('GET', '/auth/oauth/authorize')).toBe(false);
    expect(isPublicClientMetadataPath('GET', '/auth/oauth/token')).toBe(false);
    expect(isPublicClientMetadataPath('GET', '/auth/mcp/oauth/client/x')).toBe(false);
  });

  it('keeps the per-address budgets the skip relies on (mount-order invariant)', () => {
    const src = join(__dirname, '../..');
    const auth = readFileSync(join(src, 'routes/auth.ts'), 'utf8');
    expect(auth).toMatch(
      /router\.get\(\s*'\/oauth\/client\/:clientId',\s*oauthClientLookupLimiter,/,
    );
    expect(auth).toMatch(
      /const oauthClientLookupLimiter = rateLimit\(\{\s*prefix: 'rl:auth:client-lookup:'/,
    );
    const server = readFileSync(join(src, 'server.ts'), 'utf8');
    expect(server).toContain("platform.use('/auth', authRateLimiter, authRoutes);");
  });
});
