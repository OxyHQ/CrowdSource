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
}

export function EmptyState({ art = 'history', title, description, action }: EmptyStateProps) {
  return (
    <BloomEmptyState
      variant="compact"
      illustration={<CrowdIllustration name={art} size={76} />}
      title={title}
      description={description}
      footer={action}
    />
  );
}
