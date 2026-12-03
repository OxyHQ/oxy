import React, { useCallback } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { EmptyState } from '@oxy.so/bloom/empty-state';
import { Text } from '@oxy.so/bloom/typography';
import { Icons } from '@/constants/icons';
import {
  Screen,
  GroupedList,
  ListRow,
  SessionGate,
  LoadingState,
  StackHeader,
  STATE_MIN_HEIGHT,
} from '@/components/ui';
import { OutcomeBadge } from '@/components/aid/OutcomeBadge';
import { useAidDecisions } from '@/hooks/aid/useAidDecisions';
import { useColors } from '@/hooks/useColors';
import { formatAidDate } from '@/lib/aid/format';
import { useTranslation } from '@/lib/i18n';

/** Aid — what Oxy's aid programs decided about this person. */
export default function AidScreen() {
  return (
    <Screen gap={24}>
      <AidHeader />
      <SessionGate>
        <AidDecisionList />
      </SessionGate>
    </Screen>
  );
}

function AidHeader() {
  const { t } = useTranslation();
  const colors = useColors();
  return (
    <View className="gap-space-8">
      <StackHeader title={t('aid.title')} subtitle={t('aid.subtitle')} />
      <Text style={{ color: colors.textSecondary }}>{t('aid.separateNote')}</Text>
    </View>
  );
}

function AidDecisionList() {
  const router = useRouter();
  const { t, locale } = useTranslation();
  const { data, isPending, isError, refetch } = useAidDecisions();

  const open = useCallback(
    (decisionId: string) =>
      router.push({ pathname: '/(tabs)/(aid)/[decisionId]', params: { decisionId } }),
    [router],
  );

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
  if (data.length === 0) {
    return (
      <EmptyState
        icon={Icons.aid}
        title={t('aid.empty.title')}
        description={t('aid.empty.body')}
        minHeight={STATE_MIN_HEIGHT}
      />
    );
  }
  return (
    <GroupedList>
      {data.map((decision) => (
        <ListRow
          key={decision.id}
          icon="aid"
          title={decision.program.name}
          subtitle={
            decision.supersededByDecisionId
              ? t('aid.replacedRow', { date: formatAidDate(decision.decidedAt, locale) })
              : formatAidDate(decision.decidedAt, locale)
          }
          onPress={() => open(decision.id)}
          showChevron
          trailing={<OutcomeBadge outcome={decision.outcome} />}
        />
      ))}
    </GroupedList>
  );
}
