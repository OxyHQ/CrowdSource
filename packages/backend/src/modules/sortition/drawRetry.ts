import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import {
  appendOutboxEvent,
  type OutboxEventPayload,
  type OutboxEventType,
} from '../outbox/outbox.collection';

/**
 * A jury that could not be drawn is asked for again, never forgotten.
 *
 * A refused draw changes nothing about the case: it stays undecided, it appears
 * in the Trust & Safety escalated queue, and the same work is owed again later,
 * when more people may be eligible. Each retry is the original event, dated
 * ahead, so the handler that runs it is the one that ran it the first time.
 */
export const DRAW_RETRY_HOURS = 6;

export async function retryDrawLater(
  context: TenantContext,
  event: { readonly type: OutboxEventType; readonly payload: OutboxEventPayload },
  now: Date = new Date(),
): Promise<void> {
  await withTransaction(async (session) => {
    await appendOutboxEvent(context, session, {
      type: event.type,
      payload: event.payload,
      availableAt: new Date(now.getTime() + DRAW_RETRY_HOURS * 60 * 60 * 1000),
    });
  });
}
