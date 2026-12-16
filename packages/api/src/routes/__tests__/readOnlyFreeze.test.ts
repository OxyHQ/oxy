/**
 * The database's read-only freeze (a cutover sets `default_transaction_read_only`,
 * oxy-infra runbook 71) answered as a 503 with `Retry-After`, against a REAL
 * Postgres put into exactly that state: every write fails with SQLSTATE 25006
 * from the server itself, not from a mock.
 *
 * Sign-in is what must not change shape (oxy ADR 0030, `routes/signIn.ts`): a
 * known and an unknown identifier get the SAME status, headers and bytes, and a
 * write the freeze refuses on the session path is never a 401 (which the SDK
 * reads as signed out).
 */

import express from 'express';
import type http from 'http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'net';
import { eq, sql } from '@oxy.so/db/drizzle';

process.env.ACCESS_TOKEN_SECRET = 'readonly-test-access-secret';
process.env.REFRESH_TOKEN_SECRET = 'readonly-test-refresh-secret';
process.env.DEVICE_ID_SALT = 'readonly-test-device-id-salt-0123456789abcdef';

jest.mock('../../services/accountEmail.mail', () => ({
  sendSignInEmail: jest.fn().mockResolvedValue(undefined),
  sendVerificationCode: jest.fn().mockResolvedValue(undefined),
  sendReauthCode: jest.fn(),
  sendSecurityNotice: jest.fn(),
}));
jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../config/email.config', () => ({ SMTP_RELAYS: [{ name: 'test-relay' }] }));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../server', () => ({ __esModule: true, emitSessionUpdate: jest.fn() }));
jest.mock('../../utils/socket', () => ({
  broadcastDeviceState: jest.fn(),
  broadcastSessionAccountsChanged: jest.fn(),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  resetOriginRegistryForTests,
  setOriginSnapshotForTests,
} from '../../config/dynamicOriginRegistry';
import { sessions } from '../../db/schema/sessions';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { _resetInMemoryStateForTests } from '../../services/loginLockout.service';
import { storePassword } from '../../services/password.service';
import sessionService from '../../services/session.service';
import { DatabaseReadOnlyError } from '../../utils/databaseReadOnly';
import signInRouter from '../signIn';

const APP_ORIGIN = 'https://mention.earth';
const PASSWORD = 'correct horse battery';

let server: http.Server;

async function post(path: string, body: unknown) {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    raw: await response.text(),
  };
}

/**
 * Put this worker's database into the cutover's state, or take it out. The
 * setting reaches NEW connections only, so the pool is reopened each time.
 * Leaving it is an explicitly read-write transaction: `ALTER DATABASE` is
 * itself refused inside a read-only one.
 */
async function setReadOnly(on: boolean): Promise<void> {
  await getDb().transaction(
    async (tx) => {
      const [{ name }] = (await tx.execute(sql`select current_database() as name`)) as unknown as {
        name: string;
      }[];
      await tx.execute(
        on
          ? sql.raw(`alter database "${name}" set default_transaction_read_only = on`)
          : sql.raw(`alter database "${name}" reset default_transaction_read_only`),
      );
    },
    { accessMode: 'read write' },
  );
  await closePostgres();
  await connectPostgres();
}

function suffix(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

async function account() {
  const id = suffix();
  const [row] = await getDb()
    .insert(users)
    .values({ username: `ro${id}`, email: `ro-${id}@example.test` })
    .returning({ id: users.id, username: users.username, email: users.email });
  return { id: row.id, username: row.username as string, email: row.email as string };
}

const FREEZE_BODY = JSON.stringify({
  error: 'SERVICE_UNAVAILABLE',
  message: 'The service is briefly read-only for maintenance. Try again in a few seconds.',
  details: { retryAfterSeconds: 5 },
});

let known: { id: string; username: string; email: string };
let refreshToken: string;

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/auth', signInRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });

  // Everything the freeze must find already there: an account with a
  // password, and a live session to rotate.
  setOriginSnapshotForTests([APP_ORIGIN], []);
  known = await account();
  await storePassword(known.id, PASSWORD);
  const signedIn = await post('/signin/password', {
    identifier: known.username,
    password: PASSWORD,
  });
  expect(signedIn.status).toBe(200);
  const [row] = await getDb()
    .select({ refreshToken: sessions.refreshToken })
    .from(sessions)
    .where(eq(sessions.userId, known.id));
  refreshToken = row.refreshToken;

  await setReadOnly(true);
});

afterAll(async () => {
  await setReadOnly(false);
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await closePostgres();
});

beforeEach(() => {
  _resetInMemoryStateForTests();
  setOriginSnapshotForTests([APP_ORIGIN], []);
});

afterEach(() => resetOriginRegistryForTests());

describe('the read-only freeze', () => {
  it('is real: the database itself refuses a write with 25006', async () => {
    // POSITIVE CONTROL: without it every assertion below could be measuring a
    // database that was never read-only.
    await expect(
      getDb()
        .insert(users)
        .values({ username: `ro${suffix()}` }),
    ).rejects.toMatchObject({ cause: { code: '25006' } });
    // Reads still work.
    const [row] = await getDb().select({ id: users.id }).from(users).where(eq(users.id, known.id));
    expect(row.id).toBe(known.id);
  });

  it('answers email sign-in identically for known and unknown identifiers: 503, Retry-After 5', async () => {
    const answers = await Promise.all(
      [known.username, known.email, `nobody${suffix()}`, `nobody-${suffix()}@example.test`].map(
        (identifier) => post('/signin/email/start', { identifier }),
      ),
    );
    for (const answer of answers) {
      expect(answer.status).toBe(503);
      expect(answer.retryAfter).toBe('5');
      expect(answer.raw).toBe(FREEZE_BODY);
    }
  });

  it('keeps a wrong password and an unknown account indistinguishable', async () => {
    const [wrong, unknown] = await Promise.all([
      post('/signin/password', { identifier: known.username, password: 'not the password' }),
      post('/signin/password', { identifier: `ghost${suffix()}`, password: 'not the password' }),
    ]);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.raw).toBe(unknown.raw);
  });

  it('answers a right password whose session cannot be written with 503, not 500', async () => {
    const res = await post('/signin/password', { identifier: known.username, password: PASSWORD });
    expect(res.status).toBe(503);
    expect(res.retryAfter).toBe('5');
    expect(res.raw).toBe(FREEZE_BODY);
  });

  it('never turns a refused rotation into "no session" (the mint would answer 401)', async () => {
    await expect(sessionService.refreshTokens(refreshToken)).rejects.toBeInstanceOf(
      DatabaseReadOnlyError,
    );
  });
});
