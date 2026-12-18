import { HOMIIO_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';
import { ALIA_APPLICATION_ID } from './firstPartyApplications';

/**
 * The workload that may start and read a product's credit-pack orders for the
 * person it acts for (ADR 0066). The product's own application is registered
 * in the billing catalogue; this names the backend that serves it.
 */
export const CREDIT_PACK_SELLERS: Readonly<Record<string, readonly string[]>> = {
  // The Gemies backend attests as the Alia application until its cut-over.
  gemies: [ALIA_APPLICATION_ID],
  // Homiio's backend sells its file unlocks (docs/products/credit-packs.md).
  homiio: [HOMIIO_APPLICATION_ID],
};
