import { OxyEmptyState, type OxyIllustrationName } from '@oxy.so/services/ui/empty-state';
import { AccountCard } from '@/components/ui/account-card';

interface EmptyStateCardProps {
  art?: OxyIllustrationName;
  title: string;
  subtitle: string;
}

export function EmptyStateCard({ art = 'security', title, subtitle }: EmptyStateCardProps) {
  return (
    <AccountCard>
      <OxyEmptyState art={art} variant="compact" title={title} description={subtitle} />
    </AccountCard>
  );
}
