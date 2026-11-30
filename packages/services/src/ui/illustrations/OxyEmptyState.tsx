import { EmptyState, type EmptyStateProps } from '@oxy.so/bloom/empty-state';
import { IllustrationSlot, lazyIllustration } from './ThemedIllustration';

const pictures = {
  library: lazyIllustration(() => import('./library.svg.json')),
  people: lazyIllustration(() => import('./people.svg.json')),
  security: lazyIllustration(() => import('./security.svg.json')),
  family: lazyIllustration(() => import('./family.svg.json')),
  sessions: lazyIllustration(() => import('./sessions.svg.json')),
  connected: lazyIllustration(() => import('./connected-apps.svg.json')),
};

export type OxyIllustrationName = keyof typeof pictures;

export interface OxyEmptyStateProps extends Omit<EmptyStateProps, 'illustration'> {
  art?: OxyIllustrationName;
}

export function OxyEmptyState({ art = 'library', variant, ...props }: OxyEmptyStateProps) {
  return (
    <EmptyState
      {...props}
      variant={variant}
      illustration={
        <IllustrationSlot art={pictures[art]} size={variant === 'compact' ? 76 : 120} />
      }
    />
  );
}
