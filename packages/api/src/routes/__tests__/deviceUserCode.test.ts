/**
 * The short code of a device sign-in (`userCode`, `BCDF-2345`), end to end over
 * HTTP against a REAL Postgres, with the REAL rate limiters (each test is its
 * own client: `X-Forwarded-For` behind `trust proxy`, so the per-client budgets
 * of one test never reach another).
 *
 * What is pinned:
 *  - `POST /auth/session/create` answers a `userCode` (`XXXX-XXXX`, from the
 *    unambiguous alphabet), an `approvalUrl` carrying it, and still the long
 *    `authorizeCode` and the unchanged Commons `qrPayload`;
 *  - approve-info, authorize-code and deny take the short code in any case,
 *    with or without its hyphen, and the long code exactly as before;
 *  - a short code names only a LIVE request: expired, approved or unknown are
 *    one and the same 404;
 *  - short-code lookups are rate limited per client, and repeated misses lock
 *    that client out while another client (and the long code) is unaffected;
 *  - a collision at create draws the code again;
 *  - no full short code reaches a log line.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../middleware/originGuard', () => ({
  requireSameSiteOrigin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/socket', () => ({
  broadcastDeviceState: jest.fn(),
  broadcastSessionAccountsChanged: jest.fn(),
}));
jest.mock('../../utils/authSessionSocket', () => ({
  emitAuthSessionUpdate: jest.fn(),
  emitAuthSessionProgress: jest.fn(),
}));
// `session.controller` reaches `server.ts`, whose route table needs this
// module back mid-import; the key sign-in it serves is not the subject here.
jest.mock('../../controllers/session.controller', () => ({
  SessionController: {
    register: jest.fn(),
    requestChallenge: jest.fn(),
    verifyChallenge: jest.fn(),
    getUserByPublicKey: jest.fn(),
  },
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { eq } from 'drizzle-orm';
import { DEVICE_USER_CODE_ALPHABET } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { authSessions } from '../../db/schema/authSessions';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import * as deviceUserCodes from '../../services/deviceUserCode.service';
import sessionService from '../../services/session.service';
import { logger } from '../../utils/logger';
import sessionCache from '../../utils/sessionCache';
import userCache from '../../utils/userCache';
import authRouter from '../auth';

let server: http.Server;
let clientSeq = 0;

/** A client of its own (its own rate-limit budgets). */
function client(): string {
  clientSeq += 1;
  return `10.77.${Math.floor(clientSeq / 250)}.${clientSeq % 250}`;
}

async function account(): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username: `u-${randomUUID().slice(0, 12)}` })
    .returning({ id: users.id });
  return row.id;
}

async function officialClientId(): Promise<string> {
  const [app] = await getDb()
    .insert(applications)
    .values({
      name: `App ${randomUUID()}`,
      redirectUris: ['https://example.test/cb'],
      type: 'first_party',
      isOfficial: true,
      ownerAccountId: await account(),
    })
    .returning({ id: applications.id });
  const clientId = `oxy_dk_${randomUUID().replace(/-/g, '')}`;
  await getDb().insert(applicationCredentials).values({
    applicationId: app.id,
    name: 'client',
    type: 'public',
    environment: 'production',
    publicKey: clientId,
  });
  return clientId;
}

async function bearer(userId: string): Promise<string> {
  const session = await sessionService.createSession(
    userId,
    { headers: { 'user-agent': 'jest', 'accept-language': 'en-US' } } as never,
    { deviceId: `dev-${randomUUID()}` },
  );
  const minted = await sessionService.getAccessToken(session.sessionId);
  if (!minted) throw new Error('no access token for the freshly created session');
  return minted.accessToken;
}

