import { productOfferSchema, type ProductOffer } from '../access';
import { OXY_ONE_PERSONAL_BENEFITS } from '../one';
import {
  isStandalonePlusOffer,
  STANDALONE_PLUS_PRODUCTS,
  standalonePlusOfferIds,
  standalonePlusProduct,
  standalonePlusProductOfOffer,
} from '../plus';

const offer = (id: string, productId: string, keys: string[] = ['plus']): ProductOffer =>
  productOfferSchema.parse({
    schemaVersion: 1,
    id,
    version: 1,
    kind: 'individual',
    benefits: keys.map((key) => ({ kind: 'capability', productId, key })),
  });

describe('standalone Plus products', () => {
  test('Mention Plus keeps the identities its live catalogue and checkouts already use', () => {
    expect(STANDALONE_PLUS_PRODUCTS.mention).toEqual({
      productId: 'mention',
      capabilityKey: 'plus',
      displayName: 'Mention Plus',
      offers: {
        month: { offerId: 'mention_plus_monthly', offerVersion: 1 },
        year: { offerId: 'mention_plus_annual', offerVersion: 1 },
      },
    });
  });

  test('Allo Plus is the allo product and its plus capability, monthly and annual', () => {
    expect(standalonePlusProduct('allo')).toEqual({
      productId: 'allo',
      capabilityKey: 'plus',
      displayName: 'Allo Plus',
      offers: {
        month: { offerId: 'allo_plus_monthly', offerVersion: 1 },
        year: { offerId: 'allo_plus_annual', offerVersion: 1 },
      },
    });
    expect(standalonePlusProductOfOffer('allo_plus_annual')?.productId).toBe('allo');
  });

  test('Homiio+ is the homiio product and its plus capability, monthly and annual', () => {
    expect(standalonePlusProduct('homiio')).toEqual({
      productId: 'homiio',
      capabilityKey: 'plus',
      displayName: 'Homiio+',
      offers: {
        month: { offerId: 'homiio_plus_monthly', offerVersion: 1 },
        year: { offerId: 'homiio_plus_annual', offerVersion: 1 },
      },
    });
    expect(standalonePlusProductOfOffer('homiio_plus_monthly')?.productId).toBe('homiio');
    expect(isStandalonePlusOffer(offer('homiio_plus_annual', 'homiio'))).toBe(true);
    expect(isStandalonePlusOffer(offer('homiio_plus_annual', 'allo'))).toBe(false);
  });

  test('a product without a standalone Plus, or an inherited key, is none', () => {
    expect(standalonePlusProduct('oxy_one')).toBeUndefined();
    expect(standalonePlusProduct('toString')).toBeUndefined();
    expect(standalonePlusProductOfOffer('oxy_one_personal')).toBeUndefined();
  });

  test('offer ids are unique across products', () => {
    const ids = standalonePlusOfferIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'mention_plus_monthly',
        'mention_plus_annual',
        'allo_plus_monthly',
        'allo_plus_annual',
        'homiio_plus_monthly',
        'homiio_plus_annual',
      ]),
    );
  });

  test('an offer is a standalone Plus only when it is that product alone and carries its Plus', () => {
    expect(isStandalonePlusOffer(offer('allo_plus_monthly', 'allo'))).toBe(true);
    expect(
      isStandalonePlusOffer(offer('mention_plus_monthly', 'mention', ['plus', 'mono_theme'])),
    ).toBe(true);
    expect(isStandalonePlusOffer(offer('allo_plus_monthly', 'mention'))).toBe(false);
    expect(isStandalonePlusOffer(offer('allo_plus_monthly', 'allo', ['other']))).toBe(false);
    expect(isStandalonePlusOffer(offer('allo_plus_weekly', 'allo'))).toBe(false);
    expect(isStandalonePlusOffer({ ...offer('allo_plus_monthly', 'allo'), kind: 'bundle' })).toBe(
      false,
    );
  });

  test('Allo Plus is sold on its own: no Oxy One plan grants it', () => {
    for (const benefits of Object.values(OXY_ONE_PERSONAL_BENEFITS))
      expect(benefits.some((benefit) => benefit.productId === 'allo')).toBe(false);
  });

  test('Homiio+ is sold on its own and the paid Oxy One plans grant the same capability', () => {
    const homiio = STANDALONE_PLUS_PRODUCTS.homiio;
    for (const [tier, benefits] of Object.entries(OXY_ONE_PERSONAL_BENEFITS))
      expect(
        benefits.some(
          (benefit) =>
            benefit.kind === 'capability' &&
            benefit.productId === homiio.productId &&
            benefit.key === homiio.capabilityKey,
        ),
      ).toBe(tier !== 'free');
  });
});
