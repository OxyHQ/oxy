import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
/**
 * Bearer approval of a pending request, against a REAL Postgres.
 *
 * The approval goes by the PUBLIC `authorizeCode`
 * (`POST /auth/session/authorize-code/:authorizeCode`). Its sibling keyed on the
 * SECRET `sessionToken` is retired and answers 410 to everyone: the token is
 * the requester's own claim credential, so approving by it let whoever made a
 * link carrying one claim a session on the approver's account (login CSRF,
 * audit H2). The first block pins that refusal against a request that would
 * otherwise approve.
 *
 * The authenticated principal (bearer) is the ONLY source of "who is
 * authorising" — the pre-C2 route trusted an `x-session-id` header, so anyone
 * with a captured session id could approve a cross-app sign-in on the victim's
 * behalf. These tests pin that, plus the two branches the request model turns
 * on: a device sign-in mints a session, an OAuth authorization request does NOT
 * (its result is the code minted by `POST /auth/session/finalize`).
 *
 * The previous version mocked `models/AuthSession` and asserted that
 * `session.save()` had been called with certain in-memory mutations. Every
 * assertion here reads the `auth_sessions` row back out of Postgres, so a write
 * that was built correctly but never landed fails.
 *
 * `session.service` and the socket emitters are mocked — collaborators, not the
 * subject. The database is not mocked.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

const mockCreateSession = jest.fn();
const mockEmitAuthSessionUpdate = jest.fn();
const mockBroadcastSessionAccountsChanged = jest.fn();
const mockVerifyActingAs = jest.fn();

let authenticatedUser: {
  _id: string;
  username?: string;
  publicKey?: string;
  sessionId?: string;
} | null = null;

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: { user?: unknown },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void,
  ) => {
    if (!authenticatedUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = authenticatedUser;
    // The real middleware sets the bearer's own session id; so does this stub.
    (req as { sessionId?: string }).sessionId = authenticatedUser.sessionId;
    next();
  },
  serviceAuthMiddleware: jest.fn(),
  rejectQueryToken: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/session.service', () => ({
  __esModule: true,
  default: {
    createSession: (...args: unknown[]) => mockCreateSession(...args),
    getAccessToken: jest.fn(),
  },
}));
// `verifyDelegatedSubject` reaches the account graph through this service; it is
// the delegation AUTHORITY, not the subject of this suite.
jest.mock('../../services/account.service', () => ({
  __esModule: true,
  accountService: { verifyActingAs: (...args: unknown[]) => mockVerifyActingAs(...args) },
  default: { verifyActingAs: (...args: unknown[]) => mockVerifyActingAs(...args) },
}));
jest.mock('../../utils/authSessionSocket', () => ({
  emitAuthSessionUpdate: (...args: unknown[]) => mockEmitAuthSessionUpdate(...args),
  emitAuthSessionProgress: jest.fn(),
}));
jest.mock('../../utils/socket', () => ({
  broadcastSessionAccountsChanged: (...args: unknown[]) =>
    mockBroadcastSessionAccountsChanged(...args),
}));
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

import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema/applications';
import { authSessions } from '../../db/schema/authSessions';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import authRouter from '../auth';
import { insertBearerSession } from '../__fixtures__/bearerSessionFixtures';

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

let server: http.Server;

function post(
  path: string,
  body: unknown = {},
  headers: Record<string, string> = {},
): Promise<JsonResponse> {
  const address = server.address() as AddressInfo;
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'POST',
        host: '127.0.0.1',
        port: address.port,
        path,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...headers,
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
    req.write(payload);
    req.end();
  });
}

async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await insertAccountFixtures(fields, { id: users.id });
  return row.id;
}

async function application(
  fields: Partial<typeof applications.$inferInsert> = {},
): Promise<string> {
  const ownerAccountId = fields.ownerAccountId ?? (await account());
  const [row] = await getDb()
    .insert(applications)
    // An official application unless the test says otherwise: a device
    // sign-in is approved for nobody else.
    .values({ name: `App ${randomUUID()}`, type: 'first_party', ...fields, ownerAccountId })
    .returning({ id: applications.id });
  return row.id;
}

/** Authenticate as `userId` with a real session row, the only bearer the real middleware admits. */
async function signInAs(user: {
  _id: string;
  username?: string;
  publicKey?: string;
}): Promise<void> {
  authenticatedUser = { ...user, sessionId: await insertBearerSession(user._id) };
}

