import type { WebhookEventType } from '@crowdsource.you/contracts';

import { createTenantContext, type TenantContext } from '../../db/tenantScope';
import { aidDecisionEventData } from '../aid/aidReview.service';
import { appeals } from '../appeals/appeal.collection';
import { appealDecision, appealView } from '../appeals/appeal.service';
import { communityNoteStatusChange } from '../communityNotes/communityNotes.service';
import { decisions } from '../decision/decision.collection';
import { decisionView } from '../decision/decision.service';
import { reports } from '../ingestion/report.collection';
import {
  OUTBOX_EVENT_TYPES,
  type OutboxEventDocument,
  type OutboxEventType,
} from '../outbox/outbox.collection';
import { registerOutboxHandler } from '../outbox/outbox.dispatcher';
import { buildWebhookEventBody, recordDelivery } from './delivery.service';
import { endpointsSubscribedTo } from './endpoint.service';

/**
 * Turning an internal event into logical deliveries (§10.6, §12.5).
 *
 * ## Why the mapping lives here and not in the module that publishes the event
 *
 * Cross-module communication goes through the outbox, so a module that publishes
 * a decision must not know that webhooks exist. This file is the other side of
 * that: the webhook module registers itself as the CONSUMER of the internal
 * events that happen to be tenant-visible, and owns the translation. Adding an
 * event is an entry in `WEBHOOK_EVENT_SOURCES` below and nothing anywhere else.
 *
 * ## What is wired today, and what is still waiting
 *
 * Five of §10.6's eight: `report.received` from ingestion, `case.decided` and
 * `decision.corrected` from the decision module, and `appeal.created` and
 * `appeal.decided` from the appeals module and the decision module respectively.
 * Each arrived the same way — as one entry in the table below — once the module
 * that owns the event started publishing it, which is the property this file
 * exists to have.
 *
 * `case.closed` waits on retention and closure (§13.6). `case.created` and
 * `case.escalated` are observable inside ingestion and triage but are not
 * published to the outbox, and publishing them means editing those modules rather
 * than this one.
 *
 * ## Why the event id is the outbox row's id
 *
 * §10.7's envelope carries an `id`, and §10.8 tells receivers to store it for
 * idempotency. Reusing the outbox row's id makes that one value all the way
 * through: replaying the outbox row produces the same `(endpoint, event)` pairs,
 * the unique index refuses the second insert, and the receiver's own dedupe keys
 * on the same string it already saw. An id minted here instead would make every
 * outbox replay look like a brand new event to the tenant.
 */

/** Builds the `data` member of §10.7's envelope for one internal event. */
type WebhookDataBuilder = (
  context: TenantContext,
  event: OutboxEventDocument,
) => Promise<Record<string, unknown> | null>;

interface WebhookEventSource {
  readonly webhookEventType: WebhookEventType;
  readonly buildData: WebhookDataBuilder;
}

/**
 * `report.received` — §10.6's "optional confirmation of receipt and merge".
 *
 * The outbox row carries ids only, so the payload is read back from the report
 * rather than carried on the event. That is the right direction: an outbox
 * payload that grew to hold everything a consumer might want would be a copy of
 * the domain in a collection that gets copied into logs and metrics.
 *
 * The shape is `CreateReportResponseSchema` — the same body §10.4 answers the
 * delivery with — so a tenant that missed the 202 gets exactly what it would
 * have received.
 */
const buildReportReceivedData: WebhookDataBuilder = async (context, event) => {
  const reportId = event.payload.reportId;
  if (!reportId) return null;

  const report = await reports.findOne(context, { reportId });
  if (!report) return null;

  return {
    reportId: report.reportId,
    caseId: report.caseId,
    status: report.status,
    merged: report.status === 'merged',
  };
};

/**
 * `case.decided` and `decision.corrected` — §10.7's own payload.
 *
 * The decision is read back from the collection rather than carried on the
 * event, for the same reason the report is: an outbox payload that grew to hold
 * a whole decision would be a copy of the domain in a collection that ends up in
 * logs and metrics. The shape is §10.7's `{ caseId, decision }`, and `decision`
 * is the DTO — `agreeingReviewerIds` never leaves the database (§9.1: juror
 * identities are withheld from the jury itself, and an application learning
 * which reviewers decided against its user would be worse).
 *
 * Both events share this builder because they carry the same object. What
 * differs is what the receiver is being told: `case.decided` is "here is the
 * outcome", `decision.corrected` is "the outcome you were told before has been
 * replaced" — and §9.8 gives the second its own consequences, so an application
 * must be able to subscribe to it separately.
 */
const buildDecisionData: WebhookDataBuilder = async (context, event) => {
  const decisionId = event.payload.decisionId;
  if (!decisionId) return null;

  const stored = await decisions.findOne(context, { decisionId });
  if (!stored) return null;

  return { caseId: stored.caseId, decision: decisionView(stored) };
};

/**
 * `appeal.created` and `appeal.decided` — §10.6's two appeal events.
 *
 * Both carry the appeal DTO, which is `appealView`'s projection and deliberately
 * not the stored row: the author's additional context stays in the database.
 * §13.5's minimisation applies to every copy of case content, and a webhook body
 * is the copy that gets retried six times (§10.9), stored by a receiver, and
 * printed in its logs — while the application that filed the appeal already has
 * the text it sent.
 *
 * The two share a builder because they carry the same object at two moments, and
 * the `status` field is what distinguishes them: `open` on creation, `decided`
 * once the revision the appeal opened has published its decision, which
 * `appealView` derives rather than reads. §10.6's `appeal.decided` additionally
 * carries that decision, which the contract requires of it.
 */
