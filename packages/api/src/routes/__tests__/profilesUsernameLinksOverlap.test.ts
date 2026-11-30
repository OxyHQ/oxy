/**
 * `GET /profiles/username/:username` reads a profile's links (Clarity documents)
 * while it runs its other reads, against a REAL Postgres.
 *
 * What must hold: the body is byte-for-byte the one the route produces when
 * Clarity answers at once, whether Clarity is slow or failing; a profile that is
 * not served is still a 404 however its links behave; a failure of the profile's
 * own load is still the error the request reports, ahead of the decisions that
 * follow it; and the other reads really do start before the links arrive.
 *
 * Clarity is the one edge replaced: `readLinkDocuments` answers from a table,
 * late or not at all, as a test chooses.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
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
jest.mock('../../services/clarityLinkDocuments.service', () => {
  const actual = jest.requireActual('../../services/clarityLinkDocuments.service');
  return { ...actual, readLinkDocuments: jest.fn() };
});

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { userLinkMetadata } from '../../db/schema/userLinkMetadata';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import {
  ClarityLinkUnavailableError,
  readLinkDocuments,
  type ClarityLinkDocument,
} from '../../services/clarityLinkDocuments.service';
import * as linkedAccounts from '../../services/linkedAccounts/linkedAccounts.service';
import * as profileLinks from '../../services/profileLinks.service';
import profilesRouter from '../profiles';

const readMock = readLinkDocuments as jest.MockedFunction<typeof readLinkDocuments>;

const DOCUMENT: ClarityLinkDocument = {
  id: 'doc-overlap-1',
  canonicalUrl: 'https://site.test/',
  title: 'Site',
  description: 'About the site',
  imageUrl: 'https://site.test/i.png',
  faviconUrl: 'https://clarity.test/favicon/site',
};

let server: http.Server;

function lookup(username: string): Promise<{ status: number; raw: string }> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'GET',
        host: '127.0.0.1',
        port: address.port,
        path: `/profiles/username/${encodeURIComponent(username)}`,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, raw }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function handle(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/** An account with one Clarity-backed link and one legacy URL link. */
async function accountWithLinks(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const username = handle('linked');
  const [row] = await getDb()
    .insert(users)
    .values({ username, nameFirst: 'Linked', bio: 'has links', ...fields })
    .returning({ id: users.id });
  await getDb()
    .insert(userLinkMetadata)
    .values([
      { userId: row.id, position: 0, clarityDocumentId: DOCUMENT.id, title: 'Mine' },
      {
        userId: row.id,
        position: 1,
        url: 'https://legacy.test/',
        title: 'Legacy',
        description: 'Kept as stored',
      },
    ]);
  return username;
}

/** A Clarity read that answers only when the test says so. */
function deferredRead(): {
  release: (value: Map<string, ClarityLinkDocument | null>) => void;
  fail: (error: unknown) => void;
} {
  let release!: (value: Map<string, ClarityLinkDocument | null>) => void;
  let fail!: (error: unknown) => void;
  readMock.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        release = resolve;
        fail = reject;
      }),
  );
  return { release: (value) => release(value), fail: (error) => fail(error) };
}

const answered = () => new Map([[DOCUMENT.id, DOCUMENT]]);
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!condition()) throw new Error('condition never held');
};

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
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

beforeEach(() => {
  readMock.mockReset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('serves the same bytes when Clarity is slow as when it answers at once', async () => {
  const username = await accountWithLinks();

  readMock.mockResolvedValueOnce(answered());
  const prompt = await lookup(username);

  const slow = deferredRead();
  const pending = lookup(username);
  await until(() => readMock.mock.calls.length === 2);
  await new Promise((r) => setTimeout(r, 50));
  slow.release(answered());
  const late = await pending;

  expect(prompt.status).toBe(200);
  expect(late.status).toBe(200);
  expect(late.raw).toBe(prompt.raw);
  const data = JSON.parse(prompt.raw).data;
  expect(data.linksMetadata).toEqual([
    {
      url: 'https://site.test/',
      title: 'Mine',
      description: 'About the site',
      image: 'https://site.test/i.png',
      faviconUrl: 'https://clarity.test/favicon/site',
    },
    { url: 'https://legacy.test/', title: 'Legacy', description: 'Kept as stored' },
  ]);
});

it('shows the rest of the links when Clarity fails, fast or slow, as before', async () => {
  const username = await accountWithLinks();

  readMock.mockRejectedValueOnce(new ClarityLinkUnavailableError());
  const fast = await lookup(username);

  const slow = deferredRead();
  const pending = lookup(username);
  await until(() => readMock.mock.calls.length === 2);
  await new Promise((r) => setTimeout(r, 50));
  slow.fail(new ClarityLinkUnavailableError());
  const late = await pending;

  expect(fast.status).toBe(200);
  expect(late.raw).toBe(fast.raw);
  expect(JSON.parse(fast.raw).data.linksMetadata).toEqual([
    { url: 'https://legacy.test/', title: 'Legacy', description: 'Kept as stored' },
  ]);
});

it('starts the other reads before the links arrive', async () => {
  const username = await accountWithLinks();
  const aliases = jest.spyOn(linkedAccounts, 'aliasesForUser');

  const slow = deferredRead();
  const pending = lookup(username);
  let startedEarly = false;
  try {
    // The aliases read is under way while Clarity still has not answered.
    await until(() => aliases.mock.calls.length === 1);
    startedEarly = readMock.mock.calls.length === 1;
  } catch {
    startedEarly = false;
  } finally {
    slow.release(answered());
  }
  expect((await pending).status).toBe(200);
  expect(startedEarly).toBe(true);
});

it.each([
  ['archived', { accountStatus: 'archived' as const }],
  ['restricted', { reputationTier: 'restricted' as const }],
])('still 404s a %s account while its links are slow', async (_label, fields) => {
  const username = await accountWithLinks(fields);
  const slow = deferredRead();
  const pending = lookup(username);
  await until(() => readMock.mock.calls.length === 1);
  slow.release(answered());
  const res = await pending;
  expect(res.status).toBe(404);
  expect(JSON.parse(res.raw).message).toBe('Profile not found');
});

it('reports the profile load failing ahead of a not-found decision, as when the load came first', async () => {
  const archived = await accountWithLinks({ accountStatus: 'archived' });
  const served = await accountWithLinks();
  jest
    .spyOn(profileLinks, 'hydrateProfileLinks')
    .mockRejectedValue(new Error('links could not be assembled'));

  const notServed = await lookup(archived);
  const servedRes = await lookup(served);

  // A failed load is a 500 for both, never the 404 the archived row would get
  // from a decision that ran while its load was still pending.
  expect(notServed.status).toBe(500);
  expect(servedRes.status).toBe(500);
});
