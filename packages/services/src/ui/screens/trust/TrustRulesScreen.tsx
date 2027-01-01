import { OxyEmptyState } from '../../illustrations/OxyEmptyState';
import type React from 'react';
import { useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '@oxy.so/bloom/typography';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { Chip } from '@oxy.so/bloom/chip';
import { useTheme } from '@oxy.so/bloom/theme';
import { reputationCategoryLabel } from '@oxy.so/core';
import type { ReputationRule, ReputationCategory } from '@oxy.so/contracts';
import type { BaseScreenProps } from '../../types/navigation';
import { useSurfaceHeader } from '../../hooks/useSurfaceHeader';
import { useI18n } from '../../hooks/useI18n';
import { useOxy } from '../../context/oxyRuntimeContext';
import { useAnswer } from '../../data/answer';
import { reputationRules } from '../../data/trust';
import { createTokenStyles } from '@oxy.so/bloom/theme';

/** Stable display order for rule category sections. */
const CATEGORY_ORDER: ReputationCategory[] = [
  'content',
  'social',
  'trust',
  'moderation',
  'physical',
  'penalty',
  'other',
];

const TrustRulesScreen: React.FC<BaseScreenProps> = () => {
  const styles = useStyles();
  const { oxyServices } = useOxy();
  const { t, locale } = useI18n();

  useSurfaceHeader({
    title: t('trust.rules.title') || 'Trust Rules',
    subtitle: t('trust.rules.subtitle') || 'How to earn reputation',
  });
  const _bloomTheme = useTheme();

  const rulesQuery = useAnswer(reputationRules, oxyServices);
  const held = rulesQuery.value;
  const rules: readonly ReputationRule[] = Array.isArray(held) ? held : [];
  const isLoading = rulesQuery.isLoading;
  const error = rulesQuery.error
    ? (rulesQuery.error instanceof Error ? rulesQuery.error.message : null) ||
      'Failed to load rules'
    : null;

  // Group rules by category, preserving a stable section order. Categories
  // with no rules are dropped; unknown categories fall back to "other".
  const groupedRules = useMemo(() => {
    const buckets = new Map<ReputationCategory, ReputationRule[]>();
    for (const rule of rules) {
      const category: ReputationCategory = CATEGORY_ORDER.includes(rule.category)
        ? rule.category
        : 'other';
      const bucket = buckets.get(category);
      if (bucket) {
        bucket.push(rule);
      } else {
        buckets.set(category, [rule]);
      }
    }
    return CATEGORY_ORDER.filter((category) => buckets.has(category)).map((category) => ({
      category,
      items: buckets.get(category) ?? [],
    }));
  }, [rules]);

  return (
    <>
      {isLoading ? null : error ? (
        <Text style={styles.mutedText}>{error}</Text>
      ) : rules.length === 0 ? (
        <OxyEmptyState
          art="security"
          variant="compact"
          title={t('trust.rules.empty') || 'No rules found.'}
        />
      ) : (
        <View style={styles.section}>
          {groupedRules.map(({ category, items }) => (
            <GroupedSection key={category} title={reputationCategoryLabel(locale, category)}>
              {items.map((rule) => (
                <GroupedSectionItem
                  key={rule.actionType}
                  title={rule.description}
                  showChevron={false}
                  rightElement={
                    <Chip
                      variant="subtle"
                      size="sm"
                      color={rule.points > 0 ? 'success' : rule.points < 0 ? 'error' : 'default'}
                    >
                      {rule.points > 0 ? `+${rule.points}` : `${rule.points}`}
                    </Chip>
                  }
                  accessibilityLabel={`${rule.description}, ${rule.points > 0 ? '+' : ''}${rule.points} ${t('trust.center.balance') || 'reputation points'}`}
                />
              ))}
            </GroupedSection>
          ))}
        </View>
      )}
    </>
  );
};

export default TrustRulesScreen;

const useStyles = createTokenStyles((t) => ({
  mutedText: {
    paddingHorizontal: 20,
    paddingTop: 40,
    textAlign: 'center',
    fontSize: 16,
    color: t.mutedForeground,
    lineHeight: 24,
  },
  section: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
}));
