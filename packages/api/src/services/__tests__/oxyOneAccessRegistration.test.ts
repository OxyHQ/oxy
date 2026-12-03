import {
  CLARITY_APPLICATION_ID,
  CLARITY_BACKEND_APPLICATION_ID,
} from '../../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../../config/inboxInference';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import type { ServiceTokenPayload } from '../../middleware/serviceToken';
import { HOMIIO_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { registerOxyOneAccessCatalogue } from '../oxyOneAccessRegistration.service';
import { readServiceAuthorizedSubjectProductGrantSnapshot } from '../productAccessAuthorization.service';
import { readRegisteredProduct } from '../productAccessPersistence.service';
import { EMPTY_PRODUCT_BILLING_CATALOGUE } from '../productBillingCatalogue.service';

const workerDatabaseUrl = process.env.DATABASE_URL;
let fixtureDatabaseUrl: string | undefined;

beforeAll(async () => {
  // Other suites seed these same first-party application IDs in the worker database.
  await closePostgres();
  fixtureDatabaseUrl = await createTestDatabase();
  await connectPostgres();
}, 60_000);

afterAll(async () => {
  try {
    await closePostgres();
  } finally {
    try {
      if (fixtureDatabaseUrl) await dropTestDatabase(fixtureDatabaseUrl);
    } finally {
      if (workerDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = workerDatabaseUrl;
    }
  }
}, 60_000);

it('registers the three backend audiences idempotently and gives each backend only its own access snapshot', async () => {
  const ownerAccountId = await accessAccount();
  const subjectAccountId = await accessAccount();
  const backends = [
    { productId: 'clarity', id: CLARITY_BACKEND_APPLICATION_ID, name: 'Clarity Backend' },
    { productId: 'homiio', id: HOMIIO_APPLICATION_ID, name: 'Homiio' },
    { productId: 'inbox', id: INBOX_APPLICATION_ID, name: 'Oxy Inbox' },
  ];
  await getDb()
    .insert(applications)
    .values(backends.map(({ id, name }) => ({ id, name, ownerAccountId })));
  await registerOxyOneAccessCatalogue(EMPTY_PRODUCT_BILLING_CATALOGUE);
  await registerOxyOneAccessCatalogue(EMPTY_PRODUCT_BILLING_CATALOGUE);

  const requester = { subjectAccountId, principalAccountId: subjectAccountId };
  for (const { productId, id, name } of backends) {
    await expect(readRegisteredProduct(getDb(), productId)).resolves.toMatchObject({
      applicationId: id,
      ownerAccountId,
    });
    const identity: ServiceTokenPayload = {
      type: 'service',
      appId: id,
      appName: name,
      credentialId: 'fixture',
      ownerAccountId,
      environment: 'production',
      tier: 'internal',
      authority: 'first_party',
    };
    const query = { schemaVersion: 1 as const, productId, subjectAccountId };
    await expect(
      readServiceAuthorizedSubjectProductGrantSnapshot(identity, query, requester),
    ).resolves.toMatchObject({ grants: [] });
    await expect(
      readServiceAuthorizedSubjectProductGrantSnapshot(
        { ...identity, appId: CLARITY_APPLICATION_ID },
        query,
        requester,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  }
});
