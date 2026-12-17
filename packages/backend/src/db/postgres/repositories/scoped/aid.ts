import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { aidConsents, aidDecisions, aidReviews } from '../../schema/aid';
import type { TenantScopedHandle } from '../../withTenant';

/** The tenant-owned halves of aid reviews: consents, reviews and decisions. */

export type AidConsentRow = typeof aidConsents.$inferSelect;
export type AidReviewRow = typeof aidReviews.$inferSelect;
export type AidDecisionRow = typeof aidDecisions.$inferSelect;

export async function findOpenConsent(
  tx: TenantScopedHandle,
  applicantUserId: string,
  consentVersion: string,
): Promise<AidConsentRow | null> {
  const [row] = await tx
    .select()
    .from(aidConsents)
    .where(
      and(
        eq(aidConsents.applicantUserId, applicantUserId),
        eq(aidConsents.consentVersion, consentVersion),
        isNull(aidConsents.aidReviewId),
      ),
    );
  return row ?? null;
}

export async function insertConsent(
  tx: TenantScopedHandle,
  row: typeof aidConsents.$inferInsert,
): Promise<void> {
  await tx.insert(aidConsents).values(row).onConflictDoNothing();
}

/** Spends the applicant's own unused consent on one review. */
export async function spendConsent(
  tx: TenantScopedHandle,
  consentId: string,
  applicantUserId: string,
  aidReviewId: string,
): Promise<boolean> {
  const rows = await tx
    .update(aidConsents)
    .set({ aidReviewId })
    .where(
      and(
        eq(aidConsents.consentId, consentId),
        eq(aidConsents.applicantUserId, applicantUserId),
        isNull(aidConsents.aidReviewId),
      ),
    )
    .returning({ consentId: aidConsents.consentId });
  return rows.length === 1;
}

export async function findAidReview(
  tx: TenantScopedHandle,
  aidReviewId: string,
): Promise<AidReviewRow | null> {
  const [row] = await tx.select().from(aidReviews).where(eq(aidReviews.aidReviewId, aidReviewId));
  return row ?? null;
}

export async function findAidReviewByExternalId(
  tx: TenantScopedHandle,
  externalReviewId: string,
): Promise<AidReviewRow | null> {
  const [row] = await tx
    .select()
    .from(aidReviews)
    .where(eq(aidReviews.externalReviewId, externalReviewId));
  return row ?? null;
}

export async function insertAidReview(
  tx: TenantScopedHandle,
  row: typeof aidReviews.$inferInsert,
): Promise<void> {
  await tx.insert(aidReviews).values(row);
}

/**
 * The compare-and-swap a decision is published on: only the jury of the current
 * revision, and only once.
 */
export async function markAidReviewDecided(
  tx: TenantScopedHandle,
  aidReviewId: string,
  revision: number,
  decidedAt: Date,
): Promise<boolean> {
  const rows = await tx
    .update(aidReviews)
    .set({ status: 'decided', decidedAt })
    .where(
      and(
        eq(aidReviews.aidReviewId, aidReviewId),
        eq(aidReviews.revision, revision),
        eq(aidReviews.status, 'in_review'),
      ),
    )
    .returning({ aidReviewId: aidReviews.aidReviewId });
  return rows.length === 1;
}

/** Opens the appeal jury's revision, once. */
export async function reopenForAppeal(
  tx: TenantScopedHandle,
  aidReviewId: string,
  statement: string | null,
): Promise<boolean> {
  const rows = await tx
    .update(aidReviews)
    .set({
      status: 'in_review',
      revision: sql`${aidReviews.revision} + 1`,
      appealStatement: statement,
      decidedAt: null,
    })
    .where(
      and(
        eq(aidReviews.aidReviewId, aidReviewId),
        eq(aidReviews.revision, 1),
        eq(aidReviews.status, 'decided'),
      ),
    )
    .returning({ aidReviewId: aidReviews.aidReviewId });
  return rows.length === 1;
}

/** Sets when the application first acknowledged a decision, once; returns whether it set it. */
export async function markAidDecisionNotified(
  tx: TenantScopedHandle,
  aidReviewId: string,
  revision: number,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(aidDecisions)
    .set({ notifiedAt: at })
    .where(
      and(
        eq(aidDecisions.aidReviewId, aidReviewId),
        eq(aidDecisions.revision, revision),
        isNull(aidDecisions.notifiedAt),
      ),
    )
    .returning({ aidDecisionId: aidDecisions.aidDecisionId });
  return rows.length === 1;
}

export async function insertAidDecision(
  tx: TenantScopedHandle,
  row: typeof aidDecisions.$inferInsert,
): Promise<void> {
  await tx.insert(aidDecisions).values(row);
}

export async function listAidDecisions(
  tx: TenantScopedHandle,
  aidReviewId: string,
): Promise<AidDecisionRow[]> {
  return tx
    .select()
    .from(aidDecisions)
    .where(eq(aidDecisions.aidReviewId, aidReviewId))
    .orderBy(asc(aidDecisions.revision));
}

export async function findAidDecision(
  tx: TenantScopedHandle,
  aidDecisionId: string,
): Promise<AidDecisionRow | null> {
  const [row] = await tx
    .select()
    .from(aidDecisions)
    .where(eq(aidDecisions.aidDecisionId, aidDecisionId));
  return row ?? null;
}
