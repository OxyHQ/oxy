/**
 * Third-party application tokens are default-deny (security audit C1).
 *
 * A third-party OAuth client's bearer authenticates as the person who approved
 * it. Before `applicationTokenRoutes.ts`, every route behind `authMiddleware`
 * served it as the person: a token approved for "basic profile" could call
 * `POST /wallet/transfer`. These tests pin the policy: such a token reaches
 * only declared routes, with the scope each needs; the shared first-party
 * session and platform application tokens (ADR 0058) are unaffected.
 *
 * MOCKED: the session lookup (the token identity is what is under test) and the
 * wallet controller (its handlers must never run for a refused token). The
 * application registry is the real test database: whether an application-bound
 * session is a third party's is the registry's live answer.
 */

import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Response } from 'express';
import rateLimit, { MemoryStore } from 'express-rate-limit';
import { eq } from '@oxy.so/db/drizzle';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccessTokenIdentity } from '../../utils/sessionUtils';

const mockValidateSession = jest.fn();
jest.mock('../../services/session.service', () => ({
  __esModule: true,
  default: { validateSession: (...args: unknown[]) => mockValidateSession(...args) },
}));

jest.mock('../../services/supervisionPolicy.service', () => ({
  isSupervised: jest.fn(async () => false),
}));