async function pendingRequest(
  overrides: Partial<typeof authSessions.$inferInsert> = {},
): Promise<string> {
  const applicationId = overrides.applicationId ?? (await application({ name: 'Acme Widgets' }));
  const sessionToken = `at_${randomUUID().replace(/-/g, '')}`;
  const authorizeCode = randomUUID().replace(/-/g, '');
  await getDb()
    .insert(authSessions)
    .values({
      sessionToken,
      authorizeCode,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      status: 'pending',
      ...overrides,
      applicationId,
    });
  authorizeCodes.set(sessionToken, authorizeCode);
  return sessionToken;
}

/** The PUBLIC approval handle of a request made by `pendingRequest`. */
const authorizeCodes = new Map<string, string>();

/** The approval path for a request: by its public code, the only one there is. */
function approvePath(sessionToken: string): string {
  return `/auth/session/authorize-code/${authorizeCodes.get(sessionToken)}`;
}

async function stored(sessionToken: string) {
  const [row] = await getDb()
    .select()
    .from(authSessions)
    .where(eq(authSessions.sessionToken, sessionToken))
    .limit(1);
  return row;
}

/** The all-or-nothing OAuth binding, written the way `/session/create` writes it. */
function oauthBinding(subjectAccountId: string | null) {
  return {
    purpose: 'oauth_authorization' as const,
    oauthRedirectUri: 'https://rp.example/cb',
    oauthCodeChallenge: 'x'.repeat(43),
    oauthCodeChallengeMethod: 'S256' as const,
    oauthScopes: ['user:read'],
    oauthSubjectAccountId: subjectAccountId,
  };
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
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
  authenticatedUser = null;
  mockCreateSession.mockResolvedValue({ sessionId: 'minted-session-id' });
});

describe('POST /auth/session/authorize/:sessionToken — retired', () => {
  it.each([
    ['a device sign-in for an official app', {}],
    ['an OAuth authorization request', oauthBinding(null)],
  ])('answers 410 to a signed-in bearer for %s and changes nothing', async (_label, overrides) => {
    await signInAs({ _id: await account(), username: 'victim' });
    const sessionToken = await pendingRequest(overrides);

    const res = await post(`/auth/session/authorize/${sessionToken}`);

    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({ error: 'session_token_approval_retired' });
    const row = await stored(sessionToken);
    expect(row.status).toBe('pending');
    expect(row.authorizedUserId).toBeNull();
    expect(row.authorizedSessionId).toBeNull();
    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(mockEmitAuthSessionUpdate).not.toHaveBeenCalled();
  });

  it('answers 410 without a bearer too, so it is not an oracle for who is signed in', async () => {
    const sessionToken = await pendingRequest();

    const res = await post(`/auth/session/authorize/${sessionToken}`);

    expect(res.status).toBe(410);
    expect((await stored(sessionToken)).status).toBe('pending');
  });

  it('leaves the request claimable by nobody', async () => {
    await signInAs({ _id: await account() });
    const sessionToken = await pendingRequest();
    await post(`/auth/session/authorize/${sessionToken}`);

    const claimed = await post('/auth/session/claim', { sessionToken });

    expect(claimed.status).toBe(401);
  });
});

