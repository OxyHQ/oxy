/**
 * The reported bug over HTTP: `facu diaz` finds `Facu D\u00edaz` on every people
 * search once the switch is enforced and the documents are ready — and not
 * before, when the previous query is served unchanged.
 */

import express from 'express';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { randomUUID } from 'node:crypto';

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveViewerId: (): string | undefined => undefined,
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { markPeopleSearchReady } from '../../../test-support/foldedPeopleSearch';
import { PEOPLE_SEARCH_FOLDED_VARIABLE } from '../../config/peopleSearchFlags';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { peopleSearchBackfills } from '../../db/schema/peopleSearch';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { resetPeopleSearchModeForTests } from '../../services/peopleSearchMode.service';
import profilesRouter from '../profiles';
import searchRouter from '../search';

let server: http.Server;

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use('/profiles', profilesRouter);
  app.use('/search', searchRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  delete process.env[PEOPLE_SEARCH_FOLDED_VARIABLE];
  await getDb().delete(peopleSearchBackfills);
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await closePostgres();
});

async function ids(path: string, query: string): Promise<string[]> {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}${path}?${new URLSearchParams({ query })}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data?: Array<{ id: string }>;
    users?: Array<{ id: string }>;
  };
  return (body.data ?? body.users ?? []).map((row) => row.id);
}

describe.each(['/profiles/search', '/search'])('GET %s', (path) => {
  it.each(['facu diaz', 'FACU DIAZ', '@\uff26\uff41\uff43\uff55 Diaz'])(
    'finds an accented name typed as %s only once switched',
    async (typed) => {
      const marker = `t${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const [row] = await insertAccountFixtures(
        { nameDisplay: `Facu D\u00edaz${marker}` },
        { id: users.id },
      );

      delete process.env[PEOPLE_SEARCH_FOLDED_VARIABLE];
      resetPeopleSearchModeForTests();
      expect(await ids(path, `${typed}${marker}`)).toEqual([]);

      process.env[PEOPLE_SEARCH_FOLDED_VARIABLE] = 'enforce';
      await markPeopleSearchReady();
      expect(await ids(path, `${typed}${marker}`)).toEqual([row.id]);
    },
  );
});
