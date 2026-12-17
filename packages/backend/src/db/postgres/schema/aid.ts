import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { createdAt, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { AID_OUTCOMES, AID_POSITIONS, AID_REVIEW_STATUSES } from '@crowdsource.you/contracts';

import { ASSIGNMENT_STATUSES, DRAW_KINDS, DRAW_STATUSES } from './sortition';

/**
 * Aid reviews (`modules/aid/`): their own tables, apart from moderation cases and
 * from the Ethos ledger. Nothing here references either, and nothing in
 * either references these.
 */

/** The applicant's consent, recorded before a review can exist. */
export const aidConsents = pgTable(
  'aid_consents',
  {
    consentId: text('consent_id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    applicationId: text('application_id').notNull(),
    applicantUserId: text('applicant_user_id').notNull(),
    consentVersion: text('consent_version').notNull(),
    acceptedAt: timestamptz().notNull(),
    /** The one review this consent opened. Null while unused. */
    aidReviewId: text('aid_review_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('aid_consents_open_key')
      .on(table.applicationId, table.applicantUserId, table.consentVersion)
      .where(sql`${table.aidReviewId} is null`),
  ],
);

export const aidReviews = pgTable(
  'aid_reviews',
  {
    aidReviewId: text('aid_review_id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    applicationId: text('application_id').notNull(),
    applicantUserId: text('applicant_user_id').notNull(),
    externalReviewId: text('external_review_id').notNull(),
    consentId: text('consent_id').notNull(),
    language: text('language').notNull(),
    /** The denial, the criteria and the submitted activity: all a jury sees. */
    material: jsonb('material').notNull(),
    payloadHash: text('payload_hash').notNull(),
    appealStatement: text('appeal_statement'),
    status: text('status').notNull(),
    revision: integer('revision').notNull(),
    openedAt: timestamptz().notNull(),
    decidedAt: timestamptz(),
    /** When the content was deleted under retention. Null while it is kept. */
    contentDeletedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('aid_reviews_application_external_key').on(
      table.applicationId,
      table.externalReviewId,
    ),
    uniqueIndex('aid_reviews_consent_key').on(table.consentId),
    index('aid_reviews_application_applicant_idx').on(table.applicationId, table.applicantUserId),
    check(
      'aid_reviews_status_check',
      sql`${table.status} in (${sql.raw(inList(AID_REVIEW_STATUSES))})`,
    ),
    check('aid_reviews_revision_check', sql`${table.revision} in (1, 2)`),
  ],
);

export const aidDecisions = pgTable(
  'aid_decisions',
  {
    aidDecisionId: text('aid_decision_id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    applicationId: text('application_id').notNull(),
    aidReviewId: text('aid_review_id').notNull(),
    revision: integer('revision').notNull(),
    outcome: text('outcome').notNull(),
    panelSize: integer('panel_size').notNull(),
    agreeingVotes: integer('agreeing_votes').notNull(),
    statement: jsonb('statement').notNull(),
    publishedAt: timestamptz().notNull(),
    /**
     * When the application first acknowledged being told of this decision (its
     * `aid_review.decided` webhook was accepted), the nearest moment CrowdSource can record
     * to the applicant being notified, which is the application's own act. Null until then;
     * every deadline falls back to `publishedAt` for it. Set once, never moved.
     */
    notifiedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    /** One decision per jury: a published one is superseded, never rewritten. */
    uniqueIndex('aid_decisions_review_revision_key').on(table.aidReviewId, table.revision),
    check(
      'aid_decisions_outcome_check',
      sql`${table.outcome} in (${sql.raw(inList(AID_OUTCOMES))})`,
    ),
  ],
);

/** One juror's seat and, once submitted, their one vote. */
export const aidAssignments = pgTable(
  'aid_assignments',
  {
    assignmentId: text('assignment_id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    applicationId: text('application_id').notNull(),
    aidReviewId: text('aid_review_id').notNull(),
    revision: integer('revision').notNull(),
    drawId: text('draw_id').notNull(),
    reviewerId: text('reviewer_id').notNull(),
    slotType: text('slot_type').notNull(),
    filledAs: text('filled_as').notNull(),
    status: text('status').notNull(),
    tokenHash: text('token_hash').notNull(),
    offeredAt: timestamptz().notNull(),
    acceptedAt: timestamptz(),
    expiresAt: timestamptz().notNull(),
    completedAt: timestamptz(),
    recusalReason: text('recusal_reason'),
    position: text('position'),
    findings: jsonb('findings'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('aid_assignments_review_revision_reviewer_key').on(
      table.aidReviewId,
      table.revision,
      table.reviewerId,
    ),
    index('aid_assignments_reviewer_status_idx').on(table.reviewerId, table.status),
    index('aid_assignments_status_expires_idx').on(table.status, table.expiresAt),
    check(
      'aid_assignments_status_check',
      sql`${table.status} in (${sql.raw(inList(ASSIGNMENT_STATUSES))})`,
    ),
    check(
      'aid_assignments_position_check',
      sql`${table.position} is null or ${table.position} in (${sql.raw(inList(AID_POSITIONS))})`,
    ),
  ],
);

/** The audit record of an aid panel's draw (§8.5): seed and snapshot. */
export const aidDraws = pgTable(
  'aid_draws',
  {
    drawId: text('draw_id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    applicationId: text('application_id').notNull(),
    aidReviewId: text('aid_review_id').notNull(),
    revision: integer('revision').notNull(),
    kind: text('kind').notNull(),
    rulesVersion: text('rules_version').notNull(),
    seed: text('seed').notNull(),
    candidateSnapshot: jsonb('candidate_snapshot').notNull(),
    rejections: jsonb('rejections').notNull(),
    selected: jsonb('selected').notNull(),
    status: text('status').notNull(),
    refusalReason: text('refusal_reason'),
    drawnAt: timestamptz().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('aid_draws_review_idx').on(table.aidReviewId, table.revision, table.drawnAt),
    check('aid_draws_status_check', sql`${table.status} in (${sql.raw(inList(DRAW_STATUSES))})`),
    check('aid_draws_kind_check', sql`${table.kind} in (${sql.raw(inList(DRAW_KINDS))})`),
  ],
);
