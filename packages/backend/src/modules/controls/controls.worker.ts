import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { settleControl } from './controlCases';

/** The weekly settlement of graded control votes (`controlCases.ts`). */
export async function handleControlSettlement(event: OutboxEventDocument): Promise<void> {
  const { assignmentId } = event.payload;
  if (!assignmentId) {
    throw new Error(`Outbox event '${event.eventId}' names no control to settle.`);
  }
  await settleControl(assignmentId);
}

export function registerControlWorker(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.controlSettlementDue, handleControlSettlement);
}
