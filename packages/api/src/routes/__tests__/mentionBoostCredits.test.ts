import express from 'express';
import request from 'supertest';
import { ApiError } from '../../utils/error';
import { MENTION_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';

const mockRequester = jest.fn();
const mockRead = jest.fn();
const mockConsume = jest.fn();
const mockResolve = jest.fn();
jest.mock('../../middleware/auth', () => ({
  serviceAuthMiddleware: (
    req: { headers: Record<string, string>; serviceApp?: unknown },
    _res: unknown,
    next: () => void,
  ) => {
    if (req.headers['x-app'])
      req.serviceApp = { appId: req.headers['x-app'], authority: 'first_party' };
    next();
  },
}));
jest.mock('../../middleware/firstPartyRequester', () => ({
  firstPartyRequesterFor: (...args: unknown[]) => mockRequester(...args),
}));
jest.mock('../../services/mentionBoostCredit.service', () => ({
  readBoostCreditBalance: (...args: unknown[]) => mockRead(...args),
  consumeBoostCredit: (...args: unknown[]) => mockConsume(...args),
  resolveBoostCredit: (...args: unknown[]) => mockResolve(...args),
}));

import routes from '../mentionBoostCredits';

const app = express().use(express.json()).use('/billing/mention-boost-credits', routes);
const payer = { principalAccountId: 'payer', subjectAccountId: 'payer' };
const mention = { 'x-app': MENTION_APPLICATION_ID };
const receipt = {
  consumptionId: 'c1',
  checkoutKey: 'contribution-1',
  billingPeriodId: 'p1',
  currency: 'EUR',
  creditAmountMinorUnits: 500,
  checkoutAmountMinorUnits: 100,
  grantUsdAmountMinorUnits: 5000,
  grantEquivalentMinorUnits: 4600,
  state: 'held',
};

beforeEach(() => {
  jest.resetAllMocks();
  mockRequester.mockResolvedValue(payer);
});

describe('/billing/mention-boost-credits', () => {
  test('serves only the registered Mention workload acting for the payer', async () => {
    mockRead.mockResolvedValue({
      remainingAmountMinorUnits: 0,
      currency: 'EUR',
      billingPeriodId: null,
      periodEndsAt: null,
    });
    await request(app).get('/billing/mention-boost-credits?currency=EUR').expect(403);
    await request(app)
      .get('/billing/mention-boost-credits?currency=EUR')
      .set('x-app', 'someone-else')
      .expect(403);
    mockRequester.mockResolvedValueOnce(undefined);
    await request(app).get('/billing/mention-boost-credits?currency=EUR').set(mention).expect(403);
    mockRequester.mockResolvedValueOnce({ principalAccountId: 'staff', subjectAccountId: 'payer' });
    await request(app).get('/billing/mention-boost-credits?currency=EUR').set(mention).expect(403);
    expect(mockRead).not.toHaveBeenCalled();
    const ok = await request(app)
      .get('/billing/mention-boost-credits?currency=EUR')
      .set(mention)
      .expect(200);
    expect(ok.body).toEqual({
      remainingAmountMinorUnits: 0,
      currency: 'EUR',
      billingPeriodId: null,
      periodEndsAt: null,
    });
    expect(mockRead).toHaveBeenCalledWith('payer', 'EUR');
    expect(mockRequester).toHaveBeenLastCalledWith(expect.anything(), 'mention-boost', 'read');
  });

  test('a read needs the read effect; every debit and resolution needs the write effect', async () => {
    mockConsume.mockResolvedValue(receipt);
    mockResolve.mockResolvedValue({ ...receipt, state: 'released' });
    const body = {
      checkoutKey: 'contribution-1',
      billingPeriodId: 'p1',
      amountMinorUnits: 600,
      currency: 'EUR',
    };
    const consumed = await request(app)
      .post('/billing/mention-boost-credits/consume')
      .set(mention)
      .send(body)
      .expect(200);
    expect(consumed.body).toEqual(receipt);
    expect(mockConsume).toHaveBeenCalledWith('payer', body);
    expect(mockRequester).toHaveBeenLastCalledWith(expect.anything(), 'mention-boost', 'write');
    await request(app)
      .post('/billing/mention-boost-credits/resolve')
      .set(mention)
      .send({ checkoutKey: 'contribution-1', outcome: 'never_paid' })
      .expect(200);
    expect(mockRequester).toHaveBeenLastCalledWith(expect.anything(), 'mention-boost', 'write');
  });

  test('rejects malformed input before it reaches the ledger', async () => {
    for (const [path, send] of [
      [
        '/consume',
        { checkoutKey: 'short', billingPeriodId: null, amountMinorUnits: 1, currency: 'EUR' },
      ],
      [
        '/consume',
        {
          checkoutKey: 'contribution-1',
          billingPeriodId: null,
          amountMinorUnits: 0,
          currency: 'EUR',
        },
      ],
      [
        '/consume',
        {
          checkoutKey: 'contribution-1',
          billingPeriodId: null,
          amountMinorUnits: 1.5,
          currency: 'EUR',
        },
      ],
      [
        '/consume',
        {
          checkoutKey: 'contribution-1',
          billingPeriodId: null,
          amountMinorUnits: 2_147_483_648,
          currency: 'EUR',
        },
      ],
      [
        '/consume',
        {
          checkoutKey: 'contribution-1',
          billingPeriodId: null,
          amountMinorUnits: 1,
          currency: 'eur',
        },
      ],
      ['/consume', { checkoutKey: 'contribution-1', amountMinorUnits: 1, currency: 'EUR' }],
      ['/resolve', { checkoutKey: 'contribution-1', outcome: 'refunded' }],
    ] as const)
      await request(app)
        .post(`/billing/mention-boost-credits${path}`)
        .set(mention)
        .send(send)
        .expect(400);
    await request(app).get('/billing/mention-boost-credits?currency=euro').set(mention).expect(400);
    await request(app).get('/billing/mention-boost-credits').set(mention).expect(400);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockRead).not.toHaveBeenCalled();
  });

  test('reports ledger refusals by code and anything else as unavailable', async () => {
    mockRead.mockRejectedValueOnce(
      new ApiError(422, 'BOOST_CREDIT_CURRENCY_UNSUPPORTED', 'BOOST_CREDIT_CURRENCY_UNSUPPORTED'),
    );
    const unsupported = await request(app)
      .get('/billing/mention-boost-credits?currency=JPY')
      .set(mention)
      .expect(422);
    expect(unsupported.body).toEqual({ error: 'BOOST_CREDIT_CURRENCY_UNSUPPORTED' });
    mockRead.mockRejectedValueOnce(new Error('database down'));
    const down = await request(app)
      .get('/billing/mention-boost-credits?currency=EUR')
      .set(mention)
      .expect(503);
    expect(down.body).toEqual({ error: 'BOOST_CREDIT_UNAVAILABLE' });
    expect(JSON.stringify(down.body)).not.toContain('database');
  });

  test('never caches a balance or a receipt', async () => {
    mockRead.mockResolvedValue({
      remainingAmountMinorUnits: 0,
      currency: 'EUR',
      billingPeriodId: null,
      periodEndsAt: null,
    });
    const response = await request(app)
      .get('/billing/mention-boost-credits?currency=EUR')
      .set(mention);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
