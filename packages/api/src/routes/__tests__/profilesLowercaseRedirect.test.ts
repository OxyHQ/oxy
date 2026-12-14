/**
 * A profile URL with a capital letter is sent to the lowercase one (ADR 0074), by a 301
 * the route itself answers: no stored old name, no lookup, one rule for every username.
 * The lowercase URL is the canonical one and serves the profile.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveViewerId: () => undefined,
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import profilesRouter from '../profiles';

let server: http.Server;

interface Answer {
  status: number;
  location: string | undefined;
  cacheControl: string | undefined;
  body: string;
}

function get(path: string): Promise<Answer> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method: 'GET', host: '127.0.0.1', port: address.port, path },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            cacheControl: res.headers['cache-control'],
            body,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use('/profiles', profilesRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await closePostgres();
});

describe('GET /profiles/username/:username', () => {
  it('sends a mixed-case username to the lowercase URL with a 301, keeping the query', async () => {
    const answer = await get('/profiles/username/LuisSantos?fields=short');

    expect(answer.status).toBe(301);
    expect(answer.location).toBe('/profiles/username/luissantos?fields=short');
    expect(answer.cacheControl).toBe('public, max-age=86400');
  });

  it('does the same for a federated handle, which is stored lowercase too', async () => {
    const answer = await get('/profiles/username/%40Alice%40Mastodon.Social');

    expect(answer.status).toBe(301);
    expect(answer.location).toBe('/profiles/username/%40alice%40mastodon.social');
  });

  it('does not look the name up: a name nobody holds is redirected too', async () => {
    const answer = await get(`/profiles/username/Nobody${randomUUID().slice(0, 8)}`);

    expect(answer.status).toBe(301);
  });

  it('serves the profile at the lowercase URL, with no redirect', async () => {
    const username = `canon${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    await getDb().insert(users).values({ username, color: 'teal', nameFirst: 'Canon' });

    const lowercase = await get(`/profiles/username/${username}`);
    const mixed = await get(`/profiles/username/${username.toUpperCase()}`);

    expect(lowercase.status).toBe(200);
    expect(lowercase.location).toBeUndefined();
    expect(JSON.parse(lowercase.body).data.username).toBe(username);
    expect(mixed.status).toBe(301);
    expect(mixed.location).toBe(`/profiles/username/${username}`);
  });

  it('answers a name nobody holds at the lowercase URL with 404, not a redirect loop', async () => {
    const answer = await get(`/profiles/username/nobody${randomUUID().slice(0, 8)}`);

    expect(answer.status).toBe(404);
    expect(answer.location).toBeUndefined();
  });
});