const buildAppealData: WebhookDataBuilder = async (context, event) => {
  const appealId = event.payload.appealId;
  if (!appealId) return null;

  const appeal = await appeals.findOne(context, { appealId });
  if (!appeal) return null;

  const decision = await appealDecision(context, appeal);
  const view = appealView(appeal, decision);

  return {
    caseId: appeal.caseId,
    appealId: appeal.appealId,
    /**
     * The whole appeal, so a receiver has the reason, the two revisions and the
     * threshold without a second request. `decision` is also lifted to the top
     * level because that is where the contract's `appeal.decided` requires it; the
     * two are the same object, not two views of it.
     */
    appeal: view,
    ...(view.decision === undefined ? {} : { decision: view.decision }),
  };
};

/**
 * Which internal events become which webhook events.
 *
 * A table rather than a switch so the set is readable in one place and a missing
 * consumer is a visibly empty row rather than a fallthrough.
 */
/**
 * `community_note.status_changed` — the community notes ADR.
 *
 * The revision the outbox event named, with the one before it, so each move is
 * announced as it happened. Carries the writer's principal id (the tenant supplied
 * it) and nothing about any rater, and never the note's text.
 */
const buildCommunityNoteStatusData: WebhookDataBuilder = async (context, event) => {
  const noteId = event.payload.communityNoteId;
  const revision = event.payload.communityNoteRevision;
  if (!noteId || revision === undefined) return null;
  return await communityNoteStatusChange(context, noteId, revision);
};

const buildAidDecisionData: WebhookDataBuilder = async (context, event) => {
  const aidDecisionId = event.payload.aidDecisionId;
  return aidDecisionId ? aidDecisionEventData(context, aidDecisionId) : null;
};

const WEBHOOK_EVENT_SOURCES: ReadonlyMap<OutboxEventType, WebhookEventSource> = new Map([
  [
    OUTBOX_EVENT_TYPES.reportReceived,
    { webhookEventType: 'report.received', buildData: buildReportReceivedData },
  ],
  [
    OUTBOX_EVENT_TYPES.caseDecided,
    { webhookEventType: 'case.decided', buildData: buildDecisionData },
  ],
  [
    OUTBOX_EVENT_TYPES.decisionCorrected,
    { webhookEventType: 'decision.corrected', buildData: buildDecisionData },
  ],
  [
    OUTBOX_EVENT_TYPES.appealCreated,
    { webhookEventType: 'appeal.created', buildData: buildAppealData },
  ],
  [
    OUTBOX_EVENT_TYPES.appealDecided,
    { webhookEventType: 'appeal.decided', buildData: buildAppealData },
  ],
  [
    OUTBOX_EVENT_TYPES.communityNoteStatusChanged,
    { webhookEventType: 'community_note.status_changed', buildData: buildCommunityNoteStatusData },
  ],
  [
    OUTBOX_EVENT_TYPES.aidDecided,
    { webhookEventType: 'aid_review.decided', buildData: buildAidDecisionData },
  ],
]);

export interface FanoutSummary {
  /** Endpoints subscribed to this event for this tenant. */
  readonly subscribed: number;
  /** Deliveries this run actually created. Zero on a replay. */
  readonly created: number;
}

/**
 * Fans one internal event out to every subscribed endpoint.
 *
 * Not transactional, deliberately. A duplicate key inside a transaction aborts
 * the whole transaction, so a replay — which is the NORMAL case for an
 * at-least-once consumer — would abort and retry forever. Instead each delivery
 * is written independently and a collision means "already recorded", which is
 * exactly what the unique index is there to tell us.
 *
 * A partial run is safe for the same reason: the outbox row is only marked
 * dispatched once this returns, so a crash halfway through replays the whole
 * fan-out and the rows already written are recognised rather than duplicated.
 */
export async function fanOutWebhookEvent(event: OutboxEventDocument): Promise<FanoutSummary> {
  const source = WEBHOOK_EVENT_SOURCES.get(event.type);
  if (!source) {
    // Unreachable: handlers are registered from this same table. Throwing rather
    // than returning keeps the outbox row pending instead of marking work done
    // that nobody did.
    throw new Error(`No webhook mapping for internal event type '${event.type}'.`);
  }

  const context = createTenantContext(event.organizationId, event.applicationId);
  const endpoints = await endpointsSubscribedTo(context, source.webhookEventType);
  if (endpoints.length === 0) {
    // Nobody subscribed. Not a failure — most tenants subscribe to a few of the
    // eight — and nothing is written, so a later registration does not
    // retroactively receive events from before it existed.
    return { subscribed: 0, created: 0 };
  }

  const data = await source.buildData(context, event);
  if (data === null) {
    throw new Error(
      `Internal event '${event.eventId}' names a ${source.webhookEventType} payload that could not be read.`,
    );
  }

  const body = buildWebhookEventBody({
    eventId: event.eventId,
    eventType: source.webhookEventType,
    occurredAt: event.createdAt,
    organizationId: event.organizationId,
    applicationId: event.applicationId,
    data,
  });

  let created = 0;
  for (const endpoint of endpoints) {
    const wrote = await recordDelivery(context, {
      webhookEndpointId: endpoint.webhookEndpointId,
      eventId: event.eventId,
      eventType: source.webhookEventType,
      body,
    });
    if (wrote) created += 1;
  }

  return { subscribed: endpoints.length, created };
}

/** Wires the fan-out to every internal event the table names. */
export function registerWebhookFanout(): void {
  for (const type of WEBHOOK_EVENT_SOURCES.keys()) {
    registerOutboxHandler(type, async (event) => {
      await fanOutWebhookEvent(event);
    });
  }
}

/** The internal events this module consumes. Read by the test that pins the set. */
export function webhookSourcedEventTypes(): readonly OutboxEventType[] {
  return [...WEBHOOK_EVENT_SOURCES.keys()];
}
