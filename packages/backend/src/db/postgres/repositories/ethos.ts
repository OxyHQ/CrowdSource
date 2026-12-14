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
  ethosAccountLinks,
  ethosBalances,
  ethosConsents,
  ethosFlags,
  ethosSettings,
  ethosSubjects,
  ethosTenantTerms,
  ethosTransactions,
  type EthosBalanceRow,
  type EthosSubjectRow,
  type EthosTransactionRow,
} from '../schema/ethos';
import type { BalanceSnapshot, LedgerLine } from '../../../modules/ethos/balance';
import { regionCondition, requireRegionEligibleForWrite } from '../../../modules/ethos/region';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * The Ethos ledger's storage, UNSCOPED by design.
 *
 * A person belongs to no application, so these tables carry no tenant and no row
 * security (`tableRegistry.ts` files them as `tenant_attributed_not_tenant_owned`).
 * Nothing here takes an application's identity as a filter; what an application
 * may READ is decided one layer up, in `modules/ethos/access.ts`, and the
 * only caller of this file is `modules/ethos/ethos.service.ts`.
 *
 * Every function that writes takes a TRANSACTION handle, so an award, its balance
 * recomputation and the verification fact it implies commit together or not at
 * all. The ledger and its cache disagreeing is the one failure this design must
 * not be able to produce.
 */

export type NewEthosTransaction = typeof ethosTransactions.$inferInsert;

/** The row holding an (application, source event) idempotency slot, or null. */
export async function findBySourceEvent(
  db: PgHandle,
  applicationId: string,
  sourceEventId: string,
): Promise<EthosTransactionRow | null> {
  const [row] = await db
    .select()
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.applicationId, applicationId),
        eq(ethosTransactions.sourceEventId, sourceEventId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function findTransactionById(
  db: PgHandle,
  id: string,
): Promise<EthosTransactionRow | null> {
  const [row] = await db
    .select()
    .from(ethosTransactions)
    .where(eq(ethosTransactions.id, id))
    .limit(1);
  return row ?? null;
}

/** Any row of this rule for this person, a reversed one included: it was earned. */
export async function findEarned(
  db: PgHandle,
  userId: string,
  ruleId: string,
): Promise<EthosTransactionRow | null> {
  const [row] = await db
    .select()
    .from(ethosTransactions)
    .where(and(eq(ethosTransactions.userId, userId), eq(ethosTransactions.ruleId, ruleId)))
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
    .select({ id: ethosTransactions.id })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.userId, userId),
        eq(ethosTransactions.ruleId, ruleId),
        eq(ethosTransactions.status, 'active'),
        gt(ethosTransactions.createdAt, since),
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
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.ruleId, filter.ruleId),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        filter.userId === undefined ? undefined : eq(ethosTransactions.userId, filter.userId),
        filter.actorId === undefined
          ? undefined
          : eq(ethosTransactions.createdByUserId, filter.actorId),
        filter.since === undefined ? undefined : gt(ethosTransactions.createdAt, filter.since),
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
      total: sql<string>`coalesce(sum(${ethosTransactions.points}), 0)`,
    })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.userId, userId),
        eq(ethosTransactions.sourceGroupId, sourceGroupId),
        eq(ethosTransactions.status, 'active'),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        gt(ethosTransactions.createdAt, since),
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
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.ruleId, ruleId),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        gt(ethosTransactions.createdAt, since),
        or(
          and(
            inArray(ethosTransactions.userId, [...first]),
            inArray(ethosTransactions.createdByUserId, [...second]),
          ),
          and(
            inArray(ethosTransactions.userId, [...second]),
            inArray(ethosTransactions.createdByUserId, [...first]),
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
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.ruleId, ruleId),
        eq(ethosTransactions.userId, userId),
        eq(ethosTransactions.targetEntityId, targetEntityId),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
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
    .select({ total: sql<string>`coalesce(-sum(${ethosTransactions.points}), 0)` })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.userId, userId),
        eq(ethosTransactions.ruleId, ruleId),
        eq(ethosTransactions.status, 'active'),
        lt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        gt(ethosTransactions.createdAt, since),
      ),
    );
  return Number(row?.total ?? 0);
}

