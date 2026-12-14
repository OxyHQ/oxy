import { ETHOS_CATEGORIES } from '@oxy.so/contracts';
import { EN_ETHOS_CATEGORY_LABELS, ethosCategoryLabel } from '../ethosCategoryLabels';

const SHIPPED_LOCALES = [
  'en-US',
  'es-ES',
  'ca-ES',
  'fr-FR',
  'de-DE',
  'it-IT',
  'pt-PT',
  'ja-JP',
  'ko-KR',
  'zh-CN',
  'ar-SA',
  'bn-BD',
  'hi-IN',
  'id-ID',
  'ru-RU',
  'tr-TR',
] as const;
const REGION_VARIANT = 'es-MX';
const UNSHIPPED_LOCALE = 'nl-NL';

describe('ethosCategoryLabel', () => {
  it('covers the whole vocabulary', () => {
    expect(ETHOS_CATEGORIES.length).toBeGreaterThanOrEqual(7);
    expect(Object.keys(EN_ETHOS_CATEGORY_LABELS)).toHaveLength(ETHOS_CATEGORIES.length);
  });

  it.each([...SHIPPED_LOCALES, REGION_VARIANT, UNSHIPPED_LOCALE])(
    'names every category in %s — never a key, never a slug, never empty',
    (locale) => {
      for (const id of ETHOS_CATEGORIES) {
        const label = ethosCategoryLabel(locale, id);
        expect(label).not.toBe('');
        expect(label).not.toBe(`trust.rules.categories.${id}`);
      }
    },
  );

  it('falls back to English for a language with no category translations', () => {
    expect(ethosCategoryLabel('de-DE', 'physical')).toBe(EN_ETHOS_CATEGORY_LABELS.physical);
  });

  it('resolves a region variant through its base language', () => {
    expect(ethosCategoryLabel('es-MX', 'content')).toBe(ethosCategoryLabel('es-ES', 'content'));
    expect(ethosCategoryLabel('es-MX', 'content')).not.toBe(EN_ETHOS_CATEGORY_LABELS.content);
  });
});
