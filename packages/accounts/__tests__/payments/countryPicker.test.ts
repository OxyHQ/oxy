import { deriveDefaultCountry } from '../../components/payments/countryPicker';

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

  it('returns null when no region segment', () => {
    expect(deriveDefaultCountry('en')).toBeNull();
  });

  it('returns null for non-country region codes like en-001', () => {
    expect(deriveDefaultCountry('en-001')).toBeNull();
  });

  it('handles lowercase region by uppercasing', () => {
    // The function always uppercases, so "us" in any form would give "US"
    expect(deriveDefaultCountry('en-us')).toBe('US');
  });

  it('includes JE, GG, IM as valid codes', () => {
    // A locale like en-JE would derive JE (valid channel-island code)
    expect(deriveDefaultCountry('en-JE')).toBe('JE');
    expect(deriveDefaultCountry('en-GG')).toBe('GG');
    expect(deriveDefaultCountry('en-IM')).toBe('IM');
  });
});
