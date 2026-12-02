import { randomUUID } from 'node:crypto';
import { OXY_ONE_PERSONAL_PLANS, oxyAccountIdSchema, type ProductOffer } from '@oxy.so/contracts';
import { configuredBillingNamespace } from '../../config/billingNamespace';
import { getDb } from '../../config/postgres';
import { applications } from '../../db/schema';
import { accessAccount } from './productAccessFixtures';
import {
  recordProductAccessPeriod,
  registerProductAccessConfiguration,
} from '../productAccessPersistence.service';

const namedTiers = ['Go', 'Pro', 'Max', 'Ultra'] as const;
type Tier = (typeof namedTiers)[number];

export async function registerOneCreditFixture() {
  const owner = await accessAccount();
  const [app] = await getDb().insert(applications).values({
    name: 'Oxy One test catalogue',
    ownerAccountId: owner,
  }).returning();
  const products = ['oxy_one', 'alia'].map((id) => ({
    schemaVersion: 1 as const, id, ownerAccountId: owner, applicationId: app.id,
  }));
  const offers: ProductOffer[] = namedTiers.map((tier) => {
    const key = tier.toLowerCase();
    const plan = OXY_ONE_PERSONAL_PLANS[tier];
    return {
      schemaVersion: 1,
      id: `test-one-${key}`,
      version: 1,
      kind: 'bundle',
      benefits: [
        { kind: 'capability', productId: 'oxy_one', key },
        { kind: 'quota', productId: 'oxy_one', key: 'credit_pack_discount', unit: 'percent', combination: 'maximum', included: plan.creditDiscount },
        { kind: 'quota', productId: 'alia', key: 'monthly_credits', unit: 'alia_credit', combination: 'maximum', included: plan.monthlyCredits },
      ],
    };
  });
  await registerProductAccessConfiguration({ products, offers });
}

export async function grantOneCreditFixture(
  accountId: string,
  tier: Tier,
  period = { start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() },
) {
  const id = randomUUID();
  const user = oxyAccountIdSchema.parse(accountId);
  return recordProductAccessPeriod({
    source: {
      schemaVersion: 1, id, beneficiaryAccountId: user, payerAccountId: user,
      provider: 'peable', providerSubscriptionId: `sub_${id}`, status: 'active', period,
      cancelAtPeriodEnd: false,
    },
    segment: {
      schemaVersion: 1, id: randomUUID(), subscriptionId: id, beneficiaryAccountId: user,
      offerId: `test-one-${tier.toLowerCase()}`, offerVersion: 1, origin: 'bundle', period,
    },
    providerObservedAt: new Date(),
    providerBinding: { providerAccountRef: 'synthetic-peable', ...configuredBillingNamespace() },
  });
}