/** When this person first appears in the ledger or as a known subject, or null. */
export async function firstSeenAt(db: PgHandle, userId: string): Promise<Date | null> {
  const [row] = (await db.execute<{ first: string | null }>(sql`
    select least(
      (select min(created_at) from ethos_transactions where user_id = ${userId}),
      (select min(created_at) from ethos_subjects where user_id = ${userId})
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
    .selectDistinct({ userId: ethosTransactions.userId })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.ruleId, attendanceRuleId),
        eq(ethosTransactions.targetEntityId, eventId),
        eq(ethosTransactions.createdByUserId, organizerId),
        eq(ethosTransactions.status, 'active'),
        isNull(ethosTransactions.reversedTransactionId),
        await regionCondition(db, ethosTransactions.userId),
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
      userId: ethosTransactions.userId,
      actorId: ethosTransactions.createdByUserId,
    })
    .from(ethosTransactions)
    .where(
      and(
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        or(
          and(
            eq(ethosTransactions.userId, person),
            inArray(ethosTransactions.createdByUserId, [...others]),
          ),
          and(
            eq(ethosTransactions.createdByUserId, person),
            inArray(ethosTransactions.userId, [...others]),
          ),
        ),
        or(
          and(gt(ethosTransactions.createdAt, since), ne(ethosTransactions.ruleId, exceptRuleId)),
          inArray(ethosTransactions.ruleId, ['vouched_in_person', 'personhood_vouched']),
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
    .select({ userId: ethosSubjects.userId })
    .from(ethosSubjects)
    .where(and(eq(ethosSubjects.verified, true), inArray(ethosSubjects.userId, [...userIds])));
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
      id: ethosTransactions.id,
      userId: ethosTransactions.userId,
      actorId: ethosTransactions.createdByUserId,
      points: ethosTransactions.points,
    })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.status, 'active'),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        isNotNull(ethosTransactions.createdByUserId),
        gt(ethosTransactions.createdAt, since),
        gte(ethosTransactions.rulesVersion, minRulesVersion),
        await regionCondition(db, ethosTransactions.userId),
        await regionCondition(db, ethosTransactions.createdByUserId),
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
    .select({ total: sql<number>`count(distinct ${ethosTransactions.userId})::int` })
    .from(ethosTransactions)
    .innerJoin(ethosSubjects, eq(ethosSubjects.userId, ethosTransactions.userId))
    .where(
      and(
        eq(ethosTransactions.sourceGroupId, sourceGroupId),
        eq(ethosTransactions.status, 'active'),
        eq(ethosSubjects.verified, true),
        gt(ethosTransactions.createdAt, since),
        await regionCondition(db, ethosTransactions.userId),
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
    .select({ id: ethosTransactions.id })
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.sourceGroupId, sourceGroupId),
        eq(ethosTransactions.status, 'active'),
        gt(ethosTransactions.points, 0),
        isNull(ethosTransactions.reversedTransactionId),
        await regionCondition(db, ethosTransactions.userId),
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
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.applicationId, applicationId),
        gt(ethosTransactions.createdAt, since),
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
    .from(ethosTransactions)
    .where(
      and(
        eq(ethosTransactions.userId, userId),
        eq(ethosTransactions.sourceGroupId, sourceGroupId),
        gt(ethosTransactions.createdAt, since),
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
  values: NewEthosTransaction,
): Promise<EthosTransactionRow | null> {
  requireTransaction(tx);
  await requireRegionEligibleForWrite(
    tx,
    values.userId,
    values.createdByUserId,
    values.targetEntityType === 'user' ? values.targetEntityId : null,
  );
  const [row] = await tx
    .insert(ethosTransactions)
    .values(values)
    .onConflictDoNothing({
      target: [ethosTransactions.applicationId, ethosTransactions.sourceEventId],
    })
    .returning();
  return row ?? null;
}

/** The compensating row that reverses `originalId`, if one exists. */
export async function findReversalOf(
  db: PgHandle,
  originalId: string,
): Promise<EthosTransactionRow | null> {
  const [row] = await db
    .select()
    .from(ethosTransactions)
    .where(eq(ethosTransactions.reversedTransactionId, originalId))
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
): Promise<EthosTransactionRow | null> {
  requireTransaction(tx);
  const [row] = await tx
    .update(ethosTransactions)
    .set({
      status: 'reversed',
      reviewedByUserId: review.reviewedByUserId,
      reviewedAt: review.reviewedAt,
      ...(review.reason ? { reason: review.reason } : {}),
    })
    .where(and(eq(ethosTransactions.id, id), eq(ethosTransactions.status, 'active')))
    .returning();
  return row ?? null;
}

/** Every line of one person's ledger, for the balance recomputation. */
export async function ledgerLinesOf(db: PgHandle, userId: string): Promise<LedgerLine[]> {
  return db
    .select({
      id: ethosTransactions.id,
      points: ethosTransactions.points,
      ruleId: ethosTransactions.ruleId,
      category: ethosTransactions.category,
      status: ethosTransactions.status,
      sourceActionType: ethosTransactions.sourceActionType,
      reversedTransactionId: ethosTransactions.reversedTransactionId,
      createdAt: ethosTransactions.createdAt,
      expiresAt: ethosTransactions.expiresAt,
    })
    .from(ethosTransactions)
    .where(eq(ethosTransactions.userId, userId));
}

/** One page of a person's ledger, newest first, and the full count. */
export async function pageTransactions(
  db: PgHandle,
  userId: string,
  limit: number,
  offset: number,
): Promise<{ items: EthosTransactionRow[]; total: number }> {
  const [items, totals] = await Promise.all([
    db
      .select()
      .from(ethosTransactions)
      .where(eq(ethosTransactions.userId, userId))
      .orderBy(desc(ethosTransactions.createdAt), desc(ethosTransactions.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: count() })
      .from(ethosTransactions)
      .where(eq(ethosTransactions.userId, userId)),
  ]);
  return { items, total: totals[0]?.total ?? 0 };
}

export async function findBalance(db: PgHandle, userId: string): Promise<EthosBalanceRow | null> {
  const [row] = await db
    .select()
    .from(ethosBalances)
    .where(eq(ethosBalances.userId, userId))
    .limit(1);
  return row ?? null;
}

export async function upsertBalance(
  tx: PgTransactionHandle,
  userId: string,
  columns: BalanceSnapshot,
): Promise<EthosBalanceRow> {
  requireTransaction(tx);
  const [row] = await tx
    .insert(ethosBalances)
    .values({ userId, ...columns })
    .onConflictDoUpdate({
      target: ethosBalances.userId,
      set: { ...columns, updatedAt: new Date() },
    })
    .returning();
  /* v8 ignore next -- an upsert always returns its row. */
  if (!row) throw new Error('An Ethos balance upsert returned no row.');
  return row;
}

export async function findSubject(db: PgHandle, userId: string): Promise<EthosSubjectRow | null> {
  const [row] = await db
    .select()
    .from(ethosSubjects)
    .where(eq(ethosSubjects.userId, userId))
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
      .insert(ethosSubjects)
      .values({ userId, verified: true, verifiedSource: 'ledger' })
      .onConflictDoUpdate({
        target: ethosSubjects.userId,
        set: { verified: true, updatedAt: new Date() },
        // A flag Oxy set stays Oxy's: only a ledger-sourced or unset fact is touched.
        setWhere: or(eq(ethosSubjects.verified, false), eq(ethosSubjects.verifiedSource, 'ledger')),
      });
    return;
  }
  await tx
    .update(ethosSubjects)
    .set({ verified: false, verifiedSource: null, updatedAt: new Date() })
    .where(and(eq(ethosSubjects.userId, userId), eq(ethosSubjects.verifiedSource, 'ledger')));
}

export interface EthosErasureCounts {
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
 * Erase one person's Ethos (`account.deleted`).
 *
 * The ledger is about the subject, so their rows, their balance and their
 * verification fact go. Their id on SOMEONE ELSE's row (the actor who caused it,
 * the principal who reversed it) is detached first rather than the row deleted:
 * NULL there already means "no attributed actor", and deleting a stranger's ledger
 * row because someone exercised erasure would be wrong.
 */
export async function eraseEthosSubject(
  tx: PgTransactionHandle,
  userId: string,
  /** What replaces the id of a staff member who recorded a switch or signed terms. */
  standIn: string,
): Promise<EthosErasureCounts> {
  requireTransaction(tx);
  // The record of a switch or of signed terms stays; who recorded it is replaced.
  const settingsBy = await tx
    .update(ethosSettings)
    .set({ updatedBy: standIn })
    .where(eq(ethosSettings.updatedBy, userId))
    .returning({ id: ethosSettings.id });
  const termsBy = await tx
    .update(ethosTenantTerms)
    .set({ recordedByOxyUserId: standIn })
    .where(eq(ethosTenantTerms.recordedByOxyUserId, userId))
    .returning({ applicationId: ethosTenantTerms.applicationId });
  const created = await tx
    .update(ethosTransactions)
    .set({ createdByUserId: null })
    .where(eq(ethosTransactions.createdByUserId, userId))
    .returning({ id: ethosTransactions.id });
  const reviewed = await tx
    .update(ethosTransactions)
    .set({ reviewedByUserId: null })
    .where(eq(ethosTransactions.reviewedByUserId, userId))
    .returning({ id: ethosTransactions.id });
  const transactions = await tx
    .delete(ethosTransactions)
    .where(eq(ethosTransactions.userId, userId))
    .returning({ id: ethosTransactions.id });
  const balances = await tx
    .delete(ethosBalances)
    .where(eq(ethosBalances.userId, userId))
    .returning({ userId: ethosBalances.userId });
  const subjects = await tx
    .delete(ethosSubjects)
    .where(eq(ethosSubjects.userId, userId))
    .returning({ userId: ethosSubjects.userId });
  const consents = await tx
    .delete(ethosConsents)
    .where(eq(ethosConsents.userId, userId))
    .returning({ userId: ethosConsents.userId });
  const flags = await tx
    .delete(ethosFlags)
    .where(eq(ethosFlags.subjectUserId, userId))
    .returning({ id: ethosFlags.id });
  const links = await tx
    .delete(ethosAccountLinks)
    .where(or(eq(ethosAccountLinks.userId, userId), eq(ethosAccountLinks.linkedUserId, userId)))
    .returning({ userId: ethosAccountLinks.userId });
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
