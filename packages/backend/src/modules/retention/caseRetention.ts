import { deleteJuryRecords } from '../../db/postgres/repositories/retention';
import { deleteCaseContent } from '../../db/postgres/repositories/scoped/retention';
import { withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { getPostgresDatabase } from '../../db/postgres/database';
import { listControlAssignmentsForCase } from '../../db/postgres/repositories/controls';
import {
  caseRetentionDueAt,
  controlCaseHeld,
  controlCaseRetentionDueAt,
} from '../../domain/retention';
import { logger } from '../../utils/logger';
import { cases } from '../cases/case.collection';
import { isControlTenant } from '../controls/controlTenant';
import { decisionHistory, forgetAgreeingJurors } from '../decision/decision.service';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';

/**
 * Deleting a moderation case's content seven months after the person is notified
 * of the decision, or 30 days after an appeal is finally resolved when that is
 * later (`docs/architecture/retention.md`).
 *
 * Every published decision writes a row to the outbox dated when its deletion
 * falls due, in the same transaction, so a decision cannot exist without its
 * deletion being owed. When it comes due the case is deleted only if that is
 * still true: an appeal that opened a new revision, or a newer decision, owes its
 * own later row. A control case is dated by what its settlement did to the juror
 * (`controlCaseDue`).
 *
 * What goes: the reported material, the report envelopes, the appeal's words,
 * every vote, seat and draw, who agreed with the decision, and the hold on
 * evidence files. What stays: the ids, the decision's outcome and findings, and
 * the Ethos ledger, which never held case content.
 */

export type RetentionResult = 'deleted' | 'not_yet' | 'nothing_to_delete';

/**
 * When a control case is due, from what was done with its votes: `held` while a graded vote
 * waits for its settlement, otherwise seven months from the latest settlement that moved a
 * juror's figures, or 30 days from issue when none did (`controlCaseRetentionDueAt`).
 */
async function controlCaseDue(caseId: string, createdAt: Date): Promise<Date | 'held'> {
  const rows = await listControlAssignmentsForCase(getPostgresDatabase(), caseId);
  if (controlCaseHeld(rows)) return 'held';
  return controlCaseRetentionDueAt(
    rows[0]?.issuedAt ?? createdAt,
    rows.map((row) => row.figuresChangedAt),
  );
}

export async function deleteCaseIfDue(
  context: TenantContext,
  caseId: string,
  now: Date = new Date(),
): Promise<RetentionResult> {
  const stored = await cases.findOne(context, { caseId });
  if (!stored || stored.contentDeletedAt) return 'nothing_to_delete';

  const control = isControlTenant(context);
  if (control) {
    // Held while a graded vote waits for the settlement that applies it, and then for
    // seven months from the latest settlement that moved a figure (`controlCaseDue`).
    const due = await controlCaseDue(caseId, stored.createdAt);
    if (due === 'held' || due > now) return 'not_yet';
  } else {
    // Under appeal, or never decided: its own decision will date the deletion.
    if (stored.decidedRevision !== stored.currentRevision) return 'not_yet';
    const history = await decisionHistory(context, caseId);
    if (history.length === 0 || caseRetentionDueAt(history) > now) return 'not_yet';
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

/**
 * Owes the deletion again, at its true date, when its row came due too early.
 *
 * A row is dated correctly when the decision is published, so this is only for a
 * row written with an older, shorter period (an image that was still running
 * during a rollout): it fired, found the case not yet due, and would otherwise
 * leave a case that is never deleted. Nothing is owed while an appeal is open
 * (its decision writes its own row), for a control case, or once deleted.
 */
export async function rescheduleCaseRetention(
  context: TenantContext,
  caseId: string,
  now: Date = new Date(),
): Promise<Date | null> {
  const stored = await cases.findOne(context, { caseId });
  if (!stored || stored.contentDeletedAt) return null;
  let due: Date;
  if (isControlTenant(context)) {
    // A held control case owes nothing yet: its settlement writes its own row.
    const controlDue = await controlCaseDue(caseId, stored.createdAt);
    if (controlDue === 'held') return null;
    due = controlDue;
  } else {
    if (stored.decidedRevision !== stored.currentRevision) return null;
    const history = await decisionHistory(context, caseId);
    if (history.length === 0) return null;
    due = caseRetentionDueAt(history);
  }
  if (due <= now) return null;
  await withTransaction((session) =>
    appendOutboxEvent(context, session, {
      type: OUTBOX_EVENT_TYPES.caseRetentionDue,
      payload: { caseId },
      availableAt: due,
    }),
  );
  return due;
}
