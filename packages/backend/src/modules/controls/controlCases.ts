import { createHash, randomUUID } from 'node:crypto';
import {
  CASE_ENVELOPE_SCHEMA_VERSION,
  taxonomyFamilyOf,
  UNIVERSAL_TAXONOMY_VERSION,
  type ReviewSubmission,
  type TaxonomyCode,
  type TaxonomyFamily,
} from '@crowdsource.you/contracts';

import type { TransactionSession } from '../../db/collections';
import { getPostgresDatabase } from '../../db/postgres/database';
import {
  findUnseenControlItems,
  gradeControlAssignment,
  insertControlAssignment,
  lockControlAssignment,
  markControlSettled,
  moveReliability,
  type ControlItemRow,
} from '../../db/postgres/repositories/controls';
import type { ControlOutcome } from '../../domain/closedValues';
import { withTransaction } from '../../db/transaction';
import { controlCaseRetentionDueAt } from '../../domain/retention';
import { canonicalHash } from '../../utils/canonicalJson';
import { newPublicId } from '../../utils/identifiers';
import { logger } from '../../utils/logger';
import { policyVersionToken } from '../cases/caseDedupKey';
import { cases } from '../cases/case.collection';
import type { ContentSnapshot } from '../evidence/contentSnapshot';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';
import { BASELINE_POLICY_SET_ID, BASELINE_POLICY_VERSION } from '../policy/policyBaseline';
import { MAX_OPEN_ASSIGNMENTS, type ExposureFacts } from '../reviewer/eligibility';
import type { ReviewerProfileDocument } from '../reviewer/reviewer.collection';
import { assignments } from '../sortition/assignment.collection';
import { mintAssignmentToken } from '../sortition/assignmentToken';
import type { SlotType } from '../sortition/panelSpec';
import { createSeededUniforms } from '../sortition/seededRandom';
import { CONTROL_TENANT } from './controlTenant';

/**
 * Known-answer control cases in the live queue (§9.7).
 *
 * When a real panel is drawn, each juror picked is now and then also given a
 * control: a synthetic case whose answer Trust & Safety wrote down. It is the
 * same package, the same assignment, the same TTL and the same routes, filed
 * under an internal tenant (`controlTenant.ts`), so nothing the juror sees says
 * which of the two it is.
 *
 * A control vote resolves nothing: consensus never counts it, no decision is
 * published, no webhook leaves and no application can read it. The one thing it
 * does is move the juror's own reliability in that family — which only changes
 * how often they are drawn, never what a vote weighs — and it does so in a weekly
 * settlement, because a figure that moved the moment a vote landed would say
 * which case had been the control.
 *
 * A losing minority on a REAL case is never touched: nothing here reads a real
 * case's ballots.
 */

/** The share of picked jurors also given a control. */
export const CONTROL_CASE_RATE = 0.1;

/** How far one settled answer moves a family's reliability toward 1 or 0. */
export const CONTROL_RELIABILITY_STEP = 0.1;

let rate = CONTROL_CASE_RATE;

/** Test seam: `null` restores the pinned rate. */
export function setControlCaseRateForTests(next: number | null): void {
  rate = next ?? CONTROL_CASE_RATE;
}

export function settledReliability(current: number, correct: boolean): number {
  const next = current + CONTROL_RELIABILITY_STEP * ((correct ? 1 : 0) - current);
  return Math.round(next * 10_000) / 10_000;
}

/** The first Monday 00:00 UTC after `now`: when graded controls take effect. */
export function nextSettlement(now: Date): Date {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysAhead = (8 - day.getUTCDay()) % 7 || 7;
  return new Date(day.getTime() + daysAhead * 24 * 60 * 60 * 1000);
}

export interface PickedJuror {
  readonly profile: ReviewerProfileDocument;
  readonly slotType: SlotType;
  readonly filledAs: SlotType;
  /** What they held BEFORE the real assignment this draw gives them. */
  readonly exposure: ExposureFacts;
}

export interface ControlIssue {
  readonly drawId: string;
  readonly seed: Buffer;
  readonly jurors: readonly PickedJuror[];
  /** The real case's language and families, so the control reads like it. */
  readonly language: string | null;
  readonly families: readonly TaxonomyFamily[];
  readonly offeredAt: Date;
  readonly ttlMs: number;
}

/** Room for both the real assignment and a control under §13.7's limits. */
function hasRoom({ profile, exposure }: PickedJuror): boolean {
  return (
    exposure.openAssignments + 2 <= MAX_OPEN_ASSIGNMENTS &&
    exposure.reviewsToday + 2 <= profile.dailyReviewLimit
  );
}

