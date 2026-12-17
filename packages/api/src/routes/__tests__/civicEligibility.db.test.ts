/**
 * ADR 0070: `GET /civic/service/eligibility` answers a declared Oxy service
 * acting for an account with that account's personhood result and age band —
 * never the date of birth — and answers nobody else.
 */
jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../server', () => ({ emitSessionUpdate: jest.fn() }));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { and, eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { signServiceTokenEd25519 } from '../../config/serviceTokenSigning';
import { CROWDSOURCE_APPLICATION_ID } from '../../config/firstPartyApplications';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { applications } from '../../db/schema/applications';
import { firstPartyDelegationActivity } from '../../db/schema/firstPartyDelegationActivity';
import { personhoodStatuses } from '../../db/schema/personhoodStatuses';
import { users } from '../../db/schema/users';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import civicRouter from '../civic';
import { errorHandler } from '../../middleware/errorHandler';

const app = express();
app.use(express.json());
app.use('/civic', civicRouter);
app.use(errorHandler);

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});

async function workloadToken(applicationId: string | undefined, ownerAccountId: string) {
  const id = applicationId ?? randomUUID();
  await getDb()
    .insert(applications)
    .values({
      id,
      name: `Eligibility ${id}`,
      ownerAccountId,
      isOfficial: true,
      status: 'active',
      scopes: [],
      capabilities: [],
    })
    .onConflictDoNothing();
  const [row] = await getDb().select().from(applications).where(eq(applications.id, id));
  const { binding } = await bindWorkloadIdentity({
    applicationId: row.id,
    subject: `arn:aws:iam::237343248947:role/eligibility-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  return signServiceTokenEd25519({
    type: 'service',
    authority: 'first_party',
    appId: row.id,
    appName: row.name,
    credentialId: binding.attestationId,
    ownerAccountId: row.ownerAccountId,
    environment: 'development',
    tier: 'internal',
    iss: 'oxy-auth',
    aud: 'oxy-api',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
  }) as string;
}

async function fixture() {
  const [owner, adult, teen, undated] = await insertAccountFixtures([{}, {}, {}, {}]);
  const db = getDb();
  await db.update(users).set({ dateOfBirth: '1990-04-02' }).where(eq(users.id, adult.id));
  const teenYear = new Date().getUTCFullYear() - 15;
  await db
    .update(users)
    .set({ dateOfBirth: `${teenYear}-01-01` })
    .where(eq(users.id, teen.id));
  await db.insert(personhoodStatuses).values({ userId: adult.id, score: 0.9, isRealPerson: true });
  const crowdsource = await workloadToken(CROWDSOURCE_APPLICATION_ID, owner.id);
  const undeclared = await workloadToken(undefined, owner.id);
  return { adult, teen, undated, crowdsource, undeclared };
}

const ask = (token: string, accountId?: string, requesterId?: string) => {
  const call = request(app)
    .get('/civic/service/eligibility')
    .set('Authorization', `Bearer ${token}`);
  if (accountId) call.set('X-Oxy-User-Id', accountId);
  if (requesterId) call.set('X-Oxy-Requester-Id', requesterId);
  return call;
};

it('answers a declared service with the personhood result and the band only', async () => {
  const f = await fixture();
  const adult = await ask(f.crowdsource, f.adult.id);
  expect(adult.status).toBe(200);
  expect(adult.body).toEqual({ accountId: f.adult.id, isRealPerson: true, ageBand: 'adult' });
  expect(JSON.stringify(adult.body)).not.toContain('1990');
  expect(adult.headers['cache-control']).toBe('no-store');

  expect((await ask(f.crowdsource, f.teen.id)).body).toEqual({
    accountId: f.teen.id,
    isRealPerson: false,
    ageBand: 'teen',
  });
  // No date of birth: no band, which is not adult.
  expect((await ask(f.crowdsource, f.undated.id)).body).toEqual({
    accountId: f.undated.id,
    isRealPerson: false,
  });

  const [row] = await getDb()
    .select()
    .from(firstPartyDelegationActivity)
    .where(
      and(
        eq(firstPartyDelegationActivity.accountId, f.adult.id),
        eq(firstPartyDelegationActivity.receiver, 'oxy:civic'),
      ),
    );
  expect(row).toMatchObject({ applicationId: CROWDSOURCE_APPLICATION_ID, effect: 'read' });
});

it('refuses an undeclared service, an unnamed account and an unavailable one', async () => {
  const f = await fixture();
  expect((await ask(f.undeclared, f.adult.id)).status).toBe(403);
  expect((await ask(f.crowdsource)).status).toBe(403);
  // Naming a different person as the requester asks about someone else.
  expect((await ask(f.crowdsource, f.adult.id, f.teen.id)).status).toBe(403);
  await getDb().update(users).set({ accountStatus: 'archived' }).where(eq(users.id, f.adult.id));
  expect((await ask(f.crowdsource, f.adult.id)).status).toBe(403);
  expect((await request(app).get('/civic/service/eligibility')).status).toBe(401);
});
