/**
 * The MCP approval routes (`/authorize`, `/connections/link/approve`) are the
 * person's own decision, made on the shared Oxy session. A bearer bound to one
 * application — a platform-minted application token (`host`) or a third-party
 * OAuth isolated session (`applicationId`) — must not reach them: it could
 * otherwise mint itself an MCP grant or join an MCP connection with no consent
 * screen.
 *
 * The shared-session case sends an invalid body on purpose: a 400 from the
 * route's own schema proves the guard let the request through, without
 * needing a client, a resource or a link intent in the database.
 */

import express from 'express';
import request from 'supertest';

let currentToken: Record<string, unknown> = {};

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: {
      oxyToken?: Record<string, unknown>;
      sessionId?: string;
      user?: { _id: string; id: string };
    },
    _res: unknown,
    next: () => void,
  ) => {
    req.sessionId = 'session-1';
    req.user = { _id: 'user-1', id: 'user-1' };
    req.oxyToken = { principalUserId: 'user-1', subjectAccountId: 'user-1', ...currentToken };
    next();
  },
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../config/dynamicOriginRegistry', () => ({
  __esModule: true,
  refreshOriginRegistry: async () => {},
}));

import {
  refuseApplicationToken,
  requireSharedSession,
} from '../../middleware/firstPartyDeviceAccess';
import mcpOAuthRouter from '../mcpOAuth';

const app = express();
app.use(express.json());
app.use('/auth/mcp/oauth', mcpOAuthRouter);

const HOST_TOKEN = {
  applicationId: null,
  host: { platform: 'oxyos', applicationId: 'app-host', self: false },
};
const APP_BOUND_TOKEN = { applicationId: 'app-third-party' };
const SHARED_TOKEN = { applicationId: null };

const ROUTES = ['/auth/mcp/oauth/authorize', '/auth/mcp/oauth/connections/link/approve'];

describe.each(ROUTES)('POST %s', (path) => {
  it('refuses a session bound to a third-party application', async () => {
    currentToken = APP_BOUND_TOKEN;
    const res = await request(app).post(path).send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'third_party_session_access_denied' });
  });

  it('refuses a platform-minted application token', async () => {
    currentToken = HOST_TOKEN;
    const res = await request(app).post(path).send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'app_token_device_access_denied' });
  });

  it('lets the shared session through to the route', async () => {
    currentToken = SHARED_TOKEN;
    const res = await request(app).post(path).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_request');
  });
});

describe('the two guards', () => {
  function run(
    guard: typeof requireSharedSession,
    oxyToken: Record<string, unknown>,
  ): { status?: number; body?: unknown; passed: boolean } {
    const out: { status?: number; body?: unknown; passed: boolean } = { passed: false };
    const res = {
      status(code: number) {
        out.status = code;
        return this;
      },
      json(body: unknown) {
        out.body = body;
        return this;
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: a minimal request double
    guard({ oxyToken, path: '/x' } as any, res as any, () => {
      out.passed = true;
    });
    return out;
  }

  it('requireSharedSession passes only the shared session', () => {
    expect(run(requireSharedSession, SHARED_TOKEN).passed).toBe(true);
    expect(run(requireSharedSession, APP_BOUND_TOKEN)).toEqual({
      passed: false,
      status: 403,
      body: { error: 'third_party_session_access_denied' },
    });
    expect(run(requireSharedSession, HOST_TOKEN)).toEqual({
      passed: false,
      status: 403,
      body: { error: 'app_token_device_access_denied' },
    });
  });

  it('refuseApplicationToken still lets an app-bound session act on itself (ADR 0029)', () => {
    expect(run(refuseApplicationToken, APP_BOUND_TOKEN).passed).toBe(true);
    expect(run(refuseApplicationToken, HOST_TOKEN).status).toBe(403);
  });
});
