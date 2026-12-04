import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Button } from '@oxy.so/bloom/button';
import { EmptyState } from '@oxy.so/bloom/empty-state';
import { H4, Text } from '@oxy.so/bloom/typography';
import { Icons } from '@/constants/icons';
import {
  Screen,
  StackHeader,
  Section,
  SessionGate,
  LoadingState,
  STATE_MIN_HEIGHT,
} from '@/components/ui';
import { OutcomeBadge } from '@/components/aid/OutcomeBadge';
import { ReviewSection } from '@/components/aid/ReviewSection';
import { useAidDecisions } from '@/hooks/aid/useAidDecisions';
import { useColors } from '@/hooks/useColors';
import { formatAidDate } from '@/lib/aid/format';
import { useTranslation } from '@/lib/i18n';
import type { AidDecision } from '@oxy.so/contracts';

/** One aid decision: the outcome, the reason in plain words and the rules applied. */
export default function AidDecisionScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const { decisionId } = useLocalSearchParams<{ decisionId: string }>();
  const { data, isPending, isError, refetch } = useAidDecisions();
  const decision = data?.find((candidate) => candidate.id === decisionId);

  const renderBody = () => {
    if (isPending) {
      return <LoadingState description={t('aid.loading')} />;
    }
    if (isError) {
      return (
        <EmptyState
          icon={Icons.alert}
          title={t('aid.error.title')}
          description={t('aid.error.body')}
          action={{ label: t('common.retry'), onPress: () => void refetch() }}
          minHeight={STATE_MIN_HEIGHT}
        />
      );
    }
    if (!decision) {
      return (
        <EmptyState
          icon={Icons.aid}
          title={t('aid.notFound.title')}
          description={t('aid.notFound.body')}
          minHeight={STATE_MIN_HEIGHT}
        />
      );
    }
    return <DecisionDetail decision={decision} />;
  };

  return (
    <Screen gap={24}>
      <StackHeader
        title={decision?.program.name ?? t('aid.decisionTitle')}
        onBack={() => router.back()}
        backAccessibilityLabel={t('common.back')}
      />
      <SessionGate>{renderBody()}</SessionGate>
    </Screen>
  );
}

function DecisionDetail({ decision }: { decision: AidDecision }) {
  const router = useRouter();
  const colors = useColors();
  const { t, locale } = useTranslation();
  const replacement = decision.supersededByDecisionId;

  return (
    <View className="gap-space-24">
      <View className="items-start gap-space-8">
        <OutcomeBadge outcome={decision.outcome} />
        <Text style={{ color: colors.textSecondary }}>
          {t('aid.decidedOn', { date: formatAidDate(decision.decidedAt, locale) })}
        </Text>
        {decision.signedByStaff ? (
          <Text style={{ color: colors.textSecondary }}>{t('aid.signedByStaff')}</Text>
        ) : null}
      </View>

      {replacement ? (
        <View className="items-start gap-space-8">
          <Text style={{ color: colors.text }}>{t('aid.replaced')}</Text>
          <Button
            appearance="outline"
            tone="neutral"
            onPress={() => router.setParams({ decisionId: replacement })}
          >
            {t('aid.seeNewDecision')}
          </Button>
        </View>
      ) : null}

      <Section title={t(`aid.reasonTitle.${decision.outcome}`)}>
        <Text selectable style={{ color: colors.text }}>
          {decision.reason}
        </Text>
      </Section>

      <Section
        title={t('aid.rulesTitle')}
        subtitle={t('aid.rulesVersion', { version: decision.criteriaVersion })}
      >
        <View className="gap-space-12">
          {decision.rules.map((rule, index) => (
            <View key={rule.id} className="flex-row gap-space-8">
              <H4>{`${index + 1}.`}</H4>
              <Text selectable className="flex-1" style={{ color: colors.text }}>
                {rule.text}
              </Text>
            </View>
          ))}
        </View>
      </Section>

      {decision.outcome === 'denied' ? <ReviewSection decision={decision} /> : null}
    </View>
  );
}
