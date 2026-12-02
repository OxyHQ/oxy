import { productDefinitionSchema } from '@oxy.so/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { CLARITY_BACKEND_APPLICATION_ID } from '../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../config/inboxInference';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema';
import { HOMIIO_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';
import { registerProductAccessConfiguration } from './productAccessPersistence.service';
import {
  loadProductBillingCatalogue,
  type ProductBillingCatalogue,
} from './productBillingCatalogue.service';

const backendApplications = {
  clarity: CLARITY_BACKEND_APPLICATION_ID,
  homiio: HOMIIO_APPLICATION_ID,
  inbox: INBOX_APPLICATION_ID,
} as const;

/** Register only definitions and frozen offers. Paid evidence creates grants separately. */
export async function registerOxyOneAccessCatalogue(
  input?: ProductBillingCatalogue,
): Promise<void> {
  const catalogue = input ?? (await loadProductBillingCatalogue());
  const appRows = await getDb()
    .select({ id: applications.id, ownerAccountId: applications.ownerAccountId })
    .from(applications)
    .where(
      and(
        inArray(applications.id, Object.values(backendApplications)),
        eq(applications.status, 'active'),
      ),
    );
  const byAppId = new Map(appRows.map((app) => [app.id, app]));
  const products = Object.entries(backendApplications).flatMap(([id, applicationId]) => {
    const app = byAppId.get(applicationId);
    const configured = catalogue.products.find((product) => product.id === id);
    if (
      configured &&
      (!app ||
        configured.applicationId !== applicationId ||
        configured.ownerAccountId !== app.ownerAccountId)
    )
      throw new Error(`Oxy One product ${id} must use its active backend application`);
    return app
      ? [
          productDefinitionSchema.parse({
            schemaVersion: 1,
            id,
            applicationId,
            ownerAccountId: app.ownerAccountId,
          }),
        ]
      : [];
  });

  const published = new Set(
    catalogue.personalPlans.map((plan) => `${plan.offerId}@${plan.offerVersion}`),
  );
  const offers = catalogue.offers.filter((offer) => published.has(`${offer.id}@${offer.version}`));
  const referenced = new Set(
    offers.flatMap((offer) => offer.benefits.map((benefit) => benefit.productId)),
  );
  // Storage registers oxy_one under Oxy Accounts. Standalone billing owns Mention.
  const otherProducts = catalogue.products.filter(
    (product) =>
      referenced.has(product.id) &&
      product.id !== 'oxy_one' &&
      product.id !== 'mention' &&
      !Object.hasOwn(backendApplications, product.id),
  );
  if (products.length || otherProducts.length || offers.length)
    await registerProductAccessConfiguration({ products: [...products, ...otherProducts], offers });
}
