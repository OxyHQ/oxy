/**
 * Country picker for the personal-plan checkout flow.
 *
 * Full ISO 3166-1 alpha-2 list (249 codes) with
 * `Intl.DisplayNames` for localized labels.  The default is derived from
 * the device/browser locale (second segment of `en-US` → `US`); if valid
 * it is auto-selected, otherwise the user must pick before the buy button
 * is enabled.  JE, GG, IM are included (only GB is blocked server-side).
 *
 * Uses Bloom primitives (View, Text) and the package theme; no colour
 * literals.  A simple scrollable list is rendered.
 */

import { useState, useCallback, useMemo } from 'react';
import { View, Pressable } from 'react-native';
import { Text, useTheme } from '@oxy.so/bloom';
import { ALL_COUNTRY_CODES, deriveDefaultCountry } from './countryList';

/** @deprecated import from `./countryList` instead — kept for existing callers. */
export { deriveDefaultCountry };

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
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const displayNames = useMemo(() => new Intl.DisplayNames([locale], { type: 'region' }), [locale]);

  const onSelect = useCallback(
    (code: string) => {
      onChange(code);
      setOpen(false);
    },
    [onChange],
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
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          overflow: 'hidden',
        }}
      >
        {/* Selected value row */}
        <Pressable
          onPress={() => setOpen((o) => !o)}
          style={{
            paddingVertical: 10,
            paddingHorizontal: 12,
          }}
        >
          <Text
            style={{
              fontSize: 14,
              color: theme.colors.text,
            }}
          >
            {displayNames.of(value)?.replace(/^The /, '') || value}
          </Text>
        </Pressable>

        {/* Dropdown list */}
        {open && (
          <View
            style={{
              maxHeight: 200,
              overflow: 'scroll',
              borderTopWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            {ALL_COUNTRY_CODES.map((code) => {
              const selected = code === value;
              const label = displayNames.of(code)?.replace(/^The /, '');
              return (
                <Pressable
                  key={code}
                  onPress={() => onSelect(code)}
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    backgroundColor: selected ? theme.colors.primaryWithTint : undefined,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      color: selected ? theme.colors.primary : theme.colors.text,
                    }}
                  >
                    {label || code}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}
