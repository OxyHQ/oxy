import React from 'react';
import { Badge } from '@oxy.so/bloom/badge';
import type { AidOutcome } from '@oxy.so/contracts';
import { useTranslation } from '@/lib/i18n';

/** Granted or denied, said in words as well as colour. */
export function OutcomeBadge({ outcome }: { outcome: AidOutcome }) {
  const { t } = useTranslation();
  return (
    <Badge
      appearance="subtle"
      tone={outcome === 'granted' ? 'success' : 'danger'}
      size="label-small"
      content={t(`aid.outcome.${outcome}`)}
    />
  );
}
