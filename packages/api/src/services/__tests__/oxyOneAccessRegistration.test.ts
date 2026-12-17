import {
  CLARITY_APPLICATION_ID,
  CLARITY_BACKEND_APPLICATION_ID,
} from '../../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../../config/inboxInference';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import type { ServiceTokenPayload } from '../../middleware/serviceToken';
import { ALLO_APPLICATION_ID, HOMIIO_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { registerOxyOneAccessCatalogue } from '../oxyOneAccessRegistration.service';
import { readServiceAuthorizedSubjectProductGrantSnapshot } from '../productAccessAuthorization.service';
import { readRegisteredProduct } from '../productAccessPersistence.service';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';
import { accessOffers } from '../../db/schema';
import { eq } from '@oxy.so/db/drizzle';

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

it('registers the four backend audiences idempotently and gives each backend only its own access snapshot', async () => {
  const ownerAccountId = await accessAccount();
  const subjectAccountId = await accessAccount();
  const backends = [
    { productId: 'clarity', id: CLARITY_BACKEND_APPLICATION_ID, name: 'Clarity Backend' },
    { productId: 'homiio', id: HOMIIO_APPLICATION_ID, name: 'Homiio' },
    { productId: 'inbox', id: INBOX_APPLICATION_ID, name: 'Oxy Inbox' },
    { productId: 'allo', id: ALLO_APPLICATION_ID, name: 'Allo' },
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

it('registers Allo Plus offers only once the catalogue publishes their plans', async () => {
  const [allo] = await getDb()
    .select({ ownerAccountId: applications.ownerAccountId })
    .from(applications)
    .where(eq(applications.id, ALLO_APPLICATION_ID));
  const ownerAccountId = allo?.ownerAccountId ?? (await accessAccount());
  if (!allo)
    await getDb()
      .insert(applications)
      .values({ id: ALLO_APPLICATION_ID, name: 'Allo', ownerAccountId });
  const offer = (id: string) => ({
    schemaVersion: 1 as const,
    id,
    version: 1,
    kind: 'individual' as const,
    benefits: [{ kind: 'capability' as const, productId: 'allo', key: 'plus' }],
  });
  const price = (interval: 'month' | 'year', amountMinorUnits: number) => ({
    currency: 'USD',
    amountMinorUnits,
    interval,
    trial: 'none' as const,
    taxTreatment: 'inclusive' as const,
    merchantTotal: 'final' as const,
  });
  const declared = {
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: [
      { schemaVersion: 1 as const, id: 'allo', ownerAccountId, applicationId: ALLO_APPLICATION_ID },
    ],
    offers: [offer('allo_plus_monthly'), offer('allo_plus_annual')],
  };
  const stored = async () =>
    (await getDb().select().from(accessOffers).where(eq(accessOffers.version, 1)))
      .map((row) => row.id)
      .filter((id) => id.startsWith('allo_plus_'))
      .sort();

  // Declared but unpublished: the product reads, no offer can be bought or granted.
  await registerOxyOneAccessCatalogue(productBillingCatalogueSchema.parse(declared));
  await expect(readRegisteredProduct(getDb(), 'allo')).resolves.toMatchObject({
    applicationId: ALLO_APPLICATION_ID,
  });
  expect(await stored()).toEqual([]);

  await registerOxyOneAccessCatalogue(
    productBillingCatalogueSchema.parse({
      ...declared,
      productPlans: [
        {
          productId: 'allo',
          offerId: 'allo_plus_monthly',
          offerVersion: 1,
          displayName: 'Allo Plus',
          price: price('month', 299),
        },
        {
          productId: 'allo',
          offerId: 'allo_plus_annual',
          offerVersion: 1,
          displayName: 'Allo Plus',
          price: price('year', 2870),
        },
      ],
    }),
  );
  expect(await stored()).toEqual(['allo_plus_annual', 'allo_plus_monthly']);
});
