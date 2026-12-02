/** The existing Alia catalogue-priced credit rule, shared by Oxy One consumers. */
export const CREDIT_FORMULA_VERSION = 'catalogue-usd-ceil-1e9-system-input-excluded-v1';
export const CREDIT_USD_PER_UNIT = 0.001;
export const CREDIT_MINIMUM_PER_REQUEST = 1;
export const CREDIT_ROUNDING_SCALE = 1e9;

/** Convert the priced request's billable USD cost into whole credits. */
export function creditsForPricedUsd(
  usd: number,
  usdPerCredit = CREDIT_USD_PER_UNIT,
  minimumCredits = CREDIT_MINIMUM_PER_REQUEST,
  roundingScale = CREDIT_ROUNDING_SCALE,
): number {
  if (!Number.isFinite(usd) || usd <= 0) return minimumCredits;
  const exact = Math.round((usd / usdPerCredit) * roundingScale) / roundingScale;
  return Math.max(Math.ceil(exact), minimumCredits);
}
