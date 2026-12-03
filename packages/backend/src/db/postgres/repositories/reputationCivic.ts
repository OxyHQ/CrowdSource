import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';

import {
  reputationCivicHistory,
  reputationTransactions,
  reputationVouches,
  type ReputationTransactionRow,
  type ReputationVouchRow,
} from '../schema/reputation';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * Storage for the civic modules. UNSCOPED for the ledger's reason: a vouch is
 * between two PEOPLE. The callers are `modules/reputation/civic/*` and erasure.
 */

export async function upsertVouch(
  db: PgHandle,
  vouch: {
    vouchId: string;
    voucherUserId: string;
    subjectUserId: string;
    stake: number;
    status: 'active' | 'withdrawn';
    vouchedAt: Date;
    endedAt: Date | null;
  },
): Promise<'stored' | 'refused'> {
  const rows = await db
    .insert(reputationVouches)
    .values(vouch)
    .onConflictDoUpdate({
      target: reputationVouches.vouchId,
      set: { status: vouch.status, endedAt: vouch.endedAt, updatedAt: new Date() },
      // The people and the stake never change, and a slashed edge stays slashed.
      setWhere: and(
        eq(reputationVouches.voucherUserId, vouch.voucherUserId),
        eq(reputationVouches.subjectUserId, vouch.subjectUserId),
        eq(reputationVouches.stake, vouch.stake),
        sql`${reputationVouches.status} <> 'slashed'`,
      ),
    })
    .returning({ vouchId: reputationVouches.vouchId });
  return rows.length > 0 ? 'stored' : 'refused';
}

/** The vouches for any of `subjects` that were live at `offenceAt`. */
export async function vouchesLiveAt(
  db: PgHandle,
  subjects: readonly string[],
  offenceAt: Date,
): Promise<ReputationVouchRow[]> {
  if (subjects.length === 0) return [];
  return db
    .select()
    .from(reputationVouches)
    .where(
      and(
        inArray(reputationVouches.subjectUserId, [...subjects]),
        lte(reputationVouches.vouchedAt, offenceAt),
        or(isNull(reputationVouches.endedAt), gt(reputationVouches.endedAt, offenceAt)),
      ),
    );
}

export async function slashVouches(
  tx: PgTransactionHandle,
  vouchIds: readonly string[],
  at: Date,
): Promise<void> {
  requireTransaction(tx);
  if (vouchIds.length === 0) return;
  await tx
    .update(reputationVouches)
    .set({ status: 'slashed', endedAt: at, updatedAt: at })
    .where(
      and(
        inArray(reputationVouches.vouchId, [...vouchIds]),
        eq(reputationVouches.status, 'active'),
      ),
    );
}

/** The cascade rows a case still has standing against anyone. */
export async function liveCascadeRowsOfCase(
  db: PgHandle,
  caseId: string,
): Promise<ReputationTransactionRow[]> {
  return db
    .select()
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.caseId, caseId),
        isNotNull(reputationTransactions.depth),
        eq(reputationTransactions.status, 'active'),
        isNull(reputationTransactions.reversedTransactionId),
      ),
    );
}

/** Points `userId` lost to cascades since `since`, as a positive figure. */
export async function cascadeLossSince(db: PgHandle, userId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ lost: sql<string>`coalesce(-sum(${reputationTransactions.points}), 0)` })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.userId, userId),
        isNotNull(reputationTransactions.depth),
        eq(reputationTransactions.status, 'active'),
        lt(reputationTransactions.points, 0),
        gt(reputationTransactions.createdAt, since),
      ),
    );
  return Number(row?.lost ?? 0);
}

export async function eraseCivicOfPerson(
  tx: PgTransactionHandle,
  userId: string,
): Promise<{ vouchesDeleted: number; civicHistoryDeleted: number }> {
  requireTransaction(tx);
  const vouches = await tx
    .delete(reputationVouches)
    .where(
      or(eq(reputationVouches.voucherUserId, userId), eq(reputationVouches.subjectUserId, userId)),
    )
    .returning({ vouchId: reputationVouches.vouchId });
  const history = await tx
    .delete(reputationCivicHistory)
    .where(sql`${userId} = any(${reputationCivicHistory.userIds})`)
    .returning({ id: reputationCivicHistory.id });
  return { vouchesDeleted: vouches.length, civicHistoryDeleted: history.length };
}
