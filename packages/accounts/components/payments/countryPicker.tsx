/**
 * Country picker for the personal-plan checkout flow.
 *
 * Curated list of common billing countries with `Intl.DisplayNames` for
 * localized labels.  The default is derived from the device/browser locale
 * (second segment of `en-US` → `US`); if valid it is auto-selected, otherwise
 * the user must pick before the buy button is enabled.  JE, GG, IM are
 * included (only GB is blocked server-side).
 */

import { useMemo } from 'react';
import { Text, Pressable, View } from 'react-native';

/** Common billing countries (deduplicated). */
const COUNTRIES = [
  'US', 'GB', 'IE', 'FR', 'DE', 'ES', 'IT', 'PT', 'NL', 'BE',
  'AT', 'CH', 'DK', 'SE', 'NO', 'FI', 'PL', 'CZ', 'HU', 'RO',
  'JP', 'AU', 'NZ', 'CA', 'MX', 'BR', 'AE', 'ZA', 'IN', 'SG',
  'IL', 'IS', 'JE', 'GG', 'IM', 'UA', 'TR',
];

/** Derive a default country code from the locale (e.g. `en-US` → `US`). */
export function deriveDefaultCountry(locale: string | null | undefined): string | null {
  if (!locale) return null;
  const parts = locale.split('-');
  if (parts.length >= 2) {
    const code = parts[1].toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) return code;
  }
  return null;
}

export function CountryPicker({
  value,
  onChange,
  locale,
  t,
  style,
}: {
  value: string;
  onChange: (code: string) => void;
  locale: string;
  t: (key: string, vars?: Record<string, string>) => string;
  style?: { [key: string]: unknown };
}) {
  const displayNames = useMemo(
    () => new Intl.DisplayNames([locale], { type: 'region' }),
    [locale],
  );

  return (
    <View style={style}>
      <Text
        style={{
          fontSize: 14,
          fontWeight: 600,
          marginBottom: 6,
        }}
      >
        {t('payments.one.billingCountry')}
      </Text>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
        }}
      >
        {COUNTRIES.map((code) => {
          const selected = code === value;
          const label = displayNames
            .of(code)
            ?.replace(/^The /, '')
            .replace(/\bUnited States\b/g, 'US');
          return (
            <Pressable
              key={code}
              onPress={() => onChange(code)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: selected ? '#007aff' : '#d1d1d6',
                backgroundColor: selected ? '#007aff' : 'transparent',
              }}
            >
              <Text
                style={{
                  color: selected ? '#fff' : '#000',
                  fontSize: 13,
                  fontWeight: selected ? 600 : 400,
                }}
              >
                {label || code}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
