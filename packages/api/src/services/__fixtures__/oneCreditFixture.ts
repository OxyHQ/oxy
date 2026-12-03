import { randomUUID } from 'node:crypto';
import {
  type OnePersonalTier,
  OXY_ONE_PERSONAL_BENEFITS,
  OXY_ONE_PERSONAL_TIERS,
  oxyAccountIdSchema,
  type ProductOffer,
} from '@oxy.so/contracts';
import { configuredBillingNamespace } from '../../config/billingNamespace';
import { getDb } from '../../config/postgres';
import { applications } from '../../db/schema';
import {
  recordProductAccessPeriod,
  registerProductAccessConfiguration,
} from '../productAccessPersistence.service';
import { accessAccount } from './productAccessFixtures';

const productIds = new Set(['oxy_one', 'alia']);
type Tier = Capitalize<Exclude<OnePersonalTier, 'free'>>;

export async function registerOneCreditFixture() {
  const owner = await accessAccount();
  const [app] = await getDb()
    .insert(applications)
    .values({ name: 'Oxy One test catalogue', ownerAccountId: owner })
    .returning();
  const products = [...productIds].map((id) => ({
    schemaVersion: 1 as const,
    id,
    ownerAccountId: owner,
    applicationId: app.id,
  }));
  const offers: ProductOffer[] = OXY_ONE_PERSONAL_TIERS.map((tier) => ({
    schemaVersion: 1,
    id: `test-one-${tier}`,
    version: 1,
    kind: 'bundle',
    benefits: OXY_ONE_PERSONAL_BENEFITS[tier]
      .filter((benefit) => productIds.has(benefit.productId))
      .map(({ displayName, ...benefit }) => benefit),
  }));
  await registerProductAccessConfiguration({ products, offers });
}

export async function grantOneCreditFixture(
  accountId: string,
  tier: Tier,
  period = {
    start: new Date(Date.now() - 3_600_000).toISOString(),
    end: new Date(Date.now() + 3_600_000).toISOString(),
  },
) {
  const id = randomUUID();
  const user = oxyAccountIdSchema.parse(accountId);
  return recordProductAccessPeriod({
    source: {
      schemaVersion: 1,
      id,
      beneficiaryAccountId: user,
      payerAccountId: user,
      provider: 'peable',
      providerSubscriptionId: `sub_${id}`,
      status: 'active',
      period,
      cancelAtPeriodEnd: false,
    },
    segment: {
      schemaVersion: 1,
      id: randomUUID(),
      subscriptionId: id,
      beneficiaryAccountId: user,
      offerId: `test-one-${tier.toLowerCase()}`,
      offerVersion: 1,
      origin: 'bundle',
      period,
    },
    providerObservedAt: new Date(),
    providerBinding: { providerAccountRef: 'synthetic-peable', ...configuredBillingNamespace() },
  });
}
