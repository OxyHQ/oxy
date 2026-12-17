/**
 * ADR 0072: only the applicant asks for a review of their denial, the jury gets
 * the reason, the rules and the chosen activity and nothing else, its answer
 * changes no decision, and the case data goes 30 days after the final one.
 */
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const mockSession: { userId: string; isStaff: boolean } = { userId: '', isStaff: false };
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: { user?: { id: string; _id: string; isStaff: boolean } },
    _res: unknown,
    next: () => void,
  ) => {
    req.user = { id: mockSession.userId, _id: mockSession.userId, isStaff: mockSession.isStaff };
    next();
  },
}));
const mockOpen = jest.fn();
const mockGet = jest.fn();
const mockAppeal = jest.fn();
jest.mock('../../services/aidReviewGateway', () => ({
  aidReviewGateway: {
    open: (...args: unknown[]) => mockOpen(...args),
    get: (...args: unknown[]) => mockGet(...args),
    appeal: (...args: unknown[]) => mockAppeal(...args),
  },
  describeGatewayFailure: () => ({ status: null }),
}));

import express from 'express';
import request from 'supertest';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { aidDecisions } from '../../db/schema/aidDecisions';
import { aidReviews } from '../../db/schema/aidReviews';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { runAidReviewBatch } from '../../services/aidReviewWorker';
import aidRouter from '../aid';

const app = express();
app.use(express.json());
app.use('/aid', aidRouter);
app.use(errorHandler);

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(() => {
  mockOpen.mockReset();
  mockGet.mockReset();
  mockAppeal.mockReset();
});

