/**
 * Which Oxy One audiences can be bought. Creator and Business plans are published in
 * the catalogue, with prices, ahead of any sale: until the owner says so, their
 * checkout stays off no matter what the catalogue or the runtime holds. Personal is
 * governed by the shared Peable runtime and is not gated here.
 *
 * Offer ids carry the audience (`oxy_one_<audience>_<tier>_<interval>`, the shape of
 * `mention_plus_monthly`), so the gate needs nothing but the id.
 */
export type GatedOneAudience = 'creator' | 'business';

const FLAGS: Record<GatedOneAudience, string> = {
  creator: 'BILLING_ONE_CREATOR_CHECKOUT_ENABLED',
  business: 'BILLING_ONE_BUSINESS_CHECKOUT_ENABLED',
};

export function oneAudienceOfOffer(offerId: string): GatedOneAudience | undefined {
  const match = /^oxy_one_(creator|business)_/.exec(offerId);
  return match ? (match[1] as GatedOneAudience) : undefined;
}

/** Exactly `'true'` opens an audience; unset or anything else keeps it closed. */
export function isOneOfferPurchasable(offerId: string): boolean {
  const audience = oneAudienceOfOffer(offerId);
  return !audience || process.env[FLAGS[audience]] === 'true';
}
