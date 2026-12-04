import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { settleControl } from './controlCases';
import { rewardAccurateControl } from './controlReward';

/** The weekly settlement of graded control votes (`controlCases.ts`). */
export async function handleControlSettlement(event: OutboxEventDocument): Promise<void> {
  const { assignmentId } = event.payload;
  if (!assignmentId) {
    throw new Error(`Outbox event '${event.eventId}' names no control to settle.`);
  }
  await settleControl(assignmentId);
}

/** The ledger award for a right answer; idempotent by its reference. */
export async function handleAccurateJuror(event: OutboxEventDocument): Promise<void> {
  const { reviewerId, ledgerReference } = event.payload;
  if (!reviewerId || !ledgerReference) {
    throw new Error(`Outbox event '${event.eventId}' names no juror to reward.`);
  }
  await rewardAccurateControl(reviewerId, ledgerReference);
}

export function registerControlWorker(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.controlSettlementDue, handleControlSettlement);
  registerOutboxHandler(OUTBOX_EVENT_TYPES.controlJurorAccurate, handleAccurateJuror);
}
