import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';

import {
  ethosCivicHistory,
  ethosTransactions,
  ethosVouches,
  type EthosTransactionRow,
  type EthosVouchRow,
} from '../schema/ethos';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * Storage for the civic modules. UNSCOPED for the ledger's reason: a vouch is
 * between two PEOPLE. The callers are `modules/ethos/civic/*` and erasure.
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
    .insert(ethosVouches)
    .values(vouch)
    .onConflictDoUpdate({
      target: ethosVouches.vouchId,
      set: { status: vouch.status, endedAt: vouch.endedAt, updatedAt: new Date() },
      // The people and the stake never change, and a slashed edge stays slashed.
      setWhere: and(
        eq(ethosVouches.voucherUserId, vouch.voucherUserId),
        eq(ethosVouches.subjectUserId, vouch.subjectUserId),
        eq(ethosVouches.stake, vouch.stake),
        sql`${ethosVouches.status} <> 'slashed'`,
      ),
    })
    .returning({ vouchId: ethosVouches.vouchId });
  return rows.length > 0 ? 'stored' : 'refused';
}

/** The vouches for any of `subjects` that were live at `offenceAt`. */
export async function vouchesLiveAt(
  db: PgHandle,
  subjects: readonly string[],
  offenceAt: Date,
): Promise<EthosVouchRow[]> {
  if (subjects.length === 0) return [];
  return db
    .select()
    .from(ethosVouches)
    .where(
      and(
        inArray(ethosVouches.subjectUserId, [...subjects]),
        lte(ethosVouches.vouchedAt, offenceAt),
        or(isNull(ethosVouches.endedAt), gt(ethosVouches.endedAt, offenceAt)),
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
    .update(ethosVouches)
    .set({ status: 'slashed', endedAt: at, updatedAt: at })
    .where(and(inArray(ethosVouches.vouchId, [...vouchIds]), eq(ethosVouches.status, 'active')));
}

/** The cascade rows a case still has standing against anyone. */
export async function liveCascadeRowsOfCase(
  db: PgHandle,
  caseId: string,
): Promise<EthosTransactionRow[]> {
  return db
    .select()
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.caseId, caseId),
        isNotNull(ethosTransactions.depth),
        eq(ethosTransactions.status, 'active'),
        isNull(ethosTransactions.reversedTransactionId),
      ),
    );
}

/** Points `userId` lost to cascades since `since`, as a positive figure. */
export async function cascadeLossSince(db: PgHandle, userId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ lost: sql<string>`coalesce(-sum(${ethosTransactions.points}), 0)` })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.userId, userId),
        isNotNull(ethosTransactions.depth),
        eq(ethosTransactions.status, 'active'),
        lt(ethosTransactions.points, 0),
        gt(ethosTransactions.createdAt, since),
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
    .delete(ethosVouches)
    .where(or(eq(ethosVouches.voucherUserId, userId), eq(ethosVouches.subjectUserId, userId)))
    .returning({ vouchId: ethosVouches.vouchId });
  const history = await tx
    .delete(ethosCivicHistory)
    .where(sql`${userId} = any(${ethosCivicHistory.userIds})`)
    .returning({ id: ethosCivicHistory.id });
  return { vouchesDeleted: vouches.length, civicHistoryDeleted: history.length };
}