const mockTransfer = jest.fn((_req: unknown, res: Response) => res.status(200).json({ ok: true }));
const mockWithdraw = jest.fn((_req: unknown, res: Response) => res.status(200).json({ ok: true }));
jest.mock('../../controllers/wallet.controller', () => ({
  getWallet: (_req: unknown, res: Response) => res.status(200).json({ ok: true }),
  getTransactionHistory: (_req: unknown, res: Response) => res.status(200).json({ ok: true }),
  getTransaction: (_req: unknown, res: Response) => res.status(200).json({ ok: true }),
  processPurchase: (_req: unknown, res: Response) => res.status(200).json({ ok: true }),
  transferFunds: (req: unknown, res: Response) => mockTransfer(req, res),
  requestWithdrawal: (req: unknown, res: Response) => mockWithdraw(req, res),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import walletRoutes from '../../routes/wallet.routes';
import { authMiddleware, type AuthRequest } from '../auth';
import { optionalAuthMiddleware } from '../optionalAuth';
import type { AuthenticatedRequest } from '../authUtils';
import { requireStaff } from '../requireStaff';
import {
  APPLICATION_TOKEN_ROUTES,
  decideApplicationTokenAccess,
  requiredApplicationScope,
  SIGN_IN,
} from '../applicationTokenRoutes';

const USER_ID = 'user-1';
const SESSION_ID = 'test-session-id';

function identity(overrides: Partial<AccessTokenIdentity> = {}): AccessTokenIdentity {
  return {
    version: 2,
    subjectAccountId: USER_ID,
    principalUserId: USER_ID,
    sessionId: SESSION_ID,
    applicationId: null,
    clientId: null,
    deviceSessionId: 'device-session-1',
    deviceContextId: 'device-context-1',
    scopes: [],
    ...overrides,
  };
}

/** A third-party OAuth client's isolated session (an id the registry does not hold). */
const thirdParty = (scopes: string[] = [], applicationId = 'app-third-party') =>
  identity({
    applicationId,
    clientId: 'oxy_pk_third_party',
    deviceSessionId: null,
    deviceContextId: null,
    scopes,
  });

/** A platform-minted application token for a trusted app (ADR 0058). */
const hostToken = () =>
  identity({
    host: {
      platform: 'oxyos',
      credentialId: 'credential-1',
      clientId: 'oxy_dk_atlas',
      applicationId: 'app-atlas',
      self: false,
    },
  } as Partial<AccessTokenIdentity>);

function signIn(token: AccessTokenIdentity, user: Record<string, unknown> = {}): void {
  mockValidateSession.mockResolvedValue({
    session: { sessionId: SESSION_ID, userId: USER_ID, operatedByUserId: null },
    user: { _id: USER_ID, id: USER_ID, username: 'ada', isStaff: false, ...user },
    payload: {},
    token,
  });
}

let server: http.Server;
let baseUrl: string;

/** One registry row; `type`/`isOfficial` decide whether the registry trusts it. */
async function registerApplication(fields: { type: string; isOfficial?: boolean }) {
  const [owner] = await getDb()
    .insert(users)
    .values({ username: `u-${randomUUID().slice(0, 12)}` })
    .returning({ id: users.id });
  const [app] = await getDb()
    .insert(applications)
    .values({
      name: `App ${randomUUID()}`,
      ownerAccountId: owner.id,
      redirectUris: ['https://example.test/cb'],
      ...fields,
    })
    .returning({ id: applications.id });
  return app.id;
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  // The harness's own budget: every route below is behind one.
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 1_000,
      store: new MemoryStore(),
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );
  app.use(express.json());
  app.use('/wallet', walletRoutes);
  app.get('/users/me', authMiddleware, (req: AuthRequest, res) => {
    res.json({ id: req.user?.id });
  });
  app.post('/session/logout/:sessionId', authMiddleware, (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/admin/staff-only', authMiddleware, requireStaff, (_req: AuthRequest, res: Response) => {
    res.json({ ok: true });
  });
  // A route that lets a token through to reach `requireStaff` by itself.
  app.get(
    '/users/me/staff-probe',
    (req: AuthRequest, _res: Response, next: NextFunction) => {
      req.oxyToken = thirdParty(['user:read']);
      req.thirdPartyApplicationId = 'app-third-party';
      req.user = { _id: USER_ID, id: USER_ID, isStaff: true } as AuthRequest['user'];
      next();
    },
    requireStaff,
    (_req: AuthRequest, res: Response) => {
      res.json({ ok: true });
    },
  );
  app.get('/profiles/ada', optionalAuthMiddleware, (req: AuthenticatedRequest, res) => {
    res.json({ viewer: req.user?._id ?? null });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  mockValidateSession.mockReset();
  mockTransfer.mockClear();
  mockWithdraw.mockClear();
});

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: 'Bearer any-token',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    challenge: response.headers.get('www-authenticate'),
  };
}

const TRANSFER = { fromUserId: USER_ID, toUserId: 'user-2', amount: 10 };
const WITHDRAW = { userId: USER_ID, amount: 10, address: 'somewhere' };

describe('a third-party application token', () => {
  it('cannot transfer or withdraw money, whatever scopes it holds', async () => {
    signIn(thirdParty(['user:read', 'payments:write', 'follows:write']));

    const transfer = await call('POST', '/wallet/transfer', TRANSFER);
    const withdraw = await call('POST', '/wallet/withdraw', WITHDRAW);
    const wallet = await call('GET', `/wallet/${USER_ID}`);

    for (const result of [transfer, withdraw, wallet]) {
      expect(result.status).toBe(403);
      expect(result.body.error).toBe('insufficient_scope');
      expect(result.challenge).toBe('Bearer error="insufficient_scope"');
    }
    expect(mockTransfer).not.toHaveBeenCalled();
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  it('never reaches a staff route, even when the person is staff', async () => {
    signIn(thirdParty(['user:read']), { isStaff: true });
    expect((await call('GET', '/admin/staff-only')).status).toBe(403);
  });

  it('is refused by requireStaff on its own', async () => {
    const result = await call('GET', '/users/me/staff-probe');
    expect(result.status).toBe(403);
    expect(result.body.message).toBe('Third-party applications cannot use staff privileges');
  });

  it('reads the account only with user:read', async () => {
    signIn(thirdParty());
    const refused = await call('GET', '/users/me');
    expect(refused.status).toBe(403);
    expect(refused.challenge).toBe('Bearer error="insufficient_scope", scope="user:read"');

    signIn(thirdParty(['user:read']));
    const allowed = await call('GET', '/users/me');
    expect(allowed.status).toBe(200);
    expect(allowed.body.id).toBe(USER_ID);
  });

  it('signs its own session out with no scope beyond the sign-in', async () => {
    signIn(thirdParty());
    expect((await call('POST', `/session/logout/${SESSION_ID}`)).status).toBe(200);
  });

  it('is nobody on an optional-auth route it was not declared for', async () => {
    signIn(thirdParty(['user:read']));
    const result = await call('GET', '/profiles/ada');
    expect(result.status).toBe(200);
    expect(result.body.viewer).toBeNull();
  });
});

describe('Oxy’s own apps are unaffected', () => {
  it('the shared first-party session reaches every route', async () => {
    signIn(identity(), { isStaff: true });

    expect((await call('POST', '/wallet/transfer', TRANSFER)).status).toBe(200);
    expect((await call('POST', '/wallet/withdraw', WITHDRAW)).status).toBe(200);
    expect((await call('GET', '/users/me')).status).toBe(200);
    expect((await call('GET', '/admin/staff-only')).status).toBe(200);
    expect((await call('GET', '/profiles/ada')).body.viewer).toBe(USER_ID);
    expect(mockTransfer).toHaveBeenCalledTimes(1);
    expect(mockWithdraw).toHaveBeenCalledTimes(1);
  });

  it('an application-bound session of an OFFICIAL application is not scope-checked', async () => {
    const official = await registerApplication({ type: 'first_party', isOfficial: true });
    signIn(thirdParty([], official), { isStaff: true });

    expect((await call('POST', '/wallet/transfer', TRANSFER)).status).toBe(200);
    expect((await call('GET', '/users/me')).status).toBe(200);
    expect((await call('GET', '/admin/staff-only')).status).toBe(200);
    expect((await call('GET', '/profiles/ada')).body.viewer).toBe(USER_ID);
  });

  it('demoting the application scope-checks its session on the next request', async () => {
    const official = await registerApplication({ type: 'first_party', isOfficial: true });
    signIn(thirdParty([], official));
    expect((await call('POST', '/wallet/transfer', TRANSFER)).status).toBe(200);

    await getDb()
      .update(applications)
      .set({ type: 'third_party', isOfficial: false })
      .where(eq(applications.id, official));

    expect((await call('POST', '/wallet/transfer', TRANSFER)).status).toBe(403);
  });

  it('a registered third-party application is scope-checked', async () => {
    const external = await registerApplication({ type: 'third_party' });
    signIn(thirdParty([], external));
    expect((await call('POST', '/wallet/withdraw', WITHDRAW)).status).toBe(403);
  });

  it('a platform application token for a trusted app passes the scope policy', async () => {
    signIn(hostToken());
    expect((await call('GET', '/users/me')).status).toBe(200);
    expect((await call('GET', '/profiles/ada')).body.viewer).toBe(USER_ID);
  });
});

describe('requiredApplicationScope', () => {
  it('declares nothing for money, staff or account control', () => {
    for (const [method, path] of [
      ['POST', '/wallet/transfer'],
      ['POST', '/wallet/withdraw'],
      ['GET', '/wallet/user-1'],
      ['POST', '/payments/intents'],
      ['GET', '/applications'],
      ['POST', '/session/logout-all/s1'],
      ['POST', '/auth/mcp/oauth/authorize'],
      ['PUT', '/users/me'],
    ]) {
      expect(requiredApplicationScope(method, path)).toBeNull();
    }
  });

  it('matches whole segments, case-sensitively, ignoring one trailing slash', () => {
    expect(requiredApplicationScope('GET', '/users/me')).toBe('user:read');
    expect(requiredApplicationScope('GET', '/users/me/')).toBe('user:read');
    expect(requiredApplicationScope('HEAD', '/users/me')).toBe('user:read');
    expect(requiredApplicationScope('GET', '/Users/me')).toBeNull();
    expect(requiredApplicationScope('GET', '//users/me')).toBeNull();
    expect(requiredApplicationScope('GET', '/users/me/app-data')).toBeNull();
    expect(requiredApplicationScope('GET', '/users')).toBeNull();
    expect(requiredApplicationScope('POST', '/session/logout/s1')).toBe(SIGN_IN);
    expect(requiredApplicationScope('POST', '/session/logout/s1/s2')).toBe(SIGN_IN);
    expect(requiredApplicationScope('POST', '/session/logout/s1/s2/s3')).toBeNull();
    expect(requiredApplicationScope('GET', '/v2/follows/t1/status')).toBe('follows:read');
    expect(requiredApplicationScope('DELETE', '/v2/follows/r1')).toBe('follows:write');
    expect(requiredApplicationScope('GET', '/v2/follow-targets/kinds')).toBe(
      'follow-targets:register',
    );
  });

  it("declares the application's own profile (profile:read) and keeps the owner's listing closed", () => {
    expect(requiredApplicationScope('GET', '/app-profiles/self/users/u1')).toBe('profile:read');
    expect(requiredApplicationScope('PATCH', '/app-profiles/self/users/u1')).toBe('profile:read');
    expect(requiredApplicationScope('DELETE', '/app-profiles/self/users/u1')).toBeNull();
    expect(requiredApplicationScope('GET', '/users/me/app-profiles')).toBeNull();
    expect(requiredApplicationScope('PATCH', '/users/me/app-profiles/app-1')).toBeNull();
  });

  it('declares each route once', () => {
    const keys = APPLICATION_TOKEN_ROUTES.map((route) => `${route.method} ${route.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('decideApplicationTokenAccess', () => {
  it('lets every bearer that is not a third-party application token through', () => {
    expect(decideApplicationTokenAccess(undefined, 'POST', '/wallet/transfer')).toEqual({
      ok: true,
    });
    expect(decideApplicationTokenAccess(identity(), 'POST', '/wallet/transfer')).toEqual({
      ok: true,
    });
    expect(decideApplicationTokenAccess(hostToken(), 'POST', '/wallet/transfer')).toEqual({
      ok: true,
    });
  });

  it('names the missing scope', () => {
    expect(decideApplicationTokenAccess(thirdParty(), 'GET', '/v2/me/follows')).toEqual({
      ok: false,
      reason: 'scope_not_granted',
      scope: 'follows:read',
    });
    expect(
      decideApplicationTokenAccess(thirdParty(['follows:read']), 'GET', '/v2/me/follows'),
    ).toEqual({ ok: true });
  });
});
