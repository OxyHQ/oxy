/**
 * `/users/me/terms-notice`, over real HTTP against a real Postgres. Only the
 * session (the mount sets it) and the logger are faked.
 */

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { eq } from '@oxy.so/db/drizzle';
import { OXY_TERMS_VERSION } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { accountTermsNotices } from '../../db/schema/accountTermsNotices';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { canonicalUsername, createPersonalAccount } from '../../services/accountCreation.service';
import termsNoticeRouter from '../termsNotice';

const DAY_MS = 24 * 60 * 60 * 1000;

let server: http.Server;
let actingUserId = '';

const handle = () => `u${randomUUID().replace(/-/g, '').slice(0, 16)}`;

async function account(overrides: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await insertAccountFixtures(
    { username: handle(), kind: 'personal', accountStatus: 'active', ...overrides },
    { id: users.id },
  );
  return row.id;
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/users/me/terms-notice${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const NO_NOTICE = { status: 200, body: { notice: null } };

const rowsOf = (accountId: string) =>
  getDb().select().from(accountTermsNotices).where(eq(accountTermsNotices.accountId, accountId));

beforeAll(async () => {
  await connectPostgres();
  const api = express();
  api.use(express.json());
  api.use(
    '/users/me/terms-notice',
    (req, _res, next) => {
      Object.assign(req, { user: { _id: actingUserId, id: actingUserId } });
      next();
    },
    termsNoticeRouter,
  );
  api.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = api.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(async () => {
  actingUserId = await account();
});

/** A row the retired in-app notice made on an app's first read. */
async function unreadRow(accountId: string) {
  const noticedAt = new Date(Date.now() - DAY_MS);
  await getDb()
    .insert(accountTermsNotices)
    .values({
      accountId,
      version: OXY_TERMS_VERSION,
      noticedAt,
      effectiveAt: new Date(noticedAt.getTime() + 30 * DAY_MS),
    });
}

it('serves an existing account no notice, and records nothing', async () => {
  expect(await call('GET', '')).toEqual(NO_NOTICE);
  expect(await rowsOf(actingUserId)).toHaveLength(0);
});

it('serves no notice to an account that already has a row, and leaves it alone', async () => {
  await unreadRow(actingUserId);
  const before = await rowsOf(actingUserId);
  expect(await call('GET', '')).toEqual(NO_NOTICE);
  expect(await call('POST', '/dismiss', { version: OXY_TERMS_VERSION })).toEqual(NO_NOTICE);
  expect(await rowsOf(actingUserId)).toEqual(before);
});

it('accepts a dismissal of the current version without starting a notice', async () => {
  expect(await call('POST', '/dismiss', { version: OXY_TERMS_VERSION })).toEqual(NO_NOTICE);
  expect(await rowsOf(actingUserId)).toHaveLength(0);
});

it('refuses to dismiss another version or an empty body', async () => {
  expect((await call('POST', '/dismiss', { version: '2020-01-01' })).status).toBe(409);
  expect((await call('POST', '/dismiss', {})).status).toBe(400);
  expect(await rowsOf(actingUserId)).toHaveLength(0);
});

it.each([
  ['a bot', () => ({ kind: 'bot' as const, username: `${handle()}bot` })],
  ['an automated account', () => ({ type: 'automated' as const })],
])('gives %s no notice', async (_label, overrides) => {
  actingUserId = await account(overrides());
  expect(await call('GET', '')).toEqual(NO_NOTICE);
  expect(await call('POST', '/dismiss', { version: OXY_TERMS_VERSION })).toEqual(NO_NOTICE);
  expect(await rowsOf(actingUserId)).toHaveLength(0);
});

it('records acceptance at sign-up, and announces the new account nothing', async () => {
  const created = await getDb().transaction((tx) =>
    createPersonalAccount(tx, canonicalUsername(handle(), 'personal'), {
      email: `${handle()}@example.com`,
    }),
  );
  actingUserId = created.id;
  const [row, ...others] = await rowsOf(created.id);
  expect(others).toHaveLength(0);
  expect(row.version).toBe(OXY_TERMS_VERSION);
  expect(row.acceptedAt).not.toBeNull();
  expect(row.noticedAt).toEqual(row.acceptedAt);
  expect(row.effectiveAt).toEqual(row.acceptedAt);
  expect(await call('GET', '')).toEqual(NO_NOTICE);
});
