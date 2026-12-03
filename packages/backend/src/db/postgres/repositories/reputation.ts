import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import {
  reputationAccountLinks,
  reputationBalances,
  reputationConsents,
  reputationFlags,
  reputationSettings,
  reputationSubjects,
  reputationTenantTerms,
  reputationTransactions,
  type ReputationBalanceRow,
  type ReputationSubjectRow,
  type ReputationTransactionRow,
} from '../schema/reputation';
import type { BalanceSnapshot, LedgerLine } from '../../../modules/reputation/balance';
import { regionCondition, requireRegionEligibleForWrite } from '../../../modules/reputation/region';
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

/** Positive points one person got from one source since `since`: what per-source decay reads. */
export async function sumPositiveFromSource(
  db: PgHandle,
  userId: string,
  sourceGroupId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({
      total: sql<string>`coalesce(sum(${reputationTransactions.points}), 0)`,
    })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.userId, userId),
        eq(reputationTransactions.sourceGroupId, sourceGroupId),
        eq(reputationTransactions.status, 'active'),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        gt(reputationTransactions.createdAt, since),
      ),
    );
  return Number(row?.total ?? 0);
}

/**
 * Paying awards of a rule between two people, EITHER way round, since `since`. Each
 * person is given as every account of theirs.
 */
export async function countPairPaying(
  db: PgHandle,
  ruleId: string,
  first: readonly string[],
  second: readonly string[],
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.ruleId, ruleId),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        gt(reputationTransactions.createdAt, since),
        or(
          and(
            inArray(reputationTransactions.userId, [...first]),
            inArray(reputationTransactions.createdByUserId, [...second]),
          ),
          and(
            inArray(reputationTransactions.userId, [...second]),
            inArray(reputationTransactions.createdByUserId, [...first]),
          ),
        ),
      ),
    );
  return row?.total ?? 0;
}

/** Paying awards of a rule to a person about one entity, ever. */
export async function countPayingOnTarget(
  db: PgHandle,
  ruleId: string,
  userId: string,
  targetEntityId: string,
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.ruleId, ruleId),
        eq(reputationTransactions.userId, userId),
        eq(reputationTransactions.targetEntityId, targetEntityId),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
      ),
    );
  return row?.total ?? 0;
}

/** Points a person has LOST under a rule since `since`, as a positive figure. */
export async function sumDeductions(
  db: PgHandle,
  userId: string,
  ruleId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(-sum(${reputationTransactions.points}), 0)` })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.userId, userId),
        eq(reputationTransactions.ruleId, ruleId),
        eq(reputationTransactions.status, 'active'),
        lt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        gt(reputationTransactions.createdAt, since),
      ),
    );
  return Number(row?.total ?? 0);
}

/** When this person first appears in the ledger or as a known subject, or null. */
export async function firstSeenAt(db: PgHandle, userId: string): Promise<Date | null> {
  const [row] = (await db.execute<{ first: string | null }>(sql`
    select least(
      (select min(created_at) from reputation_transactions where user_id = ${userId}),
      (select min(created_at) from reputation_subjects where user_id = ${userId})
    ) as first`)) as unknown as { first: string | null }[];
  return row?.first ? new Date(row.first) : null;
}

/** Who attended an event, as attested by its organizer. */
export async function attendeesOf(
  db: PgHandle,
  attendanceRuleId: string,
  eventId: string,
  organizerId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: reputationTransactions.userId })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.ruleId, attendanceRuleId),
        eq(reputationTransactions.targetEntityId, eventId),
        eq(reputationTransactions.createdByUserId, organizerId),
        eq(reputationTransactions.status, 'active'),
        isNull(reputationTransactions.reversedTransactionId),
        await regionCondition(db, reputationTransactions.userId),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * Which of `others` is NOT independent of `person`: any gain either gave the other
 * since `since`, other than the attendance being checked (a reciprocal partner), or a
 * vouch between them at any time (a voucher or vouchee).
 */
export async function dependentsOf(
  db: PgHandle,
  person: string,
  others: readonly string[],
  since: Date,
  exceptRuleId: string,
): Promise<Set<string>> {
  if (others.length === 0) return new Set();
  const rows = await db
    .select({
      userId: reputationTransactions.userId,
      actorId: reputationTransactions.createdByUserId,
    })
    .from(reputationTransactions)
    .where(
      and(
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        or(
          and(
            eq(reputationTransactions.userId, person),
            inArray(reputationTransactions.createdByUserId, [...others]),
          ),
          and(
            eq(reputationTransactions.createdByUserId, person),
            inArray(reputationTransactions.userId, [...others]),
          ),
        ),
        or(
          and(
            gt(reputationTransactions.createdAt, since),
            ne(reputationTransactions.ruleId, exceptRuleId),
          ),
          inArray(reputationTransactions.ruleId, ['vouched_in_person', 'personhood_vouched']),
        ),
      ),
    );
  return new Set(rows.map((row) => (row.userId === person ? (row.actorId as string) : row.userId)));
}

/** Verified people among `userIds`. */
export async function verifiedAmong(
  db: PgHandle,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: reputationSubjects.userId })
    .from(reputationSubjects)
    .where(
      and(eq(reputationSubjects.verified, true), inArray(reputationSubjects.userId, [...userIds])),
    );
  return new Set(rows.map((row) => row.userId));
}

/** Every gain somebody caused since `since`: the edges of the reciprocity graph. */
export async function actorEdgesSince(
  db: PgHandle,
  since: Date,
  minRulesVersion: number,
): Promise<{ id: string; userId: string; actorId: string; points: number }[]> {
  const rows = await db
    .select({
      id: reputationTransactions.id,
      userId: reputationTransactions.userId,
      actorId: reputationTransactions.createdByUserId,
      points: reputationTransactions.points,
    })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.status, 'active'),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        isNotNull(reputationTransactions.createdByUserId),
        gt(reputationTransactions.createdAt, since),
        gte(reputationTransactions.rulesVersion, minRulesVersion),
        await regionCondition(db, reputationTransactions.userId),
        await regionCondition(db, reputationTransactions.createdByUserId),
      ),
    );
  return rows.map((row) => ({ ...row, actorId: row.actorId as string }));
}

/** Verified people a source gave a live row to since `since`: its verified active users. */
export async function verifiedUsersOfSourceSince(
  db: PgHandle,
  sourceGroupId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(distinct ${reputationTransactions.userId})::int` })
    .from(reputationTransactions)
    .innerJoin(reputationSubjects, eq(reputationSubjects.userId, reputationTransactions.userId))
    .where(
      and(
        eq(reputationTransactions.sourceGroupId, sourceGroupId),
        eq(reputationTransactions.status, 'active'),
        eq(reputationSubjects.verified, true),
        gt(reputationTransactions.createdAt, since),
        await regionCondition(db, reputationTransactions.userId),
      ),
    );
  return row?.total ?? 0;
}

