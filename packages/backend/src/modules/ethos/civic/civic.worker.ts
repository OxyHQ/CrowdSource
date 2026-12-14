import { createTenantContext } from '../../../db/tenantScope';
import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../../outbox/outbox.collection';
import { registerOutboxHandler } from '../../outbox/outbox.dispatcher';
import { applyCivicDecision } from './consequences';

/** The consumer of `civic.decided`. At-least-once: every effect is keyed by the decision. */
export async function handleCivicDecided(event: OutboxEventDocument): Promise<void> {
  const decisionId = event.payload.decisionId;
  if (!decisionId) {
    throw new Error(`Outbox event '${event.eventId}' carries no decisionId.`);
  }
  await applyCivicDecision(
    createTenantContext(event.organizationId, event.applicationId),
    decisionId,
  );
}

export function registerCivicWorker(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.civicDecided, handleCivicDecided);
}
