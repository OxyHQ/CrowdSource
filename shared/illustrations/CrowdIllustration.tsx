import { IllustrationSlot, lazyIllustration } from './ThemedIllustration';

const pictures = {
  assignments: lazyIllustration(() => import('./assignments.svg.json')),
  evidence: lazyIllustration(() => import('./evidence.svg.json')),
  history: lazyIllustration(() => import('./history.svg.json')),
  training: lazyIllustration(() => import('./training.svg.json')),
  analytics: lazyIllustration(() => import('./analytics.svg.json')),
  delivery: lazyIllustration(() => import('./delivery.svg.json')),
};

export type CrowdIllustrationName = keyof typeof pictures;

export function CrowdIllustration({
  name,
  size = 120,
}: {
  name: CrowdIllustrationName;
  size?: number;
}) {
  return <IllustrationSlot art={pictures[name]} size={size} />;
}
