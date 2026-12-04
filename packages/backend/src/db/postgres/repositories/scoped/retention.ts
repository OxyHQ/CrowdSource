import { and, eq, isNull } from 'drizzle-orm';

import { aidReviews } from '../../schema/aid';
import { cases } from '../../schema/cases';
import { appeals } from '../../schema/decisions';
import { reports } from '../../schema/reports';
import type { TenantScopedHandle } from '../../withTenant';

/**
 * The tenant-owned half of deleting a decided case's content. Each statement
 * runs under the tenant's row security, and the case's `content_deleted_at` is
 * what makes a replay a no-op.
 */

export const DELETED = 'deleted';

export async function deleteCaseContent(
  tx: TenantScopedHandle,
  caseId: string,
  now: Date,
): Promise<{ readonly reports: number } | null> {
  const [stored] = await tx
    .select({ snapshot: cases.contentSnapshot })
    .from(cases)
    .where(and(eq(cases.caseId, caseId), isNull(cases.contentDeletedAt)))
    .for('update');
  if (!stored) return null;

  const snapshot = stored.snapshot as {
    schemaVersion?: unknown;
    subject?: { externalId?: unknown; type?: unknown; primaryResourceId?: unknown };
  };
  // The shape stays so every reader still parses it; what it held is gone.
  const emptied = {
    schemaVersion: snapshot.schemaVersion,
    subject: {
      externalId: snapshot.subject?.externalId,
      type: snapshot.subject?.type,
      primaryResourceId: snapshot.subject?.primaryResourceId,
    },
    resources: [],
    relations: [],
    principals: [],
  };
  await tx
    .update(cases)
    .set({
      contentSnapshot: emptied,
      reporterFingerprints: [],
      // A later report of the same material opens a new case rather than
      // merging into one that has nothing left to review.
      contentHash: `${DELETED}:${caseId}`,
      caseDedupKey: `${DELETED}:${caseId}`,
      contentDeletedAt: now,
      updatedAt: now,
    })
    .where(eq(cases.caseId, caseId));

  // The report keeps its ids and payload fingerprint, so a redelivery is still
  // recognised; the envelope it carried does not.
  const rows = await tx
    .select({ reportId: reports.reportId, envelope: reports.envelope })
    .from(reports)
    .where(eq(reports.caseId, caseId));
  for (const row of rows) {
    const envelope = row.envelope as Record<string, unknown>;
    await tx
      .update(reports)
      .set({
        envelope: {
          schemaVersion: envelope.schemaVersion,
          applicationId: envelope.applicationId,
          externalReportId: envelope.externalReportId,
          principalBindings: [],
          resources: [],
          relations: [],
          allegations: [],
        },
        updatedAt: now,
      })
      .where(eq(reports.reportId, row.reportId));
  }

  await tx
    .update(appeals)
    .set({ authorContext: null, appellantExternalPrincipalId: DELETED, updatedAt: now })
    .where(eq(appeals.caseId, caseId));

  return { reports: rows.length };
}

export async function deleteAidReviewContent(
  tx: TenantScopedHandle,
  aidReviewId: string,
  now: Date,
): Promise<boolean> {
  const rows = await tx
    .update(aidReviews)
    .set({
      material: { denial: { reason: '' }, criteria: [], activity: [] },
      appealStatement: null,
      contentDeletedAt: now,
      updatedAt: now,
    })
    .where(and(eq(aidReviews.aidReviewId, aidReviewId), isNull(aidReviews.contentDeletedAt)))
    .returning({ aidReviewId: aidReviews.aidReviewId });
  return rows.length === 1;
}
