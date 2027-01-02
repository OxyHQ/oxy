/**
 * The FairCoin-indexed display rates (`@oxy.so/bloom-data`): read-only
 * estimates for a price shown in another currency than it is charged in. Its
 * own module so only a price display loads the rates reader.
 */
import { entity, source } from '@oxy.so/bloom-data';
import type { OxyServices } from '@oxy.so/core';
import { type DisplayRates, readDisplayRates } from '@peable.to/sdk/display';

/** The keys of the display rates: the FairCoin price alone, and with the ECB quote EUR needs. */
const DISPLAY_RATES = 'faircoin-indexed-price';
const DISPLAY_RATES_WITH_EUR = 'faircoin-indexed-price+ecb-eur';

export const DisplayRatesOf = entity<DisplayRates & { readonly id: string }>('oxy.display-rates', {
  id: (rates) => rates.id,
});

/**
 * Never retried and never kept unobserved (an old estimate is worse than
 * none); read again when 30 s old. Takes the client like every SDK source,
 * though the rates come from FairCoin, not Oxy.
 *
 * `includeEur` is asked only for a price shown in euros: the SDK reads the ECB's USD/EUR quote
 * only then, and without it EUR can never be converted (`eurReference` stays null), so every
 * euro price read "unavailable". It is its own key, so a euro view never reads a record that has
 * no quote and a dollar view never waits on the ECB.
 */
export const displayRates = source(DisplayRatesOf, {
  stale: 30_000,
  gcTime: 0,
  retry: 0,
  key: (_oxy: OxyServices, includeEur = false) =>
    includeEur ? DISPLAY_RATES_WITH_EUR : DISPLAY_RATES,
  load: async ({ signal }, _oxy, includeEur = false) => {
    let rates = await readDisplayRates({ signal, includeEur });
    // The ECB answers the first request of a page slowly (a cold connection is over the SDK's
    // 2.5 s bound) and the next in a fraction of a second, so a euro view that came back without
    // the quote reads once more now rather than showing "unavailable" until the next minute.
    if (includeEur && !rates.eurReference) rates = await readDisplayRates({ signal, includeEur });
    return { ...rates, id: includeEur ? DISPLAY_RATES_WITH_EUR : DISPLAY_RATES };
  },
});
