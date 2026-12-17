import { createTenantContext } from '../../db/tenantScope';
import { logger } from '../../utils/logger';
import { cases } from '../cases/case.collection';
import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { assignments } from './assignment.collection';
import { retryDrawLater } from './drawRetry';
import { resolveAppealWithoutRecord } from '../appeals/appealWithoutRecord';
import { openPanel } from './sortition.service';

/**
 * The sortition workers (§12.5, §15.4).
 *
 * Two consumers, one service. `case.ready_for_review` opens the first panel;
 * `assignment.vacated` replaces a juror who recused or ran out of time. Both go
 * through `openPanel`, which is what keeps a replacement subject to exactly the
 * rules the original draw was subject to — §8.7 forbids lowering the threshold
 * to fill a vacancy, and the only reliable way to honour that is for there to be
 * no second code path that could.
 *
 * Both handlers are idempotent because every outbox consumer has to be. A
 * replayed `case.ready_for_review` finds the panel already complete and does
 * nothing; a replayed `assignment.vacated` finds the seat already filled and
 * does nothing. Neither relies on the event being delivered once.
 *
 * ## A refusal is not a failure
 *
 * When the pool cannot fill a panel, `openPanel` records a refused draw and
 * returns. The handler then returns normally, so the event is marked dispatched
 * rather than retried eight times into a dead letter: the pool being too small is
 * a state of the world, not a transient error. The case keeps its status, and
 * the same work is owed again hours later (`drawRetry.ts`).
 */

export async function handleCaseReadyForReview(event: OutboxEventDocument): Promise<void> {
  const caseId = event.payload.caseId;
  if (!caseId) {
    throw new Error(`Outbox event '${event.eventId}' carries no caseId to draw a panel for.`);
  }

  const context = createTenantContext(event.organizationId, event.applicationId);

  /**
   * A replay guard, and the reason it is a query rather than a flag: the
   * assignments ARE the record of whether this case has a panel. A boolean on
   * the case would be a second source of truth that can disagree with them.
   *
   * Scoped to the CURRENT REVISION, because a panel belongs to a revision
   * (§9.9). An unscoped guard would be correct exactly once and then wrong
   * forever: the moment an appeal opened revision 2, the revision-1 assignments
   * would make this handler decide the case already had a panel, and the new
   * jury §9.8 requires would never be drawn — silently, with the outbox row
   * marked dispatched.
   */
  const stored = await cases.findOne(context, { caseId });
  if (!stored) {
    throw new Error(
      `Outbox event '${event.eventId}' names case '${caseId}', which does not exist.`,
    );
  }

  // A retry may arrive after the revision it was about was decided.
  if (stored.decidedRevision === stored.currentRevision) return;

  const existing = await assignments.find({ caseId, caseRevision: stored.currentRevision });
  if (existing.length > 0) return;

  // An appeal on a case whose content was deleted: there is nothing for a jury to read,
  // so it is resolved for the author instead of drawing a panel (`docs/architecture/retention.md`).
  if (stored.contentDeletedAt !== null && stored.currentRevision > 1) {
    await resolveAppealWithoutRecord(context, stored);
    return;
  }

  const outcome = await openPanel({ context, caseId, kind: 'initial' });
  if (outcome.status === 'refused') {
    logger.warn(
      { caseId, drawId: outcome.drawId, reason: outcome.reason },
      'No panel could be opened for this case',
    );
    // The legal pool never has a jury; asking again would change nothing.
    if (outcome.reason !== 'legal_pool') {
      await retryDrawLater(context, {
        type: OUTBOX_EVENT_TYPES.caseReadyForReview,
        payload: { caseId },
      });
    }
  }
}

export async function handleAssignmentVacated(event: OutboxEventDocument): Promise<void> {
  const { caseId, assignmentId } = event.payload;
  if (!caseId || !assignmentId) {
    throw new Error(`Outbox event '${event.eventId}' names no assignment to replace.`);
  }

  const vacated = await assignments.findOne({ assignmentId });
  if (!vacated) {
    // Deleted with its case under retention: nothing is owed a replacement.
    const gone = await cases.findOne(
      createTenantContext(event.organizationId, event.applicationId),
      { caseId },
    );
    if (gone?.contentDeletedAt) return;
    throw new Error(
      `Outbox event '${event.eventId}' names assignment '${assignmentId}', which does not exist.`,
    );
  }

  // Already replaced — a replayed event, or a sweep and a recusal racing.
  if (vacated.replacementAssignmentId !== null) return;

  const context = createTenantContext(event.organizationId, event.applicationId);

  // A retry may find the case decided, or under a newer revision with its own panel.
  const stored = await cases.findOne(context, { caseId });
  if (
    stored &&
    (stored.decidedRevision === stored.currentRevision ||
      stored.currentRevision !== vacated.caseRevision)
  ) {
    return;
  }

  /**
   * The SAME slot, under the same specification. §8.7: "if it expires or the
   * reviewer recuses, the system selects a replacement without lowering the
   * threshold." Passing the vacated slot rather than recomputing which slots are
   * missing is what makes that exact — a recused specialist is replaced by a
   * specialist, not by whoever the panel happens to be short of.
   */
  const outcome = await openPanel({
    context,
    caseId,
    kind: 'replacement',
    slots: [vacated.slotType],
  });

  if (outcome.status === 'refused') {
    logger.warn(
      { caseId, assignmentId, drawId: outcome.drawId, reason: outcome.reason },
      'No replacement could be drawn for a vacated seat',
    );
    if (outcome.reason !== 'legal_pool') {
      await retryDrawLater(context, {
        type: OUTBOX_EVENT_TYPES.assignmentVacated,
        payload: { caseId, assignmentId },
      });
    }
    return;
  }

  const replacement = outcome.seats[0];
  if (!replacement) return;

  await assignments.updateOne(
    { assignmentId },
    { replacementAssignmentId: replacement.assignmentId, updatedAt: new Date() },
  );
}

/** Wires both consumers. Called once, from `registerOutboxWorkers`. */
export function registerSortitionWorkers(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.caseReadyForReview, handleCaseReadyForReview);
  registerOutboxHandler(OUTBOX_EVENT_TYPES.assignmentVacated, handleAssignmentVacated);
}
