import { identityRejection } from '../reviewer/eligibility';
import type { ReviewerProfileDocument } from '../reviewer/reviewer.collection';
import { rereadJurorIdentity } from '../reviewer/reviewer.service';
import type { DrawRejection } from './draw.collection';
import type { PanelDrawOutcome, WeightedCandidate } from './weightedSampling';

/** The sample a draw picks from, with what put each candidate in or out. */
export interface DrawPool {
  readonly candidates: readonly WeightedCandidate[];
  readonly rejections: readonly DrawRejection[];
  readonly profiles: ReadonlyMap<string, ReviewerProfileDocument>;
}

export type ConfirmedDraw = Pick<DrawPool, 'candidates' | 'rejections'> & {
  readonly outcome: PanelDrawOutcome;
};

/**
 * Draws, and asks Oxy about everybody picked before any of them is seated.
 *
 * The stored answer that put them in the sample may be days old. Anybody Oxy now
 * refuses leaves the pool with the reason recorded, and the same seed draws again
 * over what is left, so the snapshot written afterwards still replays to the
 * panel that was seated. An unreachable Oxy throws: nobody is drawn unconfirmed,
 * and the outbox asks again.
 */
export async function drawConfirmedPanel(
  pool: DrawPool,
  incumbentIds: ReadonlySet<string>,
  draw: (candidates: readonly WeightedCandidate[]) => PanelDrawOutcome,
): Promise<ConfirmedDraw> {
  let candidates = pool.candidates;
  const rejections: DrawRejection[] = [...pool.rejections];
  const confirmed = new Set<string>();

  for (;;) {
    const outcome = draw(candidates);
    if (!outcome.ok) return { outcome, candidates, rejections };

    const unconfirmed = outcome.seats
      .map((seat) => seat.reviewerId)
      .filter((reviewerId) => !incumbentIds.has(reviewerId) && !confirmed.has(reviewerId));
    const answers = await Promise.all(
      unconfirmed.map(async (reviewerId) => {
        const profile = pool.profiles.get(reviewerId);
        if (!profile) throw new Error(`Drawn reviewer '${reviewerId}' was not in the sample.`);
        return { reviewerId, reason: identityRejection(await rereadJurorIdentity(profile)) };
      }),
    );

    const refused = new Set<string>();
    for (const { reviewerId, reason } of answers) {
      if (reason === null) confirmed.add(reviewerId);
      else {
        refused.add(reviewerId);
        rejections.push({ reviewerId, reason });
      }
    }
    if (refused.size === 0) return { outcome, candidates, rejections };
    candidates = candidates.filter((candidate) => !refused.has(candidate.reviewerId));
  }
}
