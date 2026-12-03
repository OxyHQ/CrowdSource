import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import {
  reputationAccountLinks,
  reputationConsents,
  reputationJobRuns,
  reputationSubjects,
  reputationFlags,
  reputationSourceWeights,
  reputationTenantTerms,
  reputationTransactions,
  type ReputationSourceWeightRow,
} from '../schema/reputation';
import { applications } from '../schema/tenancy';
import { regionCondition } from '../../../modules/reputation/region';
import type { PgHandle, PgTransactionHandle } from '../withTenant';

/**
 * Storage for what decides how much the ledger TRUSTS a source, and who may read:
 * source weights, integrity flags, a person's consents and a tenant's signed terms.
 * Unscoped by design (see `tableRegistry.ts`); `reputation.ts` holds the ledger.
 */

// ── Source weights ───────────────────────────────────────────────────────────

export async function findSourceWeight(
  db: PgHandle,
  sourceGroupId: string,
  context: ReputationSourceWeightRow['context'],
): Promise<ReputationSourceWeightRow | null> {
  const [row] = await db
    .select()
    .from(reputationSourceWeights)
    .where(
      and(
        eq(reputationSourceWeights.sourceGroupId, sourceGroupId),
        eq(reputationSourceWeights.context, context),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listSourceWeights(
  db: PgHandle,
  sourceGroupId: string,
): Promise<ReputationSourceWeightRow[]> {
  return db
    .select()
    .from(reputationSourceWeights)
    .where(eq(reputationSourceWeights.sourceGroupId, sourceGroupId))
    .orderBy(asc(reputationSourceWeights.context));
}

export async function upsertSourceWeight(
  db: PgHandle,
  values: typeof reputationSourceWeights.$inferInsert,
): Promise<void> {
  const { sourceGroupId: _source, context: _context, ...columns } = values;
  await db
    .insert(reputationSourceWeights)
    .values(values)
    .onConflictDoUpdate({
      target: [reputationSourceWeights.sourceGroupId, reputationSourceWeights.context],
      set: { ...columns, updatedAt: new Date() },
    });
}

/** Per (source, category): how many of its rows were reviewed, and how many survived. */
export async function reviewCountsBySource(db: PgHandle): Promise<
  {
    sourceGroupId: string;
    context: ReputationSourceWeightRow['context'];
    reviewed: number;
    upheld: number;
    firstAt: Date;
  }[]
> {
  const rows = await db
    .select({
      sourceGroupId: reputationTransactions.sourceGroupId,
      context: reputationTransactions.sourceContext,
      // Reviewed: a jury decision stands behind the row, or something reversed it.
      reviewed: sql<number>`count(*) filter (where ${reputationTransactions.decisionId} is not null or ${reputationTransactions.status} = 'reversed')::int`,
      upheld: sql<number>`count(*) filter (where ${reputationTransactions.decisionId} is not null and ${reputationTransactions.status} = 'active')::int`,
      firstAt: sql<string>`min(${reputationTransactions.createdAt})`,
    })
    .from(reputationTransactions)
    .where(
      and(
        isNull(reputationTransactions.reversedTransactionId),
        sql`${reputationTransactions.sourceGroupId} is not null and ${reputationTransactions.sourceContext} is not null`,
        await regionCondition(db, reputationTransactions.userId),
      ),
    )
    .groupBy(reputationTransactions.sourceGroupId, reputationTransactions.sourceContext);
  return rows.map((row) => ({
    sourceGroupId: row.sourceGroupId as string,
    context: row.context as ReputationSourceWeightRow['context'],
    reviewed: row.reviewed,
    upheld: row.upheld,
    firstAt: new Date(row.firstAt),
  }));
}

// ── Flags ────────────────────────────────────────────────────────────────────

export async function insertFlag(
  db: PgHandle,
  values: typeof reputationFlags.$inferInsert,
): Promise<void> {
  await db.insert(reputationFlags).values(values);
}

// ── Consents ─────────────────────────────────────────────────────────────────

export async function findConsent(db: PgHandle, userId: string, applicationId: string) {
  const [row] = await db
    .select()
    .from(reputationConsents)
    .where(
      and(
        eq(reputationConsents.userId, userId),
        eq(reputationConsents.applicationId, applicationId),
        isNull(reputationConsents.revokedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listConsents(db: PgHandle, userId: string) {
  return db
    .select()
    .from(reputationConsents)
    .where(and(eq(reputationConsents.userId, userId), isNull(reputationConsents.revokedAt)))
    .orderBy(asc(reputationConsents.applicationId));
}

export async function upsertConsent(
  db: PgHandle,
  userId: string,
  applicationId: string,
  purposes: string[],
  now: Date,
): Promise<void> {
  await db
    .insert(reputationConsents)
    .values({ userId, applicationId, purposes, grantedAt: now })
    .onConflictDoUpdate({
      target: [reputationConsents.userId, reputationConsents.applicationId],
      set: { purposes, grantedAt: now, revokedAt: null, updatedAt: now },
    });
}

export async function revokeConsent(
  db: PgHandle,
  userId: string,
  applicationId: string,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(reputationConsents)
    .set({ revokedAt: now, updatedAt: now })
    .where(
      and(
        eq(reputationConsents.userId, userId),
        eq(reputationConsents.applicationId, applicationId),
        isNull(reputationConsents.revokedAt),
      ),
    )
    .returning({ userId: reputationConsents.userId });
  return rows.length > 0;
}

// ── Signed terms ─────────────────────────────────────────────────────────────

export async function findTenantTerms(db: PgHandle, applicationId: string) {
  const [row] = await db
    .select()
    .from(reputationTenantTerms)
    .where(eq(reputationTenantTerms.applicationId, applicationId))
    .limit(1);
  return row ?? null;
}

export async function upsertTenantTerms(
  db: PgHandle,
  values: typeof reputationTenantTerms.$inferInsert,
): Promise<void> {
  const { applicationId: _id, ...columns } = values;
  await db
    .insert(reputationTenantTerms)
    .values(values)
    .onConflictDoUpdate({
      target: reputationTenantTerms.applicationId,
      set: { ...columns, updatedAt: new Date() },
    });
}

// ── Linked accounts ──────────────────────────────────────────────────────────

/** Replace everything reported as linked to `userId`, both ways round. */
export async function replaceAccountLinks(
  tx: PgTransactionHandle,
  userId: string,
  linkedUserIds: readonly string[],
): Promise<void> {
  await tx
    .delete(reputationAccountLinks)
    .where(
      or(
        eq(reputationAccountLinks.userId, userId),
        eq(reputationAccountLinks.linkedUserId, userId),
      ),
    );
  const others = [...new Set(linkedUserIds)].filter((id) => id !== userId);
  if (others.length === 0) return;
  await tx.insert(reputationAccountLinks).values(
    others.flatMap((other) => [
      { userId, linkedUserId: other, source: 'identity_signal' as const },
      { userId: other, linkedUserId: userId, source: 'identity_signal' as const },
    ]),
  );
}

/** Which of `others` are linked to `userId`. */
export async function linkedAmong(
  db: PgHandle,
  userId: string,
  others: readonly string[],
): Promise<Set<string>> {
  if (others.length === 0) return new Set();
  const rows = await db
    .select({ linkedUserId: reputationAccountLinks.linkedUserId })
    .from(reputationAccountLinks)
    .where(
      and(
        eq(reputationAccountLinks.userId, userId),
        inArray(reputationAccountLinks.linkedUserId, [...others]),
      ),
    );
  return new Set(rows.map((row) => row.linkedUserId));
}

/** Set the two identity bits on a person; an omitted one is left as it is. */
export async function setIdentityBits(
  tx: PgTransactionHandle,
  userId: string,
  bits: { readonly noDeductions?: boolean; readonly outsideEea?: boolean },
): Promise<void> {
  if (bits.noDeductions === undefined && bits.outsideEea === undefined) return;
  await tx
    .insert(reputationSubjects)
    .values({ userId, ...bits })
    .onConflictDoUpdate({
      target: reputationSubjects.userId,
      set: { ...bits, updatedAt: new Date() },
    });
}

// ── Scheduled jobs ───────────────────────────────────────────────────────────

/**
 * Take a job for this run: only when it is due and nobody holds a live lease, in
 * one statement, so two tasks never run it at once.
 */
export async function claimReputationJob(
  db: PgHandle,
  job: string,
  now: Date,
  everyMs: number,
  leaseMs: number,
): Promise<boolean> {
  await db
    .insert(reputationJobRuns)
    .values({ job })
    .onConflictDoNothing({ target: reputationJobRuns.job });
  const rows = await db
    .update(reputationJobRuns)
    .set({ leaseUntil: new Date(now.getTime() + leaseMs) })
    .where(
      and(
        eq(reputationJobRuns.job, job),
        or(isNull(reputationJobRuns.leaseUntil), lte(reputationJobRuns.leaseUntil, now)),
        or(
          isNull(reputationJobRuns.lastRunAt),
          lte(reputationJobRuns.lastRunAt, new Date(now.getTime() - everyMs)),
        ),
      ),
    )
    .returning({ job: reputationJobRuns.job });
  return rows.length > 0;
}

export async function finishReputationJob(db: PgHandle, job: string, ranAt: Date): Promise<void> {
  await db
    .update(reputationJobRuns)
    .set({ lastRunAt: ranAt, leaseUntil: null, updatedAt: ranAt })
    .where(eq(reputationJobRuns.job, job));
}

/** Whether an application of this id exists, for naming one in the settings record. */
export async function applicationExists(db: PgHandle, applicationId: string): Promise<boolean> {
  const [row] = await db
    .select({ applicationId: applications.applicationId })
    .from(applications)
    .where(eq(applications.applicationId, applicationId))
    .limit(1);
  return row !== undefined;
}