async function call(
  method: string,
  path: string,
  options: { from: string; bearer?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const address = server.address() as AddressInfo;
  const body = options.body === undefined ? '' : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        host: '127.0.0.1',
        port: address.port,
        path,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-forwarded-for': options.from,
          ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: raw.length ? JSON.parse(raw) : {} }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

interface Created {
  token: string;
  authorizeCode: string;
  userCode: string;
  qrPayload: string;
  approvalUrl: string;
}

/** A device sign-in started by an official app, over the real route. */
async function create(clientId?: string): Promise<Created> {
  const token = `at_${randomUUID().replace(/-/g, '')}`;
  const res = await call('POST', '/auth/session/create', {
    from: client(),
    body: { sessionToken: token, clientId: clientId ?? (await officialClientId()) },
  });
  expect(res.status).toBe(200);
  const data = res.body.data as Omit<Created, 'token'>;
  return { token, ...data };
}

/** A user code no live request holds (random, from the alphabet). */
function unknownCode(): string {
  const code = deviceUserCodes.generateDeviceUserCode();
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const CODE_SHAPE = new RegExp(
  `^[${DEVICE_USER_CODE_ALPHABET}]{4}-[${DEVICE_USER_CODE_ALPHABET}]{4}$`,
);

beforeAll(async () => {
  await connectPostgres();
  process.env.ACCESS_TOKEN_SECRET = `access-${randomUUID()}`;
  process.env.REFRESH_TOKEN_SECRET = `refresh-${randomUUID()}`;
  process.env.DEVICE_ID_SALT = 'x'.repeat(48);
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  app.use('/auth', authRouter);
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
  jest.clearAllMocks();
  sessionCache.clear();
  userCache.clear();
});

describe('POST /auth/session/create', () => {
  it('answers a short userCode beside the unchanged long code, QR payload and approval page', async () => {
    const created = await create();

    expect(created.userCode).toMatch(CODE_SHAPE);
    expect(created.authorizeCode).toMatch(/^[0-9a-f]{32}$/);
    // The Commons deep link is the contract it always was, with the long code.
    expect(
      created.qrPayload.startsWith(`oxycommons://approve?v=1&code=${created.authorizeCode}&app=`),
    ).toBe(true);
    // The approval page carries the short code, as it is shown.
    const url = new URL(created.approvalUrl);
    expect(url.pathname).toBe('/device');
    expect(url.searchParams.get('user_code')).toBe(created.userCode);

    const [row] = await getDb()
      .select({ userCode: authSessions.userCode })
      .from(authSessions)
      .where(eq(authSessions.authorizeCode, created.authorizeCode));
    expect(row.userCode).toBe(created.userCode.replace('-', ''));
  });

  it('draws the code again when the first draw is already held', async () => {
    const held = await create();
    const fresh = deviceUserCodes.generateDeviceUserCode();
    const draw = jest
      .spyOn(deviceUserCodes, 'generateDeviceUserCode')
      .mockReturnValueOnce(held.userCode.replace('-', ''))
      .mockReturnValueOnce(fresh);
    try {
      const created = await create();
      expect(created.userCode).toBe(`${fresh.slice(0, 4)}-${fresh.slice(4)}`);
      expect(draw).toHaveBeenCalledTimes(2);
    } finally {
      draw.mockRestore();
    }
  });

  it('never logs a full short code', async () => {
    const created = await create();
    await call('GET', `/auth/session/approve-info/${created.userCode}`, { from: client() });
    const logged = JSON.stringify(
      (['debug', 'info', 'warn', 'error'] as const).flatMap(
        (level) => (logger[level] as jest.Mock).mock.calls,
      ),
    );
    expect(logged).not.toContain(created.userCode);
    expect(logged).not.toContain(created.userCode.replace('-', ''));
  });
});

describe('approval by the short code', () => {
  it('approve-info reads the request by its short code in any case, and by its long code', async () => {
    const created = await create();
    const from = client();
    for (const typed of [
      created.userCode,
      created.userCode.toLowerCase(),
      created.userCode.replace('-', ''),
    ]) {
      const res = await call('GET', `/auth/session/approve-info/${encodeURIComponent(typed)}`, {
        from,
      });
      expect(res.status).toBe(200);
      expect((res.body.data as { status: string }).status).toBe('pending');
    }
    const byLong = await call('GET', `/auth/session/approve-info/${created.authorizeCode}`, {
      from,
    });
    expect(byLong.status).toBe(200);
  });

  it('approves by the short code; the used code then resolves like an unknown one', async () => {
    const created = await create();
    const from = client();
    const approved = await call(
      'POST',
      `/auth/session/authorize-code/${created.userCode.toLowerCase()}`,
      {
        from,
        bearer: await bearer(await account()),
        body: {},
      },
    );
    expect(approved.status).toBe(200);
    const [row] = await getDb()
      .select({ status: authSessions.status })
      .from(authSessions)
      .where(eq(authSessions.authorizeCode, created.authorizeCode));
    expect(row.status).toBe('authorized');

    const used = await call('GET', `/auth/session/approve-info/${created.userCode}`, { from });
    const unknown = await call('GET', `/auth/session/approve-info/${unknownCode()}`, { from });
    expect(used.status).toBe(404);
    expect(used.body).toEqual(unknown.body);

    // The originator still claims it with its secret token.
    const claimed = await call('POST', '/auth/session/claim', {
      from,
      body: { sessionToken: created.token },
    });
    expect(claimed.status).toBe(200);
  });

  it('still approves by the long code', async () => {
    const created = await create();
    const approved = await call('POST', `/auth/session/authorize-code/${created.authorizeCode}`, {
      from: client(),
      bearer: await bearer(await account()),
      body: {},
    });
    expect(approved.status).toBe(200);
  });

  it('denies by the short code', async () => {
    const created = await create();
    const denied = await call('POST', `/auth/session/deny/${created.userCode}`, {
      from: client(),
      body: {},
    });
    expect(denied.status).toBe(200);
    const [row] = await getDb()
      .select({ status: authSessions.status })
      .from(authSessions)
      .where(eq(authSessions.authorizeCode, created.authorizeCode));
    expect(row.status).toBe('cancelled');
  });

  it('an expired request is the same 404 as an unknown code; its long code still reports it expired', async () => {
    const created = await create();
    await getDb()
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authSessions.authorizeCode, created.authorizeCode));
    const from = client();

    const expired = await call('GET', `/auth/session/approve-info/${created.userCode}`, { from });
    const unknown = await call('GET', `/auth/session/approve-info/${unknownCode()}`, { from });
    expect(expired.status).toBe(404);
    expect(expired.body).toEqual(unknown.body);

    const approve = await call('POST', `/auth/session/authorize-code/${created.userCode}`, {
      from,
      bearer: await bearer(await account()),
      body: {},
    });
    expect(approve.status).toBe(404);

    const byLong = await call('GET', `/auth/session/approve-info/${created.authorizeCode}`, {
      from,
    });
    expect(byLong.status).toBe(200);
    expect((byLong.body.data as { status: string }).status).toBe('expired');
  });
});

