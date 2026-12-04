import { deleteJuryRecords } from '../../db/postgres/repositories/retention';
import { deleteCaseContent } from '../../db/postgres/repositories/scoped/retention';
import { withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { retentionDueAt } from '../../domain/retention';
import { logger } from '../../utils/logger';
import { cases } from '../cases/case.collection';
import { isControlTenant } from '../controls/controlTenant';
import { currentDecision, forgetAgreeingJurors } from '../decision/decision.service';

/**
 * Deleting a case's content 30 days after it is over (`docs/architecture/retention.md`).
 *
 * Every published decision writes a row to the outbox dated 30 days on; the
 * same transaction, so a decision cannot exist without its deletion being owed.
 * When it comes due the case is deleted only if that is still true: an appeal
 * that opened a new revision, or a newer decision, owes its own later row.
 *
 * What goes: the reported material, the report envelopes, the appeal's words,
 * every vote, seat and draw, who agreed with the decision, and the hold on
 * evidence files. What stays: the ids, the decision's outcome and findings, and
 * the reputation ledger, which never held case content.
 */

export type RetentionResult = 'deleted' | 'not_yet' | 'nothing_to_delete';

export async function deleteCaseIfDue(
  context: TenantContext,
  caseId: string,
  now: Date = new Date(),
): Promise<RetentionResult> {
  const stored = await cases.findOne(context, { caseId });
  if (!stored || stored.contentDeletedAt) return 'nothing_to_delete';

  const control = isControlTenant(context);
  if (!control) {
    // Under appeal, or never decided: its own decision will date the deletion.
    if (stored.decidedRevision !== stored.currentRevision) return 'not_yet';
    const decision = await currentDecision(context, caseId);
    if (!decision || retentionDueAt(decision.publishedAt) > now) return 'not_yet';
  }

  const deleted = await withTransaction(async (tx) => {
    const content = await withTenantTransaction(tx, context, (scoped) =>
      deleteCaseContent(scoped, caseId, now),
    );
    if (!content) return null;
    const jury = await deleteJuryRecords(tx, caseId, now);
    if (!control) await forgetAgreeingJurors(context, caseId, now, tx);
    return { ...content, ...jury };
  });
  if (!deleted) return 'nothing_to_delete';

  // Counts only: a deletion record must not itself keep what was deleted.
  logger.info(
    { classification: 'retention_deleted', kind: control ? 'control' : 'moderation', ...deleted },
    'Case content deleted',
  );
  return 'deleted';
}
