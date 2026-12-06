/**
 * Billing countries where UK VAT applies to a consumer digital sale.
 *
 * Only Great Britain (GB) — Channel Islands (JE, GG, IM) are NOT UK.
 */

const UK_VAT_COUNTRIES: ReadonlySet<string> = new Set(['GB']);

export function isUkVatCountry(country: string): boolean {
  return UK_VAT_COUNTRIES.has(country.toUpperCase());
}
