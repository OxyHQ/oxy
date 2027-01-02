/**
 * The FairCoin-indexed display rates (`@oxy.so/bloom-data`): read-only
 * estimates for a price shown in another currency than it is charged in. Its
 * own module so only a price display loads the rates reader.
 */
import { entity, source } from '@oxy.so/bloom-data';
import type { OxyServices } from '@oxy.so/core';
import { type DisplayRates, readDisplayRates } from '@peable.to/sdk/display';

/** The keys of the display rates: the FairCoin price alone, and with the euro reference. */
const DISPLAY_RATES = 'faircoin-indexed-price';
const DISPLAY_RATES_WITH_EUR = 'faircoin-indexed-price+eur';

export const DisplayRatesOf = entity<DisplayRates & { readonly id: string }>('oxy.display-rates', {
  id: (rates) => rates.id,
});

/** The ECB's USD/EUR reference as Oxy's API serves it (`GET /billing/usd-eur-reference`). */
type EurReference = NonNullable<DisplayRates['eurReference']>;

/**
 * Never retried and never kept unobserved (an old estimate is worse than
 * none); read again when 30 s old. Takes the client like every SDK source,
 * though the FairCoin price comes from FairCoin, not Oxy.
 *
 * A price in euros also needs the ECB's USD/EUR reference. The SDK would fetch it from the ECB in the
 * browser, a cross-origin request whose cold first answer is slower than a page waits and which a
 * reload aborts (`net::ERR_ABORTED`), so euro prices read "unavailable". Oxy's API reads it on the
 * server and serves it from Oxy's own origin; the SDK is asked for the FairCoin price alone and the
 * reference is put in its place. It is its own record key, so a dollar or FAIR view never waits on it,
 * and a reference Oxy cannot serve leaves the euro price unavailable, never guessed.
 */
export const displayRates = source(DisplayRatesOf, {
  stale: 30_000,
  gcTime: 0,
  retry: 0,
  key: (_oxy: OxyServices, includeEur: boolean) =>
    includeEur ? DISPLAY_RATES_WITH_EUR : DISPLAY_RATES,
  load: async ({ signal }, oxy, includeEur) => {
    const [rates, eurReference] = await Promise.all([
      readDisplayRates({ signal }),
      includeEur
        ? oxy
            .request<EurReference>('GET', '/billing/usd-eur-reference', undefined, {
              cache: false,
              retry: false,
              signal,
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    return {
      ...rates,
      eurReference: eurReference ?? rates.eurReference ?? null,
      id: includeEur ? DISPLAY_RATES_WITH_EUR : DISPLAY_RATES,
    };
  },
});