async function chooseItem(
  juror: PickedJuror,
  issue: ControlIssue,
  pick: number,
): Promise<ControlItemRow | null> {
  const languages = issue.language === null ? juror.profile.languages : [issue.language];
  const accepted = new Set<TaxonomyFamily>(juror.profile.categories);
  const unseen = (
    await findUnseenControlItems(getPostgresDatabase(), juror.profile.reviewerId, languages)
  ).filter((item) => accepted.has(taxonomyFamilyOf(item.allegationCode as TaxonomyCode)));

  const alike = unseen.filter((item) =>
    issue.families.includes(taxonomyFamilyOf(item.allegationCode as TaxonomyCode)),
  );
  const from = alike.length > 0 ? alike : unseen;
  return from[Math.floor(pick * from.length)] ?? null;
}

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

/**
 * The snapshot a juror sees, built exactly as `@crowdsource.you/core` composes a
 * report: positional resource ids, an opaque author ref and a subject type.
 */
function snapshotOf(item: ControlItemRow, externalSubjectId: string): ContentSnapshot {
  const authorRef = `p_${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 32)}`;
  const text = (id: string, role: 'subject' | 'context', value: string) => ({
    id,
    type: 'text' as const,
    role,
    language: item.language,
    data: { text: value },
    sha256: sha256(value),
  });
  return {
    schemaVersion: CASE_ENVELOPE_SCHEMA_VERSION,
    subject: {
      externalId: externalSubjectId,
      type: 'social.post',
      primaryResourceId: 'res_subject',
    },
    resources: [
      ...(item.context === null ? [] : [text('res_context_1', 'context', item.context)]),
      { ...text('res_subject', 'subject', item.material), authorPrincipalRef: authorRef },
    ],
    relations:
      item.context === null
        ? []
        : [{ from: 'res_context_1', type: 'contextualizes', to: 'res_subject' }],
    principals: [{ principalRef: authorRef, type: 'local_user' }],
  };
}

async function insertControl(
  juror: PickedJuror,
  item: ControlItemRow,
  issue: ControlIssue,
  offeredAt: Date,
): Promise<void> {
  const caseId = newPublicId('case');
  const assignmentId = newPublicId('assignment');
  const externalSubjectId = `control_${randomUUID()}`;
  const snapshot = snapshotOf(item, externalSubjectId);
  const contentHash = canonicalHash(snapshot);
  const code = item.allegationCode as TaxonomyCode;
  const token = mintAssignmentToken();

  await withTransaction(async (session) => {
    await cases.insertOne(
      CONTROL_TENANT,
      {
        caseId,
        externalSubjectId,
        contentHash,
        policyVersion: policyVersionToken(BASELINE_POLICY_SET_ID, BASELINE_POLICY_VERSION),
        caseDedupKey: sha256(`${externalSubjectId}:${contentHash}`),
        subjectType: 'social.post',
        primaryResourceId: 'res_subject',
        policySetId: BASELINE_POLICY_SET_ID,
        taxonomyVersion: UNIVERSAL_TAXONOMY_VERSION,
        contentSnapshot: snapshot,
        status: 'awaiting_review',
        allegationCodes: [code],
        reportCount: 1,
        reporterFingerprints: [],
        reach: 0,
        activeDistribution: false,
        allowCommunityReview: true,
        containsPersonalData: false,
        retentionDays: 30,
        priorityScore: 0,
        sensitivityClass: 'standard',
        reviewPool: 'community',
        requiresRedaction: false,
        escalated: false,
        triagedAt: offeredAt,
        currentRevision: 1,
        decidedRevision: 0,
        incidentId: null,
        firstReportedAt: offeredAt,
        lastReportedAt: offeredAt,
        createdAt: offeredAt,
        updatedAt: offeredAt,
      },
      session,
    );
    await assignments.insertOne(
      {
        assignmentId,
        organizationId: CONTROL_TENANT.organizationId,
        applicationId: CONTROL_TENANT.applicationId,
        caseId,
        caseRevision: 1,
        drawId: issue.drawId,
        incidentId: null,
        reviewerId: juror.profile.reviewerId,
        slotType: juror.slotType,
        filledAs: juror.filledAs,
        status: 'offered',
        tokenHash: token.tokenHash,
        sensitivityClass: 'standard',
        offeredAt,
        acceptedAt: null,
        expiresAt: new Date(offeredAt.getTime() + issue.ttlMs),
        completedAt: null,
        recusalReason: null,
        replacementAssignmentId: null,
        createdAt: offeredAt,
        updatedAt: offeredAt,
      },
      session,
    );
    // A control has no decision to date its deletion from; it is dated at issue.
    await appendOutboxEvent(CONTROL_TENANT, session, {
      type: OUTBOX_EVENT_TYPES.caseRetentionDue,
      payload: { caseId },
      availableAt: controlCaseRetentionDueAt(offeredAt),
    });
    await insertControlAssignment(session, {
      assignmentId,
      itemId: item.itemId,
      reviewerId: juror.profile.reviewerId,
      caseId,
      family: taxonomyFamilyOf(code),
      expectedOutcome: item.expectedOutcome,
      issuedAt: offeredAt,
    });
  });
}

