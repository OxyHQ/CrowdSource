import { and, asc, desc, eq, gt, gte, inArray, lte, or } from 'drizzle-orm';

import { aidAssignments, aidDraws } from '../schema/aid';
import { OPEN_ASSIGNMENT_STATUSES } from '../schema/sortition';
import type { PgHandle, PgTransactionHandle } from '../withTenant';
import { requireTransaction } from '../withTenant';

/**
 * Aid seats and draws. Like moderation assignments, they join a tenant's review
 * to a reviewer who belongs to none, and are read by an Oxy session with no
 * tenant to scope by.
 */

export type AidAssignmentRow = typeof aidAssignments.$inferSelect;
export type AidDrawRow = typeof aidDraws.$inferSelect;

export async function insertAidDraw(
  db: PgHandle,
  row: typeof aidDraws.$inferInsert,
): Promise<void> {
  await db.insert(aidDraws).values(row);
}

export async function listAidDraws(
  db: PgHandle,
  aidReviewId: string,
  revision: number,
): Promise<AidDrawRow[]> {
  return db
    .select()
    .from(aidDraws)
    .where(and(eq(aidDraws.aidReviewId, aidReviewId), eq(aidDraws.revision, revision)))
    .orderBy(desc(aidDraws.drawnAt));
}

export async function insertAidAssignments(
  tx: PgTransactionHandle,
  rows: (typeof aidAssignments.$inferInsert)[],
): Promise<void> {
  requireTransaction(tx);
  if (rows.length > 0) await tx.insert(aidAssignments).values(rows);
}

/** Every seat ever given on a review, across revisions: nobody judges it twice. */
export async function listAidAssignments(
  db: PgHandle,
  aidReviewId: string,
): Promise<AidAssignmentRow[]> {
  return db.select().from(aidAssignments).where(eq(aidAssignments.aidReviewId, aidReviewId));
}

export async function findAidAssignment(
  db: PgHandle,
  assignmentId: string,
): Promise<AidAssignmentRow | null> {
  const [row] = await db
    .select()
    .from(aidAssignments)
    .where(eq(aidAssignments.assignmentId, assignmentId));
  return row ?? null;
}

export async function findNextAidAssignment(
  db: PgHandle,
  reviewerId: string,
  now: Date,
): Promise<AidAssignmentRow | null> {
  const [row] = await db
    .select()
    .from(aidAssignments)
    .where(
      and(
        eq(aidAssignments.reviewerId, reviewerId),
        inArray(aidAssignments.status, [...OPEN_ASSIGNMENT_STATUSES]),
        gt(aidAssignments.expiresAt, now),
      ),
    )
    .orderBy(asc(aidAssignments.offeredAt), asc(aidAssignments.assignmentId))
    .limit(1);
  return row ?? null;
}

const open = (assignmentId: string) =>
  and(
    eq(aidAssignments.assignmentId, assignmentId),
    inArray(aidAssignments.status, [...OPEN_ASSIGNMENT_STATUSES]),
  );

export async function acceptAidAssignment(
  db: PgHandle,
  assignmentId: string,
  tokenHash: string,
  acceptedAt: Date,
): Promise<AidAssignmentRow | null> {
  const [row] = await db
    .update(aidAssignments)
    .set({ status: 'accepted', tokenHash, acceptedAt })
    .where(open(assignmentId))
    .returning();
  return row ?? null;
}

/** The one vote: the conditional update is what makes a second one impossible. */
export async function submitAidAssignment(
  tx: PgTransactionHandle,
  assignmentId: string,
  vote: { readonly position: string; readonly findings: unknown },
  now: Date,
): Promise<AidAssignmentRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .update(aidAssignments)
    .set({
      status: 'submitted',
      position: vote.position,
      findings: vote.findings,
      completedAt: now,
    })
    .where(and(open(assignmentId), gt(aidAssignments.expiresAt, now)))
    .returning();
  return row ?? null;
}

/** Closes an open seat: a recusal, an expiry or a release. */
export async function closeAidAssignment(
  tx: PgTransactionHandle,
  assignmentId: string,
  closed: { readonly status: 'recused' | 'expired'; readonly recusalReason?: string },
): Promise<AidAssignmentRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .update(aidAssignments)
    .set({ status: closed.status, recusalReason: closed.recusalReason ?? null })
    .where(open(assignmentId))
    .returning();
  return row ?? null;
}

export async function findOpenAidAssignmentsOf(
  db: PgHandle,
  reviewerId: string,
): Promise<AidAssignmentRow[]> {
  return db
    .select()
    .from(aidAssignments)
    .where(
      and(
        eq(aidAssignments.reviewerId, reviewerId),
        inArray(aidAssignments.status, [...OPEN_ASSIGNMENT_STATUSES]),
      ),
    );
}

export async function findDueAidAssignments(
  db: PgHandle,
  now: Date,
  limit: number,
): Promise<AidAssignmentRow[]> {
  return db
    .select()
    .from(aidAssignments)
    .where(
      and(
        inArray(aidAssignments.status, [...OPEN_ASSIGNMENT_STATUSES]),
        lte(aidAssignments.expiresAt, now),
      ),
    )
    .limit(limit);
}

/** The rows §13.7's limits are counted from: open seats and today's votes. */
export async function findAidExposureRows(
  db: PgHandle,
  reviewerIds: readonly string[],
  dayStart: Date,
): Promise<AidAssignmentRow[]> {
  if (reviewerIds.length === 0) return [];
  return db
    .select()
    .from(aidAssignments)
    .where(
      and(
        inArray(aidAssignments.reviewerId, [...reviewerIds]),
        or(
          inArray(aidAssignments.status, [...OPEN_ASSIGNMENT_STATUSES]),
          gte(aidAssignments.completedAt, dayStart),
        ),
      ),
    );
}
