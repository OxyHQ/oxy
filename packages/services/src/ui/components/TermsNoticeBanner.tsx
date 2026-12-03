/**
 * The advance notice of a Terms & Privacy Policy change, shown until the person
 * closes it or the change takes effect. Draws nothing otherwise, so an app
 * mounts it once, inside `OxyProvider`, where it wants the notice to appear.
 */
import type React from 'react';
import {
  Linking,
  Text as RNText,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { useI18n } from '../hooks/useI18n';
import { useTermsNotice } from '../hooks/queries/useTermsNotice';

export interface TermsNoticeBannerProps {
  /** Placement in the app's layout: margins, width, position. */
  style?: StyleProp<ViewStyle>;
}

/** The day the change takes effect, written for `locale`. Same day as in the email (UTC). */
export function formatTermsEffectiveDate(effectiveAt: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(effectiveAt));
}

export const TermsNoticeBanner: React.FC<TermsNoticeBannerProps> = ({ style }) => {
  const theme = useTheme();
  const { t, locale } = useI18n();
  const { notice, visible, dismiss } = useTermsNotice();

  if (!notice || !visible) return null;

  const link = { color: theme.colors.text, textDecorationLine: 'underline' as const };
  const open = (url: string) => () => void Linking.openURL(url);

  return (
    <View
      role="status"
      testID="oxy-terms-notice"
      style={[
        styles.banner,
        { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
        style,
      ]}
    >
      <View style={styles.body}>
        <Text style={[styles.text, { color: theme.colors.text }]}>
          {t('termsNotice.message', {
            date: formatTermsEffectiveDate(notice.effectiveAt, locale),
          })}
        </Text>
        <Text style={[styles.text, { color: theme.colors.textSecondary }]}>
          <RNText accessibilityRole="link" style={link} onPress={open(notice.termsUrl)}>
            {t('termsNotice.terms')}
          </RNText>
          {'  ·  '}
          <RNText accessibilityRole="link" style={link} onPress={open(notice.privacyUrl)}>
            {t('termsNotice.privacy')}
          </RNText>
        </Text>
      </View>
      <Button
        appearance="plain"
        tone="neutral"
        size="sm"
        iconOnly
        leadingIcon={RiCloseLine}
        accessibilityLabel={t('termsNotice.dismiss')}
        testID="oxy-terms-notice-dismiss"
        onPress={() => void dismiss()}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 16,
    borderWidth: 1,
    borderRadius: 16,
  },
  body: { flex: 1, minWidth: 0, gap: 4 },
  text: { fontSize: 14, lineHeight: 20 },
});