/**
 * Gives some of the jurors just picked a control as well.
 *
 * Decided from the draw's own seed, so an audit can reproduce who was given one.
 * Never allowed to fail the real draw: a jury is owed to its case whether or not
 * the control bank works.
 */
export async function issueControlCases(issue: ControlIssue): Promise<void> {
  const uniform = createSeededUniforms(issue.seed, 'control');
  const jurors = [...issue.jurors].sort((left, right) =>
    left.profile.reviewerId < right.profile.reviewerId ? -1 : 1,
  );
  for (const juror of jurors) {
    // Drawn for every juror, chosen or not, so one juror's room changes nobody else's.
    const chosen = uniform() < rate;
    const pick = uniform();
    // Before or after the real assignment, so queue order says nothing.
    const offset = uniform() < 0.5 ? -1 : 1;
    if (!chosen || !hasRoom(juror)) continue;
    try {
      const item = await chooseItem(juror, issue, pick);
      if (item) {
        await insertControl(juror, item, issue, new Date(issue.offeredAt.getTime() + offset));
      }
    } catch (_error: unknown) {
      logger.error(
        { drawId: issue.drawId, classification: 'control_issue_failed' },
        'A control case could not be issued',
      );
    }
  }
}

function answeredCorrectly(
  expected: ControlOutcome,
  family: string,
  submission: ReviewSubmission,
): boolean {
  if (submission.outcome !== expected) return false;
  if (expected === 'no_violation') return true;
  return submission.findings.some((finding) => taxonomyFamilyOf(finding.code) === family);
}

/**
 * Grades a control vote in the vote's own transaction and schedules its
 * settlement. Replaces the consensus wake-up a real vote sends.
 */
export async function gradeControlVote(
  session: TransactionSession,
  assignmentId: string,
  submission: ReviewSubmission,
  now: Date,
): Promise<void> {
  const graded = await gradeControlAssignment(
    session,
    assignmentId,
    (row) => answeredCorrectly(row.expectedOutcome as ControlOutcome, row.family, submission),
    now,
  );
  if (!graded) throw new Error(`Assignment '${assignmentId}' is not an ungraded control.`);
  await appendOutboxEvent(CONTROL_TENANT, session, {
    type: OUTBOX_EVENT_TYPES.controlSettlementDue,
    payload: { assignmentId },
    availableAt: nextSettlement(now),
  });
}

/**
 * Applies one graded answer, once. A right one also owes the juror their points
 * (`controlReward.ts`), recorded as work in the same transaction.
 */
export async function settleControl(assignmentId: string, now: Date = new Date()): Promise<void> {
  await withTransaction(async (tx) => {
    const row = await lockControlAssignment(tx, assignmentId);
    if (!row || row.settledAt !== null || row.correct === null) return;
    const moved = await moveReliability(tx, row.reviewerId, row.family, (current) =>
      settledReliability(current, row.correct === true),
    );
    // A right answer owes the juror a point, whether or not scoring is on to write it: it
    // counts as a figure that changes, so the case is kept the longer period.
    const figuresChanged = moved || row.correct === true;
    await markControlSettled(tx, assignmentId, now, figuresChanged);
    if (figuresChanged) {
      // The settlement is what starts the clock: the case is kept seven months from now.
      await appendOutboxEvent(CONTROL_TENANT, tx, {
        type: OUTBOX_EVENT_TYPES.caseRetentionDue,
        payload: { caseId: row.caseId },
        availableAt: controlCaseRetentionDueAt(row.issuedAt, [now]),
      });
    }
    if (row.correct) {
      await appendOutboxEvent(CONTROL_TENANT, tx, {
        type: OUTBOX_EVENT_TYPES.controlJurorAccurate,
        payload: { reviewerId: row.reviewerId, ledgerReference: randomUUID() },
      });
    }
  });
}