const as = (userId: string, isStaff = false) => {
  mockSession.userId = userId;
  mockSession.isStaff = isStaff;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function jury(
  outcome: 'denial_upheld' | 'denial_overturned',
  round = 1,
  decidedAt = new Date().toISOString(),
) {
  return {
    id: 'remote-1',
    status: 'decided' as const,
    round,
    decision: {
      round,
      outcome,
      panelSize: 5,
      agreeingVotes: 4,
      criteria: [{ ruleId: 'income', finding: 'met' as const }],
      decidedAt,
    },
    ...(round === 1
      ? { appealableUntil: new Date(Date.parse(decidedAt) + 30 * DAY_MS).toISOString() }
      : {}),
  };
}

async function fixture(outcome: 'granted' | 'denied' = 'denied') {
  const [staff, applicant, other] = await insertAccountFixtures([{}, {}, {}]);
  await getDb().update(users).set({ nameLast: 'Zamora' }).where(eq(users.id, applicant.id));
  const [decision] = await getDb()
    .insert(aidDecisions)
    .values({
      programKey: 'housing-aid',
      programName: 'Housing aid',
      applicantAccountId: applicant.id,
      outcome,
      criteriaVersion: '1',
      rules: [{ id: 'income', text: 'Monthly income is at most 900 EUR.' }],
      reason: 'The declared income is above the limit.',
      language: 'en',
      signedByAccountId: staff.id,
    })
    .returning();
  const path = `/aid/decisions/${decision.id}/review`;
  return { staff, applicant, other, decision, path };
}

const consent = { consentVersion: '1', accepted: true, activity: ['I lost my job in October.'] };

async function stored(decisionId: string) {
  const [row] = await getDb()
    .select()
    .from(aidReviews)
    .where(eq(aidReviews.decisionId, decisionId));
  return row;
}

it('sends the jury the reason, the rules and the chosen activity only, once', async () => {
  const f = await fixture();
  mockOpen.mockResolvedValue({ id: 'remote-1', status: 'in_review', round: 1 });
  as(f.applicant.id);
  const first = await request(app).post(f.path).send(consent);
  expect(first.status).toBe(201);
  expect(first.body.data.review).toMatchObject({ status: 'in_review', round: 1, jury: [] });
  const row = await stored(f.decision.id);
  expect(mockOpen).toHaveBeenCalledWith(f.applicant.id, {
    externalReviewId: row.id,
    language: 'en',
    reason: 'The declared income is above the limit.',
    rules: [{ id: 'income', text: 'Monthly income is at most 900 EUR.' }],
    activity: ['I lost my job in October.'],
  });
  expect((await request(app).post(f.path).send(consent)).status).toBe(201);
  expect(mockOpen).toHaveBeenCalledTimes(1);
});

it('needs explicit consent, the applicant, a denial and nameless texts', async () => {
  const f = await fixture();
  as(f.applicant.id);
  for (const body of [
    { ...consent, accepted: false },
    { ...consent, consentVersion: '0' },
    { ...consent, displayName: 'x' },
  ]) {
    expect((await request(app).post(f.path).send(body)).status).toBe(400);
  }
  expect(
    (
      await request(app)
        .post(f.path)
        .send({ ...consent, activity: ['Zamora lost a job.'] })
    ).status,
  ).toBe(422);
  as(f.other.id);
  expect((await request(app).post(f.path).send(consent)).status).toBe(404);
  expect((await request(app).get(f.path)).status).toBe(404);
  const granted = await fixture('granted');
  as(granted.applicant.id);
  expect((await request(app).post(granted.path).send(consent)).status).toBe(409);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('keeps an undelivered request and sends it again with what was consented to', async () => {
  const f = await fixture();
  mockOpen.mockRejectedValueOnce(new Error('down'));
  as(f.applicant.id);
  expect((await request(app).post(f.path).send(consent)).status).toBe(503);
  expect((await request(app).get(f.path)).body.data.review.status).toBe('sending');

  mockOpen.mockResolvedValue({ id: 'remote-1', status: 'in_review', round: 1 });
  await runAidReviewBatch(undefined, new Date(Date.now() + 10 * 60 * 1000));
  expect((await stored(f.decision.id)).status).toBe('in_review');
  expect(mockOpen.mock.calls.at(-1)?.[1].activity).toEqual(consent.activity);
});

it('changes no decision on an overturn: a staff person acts on it', async () => {
  const f = await fixture();
  mockOpen.mockResolvedValue(jury('denial_overturned'));
  as(f.applicant.id);
  await request(app).post(f.path).send(consent);
  const decisions = await getDb()
    .select()
    .from(aidDecisions)
    .where(eq(aidDecisions.applicantAccountId, f.applicant.id));
  expect(decisions).toHaveLength(1);
  expect(decisions[0].outcome).toBe('denied');
  // An overturned denial is not appealed.
  expect((await request(app).post(`${f.path}/appeal`).send({})).status).toBe(409);
  expect((await request(app).get('/aid/staff/reviews')).status).toBe(403);

  const awaiting = async () =>
    (await request(app).get('/aid/staff/reviews')).body.data.reviews.map(
      (review: { decisionId: string }) => review.decisionId,
    );
  as(f.staff.id, true);
  expect(await awaiting()).toContain(f.decision.id);
  await request(app)
    .post('/aid/staff/decisions')
    .send({
      program: { key: 'housing-aid', name: 'Housing aid' },
      applicantAccountId: f.applicant.id,
      outcome: 'granted',
      criteriaVersion: '1',
      rules: [{ id: 'income', text: 'Monthly income is at most 900 EUR.' }],
      reason: 'Looked at again: the income is within the limit.',
      language: 'en',
      supersedesDecisionId: f.decision.id,
    });
  expect(await awaiting()).not.toContain(f.decision.id);
});

it('appeals once to a new jury and keeps both statements', async () => {
  const f = await fixture();
  mockOpen.mockResolvedValue(jury('denial_upheld'));
  mockAppeal.mockResolvedValue({ id: 'remote-1', status: 'in_review', round: 2 });
  as(f.applicant.id);
  await request(app).post(f.path).send(consent);
  const appealed = await request(app)
    .post(`${f.path}/appeal`)
    .send({ statement: 'The payslip was from before the job ended.' });
  expect(appealed.body.data.review).toMatchObject({ status: 'in_review', round: 2 });
  expect(appealed.body.data.review.jury).toHaveLength(1);
  await request(app).post(`${f.path}/appeal`).send({});
  expect(mockAppeal).toHaveBeenCalledTimes(1);

  mockGet.mockResolvedValue(jury('denial_upheld', 2));
  await runAidReviewBatch(undefined, new Date(Date.now() + 60 * 60 * 1000));
  const review = (await request(app).get(f.path)).body.data.review;
  expect(review).toMatchObject({ status: 'decided', round: 2, appealableUntil: null });
  expect(review.jury.map((entry: { round: number }) => entry.round)).toEqual([1, 2]);
});

it('deletes the case data 30 days after the final decision and keeps the outcome', async () => {
  const f = await fixture();
  mockOpen.mockResolvedValue(
    jury('denial_upheld', 1, new Date(Date.now() - 29 * DAY_MS).toISOString()),
  );
  as(f.applicant.id);
  await request(app).post(f.path).send(consent);
  await runAidReviewBatch(undefined, new Date());
  expect((await stored(f.decision.id)).activity).toEqual(consent.activity);

  await runAidReviewBatch(undefined, new Date(Date.now() + 2 * DAY_MS));
  const row = await stored(f.decision.id);
  expect(row.activity).toBeNull();
  expect(row.jury).toMatchObject([{ outcome: 'denial_upheld', criteria: [] }]);
  expect(row.dataDeletedAt).not.toBeNull();
});
