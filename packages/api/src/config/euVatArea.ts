/**
 * Billing countries where a consumer sale falls under EU VAT: the member
 * states, plus Monaco (inside the French VAT area).
 */
const EU_VAT_COUNTRIES: ReadonlySet<string> = new Set(
  'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MC MT NL PL PT RO SE SI SK'.split(' '),
);

export function isEuVatCountry(country: string): boolean {
  return EU_VAT_COUNTRIES.has(country.toUpperCase());
}
