import { deriveDefaultCountry, ALL_COUNTRY_CODES } from '../../components/payments/countryList';

describe('deriveDefaultCountry', () => {
  it('derives US from en-US', () => {
    expect(deriveDefaultCountry('en-US')).toBe('US');
  });

  it('derives ES from es-ES', () => {
    expect(deriveDefaultCountry('es-ES')).toBe('ES');
  });

  it('derives DE from de-DE', () => {
    expect(deriveDefaultCountry('de-DE')).toBe('DE');
  });

  it('returns null for null', () => {
    expect(deriveDefaultCountry(null)).toBeNull();
  });

  it('returns null for undefined', () => {
    expect(deriveDefaultCountry(undefined)).toBeNull();
  });

  it('returns null for non-country region codes like en-001', () => {
    expect(deriveDefaultCountry('en-001')).toBeNull();
  });

  it('handles lowercase region by uppercasing', () => {
    expect(deriveDefaultCountry('en-us')).toBe('US');
  });

  it('includes JE, GG, IM as valid codes', () => {
    expect(deriveDefaultCountry('en-JE')).toBe('JE');
    expect(deriveDefaultCountry('en-GG')).toBe('GG');
    expect(deriveDefaultCountry('en-IM')).toBe('IM');
  });

  it('includes GB as valid', () => {
    expect(deriveDefaultCountry('en-GB')).toBe('GB');
  });
});

describe('ALL_COUNTRY_CODES', () => {
  it('has exactly 249 unique codes', () => {
    expect(ALL_COUNTRY_CODES.length).toBe(249);
  });

  it('all codes match ^[A-Z]{2}$', () => {
    const invalid = ALL_COUNTRY_CODES.filter((c) => !/^[A-Z]{2}$/.test(c));
    expect(invalid).toEqual([]);
  });

  it('includes JE, GG, IM and GB', () => {
    expect(ALL_COUNTRY_CODES).toContain('JE');
    expect(ALL_COUNTRY_CODES).toContain('GG');
    expect(ALL_COUNTRY_CODES).toContain('IM');
    expect(ALL_COUNTRY_CODES).toContain('GB');
  });

  it('has no duplicates', () => {
    const set = new Set(ALL_COUNTRY_CODES);
    expect(set.size).toBe(ALL_COUNTRY_CODES.length);
  });
});
