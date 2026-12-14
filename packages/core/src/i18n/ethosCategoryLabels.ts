import type { EthosCategory } from '@oxy.so/contracts';
import enUS from './locales/en-US';
import { translate } from './index';

/**
 * Every ethos rule category's English name, keyed by its stable id.
 *
 * Totality is over `ETHOS_CATEGORIES` from `@oxy.so/contracts` so a new
 * category added server-side without an English label is a build error, not a
 * Trust Rules section title that paints `trust.rules.categories.<id>`.
 */
export const EN_ETHOS_CATEGORY_LABELS: Record<EthosCategory, string> = enUS.trust.rules.categories;

export function ethosCategoryLabel(locale: string | undefined, id: EthosCategory): string {
  return translate(locale, `trust.rules.categories.${id}`);
}

/** @deprecated Use `ethosCategoryLabel`. */
export const reputationCategoryLabel: typeof ethosCategoryLabel = ethosCategoryLabel;
