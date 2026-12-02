import {
  CLARITY_APPLICATION_ID,
  CLARITY_BACKEND_APPLICATION_ID,
} from '../../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../../config/inboxInference';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema';
import type { ServiceTokenPayload } from '../../middleware/serviceToken';
import { HOMIIO_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { registerOxyOneAccessCatalogue } from '../oxyOneAccessRegistration.service';
import { readServiceAuthorizedSubjectProductGrantSnapshot } from '../productAccessAuthorization.service';
import { readRegisteredProduct } from '../productAccessPersistence.service';
import { EMPTY_PRODUCT_BILLING_CATALOGUE } from '../productBillingCatalogue.service';

beforeAll(connectPostgres);
afterAll(closePostgres);

it('registers the three backend audiences idempotently and gives each backend only its own access snapshot', async () => {
  const ownerAccountId = await accessAccount();
  const subjectAccountId = await accessAccount();
  const backends = [
    { id: CLARITY_BACKEND_APPLICATION_ID, name: 'Clarity Backend' },
    { id: HOMIIO_APPLICATION_ID, name: 'Homiio' },
    { id: INBOX_APPLICATION_ID, name: 'Oxy Inbox' },
  ];
  await getDb()
    .insert(applications)
    .values(backends.map((app) => ({ ...app, ownerAccountId })));
  await registerOxyOneAccessCatalogue(EMPTY_PRODUCT_BILLING_CATALOGUE);
  await registerOxyOneAccessCatalogue(EMPTY_PRODUCT_BILLING_CATALOGUE);

  const requester = { subjectAccountId, principalAccountId: subjectAccountId };
  for (const [productId, backend] of ['clarity', 'homiio', 'inbox'].map(
    (product, index) => [product, backends[index]] as const,
  )) {
    await expect(readRegisteredProduct(getDb(), productId)).resolves.toMatchObject({
      applicationId: backend.id,
      ownerAccountId,
    });
    const identity: ServiceTokenPayload = {
      type: 'service',
      appId: backend.id,
      appName: backend.name,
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