/** Live gains of one source, newest last: what a fraud finding reverses. */
export async function liveGainsOfSource(
  db: PgHandle,
  sourceGroupId: string,
): Promise<{ id: string }[]> {
  return db
    .select({ id: reputationTransactions.id })
    .from(reputationTransactions)
    .where(
      and(
        eq(reputationTransactions.sourceGroupId, sourceGroupId),
        eq(reputationTransactions.status, 'active'),
        gt(reputationTransactions.points, 0),
        isNull(reputationTransactions.reversedTransactionId),
        await regionCondition(db, reputationTransactions.userId),
      ),
    );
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
 *
 * Every row this service writes passes here, so the region gate is asked here too,
 * of everybody the row names, whatever a caller already checked.
 */
export async function insertTransaction(
  tx: PgTransactionHandle,
  values: NewReputationTransaction,
): Promise<ReputationTransactionRow | null> {
  requireTransaction(tx);
  await requireRegionEligibleForWrite(
    tx,
    values.userId,
    values.createdByUserId,
    values.targetEntityType === 'user' ? values.targetEntityId : null,
  );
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
      expiresAt: reputationTransactions.expiresAt,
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
  readonly consentsDeleted: number;
  readonly flagsDeleted: number;
  readonly recordersReplaced: number;
  readonly linksDeleted: number;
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
  /** What replaces the id of a staff member who recorded a switch or signed terms. */
  standIn: string,
): Promise<ReputationErasureCounts> {
  requireTransaction(tx);
  // The record of a switch or of signed terms stays; who recorded it is replaced.
  const settingsBy = await tx
    .update(reputationSettings)
    .set({ updatedBy: standIn })
    .where(eq(reputationSettings.updatedBy, userId))
    .returning({ id: reputationSettings.id });
  const termsBy = await tx
    .update(reputationTenantTerms)
    .set({ recordedByOxyUserId: standIn })
    .where(eq(reputationTenantTerms.recordedByOxyUserId, userId))
    .returning({ applicationId: reputationTenantTerms.applicationId });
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
  const consents = await tx
    .delete(reputationConsents)
    .where(eq(reputationConsents.userId, userId))
    .returning({ userId: reputationConsents.userId });
  const flags = await tx
    .delete(reputationFlags)
    .where(eq(reputationFlags.subjectUserId, userId))
    .returning({ id: reputationFlags.id });
  const links = await tx
    .delete(reputationAccountLinks)
    .where(
      or(
        eq(reputationAccountLinks.userId, userId),
        eq(reputationAccountLinks.linkedUserId, userId),
      ),
    )
    .returning({ userId: reputationAccountLinks.userId });
  return {
    linksDeleted: links.length,
    transactionsDeleted: transactions.length,
    actorsDetached: created.length + reviewed.length,
    balancesDeleted: balances.length,
    subjectsDeleted: subjects.length,
    consentsDeleted: consents.length,
    flagsDeleted: flags.length,
    recordersReplaced: settingsBy.length + termsBy.length,
  };
}
