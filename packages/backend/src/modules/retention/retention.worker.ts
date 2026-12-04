import { createTenantContext } from '../../db/tenantScope';
import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { deleteCaseIfDue } from './caseRetention';

export async function handleCaseRetention(event: OutboxEventDocument): Promise<void> {
  const { caseId } = event.payload;
  if (!caseId) throw new Error(`Outbox event '${event.eventId}' names no case to delete.`);
  await deleteCaseIfDue(createTenantContext(event.organizationId, event.applicationId), caseId);
}

export function registerRetentionWorker(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.caseRetentionDue, handleCaseRetention);
}
