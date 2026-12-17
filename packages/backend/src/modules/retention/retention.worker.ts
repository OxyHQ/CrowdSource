import { createTenantContext } from '../../db/tenantScope';
import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { deleteCaseIfDue, rescheduleCaseRetention } from './caseRetention';

export async function handleCaseRetention(event: OutboxEventDocument): Promise<void> {
  const { caseId } = event.payload;
  if (!caseId) throw new Error(`Outbox event '${event.eventId}' names no case to delete.`);
  const context = createTenantContext(event.organizationId, event.applicationId);
  if ((await deleteCaseIfDue(context, caseId)) === 'not_yet') {
    await rescheduleCaseRetention(context, caseId);
  }
}

export function registerRetentionWorker(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.caseRetentionDue, handleCaseRetention);
}
