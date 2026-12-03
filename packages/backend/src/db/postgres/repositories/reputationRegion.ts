import { and, eq, inArray, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { reputationAccountLinks, reputationSubjects } from '../schema/reputation';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * Storage for the region gate. `reputation_subjects.outside_eea` is the one stored
 * resolution of a person's region; there is no copy of it anywhere, so a residency
 * change is seen by every task at once.
 */

function outsideEeaAmong(db: PgHandle, userIds: readonly string[]) {
  return db
    .select({ userId: reputationSubjects.userId })
    .from(reputationSubjects)
    .where(
      and(
        inArray(reputationSubjects.userId, [...userIds]),
        eq(reputationSubjects.outsideEea, true),
      ),
    );
}

/** Which of `userIds` are known to live outside the EEA. */
export async function findOutsideEea(db: PgHandle, userIds: readonly string[]): Promise<string[]> {
  return (await outsideEeaAmong(db, userIds)).map((row) => row.userId);
}

/**
 * The same for a write: their rows are share-locked until the transaction ends, so a
 * residency change cannot commit between the check and the write it allowed.
 */
export async function lockOutsideEea(
  tx: PgTransactionHandle,
  userIds: readonly string[],
): Promise<string[]> {
  requireTransaction(tx);
  return (await outsideEeaAmong(tx, userIds).for('share')).map((row) => row.userId);
}

/** The condition that keeps only rows of people known to live outside the EEA. */
export function isOutsideEea(db: PgHandle, column: AnyPgColumn): SQL {
  return inArray(
    column,
    db
      .select({ userId: reputationSubjects.userId })
      .from(reputationSubjects)
      .where(eq(reputationSubjects.outsideEea, true)),
  );
}

/**
 * Stop processing a person who is now inside a closed EEA. Only an existing row is
 * changed: nothing new is stored about them, and their account links go.
 */
export async function markInsideEea(tx: PgTransactionHandle, userId: string): Promise<void> {
  await tx
    .update(reputationSubjects)
    .set({ outsideEea: false, updatedAt: new Date() })
    .where(eq(reputationSubjects.userId, userId));
  await tx.delete(reputationAccountLinks).where(eq(reputationAccountLinks.userId, userId));
  await tx.delete(reputationAccountLinks).where(eq(reputationAccountLinks.linkedUserId, userId));
}
