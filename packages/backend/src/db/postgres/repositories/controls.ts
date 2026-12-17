import { and, asc, desc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';

import { controlAssignments, controlItems } from '../schema/controls';
import { reviewerProfiles } from '../schema/reviewers';
import type { PgHandle, PgTransactionHandle } from '../withTenant';
import { requireTransaction } from '../withTenant';

export type ControlItemRow = typeof controlItems.$inferSelect;
export type ControlAssignmentRow = typeof controlAssignments.$inferSelect;

export async function insertControlItem(
  db: PgHandle,
  item: typeof controlItems.$inferInsert,
): Promise<ControlItemRow> {
  const [row] = await db.insert(controlItems).values(item).returning();
  if (!row) throw new Error('Creating a control item returned no row.');
  return row;
}

export interface ControlItemUsage extends ControlItemRow {
  readonly issued: number;
  readonly graded: number;
  readonly correct: number;
}

/** Every item with how often it has been used and answered correctly. Staff only. */
export async function listControlItems(db: PgHandle): Promise<ControlItemUsage[]> {
  const usage = await db
    .select({
      itemId: controlAssignments.itemId,
      issued: sql<number>`count(*)::integer`,
      graded: sql<number>`count(${controlAssignments.gradedAt})::integer`,
      correct: sql<number>`count(*) filter (where ${controlAssignments.correct})::integer`,
    })
    .from(controlAssignments)
    .groupBy(controlAssignments.itemId);
  const byItem = new Map(usage.map((row) => [row.itemId, row]));
  const items = await db
    .select()
    .from(controlItems)
    .orderBy(desc(controlItems.createdAt), asc(controlItems.itemId));
  return items.map((item) => ({
    ...item,
    issued: byItem.get(item.itemId)?.issued ?? 0,
    graded: byItem.get(item.itemId)?.graded ?? 0,
    correct: byItem.get(item.itemId)?.correct ?? 0,
  }));
}

export async function retireControlItem(
  db: PgHandle,
  itemId: string,
  retiredByOxyUserId: string,
): Promise<ControlItemRow | null> {
  const [row] = await db
    .update(controlItems)
    .set({ status: 'retired', retiredByOxyUserId })
    .where(and(eq(controlItems.itemId, itemId), eq(controlItems.status, 'active')))
    .returning();
  return row ?? null;
}

/** Active items in one of these languages that this reviewer has never been given. */
export async function findUnseenControlItems(
  db: PgHandle,
  reviewerId: string,
  languages: readonly string[],
): Promise<ControlItemRow[]> {
  if (languages.length === 0) return [];
  return db
    .select()
    .from(controlItems)
    .where(
      and(
        eq(controlItems.status, 'active'),
        inArray(controlItems.language, [...languages]),
        notExists(
          db
            .select({ one: sql`1` })
            .from(controlAssignments)
            .where(
              and(
                eq(controlAssignments.reviewerId, reviewerId),
                eq(controlAssignments.itemId, controlItems.itemId),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(controlItems.itemId));
}

export async function insertControlAssignment(
  tx: PgTransactionHandle,
  row: typeof controlAssignments.$inferInsert,
): Promise<void> {
  requireTransaction(tx);
  await tx.insert(controlAssignments).values(row);
}

/** Records the answer once, in the vote's transaction. */
export async function gradeControlAssignment(
  tx: PgTransactionHandle,
  assignmentId: string,
  grade: (row: ControlAssignmentRow) => boolean,
  now: Date,
): Promise<ControlAssignmentRow | null> {
  requireTransaction(tx);
  const row = await lockControlAssignment(tx, assignmentId);
  if (!row || row.gradedAt !== null) return null;
  const [graded] = await tx
    .update(controlAssignments)
    .set({ gradedAt: now, correct: grade(row) })
    .where(eq(controlAssignments.assignmentId, assignmentId))
    .returning();
  return graded ?? null;
}

export async function lockControlAssignment(
  tx: PgTransactionHandle,
  assignmentId: string,
): Promise<ControlAssignmentRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .select()
    .from(controlAssignments)
    .where(eq(controlAssignments.assignmentId, assignmentId))
    .for('update');
  return row ?? null;
}

export async function markControlSettled(
  tx: PgTransactionHandle,
  assignmentId: string,
  now: Date,
  figuresChanged: boolean,
): Promise<void> {
  requireTransaction(tx);
  await tx
    .update(controlAssignments)
    .set({ settledAt: now, figuresChangedAt: figuresChanged ? now : null })
    .where(
      and(eq(controlAssignments.assignmentId, assignmentId), isNull(controlAssignments.settledAt)),
    );
}

/**
 * Moves one family's reliability toward the answer, under the row lock so two
 * settlements of one reviewer cannot overwrite each other.
 */
export async function moveReliability(
  tx: PgTransactionHandle,
  reviewerId: string,
  family: string,
  next: (current: number) => number,
): Promise<boolean> {
  requireTransaction(tx);
  const [row] = await tx
    .select({ reliability: reviewerProfiles.reliabilityByCategory })
    .from(reviewerProfiles)
    .where(eq(reviewerProfiles.reviewerId, reviewerId))
    .for('update');
  if (!row) return false;
  const reliability = (row.reliability ?? {}) as Record<string, number>;
  const current = reliability[family] ?? 0;
  const moved = next(current);
  await tx
    .update(reviewerProfiles)
    .set({ reliabilityByCategory: { ...reliability, [family]: moved } })
    .where(eq(reviewerProfiles.reviewerId, reviewerId));
  // Whether the figure actually changed: a wrong answer at 0 moves nothing.
  return moved !== current;
}

/** Every control assignment of a control case (one, today), oldest first. */
export async function listControlAssignmentsForCase(
  db: PgHandle,
  caseId: string,
): Promise<ControlAssignmentRow[]> {
  return db
    .select()
    .from(controlAssignments)
    .where(eq(controlAssignments.caseId, caseId))
    .orderBy(asc(controlAssignments.issuedAt));
}
