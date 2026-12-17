import { getPostgresDatabase } from '../../db/postgres/database';
import {
  findAidReview,
  insertAidDecision,
  listAidDecisions,
  markAidReviewDecided,
} from '../../db/postgres/repositories/scoped/aid';
import { withTenant, withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { aidReviewRetentionDueAt } from '../../domain/retention';
import { newPublicId } from '../../utils/identifiers';
import { logger } from '../../utils/logger';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';

/**
 * Resolves an appeal of an aid review whose content has been deleted, in the applicant's favour.
 *
 * An appeal is accepted for six months from the applicant's notice (Oxy Terms §9.1, DSA art.
 * 20(1)) and the content is kept a month longer, so this is only for a review purged early,
 * under the old 30-day period or by an erasure. A jury cannot judge a denial it can no longer
 * read, and refusing the appeal would deny the right. So the refusal is overturned: a second
 * decision, `denial_overturned`, through the same insert and outbox events a jury's decision
 * uses, so the application hears `aid_review.decided` and acts on it. It says plainly that no
 * jury sat (`panelSize` 0), and nothing about the applicant is recorded.
 *
 * Returns whether it resolved one, which is when the review is an appeal (revision 2), still
 * in review, with its content gone.
 */
export async function resolveAidAppealWithoutRecord(
  context: TenantContext,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const review = await withTenant(getPostgresDatabase(), context, (tx) =>
    findAidReview(tx, aidReviewId),
  );
  if (review?.status !== 'in_review' || review.revision < 2) return false;
  if (review.contentDeletedAt === null) return false;

  const aidDecisionId = newPublicId('aidDecision');
  const outcome = 'denial_overturned' as const;
  const statement = {
    summary:
      "The appeal was decided in the applicant's favour: the material could no longer be reviewed, so no jury sat.",
    panelSize: 0,
    agreeingVotes: 0,
    criteria: [],
  };
  const resolved = await withTransaction((pooled) =>
    withTenantTransaction(pooled, context, async (tx) => {
      if (!(await markAidReviewDecided(tx, aidReviewId, review.revision, now))) return false;
      const earlier = await listAidDecisions(tx, aidReviewId);
      await insertAidDecision(tx, {
        aidDecisionId,
        organizationId: context.organizationId,
        applicationId: context.applicationId,
        aidReviewId,
        revision: review.revision,
        outcome,
        panelSize: 0,
        agreeingVotes: 0,
        statement,
        publishedAt: now,
      });
      await appendOutboxEvent(context, tx, {
        type: OUTBOX_EVENT_TYPES.aidDecided,
        payload: { aidReviewId, aidDecisionId },
      });
      await appendOutboxEvent(context, tx, {
        type: OUTBOX_EVENT_TYPES.aidRetentionDue,
        payload: { aidReviewId },
        availableAt: aidReviewRetentionDueAt([...earlier, { publishedAt: now, outcome }]),
      });
      return true;
    }),
  );
  if (resolved) {
    logger.info(
      { aidReviewId, aidDecisionId },
      'An aid appeal on a review with no content left was resolved in the applicant’s favour',
    );
  }
  return resolved;
}
