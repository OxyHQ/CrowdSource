import { and, eq, inArray } from 'drizzle-orm';

import { aidAssignments, aidDraws } from '../schema/aid';
import { caseEvidenceFiles } from '../schema/evidence';
import { assignments, reviews, sortitionDraws } from '../schema/sortition';
import type { PgTransactionHandle } from '../withTenant';
import { requireTransaction } from '../withTenant';

/**
 * The jury's half of deleting a case: votes, seats and draws, which join a
 * tenant's case to reviewers who belong to none; and the case's hold on its
 * evidence files at Oxy, released by the reference worker.
 */
export async function deleteJuryRecords(
  tx: PgTransactionHandle,
  caseId: string,
  now: Date,
): Promise<{ readonly votes: number; readonly seats: number; readonly files: number }> {
  requireTransaction(tx);
  const votes = await tx
    .delete(reviews)
    .where(eq(reviews.caseId, caseId))
    .returning({ id: reviews.reviewId });
  const seats = await tx
    .delete(assignments)
    .where(eq(assignments.caseId, caseId))
    .returning({ id: assignments.assignmentId });
  await tx.delete(sortitionDraws).where(eq(sortitionDraws.caseId, caseId));
  const files = await tx
    .update(caseEvidenceFiles)
    .set({ referenceState: 'removal_pending', referenceDueAt: now, updatedAt: now })
    .where(
      and(
        eq(caseEvidenceFiles.caseId, caseId),
        inArray(caseEvidenceFiles.referenceState, ['pending', 'registered', 'refused']),
      ),
    )
    .returning({ fileId: caseEvidenceFiles.fileId });
  return { votes: votes.length, seats: seats.length, files: files.length };
}

export async function deleteAidJuryRecords(
  tx: PgTransactionHandle,
  aidReviewId: string,
): Promise<{ readonly votes: number }> {
  requireTransaction(tx);
  const seats = await tx
    .delete(aidAssignments)
    .where(eq(aidAssignments.aidReviewId, aidReviewId))
    .returning({ status: aidAssignments.status });
  await tx.delete(aidDraws).where(eq(aidDraws.aidReviewId, aidReviewId));
  return { votes: seats.filter((seat) => seat.status === 'submitted').length };
}
