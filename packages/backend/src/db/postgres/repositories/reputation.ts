import { and, count, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';

import {
  reputationBalances,
  reputationSubjects,
  reputationTransactions,
  type ReputationBalanceRow,
  type ReputationSubjectRow,
  type ReputationTransactionRow,
} from '../schema/reputation';
import type { BalanceSnapshot, LedgerLine } from '../../../modules/reputation/balance';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * The reputation ledger's storage, UNSCOPED by design.
 *
 * A person belongs to no application, so these tables carry no tenant and no row
 * security (`tableRegistry.ts` files them as `tenant_attributed_not_tenant_owned`).
 * Nothing here takes an application's identity as a filter; what an application
 * may READ is decided one layer up, in `modules/reputation/access.ts`, and the
 * only caller of this file is `modules/reputation/reputation.service.ts`.
 *
 * Every function that writes takes a TRANSACTION handle, so an award, its balance
 * recomputation and the verification fact it implies commit together or not at
 * all. The ledger and its cache disagreeing is the one failure this design must
 * not be able to produce.
 */

export type NewReputationTransaction = typeof reputationTransactions.$inferInsert;

/** The row holding an (application, source event) idempotency slot, or null. */
export async function findBySourceEvent(
  db: PgHandle,
  applicationId: string,
  sourceEventId: string,
): Promise<ReputationTransactionRow | null> {
  const [row] = await db
    .select()
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.applicationId, applicationId),
        eq(reputationTransactions.sourceEventId, sourceEventId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function findTransactionById(
  db: PgHandle,
  id: string,
): Promise<ReputationTransactionRow | null> {
  const [row] = await db
    .select()
    .from(reputationTransactions)
    .where(eq(reputationTransactions.id, id))
    .limit(1);
  return row ?? null;
}

/** Any row of this rule for this person, a reversed one included: it was earned. */
export async function findEarned(
  db: PgHandle,
  userId: string,
  ruleId: string,
): Promise<ReputationTransactionRow | null> {
  const [row] = await db
    .select()
    .from(reputationTransactions)
    .where(
      and(eq(reputationTransactions.userId, userId), eq(reputationTransactions.ruleId, ruleId)),
    )
    .limit(1);
  return row ?? null;
}

/** Whether this person has an active row of this rule newer than `since`. */
export async function hasActiveSince(
  db: PgHandle,
  userId: string,
  ruleId: string,
  since: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ id: reputationTransactions.id })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.userId, userId),
        eq(reputationTransactions.ruleId, ruleId),
        eq(reputationTransactions.status, 'active'),
        gt(reputationTransactions.createdAt, since),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Serialise concurrent awards that count the same things, until the transaction
 * ends. A limit ("at most 10 endorsers") is a read then a write, and two awards can
 * both pass the read; the lock is what makes the limit true under concurrency.
 *
 * Keys are taken in sorted order, so two transactions that need the same pair in
 * opposite order (A endorses B while B endorses A) cannot deadlock each other.
 */