describe('POST /auth/session/authorize-code/:authorizeCode — the bearer is the principal', () => {
  it('returns 401 with no Authorization header, even with an x-session-id', async () => {
    const sessionToken = await pendingRequest();

    const res = await post(
      approvePath(sessionToken),
      {},
      {
        'x-session-id': 'captured-session-id',
      },
    );

    expect(res.status).toBe(401);
    // The request is untouched: still pending, still nobody's approval.
    const row = await stored(sessionToken);
    expect(row.status).toBe('pending');
    expect(row.authorizedUserId).toBeNull();
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('authorizes as the BEARER principal and mints a session for a device sign-in', async () => {
    const approverId = await account({ publicKey: `02${randomUUID().replace(/-/g, '')}` });
    const [approver] = await getDb()
      .select({ publicKey: users.publicKey })
      .from(users)
      .where(eq(users.id, approverId))
      .limit(1);
    await signInAs({
      _id: approverId,
      username: 'nate',
      publicKey: approver.publicKey ?? undefined,
    });
    const sessionToken = await pendingRequest();

    const res = await post(
      approvePath(sessionToken),
      {},
      {
        'x-session-id': 'captured-session-id',
      },
    );

    expect(res.status).toBe(200);
    const row = await stored(sessionToken);
    expect(row.status).toBe('authorized');
    expect(row.authorizedUserId).toBe(approverId);
    expect(row.authorizedBy).toBe(approver.publicKey);
    expect(row.authorizedSessionId).toBe('minted-session-id');
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockEmitAuthSessionUpdate).toHaveBeenCalledWith(
      sessionToken,
      expect.objectContaining({ status: 'authorized', userId: approverId }),
    );
    expect(mockBroadcastSessionAccountsChanged).toHaveBeenCalledWith(approverId, 0, 'login');
  });

  it('labels the minted session with the bound application name', async () => {
    await signInAs({ _id: await account(), username: 'nate' });
    const applicationId = await application({ name: 'Acme Widgets' });
    const sessionToken = await pendingRequest({ applicationId, deviceId: 'dev-abc' });

    await post(approvePath(sessionToken));

    expect(mockCreateSession).toHaveBeenCalledWith(
      authenticatedUser._id,
      expect.anything(),
      expect.objectContaining({ deviceName: 'Acme Widgets App' }),
    );
    const createdDeviceId = mockCreateSession.mock.calls[0]?.[2]?.deviceId;
    expect(createdDeviceId).toEqual(expect.any(String));
    expect(createdDeviceId).not.toBe('dev-abc');
  });

  // The device sign-in mints the SHARED session (no application binding), so
  // the registry is asked again at approval: a third party's request (one made
  // before `/session/create` refused them) and an app demoted since its request
  // mint nothing and stay pending.
  it.each([
    ['a third-party application', { type: 'third_party' as const }],
    ['an official application suspended since', { status: 'suspended' as const }],
  ])('refuses to approve a device sign-in for %s, minting nothing', async (_label, fields) => {
    await signInAs({ _id: await account() });
    const applicationId = await application(fields);
    const sessionToken = await pendingRequest({ applicationId });

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'third_party_device_sign_in_denied' });
    expect(mockCreateSession).not.toHaveBeenCalled();
    const row = await stored(sessionToken);
    expect(row.status).toBe('pending');
    expect(row.authorizedUserId).toBeNull();
    expect(row.authorizedSessionId).toBeNull();
  });

  it('404s a request that is not pending, without minting anything', async () => {
    await signInAs({ _id: await account() });
    const sessionToken = await pendingRequest({ status: 'cancelled' });

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(404);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  // The expiry gates in SQL; marking the row `expired` is the sweep's job
  // (`db/expiry.ts`), never the approval's.
  it('400s an expired request without approving it', async () => {
    await signInAs({ _id: await account() });
    const sessionToken = await pendingRequest({ expiresAt: new Date(Date.now() - 1000) });

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(400);
    const row = await stored(sessionToken);
    expect(row.status).not.toBe('authorized');
    expect(row.authorizedUserId).toBeNull();
    expect(mockCreateSession).not.toHaveBeenCalled();
  });
});

describe('POST /auth/session/authorize-code/:authorizeCode — an OAuth request mints NO session', () => {
  it('authorizes an OAuth-bound request without creating a session', async () => {
    const approverId = await account();
    await signInAs({ _id: approverId });
    const sessionToken = await pendingRequest(oauthBinding(null));

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(200);
    const row = await stored(sessionToken);
    expect(row.status).toBe('authorized');
    expect(row.authorizedUserId).toBe(approverId);
    // Its result is the code minted by finalize — never an access token.
    expect(row.authorizedSessionId).toBeNull();
    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(mockBroadcastSessionAccountsChanged).not.toHaveBeenCalled();
  });

  it('refuses an approval whose identity cannot act as the DELEGATED subject', async () => {
    const approverId = await account();
    await signInAs({ _id: approverId });
    const org = await account({ kind: 'organization' });
    const sessionToken = await pendingRequest(oauthBinding(org));
    mockVerifyActingAs.mockResolvedValue(null);

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(403);
    const row = await stored(sessionToken);
    expect(row.status).toBe('pending');
    expect(row.authorizedUserId).toBeNull();
  });

  it('authorizes a PERMITTED delegated subject, still without minting a session', async () => {
    const approverId = await account();
    await signInAs({ _id: approverId });
    const org = await account({ kind: 'organization' });
    const sessionToken = await pendingRequest(oauthBinding(org));
    mockVerifyActingAs.mockResolvedValue('admin');

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(200);
    const row = await stored(sessionToken);
    expect(row.status).toBe('authorized');
    expect(row.authorizedSessionId).toBeNull();
    expect(mockVerifyActingAs).toHaveBeenCalledWith(approverId, org);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('never accepts a PERSONAL account as a delegated subject', async () => {
    await signInAs({ _id: await account() });
    const personal = await account({ kind: 'personal' });
    const sessionToken = await pendingRequest(oauthBinding(personal));
    // Even a permissive account service cannot rescue this: assuming a human
    // login is impersonation, refused before the membership check runs.
    mockVerifyActingAs.mockResolvedValue('owner');

    const res = await post(approvePath(sessionToken));

    expect(res.status).toBe(403);
    expect(mockVerifyActingAs).not.toHaveBeenCalled();
    expect((await stored(sessionToken)).status).toBe('pending');
  });
});
