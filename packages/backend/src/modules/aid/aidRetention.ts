import { getPostgresDatabase } from '../../db/postgres/database';
import { deleteAidJuryRecords } from '../../db/postgres/repositories/retention';
import { findAidReview, listAidDecisions } from '../../db/postgres/repositories/scoped/aid';
import { deleteAidReviewContent } from '../../db/postgres/repositories/scoped/retention';
import { withTenant, withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { aidReviewRetentionDueAt } from '../../domain/retention';
import { logger } from '../../utils/logger';

/**
 * Thirty days for an aid review, kept apart from the moderation rule (`domain/retention.ts`): the denial, the criteria, the activity,
 * the appeal statement and every vote go; the outcome and its statement of
 * reasons stay for the applicant, with the consent record.
 */
export async function deleteAidReviewIfDue(
  context: TenantContext,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<'deleted' | 'not_yet' | 'nothing_to_delete'> {
  const found = await withTenant(getPostgresDatabase(), context, async (tx) => {
    const review = await findAidReview(tx, aidReviewId);
    return review ? { review, decisions: await listAidDecisions(tx, aidReviewId) } : null;
  });
  if (!found || found.review.contentDeletedAt) return 'nothing_to_delete';
  if (found.review.status !== 'decided') return 'not_yet';
  const decision = found.decisions.find((entry) => entry.revision === found.review.revision);
  if (!decision || aidReviewRetentionDueAt(decision.publishedAt) > now) return 'not_yet';

  const votes = await withTransaction(async (tx) => {
    const emptied = await withTenantTransaction(tx, context, (scoped) =>
      deleteAidReviewContent(scoped, aidReviewId, now),
    );
    return emptied ? (await deleteAidJuryRecords(tx, aidReviewId)).votes : null;
  });
  if (votes === null) return 'nothing_to_delete';

  logger.info({ classification: 'retention_deleted', kind: 'aid', votes }, 'Aid content deleted');
  return 'deleted';
}
