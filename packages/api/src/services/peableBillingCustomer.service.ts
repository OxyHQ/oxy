import { createHash } from 'node:crypto';
import type { Peable } from '@peable.to/sdk';
import { z } from 'zod';
import type { BillingNamespace } from '../config/billingNamespace';

/** The Oxy account a native customer belongs to and the only lookup key. */
export const PEABLE_CUSTOMER_ACCOUNT_KEY = 'oxy_account_id';
const accountIdForQuery = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);

/** One native customer per Oxy account and merchant namespace. The key covers
 * a crash within Peable's replay window. After that, search finds the customer. */
export async function ensurePeableBillingCustomer(
  client: Pick<Peable, 'customers'>,
  binding: { merchantId: string; namespace: BillingNamespace },
  accountId: string,
) {
  const account = accountIdForQuery.parse(accountId);
  const livemode = binding.namespace.mode === 'live';
  const found = await client.customers.search({
    query: `metadata['${PEABLE_CUSTOMER_ACCOUNT_KEY}']:'${account}'`,
    limit: 2,
  });
  const matches = found.data.filter(
    (customer) =>
      customer.metadata[PEABLE_CUSTOMER_ACCOUNT_KEY] === account && customer.livemode === livemode,
  );
  if (matches.length > 1 || found.has_more) throw new Error('Peable customer mapping is ambiguous');
  if (matches[0]) return matches[0].id;
  const key = createHash('sha256')
    .update(JSON.stringify([binding.merchantId, binding.namespace, account]))
    .digest('hex');
  const created = await client.customers.create(
    { metadata: { [PEABLE_CUSTOMER_ACCOUNT_KEY]: account } },
    { idempotencyKey: `oxy-personal-customer:${key}` },
  );
  if (created.metadata[PEABLE_CUSTOMER_ACCOUNT_KEY] !== account || created.livemode !== livemode)
    throw new Error('Peable customer mapping differs');
  return created.id;
}