export async function lockKeys(tx: PgTransactionHandle, keys: readonly string[]): Promise<void> {
  requireTransaction(tx);
  for (const key of [...new Set(keys)].sort()) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`reputation:${key}`}, 0))`,
    );
  }
}

/** What a limit counts: PAYING rows (positive points), whatever their status. */
export interface PayingCountFilter {
  readonly ruleId: string;
  readonly userId?: string;
  readonly actorId?: string;
  readonly since?: Date;
}

/**
 * How many paying awards match. A reversed original still counts: the slot was
 * used, and letting a reversal reopen it would let an award be recycled.
 */
export async function countPaying(db: PgHandle, filter: PayingCountFilter): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.ruleId, filter.ruleId),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        filter.userId === undefined ? undefined : eq(reputationTransactions.userId, filter.userId),
        filter.actorId === undefined
          ? undefined
          : eq(reputationTransactions.createdByUserId, filter.actorId),
        filter.since === undefined ? undefined : gt(reputationTransactions.createdAt, filter.since),
      ),
    );
  return row?.total ?? 0;
}

/** Rows one application reported since `since`: the velocity an anomaly alert reads. */
export async function countByApplicationSince(
  db: PgHandle,
  applicationId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.applicationId, applicationId),
        gt(reputationTransactions.createdAt, since),
      ),
    );
  return row?.total ?? 0;
}

/** Rows one source gave one person since `since`. */
export async function countByUserAndSourceSince(
  db: PgHandle,
  userId: string,
  sourceGroupId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.userId, userId),
        eq(reputationTransactions.sourceGroupId, sourceGroupId),
        gt(reputationTransactions.createdAt, since),
      ),
    );
  return row?.total ?? 0;
}

/**
 * Append a row. A collision on the idempotency key inserts nothing and returns
 * `null`: the index is the arbiter, so two concurrent retries cannot both pay.
 */
export async function insertTransaction(
  tx: PgTransactionHandle,
  values: NewReputationTransaction,
): Promise<ReputationTransactionRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .insert(reputationTransactions)
    .values(values)
    .onConflictDoNothing({
      target: [reputationTransactions.applicationId, reputationTransactions.sourceEventId],
    })
    .returning();
  return row ?? null;
}

/** The compensating row that reverses `originalId`, if one exists. */
export async function findReversalOf(
  db: PgHandle,
  originalId: string,
): Promise<ReputationTransactionRow | null> {
  const [row] = await db
    .select()
    .from(reputationTransactions)
    .where(eq(reputationTransactions.reversedTransactionId, originalId))
    .limit(1);
  return row ?? null;
}

/**
 * Flip an `active` original to `reversed`. Returns `null` when it was not active:
 * somebody reversed it first, and the caller reads that reversal instead of
 * writing a second one.
 */
export async function markReversed(
  tx: PgTransactionHandle,
  id: string,
  review: { reviewedByUserId: string | null; reviewedAt: Date; reason?: string },
): Promise<ReputationTransactionRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .update(reputationTransactions)
    .set({
      status: 'reversed',
      reviewedByUserId: review.reviewedByUserId,
      reviewedAt: review.reviewedAt,
      ...(review.reason ? { reason: review.reason } : {}),
    })
    .where(and(eq(reputationTransactions.id, id), eq(reputationTransactions.status, 'active')))
    .returning();
  return row ?? null;
}

/** Every line of one person's ledger, for the balance recomputation. */
export async function ledgerLinesOf(db: PgHandle, userId: string): Promise<LedgerLine[]> {
  return db
    .select({
      id: reputationTransactions.id,
      points: reputationTransactions.points,
      ruleId: reputationTransactions.ruleId,
      category: reputationTransactions.category,
      status: reputationTransactions.status,
      sourceActionType: reputationTransactions.sourceActionType,
      reversedTransactionId: reputationTransactions.reversedTransactionId,
      createdAt: reputationTransactions.createdAt,
    })
    .from(reputationTransactions)
    .where(eq(reputationTransactions.userId, userId));
}

/** One page of a person's ledger, newest first, and the full count. */
export async function pageTransactions(
  db: PgHandle,
  userId: string,
  limit: number,
  offset: number,
): Promise<{ items: ReputationTransactionRow[]; total: number }> {
  const [items, totals] = await Promise.all([
    db
      .select()
      .from(reputationTransactions)
      .where(eq(reputationTransactions.userId, userId))
      .orderBy(desc(reputationTransactions.createdAt), desc(reputationTransactions.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: count() })
      .from(reputationTransactions)
      .where(eq(reputationTransactions.userId, userId)),
  ]);
  return { items, total: totals[0]?.total ?? 0 };
}

export async function findBalance(
  db: PgHandle,
  userId: string,
): Promise<ReputationBalanceRow | null> {
  const [row] = await db
    .select()
    .from(reputationBalances)
    .where(eq(reputationBalances.userId, userId))
    .limit(1);
  return row ?? null;
}

export async function upsertBalance(
  tx: PgTransactionHandle,
  userId: string,
  columns: BalanceSnapshot,
): Promise<ReputationBalanceRow> {
  requireTransaction(tx);
  const [row] = await tx
    .insert(reputationBalances)
    .values({ userId, ...columns })
    .onConflictDoUpdate({
      target: reputationBalances.userId,
      set: { ...columns, updatedAt: new Date() },
    })
    .returning();
  /* v8 ignore next -- an upsert always returns its row. */
  if (!row) throw new Error('A reputation balance upsert returned no row.');
  return row;
}

export async function findSubject(
  db: PgHandle,
  userId: string,
): Promise<ReputationSubjectRow | null> {
  const [row] = await db
    .select()
    .from(reputationSubjects)
    .where(eq(reputationSubjects.userId, userId))
    .limit(1);
  return row ?? null;
}

/** Record the verification fact, from the ledger. Never overwrites Oxy's own statement. */
export async function setVerifiedFromLedger(
  tx: PgTransactionHandle,
  userId: string,
  verified: boolean,
): Promise<void> {
  requireTransaction(tx);
  if (verified) {
    await tx
      .insert(reputationSubjects)
      .values({ userId, verified: true, verifiedSource: 'ledger' })
      .onConflictDoUpdate({
        target: reputationSubjects.userId,
        set: { verified: true, updatedAt: new Date() },
        // A flag Oxy set stays Oxy's: only a ledger-sourced or unset fact is touched.
        setWhere: or(
          eq(reputationSubjects.verified, false),
          eq(reputationSubjects.verifiedSource, 'ledger'),
        ),
      });
    return;
  }
  await tx
    .update(reputationSubjects)
    .set({ verified: false, verifiedSource: null, updatedAt: new Date() })
    .where(
      and(eq(reputationSubjects.userId, userId), eq(reputationSubjects.verifiedSource, 'ledger')),
    );
}

export interface ReputationErasureCounts {
  readonly transactionsDeleted: number;
  readonly actorsDetached: number;
  readonly balancesDeleted: number;
  readonly subjectsDeleted: number;
}

/**
 * Erase one person's reputation (`account.deleted`).
 *
 * The ledger is about the subject, so their rows, their balance and their
 * verification fact go. Their id on SOMEONE ELSE's row (the actor who caused it,
 * the principal who reversed it) is detached first rather than the row deleted:
 * NULL there already means "no attributed actor", and deleting a stranger's ledger
 * row because someone exercised erasure would be wrong.
 */
export async function eraseReputationSubject(
  tx: PgTransactionHandle,
  userId: string,
): Promise<ReputationErasureCounts> {
  requireTransaction(tx);
  const created = await tx
    .update(reputationTransactions)
    .set({ createdByUserId: null })
    .where(eq(reputationTransactions.createdByUserId, userId))
    .returning({ id: reputationTransactions.id });
  const reviewed = await tx
    .update(reputationTransactions)
    .set({ reviewedByUserId: null })
    .where(eq(reputationTransactions.reviewedByUserId, userId))
    .returning({ id: reputationTransactions.id });
  const transactions = await tx
    .delete(reputationTransactions)
    .where(eq(reputationTransactions.userId, userId))
    .returning({ id: reputationTransactions.id });
  const balances = await tx
    .delete(reputationBalances)
    .where(eq(reputationBalances.userId, userId))
    .returning({ userId: reputationBalances.userId });
  const subjects = await tx
    .delete(reputationSubjects)
    .where(eq(reputationSubjects.userId, userId))
    .returning({ userId: reputationSubjects.userId });
  return {
    transactionsDeleted: transactions.length,
    actorsDetached: created.length + reviewed.length,
    balancesDeleted: balances.length,
    subjectsDeleted: subjects.length,
  };
}
