import type {
  AidAssignmentPackage,
  AidReviewMaterial,
  AidVoteSubmission,
  RecusalReason,
} from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  acceptAidAssignment,
  closeAidAssignment,
  findAidAssignment,
  findDueAidAssignments,
  findNextAidAssignment,
  findOpenAidAssignmentsOf,
  submitAidAssignment,
  type AidAssignmentRow,
} from '../../db/postgres/repositories/aidJury';
import { findAidReview } from '../../db/postgres/repositories/scoped/aid';
import { withTenant } from '../../db/postgres/withTenant';
import { createTenantContext, type TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { logger } from '../../utils/logger';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';
import { recordSubmittedReview } from '../reviewer/reviewer.service';
import { assignmentTokenMatches, mintAssignmentToken } from '../sortition/assignmentToken';
import { assignmentWatermark } from '../sortition/reviewPackage';

/**
 * A juror's side of an aid review. The same rules as any case: nobody chooses
 * what they review, an assignment and its token are the only handle, one vote,
 * a recusal costs nothing and its seat is drawn again.
 */

const notFound = () => new ApiError('not_found', 'No such assignment.');

const tenantOf = (seat: AidAssignmentRow): TenantContext =>
  createTenantContext(seat.organizationId, seat.applicationId);

export async function authorizeAidAssignment(
  reviewerId: string,
  assignmentId: string,
  token: string | null,
  now: Date = new Date(),
): Promise<AidAssignmentRow> {
  const seat = await findAidAssignment(getPostgresDatabase(), assignmentId);
  const tokenOk = assignmentTokenMatches(token, seat?.tokenHash ?? 'x'.repeat(64));
  if (!seat || !tokenOk || seat.reviewerId !== reviewerId) throw notFound();
  const open = seat.status === 'offered' || seat.status === 'accepted';
  if (!open || seat.expiresAt.getTime() <= now.getTime()) throw notFound();
  return seat;
}

/** The material, and nothing about whose it is. */
export async function aidPackage(seat: AidAssignmentRow): Promise<AidAssignmentPackage> {
  const review = await withTenant(getPostgresDatabase(), tenantOf(seat), (tx) =>
    findAidReview(tx, seat.aidReviewId),
  );
  if (!review || review.revision !== seat.revision || review.status !== 'in_review') {
    throw notFound();
  }
  const material = review.material as AidReviewMaterial;
  return {
    assignmentId: seat.assignmentId,
    expiresAt: seat.expiresAt.toISOString(),
    language: review.language,
    denial: { reason: material.denial.reason },
    criteria: material.criteria.map(({ ruleId, text }) => ({ ruleId, text })),
    activity: material.activity.map(({ activityId, description, occurredOn }) => ({
      activityId,
      description,
      ...(occurredOn === undefined ? {} : { occurredOn }),
    })),
    ...(review.appealStatement === null ? {} : { applicantStatement: review.appealStatement }),
    watermark: assignmentWatermark(seat.assignmentId),
  };
}

/** The oldest open seat the reviewer was given, with a fresh token. */
export async function nextAidAssignment(
  reviewerId: string,
  now: Date = new Date(),
): Promise<{ readonly seat: AidAssignmentRow; readonly token: string } | null> {
  const db = getPostgresDatabase();
  const seat = await findNextAidAssignment(db, reviewerId, now);
  if (!seat) return null;
  const minted = mintAssignmentToken();
  const accepted = await acceptAidAssignment(
    db,
    seat.assignmentId,
    minted.tokenHash,
    seat.acceptedAt ?? now,
  );
  if (!accepted) throw new ApiError('conflict', 'This assignment is no longer open.');
  return { seat: accepted, token: minted.token };
}

export async function submitAidVote(
  seat: AidAssignmentRow,
  vote: AidVoteSubmission,
  now: Date = new Date(),
): Promise<void> {
  const package_ = await aidPackage(seat);
  const asked = package_.criteria.map((criterion) => criterion.ruleId).sort();
  const answered = vote.criteria.map((entry) => entry.ruleId).sort();
  if (asked.join('\n') !== answered.join('\n')) {
    throw new ApiError('invalid_request', 'A vote answers every criterion of the case, once.');
  }

  await withTransaction(async (tx) => {
    const consumed = await submitAidAssignment(
      tx,
      seat.assignmentId,
      { position: vote.position, findings: vote.criteria },
      now,
    );
    if (!consumed) {
      throw new ApiError('conflict', 'This assignment has already been used or is no longer open.');
    }
    await recordSubmittedReview(seat.reviewerId, tx);
    await appendOutboxEvent(tenantOf(seat), tx, {
      type: OUTBOX_EVENT_TYPES.aidVoteSubmitted,
      payload: { aidReviewId: seat.aidReviewId },
    });
  });
}

/** Closes a seat and asks for it to be drawn again. */
async function vacate(
  seat: AidAssignmentRow,
  closed: Parameters<typeof closeAidAssignment>[2],
): Promise<boolean> {
  return withTransaction(async (tx) => {
    if (!(await closeAidAssignment(tx, seat.assignmentId, closed))) return false;
    await appendOutboxEvent(tenantOf(seat), tx, {
      type: OUTBOX_EVENT_TYPES.aidPanelNeeded,
      payload: { aidReviewId: seat.aidReviewId },
    });
    return true;
  });
}

export async function recuseAidAssignment(
  seat: AidAssignmentRow,
  reason: RecusalReason,
): Promise<void> {
  if (!(await vacate(seat, { status: 'recused', recusalReason: reason }))) {
    throw new ApiError('conflict', 'This assignment is no longer open.');
  }
}

/** Hands back everything a juror who may no longer sit was holding. */
export async function releaseOpenAidAssignments(reviewerId: string): Promise<void> {
  for (const seat of await findOpenAidAssignmentsOf(getPostgresDatabase(), reviewerId)) {
    await vacate(seat, { status: 'expired' });
  }
}

export async function expireDueAidAssignments(
  now: Date = new Date(),
  limit = 100,
): Promise<number> {
  let expired = 0;
  for (const seat of await findDueAidAssignments(getPostgresDatabase(), now, limit)) {
    try {
      if (await vacate(seat, { status: 'expired' })) expired += 1;
    } catch (_error: unknown) {
      logger.error(
        { assignmentId: seat.assignmentId, classification: 'aid_assignment_expiry_failed' },
        'Expiring an aid assignment failed',
      );
    }
  }
  return expired;
}
