import { ApiError } from '../../http/apiError';
import { logger } from '../../utils/logger';
import { releaseOpenAidAssignments } from '../aid/aidJury.service';
import { releaseOpenAssignments } from '../sortition/assignment.service';
import { identityRejection } from './eligibility';
import type { ReviewerProfileDocument } from './reviewer.collection';
import { rereadJurorIdentity } from './reviewer.service';

/**
 * Asking Oxy again, at the moments that matter.
 *
 * The stored answer only narrows who is sampled. Whoever a draw picks is asked
 * about before being seated (`sortition.service.ts`), and again every time they
 * take, open or vote on a case. A person who has stopped being eligible — their
 * date of birth corrected, their personhood revoked — never sees the material or
 * casts a vote, and what they were holding goes back to be drawn again.
 */

/** How old a stored answer may be before an ordinary reviewer request re-reads it. */
export const IDENTITY_REFRESH_MINUTES = 5;

const REFUSALS = {
  personhood_not_verified: 'Verify that you are a real person in Commons before reviewing cases.',
  age_unverified: 'Add your date of birth to your Oxy account before reviewing cases.',
  under_age: 'Only adults can review cases.',
} as const;

/**
 * The profile with Oxy's answer brought up to date when it has aged. A failure
 * keeps what is stored: the reviewer's own screens must not go down with Oxy,
 * and nothing is drawn, served or counted on the strength of it.
 */
export async function refreshJurorIdentity(
  profile: ReviewerProfileDocument,
  now: Date = new Date(),
): Promise<ReviewerProfileDocument> {
  const checkedAt = profile.identityCheckedAt;
  if (checkedAt && now.getTime() - checkedAt.getTime() < IDENTITY_REFRESH_MINUTES * 60_000) {
    return profile;
  }
  try {
    return await rereadJurorIdentity(profile);
  } catch (_error: unknown) {
    logger.warn({ classification: 'juror_identity_refresh_failed' }, 'Keeping the stored identity');
    return profile;
  }
}

/**
 * Refuses unless Oxy says, now, that this person may be a juror. Fails closed: an
 * unreachable Oxy is a `503`, never an admission.
 */
export async function requireJuror(profile: ReviewerProfileDocument): Promise<void> {
  const current = await rereadJurorIdentity(profile);
  const rejection = identityRejection(current);
  if (rejection === null) return;

  await releaseOpenAssignments(current.reviewerId);
  await releaseOpenAidAssignments(current.reviewerId);
  throw new ApiError('forbidden', REFUSALS[rejection], { reason: rejection });
}
