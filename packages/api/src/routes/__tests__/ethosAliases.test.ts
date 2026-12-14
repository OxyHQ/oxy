/**
 * `/reputation/*` is the deprecated spelling of `/ethos/*` (the feature was
 * called Reputation), against a REAL Postgres and the production mounts
 * (`mountEthosRoutes`, which `server.ts` calls).
 *
 * The former paths must reach the SAME handlers, so published SDKs keep working,
 * and must say they are deprecated. The current paths must not say so.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    _req: unknown,
    res: { status: (code: number) => { json: (body: unknown) => void } },
  ) => res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' }),
  serviceAuthMiddleware: (
    _req: unknown,
    res: { status: (code: number) => { json: (body: unknown) => void } },
  ) => res.status(401).json({ error: 'UNAUTHORIZED', message: 'Service token required' }),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres } from '../../config/postgres';
import { errorHandler } from '../../middleware/errorHandler';
import { mountEthosRoutes } from '../ethosMounts';

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server;

function send(method: 'GET' | 'POST', path: string): Promise<Answer> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method, host: '127.0.0.1', port, path, headers: { connection: 'close' } },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  const platform = express.Router();
  mountEthosRoutes(platform);
  app.use(platform);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closePostgres();
});

/** One route of every kind: public read, authenticated read, service write, bridge. */
const ROUTES = [
  ['GET', '/leaderboard?limit=5', 200],
  ['GET', '/rules', 200],
  ['GET', '/someone/transactions', 401],
  ['POST', '/award', 401],
  ['GET', '/moderation/effects/mine', 401],
  ['POST', '/moderation/effects', 401],
] as const;

describe.each(ROUTES)('%s %s', (method, path, status) => {
  it('answers the same under both spellings', async () => {
    const current = await send(method, `/ethos${path}`);
    const former = await send(method, `/reputation${path}`);

    expect(current.status).toBe(status);
    expect(former.status).toBe(status);
    expect(former.body).toBe(current.body);
  });

  it('marks only the former spelling as deprecated, linking the current one', async () => {
    const current = await send(method, `/ethos${path}`);
    const former = await send(method, `/reputation${path}`);

    expect(former.headers.deprecation).toBe('@1797206400');
    expect(former.headers.link).toBe(`</ethos${path}>; rel="successor-version"`);
    expect(current.headers.deprecation).toBeUndefined();
    expect(current.headers.link).toBeUndefined();
  });
});

it('rewrites only the mount in the successor link, never the rest of the URL', async () => {
  const former = await send('GET', '/reputation/rules?note=/reputation/x');

  expect(former.headers.link).toBe('</ethos/rules?note=/reputation/x>; rel="successor-version"');
});
