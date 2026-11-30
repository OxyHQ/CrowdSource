import { EmptyState as BloomEmptyState } from '@oxy.so/bloom/empty-state';
import type { ReactNode } from 'react';
import {
  CrowdIllustration,
  type CrowdIllustrationName,
} from '../../../shared/illustrations/CrowdIllustration';

interface EmptyStateProps {
  art?: CrowdIllustrationName;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}

export function EmptyState({
  art = 'history',
  title,
  description,
  action,
  compact,
}: EmptyStateProps) {
  return (
    <BloomEmptyState
      title={title}
      description={description}
      illustration={<CrowdIllustration name={art} size={compact ? 76 : 120} />}
      variant={compact ? 'compact' : 'comfortable'}
      footer={action}
    />
  );
}
