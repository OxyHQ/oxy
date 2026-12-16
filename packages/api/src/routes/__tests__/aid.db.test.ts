/**
 * ADR 0071: only Oxy staff record aid decisions, a denial is always signed,
 * and a person reads their own decisions and nobody else's.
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

import express from 'express';
import request from 'supertest';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { aidDecisions } from '../../db/schema/aidDecisions';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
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

const as = (userId: string, isStaff = false) => {
  mockSession.userId = userId;
  mockSession.isStaff = isStaff;
};

async function fixture() {
  const [staff, applicant, other] = await insertAccountFixtures([{}, {}, {}]);
  await getDb()
    .update(users)
    .set({ nameFirst: 'Will', nameLast: 'Zamora' })
    .where(eq(users.id, applicant.id));
  const denial = {
    program: { key: 'housing-aid', name: 'Housing aid' },
    applicantAccountId: applicant.id,
    outcome: 'denied',
    criteriaVersion: '2026-1',
    rules: [{ id: 'income', text: 'Monthly household income is at most 900 EUR.' }],
    reason: 'The income you declared is above the limit; you will be able to apply again.',
    language: 'en',
  };
  return { staff, applicant, other, denial };
}

const record = (body: object) => request(app).post('/aid/staff/decisions').send(body);

it('records a staff-signed denial that only its applicant reads', async () => {
  const f = await fixture();
  as(f.staff.id, true);
  const created = await record(f.denial);
  expect(created.status).toBe(201);
  expect(created.body.data).toMatchObject({
    outcome: 'denied',
    signedByStaff: true,
    signedByAccountId: f.staff.id,
  });
  const id = created.body.data.id as string;

  as(f.applicant.id);
  const mine = await request(app).get('/aid/decisions');
  expect(mine.body.data.decisions).toHaveLength(1);
  expect(mine.body.data.decisions[0]).toMatchObject({
    id,
    reason: f.denial.reason,
    rules: f.denial.rules,
    criteriaVersion: '2026-1',
  });
  // The applicant is not told which staff person signed.
  expect(mine.body.data.decisions[0]).not.toHaveProperty('signedByAccountId');
  expect((await request(app).get(`/aid/decisions/${id}`)).status).toBe(200);

  as(f.other.id);
  expect((await request(app).get(`/aid/decisions/${id}`)).status).toBe(404);
  expect((await request(app).get('/aid/decisions')).body.data.decisions).toEqual([]);
});

it('refuses writes and staff reads from anyone who is not staff', async () => {
  const f = await fixture();
  as(f.applicant.id);
  expect((await record(f.denial)).status).toBe(403);
  expect(
    (await request(app).get(`/aid/staff/decisions?applicantAccountId=${f.applicant.id}`)).status,
  ).toBe(403);
});

it('refuses a self-signed decision, a named applicant, extra fields and unsigned denials', async () => {
  const f = await fixture();
  as(f.applicant.id, true);
  expect((await record(f.denial)).status).toBe(403);

  as(f.staff.id, true);
  for (const reason of ['Zamora declared too much income.', 'Will, your income is too high.']) {
    expect((await record({ ...f.denial, reason })).status).toBe(422);
  }
  expect((await record({ ...f.denial, signedByAccountId: f.other.id })).status).toBe(400);
  expect((await record({ ...f.denial, trustScore: 80 })).status).toBe(400);
  expect((await record({ ...f.denial, rules: [] })).status).toBe(400);
  expect(
    (await record({ ...f.denial, rules: [...f.denial.rules, ...f.denial.rules] })).status,
  ).toBe(400);
  expect((await record({ ...f.denial, language: 'English' })).status).toBe(400);
  // The database refuses an unsigned denial whatever wrote it.
  await expect(
    getDb().insert(aidDecisions).values({
      programKey: 'housing-aid',
      programName: 'Housing aid',
      applicantAccountId: f.applicant.id,
      outcome: 'denied',
      criteriaVersion: '1',
      rules: f.denial.rules,
      reason: 'No.',
      language: 'en',
    }),
  ).rejects.toMatchObject({ cause: { constraint_name: 'aid_decisions_denial_signed_check' } });
});

it('supersedes a decision once, within the same applicant and program', async () => {
  const f = await fixture();
  as(f.staff.id, true);
  const first = (await record(f.denial)).body.data.id as string;
  const grant = {
    ...f.denial,
    outcome: 'granted',
    reason: 'The new payslips show the income is within the limit.',
    supersedesDecisionId: first,
  };
  expect((await record({ ...grant, program: { key: 'food-aid', name: 'Food aid' } })).status).toBe(
    404,
  );
  expect((await record({ ...grant, applicantAccountId: f.other.id })).status).toBe(404);
  const second = await record(grant);
  expect(second.status).toBe(201);
  expect((await record(grant)).status).toBe(409);

  as(f.applicant.id);
  const { decisions } = (await request(app).get('/aid/decisions')).body.data;
  expect(decisions.find((d: { id: string }) => d.id === first).supersededByDecisionId).toBe(
    second.body.data.id,
  );
});
