/**
 * A provider rate limit or outage on a checkout route is a typed, retryable
 * answer — never the catch-all `CHECKOUT_NOT_CONFIGURED`, and never the
 * provider's own text. Through the REAL billing router; only authentication and
 * the checkout service (the provider call) are stubbed.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PeableAPIError, PeableConnectionError, PeableRateLimitError } from '@peable.to/sdk';
import express from 'express';

const mockStart = jest.fn();
jest.mock('../../services/personalPlanCheckout.service', () => ({
  startPersonalPlanCheckout: (...args: unknown[]) => mockStart(...args),
  startProductPlanCheckout: (...args: unknown[]) => mockStart(...args),
}));
jest.mock('../../middleware/auth', () => ({
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  authMiddleware: (
    req: { user?: { _id: string; id: string } },
    _res: unknown,
    next: () => void,
  ) => {
    req.user = { _id: 'acct_1', id: 'acct_1' };
    next();
  },
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import billingRoutes from '../billing';

let server: http.Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/billing', billingRoutes);
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const body = JSON.stringify({
  expectedSubjectAccountId: 'acct_1',
  offerId: 'oxy-one-personal',
  offerVersion: 1,
  idempotencyKey: 'idem-key-0001',
});
const post = () =>
  fetch(`${base}/billing/checkout/personal-plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });

describe('POST /billing/checkout/personal-plan provider failures', () => {
  beforeEach(() => mockStart.mockReset());

  it('answers a provider 429 as CHECKOUT_PROVIDER_RATE_LIMITED with Retry-After', async () => {
    mockStart.mockRejectedValue(
      new PeableRateLimitError('Peable request failed with status 429', { statusCode: 429 }),
    );
    const res = await post();
    const text = await res.text();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(JSON.parse(text)).toEqual({
      error: 'CHECKOUT_PROVIDER_RATE_LIMITED',
      retryAfterSeconds: 60,
    });
    expect(text).not.toContain('Peable request failed');
  });

  it.each([
    new PeableAPIError('Peable request failed with status 502', { statusCode: 502 }),
    new PeableConnectionError('fetch failed'),
  ])('answers a provider outage as CHECKOUT_PROVIDER_UNAVAILABLE', async (error) => {
    mockStart.mockRejectedValue(error);
    const res = await post();
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(JSON.parse(text)).toEqual({
      error: 'CHECKOUT_PROVIDER_UNAVAILABLE',
      retryAfterSeconds: 30,
    });
    expect(text).not.toContain('Peable request failed');
  });

  it('keeps every other failure as CHECKOUT_NOT_CONFIGURED', async () => {
    mockStart.mockRejectedValue(new Error('Peable purchases are disabled'));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'CHECKOUT_NOT_CONFIGURED' });
  });
});
