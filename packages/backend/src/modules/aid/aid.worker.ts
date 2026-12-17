import { createTenantContext } from '../../db/tenantScope';
import { OUTBOX_EVENT_TYPES, type OutboxEventDocument } from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { resolveAidAppealWithoutRecord } from './aidAppealWithoutRecord';
import { decideAidReview } from './aidDecision.service';
import { fillAidPanel } from './aidPanel';
import { deleteAidReviewIfDue, rescheduleAidRetention } from './aidRetention';

function reviewOf(event: OutboxEventDocument) {
  const { aidReviewId } = event.payload;
  if (!aidReviewId) {
    throw new Error(`Outbox event '${event.eventId}' names no aid review.`);
  }
  return {
    context: createTenantContext(event.organizationId, event.applicationId),
    aidReviewId,
  };
}

export async function handleAidPanelNeeded(event: OutboxEventDocument): Promise<void> {
  const { context, aidReviewId } = reviewOf(event);
  // An appeal on a review whose content was deleted: nothing for a jury to read, so it is
  // resolved for the applicant instead of drawing a panel (`aidAppealWithoutRecord.ts`).
  if (await resolveAidAppealWithoutRecord(context, aidReviewId)) return;
  await fillAidPanel(context, aidReviewId);
}

export async function handleAidVote(event: OutboxEventDocument): Promise<void> {
  const { context, aidReviewId } = reviewOf(event);
  await decideAidReview(context, aidReviewId);
}

export async function handleAidRetention(event: OutboxEventDocument): Promise<void> {
  const { context, aidReviewId } = reviewOf(event);
  if ((await deleteAidReviewIfDue(context, aidReviewId)) === 'not_yet') {
    await rescheduleAidRetention(context, aidReviewId);
  }
}

export function registerAidWorkers(): void {
  registerOutboxHandler(OUTBOX_EVENT_TYPES.aidRetentionDue, handleAidRetention);
  registerOutboxHandler(OUTBOX_EVENT_TYPES.aidPanelNeeded, handleAidPanelNeeded);
  registerOutboxHandler(OUTBOX_EVENT_TYPES.aidVoteSubmitted, handleAidVote);
}
