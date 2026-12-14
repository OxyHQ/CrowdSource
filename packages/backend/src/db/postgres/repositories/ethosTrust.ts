import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import {
  ethosAccountLinks,
  ethosConsents,
  ethosJobRuns,
  ethosSubjects,
  ethosFlags,
  ethosSourceWeights,
  ethosTenantTerms,
  ethosTransactions,
  type EthosSourceWeightRow,
} from '../schema/ethos';
import { applications } from '../schema/tenancy';
import { regionCondition } from '../../../modules/ethos/region';
import type { PgHandle, PgTransactionHandle } from '../withTenant';

/**
 * Storage for what decides how much the ledger TRUSTS a source, and who may read:
 * source weights, integrity flags, a person's consents and a tenant's signed terms.
 * Unscoped by design (see `tableRegistry.ts`); `ethos.ts` holds the ledger.
 */

// ── Source weights ───────────────────────────────────────────────────────────

export async function findSourceWeight(
  db: PgHandle,
  sourceGroupId: string,
  context: EthosSourceWeightRow['context'],
): Promise<EthosSourceWeightRow | null> {
  const [row] = await db
    .select()
    .from(ethosSourceWeights)
    .where(
      and(
        eq(ethosSourceWeights.sourceGroupId, sourceGroupId),
        eq(ethosSourceWeights.context, context),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listSourceWeights(
  db: PgHandle,
  sourceGroupId: string,
): Promise<EthosSourceWeightRow[]> {
  return db
    .select()
    .from(ethosSourceWeights)
    .where(eq(ethosSourceWeights.sourceGroupId, sourceGroupId))
    .orderBy(asc(ethosSourceWeights.context));
}

export async function upsertSourceWeight(
  db: PgHandle,
  values: typeof ethosSourceWeights.$inferInsert,
): Promise<void> {
  const { sourceGroupId: _source, context: _context, ...columns } = values;
  await db
    .insert(ethosSourceWeights)
    .values(values)
    .onConflictDoUpdate({
      target: [ethosSourceWeights.sourceGroupId, ethosSourceWeights.context],
      set: { ...columns, updatedAt: new Date() },
    });
}

/** Per (source, category): how many of its rows were reviewed, and how many survived. */
export async function reviewCountsBySource(db: PgHandle): Promise<
  {
    sourceGroupId: string;
    context: EthosSourceWeightRow['context'];
    reviewed: number;
    upheld: number;
    firstAt: Date;
  }[]
> {
  const rows = await db
    .select({
      sourceGroupId: ethosTransactions.sourceGroupId,
      context: ethosTransactions.sourceContext,
      // Reviewed: a jury decision stands behind the row, or something reversed it.
      reviewed: sql<number>`count(*) filter (where ${ethosTransactions.decisionId} is not null or ${ethosTransactions.status} = 'reversed')::int`,
      upheld: sql<number>`count(*) filter (where ${ethosTransactions.decisionId} is not null and ${ethosTransactions.status} = 'active')::int`,
      firstAt: sql<string>`min(${ethosTransactions.createdAt})`,
    })
    .from(ethosTransactions)
    .where(
      and(
        isNull(ethosTransactions.reversedTransactionId),
        sql`${ethosTransactions.sourceGroupId} is not null and ${ethosTransactions.sourceContext} is not null`,
        await regionCondition(db, ethosTransactions.userId),
      ),
    )
    .groupBy(ethosTransactions.sourceGroupId, ethosTransactions.sourceContext);
  return rows.map((row) => ({
    sourceGroupId: row.sourceGroupId as string,
    context: row.context as EthosSourceWeightRow['context'],
    reviewed: row.reviewed,
    upheld: row.upheld,
    firstAt: new Date(row.firstAt),
  }));
}

// ── Flags ────────────────────────────────────────────────────────────────────

export async function insertFlag(
  db: PgHandle,
  values: typeof ethosFlags.$inferInsert,
): Promise<void> {
  await db.insert(ethosFlags).values(values);
}

// ── Consents ─────────────────────────────────────────────────────────────────

export async function findConsent(db: PgHandle, userId: string, applicationId: string) {
  const [row] = await db
    .select()
    .from(ethosConsents)
    .where(
      and(
        eq(ethosConsents.userId, userId),
        eq(ethosConsents.applicationId, applicationId),
        isNull(ethosConsents.revokedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listConsents(db: PgHandle, userId: string) {
  return db
    .select()
    .from(ethosConsents)
    .where(and(eq(ethosConsents.userId, userId), isNull(ethosConsents.revokedAt)))
    .orderBy(asc(ethosConsents.applicationId));
}

export async function upsertConsent(
  db: PgHandle,
  userId: string,
  applicationId: string,
  purposes: string[],
  now: Date,
): Promise<void> {
  await db
    .insert(ethosConsents)
    .values({ userId, applicationId, purposes, grantedAt: now })
    .onConflictDoUpdate({
      target: [ethosConsents.userId, ethosConsents.applicationId],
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
    .update(ethosConsents)
    .set({ revokedAt: now, updatedAt: now })
    .where(
      and(
        eq(ethosConsents.userId, userId),
        eq(ethosConsents.applicationId, applicationId),
        isNull(ethosConsents.revokedAt),
      ),
    )
    .returning({ userId: ethosConsents.userId });
  return rows.length > 0;
}

// ── Signed terms ─────────────────────────────────────────────────────────────

export async function findTenantTerms(db: PgHandle, applicationId: string) {
  const [row] = await db
    .select()
    .from(ethosTenantTerms)
    .where(eq(ethosTenantTerms.applicationId, applicationId))
    .limit(1);
  return row ?? null;
}

export async function upsertTenantTerms(
  db: PgHandle,
  values: typeof ethosTenantTerms.$inferInsert,
): Promise<void> {
  const { applicationId: _id, ...columns } = values;
  await db
    .insert(ethosTenantTerms)
    .values(values)
    .onConflictDoUpdate({
      target: ethosTenantTerms.applicationId,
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
    .delete(ethosAccountLinks)
    .where(or(eq(ethosAccountLinks.userId, userId), eq(ethosAccountLinks.linkedUserId, userId)));
  const others = [...new Set(linkedUserIds)].filter((id) => id !== userId);
  if (others.length === 0) return;
  await tx.insert(ethosAccountLinks).values(
    others.flatMap((other) => [
      { userId, linkedUserId: other, source: 'identity_signal' as const },
      { userId: other, linkedUserId: userId, source: 'identity_signal' as const },
    ]),
  );
}

/** The accounts reported as linked to any of `userIds`. */
export async function findLinkedUserIds(
  db: PgHandle,
  userIds: readonly string[],
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ linkedUserId: ethosAccountLinks.linkedUserId })
    .from(ethosAccountLinks)
    .where(inArray(ethosAccountLinks.userId, [...userIds]));
  return rows.map((row) => row.linkedUserId);
}

/** Set the two identity bits on a person; an omitted one is left as it is. */
export async function setIdentityBits(
  tx: PgTransactionHandle,
  userId: string,
  bits: { readonly noDeductions?: boolean; readonly outsideEea?: boolean },
): Promise<void> {
  if (bits.noDeductions === undefined && bits.outsideEea === undefined) return;
  await tx
    .insert(ethosSubjects)
    .values({ userId, ...bits })
    .onConflictDoUpdate({
      target: ethosSubjects.userId,
      set: { ...bits, updatedAt: new Date() },
    });
}

// ── Scheduled jobs ───────────────────────────────────────────────────────────

/**
 * Take a job for this run: only when it is due and nobody holds a live lease, in
 * one statement, so two tasks never run it at once.
 */
export async function claimEthosJob(
  db: PgHandle,
  job: string,
  now: Date,
  everyMs: number,
  leaseMs: number,
): Promise<boolean> {
  await db.insert(ethosJobRuns).values({ job }).onConflictDoNothing({ target: ethosJobRuns.job });
  const rows = await db
    .update(ethosJobRuns)
    .set({ leaseUntil: new Date(now.getTime() + leaseMs) })
    .where(
      and(
        eq(ethosJobRuns.job, job),
        or(isNull(ethosJobRuns.leaseUntil), lte(ethosJobRuns.leaseUntil, now)),
        or(
          isNull(ethosJobRuns.lastRunAt),
          lte(ethosJobRuns.lastRunAt, new Date(now.getTime() - everyMs)),
        ),
      ),
    )
    .returning({ job: ethosJobRuns.job });
  return rows.length > 0;
}

export async function finishEthosJob(db: PgHandle, job: string, ranAt: Date): Promise<void> {
  await db
    .update(ethosJobRuns)
    .set({ lastRunAt: ranAt, leaseUntil: null, updatedAt: ranAt })
    .where(eq(ethosJobRuns.job, job));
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
