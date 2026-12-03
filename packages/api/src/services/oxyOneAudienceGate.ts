/**
 * Which Oxy One audiences can be bought. Creator and Business plans are published in
 * the catalogue, with prices, ahead of any sale: until the owner says so, their
 * checkout stays off no matter what the catalogue or the runtime holds. Personal is
 * governed by the shared Peable runtime and is not gated here.
 *
 * The gate is code, not an environment variable: opening an audience sells a plan, so
 * it is a reviewed change to `OXY_ONE_OPEN_AUDIENCES`.
 *
 * Offer ids carry the audience (`oxy_one_<audience>_<tier>_<interval>`, the shape of
 * `mention_plus_monthly`), so the gate needs nothing but the id.
 */
export type GatedOneAudience = 'creator' | 'business';

/** Audiences on sale. Empty: neither Creator nor Business is. */
export const OXY_ONE_OPEN_AUDIENCES: ReadonlySet<GatedOneAudience> = new Set();

export function oneAudienceOfOffer(offerId: string): GatedOneAudience | undefined {
  const match = /^oxy_one_(creator|business)_/.exec(offerId);
  return match ? (match[1] as GatedOneAudience) : undefined;
}

export function isOneOfferPurchasable(offerId: string): boolean {
  const audience = oneAudienceOfOffer(offerId);
  return !audience || OXY_ONE_OPEN_AUDIENCES.has(audience);
}
