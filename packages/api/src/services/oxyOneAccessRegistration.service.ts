import { productDefinitionSchema, standalonePlusProduct } from '@oxy.so/contracts';
import { and, eq, inArray } from '@oxy.so/db/drizzle';
import { CLARITY_BACKEND_APPLICATION_ID } from '../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../config/inboxInference';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema';
import { ALLO_APPLICATION_ID, HOMIIO_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';
import { registerProductAccessConfiguration } from './productAccessPersistence.service';
import {
  loadProductBillingCatalogue,
  type ProductBillingCatalogue,
} from './productBillingCatalogue.service';

/** The products each registered under the backend application that reads its grants. */
const backendApplications = {
  // Allo Plus (`@oxy.so/contracts` products/plus): sold on its own, read by Allo's backend.
  allo: ALLO_APPLICATION_ID,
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
      throw new Error(`Product ${id} must use its active backend application`);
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
  // A standalone Plus other than Mention's (Allo's) registers the offers its plans publish, so
  // publishing them in the catalogue is all its sale needs. Standalone billing owns Mention.
  for (const plan of catalogue.productPlans)
    if (plan.productId !== 'mention' && standalonePlusProduct(plan.productId))
      published.add(`${plan.offerId}@${plan.offerVersion}`);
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
