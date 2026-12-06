import { isUkVatCountry } from '../ukVatArea';

describe('isUkVatCountry', () => {
  test('GB is a UK VAT country', () => {
    expect(isUkVatCountry('GB')).toBe(true);
  });

  test('lowercase gb is a UK VAT country', () => {
    expect(isUkVatCountry('gb')).toBe(true);
  });

  test('mixed case Gb is a UK VAT country', () => {
    expect(isUkVatCountry('Gb')).toBe(true);
  });

  test('Jersey is NOT a UK VAT country', () => {
    expect(isUkVatCountry('JE')).toBe(false);
  });

  test('Guernsey is NOT a UK VAT country', () => {
    expect(isUkVatCountry('GG')).toBe(false);
  });

  test('Isle of Man is NOT a UK VAT country', () => {
    expect(isUkVatCountry('IM')).toBe(false);
  });

  test('US is NOT a UK VAT country', () => {
    expect(isUkVatCountry('US')).toBe(false);
  });

  test('ES is NOT a UK VAT country', () => {
    expect(isUkVatCountry('ES')).toBe(false);
  });
});