describe('brute force against the short code', () => {
  it('locks a client out after 10 misses, for every short code, while another client and the long code are unaffected', async () => {
    const created = await create();
    const guesser = client();
    for (let miss = 0; miss < 10; miss += 1) {
      const res = await call('GET', `/auth/session/approve-info/${unknownCode()}`, {
        from: guesser,
      });
      expect(res.status).toBe(404);
    }
    const locked = await call('GET', `/auth/session/approve-info/${created.userCode}`, {
      from: guesser,
    });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('RATE_LIMITED');

    const lockedApprove = await call('POST', `/auth/session/deny/${created.userCode}`, {
      from: guesser,
      body: {},
    });
    expect(lockedApprove.status).toBe(429);

    // The long code is not a guess the lockout counts.
    const byLong = await call('GET', `/auth/session/approve-info/${created.authorizeCode}`, {
      from: guesser,
    });
    expect(byLong.status).toBe(200);

    // Another client is not locked out.
    const other = await call('GET', `/auth/session/approve-info/${created.userCode}`, {
      from: client(),
    });
    expect(other.status).toBe(200);
  });

  it('a lookup that finds its request gives its count back', async () => {
    const created = await create();
    const from = client();
    for (let round = 0; round < 15; round += 1) {
      const res = await call('GET', `/auth/session/approve-info/${created.userCode}`, { from });
      expect(res.status).toBe(200);
    }
  });

  it('rate limits short-code lookups to 20 a minute per client', async () => {
    const created = await create();
    const from = client();
    for (let lookup = 0; lookup < 20; lookup += 1) {
      const res = await call('GET', `/auth/session/approve-info/${created.userCode}`, { from });
      expect(res.status).toBe(200);
    }
    const limited = await call('GET', `/auth/session/approve-info/${created.userCode}`, { from });
    expect(limited.status).toBe(429);
    // The long code has its own, wider budget.
    const byLong = await call('GET', `/auth/session/approve-info/${created.authorizeCode}`, {
      from,
    });
    expect(byLong.status).toBe(200);
  });
});
