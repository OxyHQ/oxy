/**
 * Country picker for the personal-plan checkout flow.
 *
 * Full ISO 3166-1 alpha-2 list (249 codes) with
 * `Intl.DisplayNames` for localized labels.  The default is derived from
 * the device/browser locale (second segment of `en-US` → `US`); if valid
 * it is auto-selected, otherwise the user must pick before the buy button
 * is enabled.  JE, GG, IM are included (only GB is blocked server-side).
 *
 * Uses Bloom primitives and the package theme; no colour literals.  A
 * ScrollView renders the 249-row list on all platforms.
 */

import { useState, useCallback, useMemo } from 'react';
import { View, Pressable, ScrollView, Text, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { ALL_COUNTRY_CODES } from './countryList';

export function CountryPicker({
  value,
  onChange,
  locale,
  t,
  style,
}: {
  value: string | null;
  onChange: (code: string) => void;
  locale: string;
  t: (key: string, vars?: Record<string, string>) => string;
  style?: StyleProp<ViewStyle>;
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

  /** Safe label: never call `.of()` on a non-code. */
  const labelFor = (code: string | null) => {
    if (!code) return null;
    return displayNames.of(code)?.replace(/^The /, '') || code;
  };

  return (
    <View style={style}>
      <Text
        style={{
          color: theme.colors.text,
          fontSize: 14,
          fontWeight: '600',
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
            {value
              ? (labelFor(value) ?? t('payments.one.selectCountry'))
              : t('payments.one.selectCountry')}
          </Text>
        </Pressable>

        {/* Dropdown list */}
        {open && (
          <ScrollView
            nestedScrollEnabled
            style={{
              maxHeight: 200,
              borderTopWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            {ALL_COUNTRY_CODES.map((code) => {
              const selected = code === value;
              return (
                <Pressable
                  key={code}
                  onPress={() => onSelect(code)}
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    backgroundColor: selected ? theme.colors.primarySubtle : undefined,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      color: selected ? theme.colors.primarySubtleForeground : theme.colors.text,
                    }}
                  >
                    {labelFor(code) || code}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
      </View>
    </View>
  );
}
