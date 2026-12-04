import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@oxy.so/bloom/button';
import { Textarea } from '@oxy.so/bloom/textarea';
import { Text } from '@oxy.so/bloom/typography';
import { AID_APPEAL_TEXT_MAX_LENGTH, type AidDecision, type AidReview } from '@oxy.so/contracts';
import { Section } from '@/components/ui';
import { JuryStatement } from '@/components/aid/JuryStatement';
import { useAidReview, useAppealAidReview, useRequestAidReview } from '@/hooks/aid/useAidReview';
import { useColors } from '@/hooks/useColors';
import { formatAidDate } from '@/lib/aid/format';
import { reviewErrorKey } from '@/lib/aid/review-errors';
import { useTranslation } from '@/lib/i18n';

/** The jury review of a denial: ask for it, follow it, read its reasons, appeal. */
export function ReviewSection({ decision }: { decision: AidDecision }) {
  const router = useRouter();
  const colors = useColors();
  const { t } = useTranslation();
  const { data: review, isPending, isError, refetch } = useAidReview(decision.id);

  const body = () => {
    if (isPending) {
      return <Text style={{ color: colors.textSecondary }}>{t('aid.review.loading')}</Text>;
    }
    if (isError) {
      return (
        <View className="items-start gap-space-8">
          <Text style={{ color: colors.text }}>{t('aid.review.loadError')}</Text>
          <Button appearance="outline" tone="neutral" onPress={() => void refetch()}>
            {t('common.retry')}
          </Button>
        </View>
      );
    }
    if (review) {
      return <ReviewProgress decision={decision} review={review} />;
    }
    if (decision.supersededByDecisionId) {
      return null;
    }
    return (
      <View className="items-start gap-space-12">
        <Text style={{ color: colors.text }}>{t('aid.review.offer')}</Text>
        <Button
          appearance="solid"
          tone="accent"
          testID="aid-request-review"
          onPress={() =>
            router.push({
              pathname: '/(tabs)/(aid)/review/[decisionId]',
              params: { decisionId: decision.id },
            })
          }
        >
          {t('aid.review.request')}
        </Button>
      </View>
    );
  };

  // A replaced denial nobody asked to review has nothing to say here.
  if (!review && !isPending && !isError && decision.supersededByDecisionId) {
    return null;
  }

  return <Section title={t('aid.review.title')}>{body()}</Section>;
}

function ReviewProgress({ decision, review }: { decision: AidDecision; review: AidReview }) {
  const colors = useColors();
  const { t, locale } = useTranslation();
  const resend = useRequestAidReview(decision.id);
  const latest = review.jury.at(-1);
  const overturned = review.status === 'decided' && latest?.outcome === 'denial_overturned';

  return (
    <View className="gap-space-16">
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>
        {review.status === 'in_review' && review.round > 1
          ? t('aid.review.status.appealInReview')
          : t(`aid.review.status.${review.status}`)}
      </Text>

      {review.status === 'sending' ? (
        <View className="items-start gap-space-8">
          <Button
            appearance="outline"
            tone="neutral"
            loading={resend.isPending}
            onPress={() => resend.mutate(review.activity ?? [])}
          >
            {t('aid.review.sendNow')}
          </Button>
          {resend.error ? (
            <Text style={{ color: colors.error }}>{t(reviewErrorKey(resend.error))}</Text>
          ) : null}
        </View>
      ) : null}

      {review.jury.map((jury) => (
        <JuryStatement key={jury.round} jury={jury} rules={decision.rules} />
      ))}

      {overturned && !decision.supersededByDecisionId ? (
        <Text style={{ color: colors.text }}>{t('aid.review.overturnedNext')}</Text>
      ) : null}

      {review.appealableUntil && !overturned && !decision.supersededByDecisionId ? (
        <AppealForm
          decisionId={decision.id}
          until={formatAidDate(review.appealableUntil, locale)}
        />
      ) : null}

      {review.activity && review.activity.length > 0 ? (
        <View className="gap-space-4">
          <Text style={{ color: colors.textSecondary }}>{t('aid.review.youIncluded')}</Text>
          {review.activity.map((entry, index) => (
            <Text key={`${index}-${entry}`} selectable style={{ color: colors.text }}>
              {entry}
            </Text>
          ))}
        </View>
      ) : null}

      {review.dataDeletedAt ? (
        <Text style={{ color: colors.textSecondary }}>
          {t('aid.review.dataDeleted', { date: formatAidDate(review.dataDeletedAt, locale) })}
        </Text>
      ) : null}
    </View>
  );
}

function AppealForm({ decisionId, until }: { decisionId: string; until: string }) {
  const colors = useColors();
  const { t } = useTranslation();
  const [statement, setStatement] = useState('');
  const appeal = useAppealAidReview(decisionId);

  return (
    <View className="gap-space-8">
      <Text style={{ color: colors.text }}>{t('aid.review.appealOffer', { date: until })}</Text>
      <Textarea
        label={t('aid.review.appealStatement')}
        rows={4}
        maxLength={AID_APPEAL_TEXT_MAX_LENGTH}
        value={statement}
        onChangeText={setStatement}
        disabled={appeal.isPending}
      />
      <Button
        appearance="solid"
        tone="accent"
        testID="aid-appeal"
        loading={appeal.isPending}
        onPress={() => appeal.mutate(statement.trim())}
      >
        {t('aid.review.appeal')}
      </Button>
      {appeal.error ? (
        <Text style={{ color: colors.error }}>{t(reviewErrorKey(appeal.error))}</Text>
      ) : null}
    </View>
  );
}
