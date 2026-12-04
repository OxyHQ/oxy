import { View } from 'react-native';
import { H4, Text } from '@oxy.so/bloom/typography';
import type { AidDecision, AidJuryDecision } from '@oxy.so/contracts';
import { useColors } from '@/hooks/useColors';
import { formatAidDate } from '@/lib/aid/format';
import { useTranslation } from '@/lib/i18n';

/** One jury's answer and its statement of reasons, rule by rule. */
export function JuryStatement({
  jury,
  rules,
}: {
  jury: AidJuryDecision;
  rules: AidDecision['rules'];
}) {
  const colors = useColors();
  const { t, locale } = useTranslation();
  const ruleText = (ruleId: string) => rules.find((rule) => rule.id === ruleId)?.text ?? ruleId;

  return (
    <View className="gap-space-8">
      <H4>{t(jury.round > 1 ? 'aid.review.appealJury' : 'aid.review.firstJury')}</H4>
      <Text style={{ color: colors.text }}>{t(`aid.review.outcome.${jury.outcome}`)}</Text>
      <Text style={{ color: colors.textSecondary }}>
        {jury.outcome === 'inconclusive'
          ? t('aid.review.noMajority', { panel: jury.panelSize })
          : t('aid.review.votes', { votes: jury.agreeingVotes, panel: jury.panelSize })}
      </Text>
      <Text style={{ color: colors.textSecondary }}>
        {t('aid.decidedOn', { date: formatAidDate(jury.decidedAt, locale) })}
      </Text>
      {jury.criteria.map((criterion) => (
        <View key={criterion.ruleId} className="gap-space-4">
          <Text selectable style={{ color: colors.text }}>
            {ruleText(criterion.ruleId)}
          </Text>
          <Text style={{ color: colors.textSecondary }}>
            {t(`aid.review.finding.${criterion.finding}`)}
          </Text>
        </View>
      ))}
    </View>
  );
}
