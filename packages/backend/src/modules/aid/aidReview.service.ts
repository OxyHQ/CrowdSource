import {
  AID_APPEAL_WINDOW_MONTHS,
  type AidAppealRequest,
  type AidConsent,
  type AidConsentRequest,
  type AidDecision,
  type AidReview,
  type AidReviewRequest,
  type AidStatement,
} from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import { type DecisionDates, noticeDateOf } from '../../domain/appealWindow';
import { monthsAfter } from '../../domain/calendar';
import {
  findAidDecision,
  findAidReview,
  findAidReviewByExternalId,
  findOpenConsent,
  insertAidReview,
  insertConsent,
  listAidDecisions,
  reopenForAppeal,
  spendConsent,
  type AidDecisionRow,
  type AidReviewRow,
} from '../../db/postgres/repositories/scoped/aid';
import {
  withTenant,
  withTenantTransaction,
  type TenantScopedHandle,
} from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { duplicateKeyViolation, withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { canonicalHash } from '../../utils/canonicalJson';
import { newPublicId } from '../../utils/identifiers';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';

/**
 * Aid reviews as the applicant's service sees them: consent, open, read, appeal.
 *
 * Every function takes the applicant, and the applicant is whoever Oxy says the
 * calling service is acting for (`aidAuthority.ts`) — never a field of a body.
 * Somebody else's review is indistinguishable from one that does not exist.
 *
 * Nothing here, or anywhere under `modules/aid/`, reads Ethos or writes to
 * the ledger, and no outcome gains or costs the applicant anything. Ethos
 * must never influence aid; `aidEthosBoundary.test.ts` holds the line.
 */

export interface Applicant {
  readonly context: TenantContext;
  readonly applicantUserId: string;
}

/** What `aid_review.decided` carries: the decision and its reasons, never the material. */
export async function aidDecisionEventData(
  context: TenantContext,
  aidDecisionId: string,
): Promise<Record<string, unknown> | null> {
  return withTenant(getPostgresDatabase(), context, async (tx) => {
    const decision = await findAidDecision(tx, aidDecisionId);
    const review = decision ? await findAidReview(tx, decision.aidReviewId) : null;
    if (!decision || !review) return null;
    return {
      aidReviewId: review.aidReviewId,
      externalReviewId: review.externalReviewId,
      decision: decisionView(decision),
    };
  });
}

export async function recordAidConsent(
  { context, applicantUserId }: Applicant,
  request: AidConsentRequest,
  now: Date = new Date(),
): Promise<AidConsent> {
  const row = await withTenant(getPostgresDatabase(), context, async (tx) => {
    const open = () => findOpenConsent(tx, applicantUserId, request.consentVersion);
    const existing = await open();
    if (existing) return existing;
    await insertConsent(tx, {
      consentId: newPublicId('aidConsent'),
      organizationId: context.organizationId,
      applicationId: context.applicationId,
      applicantUserId,
      consentVersion: request.consentVersion,
      acceptedAt: now,
    });
    return open();
  });
  if (!row) throw new ApiError('conflict', 'The consent could not be recorded. Try again.');
  return {
    consentId: row.consentId,
    consentVersion: row.consentVersion,
    acceptedAt: row.acceptedAt.toISOString(),
  };
}

function decisionView(row: AidDecisionRow): AidDecision {
  return {
    revision: row.revision,
    outcome: row.outcome as AidDecision['outcome'],
    statement: row.statement as AidStatement,
    publishedAt: row.publishedAt.toISOString(),
  };
}

/** Six calendar months from the applicant's notice of a decision (`noticeDateOf`). */
export function appealDeadline(decision: DecisionDates): Date {
  return monthsAfter(noticeDateOf(decision), AID_APPEAL_WINDOW_MONTHS);
}

async function view(tx: TenantScopedHandle, review: AidReviewRow, now: Date): Promise<AidReview> {
  const decisions = await listAidDecisions(tx, review.aidReviewId);
  const inForce =
    review.status === 'decided'
      ? decisions.find((decision) => decision.revision === review.revision)
      : undefined;
  const appealableUntil =
    inForce && review.revision === 1 && review.decidedAt ? appealDeadline(inForce) : null;
  return {
    aidReviewId: review.aidReviewId,
    externalReviewId: review.externalReviewId,
    status: review.status as AidReview['status'],
    revision: review.revision,
    openedAt: review.openedAt.toISOString(),
    ...(inForce ? { decision: decisionView(inForce) } : {}),
    ...(appealableUntil && appealableUntil > now
      ? { appealableUntil: appealableUntil.toISOString() }
      : {}),
  };
}

function own(review: AidReviewRow | null, applicantUserId: string): AidReviewRow {
  if (!review || review.applicantUserId !== applicantUserId) {
    throw new ApiError('not_found', 'No such aid review.');
  }
  return review;
}

export async function openAidReview(
  { context, applicantUserId }: Applicant,
  request: AidReviewRequest,
  now: Date = new Date(),
): Promise<{ readonly review: AidReview; readonly created: boolean }> {
  const { externalReviewId, consentId, language, ...material } = request;
  const payloadHash = canonicalHash({ externalReviewId, language, material });

  const replay = async (tx: TenantScopedHandle) => {
    const existing = await findAidReviewByExternalId(tx, externalReviewId);
    if (!existing) return null;
    own(existing, applicantUserId);
    if (existing.payloadHash !== payloadHash) {
      throw new ApiError(
        'conflict',
        'This externalReviewId was already used for a different review.',
      );
    }
    return { review: await view(tx, existing, now), created: false };
  };

  const aidReviewId = newPublicId('aidReview');
  try {
    return await withTransaction((pooled) =>
      withTenantTransaction(pooled, context, async (tx) => {
        const replayed = await replay(tx);
        if (replayed) return replayed;
        // No review without the applicant's own recorded consent, spent once.
        if (!(await spendConsent(tx, consentId, applicantUserId, aidReviewId))) {
          throw new ApiError(
            'unprocessable_envelope',
            'An aid review needs the applicant’s own unused consent.',
          );
        }
        await insertAidReview(tx, {
          aidReviewId,
          organizationId: context.organizationId,
          applicationId: context.applicationId,
          applicantUserId,
          externalReviewId,
          consentId,
          language,
          material,
          payloadHash,
          status: 'in_review',
          revision: 1,
          openedAt: now,
        });
        await appendOutboxEvent(context, tx, {
          type: OUTBOX_EVENT_TYPES.aidPanelNeeded,
          payload: { aidReviewId },
        });
        const stored = await findAidReview(tx, aidReviewId);
        if (!stored) throw new Error('A new aid review cannot be read back.');
        return { review: await view(tx, stored, now), created: true };
      }),
    );
  } catch (error: unknown) {
    // Two deliveries of one request at once: the index chose; answer with it.
    if (!duplicateKeyViolation(error)) throw error;
    const replayed = await withTenant(getPostgresDatabase(), context, replay);
    if (!replayed) throw error;
    return replayed;
  }
}

export async function readAidReview(
  { context, applicantUserId }: Applicant,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<AidReview> {
  return withTenant(getPostgresDatabase(), context, async (tx) =>
    view(tx, own(await findAidReview(tx, aidReviewId), applicantUserId), now),
  );
}

/**
 * The applicant's appeal to a new jury. The earlier decision stays on record;
 * the new jury's decision supersedes it. One appeal, within the window.
 */
export async function appealAidReview(
  { context, applicantUserId }: Applicant,
  aidReviewId: string,
  request: AidAppealRequest,
  now: Date = new Date(),
): Promise<AidReview> {
  return withTransaction((pooled) =>
    withTenantTransaction(pooled, context, async (tx) => {
      const review = own(await findAidReview(tx, aidReviewId), applicantUserId);
      // Appealed already: a retry answers with where it stands.
      if (review.revision > 1) return view(tx, review, now);
      if (review.status !== 'decided' || !review.decidedAt) {
        throw new ApiError('conflict', 'There is no decision to appeal yet.');
      }
      const decided = (await listAidDecisions(tx, aidReviewId)).find(
        (entry) => entry.revision === review.revision,
      );
      // Only a decision more than six months after its notice is out of time. Whether the
      // content is still there is not a reason to refuse: where it is gone the appeal is
      // accepted and resolved for the applicant (`aidAppealWithoutRecord.ts`).
      if (!decided || appealDeadline(decided) <= now) {
        throw new ApiError('conflict', 'The time to appeal this decision has passed.');
      }
      // Without its content there is nothing for the statement to be read against, and
      // nothing would ever delete it: it is not kept.
      const statement = review.contentDeletedAt ? null : (request.statement ?? null);
      if (await reopenForAppeal(tx, aidReviewId, statement)) {
        await appendOutboxEvent(context, tx, {
          type: OUTBOX_EVENT_TYPES.aidPanelNeeded,
          payload: { aidReviewId },
        });
      }
      const stored = await findAidReview(tx, aidReviewId);
      return view(tx, own(stored, applicantUserId), now);
    }),
  );
}
