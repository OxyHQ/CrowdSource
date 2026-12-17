import { getPostgresDatabase } from '../../db/postgres/database';
import { deleteAidJuryRecords } from '../../db/postgres/repositories/retention';
import { findAidReview, listAidDecisions } from '../../db/postgres/repositories/scoped/aid';
import { deleteAidReviewContent } from '../../db/postgres/repositories/scoped/retention';
import { withTenant, withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { aidReviewRetentionDueAt } from '../../domain/retention';
import { logger } from '../../utils/logger';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';

/**
 * Deleting an aid review's content when it falls due (`docs/architecture/retention.md`).
 *
 * An aid review is a person asking a jury to look again at aid they were refused, so it is
 * kept like a moderation case: seven months from the applicant's notice, or 30 days after the
 * appeal is resolved if that is later (`aidReviewRetentionDueAt`). The denial, the criteria,
 * the activity, the appeal statement and every vote go; the outcome and its statement of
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
  // Under appeal: its own decision will date the deletion.
  if (found.review.status !== 'decided') return 'not_yet';
  if (found.decisions.length === 0 || aidReviewRetentionDueAt(found.decisions) > now) {
    return 'not_yet';
  }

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

/**
 * Owes the deletion again at its true date when its row came due too early: one written at
 * publication, before the application had acknowledged the decision (so dated from
 * `published_at`), or by an image still on the old period during a rollout. Nothing is owed
 * while an appeal is open (its decision writes its own row) or once deleted.
 */
export async function rescheduleAidRetention(
  context: TenantContext,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<Date | null> {
  const found = await withTenant(getPostgresDatabase(), context, async (tx) => {
    const review = await findAidReview(tx, aidReviewId);
    return review ? { review, decisions: await listAidDecisions(tx, aidReviewId) } : null;
  });
  if (!found || found.review.contentDeletedAt || found.review.status !== 'decided') return null;
  if (found.decisions.length === 0) return null;
  const due = aidReviewRetentionDueAt(found.decisions);
  if (due <= now) return null;
  await withTransaction((session) =>
    appendOutboxEvent(context, session, {
      type: OUTBOX_EVENT_TYPES.aidRetentionDue,
      payload: { aidReviewId },
      availableAt: due,
    }),
  );
  return due;
}
