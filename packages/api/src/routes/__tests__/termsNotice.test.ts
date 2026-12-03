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
import { eq } from 'drizzle-orm';
import { OXY_PRIVACY_URL, OXY_TERMS_URL, OXY_TERMS_VERSION } from '@oxy.so/contracts';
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

interface Notice {
  version: string;
  termsUrl: string;
  privacyUrl: string;
  noticedAt: string;
  effectiveAt: string;
  dismissedAt: string | null;
  acceptedAt: string | null;
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; notice: Notice | null }> {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/users/me/terms-notice${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json()) as { notice?: Notice | null };
  return { status: response.status, notice: json.notice ?? null };
}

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

it('gives an existing account its notice on the first read, 30 days ahead', async () => {
  const before = Date.now();
  const { status, notice } = await call('GET', '');
  expect(status).toBe(200);
  expect(notice).toMatchObject({
    version: OXY_TERMS_VERSION,
    termsUrl: OXY_TERMS_URL,
    privacyUrl: OXY_PRIVACY_URL,
    dismissedAt: null,
    acceptedAt: null,
  });
  const noticedAt = Date.parse(notice?.noticedAt ?? '');
  expect(noticedAt).toBeGreaterThanOrEqual(before - 1000);
  expect(Date.parse(notice?.effectiveAt ?? '') - noticedAt).toBe(30 * DAY_MS);

  const again = await call('GET', '');
  expect(again.notice).toEqual(notice);
  expect(await rowsOf(actingUserId)).toHaveLength(1);
});

it('records the dismissal once, on the server', async () => {
  const first = await call('POST', '/dismiss', { version: OXY_TERMS_VERSION });
  expect(first.status).toBe(200);
  expect(first.notice?.dismissedAt).not.toBeNull();
  const second = await call('POST', '/dismiss', { version: OXY_TERMS_VERSION });
  expect(second.notice?.dismissedAt).toBe(first.notice?.dismissedAt);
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
  expect(await call('GET', '')).toEqual({ status: 200, notice: null });
  expect((await call('POST', '/dismiss', { version: OXY_TERMS_VERSION })).notice).toBeNull();
  expect(await rowsOf(actingUserId)).toHaveLength(0);
});

it('records acceptance at sign-up, so a new account is announced nothing', async () => {
  const created = await getDb().transaction((tx) =>
    createPersonalAccount(tx, canonicalUsername(handle(), 'personal'), {
      email: `${handle()}@example.com`,
    }),
  );
  actingUserId = created.id;
  const { notice } = await call('GET', '');
  expect(notice?.version).toBe(OXY_TERMS_VERSION);
  expect(notice?.acceptedAt).not.toBeNull();
  expect(notice?.effectiveAt).toBe(notice?.acceptedAt);
});
