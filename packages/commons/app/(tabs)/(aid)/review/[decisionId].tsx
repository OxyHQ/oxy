import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Button } from '@oxy.so/bloom/button';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import { Textarea } from '@oxy.so/bloom/textarea';
import { Text } from '@oxy.so/bloom/typography';
import { AID_ACTIVITY_MAX, AID_ACTIVITY_TEXT_MAX_LENGTH } from '@oxy.so/contracts';
import { getErrorStatus } from '@oxy.so/core';
import {
  KeyboardAwareScrollViewWrapper,
  SCREEN_PADDING,
  Section,
  StackHeader,
} from '@/components/ui';
import { useRequestAidReview } from '@/hooks/aid/useAidReview';
import { useColors } from '@/hooks/useColors';
import { reviewErrorKey } from '@/lib/aid/review-errors';
import { useTranslation } from '@/lib/i18n';

/** What the consent says, in the order it is read. */
const CONSENT_POINTS = ['jury', 'sees', 'never', 'deleted', 'person'] as const;

/** Consent to a jury review of a denial, and choose what activity it sees. */
export default function RequestAidReviewScreen() {
  const router = useRouter();
  const colors = useColors();
  const { t } = useTranslation();
  const { decisionId } = useLocalSearchParams<{ decisionId: string }>();
  const [activity, setActivity] = useState<string[]>([]);
  const [accepted, setAccepted] = useState(false);
  const request = useRequestAidReview(decisionId);

  const submit = () => {
    request.mutate(activity.map((entry) => entry.trim()).filter(Boolean), {
      onSuccess: () => router.back(),
      // Saved but not delivered: the decision screen shows it waiting.
      onError: (error) => {
        if (getErrorStatus(error) === 503) router.back();
      },
    });
  };

  return (
    <KeyboardAwareScrollViewWrapper
      reserveTopInset
      reserveTabBarFootprint
      contentContainerStyle={{ padding: SCREEN_PADDING }}
    >
      <View className="gap-space-24">
        <StackHeader
          title={t('aid.review.consentTitle')}
          onBack={() => router.back()}
          backAccessibilityLabel={t('common.back')}
        />

        <View className="gap-space-12">
          {CONSENT_POINTS.map((point) => (
            <Text key={point} style={{ color: colors.text }}>
              {t(`aid.review.consent.${point}`)}
            </Text>
          ))}
        </View>

        <Section title={t('aid.review.activityTitle')} subtitle={t('aid.review.activityHint')}>
          {activity.map((entry, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: entries have no identity but their place
            <View key={index} className="items-start gap-space-8">
              <Textarea
                label={t('aid.review.activityLabel', { number: index + 1 })}
                rows={3}
                maxLength={AID_ACTIVITY_TEXT_MAX_LENGTH}
                value={entry}
                onChangeText={(value: string) =>
                  setActivity((current) => current.map((item, i) => (i === index ? value : item)))
                }
                disabled={request.isPending}
              />
              <Button
                appearance="plain"
                tone="neutral"
                accessibilityLabel={t('aid.review.removeActivityLabel', { number: index + 1 })}
                onPress={() => setActivity((current) => current.filter((_, i) => i !== index))}
              >
                {t('common.remove')}
              </Button>
            </View>
          ))}
          {activity.length < AID_ACTIVITY_MAX ? (
            <Button
              appearance="outline"
              tone="neutral"
              testID="aid-add-activity"
              onPress={() => setActivity((current) => [...current, ''])}
            >
              {t('aid.review.addActivity')}
            </Button>
          ) : null}
        </Section>

        <Checkbox
          checked={accepted}
          onCheckedChange={setAccepted}
          disabled={request.isPending}
          label={t('aid.review.accept')}
          accessibilityLabel={t('aid.review.accept')}
        />
        <Button
          appearance="solid"
          tone="accent"
          testID="aid-submit-review"
          disabled={!accepted}
          loading={request.isPending}
          onPress={submit}
        >
          {t('aid.review.submit')}
        </Button>
        {request.error ? (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.error }}>
            {t(reviewErrorKey(request.error))}
          </Text>
        ) : null}
      </View>
    </KeyboardAwareScrollViewWrapper>
  );
}
