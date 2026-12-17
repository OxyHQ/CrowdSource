import type { TenantContext } from '../../db/tenantScope';
import { logger } from '../../utils/logger';
import { policyVersionsOf, supersededDecision } from '../consensus/consensus.service';
import type { CaseDocument } from '../cases/case.collection';
import { publishDecision } from '../decision/decision.service';
import { appealForRevision } from './appeal.service';

/**
 * Resolves an appeal whose case has no content left to review, in the author's favour.
 *
 * An appeal is accepted for six months from the notice of the decision and the
 * content is kept a month longer, so this is only for a case purged early: under the
 * old 30-day rule, or by an erasure. A jury cannot judge material that is gone, and
 * refusing the appeal would deny a right the person has (Oxy Terms §9.1, DSA art.
 * 20(1)). So the decision is reversed: a new revision, `no_violation`, that supersedes
 * the one appealed, through the same `publishDecision` an appeal panel uses. The
 * application therefore hears `appeal.decided` and `decision.corrected` and lifts the
 * restriction as it would for any successful appeal, and Ethos restores what a
 * decision on this case took.
 *
 * It says plainly what it is: no jury sat (`jury.size` is 0), nothing was found,
 * and the confidence is 0. Nothing about the content or the person is recorded.
 */
export async function resolveAppealWithoutRecord(
  context: TenantContext,
  stored: CaseDocument,
  now: Date = new Date(),
): Promise<'resolved' | 'already_decided'> {
  const appeal = await appealForRevision(context, stored.caseId, stored.currentRevision);
  const published = await publishDecision({
    context,
    caseId: stored.caseId,
    revision: stored.currentRevision,
    outcome: 'no_violation',
    contextSufficiency: 'insufficient',
    confidence: 0,
    findings: [],
    recommendedActions: [],
    jury: { size: 0, decisiveVotes: 0, winningVotes: 0, agreement: 0, specialistPresent: false },
    policyVersions: policyVersionsOf(stored),
    agreeingReviewerIds: [],
    supersedes: await supersededDecision(context, stored, appeal),
    now,
  });

  if (!published.published) return 'already_decided';
  logger.info(
    { caseId: stored.caseId, decisionId: published.decisionId, revision: stored.currentRevision },
    'An appeal on a case with no content left was resolved in the author’s favour',
  );
  return 'resolved';
}
